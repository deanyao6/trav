/**
 * T-188 acceptance: the server end to end over the fake relay.
 *
 * - A signed webhook posted over HTTP to 127.0.0.1 becomes Trav's reply on
 *   the wire (the Razzmatazz moment: receipt in the group, one ticket DM with a
 *   QR each, the ledger split among the five).
 * - A restart over the same SQLite file keeps state (T-185): a 👍 on a card
 *   posted before the restart books it exactly once, a redelivered webhook is
 *   a duplicate, an opt-out still holds.
 *
 * The fake relay and the mock ticket and payment providers are shared across
 * lives: they stand in for the vendor and the seller, which outlive Trav's
 * process. TRAV_OFFLINE=1 throughout; nothing leaves the machine.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { join } from 'node:path';
import type { MockBookingPayments, MockRelay, MockTickets, SignedWebhook } from '@trav/adapters';
import {
  createMemoryMediaHost,
  createMockBookingPayments,
  createMockRelay,
  createMockTickets,
  loadTicketInventory,
  RELAY_PART_TRIES,
} from '@trav/adapters';
import {
  BARCELONA,
  BARCELONA_NOW,
  GUEST_REFUSAL_TEXT,
  HELD_TICKET_NAMESPACE,
  heldTicketsFor,
  onboarding,
  prefs,
} from '@trav/agent';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, ledger } from '@trav/core';
import {
  ALREADY_DELETED_TEXT,
  DELETED_FAMILY_TEXT,
  DELETED_TEXT,
  START_TEXT,
  STOP_DM_TEXT,
  STOP_GROUP_TEXT,
} from './commands.js';
import type { ServerConfig } from './config.js';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import { barcelonaAddresses } from './provision.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const RAZZ_ASK = "@trav get the 5 of us Razzmatazz tickets, Henry's sick";
const FIVE = ['mem_dean', 'mem_chase', 'mem_piotr', 'mem_arjun', 'mem_crowley'];
const ADDR = barcelonaAddresses();
const DEAN = ADDR.get('mem_dean')!;
const CHASE = ADDR.get('mem_chase')!;
const ARJUN = ADDR.get('mem_arjun')!;
const G = BARCELONA.groupId;
const CHAT = BARCELONA.conversationId;

interface World {
  readonly dir: string;
  readonly clock: SimulatedClock;
  readonly tickets: MockTickets;
  readonly payments: MockBookingPayments;
  mock?: MockRelay;
  readonly logs: string[];
}

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t188-'));
  dirs.push(dir);
  const clock = createSimulatedClock(BARCELONA_NOW);
  return {
    dir,
    clock,
    tickets: createMockTickets({
      clock,
      ids: createDeterministicIdGenerator('prov'),
      inventory: loadTicketInventory('barcelona'),
    }),
    payments: createMockBookingPayments({ clock }),
    logs: [],
  };
}

function configFor(w: World, extra: Partial<ServerConfig> = {}): ServerConfig {
  return {
    ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
    sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    ...extra,
  };
}

/** One process lifetime over the world's SQLite file. */
function boot(
  w: World,
  life: string,
  opts: { demo?: boolean; groups?: readonly ProvisionedGroup[] } = {},
): TravServer {
  const server = createTravServer({
    config: configFor(w, opts.demo === false ? {} : { demo: 'barcelona' }),
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state') },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: (line) => w.logs.push(line) }),
    providers: { tickets: w.tickets, payments: w.payments },
    mockRelay: (chats) => {
      w.mock ??= createMockRelay({
        vendor: 'photon',
        clock: w.clock,
        chats,
        media: createMemoryMediaHost(),
      });
      return w.mock;
    },
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
    ...(opts.groups !== undefined ? { groups: opts.groups } : {}),
  });
  servers.push(server);
  return server;
}

// node:http, because fetch never lets a caller set `Host`.
function rawRequest(
  port: number,
  input: { method: string; path: string; host: string; body?: string },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: input.method,
        path: input.path,
        headers: { host: input.host, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end(input.body ?? '');
  });
}

async function post(port: number, hook: SignedWebhook): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(port)}/relay/webhook${hook.query ?? ''}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...hook.headers },
    body: hook.rawBody,
  });
}

function sendsSince(mock: MockRelay, n: number) {
  return mock.sends().slice(n);
}

const say = (mock: MockRelay, from: string, text: string, dm = false) =>
  mock.memberMessage({
    chat: dm ? { kind: 'dm', address: from } : { kind: 'group', chatId: CHAT },
    from,
    text,
  });

