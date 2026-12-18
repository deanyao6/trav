/**
 * T-262: the morning message's holiday line.
 *
 * When the morning's day (trip-local, the morning job's own date) or the next
 * day is a nationwide public holiday in the trip's country, the morning
 * message gets one line at its end (`say.ts`). Each holiday is said at most
 * once per kind (eve, day) per group: what was said is kept in the group's
 * runtime state (`holiday_said`, keyed `<date>|<kind>`).
 *
 * The line is added only when it fits the message kind's limits; it is added
 * before the T-260 weather clause, so when both don't fit the holiday line
 * wins (the weather clause then drops itself, never the limit). In an
 * ideas-only or ideas-carrying morning a third idea gives way to it
 * (`ideasOnlyMessage` / `appendIdeas` take it as `extraLine`).
 */
import { addDays, safety } from '@trav/core';
import type { GroupId, IsoDate, IsoDateTime, OutboundMessage, Stores, Trip } from '@trav/core';
import type { PublicHoliday } from '@trav/adapters';
import { lintKindFor } from '../render/lint.js';
import type { HolidaySource } from './source.js';
import { morningHolidayLine } from './say.js';

export const HOLIDAY_SAID_NAMESPACE = 'holiday_said';

export interface HolidayNote {
  readonly line: string;
  /** What saying it uses up (`<date>|eve`, `<date>|day`). */
  readonly keys: readonly string[];
}

function said(stores: Stores, groupId: GroupId, key: string): boolean {
  return stores.group.runtime.get(HOLIDAY_SAID_NAMESPACE, groupId, key) !== undefined;
}

/** The first nationwide holiday on `date` in the year's list. */
function nationwideOn(list: readonly PublicHoliday[], date: IsoDate): PublicHoliday | undefined {
  return list.find((h) => h.date === date && h.nationwide);
}

/** The trip's country code, or undefined (no code: Trav says nothing). */
export function tripCountry(trip: Pick<Trip, 'countryCode'>): string | undefined {
  const cc = (trip.countryCode ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/u.test(cc) ? cc : undefined;
}

/** The nationwide holiday on a day in the trip's country, with the year's list info. */
export async function holidayOn(
  source: HolidaySource,
  cc: string,
  date: IsoDate,
  now: IsoDateTime,
): Promise<
  { holiday: PublicHoliday | undefined; complete: boolean; sourceLabel: string } | undefined
> {
  const y = await source.year(cc, Number(date.slice(0, 4)), now);
  if (y === undefined) return undefined;
  return {
    holiday: nationwideOn(y.holidays, date),
    complete: y.complete,
    sourceLabel: y.sourceLabel,
  };
}

/**
 * The morning's holiday line for `date` (the morning's trip-local day), or
 * undefined: no country code, no list, no nationwide holiday today or
 * tomorrow, or each one already said.
 */
export async function holidayNoteFor(
  source: HolidaySource,
  stores: Stores,
  groupId: GroupId,
  trip: Pick<Trip, 'countryCode'>,
  date: IsoDate,
  now: IsoDateTime,
): Promise<HolidayNote | undefined> {
  const cc = tripCountry(trip);
  if (cc === undefined) return undefined;
  const tomorrowDate = addDays(date, 1);
  const todayKey = `${date}|day`;
  const eveKey = `${tomorrowDate}|eve`;
  const today = said(stores, groupId, todayKey)
    ? undefined
    : (await holidayOn(source, cc, date, now))?.holiday;
  const tomorrow = said(stores, groupId, eveKey)
    ? undefined
    : (await holidayOn(source, cc, tomorrowDate, now))?.holiday;
  const line = morningHolidayLine({ today, tomorrow });
  if (line === undefined) return undefined;
  return {
    line,
    keys: [...(today !== undefined ? [todayKey] : []), ...(tomorrow !== undefined ? [eveKey] : [])],
  };
}

/** Records the note as said when the message going out carries its line. */
export function markHolidaySaid(
  stores: Stores,
  groupId: GroupId,
  tripId: Trip['tripId'],
  note: HolidayNote | undefined,
  outgoing: Pick<OutboundMessage, 'text'>,
): void {
  if (note === undefined || !outgoing.text.split('\n').includes(note.line)) return;
  for (const key of note.keys)
    stores.group.runtime.put({
      namespace: HOLIDAY_SAID_NAMESPACE,
      groupId,
      tripId,
      key,
      value: { said: true },
    });
}

function fits(text: string, kind: safety.MessageKind): boolean {
  const lim = safety.KIND_LIMITS[kind];
  return text.split('\n').length <= lim.maxLines && [...text.trim()].length <= lim.maxChars;
}

/** The message with the line at its end, or undefined when that breaks the kind's limits. */
export function withHolidayLine(
  message: OutboundMessage,
  line: string,
): OutboundMessage | undefined {
  const l = line.trim();
  if (l.length === 0) return undefined;
  const text = `${message.text.trimEnd()}\n${l}`;
  if (!fits(text, lintKindFor(message))) return undefined;
  return message.card === undefined || message.card.fallbackText !== message.text
    ? { ...message, text }
    : ({ ...message, text, card: { ...message.card, fallbackText: text } } as OutboundMessage);
}
