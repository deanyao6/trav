/**
 * Trip, Activity and the per-activity roster ("who's in tonight").
 * The roster is the single source of truth for booking quantity AND split
 * participants (T-030): both derive from `rosterFor(activity)` and cannot diverge.
 */
import type {
  ActivityId,
  BookingId,
  CountryCode,
  CurrencyCode,
  GroupId,
  IsoDate,
  IsoDateTime,
  MemberId,
  MessageId,
  TimeZone,
  TripId,
} from '../primitives.js';
import type { Money } from '../money.js';
import { daysBetween, localDate } from '../clock.js';

export type TripStatus = 'planning' | 'active' | 'ended' | 'closed';

/** Where an instant falls against a trip's dates, on the trip's own calendar. */
export type TripPhase = 'before' | 'during' | 'after';

/**
 * T-296 (D-086): the calendar date of `now` where the trip is (its
 * `timeZone`), so "today" on a trip in Grand Turk is Grand Turk's today even
 * when `now` is written in UTC (the server's system clock). A zone Intl can't
 * read falls back to the date written in `now`; undefined when neither reads.
 */
export function tripToday(trip: Pick<Trip, 'timeZone'>, now: IsoDateTime): IsoDate | undefined {
  try {
    return localDate(now, trip.timeZone);
  } catch {
    const written = /^(\d{4}-\d{2}-\d{2})T/u.exec(String(now))?.[1];
    if (written === undefined) return undefined;
    try {
      localDate(now, 'UTC'); // `now` itself must be a readable instant
      return written;
    } catch {
      return undefined;
    }
  }
}

/**
 * T-296: before, during or after the trip, by its own calendar: `during`
 * from the first local minute of `startDate` to the last of `endDate`, both
 * days included. Undefined when `now` or a trip date can't be read; a trip
 * date is read with the same parser as `daysBetween`, so an impossible
 * calendar day (2026-02-30) is unreadable, never "during".
 */
export function tripPhase(
  trip: Pick<Trip, 'timeZone' | 'startDate' | 'endDate'>,
  now: IsoDateTime,
): TripPhase | undefined {
  const today = tripToday(trip, now);
  if (today === undefined) return undefined;
  try {
    daysBetween(trip.startDate, trip.endDate);
  } catch {
    return undefined;
  }
  if (today < trip.startDate) return 'before';
  if (today > trip.endDate) return 'after';
  return 'during';
}

/**
 * T-296 (D-086): the trip's status as of `now`, the one reader every "is the
 * trip on / over / not started" question goes through. A stored `planning`
 * trip (every trip the server provisions from the groups file; nothing in
 * chat moves it on) reads `active` from its first local day and `ended`
 * after its last. `active`, `ended` and `closed` are explicit states and
 * stand as stored, so a seeded trip (the simulator's Barcelona) reads exactly
 * as before. Nothing is written back: a row stored before this fix reads
 * correctly with no migration.
 */
export function tripStatusAt(
  trip: Pick<Trip, 'status' | 'timeZone' | 'startDate' | 'endDate'>,
  now: IsoDateTime,
): TripStatus {
  if (trip.status !== 'planning') return trip.status;
  const phase = tripPhase(trip, now);
  if (phase === 'during') return 'active';
  if (phase === 'after') return 'ended';
  return 'planning';
}

/**
 * How the trip shares money (T-226, D-060). `friends`: split evenly unless
 * someone says otherwise, balances and settle-up as usual. `family`: one pot,
 * Trav keeps the budget and never says who owes whom. Independent of family
 * mode (minors, VOICE §8): two adults can run a family pot with no all-ages
 * rules, and a friends trip with a minor still folds the minor's share.
 */
export type SplitStyle = 'friends' | 'family';

export interface Trip {
  readonly tripId: TripId;
  readonly groupId: GroupId;
  readonly name: string;
  readonly city: string;
  readonly countryCode: CountryCode;
  readonly timeZone: TimeZone;
  readonly startDate: IsoDate;
  readonly endDate: IsoDate;
  /** Ledger totals, balances and settle-up are in this currency (VOICE §3.4). */
  readonly currency: CurrencyCode;
  readonly status: TripStatus;
  /** Optional group budget for pacing/warnings (T-036). */
  readonly budget?: { readonly total?: Money; readonly perDay?: Money };
  /**
   * Family tab: one pot, no splitting (VOICE §8). Defaults true when a minor is
   * present. T-226 (D-060): kept equal to `splitStyle === 'family'` whenever
   * `splitStyle` is set; read both through `ledger.isFamilyPot(trip)`.
   */
  readonly familyTab: boolean;
  /**
   * T-226 (D-060): the split style someone chose (groups file or chat). Absent
   * on trips stored before T-226 and on trips nobody set: `familyTab` decides
   * (`ledger.splitStyleOf`). Stored inside the trip's JSON document, so older
   * SQLite rows need no migration.
   */
  readonly splitStyle?: SplitStyle;
  readonly createdBy: MemberId;
  readonly createdAt: IsoDateTime;
}

export type ActivityKind =
  | 'nightlife'
  | 'dinner'
  | 'attraction'
  | 'sports'
  | 'tour'
  | 'transport'
  | 'lodging'
  | 'flight'
  | 'other';

/** Minimal content tags; `isRestrictedContent()` in `safety/` reads these. */
export type ContentTag =
  | 'nightlife'
  | 'club'
  | 'bar'
  | 'alcohol'
  | '18+'
  | '21+'
  | 'gambling'
  | 'cannabis'
  | 'adult'
  | 'late_night'
  | 'family';

export interface Activity {
  readonly activityId: ActivityId;
  readonly tripId: TripId;
  readonly groupId: GroupId;
  readonly kind: ActivityKind;
  readonly name: string;
  readonly venue?: string;
  readonly address?: string;
  readonly startsAt?: IsoDateTime;
  readonly endsAt?: IsoDateTime;
  readonly contentTags: readonly ContentTag[];
  readonly ageRestriction: number | null;
  /** Set once a booking for this activity completed. */
  readonly bookingId?: BookingId;
  readonly createdAt: IsoDateTime;
}

export type AttendanceStatus = 'in' | 'out' | 'maybe';

/**
 * One row per (activity, member). "maybe" counts as OUT at booking time.
 * The reason a member is out ("Henry's sick") is NEVER stored (SAFETY §2.8 health).
 */
export interface Attendance {
  readonly activityId: ActivityId;
  readonly memberId: MemberId;
  readonly status: AttendanceStatus;
  readonly updatedAt: IsoDateTime;
  /** The group message that caused the change (for audit and "who said that"). */
  readonly sourceMessageId: MessageId;
  readonly setBy: MemberId;
}

/** Derived view: members with `status === 'in'`, in group member order. */
export interface Roster {
  readonly activityId: ActivityId;
  readonly inMemberIds: readonly MemberId[];
  readonly outMemberIds: readonly MemberId[];
  readonly maybeMemberIds: readonly MemberId[];
  readonly asOf: IsoDateTime;
}
