/**
 * T-234 (D-064): the journal in Morning After and Wrapped.
 *
 * Morning After gets one "yesterday: ..." line with the places from the
 * journal that the recap doesn't already list (a place only said in chat, or
 * all of them on the plain settle-up card). Wrapped gets "places: ...".
 * Family mode: the Morning After stays the quiet morning (no journal line,
 * so no night framing); Wrapped leaves out bars, late-night items and
 * anything the minors screen flags (SAFETY §2.7).
 * A roast-marked recap gets no journal line: member-written names must never
 * make the outbound screen drop a whole recap (T-138).
 */
import type { IsoDate, IsoDateTime, Member, OutboundMessage, Stores, TripId } from '@trav/core';
import { addDays, journal, safety } from '@trav/core';
import { sanitizeInline } from '../context/groupContext.js';
import { detectInjection } from '../untrusted.js';
import { journalForDay, journalView } from './index.js';

const MAX_PLACES = 5;

function names(list: readonly string[], max: number): string {
  const shown = list.slice(0, max).map((p) => sanitizeInline(p, 48));
  const more = list.length > max ? ` · +${String(list.length - max)} more` : '';
  return `${shown.join(' · ')}${more}`;
}

/**
 * A place name is member-typed text (a chat line or an expense description).
 * In a recap it is shown only when neutral, as Wrapped's descriptions are: no
 * blocked roast topic, no member's name, nothing instruction-shaped, and in
 * family mode nothing the minors screen flags.
 */
function neutralPlace(place: string, members: readonly Member[], familyMode: boolean): boolean {
  const clean = sanitizeInline(place, 48);
  if (clean.length === 0) return false;
  if (safety.roastTopicBlocked(clean) !== null) return false;
  if (familyMode && safety.isRestrictedText(clean)) return false;
  const lower = clean.toLowerCase();
  if (members.some((m) => m.displayName.length > 0 && lower.includes(m.displayName.toLowerCase())))
    return false;
  return detectInjection(clean).length === 0;
}

function groupMembers(stores: Pick<Stores, 'group'>, tripId: TripId): readonly Member[] {
  const trip = stores.group.trips.get(tripId);
  return trip === undefined ? [] : stores.group.members.listByGroup(trip.groupId);
}

/** The "yesterday: ..." line for the recap posted on `date`, or undefined. */
export function journalYesterdayLine(
  stores: Pick<Stores, 'group'>,
  tripId: TripId,
  date: IsoDate,
  now: IsoDateTime,
  familyMode: boolean,
  listedExpenseIds: readonly string[],
): string | undefined {
  if (familyMode) return undefined;
  const members = groupMembers(stores, tripId);
  const listed = new Set(listedExpenseIds);
  const places = journalForDay(stores.group, tripId, addDays(date, -1), { now })
    .filter((i) => i.status === 'done')
    .filter((i) => !i.expenseIds.some((id) => listed.has(id)))
    .map((i) => i.place)
    .filter((p) => neutralPlace(p, members, familyMode));
  return places.length === 0 ? undefined : names(places, MAX_PLACES);
}

/** The recap or settle message with the journal line after its first line. */
export function withJournalLine<M extends OutboundMessage>(
  message: M,
  stores: Pick<Stores, 'group'>,
  tripId: TripId,
  date: IsoDate,
  now: IsoDateTime,
  familyMode: boolean,
  listedExpenseIds: readonly string[],
): M {
  const card = message.card;
  if (card !== undefined && card.type === 'recap' && (card.roastLines ?? []).length > 0)
    return message;
  const places = journalYesterdayLine(stores, tripId, date, now, familyMode, listedExpenseIds);
  if (places === undefined) return message;
  const lines = message.text.split('\n');
  // After the recap's own expense list if it has one, else after the opener.
  // The list already says "yesterday:" (a daily recap, T-226's family pot:
  // "yesterday: dinner €84 on Dean · ..."), so the places with no expense on
  // it follow as "also: ..."; after a "last night:" list they are the rest of
  // the day, "also yesterday: ...". One day is never listed twice.
  let at = 0;
  let listLabel: string | undefined;
  lines.forEach((l, i) => {
    const m = /^(yesterday|last night):/.exec(l);
    if (m !== null) {
      at = i;
      listLabel = m[1];
    }
  });
  const label =
    listLabel === 'yesterday'
      ? 'also'
      : listLabel === 'last night'
        ? 'also yesterday'
        : 'yesterday';
  const text = [...lines.slice(0, at + 1), `${label}: ${places}`, ...lines.slice(at + 1)].join(
    '\n',
  );
  return {
    ...message,
    text,
    ...(card !== undefined ? { card: { ...card, fallbackText: text } } : {}),
  };
}

/** Wrapped's "places: ..." line, or undefined. */
export function wrappedPlacesLine(
  stores: Pick<Stores, 'group'>,
  tripId: TripId,
  now: IsoDateTime,
  familyMode: boolean,
): string | undefined {
  const items = journalView(stores.group, tripId, { now }).filter(
    (i) =>
      i.kind !== 'stay' &&
      i.kind !== 'transit' &&
      (!familyMode ||
        (i.kind !== 'bar' && i.timeOfDay !== 'late' && !safety.isRestrictedText(i.place))),
  );
  const members = groupMembers(stores, tripId);
  const places = journal
    .visited(items)
    .map((v) => v.place)
    .filter((p) => neutralPlace(p, members, familyMode));
  return places.length === 0 ? undefined : `places: ${names(places, 8)}`;
}
