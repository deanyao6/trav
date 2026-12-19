/**
 * T-274: rides in Lisbon and Barcelona. Dated taxi tariffs, the ride apps
 * that operate there, and a bundled offline gazetteer (the geocoder) for
 * dropoff coordinates. ESTIMATES, not quotes. Pure.
 *
 * Sources: `research/action-links.md` §1 and §2 (read 2026-12-18).
 * - Barcelona: AMB 2026 tariff, valid 19 Jan 2026 to 17 Jan 2027: flag fall
 *   €2.80; weekdays 8:00 to 20:00 €1.35/km, nights and weekends €1.66/km;
 *   airport supplement €4.60; €21 minimum from the airport.
 * - Lisbon: the per-km figure is unconfirmed, so there is none here. Only the
 *   airport fixed fares (since 15 Oct 2026, about €16 to €23 by zone and time,
 *   operator participation voluntary).
 * - Apps: Uber, Cabify and FREENOW in Barcelona; Uber, Bolt and FREENOW in
 *   Lisbon (medium confidence, research §2). Trav never states an app's
 *   price and never compares app prices (Uber's API terms forbid price
 *   comparison; no app price is known to Trav anyway).
 *
 * The geocoder is offline by design: a small table of well-known places with
 * public coordinates (venues share the bundled ticket inventories'
 * coordinates). A place not in the table has no coordinates, so it gets no
 * Uber link and no estimate (the turn is the one it was). No live geocoding
 * service is ever called.
 *
 * Money is integer minor units throughout; distance is integer metres.
 */
import type { IsoDate, IsoDateTime, TimeZone } from '@trav/core';
import { localDate, localHour } from '@trav/core';
import { staticHolidaysFor } from '@trav/adapters';

/** A point the Uber link may drop off at (code-written name and coordinates only). */
export interface RidePlace {
  readonly id: string;
  /** How Trav says it, and the Uber dropoff nickname. */
  readonly name: string;
  /** Lowercase, accent-free phrases a member may use (a leading "the" is optional). */
  readonly aliases: readonly string[];
  readonly lat: number;
  readonly lon: number;
  /**
   * `nightlife`: never offered in an age-restricted group (the turn is the
   * one it was). `airport` adds the supplement and the minimum. `centre`:
   * the city's centre or a downtown beside it (T-330: Baixa); a ride there
   * with no start named starts and ends in the centre ("where from?").
   */
  readonly kind: 'airport' | 'centre' | 'place' | 'nightlife';
  /** Inside the city (Lisbon's airport fixed fares cover the city only). */
  readonly inCity: boolean;
}

export interface MeterTariff {
  readonly flagFallMinor: number;
  /** Weekdays from `dayStartHour` to `dayEndHour` (local). */
  readonly dayPerKmMinor: number;
  /** Nights and weekends. */
  readonly nightPerKmMinor: number;
  readonly dayStartHour: number;
  readonly dayEndHour: number;
  /** Added when either end is the airport. */
  readonly airportSupplementMinor: number;
  /** The least a ride from the airport costs. */
  readonly airportMinimumMinor: number;
  /** Inclusive local dates the tariff is valid for. */
  readonly validFrom: IsoDate;
  readonly validTo: IsoDate;
  /** How Trav names it ("Barcelona's 2026 tariff"). */
  readonly label: string;
  /**
   * r2 #6: days charged at the night rate on top of the country's national
   * fixed holidays (the repo's static table, `staticHolidaysFor`): regional
   * and local fixed days ("MM-DD") and movable days as offsets from Easter
   * Sunday. Only used in a year the national table covers.
   */
  readonly extraHolidays: readonly string[];
  readonly easterOffsets: readonly number[];
}

export interface AirportFixedFares {
  readonly lowMinor: number;
  readonly highMinor: number;
  /** First local date the fixed fares apply. */
  readonly since: IsoDate;
  /** How Trav says `since` (VOICE §3.9 style). */
  readonly sinceLabel: string;
}

