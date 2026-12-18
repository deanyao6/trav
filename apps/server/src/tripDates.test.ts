/**
 * T-296 (QA Q7): a trip provisioned from the groups file is stored as
 * `planning`, and nothing moved it on, so on its own dates roast mode read it
 * as over ("the trip's over, so roast mode stays off", `roast.suppressed
 * cause:trip_over`). The fix reads every trip's status through
 * `tripStatusAt` (core), on the trip's own calendar. This file drives the
 * server end to end over the fake relay, with the clock written in UTC as the
 * real server's system clock writes it, plus the controls that must stay
 * blocked: roast off, a family group with a minor, an unconfirmed age, before
 * the trip and after it. A row stored before the fix (an existing database)
 * reads correctly with no migration.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import type { AuditEvent, SimulatedClock } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  safety,
  tripStatusAt,
} from '@trav/core';
import { createSqliteStores } from '@trav/core/storage';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import { parseGroupsFile, provisionGroups } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
type Json = { groups: Record<string, unknown>[] };
const read = (name: string): Json =>
  JSON.parse(readFileSync(join(ROOT, 'deploy', name), 'utf8')) as Json;

const TRIP_OVER = "the trip's over, so roast mode stays off";
const NOT_STARTED = 'roasts start when the trip does';
const MODE_OFF = "roast mode is off. a lead can turn it on with '@trav roast mode on'";

const FRIENDS = 'grp_friends';
const CHAT = 'iMessage;+;chat296000111';
const ALEX = '+15550002961';
const BEA = '+15550002962';
const CAM = '+15550002963';

/**
 * A friends trip in the TCI example's zone (west of UTC: the late evening of
 * a trip day is already the next day in UTC), 17 to 21 Dec like QA's journey
 * F. Everyone has a birth date unless `unconfirmed` drops Cam's.
 */
function friends(opts: { unconfirmed?: boolean } = {}): Json {
  const tci = read('groups.tci.example.json').groups[0]!;
  const trip = tci['trip'] as Record<string, unknown>;
  return {
    groups: [
      {
        groupId: FRIENDS,
        name: 'the crew',
        chatId: CHAT,
        currency: 'USD',
        members: [
          {
            memberId: 'mem_alex',
            name: 'Alex',
            addresses: [ALEX],
            birthDate: '1994-02-02',
            role: 'lead',
          },
          { memberId: 'mem_bea', name: 'Bea', addresses: [BEA], birthDate: '1995-03-03' },
          {
            memberId: 'mem_cam',
            name: 'Cam',
            addresses: [CAM],
            ...(opts.unconfirmed === true ? {} : { birthDate: '1996-04-04' }),
          },
        ],
        trip: {
          ...trip,
          tripId: 'trip_friends',
          name: 'the crew',
          startDate: '2026-12-17',
          endDate: '2026-12-21',
          splitStyle: 'friends',
        },
      },
    ],
  };
}

/** The TCI example as shipped (a family group with a minor), on its own dates. */
const TCI = read('groups.tci.example.json');
const TCI_CHAT = (TCI.groups[0]!['chatId'] as string) ?? '';
const TCI_LEAD = '+15555550101';
const TCI_ADULT = '+15555550103';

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
function world(nowUtc: string): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t296-'));
  dirs.push(dir);
  return { dir, clock: createSimulatedClock(nowUtc) };
}
const dbOf = (w: World): string => join(w.dir, '.trav', 'trav.sqlite');

function boot(w: World, life: string, json: Json): TravServer {
  const server = createTravServer({
    config: { ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }), sqlitePath: dbOf(w) },
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state'), TRAV_WEATHER: 'none' },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: () => undefined }),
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
    groups: parseGroupsFile(json, w.clock.now()),
  });
  servers.push(server);
  return server;
}

/** One group message; returns the group texts Trav sent for it. */
async function say(s: TravServer, w: World, chat: string, from: string, text: string) {
  const n = w.mock!.sends().length;
  const hook = await w.mock!.memberMessage({ chat: { kind: 'group', chatId: chat }, from, text });
  await (
    await s.relay.handleWebhook(hook)
  ).delivered;
  await s.idle();
  await s.paced.tick();
  return w
    .mock!.sends()
    .slice(n)
    .filter((x) => x.chat.kind === 'group' && x.kind === 'message')
    .map((x) => x.text ?? '');
}

