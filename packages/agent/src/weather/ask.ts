/**
 * T-260: is this addressed message a weather ask Trav can answer from the
 * forecast, and for which day? Rules only (never the model), deny first.
 *
 * A weather ask names a weather word in a question ("what's the weather
 * tomorrow", "is it going to rain?", "how cold is it tonight?"), or asks what
 * to bring or wear for it ("do we need jackets", "should we bring
 * umbrellas?"). It is never one of these, which go on to the turn they would
 * have had anyway:
 * - money or numbers (an amount, a time, a date), or a write verb (book, buy,
 *   log, split, add, cancel, move …),
 * - the past ("was it", "yesterday"),
 * - another place than the trip's city ("in sintra", "there", "where dad is"),
 * - a day the forecast can't name ("next month", "in two weeks"),
 * - whether something is safe, or a swim, snorkel, dive or boat trip: the
 *   marine forecast is "not suitable for coastal navigation", so Trav only
 *   ever says how the sea looks per the forecast when asked about the sea.
 * The loop still applies the search gate's card, Trav-question and reply-
 * window guards on top (`loop.ts`, T-260 hook), so this only says what the
 * words ask for.
 */

export type WeatherFocus = 'general' | 'rain' | 'temperature' | 'wind' | 'sun' | 'sunset' | 'sea';

/** A day relative to today: 0 today, 1 tomorrow, …; a weekend is two days. */
export type WeatherDaySpec =
  | { readonly kind: 'offset'; readonly days: number; readonly label: string }
  | { readonly kind: 'weekday'; readonly weekday: number; readonly label: string }
  | { readonly kind: 'weekend' };

export interface WeatherAsk {
  readonly day: WeatherDaySpec;
  readonly focus: WeatherFocus;
  /** "do we need jackets": asks what to bring, not for the forecast itself. */
  readonly gear: boolean;
}

const MAX_CHARS = 160;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_SHORT: Readonly<Record<string, number>> = {
  mon: 1,
  tue: 2,
  tues: 2,
  wed: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  fri: 5,
  sat: 6,
};

const DENY =
  /\d|[€$£¥]|\b(?:paid|pay|owe|owes|split|splitting|cost|costs|price|euros?|dollars?|bucks|book|booking|buy|order|log|add|cancel|move|moving|reschedule|change|delete|remove|undo|remind|send|was|were|yesterday|last night|earlier|there|where|month|months|year|years|weeks|week|fortnight)\b/u;

/** "tell henry it's going to rain" is a message for someone, not an ask ("tell me" is). */
const TELL_SOMEONE = /\b(?:tell|ask|warn|let)\s+(?!me\b|us\b)/u;

const QUESTION_OPENER =
  /^(?:what(?:'s|s| is| will| does)?|how(?:'s|s| is| will| does)?|is|will|does|do|should|are|any|gonna|going to|chance|need|can|could|would)\b/u;

/** Safety calls and water activities are never answered from the forecast. */
const NOT_A_SAFETY_CALL =
  /\b(?:safe|safely|dangerous|danger|risky|ok to|okay to|swim|swimming|snorkel|snorkell?ing|dive|diving|boat|boating|sail|sailing|kayak|kayaking|paddle|paddleboard|surfing|fishing|ferry|cruise)\b/u;
const SEA = /\b(?:sea|ocean|waves?|swell|surf|water)\b/u;
const SEA_STATE =
  /\b(?:calm|choppy|rough|flat|big|high|wavy|warm|cold|temperature|temp|like|looking)\b/u;
const SUNSET = /\b(?:sunset|sunrise|sundown|dark|daylight)\b/u;

const WEATHER_WORD = /\b(?:weather|forecast)\b/u;
const RAIN =
  /\b(?:rain|rains|raining|rainy|pour|pouring|storm|storms|stormy|showers?|drizzle|drizzly|thunder|thunderstorms?|snow|snowing|wet)\b/u;
