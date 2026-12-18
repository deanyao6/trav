/**
 * T-262: what `loop.ts` calls (its hooks stay a few marked lines).
 *
 * - `morningHolidayNote`: the morning's line, screened like any outbound
 *   message (a line the screen would change or drop is not said).
 * - `withMorningHoliday`: the line at the end of a morning message that has
 *   no ideas section to give way (it fits, or the message is unchanged).
 * - `holidayAskAnswer`: the reply to "is tomorrow a public holiday?", or
 *   undefined (the normal turn).
 */
import { addDays, isReaction, localDate, safety } from '@trav/core';
import type {
  Group,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Stores,
  Trip,
} from '@trav/core';
import { weatherWindowOpen } from '../weather/index.js';
import { holidayAskFor } from './ask.js';
import { holidayNoteFor, holidayOn, tripCountry, withHolidayLine } from './morning.js';
import type { HolidayNote } from './morning.js';
import { holidayAskReply } from './say.js';
import type { HolidaySource } from './source.js';

/** The morning's holiday line, or undefined (off, nothing due, or the screen would change it). */
export async function morningHolidayNote(
  deps: { readonly source: HolidaySource | undefined; readonly stores: Stores },
  group: Group,
  members: readonly Member[],
  trip: Trip,
  date: string,
  now: IsoDateTime,
): Promise<HolidayNote | undefined> {
  if (deps.source === undefined) return undefined;
  try {
    const note = await holidayNoteFor(deps.source, deps.stores, group.groupId, trip, date, now);
    if (note === undefined) return undefined;
    const probe: OutboundMessage = {
      id: 'msg_holiday_probe',
      groupId: group.groupId,
      to: { kind: 'group' },
      text: note.line,
    };
    const screened = safety.screenOutbound(probe, {
      group,
      members,
      trip,
      consent: (memberId: MemberId) => deps.stores.private.getConsent(memberId, group.groupId),
      now,
    });
    return screened.outbound === null ||
      isReaction(screened.outbound) ||
      screened.outbound.text !== probe.text
      ? undefined
      : note;
  } catch {
    return undefined;
  }
}

/** The morning with the holiday line at its end when it fits; else as it was. */
export function withMorningHoliday(
  msg: OutboundMessage,
  note: HolidayNote | undefined,
): OutboundMessage {
  if (note === undefined || msg.text.split('\n').includes(note.line)) return msg;
  return withHolidayLine(msg, note.line) ?? msg;
}

/**
 * "is tomorrow a public holiday?" (`ask.ts`) around the trip's dates (from
 * two days before the start through the end, as T-260's weather asks; the
 * day asked about is a calendar day in the trip's zone): the reply, or undefined. A yes names the holiday; a
 * no is said only from a complete (live) list.
 */
export async function holidayAskAnswer(
  source: HolidaySource,
  trip: Trip,
  text: string,
  now: IsoDateTime,
): Promise<{ readonly reply: string; readonly note: string } | undefined> {
  if (!weatherWindowOpen(trip, now)) return undefined;
  const ask = holidayAskFor(text, trip.city);
  if (ask === undefined) return undefined;
  const cc = tripCountry(trip);
  if (cc === undefined) return undefined;
  // r2 #2: holidays are calendar days: "today" is the trip-local date, even
  // in the small hours (never the 06:00 trip day the weather uses).
  const day = addDays(localDate(now, trip.timeZone), ask.days);
  const found = await holidayOn(source, cc, day, now);
  if (found === undefined) return undefined;
  const reply = holidayAskReply({
    when: ask.days === 0 ? 'today' : 'tomorrow',
    countryCode: cc,
    ...found,
  });
  if (reply === undefined) return undefined;
  return { reply, note: `holiday:${found.holiday !== undefined ? 'yes' : 'no'}` };
}