describe('T-188: webhook → reply round trip over the fake relay', () => {
  it('the Razzmatazz ask over HTTP: receipt in the group, a ticket DM with a QR for each of the five, split five ways', async () => {
    const w = world();
    const server = boot(w, 'a');
    const { host, port } = await server.listen();
    expect(host).toBe('127.0.0.1');
    expect(server.http.address()).toMatchObject({ address: '127.0.0.1' });
    const mock = w.mock!;

    const res = await post(port, await say(mock, DEAN, RAZZ_ASK));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, accepted: 1, duplicates: 0 });
    await server.idle();

    const sends = mock.sends();
    const group = sends.filter((s) => s.chat.kind === 'group');
    expect(group.some((s) => /razzmatazz/i.test(s.text) && /€18/.test(s.text))).toBe(true);
    // One DM per ticket holder, each with its QR as an image, to the holder's own number.
    const dms = sends.filter((s) => s.chat.kind === 'dm');
    const to = dms.map((s) => (s.chat.kind === 'dm' ? s.chat.address : '')).sort();
    expect(to).toEqual(FIVE.map((id) => ADDR.get(id)!).sort());
    expect(dms.every((s) => s.media.length === 1)).toBe(true);
    expect(to).not.toContain(ADDR.get('mem_henry'));

    expect(w.tickets.purchaseCount()).toBe(1);
    expect(w.payments.chargeCount()).toBe(1);
    const expense = server.stores.group.expenses
      .listByTrip(BARCELONA.tripId)
      .find((e) => e.source === 'booking')!;
    const order = server.stores.group.members.listByGroup(G).map((m) => m.memberId);
    const shares = ledger.computeShares(expense, {
      memberOrder: order,
      participantsUniverse: order,
    });
    expect(shares.map((s) => [s.memberId, s.amount.amountMinor])).toEqual(
      FIVE.map((id) => [id, 1800]),
    );
    // Policy and audit ran as on any channel.
    const types = server.stores.group.audit.listByGroup(G).map((e) => e.type);
    expect(types).toContain('policy.evaluated');
    expect(types).toContain('booking.completed');

    // Logs: JSON lines, never a number, never message text.
    expect(w.logs.length).toBeGreaterThan(0);
    for (const line of w.logs) {
      expect(() => JSON.parse(line) as unknown).not.toThrow();
      expect(line).not.toMatch(/\+1\d{10}/);
      expect(line.toLowerCase()).not.toContain('razzmatazz');
    }
    expect(w.logs.some((l) => (JSON.parse(l) as { event: string }).event === 'turn')).toBe(true);
  }, 30_000);

  it('a send retry or failure is logged by type only (the vendor error text never reaches a log)', async () => {
    const w = world();
    const server = boot(w, 'a');
    const mock = w.mock!;
    mock.failNext({ kind: 'status', status: 503 }, { kind: 'network' });
    await (
      await server.relay.handleWebhook(await say(mock, DEAN, '@trav hi'))
    ).delivered;
    await server.idle();
    const diags = w.logs
      .map((l) => JSON.parse(l) as { event: string; type?: string; detail?: string })
      .filter((r) => r.event === 'relay.diagnostic');
    const sendDiags = diags.filter((r) => r.type === 'send_retry' || r.type === 'send_failed');
    expect(sendDiags.length).toBeGreaterThan(0);
    expect(sendDiags.every((r) => r.detail === undefined)).toBe(true);
  }, 30_000);

  it('refuses a forged body, an unknown Host and a GET; answers the health check without personal data', async () => {
    const w = world();
    const server = boot(w, 'a');
    const { port } = await server.listen();
    const hook = await say(w.mock!, DEAN, '@trav hi');
    const forged = await post(port, { ...hook, rawBody: hook.rawBody.replace('hi', 'buy') });
    expect(forged.status).toBe(401);
    expect(
      await rawRequest(port, {
        method: 'POST',
        path: '/relay/webhook',
        host: 'evil.example',
        body: hook.rawBody,
      }),
    ).toBe(403);
    expect(await rawRequest(port, { method: 'GET', path: '/healthz', host: 'evil.example' })).toBe(
      403,
    );
    const get = await fetch(`http://127.0.0.1:${String(port)}/relay/webhook`);
    expect(get.status).toBe(405);
    const health = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
    expect(health.status).toBe(200);
    const body = (await health.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      mode: 'mock',
      vendor: 'photon',
      model: 'offline',
      groups: 1,
    });
    expect(JSON.stringify(body)).not.toMatch(/\+1\d|@|Dean/);
    // The demo-only route is loopback only, and absent outside the demo.
    expect((await fetch(`http://127.0.0.1:${String(port)}/dev/say`)).status).toBe(405);
    await server.idle();
  }, 30_000);

  it('a public host is accepted only when configured; /dev/say is never served to it', async () => {
    const w = world();
    const server = createTravServer({
      config: { ...configFor(w), publicHosts: ['trav.example.com'], demo: 'barcelona' },
      env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state') },
      clock: w.clock,
      log: createLogger({ clock: w.clock, write: () => undefined }),
      timers: false,
    });
    servers.push(server);
    const { port } = await server.listen();
    const host = 'trav.example.com';
    expect(await rawRequest(port, { method: 'GET', path: '/healthz', host })).toBe(200);
    expect(await rawRequest(port, { method: 'GET', path: '/healthz', host: 'other.example' })).toBe(
      403,
    );
    const body = JSON.stringify({ from: 'mem_dean', text: '@trav hi' });
    expect(await rawRequest(port, { method: 'POST', path: '/dev/say', host, body })).toBe(404);
    expect(
      await rawRequest(port, { method: 'POST', path: '/dev/say', host: '127.0.0.1', body }),
    ).toBe(200);
  }, 30_000);

  it('/dev/say (demo, loopback) plays a member line through the signed path and returns what went out', async () => {
    const w = world();
    const server = boot(w, 'a');
    const { port } = await server.listen();
    const url = `http://127.0.0.1:${String(port)}/dev/say`;
    const JSON_TYPE = { 'content-type': 'application/json' };
    // r1 #4: what a page in any browser tab could send. A text/plain "simple
    // request" (no CORS preflight) and anything carrying an Origin are refused
    // before the body is read, so nothing is bought.
    const csrf = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ from: 'mem_dean', text: RAZZ_ASK }),
    });
    expect(csrf.status).toBe(415);
    const withOrigin = await fetch(url, {
      method: 'POST',
      headers: { ...JSON_TYPE, origin: 'https://evil.example' },
      body: JSON.stringify({ from: 'mem_dean', text: RAZZ_ASK }),
    });
    expect(withOrigin.status).toBe(403);
    // The webhook refuses a browser too (a vendor never sends Origin).
    const hook = await say(w.mock!, DEAN, '@trav hi');
    const hookRes = await fetch(`http://127.0.0.1:${String(port)}/relay/webhook`, {
      method: 'POST',
      headers: { ...JSON_TYPE, ...hook.headers, origin: 'http://127.0.0.1:5173' },
      body: hook.rawBody,
    });
    expect(hookRes.status).toBe(403);
    expect(w.tickets.purchaseCount()).toBe(0);
    expect(w.mock!.sends()).toHaveLength(0);

    const res = await fetch(url, {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({ from: 'mem_dean', text: RAZZ_ASK }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sent: { chat: string; images: number }[] };
    expect(body.sent.filter((s) => s.chat === 'dm' && s.images === 1)).toHaveLength(5);
    const bad = await fetch(url, {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({ from: 'nobody', text: 'x' }),
    });
    expect(bad.status).toBe(400);
  }, 30_000);
});

