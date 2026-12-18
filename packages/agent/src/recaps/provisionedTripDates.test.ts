/**
 * T-296: the other readers of trip dates, checked on a trip shaped like a
 * server-provisioned one (stored `planning`, America/Grand_Turk, west of UTC)
 * with `now` written in UTC as the server's system clock writes it. None of
 * them reads `trip.status` as "on" or compares a UTC date: each reads the
 * trip's own calendar. These tests pin that, so a later edit can't bring the
 * roast bug's shape back here.
 */
import { describe, expect, it } from 'vitest';
import type { Group, Trip } from '@trav/core';
import { ledger, localDate, tripDayNumber, tripStatusAt, zonedWallTimeToMs } from '@trav/core';
import { wrappedJobFor } from './wrapped.js';
import { morningAfterJobsFor } from './morningAfter.js';
import { dayNumberOf, ideasWanted, morningJobsFor } from './morningIdeas.js';
import { weatherWindowOpen } from '../weather/index.js';

const TRIP: Trip = {
  tripId: 'trip_tci_example',
  groupId: 'grp_tci_example',
  name: 'turks and caicos',
  city: 'Providenciales',
  countryCode: 'TC',
  timeZone: 'America/Grand_Turk',
  startDate: '2026-12-26',
  endDate: '2027-01-02',
  currency: 'USD',
  status: 'planning',
  familyTab: true,
  splitStyle: 'family',
  createdBy: 'mem_tci_parent_a',
  createdAt: '2026-12-01T00:00:00Z',
};

/** Wall time in Grand Turk, written in UTC (the server's clock). */
const utc = (date: string, h: number, m = 0): string =>
  new Date(zonedWallTimeToMs(date, h, m, TRIP.timeZone)).toISOString();

const group = (morningIdeas: boolean): Group =>
  ({
    groupId: TRIP.groupId,
    settings: { morningIdeas, morningTime: '09:00', quietMode: false },
  }) as unknown as Group;

describe('T-296 other trip-date readers on a provisioned trip (Grand Turk, UTC clock)', () => {
  it('the morning message: one job per local morning at 09:00 Grand Turk, day N from the start date', () => {
    const jobs = morningJobsFor(group(true), TRIP);
    const dates = jobs.map((j) => j.payload['date']);
    expect(dates[0]).toBe('2026-12-26'); // the first morning (ideas only)
    expect(dates.at(-1)).toBe('2027-01-02'); // the last day's recap of the night before
    expect(new Set(dates).size).toBe(dates.length);
    for (const j of jobs) {
      expect(localDate(j.runAt, TRIP.timeZone)).toBe(j.payload['date']);
      expect(new Date(j.runAt).toISOString()).toBe(utc(j.payload['date'] as string, 9));
    }
    expect(dayNumberOf(TRIP, '2026-12-26')).toBe(1);
    expect(dayNumberOf(TRIP, '2027-01-02')).toBe(8);
    // "day N" in the chat context: the trip's calendar, not the UTC date.
    const lateDay3 = utc('2026-12-28', 23, 30); // 04:30Z on the 29th
    expect(tripDayNumber(lateDay3, TRIP.startDate, TRIP.timeZone)).toBe(3);
    expect(tripDayNumber(utc('2026-12-25', 21), TRIP.startDate, TRIP.timeZone)).toBe(0);
  });

  it('Morning After recaps cover the nights only (start + 1 … end), Wrapped lands 10:00 local the day after', () => {
    const recaps = morningAfterJobsFor(TRIP).map((j) => j.payload['date']);
    expect(recaps[0]).toBe('2026-12-27');
    expect(recaps.at(-1)).toBe('2027-01-02');
    const wrapped = wrappedJobFor(TRIP);
    expect(new Date(wrapped.runAt).toISOString()).toBe(utc('2027-01-03', 10));
  });

  it('morning ideas are wanted on the trip days only, and a provisioned trip never reads as ended mid-trip', () => {
    expect(ideasWanted(group(true), TRIP, '2026-12-25')).toBe(false);
    expect(ideasWanted(group(true), TRIP, '2026-12-26')).toBe(true);
    expect(ideasWanted(group(true), TRIP, '2027-01-02')).toBe(true);
    expect(ideasWanted(group(true), TRIP, '2027-01-03')).toBe(false);
    expect(tripStatusAt(TRIP, utc('2027-01-02', 23, 59))).toBe('active');
  });

  it('the family pot: trip days and "so far" by the trip calendar (06:00 to 06:00 local)', () => {
    const at = (iso: string) => ledger.potSummary({ trip: TRIP, expenses: [], now: iso });
    const before = at(utc('2026-12-25', 21));
    expect(before.onTrip).toBe(false);
    expect(before.daysCounted).toBe(0);
    const day1Late = at(utc('2026-12-26', 23)); // 04:00Z on the 27th
    expect(day1Late.onTrip).toBe(true);
    expect(day1Late.day).toBe('2026-12-26');
    expect(day1Late.daysCounted).toBe(0);
    const lastNight = at(utc('2027-01-02', 23, 30));
    expect(lastNight.onTrip).toBe(true);
    expect(lastNight.day).toBe('2027-01-02');
    expect(lastNight.daysCounted).toBe(7);
    expect(lastNight.tripDays).toBe(8);
  });

  it('weather and holidays "today / tomorrow" read the trip-local date (window from two days before)', () => {
    expect(weatherWindowOpen(TRIP, utc('2026-12-23', 23))).toBe(false); // 04:00Z on the 24th
    expect(weatherWindowOpen(TRIP, utc('2026-12-24', 12))).toBe(true);
    expect(weatherWindowOpen(TRIP, utc('2027-01-02', 23, 30))).toBe(true);
    expect(weatherWindowOpen(TRIP, utc('2027-01-03', 12))).toBe(false);
    // holidays/turns.ts: "today" = localDate(now, trip.timeZone).
    expect(localDate(utc('2026-12-31', 21), TRIP.timeZone)).toBe('2026-12-31');
  });
});
