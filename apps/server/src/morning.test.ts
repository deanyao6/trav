/**
 * T-232 (D-063): the morning message on the real server loop (SQLite stores,
 * the stored scheduler, `tick()` on the clock), for a provisioned Lisbon
 * group: the first trip day's ideas-only good morning goes out once at
 * 10:00 Lisbon time; a restart never sends it again; a server that was down
 * at 10:00 and comes back within the catch-up window still sends it, once;
 * one that comes back later skips it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const LISBON: ProvisionedGroup = {
  groupId: 'grp_lisbon',
  name: 'Lisbon',
  chatId: 'chat_lisbon',
  currency: 'EUR',
  members: [
    {
      memberId: 'mem_dean',
      name: 'Dean',
      address: '+12135550121',
      birthDate: '1996-01-01',
      role: 'lead',
    },
    {
      memberId: 'mem_dad',
      name: 'Dad',
      address: '+12135550122',
      birthDate: '1964-05-05',
      preferences: 'history, seafood and scenic views',
    },
  ],
  trip: {
    tripId: 'trip_lisbon',
    name: 'Lisbon',
    city: 'Lisbon',
    countryCode: 'PT',
    timeZone: 'Europe/Lisbon',
    startDate: '2026-12-13',
    endDate: '2026-12-17',
  },
};

interface World {
  readonly dir: string;
  readonly clock: SimulatedClock;
  mock?: MockRelay;
}

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(startAt: string): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t232-'));
  dirs.push(dir);
  return { dir, clock: createSimulatedClock(startAt) };
}

function boot(
  w: World,
  life: string,
  groups: readonly ProvisionedGroup[] = [LISBON],
  env: Readonly<Record<string, string>> = {},
  logLines: string[] = [],
): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    },
    // T-260: weather off here (these pin the morning text); weather.test.ts has it on.
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state'), TRAV_WEATHER: 'none', ...env },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: (l) => logLines.push(l) }),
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
    groups,
  });
  servers.push(server);
  return server;
}

function mornings(w: World): string[] {
  return (w.mock?.sends() ?? [])
    .filter((s) => s.chat.kind === 'group' && s.kind === 'message')
    .map((s) => s.text ?? '')
    .filter((t) => t.startsWith('morning, day'));
}

async function stop(s: TravServer): Promise<void> {
  servers.splice(servers.indexOf(s), 1);
  await s.close();
}

describe('T-232: the morning message on the server clock', () => {
  it('first trip day at 10:00 Lisbon: one ideas-only good morning; a restart never repeats it', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    expect(mornings(w)).toEqual([]);
    w.clock.set('2026-12-13T10:00:00+00:00');
    await a.tick();
    await a.paced.tick();
    expect(mornings(w)).toHaveLength(1);
    expect(mornings(w)[0]!.split('\n')[0]).toBe('morning, day 1 in Lisbon ☀️ ideas for today:');
    await stop(a);

    w.clock.set('2026-12-13T10:20:00+00:00');
    const b = boot(w, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(w)).toHaveLength(1);
  });

  it('T-260: off a live line the fixture weather is the default: one clause, marked as made up', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a', [LISBON], { TRAV_WEATHER: '' });
    expect(a.sources.weather).toBe('fixture');
    w.clock.set('2026-12-13T10:00:00+00:00');
    await a.tick();
    await a.paced.tick();
    expect(mornings(w)[0]!.split('\n')[0]).toBe(
      'morning, day 1 in Lisbon ☀️ high 21°C, 10% chance of rain (via a made-up demo forecast). ideas for today:',
    );
    await stop(a);
  });

  it('down at 10:00, back at 11:15: the missed morning still goes out, once', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    await stop(a);
    w.clock.set('2026-12-13T11:15:00+00:00');
    const b = boot(w, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(w)).toHaveLength(1);
    await stop(b);
    const c = boot(w, 'c');
    await c.tick();
    await c.paced.tick();
    expect(mornings(w)).toHaveLength(1);
  });

  it('first boot at 10:40 (never queued) catches up; first boot at 13:00 skips the stale morning', async () => {
    const w = world('2026-12-13T10:40:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    await a.paced.tick();
    expect(mornings(w)).toHaveLength(1);

    const late = world('2026-12-13T13:00:00+00:00');
    const b = boot(late, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(late)).toEqual([]);
  });

  it('r2 #5: a morning claimed and never sent is an error line at the next boot (group, date, reason), never a chat line', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    // the process died between the claim and the send
    a.stores.group.runtime.put({
      namespace: 'morning_sent',
      groupId: 'grp_lisbon',
      tripId: 'trip_lisbon',
      key: '2026-12-13',
      value: { at: '2026-12-13T10:00:00+00:00', state: 'claimed' },
    });
    await stop(a);
    w.clock.set('2026-12-13T10:05:00+00:00');
    const lines: string[] = [];
    const b = boot(w, 'b', [LISBON], {}, lines);
    await b.tick();
    await b.paced.tick();
    const lost = lines.filter((l) => l.includes('morning.lost'));
    expect(lost).toHaveLength(1);
    const rec = JSON.parse(lost[0]!) as Record<string, unknown>;
    expect(rec).toMatchObject({
      level: 'error',
      event: 'morning.lost',
      groupId: 'grp_lisbon',
      date: '2026-12-13',
      reason: 'unsent_at_restart',
    });
    expect(mornings(w)).toEqual([]);
    expect((w.mock?.sends() ?? []).filter((s) => s.chat.kind === 'group')).toEqual([]);
  });
});

// ---------- T-226 x T-232: the real Lisbon setup, one family pot ----------

/** Dean and Dad, both adults, one family pot in EUR, bookings off (the dogfood line). */
const LISBON_FAMILY: ProvisionedGroup = {
  ...LISBON,
  members: LISBON.members.map(({ preferences: _p, ...m }) => m),
  trip: { ...LISBON.trip!, splitStyle: 'family', budgetMinor: 150000 },
};

