/**
 * T-226 (D-060): the trip's split style. `Trip.splitStyle` is the choice
 * (groups file or chat); trips stored before T-226, or never set, fall back
 * to the legacy `Trip.familyTab` flag. Every writer sets both together
 * (`withSplitStyle`), and every reader asks `isFamilyPot`.
 */
import type { SplitStyle, Trip } from '../domain/trip.js';

type StyleFields = Pick<Trip, 'familyTab'> & { readonly splitStyle?: SplitStyle | undefined };

/** The trip's split style: the chosen one, else `familyTab` (trips stored before T-226). */
export function splitStyleOf(trip: StyleFields): SplitStyle {
  if (trip.splitStyle === 'family' || trip.splitStyle === 'friends') return trip.splitStyle;
  return trip.familyTab ? 'family' : 'friends';
}

/** One pot (no balances, no settle-up): `splitStyleOf(trip) === 'family'`. */
export function isFamilyPot(trip: StyleFields | null | undefined): boolean {
  return trip !== null && trip !== undefined && splitStyleOf(trip) === 'family';
}

/** The trip with `style` set and `familyTab` kept equal to it (every writer goes through here). */
export function withSplitStyle<T extends Trip>(trip: T, style: SplitStyle): T {
  return { ...trip, splitStyle: style, familyTab: style === 'family' };
}
