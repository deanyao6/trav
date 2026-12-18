/**
 * T-260: the offline morning ideas on a rainy day lean indoors. The outdoor
 * lines (walks, parks, picnics, viewpoints, sunsets, the water) are dropped
 * and a few indoor ones go after what is left, so the group's own indoor
 * likes still come first. Undefined on a day that isn't rainy (or without a
 * forecast): the ideas are exactly what they were.
 */
import type { DayWeather } from '@trav/adapters';
import { isRainyDay } from './say.js';

const OUTDOOR =
  /\b(?:walk|walks|walked|wander|stroll|on foot|viewpoints?|views?|park|garden|picnic|outside|by the water|from the water|in the sun|sunset|sunrise|river|square at dusk|tram or a ferry|beach|hike|rooftops?|miradouros?|scenic)\b/iu;

const INDOOR: Readonly<Record<string, readonly string[]>> = {
  morning: ['a museum first thing, before the crowds', 'a covered market, then coffee'],
  'late morning': ['a museum first thing, before the crowds', 'a covered market, then coffee'],
  lunch: ['a long lunch indoors somewhere local', 'lunch at a food hall, pick and share'],
  afternoon: [
    'a museum or a gallery, whichever looks good',
    'a church or a cloister, cool and quiet',
    'a browse through a bookshop or a local shop',
  ],
  'late afternoon': ['a café with a window seat, then an early dinner'],
  evening: ['an early dinner somewhere local', 'a slow dinner indoors, then a taxi home'],
};

export function rainyDayFilter(
  weather: DayWeather | undefined,
):
  | (<T extends { readonly what: string; readonly when: string }>(
      candidates: readonly T[],
      slot: string,
      when: string,
    ) => (T | { readonly when: string; readonly what: string })[])
  | undefined {
  if (!isRainyDay(weather)) return undefined;
  return (candidates, slot, when) => [
    ...candidates.filter((c) => !OUTDOOR.test(c.what)),
    ...(INDOOR[slot] ?? []).map((what) => ({ when, what })),
  ];
}