const TEMP =
  /\b(?:hot|cold|warm|chilly|cool|freezing|temperature|temp|degrees|heat|humid|muggy)\b/u;
const WIND = /\b(?:windy|wind|breezy|gusty)\b/u;
const SUN = /\b(?:sunny|uv|sunscreen|sunblock|sunburn|sun cream)\b/u;
/**
 * Temperature and wind words count only in a weather shape: "is it / will it
 * be / gonna be <word>", "how <word>", "<word> out(side)", or a temperature
 * word ("the hot chocolate place, is it open?" is not about the weather).
 */
const TEMP_OR_WIND_SHAPE =
  /\b(?:is it|will it(?: be)?|it's|its|it is|it'll be|it will be|gonna be|going to be|supposed to be|be)\s+(?:(?:very|really|super|too|pretty|a bit|that|so)\s+)?(?:hot|cold|warm|chilly|cool|freezing|humid|muggy|windy|breezy|gusty)\b|\bhow\s+(?:hot|cold|warm|chilly|windy)\b|\b(?:hot|cold|warm|chilly|windy|freezing)\s+(?:out|outside)\b|\b(?:temperature|temp|degrees)\b/u;

const GEAR_VERB = /\b(?:need|bring|take|pack|wear|grab)\b/u;
const GEAR_RAIN = /\b(?:umbrellas?|rain ?jackets?|raincoats?|ponchos?)\b/u;
const GEAR_TEMP =
  /\b(?:jackets?|coats?|jumpers?|sweaters?|hoodies?|layers|scarf|scarves|shorts)\b/u;
const GEAR_SUN = /\b(?:sunscreen|sunblock|sun cream|hats?|sunglasses)\b/u;

/** Words after in/at/near that are still "here" (the trip city or a time of day). */
const HERE_WORDS = new Set([
  'the',
  'beach',
  'pool',
  'town',
  'city',
  'centre',
  'center',
  'morning',
  'afternoon',
  'evening',
  'night',
  'day',
  'weekend',
  'all',
]);

function normalize(text: string): string {
  return text
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The day this line names, if any (the last one named wins). */
export function weatherDayOf(line: string): WeatherDaySpec | undefined {
  const t = normalize(line);
  const found: { at: number; spec: WeatherDaySpec }[] = [];
  const add = (re: RegExp, spec: (m: RegExpExecArray) => WeatherDaySpec | undefined): void => {
    for (const m of t.matchAll(new RegExp(re.source, 'gu'))) {
      const s = spec(m as RegExpExecArray);
      if (s !== undefined) found.push({ at: m.index, spec: s });
    }
  };
  add(/\b(?:the )?day after (?:tomorrow|tmrw|tmr)\b/u, () => ({
    kind: 'offset',
    days: 2,
    label: 'the day after tomorrow',
  }));
  add(/\b(?:tomorrow|tmrw|tmr|tomoz)\b/u, (m) =>
    /day after $/u.test(t.slice(0, m.index))
      ? undefined
      : { kind: 'offset', days: 1, label: 'tomorrow' },
  );
  add(/\b(?:today|tonight|this (?:morning|afternoon|evening)|right now|now|later)\b/u, (m) => ({
    kind: 'offset',
    days: 0,
    label: m[0] === 'tonight' ? 'tonight' : 'today',
  }));
  add(/\b(?:this |the )?weekend\b/u, () => ({ kind: 'weekend' }));
  add(
    /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues?|wed|thu(?:rs?)?|fri|sat)\b/u,
    (m) => {
      const w = m[1]!;
      const idx = WEEKDAYS.indexOf(w);
      const weekday = idx >= 0 ? idx : WEEKDAY_SHORT[w];
      if (weekday === undefined) return undefined;
      return { kind: 'weekday', weekday, label: WEEKDAYS[weekday]! };
    },
  );
  found.sort((a, b) => a.at - b.at);
  return found.at(-1)?.spec;
}

