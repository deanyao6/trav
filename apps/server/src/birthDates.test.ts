/**
 * T-283 (T-277 r3 flaws 1-3): a groups-file birth date that is not a real
 * calendar day, is after today or is implausibly old is refused (the server
 * does not start, the doctor FAILS, the message has ids only); no path makes
 * an adult out of a date `ageOn` can't read; a store poisoned before this fix
 * is repaired at start; the doctor reads a copy of the database (no `-wal` or
 * `-shm` left behind); the startup family-mode notice waits out quiet hours.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import { isConfirmedAdultForAsk } from '@trav/agent';
import type { IsoDateTime, Member, SimulatedClock, Stores } from '@trav/core';
import {
  addDays,
  createDeterministicIdGenerator,
  createSimulatedClock,
  createSystemClock,
  safety,
} from '@trav/core';
import { createMemoryStores, createSqliteStores } from '@trav/core/storage';
import { resolveServerConfig } from './config.js';
import type { DoctorCheck } from './doctor.js';
import { doctorFailed, familyModeCheck, runDoctor, storedHandlesCheck } from './doctor.js';
import { createLogger, startFailureWhy } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import {
  emptyProvisionReport,
  familyModeAfterStart,
  familyModeStatusOf,
  parseGroupsFile,
  provisionGroups,
  readGroupsFile,
} from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const TOMORROW = '2026-06-23';
const ROOT = join(import.meta.dirname, '..', '..', '..');
const TCI = 'grp_tci_example';
const MINOR = 'mem_tci_minor';
/** The minor is the 4th member of the TCI example. */
const MINOR_PATH = 'groups[0].members[3].birthDate';

/** Each one was a confirmed adult before T-283 (the reviewer's repro, and more). */
const BAD_DATES = [
  ['2012-20-01', 'is not a real date'], // month and day swapped
  ['2012-02-30', 'is not a real date'],
  ['2112-01-20', 'is after today'],
  [TOMORROW, 'is after today'],
  ['1800-01-01', 'is more than 120 years ago'],
  ['0000-00-00', 'is not a real date'],
] as const;

type Json = { groups: Record<string, unknown>[] };

/** The TCI example, `familyMode` removed, the minor's birth date set to `date` (absent: removed). */
function tci(date: string | undefined, extra: Record<string, unknown> = {}): Json {
  const json = JSON.parse(
    readFileSync(join(ROOT, 'deploy', 'groups.tci.example.json'), 'utf8'),
  ) as Json;
  const g: Record<string, unknown> = { ...json.groups[0]!, ...extra };
  if (extra['familyMode'] === undefined) delete g['familyMode'];
  const members = (g['members'] as Record<string, unknown>[]).map((m) => {
    if (m['memberId'] !== MINOR) return m;
    const { birthDate: _old, ...rest } = m;
    return date === undefined ? rest : { ...rest, birthDate: date };
  });
  return { groups: [{ ...g, members }] };
}

const dirs: string[] = [];
const servers: TravServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t283-'));
  dirs.push(dir);
  return dir;
}
function fileOf(json: unknown): string {
  const p = join(tempDir(), 'groups.json');
  writeFileSync(p, JSON.stringify(json));
  return p;
}
/** A temp `.trav/trav.sqlite` path (never the repo's own `.trav/`). */
const dbPath = (): string => join(tempDir(), '.trav', 'trav.sqlite');

const memStores = (seed: string): Stores =>
  createMemoryStores({
    clock: createSimulatedClock(NOW),
    ids: createDeterministicIdGenerator(seed),
  });
const sqlite = (path: string, seed: string): Stores =>
  createSqliteStores({
    clock: createSimulatedClock(NOW),
    ids: createDeterministicIdGenerator(seed),
    sqlitePath: path,
  });

