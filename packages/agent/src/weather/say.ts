/**
 * T-260: the words, built by code from the forecast's numbers only. No text
 * from the provider is ever in them (the adapter keeps numbers, dates and
 * "HH:MM" only), so nothing a weather service sends can reach the group or a
 * prompt as words. VOICE §1: lowercase, short, specific, no emoji here.
 *
 * Sea state is a hint: Open-Meteo says its marine data is "not suitable for
 * coastal navigation". Trav says the sea looks calm or choppy per the
 * forecast and never whether it is safe to swim, snorkel or take a boat out.
 */
import { addDays, safety } from '@trav/core';
import type { IsoDate } from '@trav/core';
import type { DayWeather } from '@trav/adapters';
import type { WeatherAsk, WeatherDaySpec } from './ask.js';

/** Where Fahrenheit (and mph, feet) is what people read. */
const FAHRENHEIT = new Set([
  'US',
  'TC',
  'BS',
  'KY',
  'PR',
  'VI',
  'GU',
  'LR',
  'PW',
  'FM',
  'MH',
  'BZ',
  'AS',
  'MP',
]);

/** Beach and island destinations: the morning clause adds UV or wind, and the sea is read. */
const BEACH_COUNTRIES = new Set([
  'TC',
  'BS',
  'MV',
  'KY',
  'AW',
  'BB',
  'JM',
  'VI',
  'PR',
  'MU',
  'SC',
  'FJ',
  'PF',
  'BQ',
  'CW',
  'LC',
  'AG',
  'KN',
  'DM',
  'VC',
  'GD',
  'TT',
  'BM',
  'VG',
  'AI',
  'MF',
  'BL',
  'MQ',
  'GP',
  'CV',
]);
const BEACH_CITY =
  /\b(?:beach|island|isla|islands|cay|caicos|keys?|playa|costa|coast|bay|ibiza|mallorca|majorca|mykonos|santorini|crete|maui|honolulu|oahu|bali|phuket|cancun|cancún|tulum|cabo|miami|algarve|lagos|amalfi|positano|nice|cannes|dubrovnik|hvar|zanzibar|goa|boracay|seychelles|maldives|bermuda|aruba|barbados|providenciales)\b/iu;

export function isBeachTrip(city: string, countryCode: string): boolean {
  return BEACH_COUNTRIES.has(countryCode.toUpperCase()) || BEACH_CITY.test(city);
}

export interface WeatherSayContext {
  readonly city: string;
  readonly countryCode: string;
  /** Who to credit ("Open-Meteo", "a made-up demo forecast"). */
  readonly sourceLabel: string;
}

const imperial = (countryCode: string): boolean => FAHRENHEIT.has(countryCode.toUpperCase());

export function sayTemp(c: number, countryCode: string): string {
  return imperial(countryCode)
    ? `${String(Math.round((c * 9) / 5 + 32))}°F`
    : `${String(Math.round(c))}°C`;
}

function sayWind(kmh: number, countryCode: string): string {
  return imperial(countryCode)
    ? `${String(Math.round(kmh / 1.609))} mph`
    : `${String(Math.round(kmh))} km/h`;
}

function sayWave(m: number, countryCode: string): string {
  if (imperial(countryCode)) return `${String(Math.max(1, Math.round(m * 3.281)))} ft`;
  return `${m < 1 ? m.toFixed(1) : String(Math.round(m * 10) / 10)} m`;
}

