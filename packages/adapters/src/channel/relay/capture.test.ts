/**
 * T-229: real-traffic tolerance of the BlueBubbles parser, and the capture
 * tools Dean runs on the relay Mac (`pnpm relay:record`,
 * `pnpm relay:check-capture`).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadFixture } from '../../mock/fixtures.js';
import { startFakeBlueBubblesServer } from '../fakeBlueBubblesServer.js';
import { manualClock } from '../testing.js';
import {
  SERVER_INFO_FILE,
  captureTypeOf,
  checkCaptureBody,
  checkCaptureDir,
  createCaptureRedactor,
  fetchServerInfo,
  saveCapture,
} from './capture.js';
import { createLiveGet } from './config.js';
import type { RelayDiagnostic } from './core.js';
import { createRelayChannel } from './core.js';
import { createCaptureRecorderHandler } from './http.js';
import { RelayPayloadError } from './types.js';
import { BLUEBUBBLES_MOCK_SERVER_URL, bluebubblesVendor } from './vendors/index.js';

const CHAT = 'iMessage;+;chat640219872311';
const CHASE = '+16175550102';
const SECRET = 'a3f9'.repeat(16);

/** A message row shaped like a newer server's: many extra fields, several nulls, some omitted. */
function realShaped(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'new-message',
    data: {
      originalROWID: 52011,
      guid: '5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
      text: null,
      attributedBody: null,
      messageSummaryInfo: null,
      handle: {
        originalROWID: 12,
        address: CHASE,
        service: 'iMessage',
        country: null,
        uncanonicalizedId: null,
      },
      handleId: 12,
      otherHandle: 0,
      attachments: [
        {
          originalROWID: 900,
          guid: 'at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
          uti: 'public.heic',
          mimeType: 'image/heic',
          transferState: 5,
          totalBytes: 2481152,
          isOutgoing: false,
          transferName: 'IMG_7781.HEIC',
          isSticker: false,
          hideAttachment: false,
          originalGuid: 'at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
          height: 4032,
          width: 3024,
          blurhash: null,
          metadata: { size: { width: 3024, height: 4032 } },
          hasLivePhoto: true,
        },
        {
          originalROWID: 901,
          guid: 'at_1_5B7A0F3C',
          uti: 'dyn.ah62d4rv4gu8y',
          mimeType: null,
          transferName: 'C0FFEE.pluginPayloadAttachment',
          hideAttachment: false,
        },
      ],
      subject: null,
      error: 0,
      dateCreated: null,
      dateRead: null,
      dateDelivered: null,
      dateEdited: null,
      dateRetracted: null,
      isDelivered: true,
      isFromMe: false,
      hasDdResults: false,
      isArchived: false,
      itemType: null,
      groupTitle: null,
      groupActionType: 0,
      balloonBundleId: null,
      associatedMessageGuid: null,
      associatedMessageType: null,
      associatedMessageEmoji: null,
      expressiveSendStyleId: null,
      threadOriginatorGuid: null,
      threadOriginatorPart: null,
      replyToGuid: null,
      partCount: 1,
      payloadData: null,
      hasPayloadData: false,
      wasDeliveredQuietly: false,
      didNotifyRecipient: false,
      shareStatus: 0,
      shareDirection: 0,
      isExpired: false,
      isCorrupt: false,
      isSpam: false,
      chats: [
        {
          originalROWID: 7,
          guid: CHAT,
          style: 43,
          chatIdentifier: 'chat640219872311',
          isArchived: false,
          isFiltered: false,
          displayName: 'lisbon w dad 🇵🇹',
          groupId: 'A1B2C3',
          lastAddressedHandle: 'trav.line@example.com',
          properties: null,
          lastMessage: null,
        },
      ],
      ...over,
    },
  };
}