export interface CityRides {
  readonly id: 'barcelona' | 'lisbon';
  readonly countryCode: string;
  /** Lowercase trip cities this entry covers. */
  readonly cities: readonly string[];
  /** How Trav names the city. */
  readonly name: string;
  readonly currency: 'EUR';
  readonly timeZone: TimeZone;
  /** The ride apps that operate there, as Trav names them. */
  readonly apps: readonly string[];
  readonly meter?: MeterTariff;
  readonly airportFixed?: AirportFixedFares;
  /** Where an estimate starts when the ask names no start. */
  readonly centreId: string;
  readonly places: readonly RidePlace[];
  readonly source: string;
  readonly readOn: IsoDate;
}

export const BARCELONA_RIDES: CityRides = {
  id: 'barcelona',
  countryCode: 'ES',
  cities: ['barcelona'],
  name: 'Barcelona',
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
  apps: ['Uber', 'Cabify', 'FREENOW'],
  meter: {
    flagFallMinor: 280,
    dayPerKmMinor: 135,
    nightPerKmMinor: 166,
    dayStartHour: 8,
    dayEndHour: 20,
    airportSupplementMinor: 460,
    airportMinimumMinor: 2100,
    validFrom: '2026-01-19',
    validTo: '2027-01-17',
    label: "Barcelona's 2026 tariff",
    // Catalonia: Sant Joan, the Diada, Sant Esteve; Barcelona: La Mercè
    extraHolidays: ['06-24', '09-11', '09-24', '12-26'],
    // Good Friday, Easter Monday, Whit Monday (Barcelona's local "segona Pasqua")
    easterOffsets: [-2, 1, 50],
  },
  centreId: 'bcn_centre',
  places: [
    {
      id: 'bcn_airport',
      name: 'the airport',
      aliases: ['airport', 'bcn', 'el prat', 'barcelona airport', 'el prat airport'],
      lat: 41.2889,
      lon: 2.0733,
      kind: 'airport',
      inCity: false,
    },
    {
      id: 'bcn_centre',
      name: 'Plaça de Catalunya',
      aliases: [
        'placa de catalunya',
        'placa catalunya',
        'plaza catalunya',
        'plaza de cataluna',
        'centre',
        'center',
        'city centre',
        'city center',
      ],
      lat: 41.387,
      lon: 2.1701,
      kind: 'centre',
      inCity: true,
    },
    {
      id: 'bcn_sagrada',
      name: 'Sagrada Família',
      aliases: ['sagrada familia', 'la sagrada familia'],
      lat: 41.4036,
      lon: 2.1744,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_guell',
      name: 'Park Güell',
      aliases: ['park guell', 'parc guell'],
      lat: 41.4145,
      lon: 2.1527,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_campnou',
      name: 'Camp Nou',
      aliases: ['camp nou'],
      lat: 41.3809,
      lon: 2.1228,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_barceloneta',
      name: 'Barceloneta',
      aliases: ['barceloneta', 'barceloneta beach', 'la barceloneta'],
      lat: 41.3784,
      lon: 2.1925,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_boqueria',
      name: 'La Boqueria',
      aliases: ['boqueria', 'la boqueria'],
      lat: 41.3817,
      lon: 2.1716,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_sants',
      name: 'Sants station',
      aliases: ['sants', 'sants station', 'barcelona sants', 'estacio de sants'],
      lat: 41.3792,
      lon: 2.1404,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_montjuic',
      name: 'Montjuïc',
      aliases: ['montjuic', 'montjuic castle'],
      lat: 41.3634,
      lon: 2.1658,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_gothic',
      name: 'the Gothic Quarter',
      aliases: ['gothic quarter', 'barri gotic', 'el gotic'],
      lat: 41.3833,
      lon: 2.1767,
      kind: 'place',
      inCity: true,
    },
    // T-330 (QA Q28): the main barrios, each at a central point of its own
    {
      id: 'bcn_born',
      name: 'El Born',
      aliases: ['el born', 'born', 'la ribera', 'el born ribera'],
      lat: 41.3851,
      lon: 2.1823,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_raval',
      name: 'El Raval',
      aliases: ['el raval', 'raval'],
      lat: 41.3797,
      lon: 2.1682,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_eixample',
      name: 'Eixample',
      aliases: ['eixample', "l'eixample", 'the eixample', 'ensanche'],
      lat: 41.3917,
      lon: 2.1649,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_gracia',
      name: 'Gràcia',
      aliases: ['gracia', 'vila de gracia'],
      lat: 41.4025,
      lon: 2.1566,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_poblenou',
      name: 'Poblenou',
      aliases: ['poblenou', 'poble nou', 'el poblenou'],
      lat: 41.4005,
      lon: 2.2015,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_poblesec',
      name: 'Poble-sec',
      aliases: ['poble sec', 'el poble sec'],
      lat: 41.374,
      lon: 2.16,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_santantoni',
      name: 'Sant Antoni',
      aliases: ['sant antoni'],
      lat: 41.3784,
      lon: 2.1612,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'bcn_razzmatazz',
      name: 'Razzmatazz',
      aliases: ['razzmatazz', 'razz'],
      lat: 41.3976,
      lon: 2.1911,
      kind: 'nightlife',
      inCity: true,
    },
    {
      id: 'bcn_apolo',
      name: 'Sala Apolo',
      aliases: ['sala apolo', 'apolo'],
      lat: 41.3744,
      lon: 2.1695,
      kind: 'nightlife',
      inCity: true,
    },
  ],
  source: 'AMB 2026 taxi tariff and Uber/Cabify/FREENOW city pages, via research/action-links.md',
  readOn: '2026-12-18',
};

