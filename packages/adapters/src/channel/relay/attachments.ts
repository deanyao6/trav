/**
 * Inbound attachments on a live BlueBubbles line (T-229).
 *
 * A member's photo stays on the BlueBubbles server; the webhook names it by
 * guid and the vendor module turns that into
 * `<server origin>/api/v1/attachment/<guid>/download` (no password). Trav's
 * receipt reader never opens a URL, only files under `.trav/attachments/`, so
 * this resolver (the channel's `resolveInboundMedia`) does the download:
 *
 * - only a URL of exactly that shape on the configured origin, with a guid the
 *   module would issue; the URL is rebuilt from the guid, never fetched as given;
 * - through `createLiveGet` (config.ts, the only code that calls `fetch`): the
 *   configured origin only, `http` only on loopback, no redirects followed, a
 *   timeout, and a byte cap enforced while streaming;
 * - the password goes where the server expects it (`?password=`), and no URL,
 *   password or vendor text ever reaches a diagnostic or an error;
 * - the bytes decide the type (magic bytes, never the reported MIME type or
 *   file name): JPEG, PNG and WebP are what the receipt reader and the vision
 *   model take. HEIC/HEIF (iPhone photos), AVIF, GIF and TIFF come back as an
 *   `unreadable: 'unsupported_format'` attachment, so Trav says in one line it
 *   can't open that format instead of claiming the photo was blurry. The
 *   server converts HEIC to JPEG on download unless asked for the original
 *   (we never ask), so this is the fallback, not the expected path;
 * - always asked for at `width=1600` (the server's resize parameter: plenty
 *   for a receipt, and a phone photo shrinks well under the cap). The cap is
 *   3.75 MB raw, because the vision API's 5 MB image limit applies to the
 *   base64 payload (4/3 of the bytes). A file still over it (a server that
 *   ignored the width) comes back `unreadable: 'too_large'`. A server that
 *   refuses the parameter itself (400) is asked once for the original;
 * - a 404 or 5xx (or a dropped connection) is retried after about 1, 2, 4, 8
 *   and 12 s (27 s of waits), inside one 30 s per-file budget that also
 *   bounds each try's fetch timeout and the 400 fallback (T-229 r4): on a
 *   real server the webhook for an incoming photo can arrive before Messages
 *   has finished the transfer or the HEIC conversion, which for an iPhone
 *   photo can take 10 s or more. The core holds back that photo's own chat
 *   for about 3 s only, then lets later messages go ahead and delivers the
 *   photo when it settles. An image that still can't be fetched comes back
 *   `unreadable: 'unavailable'`, so Trav tells the poster in one line rather
 *   than silently reading the message as text only; the core leaves it
 *   unread, so a later `updated-message` carrying it is still read once
 *   (T-229 r3), from at most two such reports (r4);
 * - saved as `bb-<time>-<random>.<ext>` (never the sender's file name), mode
 *   0600, written to a `.part` file and renamed so the reader never sees half
 *   a file; then old downloads are pruned (age and count caps). Only files
 *   with this module's own name pattern are ever deleted.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Attachment } from '../../interfaces/channel.js';
import type { LiveGet, LiveGetFailure } from './config.js';
import { BLUEBUBBLES_ATTACHMENT_GUID, blueBubblesServerOrigin } from './vendors/bluebubbles.js';

/**
 * Largest inbound image kept: 3.75 MB, so its base64 (4/3 of the bytes) stays
 * within the vision API's 5 MB per-image limit and a saved file is one the
 * model can take. The receipt reader checks the encoded size again.
 */
export const INBOUND_MEDIA_MAX_BYTES = (5 * 1024 * 1024 * 3) / 4;
/** Width asked for on every download (plenty for a receipt). */
export const INBOUND_MEDIA_RESIZE_WIDTH = 1600;
/**
 * Waits before each retry of a file the server doesn't have ready (404, 5xx):
 * 27 s in all, so the 30 s budget below is what really bounds a slow transfer.
 */
export const INBOUND_MEDIA_RETRY_DELAYS_MS: readonly number[] = [
  1_000, 2_000, 4_000, 8_000, 12_000,
];
/**
 * The whole download of one file, every try, wait and fetch timeout included
 * (the 400 fallback too). A retry that would start past it is not made.
 */
