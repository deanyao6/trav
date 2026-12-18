/**
 * T-276 r2 item 4: original asks another part of Trav owns. An answer to
 * Trav's question after one of these is never read as a place answer
 * (`placeAnswerGateText`), whatever the search gate says of the ask: the
 * ledger (balances), a booking or ticket ask, and the rule-answered asks
 * (weather, public holidays, ride fares, the essentials table: emergency
 * numbers, tipping, plugs). A nearest-place ask ("where's the nearest
 * pharmacy?") is not owned here: with search on it is the search turn's
 * (T-271). Pure rules, no model call.
 */
import { parseBalanceAsk } from '../balances/ask.js';
import { isBookingAsk } from '../booking/disabled.js';
import { parseBookingRequest } from '../booking/request.js';
import { essentialsAskOf, essentialsFor } from '../essentials/index.js';
import { holidayAskFor } from '../holidays/index.js';
import { bundledVenueIndex } from '../model/offline/asks.js';
import { rideAskFor } from '../rides/index.js';
import { parseTicketForMe } from '../roster/index.js';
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
    parseTicketForMe(ask) !== undefined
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
