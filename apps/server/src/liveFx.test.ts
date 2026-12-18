/**
 * T-261: `TRAV_FX=live` on a live BlueBubbles line (fake BlueBubbles server
 * on 127.0.0.1, offline model). Rates come from recorded Frankfurter answers
 * (`fixtures/fx/frankfurter/recorded.json`) through the server's `fxFetch`
 * seam; the global `fetch` used by the adapter is never the network.
 *
 * - "$40 for the museum" on a euro trip is converted at the ECB reference
 *   rate for the expense's date (a saturday: friday's rate), stored with the
 *   original amount, rate, rate date and source, and the "logged:" line says
 *   which rate and day, never what the bank charged. Family pot and friends.
 * - One request per pair and day (the cache in the runtime state table).
 * - A rate that can't be had: exactly the T-235 ask, then the answer logs.
 * - A correction after a converted log replaces the converted amount; undo works.
 * - Startup rules for every TRAV_FX value on a live and a non-live line, and
 *   TRAV_FX_URL; the doctor's live sources line.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { ECB_REFERENCE_SOURCE, FX_URL_INVALID, createMockRelay } from '@trav/adapters';
import type { FakeBlueBubblesServer, RecordedFrankfurter } from '@trav/adapters/testing';
import { createRecordedFrankfurter, startFakeBlueBubblesServer } from '@trav/adapters/testing';
import { BARCELONA_NOW } from '@trav/agent';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { resolveServerConfig } from './config.js';
import { liveSourcesCheck } from './doctor.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';
import {
  FX_ENV_INVALID,
  FX_FIXTURE_ON_LIVE_REFUSED,
  parseFxEnv,
  resolveFxBaseUrl,
  resolveServerSources,
} from './sources.js';

const PASSWORD = 'bb-server-pw-not-real-261a';
const SECRET = 'd5'.repeat(32);
const LINE = 'trav.line261@example.com';
const CHAT = 'iMessage;+;chat261000000001';
const DEAN = '+12135550161';
const DAD = '+12135550162';
const GROUP_ID = 'grp_t261';
const TRIP_ID = 'trip_t261';

function group(splitStyle: 'family' | 'friends'): ProvisionedGroup {
  return {
    groupId: GROUP_ID,
    name: 'lisbon',
    chatId: CHAT,
    currency: 'EUR',
    members: [
      {
        memberId: 'mem_t261_dean',
        name: 'Dean',
        address: DEAN,
        birthDate: '2004-05-02',
        role: 'lead',
        preferences: 'old streets, seafood',
      },
      {
        memberId: 'mem_t261_dad',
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
      splitStyle,
    },
  };
}

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

interface Booted {
  readonly server: TravServer;
  readonly clock: SimulatedClock;
  readonly mirror: MockRelay;
  readonly port: number;
  readonly rec: RecordedFrankfurter;
  readonly bb?: FakeBlueBubblesServer;
}

async function boot(
  live: boolean,
  extraEnv: Record<string, string>,
  splitStyle: 'family' | 'friends' = 'family',
  recorded: Parameters<typeof createRecordedFrankfurter>[0] = [],
): Promise<Booted> {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t261-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const clock = createSimulatedClock(BARCELONA_NOW);
  const ids = createDeterministicIdGenerator('t261');
  const stores = createMemoryStores({ clock, ids });
  const rec = createRecordedFrankfurter(recorded);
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
    groups: [group(splitStyle)],
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
    fxFetch: rec.fetch,
  });
  cleanup.push(() => server.close());
  const { port } = await server.listen();
  return {
    server,
    clock,
    mirror: live ? mirror : server.mock,
    port,
    rec,
    ...(bb !== undefined ? { bb } : {}),
  };
}

let seq = 0;
async function say(b: Booted, from: string, text: string): Promise<string[]> {
  const before = b.mirror.sends().length;
  seq += 1;
  const hook = await b.mirror.memberMessage({
    chat: { kind: 'group', chatId: CHAT },
    from,
    text,
    vendorMessageId: `T261-${String(seq)}`,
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
  for (let i = 0; i < 200 && b.mirror.sends().length === before; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await b.server.idle();
    await b.server.tick();
  }
  return b.mirror
    .sends()
    .slice(before)
    .filter((s) => s.chat.kind === 'group') // the friends trip's one-time pay-apps DMs aside
    .map((s) => s.text);
}

const expenses = (b: Booted) => b.server.stores.group.expenses.listByTrip(TRIP_ID);
const LIVE = { TRAV_FX: 'live' };
const RATE_LINE =
  "converted at the ECB reference rate for fri mar 13 (1.0842 per €1). your bank's may differ";

describe('T-261: TRAV_FX=live on a live line', () => {
  it('health, server and runtime say fx live', async () => {
    const b = await boot(true, LIVE);
    expect(b.server.sources).toEqual({ fx: 'live', imports: 'none' });
    expect(b.server.runtime.fx).toBe('live');
    const res = await fetch(`http://127.0.0.1:${String(b.port)}/healthz`);
    expect(await res.json()).toMatchObject({ mode: 'live', fx: 'live', imports: 'none' });
    expect(b.rec.requests()).toEqual([]);
  }, 30_000);

  it('family pot: "$40 for the museum" is converted at friday\'s ECB rate and says so', async () => {
    const b = await boot(true, LIVE);
    const out = await say(b, DEAN, '@trav $40 for the museum');
    expect(out).toEqual([
      `logged: $40 museum (≈€36.89) on Dean · €36.89 so far\n${RATE_LINE}, tell me the euro amount and i'll fix it\nreply "undo"`,
    ]);
    expect(out[0]).not.toMatch(/your bank charged|bank rate is|card rate is/i);
    const [e] = expenses(b);
    expect(e!.amount).toEqual({ amountMinor: 3689, currency: 'EUR' });
    expect(e!.original).toEqual({
      amount: { amountMinor: 4000, currency: 'USD' },
      rate: '1.0842',
      rateDate: '2026-03-13',
      source: ECB_REFERENCE_SOURCE,
    });
    const row = b.server.stores.group.audit
      .listByGroup(GROUP_ID)
      .find((a) => a.type === 'ledger.entry_created');
    expect(row?.payload).toMatchObject({
      fx: {
        originalMinor: 4000,
        originalCurrency: 'USD',
        rate: '1.0842',
        rateDate: '2026-03-13',
        rateSource: ECB_REFERENCE_SOURCE,
      },
    });
    // a second dollar expense the same day: no second request (the cache)
    const more = await say(b, DAD, '@trav $12 for coffee');
    expect(more.join('\n')).toMatch(/^logged: \$12 coffee \(≈€11\.07\) on Dad/);
    expect(b.rec.requests()).toEqual([
      'https://api.frankfurter.dev/v2/rate/eur/usd?date=2026-03-14&providers=ECB',
    ]);
    const cached = b.server.stores.group.runtime.list('fx_rate', { groupId: null });
    expect(cached.map((c) => c.key)).toEqual(['EUR/USD/2026-03-14']);
  }, 30_000);

  it('family pot: a correction after a converted log replaces the converted amount; undo puts it back', async () => {
    const b = await boot(true, LIVE);
    await say(b, DEAN, '@trav $40 for the museum');
    const fixed = await say(b, DEAN, '@trav actually the museum was €37');
    expect(fixed.join('\n')).toMatch(/^fixed: museum €36\.89 → €37 · €37 so far/);
    const [e] = expenses(b);
    expect(e!.amount).toEqual({ amountMinor: 3700, currency: 'EUR' });
    expect(e!.original).toBeUndefined();
    const undone = await say(b, DEAN, '@trav undo');
    expect(undone.join('\n')).toMatch(/36\.89/);
    const [back] = expenses(b);
    expect(back!.amount).toEqual({ amountMinor: 3689, currency: 'EUR' });
    expect(back!.original?.source).toBe(ECB_REFERENCE_SOURCE);
  }, 30_000);

  it('family pot: undo right after a converted log takes it off the tab', async () => {
    const b = await boot(true, LIVE);
    await say(b, DEAN, '@trav $40 for the museum');
    const undone = await say(b, DEAN, '@trav undo');
    expect(undone.join('\n')).toMatch(
      /^undone: \$40 museum \(≈€36\.89\) on Dean, it's off the tab/,
    );
    expect(expenses(b).filter((x) => x.status !== 'undone')).toEqual([]);
  }, 30_000);

  it('friends split: the logged line has the shares and the rate line; undo works', async () => {
    const b = await boot(true, LIVE, 'friends');
    const out = await say(b, DEAN, '@trav I paid $40 for the museum, split with everyone');
    expect(out, JSON.stringify(out)).toHaveLength(1);
    const lines = out[0]!.split('\n');
    expect(lines[0]).toMatch(
      /^logged: \$40 museum \(≈€36\.89\) on Dean, 2 ways → €18\.4[45] each$/,
    );
    expect(lines[1]).toBe(RATE_LINE);
    expect(lines[2]).toBe('reply "undo" or tell me what to change');
    expect(expenses(b)[0]!.original?.rate).toBe('1.0842');
    const undone = await say(b, DEAN, '@trav undo');
    expect(undone.join('\n')).toMatch(/^undone: \$40 museum \(≈€36\.89\) on Dean/);
  }, 30_000);

  it('the fetch fails: exactly the T-235 ask, then the answer is logged in euros', async () => {
    const b = await boot(true, LIVE);
    b.rec.fail();
    const ask = await say(b, DEAN, '@trav $40 for the museum');
    expect(ask).toEqual([
      "what was the museum in euros? the tab's in EUR and i can't convert $40 yet",
    ]);
    expect(expenses(b)).toEqual([]);
    const answer = await say(b, DEAN, '37');
    expect(answer.join('\n')).toMatch(/^logged: €37 museum on Dean · €37 so far\nreply "undo"$/);
    expect(expenses(b)[0]!.original).toBeUndefined();
  }, 30_000);

  it('an answer with no rate for the currency: the same ask, nothing logged', async () => {
    // the recorded "missing currency" answer, served for pounds
    const path = '/v2/rate/eur/gbp?date=2026-03-14&providers=ECB';
    const body = '{"amount":1.0,"base":"EUR","date":"2026-03-13","rates":{}}';
    const b = await boot(true, LIVE, 'family', [{ path, status: 200, body }]);
    const ask = await say(b, DEAN, '@trav £40 for the museum');
    expect(ask).toEqual([
      "what was the museum in euros? the tab's in EUR and i can't convert £40 yet",
    ]);
    expect(expenses(b)).toEqual([]);
    expect(b.rec.requests()).toEqual([`https://api.frankfurter.dev${path}`]);
  }, 30_000);
});

describe('T-261: nothing changes with TRAV_FX none or fixture', () => {
  it('off a live line, fixture: the converted line has no rate line and no request is made', async () => {
    const b = await boot(false, {});
    const out = await say(b, DEAN, '@trav $40 for the museum');
    expect(out.join('\n')).toMatch(/^logged: \$40 museum \(≈€/);
    expect(out.join('\n')).not.toMatch(/ECB|reference rate|bank/);
    expect(b.rec.requests()).toEqual([]);
  }, 30_000);

  it('a live line with TRAV_FX unset: the ask, and no request', async () => {
    const b = await boot(true, {});
    expect(await say(b, DEAN, '@trav $40 for the museum')).toEqual([
      "what was the museum in euros? the tab's in EUR and i can't convert $40 yet",
    ]);
    expect(b.rec.requests()).toEqual([]);
  }, 30_000);
});

describe('T-261: startup rules and the doctor', () => {
  it('each TRAV_FX value on a live line', () => {
    const live = { live: true };
    expect(resolveServerSources({}, live).fx).toBe('none');
    expect(resolveServerSources({ TRAV_FX: 'none' }, live).fx).toBe('none');
    expect(resolveServerSources({ TRAV_FX: 'live' }, live).fx).toBe('live');
    expect(resolveServerSources({ TRAV_FX: ' LIVE ' }, live).fx).toBe('live');
    expect(() => resolveServerSources({ TRAV_FX: 'fixture' }, live)).toThrow(
      FX_FIXTURE_ON_LIVE_REFUSED,
    );
    expect(() => resolveServerSources({ TRAV_FX: 'ecb' }, live)).toThrow(FX_ENV_INVALID);
  });

  it('each TRAV_FX value off a live line', () => {
    const mock = { live: false };
    expect(resolveServerSources({}, mock).fx).toBe('fixture');
    expect(resolveServerSources({ TRAV_FX: 'none' }, mock).fx).toBe('none');
    expect(resolveServerSources({ TRAV_FX: 'fixture' }, mock).fx).toBe('fixture');
    expect(resolveServerSources({ TRAV_FX: 'live' }, mock).fx).toBe('live');
    expect(() => parseFxEnv('sometimes')).toThrow(FX_ENV_INVALID);
  });

  it('TRAV_FX_URL: default v2, https only, refused at startup otherwise', async () => {
    expect(resolveFxBaseUrl({})).toBe('https://api.frankfurter.dev/v2');
    expect(resolveFxBaseUrl({ TRAV_FX_URL: 'https://api.frankfurter.dev/v3/' })).toBe(
      'https://api.frankfurter.dev/v3',
    );
    for (const bad of ['http://api.frankfurter.dev/v2', 'https://x.example/v2?k=1', 'nope']) {
      expect(() =>
        resolveServerSources({ TRAV_FX: 'live', TRAV_FX_URL: bad }, { live: true }),
      ).toThrow(FX_URL_INVALID);
    }
    await expect(
      boot(true, { TRAV_FX: 'live', TRAV_FX_URL: 'http://api.frankfurter.dev/v2' }),
    ).rejects.toThrow(FX_URL_INVALID);
  }, 30_000);

  it('a live server starts with TRAV_FX=live and refuses fixture', async () => {
    await expect(boot(true, { TRAV_FX: 'fixture' })).rejects.toThrow(FX_FIXTURE_ON_LIVE_REFUSED);
    const b = await boot(true, { TRAV_FX: 'live' });
    expect(b.server.health().fx).toBe('live');
  }, 30_000);

  it('the doctor names the source (never a URL value) and fails a bad one', () => {
    expect(liveSourcesCheck({ TRAV_FX: 'live' })).toEqual({
      name: 'live sources',
      status: 'pass',
      note: 'fx live (ECB reference rates from api.frankfurter.dev; asked in the trip currency when a rate is missing) · card, email and album imports none',
    });
    const custom = liveSourcesCheck({ TRAV_FX: 'live', TRAV_FX_URL: 'https://fx.example/v2' });
    expect(custom.status).toBe('pass');
    expect(custom.note).not.toContain('fx.example');
    expect(custom.note).toContain('TRAV_FX_URL');
    expect(liveSourcesCheck({ TRAV_FX: 'live', TRAV_FX_URL: 'http://fx.example' })).toEqual({
      name: 'live sources',
      status: 'fail',
      note: FX_URL_INVALID,
    });
    expect(liveSourcesCheck({ TRAV_FX: 'nope' })).toMatchObject({
      status: 'fail',
      note: FX_ENV_INVALID,
    });
  });
});
