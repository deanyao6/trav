/**
 * T-234 (D-064): the trip journal table. An existing v5 DB file opens with
 * the table added (empty) and its old rows kept; journal rows survive a
 * reopen; "forget this trip" and "@trav leave" delete them; both backends
 * behave the same.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSimulatedClock } from '../clock.js';
import { createDeterministicIdGenerator } from '../ids.js';
import type { JournalEntry, Trip } from '../index.js';
import { createMemoryStores } from './memory/index.js';
import { createSqliteStores } from './sqlite/index.js';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from './sqlite/migrations.js';

const trip = {
  tripId: 'trip_l',
  groupId: 'grp_l',
  name: 'Lisbon',
  city: 'Lisbon',
  timeZone: 'Europe/Lisbon',
  startDate: '2026-04-15',
  endDate: '2026-04-20',
  currency: 'EUR',
  status: 'active',
  familyTab: false,
  createdBy: 'm_dean',
  createdAt: '2026-04-01T10:00:00+01:00',
} as unknown as Trip;

function row(id: string, tripId = trip.tripId): JournalEntry {
  return {
    entryId: id,
    groupId: trip.groupId,
    tripId,
    place: 'Ramiro',
    kind: 'meal',
    localDate: '2026-04-16',
    timeOfDay: 'evening',
    memberIds: ['m_dean'],
    sources: ['chat'],
    status: 'done',
    notes: [{ memberId: 'm_dean', text: 'unreal' }],
    expenseIds: [],
    saidBy: ['m_dean'],
    sourceMessageIds: ['m1'],
    createdAt: '2026-04-16T22:00:00+01:00',
    updatedAt: '2026-04-16T22:00:00+01:00',
  };
}

const deps = () => ({
  clock: createSimulatedClock('2026-04-16T10:00:00+01:00'),
  ids: createDeterministicIdGenerator('j'),
});

function sqlitePath(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'trav-journal-'));
  mkdirSync(join(dir, '.trav'));
  return join(dir, '.trav', name);
}

describe('trip journal storage', () => {
  it('migration 6 is the latest and only adds the table', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(6);
    expect(MIGRATIONS.at(-1)?.sql).toMatch(/^CREATE TABLE trip_journal \(/);
  });

  it('an existing v5 DB file opens with the journal added and its rows kept; rows survive a reopen', () => {
    const path = sqlitePath('old.sqlite');
    const db = new DatabaseSync(path);
    for (const m of MIGRATIONS.filter((x) => x.version <= 5)) db.exec(m.sql);
    db.exec('PRAGMA user_version = 5');
    db.prepare('INSERT INTO trips (pk, group_id, json) VALUES (?, ?, ?)').run(
      trip.tripId,
      trip.groupId,
      JSON.stringify(trip),
    );
    db.close();
    const stores = createSqliteStores({ sqlitePath: path, ...deps() });
    expect(stores.group.trips.get(trip.tripId)?.name).toBe('Lisbon');
    expect(stores.group.journal.listByTrip(trip.tripId)).toEqual([]);
    stores.group.journal.upsert(row('jrn_1'));
    stores.close();
    const again = createSqliteStores({ sqlitePath: path, ...deps() });
    expect(again.group.journal.get('jrn_1')).toEqual(row('jrn_1'));
    again.close();
  });

  for (const [name, make] of [
    ['memory', () => createMemoryStores(deps())],
    ['sqlite', () => createSqliteStores({ sqlitePath: sqlitePath('s.sqlite'), ...deps() })],
  ] as const) {
    it(`${name}: upsert, list, delete; deleteTrip and deleteGroup take the rows`, () => {
      const s = make();
      s.group.trips.create(trip);
      s.group.trips.create({ ...trip, tripId: 'trip_2' });
      s.group.journal.upsert(row('a'));
      s.group.journal.upsert({ ...row('a'), place: 'Cervejaria Ramiro' });
      s.group.journal.upsert(row('b', 'trip_2'));
      expect(s.group.journal.listByTrip(trip.tripId).map((r) => r.place)).toEqual([
        'Cervejaria Ramiro',
      ]);
      expect(s.group.journal.listByGroup(trip.groupId)).toHaveLength(2);
      expect(s.deleteTrip(trip.tripId).trip_journal).toBe(1);
      expect(s.group.journal.listByTrip(trip.tripId)).toEqual([]);
      expect(s.deleteGroup(trip.groupId).trip_journal).toBe(1);
      expect(s.group.journal.listByGroup(trip.groupId)).toEqual([]);
      expect(s.group.journal.delete('nope')).toBe(false);
      s.close();
    });
  }
});
