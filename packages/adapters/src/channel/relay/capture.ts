/**
 * Real-traffic capture for a BlueBubbles line (T-229): `pnpm relay:record`
 * and `pnpm relay:check-capture`.
 *
 * The fixtures in `fixtures/relay/bluebubbles/` were reconstructed from
 * public docs. On the real Mac, Dean runs the recorder instead of Trav (same
 * port, path and `?token=` check): each webhook body the server posts is
 * saved under `.trav/relay-capture/` (gitignored) with the structure, field
 * names and types the server sent and none of the people in it.
 *
 * Redaction is an allowlist (T-229 r2): a value is kept only when its key is
 * known to be structural. Everything else is masked or reduced to its shape,
 * so a field nobody anticipated (a newer server's link preview, an edit
 * history, a Find My address) can't leak:
 *
 * - kept as is: the event `type`, `mimeType`, `uti`, `service`,
 *   `balloonBundleId`, `expressiveSendStyleId`, `associatedMessageType` and
 *   version strings, each only when it is a plain token; booleans and null;
 *   numbers, except coordinates and phone-like integers (those become 0);
 * - guids (`guid`, `chatGuid`, `associatedMessageGuid`, …): kept when they are
 *   plain tokens, with the address inside a one-to-one chat guid
 *   (`iMessage;-;+1617…`, `any;-;dad@…`) replaced like any address;
 * - addresses (`address`, `handle`, the mention attribute, …): phone numbers,
 *   formatted or not ("+1 (617) 555-0123"), → `+1555…`, emails →
 *   `userN@example.com`, both mapped consistently across a session (the same
 *   person is the same placeholder in every file, so DM-sender checks still
 *   line up); anything else masked;
 * - attachment file names keep only their extension;
 * - `payloadData` (link previews), `messageSummaryInfo` (edit history) and
 *   attachment `metadata`: their shape only, every string `""`, every number
 *   0, every boolean false;
 * - every other string: every letter `x`/`X`, every digit `0`, everything
 *   else (spaces, punctuation, U+FFFC, emoji) kept, and the word "trav" kept
 *   (whole word only) so mention detection can be checked;
 * - events other than `new-message`, `updated-message` and the participant
 *   events: their shape only; Find My and FaceTime events are not recorded.
 *
 * `checkCaptureDir` then runs the real parser over every file and says what
 * each became, or exactly which field failed. That report is what gets
 * shared; a capture is never copied into the committed fixtures as it is.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveGet } from './config.js';
import type { RelayInbound } from './types.js';
import { RelayPayloadError } from './types.js';
import {
  BLUEBUBBLES_EVENT_TYPE,
  blueBubblesServerOrigin,
  createBlueBubblesVendor,
} from './vendors/bluebubbles.js';
import { isObject } from './vendors/shared.js';

/** `<repo>/.trav/relay-capture/` (`.trav/` is gitignored). */
export const RELAY_CAPTURE_DIR = join('.trav', 'relay-capture');
export const SERVER_INFO_FILE = 'server-info.json';

/** Events whose bodies the parser reads: recorded with values (under the allowlist). */
const READ_EVENTS = new Set([
  'new-message',
  'updated-message',
  'participant-added',
  'participant-removed',
  'participant-left',
]);
/** Events never recorded at all: a location, or who is calling. */
const NEVER_RECORDED = /findmy|facetime|^ft-/i;

/** Structural tokens, kept when the value is a plain token. */
const KEEP_KEYS = new Set([
  'type',
  'mimeType',
  'uti',
  'service',
  'balloonBundleId',
  'expressiveSendStyleId',
  'associatedMessageType',
]);
const TOKEN = /^[A-Za-z0-9._:/+-]{0,120}$/;
/** Version strings (`server_version`, `os_version`), kept when plain. */
const VERSION_KEY = /version$/i;
const VERSION = /^[A-Za-z0-9._ ()-]{0,40}$/;
/** Ids: kept when plain tokens, with any address inside replaced. */
const GUID_KEYS = new Set([
  'guid',
  'originalGuid',
  'chatGuid',
  'tempGuid',
  'associatedMessageGuid',
  'threadOriginatorGuid',
  'replyToGuid',
  'chatIdentifier',
  'groupId',
]);
/** Who someone is: phone or email placeholders, anything else masked. */
const ADDRESS_KEYS = new Set([
  'address',
  'handle',
  'uncanonicalizedId',
  'lastAddressedHandle',
  '__kIMMentionConfirmedMention',
  'detected_icloud',
  'detected_imessage',
]);
const FILE_NAME_KEYS = new Set(['transferName', 'filePath', 'originalFileName']);
/** Reduced to their shape wherever they appear. */
const SHAPE_ONLY_KEYS = new Set(['payloadData', 'messageSummaryInfo', 'metadata']);
/** Numbers that are never kept (a place). */
const COORDINATE_KEY =
  /^(?:lat|latitude|lon|lng|long|longitude|altitude|horizontalAccuracy|verticalAccuracy|coordinates?)$/i;