describe('the BlueBubbles parser on real traffic: tolerant where it can be, closed where it matters', () => {
  it('reads a newer server row with extra fields, nulls and omissions; a link-preview payload is not a photo', () => {
    const [m] = bluebubblesVendor.parseWebhook(realShaped());
    expect(m).toEqual({
      kind: 'message',
      vendorMessageId: '5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
      chat: { kind: 'group', chatId: CHAT },
      from: CHASE,
      text: '',
      media: [
        {
          url: `${BLUEBUBBLES_MOCK_SERVER_URL}/api/v1/attachment/at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B/download`,
          mimeType: 'image/heic',
          fileName: 'IMG_7781.HEIC',
        },
      ],
      fromLine: false,
      service: 'iMessage',
    });
    // An attachment the server sent with a null type is still passed on (its bytes decide later).
    const [n] = bluebubblesVendor.parseWebhook(
      realShaped({
        attachments: [{ guid: 'at_0_X', mimeType: null, transferName: null, hideAttachment: null }],
      }),
    );
    expect(n).toMatchObject({ media: [{ mimeType: 'application/octet-stream' }] });
    // Missing optional arrays and objects are fine.
    const {
      attachments: _a,
      attributedBody: _b,
      ...bare
    } = (realShaped() as { data: Record<string, unknown> }).data;
    expect(
      bluebubblesVendor.parseWebhook({ type: 'new-message', data: { ...bare, text: 'hi' } })[0],
    ).toMatchObject({ kind: 'message', text: 'hi', media: [] });
  });

  it('a tapback code sent as a digit string still reads; isFromMe as 1 is still our echo', () => {
    const [r] = bluebubblesVendor.parseWebhook(
      realShaped({ associatedMessageGuid: 'p:0/TARGET-1', associatedMessageType: '2001' }),
    );
    expect(r).toMatchObject({
      kind: 'reaction',
      reaction: 'like',
      removed: false,
      targetVendorId: 'TARGET-1',
    });
    const [e] = bluebubblesVendor.parseWebhook(realShaped({ isFromMe: 1, handle: null }));
    expect(e).toMatchObject({ kind: 'message', fromLine: true });
  });

  it("Trav's own echo is dropped even when the server sends it half-formed (no chat yet)", () => {
    expect(
      bluebubblesVendor.parseWebhook(realShaped({ isFromMe: true, handle: null, chats: [] })),
    ).toEqual([{ kind: 'ignored', reason: 'bluebubbles own message' }]);
    // A member's row without a chat is still refused.
    expect(() => bluebubblesVendor.parseWebhook(realShaped({ chats: [] }))).toThrow(
      /message.chats is missing/,
    );
  });

  it('every other event type is acked and ignored by name, whatever its data looks like', () => {
    for (const type of [
      'updated-message',
      'message-send-error',
      'typing-indicator',
      'chat-read-status-changed',
      'group-name-change',
      'group-icon-changed',
      'new-findmy-location',
      'ft-call-status-changed',
      'incoming-facetime',
      'scheduled-message-created',
      'hello-world',
      'new-server',
      'imessage-alias-removed',
      'theme-backup-created',
    ]) {
      for (const data of [null, [], {}, 'x', { guid: 1 }]) {
        expect(bluebubblesVendor.parseWebhook({ type, data }), type).toEqual([
          { kind: 'ignored', reason: `bluebubbles ${type}` },
        ]);
      }
    }
  });

  it('fails closed on the type, the message guid, the chat guid and the sender handle', () => {
    const bad: [string, unknown][] = [
      ['no type', { data: {} }],
      ['numeric type', { type: 7, data: {} }],
      ['type with spaces', { type: 'NEW MESSAGE; rm', data: {} }],
      ['no guid', realShaped({ guid: null })],
      ['no handle', realShaped({ handle: null })],
      ['handle without address', realShaped({ handle: { address: null } })],
      ['chat without guid', realShaped({ chats: [{ guid: null, style: 43 }] })],
      ['chat guid neither kind', realShaped({ chats: [{ guid: 'weird', style: 45 }] })],
      ['no data', { type: 'new-message', data: null }],
    ];
    for (const [name, body] of bad) {
      expect(() => bluebubblesVendor.parseWebhook(body), name).toThrow(RelayPayloadError);
    }
  });

  it('through the channel: an unknown event is a 200 with a diagnostic by type name, never an error; a bad token is a 401 first', async () => {
    const diags: RelayDiagnostic[] = [];
    const channel = createRelayChannel({
      vendor: bluebubblesVendor,
      transport: async () => ({ status: 500 }),
      auth: { apiKey: 'x' },
      webhookSecret: SECRET,
      line: '+16175550100',
      clock: manualClock('2026-03-14T21:40:00+01:00'),
      onDiagnostic: (d) => diags.push(d),
    });
    const post = (body: unknown, token = SECRET) =>
      channel.handleWebhook({
        rawBody: JSON.stringify(body),
        headers: {},
        query: `?token=${token}`,
      });
    for (let i = 0; i < 3; i += 1) {
      expect((await post({ type: 'updated-message', data: { guid: 'G' } })).status).toBe(200);
    }
    expect(diags.filter((d) => d.type === 'ignored').map((d) => d.detail)).toEqual([
      'bluebubbles updated-message',
      'bluebubbles updated-message',
      'bluebubbles updated-message',
    ]);
    expect((await post({ type: 'updated-message', data: {} }, 'wrong')).status).toBe(401);
    expect((await post(realShaped({ handle: null }))).status).toBe(400);
    expect(diags.at(-1)).toEqual({ type: 'webhook_rejected', detail: 'message.handle is missing' });
  });
});

