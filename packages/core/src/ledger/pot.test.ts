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
    expect(s.daysCounted).toBe(2);
    expect(s.daysLeft).toBe(4);
    expect(s.dailyAverage).toEqual(money(6500, 'EUR')); // €129.83 over 2 days = €64.92, whole units → €65
    expect(s.budget).toBeUndefined();
  });

  it('"so far" stops at the end of the as-of day: logged or happened by then', () => {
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
    const all = [...expenses, breakfast, backfill, booking];
    const y = potSummary({
      trip: LISBON,
      expenses: all,
      now: '2026-12-16T11:00:00+00:00',
      asOf: 'yesterday',
      memberOrder: ORDER,
    });
    expect(y.total).toEqual(money(12983 + 700 + 6000, 'EUR'));
    expect(y.onDay).toEqual(money(4583 + 700, 'EUR'));
    expect(y.paidBy.find((p) => p.memberId === DAD)?.amount).toEqual(money(4583, 'EUR'));
    // as of today, everything logged counts
    const t = potSummary({ trip: LISBON, expenses: all, now: '2026-12-16T11:00:00+00:00' });
    expect(t.total).toEqual(money(12983 + 5000 + 700 + 6000, 'EUR'));
  });

  it('a zero-decimal currency rounds per-day figures to whole yen', () => {
    const tokyo = { ...LISBON, currency: 'JPY', budget: { total: money(100000, 'JPY') } };
    const s = potSummary({
      trip: tokyo,
      expenses: [
        {
          ...exp(0, DEAN, '2026-12-15T09:00:00+00:00'),
          amount: money(3001, 'JPY'),
          paidBy: [{ memberId: DEAN, amount: money(3001, 'JPY') }],
        },
      ],
      now: day2Noon,
    });
    expect(s.dailyAverage).toEqual(money(1501, 'JPY')); // 1500.5 → 1501
    expect(s.budget?.perDayLeft).toEqual(money(24249, 'JPY')); // floor(96999 / 4)
  });

  it('an empty pot is all zeros, nobody listed', () => {
    const s = potSummary({ trip: LISBON, expenses: [], now: day2Noon });
    expect(s.total.amountMinor).toBe(0);
    expect(s.paidBy).toEqual([]);
    expect(s.byCategory).toEqual([]);
    expect(s.dailyAverage).toEqual(money(0, 'EUR'));
  });

  it('budget: remaining, per day left (floor), pace in integers', () => {
    const trip = { ...LISBON, budget: { total: money(150000, 'EUR') } };
    const s = potSummary({ trip, expenses, now: day2Noon });
    expect(s.budget).toEqual({
      total: money(150000, 'EUR'),
      spent: money(12983, 'EUR'),
      remaining: money(137017, 'EUR'),
      perDayLeft: money(34200, 'EUR'), // €1,370.17 over 4 days = €342.54, floored to whole units
      onPace: true,
    });
    // spending exactly at the straight-line pace is on pace; one cent more is not
    const exact = potSummary({
      trip: { ...LISBON, budget: { total: money(10000, 'EUR') } },
      expenses: [exp(4000, DEAN, '2026-12-15T09:00:00+00:00')],
      now: day2Noon,
    });
    expect(exact.budget?.onPace).toBe(true);
    const over = potSummary({
      trip: { ...LISBON, budget: { total: money(10000, 'EUR') } },
      expenses: [exp(4001, DEAN, '2026-12-15T09:00:00+00:00')],
      now: day2Noon,
    });
    expect(over.budget?.onPace).toBe(false);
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
    expect(before.budget?.onPace).toBeUndefined();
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
