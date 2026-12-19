/**
 * T-320 (SAFETY §2.7.1 E): the group's own hotel is not a night out.
 *
 * In a family-mode group every ask-level night-out read (the rule-made family
 * refusal, the adults-only router, `askIsNightOut`, `askBlocksLinks`,
 * `nightlifeOrDrinkAsk`, the rides destination check, the SC-25 ask hold) and
 * the reply-side reads (the place split, links, name restore, the outbound
 * screen's keyword scan) run with benign place names blanked: the bundled
 * `BENIGN_PLACE_NAMES` for the trip's country (`restrictedVenues.ts`) and the
 * group's own lodging, taken from the trip:
 *  - activities marked `lodging` (their name and venue, never the address);
 *  - confirmed lodging bookings (the property name, `merchant`).
 * Each own name is vetted first (`maps.ts` `ownBenignStays`): two or more
 * words, not a listed restricted venue or an adults-only stay, nothing
 * bar-like once its club words are out. Pure reads of the store.
 */
import type { Stores, Trip } from '@trav/core';
import { ownBenignStays } from './maps.js';
import { benignNamesFor, replyBenignNames } from './restrictedVenues.js';

/** The trip's lodging names as the group knows them (activities and confirmed bookings). */
export function tripLodgingNames(
  group: Pick<Stores['group'], 'trips' | 'bookings'>,
  trip: Pick<Trip, 'tripId'> | null,
): string[] {
  if (trip === null) return [];
  const fromPlans = group.trips
    .listActivities(trip.tripId)
    .filter((a) => a.kind === 'lodging')
    .flatMap((a) => [a.name, a.venue ?? '']);
  const fromBookings = group.bookings
    .listByTrip(trip.tripId)
    .filter((b) => b.kind === 'lodging' && b.status === 'confirmed')
    .map((b) => b.merchant);
  return [...new Set([...fromPlans, ...fromBookings].filter((s) => s.trim().length > 0))];
}

/**
 * T-320: the trip's benign place names: the bundled `BENIGN_PLACE_NAMES` for
 * the trip's country (r1 #3: keyed like `RESTRICTED_VENUES`; no trip or no
 * country, none of them) and the group's own lodging names that are vetted
 * benign (`ownBenignStays`). The one list every ask-level and reply-level
 * read, the rides destination check and the screen are given.
 */
export function benignPlaceNamesOf(
  group: Pick<Stores['group'], 'trips' | 'bookings'>,
  trip: Pick<Trip, 'tripId' | 'countryCode'> | null,
): string[] {
  if (trip === null) return [];
  const country = trip.countryCode.trim().length > 0 ? trip.countryCode : undefined;
  return benignNamesFor(country, ownBenignStays(tripLodgingNames(group, trip)));
}

/**
 * The names the outbound screen leaves out of its keyword scan
 * (`safety.ScreenContext.benignPlaceNames`): ONLY the bundled, hand-vetted
 * resorts for the trip's country (T-320 r2 #1). Never the group's own stay:
 * its vetting is a word list, so a reply naming it ("Sunset Beach Club") still
 * faces the core scan and the meaning check, and one with "club" in it is
 * held. Never the bundled restaurants ("Mudjin Bar & Grill" in prose is read
 * as written). To have a hotel named in replies, add it to
 * `BENIGN_PLACE_NAMES` for its country.
 */
export function screenBenignNamesOf(trip: Pick<Trip, 'countryCode'> | null): string[] {
  if (trip === null) return [];
  const country = trip.countryCode.trim().length > 0 ? trip.countryCode : undefined;
  return replyBenignNames(benignNamesFor(country, []));
}
