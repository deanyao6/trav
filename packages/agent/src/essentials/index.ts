/**
 * T-271 (D-0xx): local essentials on request. The emergency number, the
 * tipping custom and the plug type for the trip's country come from a
 * bundled, hand-written table (`data.ts`), each with its source and "as of"
 * month; "where's the nearest pharmacy / hospital" goes to the live web
 * search turn when this turn would offer one (it names its source and the
 * place path, `places/maps.ts`, adds the maps link), and otherwise gets an
 * honest line: the hotel front desk, and the emergency number.
 *
 * Narrow by construction: whole-line templates only (`ask.ts`), the search
 * gate's deny rules (`deniedForSearch`, T-238), and nothing for a trip whose
 * country has no entry: that trip gets exactly the turn it always had.
 *
 * Pure: the loop hook (`loop.ts`, marked T-271) decides when to ask, sends
 * the line through the ordinary send path (outbound screen, family mode,
 * voice lint) and returns.
 */
import type { Trip } from '@trav/core';
import { deniedForSearch } from '../websearch/index.js';
import { essentialsAskOf } from './ask.js';
import type { CountryEssentials } from './data.js';
import { ESSENTIALS, essentialsFor } from './data.js';
import { essentialsLine } from './say.js';

export type { EssentialsAsk, EssentialsTopic, NearestPlace } from './ask.js';
export { essentialsAskOf } from './ask.js';
export type { CountryEssentials } from './data.js';
export { ESSENTIALS, essentialsFor } from './data.js';
export { asOfText, essentialsLine } from './say.js';

export interface EssentialsContext {
  readonly trip: Pick<Trip, 'city' | 'countryCode'>;
  readonly memberNames: readonly string[];
  /**
   * This turn would offer live web search (switch on, live model, group lane,
   * under the day's cap). A nearest-place ask is then left to that turn.
   */
  readonly searchOffered: () => boolean;
}

export interface EssentialsReply {
  readonly text: string;
  /** `essentials:<topic>` (`essentials:nearest:<place>`). */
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
  const ask = essentialsAskOf(text, [ctx.trip.city, c.name, ...c.aliases], ctx.memberNames);
  if (ask === undefined) return undefined;
  if (deniedForSearch(text)) return undefined;
  if (ask.topic === 'nearest' && ctx.searchOffered()) return undefined;
  return {
    text: essentialsLine(ask, c),
    note:
      ask.topic === 'nearest'
        ? `essentials:nearest:${ask.place!.replace(' ', '_')}`
        : `essentials:${ask.topic}`,
  };
}