export const LISBON_RIDES: CityRides = {
  id: 'lisbon',
  countryCode: 'PT',
  cities: ['lisbon', 'lisboa'],
  name: 'Lisbon',
  currency: 'EUR',
  timeZone: 'Europe/Lisbon',
  apps: ['Uber', 'Bolt', 'FREENOW'],
  airportFixed: { lowMinor: 1600, highMinor: 2300, since: '2026-10-15', sinceLabel: 'oct 2026' },
  centreId: 'lis_rossio',
  places: [
    {
      id: 'lis_airport',
      name: 'the airport',
      aliases: ['airport', 'lis', 'lisbon airport', 'humberto delgado airport'],
      lat: 38.7742,
      lon: -9.1342,
      kind: 'airport',
      inCity: true,
    },
    {
      id: 'lis_rossio',
      name: 'Rossio',
      // T-330 (QA Q28): "baixa" is its own entry, so the line names the area asked about
      aliases: ['rossio', 'centre', 'center', 'city centre', 'city center'],
      lat: 38.7139,
      lon: -9.1394,
      kind: 'centre',
      inCity: true,
    },
    {
      id: 'lis_baixa',
      name: 'Baixa',
      aliases: ['baixa', 'the baixa', 'baixa pombalina'],
      lat: 38.7105,
      lon: -9.1369,
      // the downtown, next to Rossio: with no start named, a ride there is "where from?"
      kind: 'centre',
      inCity: true,
    },
    {
      id: 'lis_chiado',
      name: 'Chiado',
      aliases: ['chiado'],
      lat: 38.7107,
      lon: -9.1424,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_graca',
      name: 'Graça',
      aliases: ['graca'],
      lat: 38.7166,
      lon: -9.1306,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_principe_real',
      name: 'Príncipe Real',
      aliases: ['principe real'],
      lat: 38.7166,
      lon: -9.1485,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_belem',
      name: 'Torre de Belém',
      aliases: ['belem', 'belem tower', 'torre de belem'],
      lat: 38.6916,
      lon: -9.216,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_alfama',
      name: 'Alfama',
      aliases: ['alfama'],
      lat: 38.7118,
      lon: -9.13,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_castelo',
      name: 'Castelo de São Jorge',
      aliases: ['castelo de sao jorge', 'sao jorge castle', 'the castle', 'castle'],
      lat: 38.7139,
      lon: -9.1335,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_lxfactory',
      name: 'LX Factory',
      aliases: ['lx factory'],
      lat: 38.7034,
      lon: -9.1784,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_timeout',
      name: 'Time Out Market',
      aliases: ['time out market', 'mercado da ribeira'],
      lat: 38.7069,
      lon: -9.1459,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_luz',
      name: 'Estádio da Luz',
      aliases: ['estadio da luz', 'benfica stadium'],
      lat: 38.7527,
      lon: -9.1847,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_oriente',
      name: 'Oriente station',
      aliases: ['oriente', 'oriente station', 'gare do oriente'],
      lat: 38.7678,
      lon: -9.099,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_santa_apolonia',
      name: 'Santa Apolónia station',
      aliases: ['santa apolonia', 'santa apolonia station'],
      lat: 38.7137,
      lon: -9.1225,
      kind: 'place',
      inCity: true,
    },
    {
      id: 'lis_pena',
      name: 'Palácio da Pena',
      aliases: ['pena palace', 'palacio da pena'],
      lat: 38.7876,
      lon: -9.3906,
      kind: 'place',
      inCity: false,
    },
  ],
  source: 'AMT airport fixed fares (Oct 2026) and Uber/Bolt/FREENOW, via research/action-links.md',
  readOn: '2026-12-18',
};