// ---------------------------------------------------------------- redaction

type Shape = string | Shape[] | { [k: string]: Shape };
function shape(v: unknown): Shape {
  if (v === null) return 'null';
  if (Array.isArray(v)) return v.map(shape);
  if (typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, shape(x)]));
  }
  return typeof v;
}

interface WebhookFixture {
  readonly cases: readonly { name: string; body: unknown; expect: { kind: string }[] }[];
}

describe('capture redaction: same structure, field names and types; no people', () => {
  it('replaces numbers, emails, text and names with same-shape placeholders, consistently across files', () => {
    const r = createCaptureRedactor();
    const body = realShaped({
      text: '￼@trav I paid €84 for dinner w Dean, call me +16175550102 or chase@example.org',
      subject: 'Chase',
      handle: { address: CHASE, service: 'iMessage', country: 'us' },
      chats: [
        {
          guid: `iMessage;-;${CHASE}`,
          style: 45,
          chatIdentifier: CHASE,
          displayName: 'Chase Wu',
          participants: [{ address: 'Chase@Example.org' }],
        },
      ],
      attributedBody: [
        {
          string: 'hey Trav Bot',
          runs: [
            { range: [4, 8], attributes: { __kIMMentionConfirmedMention: 'trav.line@icloud.com' } },
          ],
        },
      ],
    });
    const out = r.redact(body) as { data: Record<string, unknown> };
    expect(shape(out)).toEqual(shape(body));
    const raw = JSON.stringify(out);
    for (const personal of [
      CHASE,
      'chase@example.org',
      'Chase',
      'Dean',
      'dinner',
      '84',
      'IMG_7781',
      'lisbon',
      'trav.line',
      'icloud',
    ]) {
      expect(raw.toLowerCase(), personal).not.toContain(personal.toLowerCase());
    }
    const d = out.data;
    // Letters x, digits 0, everything else kept (U+FFFC, @, €, punctuation); "trav" kept for mention checks.
    expect(d['text']).toBe(
      '￼@trav X xxxx €00 xxx xxxxxx x Xxxx, xxxx xx +00000000000 xx xxxxx@xxxxxxx.xxx',
    );
    expect((d['text'] as string).length).toBe(
      (body as { data: { text: string } }).data.text.length,
    );
    const handle = d['handle'] as Record<string, unknown>;
    // The first number met, mapped once (an E.164 placeholder is never re-mapped as a bare number).
    expect(handle['address']).toBe('+15550000001');
    expect(r.redact({ address: '6175550101', other: '+16175550101' })).toEqual({
      address: '1555000002', // same length as the 10-digit original
      other: '+15550000003',
    });
    const chat = (d['chats'] as Record<string, unknown>[])[0]!;
    // The DM guid's address is the same placeholder as the handle (the DM-sender check still lines up).
    expect(chat['guid']).toBe(`iMessage;-;${String(handle['address'])}`);
    expect(chat['chatIdentifier']).toBe(handle['address']);
    expect(chat['displayName']).toBe('Xxxxx Xx');
    // Numbered in the order met: the mention (attributedBody comes first) is user1.
    expect((chat['participants'] as Record<string, unknown>[])[0]!['address']).toBe(
      'user2@example.com',
    );
    const att = (d['attachments'] as Record<string, unknown>[])[0]!;
    expect(att['transferName']).toBe('attachment.HEIC');
    expect(att['mimeType']).toBe('image/heic');
    expect(att['guid']).toBe('at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B');
    const run = (
      (d['attributedBody'] as Record<string, unknown>[])[0]!['runs'] as Record<string, unknown>[]
    )[0]!;
    expect(run['range']).toEqual([4, 8]);
    expect((run['attributes'] as Record<string, unknown>)['__kIMMentionConfirmedMention']).toBe(
      'user1@example.com',
    );
    expect((d['attributedBody'] as Record<string, unknown>[])[0]!['string']).toBe('xxx Trav Xxx');
    // Numbers and booleans untouched; the same person in a second file is the same placeholder.
    expect(d['originalROWID']).toBe(52011);
    const again = r.redact(realShaped()) as { data: { handle: { address: string } } };
    expect(again.data.handle.address).toBe(handle['address']);
  });

  it('every fixture case still parses to the same kind of event after redaction, with no original number left', () => {
    const hooks = loadFixture(['relay', 'bluebubbles'], 'webhooks') as WebhookFixture;
    const r = createCaptureRedactor();
    for (const c of hooks.cases) {
      const red = r.redact(c.body);
      expect(shape(red), c.name).toEqual(shape(c.body));
      expect(
        bluebubblesVendor.parseWebhook(red).map((i) => i.kind),
        c.name,
      ).toEqual(c.expect.map((e) => e.kind));
      expect(JSON.stringify(red), c.name).not.toMatch(/\+1617555\d{4}/);
    }
  });

  it('server info: the Apple ID and local addresses are replaced; versions kept', () => {
    const r = createCaptureRedactor();
    const out = r.redact({
      status: 200,
      data: {
        computer_id: 'trav@Travs-Mac-mini',
        os_version: '15.4',
        server_version: '1.9.9',
        private_api: false,
        detected_icloud: 'trav.bot@icloud.com',
        detected_imessage: 'trav.bot@icloud.com',
        local_ipv4s: ['192.168.1.23', '127.0.0.1'],
        local_ipv6s: ['fe80::1c2b:3a4d'],
      },
    }) as { data: Record<string, unknown> };
    expect(out.data).toEqual({
      // "trav" is kept wherever it appears in text (mention checks); the rest is masked.
      computer_id: 'trav@Travx-Xxx-xxxx',
      os_version: '15.4',
      server_version: '1.9.9',
      private_api: false,
      detected_icloud: 'user1@example.com',
      detected_imessage: 'user1@example.com',
      local_ipv4s: ['192.0.2.1', '127.0.0.1'],
      local_ipv6s: ['2001:db8::1'],
    });
  });
});