describe('T-188: restart keeps state (same SQLite file)', () => {
  it('a 👍 on a card posted before the restart books exactly once; a redelivered webhook is a duplicate', async () => {
    const w = world();
    // ---- life 1: auto-buy off, so the ask posts a card that waits for a 👍.
    const first = boot(w, 'a');
    const g = first.stores.group.groups.get(G)!;
    first.stores.group.groups.update({
      ...g,
      spendingPolicy: { ...g.spendingPolicy, autoApproveCapMinor: 0 },
    });
    const { port: p1 } = await first.listen();
    const mock = w.mock!;
    const askHook = await say(mock, DEAN, RAZZ_ASK);
    expect((await post(p1, askHook)).status).toBe(200);
    await first.idle();
    const card = mock
      .sends()
      .filter((s) => s.chat.kind === 'group')
      .at(-1)!;
    expect(card.text).toMatch(/👍/);
    expect(w.tickets.purchaseCount()).toBe(0);
    await first.close();

    // ---- life 2: a new process, new ids, the same file and the same vendor.
    const second = boot(w, 'b');
    const { port: p2 } = await second.listen();
    // The redelivered ask is a duplicate: the relay's dedupe keys were on disk.
    const again = await post(p2, askHook);
    expect(await again.json()).toMatchObject({ accepted: 0, duplicates: 1 });

    const before = mock.sends().length;
    const thumbs = mock.memberTapback({
      chat: { kind: 'group', chatId: CHAT },
      from: DEAN,
      targetVendorId: card.vendorMessageId,
      tapback: 'like',
    });
    expect((await post(p2, thumbs)).status).toBe(200);
    await second.idle();
    expect(w.tickets.purchaseCount()).toBe(1);
    expect(w.payments.chargeCount()).toBe(1);
    const after = sendsSince(mock, before);
    expect(after.filter((s) => s.chat.kind === 'dm' && s.media.length === 1)).toHaveLength(5);
    const audit = second.stores.group.audit.listByGroup(G).map((e) => e.type);
    expect(audit.filter((t) => t === 'booking.completed')).toHaveLength(1);

    // ---- life 3: the same 👍 redelivered after another restart buys nothing.
    await second.close();
    const third = boot(w, 'c');
    const { port: p3 } = await third.listen();
    expect(await (await post(p3, thumbs)).json()).toMatchObject({ duplicates: 1 });
    await third.idle();
    expect(w.tickets.purchaseCount()).toBe(1);
    expect(
      third.stores.group.expenses
        .listByTrip(BARCELONA.tripId)
        .filter((e) => e.source === 'booking'),
    ).toHaveLength(1);
  }, 45_000);

  it('a scheduled job queued before the restart runs after it on the clock', async () => {
    const w = world();
    const first = boot(w, 'a');
    // Saturday night: the tickets, so Sunday's Morning After has a night to recap.
    await (
      await first.relay.handleWebhook(await say(w.mock!, DEAN, RAZZ_ASK))
    ).delivered;
    await first.idle();
    const morning = first.runtime.scheduler
      .list()
      .filter((j) => j.kind === 'morning_after')
      .sort((a, b) => Date.parse(a.runAt) - Date.parse(b.runAt))[0];
    expect(morning).toBeDefined();
    // Nothing is due yet: a tick runs nothing.
    expect(await first.tick()).toEqual([]);
    await first.close();

    const second = boot(w, 'b');
    expect(second.runtime.scheduler.list().map((j) => j.jobId)).toContain(morning!.jobId);
    w.clock.set(morning!.runAt);
    const before = w.mock!.sends().length;
    const ran = await second.tick();
    expect(ran.map((r) => r.note)).toContain('scheduled:morning_after:full');
    expect(second.runtime.scheduler.list().map((j) => j.jobId)).not.toContain(morning!.jobId);
    const posted = sendsSince(w.mock!, before);
    expect(posted.filter((s) => s.chat.kind === 'group').length).toBeGreaterThan(0);
    // The job is gone from the file too: a third life doesn't post it again.
    await second.close();
    const third = boot(w, 'c');
    const n = w.mock!.sends().length;
    await third.tick();
    expect(w.mock!.sends().length).toBe(n);
  }, 30_000);
});

describe('T-188: STOP, START and "delete my data"', () => {
  it('STOP in a DM: one confirmation, then no DM at all (a ticket included) and the number is ignored, also after a restart; START undoes it', async () => {
    const w = world();
    const server = boot(w, 'a');
    const mock = w.mock!;
    await server.relay.handleWebhook(await say(mock, CHASE, 'STOP', true)).then((o) => o.delivered);
    await server.idle();
    const confirm = mock.sends().at(-1)!;
    expect(confirm.chat).toEqual({ kind: 'dm', address: CHASE });
    expect(confirm.text).toBe(STOP_DM_TEXT);
    expect(server.optOuts.has(CHASE)).toBe(true);
    // Stored under a keyed hash: the number is not in the table in the clear.
    const row = server.stores.group.runtime.get('optout', null, server.optOuts.keyOf(CHASE));
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(CHASE);
    await server.close();

    const second = boot(w, 'b');
    expect(second.optOuts.has(CHASE)).toBe(true);
    // Chase's own messages are ignored.
    let n = mock.sends().length;
    await (
      await second.relay.handleWebhook(await say(mock, CHASE, '@trav hi'))
    ).delivered;
    await second.idle();
    expect(mock.sends().length).toBe(n);

    // r1 #1: Dean books for the five. Chase is on the tab like everyone, but
    // Trav can't DM him, so his QR is held, never "sent" into a refusal, and
    // the receipt says so instead of "QR codes are in your dms, one each".
    await (
      await second.relay.handleWebhook(await say(mock, DEAN, RAZZ_ASK))
    ).delivered;
    await second.idle();
    const turn = sendsSince(mock, n);
    const dms = turn.filter((s) => s.chat.kind === 'dm');
    expect(dms).toHaveLength(4);
    expect(dms.every((s) => s.media.length === 1)).toBe(true);
    expect(dms.some((s) => s.chat.kind === 'dm' && s.chat.address === CHASE)).toBe(false);
    const receipt = turn.filter((s) => s.chat.kind === 'group');
    expect(receipt).toHaveLength(1);
    expect(receipt[0]!.text).toContain(
      "QR codes are in your dms, except Chase's, saved till i can dm Chase",
    );
    expect(receipt[0]!.text).not.toContain('one each');
    // The agent never tried: nothing was refused at the wire.
    const refused = (l: string) => l.includes('"event":"send.refused"');
    expect(w.logs.some(refused)).toBe(false);
    const expense = second.stores.group.expenses
      .listByTrip(BARCELONA.tripId)
      .find((e) => e.source === 'booking')!;
    const order = second.stores.group.members.listByGroup(G).map((m) => m.memberId);
    const shares = ledger.computeShares(expense, {
      memberOrder: order,
      participantsUniverse: order,
    });
    expect(shares.find((s) => s.memberId === 'mem_chase')?.amount.amountMinor).toBe(1800);
    // The pointer is ids only, in Chase's own partition: never the QR.
    const held = heldTicketsFor(second.stores, 'mem_chase');
    expect(held).toHaveLength(1);
    const rows = second.stores.private.listRuntimeState('mem_chase', HELD_TICKET_NAMESPACE);
    expect(JSON.stringify(rows)).not.toMatch(/svg|data:|png/i);
    await second.close();

    // START (after a restart): one line, then the saved ticket, exactly once.
    const third = boot(w, 'c');
    n = mock.sends().length;
    await (
      await third.relay.handleWebhook(await say(mock, CHASE, 'start', true))
    ).delivered;
    await third.idle();
    expect(third.optOuts.has(CHASE)).toBe(false);
    const after = sendsSince(mock, n);
    expect(after.map((s) => s.text)[0]).toBe(START_TEXT);
    expect(after.slice(1)).toHaveLength(1);
    expect(after[1]!.chat).toEqual({ kind: 'dm', address: CHASE });
    expect(after[1]!.media).toHaveLength(1);
    expect(after[1]!.text).toMatch(/razzmatazz/);
    expect(heldTicketsFor(third.stores, 'mem_chase')).toHaveLength(0);
    // Nothing left to deliver: a second call sends nothing.
    expect(await third.runtime.agent.deliverHeld('mem_chase')).toEqual([]);
    expect(w.tickets.purchaseCount()).toBe(1);
  }, 45_000);

  it('the wire guard still refuses a DM to an opted-out number (a backstop for any path that skips dmHold)', async () => {
    const w = world();
    const server = boot(w, 'a');
    server.optOuts.add(CHASE, BARCELONA_NOW);
    const n = w.mock!.sends().length;
    // Pacing may queue it (ok) or pass the refusal through; either way nothing reaches the wire.
    await server.paced.sendDirect(CHASE, {
      id: 'msg_backstop',
      groupId: G,
      to: { kind: 'member', memberId: 'mem_chase' },
      text: 'hi',
    });
    await server.paced.tick();
    expect(w.mock!.sends()).toHaveLength(n);
    expect(w.logs.some((l) => l.includes('"event":"send.refused"'))).toBe(true);
  }, 30_000);

  it('STOP in the group is answered in the group; "stop roasting" and "cancel" there are not opt-outs', async () => {
    const w = world();
    const server = boot(w, 'a');
    const mock = w.mock!;
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, '@trav stop roasting'))
    ).delivered;
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, 'cancel'))
    ).delivered;
    await server.idle();
    expect(server.optOuts.has(ARJUN)).toBe(false);
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, 'STOP'))
    ).delivered;
    await server.idle();
    expect(server.optOuts.has(ARJUN)).toBe(true);
    const last = mock.sends().at(-1)!;
    expect(last.chat).toEqual({ kind: 'group', chatId: CHAT });
    expect(last.text).toBe(STOP_GROUP_TEXT);
  }, 30_000);

  it("T-234: an opted-out member's group lines never reach the trip journal; another member's do", async () => {
    const w = world();
    const server = boot(w, 'a');
    const mock = w.mock!;
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, 'STOP'))
    ).delivered;
    await server.idle();
    expect(server.optOuts.has(ARJUN)).toBe(true);
    // Not addressed: the journal would read it from anyone else.
    await (
      await server.relay.handleWebhook(
        await say(mock, ARJUN, 'just left the Picasso Museum, so good'),
      )
    ).delivered;
    await server.idle();
    expect(server.stores.group.journal.listByTrip(BARCELONA.tripId)).toEqual([]);
    expect(w.logs.some((l) => l.includes('"reason":"opted_out"'))).toBe(true);
    await (
      await server.relay.handleWebhook(
        await say(mock, DEAN, 'just left the Picasso Museum, so good'),
      )
    ).delivered;
    await server.idle();
    const rows = server.stores.group.journal.listByTrip(BARCELONA.tripId);
    expect(rows.map((r) => [r.place, r.saidBy])).toEqual([['Picasso Museum', ['mem_dean']]]);
    expect(JSON.stringify(rows)).not.toContain('mem_arjun');
  }, 30_000);

  it('"@trav delete my data" deletes the sender\'s private partition and runtime state, audits it, and keeps the group tab', async () => {
    const w = world();
    const server = boot(w, 'a');
    const mock = w.mock!;
    expect(server.stores.private.getPaymentProfile('mem_arjun')).toBeDefined();
    // Not addressed to Trav in the group: not a command.
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, 'delete my data'))
    ).delivered;
    await server.idle();
    expect(server.stores.private.getPaymentProfile('mem_arjun')).toBeDefined();

    const n = mock.sends().length;
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, '@trav delete my data'))
    ).delivered;
    await server.idle();
    expect(server.stores.private.getPaymentProfile('mem_arjun')).toBeUndefined();
    expect(server.stores.private.getPaymentProfile('mem_dean')).toBeDefined();
    const deleted = server.stores.group.audit
      .listByGroup(G)
      .filter((e) => e.type === 'data.deleted');
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({
      actor: { kind: 'member', id: 'mem_arjun' },
      ownerId: 'mem_arjun',
    });
    // Still a member: the tab still adds up.
    expect(server.stores.group.members.get('mem_arjun')).toBeDefined();
    expect(sendsSince(mock, n).map((s) => s.text)).toEqual([DELETED_TEXT]);

    // r1 #3: asking again (a polite DM this time) deletes nothing: no second
    // "done", no zero-count audit row.
    const m = mock.sends().length;
    await (
      await server.relay.handleWebhook(await say(mock, ARJUN, 'can you delete my data?', true))
    ).delivered;
    await server.idle();
    expect(sendsSince(mock, m).map((s) => s.text)).toEqual([ALREADY_DELETED_TEXT]);
    expect(
      server.stores.group.audit.listByGroup(G).filter((e) => e.type === 'data.deleted'),
    ).toHaveLength(1);
  }, 30_000);
});

