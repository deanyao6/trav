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
 * - a file over the cap is asked for once more at a smaller width (the
 *   server's resize parameter; if the server ignores it the second try is
 *   just too large again) and otherwise comes back `unreadable: 'too_large'`;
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
 * Largest inbound image kept: the vision API's own per-image limit (5 MB), so
 * a file Trav saves is one the model can take.
 */
export const INBOUND_MEDIA_MAX_BYTES = 5 * 1024 * 1024;
/** Width asked for on the one retry of a file over the cap (plenty for a receipt). */
export const INBOUND_MEDIA_RESIZE_WIDTH = 1600;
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
  readonly type: 'attachment_saved' | 'attachment_refused' | 'attachment_unreadable';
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
  readonly onDiagnostic?: (d: InboundMediaDiagnostic) => void;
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
 * the member's image into `dir` and hands the agent that local path.
 * Returns undefined (the attachment is dropped, the text still goes through)
 * for anything that isn't an image from this server.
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

  const unreadable = (a: Attachment, why: 'unsupported_format' | 'too_large'): Attachment => ({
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
    let got = await options.get(downloadUrl(guid));
    if (!got.ok && got.reason === 'too_large') {
      const head = got.head !== undefined ? sniffInboundImage(got.head) : undefined;
      if (head?.kind === 'unsupported') {
        diag('attachment_unreadable', `unsupported ${head.format}`);
        return unreadable(a, 'unsupported_format');
      }
      got = await options.get(downloadUrl(guid, INBOUND_MEDIA_RESIZE_WIDTH));
    }
    if (!got.ok) {
      diag('attachment_refused', failureLabel(got.reason, got.status));
      return got.reason === 'too_large' ? unreadable(a, 'too_large') : undefined;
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
