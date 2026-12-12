// T-226: split style and the one-pot summary.
import { describe, expect, it } from 'vitest';
import type { Expense, Member, Trip } from '../index.js';
import { money } from '../money.js';
import { buildLedger, computeShares } from './splits.js';
import { tripLedger } from './family.js';
import { potSummary } from './pot.js';
import { isFamilyPot, splitStyleOf, withSplitStyle } from './style.js';

const DEAN = 'mem_dean';
const DAD = 'mem_dad';
const LISBON: Trip = {
  tripId: 'trip_lisbon',
  groupId: 'grp_lisbon',
  name: 'lisbon',
  city: 'Lisbon',
  countryCode: 'PT',
  timeZone: 'Europe/Lisbon',
  startDate: '2026-12-14',
  endDate: '2026-12-18',
  currency: 'EUR',
  status: 'active',
  familyTab: false,
  createdBy: DEAN,
  createdAt: '2026-12-01T10:00:00Z',
};
const member = (memberId: string, name: string): Member => ({
  memberId,
  groupId: 'grp_lisbon',
  displayName: name,
  role: memberId === DEAN ? 'lead' : 'member',
  active: true,
  senderId: `+1555010${memberId.length}`,
  birthDate: memberId === DEAN ? '1995-01-01' : '1962-06-01',
  ageBand: 'adult',
  joinedAt: '2026-12-01T10:00:00Z',
});
const MEMBERS = [member(DEAN, 'Dean'), member(DAD, 'Dad')];
const ORDER = [DEAN, DAD];

let n = 0;
function exp(
  amountMinor: number,
  payer: string,
  occurredAt: string,
  over: Partial<Expense> = {},
): Expense {
  n += 1;
  return {
    expenseId: `exp_${String(n)}`,
    groupId: 'grp_lisbon',
    tripId: 'trip_lisbon',
    description: 'dinner',
    category: 'food',
    amount: money(amountMinor, 'EUR'),
    paidBy: [{ memberId: payer, amount: money(amountMinor, 'EUR') }],
    split: { method: 'equal', participants: ORDER },
    source: 'chat',
    sourceRef: { kind: 'message', id: `msg_${String(n)}` },
    occurredAt,
    createdAt: occurredAt,
    createdBy: payer,
    status: 'logged',
    ...over,
  };
}

describe('split style (T-226)', () => {
  it('defaults to friends; a legacy familyTab trip reads as family; a chosen style wins', () => {
    expect(splitStyleOf(LISBON)).toBe('friends');
    expect(isFamilyPot(LISBON)).toBe(false);
    expect(splitStyleOf({ ...LISBON, familyTab: true })).toBe('family');
    expect(splitStyleOf({ ...LISBON, familyTab: true, splitStyle: 'friends' })).toBe('friends');
    expect(isFamilyPot(null)).toBe(false);
    expect(isFamilyPot(undefined)).toBe(false);
  });

  it('withSplitStyle keeps familyTab equal to the style', () => {
    const fam = withSplitStyle(LISBON, 'family');
    expect(fam).toMatchObject({ splitStyle: 'family', familyTab: true });
    const back = withSplitStyle(fam, 'friends');
    expect(back).toMatchObject({ splitStyle: 'friends', familyTab: false });
  });

  it('switching family → friends gives the friends balances from the same ledger rows', () => {
    const expenses = [
      exp(8400, DEAN, '2026-12-14T20:30:00+00:00'),
      exp(3000, DAD, '2026-12-15T13:00:00+00:00', { category: 'transport' }),
      exp(1001, DAD, '2026-12-15T19:00:00+00:00'),
    ];
    const ctx = { memberOrder: ORDER, participantsUniverse: ORDER };
    const entries = buildLedger(expenses, ctx);
    const now = '2026-12-15T21:00:00+00:00';
    const fam = tripLedger({
      trip: withSplitStyle(LISBON, 'family'),
      members: MEMBERS,
      expenses,
      entries,
      now,
    });
    expect(fam.mode).toBe('family_tab');
    expect(fam.transfers).toEqual([]);
    expect(fam.balances.every((b) => b.net.amountMinor === 0)).toBe(true);
    const friends = tripLedger({
      trip: withSplitStyle(withSplitStyle(LISBON, 'family'), 'friends'),
      members: MEMBERS,
      expenses,
      entries,
      now,
    });
    const plain = tripLedger({ trip: LISBON, members: MEMBERS, expenses, entries, now });
    expect(friends).toEqual(plain);
    // Dean paid 84.00, owes 42.00 + 15.00 + his half of 10.01; Dad the rest.
    const deanOwes = expenses.reduce(
      (s, e) => s + computeShares(e, ctx).find((x) => x.memberId === DEAN)!.amount.amountMinor,
      0,
    );
    expect(friends.balances.find((b) => b.memberId === DEAN)!.net.amountMinor).toBe(
      8400 - deanOwes,
    );
    expect(friends.transfers).toHaveLength(1);
    expect(friends.transfers[0]).toMatchObject({ from: DAD, to: DEAN });
  });
});