describe('T-188: shutdown', () => {
  const netDown = () =>
    Array.from({ length: RELAY_PART_TRIES }, () => ({ kind: 'network' as const }));

  it('close() drains what the pacing queue holds, within its bound, before the stores close', async () => {
    const w = world();
    const server = boot(w, 'a');
    // One network failure: the line goes back on the queue for a retry 30 s
    // later (pacing's backoff), so it is genuinely queued when close() starts.
    // Every one of the relay's own tries fails, so pacing gets a retryable refusal.
    w.mock!.failNext(...netDown());
    await server.paced.sendGroup(CHAT, {
      id: 'msg_close_1',
      groupId: G,
      to: { kind: 'group' },
      text: 'see you all at breakfast',
      proactive: true,
    });
    expect(server.paced.queue()).toHaveLength(1);
    w.clock.advanceMs(31_000);
    const before = w.mock!.sends().length;
    await server.close();
    expect(w.mock!.sends().length - before).toBe(1);
    expect(w.mock!.sends().at(-1)?.text).toBe('see you all at breakfast');
    expect(server.paced.queue()).toHaveLength(0);
    const closed = w.logs
      .map((l) => JSON.parse(l) as { event: string; count?: number })
      .find((r) => r.event === 'server.closed');
    expect(closed?.count).toBe(0);
  }, 30_000);

  it('whatever is still queued after the bound is logged as lost (a count, no text)', async () => {
    const w = world();
    const server = createTravServer({
      config: configFor(w, { demo: 'barcelona' }),
      env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state') },
      clock: w.clock,
      log: createLogger({ clock: w.clock, write: (line) => w.logs.push(line) }),
      timers: false,
      sleep: async () => undefined,
      closeDrainMs: 0,
    });
    // Queued for a retry that isn't due before the (zero) bound runs out.
    server.mock.failNext(...netDown());
    await server.paced.sendGroup(CHAT, {
      id: 'msg_close_lost',
      groupId: G,
      to: { kind: 'group' },
      text: 'a secret line',
      proactive: true,
    });
    expect(server.paced.queue()).toHaveLength(1);
    await server.close();
    const lost = w.logs
      .map((l) => JSON.parse(l) as { event: string; count?: number })
      .find((r) => r.event === 'send.lost_on_close');
    expect(lost?.count).toBe(1);
    for (const l of w.logs) expect(l).not.toContain('secret');
  }, 30_000);
});

