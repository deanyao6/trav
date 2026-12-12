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
import { startFakeBlueBubblesServer } from '../../testing/fakeBlueBubblesServer.js';
import { manualClock } from '../testing.js';
import {
  SERVER_INFO_FILE,
  captureTypeOf,
  checkCaptureBody,
  checkCaptureDir,
  createCaptureRedactor,
  fetchServerInfo,
  isNeverRecorded,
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
          vendorId: 'at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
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
    // updated-message is read (late attachments, T-229 r2), but never a 400.
    for (const data of [null, [], 'x']) {
      expect(bluebubblesVendor.parseWebhook({ type: 'updated-message', data })).toEqual([
        { kind: 'ignored', reason: 'bluebubbles updated-message' },
      ]);
    }
    for (const data of [{}, { guid: 1 }]) {
      expect(bluebubblesVendor.parseWebhook({ type: 'updated-message', data })).toEqual([
        { kind: 'ignored', reason: 'bluebubbles updated-message unreadable' },
      ]);
    }
    // Trav's own row updated (delivered, read) is never read.
    expect(
      bluebubblesVendor.parseWebhook({
        ...realShaped({ isFromMe: true }),
        type: 'updated-message',
      }),
    ).toEqual([{ kind: 'ignored', reason: 'bluebubbles updated-message' }]);
    // A member's row is read as an update of that message.
    expect(
      bluebubblesVendor.parseWebhook({ ...realShaped(), type: 'updated-message' })[0],
    ).toMatchObject({ kind: 'message', update: true, media: [{ mimeType: 'image/heic' }] });
  });

  it('fails closed on the type, the message guid, the chat guid and the sender handle', () => {
    const bad: [string, unknown][] = [
      ['no type', { data: {} }],
      ['numeric type', { type: 7, data: {} }],
      ['type with spaces', { type: 'NEW MESSAGE; rm', data: {} }],
      ['no guid', realShaped({ guid: null })],
      // (A member row whose handle is null is acked and ignored: see below.)
      ['chat without guid', realShaped({ chats: [{ guid: null, style: 43 }] })],
      ['chat guid neither kind', realShaped({ chats: [{ guid: 'weird', style: 45 }] })],
      ['no data', { type: 'new-message', data: null }],
    ];
    for (const [name, body] of bad) {
      expect(() => bluebubblesVendor.parseWebhook(body), name).toThrow(RelayPayloadError);
    }
    // T-229 r2: no sender (null, or a handle without an address): nobody to answer, ack and ignore.
    for (const handle of [null, { address: null }]) {
      expect(bluebubblesVendor.parseWebhook(realShaped({ handle }))).toEqual([
        { kind: 'ignored', reason: 'bluebubbles message without a sender handle' },
      ]);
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
    // A member's row with `handle: null`: a 200 and a diagnostic, never a 400.
    expect((await post(realShaped({ handle: null }))).status).toBe(200);
    expect(diags.at(-1)).toEqual({
      type: 'ignored',
      detail: 'bluebubbles message without a sender handle',
    });
    // A member's row without its chat is still refused.
    expect((await post(realShaped({ chats: [] }))).status).toBe(400);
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

describe('capture redaction: an allowlist, same structure, field names and types; no people', () => {
  it('replaces numbers, emails, text and names with same-shape placeholders, consistently across files', () => {
    const r = createCaptureRedactor();
    const body = realShaped({
      text: '￼@trav I paid €84 for dinner w Dean, call me +16175550102 or chase@example.org',
      subject: 'Chase',
      handle: { address: CHASE, service: 'iMessage', country: 'us' },
      chats: [
        {
          guid: `any;-;${CHASE}`,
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
    const out = r.redactWebhook(body) as { data: Record<string, unknown> };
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
      '"us"',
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
    expect(handle['address']).toBe('+15550000001');
    // Structural tokens kept: the parser and the check still see what the server sent.
    expect(handle['service']).toBe('iMessage');
    expect(handle['country']).toBe('xx');
    // Formatted or bare, the same number is the same placeholder.
    expect(r.redact({ address: '+1 (617) 555-0102' })).toEqual({ address: '+15550000001' });
    expect(r.redact({ address: '6175550101', handle: '+16175550101' })).toEqual({
      address: '1555000002', // same length as the 10-digit original
      handle: '+15550000003',
    });
    const chat = (d['chats'] as Record<string, unknown>[])[0]!;
    // The DM guid keeps its prefix (`any;-;` on newer macOS); its address is the handle's placeholder.
    expect(chat['guid']).toBe(`any;-;${String(handle['address'])}`);
    expect(chat['chatIdentifier']).toBe(handle['address']);
    expect(chat['style']).toBe(45);
    expect(chat['displayName']).toBe('Xxxxx Xx');
    // Numbered in the order met: the mention (attributedBody comes first) is user1.
    expect((chat['participants'] as Record<string, unknown>[])[0]!['address']).toBe(
      'user2@example.com',
    );
    const att = (d['attachments'] as Record<string, unknown>[])[0]!;
    expect(att['transferName']).toBe('attachment.HEIC');
    expect(att['mimeType']).toBe('image/heic');
    expect(att['uti']).toBe('public.heic');
    expect(att['guid']).toBe('at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B');
    // Attachment metadata: its shape only.
    expect(att['metadata']).toEqual({ size: { width: 0, height: 0 } });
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
    expect(d['isDelivered']).toBe(true);
    const again = r.redactWebhook(realShaped()) as { data: { handle: { address: string } } };
    expect(again.data.handle.address).toBe(handle['address']);
    // The group chat's guid and the message guid are plain tokens: kept.
    expect((again.data as unknown as { chats: { guid: string }[] }).chats[0]!.guid).toBe(CHAT);
  });

  it('"trav" is kept only as a whole word: Travis and travel are masked', () => {
    const r = createCaptureRedactor();
    expect(r.redact({ text: 'Travis loves travel, @trav knows. trav, Trav!' })).toEqual({
      text: 'Xxxxxx xxxxx xxxxxx, @trav xxxxx. trav, Trav!',
    });
    expect(r.redact({ text: 'travtrav trav_x xtrav' })).toEqual({
      text: 'xxxxxxxx xxxx_x xxxxx',
    });
  });

  it('a link preview, an edit history and link attributes: shapes and masks only, no names or URLs', () => {
    const r = createCaptureRedactor();
    const body = realShaped({
      text: 'https://www.airbnb.com/rooms/48213?guest=Dad',
      balloonBundleId: 'com.apple.messages.URLBalloonProvider',
      hasPayloadData: true,
      payloadData: [
        {
          $archiver: 'NSKeyedArchiver',
          $objects: [
            '$null',
            'Dean’s place in Lisbon · Hosted by Maria Silva',
            'https://www.airbnb.com/rooms/48213?guest=Dad',
            { 'NS.keys': [1, 2], 'NS.objects': [3, 4], $class: { CF$UID: 7 } },
          ],
          $top: { root: { CF$UID: 1 } },
          $version: 100000,
        },
      ],
      messageSummaryInfo: [
        {
          ec: { '0': [{ d: 1773520801.88, t: 'old text about Dad and Mom' }] },
          editedParts: [0],
          otr: { '0': { le: 12, lo: 0 } },
        },
      ],
      attributedBody: [
        {
          string: 'see you at Rua das Flores 12',
          runs: [
            {
              range: [0, 28],
              attributes: {
                __kIMLinkAttributeName: 'https://maps.apple.com/?address=Rua%20das%20Flores%2012',
                __kIMDataDetectedAttributeName: { address: 'Rua das Flores 12, Lisboa' },
                __kIMMessagePartAttributeName: 0,
              },
            },
          ],
        },
      ],
      chats: [
        {
          guid: 'any;+;chat640219872311',
          style: 43,
          chatIdentifier: 'chat640219872311',
          displayName: 'Dad + me',
          participants: [{ address: '+1 (617) 555-0123' }],
        },
      ],
    });
    const out = r.redactWebhook(body) as { data: Record<string, unknown> };
    const raw = JSON.stringify(out);
    for (const leak of [
      'airbnb',
      'Maria',
      'Silva',
      'Lisbon',
      'Lisboa',
      'Flores',
      'maps.apple',
      'Dad',
      'Mom',
      '48213',
      '617',
      '0123',
      'Hosted',
    ]) {
      expect(raw, leak).not.toContain(leak);
    }
    const d = out.data;
    // payloadData and messageSummaryInfo: key names and types only.
    expect(d['payloadData']).toEqual([
      {
        $archiver: '',
        $objects: ['', '', '', { 'NS.keys': [0, 0], 'NS.objects': [0, 0], $class: { CF$UID: 0 } }],
        $top: { root: { CF$UID: 0 } },
        $version: 0,
      },
    ]);
    expect(d['messageSummaryInfo']).toEqual([
      { ec: { '0': [{ d: 0, t: '' }] }, editedParts: [0], otr: { '0': { le: 0, lo: 0 } } },
    ]);
    // A link attribute's URL and a detected address are masked like any text.
    const attrs = (d['attributedBody'] as { runs: { attributes: Record<string, unknown> }[] }[])[0]!
      .runs[0]!.attributes;
    expect(attrs['__kIMLinkAttributeName']).toBe(
      'xxxxx://xxxx.xxxxx.xxx/?xxxxxxx=Xxx%00xxx%00Xxxxxx%0000',
    );
    expect(attrs['__kIMDataDetectedAttributeName']).toEqual({
      address: 'Xxx xxx Xxxxxx 00, Xxxxxx',
    });
    expect(attrs['__kIMMessagePartAttributeName']).toBe(0);
    // Kept: the balloon's bundle id (it says "link preview"), the group guid's prefix.
    expect(d['balloonBundleId']).toBe('com.apple.messages.URLBalloonProvider');
    const chat = (d['chats'] as Record<string, unknown>[])[0]!;
    expect(chat['guid']).toBe('any;+;chat640219872311');
    expect((chat['participants'] as Record<string, unknown>[])[0]!['address']).toBe('+15550000002');
    // Still the same event to the parser.
    expect(bluebubblesVendor.parseWebhook(out)[0]).toMatchObject({ kind: 'message' });
  });

  it('numbers: coordinates and phone-like integers in unknown fields become 0; times, row ids and sizes stay', () => {
    const r = createCaptureRedactor();
    expect(
      r.redact({
        dateCreated: 1773520801880,
        originalROWID: 52011,
        totalBytes: 2481152,
        latitude: 38.7139,
        lng: -9.1394,
        callerNumber: 16175550102,
        someRatio: 0.123456,
        partCount: 1,
        error: 0,
      }),
    ).toEqual({
      dateCreated: 1773520801880,
      originalROWID: 52011,
      totalBytes: 2481152,
      latitude: 0,
      lng: 0,
      // Unknown keys are their shape (T-229 r3); their numbers are still zeroed.
      xxxxxxXxxxxx: 0,
      xxxxXxxxx: 0,
      partCount: 1,
      error: 0,
    });
  });

  it("T-229 r3: the allowlist's kept values must have their key's shape; phone-length digit runs, names and unknown keys are masked", () => {
    const r = createCaptureRedactor();
    const out = r.redact({
      kind: { type: '+16175550123' },
      service: '+16175550123',
      uti: 'Robert',
      mimeType: 'dad@example.com',
      balloonBundleId: 'Robert Smith',
      associatedMessageType: 'Robert',
      tempGuid: 'dad.smith-uuid',
      groupId: 'Robert-Smith',
      guid: 'A16175550123',
      originalGuid: 'at_0_6175550123',
      handleId: 6175550123,
      otherHandle: 16175550123,
      'Robert Smith': 'x',
      '+16175550123': 1,
      server_version: 'Roberts Mac 1.2',
      os_version: '6175550123',
    }) as Record<string, unknown>;
    const raw = JSON.stringify(out);
    for (const leak of ['617', '555', 'Robert', 'Smith', 'dad', 'Mac']) {
      expect(raw, leak).not.toContain(leak);
    }
    expect(out).toEqual({
      xxxx: { type: '+00000000000' },
      service: '+00000000000',
      uti: 'Xxxxxx',
      mimeType: 'xxx@xxxxxxx.xxx',
      balloonBundleId: 'Xxxxxx Xxxxx',
      associatedMessageType: 'Xxxxxx',
      tempGuid: 'xxx.xxxxx-xxxx',
      groupId: 'Xxxxxx-Xxxxx',
      guid: 'X00000000000',
      originalGuid: 'xx_0_0000000000',
      handleId: 0,
      otherHandle: 0,
      'Xxxxxx Xxxxx': 'x',
      '+00000000000': 1,
      server_version: '1.2',
      os_version: '0000000000',
    });
    // Two unknown keys with the same shape both survive.
    expect(r.redact({ Ann: 'a', Bob: 'b' })).toEqual({ Xxx: 'x', 'Xxx~2': 'x' });
    // The expected shapes are still kept as the server sent them.
    const kept = {
      type: 'new-message',
      service: 'SMS',
      uti: 'com.apple.coreaudio-format',
      mimeType: 'image/heic',
      balloonBundleId: 'com.apple.messages.URLBalloonProvider',
      expressiveSendStyleId: 'com.apple.MobileSMS.expressivesend.impact',
      associatedMessageType: '-love',
      tempGuid: 'temp-1a2b3c4d',
      groupId: '5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
      guid: 'B10EB0B5-6F1A-4A00-8000-000000000001',
      originalGuid: 'at_0_5B7A0F3C-1D2E-4F60-9A1B-2C3D4E5F6A7B',
      associatedMessageGuid: 'p:0/B10EB0B5-6F1A-4A00-8000-0000000000A2',
      chatIdentifier: 'chat640219872311',
      dateCreated: 1773520801880,
      totalBytes: 24811520,
      server_version: '1.9.9',
    };
    expect(r.redact(kept)).toEqual(kept);
  });

  it('Find My and FaceTime events are never recorded; any other event keeps its shape only', () => {
    const r = createCaptureRedactor();
    const findmy = {
      type: 'new-findmy-location',
      data: [
        {
          handle: 'dad@icloud.com',
          coordinates: [38.7139, -9.1394],
          long_address: 'Rua das Flores 12, 1200-195 Lisboa, Portugal',
          short_address: 'Lisboa',
          last_updated: 1773520801880,
        },
      ],
    };
    const facetime = {
      type: 'incoming-facetime',
      data: JSON.stringify({ caller: 'Dad', handle: { address: '+16175550123' } }),
    };
    expect(r.redactWebhook(findmy)).toBeUndefined();
    expect(r.redactWebhook(facetime)).toBeUndefined();
    expect(
      r.redactWebhook({ type: 'ft-call-status-changed', data: { handle: 'x' } }),
    ).toBeUndefined();
    expect(isNeverRecorded(findmy)).toBe(true);
    expect(isNeverRecorded({ type: 'new-message' })).toBe(false);
    // Any other event: shape only, its type kept so the check can name it.
    const typing = r.redactWebhook({
      type: 'group-name-change',
      data: { guid: CHAT, newName: 'Dad’s 60th 🎉', participants: ['+16175550123'] },
    });
    expect(typing).toEqual({
      type: 'group-name-change',
      data: { guid: '', newName: '', participants: [''] },
    });
    expect(r.redactWebhook({ type: 'a b; rm', data: { x: 'Dad' } })).toEqual({
      type: '',
      data: { x: '' },
    });
  });

  it('every fixture case still parses to the same kind of event after redaction, with no original number left', () => {
    const hooks = loadFixture(['relay', 'bluebubbles'], 'webhooks') as WebhookFixture;
    const r = createCaptureRedactor();
    for (const c of hooks.cases) {
      const red = r.redactWebhook(c.body);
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
      // "trav" is kept as a whole word only (mention checks); "Travs" is masked.
      computer_id: 'trav@Xxxxx-Xxx-xxxx',
      os_version: '15.4',
      server_version: '1.9.9',
      private_api: false,
      detected_icloud: 'user1@example.com',
      detected_imessage: 'user1@example.com',
      local_ipv4s: ['000.000.0.00', '000.0.0.0'],
      local_ipv6s: ['xx00::0x0x:0x0x'],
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
    saveCapture(dir, r.redactWebhook(realShaped({ text: 'hi @trav' })), { nowMs: 1, seq: 1 });
    saveCapture(
      dir,
      r.redactWebhook(
        realShaped({ associatedMessageGuid: 'p:0/T', associatedMessageType: 'like' }),
      ),
      { nowMs: 1, seq: 2 },
    );
    saveCapture(dir, r.redactWebhook(realShaped({ handle: null })), { nowMs: 1, seq: 3 });
    saveCapture(dir, r.redactWebhook({ type: 'updated-message', data: {} }), { nowMs: 1, seq: 4 });
    saveCapture(dir, r.redactWebhook(realShaped({ isFromMe: true, handle: null })), {
      nowMs: 1,
      seq: 5,
    });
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
      [
        '1-0003-new-message.json',
        true,
        'new-message → ignored: bluebubbles message without a sender handle',
      ],
      [
        '1-0004-updated-message.json',
        true,
        'updated-message → ignored: bluebubbles updated-message unreadable',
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
