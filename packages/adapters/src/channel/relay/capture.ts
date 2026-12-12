/**
 * Real-traffic capture for a BlueBubbles line (T-229): `pnpm relay:record`
 * and `pnpm relay:check-capture`.
 *
 * The fixtures in `fixtures/relay/bluebubbles/` were reconstructed from
 * public docs. On the real Mac, Dean runs the recorder instead of Trav (same
 * port, path and `?token=` check): each webhook body the server posts is
 * saved under `.trav/relay-capture/` (gitignored) with the personal parts
 * replaced by same-shape placeholders, so the structure, field names and
 * types are exactly what the server sent:
 *
 * - phone numbers → `+1555…` of the same length, emails → `userN@example.com`,
 *   both mapped consistently across a session (the same person is the same
 *   placeholder in every file, so DM-sender checks still line up);
 * - message text, subjects, names and group names → every letter `x`/`X`,
 *   every digit `0`, everything else (spaces, punctuation, U+FFFC, emoji)
 *   kept; the word "trav" is kept so mention detection can be checked;
 * - attachment file names keep only their extension; IP addresses become
 *   documentation addresses.
 *
 * `checkCaptureDir` then runs the real parser over every file and says what
 * each became, or exactly which field failed.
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

/** Free text: every letter and digit masked, shape kept. */
const TEXT_KEYS = new Set([
  'text',
  'subject',
  'string',
  'groupTitle',
  'displayName',
  'firstName',
  'lastName',
  'name',
  'nickname',
  'computer_id',
  'computerId',
]);
/** Who someone is: phone or email placeholders, anything else masked. */
const ADDRESS_KEYS = new Set([
  'address',
  'uncanonicalizedId',
  'lastAddressedHandle',
  '__kIMMentionConfirmedMention',
  'detected_icloud',
  'detected_imessage',
  'handle',
]);
const FILE_NAME_KEYS = new Set(['transferName', 'filePath', 'originalFileName']);

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const E164 = /\+\d{7,15}(?!\d)/g;
// Not after a `+`: that is an E.164 number (already replaced), not a bare one.
const BARE_PHONE = /(?<![\w.:+-])\d{10,11}(?![\w.:-])/g;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const KEEP_WORD = /(trav)/iu;

export interface CaptureRedactor {
  /** A deep copy of `value` with the personal parts replaced (see the module comment). */
  redact(value: unknown): unknown;
}

/** One redactor per recording session, so a person maps to one placeholder in every file. */
export function createCaptureRedactor(): CaptureRedactor {
  const phones = new Map<string, string>();
  const emails = new Map<string, string>();
  const ips = new Map<string, string>();

  const phone = (raw: string): string => {
    let out = phones.get(raw);
    if (out === undefined) {
      const plus = raw.startsWith('+');
      const n = raw.length - (plus ? 1 : 0);
      const counter = String(phones.size + 1);
      const digits = `1555${counter.padStart(Math.max(0, n - 4), '0')}`.slice(-n);
      out = `${plus ? '+' : ''}${digits}`;
      phones.set(raw, out);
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
  const ip = (raw: string): string => {
    if (raw === '127.0.0.1') return raw;
    let out = ips.get(raw);
    if (out === undefined) {
      out = `192.0.2.${String((ips.size % 250) + 1)}`;
      ips.set(raw, out);
    }
    return out;
  };

  /** Emails, phone numbers and IPs inside any string (a DM chat guid holds an address). */
  const scrub = (s: string): string =>
    s.replace(EMAIL, email).replace(E164, phone).replace(BARE_PHONE, phone).replace(IPV4, ip);

  /** Letters → x/X, digits → 0; "trav" and everything else kept. */
  const maskPlain = (s: string): string =>
    s.replace(/\p{L}/gu, (c) => (c !== c.toLowerCase() ? 'X' : 'x')).replace(/\p{N}/gu, '0');
  // `split` with a capturing group puts each kept "trav" at an odd index.
  const mask = (s: string): string =>
    s
      .split(KEEP_WORD)
      .map((part, i) => (i % 2 === 1 ? part : maskPlain(part)))
      .join('');

  const fileName = (s: string): string => {
    // The extension is kept whole: `.HEIC` vs `.jpeg`, and `.pluginPayloadAttachment` (a link preview).
    const ext = /\.([A-Za-z0-9]{1,32})$/.exec(s)?.[1];
    return ext !== undefined ? `attachment.${ext}` : 'attachment';
  };

  const address = (s: string): string => {
    const scrubbed = scrub(s);
    return scrubbed !== s ? scrubbed : mask(s);
  };

  const walk = (value: unknown, key: string | undefined): unknown => {
    if (typeof value === 'string') {
      if (key !== undefined && TEXT_KEYS.has(key)) return mask(value);
      if (key !== undefined && ADDRESS_KEYS.has(key)) return address(value);
      if (key !== undefined && FILE_NAME_KEYS.has(key)) return fileName(value);
      if (key !== undefined && /ipv6/i.test(key)) return '2001:db8::1';
      return scrub(value);
    }
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (isObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = walk(v, k);
      return out;
    }
    return value;
  };

  return { redact: (value) => walk(value, undefined) };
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