describe('T-188: who the server answers', () => {
  const PROVISIONED: ProvisionedGroup = {
    groupId: 'grp_test',
    name: 'test trip',
    chatId: 'chat_test',
    currency: 'USD',
    members: [
      { memberId: 'mem_t_ana', name: 'Ana', address: '+12135550111', birthDate: '1990-01-01' },
      { memberId: 'mem_t_bo', name: 'Bo', address: 'bo@example.com', birthDate: '1991-02-02' },
    ],
  };

  const NEWCOMER = '+13125550150';
  const groupLine = (mock: MockRelay, from: string, text: string) =>
    mock.memberMessage({ chat: { kind: 'group', chatId: 'chat_test' }, from, text });
  const dmLine = (mock: MockRelay, from: string, text: string) =>
    mock.memberMessage({ chat: { kind: 'dm', address: from }, from, text });

  it('an unprovisioned chat gets no answer; an unknown number in a provisioned chat cannot book while in setup', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [PROVISIONED] });
    const mock = w.mock!;
    expect(server.stores.group.groups.get('grp_test')?.channelKind).toBe('imessage_relay');
    await (
      await server.relay.handleWebhook(
        await mock.memberMessage({
          chat: { kind: 'group', chatId: 'chat_nobody' },
          from: NEWCOMER,
          text: '@trav hi',
        }),
      )
    ).delivered;
    await server.idle();
    expect(mock.sends()).toHaveLength(0);
    expect(w.logs.some((l) => l.includes('"reason":"unknown_chat"'))).toBe(true);
    // Nothing stored for a chat nobody provisioned.
    expect(server.stores.group.groups.list().map((g) => g.groupId)).toEqual(['grp_test']);

    await (
      await server.relay.handleWebhook(
        await groupLine(mock, NEWCOMER, '@trav book us 2 tickets to something tonight'),
      )
    ).delivered;
    await server.idle();
    expect(server.stores.group.bookings.listPendingProposals('grp_test')).toHaveLength(0);
    // No group reply; only the one setup DM, to the newcomer's own address.
    const sends = mock.sends();
    expect(sends.every((x) => x.chat.kind === 'dm')).toBe(true);
    expect(sends.map((x) => x.chat)).toEqual([{ kind: 'dm', address: NEWCOMER }]);
    expect(sends.map((x) => x.text)).not.toContain(GUEST_REFUSAL_TEXT);
  }, 30_000);

  it('T-170 r2: an unknown number speaks in a provisioned chat, gets exactly one setup DM, answers it, and is a member', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [PROVISIONED] });
    const mock = w.mock!;
    const deliver = async (hook: Promise<SignedWebhook>): Promise<void> => {
      await (
        await server.relay.handleWebhook(await hook)
      ).delivered;
      await server.idle();
    };

    await deliver(groupLine(mock, NEWCOMER, 'hey all, so in for this'));
    const pending = server.stores.group.members.getBySenderId('grp_test', NEWCOMER);
    expect(pending).toMatchObject({ onboarding: 'pending', active: false });
    const hello = mock.sends();
    expect(hello).toHaveLength(1);
    expect(hello[0]!.chat).toEqual({ kind: 'dm', address: NEWCOMER });
    expect(hello[0]!.text).toContain(onboarding.READS_GROUP_LINE);
    expect(hello[0]!.text).toContain('what should i call you?');

    // More group lines from them (even @trav): still exactly one DM, nothing in the group.
    await deliver(groupLine(mock, NEWCOMER, '@trav what are we doing tonight'));
    await deliver(groupLine(mock, NEWCOMER, 'anyone?'));
    expect(mock.sends()).toHaveLength(1);

    await deliver(dmLine(mock, NEWCOMER, "i'm Cal"));
    await deliver(dmLine(mock, NEWCOMER, 'yes'));
    const done = server.stores.group.members.getBySenderId('grp_test', NEWCOMER);
    expect(done).toMatchObject({
      memberId: pending!.memberId,
      displayName: 'Cal',
      role: 'member',
      active: true,
      ageBand: 'adult',
    });
    expect(done!.onboarding).toBeUndefined();
    // Every send went to the newcomer's own address; none to the group or another member.
    const after = mock.sends();
    expect(after.length).toBeGreaterThan(1);
    for (const x of after) expect(x.chat).toEqual({ kind: 'dm', address: NEWCOMER });
    expect(after.at(-1)!.text).toContain("you're set, Cal");

    // Now a member: an @trav in the group gets an answer in the group.
    const before = mock.sends().length;
    await deliver(groupLine(mock, NEWCOMER, '@trav what do i owe'));
    expect(
      mock
        .sends()
        .slice(before)
        .some((x) => x.chat.kind === 'group'),
    ).toBe(true);
  }, 30_000);

  it('T-170 r3 #5: a newcomer still in setup says "delete my data": the reply reaches them, then the row and the setup DM are gone for good', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [PROVISIONED] });
    const mock = w.mock!;
    const deliver = async (hook: Promise<SignedWebhook>): Promise<void> => {
      await (
        await server.relay.handleWebhook(await hook)
      ).delivered;
      await server.idle();
    };
    await deliver(groupLine(mock, NEWCOMER, 'hey all'));
    expect(mock.sends()).toHaveLength(1);
    await deliver(dmLine(mock, NEWCOMER, 'delete my data'));
    expect(mock.sends()).toHaveLength(2);
    expect(mock.sends()[1]!.chat).toEqual({ kind: 'dm', address: NEWCOMER });
    expect(server.stores.group.members.getBySenderId('grp_test', NEWCOMER)).toBeUndefined();
    expect(server.runtime.scheduler.list().filter((j) => j.kind === 'onboarding_hello')).toEqual(
      [],
    );
    // A DM later is from no one Trav knows: no second setup DM.
    await deliver(dmLine(mock, NEWCOMER, 'hello?'));
    expect(mock.sends()).toHaveLength(2);
  }, 30_000);

  it("a pending newcomer's address resolves only for their own row; another member's address never does", async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [PROVISIONED] });
    const mock = w.mock!;
    await (
      await server.relay.handleWebhook(await groupLine(mock, NEWCOMER, 'hi all'))
    ).delivered;
    await server.idle();
    const pending = server.stores.group.members.getBySenderId('grp_test', NEWCOMER)!;
    const msg = (memberId: string) => ({
      id: 'msg_y' + memberId,
      groupId: 'grp_test',
      to: { kind: 'member' as const, memberId },
      text: 'hi',
    });
    expect((await server.relay.sendDirect(NEWCOMER, msg(pending.memberId))).ok).toBe(true);
    expect((await server.relay.sendDirect('+12135550111', msg(pending.memberId))).ok).toBe(false);
    expect((await server.relay.sendDirect(NEWCOMER, msg('mem_t_ana'))).ok).toBe(false);
  }, 30_000);

  it('a provisioned member can be DMed by their own address only', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [PROVISIONED] });
    const msg = (memberId: string) => ({
      id: 'msg_x' + memberId,
      groupId: 'grp_test',
      to: { kind: 'member' as const, memberId },
      text: 'hi',
    });
    expect((await server.relay.sendDirect('+12135550111', msg('mem_t_ana'))).ok).toBe(true);
    expect((await server.relay.sendDirect('+12135550111', msg('mem_t_bo'))).ok).toBe(false);
    expect((await server.relay.sendDirect('+13125550150', msg('mem_t_ana'))).ok).toBe(false);
  }, 30_000);
});

