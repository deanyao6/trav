/**
 * T-260: is this addressed message a weather ask Trav can answer from the
 * forecast, and for which day? Rules only (never the model).
 *
 * r2: narrow by construction. The whole line (after the address, before a
 * closing "?") must be one of a few weather templates, optionally followed
 * by a day ("tomorrow", "on saturday", "this weekend") and "in <the trip's
 * city>" / "here" / "outside" in either order. Anything else at all (a comma
 * clause, "henry's out tonight", "if it rains", "or is it going to rain", an
 * event, a flight, a person, a pool, "enough", "too windy for …", another
 * place, "next saturday", "saturday or sunday") is not a weather ask, and the
 * member gets the turn they would have had with weather off. A missed
 * weather ask costs nothing; a wrongly taken one drops what they asked for.
 *
 * Sea state is a hint ("not suitable for coastal navigation"): the sea
 * templates ask only how the sea looks, never whether to go in, and a line
 * naming anyone or any activity never matches.
 */

export type WeatherFocus = 'general' | 'rain' | 'temperature' | 'wind' | 'sun' | 'sunset' | 'sea';

/** A day relative to the trip day: 0 today, 1 tomorrow, …; a weekend is two days. */
export type WeatherDaySpec =
  | {
      readonly kind: 'offset';
      readonly days: number;
      readonly label: string;
      /** "tonight", "tomorrow night": the evening, not the daytime high. */
      readonly night?: boolean;
    }
  | { readonly kind: 'weekday'; readonly weekday: number; readonly label: string }
  | { readonly kind: 'weekend' };

export interface WeatherAsk {
  readonly day: WeatherDaySpec;
  readonly focus: WeatherFocus;
  /** "do we need jackets": asks what to bring, not for the forecast itself. */
  readonly gear: boolean;
}

const MAX_CHARS = 120;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const WEEKDAY = '(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
const PART = '(?:morning|afternoon|evening|night)';
/** One day phrase (no "next …", no two days joined by "or"). */
const DAY =
  `(?:(?:for|on)\\s+)?(?:today|tonight|tomorrow(?:\\s+${PART})?|tmrw|tmr|` +
  `this\\s+(?:morning|afternoon|evening|weekend)|(?:the|this)\\s+weekend|over\\s+the\\s+weekend|` +
  `later(?:\\s+today)?|right\\s+now|now|(?:the\\s+)?day\\s+after\\s+tomorrow|` +
  `(?:the\\s+)?${WEEKDAY}(?:\\s+${PART})?)`;

const AUX_BE =
  '(?:is\\s+it|will\\s+it\\s+be|is\\s+it\\s+going\\s+to\\s+be|is\\s+it\\s+gonna\\s+be|it\\s+gonna\\s+be|gonna\\s+be|going\\s+to\\s+be)';
const INTENS = '(?:(?:very|really|super|pretty|that|so)\\s+)?';
const WHATS = "(?:what's|whats|what\\s+is|how's|hows|how\\s+is)";

const GEAR_RAIN = '(?:umbrellas?|raincoats?|rain\\s+jackets?|ponchos?)';
const GEAR_TEMP = '(?:jackets?|coats?|jumpers?|sweaters?|hoodies?|layers|a\\s+layer|shorts)';
const GEAR_SUN = '(?:sunscreen|sunblock|sun\\s+cream)';

interface Template {
  readonly re: string;
  readonly focus: WeatherFocus | 'gear';
}