const roastAudits = (s: TravServer, groupId: string): AuditEvent[] =>
  s.stores.group.audit
    .listByGroup(groupId)
    .filter((e) => e.type === 'roast.suppressed' || e.type === 'roast.generated');

/** Roast mode on, Alex opts in, logs a spend, asks for a roast; the reply to the ask. */
async function roastTurn(s: TravServer, w: World): Promise<string[]> {
  await say(s, w, CHAT, ALEX, '@trav roast mode on');
  await say(
    s,
    w,
    CHAT,
    ALEX,
    '@trav I paid $96 for cocktails at the swim-up bar, split with everyone',
  );
  await say(s, w, CHAT, ALEX, '@trav roast me');
  return say(s, w, CHAT, BEA, '@trav roast alex for the cocktails');
}

/** 20:00 in Grand Turk (UTC-5) on `date`, written in UTC as the system clock does: the next UTC day. */
const eveningUtc = (date: string): string => {
  const d = new Date(`${date}T20:00:00-05:00`);
  return d.toISOString();
};

describe('T-296 a provisioned trip is on during its own dates (server, UTC clock)', () => {
  it('the stored trip stays planning; its status reads active on every trip day, by Grand Turk dates', () => {
    const w = world(eveningUtc('2026-12-19'));
    const s = boot(w, 'a', friends());
    const trip = s.stores.group.trips.get('trip_friends')!;
    expect(trip.status).toBe('planning');
    const table: [string, string][] = [
      [eveningUtc('2026-12-16'), 'planning'], // the day before (01:00Z on the 17th)
      [new Date('2026-12-17T00:00:00-05:00').toISOString(), 'active'], // first minute
      [eveningUtc('2026-12-19'), 'active'], // a middle day
      [new Date('2026-12-21T23:59:00-05:00').toISOString(), 'active'], // last day, late evening
      [new Date('2026-12-22T00:00:00-05:00').toISOString(), 'ended'], // the day after
    ];
    for (const [now, status] of table)
      expect([now, tripStatusAt(trip, now)]).toEqual([now, status]);
  });

  it('QA Q7: "@trav roast …" on 19 Dec of a 17 to 21 Dec trip roasts; never "the trip\'s over"', async () => {
    const w = world(eveningUtc('2026-12-19'));
    const s = boot(w, 'a', friends());
    expect(s.stores.group.groups.get(FRIENDS)!.settings.roastMode).toBe(false); // off by default
    const reply = await roastTurn(s, w);
    expect(reply.join('\n')).not.toContain(TRIP_OVER);
    expect(reply.join('\n')).not.toContain(NOT_STARTED);
    const audits = roastAudits(s, FRIENDS);
    expect(audits.filter((e) => e.payload['cause'] === 'trip_over')).toEqual([]);
    expect(audits.some((e) => e.type === 'roast.generated')).toBe(true);
  }, 30_000);

  it('the last day at 23:30 Grand Turk (04:30Z the next day) is still a trip day', async () => {
    const w = world(new Date('2026-12-21T23:30:00-05:00').toISOString());
    const s = boot(w, 'a', friends());
    expect(w.clock.now().slice(0, 10)).toBe('2026-12-22');
    const reply = await roastTurn(s, w);
    expect(reply.join('\n')).not.toContain(TRIP_OVER);
    expect(roastAudits(s, FRIENDS).some((e) => e.type === 'roast.generated')).toBe(true);
  }, 30_000);

  it('a provisioned trip stored before the fix (an existing database) reads correctly at the next start, unchanged', async () => {
    const w = world(eveningUtc('2026-12-10'));
    const old = createSqliteStores({
      clock: w.clock,
      ids: createDeterministicIdGenerator('old'),
      sqlitePath: dbOf(w),
    });
    provisionGroups(old, parseGroupsFile(friends(), w.clock.now()), w.clock.now());
    const row = old.group.trips.get('trip_friends')!;
    old.close();
    w.clock.set(eveningUtc('2026-12-19'));
    const s = boot(w, 'b', friends());
    expect(s.stores.group.trips.get('trip_friends')).toEqual(row); // nothing rewritten
    const reply = await roastTurn(s, w);
    expect(reply.join('\n')).not.toContain(TRIP_OVER);
    expect(roastAudits(s, FRIENDS).some((e) => e.type === 'roast.generated')).toBe(true);
  }, 30_000);
});