describe('T-230: preferences on a provisioned line (Lisbon, Dean and Dad)', () => {
  const DEAN_L = '+12135550121';
  const DAD_L = '+12135550122';
  const LISBON: ProvisionedGroup = {
    groupId: 'grp_lisbon',
    name: 'Lisbon',
    chatId: 'chat_lisbon',
    currency: 'EUR',
    members: [
      { memberId: 'mem_l_dean', name: 'Dean', address: DEAN_L, birthDate: '2000-01-01' },
      { memberId: 'mem_l_dad', name: 'Dad', address: DAD_L, birthDate: '1965-05-05' },
    ],
    trip: {
      tripId: 'trip_lisbon',
      name: 'Lisbon',
      city: 'Lisbon',
      countryCode: 'PT',
      timeZone: 'Europe/Lisbon',
      startDate: '2026-03-12',
      endDate: '2026-03-18',
    },
  };
  const inGroup = (mock: MockRelay, from: string, text: string) =>
    mock.memberMessage({ chat: { kind: 'group', chatId: 'chat_lisbon' }, from, text });
  const inDm = (mock: MockRelay, from: string, text: string) =>
    mock.memberMessage({ chat: { kind: 'dm', address: from }, from, text });
  const askTo = (mock: MockRelay, address: string) =>
    mock
      .sends()
      .filter(
        (s) =>
          s.chat.kind === 'dm' &&
          s.chat.address === address &&
          s.text === prefs.prefsAskText('Lisbon'),
      );
  const deliver = async (s: TravServer, hook: Promise<SignedWebhook>): Promise<void> => {
    await (
      await s.relay.handleWebhook(await hook)
    ).delivered;
    await s.idle();
  };

  it('both say "@trav hi": one prefs DM each, never again (also after a restart); two private answers are never listed back to the group', async () => {
    const w = world();
    const first = boot(w, 'a', { demo: false, groups: [LISBON] });
    const mock = w.mock!;

    await deliver(first, inGroup(mock, DEAN_L, '@trav hi'));
    expect(askTo(mock, DEAN_L)).toHaveLength(1);
    expect(askTo(mock, DAD_L)).toHaveLength(1);
    await deliver(first, inGroup(mock, DAD_L, '@trav hi'));
    expect(askTo(mock, DEAN_L)).toHaveLength(1);
    expect(askTo(mock, DAD_L)).toHaveLength(1);
    // The question never reached the group.
    const groupTexts = (): string[] =>
      mock
        .sends()
        .filter((s) => s.chat.kind === 'group')
        .map((s) => s.text);
    expect(groupTexts().some((t) => t.includes('like on a trip'))).toBe(false);
    await first.close();

    // A restart re-reads the groups file: nobody is asked again.
    const second = boot(w, 'b', { demo: false, groups: [LISBON] });
    await deliver(second, inGroup(mock, DEAN_L, '@trav hi again'));
    expect(askTo(mock, DEAN_L)).toHaveLength(1);
    expect(askTo(mock, DAD_L)).toHaveLength(1);

    await deliver(
      second,
      inDm(mock, DAD_L, 'remote spots, scenic views, history. no clubs but chill bars ok'),
    );
    await deliver(second, inDm(mock, DEAN_L, 'cities and unique things, good food'));
    const acks = mock.sends().filter((s) => s.chat.kind === 'dm' && s.text.startsWith('got it:'));
    expect(acks.map((s) => (s.chat.kind === 'dm' ? s.chat.address : ''))).toEqual([DAD_L, DEAN_L]);

    const n = mock.sends().length;
    await deliver(second, inGroup(mock, DEAN_L, '@trav what should we do this afternoon?'));
    const reply = mock
      .sends()
      .slice(n)
      .filter((s) => s.chat.kind === 'group');
    expect(reply).toHaveLength(1);
    // T-230 r3: both told Trav in DMs, and with two of them either could
    // subtract their own answer from a listed blend: nothing is listed.
    const text = reply[0]!.text;
    for (const item of ['scenic views', 'history', 'remote spots', 'cities', 'unique things'])
      expect(text).not.toContain(item);
    expect(text).not.toContain('skip clubs');
    const m = mock.sends().length;
    await deliver(second, inGroup(mock, DEAN_L, '@trav what does everyone like?'));
    expect(
      mock
        .sends()
        .slice(m)
        .filter((s) => s.chat.kind === 'group')
        .map((s) => s.text),
    ).toEqual([prefs.ONLY_ONE_TEXT]);
    // Stored in each one's own partition (the open question is closed).
    const keys = second.stores.private
      .listRuntimeState('mem_l_dad', 'trip_prefs')
      .map((e) => e.key);
    expect(keys).toContain('prefs');
    expect(keys).not.toContain('ask');
    await second.close();
  }, 45_000);

  it('STOP before the first hi: the opted-out number is never asked; the other member is', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [LISBON] });
    const mock = w.mock!;
    await deliver(server, inDm(mock, DAD_L, 'STOP'));
    await deliver(server, inGroup(mock, DEAN_L, '@trav hi'));
    expect(askTo(mock, DEAN_L)).toHaveLength(1);
    expect(askTo(mock, DAD_L)).toHaveLength(0);
    expect(
      mock
        .sends()
        .filter((s) => s.chat.kind === 'dm' && s.chat.address === DAD_L)
        .map((s) => s.text),
    ).toEqual([STOP_DM_TEXT]);
  }, 30_000);

  it("r2 #2: Dean out tonight, only Dad going: Dad's private answers never reach the group", async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [LISBON] });
    const mock = w.mock!;
    await deliver(server, inGroup(mock, DEAN_L, '@trav hi'));
    await deliver(
      server,
      inDm(mock, DAD_L, 'remote spots, scenic views, history. no clubs but chill bars ok'),
    );
    await deliver(server, inDm(mock, DEAN_L, 'cities and unique things, good food'));
    // Tonight's plan, and Dean is out of it.
    const now = w.clock.now();
    server.stores.group.trips.upsertActivity({
      activityId: 'act_l_dinner',
      tripId: 'trip_lisbon',
      groupId: 'grp_lisbon',
      kind: 'dinner',
      name: 'dinner',
      startsAt: new Date(Date.parse(now) + 4 * 3_600_000).toISOString(),
      contentTags: [],
      ageRestriction: null,
      createdAt: now,
    });
    server.stores.group.trips.setAttendance({
      activityId: 'act_l_dinner',
      memberId: 'mem_l_dean',
      status: 'out',
      updatedAt: now,
      sourceMessageId: 'msg_out',
      setBy: 'mem_l_dean',
    });
    const n = mock.sends().length;
    await deliver(server, inGroup(mock, DAD_L, '@trav what should we do this afternoon?'));
    await deliver(server, inGroup(mock, DAD_L, '@trav what does everyone like?'));
    const said = mock
      .sends()
      .slice(n)
      .filter((s) => s.chat.kind === 'group')
      .map((s) => s.text)
      .join('\n');
    for (const item of ['remote spots', 'scenic views', 'history', 'chill bars', 'clubs'])
      expect(said).not.toContain(item);
    expect(said).toContain(prefs.ONLY_ONE_TEXT);
    await server.close();
  }, 45_000);

  it("preset preferences in the groups file are stored as the member's own and replace the question", async () => {
    const w = world();
    const withSeed: ProvisionedGroup = {
      ...LISBON,
      members: [
        LISBON.members[0]!,
        { ...LISBON.members[1]!, preferences: 'history, scenic views, no clubs, slow' },
      ],
    };
    const server = boot(w, 'a', { demo: false, groups: [withSeed] });
    const mock = w.mock!;
    await deliver(server, inGroup(mock, DEAN_L, '@trav hi'));
    expect(askTo(mock, DEAN_L)).toHaveLength(1);
    expect(askTo(mock, DAD_L)).toHaveLength(0);
    expect(prefs.getPrefs(server.stores, 'mem_l_dad', 'grp_lisbon')?.read).toMatchObject({
      likes: ['history', 'scenic views'],
      dislikes: ['clubs'],
      pace: 'slow',
    });
  }, 30_000);

  it('T-226 r2: "@trav budget off" survives a restart; the groups file never refills it', async () => {
    const w = world();
    const family: ProvisionedGroup = {
      ...LISBON,
      trip: { ...LISBON.trip!, splitStyle: 'family', budgetMinor: 150000 },
    };
    const first = boot(w, 'a', { demo: false, groups: [family] });
    expect(first.stores.group.trips.get('trip_lisbon')?.budget?.total?.amountMinor).toBe(150000);
    await deliver(first, inGroup(w.mock!, DEAN_L, '@trav budget off'));
    expect(first.stores.group.trips.get('trip_lisbon')?.budget).toBeUndefined();
    await first.close();

    const second = boot(w, 'b', { demo: false, groups: [family] });
    const trip = second.stores.group.trips.get('trip_lisbon')!;
    expect(trip.budget).toBeUndefined();
    expect(ledger.splitStyleOf(trip)).toBe('family');
    await second.close();
  }, 30_000);
});