function otherPlace(t: string, city: string): boolean {
  const cityWords = new Set(
    city
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length > 0),
  );
  for (const m of t.matchAll(/\b(?:in|at|near|around|over in|up in|down in)\s+([\p{L}'-]+)/gu)) {
    const w = m[1]!;
    if (HERE_WORDS.has(w) || cityWords.has(w)) continue;
    if (weatherDayOf(w) !== undefined) continue;
    return true;
  }
  return false;
}

function focusOf(t: string): WeatherFocus {
  if (RAIN.test(t) || GEAR_RAIN.test(t)) return 'rain';
  if (SUN.test(t) || GEAR_SUN.test(t)) return 'sun';
  if (WIND.test(t)) return 'wind';
  if (TEMP.test(t) || GEAR_TEMP.test(t)) return 'temperature';
  return 'general';
}

const TODAY: WeatherDaySpec = { kind: 'offset', days: 0, label: 'today' };

/**
 * The weather ask in one member line, or undefined. `city` is the trip's
 * city: "in Lisbon" is still here, "in Sintra" is not.
 */
export function weatherAskOf(text: string, city = ''): WeatherAsk | undefined {
  const t = normalize(text);
  if (t.length === 0 || t.length > MAX_CHARS || t.includes('\n')) return undefined;
  // One ask: a second sentence ("is it going to rain? move dinner inside") is the normal turn's.
  if (/[.!?;]\s*\S/u.test(t)) return undefined;
  if (DENY.test(t) || TELL_SOMEONE.test(t) || NOT_A_SAFETY_CALL.test(t) || otherPlace(t, city))
    return undefined;
  const question = t.endsWith('?') || QUESTION_OPENER.test(t);
  if (!question) return undefined;
  const day = weatherDayOf(t) ?? TODAY;
  if (SEA.test(t)) return SEA_STATE.test(t) ? { day, focus: 'sea', gear: false } : undefined;
  if (SUNSET.test(t) && /\b(?:when|what time|how late|is)\b/u.test(t))
    return { day, focus: 'sunset', gear: false };
  if (WEATHER_WORD.test(t)) return { day, focus: focusOf(t), gear: false };
  const gear = GEAR_VERB.test(t) && (GEAR_RAIN.test(t) || GEAR_TEMP.test(t) || GEAR_SUN.test(t));
  if (gear) return { day, focus: focusOf(t), gear: true };
  if (RAIN.test(t) || SUN.test(t) || TEMP_OR_WIND_SHAPE.test(t))
    return { day, focus: focusOf(t), gear: false };
  return undefined;
}

const RETARGET_OPENER =
  /^(?:(?:and|or|so)\s+)?(?:(?:what|how)\s+about|and\s+(?:for|on)?|or|same\s+(?:but\s+)?(?:for|on))\s*/u;

/**
 * T-239 follow-up: "what about saturday?" / "and tomorrow?" right after a
 * weather answer re-aims it to another day. Only a day: anything else in the
 * line ("what about belém?", "and for dinner?") is not a weather re-aim.
 */
export function weatherRetargetOf(
  text: string,
  previous: WeatherAsk | undefined,
): WeatherAsk | undefined {
  if (previous === undefined) return undefined;
  const t = normalize(text).replace(/[?!.\s]+$/u, '');
  const m = RETARGET_OPENER.exec(t);
  if (m === null || m[0].length === 0) return undefined;
  const rest = t.slice(m[0].length).trim();
  const day = weatherDayOf(rest);
  if (day === undefined) return undefined;
  const leftover = rest
    .replace(
      /\b(?:the |this )?(?:day after (?:tomorrow|tmrw|tmr)|tomorrow|tmrw|tmr|tomoz|today|tonight|weekend|sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues?|wed|thu(?:rs?)?|fri|sat|morning|afternoon|evening|night|next|on)\b/gu,
      '',
    )
    .trim();
  return leftover.length === 0 ? { ...previous, day } : undefined;
}
