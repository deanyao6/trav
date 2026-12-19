/**
 * T-271 (D-075): local essentials on request. The emergency number, the
 * tipping custom and the plug type for the trip's country come from a
 * bundled, hand-written table (`data.ts`), said as from Trav's notes with
 * the month and the page a member can check them on. "where's the nearest
 * pharmacy / hospital" goes to the live web search turn when that turn will
 * really run (it names its source; the place path adds any maps link), and
 * otherwise gets an honest line: the host or the hotel front desk, and the
 * emergency number. On a hospital-type ask left to search, and on a line
 * that sounds like someone needs help now (`emergency.ts`), the plain number
 * line goes out first and the turn then runs as before.
 *
 * Narrow by construction: whole-line templates only (`ask.ts`), the search
 * gate's deny rules (`deniedForSearch`, T-238), and nothing for a trip whose
 * country has no entry: that trip gets exactly the turn it always had.
 *
 * Pure: the loop hook (`loop.ts`, marked T-271) decides when to ask and sends
 * the line through the ordinary send path (outbound screen, family mode,
 * voice lint).
 */
import type { Trip } from '@trav/core';
import { deniedForSearch } from '../websearch/index.js';
import { essentialsAskOf } from './ask.js';
import type { CountryEssentials } from './data.js';
import { ESSENTIALS, essentialsFor } from './data.js';
import { essentialsLine, urgentLine } from './say.js';
import { urgentAsk } from './urgent.js';

export type { EssentialsAsk, EssentialsTopic, NearestPlace, WindowPlace } from './ask.js';
export { essentialsAskOf, nearestPlaceIn } from './ask.js';
export type { CountryEssentials } from './data.js';
export { ESSENTIALS, essentialsFor } from './data.js';
export {
  asOfText,
  essentialsLine,
  nearestOnMap,
  urgentLine,
  windowHoldAgainText,
  windowHoldText,
} from './say.js';
export { emergencySignal } from './emergency.js';
export type { DistressOptions, UrgentOptions } from './urgent.js';
export {
  allClear,
  dangerWord,
  acuteShaped,
  distressShaped,
  helpOnly,
  helpPerson,
  lossReport,
  namesPerson,
  troubleShaped,
  personInTrouble,
  plainAck,
  plainStatement,
  sosWord,
  STATED_ALLERGY,
  URGENT_WORD,
  urgentAsk,
  wideUrgent,
  windowUrgent,
} from './urgent.js';

export interface EssentialsContext {
  readonly trip: Pick<Trip, 'city' | 'countryCode'>;
  readonly memberNames: readonly string[];
  /**
   * This turn's search turn would really run: the same conditions as the
   * loop's own web-search gate (switch on, live model, group lane, under the
   * day's cap, the gate reads it as an ask, not a booking reader, not an
   * answer to Trav's question). A nearest-place ask is then left to that
   * turn; when search will not run, essentials gives its own line (r2 flaw 3).
   */
  readonly searchOffered: () => boolean;
  /**
   * T-495: every member is a confirmed adult (not family mode, no unconfirmed age): "henry is
   * lost" and the adults' jokes ("sos we need churros asap") are no urgent shape. Unset: the
   * conservative reading.
   */
  readonly adultsOnly?: boolean;
}

export interface EssentialsReply {
  /**
   * `answer`: the whole turn (send the line, nothing else happens).
   * `first`: the plain emergency number line goes out first, then the turn
   * runs exactly as it would have (r2 flaws 2 and 4).
   */
  readonly kind: 'answer' | 'first';
  readonly text: string;
  /** `essentials:<topic>`, `essentials:nearest:<place>`, `essentials:urgent_first`. */
  readonly note: string;
}

/**
 * The essentials answer to one addressed member line, or undefined (the turn
 * goes on exactly as before).
 */
export function essentialsReply(
  text: string,
  ctx: EssentialsContext,
  table: readonly CountryEssentials[] = ESSENTIALS,
): EssentialsReply | undefined {
  const c = essentialsFor(ctx.trip.countryCode, table);
  if (c === undefined) return undefined;
  const urgent = urgentLine(c);
  const first: EssentialsReply | undefined =
    urgent === undefined
      ? undefined
      : { kind: 'first', text: urgent, note: 'essentials:urgent_first' };
  const ask = essentialsAskOf(text, [ctx.trip.city, c.name, ...c.aliases], ctx.memberNames);
  if (ask !== undefined && !deniedForSearch(text)) {
    if (ask.topic !== 'nearest' || !ctx.searchOffered())
      return {
        kind: 'answer',
        text: essentialsLine(ask, c),
        note:
          ask.topic === 'nearest'
            ? `essentials:nearest:${ask.place!.replace(' ', '_')}`
            : `essentials:${ask.topic}`,
      };
    // r2 flaw 2: the search turn answers where; the number never depends on it
    if (ask.place !== 'pharmacy') return first;
    return undefined;
  }
  // r2 flaw 4: someone may need help now: the number first, the turn as it was.
  // T-444 / SC-60 (a), r1 #1: also "sos", a person in trouble with a strong predicate and a
  // danger statement ("@trav sos", "kit broke her arm", "we lost lily", "there's a fire")
  return urgentAsk(text, ctx.memberNames, { adultsOnly: ctx.adultsOnly === true })
    ? first
    : undefined;
}
