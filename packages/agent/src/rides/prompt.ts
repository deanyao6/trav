/**
 * T-253: the model's ride rule (kept apart from the ask readers so the
 * prompt builder imports nothing but the fare table).
 */
import type { Trip } from '@trav/core';
import { fareTableFor } from './fares.js';

/**
 * The model's rule on a trip with a fare table (no figures: those come only
 * from the rule-made lines), or none.
 */
export function ridesPromptRules(trip: Pick<Trip, 'city' | 'countryCode'> | null): string[] {
  if (trip === null || fareTableFor(trip) === undefined) return [];
  return [
    "there is no Uber or Lyft here. rides are taxis with no meters that charge per person, or a rental car. you can't book, call or pay for a ride: never say a ride is booked, called or on its way, never give a taxi price yourself, and say to confirm the total with the driver.",
  ];
}
