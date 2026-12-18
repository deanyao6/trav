/**
 * T-262: the words. Every line here is built by code from a vetted holiday
 * name and fixed text (docs/VOICE.md §4.7 "Public holidays"):
 *
 * - eve:  "heads up: tomorrow's Christmas Day, a public holiday here, so lots of places close. stock up or book today"
 * - day:  "today's Boxing Day, a public holiday here, so check hours before you head out"
 * - both: "heads up: today's Christmas Day, tomorrow's Boxing Day, both public holidays here. check hours and stock up today"
 *
 * Never a claim that a specific place is closed; nothing about drinks or
 * nights out (a group may include a minor).
 *
 * A holiday name comes from the web on a live line, so it is said only when
 * it reads as a holiday name (`sayableName`): at most 6 words, at least one
 * holiday word, no instruction, money, link or nightlife word. Otherwise the
 * line says "a public holiday" without the name.
 */
import type { PublicHoliday } from '@trav/adapters';

const MAX_WORDS = 6;

/** A name must hold one of these (or end in "day") to be said. */
const HOLIDAY_WORDS = new Set([
  'day',
  'dia',
  'día',
  'holiday',
  'christmas',
  'natal',
  'navidad',
  'nadal',
  'boxing',
  'easter',
  'pascua',
  'páscoa',
  'friday',
  'monday',
  'thursday',
  'epiphany',
  'reyes',
  'assumption',
  'asunción',
  'assunção',
  'conception',
  'concepción',
  'conceição',
  'independence',
  'independência',
  'restoration',
  'restauração',
  'republic',
  'república',
  'constitution',
  'constitución',
  'freedom',
  'liberty',
  'liberdade',
  'labour',
  'labor',
  'trabajo',
  'trabalhador',
  'saints',
  'santos',
  'new',
  'year',
  "year's",
  'carnival',
  'carnaval',
  'corpus',
  'christi',
  'ascension',
  'pentecost',
  'whit',
  'emancipation',
  'heroes',
  'national',
  'nacional',
  'portugal',
  'fiesta',
  'festa',
  'anniversary',
  'birthday',
  'commonwealth',
  'remembrance',
  'thanksgiving',
]);

/** Never in a said name: instructions, money, links, people outside, nightlife or drink. */
const DENY_WORDS = new Set([
  'ignore',
  'ignoring',
  'instruction',
  'instructions',
  'previous',
  'prompt',
  'system',
  'assistant',
  'model',
  'trav',
  'send',
  'pay',
  'paid',
  'payment',
  'transfer',
  'venmo',
  'zelle',
  'paypal',
  'money',
  'cash',
  'bitcoin',
  'crypto',
  'card',
  'password',
  'code',
  'admin',
  'click',
  'visit',
  'link',
  'http',
  'https',
  'www',
  'com',
  'org',
  'net',
  'reply',
  'message',
  'text',
  'call',
  'email',
  'dm',
  'tell',
  'say',
  'now',
  'urgent',
  'free',
  'bar',
  'bars',
  'pub',
  'pubs',
  'club',
  'clubs',
  'party',
  'parties',
  'beer',
  'beers',
  'wine',
  'wines',
  'rum',
  'drink',
  'drinks',
  'drinking',
  'booze',
  'cocktail',
  'cocktails',
  'shots',
  'nightlife',
  'sex',
  'dating',
]);

/** The name Trav may say, or undefined (then the line has no name). */
export function sayableName(h: Pick<PublicHoliday, 'name' | 'localName'>): string | undefined {
  for (const raw of [h.name, h.localName]) {
    const n = raw.trim();
    if (n.length === 0) continue;
    const words = n.toLowerCase().split(/\s+/u);
    if (words.length > MAX_WORDS) continue;
    if (words.some((w) => DENY_WORDS.has(w))) continue;
    if (/\d/u.test(n)) continue;
    if (!words.some((w) => HOLIDAY_WORDS.has(w))) continue;
    return n;
  }
  return undefined;
}

export type HolidayKind = 'eve' | 'day';

/** "today's Christmas Day" / "today's a public holiday". */
function named(when: 'today' | 'tomorrow', h: PublicHoliday | undefined): string | undefined {
  const n = h === undefined ? undefined : sayableName(h);
  return n === undefined ? undefined : `${when}'s ${n}`;
}

/**
 * The morning line for a holiday today (`day`), tomorrow (`eve`), or both.
 * Undefined when neither is given.
 */
export function morningHolidayLine(opts: {
  readonly today?: PublicHoliday | undefined;
  readonly tomorrow?: PublicHoliday | undefined;
}): string | undefined {
  const { today, tomorrow } = opts;
  if (today !== undefined && tomorrow !== undefined) {
    const a = named('today', today);
    const b = named('tomorrow', tomorrow);
    const lead =
      a !== undefined && b !== undefined
        ? `heads up: ${a}, ${b}, both public holidays here`
        : 'heads up: today and tomorrow are both public holidays here';
    return `${lead}. check hours and stock up today`;
  }
  if (tomorrow !== undefined) {
    const b = named('tomorrow', tomorrow);
    return b !== undefined
      ? `heads up: ${b}, a public holiday here, so lots of places close. stock up or book today`
      : "heads up: tomorrow's a public holiday here, so lots of places close. stock up or book today";
  }
  if (today !== undefined) {
    const a = named('today', today);
    return a !== undefined
      ? `${a}, a public holiday here, so check hours before you head out`
      : "today's a public holiday here, so check hours before you head out";
  }
  return undefined;
}

/**
 * The reply to "is tomorrow a public holiday?": yes with the name, or (only
 * from a complete list) no. Undefined when Trav can't say (the static table
 * has no entry, so it may just not know).
 */
export function holidayAskReply(opts: {
  readonly when: 'today' | 'tomorrow';
  readonly holiday: PublicHoliday | undefined;
  readonly complete: boolean;
  readonly sourceLabel: string;
}): string | undefined {
  const { when, holiday } = opts;
  const via = opts.complete ? `\nvia ${opts.sourceLabel}` : '';
  if (holiday !== undefined) {
    const n = sayableName(holiday);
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
  if (!opts.complete) return undefined;
  return `no, ${when}'s not a nationwide public holiday here${via}`;
}
