/**
 * T-260 (D-071): weather Trav can rely on, cheaply.
 *
 * - `ask.ts`: is an addressed line a weather ask, and for which day.
 * - `source.ts`: the day's forecast per group, one fetch per trip-local day.
 * - `say.ts`: the reply, the morning clause and the ideas lines, from numbers.
 *
 * Off unless the runtime is given a `WeatherAdapter` (apps/server:
 * `TRAV_WEATHER`). With it off, no turn changes.
 */
import { addDays, localDate, parseIso, formatIso } from '@trav/core';
import type { IsoDate, IsoDateTime, Trip } from '@trav/core';
import { retargetGateText } from '../followUp.js';
import { deniedForSearch, webSearchAskKind, type WebSearchAskKind } from '../websearch/index.js';
import { weatherAskOf, weatherRetargetOf, type WeatherAsk } from './ask.js';

export * from './ask.js';
export * from './say.js';
export * from './source.js';
export { withWeatherClause } from './morning.js';
export * from './turns.js';

export interface WeatherAskRead {
  readonly ask: WeatherAsk;
  /** The search gate's read of the line (T-238), or of the joined follow-up (T-239). */
  readonly gateKind: WebSearchAskKind | undefined;
  readonly followUp: boolean;
}

/**
 * The weather ask in an addressed group line, read through the search gate
 * as T-238 / T-251 left it. Every line must pass the gate's deny rules and
 * write-intent checks (`deniedForSearch`), gear asks included:
 * - its own words: a weather template (`weatherAskOf`) the gate also offers
 *   search on, or a "do we need jackets" template (the gate has no
 *   outside-world word for it);
 * - a follow-up from the member Trav just answered ("what about saturday?"):
 *   only when the gate takes it as a re-aim (`retargetGateText`), the
 *   previous ask was a weather ask, and the line moves it to a day only.
 */
export function weatherAskFor(
  text: string,
  opts: {
    readonly city: string;
    readonly memberNames: readonly string[];
    readonly previousAsk?: string | undefined;
  },
): WeatherAskRead | undefined {
  if (deniedForSearch(text)) return undefined;
  const own = weatherAskOf(text, opts.city, opts.memberNames);
  if (own !== undefined) {
    const gateKind = webSearchAskKind(text, opts.memberNames);
    if (gateKind === undefined && !own.gear) return undefined;
    return { ask: own, gateKind, followUp: false };
  }
  if (opts.previousAsk === undefined) return undefined;
  const joined = retargetGateText(text, opts.previousAsk, opts.memberNames);
  if (joined === undefined || deniedForSearch(joined)) return undefined;
  const ask = weatherRetargetOf(text, weatherAskOf(opts.previousAsk, opts.city, opts.memberNames));
  if (ask === undefined) return undefined;
  return { ask, gateKind: webSearchAskKind(joined, opts.memberNames), followUp: true };
}

/** A trip day starts at 06:00 local (as `ledger` pot days and the recap's yesterday). */
export const TRIP_DAY_START_HOUR = 6;
/** Weather asks are answered from this many days before the trip starts. */
export const WEATHER_DAYS_BEFORE_TRIP = 2;

/** The trip day `now` falls in: before 06:00 local it is still yesterday. */
export function tripDayOf(now: IsoDateTime, timeZone: string): IsoDate {
  const ms = parseIso(now) - TRIP_DAY_START_HOUR * 3_600_000;
  return localDate(formatIso(ms, 0), timeZone);
}

/** Before 06:00 local (the small hours, still "yesterday"). */
export function inSmallHours(now: IsoDateTime, timeZone: string): boolean {
  return tripDayOf(now, timeZone) !== localDate(now, timeZone);
}

/**
 * r2 #4: asks are rule-answered only from two days before the start date
 * through the end date, trip-local. Outside it the reply would read as the
 * weather where they are now: the normal turn instead.
 */
export function weatherWindowOpen(
  trip: Pick<Trip, 'startDate' | 'endDate' | 'timeZone'>,
  now: IsoDateTime,
): boolean {
  const day = tripDayOf(now, trip.timeZone);
  return day >= addDays(trip.startDate, -WEATHER_DAYS_BEFORE_TRIP) && day <= trip.endDate;
}
