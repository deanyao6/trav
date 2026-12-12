/**
 * T-229 r2: what a real BlueBubbles server may do that the reconstructed
 * fixtures did not show, through the relay core:
 *
 * - a photo reported only later (`updated-message` with attachments the
 *   first `new-message` lacked): delivered once, as an attachments-only
 *   follow-up, never the words again;
 * - a photo still downloading holds back only its own chat;
 * - a DM goes to the exact chat guid the member's own DM came in on
 *   (`any;-;…` on newer macOS);
 * - a timed-out send is never retried where it could go out twice.
 */
import { describe, expect, it } from 'vitest';
import type { Attachment, InboundEvent, InboundMessage } from '../../interfaces/channel.js';
import { createMockRelay } from '../../mock/relay/index.js';
import type { SignedWebhook } from '../../mock/relay/index.js';
import { mockQrDataUrl } from '../../mock/tickets/qr.js';
import { dmMsg, groupMsg, manualClock, ticketCard } from '../testing.js';
import {
  BLUEBUBBLES_ATTACHMENT_TIMEOUT_MS,
  BLUEBUBBLES_TEXT_TIMEOUT_MS,
  MOCK_RELAY_KEY,
  MOCK_RELAY_LINE,
  MOCK_RELAY_SECRET,
  createLiveRelayTransport,
} from './config.js';
import type { RelayChannelOptions, RelayDiagnostic, RelayDmChatStore } from './core.js';
import {
  RelayTimeoutError,
  createMemoryDmChatStore,
  createMemorySeenStore,
  createRelayChannel,
} from './core.js';
import { createMemoryMediaHost } from './media.js';
import type { RelayTransport } from './types.js';
import { blueBubblesChatGuid, bluebubblesVendor } from './vendors/index.js';

const NOW = '2026-03-14T21:40:00+01:00';
const CHAT = 'iMessage;+;chat640219872311';
const DEAN = '+16175550101';
const CHASE = '+16175550102';
const CONTACTS = [
  { handle: 'h_dean', address: DEAN, displayName: 'Dean', memberId: 'mem_dean' },
  { handle: 'h_chase', address: CHASE, displayName: 'Chase', memberId: 'mem_chase' },
];

function setup(
  extra: Partial<RelayChannelOptions> = {},
  wrap?: (t: RelayTransport) => RelayTransport,
) {
  const clock = manualClock(NOW);
  const media = createMemoryMediaHost();
  const chats = [{ chatId: CHAT, participants: [DEAN, CHASE] }];
  const mock = createMockRelay({ vendor: 'bluebubbles', clock, media, chats });
  const events: InboundEvent[] = [];
  const diags: RelayDiagnostic[] = [];
  const relay = createRelayChannel({
    vendor: bluebubblesVendor,
    transport: wrap ? wrap(mock.transport) : mock.transport,
    auth: { apiKey: MOCK_RELAY_KEY, apiSecret: MOCK_RELAY_KEY },
    webhookSecret: MOCK_RELAY_SECRET,
    line: MOCK_RELAY_LINE,
    clock,
    contacts: CONTACTS,
    chats,
    media,
    sleep: async () => undefined,
    onDiagnostic: (d) => diags.push(d),
    ...extra,
  });
  relay.onEvent((e) => {
    events.push(e);
  });
  const deliver = async (hook: SignedWebhook): Promise<number> => {
    const out = await relay.handleWebhook(hook);
    await out.delivered;
    return out.status;
  };
  return { clock, mock, relay, events, diags, deliver };
}

/** The same webhook, rewritten: another event type, other attachments, another chat guid. */
function rewrite(
  hook: SignedWebhook,
  change: { type?: string; attachments?: unknown[]; chatGuid?: string; isFromMe?: boolean },
): SignedWebhook {
  const body = JSON.parse(hook.rawBody) as {
    type: string;
    data: { attachments: unknown[]; chats: { guid: string }[]; isFromMe: boolean };
  };
  if (change.type !== undefined) body.type = change.type;
  if (change.attachments !== undefined) body.data.attachments = change.attachments;
  if (change.chatGuid !== undefined) body.data.chats[0]!.guid = change.chatGuid;
  if (change.isFromMe !== undefined) body.data.isFromMe = change.isFromMe;
  return { ...hook, rawBody: JSON.stringify(body) };
}

