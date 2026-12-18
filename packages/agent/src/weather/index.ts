/**
 * T-260 (D-0xx): weather Trav can rely on, cheaply.
 *
 * - `ask.ts`: is an addressed line a weather ask, and for which day.
 * - `source.ts`: the day's forecast per group, one fetch per trip-local day.
 * - `say.ts`: the reply, the morning clause and the ideas lines, from numbers.
 *
 * Off unless the runtime is given a `WeatherAdapter` (apps/server:
 * `TRAV_WEATHER`). With it off, no turn changes.
 */
import { retargetGateText } from '../followUp.js';
import { webSearchAskKind, type WebSearchAskKind } from '../websearch/index.js';
import { weatherAskOf, weatherRetargetOf, type WeatherAsk } from './ask.js';

export * from './ask.js';
export * from './say.js';
export * from './source.js';
export { withWeatherClause } from './morning.js';

export interface WeatherAskRead {
  readonly ask: WeatherAsk;
  /** The search gate's read of the line (T-238), or of the joined follow-up (T-239). */
  readonly gateKind: WebSearchAskKind | undefined;
  readonly followUp: boolean;
}

/**
 * The weather ask in an addressed group line, read through the search gate
 * as T-238 / T-251 left it:
 * - its own words: a weather ask the gate also offers search on (every deny
 *   rule applies), or a "do we need jackets" ask (the gate has no outside-
 *   world word for it; `weatherAskOf` applies its own deny rules);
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
  const own = weatherAskOf(text, opts.city);
  if (own !== undefined) {
    const gateKind = webSearchAskKind(text, opts.memberNames);
    if (gateKind === undefined && !own.gear) return undefined;
    return { ask: own, gateKind, followUp: false };
  }
  if (opts.previousAsk === undefined) return undefined;
  const joined = retargetGateText(text, opts.previousAsk, opts.memberNames);
  if (joined === undefined) return undefined;
  const ask = weatherRetargetOf(text, weatherAskOf(opts.previousAsk, opts.city));
  if (ask === undefined) return undefined;
  return { ask, gateKind: webSearchAskKind(joined, opts.memberNames), followUp: true };
}
