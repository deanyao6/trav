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
 * - T-321: "the hotel" / "our place" as the one gazetteer area the trip's
 *   lodging names (`stayRidePlace`), said as "your hotel near Rossio"; with
 *   no lodging known, or none it can place, one question and no figure;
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
import { isOwnStay, isStayPhrase, stayAreaQuestion, yourStay } from './say.js';
import {
  centreOf,
  cityRidesFor,
  foldPlace,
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
  /**
   * T-329 r1: T-304's caution flag (someone here may be under 18, from the
   * settings mirror or the saved profile): no Uber link on the group lane,
   * whoever asks. A confirmed adult's own DM is unchanged.
   */
  readonly ageCaution?: boolean;
  /** Where the ask was made. Default `group`. */
  readonly lane?: 'group' | 'dm';
  /**
   * T-321: the trip's lodging (names, venues, addresses), for "to the hotel".
   * Read only for an end that is a stay phrase, after the age-restricted
   * check; never put in a link or a line (only the gazetteer area it names is).
   */
  readonly stays?: () => readonly string[];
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
  /** T-321: how an end that is the group's stay is said ("your hotel near Rossio"). */
  labels: { readonly from?: string; readonly to?: string } = {},
): string[] {
  // no start named: from the centre, said as such
  const start = startNamed ? (labels.from ?? placeName(from)) : 'the centre';
  const dest = labels.to ?? placeName(to);
  const low = formatMoney(money(est.lowMinor, est.currency));
  const high = formatMoney(money(est.highMinor, est.currency));
  const range = est.lowMinor === est.highMinor ? `about ${low}` : `about ${low} to ${high}`;
  const perTaxi =
    goingCount > TAXI_SEATS ? `. that's per taxi (most take ${String(TAXI_SEATS)})` : '';
  if (est.basis === 'airport_fixed') {
    const since = city.airportFixed!.sinceLabel;
    return [
      `taxi from ${start} to ${dest}: ${range} at the fixed fare, if offered`,
      `airport fixed fares (since ${since}) vary by zone and time. not a quote${perTaxi}`,
    ];
  }
  // r2 #6: no rate named when Trav can't tell day from holiday
  const rate = est.period === undefined || est.period === 'unknown' ? '' : ` (${est.period} rate)`;
  return [
    `taxi from ${start} to ${dest}: ${range}${rate}`,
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

/**
 * T-330 (QA Q28): the first line for a fare ask about an app ("how much is
 * an uber to alfama"): Trav has no app's price and never states or compares
 * one; the figure that follows is the taxi's, and says so.
 */
export const APP_FARE_LEAD = 'no app prices from me, the app shows its own. for a taxi:';
/** T-330 r1: the same, when no taxi figure follows (the no-estimate line does). */
export const APP_NO_FIGURE_LEAD = 'no app prices from me, the app shows its own';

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
 * T-330: a street named after an area runs outside it ("Passeig de Gràcia" is
 * in the Eixample, "Carrer de Sant Antoni Maria Claret" by the Sagrada
 * Família), so an area named right after a street word does not place a
 * stay. A square ("Praça do Rossio", "Plaça de Catalunya") is a point and
 * still does.
 */
const STREET_BEFORE =
  /(?:^|\s)(?:carrer|calle|passeig|paseo|rua|avinguda|avenida|av|ronda|travessera|travessa|rambla|via|gran via|estrada|calcada|calcadinha|beco|escadinhas)(?:\s(?:de|del|dels|de la|de les|da|do|dos|das|d'))?\s$/u;

/** Whether `needle` (space-padded) is in `text` other than as part of a street name. */
function namesArea(text: string, needle: string): boolean {
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) {
    const before = text.slice(0, i + 1);
    const segment = before.slice(before.lastIndexOf('|') + 1);
    if (!STREET_BEFORE.test(segment)) return true;
  }
  return false;
}

/**
 * T-404 (r1): a closed list of streets that run outside the area they are
 * named after, with the area they do sit in (folded, whole words). Only ones
 * we are sure of: Passeig de Gràcia is in the Eixample. An address on one
 * adds that area, so "Hotel Majestic, Passeig de Gràcia 68" is the Eixample,
 * and a hotel named after the street ("Hotel Gràcia, Passeig de Gràcia 68")
 * names two areas and gets the which-part question. Every other street named
 * after an area places nothing by itself and leaves the rest of the stay
 * string to speak ("Hotel Born, Passeig del Born 19" is El Born).
 */
const STREETS_OUTSIDE_THEIR_AREA: readonly { street: string; placeId: string }[] = [
  { street: ' passeig de gracia ', placeId: 'bcn_eixample' },
];

/**
 * T-321: the one bundled place the trip's lodging names as whole words
 * ("Hotel Avenida Palace, Baixa" is Baixa), or undefined: none, or more than
 * one. Never the airport (an "Hotel BCN …" is not at the airport) and never a
 * nightlife place. Aliases under 4 letters are skipped, and (T-330) so is an
 * area named inside a street name (`STREET_BEFORE`); a listed street adds the
 * area it sits in (`STREETS_OUTSIDE_THEIR_AREA`).
 */
export function stayRidePlace(stays: readonly string[], city: CityRides): RidePlace | undefined {
  const words = (s: string) =>
    ` ${foldPlace(s)
      .replace(/[^\p{L}\p{N}']+/gu, ' ')
      .trim()} `;
  const text = stays.map(words).join('|');
  const onStreet = new Set(
    STREETS_OUTSIDE_THEIR_AREA.filter((s) => text.includes(s.street)).map((s) => s.placeId),
  );
  const hits = city.places.filter(
    (pl) =>
      pl.kind !== 'airport' &&
      pl.kind !== 'nightlife' &&
      (onStreet.has(pl.id) ||
        [...pl.aliases, foldPlace(pl.name)].some((a) => {
          const bare = a.replace(/^the\s+/u, '');
          return bare.length >= 4 && namesArea(text, words(bare));
        })),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

/** One end of the ride: a place (with a label when it is the stay), a stay to ask about, or unknown. */
type End =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'place';
      readonly place: RidePlace;
      /** T-321: the stay, said back ("your hotel"), when this end is the group's stay. */
      readonly stay?: string;
    }
  | { readonly kind: 'ask_stay' }
  | { readonly kind: 'unknown' };

/** T-321: the lead line of a link whose dropoff is the area the stay is in ("your hotel"). */
export function stayLinkLead(stay: string, area: string): string {
  return `an Uber link to ${area}, near ${stay}. set the exact dropoff in the app:`;
}

/** T-321: "your hotel near Rossio". */
function stayLabel(stay: string, area: RidePlace): string {
  return `${stay} near ${area.name}`;
}

/**
 * The T-274 answer to a ride ask, or undefined (the turn goes on exactly as
 * before T-274).
 */
export function cityRideTurn(ask: RideAsk, input: CityRideInput): CityRideTurn | undefined {
  const city = cityRidesFor(input.trip);
  if (city === undefined) return undefined;
  if (ask.kind === 'get_there' || ask.kind === 'get_around') return undefined;
  // geocode both ends and run the age check first: the lodging is read only after both,
  // and only for an end that is a stay phrase (T-321 r2 #3)
  const toG = ask.to === undefined ? undefined : geocodeRidePlace(ask.to, city);
  const fromG = ask.from === undefined ? undefined : geocodeRidePlace(ask.from, city);
  // T-320 r1 #3 / SC-26: the trip country's benign names; the shared destination check
  const benign = input.ageRestricted ? benignNamesFor(input.trip.countryCode || undefined, []) : [];
  if (
    input.ageRestricted &&
    (restrictedPlace(ask.to, toG, benign) || restrictedPlace(ask.from, fromG, benign))
  )
    return undefined;
  let staysRead: readonly string[] | undefined;
  const stays = (): readonly string[] => (staysRead ??= input.stays?.() ?? []);
  const endOf = (phrase: string | undefined, geocoded: RidePlace | undefined): End => {
    if (phrase === undefined) return { kind: 'none' };
    if (geocoded !== undefined) return { kind: 'place', place: geocoded };
    // a place the gazetteer does not know and no stay phrase: no coordinates, no guess
    if (!isStayPhrase(phrase)) return { kind: 'unknown' };
    // T-321: "the hotel", "our place": the stay's area when the lodging names exactly one;
    // no lodging known, or one no area names: one question. A stay word the lodging is
    // not ("the hotel" on a villa trip) is someone else's: the turn it was.
    if (isOwnStay(phrase, stays())) {
      const area = stayRidePlace(stays(), city);
      return area === undefined
        ? { kind: 'ask_stay' }
        : { kind: 'place', place: area, stay: yourStay(phrase) };
    }
    return stays().length === 0 ? { kind: 'ask_stay' } : { kind: 'unknown' };
  };
  const toEnd = endOf(ask.to, toG);
  const fromEnd = endOf(ask.from, fromG);
  if (toEnd.kind === 'unknown' || fromEnd.kind === 'unknown') return undefined;
  const to = toEnd.kind === 'place' ? toEnd.place : undefined;
  const from = fromEnd.kind === 'place' ? fromEnd.place : undefined;
  const note = `rides:links:${ask.kind}`;
  // r2 #5: an 18+ app link only to a confirmed adult, and never on the group
  // lane of a group a minor reads or whose ages aren't confirmed
  const linkOk =
    input.askerAdult &&
    (input.lane === 'dm' || (!input.ageRestricted && input.ageCaution !== true));
  // T-595: "get us an uber from the hotel to belém" with a stay Trav can't place: the
  // dropoff is known and the app picks them up where they are, so the link, no figure
  // (a fare needs the start, so a fare ask still gets the question below)
  if (
    fromEnd.kind === 'ask_stay' &&
    to !== undefined &&
    toEnd.kind === 'place' &&
    toEnd.stay === undefined &&
    linkOk &&
    (ask.kind === 'ride_action' || ask.kind === 'ride_info')
  ) {
    const link = linkTo(to, city);
    if (link !== undefined) {
      const first = ask.kind === 'ride_action' ? CANT_BOOK : cityAppsLine(city);
      return { messages: [first, `${UBER_LINK_LEAD}\n${link}`], note };
    }
  }
  // T-321: a stay that can't be placed: one question, no figure, no link
  if (toEnd.kind === 'ask_stay' || fromEnd.kind === 'ask_stay') {
    const q = stayAreaQuestion(city.name, 'the centre');
    return { messages: [ask.kind === 'ride_action' ? `${CANT_BOOK}. ${q}` : q], note };
  }
  const toStay = toEnd.kind === 'place' ? toEnd.stay : undefined;
  const linkMessage = (dest: RidePlace): string | undefined => {
    const link = linkOk ? linkTo(dest, city) : undefined;
    if (link === undefined) return undefined;
    const lead = toStay === undefined ? UBER_LINK_LEAD : stayLinkLead(toStay, dest.name);
    return `${lead}\n${link}`;
  };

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
  const head = ask.kind === 'ride_action' ? [CANT_BOOK] : ask.app === true ? [APP_FARE_LEAD] : [];
  // T-330: no start named and a downtown beside the centre (Baixa) is the same "where from?"
  if (start.id === to.id || (from === undefined && to.kind === 'centre')) {
    // r2 #7: a fare ask: "where from?", no figure, no link
    if (ask.kind === 'fare') return { messages: [CITY_WHERE_FROM_TEXT], note };
    // an ask to act or an app question: the can't-book or apps line, then the link where allowed
    const link = linkMessage(to);
    const apps = cityAppsLine(city);
    if (link === undefined)
      return { messages: [ask.kind === 'ride_action' ? `${CANT_BOOK}. ${apps}` : apps], note };
    return {
      messages: [ask.kind === 'ride_action' ? CANT_BOOK : apps, link],
      note,
    };
  }
  const est = taxiEstimate(start, to, input.now, city);
  // r2 #3: a party the line states ("for 2") is the party
  const party = ask.party?.kind === 'count' ? ask.party.riders : input.goingCount();
  const labels = {
    ...(fromEnd.kind === 'place' && fromEnd.stay !== undefined
      ? { from: stayLabel(fromEnd.stay, fromEnd.place) }
      : {}),
    ...(toStay !== undefined ? { to: stayLabel(toStay, to) } : {}),
  };
  const figures =
    est === undefined
      ? [cityNoEstimateLine(city)]
      : cityEstimateLines(start, to, est, city, party, from !== undefined, labels);
  // r2 #1: an app question with a place gets the figures and the link, no apps line
  // T-330 r1: "for a taxi:" only before a taxi figure, never before the no-estimate line
  const lead = est === undefined && ask.app === true ? [APP_NO_FIGURE_LEAD] : head;
  const messages = [[...lead, ...figures].join('\n')];
  const link = linkMessage(to);
  if (link !== undefined) messages.push(link);
  return { messages, note };
}

function linkTo(to: RidePlace, city: CityRides): string | undefined {
  return uberRideLink({ lat: to.lat, lon: to.lon, nickname: nickname(to, city) });
}