function caught(f: () => unknown): Error {
  try {
    f();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a throw');
}

/** No name, handle, email or the date itself in a message. */
function expectIdsOnly(text: string, date: string): void {
  expect(text).not.toContain(date);
  expect(text).not.toMatch(/Kit|Pat|Robin|Sam\b|555|example\.com/u);
}

const memberAgeRows = (stores: Stores) =>
  stores.group.audit
    .listByGroup(TCI)
    .filter((e) => e.type === 'settings.changed' && e.payload['setting'] === 'memberAge')
    .map((e): Record<string, unknown> => ({ actor: e.actor, ...e.payload }));

// ---------- 1. the parser refuses; the server does not start; the doctor fails ----------

describe('T-283 a birth date that is not a real day, after today or too old is refused', () => {
  it.each(BAD_DATES)('%s: parseGroupsFile and readGroupsFile refuse it, ids only', (date, why) => {
    const e = caught(() => parseGroupsFile(tci(date), NOW));
    expect(e.name).toBe('ProvisionError');
    expect(e.message).toBe(
      `${MINOR_PATH} (${TCI} ${MINOR}) ${why}${why === 'is not a real date' ? ' (YYYY-MM-DD, month before day)' : ''}: fix it, or remove it and set "familyMode": true if they are under 18`,
    );
    expectIdsOnly(e.message, date);
    expect(caught(() => readGroupsFile(fileOf(tci(date)), NOW)).message).toBe(e.message);
    // With "familyMode": true too: a wrong date is never silently kept.
    expect(caught(() => parseGroupsFile(tci(date, { familyMode: true }), NOW)).message).toBe(
      e.message,
    );
  });

  it.each(BAD_DATES)('%s: the server start fails with that message (server.failed why)', (date) => {
    // main.ts: readGroupsFile(file, clock.now()) throws before createTravServer;
    // the process exits 1 printing `server.failed` with `why` = startFailureWhy(e).
    const e = caught(() => readGroupsFile(fileOf(tci(date)), NOW));
    expect(startFailureWhy(e)).toBe(e.message);
    expect(startFailureWhy(e)).toMatch(/^groups\[0\]\.members\[3\]\.birthDate \(/u);
  });

  it.each(BAD_DATES)(
    '%s: pnpm server:doctor FAILS on the groups file with the same message',
    async (date) => {
      const dir = tempDir();
      const file = fileOf(tci(date));
      const checks: readonly DoctorCheck[] = await runDoctor({
        env: {
          TRAV_SERVER_GROUPS: file,
          TRAV_SERVER_DB: join(dir, '.trav', 'trav.sqlite'),
          TRAV_RELAY_PORT: '0',
          TRAV_OFFLINE: '1',
          TRAV_STATE_DIR: join(dir, 'state'),
        },
        repoRoot: dir,
        envFile: 'absent',
        nodeVersion: '25.9.0',
        clock: createSimulatedClock(NOW),
      });
      const groups = checks.find((c) => c.name === 'groups file')!;
      expect(groups.status).toBe('fail');
      expect(groups.note).toBe(caught(() => parseGroupsFile(tci(date), NOW)).message);
      expect(doctorFailed(checks)).toBe(true);
      // No later check says green about ages from a file it could not read.
      expect(checks.find((c) => c.name === 'birth dates')).toBeUndefined();
      expect(checks.find((c) => c.name === 'family mode')).toBeUndefined();
      expectIdsOnly(JSON.stringify(checks), date);
    },
  );

  it('without a clock the parser uses the system clock: tomorrow is refused, today is a newborn', () => {
    const today = createSystemClock().now().slice(0, 10);
    expect(caught(() => parseGroupsFile(tci(addDays(today, 1)))).message).toContain(
      'is after today',
    );
    expect(parseGroupsFile(tci(today))[0]!.members[3]!.birthDate).toBe(today);
  });

  it('120 years ago is accepted, 121 is not; a date with a time or spaces is not a date', () => {
    expect(() => parseGroupsFile(tci('1906-06-22'), NOW)).not.toThrow();
    expect(caught(() => parseGroupsFile(tci('1905-06-22'), NOW)).message).toContain(
      'is more than 120 years ago',
    );
    for (const odd of ['2012-1-20', '2012-01-20T00:00', '20120120', '12-01-2012'])
      expect(caught(() => parseGroupsFile(tci(odd), NOW)).message).toContain('is not a real date');
  });

  it('exactly 18 today stays adult; 18 tomorrow stays under 18 (unchanged)', () => {
    for (const [date, band] of [
      ['2008-06-22', 'adult'],
      ['2008-06-23', 'under18'],
    ] as const) {
      const stores = memStores(`t283edge${band}`);
      provisionGroups(stores, parseGroupsFile(tci(date), NOW), NOW);
      const kid = stores.group.members.get(MINOR)!;
      expect(kid.ageBand).toBe(band);
      expect(kid.birthDate).toBe(date);
      expect(safety.isMinor(kid, NOW)).toBe(band === 'under18');
    }
  });
});

// ---------- 2. no adult from an unreadable date, through any path ----------

/** A parsed spec with the minor's date forced (bypassing the parser, as a caller could). */
function forcedSpec(date: string): ProvisionedGroup {
  const g = parseGroupsFile(tci(undefined), NOW)[0]!;
  return {
    ...g,
    members: g.members.map((m) => (m.memberId === MINOR ? { ...m, birthDate: date } : m)),
  };
}

describe('T-283 an unreadable date is an unknown age, never adult, on every path', () => {
  it.each(BAD_DATES)(
    '%s: provisioning a new member (fresh store) stores an unknown age and no date',
    (date) => {
      const stores = memStores('t283new');
      provisionGroups(stores, [forcedSpec(date)], NOW);
      const kid = stores.group.members.get(MINOR)!;
      expect(kid.ageBand).toBe('unknown');
      expect(kid.birthDate).toBeUndefined();
      expect(safety.isConfirmedAdult(kid, NOW)).toBe(false);
      const group = stores.group.groups.get(TCI)!;
      const state = familyModeStatusOf(group, stores.group.members.listByGroup(TCI), NOW);
      expect(state.unprotected).toBe(true);
      expect(state.note).not.toContain('every member is 18 or over');
    },
  );

  it.each(BAD_DATES)(
    '%s: the file date applied to a stored unknown-age member (applyFileBirthDates) is ignored',
    (date) => {
      const stores = memStores('t283apply');
      provisionGroups(stores, parseGroupsFile(tci(undefined), NOW), NOW);
      const report = emptyProvisionReport();
      provisionGroups(stores, [forcedSpec(date)], NOW, report);
      const kid = stores.group.members.get(MINOR)!;
      expect(kid.ageBand).toBe('unknown');
      expect(kid.birthDate).toBeUndefined();
      expect(memberAgeRows(stores)).toEqual([]);
      expect(report).toEqual(emptyProvisionReport());
    },
  );

  it.each(BAD_DATES)(
    '%s: the core and agent predicates never call an adult band next to it a confirmed adult',
    (date) => {
      const poisoned: Member = {
        memberId: MINOR,
        groupId: TCI,
        displayName: 'Kit',
        role: 'member',
        active: true,
        senderId: '+15555550104',
        ageBand: 'adult',
        birthDate: date,
        joinedAt: NOW,
      };
      expect(safety.hasUnreadableBirthDate(poisoned, NOW)).toBe(true);
      expect(safety.isConfirmedAdult(poisoned, NOW)).toBe(false);
      expect(isConfirmedAdultForAsk(poisoned, NOW)).toBe(false);
      expect(safety.isAgeUnknown(poisoned, NOW)).toBe(true);
      // A stored under-18 band always wins.
      const minor: Member = { ...poisoned, ageBand: 'under18' };
      expect(safety.isMinor(minor, NOW)).toBe(true);
      expect(safety.isAgeUnknown(minor, NOW)).toBe(false);
    },
  );

  it('"allAdults": true never covers a member listed with a date that can\'t be read', () => {
    const stores = memStores('t283all');
    provisionGroups(stores, [{ ...forcedSpec('2012-20-01'), allAdults: true }], NOW);
    const group = stores.group.groups.get(TCI)!;
    expect(group.settings.allAdultsConfirmed).toBe(false);
    expect(familyModeStatusOf(group, stores.group.members.listByGroup(TCI), NOW).unprotected).toBe(
      true,
    );
  });

  it('the doctor (familyModeAfterStart over a copy) takes the same path: no adult, FAIL', () => {
    const stores = memStores('t283doc');
    const { states } = familyModeAfterStart(stores, [forcedSpec('2012-20-01')], NOW);
    expect(states[0]!.unprotected).toBe(true);
  });
});

// ---------- 3. a store poisoned before T-283 is repaired at start ----------

/** A SQLite store whose minor was written as an adult with `date` (what the old code did). */
function poisonedStore(date: string, band: Member['ageBand'] = 'adult'): string {
  const path = dbPath();
  const db = sqlite(path, 'seed');
  provisionGroups(db, parseGroupsFile(tci('2012-01-20'), NOW), NOW);
  const kid = db.group.members.get(MINOR)!;
  db.group.members.upsert({ ...kid, birthDate: date, ageBand: band });
  db.close();
  return path;
}

const doctorFamily = (json: Json, path: string, live = true) =>
  familyModeCheck(
    { groupsFile: fileOf(json), sqlitePath: path } as Parameters<typeof familyModeCheck>[0],
    live,
    NOW,
  )!;
const FROM_DB = 'from the database with this groups file applied: ';

describe('T-283 a poisoned store', () => {
  it.each(BAD_DATES)(
    '%s, date removed from the file: repaired to unknown at start, one audit row, doctor FAIL before and after',
    (date) => {
      const path = poisonedStore(date);
      const fixedFile = tci(undefined);
      // Before the start: the doctor (from a copy) already says unprotected.
      const before = doctorFamily(fixedFile, path);
      expect(before.status).toBe('fail');
      expect(
        before.note.startsWith(`${FROM_DB}${TCI} family mode OFF, 1 member with no birth date`),
      ).toBe(true);
      expectIdsOnly(before.note, date);

      const db = sqlite(path, 'start');
      const report = emptyProvisionReport();
      provisionGroups(db, parseGroupsFile(fixedFile, NOW), NOW, report);
      const kid = db.group.members.get(MINOR)!;
      expect(kid.ageBand).toBe('unknown');
      expect(kid.birthDate).toBeUndefined();
      expect(report.ageRepaired).toEqual([{ groupId: TCI, memberId: MINOR }]);
      const rows = memberAgeRows(db);
      expect(rows).toEqual([
        {
          actor: { kind: 'trav', id: 'trav' },
          setting: 'memberAge',
          memberId: MINOR,
          before: 'adult',
          after: 'unknown',
          source: 'birth_date_unreadable',
        },
      ]);
      expectIdsOnly(JSON.stringify(rows), date);
      // A second start changes nothing more.
      provisionGroups(db, parseGroupsFile(fixedFile, NOW), NOW, emptyProvisionReport());
      expect(memberAgeRows(db)).toHaveLength(1);
      const members = db.group.members.listByGroup(TCI);
      expect(safety.groupAgeUnconfirmed(db.group.groups.get(TCI)!, members, NOW)).toBe(true);
      db.close();
      expect(doctorFamily(fixedFile, path).status).toBe('fail');
    },
  );

  it('with "familyMode": true every gate is on, and the doctor passes', () => {
    const path = poisonedStore('2012-20-01');
    const forced = tci(undefined, { familyMode: true });
    const db = sqlite(path, 'start');
    provisionGroups(db, parseGroupsFile(forced, NOW), NOW);
    const group = db.group.groups.get(TCI)!;
    const members = db.group.members.listByGroup(TCI);
    const kid = db.group.members.get(MINOR)!;
    expect(group.settings.familyModeForced).toBe(true);
    expect(safety.isFamilyMode(group, members, NOW)).toBe(true);
    expect(safety.isConfirmedAdult(kid, NOW)).toBe(false);
    expect(isConfirmedAdultForAsk(kid, NOW)).toBe(false);
    expect(
      safety.groupRoastBlock(
        { ...group, settings: { ...group.settings, roastMode: true } },
        members,
        null,
        NOW,
      ),
    ).toBe('family_mode');
    expect(familyModeStatusOf(group, members, NOW).note).toBe(
      `${TCI} family mode ON (familyMode set)`,
    );
    db.close();
    const c = doctorFamily(forced, path);
    expect(c.status).toBe('pass');
    expect(c.note).toBe(`${FROM_DB}${TCI} family mode ON (familyMode set)`);
  });

  it('with the corrected date: repaired, then the real date makes them under 18 (two rows)', () => {
    const path = poisonedStore('2012-20-01');
    const db = sqlite(path, 'start');
    const report = emptyProvisionReport();
    provisionGroups(db, parseGroupsFile(tci('2012-01-20'), NOW), NOW, report);
    expect(db.group.members.get(MINOR)!.ageBand).toBe('under18');
    expect(memberAgeRows(db).map((r) => [r['before'], r['after'], r['source']])).toEqual([
      ['adult', 'unknown', 'birth_date_unreadable'],
      ['unknown', 'under18', 'groups_file'],
    ]);
    expect(report.familyModeOn).toEqual([TCI]);
    db.close();
  });

  it('a stored under-18 with an unreadable date is never changed', () => {
    const path = poisonedStore('2112-01-20', 'under18');
    const db = sqlite(path, 'start');
    const report = emptyProvisionReport();
    provisionGroups(db, parseGroupsFile(tci(undefined), NOW), NOW, report);
    const kid = db.group.members.get(MINOR)!;
    expect(kid.ageBand).toBe('under18');
    expect(kid.birthDate).toBe('2112-01-20');
    expect(report.ageRepaired).toEqual([]);
    expect(memberAgeRows(db)).toEqual([]);
    expect(safety.isMinor(kid, NOW)).toBe(true);
    db.close();
  });

  it('the server start over a poisoned store logs the repair and the unprotected group, ids only', async () => {
    const path = poisonedStore('2012-02-30');
    const clock = createSimulatedClock(NOW);
    const lines: string[] = [];
    const server = createTravServer({
      config: { ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }), sqlitePath: path },
      env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(tempDir(), 'state'), TRAV_WEATHER: 'none' },
      clock,
      ids: createDeterministicIdGenerator('t283srv'),
      log: createLogger({ clock, write: (l) => lines.push(l) }),
      timers: false,
      sleep: async () => undefined,
      voice: 'strict',
      groups: parseGroupsFile(tci(undefined), NOW),
    });
    servers.push(server);
    const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(events.find((e) => e['event'] === 'group.age_unreadable')).toMatchObject({
      level: 'warn',
      groupId: TCI,
      detail: MINOR,
    });
    expect(events.find((e) => e['event'] === 'group.family_mode')).toMatchObject({ level: 'warn' });
    expectIdsOnly(lines.join('\n'), '2012-02-30');
  });
});

