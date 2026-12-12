/**
 * T-236 (QA S1): when a receipt's printed date may become the expense date.
 *
 * Vision reads the printed date, and it can be wrong in two ordinary ways: a
 * European `03/12` read as March 12, or an old receipt from before the trip.
 * Either one moves the expense off the day it was spent, so the morning's
 * "yesterday" and "today" stop adding up to "so far". The rule:
 *
 * - the printed date (the wall date written on the receipt) is kept only when
 *   it is inside the trip's dates, not after the day the photo was sent, and
 *   at most 2 days before it, and its printed time is not after the send time;
 * - otherwise the day/month swap of the printed date is tried, and kept only
 *   when it is the sent day or the day before (and passes the same checks);
 * - otherwise the expense is dated when the photo was sent. Nothing extra is
 *   said in the chat either way.
 *
 * The printed time is only ever kept together with an accepted date.
 */
import { daysBetween, localDate, parseIso } from '@trav/core';
import type { IsoDate, IsoDateTime, Trip } from '@trav/core';

/** How many days before the photo a printed date may be (a late upload of last night's dinner). */
export const RECEIPT_DATE_MAX_AGE_DAYS = 2;

const WALL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(T.*)$/;

function parses(iso: string): boolean {
  try {
    return Number.isFinite(parseIso(iso));
  } catch {
    return false;
  }
}

function validCalendarDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function acceptable(
  printed: IsoDateTime,
  wallDate: IsoDate,
  sentAt: IsoDateTime,
  sentDate: IsoDate,
  trip: Pick<Trip, 'startDate' | 'endDate'>,
  maxAgeDays: number,
): boolean {
  if (!parses(printed)) return false;
  if (wallDate < trip.startDate || wallDate > trip.endDate) return false;
  const age = daysBetween(wallDate, sentDate);
  if (age < 0 || age > maxAgeDays) return false;
  return parseIso(printed) <= parseIso(sentAt);
}

/**
 * The expense date for a receipt photo: the printed date-time when it passes
 * the checks above (or its day/month swap does), else `sentAt`.
 */
export function receiptOccurredAt(
  printed: IsoDateTime | undefined,
  sentAt: IsoDateTime,
  trip: Pick<Trip, 'startDate' | 'endDate' | 'timeZone'>,
): IsoDateTime {
  if (printed === undefined) return sentAt;
  const m = WALL_DATE_RE.exec(printed);
  if (m === null) return sentAt;
  const [, ys, ms, ds, rest] = m as unknown as [string, string, string, string, string];
  const sentDate = localDate(sentAt, trip.timeZone);
  const wallDate = `${ys}-${ms}-${ds}`;
  if (acceptable(printed, wallDate, sentAt, sentDate, trip, RECEIPT_DATE_MAX_AGE_DAYS)) {
    return printed;
  }
  // The day/month swap (03/12 read as March 12): only the sent day or the day before.
  const y = Number(ys);
  const month = Number(ms);
  const day = Number(ds);
  if (month !== day && validCalendarDate(y, day, month)) {
    const swappedDate = `${ys}-${ds}-${ms}`;
    const swapped = `${swappedDate}${rest}`;
    if (acceptable(swapped, swappedDate, sentAt, sentDate, trip, 1)) return swapped;
  }
  return sentAt;
}