/** What must never appear in a family pot's outbound text (as lisbonFamily.test.ts). */
const DEBT_WORDING =
  /\bowes?\b|\bowed\b|\bowing\b|→|\beach\b|\d+ ways\b|\bvenmo\b|\bzelle\b|cash ?app|paypal|revolut|pay link|\bsettle up\b|square up|your share|running tab/i;

async function say(s: TravServer, w: World, from: string, text: string): Promise<void> {
  const hook = await w.mock!.memberMessage({
    chat: { kind: 'group', chatId: LISBON.chatId },
    from,
    text,
  });
  await (
    await s.relay.handleWebhook(hook)
  ).delivered;
  await s.idle();
  await s.paced.tick();
}

function groupTextsSince(w: World, n: number): string[] {
  return (w.mock?.sends() ?? [])
    .slice(n)
    .filter((s) => s.chat.kind === 'group' && s.kind === 'message')
    .map((s) => s.text ?? '');
}

describe('T-232 x T-226: Lisbon, two adults, family pot, EUR, bookings off', () => {
  it('day 1: ideas-only good morning; day 2: the pot recap, then the ideas, never a debt', async () => {
    const w = world('2026-12-12T20:00:00+00:00');
    const s = boot(w, 'a', [LISBON_FAMILY], { TRAV_BOOKINGS: 'off' });
    expect(s.bookings).toBe('off');
    await s.tick();
    const trip = s.stores.group.trips.get('trip_lisbon')!;
    expect(trip).toMatchObject({ splitStyle: 'family', currency: 'EUR' });
    expect(s.stores.group.groups.get('grp_lisbon')!.settings.morningIdeas).toBe(true);

    // ---- day 1, 10:00 Lisbon: ideas only ----
    let n = w.mock?.sends().length ?? 0;
    w.clock.set('2026-12-13T10:00:00+00:00');
    await s.tick();
    await s.paced.tick();
    const day1 = groupTextsSince(w, n);
    expect(day1).toHaveLength(1);
    expect(day1[0]).toMatch(/^morning, day 1 in Lisbon ☀️ ideas for today:\n/u);
    expect(day1[0]).not.toMatch(/yesterday|so far|budget/u);

    // ---- day 1 spending ----
    w.clock.set('2026-12-13T20:30:00+00:00');
    await say(s, w, '+12135550121', '@trav I paid €84 for dinner');
    w.clock.set('2026-12-13T22:10:00+00:00');
    await say(s, w, '+12135550122', '@trav I paid €12.50 for the taxi');

    // ---- day 2, 10:00: the pot recap with the ideas after it, one message ----
    n = w.mock?.sends().length ?? 0;
    w.clock.set('2026-12-14T10:00:00+00:00');
    await s.tick();
    await s.paced.tick();
    const day2 = groupTextsSince(w, n);
    expect(day2).toHaveLength(1);
    const text = day2[0]!;
    const [body, ideas] = text.split('\nideas for today:\n');
    expect(ideas, text).toBeDefined();
    // T-226's pot recap: yesterday's list, the totals, the budget pace
    expect(body).toMatch(/^yesterday: /m);
    expect(body).toMatch(/€96\.50 yesterday · €96\.50 so far/);
    expect(body).toMatch(/of the €1,500 budget left/);
    // then 2-3 ideas, each "<when> · <what>"
    const lines = ideas!.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.length).toBeLessThanOrEqual(3);
    for (const l of lines) expect(l).toMatch(/^[a-z0-9 ]+ · \S/u);
    // never the friends block, never a booking or a price in the ideas
    for (const t of [...day1, ...day2]) expect(t, t).not.toMatch(DEBT_WORDING);
    expect(ideas).not.toMatch(/€|\bbook|\bticket|\breserv/iu);

    // a restart the same morning sends nothing more
    await stop(s);
    n = w.mock?.sends().length ?? 0;
    w.clock.set('2026-12-14T10:30:00+00:00');
    const b = boot(w, 'b', [LISBON_FAMILY], { TRAV_BOOKINGS: 'off' });
    await b.tick();
    await b.paced.tick();
    expect(groupTextsSince(w, n)).toEqual([]);
  });
});