describe('T-296 controls: roast stays blocked wherever it was blocked', () => {
  it('roast mode off (the default): the mode-off line, nothing generated', async () => {
    const w = world(eveningUtc('2026-12-19'));
    const s = boot(w, 'a', friends());
    await say(s, w, CHAT, ALEX, '@trav roast me');
    const reply = await say(s, w, CHAT, BEA, '@trav roast alex');
    expect(reply).toContain(MODE_OFF);
    expect(roastAudits(s, FRIENDS).some((e) => e.type === 'roast.generated')).toBe(false);
  }, 30_000);

  it('before the trip: "roasts start when the trip does", never over (20:00 on 16 Dec local is 17 Dec UTC)', async () => {
    const w = world(eveningUtc('2026-12-16'));
    const s = boot(w, 'a', friends());
    expect(w.clock.now().slice(0, 10)).toBe('2026-12-17');
    const reply = await roastTurn(s, w);
    expect(reply).toContain(NOT_STARTED);
    expect(reply.join('\n')).not.toContain(TRIP_OVER);
    const audits = roastAudits(s, FRIENDS);
    expect(audits.some((e) => e.type === 'roast.generated')).toBe(false);
    expect(audits.map((e) => e.payload['cause'])).toContain('trip_not_started');
  }, 30_000);

  it('after the trip and its grace (8 days after the last day): the trip-over line', async () => {
    const w = world(eveningUtc('2026-12-29'));
    const s = boot(w, 'a', friends());
    const reply = await roastTurn(s, w);
    expect(reply).toContain(TRIP_OVER);
    expect(roastAudits(s, FRIENDS).some((e) => e.type === 'roast.generated')).toBe(false);
  }, 30_000);

  it('an unconfirmed age on a trip day: roast mode never turns on, nothing generated', async () => {
    const w = world(eveningUtc('2026-12-19'));
    const s = boot(w, 'a', friends({ unconfirmed: true }));
    await roastTurn(s, w);
    const group = s.stores.group.groups.get(FRIENDS)!;
    const members = s.stores.group.members.listByGroup(FRIENDS);
    const trip = s.stores.group.trips.get('trip_friends')!;
    expect(
      safety.groupRoastBlock(
        { ...group, settings: { ...group.settings, roastMode: true } },
        members,
        trip,
        w.clock.now(),
      ),
    ).toBe('age_unconfirmed');
    expect(roastAudits(s, FRIENDS).some((e) => e.type === 'roast.generated')).toBe(false);
  }, 30_000);

  it('the TCI family group with a minor, mid-trip: refused, roast mode stays off', async () => {
    const w = world(eveningUtc('2026-12-29'));
    const s = boot(w, 'a', TCI);
    const trip = s.stores.group.trips.get('trip_tci_example')!;
    expect(tripStatusAt(trip, w.clock.now())).toBe('active');
    await say(s, w, TCI_CHAT, TCI_LEAD, '@trav roast mode on');
    await say(s, w, TCI_CHAT, TCI_ADULT, '@trav roast me');
    await say(s, w, TCI_CHAT, TCI_ADULT, '@trav roast mom');
    expect(s.stores.group.groups.get('grp_tci_example')!.settings.roastMode).toBe(false);
    const group = s.stores.group.groups.get('grp_tci_example')!;
    expect(
      safety.groupRoastBlock(
        { ...group, settings: { ...group.settings, roastMode: true } },
        s.stores.group.members.listByGroup('grp_tci_example'),
        trip,
        w.clock.now(),
      ),
    ).toBe('minor_in_group');
    expect(roastAudits(s, 'grp_tci_example').some((e) => e.type === 'roast.generated')).toBe(false);
  }, 30_000);
});