/** Each is the whole line before the day / place suffix. */
const TEMPLATES: readonly Template[] = [
  {
    re: `${WHATS}\\s+the\\s+(?:weather|forecast)(?:\\s+(?:like|looking(?:\\s+like)?|going\\s+to\\s+be(?:\\s+like)?|gonna\\s+be(?:\\s+like)?))?`,
    focus: 'general',
  },
  { re: '(?:the\\s+)?(?:weather|forecast)', focus: 'general' },
  {
    re: `${WHATS}\\s+the\\s+(?:temperature|temp)(?:\\s+(?:like|looking))?`,
    focus: 'temperature',
  },
  {
    re: "(?:is\\s+it|will\\s+it|is\\s+it\\s+going\\s+to|is\\s+it\\s+gonna|it\\s+gonna|gonna|going\\s+to|does\\s+it\\s+look\\s+like\\s+it(?:'ll|\\s+will))\\s+(?:rain|be\\s+raining|be\\s+rainy|be\\s+wet|pour)",
    focus: 'rain',
  },
  { re: 'is\\s+it\\s+(?:raining|pouring)', focus: 'rain' },
  {
    re: '(?:any|is\\s+there\\s+any|will\\s+there\\s+be\\s+any|any\\s+chance\\s+of|chance\\s+of)\\s+rain',
    focus: 'rain',
  },
  {
    re: `${AUX_BE}\\s+${INTENS}(?:hot|cold|warm|chilly|cool|freezing)(?:\\s+(?:out|outside))?`,
    focus: 'temperature',
  },
  {
    re: '(?:how\\s+(?:hot|cold|warm|chilly)\\s+(?:is\\s+it|will\\s+it\\s+be|is\\s+it\\s+going\\s+to\\s+be))(?:\\s+(?:out|outside))?',
    focus: 'temperature',
  },
  { re: `${AUX_BE}\\s+${INTENS}(?:windy|breezy)`, focus: 'wind' },
  { re: 'how\\s+windy\\s+(?:is\\s+it|will\\s+it\\s+be)', focus: 'wind' },
  { re: `${AUX_BE}\\s+sunny`, focus: 'sun' },
  { re: `${WHATS}\\s+the\\s+uv(?:\\s+(?:index|like|looking))?`, focus: 'sun' },
  { re: 'how\\s+(?:strong|high|bad)\\s+is\\s+the\\s+(?:uv|sun)', focus: 'sun' },
  {
    re: "(?:when's|whens|when\\s+is|what\\s+time(?:'s|\\s+is)?)\\s+(?:the\\s+)?(?:sunset|sunrise)",
    focus: 'sunset',
  },
  {
    re: `(?:do|will|should)\\s+(?:we|i)\\s+need(?:\\s+to\\s+(?:bring|pack|take|wear))?\\s+(?:a\\s+|an\\s+|our\\s+)?(?:${GEAR_RAIN}|${GEAR_TEMP}|${GEAR_SUN})`,
    focus: 'gear',
  },
  {
    re: `(?:should|do)\\s+(?:we|i)\\s+(?:bring|pack|take|wear)\\s+(?:a\\s+|an\\s+|our\\s+)?(?:${GEAR_RAIN}|${GEAR_TEMP}|${GEAR_SUN})`,
    focus: 'gear',
  },
  {
    re: '(?:is|will)\\s+the\\s+(?:sea|ocean)\\s+(?:be\\s+)?(?:calm|choppy|rough|flat|wavy)',
    focus: 'sea',
  },
  {
    re: `${WHATS}\\s+the\\s+(?:sea|ocean|waves|swell)(?:\\s+(?:like|looking(?:\\s+like)?))?`,
    focus: 'sea',
  },
  { re: `${WHATS}\\s+the\\s+(?:sea|ocean)\\s+(?:temperature|temp)`, focus: 'sea' },
  { re: 'how\\s+(?:warm|cold)\\s+is\\s+the\\s+(?:sea|ocean)', focus: 'sea' },
  { re: 'how\\s+big\\s+are\\s+the\\s+waves', focus: 'sea' },
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function wherePart(city: string): string {
  const c = city.trim().toLowerCase();
  const inCity = c.length > 0 ? `in\\s+${escapeRe(c).replace(/\s+/gu, '\\s+')}|` : '';
  return `(?:${inCity}here|out|outside)`;
}

/** The day / place suffix: either, both (in either order), or neither. */
function suffix(city: string): string {
  const w = wherePart(city);
  return `(?:\\s+(?:(?<day1>${DAY})(?:\\s+${w})?|${w}(?:\\s+(?<day2>${DAY}))?))?`;
}

export function normalizeAsk(text: string): string {
  return text
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

const GEAR_FOCUS: readonly [RegExp, WeatherFocus][] = [
  [new RegExp(GEAR_RAIN, 'u'), 'rain'],
  [new RegExp(GEAR_SUN, 'u'), 'sun'],
  [new RegExp(GEAR_TEMP, 'u'), 'temperature'],
];

/** The day a matched day phrase names. */
export function daySpecOf(phrase: string): WeatherDaySpec | undefined {
  const p = phrase
    .replace(/^(?:for|on)\s+/u, '')
    .replace(/^the\s+/u, '')
    .trim();
  if (/^(?:today|later(?: today)?|right now|now|this (?:morning|afternoon|evening))$/u.test(p))
    return { kind: 'offset', days: 0, label: 'today' };
  if (p === 'tonight') return { kind: 'offset', days: 0, label: 'tonight', night: true };
  if (/^day after tomorrow$/u.test(p))
    return { kind: 'offset', days: 2, label: 'the day after tomorrow' };
  const tmr = /^(?:tomorrow|tmrw|tmr)(?: (morning|afternoon|evening|night))?$/u.exec(p);
  if (tmr !== null)
    return tmr[1] === 'night' || tmr[1] === 'evening'
      ? { kind: 'offset', days: 1, label: 'tomorrow night', night: true }
      : { kind: 'offset', days: 1, label: 'tomorrow' };
  if (/^(?:(?:this|over the) )?weekend$/u.test(p)) return { kind: 'weekend' };
  const wd = new RegExp(`^(${WEEKDAY})(?: ${PART})?$`, 'u').exec(p);
  if (wd !== null) {
    const weekday = WEEKDAYS.indexOf(wd[1]!);
    return { kind: 'weekday', weekday, label: WEEKDAYS[weekday]! };
  }
  return undefined;
}

const TODAY: WeatherDaySpec = { kind: 'offset', days: 0, label: 'today' };

/**
 * The weather ask in one member line, or undefined. `city` is the trip's
 * city ("in Lisbon" is still here). `memberNames`: a line naming anyone in
 * the group is never a weather ask.
 */
export function weatherAskOf(
  text: string,
  city = '',
  memberNames: readonly string[] = [],
): WeatherAsk | undefined {
  const t = normalizeAsk(text);
  if (t.length === 0 || t.length > MAX_CHARS || t.includes('\n')) return undefined;
  const body = t.replace(/\s*\?+$/u, '').trim();
  if (/[^\p{L}\s']/u.test(body)) return undefined; // a comma, a digit, an amount, an emoji …
  const words = new Set(body.split(/\s+/u));
  for (const n of memberNames)
    for (const w of n.toLowerCase().split(/[^\p{L}']+/u))
      if (w.length > 1 && words.has(w)) return undefined;
  const sfx = suffix(city);
  for (const tpl of TEMPLATES) {
    const m = new RegExp(`^(?:${tpl.re})${sfx}$`, 'u').exec(body);
    if (m === null) continue;
    const phrase = m.groups?.['day1'] ?? m.groups?.['day2'];
    const day = phrase === undefined ? TODAY : daySpecOf(phrase);
    if (day === undefined) return undefined;
    if (tpl.focus === 'gear') {
      const focus = GEAR_FOCUS.find(([re]) => re.test(body))?.[1] ?? 'temperature';
      return { day, focus, gear: true };
    }
    return { day, focus: tpl.focus, gear: false };
  }
  return undefined;
}

const RETARGET_OPENER =
  /^(?:(?:and|or|so)\s+)?(?:(?:what|how)\s+about|and\s+(?:for|on)?|same\s+(?:but\s+)?(?:for|on))\s*/u;

/**
 * T-239 follow-up: "what about saturday?" / "and tomorrow?" right after a
 * weather answer re-aims it to another day. Only a day phrase: anything else
 * in the line ("what about belém?", "and next saturday?") is not a weather re-aim.
 */
export function weatherRetargetOf(
  text: string,
  previous: WeatherAsk | undefined,
): WeatherAsk | undefined {
  if (previous === undefined) return undefined;
  const t = normalizeAsk(text).replace(/[?!.\s]+$/u, '');
  const m = RETARGET_OPENER.exec(t);
  if (m === null || m[0].length === 0) return undefined;
  const rest = t.slice(m[0].length).trim();
  if (!new RegExp(`^${DAY}$`, 'u').test(rest)) return undefined;
  const day = daySpecOf(rest);
  return day === undefined ? undefined : { ...previous, day };
}