describe('T-226 r4: fixing the family tab over the relay (Lisbon, one pot)', () => {
  const DEAN_F = '+12135550131';
  const DAD_F = '+12135550132';
  const FAMILY: ProvisionedGroup = {
    groupId: 'grp_fam',
    name: 'Lisbon',
    chatId: 'chat_fam',
    currency: 'EUR',
    members: [
      {
        memberId: 'mem_f_dean',
        name: 'Dean',
        address: DEAN_F,
        birthDate: '2000-01-01',
        preferences: 'good food',
      },
      {
        memberId: 'mem_f_dad',
        name: 'Dad',
        address: DAD_F,
        birthDate: '1965-05-05',
        preferences: 'history',
      },
    ],
    trip: {
      tripId: 'trip_fam',
      name: 'Lisbon',
      city: 'Lisbon',
      countryCode: 'PT',
      timeZone: 'Europe/Lisbon',
      startDate: '2026-03-12',
      endDate: '2026-03-18',
      splitStyle: 'family',
    },
  };
  const inGroup = (mock: MockRelay, from: string, text: string, replyToVendorId?: string) =>
    mock.memberMessage({
      chat: { kind: 'group', chatId: 'chat_fam' },
      from,
      text,
      ...(replyToVendorId !== undefined ? { replyToVendorId } : {}),
    });
  const deliver = async (s: TravServer, hook: Promise<SignedWebhook> | SignedWebhook) => {
    await (
      await s.relay.handleWebhook(await hook)
    ).delivered;
    await s.idle();
  };
  // The group lines Trav sent for one message.
  const said = async (
    s: TravServer,
    mock: MockRelay,
    hook: Promise<SignedWebhook> | SignedWebhook,
  ) => {
    const n = mock.sends().length;
    await deliver(s, hook);
    return sendsSince(mock, n).filter((x) => x.chat.kind === 'group');
  };
  const tab = (s: TravServer) =>
    Object.fromEntries(
      s.stores.group.expenses
        .listByTrip('trip_fam')
        .filter((e) => e.status === 'logged')
        .map((e) => [e.description, e.amount.amountMinor]),
    );

  it('the MACMINI step 11 cleanup lines work as written, after a restart', async () => {
    const w = world();
    const first = boot(w, 'a', { demo: false, groups: [FAMILY] });
    const mock = w.mock!;
    const lines = async (s: TravServer, from: string, text: string) =>
      (await said(s, mock, inGroup(mock, from, text))).map((x) => x.text.split('\n')[0]);
    expect(await lines(first, DEAN_F, '@trav I paid €40 for dinner')).toEqual([
      'logged: €40 dinner on Dean · €40 so far',
    ]);
    expect((await lines(first, DEAN_F, '@trav €37 for the museum'))[0]).toMatch(
      /^logged: €37 museum on Dean/,
    );
    expect(
      (await lines(first, DEAN_F, '@trav €25 for the fado tickets, we booked them'))[0],
    ).toMatch(/^logged: €25 fado tickets on Dean/);
    expect(tab(first)).toEqual({ dinner: 4000, museum: 3700, 'fado tickets': 2500 });
    await first.close();

    const second = boot(w, 'b', { demo: false, groups: [FAMILY] });
    // T-380 r2 #3: each delete is confirmed first; the "yes" takes it off (MACMINI step 11)
    const confirmDelete = async (what: string, undone: string): Promise<void> => {
      const q = await lines(second, DEAN_F, `@trav delete the ${what}`);
      expect(q).toHaveLength(1);
      expect(q[0]).toMatch(/"yes" and i'll take off that one$/);
      expect(await lines(second, DEAN_F, 'yes')).toEqual([undone]);
    };
    await confirmDelete('dinner', "undone: €40 dinner on Dean, it's off the tab · €62 so far");
    await confirmDelete('museum', "undone: €37 museum on Dean, it's off the tab · €25 so far");
    await confirmDelete(
      'fado tickets',
      "undone: €25 fado tickets on Dean, it's off the tab · €0 so far",
    );
    expect(tab(second)).toEqual({});
    const spent = (await lines(second, DAD_F, '@trav how much have we spent?')).join('\n');
    expect(spent).not.toMatch(/€[1-9]/);
  }, 45_000);

  it('"@trav delete my data" with an "esim data" expense on the tab runs the delete-my-data flow; the expense is untouched', async () => {
    const w = world();
    const server = boot(w, 'a', { demo: false, groups: [FAMILY] });
    const mock = w.mock!;
    await deliver(server, inGroup(mock, DEAN_F, '@trav I paid €15 for esim data'));
    expect(tab(server)).toEqual({ 'esim data': 1500 });
    const n = mock.sends().length;
    await deliver(server, inGroup(mock, DAD_F, '@trav delete my data'));
    // r5 #8: the family-pot wording arrives whole (no "share" for the screen to cut)
    expect(sendsSince(mock, n).map((s) => s.text)).toEqual([DELETED_FAMILY_TEXT]);
    expect(DELETED_FAMILY_TEXT).toBe(
      'done, i deleted your private data. what you paid stays on the family tab so the total still adds up',
    );
    expect(tab(server)).toEqual({ 'esim data': 1500 });
    const touched = server.stores.group.audit
      .listByGroup('grp_fam')
      .filter((e) => e.type === 'data.deleted' || e.type === 'ledger.entry_deleted');
    expect(touched.map((e) => e.type)).toEqual(['data.deleted']);
    // the other privacy and leave words never get the expense question
    for (const t of ['@trav remove me', '@trav remove my card', '@trav delete the album']) {
      const out = await said(server, mock, inGroup(mock, DEAN_F, t));
      for (const o of out) expect(o.text, t).not.toMatch(/which one|esim data/);
    }
    expect(tab(server)).toEqual({ 'esim data': 1500 });
  }, 45_000);

  it('an edit is undone after a restart: a reply "undo" to its "fixed:" line, 👎 on it, "@trav undo"', async () => {
    const w = world();
    const first = boot(w, 'a', { demo: false, groups: [FAMILY] });
    const mock = w.mock!;
    await deliver(first, inGroup(mock, DAD_F, '@trav I paid €12 for the museum'));
    const [fixed] = await said(
      first,
      mock,
      inGroup(mock, DEAN_F, '@trav actually the museum was €18'),
    );
    expect(fixed!.text).toBe('fixed: museum €12 → €18 on Dad · €18 so far');
    await first.close();

    // life 2: the reply "undo" to the "fixed:" line still finds it
    const second = boot(w, 'b', { demo: false, groups: [FAMILY] });
    expect(
      (await said(second, mock, inGroup(mock, DEAN_F, 'undo', fixed!.vendorMessageId))).map(
        (s) => s.text,
      ),
    ).toEqual(['put back: museum €12 on Dad · €12 so far']);
    expect(tab(second)).toEqual({ museum: 1200 });
    const [again] = await said(
      second,
      mock,
      inGroup(mock, DEAN_F, '@trav actually the museum was €18'),
    );
    await second.close();

    // life 3: 👎 on that line
    const third = boot(w, 'c', { demo: false, groups: [FAMILY] });
    const thumbs = mock.memberTapback({
      chat: { kind: 'group', chatId: 'chat_fam' },
      from: DAD_F,
      targetVendorId: again!.vendorMessageId,
      tapback: 'dislike',
    });
    expect((await said(third, mock, thumbs)).map((s) => s.text)).toEqual([
      'put back: museum €12 on Dad · €12 so far',
    ]);
    // a delete (confirmed first, T-380 r2 #3), a restart, then "@trav undo"
    await deliver(third, inGroup(mock, DEAN_F, '@trav delete the museum'));
    expect(tab(third)).toEqual({ museum: 1200 });
    await deliver(third, inGroup(mock, DEAN_F, 'yes'));
    expect(tab(third)).toEqual({});
    await third.close();
    const fourth = boot(w, 'd', { demo: false, groups: [FAMILY] });
    expect(
      (await said(fourth, mock, inGroup(mock, DEAN_F, '@trav undo'))).map((s) => s.text),
    ).toEqual(['put back: €12 museum on Dad · €12 so far']);
    expect(tab(fourth)).toEqual({ museum: 1200 });
    const undos = fourth.stores.group.audit
      .listByGroup('grp_fam')
      .filter((e) => e.payload['cause'] === 'undo');
    expect(undos).toHaveLength(3);
  }, 60_000);
});

describe('T-277 r2: the startup log says each group’s family mode in plain words', () => {
  const group = (over: Partial<ProvisionedGroup>, birth?: string): ProvisionedGroup => ({
    groupId: 'grp_fm',
    name: 'family trip',
    chatId: 'chat_fm',
    currency: 'USD',
    members: [
      { memberId: 'mem_fm_a', name: 'Pat', address: '+12135550131', birthDate: '1972-03-14' },
      {
        memberId: 'mem_fm_b',
        name: 'Kit',
        address: '+12135550132',
        ...(birth !== undefined ? { birthDate: birth } : {}),
      },
    ],
    ...over,
  });
  const familyLines = (w: World) =>
    w.logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r['event'] === 'group.family_mode');

  it('ON with a known minor; OFF and a warn with a member without a birth date; ids and counts only', () => {
    const on = world();
    boot(on, 'a', { demo: false, groups: [group({}, '2012-07-01')] });
    expect(familyLines(on)).toEqual([
      expect.objectContaining({
        level: 'info',
        groupId: 'grp_fm',
        note: 'grp_fm family mode ON (1 member under 18)',
      }),
    ]);
    const off = world();
    boot(off, 'a', { demo: false, groups: [group({})] });
    expect(familyLines(off)).toEqual([
      expect.objectContaining({
        level: 'warn',
        note: 'grp_fm family mode OFF, 1 member with no birth date: an under-18 member without a birth date is NOT protected',
      }),
    ]);
    const forced = world();
    const server = boot(forced, 'a', { demo: false, groups: [group({ familyMode: true })] });
    expect(familyLines(forced)[0]).toMatchObject({
      level: 'info',
      note: 'grp_fm family mode ON (familyMode set)',
    });
    expect(server.stores.group.groups.get('grp_fm')!.settings.familyModeForced).toBe(true);
    for (const w of [on, off, forced])
      for (const l of w.logs) expect(l).not.toMatch(/Pat|Kit|2135550|2012-07-01/u);
  });

  it('r3: a birth date added to the file on a later start reaches the store; the log says ON from the store and the group gets the family-mode notice once', async () => {
    const w = world();
    const first = boot(w, 'a', { demo: false, groups: [group({})] });
    await first.idle();
    await first.close();
    servers.splice(servers.indexOf(first), 1);
    const sendsBefore = w.mock!.sends().length;
    w.logs.length = 0;
    const second = boot(w, 'b', { demo: false, groups: [group({}, '2012-07-01')] });
    await second.idle();
    expect(second.stores.group.members.get('mem_fm_b')!.ageBand).toBe('under18');
    expect(familyLines(w)).toEqual([
      expect.objectContaining({ level: 'info', note: 'grp_fm family mode ON (1 member under 18)' }),
    ]);
    const notices = w
      .mock!.sends()
      .slice(sendsBefore)
      .filter((x) => x.chat.kind === 'group' && /family mode/iu.test(x.text));
    expect(notices).toHaveLength(1);
    await second.close();
    servers.splice(servers.indexOf(second), 1);
    const third = boot(w, 'c', { demo: false, groups: [group({}, '2012-07-01')] });
    await third.idle();
    expect(
      w.mock!.sends().filter((x) => x.chat.kind === 'group' && /family mode/iu.test(x.text)),
    ).toHaveLength(1);
    for (const l of w.logs) expect(l).not.toMatch(/Pat|Kit|2135550|2012-07-01/u);
  });

  it('r3: the file never makes a stored minor an adult; the mismatch is logged by id', async () => {
    const w = world();
    const first = boot(w, 'a', { demo: false, groups: [group({}, '2012-07-01')] });
    await first.close();
    servers.splice(servers.indexOf(first), 1);
    w.logs.length = 0;
    const second = boot(w, 'b', { demo: false, groups: [group({}, '1990-07-01')] });
    expect(second.stores.group.members.get('mem_fm_b')!.ageBand).toBe('under18');
    const rows = w.logs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows.filter((r) => r['event'] === 'group.age_mismatch')).toEqual([
      expect.objectContaining({ level: 'warn', groupId: 'grp_fm', detail: 'mem_fm_b' }),
    ]);
    expect(familyLines(w)[0]).toMatchObject({ note: 'grp_fm family mode ON (1 member under 18)' });
  });
});
