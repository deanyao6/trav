/**
 * T-276 r2 item 4: original asks another part of Trav owns. An answer to
 * Trav's question after one of these is never read as a place answer
 * (`placeAnswerGateText`), whatever the search gate says of the ask: the
 * ledger (balances), a booking or ticket ask, and the rule-answered asks
 * (weather, public holidays, ride fares, the essentials table: emergency
 * numbers, tipping, plugs; r3: the T-243 tickets turn, where tickets are
 * sold and what they cost). A nearest-place ask ("where's the nearest
 * pharmacy?") is not owned here: with search on it is the search turn's
 * (T-271). Pure rules, no model call.
 */
import { parseBalanceAsk } from '../balances/ask.js';
import { isBookingAsk } from '../booking/disabled.js';
import { parseBookingRequest } from '../booking/request.js';
import { essentialsAskOf, essentialsFor } from '../essentials/index.js';
import { holidayAskFor } from '../holidays/index.js';
import { bundledVenueIndex } from '../model/offline/asks.js';
import { fareTableFor, rideAskFor } from '../rides/index.js';
import { parseTicketForMe } from '../roster/index.js';
import { ticketsInfoAsk } from '../tickets/ask.js';
import { weatherAskFor } from '../weather/index.js';

export interface PlaceAskOwnerContext {
  /** The trip's city ('' with no trip). */
  readonly city: string;
  /** The trip's country code, for the essentials table (undefined with no trip). */
  readonly countryCode?: string;
  /** The asker's display name (the booking reader's "me"). */
  readonly senderName: string;
  readonly memberNames: readonly string[];
}

/** True when `ask` belongs to the ledger, a booking flow or a rule-made answer. */
export function placeAskOwnedElsewhere(ask: string, ctx: PlaceAskOwnerContext): boolean {
  const { city, memberNames } = ctx;
  if (parseBalanceAsk(ask) !== undefined) return true;
  if (
    isBookingAsk(ask) ||
    parseBookingRequest(ask, bundledVenueIndex(), ctx.senderName, { roster: memberNames }) !==
      undefined ||
    parseTicketForMe(ask) !== undefined ||
    ticketsInfoAsk(ask) // r3 (B.a): T-243's tickets turn
  )
    return true;
  if (weatherAskFor(ask, { city, memberNames }) !== undefined) return true;
  if (holidayAskFor(ask, city) !== undefined) return true;
  if (rideAskFor(ask, memberNames) !== undefined) return true;
  const country = ctx.countryCode === undefined ? undefined : essentialsFor(ctx.countryCode);
  const places = [city, ...(country === undefined ? [] : [country.name, ...country.aliases])];
  const essentials = essentialsAskOf(ask, places, memberNames);
  return essentials !== undefined && essentials.topic !== 'nearest';
}

/** What `tripPlaceNames` reads: the trip and its activities. */
export interface TripPlaceSource {
  readonly city: string;
  readonly countryCode?: string;
  readonly activities: readonly {
    readonly name: string;
    readonly venue?: string;
    readonly address?: string;
  }[];
}

/**
 * T-276 r3 (A1): the trip's own place names, the evidence a bare answer
 * ("provo", "chalk sound", "grace bay") needs to be read as a place: the
 * trip city; the country's name and aliases (essentials table); each
 * activity's venue and address parts (activity names are plans, not
 * places, and are left out); the ride-fare table's island, cities, origin,
 * stops and their aliases, and the places it says cost more (T-245); the
 * bundled ticket inventory's venue names. Data only, never an instruction.
 */
export function tripPlaceNames(src: TripPlaceSource): string[] {
  const out: string[] = [src.city];
  const country = src.countryCode === undefined ? undefined : essentialsFor(src.countryCode);
  if (country !== undefined) out.push(country.name, ...country.aliases);
  for (const a of src.activities) {
    if (a.venue !== undefined) out.push(a.venue);
    if (a.address !== undefined) out.push(...a.address.split(','));
  }
  const fares =
    src.countryCode === undefined
      ? undefined
      : fareTableFor({ countryCode: src.countryCode, city: src.city });
  if (fares !== undefined) {
    out.push(fares.area, ...fares.cities, fares.origin.name, ...fares.origin.aliases);
    for (const r of fares.routes) out.push(r.name, ...r.aliases);
    out.push(...fares.costsMore);
  }
  for (const v of bundledVenueIndex().venues) out.push(v.key);
  return [...new Set(out.map((s) => s.trim()).filter((s) => s.length > 0))];
}
