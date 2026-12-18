/**
 * T-282: holiday names that only ever fall on one calendar date, everywhere
 * they are public holidays. A provider row that gives one of these names on
 * another date is wrong data (a shifted list, an off-by-one date, a hostile
 * `TRAV_HOLIDAYS_URL`) or an observed / substitute day Trav does not model
 * (docs/QUESTIONS.md): either way the row is not believed as that holiday.
 *
 * Its observed day (the weekday after, when it falls on a weekend) is
 * accepted too (`acceptedOn`, T-282 r2), but only for a country that moves
 * these holidays that way (`OBSERVES_NEXT_WEEKDAY`, T-289); anywhere else an
 * observed row is not believed as nationwide. Only names whose date never moves are here. "Labour Day", "Republic Day",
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

const DAY_MS = 86_400_000;

function weekday(ms: number): number {
  return new Date(ms).getUTCDay();
}

/** The first weekday strictly after `ms` (UTC midnight). */
function nextWeekday(ms: number): number {
  let t = ms + DAY_MS;
  while (weekday(t) === 0 || weekday(t) === 6) t += DAY_MS;
  return t;
}

/**
 * T-282 r2: the observed day of a fixed-date holiday whose own date (`MM-DD`
 * in `year`) falls on a weekend: the first weekday after it, except where
 * Christmas Day and Boxing Day (St Stephen's Day) stack, as GB and TC
 * observe them: Christmas on a Sunday is observed Tue 27 (Mon 26 is Boxing
 * Day itself); Boxing Day on a Sunday after a Saturday Christmas is observed
 * Tue 28 (Mon 27 is Christmas observed). Undefined on a weekday.
 */
export function observedDay(fixed: string, year: number): string | undefined {
  const own = Date.parse(`${String(year)}-${fixed}T00:00:00Z`);
  if (!Number.isFinite(own)) return undefined;
  const w = weekday(own);
  if (w !== 0 && w !== 6) return undefined;
  let t = nextWeekday(own);
  if (fixed === '12-25' && w === 0) t = nextWeekday(t);
  if (fixed === '12-26' && w === 0) t = nextWeekday(t);
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * T-289: countries that observe a fixed-date holiday falling on a weekend on
 * the following weekday(s), as `observedDay` computes it (UK-style substitute
 * days). Kept short on purpose: a country left out only loses the observed
 * line (the row reads as regional: nothing said, and never a "no"). Left out
 * because their rule differs: the US (Saturday → the Friday before), Canada
 * and Australia (by province or state), and countries that don't move these
 * days at all (Portugal; Spain moves only regionally).
 */
export const OBSERVES_NEXT_WEEKDAY: ReadonlySet<string> = new Set([
  'GB', // England, Wales, Scotland, Northern Ireland: substitute days
  'IE', // Ireland
  'NZ', // New Zealand ("Mondayisation")
  'TC', // Turks and Caicos
  'BS', // The Bahamas
  'BM', // Bermuda
  'KY', // Cayman Islands
  'VG', // British Virgin Islands
  'JM', // Jamaica
  'GI', // Gibraltar
  'IM', // Isle of Man
  'JE', // Jersey
  'GG', // Guernsey
]);

/**
 * T-282 r2: may a holiday whose own date is `MM-DD` be listed on `date` in
 * `countryCode`? On its own date anywhere; on its observed day after a
 * weekend (`observedDay`) only in a country that moves it so (T-289).
 * Never a day before it, never another calendar's date (Jan 7).
 */
export function acceptedOn(fixed: string, date: string, countryCode: string): boolean {
  if (date.slice(5) === fixed) return true;
  if (!OBSERVES_NEXT_WEEKDAY.has(countryCode.trim().toUpperCase())) return false;
  return observedDay(fixed, Number(date.slice(0, 4))) === date;
}

/**
 * T-289: true when `date` is not the own date of the fixed-date holiday
 * `name` (so a line naming it there says "(observed)"). False for a name
 * whose date moves, or on the holiday's own date.
 */
export function isObservedDate(name: string, date: string): boolean {
  const fixed = fixedDateOf(name);
  return fixed !== undefined && date.slice(5) !== fixed;
}

/**
 * True when the row names a fixed-date holiday (by `name` or `localName`) on
 * a date it can't fall on in `countryCode` (its own date, or its observed
 * weekday after a weekend where the country moves it: `acceptedOn`). Such a row is never taken as that holiday.
 */
export function fixedNameOffDate(
  h: Pick<PublicHoliday, 'date' | 'name' | 'localName'>,
  countryCode: string,
): boolean {
  return [h.name, h.localName].some((n) => {
    const fixed = fixedDateOf(n);
    return fixed !== undefined && !acceptedOn(fixed, h.date, countryCode);
  });
}