const photoRow = (guid: string) => ({
  originalROWID: 900,
  guid,
  uti: 'public.jpeg',
  mimeType: 'image/jpeg',
  transferName: 'IMG_0420.HEIC',
  hideAttachment: false,
});

const messages = (events: readonly InboundEvent[]): InboundMessage[] =>
  events.filter((e): e is InboundMessage => e.type === 'message');

describe('updated-message: a photo the first report lacked is delivered once, never the words again', () => {
  it('the late photo is an attachments-only follow-up; the same update again, or a read receipt, is nothing', async () => {
    const t = setup();
    const hook = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: CHASE,
      text: '@trav dinner receipt, i paid',
      vendorMessageId: 'LATE-1',
    });
    expect(await t.deliver(hook)).toBe(200);
    expect(messages(t.events)).toHaveLength(1);
    expect(messages(t.events)[0]!.attachments).toEqual([]);

    const update = rewrite(hook, {
      type: 'updated-message',
      attachments: [photoRow('at_0_LATE-1')],
    });
    expect(await t.deliver(update)).toBe(200);
    const all = messages(t.events);
    expect(all).toHaveLength(2);
    const followUp = all[1]!;
    expect(followUp).toMatchObject({
      conversationId: CHAT,
      lane: 'group',
      sender: 'h_chase',
      text: '',
      attachmentFollowUp: true,
      // The original was addressed to Trav ("@trav"): so is its photo.
      platformMention: true,
      messageId: 'LATE-1/at_0_LATE-1',
    });
    expect(followUp.attachments).toEqual([
      {
        kind: 'image',
        mimeType: 'image/jpeg',
        uri: 'https://bluebubbles.mock-relay.invalid/api/v1/attachment/at_0_LATE-1/download',
        fileName: 'IMG_0420.HEIC',
      },
    ]);

    // The same update redelivered (BlueBubbles re-sends), and a later read receipt: nothing.
    expect(await t.deliver(update)).toBe(200);
    expect(await t.deliver(rewrite(hook, { type: 'updated-message' }))).toBe(200);
    expect(messages(t.events)).toHaveLength(2);
    expect(t.diags.filter((d) => d.type === 'ignored').map((d) => d.detail)).toEqual([
      'update without new attachments',
      'update without new attachments',
    ]);
  });

  it('a photo the first report already had is never delivered twice; an update of an unseen message waits for its own report', async () => {
    const t = setup();
    const hook = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'dinner',
      vendorMessageId: 'HAD-1',
      attachments: [{ kind: 'image', mimeType: 'image/jpeg', uri: 'IMG_1.jpg' }],
    });
    await t.deliver(hook);
    expect(messages(t.events)).toHaveLength(1);
    expect(messages(t.events)[0]!.attachments).toHaveLength(1);
    await t.deliver(rewrite(hook, { type: 'updated-message' }));
    expect(messages(t.events)).toHaveLength(1);

    // An update for a message never seen: nothing yet; its own new-message carries everything.
    const unseen = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'lunch',
      vendorMessageId: 'UNSEEN-1',
    });
    const early = rewrite(unseen, {
      type: 'updated-message',
      attachments: [photoRow('at_0_UNSEEN-1')],
    });
    await t.deliver(early);
    expect(messages(t.events)).toHaveLength(1);
    expect(t.diags).toContainEqual({ type: 'ignored', detail: 'update of an unseen message' });
    await t.deliver(rewrite(unseen, { attachments: [photoRow('at_0_UNSEEN-1')] }));
    expect(messages(t.events)).toHaveLength(2);
    expect(messages(t.events)[1]!.attachments).toHaveLength(1);
    // ...and that update arriving again later adds nothing.
    await t.deliver(early);
    expect(messages(t.events)).toHaveLength(2);
  });

  it('a follow-up is addressed only if the original was ("Travis" is not Trav); Trav\'s own rows are never read', async () => {
    const t = setup();
    const hook = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'Travis sent the travel pics',
      vendorMessageId: 'PLAIN-1',
    });
    await t.deliver(hook);
    await t.deliver(
      rewrite(hook, { type: 'updated-message', attachments: [photoRow('at_0_PLAIN-1')] }),
    );
    const followUp = messages(t.events)[1]!;
    expect(followUp.attachmentFollowUp).toBe(true);
    expect(followUp.platformMention).toBeUndefined();

    const own = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'x',
      vendorMessageId: 'OWN-1',
    });
    await t.deliver(
      rewrite(own, {
        type: 'updated-message',
        isFromMe: true,
        attachments: [photoRow('at_0_OWN-1')],
      }),
    );
    expect(messages(t.events)).toHaveLength(2);
  });

  it('dedupe survives a restart: the persisted seen store already knows the photo', async () => {
    const seen = createMemorySeenStore();
    const a = setup({ seen });
    const hook = await a.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: CHASE,
      text: '@trav',
      vendorMessageId: 'RESTART-1',
    });
    await a.deliver(hook);
    const update = rewrite(hook, {
      type: 'updated-message',
      attachments: [photoRow('at_0_RESTART-1')],
    });
    await a.deliver(update);
    expect(messages(a.events)).toHaveLength(2);
    const b = setup({ seen });
    await b.deliver(hook);
    await b.deliver(update);
    expect(b.events).toEqual([]);
  });
});

