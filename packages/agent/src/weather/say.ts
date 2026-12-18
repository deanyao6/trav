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
import { addDays } from '@trav/core';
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
    date === today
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

function oneDay(
  ask: WeatherAsk,
  d: DayWeather,
  label: string,
  ctx: WeatherSayContext,
): string | undefined {
  const cc = ctx.countryCode;
  const general = (): string | undefined => {
    const s = summary(d, cc, true);
    if (s === undefined) return undefined;
    const windy = d.windMaxKmh !== undefined && d.windMaxKmh >= 30;
    return `${label} in ${ctx.city}: ${s}${windy ? `, windy (up to ${sayWind(d.windMaxKmh!, cc)})` : ''}`;
  };
  switch (ask.focus) {
    case 'rain': {
      const p = d.rainChancePct;
      if (p === undefined) return general();
      const mm = d.precipitationMm !== undefined && d.precipitationMm >= 1;
      const verdict =
        p >= 60 ? 'bring an umbrella' : p >= 30 ? 'maybe pack an umbrella' : 'should stay dry';
      return `${String(Math.round(p))}% chance of rain ${label}${mm ? ` (about ${String(Math.round(d.precipitationMm!))}mm)` : ''}, ${verdict}`;
    }
    case 'temperature': {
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
      const verdict =
        hi >= 28
          ? 'a hot one, no jacket needed'
          : lo < 12 || hi < 17
            ? 'bring a jacket'
            : lo < 16
              ? 'a light layer for the evening'
              : 'no jacket needed';
      return `${label}: ${temps}, so ${verdict}`;
    }
    case 'wind': {
      if (d.windMaxKmh === undefined) return general();
      const w = d.windMaxKmh;
      const feel = w < 20 ? 'pretty calm' : w < 35 ? 'breezy' : 'windy';
      return `wind up to ${sayWind(w, cc)} ${label}, ${feel}`;
    }
    case 'sun': {
      if (d.uvIndexMax === undefined) return general();
      const uv = Math.round(d.uvIndexMax);
      const verdict =
        uv >= 6 ? 'sunscreen for sure' : uv >= 3 ? "sunscreen if you're out long" : 'low';
      return `UV up to ${String(uv)} ${label}, ${verdict}`;
    }
    case 'sunset': {
      const parts = [
        d.sunrise === undefined ? undefined : `sunrise ${sayClock(d.sunrise)}`,
        d.sunset === undefined ? undefined : `sunset ${sayClock(d.sunset)}`,
      ].filter((p): p is string => p !== undefined);
      return parts.length === 0 ? undefined : `${label} in ${ctx.city}: ${parts.join(', ')}`;
    }
    case 'sea': {
      if (d.waveHeightMaxM === undefined) return undefined;
      const water = d.seaTempC === undefined ? '' : `, water around ${sayTemp(d.seaTempC, cc)}`;
      return `sea looks ${seaState(d.waveHeightMaxM)} ${label} per the forecast, waves up to ${sayWave(d.waveHeightMaxM, cc)}${water}`;
    }
    case 'general':
      return general();
  }
}

/**
 * The reply to a weather ask: one line of weather and one naming the source,
 * or undefined when the forecast doesn't have what was asked (the turn then
 * goes on as it would have without weather).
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
  if (found.length === 0 || (wanted.length === 1 && found.length !== 1)) return undefined;
  let line: string | undefined;
  if (found.length === 1) {
    line = oneDay(ask, byDate.get(found[0]!.date)!, found[0]!.label, ctx);
  } else {
    const each = found.map((f) => {
      const d = byDate.get(f.date)!;
      const s =
        ask.focus === 'sea' ? oneDay(ask, d, f.label, ctx) : summary(d, ctx.countryCode, false);
      return s === undefined ? undefined : ask.focus === 'sea' ? s : `${f.label}: ${s}`;
    });
    if (each.some((s) => s === undefined)) return undefined;
    line = each.join(' · ');
  }
  if (line === undefined) return undefined;
  const source =
    ask.focus === 'sea'
      ? `via ${ctx.sourceLabel}. a forecast, not a safety call`
      : `via ${ctx.sourceLabel}`;
  return `${line}\n${source}`;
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
