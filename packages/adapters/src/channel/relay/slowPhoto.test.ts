/**
 * T-229 r4: text never waits behind a slow photo. On a virtual clock (fake
 * timers): the relay core with the real BlueBubbles resolver and, for the
 * budget, the real `createLiveGet` over a fake `fetch`.
 *
 * - a text right after a slow photo reaches the handler within about 3 s and
 *   before the photo; the photo then arrives once, with its caption;
 * - one 30 s budget per file, fetch timeouts and the 400 fallback included;
 * - an unavailable photo is retried from `updated-message` reports at most
 *   twice in all (across a restart too), then it is done.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, InboundEvent, InboundMessage } from '../../interfaces/channel.js';
import { createMockRelay } from '../../mock/relay/index.js';
import type { SignedWebhook } from '../../mock/relay/index.js';
import { manualClock } from '../testing.js';
import type { DownloadFetchLike, LiveGet } from './config.js';
import { MOCK_RELAY_KEY, MOCK_RELAY_LINE, MOCK_RELAY_SECRET, createLiveGet } from './config.js';
import type { RelayChannelOptions, RelayDiagnostic } from './core.js';
import {
  RELAY_MEDIA_HOLD_MS,
  RELAY_UNAVAILABLE_UPDATE_RETRIES,
  createMemorySeenStore,
  createRelayChannel,
} from './core.js';
import { INBOUND_MEDIA_BUDGET_MS, createBlueBubblesInboundMedia } from './attachments.js';
import { createMemoryMediaHost } from './media.js';
import { bluebubblesVendor } from './vendors/index.js';

const NOW = '2026-03-14T21:40:00+01:00';
const CHAT = 'iMessage;+;chat640219872311';
const DEAN = '+16175550101';
const DAD = '+16175550102';
const CONTACTS = [
  { handle: 'h_dean', address: DEAN, displayName: 'Dean', memberId: 'mem_dean' },
  { handle: 'h_dad', address: DAD, displayName: 'Dad', memberId: 'mem_dad' },
];
const ORIGIN = 'https://bluebubbles.mock-relay.invalid';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF\0r')]);

const dirs: string[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const messages = (events: readonly InboundEvent[]): InboundMessage[] =>
  events.filter((e): e is InboundMessage => e.type === 'message');

const photoRow = (guid: string) => ({
  originalROWID: 900,
  guid,
  uti: 'public.jpeg',
  mimeType: 'image/jpeg',
  transferName: 'IMG_0420.HEIC',
  hideAttachment: false,
});

function rewrite(
  hook: SignedWebhook,
  change: { type?: string; attachments?: unknown[] },
): SignedWebhook {
  const body = JSON.parse(hook.rawBody) as { type: string; data: { attachments: unknown[] } };
  if (change.type !== undefined) body.type = change.type;
  if (change.attachments !== undefined) body.data.attachments = change.attachments;
  return { ...hook, rawBody: JSON.stringify(body) };
}

/** The real resolver over `get`, on the fake clock (default sleep: a faked timer). */
function resolverOver(get: LiveGet, sleep?: (ms: number) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t229r4-'));
  dirs.push(dir);
  return createBlueBubblesInboundMedia({
    serverUrl: ORIGIN,
    password: 'not-a-real-password',
    dir,
    now: () => Date.now(),
    monotonicMs: () => Date.now(),
    get,
    ...(sleep !== undefined ? { sleep } : {}),
  });
}

function setup(resolveInboundMedia: RelayChannelOptions['resolveInboundMedia'], extra = {}) {
  const clock = manualClock(NOW);
  const media = createMemoryMediaHost();
  const chats = [{ chatId: CHAT, participants: [DEAN, DAD] }];
  const mock = createMockRelay({ vendor: 'bluebubbles', clock, media, chats });
  const events: { event: InboundEvent; at: number }[] = [];
  const diags: RelayDiagnostic[] = [];
  const relay = createRelayChannel({
    vendor: bluebubblesVendor,
    transport: mock.transport,
    auth: { apiKey: MOCK_RELAY_KEY, apiSecret: MOCK_RELAY_KEY },
    webhookSecret: MOCK_RELAY_SECRET,
    line: MOCK_RELAY_LINE,
    clock,
    contacts: CONTACTS,
    chats,
    media,
    sleep: async () => undefined,
    onDiagnostic: (d) => diags.push(d),
    ...(resolveInboundMedia !== undefined ? { resolveInboundMedia } : {}),
    ...extra,
  });
  relay.onEvent((event) => {
    events.push({ event, at: Date.now() });
  });
  const msgs = () => messages(events.map((e) => e.event));
  return { mock, relay, events, diags, msgs };
}