/** Numbers that are known not to be a phone number, even when long (times, row ids, sizes). */
const NUMERIC_KEY =
  /date|time|rowid|^id$|Id$|bytes|size|width|height|count|index|part|state|type|style|error|status|version|duration/i;

const EMAIL_ONLY = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const EMAIL_IN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/** A phone number inside a token (not the hex tail of a UUID). */
const PHONE_IN = /(?<![0-9A-Fa-f-])\+?\d{7,15}(?![0-9A-Fa-f])/;
const CHAT_GUID = /^((?:iMessage|SMS|RCS|any);[-+];)(.*)$/s;
const GROUP_CHAT_ID = /^chat[0-9A-Za-z]{1,64}$/;
/** "trav" as a whole word (never inside Travis or travel); split keeps it at odd indices. */
const KEEP_WORD = /(?<![\p{L}\p{N}_])(trav)(?![\p{L}\p{N}_])/iu;

export interface CaptureRedactor {
  /**
   * A webhook body as it is saved: values under the allowlist for the events
   * the parser reads, the shape only for any other event, and undefined for an
   * event that is never recorded (Find My, FaceTime).
   */
  redactWebhook(body: unknown): unknown;
  /** Any other reply (server info) under the same allowlist. */
  redact(value: unknown): unknown;
}

/** The webhook's event type, if it has one. */
function typeOf(body: unknown): string | undefined {
  const t = isObject(body) ? body['type'] : undefined;
  return typeof t === 'string' ? t : undefined;
}

/** True for an event `pnpm relay:record` never saves (a location, a caller). */
export function isNeverRecorded(body: unknown): boolean {
  const t = typeOf(body);
  return t !== undefined && NEVER_RECORDED.test(t);
}

