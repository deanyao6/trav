/**
 * T-262: the words. Every line here is built by code from fixed text and,
 * at most, one holiday name Trav already knows (docs/VOICE.md §4.7 "Public
 * holidays"):
 *
 * - eve:  "heads up: tomorrow's Christmas Day, a public holiday here, so lots of places close. stock up or book today"
 * - day:  "today's Boxing Day, a public holiday here, so check hours before you head out"
 * - both: "heads up: today's Christmas Day, tomorrow's Boxing Day, both public holidays here. check hours and stock up today"
 *
 * Never a claim that a specific place is closed; nothing about drinks or
 * nights out (a group may include a minor).
 *
 * r2 #3: no provider text is ever said. A name is said only when it equals
 * (ignoring case, apostrophes and spacing) the bundled table's name for that
 * date in that country, or one of `KNOWN_HOLIDAY_NAMES`; what is said is
 * Trav's own copy of the name. Anything else: "a public holiday", no name.
 * T-282: a fixed-date name is never said for another date (its observed
 * weekday after a weekend aside, only in a country that moves it: T-289).
 * T-289: on that observed day the line says "the Boxing Day holiday
 * (observed)", never "Boxing Day" for a date that isn't Boxing Day.
 */
import { acceptedOn, fixedDateOf, isObservedDate, staticHolidaysFor } from '@trav/adapters';
import type { PublicHoliday } from '@trav/adapters';

/** r2 #3: well-known public holiday names (English), said as written here. */
export const KNOWN_HOLIDAY_NAMES: readonly string[] = [
  "New Year's Day",
  'Epiphany',
  'Commonwealth Day',
  'Carnival',
  'Good Friday',
  'Easter Sunday',
  'Easter Monday',
  'Freedom Day',
  'Labour Day',
  'Labor Day',
  'Ascension Day',
  'Whit Monday',
  'Corpus Christi',
  "King's Birthday",
  'Portugal Day',
  'National Heroes Day',
  'Emancipation Day',
  'National Youth Day',
  'Assumption Day',
  'National Heritage Day',
  'Republic Day',
  'National Day of Spain',
  'National Day of Thanksgiving',
  "All Saints' Day",
  'Restoration of Independence',
  'Constitution Day',
  'Immaculate Conception',
  'Christmas Day',
  'Boxing Day',
  "St Stephen's Day",
];

function keyOf(name: string): string {
  return name.toLowerCase().replace(/['’]/gu, '').replace(/\s+/gu, ' ').trim();
}

const KNOWN = new Map(KNOWN_HOLIDAY_NAMES.map((n) => [keyOf(n), n]));

/**
 * The name Trav may say for `h` in `countryCode`, as Trav writes it, or
 * undefined (then the line has no name).
 */
export function sayableName(
  h: Pick<PublicHoliday, 'date' | 'name' | 'localName'>,
  countryCode: string,
): string | undefined {
  const table = (staticHolidaysFor(countryCode, Number(h.date.slice(0, 4))) ?? []).filter(
    (t) => t.date === h.date,
  );
  for (const raw of [h.name, h.localName]) {
    const k = keyOf(raw);
    if (k.length === 0) continue;
    // T-282: a fixed-date name (Christmas Day, New Year's Day…) only on its own
    // date, or its observed weekday after a weekend (r2)
    const fixed = fixedDateOf(raw);
    if (fixed !== undefined && !acceptedOn(fixed, h.date, countryCode)) continue;
    const own = table.find((t) => keyOf(t.name) === k || keyOf(t.localName) === k);
    if (own !== undefined) return own.name;
    const known = KNOWN.get(k);
    if (known !== undefined) return known;
  }
  return undefined;
}

export type HolidayKind = 'eve' | 'day';

/**
 * T-289: the name as said for `h`'s date: "Boxing Day" on Dec 26, "the
 * Boxing Day holiday (observed)" on the weekday it is observed on.
 */
function nameOnDate(h: PublicHoliday, countryCode: string): string | undefined {
  const n = sayableName(h, countryCode);
  if (n === undefined) return undefined;
  return isObservedDate(n, h.date) ? `the ${n} holiday (observed)` : n;
}

/** "today's Christmas Day" / "today's a public holiday". */
function named(
  when: 'today' | 'tomorrow',
  h: PublicHoliday | undefined,
  countryCode: string,
): string | undefined {
  const n = h === undefined ? undefined : nameOnDate(h, countryCode);
  return n === undefined ? undefined : `${when}'s ${n}`;
}

/**
 * The morning line for a holiday today (`day`), tomorrow (`eve`), or both.
 * Undefined when neither is given.
 */
export function morningHolidayLine(opts: {
  readonly today?: PublicHoliday | undefined;
  readonly tomorrow?: PublicHoliday | undefined;
  readonly countryCode: string;
}): string | undefined {
  const { today, tomorrow, countryCode: cc } = opts;
  if (today !== undefined && tomorrow !== undefined) {
    const a = named('today', today, cc);
    const b = named('tomorrow', tomorrow, cc);
    const lead =
      a !== undefined && b !== undefined
        ? `heads up: ${a}, ${b}, both public holidays here`
        : 'heads up: today and tomorrow are both public holidays here';
    return `${lead}. check hours and stock up today`;
  }
  if (tomorrow !== undefined) {
    const b = named('tomorrow', tomorrow, cc);
    return b !== undefined
      ? `heads up: ${b}, a public holiday here, so lots of places close. stock up or book today`
      : "heads up: tomorrow's a public holiday here, so lots of places close. stock up or book today";
  }
  if (today !== undefined) {
    const a = named('today', today, cc);
    return a !== undefined
      ? `${a}, a public holiday here, so check hours before you head out`
      : "today's a public holiday here, so check hours before you head out";
  }
  return undefined;
}

/**
 * The reply to "is tomorrow a public holiday?": yes with the name, or (only
 * from a complete list, and only when it lists nothing regional or observed
 * that day, r2 #5) no. Undefined when Trav can't say (the static table has no
 * entry, so it may just not know).
 */
export function holidayAskReply(opts: {
  readonly when: 'today' | 'tomorrow';
  readonly holiday: PublicHoliday | undefined;
  readonly complete: boolean;
  readonly sourceLabel: string;
  readonly countryCode: string;
  /** r2 #5: the list has a non-nationwide row on that date. */
  readonly regional?: boolean;
}): string | undefined {
  const { when, holiday } = opts;
  const via = opts.complete ? `\nvia ${opts.sourceLabel}` : '';
  if (holiday !== undefined) {
    const n = nameOnDate(holiday, opts.countryCode);
    const head =
      n !== undefined
        ? `yes, ${when}'s ${n}, a public holiday here`
        : `yes, ${when}'s a public holiday here`;
    const tail =
      when === 'tomorrow'
        ? 'lots of places close, so stock up or book today'
        : 'lots of places close, so check hours before you head out';
    return `${head}. ${tail}${via}`;
  }
  if (!opts.complete || opts.regional === true) return undefined;
  return `no, ${when}'s not a nationwide public holiday here${via}`;
}
