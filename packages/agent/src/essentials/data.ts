/**
 * T-271: local essentials, hand-written and bundled (no network, no provider).
 *
 * Only facts we are sure of go in. A fact we are not sure of is left out:
 * Trav then says it doesn't have it and points to the host or the hotel
 * front desk. A wrong emergency number is worse than none. Every fact is
 * from Trav's own notes, said as such with the month it was written
 * (`asOf`, "YYYY-MM"), and, where there is one, the public page a member
 * can check it on (`checkAt`). Trav never consulted that page at run time,
 * and the line never says it did (T-271 r2).
 *
 * Nothing about drinking, drinking ages, bars or nightlife belongs here:
 * these lines go to groups with minors unchanged.
 *
 * A country with no entry gets no essentials answer at all (the turn it
 * always had). Add a country only with every fact checked.
 */

export interface SourcedFact {
  /** A public page that lists the fact, for a member to check ("the IEC world plugs page"). */
  readonly checkAt?: string;
  /** When the fact was written down, "YYYY-MM". */
  readonly asOf: string;
}

export interface EmergencyFact extends SourcedFact {
  /** The number to call, digits only. */
  readonly number: string;
  /** Another number that reaches the same service, digits only. */
  readonly alsoWorks?: string;
  /** What the number reaches, said after it ("police, ambulance or fire"). */
  readonly covers: string;
}

export interface TippingFact extends SourcedFact {
  /** The custom in one or two lowercase clauses, voice-ready. No drinks, no venues for adults only. */
  readonly custom: string;
}

export interface PlugFact extends SourcedFact {
  /** Plug letters as the IEC lists them. */
  readonly types: readonly string[];
  /** A plain description ("the US kind"). */
  readonly looks: string;
  /** Nominal mains voltage. */
  readonly volts: number;
}

export interface CountryEssentials {
  /** ISO 3166-1 alpha-2, upper case. */
  readonly countryCode: string;
  /** How the country is said in a line ("Turks and Caicos"). */
  readonly name: string;
  /** Lowercase names a member may use for it ("tci", "provo"), besides the trip's city and `name`. */
  readonly aliases: readonly string[];
  readonly emergency?: EmergencyFact;
  readonly tipping?: TippingFact;
  readonly plugs?: PlugFact;
}

const IEC = 'the IEC world plugs page';
const EU_112 = "the EU's 112 page";
const WRITTEN = '2026-12';

export const ESSENTIALS: readonly CountryEssentials[] = [
  {
    countryCode: 'TC',
    name: 'Turks and Caicos',
    aliases: ['turks and caicos', 'the turks and caicos', 'tci', 'provo', 'providenciales'],
    emergency: {
      number: '911',
      alsoWorks: '999',
      covers: 'police, ambulance or fire',
      checkAt: 'the TCI police site',
      asOf: WRITTEN,
    },
    tipping: {
      custom:
        "restaurants often add a 10 to 15% service charge, so check the bill first. if there isn't one, about 15% is usual. taxi drivers: about 10 to 15% of the fare",
      asOf: WRITTEN,
    },
    plugs: { types: ['A', 'B'], looks: 'the US kind', volts: 120, checkAt: IEC, asOf: WRITTEN },
  },
  {
    countryCode: 'PT',
    name: 'Portugal',
    aliases: ['portugal'],
    emergency: {
      number: '112',
      covers: 'police, ambulance or fire',
      checkAt: EU_112,
      asOf: WRITTEN,
    },
    tipping: {
      custom:
        'not expected. 5 to 10% at a sit-down meal is a nice extra, and leaving the change is fine for coffee or a taxi',
      asOf: WRITTEN,
    },
    plugs: {
      types: ['C', 'F'],
      looks: 'the European two-pin kind',
      volts: 230,
      checkAt: IEC,
      asOf: WRITTEN,
    },
  },
  {
    countryCode: 'ES',
    name: 'Spain',
    aliases: ['spain'],
    emergency: {
      number: '112',
      covers: 'police, ambulance or fire',
      checkAt: EU_112,
      asOf: WRITTEN,
    },
    tipping: {
      custom:
        'not expected. leaving the change, or 5 to 10% at a sit-down meal for good service, is plenty',
      asOf: WRITTEN,
    },
    plugs: {
      types: ['C', 'F'],
      looks: 'the European two-pin kind',
      volts: 230,
      checkAt: IEC,
      asOf: WRITTEN,
    },
  },
];

/** The entry for a trip's country, or undefined (no essentials answers there). */
export function essentialsFor(
  countryCode: string,
  table: readonly CountryEssentials[] = ESSENTIALS,
): CountryEssentials | undefined {
  const cc = countryCode.trim().toUpperCase();
  return table.find((c) => c.countryCode === cc);
}
