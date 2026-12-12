/**
 * T-226 (D-060): the one-pot summary (split style itself: `style.ts`).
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
import { addDays, daysBetween, localDate, parseIso } from '../clock.js';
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
  /**
   * What's left per remaining day (floor, whole units), when there are days
   * left and it comes to at least one whole unit (never "about €0 a day").
   */
  readonly perDayLeft?: Money;
}

export interface PotSummary {
  readonly currency: CurrencyCode;
  /** Σ logged expenses on the trip. */
  readonly total: Money;
  /**
   * Σ logged expenses whose `occurredAt` falls on `day` (trip time zone), or
   * inside `dayWindow` when one is given (the recap's 06:00 → 06:00).
   */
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
  /**
   * `total / daysCounted` (rounded to whole units), once at least one trip
   * day is counted and it comes to at least one whole unit.
   */
  readonly dailyAverage?: Money;
  readonly budget?: PotBudget;
}

export interface PotSummaryInput {
  readonly trip: Pick<Trip, 'currency' | 'timeZone' | 'startDate' | 'endDate' | 'budget'>;
  /** The trip's expenses (any status; only `logged` count), all in the trip currency. */
  readonly expenses: readonly Expense[];
  /**
   * The one cutoff instant (T-226 r2). "So far", the budget and the average
   * count every logged expense that happened or was logged by `now`, so the
   * morning recap and an "@trav balances" asked at the same moment give the
   * same total. Never a local date: a 00:20 taxi is in "so far" from 00:20 on,
   * whatever day the recap files it under.
   */
  readonly now: IsoDateTime;
  /**
   * `today` (default): a live ask. Today counts as a day so far and as a day
   * still ahead. `yesterday`: the morning recap, which looks back at the day
   * that ended; today is all ahead. Only the day counts and `onDay` differ:
   * the totals are the same as a live ask at `now`.
   */
  readonly asOf?: 'today' | 'yesterday';
  /** `onDay` over this window (from inclusive, to exclusive) instead of the local date `day`. */
  readonly dayWindow?: { readonly from: IsoDateTime; readonly to: IsoDateTime };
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
  // "So far" is up to the instant `now`: an expense counts once it happened or
  // was logged by then (a booking logged last week for next Friday counts, so
  // does last night's 00:20 taxi). One instant for every number, so a recap
  // and a balances ask at the same moment agree.
  const cutoff = parseIso(now);
  const logged = loggedAll.filter(
    (e) => parseIso(e.occurredAt) <= cutoff || parseIso(e.createdAt) <= cutoff,
  );
  const win =
    input.dayWindow === undefined
      ? undefined
      : { from: parseIso(input.dayWindow.from), to: parseIso(input.dayWindow.to) };
  const onDayOf = (e: Expense): boolean => {
    if (win === undefined) return localDate(e.occurredAt, trip.timeZone) === day;
    const t = parseIso(e.occurredAt);
    return t >= win.from && t < win.to;
  };
  // Per-day figures are whole units ("about €137 a day", never "€136.67").
  const unit = 10 ** currencyExponent(currency);

  let totalMinor = 0;
  let dayMinor = 0;
  const paid = new Map<MemberId, number>();
  const credit = input.creditTo ?? ((id: MemberId) => id);
  for (const e of logged) {
    totalMinor += e.amount.amountMinor;
    if (onDayOf(e)) dayMinor += e.amount.amountMinor;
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
    const perDay =
      daysLeft > 0 && remaining > 0 ? Math.floor(remaining / daysLeft / unit) * unit : 0;
    budget = {
      total: bt,
      spent: total,
      remaining: money(remaining, currency),
      ...(perDay > 0 ? { perDayLeft: money(perDay, currency) } : {}),
    };
  }
  const average = daysCounted > 0 ? Math.round(totalMinor / daysCounted / unit) * unit : 0;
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
    ...(average > 0 ? { dailyAverage: money(average, currency) } : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}