describe('potSummary (T-226)', () => {
  const day2Noon = '2026-12-15T12:00:00+00:00';
  const expenses = [
    exp(8400, DEAN, '2026-12-14T20:30:00+00:00'),
    exp(1250, DAD, '2026-12-15T09:10:00+00:00', { category: 'transport' }),
    exp(3333, DAD, '2026-12-15T11:00:00+00:00', { category: 'activities' }),
    exp(999, DEAN, '2026-12-15T11:30:00+00:00', { status: 'undone' }),
  ];

  it('totals, today, categories, who paid (largest first), daily average', () => {
    const s = potSummary({ trip: LISBON, expenses, now: day2Noon, memberOrder: ORDER });
    expect(s.total).toEqual(money(12983, 'EUR'));
    expect(s.onDay).toEqual(money(4583, 'EUR'));
    expect(s.day).toBe('2026-12-15');
    expect(s.byCategory.map((c) => [c.category, c.amount.amountMinor])).toEqual([
      ['food', 8400],
      ['activities', 3333],
      ['transport', 1250],
    ]);
    expect(s.paidBy).toEqual([
      { memberId: DEAN, amount: money(8400, 'EUR') },
      { memberId: DAD, amount: money(4583, 'EUR') },
    ]);
    expect(s.tripDays).toBe(5);
    // r3 #1: one day has ended (the 14th); today is not in the average
    expect(s.daysCounted).toBe(1);
    expect(s.daysLeft).toBe(4);
    expect(s.onTrip).toBe(true);
    expect(s.dailyAverage).toEqual(money(8400, 'EUR')); // the €84 spent before today's 06:00, over 1 day
    expect(s.budget).toBeUndefined();
  });

  it('"so far" is one instant, `now`: the recap and a live ask at the same moment agree', () => {
    const breakfast = exp(5000, DAD, '2026-12-16T08:00:00+00:00');
    // yesterday's taxi, logged this morning
    const backfill = {
      ...exp(700, DEAN, '2026-12-15T22:00:00+00:00'),
      createdAt: '2026-12-16T08:30:00+00:00',
    };
    // a fado booking for Friday, logged on day 1
    const booking = {
      ...exp(6000, DEAN, '2026-12-18T21:00:00+00:00'),
      createdAt: '2026-12-14T15:00:00+00:00',
    };
    // lunch logged ahead for later today: not happened, not logged by 11:00
    const later = {
      ...exp(900, DAD, '2026-12-16T13:00:00+00:00'),
      createdAt: '2026-12-16T13:05:00+00:00',
    };
    const all = [...expenses, breakfast, backfill, booking, later];
    const now = '2026-12-16T11:00:00+00:00';
    const y = potSummary({
      trip: LISBON,
      expenses: all,
      now,
      asOf: 'yesterday',
      memberOrder: ORDER,
    });
    const t = potSummary({ trip: LISBON, expenses: all, now, memberOrder: ORDER });
    expect(y.total).toEqual(money(12983 + 5000 + 700 + 6000, 'EUR'));
    expect(t.total).toEqual(y.total);
    expect(t.paidBy).toEqual(y.paidBy);
    expect(t.byCategory).toEqual(y.byCategory);
    // only the day the figure is about differs
    expect(y.onDay).toEqual(money(4583 + 700, 'EUR'));
    expect(t.onDay).toEqual(money(5000, 'EUR'));
  });

  it('review #1: a 00:20 taxi is in "so far", the average and the budget of the 10:00 recap', () => {
    // trip 04-15 → 04-21 (7 days), €1,500
    const trip = {
      ...LISBON,
      startDate: '2026-04-15',
      endDate: '2026-04-21',
      budget: { total: money(150000, 'EUR') },
    };
    const lunch = exp(2000, DEAN, '2026-04-15T13:00:00+01:00');
    const fado = exp(6000, DAD, '2026-04-16T23:40:00+01:00');
    const taxi = exp(1500, DEAN, '2026-04-17T00:20:00+01:00', { category: 'transport' });
    const now = '2026-04-17T10:00:00+01:00';
    const recap = potSummary({
      trip,
      expenses: [lunch, fado, taxi],
      now,
      asOf: 'yesterday',
      dayWindow: { from: '2026-04-16T06:00:00+01:00', to: '2026-04-17T06:00:00+01:00' },
    });
    const live = potSummary({ trip, expenses: [lunch, fado, taxi], now });
    expect(recap.total).toEqual(money(9500, 'EUR'));
    expect(live.total).toEqual(recap.total);
    expect(recap.budget?.remaining).toEqual(money(140500, 'EUR'));
    expect(live.budget?.remaining).toEqual(recap.budget?.remaining);
    // "yesterday" is 06:00 → 06:00: the fado dinner and the taxi
    expect(recap.onDay).toEqual(money(7500, 'EUR'));
    // two days have ended (15th, 16th): €95 / 2 = €47.50 → €48 a day
    expect(recap.daysCounted).toBe(2);
    expect(recap.dailyAverage).toEqual(money(4800, 'EUR'));
    // today and the 4 days after it are ahead: €1,405 / 5 = €281
    expect(recap.daysLeft).toBe(5);
    expect(recap.budget?.perDayLeft).toEqual(money(28100, 'EUR'));
    // the live ask at the same moment sees the same days ahead and the same pace
    expect(live.daysLeft).toBe(5);
    expect(live.budget?.perDayLeft).toEqual(recap.budget?.perDayLeft);
    // at 00:10, before the taxi, it isn't in yet
    const before = potSummary({
      trip,
      expenses: [lunch, fado, taxi],
      now: '2026-04-17T00:10:00+01:00',
    });
    expect(before.total).toEqual(money(8000, 'EUR'));
  });

  it('r3 #1: one divisor, the days that ended, for the recap and a live ask alike', () => {
    const trip = { ...LISBON, startDate: '2026-04-15', endDate: '2026-04-21' };
    const all = [
      exp(10000, DEAN, '2026-04-15T13:00:00+01:00'),
      exp(6000, DAD, '2026-04-16T20:00:00+01:00'),
    ];
    const now = '2026-04-17T10:00:00+01:00';
    const recap = potSummary({ trip, expenses: all, now, asOf: 'yesterday' });
    const live = potSummary({ trip, expenses: all, now });
    expect(recap.dailyAverage).toEqual(money(8000, 'EUR'));
    expect(live.dailyAverage).toEqual(money(8000, 'EUR'));
    expect(live.daysCounted).toBe(2);
    // spending today doesn't move the average of the days that ended
    const later = potSummary({
      trip,
      expenses: [...all, exp(20000, DEAN, '2026-04-17T13:00:00+01:00')],
      now: '2026-04-17T22:00:00+01:00',
    });
    expect(later.dailyAverage).toEqual(money(8000, 'EUR'));
    expect(later.onDay).toEqual(money(20000, 'EUR'));
    // at 05:59 on the 18th the 17th hasn't ended yet
    expect(
      potSummary({
        trip,
        expenses: [...all, exp(20000, DEAN, '2026-04-17T13:00:00+01:00')],
        now: '2026-04-18T05:59:00+01:00',
      }).dailyAverage,
    ).toEqual(money(8000, 'EUR'));
  });

  it('r3 #2: "today" starts at 06:00, so yesterday + today = so far', () => {
    const trip = { ...LISBON, startDate: '2026-04-15', endDate: '2026-04-21' };
    const all = [
      exp(2010, DEAN, '2026-04-15T13:00:00+01:00'),
      exp(3333, DAD, '2026-04-15T23:59:00+01:00'),
      exp(1500, DEAN, '2026-04-16T00:20:00+01:00'),
      exp(777, DAD, '2026-04-16T05:59:00+01:00'),
      exp(350, DEAN, '2026-04-16T06:01:00+01:00'),
    ];
    const now = '2026-04-16T10:00:00+01:00';
    const recap = potSummary({
      trip,
      expenses: all,
      now,
      asOf: 'yesterday',
      dayWindow: { from: '2026-04-15T06:00:00+01:00', to: '2026-04-16T06:00:00+01:00' },
    });
    const live = potSummary({ trip, expenses: all, now });
    expect(recap.onDay).toEqual(money(7620, 'EUR'));
    expect(recap.total).toEqual(money(7970, 'EUR'));
    expect(live.onDay).toEqual(money(350, 'EUR'));
    expect(recap.onDay.amountMinor + live.onDay.amountMinor).toBe(live.total.amountMinor);
    // without a window the recap's "yesterday" is the same 06:00 → 06:00
    expect(potSummary({ trip, expenses: all, now, asOf: 'yesterday' }).onDay).toEqual(
      money(7620, 'EUR'),
    );
    // at 05:59 it's still the 15th: everything so far is "today"
    const late = potSummary({ trip, expenses: all, now: '2026-04-16T05:59:30+01:00' });
    expect(late.day).toBe('2026-04-15');
    expect(late.onDay).toEqual(money(7620, 'EUR'));
    expect(late.daysCounted).toBe(0);
  });

  it('review #6: per-day figures that round to nothing are left out, never "about €0 a day"', () => {
    const trip = { ...LISBON, budget: { total: money(10300, 'EUR') } };
    // €0.40 over 2 days → €0.20 a day → rounds to €0: no average
    const tiny = potSummary({
      trip,
      expenses: [exp(40, DEAN, '2026-12-14T09:00:00+00:00')],
      now: day2Noon,
    });
    expect(tiny.dailyAverage).toBeUndefined();
    // €2.60 left over 4 days → €0.65 a day → floors to €0: no per-day figure
    const almost = potSummary({
      trip,
      expenses: [exp(10040, DEAN, '2026-12-14T09:00:00+00:00')],
      now: day2Noon,
    });
    expect(almost.budget?.remaining).toEqual(money(260, 'EUR'));
    expect(almost.budget?.perDayLeft).toBeUndefined();
  });

  it('a zero-decimal currency rounds per-day figures to whole yen', () => {
    const tokyo = { ...LISBON, currency: 'JPY', budget: { total: money(100000, 'JPY') } };
    const s = potSummary({
      trip: tokyo,
      expenses: [
        {
          ...exp(0, DEAN, '2026-12-14T09:00:00+00:00'),
          amount: money(3001, 'JPY'),
          paidBy: [{ memberId: DEAN, amount: money(3001, 'JPY') }],
        },
      ],
      now: '2026-12-16T12:00:00+00:00',
    });
    expect(s.dailyAverage).toEqual(money(1501, 'JPY')); // 3001 over 2 ended days: 1500.5 → 1501
    expect(s.budget?.perDayLeft).toEqual(money(32333, 'JPY')); // floor(96999 / 3)
  });

  it('an empty pot is all zeros, nobody listed', () => {
    const s = potSummary({ trip: LISBON, expenses: [], now: day2Noon });
    expect(s.total.amountMinor).toBe(0);
    expect(s.paidBy).toEqual([]);
    expect(s.byCategory).toEqual([]);
    expect(s.dailyAverage).toBeUndefined();
  });

  it('budget: remaining and per day left (floor), in integers', () => {
    const trip = { ...LISBON, budget: { total: money(150000, 'EUR') } };
    const s = potSummary({ trip, expenses, now: day2Noon });
    expect(s.budget).toEqual({
      total: money(150000, 'EUR'),
      spent: money(12983, 'EUR'),
      remaining: money(137017, 'EUR'),
      perDayLeft: money(34200, 'EUR'), // €1,370.17 over 4 days = €342.54, floored to whole units
    });
    // spending exactly the budget: nothing left, no per-day figure
    const exact = potSummary({
      trip: { ...LISBON, budget: { total: money(12983, 'EUR') } },
      expenses,
      now: day2Noon,
    });
    expect(exact.budget?.remaining).toEqual(money(0, 'EUR'));
    expect(exact.budget?.perDayLeft).toBeUndefined();
  });

  it('over budget: negative remaining, no per-day figure', () => {
    const trip = { ...LISBON, budget: { total: money(10000, 'EUR') } };
    const s = potSummary({ trip, expenses, now: day2Noon });
    expect(s.budget?.remaining).toEqual(money(-2983, 'EUR'));
    expect(s.budget?.perDayLeft).toBeUndefined();
  });

  it('a per-day budget becomes a trip budget over the trip days; another currency is ignored', () => {
    const perDay = potSummary({
      trip: { ...LISBON, budget: { perDay: money(20000, 'EUR') } },
      expenses: [],
      now: day2Noon,
    });
    expect(perDay.budget?.total).toEqual(money(100000, 'EUR'));
    const usd = potSummary({
      trip: { ...LISBON, budget: { total: money(100000, 'USD') } },
      expenses: [],
      now: day2Noon,
    });
    expect(usd.budget).toBeUndefined();
  });

  it('asOf yesterday: the morning recap counts the days that ended, today is all ahead', () => {
    const s = potSummary({
      trip: { ...LISBON, budget: { total: money(150000, 'EUR') } },
      expenses,
      now: '2026-12-16T10:00:00+00:00',
      asOf: 'yesterday',
    });
    expect(s.day).toBe('2026-12-15');
    expect(s.onDay.amountMinor).toBe(4583);
    expect(s.daysCounted).toBe(2);
    expect(s.daysLeft).toBe(3);
    expect(s.budget?.perDayLeft).toEqual(money(45600, 'EUR')); // €1,370.17 over 3 days, floored to €456
  });

  it('before the trip: no average, every day ahead; after it: no days left', () => {
    const before = potSummary({
      trip: { ...LISBON, budget: { total: money(150000, 'EUR') } },
      expenses: [exp(30000, DEAN, '2026-12-01T10:00:00+00:00', { category: 'lodging' })],
      now: '2026-12-10T10:00:00+00:00',
    });
    expect(before.daysCounted).toBe(0);
    expect(before.dailyAverage).toBeUndefined();
    expect(before.daysLeft).toBe(5);
    const after = potSummary({ trip: LISBON, expenses, now: '2026-12-20T10:00:00+00:00' });
    expect(after.daysCounted).toBe(5);
    expect(after.daysLeft).toBe(0);
  });

  it('credits payments through creditTo (a minor to their guardian; null drops the row)', () => {
    const s = potSummary({
      trip: LISBON,
      expenses: [exp(1200, 'mem_lily', day2Noon), exp(500, DAD, day2Noon)],
      now: day2Noon,
      creditTo: (id) => (id === 'mem_lily' ? DAD : id),
    });
    expect(s.paidBy).toEqual([{ memberId: DAD, amount: money(1700, 'EUR') }]);
    const dropped = potSummary({
      trip: LISBON,
      expenses: [exp(1200, 'mem_lily', day2Noon)],
      now: day2Noon,
      creditTo: () => null,
    });
    expect(dropped.paidBy).toEqual([]);
    expect(dropped.total.amountMinor).toBe(1200);
  });

  it('refuses an expense not in the trip currency (never sums $ into €)', () => {
    const usd = { ...exp(4000, DEAN, day2Noon), amount: money(4000, 'USD') };
    expect(() => potSummary({ trip: LISBON, expenses: [usd], now: day2Noon })).toThrow(
      /trip currency/,
    );
  });
});