/** Every bundled city (two today). */
export const CITY_RIDES: readonly CityRides[] = [BARCELONA_RIDES, LISBON_RIDES];

/** Lowercase, no accents, straight apostrophes, single spaces. */
export function foldPlace(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The city entry for a trip, or undefined (country and city must both match). */
export function cityRidesFor(trip: {
  readonly countryCode: string;
  readonly city: string;
}): CityRides | undefined {
  const cc = trip.countryCode.trim().toUpperCase();
  const city = foldPlace(trip.city);
  return CITY_RIDES.find((c) => c.countryCode === cc && c.cities.includes(city));
}

/**
 * The offline geocoder: a lowercase place phrase from a parsed ride ask to a
 * bundled place, or undefined. Exact alias match only (a leading "the" is
 * optional); nothing is guessed.
 */
export function geocodeRidePlace(phrase: string, city: CityRides): RidePlace | undefined {
  const p = foldPlace(phrase).replace(/^the\s+/u, '');
  if (p.length === 0) return undefined;
  return city.places.find(
    (pl) =>
      pl.aliases.some((a) => a.replace(/^the\s+/u, '') === p) ||
      foldPlace(pl.name).replace(/^the\s+/u, '') === p,
  );
}

/** Straight-line distance in whole metres (haversine, mean Earth radius). */
export function straightMetres(
  a: Pick<RidePlace, 'lat' | 'lon'>,
  b: Pick<RidePlace, 'lat' | 'lon'>,
): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Road distance is longer than the straight line: the low end uses 1.3×
 * (research §1), the high end 1.6× (D-082), in tenths.
 */
export const ROAD_FACTOR_TENTHS = { low: 13, high: 16 } as const;

/**
 * `night`, `weekend` and `holiday` share the AMB night rate; Trav names
 * whichever it is. `unknown`: a weekday in day hours in a year the holiday
 * table does not cover, so Trav can't say which rate applies (r2 #6): the
 * range spans both and no period is named.
 */
export type RatePeriod = 'day' | 'night' | 'weekend' | 'holiday' | 'unknown';

/** Day of the week for a local date: 0 Sunday … 6 Saturday. */
function weekdayOfDate(d: IsoDate): number {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, day)).getUTCDay();
}

/** Easter Sunday (Gregorian, anonymous algorithm) as YYYY-MM-DD. */
export function easterSunday(year: number): IsoDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDays(d: IsoDate, n: number): IsoDate {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, day + n)).toISOString().slice(0, 10);
}

/**
 * Whether a local date is a holiday at the night rate: true, false, or
 * undefined when the national table does not cover the year (offline only:
 * the repo's static table, never a fetch).
 */
export function isTariffHoliday(
  date: IsoDate,
  countryCode: string,
  meter: Pick<MeterTariff, 'extraHolidays' | 'easterOffsets'>,
): boolean | undefined {
  const year = Number(date.slice(0, 4));
  const national = staticHolidaysFor(countryCode, year);
  if (national === undefined) return undefined;
  if (national.some((h) => h.nationwide && h.date === date)) return true;
  if (meter.extraHolidays.includes(date.slice(5))) return true;
  const easter = easterSunday(year);
  return meter.easterOffsets.some((o) => addDays(easter, o) === date);
}

/**
 * The AMB period at `now` (local): Saturday and Sunday weekend; weekday hours
 * outside 8:00 to 20:00 night; a holiday holiday; else day, or `unknown`
 * when the holiday table cannot say.
 */
