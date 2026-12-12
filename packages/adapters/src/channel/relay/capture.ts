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
 * - kept as is (T-229 r3: only in the strict shape expected for the key, and
 *   never when it looks like a phone number or an email): the event `type`
 *   (a known BlueBubbles event), `service` (iMessage, SMS, RCS, …), `uti`,
 *   `balloonBundleId` and `expressiveSendStyleId` (reverse-DNS identifiers),
 *   `mimeType`, `associatedMessageType` (a tapback name or code); version
 *   strings keep only their digits and dots; booleans and null; numbers,
 *   except coordinates and any with a run of 7+ digits (a phone number fits
 *   in a `handleId`) unless the key is a time or a size: those become 0;
 * - guids (`guid`, `chatGuid`, `associatedMessageGuid`, …): kept in the shapes
 *   a server issues (a UUID, `at_<n>_<UUID>`, `p:<n>/<UUID>`, `bp:<UUID>`,
 *   `temp-<hex>`, `chat<digits>`) or as hex and dashes with no 7-digit run,
 *   else masked; the address inside a one-to-one chat guid
 *   (`iMessage;-;+1617…`, `any;-;dad@…`) is replaced like any address;
 * - key names: those a BlueBubbles server is known to send are kept; any
 *   other key is its shape (`Robert Smith` → `Xxxxxx Xxxxx`);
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

/**
 * T-229 r3: structural values, each kept only when it has the strict shape
 * expected for its key (and is neither a phone number nor an email); anything
 * else under these keys is masked.
 */
