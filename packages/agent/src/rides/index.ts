/**
 * T-253 (D-0xx): rides where there is no Uber or Lyft.
 *
 * - `fares.ts`: the dated fare table (Providenciales, Turks and Caicos), estimates only.
 * - `ask.ts`: is an addressed line a ride ask, and for which leg and party.
 * - `say.ts`: the arithmetic and the lines (VOICE §4.15).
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
import { countRiders, noTableReply, rideReply, type RiderCount } from './say.js';

export * from './ask.js';
export * from './fares.js';
export * from './say.js';
export { ridesPromptRules } from './prompt.js';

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
}

export interface RideTurnText {
  readonly text: string;
  readonly note: string;
}

/**
 * Trav's line for a ride ask, or undefined (the turn goes on as before): a
 * trip with no fare table answers only a fare ask, with no figure.
 */
export function rideTurnText(ask: RideAsk, input: RideTurnInput): RideTurnText | undefined {
  const table = fareTableFor(input.trip);
  if (table === undefined)
    return ask.kind === 'fare'
      ? { text: noTableReply(input.trip.city), note: 'rides:no_table' }
      : undefined;
  const riders: RiderCount =
    ask.party?.kind === 'count'
      ? { paying: ask.party.riders, free: 0, kids: false, stated: true }
      : countRiders(input.going, localDate(input.now, input.trip.timeZone), table);
  return { text: rideReply(ask, riders, table), note: `rides:${ask.kind}` };
}