export const INBOUND_MEDIA_BUDGET_MS = 30_000;
/** Downloads kept in the attachments directory (oldest pruned first). */
export const INBOUND_MEDIA_MAX_FILES = 200;
/** Downloads older than this are pruned. */
export const INBOUND_MEDIA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** A `.part` file this old is a crashed write and is pruned. */
const PART_MAX_AGE_MS = 60 * 60 * 1000;

/** Names this module writes (and the only files its pruning may delete). */
export const BLUEBUBBLES_ATTACHMENT_FILE = /^bb-[0-9a-z]{1,12}-[0-9a-f]{16}\.(?:jpg|png|webp)$/;
const PART_FILE = /^bb-[0-9a-z]{1,12}-[0-9a-f]{16}\.(?:jpg|png|webp)\.part$/;

export type ReadableImageType = 'image/jpeg' | 'image/png' | 'image/webp';
export type UnsupportedImageFormat = 'heic' | 'avif' | 'gif' | 'tiff';

export type SniffedImage =
  | { readonly kind: 'readable'; readonly mimeType: ReadableImageType; readonly ext: string }
  | { readonly kind: 'unsupported'; readonly format: UnsupportedImageFormat };

const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);
const AVIF_BRANDS = new Set(['avif', 'avis']);

/** The image type by its magic bytes; undefined for anything that isn't a known image. */
export function sniffInboundImage(bytes: Uint8Array): SniffedImage | undefined {
  const b = (i: number): number => bytes[i] ?? -1;
  const ascii = (from: number, to: number): string =>
    bytes.length >= to ? Buffer.from(bytes.subarray(from, to)).toString('latin1') : '';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) {
    return { kind: 'readable', mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') {
    return { kind: 'readable', mimeType: 'image/png', ext: 'png' };
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return { kind: 'readable', mimeType: 'image/webp', ext: 'webp' };
  }
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (HEIF_BRANDS.has(brand)) return { kind: 'unsupported', format: 'heic' };
    if (AVIF_BRANDS.has(brand)) return { kind: 'unsupported', format: 'avif' };
    return undefined;
  }
  if (ascii(0, 4) === 'GIF8') return { kind: 'unsupported', format: 'gif' };
  if (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*') {
    return { kind: 'unsupported', format: 'tiff' };
  }
  return undefined;
}

/** Content-free notes (reason labels, formats, sizes): never a URL, a password or vendor text. */
export interface InboundMediaDiagnostic {
  readonly type:
    'attachment_saved' | 'attachment_refused' | 'attachment_unreadable' | 'attachment_retry';
  readonly detail: string;
}

export interface BlueBubblesInboundMediaOptions {
  /** The server origin (`TRAV_BLUEBUBBLES_URL`). */
  readonly serverUrl: string;
  /** The server password (`TRAV_RELAY_API_KEY`). Never logged. */
  readonly password: string;
  /** Where downloads go: the receipt reader's `.trav/attachments/`. */
  readonly dir: string;
  /** `createLiveGet` on the same origin, capped at `maxBytes`. */
  readonly get: LiveGet;
  /** Clock ms for file names and pruning (compared with file times, so a live server's real clock). */
  readonly now: () => number;
  readonly maxFiles?: number;
  readonly maxAgeMs?: number;
  /** Default `INBOUND_MEDIA_RETRY_DELAYS_MS`. */
  readonly retryDelaysMs?: readonly number[];
  /** Default `INBOUND_MEDIA_BUDGET_MS`. */
  readonly budgetMs?: number;
  /** Wait between retries. Default: a real (unref'd) timer. Tests pass an instant one. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Elapsed time for the budget. Default `performance.now`. */
  readonly monotonicMs?: () => number;
  readonly onDiagnostic?: (d: InboundMediaDiagnostic) => void;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, Math.max(0, ms));
    t.unref?.();
  });

/** A failure that a later try may not have: the file isn't ready yet, or the server hiccuped. */
function worthRetrying(reason: LiveGetFailure, status: number | undefined): boolean {
  if (reason === 'network') return true;
  return reason === 'http_status' && status !== undefined && (status === 404 || status >= 500);
}

