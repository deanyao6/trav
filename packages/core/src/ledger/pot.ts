/**
 * T-226 (D-063): the one-pot summary (split style itself: `style.ts`).
 *
 * A `family` trip is one pot. The ledger keeps recording who paid and each
 * expense's split exactly as a `friends` trip would (so switching back to
 * `friends` gives the right balances from the same rows), but nothing reads
 * the pot as debts: balances are zero (`tripLedger`), and Trav reports totals
 * instead. `potSummary` is those totals: the trip so far, today, per
 * category, who has paid what (information only), the daily average and the
 * budget pace. Pure; integer minor units throughout.
 */
import type { CurrencyCode, IsoDate, IsoDateTime, MemberId } from '../primitives.js';
import type { Money } from '../money.js';
import { currencyExponent, money } from '../money.js';
import { addDays, daysBetween, localDate } from '../clock.js';
import type { Expense, Share } from '../domain/expense.js';
import type { Trip } from '../domain/trip.js';
import { TravError } from '../errors.js';
import type { CategoryTotal } from './family.js';
import { spendByCategory } from './family.js';

export interface PotBudget {
  /** The whole-trip budget (`budget.total`, else `budget.perDay` × trip days). */
  readonly total: Money;
  readonly spent: Money;
  /** `total - spent`; negative when over. */
  readonly remaining: Money;
  /** What's left per remaining day (floor), when there are days left and money left. */
  readonly perDayLeft?: Money;
  /**
   * Spent at or under the straight-line share of the budget for the days
   * counted (`total × daysCounted / tripDays`). Absent before the trip starts.
   */
  readonly onPace?: boolean;
}

export interface PotSummary {
  readonly currency: CurrencyCode;
  /** Σ logged expenses on the trip. */
  readonly total: Money;
  /** Σ logged expenses whose `occurredAt` falls on `day` (trip time zone). */
  readonly onDay: Money;
  /** The local date `onDay` is about. */
  readonly day: IsoDate;
  readonly byCategory: readonly CategoryTotal[];
  /** Who put money in, information only (never a debt), largest first, then `memberOrder`. */
  readonly paidBy: readonly Share[];
  readonly tripDays: number;
  /** Trip days counted so far (0 before the trip starts, at most `tripDays`). */
  readonly daysCounted: number;
  /** Trip days still ahead to spend in (0 once the trip is over). */
  readonly daysLeft: number;
  /** `total / daysCounted` (rounded), once at least one trip day is counted. */
  readonly dailyAverage?: Money;
  readonly budget?: PotBudget;
}

export interface PotSummaryInput {
  readonly trip: Pick<Trip, 'currency' | 'timeZone' | 'startDate' | 'endDate' | 'budget'>;
  /** The trip's expenses (any status; only `logged` count), all in the trip currency. */
  readonly expenses: readonly Expense[];
  readonly now: IsoDateTime;
  /**
   * `today` (default): a live ask. Today counts as a day so far and as a day
   * still ahead. `yesterday`: the morning recap, which looks back at the day
   * that ended; today is all ahead.
   */
  readonly asOf?: 'today' | 'yesterday';
  /** Member order for `paidBy` ties. */
  readonly memberOrder?: readonly MemberId[];
  /**
   * Who a payment is credited to (a minor's to their guardian, VOICE §8);
   * `null` leaves it out of `paidBy` (still in the totals). Default: the payer.
   */
  readonly creditTo?: (memberId: MemberId) => MemberId | null;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function budgetTotal(trip: PotSummaryInput['trip'], tripDays: number): Money | undefined {
  const b = trip.budget;
  if (b === undefined) return undefined;
  if (b.total !== undefined && b.total.currency === trip.currency && b.total.amountMinor > 0) {
    return b.total;
  }
  if (b.perDay !== undefined && b.perDay.currency === trip.currency && b.perDay.amountMinor > 0) {
    return money(b.perDay.amountMinor * tripDays, trip.currency);
  }
  return undefined;
}

export function potSummary(input: PotSummaryInput): PotSummary {
  const { trip, now } = input;
  const currency = trip.currency;
  const loggedAll = input.expenses.filter((e) => e.status === 'logged');
  for (const e of loggedAll) {
    if (e.amount.currency !== currency || !Number.isInteger(e.amount.amountMinor)) {
      throw new TravError('currency_mismatch', 'potSummary: expense not in the trip currency', {
        expenseId: e.expenseId,
      });
    }
  }
  const today = localDate(now, trip.timeZone);
  const day = input.asOf === 'yesterday' ? addDays(today, -1) : today;
  const tripDays = Math.max(1, daysBetween(trip.startDate, trip.endDate) + 1);
  // Trip day of `day`, 1-based; 0 before the trip, tripDays after it.
  const dayIndex = clamp(daysBetween(trip.startDate, day) + 1, 0, tripDays);
  const daysCounted = dayIndex;
  const daysLeft =
    input.asOf === 'yesterday'
      ? clamp(tripDays - dayIndex, 0, tripDays)
      : day > trip.endDate
        ? 0
        : clamp(tripDays - dayIndex + 1, 0, tripDays);
  // "So far" is up to the end of `day`: an expense counts once it was logged
  // or happened by then. This morning's breakfast is not in yesterday's
  // recap; a booking logged last week for next Friday is; so is yesterday's
  // taxi logged this morning. As of today, that is everything logged.
  const logged = loggedAll.filter(
    (e) =>
      localDate(e.occurredAt, trip.timeZone) <= day || localDate(e.createdAt, trip.timeZone) <= day,
  );
  // Per-day figures are whole units ("about €137 a day", never "€136.67").
  const unit = 10 ** currencyExponent(currency);

  let totalMinor = 0;
  let dayMinor = 0;
  const paid = new Map<MemberId, number>();
  const credit = input.creditTo ?? ((id: MemberId) => id);
  for (const e of logged) {
    totalMinor += e.amount.amountMinor;
    if (localDate(e.occurredAt, trip.timeZone) === day) dayMinor += e.amount.amountMinor;
    for (const p of e.paidBy) {
      const to = credit(p.memberId);
      if (to === null) continue;
      paid.set(to, (paid.get(to) ?? 0) + p.amount.amountMinor);
    }
  }
  const order = input.memberOrder ?? [];
  const rank = (id: MemberId): number => {
    const i = order.indexOf(id);
    return i === -1 ? order.length : i;
  };
  const paidBy: Share[] = [...paid.entries()]
    .filter(([, v]) => v > 0)
    .sort(([a, x], [b, y]) => y - x || rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(([memberId, v]) => ({ memberId, amount: money(v, currency) }));

  const total = money(totalMinor, currency);
  const bt = budgetTotal(trip, tripDays);
  let budget: PotBudget | undefined;
  if (bt !== undefined) {
    const remaining = bt.amountMinor - totalMinor;
    budget = {
      total: bt,
      spent: total,
      remaining: money(remaining, currency),
      ...(daysLeft > 0 && remaining > 0
        ? { perDayLeft: money(Math.floor(remaining / daysLeft / unit) * unit, currency) }
        : {}),
      ...(daysCounted > 0
        ? // spent ≤ total × counted / tripDays, in integers (no float drift)
          { onPace: totalMinor * tripDays <= bt.amountMinor * daysCounted }
        : {}),
    };
  }
  return {
    currency,
    total,
    onDay: money(dayMinor, currency),
    day,
    byCategory: spendByCategory(logged, currency),
    paidBy,
    tripDays,
    daysCounted,
    daysLeft,
    ...(daysCounted > 0
      ? { dailyAverage: money(Math.round(totalMinor / daysCounted / unit) * unit, currency) }
      : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}