/** One redactor per recording session, so a person maps to one placeholder in every file. */
export function createCaptureRedactor(): CaptureRedactor {
  const phones = new Map<string, string>();
  const emails = new Map<string, string>();

  /** `+16175550102`, `6175550102`, `+1 (617) 555-0123` → one placeholder per number. */
  const phone = (raw: string): string => {
    const plus = raw.trim().startsWith('+');
    const digits = raw.replace(/\D/g, '');
    const key = `${plus ? '+' : ''}${digits}`;
    let out = phones.get(key);
    if (out === undefined) {
      const n = digits.length;
      const counter = String(phones.size + 1);
      out = `${plus ? '+' : ''}${`1555${counter.padStart(Math.max(0, n - 4), '0')}`.slice(-n)}`;
      phones.set(key, out);
    }
    return out;
  };
  const email = (raw: string): string => {
    const key = raw.toLowerCase();
    let out = emails.get(key);
    if (out === undefined) {
      out = `user${String(emails.size + 1)}@example.com`;
      emails.set(key, out);
    }
    return out;
  };

  /** Letters → x/X, digits → 0, everything else kept. */
  const maskPlain = (s: string): string =>
    s.replace(/\p{L}/gu, (c) => (c !== c.toLowerCase() ? 'X' : 'x')).replace(/\p{N}/gu, '0');
  const mask = (s: string): string =>
    s
      .split(KEEP_WORD)
      .map((part, i) => (i % 2 === 1 ? part : maskPlain(part)))
      .join('');

  const isPhoneLike = (s: string): boolean =>
    /^\+?[\d\s().-]{7,24}$/.test(s.trim()) && /^\d{7,15}$/.test(s.replace(/\D/g, ''));

  const address = (s: string): string => {
    const t = s.trim();
    if (EMAIL_ONLY.test(t)) return email(t);
    if (isPhoneLike(t)) return phone(t);
    return mask(s);
  };

  const guidValue = (s: string): string => {
    const chat = CHAT_GUID.exec(s);
    if (chat) {
      const rest = chat[2]!;
      return `${chat[1]!}${GROUP_CHAT_ID.test(rest) ? rest : address(rest)}`;
    }
    if (EMAIL_ONLY.test(s.trim()) || isPhoneLike(s)) return address(s);
    // A group chat's own id, or a message or attachment guid: a plain token
    // with no address in it (a UUID's last group is hex, never a phone).
    if (GROUP_CHAT_ID.test(s)) return s;
    if (TOKEN.test(s) && !EMAIL_IN.test(s) && !PHONE_IN.test(s)) return s;
    return mask(s);
  };

  const fileName = (s: string): string => {
    // The extension is kept whole: `.HEIC` vs `.jpeg`, and `.pluginPayloadAttachment` (a link preview).
    const ext = /\.([A-Za-z0-9]{1,32})$/.exec(s)?.[1];
    return ext !== undefined ? `attachment.${ext}` : 'attachment';
  };

  /** Key names stay (they are the server's), unless one looks like a person. */
  const keyName = (k: string): string => (EMAIL_ONLY.test(k) || isPhoneLike(k) ? address(k) : k);

  /** Shape only: same keys and types, no values. */
  const shapeOf = (value: unknown): unknown => {
    if (value === null) return null;
    if (typeof value === 'string') return '';
    if (typeof value === 'number') return 0;
    if (typeof value === 'boolean') return false;
    if (Array.isArray(value)) return value.map(shapeOf);
    if (isObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[keyName(k)] = shapeOf(v);
      return out;
    }
    return null;
  };

  const numberValue = (n: number, key: string | undefined): number => {
    if (!Number.isFinite(n)) return 0;
    if (key !== undefined && COORDINATE_KEY.test(key)) return 0;
    if (key !== undefined && NUMERIC_KEY.test(key)) return n;
    // A long integer in an unknown field could be a phone number; a precise
    // fraction could be a coordinate.
    if (Number.isInteger(n) && Math.abs(n) >= 1_000_000) return 0;
    if (!Number.isInteger(n) && String(n).replace(/^-?\d+\.?/, '').length >= 4) return 0;
    return n;
  };

  const stringValue = (s: string, key: string | undefined): string => {
    if (key === undefined) return mask(s);
    if (KEEP_KEYS.has(key)) return TOKEN.test(s) ? s : mask(s);
    if (VERSION_KEY.test(key)) return VERSION.test(s) ? s : mask(s);
    if (GUID_KEYS.has(key)) return guidValue(s);
    if (ADDRESS_KEYS.has(key)) return address(s);
    if (FILE_NAME_KEYS.has(key)) return fileName(s);
    return mask(s);
  };

  const walk = (value: unknown, key: string | undefined): unknown => {
    if (key !== undefined && SHAPE_ONLY_KEYS.has(key)) return shapeOf(value);
    if (typeof value === 'string') return stringValue(value, key);
    if (typeof value === 'number') return numberValue(value, key);
    if (typeof value === 'boolean' || value === null) return value;
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (isObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[keyName(k)] = walk(v, k);
      return out;
    }
    return null;
  };

  return {
    redact: (value) => walk(value, undefined),
    redactWebhook(body) {
      if (isNeverRecorded(body)) return undefined;
      const type = typeOf(body);
      if (type !== undefined && READ_EVENTS.has(type)) return walk(body, undefined);
      // Any other event: what it looks like, never what it says.
      const shaped = shapeOf(body);
      if (isObject(shaped) && type !== undefined && BLUEBUBBLES_EVENT_TYPE.test(type)) {
        return { ...shaped, type };
      }
      return shaped;
    },
  };
}

/** The event type for a capture file name: a plain token, else `unknown`. */
export function captureTypeOf(body: unknown): string {
  const t = isObject(body) ? body['type'] : undefined;
  return typeof t === 'string' && BLUEBUBBLES_EVENT_TYPE.test(t) ? t : 'unknown';
}

/**
 * Saves one redacted webhook body as `<ms>-<seq>-<type>.json` (mode 0600).
 * The body is the file: it can replace a fixture case's `body` as is.
 */