/** The guid of `<origin>/api/v1/attachment/<guid>/download`, or undefined for anything else. */
export function blueBubblesAttachmentGuidOf(origin: string, uri: string): string | undefined {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return undefined;
  }
  if (url.origin !== origin || url.username !== '' || url.password !== '') return undefined;
  if (url.search !== '' || url.hash !== '') return undefined;
  const m = /^\/api\/v1\/attachment\/([^/]+)\/download$/.exec(url.pathname);
  if (!m) return undefined;
  let guid: string;
  try {
    guid = decodeURIComponent(m[1]!);
  } catch {
    return undefined;
  }
  return BLUEBUBBLES_ATTACHMENT_GUID.test(guid) ? guid : undefined;
}

function failureLabel(reason: LiveGetFailure, status: number | undefined): string {
  return status !== undefined ? `${reason} ${String(status)}` : reason;
}

/**
 * Deletes this module's own downloads past the age cap, then the oldest past
 * the count cap. `keep` (the file just written) is never deleted. Errors are
 * swallowed: pruning must never cost a member their photo.
 */
export function pruneInboundAttachments(
  dir: string,
  opts: {
    readonly now: number;
    readonly maxFiles: number;
    readonly maxAgeMs: number;
    readonly keep?: string;
  },
): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  const live: { name: string; mtimeMs: number }[] = [];
  for (const name of names) {
    const ours = BLUEBUBBLES_ATTACHMENT_FILE.test(name);
    const part = PART_FILE.test(name);
    if ((!ours && !part) || name === opts.keep) continue;
    try {
      const st = statSync(join(dir, name));
      if (!st.isFile()) continue;
      const age = opts.now - st.mtimeMs;
      if ((part && age > PART_MAX_AGE_MS) || (ours && age > opts.maxAgeMs)) {
        rmSync(join(dir, name), { force: true });
        removed += 1;
      } else if (ours) {
        live.push({ name, mtimeMs: st.mtimeMs });
      }
    } catch {
      // A file that vanished or can't be read is not ours to worry about.
    }
  }
  const keepCount = Math.max(0, opts.maxFiles - (opts.keep !== undefined ? 1 : 0));
  live.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  for (const f of live.slice(0, Math.max(0, live.length - keepCount))) {
    try {
      rmSync(join(dir, f.name), { force: true });
      removed += 1;
    } catch {
      // Best effort.
    }
  }
  return removed;
}

/**
 * The channel's `resolveInboundMedia` for a live BlueBubbles line: downloads
 * the member's image into `dir` and hands the agent that local path. An
 * image it could not hand over comes back with `unreadable` set (format,
 * size, or never available). Returns undefined (the attachment is dropped,
 * the text still goes through) for anything that isn't an image from this
 * server.
 */