describe('a photo still downloading holds back only its own chat', () => {
  it("another chat's message goes ahead; the photo's own chat stays in order", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup({
      resolveInboundMedia: async (a: Attachment) => {
        await gate;
        return a;
      },
    });
    const photo = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: CHASE,
      text: '@trav',
      vendorMessageId: 'SLOW-1',
      attachments: [{ kind: 'image', mimeType: 'image/jpeg', uri: 'IMG_2.jpg' }],
    });
    const after = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'and the tip was 10',
      vendorMessageId: 'SLOW-2',
    });
    const dm = await t.mock.memberMessage({
      chat: { kind: 'dm', address: DEAN },
      from: DEAN,
      text: 'what do i owe',
      vendorMessageId: 'FAST-DM',
    });
    const p1 = await t.relay.handleWebhook(photo);
    const p2 = await t.relay.handleWebhook(after);
    const p3 = await t.relay.handleWebhook(dm);
    await p3.delivered;
    // The DM went through while the group's photo is still downloading.
    expect(messages(t.events).map((m) => m.messageId)).toEqual(['FAST-DM']);
    release();
    await Promise.all([p1.delivered, p2.delivered]);
    expect(messages(t.events).map((m) => m.messageId)).toEqual(['FAST-DM', 'SLOW-1', 'SLOW-2']);
  });

  it('handlers still never run two at a time', async () => {
    let running = 0;
    let most = 0;
    const t = setup();
    t.relay.onEvent(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    });
    const hooks = await Promise.all(
      ['A', 'B', 'C'].map((id, i) =>
        t.mock.memberMessage({
          chat: i === 0 ? { kind: 'group', chatId: CHAT } : { kind: 'dm', address: DEAN },
          from: DEAN,
          text: id,
          vendorMessageId: `SER-${id}`,
        }),
      ),
    );
    const outs = await Promise.all(hooks.map((h) => t.relay.handleWebhook(h)));
    await Promise.all(outs.map((o) => o.delivered));
    expect(most).toBe(1);
  });
});

describe("a DM goes to the exact thread the member's own DM came in on", () => {
  it('an `any;-;` DM guid is remembered (in the store passed in) and used; the group is untouched', async () => {
    const store: RelayDmChatStore & { sets: [string, string][] } = Object.assign(
      createMemoryDmChatStore(),
      { sets: [] as [string, string][] },
    );
    const inner = createMemoryDmChatStore();
    store.get = (a) => inner.get(a);
    store.set = (a, g) => {
      store.sets.push([a, g]);
      inner.set(a, g);
    };
    const t = setup({ dmChats: store });
    // Before Dean writes: the rebuilt guid.
    await t.relay.sendDirect('h_dean', dmMsg('mem_dean', 'hi dean'));
    const hook = await t.mock.memberMessage({
      chat: { kind: 'dm', address: DEAN },
      from: DEAN,
      text: 'what do i owe',
      vendorMessageId: 'DM-ANY-1',
    });
    await t.deliver(rewrite(hook, { chatGuid: `any;-;${DEAN}` }));
    expect(messages(t.events)[0]).toMatchObject({ lane: 'dm', conversationId: 'dm:h_dean' });
    expect(store.sets).toEqual([[DEAN, `any;-;${DEAN}`]]);
    await t.relay.sendDirect('h_dean', dmMsg('mem_dean', 'you owe chase €12'));
    await t.relay.sendGroup(CHAT, groupMsg('morning all'));
    const guids = t.mock
      .requests()
      .map((r) => (r.body as { chatGuid?: string } | undefined)?.chatGuid);
    expect(guids).toEqual([`iMessage;-;${DEAN}`, `any;-;${DEAN}`, CHAT]);
  });

  it("a remembered guid that names another address is never used (the DM can't go astray)", () => {
    expect(blueBubblesChatGuid({ kind: 'dm', address: DEAN, vendorChatId: `any;-;${CHASE}` })).toBe(
      `iMessage;-;${DEAN}`,
    );
    expect(blueBubblesChatGuid({ kind: 'dm', address: DEAN, vendorChatId: CHAT })).toBe(
      `iMessage;-;${DEAN}`,
    );
    expect(
      blueBubblesChatGuid({
        kind: 'dm',
        address: 'Dad@Example.com',
        vendorChatId: 'any;-;dad@example.com',
      }),
    ).toBe('any;-;dad@example.com');
  });
});

