/**
 * T-274: ride answers in Lisbon and Barcelona (VOICE §4.16, part two). Pure.
 *
 * On a trip whose city has an entry (`cityFares.ts`), a whole-line ride ask
 * (`rideAskOf`, the T-253 reader) gets, by rule:
 * - which ride apps operate there (a dated table), never an app's price and
 *   never a comparison of app prices;
 * - for a named place the gazetteer knows: a taxi estimate from the dated
 *   tariff (Barcelona) or the airport fixed fares (Lisbon), said as an
 *   estimate, not a quote;
 * - an Uber link with the dropoff set (`uberRideLink`), in its own message,
 *   for a confirmed adult only (Uber accounts are 18+; a minor is never sent
 *   off to ride on their own). Trav never books or pays for a ride.
 *
 * Everything else is the turn it was (undefined here): "how do we get to X"
 * and "how do we get around" (the directions and normal turns), a place the
 * gazetteer does not know (no coordinates, no guess), a nightlife place in an
 * age-restricted group (family mode or an age not confirmed), a Lisbon fare
 * ask with no place.
 */
import { formatMoney, money } from '@trav/core';
import type { IsoDateTime, Trip } from '@trav/core';
import { namesNightlifeVenue } from '../places/maps.js';
import type { RideAsk } from './ask.js';
import {
  centreOf,
  cityRidesFor,
  geocodeRidePlace,
  taxiEstimate,
  type CityRides,
  type RidePlace,
  type TaxiEstimate,
} from './cityFares.js';
import { uberRideLink } from './uberLink.js';

/** Most taxis take this many riders. */
export const TAXI_SEATS = 4;

export interface CityRideInput {
  readonly trip: Pick<Trip, 'city' | 'countryCode'>;
  readonly now: IsoDateTime;
  /** Everyone going (the group's roster for the plan in play), for "per taxi"; read only when needed. */
  readonly goingCount: () => number;
  /** Family mode or an age not confirmed: no nightlife place, ever. */
  readonly ageRestricted: boolean;
  /** The asker is a confirmed adult: only then is an Uber link sent. */
  readonly askerAdult: boolean;
}

