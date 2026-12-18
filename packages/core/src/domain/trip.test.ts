/**
 * T-296: a trip's phase and status as of an instant, on the trip's own
 * calendar. The server's clock writes `now` in UTC (`toISOString`), so every
 * row below is given as a UTC instant and as the same instant at the trip's
 * offset: both must agree.
 */
import { describe, expect, it } from 'vitest';
import type { Trip, TripPhase, TripStatus } from './trip.js';
import { tripPhase, tripStatusAt, tripToday } from './trip.js';
import {
  addMinutes,
  daysBetween,
  formatIso,
  parseIso,
  tripDayNumber,
  zoneOffsetMinutes,
  zonedWallTimeToMs,
} from '../clock.js';
import * as safety from '../safety/index.js';

function trip(over: Partial<Trip>): Trip {
  return {
    tripId: 'trip_x',
    groupId: 'grp_x',
    name: 'x',
    city: 'x',
    countryCode: 'TC',
    timeZone: 'UTC',
    startDate: '2026-12-17',
    endDate: '2026-12-21',
    currency: 'USD',
    status: 'planning',
    familyTab: false,
    createdBy: 'mem_x',
    createdAt: '2026-12-01T00:00:00Z',
    ...over,
  };
}

/** The groups-file examples (deploy/groups.*.example.json) as provisioned, plus the QA trip. */
const TCI = trip({
  timeZone: 'America/Grand_Turk',
  startDate: '2026-12-26',
  endDate: '2027-01-02',
});
const LISBON = trip({ timeZone: 'Europe/Lisbon', startDate: '2026-12-13', endDate: '2026-12-20' });
const QA = trip({ timeZone: 'America/New_York', startDate: '2026-12-17', endDate: '2026-12-21' });
const TOKYO = trip({ timeZone: 'Asia/Tokyo', startDate: '2026-12-17', endDate: '2026-12-21' });

/** Wall time `date hh:mm` in the trip's zone, written as a UTC instant. */
function at(t: Trip, date: string, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return new Date(zonedWallTimeToMs(date, h, m, t.timeZone)).toISOString();
}

/** label, local date, local time, phase, status, the morning message's "day N" (0 before). */
type Row = readonly [string, string, string, TripPhase, TripStatus, number];

function rows(t: Trip, before: string, middle: string, after: string): readonly Row[] {
  const n = (d: string): number => daysBetween(t.startDate, d) + 1;
  return [
    ['day before, 23:59', before, '23:59', 'before', 'planning', 0],
    ['first day, 00:00', t.startDate, '00:00', 'during', 'active', 1],
    ['middle day, 12:00', middle, '12:00', 'during', 'active', n(middle)],
    ['last day, 23:30', t.endDate, '23:30', 'during', 'active', n(t.endDate)],
    ['day after, 00:00', after, '00:00', 'after', 'ended', n(after)],
  ];
}

describe('T-296 tripPhase and tripStatusAt on a provisioned (planning) trip', () => {
  const cases: readonly [string, Trip, readonly Row[]][] = [
    ['Grand Turk', TCI, rows(TCI, '2026-12-25', '2026-12-29', '2027-01-03')],
    ['Lisbon', LISBON, rows(LISBON, '2026-12-12', '2026-12-16', '2026-12-21')],
    ['QA trip, New York', QA, rows(QA, '2026-12-16', '2026-12-19', '2026-12-22')],
    ['Tokyo', TOKYO, rows(TOKYO, '2026-12-16', '2026-12-19', '2026-12-22')],
  ];
  for (const [name, t, table] of cases) {
    for (const [label, date, hhmm, phase, status, dayN] of table) {
      it(`${name}: ${label} (${date}) is ${phase} / ${status}`, () => {
        const utc = at(t, date, hhmm);
        const local = formatIso(parseIso(utc), zoneOffsetMinutes(parseIso(utc), t.timeZone));
        for (const now of [utc, local]) {
          expect(tripToday(t, now)).toBe(date);
          expect(tripPhase(t, now)).toBe(phase);
          expect(tripStatusAt(t, now)).toBe(status);
        }
        // Day numbering already reads the trip's zone (clock.tripDayNumber): checked, not changed.
        expect(tripDayNumber(utc, t.startDate, t.timeZone)).toBe(dayN);
      });
    }
  }

  it('the last day stays on until local midnight, then the trip has ended', () => {
    const last = at(TCI, '2027-01-02', '23:59');
    expect(tripStatusAt(TCI, last)).toBe('active');
    expect(tripStatusAt(TCI, addMinutes(last, 1))).toBe('ended');
    // 23:59 in Grand Turk is already 3 January in UTC: the UTC date must not decide.
    expect(last.slice(0, 10)).toBe('2027-01-03');
  });

  it('explicit statuses stand: seeded active, ended and closed trips read as stored', () => {
    const now = at(TCI, '2026-12-29', '12:00');
    for (const s of ['active', 'ended', 'closed'] as const) {
      expect(tripStatusAt({ ...TCI, status: s }, now)).toBe(s);
    }
    // An active trip before its dates is still active (simulator seeds never change).
    expect(tripStatusAt({ ...TCI, status: 'active' }, at(TCI, '2026-12-01', '12:00'))).toBe(
      'active',
    );
  });

  it('unreadable zone falls back to the date written in now; unreadable dates stay planning', () => {
    const odd = { ...LISBON, timeZone: 'Not/AZone' };
    expect(tripToday(odd, '2026-12-15T10:00:00+00:00')).toBe('2026-12-15');
    expect(tripStatusAt(odd, '2026-12-15T10:00:00+00:00')).toBe('active');
    expect(tripToday(odd, 'not a time')).toBeUndefined();
    expect(tripPhase({ ...LISBON, endDate: '' }, '2026-12-15T10:00:00Z')).toBeUndefined();
    expect(tripStatusAt({ ...LISBON, endDate: '' }, '2026-12-15T10:00:00Z')).toBe('planning');
  });

  it('an impossible calendar date is unreadable, never "during" (2026-02-30)', () => {
    const feb = { ...LISBON, startDate: '2026-02-25', endDate: '2026-02-30' };
    expect(tripPhase(feb, '2026-02-27T12:00:00Z')).toBeUndefined();
    expect(tripStatusAt(feb, '2026-02-27T12:00:00Z')).toBe('planning');
    expect(tripPhase({ ...feb, startDate: '2026-13-01' }, '2026-02-27T12:00:00Z')).toBeUndefined();
    expect(safety.tripRoastBlock(feb, '2026-02-27T12:00:00Z')).toBe('trip_over');
  });
});