export function ratePeriodAt(
  now: IsoDateTime,
  tz: TimeZone,
  meter: MeterTariff,
  countryCode: string,
): RatePeriod {
  const today = localDate(now, tz);
  const wd = weekdayOfDate(today);
  if (wd === 0 || wd === 6) return 'weekend';
  const h = localHour(now, tz);
  if (h < meter.dayStartHour || h >= meter.dayEndHour) return 'night';
  const holiday = isTariffHoliday(today, countryCode, meter);
  return holiday === undefined ? 'unknown' : holiday ? 'holiday' : 'day';
}

export interface TaxiEstimate {
  /** Whole euros, in minor units, low ≤ high. */
  readonly lowMinor: number;
  readonly highMinor: number;
  readonly currency: 'EUR';
  /** Metered estimate (Barcelona) or the airport fixed fares (Lisbon). */
  readonly basis: 'meter' | 'airport_fixed';
  readonly period?: RatePeriod;
}

/**
 * A metered estimate from `from` to `to` at `now`, or undefined when the
 * tariff is not valid that local date or the two points are the same.
 * Integer cents: flag fall + road km × rate (+ airport supplement), with
 * the airport minimum for a ride from the airport; then the low end is
 * rounded down and the high end up to whole euros.
 */
export function meterEstimate(
  from: RidePlace,
  to: RidePlace,
  now: IsoDateTime,
  city: CityRides,
): TaxiEstimate | undefined {
  const meter = city.meter;
  if (meter === undefined || from.id === to.id) return undefined;
  if (!meterValidAt(now, city)) return undefined;
  const period = ratePeriodAt(now, city.timeZone, meter, city.countryCode);
  const lowPerKm =
    period === 'day' || period === 'unknown' ? meter.dayPerKmMinor : meter.nightPerKmMinor;
  const highPerKm = period === 'day' ? meter.dayPerKmMinor : meter.nightPerKmMinor;
  const metres = straightMetres(from, to);
  const airport = from.kind === 'airport' || to.kind === 'airport';
  const fare = (tenths: number, perKm: number): number => {
    let c =
      meter.flagFallMinor +
      Math.round((metres * tenths * perKm) / 10_000) +
      (airport ? meter.airportSupplementMinor : 0);
    if (from.kind === 'airport') c = Math.max(c, meter.airportMinimumMinor);
    return c;
  };
  const low = Math.floor(fare(ROAD_FACTOR_TENTHS.low, lowPerKm) / 100) * 100;
  const high = Math.ceil(fare(ROAD_FACTOR_TENTHS.high, highPerKm) / 100) * 100;
  return {
    lowMinor: low,
    highMinor: Math.max(low, high),
    currency: city.currency,
    basis: 'meter',
    period,
  };
}

/**
 * Lisbon: the airport fixed-fare range for a ride from the airport to a place
 * in the city, from the date they started; otherwise undefined.
 */
export function airportFixedEstimate(
  from: RidePlace,
  to: RidePlace,
  now: IsoDateTime,
  city: CityRides,
): TaxiEstimate | undefined {
  const f = city.airportFixed;
  if (f === undefined || from.kind !== 'airport' || to.kind === 'airport' || !to.inCity)
    return undefined;
  if (localDate(now, city.timeZone) < f.since) return undefined;
  return {
    lowMinor: f.lowMinor,
    highMinor: f.highMinor,
    currency: city.currency,
    basis: 'airport_fixed',
  };
}

/** The estimate for a leg in a city, whichever basis applies, or undefined. */
export function taxiEstimate(
  from: RidePlace,
  to: RidePlace,
  now: IsoDateTime,
  city: CityRides,
): TaxiEstimate | undefined {
  return meterEstimate(from, to, now, city) ?? airportFixedEstimate(from, to, now, city);
}

/** Whether the city's meter tariff is valid on `now`'s local date (r2 #2). */
export function meterValidAt(now: IsoDateTime, city: CityRides): boolean {
  const m = city.meter;
  if (m === undefined) return false;
  const today = localDate(now, city.timeZone);
  return today >= m.validFrom && today <= m.validTo;
}

/** The city's centre entry (where an estimate starts when no start is named). */
export function centreOf(city: CityRides): RidePlace {
  return city.places.find((p) => p.id === city.centreId)!;
}