export function saveCapture(
  dir: string,
  redacted: unknown,
  at: { readonly nowMs: number; readonly seq: number },
): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${String(at.nowMs)}-${String(at.seq).padStart(4, '0')}-${captureTypeOf(redacted)}.json`;
  writeFileSync(join(dir, name), `${JSON.stringify(redacted, null, 2)}\n`, {
    mode: 0o600,
    flag: 'wx',
  });
  return name;
}

/** Largest server-info reply read (it is a few hundred bytes). */
export const SERVER_INFO_MAX_BYTES = 256 * 1024;

/**
 * The read-only `GET /api/v1/server/info` (server and macOS versions, whether
 * the Private API helper is connected), through `createLiveGet` on the
 * server's origin. The result is the parsed reply, not yet redacted; a
 * failure is a reason label only (never the URL, which carries the password).
 */
export async function fetchServerInfo(options: {
  readonly serverUrl: string;
  readonly password: string;
  readonly get: LiveGet;
}): Promise<
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly why: string }
> {
  const origin = blueBubblesServerOrigin(options.serverUrl);
  const got = await options.get(
    `${origin}/api/v1/server/info?password=${encodeURIComponent(options.password)}`,
  );
  if (!got.ok) {
    return {
      ok: false,
      why: got.status !== undefined ? `${got.reason} ${String(got.status)}` : got.reason,
    };
  }
  try {
    return { ok: true, body: JSON.parse(got.bytes.toString('utf8')) as unknown };
  } catch {
    return { ok: false, why: 'not json' };
  }
}

export interface CaptureCheckLine {
  readonly file: string;
  readonly ok: boolean;
  readonly summary: string;
}

function describeItem(item: RelayInbound): string {
  switch (item.kind) {
    case 'message': {
      const parts = [
        `message (${item.chat.kind})`,
        item.fromLine ? "Trav's own echo, dropped" : undefined,
        `text ${String(item.text.length)} chars`,
        item.media.length > 0
          ? `media: ${item.media.map((m) => m.mimeType).join(', ')}`
          : undefined,
        item.replyToVendorId !== undefined ? 'inline reply' : undefined,
        item.mentionedAddresses !== undefined ? 'structured mention' : undefined,
        item.participants !== undefined
          ? `${String(item.participants.length)} participants`
          : undefined,
        item.service !== undefined ? `service ${item.service}` : undefined,
        item.sentAt === undefined ? 'no dateCreated' : undefined,
      ];
      return parts.filter((p): p is string => p !== undefined).join(', ');
    }
    case 'reaction':
      return `tapback ${item.reaction}${item.removed ? ' removed' : ''} (${item.chat.kind})${
        item.fromLine ? ", Trav's own, dropped" : ''
      }`;
    case 'member_joined':
    case 'member_left':
      return item.kind;
    case 'ignored':
      return `ignored: ${item.reason}`;
  }
}

/** Attachments in the body that the parser did not keep (a guid it refused, a link preview). */
function droppedAttachments(body: unknown, items: readonly RelayInbound[]): number {
  if (!isObject(body) || !isObject(body['data'])) return 0;
  const list = body['data']['attachments'];
  // Only a message carries media; a tapback's attachments are not its business.
  if (!Array.isArray(list) || !items.some((i) => i.kind === 'message')) return 0;
  const kept = items.reduce((n, i) => n + (i.kind === 'message' ? i.media.length : 0), 0);
  return Math.max(0, list.length - kept);
}

/** What the real parser makes of one captured body (or which field failed). */
export function checkCaptureBody(file: string, body: unknown): CaptureCheckLine {
  const vendor = createBlueBubblesVendor({ serverUrl: 'http://127.0.0.1:1234' });
  const type = captureTypeOf(body);
  try {
    const items = vendor.parseWebhook(body);
    const dropped = droppedAttachments(body, items);
    const summary = items.map(describeItem).join('; ');
    return {
      file,
      ok: true,
      summary: `${type} → ${summary}${dropped > 0 ? ` (note: ${String(dropped)} attachment(s) not kept)` : ''}`,
    };
  } catch (e) {
    const why =
      e instanceof RelayPayloadError
        ? e.message
        : `parser error (${e instanceof Error ? e.name : 'unknown'})`;
    return { file, ok: false, summary: `${type} → FAILED: ${why}` };
  }
}

/** Every `*.json` in `dir`, sorted: webhook bodies through the parser, the server-info reply summarized. */
export function checkCaptureDir(dir: string): CaptureCheckLine[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map((file) => {
    let body: unknown;
    try {
      body = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    } catch {
      return { file, ok: false, summary: 'FAILED: not JSON' };
    }
    if (file === SERVER_INFO_FILE) {
      const data = isObject(body) && isObject(body['data']) ? body['data'] : undefined;
      const pick = (k: string): string =>
        data !== undefined && (typeof data[k] === 'string' || typeof data[k] === 'boolean')
          ? `${k} ${String(data[k])}`
          : `${k} ?`;
      return {
        file,
        ok: data !== undefined,
        summary: `server info (not a webhook): ${['server_version', 'os_version', 'private_api', 'helper_connected'].map(pick).join(', ')}`,
      };
    }
    return checkCaptureBody(file, body);
  });
}
