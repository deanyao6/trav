/**
 * T-253 (D-076): the bundled taxi fare table. ESTIMATES, not quotes.
 *
 * Every figure and rule here is copied from `research/action-links.md`
 * (sources read 2026-12-18), which took them from VisitTCI's Providenciales
 * taxi page (editor review 1 Sep 2026,
 * https://visittci.com/providenciales/getting-around/taxis) and its
 * ride-hailing page ("Uber and Lyft are not available in the Turks and
 * Caicos", editor review 8 Mar 2024). Nothing is invented: a leg the
 * research gives no figure for has no row, and Trav says it has no fare for
 * it. Taxis there have no meters and the statutory fares "are not always
 * adhered to", so every reply says to confirm the total with the driver.
 *
 * Refresh: re-read the VisitTCI page, update the rows and `asOf`, and keep
 * the tests in `rides.test.ts` in step.
 */

/** One listed leg: the shared fare for two people. */
export interface FareRoute {
  readonly id: string;
  /** How Trav names the destination ("Grace Bay"). */
  readonly name: string;
  /** Lowercase phrases a member may use for it. */
  readonly aliases: readonly string[];
  /** The listed fare for `partyListed` riders, in minor units of `currency`. */
  readonly listedMinor: number;
  /** Where the figure came from (research wording). */
  readonly sourceNote: string;
}

export interface FareTable {
  readonly countryCode: string;
  /** The island the table covers, as Trav says it. */
  readonly area: string;
  /** Lowercase trip cities the table covers ('' = a trip with no city set). */
  readonly cities: readonly string[];
  readonly currency: 'USD';
  /** The source's own date for the figures (editor review). */
  readonly asOf: string;
  /** How Trav says `asOf` in chat (VOICE §3.9 style). */
  readonly asOfLabel: string;
  /** When the research file read the source. */
  readonly readOn: string;
  readonly source: string;
  /** Uber and Lyft do not operate there. */
  readonly noRideHailing: true;
  /** The listed fares cover this many riders. */
  readonly partyListed: 2;
  /** Each rider past `partyListed` pays this fraction of the listed fare. */
  readonly extraRiderFraction: { readonly num: 1; readonly den: 2 };
  /** Children under this age ride free; this age and up pay the full fare. */
  readonly freeUnderAge: 2;
  /** All listed fares start here ("from the airport"). */
  readonly origin: { readonly name: string; readonly aliases: readonly string[] };
  readonly routes: readonly FareRoute[];
  /** Places the research names as costing more, with no figure. */
  readonly costsMore: readonly string[];
}

export const TCI_FARES: FareTable = {
  countryCode: 'TC',
  area: 'Provo',
  cities: ['providenciales', 'provo', 'grace bay', 'turks and caicos', 'turks & caicos', 'tci', ''],
  currency: 'USD',
  asOf: '2026-09-01',
  asOfLabel: 'sep 2026',
  readOn: '2026-12-18',
  source:
    'VisitTCI Providenciales taxi page (editor review 1 Sep 2026), via research/action-links.md §2',
  noRideHailing: true,
  partyListed: 2,
  extraRiderFraction: { num: 1, den: 2 },
  freeUnderAge: 2,
  origin: {
    name: 'airport',
    aliases: [
      'the airport',
      'airport',
      'pls',
      'the provo airport',
      'provo airport',
      'providenciales airport',
      'the providenciales airport',
    ],
  },
  routes: [
    {
      id: 'grace_bay',
      name: 'Grace Bay',
      aliases: [
        'grace bay',
        'the grace bay resorts',
        'grace bay resorts',
        'a grace bay resort',
        'our grace bay resort',
        // T-320: two of "most Grace Bay resorts" a family stays at (the source's row covers
        // them; the line still says "airport to Grace Bay")
        'grace bay club',
        'the grace bay club',
        'ocean club',
        'the ocean club',
        'ocean club west',
        'ocean club east',
        'ocean club resorts',
      ],
      listedMinor: 2800,
      sourceNote: 'airport to most Grace Bay resorts, two people: $28',
    },
    {
      id: 'turtle_cove',
      name: 'Turtle Cove',
      aliases: ['turtle cove'],
      listedMinor: 1600,
      sourceNote: 'airport to Turtle Cove, two people: $16',
    },
    {
      id: 'chalk_sound',
      name: 'Chalk Sound',
      aliases: ['chalk sound'],
      listedMinor: 3600,
      sourceNote: 'airport to Chalk Sound, two people: $36',
    },
    {
      id: 'blue_haven',
      name: 'Blue Haven',
      aliases: ['blue haven'],
      listedMinor: 4300,
      sourceNote: 'airport to Blue Haven, two people: $43',
    },
  ],
  costsMore: ['long bay', 'northwest point'],
};

/** Every bundled table (one today). */
export const FARE_TABLES: readonly FareTable[] = [TCI_FARES];

function fold(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/gu, ' ');
}

/**
 * The table for a trip, or undefined. The country must match, and the trip's
 * city must be one the table covers (a Grand Turk trip gets no Provo fares).
 */
export function fareTableFor(trip: {
  readonly countryCode: string;
  readonly city: string;
}): FareTable | undefined {
  const cc = trip.countryCode.trim().toUpperCase();
  const city = fold(trip.city);
  return FARE_TABLES.find((t) => t.countryCode === cc && t.cities.includes(city));
}