/** "19:24" → "7:24pm". */
export function sayClock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const suffix = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12)}:${String(m).padStart(2, '0')}${suffix}`;
}

function weekdayOf(date: IsoDate): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

const SHORT = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LONG = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** The dates an ask names, from `today` (a weekday is its next one, today included). */
export function datesFor(day: WeatherDaySpec, today: IsoDate): { date: IsoDate; label: string }[] {
  const labelOf = (date: IsoDate, fallback: string): string =>
    fallback === 'tonight' || fallback === 'tomorrow night'
      ? fallback
      : date === today
        ? fallback === 'tonight'
          ? 'tonight'
          : 'today'
        : date === addDays(today, 1)
          ? 'tomorrow'
          : fallback;
  if (day.kind === 'offset') {
    const date = addDays(today, day.days);
    return [{ date, label: labelOf(date, day.label) }];
  }
  const w = weekdayOf(today);
  if (day.kind === 'weekday') {
    const date = addDays(today, (day.weekday - w + 7) % 7);
    return [{ date, label: labelOf(date, LONG[day.weekday]!) }];
  }
  // the weekend: this one, or the rest of it when it has started
  if (w === 0) return [{ date: today, label: 'today' }];
  const sat = addDays(today, (6 - w + 7) % 7);
  return [
    { date: sat, label: SHORT[6]! },
    { date: addDays(sat, 1), label: SHORT[0]! },
  ];
}

function rainPart(d: DayWeather): string | undefined {
  return d.rainChancePct === undefined
    ? undefined
    : `${String(Math.round(d.rainChancePct))}% chance of rain`;
}

/** "high 16°C, low 12°C, 80% chance of rain" (what the day has), or undefined. */
function summary(d: DayWeather, cc: string, withLow: boolean): string | undefined {
  const parts = [
    d.highC === undefined ? undefined : `high ${sayTemp(d.highC, cc)}`,
    withLow && d.lowC !== undefined ? `low ${sayTemp(d.lowC, cc)}` : undefined,
    rainPart(d),
  ].filter((p): p is string => p !== undefined);
  return parts.length === 0 ? undefined : parts.join(', ');
}

function seaState(wave: number): string {
  if (wave < 0.5) return 'calm';
  if (wave < 1.25) return 'a bit choppy';
  if (wave < 2.5) return 'choppy';
  return 'rough';
}

/** r2 #10: never "0.0 m". */
function waves(m: number, cc: string): string {
  return m < 0.05 ? 'barely any waves' : `waves up to ${sayWave(m, cc)}`;
}

/** r2 #10: under 20% stays dry; 20–39% probably; 40–59% maybe; 60%+ bring one. */
function rainVerdict(p: number): string {
  if (p >= 60) return 'bring an umbrella';
  if (p >= 40) return 'maybe pack an umbrella';
  if (p >= 20) return 'probably dry';
  return 'should stay dry';
}

/** r2 #10: a cold night wins over a hot day ("high 30, low 8" still needs a jacket). */
function jacketVerdict(hi: number, lo: number, night: boolean): string {
  if (night) return lo < 12 ? 'bring a jacket' : lo < 16 ? 'a light layer' : 'no jacket needed';
  if (lo < 12) return hi >= 24 ? 'bring a jacket for the evening' : 'bring a jacket';
  if (hi < 17) return 'bring a jacket';
  if (hi >= 28) return 'a hot one, no jacket needed';
  return lo < 16 ? 'a light layer for the evening' : 'no jacket needed';
}

const pct = (p: number): string => `${String(Math.round(p))}%`;

/** The line for one day. Every line names the city (r2 #3). */
function oneDay(
  ask: WeatherAsk,
  d: DayWeather,
  label: string,
  night: boolean,
  ctx: WeatherSayContext,
): string | undefined {
  const cc = ctx.countryCode;
  const city = ctx.city;
  const general = (): string | undefined => {
    if (night) {
      // r2 #5: the evening, never the daytime high
      const parts = [
        d.lowC === undefined ? undefined : `down to ${sayTemp(d.lowC, cc)}`,
        d.rainChancePct === undefined
          ? undefined
          : `${pct(d.rainChancePct)} chance of rain that day`,
      ].filter((p): p is string => p !== undefined);
      return parts.length === 0 ? undefined : `${label} in ${city}: ${parts.join(', ')}`;
    }
    const s = summary(d, cc, true);
    if (s === undefined) return undefined;
    const windy = d.windMaxKmh !== undefined && d.windMaxKmh >= 30;
    return `${label} in ${city}: ${s}${windy ? `, windy (up to ${sayWind(d.windMaxKmh!, cc)})` : ''}`;
  };
  switch (ask.focus) {
    case 'rain': {
      const p = d.rainChancePct;
      if (p === undefined) return general();
      const mm = d.precipitationMm !== undefined && d.precipitationMm >= 1;
      return `${pct(p)} chance of rain in ${city} ${label}${mm ? ` (about ${String(Math.round(d.precipitationMm!))}mm)` : ''}, ${rainVerdict(p)}`;
    }
    case 'temperature': {
      if (night) {
        if (d.lowC === undefined) return undefined;
        return `${city} ${label}: down to ${sayTemp(d.lowC, cc)}, so ${jacketVerdict(d.lowC, d.lowC, true)}`;
      }
      if (d.highC === undefined && d.lowC === undefined) return general();
      const temps = summary(
        {
          date: d.date,
          ...(d.highC !== undefined ? { highC: d.highC } : {}),
          ...(d.lowC !== undefined ? { lowC: d.lowC } : {}),
        },
        cc,
        true,
      )!;
      const hi = d.highC ?? d.lowC!;
      const lo = d.lowC ?? d.highC!;
      return `${city} ${label}: ${temps}, so ${jacketVerdict(hi, lo, false)}`;
    }
    case 'wind': {
      if (d.windMaxKmh === undefined) return general();
      const w = d.windMaxKmh;
      const feel = w < 20 ? 'pretty calm' : w < 35 ? 'breezy' : 'windy';
      return `wind up to ${sayWind(w, cc)} in ${city} ${label}, ${feel}`;
    }
    case 'sun': {
      if (d.uvIndexMax === undefined) return general();
      const uv = Math.round(d.uvIndexMax);
      const verdict =
        uv >= 6 ? 'sunscreen for sure' : uv >= 3 ? "sunscreen if you're out long" : 'low';
      return `UV up to ${String(uv)} in ${city} ${label}, ${verdict}`;
    }
    case 'sunset': {
      const parts = [
        d.sunrise === undefined ? undefined : `sunrise ${sayClock(d.sunrise)}`,
        d.sunset === undefined ? undefined : `sunset ${sayClock(d.sunset)}`,
      ].filter((p): p is string => p !== undefined);
      return parts.length === 0 ? undefined : `${label} in ${city}: ${parts.join(', ')}`;
    }
    case 'sea': {
      if (d.waveHeightMaxM === undefined) return undefined;
      const water = d.seaTempC === undefined ? '' : `, water around ${sayTemp(d.seaTempC, cc)}`;
      return `sea at ${city} looks ${seaState(d.waveHeightMaxM)} ${label} per the forecast, ${waves(d.waveHeightMaxM, cc)}${water}`;
    }
    case 'general':
      return general();
  }
}

/** Wind and sea lines carry the caveat: a forecast, never a go / no-go call (r2 #2). */
const CAVEAT_FOCUS: ReadonlySet<WeatherAsk['focus']> = new Set(['sea', 'wind']);

/**
 * The reply to a weather ask: one line of weather and one naming the source,
 * or undefined when the forecast doesn't have what was asked, or the reply
 * would not fit a reply's limits (the turn then goes on as it would have
 * without weather). `today` is the trip day (06:00 boundary).
 */
export function weatherReply(
  ask: WeatherAsk,
  days: readonly DayWeather[],
  today: IsoDate,
  ctx: WeatherSayContext,
): string | undefined {
  const byDate = new Map(days.map((d) => [d.date, d] as const));
  const wanted = datesFor(ask.day, today);
  const found = wanted.filter((w) => byDate.has(w.date));
  if (found.length === 0 || found.length !== wanted.length) return undefined;
  const night = ask.day.kind === 'offset' && ask.day.night === true;
  let line: string | undefined;
  if (found.length === 1) {
    line = oneDay(ask, byDate.get(found[0]!.date)!, found[0]!.label, night, ctx);
  } else if (ask.focus === 'sea') {
    const each = found.map((f) => {
      const d = byDate.get(f.date)!;
      return d.waveHeightMaxM === undefined
        ? undefined
        : `${f.label} ${seaState(d.waveHeightMaxM)}, ${waves(d.waveHeightMaxM, ctx.countryCode)}`;
    });
    if (each.some((s) => s === undefined)) return undefined;
    line = `sea at ${ctx.city} this weekend per the forecast: ${each.join(' · ')}`;
  } else {
    const each = found.map((f) => {
      const s = summary(byDate.get(f.date)!, ctx.countryCode, false);
      return s === undefined ? undefined : `${f.label} ${s}`;
    });
    if (each.some((s) => s === undefined)) return undefined;
    line = `${ctx.city} this weekend: ${each.join(' · ')}`;
  }
  if (line === undefined) return undefined;
  const source = CAVEAT_FOCUS.has(ask.focus)
    ? `via ${ctx.sourceLabel}. a forecast, not a safety call`
    : `via ${ctx.sourceLabel}`;
  const reply = `${line}\n${source}`;
  const lim = safety.KIND_LIMITS.reply;
  return [...reply].length <= lim.maxChars && reply.split('\n').length <= lim.maxLines
    ? reply
    : undefined;
}

/**
 * The morning message's one short clause for the day: high and rain chance,
 * and on a beach trip UV (when high) or else wind (when strong), if the data
 * has them. Undefined when the day has neither a high nor a rain chance.
 */
export function morningWeatherClause(
  d: DayWeather | undefined,
  ctx: { readonly city: string; readonly countryCode: string },
): string | undefined {
  if (d === undefined) return undefined;
  const base = summary(d, ctx.countryCode, false);
  if (base === undefined) return undefined;
  if (!isBeachTrip(ctx.city, ctx.countryCode)) return base;
  if (d.uvIndexMax !== undefined && d.uvIndexMax >= 6)
    return `${base}, UV ${String(Math.round(d.uvIndexMax))}`;
  if (d.windMaxKmh !== undefined && d.windMaxKmh >= 25)
    return `${base}, wind ${sayWind(d.windMaxKmh, ctx.countryCode)}`;
  return base;
}

/**
 * r2 #7: the clause as the group sees it, with its source: "(via Open-Meteo)"
 * for live data (CC BY attribution), "(via a made-up demo forecast)" for the
 * fixture. The caller drops the clause rather than break the message limits.
 */
export function morningClauseWithSource(
  d: DayWeather | undefined,
  ctx: { readonly city: string; readonly countryCode: string },
  sourceLabel: string,
): string | undefined {
  const c = morningWeatherClause(d, ctx);
  return c === undefined ? undefined : `${c} (via ${sourceLabel})`;
}

/**
 * T-280: the clauses to try on the morning message, longest first: the full
 * clause, then (on a beach trip with UV or wind) the high and rain chance
 * alone. Each carries its source, so a clause that is said is always
 * labelled; the caller takes the first that fits the message's limits.
 */
export function morningClausesWithSource(
  d: DayWeather | undefined,
  ctx: { readonly city: string; readonly countryCode: string },
  sourceLabel: string,
): string[] {
  const full = morningClauseWithSource(d, ctx, sourceLabel);
  if (d === undefined || full === undefined) return [];
  const base = summary(d, ctx.countryCode, false);
  const short = base === undefined ? undefined : `${base} (via ${sourceLabel})`;
  return short === undefined || short === full ? [full] : [full, short];
}

/** A rainy day (the ideas lean indoors). */
export function isRainyDay(d: DayWeather | undefined): boolean {
  if (d === undefined) return false;
  if (d.rainChancePct !== undefined) return d.rainChancePct >= 60;
  return d.precipitationMm !== undefined && d.precipitationMm >= 3;
}

/** The sea-state rule for any prompt that is told the sea (Open-Meteo marine terms). */
export const SEA_HINT_RULE =
  'sea state is a forecast hint, not for navigation: you may say the sea looks calm or choppy per the forecast, but never say whether it is safe to swim, snorkel or take a boat out.';

/**
 * The code-made weather lines for the morning ideas call (numbers only), or
 * none. A rainy day tells it to lean indoors; the sea comes with its rule.
 */
export function ideasWeatherLines(
  d: DayWeather | undefined,
  ctx: { readonly city: string; readonly countryCode: string },
): string[] {
  const clause = morningWeatherClause(d, ctx);
  if (d === undefined || clause === undefined) return [];
  const lines = [`weather today (forecast): ${clause}`];
  if (isRainyDay(d))
    lines.push(
      'a rainy day: lean indoors (museums, markets, food halls, cafés, covered places), nothing that needs a dry day outside',
    );
  if (d.waveHeightMaxM !== undefined) {
    lines.push(`sea today per the forecast: looks ${seaState(d.waveHeightMaxM)}`, SEA_HINT_RULE);
  }
  return lines;
}