const guidOf = (url: string): string =>
  decodeURIComponent(/attachment\/([^/]+)\/download/.exec(url)![1]!);

describe("T-229 r4: Dean's text right after Dad's slow photo", () => {
  it('reaches the handler within about 3 s and before the photo; the photo is read once, with its caption', async () => {
    const start = Date.now();
    const gets: number[] = [];
    // The server has the file only 14 s in (an iPhone transfer still finishing).
    const get: LiveGet = async (url) => {
      expect(guidOf(url)).toBe('at_0_SLOW-1');
      gets.push(Date.now() - start);
      return Date.now() - start >= 14_000
        ? { ok: true, bytes: JPEG }
        : { ok: false, reason: 'http_status', status: 404 };
    };
    const t = setup(resolverOver(get));
    const photo = rewrite(
      await t.mock.memberMessage({
        chat: { kind: 'group', chatId: CHAT },
        from: DAD,
        text: 'dinner, i paid',
        vendorMessageId: 'SLOW-1',
      }),
      { attachments: [photoRow('at_0_SLOW-1')] },
    );
    const text = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: '@trav how much so far',
      vendorMessageId: 'TEXT-1',
    });
    const p1 = await t.relay.handleWebhook(photo);
    await vi.advanceTimersByTimeAsync(200);
    const p2 = await t.relay.handleWebhook(text);

    await vi.advanceTimersByTimeAsync(RELAY_MEDIA_HOLD_MS);
    expect(t.msgs().map((m) => m.messageId)).toEqual(['TEXT-1']);
    expect(t.events[0]!.at - start).toBeLessThanOrEqual(RELAY_MEDIA_HOLD_MS + 50);
    await p2.delivered;
    expect(t.diags).toContainEqual({
      type: 'attachment_waiting',
      detail: 'still downloading; chat released',
    });

    // The download keeps going in the background and settles at 15 s (tries at 0, 1, 3, 7, 15).
    await vi.advanceTimersByTimeAsync(20_000);
    await p1.delivered;
    expect(gets).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
    const all = t.msgs();
    expect(all.map((m) => m.messageId)).toEqual(['TEXT-1', 'SLOW-1']);
    // Its words had not gone out: the message as it was, caption and photo together.
    expect(all[1]).toMatchObject({ text: 'dinner, i paid', sender: 'h_dad' });
    expect(all[1]!.attachmentFollowUp).toBeUndefined();
    expect(all[1]!.attachments).toHaveLength(1);
    expect(all[1]!.attachments[0]!.unreadable).toBeUndefined();

    // Read and delivery receipts for it: nothing more, no download.
    for (let i = 0; i < 3; i += 1) {
      const out = await t.relay.handleWebhook(rewrite(photo, { type: 'updated-message' }));
      await out.delivered;
    }
    expect(t.msgs()).toHaveLength(2);
    expect(gets).toHaveLength(5);
  });

  it('a photo that settles inside the hold keeps the chat in order (photo first)', async () => {
    let tries = 0;
    const get: LiveGet = async () => {
      tries += 1;
      return tries >= 2 ? { ok: true, bytes: JPEG } : { ok: false, reason: 'network' };
    };
    const t = setup(resolverOver(get));
    const photo = rewrite(
      await t.mock.memberMessage({
        chat: { kind: 'group', chatId: CHAT },
        from: DAD,
        text: '',
        vendorMessageId: 'QUICK-1',
      }),
      { attachments: [photoRow('at_0_QUICK-1')] },
    );
    const text = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      text: 'nice',
      vendorMessageId: 'TEXT-2',
    });
    const p1 = await t.relay.handleWebhook(photo);
    const p2 = await t.relay.handleWebhook(text);
    await vi.advanceTimersByTimeAsync(1_500);
    await Promise.all([p1.delivered, p2.delivered]);
    expect(t.msgs().map((m) => m.messageId)).toEqual(['QUICK-1', 'TEXT-2']);
    expect(t.diags.some((d) => d.type === 'attachment_waiting')).toBe(false);
  });

  it('a late photo of an updated-message stays a photo-only follow-up', async () => {
    const start = Date.now();
    const get: LiveGet = async () =>
      Date.now() - start >= 6_000
        ? { ok: true, bytes: JPEG }
        : { ok: false, reason: 'http_status', status: 503 };
    const t = setup(resolverOver(get));
    const hook = await t.mock.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: DAD,
      text: '@trav lunch receipt',
      vendorMessageId: 'UPD-1',
    });
    await (
      await t.relay.handleWebhook(hook)
    ).delivered;
    const update = await t.relay.handleWebhook(
      rewrite(hook, { type: 'updated-message', attachments: [photoRow('at_0_UPD-1')] }),
    );
    const text = await t.relay.handleWebhook(
      await t.mock.memberMessage({
        chat: { kind: 'group', chatId: CHAT },
        from: DEAN,
        text: 'ok',
        vendorMessageId: 'TEXT-3',
      }),
    );
    await vi.advanceTimersByTimeAsync(RELAY_MEDIA_HOLD_MS + 10);
    await text.delivered;
    expect(t.msgs().map((m) => m.messageId)).toEqual(['UPD-1', 'TEXT-3']);
    await vi.advanceTimersByTimeAsync(10_000);
    await update.delivered;
    const all = t.msgs();
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({ text: '', attachmentFollowUp: true });
    expect(all[2]!.attachments[0]!.unreadable).toBeUndefined();
  });
});

