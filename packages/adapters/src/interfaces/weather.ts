/**
 * Weather (T-260). A daily forecast for the trip's city, read-only.
 *
 * Real: Open-Meteo's free forecast API (no key), its marine API for sea
 * state on a beach trip, and its geocoding API for a city name
 * (`weather/openMeteo.ts`). Mock: fixture days (`weather/mock.ts`,
 * `fixtures/weather/`). research/connectors.md row 42 and
 * research/action-links.md: Open-Meteo's free tier is for non-commercial use
 * only (to resolve before Trav has paying users) and asks for attribution
 * (CC BY 4.0), so every answer built from it names the source.
 *
 * Privacy: the only thing a request may carry is the place (a city name, its
 * country code, or coordinates). Never a member, a message or a trip name.
 *
 * Every number is optional: a field the provider left out (or sent as
 * something other than a finite number) is absent, never a guess. Nothing in
 * a forecast is text from the provider; dates are `YYYY-MM-DD` and checked.
 */
import type { AdapterInfo, GeoPoint, IsoDate, Result } from './common.js';

/** Where to forecast: the trip's city and country, and its coordinates when already known. */
export interface WeatherPlace {
  readonly city: string;
  /** ISO 3166-1 alpha-2 ("PT"); narrows a geocoding match. */
  readonly countryCode?: string;
  /** Known coordinates skip the geocoding request. */
  readonly geo?: GeoPoint;
  /** The trip's IANA time zone: the forecast's days are local days there. */
  readonly timeZone?: string;
  /** Also read the sea (Open-Meteo's marine endpoint): a beach trip only. */
  readonly sea?: boolean;
}

/** One local day. Metric units; the agent converts for display. */
export interface DayWeather {
  readonly date: IsoDate;
  readonly highC?: number;
  readonly lowC?: number;
  /** Highest hourly chance of rain that day, 0–100. */
  readonly rainChancePct?: number;
  /** Total precipitation, millimetres. */
  readonly precipitationMm?: number;
  /** Highest 10 m wind speed, km/h. */
  readonly windMaxKmh?: number;
  /** Highest UV index. */
  readonly uvIndexMax?: number;
  /** WMO weather interpretation code (0 clear … 95+ thunderstorm). */
  readonly weatherCode?: number;
  /** Local wall-clock "HH:MM". */
  readonly sunrise?: string;
  readonly sunset?: string;
  /**
   * Sea state (marine endpoint), metres and °C. A hint only: the provider
   * says its marine data is "not suitable for coastal navigation", so Trav
   * may say the sea looks calm or choppy per the forecast, and never whether
   * it is safe to swim, snorkel or take a boat out.
   */
  readonly waveHeightMaxM?: number;
  readonly swellWaveHeightMaxM?: number;
  readonly seaTempC?: number;
}

export interface WeatherForecast {
  /** Days in date order, at most one per date. Empty means "no weather". */
  readonly days: readonly DayWeather[];
  /** The coordinates the forecast is for (so a caller can skip geocoding next time). */
  readonly geo?: GeoPoint;
}

export interface WeatherAdapter {
  readonly info: AdapterInfo;
  /** Who the answer should credit, in a few words ("Open-Meteo"). */
  readonly sourceLabel: string;
  /**
   * The next `days` local days at `place`, from today. Never throws: a
   * network failure, a timeout, a bad status or an unreadable body is an
   * error result, and a caller treats it as "no weather".
   */
  getDailyForecast(place: WeatherPlace, days: number): Promise<Result<WeatherForecast>>;
}
