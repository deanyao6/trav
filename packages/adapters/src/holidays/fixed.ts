/**
 * T-282: holiday names that only ever fall on one calendar date, everywhere
 * they are public holidays. A provider row that gives one of these names on
 * another date is wrong data (a shifted list, an off-by-one date, a hostile
 * `TRAV_HOLIDAYS_URL`) or an observed / substitute day Trav does not model
 * (docs/QUESTIONS.md): either way the row is not believed as that holiday.
 *
 * Only names whose date never moves are here. "Labour Day", "Republic Day",
 * "Constitution Day", "Freedom Day" and the like fall on different dates in
 * different countries (or on a Monday), so they are not.
 */
import type { PublicHoliday } from '../interfaces/holidays.js';

/** Name key (lowercase, no apostrophes, single spaces) → `MM-DD`. */
const FIXED: ReadonlyMap<string, string> = new Map([
  ['new years day', '01-01'],
  ['christmas eve', '12-24'],
  ['christmas day', '12-25'],
  ['christmas', '12-25'],
  ['boxing day', '12-26'],
  ['st stephens day', '12-26'],
  ['saint stephens day', '12-26'],
  ['new years eve', '12-31'],
]);

function keyOf(name: string): string {
  return name.toLowerCase().replace(/['’]/gu, '').replace(/\s+/gu, ' ').trim();
}

/** The one `MM-DD` a holiday name falls on, or undefined (the name isn't a fixed-date one). */
export function fixedDateOf(name: string): string | undefined {
  return FIXED.get(keyOf(name));
}

/**
 * True when the row names a fixed-date holiday (by `name` or `localName`) on
 * any other date. Such a row is never taken as that holiday.
 */
export function fixedNameOffDate(h: Pick<PublicHoliday, 'date' | 'name' | 'localName'>): boolean {
  const md = h.date.slice(5);
  return [h.name, h.localName].some((n) => {
    const fixed = fixedDateOf(n);
    return fixed !== undefined && fixed !== md;
  });
}