/** A server that answers each request after `delayMs` (or never), honouring the abort signal. */
function slowServer(answer: (url: string) => { status: number; delayMs: number } | 'hang') {
  const calls: { at: number; url: string }[] = [];
  const fetch: DownloadFetchLike = (url, init) =>
    new Promise((resolve, reject) => {
      calls.push({ at: Date.now(), url });
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      const a = answer(url);
      if (a === 'hang') return;
      setTimeout(() => {
        resolve({ status: a.status, headers: { get: () => null }, body: null });
      }, a.delayMs);
    });
  return { fetch, calls };
}

describe('T-229 r4: one 30 s budget per file, fetch timeouts and the 400 fallback included', () => {
  const photo: Attachment = {
    kind: 'image',
    mimeType: 'image/jpeg',
    uri: `${ORIGIN}/api/v1/attachment/at_0_B-1/download`,
  };

  async function timeToSettle(
    answer: Parameters<typeof slowServer>[0],
  ): Promise<{ ms: number; got: Attachment | undefined; calls: number }> {
    const server = slowServer(answer);
    const get = createLiveGet({ origin: ORIGIN, maxBytes: 1_000_000, fetch: server.fetch });
    const resolve = resolverOver(get);
    const start = Date.now();
    let settledAt: number | undefined;
    let got: Attachment | undefined;
    void resolve(photo).then((a) => {
      got = a;
      settledAt = Date.now();
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settledAt).toBeDefined();
    return { ms: settledAt! - start, got, calls: server.calls.length };
  }

  it('a server that answers 503 after 19 s each time: settled by 30 s (it was 39 s)', async () => {
    const r = await timeToSettle(() => ({ status: 503, delayMs: 19_000 }));
    expect(r.ms).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
    expect(r.got?.unreadable).toBe('unavailable');
    expect(r.calls).toBe(2);
  });

  it('a server that hangs: one fetch timeout, never past 30 s', async () => {
    const r = await timeToSettle(() => 'hang');
    expect(r.ms).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
    expect(r.got?.unreadable).toBe('unavailable');
  });

  it('a 400 after 15 s, then a hanging original: the fallback runs inside the same budget', async () => {
    const r = await timeToSettle((url) =>
      url.includes('width=') ? { status: 400, delayMs: 15_000 } : 'hang',
    );
    expect(r.ms).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
    expect(r.calls).toBe(2);
  });

  it('a 404 every time, quickly: the retries still stop inside the budget', async () => {
    const r = await timeToSettle(() => ({ status: 404, delayMs: 100 }));
    expect(r.ms).toBeLessThanOrEqual(INBOUND_MEDIA_BUDGET_MS);
    expect(r.calls).toBe(6);
  });
});

describe('T-229 r4: receipts for a photo that never came through', () => {
  function neverThere(extra = {}) {
    const gets: string[] = [];
    const ready = new Set<string>();
    const get: LiveGet = async (url) => {
      gets.push(guidOf(url));
      return ready.has(guidOf(url))
        ? { ok: true, bytes: JPEG }
        : { ok: false, reason: 'http_status', status: 404 };
    };
    // Instant waits: these tests count rounds, not time.
    const t = setup(
      resolverOver(get, async () => undefined),
      extra,
    );
    return { ...t, gets, ready };
  }

  async function photoHook(t: ReturnType<typeof neverThere>, id: string) {
    return rewrite(
      await t.mock.memberMessage({
        chat: { kind: 'group', chatId: CHAT },
        from: DAD,
        text: 'receipt',
        vendorMessageId: id,
      }),
      { attachments: [photoRow(`at_0_${id}`)] },
    );
  }

  it('ten receipts cause at most two more retry rounds; the member hears once; then it is done', async () => {
    const t = neverThere();
    const hook = await photoHook(t, 'GONE-1');
    await (
      await t.relay.handleWebhook(hook)
    ).delivered;
    const first = t.msgs();
    expect(first).toHaveLength(1);
    expect(first[0]!.attachments.map((a) => a.unreadable)).toEqual(['unavailable']);
    const perRound = t.gets.length;
    expect(perRound).toBe(6);

    const update = rewrite(hook, { type: 'updated-message' });
    for (let i = 0; i < 10; i += 1) await (await t.relay.handleWebhook(update)).delivered;
    expect(t.gets.length).toBe(perRound * (1 + RELAY_UNAVAILABLE_UPDATE_RETRIES));
    // No second "didn't come through", no second read.
    expect(t.msgs()).toHaveLength(1);
    expect(t.diags).toContainEqual({
      type: 'attachment_dropped',
      detail: 'unavailable; retries used up',
    });

    // Done: even once the server has it, another receipt reads nothing.
    t.ready.add('at_0_GONE-1');
    await (
      await t.relay.handleWebhook(update)
    ).delivered;
    expect(t.msgs()).toHaveLength(1);
    expect(t.gets.length).toBe(perRound * 3);
  });

  it('the count survives a restart (the seen store)', async () => {
    const seen = createMemorySeenStore();
    const a = neverThere({ seen });
    const hook = await photoHook(a, 'GONE-2');
    await (
      await a.relay.handleWebhook(hook)
    ).delivered;
    const update = rewrite(hook, { type: 'updated-message' });
    await (
      await a.relay.handleWebhook(update)
    ).delivered;
    expect(a.gets).toHaveLength(12);

    const b = neverThere({ seen });
    for (let i = 0; i < 5; i += 1) await (await b.relay.handleWebhook(update)).delivered;
    expect(b.gets).toHaveLength(6);
    expect(b.events).toEqual([]);
  });

  it('a retry from a receipt that finds the file reads it once', async () => {
    const t = neverThere();
    const hook = await photoHook(t, 'LATE-2');
    await (
      await t.relay.handleWebhook(hook)
    ).delivered;
    t.ready.add('at_0_LATE-2');
    const update = rewrite(hook, { type: 'updated-message' });
    await (
      await t.relay.handleWebhook(update)
    ).delivered;
    await (
      await t.relay.handleWebhook(update)
    ).delivered;
    const all = t.msgs();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ attachmentFollowUp: true, text: '' });
    expect(t.gets).toHaveLength(7);
  });
});