export function createBlueBubblesInboundMedia(
  options: BlueBubblesInboundMediaOptions,
): (attachment: Attachment) => Promise<Attachment | undefined> {
  const origin = blueBubblesServerOrigin(options.serverUrl);
  const now = options.now;
  const maxFiles = Math.max(1, options.maxFiles ?? INBOUND_MEDIA_MAX_FILES);
  const maxAgeMs = Math.max(0, options.maxAgeMs ?? INBOUND_MEDIA_MAX_AGE_MS);
  const diag = (type: InboundMediaDiagnostic['type'], detail: string): void => {
    options.onDiagnostic?.({ type, detail });
  };
  const downloadUrl = (guid: string, width?: number): string =>
    `${origin}/api/v1/attachment/${encodeURIComponent(guid)}/download?password=${encodeURIComponent(
      options.password,
    )}${width !== undefined ? `&width=${String(width)}` : ''}`;

  const retryDelays = options.retryDelaysMs ?? INBOUND_MEDIA_RETRY_DELAYS_MS;
  const budgetMs = Math.max(0, options.budgetMs ?? INBOUND_MEDIA_BUDGET_MS);
  const sleep = options.sleep ?? realSleep;
  const mono = options.monotonicMs ?? ((): number => performance.now());

  /**
   * One file: tries at `width`, retrying what a later try may fix, all before
   * `deadline` (T-229 r4: each try's own timeout is what is left of the
   * budget, so a hanging server can't stretch it, and the 400 fallback shares it).
   */
  async function fetchWithRetries(guid: string, width: number | undefined, deadline: number) {
    const tryOnce = () =>
      options.get(downloadUrl(guid, width), { timeoutMs: Math.max(1, deadline - mono()) });
    let got = await tryOnce();
    for (const wait of retryDelays) {
      if (got.ok || !worthRetrying(got.reason, got.status)) break;
      if (mono() + wait >= deadline) break;
      diag('attachment_retry', `${failureLabel(got.reason, got.status)}; in ${String(wait)}ms`);
      await sleep(wait);
      if (mono() >= deadline) break;
      got = await tryOnce();
    }
    return got;
  }

  const unreadable = (
    a: Attachment,
    why: 'unsupported_format' | 'too_large' | 'unavailable',
  ): Attachment => ({
    kind: 'image',
    mimeType: a.mimeType,
    // The server URL as the webhook gave it (no password). Nothing opens it.
    uri: a.uri,
    unreadable: why,
  });

  function save(bytes: Buffer, ext: string): string {
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    const name = `bb-${now().toString(36)}-${randomBytes(8).toString('hex')}.${ext}`;
    const path = join(options.dir, name);
    const part = `${path}.part`;
    writeFileSync(part, bytes, { mode: 0o600, flag: 'wx' });
    renameSync(part, path);
    pruneInboundAttachments(options.dir, { now: now(), maxFiles, maxAgeMs, keep: name });
    return name;
  }

  return async (a) => {
    const guid = blueBubblesAttachmentGuidOf(origin, a.uri);
    if (guid === undefined) {
      diag('attachment_refused', 'not_a_server_attachment');
      return undefined;
    }
    // Videos, audio and documents stay on the server. An image the server
    // reported without a type is tried: its bytes decide.
    const maybeImage = a.kind === 'image' || a.mimeType === 'application/octet-stream';
    if (!maybeImage) {
      diag('attachment_refused', `not_an_image ${a.kind}`);
      return undefined;
    }
    // One budget for this file, every try, wait and fetch timeout included.
    const deadline = mono() + budgetMs;
    let got = await fetchWithRetries(guid, INBOUND_MEDIA_RESIZE_WIDTH, deadline);
    if (!got.ok && got.reason === 'http_status' && got.status === 400 && mono() < deadline) {
      // A server that refuses the resize parameter: the original, inside the same budget.
      got = await fetchWithRetries(guid, undefined, deadline);
    }
    if (!got.ok && got.reason === 'too_large') {
      const head = got.head !== undefined ? sniffInboundImage(got.head) : undefined;
      if (head?.kind === 'unsupported') {
        diag('attachment_unreadable', `unsupported ${head.format}`);
        return unreadable(a, 'unsupported_format');
      }
    }
    if (!got.ok) {
      const label = failureLabel(got.reason, got.status);
      if (got.reason === 'too_large') {
        // Too big for a photo only if it is one: a file the server sent
        // without a type (a video, say) whose first bytes aren't an image is
        // dropped, as an unavailable one is (T-229 r3).
        const head = got.head !== undefined ? sniffInboundImage(got.head) : undefined;
        if (a.kind === 'image' || head !== undefined) {
          diag('attachment_unreadable', label);
          return unreadable(a, 'too_large');
        }
        diag('attachment_refused', `not_an_image ${label}`);
        return undefined;
      }
      // A photo the member sent that never came through: they hear about it.
      // A file the server reported without a type might not be a photo at all.
      if (a.kind === 'image') {
        diag('attachment_unreadable', `unavailable ${label}`);
        return unreadable(a, 'unavailable');
      }
      diag('attachment_refused', label);
      return undefined;
    }
    const sniffed = sniffInboundImage(got.bytes);
    if (sniffed === undefined) {
      diag('attachment_refused', 'not_an_image bytes');
      return undefined;
    }
    if (sniffed.kind === 'unsupported') {
      diag('attachment_unreadable', `unsupported ${sniffed.format}`);
      return unreadable(a, 'unsupported_format');
    }
    let name: string;
    try {
      name = save(got.bytes, sniffed.ext);
    } catch {
      diag('attachment_refused', 'write_failed');
      return undefined;
    }
    diag('attachment_saved', `${sniffed.ext} ${String(got.bytes.length)}`);
    return {
      kind: 'image',
      mimeType: sniffed.mimeType,
      uri: join(options.dir, name),
      fileName: name,
    };
  };
}
