/**
 * T-253 (D-076): rides where there is no Uber or Lyft.
 *
 * - `fares.ts`: the dated fare table (Providenciales, Turks and Caicos), estimates only.
 * - `ask.ts`: is an addressed line a ride ask, and for which leg and party.
 * - `say.ts`: the arithmetic and the lines (VOICE §4.16).
 *
 * Trav never books, calls or pays for a ride here: no ride provider exists,
 * nothing reaches `ApprovalPolicy`, and every line says the figure is typical
 * and to confirm the total with the driver. A trip with no table gets one
 * honest "no figure" line for a fare ask; its other ride asks keep the turn
 * they had.
 */
import { localDate } from '@trav/core';
import type { IsoDateTime, Member, Trip } from '@trav/core';
import { statesPrice } from '../booking/disabled.js';
import { isControlText } from '../websearch/index.js';
import { rideAskOf, type RideAsk } from './ask.js';
import { fareTableFor } from './fares.js';
import { countRiders, noTableText, rideReply, type RiderCount } from './say.js';
import { cityRidesFor } from './cityFares.js';
import { cityRideTurn, type CityRideInput, type CityRideTurn } from './cityRides.js';

export * from './ask.js';
export * from './fares.js';
export * from './say.js';
export { ridesPromptRules } from './prompt.js';
// T-274: Lisbon and Barcelona (dated tariffs, the apps there, Uber links)
export * from './cityFares.js';
export * from './cityRides.js';
export * from './uberLink.js';
// T-329: who may get the Uber link (the owner's allAdults counts)
export * from './linkAge.js';

/**
 * The ride ask in an addressed line, or undefined. On top of the whole-line
 * templates (`rideAskOf`): a line that states a price is the expense
 * reader's (`statesPrice`, T-227), and a settings or control line is never
 * a ride ask (`isControlText`, T-239).
 */
export function rideAskFor(text: string, memberNames: readonly string[]): RideAsk | undefined {
  if (statesPrice(text) || isControlText(text)) return undefined;
  return rideAskOf(text, memberNames);
}

export interface RideTurnInput {
  readonly trip: Pick<Trip, 'city' | 'countryCode' | 'timeZone'>;
  /** The people going right now (`goingNow`, group lane). */
  readonly going: readonly Pick<Member, 'birthDate'>[];
  readonly now: IsoDateTime;
  /** Where the ask was made (a DM says "the 4 going"). Default `group`. */
  readonly lane?: 'group' | 'dm';
  /**
   * r2 #2: whether this turn would offer live web search (the loop's own
   * conditions). On a trip with no table the turn is then left alone, so a
   * grounded search answer is never replaced by "no figure".
   */
  readonly searchOffered?: () => boolean;
  /**
   * SC-20: in an age-restricted group, a place no ride line may name, quote
   * a fare to or from, or link (`maps.ts` `familyBlockedDestination`: a
   * listed nightlife venue or a bar-shaped name). A ride ask whose "to" or
   * "from" is one gets no ride line: the turn goes on to the model turn,
   * which holds it and sends the family answer.
   */
  readonly blockedPlace?: (place: string) => boolean;
  /** T-293: the trip's lodging (names, venues, addresses), for "to the villa". */
  readonly stays?: () => readonly string[];
}

export interface RideTurnText {
  readonly text: string;
  readonly note: string;
}

/**
 * Trav's line for a ride ask, or undefined (the turn goes on as before):
 * - a trip with a table: undefined when the ask names a place the table does
 *   not know (r2 #1), and for a way-there ask unless it names the airport as
 *   the start of a listed leg (T-293: the directions answer, T-254);
 * - a trip with no table: only a fare ask, with no figure, and only when the
 *   turn would not search (r2 #2).
 */
export function rideTurnText(ask: RideAsk, input: RideTurnInput): RideTurnText | undefined {
  if (
    input.blockedPlace !== undefined &&
    [ask.to, ask.from].some((p) => p !== undefined && input.blockedPlace!(p))
  )
    return undefined;
  const table = fareTableFor(input.trip);
  if (table === undefined) {
    // T-330: an app fare ask ("how much is an uber to …") where Trav has no table is the
    // turn it was: the no-figure line is about taxis
    if (ask.kind !== 'fare' || ask.app === true || input.searchOffered?.() === true)
      return undefined;
    return { text: noTableText(input.trip.city), note: 'rides:no_table' };
  }
  const riders: RiderCount =
    ask.party?.kind === 'count'
      ? { paying: ask.party.riders, free: 0, kids: false, stated: true }
      : countRiders(input.going, localDate(input.now, input.trip.timeZone), table);
  const text = rideReply(ask, riders, table, {
    lane: input.lane ?? 'group',
    ...(input.stays !== undefined ? { stays: input.stays() } : {}),
  });
  return text === undefined ? undefined : { text, note: `rides:${ask.kind}` };
}

/**
 * T-274: the Lisbon or Barcelona answer to an addressed line, or undefined
 * (the line goes on to the T-253 path exactly as before). The line is read
 * with its accents folded ("sagrada família" is "sagrada familia"), so a
 * place typed either way is found in the gazetteer; nothing typed reaches a
 * URL (the link is built from the gazetteer's own name and coordinates).
 */
export function cityRideFor(
  text: string,
  memberNames: readonly string[],
  input: CityRideInput,
): CityRideTurn | undefined {
  if (cityRidesFor(input.trip) === undefined) return undefined;
  // accents only: line breaks and everything else stay as typed
  const unaccent = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '');
  const ask = rideAskFor(unaccent(text), memberNames.map(unaccent));
  return ask === undefined ? undefined : cityRideTurn(ask, input);
}