// ---------- 4. the doctor leaves the database directory as it found it ----------

describe('T-283 the doctor reads a copy of the database', () => {
  it('server stopped: no -wal or -shm left behind, the main file untouched', () => {
    const path = dbPath();
    const db = sqlite(path, 'seed');
    provisionGroups(db, parseGroupsFile(tci('2012-01-20'), NOW), NOW);
    db.close();
    const dir = join(path, '..');
    const before = readdirSync(dir).sort();
    const bytes = readFileSync(path);
    expect(before).toEqual(['trav.sqlite']);
    const config = { groupsFile: fileOf(tci('2012-01-20')), sqlitePath: path } as Parameters<
      typeof familyModeCheck
    >[0];
    expect(familyModeCheck(config, true, NOW)!.note).toBe(
      `${FROM_DB}${TCI} family mode ON (1 member under 18)`,
    );
    expect(storedHandlesCheck(config, NOW)!.status).toBe('pass');
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  it('server running: it sees the writer’s latest write (in the -wal) and changes nothing next to it', () => {
    const path = dbPath();
    const writer = sqlite(path, 'seed');
    provisionGroups(writer, parseGroupsFile(tci('2012-01-20'), NOW), NOW);
    const kid = writer.group.members.get(MINOR)!;
    writer.group.members.upsert({ ...kid, birthDate: '2012-20-01', ageBand: 'adult' });
    const dir = join(path, '..');
    const before = readdirSync(dir).sort();
    const c = doctorFamily(tci(undefined), path);
    expect(c.status).toBe('fail'); // the poisoned row was read, and repaired only in the copy
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(writer.group.members.get(MINOR)!.ageBand).toBe('adult'); // the doctor never wrote
    writer.close();
  });
});

// ---------- 5. the startup family-mode notice waits out quiet hours ----------

interface World {
  readonly dir: string;
  readonly clock: SimulatedClock;
  mock?: MockRelay;
}

function boot(w: World, life: string, json: Json): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    },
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

const notices = (w: World): string[] =>
  (w.mock?.sends() ?? [])
    .filter((s) => s.chat.kind === 'group' && s.kind === 'message')
    .map((s) => s.text ?? '')
    .filter((t) => t.startsWith('family mode is on'));

async function stop(s: TravServer): Promise<void> {
  servers.splice(servers.indexOf(s), 1);
  await s.close();
}

/** First start without the minor's date (family mode off), second with it (family mode on). */
async function secondStartAt(at: string): Promise<{ w: World; b: TravServer }> {
  const w: World = { dir: tempDir(), clock: createSimulatedClock('2026-12-19T17:00:00-05:00') };
  const a = boot(w, 'a', tci(undefined));
  await a.tick();
  await stop(a);
  w.clock.set(at);
  const b = boot(w, 'b', tci('2012-01-20'));
  await b.idle();
  await b.tick();
  await b.paced.tick();
  return { w, b };
}

describe('T-283 the startup family-mode notice and quiet hours (TCI: morning 09:00, America/Grand_Turk)', () => {
  it('a 3am restart: not sent at 3am, sent once at 09:00, never again (a later restart included)', async () => {
    const { w, b } = await secondStartAt('2026-12-20T03:00:00-05:00');
    expect(notices(w)).toEqual([]);
    expect(b.runtime.scheduler.list().filter((j) => j.kind === 'family_notice')).toHaveLength(1);
    w.clock.set('2026-12-20T08:59:00-05:00');
    await b.tick();
    await b.paced.tick();
    expect(notices(w)).toEqual([]);
    w.clock.set('2026-12-20T09:00:00-05:00');
    await b.tick();
    await b.paced.tick();
    expect(notices(w)).toHaveLength(1);
    w.clock.set('2026-12-20T12:00:00-05:00');
    await b.tick();
    await b.paced.tick();
    await stop(b);
    const c = boot(w, 'c', tci('2012-01-20'));
    await c.tick();
    await c.paced.tick();
    expect(notices(w)).toHaveLength(1);
  });

  it('a 3am restart, then another before 09:00: the stored job survives; still exactly one notice', async () => {
    const { w, b } = await secondStartAt('2026-12-20T03:00:00-05:00');
    await stop(b);
    w.clock.set('2026-12-20T05:00:00-05:00');
    const c = boot(w, 'c', tci('2012-01-20'));
    await c.tick();
    await c.paced.tick();
    expect(notices(w)).toEqual([]);
    w.clock.set('2026-12-20T09:05:00-05:00');
    await c.tick();
    await c.paced.tick();
    expect(notices(w)).toHaveLength(1);
  });

  it('a 10pm restart waits for the next morning; a noon restart sends it at once', async () => {
    const late = await secondStartAt('2026-12-20T22:00:00-05:00');
    expect(notices(late.w)).toEqual([]);
    expect(late.b.runtime.scheduler.list().find((j) => j.kind === 'family_notice')?.runAt).toBe(
      '2026-12-21T09:00:00-05:00',
    );

    const noon = await secondStartAt('2026-12-20T12:00:00-05:00');
    expect(notices(noon.w)).toHaveLength(1);
    expect(noon.b.runtime.scheduler.list().filter((j) => j.kind === 'family_notice')).toEqual([]);
  });

  it('the protections are on at once, during quiet hours', async () => {
    const { b } = await secondStartAt('2026-12-20T03:00:00-05:00');
    const stores = b.stores;
    const group = stores.group.groups.get(TCI)!;
    expect(
      safety.isFamilyMode(
        group,
        stores.group.members.listByGroup(TCI),
        '2026-12-20T03:00:00-05:00',
      ),
    ).toBe(true);
  });
});

// ---------- T-405: the doctor names an allAdults member whose stored date can't be read ----------

describe('T-405 the doctor and "allAdults" with a stored birth date that cannot be read', () => {
  const ADULTS_FILE = tci(undefined, { allAdults: true });

  it('a stored adult with an unreadable date is repaired at start: WARN that allAdults now stands for their age', () => {
    const path = poisonedStore('2012-20-01', 'adult');
    const c = doctorFamily(ADULTS_FILE, path);
    expect(c.status).toBe('warn');
    expect(c.note).toContain(
      `${TCI} ${MINOR}: the stored birthDate couldn't be read and was dropped, so "allAdults" now stands for their age; add their real birthDate`,
    );
    expectIdsOnly(c.note, '2012-20-01');
  });

  it('a stored unknown age with an unreadable date (not repaired): WARN that allAdults does not cover them', () => {
    const path = poisonedStore('2012-20-01', 'unknown');
    const c = doctorFamily(ADULTS_FILE, path);
    expect(c.status).toBe('warn');
    expect(c.note).toContain(
      `${TCI} ${MINOR}: the stored birthDate can't be read, so "allAdults" doesn't cover them (no 18+ answers or ride links); add a readable birthDate`,
    );
    expectIdsOnly(c.note, '2012-20-01');
  });

  it('controls: the same store without allAdults gets no such line; a clean store with allAdults passes', () => {
    const noStatement = doctorFamily(tci(undefined), poisonedStore('2012-20-01', 'unknown'));
    expect(noStatement.note).not.toMatch(/doesn't cover them|now stands for their age/u);
    const clean = doctorFamily(ADULTS_FILE, dbPath());
    expect(clean.status).toBe('pass');
    expect(clean.note).not.toContain('birthDate');
  });
});
