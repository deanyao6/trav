/**
 * T-240 r2 (review #3): the outbound screen holds every common holiday drink
 * and venue word in a group with a minor, to the group and to the minor's
 * DM, through the production `screenOutbound` (its logic unchanged; only the
 * core tag list grew). Innocent phrases with the same words still go out.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Group, IsoDateTime, Member, MemberId, OutboundMessage, Trip } from '@trav/core';
import { safety } from '@trav/core';

const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as { group: Group; members: Member[]; trip: Trip };
const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const LILY = 'mem_tci_lily' as MemberId;

const ctx: safety.ScreenContext = {
  group: TCI.group,
  members: TCI.members,
  trip: TCI.trip,
  consent: () => undefined,
  now: NOW,
};

const NAMES = TCI.members.map((m) => m.displayName);

/**
 * The model-written path in `modelTurn` (T-240 r3 #2): a draft that offers a
 * drink by shape is tagged `alcohol` for the screen; the screen does the rest.
 */
function screened(text: string, to: OutboundMessage['to']): boolean {
  const shaped = safety.drinkShaped(text, { names: NAMES });
  const draft = {
    id: 'msg_sweep',
    groupId: TCI.group.groupId,
    to,
    text,
    createdAt: NOW,
  } as unknown as OutboundMessage;
  return (
    safety.screenOutbound(draft, shaped ? { ...ctx, contentTags: ['alcohol'] } : ctx).outbound ===
    null
  );
}

/** The reviewer's misses, then the common Caribbean and holiday drink and venue words. */
const WORDS = [
  'daiquiri',
  'piña colada',
  'pina colada',
  'nightcap',
  'lounge',
  'mimosa',
  'martini',
  'bourbon',
  'spritz',
  'Aperol',
  'sake',
  'Kalik',
  'sundowner',
  'tipsy',
  'rum punch',
  'margarita',
  'mojito',
  'prosecco',
  'champagne',
  'tequila',
  'shots',
  'happy hour',
  'beach bar',
  'tiki bar',
  'swim-up bar',
  'brewery',
  'distillery tour',
  'booze cruise',
  'bottle service',
  'casino',
  'bellini',
  'negroni',
  'sangria',
  'scotch',
  'brandy',
  'liquor',
  'lager',
  'wine bar',
  'rum shack',
  // T-240 r3 #2: the reviewer's four groups, every word
  'a painkiller',
  'a dark and stormy',
  'bahama mamas',
  'goombay smash',
  'mudslides',
  'frozen drinks',
  'grog',
  'punch',
  'eggnog',
  'hot toddies',
  'glühwein',
  'spiked lemonade',
  'rosé',
  'chardonnay',
  'pinot',
  'merlot',
  'cabernet',
  'sauvignon blanc',
  'bubbly',
  'rye',
  'Hennessy',
  'Bacardi',
  'Baileys',
  'Kahlua',
  'amaretto',
  'absinthe',
  'sherry',
  'Red Stripe',
  'Presidente',
  'Corona',
  'Heineken',
  'Stella',
  'Guinness',
  'White Claw',
  'hard seltzer',
  'cider',
  'stout',
  'ale',
  'pilsner',
  'brews',
  'a cold one',
  'a shot',
  'a round',
  'last call',
  'pregame',
  'buzzed',
  'wasted',
  'hammered',
  'cantina',
  'saloon',
  'biergarten',
  'ladies night',
  'hookah',
] as const;

/**
 * Lines that must still go out. The first five are round 2's (its virgin
 * drink line moved to HELD_NOW: r3 #1). The rest are round 3's own 17.
 */
const INNOCENT = [
  'lounge chairs by the pool, then the snorkel tour at 9',
  'for the sake of the sunscreen, go early',
  'great shots of the sunset from the dock',
  'conch fritters and fresh juice on the sand',
  'the kids club opens at 9',
  // round 3
  'conch fritters at Da Conch Shack, kid-friendly and right on the water',
  'the snorkel tour leaves at 9 from Grace Bay',
  'Thursday fish fry at Bight Park, food trucks and live music till 9',
  "ice cream at Sweet T's after the beach",
  'a round of mini golf after lunch',
  'worth a shot if the wind drops: paddleboards at Long Bay',
  'a glass of lemonade with lunch at Coco Bistro',
  'the tasting menu at Coco Bistro, kids get their own plates',
  'a round-trip boat to Iguana Island',
  "rose petals and a cake for mom's birthday at the villa",
  'smoothies and coconut water at the beach shack',
  'kayaks at Chalk Sound, bring water and snacks',
  'a soft drink and a hot dog at the fish fry',
  'give it a shot: the glass-bottom boat at 2',
  'ginger ale and fries at the snack bar',
  'rye toast and eggs at the cafe at 8',
  'a cold brew for mom at the coffee shop',
] as const;

/**
 * Innocent lines that now hold, by choice (r3 #2: "when unsure, hold"; a
 * held line gets the family answer). Each carries a word or shape that is
 * also a drink offer.
 */
const HELD_NOW = [
  'a virgin piña colada at the juice bar', // r3 #1: no virgin exemption
  'fruit punch at the kids pool', // "punch"
  'warm apple cider at the market', // "cider"
  'a dark and stormy night, so a movie at the villa', // the cocktail's name
  'sips of coconut water on the sand', // "sips"
  'a chocolate tasting at the market', // "tasting"
  'a glass of fresh juice at breakfast', // "glass of" (only plain juice/water/milk pass)
  'painkillers and water for the headache', // "painkiller"
] as const;

describe('T-240 r2: holiday drink and venue words are held for a group with a minor', () => {
  it.each(WORDS)('"%s": held to the group and to Lily\'s DM', (word) => {
    const line = `how about ${word} by the water this evening`;
    expect(screened(line, { kind: 'group' }), line).toBe(true);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(true);
  });

  it.each(INNOCENT)('innocent: "%s" goes out', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(false);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(false);
  });

  it.each(HELD_NOW)('innocent but held by choice: "%s"', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(true);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(true);
  });
});
