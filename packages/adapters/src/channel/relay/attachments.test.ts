/**
 * T-229: a live BlueBubbles line on the relay Mac.
 *
 * - `createLiveGet`: the one origin, http only on loopback, no redirects,
 *   timeout, byte cap while streaming; never throws, never echoes the URL.
 * - The inbound downloader against a fake BlueBubbles server on a real
 *   127.0.0.1 socket: password in the query, type by magic bytes, HEIC and
 *   oversize handled honestly, generated names, pruning.
 * - Outbound on a live line: text and QR uploads over HTTP from bytes, never
 *   through the in-memory media host.
 * - No Private API: AppleScript sends, no tapbacks or threads out, members'
 *   tapbacks and a plain "yes" still read.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Attachment,
  InboundEvent,
  InboundMessage,
  InboundReaction,
} from '../../interfaces/channel.js';
import { createMockRelay } from '../../mock/relay/index.js';
import { mockQrDataUrl } from '../../mock/tickets/qr.js';
import type { FakeBlueBubblesServer } from '../../testing/fakeBlueBubblesServer.js';
import { startFakeBlueBubblesServer } from '../../testing/fakeBlueBubblesServer.js';
import {
  PROPOSAL_ACTIONS,
  PROPOSAL_TEXT,
  dmMsg,
  groupMsg,
  manualClock,
  proposalCard,
  ticketCard,
} from '../testing.js';
import type { InboundMediaDiagnostic } from './attachments.js';
import {
  BLUEBUBBLES_ATTACHMENT_FILE,
  INBOUND_MEDIA_BUDGET_MS,
  INBOUND_MEDIA_MAX_BYTES,
  INBOUND_MEDIA_RESIZE_WIDTH,
  INBOUND_MEDIA_RETRY_DELAYS_MS,
  blueBubblesAttachmentGuidOf,
  createBlueBubblesInboundMedia,
  pruneInboundAttachments,
  sniffInboundImage,
} from './attachments.js';
import type { DownloadFetchLike, RelayEnv } from './config.js';
import {
  MOCK_RELAY_LINE,
  createInboundMediaFromEnv,
  createLiveGet,
  createRelayFromEnv,
} from './config.js';
import type { RelayDiagnostic } from './core.js';
import type { RelayMediaHost } from './media.js';
import { encodeGrayPng } from './media.js';

const NOW = '2026-03-14T21:40:00+01:00';
const CHAT = 'iMessage;+;chat640219872311';
const DEAN = '+16175550101';
const CHASE = '+16175550102';
const HENRY = '+16175550106';
const CONTACTS = [
  { handle: 'h_dean', address: DEAN, displayName: 'Dean', memberId: 'mem_dean' },
  { handle: 'h_chase', address: CHASE, displayName: 'Chase', memberId: 'mem_chase' },
  { handle: 'h_henry', address: HENRY, displayName: 'Henry', memberId: 'mem_henry' },
];
const PASSWORD = 'bb-pw-not-real-9f3a';
const SECRET = 'bb-webhook-secret-not-real';

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0receipt-bytes'),
]);
const PNG = encodeGrayPng(2, 2, new Uint8Array([0, 255, 255, 0]));
const WEBP = Buffer.concat([Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1'), Buffer.alloc(8)]);
const heif = (brand: string): Buffer =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from(`ftyp${brand}\0\0\0\0mif1heic`, 'latin1'),
    Buffer.alloc(32),
  ]);
const HEIC = heif('heic');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trav-t229-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const image = (origin: string, guid: string, mimeType = 'image/jpeg'): Attachment => ({
  kind: 'image',
  mimeType,
  uri: `${origin}/api/v1/attachment/${encodeURIComponent(guid)}/download`,
  fileName: 'IMG_4100 Dean at dinner.HEIC',
});

// ------------------------------------------------------------------ sniffing

describe('sniffInboundImage: the bytes decide, never the reported type', () => {
  it('reads JPEG, PNG and WebP; names HEIC/HEIF, AVIF, GIF and TIFF as unsupported; anything else is not an image', () => {
    expect(sniffInboundImage(JPEG)).toEqual({
      kind: 'readable',
      mimeType: 'image/jpeg',
      ext: 'jpg',
    });
    expect(sniffInboundImage(PNG)).toEqual({ kind: 'readable', mimeType: 'image/png', ext: 'png' });
    expect(sniffInboundImage(WEBP)).toEqual({
      kind: 'readable',
      mimeType: 'image/webp',
      ext: 'webp',
    });
    for (const brand of ['heic', 'heix', 'mif1', 'msf1', 'hevc']) {
      expect(sniffInboundImage(heif(brand)), brand).toEqual({
        kind: 'unsupported',
        format: 'heic',
      });
    }
    expect(sniffInboundImage(heif('avif'))).toEqual({ kind: 'unsupported', format: 'avif' });
    expect(sniffInboundImage(Buffer.from('GIF89a....'))).toEqual({
      kind: 'unsupported',
      format: 'gif',
    });
    expect(sniffInboundImage(Buffer.from('II*\0........'))).toEqual({
      kind: 'unsupported',
      format: 'tiff',
    });
    // An MP4 is an ftyp box too, but not an image.
    expect(sniffInboundImage(heif('isom'))).toBeUndefined();
    expect(
      sniffInboundImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    ).toBeUndefined();
    expect(sniffInboundImage(Buffer.from('%PDF-1.7'))).toBeUndefined();
    expect(sniffInboundImage(new Uint8Array(0))).toBeUndefined();
    expect(sniffInboundImage(Buffer.from([0xff, 0xd8]))).toBeUndefined();
  });
});

// --------------------------------------------------------------- the guarded GET

const ORIGIN = 'http://127.0.0.1:1234';

function chunked(chunks: readonly Uint8Array[], onPull?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.();
      if (i < chunks.length) controller.enqueue(chunks[i++]!);
      else controller.close();
    },
  });
}

describe('createLiveGet (config.ts, the only code that downloads)', () => {
  it('refuses another origin, credentials, and plain http off loopback, before any request', async () => {
    const f = vi.fn();
    expect(() =>
      createLiveGet({
        origin: 'http://bb.example.test',
        maxBytes: 10,
        fetch: f,
        allowLoopbackHttp: true,
      }),
    ).toThrow(/https/);
    expect(() => createLiveGet({ origin: ORIGIN, maxBytes: 10, fetch: f })).toThrow(/https/);
    const get = createLiveGet({ origin: ORIGIN, maxBytes: 10, fetch: f, allowLoopbackHttp: true });
    for (const url of [
      'http://127.0.0.1:9999/api/v1/attachment/x/download',
      'http://localhost:1234/api/v1/attachment/x/download',
      'http://user:pw@127.0.0.1:1234/x',
      'https://127.0.0.1:1234/x',
      'not a url',
    ]) {
      expect(await get(url), url).toEqual({ ok: false, reason: 'outside_origin' });
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('never follows a redirect: asks for manual and reports it', async () => {
    const f = vi.fn<DownloadFetchLike>(
      async () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example.test/' } }),
    );
    const get = createLiveGet({ origin: ORIGIN, maxBytes: 100, fetch: f, allowLoopbackHttp: true });
    expect(await get(`${ORIGIN}/a`)).toEqual({ ok: false, reason: 'redirect', status: 302 });
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'manual' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a non-200 is a status label, a network error a reason label: never the URL or the error text', async () => {
    const statusGet = createLiveGet({
      origin: ORIGIN,
      maxBytes: 100,
      fetch: async () => new Response('{"error":"Unauthorized password=leak"}', { status: 401 }),
      allowLoopbackHttp: true,
    });
    expect(await statusGet(`${ORIGIN}/a?password=${PASSWORD}`)).toEqual({
      ok: false,
      reason: 'http_status',
      status: 401,
    });
    const netGet = createLiveGet({
      origin: ORIGIN,
      maxBytes: 100,
      fetch: async (url) => {
        throw new Error(`connect ECONNREFUSED ${url}`);
      },
      allowLoopbackHttp: true,
    });
    const r = await netGet(`${ORIGIN}/a?password=${PASSWORD}`);
    expect(r).toEqual({ ok: false, reason: 'network' });
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
  });

  it('streams up to the cap, then stops reading: too_large with the first bytes kept', async () => {
    let pulls = 0;
    const big = Buffer.alloc(64 * 1024, 7);
    const chunks = [HEIC, ...Array.from({ length: 50 }, () => big)];
    const get = createLiveGet({
      origin: ORIGIN,
      maxBytes: 200 * 1024,
      fetch: async () =>
        new Response(
          chunked(chunks, () => (pulls += 1)),
          { status: 200 },
        ),
      allowLoopbackHttp: true,
    });
    const r = await get(`${ORIGIN}/a`);
    expect(r).toMatchObject({ ok: false, reason: 'too_large' });
    expect(r.ok === false && sniffInboundImage(r.head!)).toEqual({
      kind: 'unsupported',
      format: 'heic',
    });
    // Stopped a few chunks past the cap, not after all 3 MB.
    expect(pulls).toBeLessThan(10);
  });

  it('a declared content-length over the cap stops after the first bytes', async () => {
    let pulls = 0;
    const get = createLiveGet({
      origin: ORIGIN,
      maxBytes: 1024,
      fetch: async () =>
        new Response(
          chunked(
            [JPEG, ...Array.from({ length: 50 }, () => Buffer.alloc(100, 1))],
            () => (pulls += 1),
          ),
          {
            status: 200,
            headers: { 'content-length': '999999' },
          },
        ),
      allowLoopbackHttp: true,
    });
    expect(await get(`${ORIGIN}/a`)).toMatchObject({ ok: false, reason: 'too_large' });
    // The first bytes (for the type), not the 5 KB the server said it would send.
    expect(pulls).toBeLessThanOrEqual(4);
  });

  it('times out a server that never answers, and a body that never ends', async () => {
    const hang = createLiveGet({
      origin: ORIGIN,
      maxBytes: 100,
      timeoutMs: 30,
      fetch: () => new Promise(() => undefined),
      allowLoopbackHttp: true,
    });
    expect(await hang(`${ORIGIN}/a`)).toEqual({ ok: false, reason: 'timeout' });
    const slowBody = createLiveGet({
      origin: ORIGIN,
      maxBytes: 100,
      timeoutMs: 30,
      // A body that ignores the abort signal entirely.
      fetch: async () =>
        new Response(new ReadableStream({ pull: () => new Promise(() => undefined) }), {
          status: 200,
        }),
      allowLoopbackHttp: true,
    });
    expect(await slowBody(`${ORIGIN}/a`)).toEqual({ ok: false, reason: 'timeout' });
  });

  it('a 200 under the cap is the bytes', async () => {
    const get = createLiveGet({
      origin: ORIGIN,
      maxBytes: 1024,
      fetch: async () =>
        new Response(chunked([JPEG.subarray(0, 5), JPEG.subarray(5)]), { status: 200 }),
      allowLoopbackHttp: true,
    });
    const r = await get(`${ORIGIN}/a`);
    expect(r.ok && Buffer.compare(r.bytes, JPEG)).toBe(0);
  });
});

// ------------------------------------------------- the downloader, over 127.0.0.1

describe('inbound attachments on a live BlueBubbles line (fake server on 127.0.0.1)', () => {
  let bb: FakeBlueBubblesServer;
  let diags: InboundMediaDiagnostic[];
  let nowMs: number;
  /** Retry waits asked for (instant in tests); the budget clock advances by each. */
  let waits: number[];
  let mono: number;
  const resolver = (extra: { maxFiles?: number; maxAgeMs?: number; budgetMs?: number } = {}) =>
    createBlueBubblesInboundMedia({
      serverUrl: bb.origin,
      password: PASSWORD,
      dir,
      now: () => nowMs,
      get: createLiveGet({
        origin: bb.origin,
        maxBytes: INBOUND_MEDIA_MAX_BYTES,
        allowLoopbackHttp: true,
        timeoutMs: 5_000,
      }),
      sleep: async (ms) => {
        waits.push(ms);
        mono += ms;
      },
      monotonicMs: () => mono,
      onDiagnostic: (d) => diags.push(d),
      ...extra,
    });

  beforeEach(async () => {
    bb = await startFakeBlueBubblesServer({ password: PASSWORD });
    diags = [];
    waits = [];
    mono = 0;
    nowMs = Date.parse('2026-12-12T09:00:00Z');
  });
  afterEach(async () => {
    await bb.close();
  });

  it('downloads with the password in the query, saves under a generated name, and hands the agent the local path', async () => {
    bb.attachment('at_0_GUID-1', { bytes: JPEG, contentType: 'image/heic' });
    const out = await resolver()(image(bb.origin, 'at_0_GUID-1', 'image/heic'));
    expect(out).toBeDefined();
    // The server converted the HEIC: the bytes say JPEG, so that is what the agent gets.
    expect(out).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' });
    expect(out!.unreadable).toBeUndefined();
    expect(out!.uri.startsWith(dir)).toBe(true);
    const name = out!.uri.slice(dir.length + 1);
    expect(name).toMatch(BLUEBUBBLES_ATTACHMENT_FILE);
    expect(out!.fileName).toBe(name);
    // Never the sender's file name.
    expect(out!.uri).not.toMatch(/IMG_4100|Dean|HEIC/);
    expect(readFileSync(out!.uri)).toEqual(JPEG);
    expect(statSync(out!.uri).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual([name]);
    const hits = bb.hits();
    // Always a resized copy (width 1600): a phone photo comes back well under the cap.
    expect(hits).toEqual([
      {
        method: 'GET',
        path: '/api/v1/attachment/at_0_GUID-1/download',
        params: ['password', 'width'],
        passwordOk: true,
        contentType: '',
      },
    ]);
    expect(diags).toEqual([{ type: 'attachment_saved', detail: `jpg ${String(JPEG.length)}` }]);
  });

  it('PNG and WebP keep their own type; HEIC the server did not convert is unsupported_format, nothing saved', async () => {
    bb.attachment('png', { bytes: PNG });
    bb.attachment('webp', { bytes: WEBP });
    bb.attachment('heic', { bytes: HEIC, contentType: 'image/heic' });
    const r = resolver();
    expect(await r(image(bb.origin, 'png'))).toMatchObject({ mimeType: 'image/png' });
    expect(await r(image(bb.origin, 'webp'))).toMatchObject({ mimeType: 'image/webp' });
    const heic = await r(image(bb.origin, 'heic', 'image/heic'));
    expect(heic).toEqual({
      kind: 'image',
      mimeType: 'image/heic',
      uri: `${bb.origin}/api/v1/attachment/heic/download`,
      unreadable: 'unsupported_format',
    });
    expect(readdirSync(dir).filter((f) => f.endsWith('.jpg'))).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(2);
    expect(diags.at(-1)).toEqual({ type: 'attachment_unreadable', detail: 'unsupported heic' });
  });

  it('bytes that are not an image (an SVG, a PDF, a script) are dropped, whatever the reported type', async () => {
    bb.attachment('svg', { bytes: Buffer.from('<svg onload="x()"/>'), contentType: 'image/jpeg' });
    bb.attachment('pdf', { bytes: Buffer.from('%PDF-1.7 ...') });
    const r = resolver();
    expect(await r(image(bb.origin, 'svg'))).toBeUndefined();
    expect(await r(image(bb.origin, 'pdf', 'application/octet-stream'))).toBeUndefined();
    expect(readdirSync(dir)).toEqual([]);
    expect(diags.map((d) => d.detail)).toEqual(['not_an_image bytes', 'not_an_image bytes']);
  });

  it("only this server's download URL is fetched, rebuilt from a valid guid; videos stay on the server", async () => {
    bb.attachment('ok', { bytes: JPEG });
    const r = resolver();
    const refused: Attachment[] = [
      { ...image(bb.origin, 'ok'), uri: `http://127.0.0.1:1/api/v1/attachment/ok/download` },
      { ...image(bb.origin, 'ok'), uri: `${bb.origin}/api/v1/attachment/ok/download?password=x` },
      {
        ...image(bb.origin, 'ok'),
        uri: `${bb.origin}/api/v1/attachment/..%2F..%2Fserver/download`,
      },
      { ...image(bb.origin, 'ok'), uri: `${bb.origin}/api/v1/server/info` },
      { ...image(bb.origin, 'ok'), uri: '/etc/passwd' },
      { ...image(bb.origin, 'ok'), uri: 'file:///etc/passwd' },
      { ...image(bb.origin, 'ok'), kind: 'video', mimeType: 'video/quicktime' },
      { ...image(bb.origin, 'ok'), kind: 'file', mimeType: 'application/pdf' },
    ];
    for (const a of refused) expect(await r(a), a.uri).toBeUndefined();
    expect(bb.hits()).toEqual([]);
    expect(
      blueBubblesAttachmentGuidOf(bb.origin, `${bb.origin}/api/v1/attachment/at%3A0/download`),
    ).toBe('at:0');
    // An attachment the server sent without a type is tried: the bytes decide.
    expect(
      await r({ ...image(bb.origin, 'ok'), kind: 'file', mimeType: 'application/octet-stream' }),
    ).toMatchObject({
      mimeType: 'image/jpeg',
    });
  });

  it('a redirect is not followed (the other server sees nothing); errors and diagnostics never carry the password or URL', async () => {
    const other = await startFakeBlueBubblesServer({ password: PASSWORD });
    try {
      other.attachment('moved', { bytes: JPEG });
      bb.attachment('moved', {
        bytes: JPEG,
        location: `${other.origin}/api/v1/attachment/moved/download?password=${PASSWORD}`,
      });
      bb.attachment('gone', { bytes: JPEG, status: 404 });
      const r = resolver();
      // A photo that can't be fetched is `unavailable` (Trav tells the poster), never silently dropped.
      expect(await r(image(bb.origin, 'moved'))).toMatchObject({ unreadable: 'unavailable' });
      expect(await r(image(bb.origin, 'gone'))).toMatchObject({ unreadable: 'unavailable' });
      expect(other.hits()).toEqual([]);
      expect(diags.map((d) => d.detail)).toEqual([
        'unavailable redirect 302',
        'http_status 404; in 1000ms',
        'http_status 404; in 2000ms',
        'http_status 404; in 4000ms',
        'http_status 404; in 8000ms',
        'http_status 404; in 12000ms',
        'unavailable http_status 404',
      ]);
      const all = JSON.stringify(diags);
      for (const leak of [PASSWORD, '127.0.0.1', 'password', '/api/'])
        expect(all).not.toContain(leak);
    } finally {
      await other.close();
    }
  });

  it('a wrong password is a 401 label; the server never sees the password twice', async () => {
    bb.attachment('a', { bytes: JPEG });
    const wrong = createBlueBubblesInboundMedia({
      serverUrl: bb.origin,
      password: 'not-the-password',
      dir,
      now: () => nowMs,
      get: createLiveGet({ origin: bb.origin, maxBytes: 1024, allowLoopbackHttp: true }),
      onDiagnostic: (d) => diags.push(d),
    });
    expect(await wrong(image(bb.origin, 'a'))).toMatchObject({ unreadable: 'unavailable' });
    // A 401 is not retried (a later try can't fix a wrong password).
    expect(diags).toEqual([
      { type: 'attachment_unreadable', detail: 'unavailable http_status 401' },
    ]);
    expect(bb.hits()).toHaveLength(1);
    expect(bb.hits()[0]).toMatchObject({ params: ['password', 'width'], passwordOk: false });
  });

  it('the cap is 3.75 MB raw (5 MB once base64-encoded); every download asks for width 1600; a server that ignores it is too_large', async () => {
    expect(INBOUND_MEDIA_MAX_BYTES).toBe(3_932_160);
    // base64 of the largest file kept fits the vision API's 5 MB per-image limit.
    expect(4 * Math.ceil(INBOUND_MEDIA_MAX_BYTES / 3)).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(INBOUND_MEDIA_RESIZE_WIDTH).toBe(1600);
    const huge = Buffer.concat([JPEG, Buffer.alloc(INBOUND_MEDIA_MAX_BYTES, 1)]);
    bb.attachment('resizes', { bytes: huge, resized: JPEG });
    bb.attachment('ignores-width', { bytes: huge });
    bb.attachment('huge-heic', {
      bytes: Buffer.concat([HEIC, Buffer.alloc(INBOUND_MEDIA_MAX_BYTES, 1)]),
    });
    const r = resolver();
    const small = await r(image(bb.origin, 'resizes'));
    expect(small).toMatchObject({ mimeType: 'image/jpeg' });
    expect(readFileSync(small!.uri)).toEqual(JPEG);
    // One request, already at width 1600.
    expect(bb.hits().map((h) => h.params)).toEqual([['password', 'width']]);

    expect(await r(image(bb.origin, 'ignores-width'))).toMatchObject({ unreadable: 'too_large' });
    expect(await r(image(bb.origin, 'huge-heic'))).toMatchObject({
      unreadable: 'unsupported_format',
    });
    // Too big is never retried, and nothing partial is ever left behind.
    expect(bb.hits()).toHaveLength(3);
    expect(waits).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it('a server that refuses the width parameter (400) is asked once for the original', async () => {
    bb.attachment('no-resize', { bytes: JPEG, refusesWidth: true });
    const out = await resolver()(image(bb.origin, 'no-resize'));
    expect(out).toMatchObject({ mimeType: 'image/jpeg' });
    expect(bb.hits().map((h) => h.params)).toEqual([['password', 'width'], ['password']]);
  });

  it('a photo the server has not finished (404, then 5xx) is retried after 1 s, 2 s and 4 s, then read', async () => {
    bb.attachment('late', { bytes: JPEG, notReady: { times: 2 } });
    bb.attachment('hiccup', { bytes: PNG, notReady: { times: 3, status: 503 } });
    const r = resolver();
    expect(await r(image(bb.origin, 'late'))).toMatchObject({ mimeType: 'image/jpeg' });
    expect(waits).toEqual([1_000, 2_000]);
    waits.length = 0;
    expect(await r(image(bb.origin, 'hiccup'))).toMatchObject({ mimeType: 'image/png' });
    expect(waits).toEqual([1_000, 2_000, 4_000]);
    expect(diags.filter((d) => d.type === 'attachment_saved')).toHaveLength(2);
    // Every try asked for the resized copy; no URL or password in any note.
    expect(bb.hits().every((h) => h.params.join() === 'password,width')).toBe(true);
    for (const d of diags) expect(d.detail).not.toMatch(/password|127\.0\.0\.1|\/api\//);
  });

  it('still not there after the retries, or out of time: unavailable, never a silent text-only message', async () => {
    bb.attachment('never', { bytes: JPEG, notReady: { times: 99 } });
    const r = resolver();
    const out = await r(image(bb.origin, 'never'));
    expect(out).toEqual({
      kind: 'image',
      mimeType: 'image/jpeg',
      uri: `${bb.origin}/api/v1/attachment/never/download`,
      unreadable: 'unavailable',
    });
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 12_000]);
    expect(bb.hits()).toHaveLength(6);
    // A tighter budget: only the waits that fit are made.
    waits.length = 0;
    const tight = resolver({ budgetMs: 3_500 });
    expect(await tight(image(bb.origin, 'never'))).toMatchObject({ unreadable: 'unavailable' });
    expect(waits).toEqual([1_000, 2_000]);
    // An attachment the server sent without a type may not be a photo: dropped, not "unavailable".
    expect(
      await r({ ...image(bb.origin, 'never'), kind: 'file', mimeType: 'application/octet-stream' }),
    ).toBeUndefined();
    expect(INBOUND_MEDIA_RETRY_DELAYS_MS).toEqual([1_000, 2_000, 4_000, 8_000, 12_000]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('T-229 r3: the waits use the 30 s budget (an iPhone transfer of 10 s or more is still read), never past it', async () => {
    const total = INBOUND_MEDIA_RETRY_DELAYS_MS.reduce((s, w) => s + w, 0);
    expect(INBOUND_MEDIA_BUDGET_MS).toBe(30_000);
    expect(total).toBeGreaterThan(20_000);
    expect(total).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
    // A transfer that finishes 15 s after the webhook: on a simulated clock
    // that advances with each wait, the try after the 8 s wait (at 15 s) reads it.
    let clockMs = 0;
    const readyAtMs = 15_000;
    let tries = 0;
    const r = createBlueBubblesInboundMedia({
      serverUrl: bb.origin,
      password: PASSWORD,
      dir,
      now: () => nowMs,
      get: async () => {
        tries += 1;
        return clockMs >= readyAtMs
          ? { ok: true as const, bytes: JPEG }
          : { ok: false as const, reason: 'http_status' as const, status: 404 };
      },
      sleep: async (ms) => {
        waits.push(ms);
        clockMs += ms;
      },
      monotonicMs: () => clockMs,
    });
    expect(await r(image(bb.origin, 'slow-heic'))).toMatchObject({ mimeType: 'image/jpeg' });
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(tries).toBe(5);
    // Never ready: every wait that fits the 30 s budget is made, then unavailable.
    waits.length = 0;
    clockMs = 0;
    const never = createBlueBubblesInboundMedia({
      serverUrl: bb.origin,
      password: PASSWORD,
      dir,
      now: () => nowMs,
      get: async () => {
        clockMs += 500; // each try itself takes time
        return { ok: false as const, reason: 'http_status' as const, status: 404 };
      },
      sleep: async (ms) => {
        waits.push(ms);
        clockMs += ms;
      },
      monotonicMs: () => clockMs,
    });
    expect(await never(image(bb.origin, 'never'))).toMatchObject({ unreadable: 'unavailable' });
    // 0.5 + 1 + 0.5 + 2 + 0.5 + 4 + 0.5 + 8 + 0.5 = 17.5 s; +12 s would end at 29.5 s < 30 s.
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 12_000]);
    expect(clockMs).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
  });

  it('T-229 r3: an untyped file over the cap whose head is not an image (a QuickTime video) is dropped, not "too big"', async () => {
    const quicktime = Buffer.concat([
      Buffer.from([0, 0, 0, 0x14]),
      Buffer.from('ftypqt  \0\0\0\0qt  ', 'latin1'),
      Buffer.alloc(INBOUND_MEDIA_MAX_BYTES, 1),
    ]);
    const bigJpeg = Buffer.concat([JPEG, Buffer.alloc(INBOUND_MEDIA_MAX_BYTES, 1)]);
    bb.attachment('movie', { bytes: quicktime });
    bb.attachment('big-photo', { bytes: bigJpeg });
    const r = resolver();
    const untyped = (guid: string): Attachment => ({
      ...image(bb.origin, guid),
      kind: 'file',
      mimeType: 'application/octet-stream',
    });
    expect(await r(untyped('movie'))).toBeUndefined();
    expect(diags.at(-1)).toEqual({ type: 'attachment_refused', detail: 'not_an_image too_large' });
    // An untyped file whose head IS an image is still a photo that's too big.
    expect(await r(untyped('big-photo'))).toMatchObject({ kind: 'image', unreadable: 'too_large' });
    // A reported image over the cap stays too_large whatever its head.
    expect(await r(image(bb.origin, 'movie'))).toMatchObject({ unreadable: 'too_large' });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('prunes its own old downloads by age and count, never anything else in the directory', async () => {
    bb.attachment('new', { bytes: JPEG });
    const old = 'bb-aaaa-0123456789abcdef.jpg';
    const recent = Array.from(
      { length: 4 },
      (_, i) => `bb-bbb${String(i)}-0123456789abcde${String(i)}.png`,
    );
    const crashed = 'bb-cccc-0123456789abcdef.jpg.part';
    const foreign = ['receipt-from-simulator.jpg', 'bb-not-ours.txt', 'notes.md'];
    for (const f of [old, ...recent, crashed, ...foreign]) writeFileSync(join(dir, f), 'x');
    const day = 24 * 60 * 60 * 1000;
    const at = (f: string, msAgo: number): void => {
      const t = (nowMs - msAgo) / 1000;
      utimesSync(join(dir, f), t, t);
    };
    at(old, 8 * day);
    recent.forEach((f, i) => at(f, (10 - i) * 60_000));
    at(crashed, 2 * 60 * 60 * 1000);
    for (const f of foreign) at(f, 30 * day);
    const saved = await resolver({ maxFiles: 3 })(image(bb.origin, 'new'));
    const left = readdirSync(dir).sort();
    // Age: the 8-day-old one and the crashed .part go. Count (3 kept): the two oldest recent go.
    expect(left).toEqual([...foreign, ...recent.slice(2), saved!.fileName!].sort());
    expect(existsSync(saved!.uri)).toBe(true);
    // Direct: nothing of ours to prune in an empty or missing directory.
    expect(
      pruneInboundAttachments(join(dir, 'missing'), { now: nowMs, maxFiles: 1, maxAgeMs: 1 }),
    ).toBe(0);
  });
});

// ------------------------------------ the whole live line over 127.0.0.1 (items 1, 2, 5)

const LIVE_ENV = (origin: string, privateApi: string): RelayEnv => ({
  TRAV_CHANNEL: 'imessage_relay',
  TRAV_RELAY_VENDOR: 'bluebubbles',
  TRAV_RELAY_LIVE: '1',
  TRAV_RELAY_API_KEY: PASSWORD,
  TRAV_RELAY_WEBHOOK_SECRET: SECRET,
  TRAV_RELAY_LINE: MOCK_RELAY_LINE,
  TRAV_BLUEBUBBLES_URL: origin,
  TRAV_BLUEBUBBLES_PRIVATE_API: privateApi,
});

/** A media host that fails the test if a live upload line ever publishes to it. */
const forbiddenHost = (): RelayMediaHost & { calls: number } => {
  const host = {
    calls: 0,
    async publish(): Promise<never> {
      host.calls += 1;
      throw new Error('a live BlueBubbles line must not publish to the media host');
    },
  };
  return host;
};

describe('a live BlueBubbles line without the Private API, end to end over 127.0.0.1', () => {
  let bb: FakeBlueBubblesServer;
  let realFetch: typeof globalThis.fetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
  });
  afterEach(async () => {
    globalThis.fetch = realFetch;
    await bb.close();
  });

  async function line(privateApi: string) {
    const clock = manualClock(NOW);
    const chats = [{ chatId: CHAT, participants: [DEAN, CHASE, HENRY] }];
    // The mirror behind the socket: the server's own Private API setting.
    const mock = createMockRelay({
      vendor: 'bluebubbles',
      clock,
      apiKey: PASSWORD,
      webhookSecret: SECRET,
      privateApi: privateApi === '1',
      chats,
    });
    bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock });
    const env = LIVE_ENV(bb.origin, privateApi);
    const host = forbiddenHost();
    const diags: RelayDiagnostic[] = [];
    const resolveInboundMedia = createInboundMediaFromEnv({ env, dir, now: () => clock.nowMs() });
    expect(resolveInboundMedia).toBeDefined();
    const built = createRelayFromEnv({
      env,
      clock,
      mockTransport: async () => {
        throw new Error('the mock transport must not be used when live');
      },
      contacts: CONTACTS,
      chats,
      media: host,
      sleep: async () => undefined,
      onDiagnostic: (d) => diags.push(d),
      resolveInboundMedia: resolveInboundMedia!,
    })!;
    expect(built.config).toMatchObject({ live: true, privateApi: privateApi === '1' });
    const events: InboundEvent[] = [];
    built.channel.onEvent((e) => {
      events.push(e);
    });
    const deliver = async (hook: {
      rawBody: string;
      headers: Record<string, string>;
      query?: string;
    }) => {
      const out = await built.channel.handleWebhook(hook);
      await out.delivered;
      return out.status;
    };
    return { clock, mock, channel: built.channel, host, diags, events, deliver };
  }

  it('sends plain text by AppleScript with no thread, a QR as a multipart upload from bytes, and no tapback', async () => {
    const t = await line('');
    expect(t.channel.capabilities).toMatchObject({ reactions: false, threadedReplies: false });
    const ask = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: '@trav split dinner',
    });
    expect(await t.deliver(ask)).toBe(200);
    const asked = t.events.at(-1) as InboundMessage;

    const reply = groupMsg('on it', { replyTo: asked.messageId });
    expect((await t.channel.sendGroup(CHAT, reply)).ok).toBe(true);
    const ticket = dmMsg('mem_dean', 'your razzmatazz ticket for tonight 🎟️', {
      card: ticketCard('mem_dean'),
      images: [{ url: mockQrDataUrl('TRAV-MOCK-TICKET|dean'), alt: 'QR code' }],
    });
    expect((await t.channel.sendDirect('h_dean', ticket)).ok).toBe(true);
    const rx = await t.channel.react(CHAT, {
      id: 'rx1',
      targetMessageId: asked.messageId,
      emoji: '👍',
    } as Parameters<typeof t.channel.react>[1]);
    expect(rx).toMatchObject({ ok: false, error: { code: 'not_supported' } });

    // On the wire: two texts and one upload, all with the password once; no react call.
    const hits = t.mock.requests();
    expect(bb.hits().map((h) => `${h.method} ${h.path}`)).toEqual([
      'POST /api/v1/message/text',
      'POST /api/v1/message/text',
      'POST /api/v1/message/attachment',
    ]);
    expect(bb.hits().every((h) => h.passwordOk && h.params.join() === 'password')).toBe(true);
    expect(bb.hits()[2]!.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(hits[0]!.body).toEqual({
      chatGuid: CHAT,
      tempGuid: `temp-${reply.id}`,
      message: 'on it',
      method: 'apple-script',
    });
    expect(hits[1]!.body).toMatchObject({ chatGuid: `iMessage;-;${DEAN}`, method: 'apple-script' });
    expect(hits[2]!.form!.fields).toMatchObject({
      chatGuid: `iMessage;-;${DEAN}`,
      method: 'apple-script',
    });
    const file = hits[2]!.form!.files[0]!;
    expect(file).toMatchObject({ field: 'attachment', mimeType: 'image/png' });
    expect(Buffer.from(file.base64, 'base64').subarray(1, 4).toString('ascii')).toBe('PNG');
    // The in-memory media host was never touched.
    expect(t.host.calls).toBe(0);
    expect(t.mock.sends().map((s) => s.kind)).toEqual(['message', 'message', 'message']);
  });

  it('a card asks for "reply yes" instead of a 👍; a member\'s tapback and a plain "yes" both still arrive', async () => {
    const t = await line('');
    const card = groupMsg(PROPOSAL_TEXT, {
      card: proposalCard(),
      actions: PROPOSAL_ACTIONS,
    });
    expect((await t.channel.sendGroup(CHAT, card)).ok).toBe(true);
    const wire = t.mock.sends().at(-1)!;
    expect(wire.text).toContain('reply "yes" to book');
    expect(wire.text).not.toContain('👍 to book');

    // Dean's 👍 tapback on the card: structured, mapped back to Trav's card id.
    expect(
      await t.deliver(
        t.mock.memberTapback({
          chat: { kind: 'group', chatId: CHAT },
          from: DEAN,
          targetVendorId: wire.vendorMessageId,
          tapback: 'like',
        }),
      ),
    ).toBe(200);
    expect(t.events.at(-1)).toMatchObject({
      type: 'reaction',
      sender: 'h_dean',
      targetMessageId: card.id,
      reaction: '👍',
      removed: false,
    } satisfies Partial<InboundReaction>);
    // Chase replies "yes" as plain text.
    expect(
      await t.deliver(
        await t.mock.memberMessage({
          chat: { kind: 'group', chatId: CHAT },
          from: CHASE,
          text: 'yes',
        }),
      ),
    ).toBe(200);
    expect(t.events.at(-1)).toMatchObject({
      type: 'message',
      sender: 'h_chase',
      text: 'yes',
      attachments: [],
    });
  });

  it("a member's photo arrives as a file in the attachments directory, downloaded from the server with the password", async () => {
    const t = await line('');
    const hook = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: CHASE,
      text: '@trav receipt',
      vendorMessageId: 'PHOTO-1',
      attachments: [
        { kind: 'image', mimeType: 'image/heic', uri: 'IMG_0001.HEIC', fileName: 'IMG_0001.HEIC' },
      ],
    });
    bb.attachment('at_0_PHOTO-1', { bytes: JPEG, contentType: 'image/jpeg' });
    expect(await t.deliver(hook)).toBe(200);
    const m = t.events.at(-1) as InboundMessage;
    expect(m.text).toBe('@trav receipt');
    expect(m.attachments).toHaveLength(1);
    expect(m.attachments[0]).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' });
    expect(m.attachments[0]!.uri.startsWith(join(dir, 'bb-'))).toBe(true);
    expect(readFileSync(m.attachments[0]!.uri)).toEqual(JPEG);
    expect(bb.hits().at(-1)).toMatchObject({
      method: 'GET',
      path: '/api/v1/attachment/at_0_PHOTO-1/download',
      passwordOk: true,
    });
  });

  it('with the Private API on, the same line threads and taps back (the contrast)', async () => {
    const t = await line('1');
    const ask = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: '@trav hi',
    });
    await t.deliver(ask);
    const asked = t.events.at(-1) as InboundMessage;
    expect(
      (await t.channel.sendGroup(CHAT, groupMsg('hey', { replyTo: asked.messageId }))).ok,
    ).toBe(true);
    expect(t.mock.requests()[0]!.body).toMatchObject({
      method: 'private-api',
      selectedMessageGuid: asked.messageId,
    });
    const rx = await t.channel.react(CHAT, {
      id: 'rx2',
      targetMessageId: asked.messageId,
      emoji: '👍',
    } as Parameters<typeof t.channel.react>[1]);
    expect(rx.ok).toBe(true);
  });
});

describe('createInboundMediaFromEnv', () => {
  it('is only built for a live BlueBubbles line; the mock and the paid lines keep their own behaviour', () => {
    const base = LIVE_ENV('http://127.0.0.1:1234', '');
    const args = { dir, now: () => 0 };
    expect(createInboundMediaFromEnv({ env: base, ...args })).toBeDefined();
    expect(
      createInboundMediaFromEnv({ env: { ...base, TRAV_RELAY_LIVE: '' }, ...args }),
    ).toBeUndefined();
    expect(
      createInboundMediaFromEnv({ env: { ...base, TRAV_CHANNEL: 'simulator' }, ...args }),
    ).toBeUndefined();
    expect(
      createInboundMediaFromEnv({ env: { ...base, TRAV_RELAY_VENDOR: 'photon' }, ...args }),
    ).toBeUndefined();
    expect(
      createInboundMediaFromEnv({
        env: { ...base, TRAV_BLUEBUBBLES_URL: 'http://bb.example.test' },
        ...args,
      }),
    ).toBeUndefined();
  });
});