const KNOWN_EVENT_TYPES = new Set([
  ...READ_EVENTS,
  'message-send-error',
  'group-name-change',
  'group-icon-changed',
  'group-icon-removed',
  'chat-read-status-changed',
  'typing-indicator',
  'hello-world',
  'new-server',
  'server-update',
]);
const SERVICES = new Set(['iMessage', 'SMS', 'RCS', 'iMessageLite', 'any']);
/** Reverse-DNS identifiers: `public.jpeg`, `com.apple.messages.URLBalloonProvider`, `dyn.ah62d4rv4gu8y`. */
const DOTTED_ID = /^(?:public|com|dyn|org|net|io)(?:[.:][A-Za-z0-9][A-Za-z0-9_-]{0,63}){1,8}$/;
const MIME_TYPE =
  /^(?:image|video|audio|text|application|font|model|message|multipart)\/[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const TAPBACK_NAME = /^-?(?:love|like|dislike|laugh|emphasize|question|emoji|sticker)$/;
const TAPBACK_CODE = /^\d{1,4}$/;
const KEEP_SHAPES: Readonly<Record<string, (s: string) => boolean>> = {
  type: (s) => KNOWN_EVENT_TYPES.has(s) || DOTTED_ID.test(s),
  service: (s) => SERVICES.has(s),
  uti: (s) => DOTTED_ID.test(s),
  mimeType: (s) => MIME_TYPE.test(s),
  balloonBundleId: (s) => DOTTED_ID.test(s),
  expressiveSendStyleId: (s) => DOTTED_ID.test(s),
  associatedMessageType: (s) => TAPBACK_NAME.test(s) || TAPBACK_CODE.test(s),
};
/** Version strings (`server_version`, `os_version`): digits and dots only. */
const VERSION_KEY = /version$/i;
/** A run of 7 or more digits: what a phone number needs. */
const LONG_DIGIT_RUN = /\d{7,}/;
/** Numbers kept whatever their size (a time or a size is never a phone number). */
const DATE_OR_SIZE_KEY = /date|time|bytes|size|width|height|duration/i;
const UUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
/**
 * The guid shapes a BlueBubbles server issues (generated, never typed by a
 * person, so kept even with a long digit run): a message UUID, an attachment
 * `at_<n>_<UUID>`, a tapback target `p:<n>/<UUID>` or `bp:<UUID>`, a
 * client's `temp-<hex>`, a group chat's `chat<digits>`.
 */
const BLUEBUBBLES_GUID = new RegExp(
  `^(?:(?:at_\\d{1,3}_|p:\\d{1,3}/|bp:)?${UUID}|temp-[0-9A-Fa-f-]{4,64}|chat\\d{1,30})$`,
);
/** Any other id is kept only as hex and dashes with no run of 7+ digits. */
const HEX_AND_DASH = /^[0-9A-Fa-f]{1,64}(?:-[0-9A-Fa-f]{1,64}){0,8}$/;
/** Ids: kept in a known shape, with any address inside a chat guid replaced. */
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

/**
 * Key names kept as the server sent them (T-229 r3): the fields of a
 * BlueBubbles message, handle, chat and attachment row, the attributed-body
 * runs, the shape-only blobs' archiver keys, the server-info reply, and the
 * keys this module itself reads. Any other key is a shape placeholder
 * (letters `x`, digits `0`), so a dictionary keyed by a name or number
 * never records it.
 */
const KNOWN_KEYS = new Set([
  // webhook envelope
  'type',
  'data',
  // message row
  'originalROWID',
  'guid',
  'tempGuid',
  'text',
  'attributedBody',
  'handle',
  'handleId',
  'otherHandle',
  'attachments',
  'subject',
  'country',
  'error',
  'dateCreated',
  'dateRead',
  'dateDelivered',
  'dateEdited',
  'dateRetracted',
  'datePlayed',
  'isDelivered',
  'isFromMe',
  'hasDdResults',
  'isArchived',
  'itemType',
  'groupTitle',
  'groupActionType',
  'balloonBundleId',
  'associatedMessageGuid',
  'associatedMessageType',
  'associatedMessageEmoji',
  'associatedMessagePart',
  'expressiveSendStyleId',
  'threadOriginatorGuid',
  'threadOriginatorPart',
  'replyToGuid',
  'partCount',
  'payloadData',
  'hasPayloadData',
  'wasDeliveredQuietly',
  'didNotifyRecipient',
  'shareStatus',
  'shareDirection',
  'isExpired',
  'isCorrupt',
  'isSpam',
  'isAudioMessage',
  'isAutoReply',
  'isServiceMessage',
  'isForward',
  'isSystemMessage',
  'isEmote',
  'isDelayed',
  'messageSummaryInfo',
  'chats',
  // handle
  'address',
  'service',
  'uncanonicalizedId',
  'formattedAddress',
  // chat
  'style',
  'chatIdentifier',
  'isFiltered',
  'displayName',
  'participants',
  'groupId',
  'lastAddressedHandle',
  'properties',
  'lastMessage',
  'display',
  'newName',
  // attachment
  'uti',
  'mimeType',
  'transferState',
  'totalBytes',
  'isOutgoing',
  'transferName',
  'isSticker',
  'hideAttachment',
  'originalGuid',
  'height',
  'width',
  'blurhash',
  'metadata',
  'hasLivePhoto',
  'filePath',
  'originalFileName',
  // attributed body
  'string',
  'runs',
  'range',
  'attributes',
  // shape-only blobs (NSKeyedArchiver, edit history)
  '$archiver',
  '$objects',
  '$top',
  '$version',
  '$class',
  '$classname',
  '$classes',
  'NS.keys',
  'NS.objects',
  'NS.string',
  'NS.bytes',
  'NS.time',
  'NS.base',
  'NS.relative',
  'CF$UID',
  'root',
  'ec',
  'editedParts',
  'otr',
  'rp',
  'd',
  't',
  'le',
  'lo',
  'size',
  // server info
  'status',
  'message',
  'computer_id',
  'os_version',
  'server_version',
  'private_api',
  'proxy_service',
  'helper_connected',
  'detected_icloud',
  'detected_imessage',
  'macos_time_sync',
  'local_ipv4s',
  'local_ipv6s',
  // places (their numbers are zeroed)
  'lat',
  'latitude',
  'lon',
  'lng',
  'long',
  'longitude',
  'altitude',
  'horizontalAccuracy',
  'verticalAccuracy',
  'coordinates',
]);
/** `__kIM…AttributeName` keys of an attributed body's runs, and small array-like indices. */
const KNOWN_KEY_SHAPE = /^(?:__kIM[A-Za-z]{1,60}|\d{1,3})$/;

const EMAIL_ONLY = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const EMAIL_IN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const CHAT_GUID = /^((?:iMessage|SMS|RCS|any);[-+];)(.*)$/s;
const GROUP_CHAT_ID = /^chat\d{1,30}$/;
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
    // A guid the server issues, or a plain hex id with no phone-length digit run.
    if (BLUEBUBBLES_GUID.test(s)) return s;
    if (HEX_AND_DASH.test(s) && !LONG_DIGIT_RUN.test(s)) return s;
    return mask(s);
  };

  /** A structural value under `key` in its expected shape, never a phone number or an email. */
  const keptToken = (s: string, key: string): boolean => {
    const shape = KEEP_SHAPES[key];
    return (
      shape !== undefined &&
      shape(s) &&
      !EMAIL_IN.test(s) &&
      !isPhoneLike(s) &&
      !LONG_DIGIT_RUN.test(s)
    );
  };

  /** Digits and dots only (`1.9.9`, `15.4`); a phone-length run is masked. */
  const versionValue = (s: string): string => {
    const kept = s.replace(/[^0-9.]/g, '');
    return LONG_DIGIT_RUN.test(kept) ? mask(kept) : kept;
  };

  const fileName = (s: string): string => {
    // The extension is kept whole: `.HEIC` vs `.jpeg`, and `.pluginPayloadAttachment` (a link preview).
    const ext = /\.([A-Za-z0-9]{1,32})$/.exec(s)?.[1];
    return ext !== undefined ? `attachment.${ext}` : 'attachment';
  };

  /**
   * A key the server is known to send stays; any other becomes its shape
   * (`Robert Smith` → `Xxxxxx Xxxxx`, `+16175550123` → `+00000000000`), made
   * unique within its object so no value is lost to a collision.
   */
  const keyName = (k: string, taken: Record<string, unknown>): string => {
    if ((KNOWN_KEYS.has(k) || KNOWN_KEY_SHAPE.test(k)) && !Object.hasOwn(taken, k)) return k;
    const base = maskPlain(k);
    let name = base;
    for (let n = 2; Object.hasOwn(taken, name); n += 1) name = `${base}~${String(n)}`;
    return name;
  };

  /** Shape only: same keys and types, no values. */
  const shapeOf = (value: unknown): unknown => {
    if (value === null) return null;
    if (typeof value === 'string') return '';
    if (typeof value === 'number') return 0;
    if (typeof value === 'boolean') return false;
    if (Array.isArray(value)) return value.map(shapeOf);
    if (isObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[keyName(k, out)] = shapeOf(v);
      return out;
    }
    return null;
  };

  const numberValue = (n: number, key: string | undefined): number => {
    if (!Number.isFinite(n)) return 0;
    if (key !== undefined && COORDINATE_KEY.test(key)) return 0;
    const timeOrSize = key !== undefined && DATE_OR_SIZE_KEY.test(key);
    // Any id or number with a run of 7+ digits could be a phone number
    // (`handleId: 6175550123`), unless it is a time or a size.
    if (!timeOrSize && LONG_DIGIT_RUN.test(String(Math.abs(n)).replace(/e.*$/i, ''))) return 0;
    if (!timeOrSize && Math.abs(n) >= 1_000_000) return 0;
    // A precise fraction could be a coordinate.
    if (!timeOrSize && !Number.isInteger(n) && String(n).replace(/^-?\d+\.?/, '').length >= 4) {
      return 0;
    }
    return n;
  };

  const stringValue = (s: string, key: string | undefined): string => {
    if (key === undefined) return mask(s);
    if (Object.hasOwn(KEEP_SHAPES, key)) return keptToken(s, key) ? s : mask(s);
    if (VERSION_KEY.test(key)) return versionValue(s);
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
      for (const [k, v] of Object.entries(value)) out[keyName(k, out)] = walk(v, k);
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
