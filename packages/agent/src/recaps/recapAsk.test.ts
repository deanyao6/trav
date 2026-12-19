/** T-599: the recap and Wrapped ask readers and the code answer (pure). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_GROUP_SETTINGS } from '@trav/core';
import type { Trip } from '@trav/core';
import {
  WRAPPED_READY_GROUP_TEXT,
  wrappedPostedText,
  NO_TRIP_RECAP_TEXT,
  NO_TRIP_WRAPPED_TEXT,
  WRAPPED_READY_TEXT,
  parseRecapAsk,
  presentsAsRecap,
  recapAnswer,
  recapWhenText,
  wrappedNotYetText,
} from './recapAsk.js';

describe('parseRecapAsk', () => {
  it.each([
    '@trav wrapped?',
    '@trav wrapped',
    'trav, wrapped?',
    '@trav the wrapped please',
    '@trav where is the wrapped?',
    "@trav where's our wrapped",
    '@trav when is the wrapped coming?',
    '@trav send the wrapped',
    '@trav can we get the wrapped?',
    '@trav post the trip wrapped now',
    '@trav trip recap?',
    '@trav recap the trip',
    '@trav recap of the trip',
    '@trav recap for our trip',
    '@trav is the wrapped ready yet?',
  ])('%j is a Wrapped ask', (t) => {
    expect(parseRecapAsk(t)).toBe('wrapped');
  });

  it.each([
    '@trav recap?',
    '@trav recap',
    '@trav send the recap',
    "@trav can we get last night's recap",
    '@trav recap of yesterday',
    '@trav where is the morning recap',
    '@trav any recap today?',
  ])('%j is a recap ask', (t) => {
    expect(parseRecapAsk(t)).toBe('recap');
  });

  it.each([
    '@trav recap settings off',
    '@trav what did we spend yesterday?',
    '@trav are the gifts wrapped?',
    "@trav that's a wrap",
    '@trav mornings at 8',
    '@trav wrapped up the dinner bill, €84 split 5 ways',
    '@trav how did the morning go',
  ])('%j is neither', (t) => {
    expect(parseRecapAsk(t)).toBeUndefined();
  });
});

describe('presentsAsRecap', () => {
  const names = ['Providenciales', 'turks and caicos'];
  it.each([
    ['here is your wrapped: you spent $5,000 and Kit drank the most', 'wrapped'],
    ["here's your trip wrapped", 'wrapped'],
    ['turks and caicos wrapped 🎉\n$5,000 total', 'wrapped'],
    ['providenciales wrapped: 3 dinners', 'wrapped'],
    ['your wrapped: 3 dinners', 'wrapped'],
    ['trip recap: 3 dinners', 'wrapped'],
    ['turks and caicos recap: 3 dinners', 'wrapped'],
    ["here's last night's recap", 'recap'],
    ['here is the recap: €300 on dinner', 'recap'],
    ['your recap: €300 on dinner', 'recap'],
  ] as const)('%j presents itself as a %s', (t, kind) => {
    expect(presentsAsRecap(t, names)).toBe(kind);
  });

  it.each([
    'the wrapped comes after the trip. tapas at 9?',
    'the gifts are wrapped',
    'not yet, the recap comes in the morning',
    'paella at 9',
    // round 1 review: ordinary answers
    'quick recap: dinner at 8, taxis at 11',
    'so to recap: dinner at 8',
    'gift is wrapped — see you at 8',
    'the burritos come wrapped - ask for no onions',
    'everything is wrapped: bags packed',
    "here's the wrapped burrito spot: la tia",
    'recap: €300 on dinner',
    'morning recap — €300 on dinner',
    'dinner at 8\nturks and caicos wrapped 🎉', // a heading only on the first line
    // round 2 review: a summary heading is a plan, not a recap
    'trip summary: flights land 9am',
    'providenciales summary: sunny all week',
    'your summary: dinner at 8',
  ])('%j does not', (t) => {
    expect(presentsAsRecap(t, names)).toBeUndefined();
  });
});

describe('recapAnswer', () => {
  const trip = {
    tripId: 'trip_1',
    groupId: 'g1',
    name: 'tci',
    city: 'Providenciales',
    countryCode: 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: '2026-12-26',
    endDate: '2027-01-02',
    status: 'active',
  } as unknown as Trip;
  const group = { settings: DEFAULT_GROUP_SETTINGS };

  it('no trip: one line, nothing to wrap or recap', () => {
    const base = { group, trip: null, now: '2026-12-28T15:00:00Z', mayRun: true };
    expect(recapAnswer('wrapped', base)).toEqual(
      expect.objectContaining({ kind: 'line', text: NO_TRIP_WRAPPED_TEXT }),
    );
    expect(recapAnswer('recap', base)).toEqual(
      expect.objectContaining({ kind: 'line', text: NO_TRIP_RECAP_TEXT }),
    );
  });

  it('mid-trip: the Wrapped is not yet, the recap comes with the next morning message', () => {
    const base = { group, trip, now: '2026-12-28T15:00:00Z', mayRun: true };
    expect(recapAnswer('wrapped', base)).toEqual({
      kind: 'line',
      text: wrappedNotYetText('sun jan 3 10am'),
      note: 'recap_ask:wrapped:wrapped_not_yet',
    });
    expect(recapAnswer('recap', base)).toEqual({
      kind: 'line',
      text: recapWhenText('tomorrow 10am'),
      note: 'recap_ask:recap:next_morning',
    });
  });

  it('once the Wrapped is due: the real one where it may run, else the ready line', () => {
    const now = '2027-01-03T15:30:00Z'; // 11:30 trip time, the morning after the last day
    expect(recapAnswer('wrapped', { group, trip, now, mayRun: true }).kind).toBe('run_wrapped');
    expect(recapAnswer('recap', { group, trip, now, mayRun: true }).kind).toBe('run_wrapped');
    expect(recapAnswer('wrapped', { group, trip, now, mayRun: false })).toEqual(
      expect.objectContaining({ kind: 'line', text: WRAPPED_READY_TEXT }),
    );
    expect(recapAnswer('wrapped', { group, trip, now, mayRun: false, lane: 'group' })).toEqual(
      expect.objectContaining({ kind: 'line', text: WRAPPED_READY_GROUP_TEXT }),
    );
  });

  it('once it has gone out: the went-out line, never a second post', () => {
    const now = '2027-01-04T15:30:00Z';
    const posted = { state: 'posted' as const, at: '2027-01-03T15:00:00Z' };
    expect(recapAnswer('wrapped', { group, trip, now, mayRun: true, posted })).toEqual({
      kind: 'line',
      text: wrappedPostedText('sun jan 3'),
      note: 'recap_ask:wrapped:already_posted',
    });
    // a tab question asked first is not "gone out": the job decides (the waiting line)
    const asked = { state: 'asked' as const, at: '2027-01-03T15:00:00Z' };
    expect(recapAnswer('wrapped', { group, trip, now, mayRun: true, posted: asked }).kind).toBe(
      'run_wrapped',
    );
  });
});
