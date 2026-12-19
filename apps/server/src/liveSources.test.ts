/**
 * T-235 (D-066): nothing mock on a live line. `apps/server` on a live
 * BlueBubbles line (a fake BlueBubbles server on a real 127.0.0.1 socket,
 * offline model) runs with no fixture FX rates and no mock card, email or
 * album source:
 *
 * - "$40 for the museum" on a euro trip is not converted with a made-up
 *   rate: Trav asks once for the amount in euros and logs the answer;
 * - over three simulated days of scheduler ticks no card import job is ever
 *   scheduled or run, even for a member whose card import consent was on;
 * - card import, email import and photos are not offered in the settings
 *   view, and "card import on" gets one honest line and changes nothing;
 * - /healthz and the server object say `fx: none`, `imports: none`.
 *
 * Off a live line the same server keeps the fixture rates and the mock card
 * source (control), so the demo and the simulator are unchanged.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { createMockRelay } from '@trav/adapters';
import type { FakeBlueBubblesServer } from '@trav/adapters/testing';
import { startFakeBlueBubblesServer } from '@trav/adapters/testing';
import { BARCELONA_NOW, BOOKINGS_OFF_TEXT } from '@trav/agent';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, defaultConsent } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { resolveServerConfig } from './config.js';
import { liveSourcesCheck } from './doctor.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';
import { FX_FIXTURE_ON_LIVE_REFUSED, parseFxEnv, resolveServerSources } from './sources.js';

const PASSWORD = 'bb-server-pw-not-real-235a';
const SECRET = 'c4'.repeat(32);
const LINE = 'trav.line235@example.com';
const CHAT = 'iMessage;+;chat235000000001';
const DEAN = '+12135550135';
const DAD = '+12135550136';
const GROUP_ID = 'grp_t235';
const TRIP_ID = 'trip_t235';

const GROUP: ProvisionedGroup = {
  groupId: GROUP_ID,
  name: 'lisbon',
  chatId: CHAT,
  currency: 'EUR',
  members: [
    // Preset preferences: no prefs DM, so the sends below are only what each line caused.
    {
      memberId: 'mem_t235_dean',
      name: 'Dean',
      address: DEAN,
      birthDate: '2004-05-02',
      role: 'lead',
      preferences: 'old streets, seafood',
    },
    {
      memberId: 'mem_t235_dad',
      name: 'Dad',
      address: DAD,
      birthDate: '1968-02-02',
      preferences: 'museums, slow mornings',
    },
  ],
  trip: {
    tripId: TRIP_ID,
    name: 'lisbon',
    city: 'Lisbon',
    countryCode: 'PT',
    timeZone: 'Europe/Lisbon',
    startDate: '2026-03-12',
    endDate: '2026-03-18',
    splitStyle: 'family',
  },
};

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

interface Booted {
  readonly server: TravServer;
  readonly clock: SimulatedClock;
  readonly mirror: MockRelay;
  readonly port: number;
  /** T-313: member messages the server has finished handling (see `boot`). */
  readonly handled: () => number;
  readonly bb?: FakeBlueBubblesServer;
}

/** The server with Dean's card import consent already on (as if from before), live or on the fake relay. */
async function boot(live: boolean, extraEnv: Record<string, string> = {}): Promise<Booted> {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t235-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const clock = createSimulatedClock(BARCELONA_NOW);
  const ids = createDeterministicIdGenerator('t235');
  const stores = createMemoryStores({ clock, ids });
  stores.private.putConsent('mem_t235_dean', {
    ...defaultConsent('mem_t235_dean', GROUP_ID, clock.now()),
    cardImport: true,
    emailImport: true,
    photos: true,
  });
  const mirror = createMockRelay({
    vendor: 'bluebubbles',
    clock,
    line: LINE,
    apiKey: PASSWORD,
    webhookSecret: SECRET,
    privateApi: false,
    chats: [{ chatId: CHAT, participants: [DEAN, DAD] }],
  });
  let bb: FakeBlueBubblesServer | undefined;
  let env: Record<string, string> = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(dir, 'state') };
  if (live) {
    bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
    cleanup.push(() => bb!.close());
    env = {
      ...env,
      TRAV_RELAY_VENDOR: 'bluebubbles',
      TRAV_RELAY_LIVE: '1',
      TRAV_RELAY_API_KEY: PASSWORD,
      TRAV_RELAY_WEBHOOK_SECRET: SECRET,
      TRAV_RELAY_LINE: LINE,
      TRAV_BLUEBUBBLES_URL: bb.origin,
      TRAV_BLUEBUBBLES_PRIVATE_API: '',
    };
  }
  const server = createTravServer({
    config: resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
    env: { ...env, ...extraEnv },
    clock,
    ids,
    stores,
    log: createLogger({ clock, write: () => undefined }),
    groups: [GROUP],
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
  });
  cleanup.push(() => server.close());
  // T-313: the relay hands each event to its handlers one at a time and awaits
  // each, and the server's own handler (registered when it was created) runs
  // the whole turn. So this one runs only once the server has finished with
  // that message, whatever it sent and in how many pieces.
  let handled = 0;
  server.relay.onEvent((e) => {
    if (e.type === 'message') handled += 1;
  });
  const { port } = await server.listen();
  return {
    server,
    clock,
    mirror: live ? mirror : server.mock,
    port,
    handled: () => handled,
    ...(bb !== undefined ? { bb } : {}),
  };
}