// ------------------------------------------------------------------ recorder

describe('pnpm relay:record: the recorder stands in for Trav and saves redacted bodies', () => {
  let dir: string;
  let server: Server;
  let base: string;
  const saved: string[] = [];
  const refused: [number, string][] = [];
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'trav-capture-'));
    saved.length = 0;
    refused.length = 0;
    const handler = createCaptureRecorderHandler({
      secret: SECRET,
      dir,
      nowMs: () => 1_773_520_801_880,
      onSaved: (f) => saved.push(f),
      onRefused: (s, why) => refused.push([s, why]),
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    base = `http://127.0.0.1:${String(typeof addr === 'object' && addr !== null ? addr.port : 0)}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (query: string, body: string) =>
    fetch(`${base}/relay/webhook${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

  it('refuses to start without a URL-safe secret', () => {
    for (const secret of ['', 'a+b', 'x&y']) {
      expect(() => createCaptureRecorderHandler({ secret, dir, nowMs: () => 0 })).toThrow(
        /TRAV_RELAY_WEBHOOK_SECRET/,
      );
    }
  });

  it('saves nothing without the one right token; saves each delivery redacted, mode 0600', async () => {
    const body = JSON.stringify(realShaped({ text: 'Dean owes me 47' }));
    expect((await post('', body)).status).toBe(401);
    expect((await post('?token=nope', body)).status).toBe(401);
    expect((await post(`?token=${SECRET}&token=${SECRET}`, body)).status).toBe(401);
    expect(readdirSync(dir)).toEqual([]);
    expect((await post(`?token=${SECRET}`, 'not json')).status).toBe(400);
    expect((await post(`?token=${SECRET}`, body)).status).toBe(200);
    expect(
      (
        await post(
          `?token=${SECRET}`,
          JSON.stringify({ type: 'typing-indicator', data: { display: true, guid: CHAT } }),
        )
      ).status,
    ).toBe(200);
    expect(saved).toEqual([
      '1773520801880-0001-new-message.json',
      '1773520801880-0002-typing-indicator.json',
    ]);
    const file = join(dir, saved[0]!);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, 'utf8');
    for (const leak of ['Dean', 'owes', ' 47', CHASE, SECRET]) expect(text).not.toContain(leak);
    expect(text).toContain('"text": "Xxxx xxxx xx 00"');
    expect(refused.map(([s]) => s)).toEqual([401, 401, 401, 400]);
    // Health check for setup.
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it('a non-loopback Host is refused before anything is read', async () => {
    const handler = createCaptureRecorderHandler({ secret: SECRET, dir, nowMs: () => 0 });
    const req = Readable.from([Buffer.from('{}')]) as unknown as IncomingMessage;
    Object.assign(req, {
      method: 'POST',
      url: `/relay/webhook?token=${SECRET}`,
      headers: { host: 'evil.example.test' },
    });
    let status = 0;
    const res = {
      headersSent: false,
      set statusCode(s: number) {
        status = s;
      },
      setHeader() {},
      end() {},
    } as unknown as ServerResponse;
    await handler(req, res);
    expect(status).toBe(403);
    expect(readdirSync(dir)).toEqual([]);
  });
});

// ------------------------------------------------------------ check-capture

describe('pnpm relay:check-capture: what the real parser makes of each file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'trav-check-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prints parsed-as-what per file, or exactly which field failed', () => {
    const r = createCaptureRedactor();
    saveCapture(dir, r.redact(realShaped({ text: 'hi @trav' })), { nowMs: 1, seq: 1 });
    saveCapture(
      dir,
      r.redact(realShaped({ associatedMessageGuid: 'p:0/T', associatedMessageType: 'like' })),
      { nowMs: 1, seq: 2 },
    );
    saveCapture(dir, r.redact(realShaped({ handle: null })), { nowMs: 1, seq: 3 });
    saveCapture(dir, r.redact({ type: 'updated-message', data: {} }), { nowMs: 1, seq: 4 });
    saveCapture(dir, r.redact(realShaped({ isFromMe: true, handle: null })), { nowMs: 1, seq: 5 });
    writeFileSync(join(dir, '1-0006-unknown.json'), '{oops');
    writeFileSync(
      join(dir, SERVER_INFO_FILE),
      JSON.stringify({
        data: {
          server_version: '1.9.9',
          os_version: '15.4',
          private_api: false,
          helper_connected: false,
        },
      }),
    );
    const lines = checkCaptureDir(dir);
    expect(lines.map((l) => [l.file, l.ok, l.summary])).toEqual([
      [
        '1-0001-new-message.json',
        true,
        'new-message → message (group), text 8 chars, media: image/heic, service iMessage, no dateCreated (note: 1 attachment(s) not kept)',
      ],
      ['1-0002-new-message.json', true, 'new-message → tapback like (group)'],
      ['1-0003-new-message.json', false, 'new-message → FAILED: message.handle is missing'],
      [
        '1-0004-updated-message.json',
        true,
        'updated-message → ignored: bluebubbles updated-message',
      ],
      [
        '1-0005-new-message.json',
        true,
        "new-message → message (group), Trav's own echo, dropped, text 0 chars, media: image/heic, no dateCreated (note: 1 attachment(s) not kept)",
      ],
      ['1-0006-unknown.json', false, 'FAILED: not JSON'],
      [
        SERVER_INFO_FILE,
        true,
        'server info (not a webhook): server_version 1.9.9, os_version 15.4, private_api false, helper_connected false',
      ],
    ]);
    expect(captureTypeOf({ type: 'a b' })).toBe('unknown');
    expect(checkCaptureBody('x.json', { type: 'NEW MESSAGE; rm' })).toEqual({
      file: 'x.json',
      ok: false,
      summary: 'unknown → FAILED: webhook.type is malformed',
    });
  });

  it('fetchServerInfo reads the read-only status call through the guarded GET', async () => {
    const bb = await startFakeBlueBubblesServer({
      password: 'pw-not-real',
      serverInfo: { server_version: '1.9.9', detected_icloud: 'x@icloud.com' },
    });
    try {
      const get = createLiveGet({ origin: bb.origin, maxBytes: 4096, allowLoopbackHttp: true });
      const ok = await fetchServerInfo({ serverUrl: bb.origin, password: 'pw-not-real', get });
      expect(ok).toMatchObject({ ok: true, body: { data: { server_version: '1.9.9' } } });
      const bad = await fetchServerInfo({ serverUrl: bb.origin, password: 'wrong', get });
      expect(bad).toEqual({ ok: false, why: 'http_status 401' });
      expect(bb.hits().map((h) => `${h.method} ${h.path}`)).toEqual([
        'GET /api/v1/server/info',
        'GET /api/v1/server/info',
      ]);
    } finally {
      await bb.close();
    }
  });
});