export interface CityRideTurn {
  /**
   * One or two messages, sent one at a time: the figures, then (adults
   * only) the Uber link with its lead line. The link (~150 to 175 chars)
   * cannot share a §3.1 message with the figures (VOICE §3.7, T-274).
   */
  readonly messages: readonly string[];
  readonly note: string;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

/** "in Barcelona it's metered taxis, or Uber, Cabify and FREENOW in the apps". */
export function cityAppsLine(city: CityRides): string {
  return `in ${city.name} it's metered taxis, or ${list(city.apps)} in the apps`;
}

/** Barcelona's tariff in one line, for a fare ask with no place. */
export function cityTariffLines(city: CityRides): string[] | undefined {
  const m = city.meter;
  if (m === undefined) return undefined;
  const eur = (n: number) => formatMoney(money(n, city.currency));
  return [
    `taxis in ${city.name} are metered: ${eur(m.flagFallMinor)} to start, then ${eur(m.dayPerKmMinor)} a km weekdays 8am to 8pm, ${eur(m.nightPerKmMinor)} a km otherwise`,
    `the airport adds ${eur(m.airportSupplementMinor)}, ${eur(m.airportMinimumMinor)} minimum from there (${m.label}). tell me where to for an estimate`,
  ];
}

function placeName(p: RidePlace): string {
  return p.name;
}

/** "taxi from the centre to Sagrada Família: about €6 to €8 (weekend rate)" + the tail. */
export function cityEstimateLines(
  from: RidePlace,
  to: RidePlace,
  est: TaxiEstimate,
  city: CityRides,
  goingCount: number,
  startNamed: boolean,
): string[] {
  // no start named: from the centre, said as such
  const start = startNamed ? placeName(from) : 'the centre';
  const low = formatMoney(money(est.lowMinor, est.currency));
  const high = formatMoney(money(est.highMinor, est.currency));
  const range = est.lowMinor === est.highMinor ? `about ${low}` : `about ${low} to ${high}`;
  const perTaxi =
    goingCount > TAXI_SEATS ? `, and it's per taxi (most take ${String(TAXI_SEATS)})` : '';
  if (est.basis === 'airport_fixed') {
    const since = city.airportFixed!.sinceLabel;
    return [
      `taxi from ${start} to ${placeName(to)}: ${range} if the driver offers the fixed fare`,
      `fixed fares from ${city.name}'s airport (since ${since}) vary by zone and time, not a quote${perTaxi}`,
    ];
  }
  const rate = `${est.period ?? 'day'} rate`;
  return [
    `taxi from ${start} to ${placeName(to)}: ${range} (${rate})`,
    `an estimate from ${city.meter!.label}, not a quote. traffic adds to it${perTaxi}`,
  ];
}

/** When there is no estimate for a leg: no figure, said plainly. */
export function cityNoEstimateLine(city: CityRides): string {
  return `i don't have a taxi figure for that ride in ${city.name}, so no estimate from me`;
}

/** The link message's lead line. */
export const UBER_LINK_LEAD = 'an Uber link with the dropoff set, you book it in the app:';

const CANT_BOOK = "i can't book rides, nothing's booked or on its way";

/** The Uber dropoff nickname: the airport is named with its city. */
function nickname(p: RidePlace, city: CityRides): string {
  return p.kind === 'airport' ? `${city.name} airport` : p.name;
}

function restrictedPlace(phrase: string | undefined, p: RidePlace | undefined): boolean {
  return p?.kind === 'nightlife' || (phrase !== undefined && namesNightlifeVenue(phrase));
}

/**
 * The T-274 answer to a ride ask, or undefined (the turn goes on exactly as
 * before T-274).
 */
export function cityRideTurn(ask: RideAsk, input: CityRideInput): CityRideTurn | undefined {
  const city = cityRidesFor(input.trip);
  if (city === undefined) return undefined;
  if (ask.kind === 'get_there' || ask.kind === 'get_around') return undefined;
  const to = ask.to === undefined ? undefined : geocodeRidePlace(ask.to, city);
  const from = ask.from === undefined ? undefined : geocodeRidePlace(ask.from, city);
  // a place the gazetteer does not know: no coordinates, no guess
  if ((ask.to !== undefined && to === undefined) || (ask.from !== undefined && from === undefined))
    return undefined;
  if (input.ageRestricted && (restrictedPlace(ask.to, to) || restrictedPlace(ask.from, from)))
    return undefined;
  const note = `rides:links:${ask.kind}`;

  if (to === undefined) {
    if (ask.kind === 'fare') {
      // a "from" alone, or no place: the tariff in words (Barcelona), else the turn it was
      const lines = cityTariffLines(city);
      return lines === undefined ? undefined : { messages: [lines.join('\n')], note };
    }
    const apps = cityAppsLine(city);
    if (ask.kind === 'ride_action') return { messages: [`${CANT_BOOK}. ${apps}`], note };
    return {
      messages: [input.askerAdult ? `${apps}. tell me where to and i'll send an Uber link` : apps],
      note,
    };
  }

  const start = from ?? centreOf(city);
  const est = start.id === to.id ? undefined : taxiEstimate(start, to, input.now, city);
  const figures =
    est === undefined
      ? [cityNoEstimateLine(city)]
      : cityEstimateLines(start, to, est, city, input.goingCount(), from !== undefined);
  const head =
    ask.kind === 'ride_action' ? [CANT_BOOK] : ask.kind === 'ride_info' ? [cityAppsLine(city)] : [];
  const messages = [[...head, ...figures].join('\n')];
  const link = input.askerAdult
    ? uberRideLink({ lat: to.lat, lon: to.lon, nickname: nickname(to, city) })
    : undefined;
  if (link !== undefined) messages.push(`${UBER_LINK_LEAD}\n${link}`);
  return { messages, note };
}