let seq = 0;
/** A member's line through the vendor webhook; resolves with what Trav sent back. */
async function say(
  b: Booted,
  from: string,
  text: string,
  dm = false,
): Promise<{ chat: string; text: string }[]> {
  const before = b.mirror.sends().length;
  const seen = b.handled();
  seq += 1;
  const hook = await b.mirror.memberMessage({
    chat: dm ? { kind: 'dm', address: from } : { kind: 'group', chatId: CHAT },
    from,
    text,
    vendorMessageId: `T235-${String(seq)}`,
  });
  if (b.bb !== undefined) {
    const res = await fetch(`http://127.0.0.1:${String(b.port)}/relay/webhook${hook.query ?? ''}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: hook.rawBody,
    });
    expect(res.status).toBe(200);
  } else {
    const outcome = await b.server.relay.handleWebhook(hook);
    await outcome.delivered;
  }
  // T-313: wait for this message's turn to be over, never just for a first
  // send: one webhook can carry roster events whose own turn sends first (the
  // family-mode notice when the chat's roster leaves out a provisioned member),
  // and a turn can send several lines and write the ledger after the first.
  // Stopping at the first send let the rest leak into the next `say`.
  for (let i = 0; i < 1000 && b.handled() === seen; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await b.server.idle();
  await b.server.tick();
  return b.mirror
    .sends()
    .slice(before)
    .map((s) => ({ chat: s.chat.kind, text: s.text }));
}

const expenses = (b: Booted) => b.server.stores.group.expenses.listByTrip(TRIP_ID);

describe('T-235: a live line runs with no mock data source', () => {
  it('/healthz and the server say fx none and imports none; nothing mock is wired', async () => {
    const b = await boot(true);
    expect(b.server.relayConfig.live).toBe(true);
    expect(b.server.sources).toEqual({ fx: 'none', imports: 'none', weather: 'none' });
    expect(b.server.runtime.fx).toBe('none');
    expect(b.server.runtime.imports).toBe('off');
    expect(b.server.runtime.transactions).toBeUndefined();
    const res = await fetch(`http://127.0.0.1:${String(b.port)}/healthz`);
    expect(await res.json()).toMatchObject({
      mode: 'live',
      bookings: 'off',
      fx: 'none',
      imports: 'none',
    });
  }, 30_000);

  it('"$40 for the museum" gets one ask for the euro amount, then the answer is logged in euros', async () => {
    const b = await boot(true);
    const ask = await say(b, DEAN, '@trav $40 for the museum');
    expect(ask).toEqual([
      {
        chat: 'group',
        text: "what was the museum in euros? the tab's in EUR and i can't convert $40 yet",
      },
    ]);
    expect(expenses(b)).toEqual([]);
    const answer = await say(b, DEAN, '37');
    expect(answer).toHaveLength(1);
    expect(answer[0]!.text).toMatch(/^logged: €37 museum on Dean · €37 so far/);
    const logged = expenses(b);
    expect(logged).toHaveLength(1);
    expect(logged[0]!.amount).toEqual({ amountMinor: 3700, currency: 'EUR' });
    // No made-up rate anywhere: no original amount, no fx fields in the audit row.
    expect(logged[0]!.original).toBeUndefined();
    const row = b.server.stores.group.audit
      .listByGroup(GROUP_ID)
      .find((e) => e.type === 'ledger.entry_created');
    expect(row?.payload).not.toHaveProperty('fx');
  }, 30_000);

  it('three days of scheduler ticks: no card import job is scheduled or run, even with consent on', async () => {
    const b = await boot(true);
    const notes: string[] = [];
    for (let h = 0; h < 72; h += 1) {
      b.clock.advanceMs(60 * 60 * 1000);
      for (const r of await b.server.tick()) notes.push(r.note);
    }
    expect(notes.filter((n) => n.includes('card_import'))).toEqual([]);
    expect(b.server.runtime.scheduler.list().filter((j) => j.kind === 'card_import')).toEqual([]);
    const types = b.server.stores.group.audit.listByGroup(GROUP_ID).map((e) => e.type);
    expect(types.filter((t) => t.startsWith('card_import') || t.startsWith('email'))).toEqual([]);
    // The recaps still ran on schedule (the ticks did drain jobs).
    expect(notes.some((n) => n.startsWith('scheduled:'))).toBe(true);
  }, 60_000);

  it('settings never offer card, email or photos; "card import on" is one honest line and changes nothing', async () => {
    const b = await boot(true);
    const view = await say(b, DEAN, 'settings', true);
    expect(view).toHaveLength(1);
    expect(view[0]!.text).not.toMatch(/card|email|photos/);
    for (const line of ['card import on', 'email import on', 'photos on']) {
      const out = await say(b, DAD, line, true);
      expect(out).toHaveLength(1);
      expect(out[0]!.text).toMatch(/^(?:i can't connect cards or email|there's no shared album)/);
    }
    const dad = b.server.stores.private.getConsent('mem_t235_dad', GROUP_ID);
    expect(dad?.cardImport ?? false).toBe(false);
    expect(dad?.emailImport ?? false).toBe(false);
    expect(dad?.photos ?? false).toBe(false);
  }, 30_000);

  it('control: off a live line the fixture rates and the mock card source are still wired', async () => {
    const b = await boot(false);
    expect(b.server.sources).toEqual({ fx: 'fixture', imports: 'mock', weather: 'fixture' });
    expect(b.server.health()).toMatchObject({ mode: 'mock', fx: 'fixture', imports: 'mock' });
    expect(b.server.runtime.transactions).toBeDefined();
    expect(b.server.runtime.scheduler.list().some((j) => j.kind === 'card_import')).toBe(true);
    const out = await say(b, DEAN, '@trav $40 for the museum');
    expect(out[0]!.text).toMatch(/^logged: \$40 museum \(≈€/);
  }, 30_000);
});

