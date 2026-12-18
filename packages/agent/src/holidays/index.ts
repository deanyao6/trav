/**
 * T-262 (D-0xx): public-holiday heads-up.
 *
 * - `source.ts`: a country's holidays per year, one fetch per country per year,
 *   the static table when a fetch fails (mode permitting).
 * - `say.ts`: the morning line and the ask reply, from vetted names.
 * - `morning.ts`: the line for the morning message, once per holiday per kind.
 * - `ask.ts`: "is tomorrow a public holiday?" by rule.
 *
 * Off unless the runtime is given `holidays` (apps/server: `TRAV_HOLIDAYS`).
 * With it off, no message changes.
 */
import type { HolidaysAdapter } from '@trav/adapters';

export * from './ask.js';
export * from './morning.js';
export * from './say.js';
export * from './source.js';
export * from './turns.js';

/** What the runtime is given to turn holidays on. */
export interface HolidaysConfig {
  readonly adapter: HolidaysAdapter;
  /** Answer from the bundled static table while a fetch has failed (`live` mode). */
  readonly fallback: boolean;
}