describe('a timed-out send is never retried where it could go out twice', () => {
  it('text: one try, a final (not retryable) failure', async () => {
    let calls = 0;
    const t = setup({}, () => async () => {
      calls += 1;
      throw new RelayTimeoutError();
    });
    const r = await t.relay.sendGroup(CHAT, groupMsg('hello'));
    expect(r).toMatchObject({ ok: false, error: { retryable: false } });
    expect(calls).toBe(1);
    expect(t.diags).toContainEqual({ type: 'send_failed', detail: 'bluebubbles: timeout' });
  });

  it('a QR upload that timed out is not re-sent either: the message is sent, degraded', async () => {
    const calls = { uploads: 0, texts: 0 };
    const t = setup({}, (inner) => async (req) => {
      if (req.form !== undefined) {
        calls.uploads += 1;
        throw new RelayTimeoutError();
      }
      calls.texts += 1;
      return inner(req);
    });
    const msg = dmMsg('mem_dean', 'your razzmatazz ticket for tonight 🎟️', {
      card: ticketCard('mem_dean'),
      images: [{ url: mockQrDataUrl('TRAV-MOCK-TICKET|dean'), alt: 'QR code' }],
    });
    const r = await t.relay.sendDirect('h_dean', msg);
    expect(r).toMatchObject({ ok: true, value: { degraded: true, missingImages: 1 } });
    expect(calls).toEqual({ uploads: 1, texts: 1 });
  });

  it('the live transport turns an expired request into RelayTimeoutError; uploads get the longer wait', async () => {
    const hang = (init: { signal?: AbortSignal }, ms: number) =>
      new Promise<{ status: number; headers: { forEach(): void }; text(): Promise<string> }>(
        (resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ status: 200, headers: { forEach() {} }, text: async () => '{}' }),
            ms,
          );
          init.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('aborted', 'TimeoutError'));
          });
        },
      );
    const transport = createLiveRelayTransport({
      origin: 'https://relay.example.test',
      fetch: (_url, init) => hang(init, 60),
      timeoutMs: 15,
      formTimeoutMs: 1_000,
    });
    await expect(
      transport({ method: 'POST', url: 'https://relay.example.test/a', headers: {}, body: {} }),
    ).rejects.toBeInstanceOf(RelayTimeoutError);
    await expect(
      transport({
        method: 'POST',
        url: 'https://relay.example.test/a',
        headers: {},
        form: { fields: { a: 'b' }, files: [] },
      }),
    ).resolves.toMatchObject({ status: 200 });
    // A network error is not a timeout (the core may retry 429/503-safe cases only).
    const broken = createLiveRelayTransport({
      origin: 'https://relay.example.test',
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(
      broken({ method: 'POST', url: 'https://relay.example.test/a', headers: {}, body: {} }),
    ).rejects.toBeInstanceOf(TypeError);
    // BlueBubbles waits for the row (text) and the file (upload).
    expect(BLUEBUBBLES_TEXT_TIMEOUT_MS).toBe(30_000);
    expect(BLUEBUBBLES_ATTACHMENT_TIMEOUT_MS).toBe(60_000);
  });
});