describe('docs/MACMINI.md smoke test, on a live line (family pot, bookings off, euros only)', () => {
  it('each step says what the runbook says', async () => {
    const b = await boot(true);
    const texts = async (from: string, text: string, dm = false) =>
      (await say(b, from, text, dm)).map((o) => o.text);
    // 3. a euro expense: one pot, no shares
    const dinner = await texts(DEAN, '@trav I paid €40 for dinner');
    expect(dinner.join('\n')).toMatch(/^logged: €40 dinner on Dean · €40 so far/m);
    // 4. the money ask: totals and who paid, never a debt
    const owe = (await texts(DAD, '@trav what do I owe?')).join('\n');
    expect(owe).toMatch(/Dean's paid €40/);
    expect(owe).not.toMatch(/\bowes?\b|\beach\b|→/);
    // 5. a dollar amount: asked once in euros, then logged
    expect(await texts(DEAN, '@trav $40 for the museum')).toEqual([
      "what was the museum in euros? the tab's in EUR and i can't convert $40 yet",
    ]);
    const museum = await texts(DEAN, '37');
    expect(museum.join('\n')).toMatch(/^logged: €37 museum on Dean · €77 so far/m);
    // 8. a booking ask: the one line; a stated price is still an expense
    expect(await texts(DEAN, '@trav get us 2 tickets for fado tonight')).toEqual([
      BOOKINGS_OFF_TEXT,
    ]);
    const fado = await texts(DEAN, '@trav €25 for the fado tickets, we booked them');
    expect(fado.join('\n')).toMatch(/^logged: €25 /m);
    // 7. a DM is answered in the DM
    const dm = await say(b, DEAN, 'how much have we spent?', true);
    expect(dm.length).toBeGreaterThan(0);
    for (const o of dm) expect(o.chat).toBe('dm');
    expect(dm.map((o) => o.text).join('\n')).toMatch(/€102/);
  }, 60_000);
});

describe('T-235: resolveServerSources and the doctor', () => {
  it('a live line: fx none and imports none; TRAV_FX=fixture is refused', () => {
    expect(resolveServerSources({}, { live: true })).toEqual({
      fx: 'none',
      imports: 'none',
      weather: 'none',
    });
    expect(resolveServerSources({ TRAV_FX: 'none' }, { live: true }).fx).toBe('none');
    expect(() => resolveServerSources({ TRAV_FX: 'fixture' }, { live: true })).toThrow(
      FX_FIXTURE_ON_LIVE_REFUSED,
    );
  });

  it('off a live line: the fixture rates and the mocks by default; TRAV_FX=none turns FX off', () => {
    expect(resolveServerSources({}, { live: false })).toEqual({
      fx: 'fixture',
      imports: 'mock',
      weather: 'fixture',
    });
    expect(resolveServerSources({ TRAV_FX: 'none' }, { live: false }).fx).toBe('none');
    expect(() => parseFxEnv('sometimes')).toThrow(/^TRAV_FX must be live, fixture or none$/);
  });

  it('a live server refuses to start with TRAV_FX=fixture', async () => {
    await expect(boot(true, { TRAV_FX: 'fixture' })).rejects.toThrow(FX_FIXTURE_ON_LIVE_REFUSED);
  }, 30_000);

  it('pnpm server:doctor reports the live sources (names and fixed text only)', () => {
    expect(liveSourcesCheck({})).toEqual({
      name: 'live sources',
      status: 'pass',
      note: 'fx none (other currencies are asked in the trip currency) · card, email and album imports none · weather none (TRAV_WEATHER=live answers weather asks and adds a line to the morning message)',
    });
    const bad = liveSourcesCheck({ TRAV_FX: 'fixture' });
    expect(bad.status).toBe('fail');
    expect(bad.note).toBe(FX_FIXTURE_ON_LIVE_REFUSED);
    expect(liveSourcesCheck({ TRAV_FX: 'sometimes' })).toMatchObject({
      status: 'fail',
      note: 'TRAV_FX must be live, fixture or none',
    });
  });
});
