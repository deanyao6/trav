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
import { familyBlockedDestination, namesNightlifeVenue } from '../places/maps.js';
import { benignNamesFor } from '../places/restrictedVenues.js';
import type { RideAsk } from './ask.js';
import {
  centreOf,
  cityRidesFor,
  geocodeRidePlace,
  meterValidAt,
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
  /**
   * Family mode, a minor, or an age not confirmed: no nightlife place, ever,
   * and no Uber link on the group lane (r2 #5, SAFETY F12, D-070).
   */
  readonly ageRestricted: boolean;
  /** The asker is a confirmed adult for an 18+ ask (`isConfirmedAdultForAsk`). */
  readonly askerAdult: boolean;
  /** Where the ask was made. Default `group`. */
  readonly lane?: 'group' | 'dm';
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

/**
 * Barcelona's tariff in two lines, for a fare ask with no place; undefined
 * when there is no meter tariff or it is not valid on `now`'s local date
 * (r2 #2: the turn is then T-253's no-table line).
 */
export function cityTariffLines(city: CityRides, now: IsoDateTime): string[] | undefined {
  const m = city.meter;
  if (m === undefined || !meterValidAt(now, city)) return undefined;
  const eur = (n: number) => formatMoney(money(n, city.currency));
  return [
    `taxis in ${city.name} are metered: ${eur(m.flagFallMinor)} to start, then ${eur(m.dayPerKmMinor)} a km weekdays 8am to 8pm, ${eur(m.nightPerKmMinor)} a km otherwise`,
    `the airport adds ${eur(m.airportSupplementMinor)}, ${eur(m.airportMinimumMinor)} minimum from there (${m.label}). tell me where to for an estimate`,
  ];
}

/** r2 #7: the start and the dropoff are the same place (often "to the centre" with no start). */
export const CITY_WHERE_FROM_TEXT =
  'where from? ask me with a start, like a taxi from the airport to the centre';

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
    goingCount > TAXI_SEATS ? `. that's per taxi (most take ${String(TAXI_SEATS)})` : '';
  if (est.basis === 'airport_fixed') {
    const since = city.airportFixed!.sinceLabel;
    return [
      `taxi from ${start} to ${placeName(to)}: ${range} at the fixed fare, if offered`,
      `airport fixed fares (since ${since}) vary by zone and time. not a quote${perTaxi}`,
    ];
  }
  // r2 #6: no rate named when Trav can't tell day from holiday
  const rate = est.period === undefined || est.period === 'unknown' ? '' : ` (${est.period} rate)`;
  return [
    `taxi from ${start} to ${placeName(to)}: ${range}${rate}`,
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

/**
 * A place no city ride line may name, estimate or link in an age-restricted
 * group: a gazetteer place marked nightlife, a listed nightlife venue by
 * name, or (SC-26) whatever the shared destination check holds
 * (`familyBlockedDestination`: bar-shaped names, night-out wording), read on
 * the phrase as typed and on the gazetteer's own name.
 */
function restrictedPlace(
  phrase: string | undefined,
  p: RidePlace | undefined,
  /** T-320 r1 #3: the trip country's bundled benign names (`benignNamesFor`). */
  benign: readonly string[],
): boolean {
  if (p?.kind === 'nightlife') return true;
  if (
    phrase !== undefined &&
    (namesNightlifeVenue(phrase) || familyBlockedDestination(phrase, benign))
  )
    return true;
  return p !== undefined && familyBlockedDestination(p.name, benign);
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
  const benign = input.ageRestricted ? benignNamesFor(input.trip.countryCode || undefined, []) : [];
  if (
    input.ageRestricted &&
    (restrictedPlace(ask.to, to, benign) || restrictedPlace(ask.from, from, benign))
  )
    return undefined;
  const note = `rides:links:${ask.kind}`;
  // r2 #5: an 18+ app link only to a confirmed adult, and never on the group
  // lane of a group a minor reads or whose ages aren't confirmed
  const linkOk = input.askerAdult && (input.lane === 'dm' || !input.ageRestricted);

  if (to === undefined) {
    if (ask.kind === 'fare') {
      // a "from" alone, or no place: the tariff in words (Barcelona), else the turn it was
      const lines = cityTariffLines(city, input.now);
      return lines === undefined ? undefined : { messages: [lines.join('\n')], note };
    }
    const apps = cityAppsLine(city);
    if (ask.kind === 'ride_action') return { messages: [`${CANT_BOOK}. ${apps}`], note };
    return {
      messages: [linkOk ? `${apps}. tell me where to and i'll send an Uber link` : apps],
      note,
    };
  }

  const start = from ?? centreOf(city);
  const head = ask.kind === 'ride_action' ? [CANT_BOOK] : [];
  if (start.id === to.id) {
    // r2 #7: a fare ask: "where from?", no figure, no link
    if (ask.kind === 'fare') return { messages: [CITY_WHERE_FROM_TEXT], note };
    // an ask to act or an app question: the can't-book or apps line, then the link where allowed
    const link = linkOk ? linkTo(to, city) : undefined;
    const apps = cityAppsLine(city);
    if (link === undefined)
      return { messages: [ask.kind === 'ride_action' ? `${CANT_BOOK}. ${apps}` : apps], note };
    return {
      messages: [ask.kind === 'ride_action' ? CANT_BOOK : apps, `${UBER_LINK_LEAD}\n${link}`],
      note,
    };
  }
  const est = taxiEstimate(start, to, input.now, city);
  // r2 #3: a party the line states ("for 2") is the party
  const party = ask.party?.kind === 'count' ? ask.party.riders : input.goingCount();
  const figures =
    est === undefined
      ? [cityNoEstimateLine(city)]
      : cityEstimateLines(start, to, est, city, party, from !== undefined);
  // r2 #1: an app question with a place gets the figures and the link, no apps line
  const messages = [[...head, ...figures].join('\n')];
  const link = linkOk ? linkTo(to, city) : undefined;
  if (link !== undefined) messages.push(`${UBER_LINK_LEAD}\n${link}`);
  return { messages, note };
}

function linkTo(to: RidePlace, city: CityRides): string | undefined {
  return uberRideLink({ lat: to.lat, lon: to.lon, nickname: nickname(to, city) });
}
