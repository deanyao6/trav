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
import { addDays, daysBetween, localDate, parseIso, zonedWallTimeToMs } from '../clock.js';

/** A trip day starts at 06:00 local (the recap's yesterday, `recaps.yesterdayWindow`). */
const DAY_START_HOUR = 6;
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
   * Σ logged expenses whose `occurredAt` falls in trip day `day` (06:00 →
   * next 06:00 local), or inside `dayWindow` when one is given.
   */
  readonly onDay: Money;
  /** The trip day `onDay` is about (the date its 06:00 falls on). */
  readonly day: IsoDate;
  readonly byCategory: readonly CategoryTotal[];
  /** Who put money in, information only (never a debt), largest first, then `memberOrder`. */
  readonly paidBy: readonly Share[];
  readonly tripDays: number;
  /**
   * Trip days that have ended (a day ends at the next 06:00 local): 0 on the
   * first day and before the trip, at most `tripDays`. The one divisor of
   * every daily average (T-226 r3 #1).
   */
  readonly daysCounted: number;
  /** Trip days still to spend in, today included (0 once the trip is over). */
  readonly daysLeft: number;
  /** Today (06:00 → 06:00) is a trip day. */
  readonly onTrip: boolean;
  /**
   * What was spent before today's 06:00 over `daysCounted` (rounded to whole
   * units), once a trip day has ended and it comes to at least one whole unit.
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
   * Which day `onDay` is: `today` (default, a live ask) or `yesterday` (the
   * morning recap). Nothing else differs: the totals, the day counts and the
   * average are the same as a live ask at `now` (T-226 r3 #1).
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
  const tz = trip.timeZone;
  const cutoff = parseIso(now);
  // T-226 r3 #2: a trip day runs 06:00 → 06:00 local, the morning recap's
  // "yesterday" (`recaps.yesterdayWindow`). Before 06:00 it is still the day
  // before, so a 00:20 taxi is part of the night it belongs to, and
  // yesterday + today = so far.
  const calendarToday = localDate(now, tz);
  const today =
    cutoff < zonedWallTimeToMs(calendarToday, DAY_START_HOUR, 0, tz)
      ? addDays(calendarToday, -1)
      : calendarToday;
  const todayFrom = zonedWallTimeToMs(today, DAY_START_HOUR, 0, tz);
  const todayTo = zonedWallTimeToMs(addDays(today, 1), DAY_START_HOUR, 0, tz);
  const day = input.asOf === 'yesterday' ? addDays(today, -1) : today;
  const tripDays = Math.max(1, daysBetween(trip.startDate, trip.endDate) + 1);
  // T-226 r3 #1: one divisor for every daily average, the trip days that have
  // ended (each at the next 06:00). Today is never in it, so a recap and a
  // live ask at the same moment say the same "about €80 a day".
  const daysCounted = clamp(daysBetween(trip.startDate, today), 0, tripDays);
  // Days still to spend in: today and the ones after it (the recap's "today
  // is all ahead" and a live ask's "today counts" are the same days).
  const daysLeft = clamp(tripDays - daysCounted, 0, tripDays);
  const onTrip = today >= trip.startDate && today <= trip.endDate;
  // "So far" is up to the instant `now`: an expense counts once it happened or
  // was logged by then (a booking logged last week for next Friday counts, so
  // does last night's 00:20 taxi). One instant for every number, so a recap
  // and a balances ask at the same moment agree.
  const logged = loggedAll.filter(
    (e) => parseIso(e.occurredAt) <= cutoff || parseIso(e.createdAt) <= cutoff,
  );
  const win =
    input.dayWindow !== undefined
      ? { from: parseIso(input.dayWindow.from), to: parseIso(input.dayWindow.to) }
      : input.asOf === 'yesterday'
        ? { from: zonedWallTimeToMs(day, DAY_START_HOUR, 0, tz), to: todayFrom }
        : { from: todayFrom, to: todayTo };
  const inWindow = (e: Expense): boolean => {
    const t = parseIso(e.occurredAt);
    return t >= win.from && t < win.to;
  };
  // Spent today (from today's 06:00): not part of the ended days' average.
  const isToday = (e: Expense): boolean => parseIso(e.occurredAt) >= todayFrom;
  // Per-day figures are whole units ("about €137 a day", never "€136.67").
  const unit = 10 ** currencyExponent(currency);

  let totalMinor = 0;
  let dayMinor = 0;
  let todayMinor = 0;
  const paid = new Map<MemberId, number>();
  const credit = input.creditTo ?? ((id: MemberId) => id);
  for (const e of logged) {
    totalMinor += e.amount.amountMinor;
    if (inWindow(e)) dayMinor += e.amount.amountMinor;
    if (isToday(e)) todayMinor += e.amount.amountMinor;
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
  const average =
    daysCounted > 0 ? Math.round((totalMinor - todayMinor) / daysCounted / unit) * unit : 0;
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
    onTrip,
    ...(average > 0 ? { dailyAverage: money(average, currency) } : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}
