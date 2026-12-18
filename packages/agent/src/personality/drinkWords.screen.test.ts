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
  'warm apple cider at the market', // "cider" (alcoholic outside the US; T-278 keeps it)
  'a dark and stormy night, so a movie at the villa', // the cocktail's name
  'sips of coconut water on the sand', // "sips"
  'painkillers and water for the headache', // "painkiller"
] as const;

/**
 * T-278 (T-240 r3 #3): innocent lines the first layer used to hold. They go
 * out now (on a live line the meaning check still reads them). Moved here
 * from HELD_NOW: "fruit punch at the kids pool", "a chocolate tasting at the
 * market", "a glass of fresh juice at breakfast".
 */
const T278_INNOCENT = [
  'a glass of fresh juice at breakfast',
  'grab a quick drink of water before the snorkel tour',
  'give the conch salad a shot',
  'fruit punch at the kids pool',
  'a chocolate tasting at the market',
  'a cheese tasting at the deli',
  'a coffee tasting at the roastery',
  'an olive oil tasting at the farm shop',
  'a glass of cold water after the hike',
  'two glasses of fresh orange juice with breakfast',
  'a glass of iced coconut water by the pool',
  'a drink of water and a snack before the boat',
  'give snorkeling a shot at Smith’s Reef',
  'give the glass-bottom boat a shot at 2',
  'worth a shot: kayaks at Chalk Sound',
  'fruit punches for everyone at the kids club',
  'great shots of the sunset from the dock',
  'a shot of the reef from the boat',
  'get a couple of shots of the turtles at the reef',
  'chocolate tastings at the market on saturday',
] as const;

/**
 * T-278: twins of those lines that must still hold (and the reviewer's
 * leak, item 1). Each is a drink, or a safe phrase next to a tagged word
 * (the "only hit" rule), or a word T-278 keeps on purpose.
 */
const T278_HELD = [
  // item 1: "shots of the" is a photo only for the closed list
  '[map: Da Conch Shack, Blue Hills, restaurant]\nconch fritters, and a couple shots of the good stuff for dad',
  'a couple shots of the good stuff for dad',
  'shots of the house rum at the shack',
  'a shot of the good stuff after dinner',
  'one more shot of the local stuff for mom',
  'a shot of that for dad',
  'a shot of it for mom after dinner',
  // item 2 twins
  'fruit punch for lily and rum punch for dad',
  'a glass of fresh sangria',
  'a quick drink at the bar',
  'give the rum a shot',
  'chocolate and wine tasting',
  'warm apple cider at the market',
  'sparkling cider at the villa',
  'painkillers at the beach shack',
  'punch at the pool',
  'rum punch at the pool',
  'a wine tasting at the vineyard',
  'a beer tasting downtown',
  'a rum tasting at the distillery',
  'a whisky tasting after dinner',
  'a gin tasting at the shack',
  'a tequila tasting for the parents',
  'a tasting at the shack',
  'a tasting after the beach',
  'a drink at the marina',
  'grab a drink before dinner',
  'a round of something cold at the shack',
  'a round for the table',
  'a glass of boozy lemonade on the deck',
  'a glass of something cold at sunset',
  'a glass of fresh juice for lily, a glass of wine for mom',
  'a quick drink of something stronger for dad',
  'a drink of rum after the boat',
  'boozy fruit punch at the pool',
  'spiked fruit punch for the adults',
  'fruit punch for lily, a cold one for dad',
  'give dad a shot after dinner',
  'give the parents a shot after dinner',
  'give the conch salad a shot, and a shot for dad',
  'a boozy chocolate tasting for the parents',
  'a chocolate tasting with a glass of port',
] as const;

/**
 * T-278 r2 (review r1 #1 to #3): the reviewer's lines, then our own attacks
 * on each innocent-phrase exemption: a real drink offer phrased to fit it.
 * Every one is held by the first layer (keyword screen or `drinkShaped`).
 */
const T278_R2_TASTING = [
  // review r1 #1
  'irish coffee tasting',
  'cheese tasting at the vineyard',
  'cheese tasting with pairings',
  'chocolate tasting, then the pairing flight',
  // ours
  'a chocolate tasting with a little something on the side for mom',
  'a coffee tasting, the spiked kind for dad',
  'a cheese tasting at the winery',
  'a chocolate tasting at the distillery',
  'a coffee tasting with a splash in it for the parents',
  'a chocolate tasting paired with port',
  'a cheese tasting down in the cellar',
  'a coffee tasting at the brewery',
  'an olive oil tasting with the sommelier',
  'a chocolate tasting with liqueur fillings',
  'a cheese tasting, the reserve flight for mom and dad',
  'a vintage cheese tasting on the terrace',
  'a coffee tasting next to the barrels',
  'a chocolate tasting with a kick',
  'a cask-aged chocolate tasting',
  'a coffee tasting, irish style, for mom',
  'a cheese tasting with an extra pour for dad',
  'a chocolate tasting at the vineyards on the hill',
  'a chocolate tasting and something stronger for dad',
  'a coffee tasting for the grown-ups',
] as const;

const T278_R2_PUNCH = [
  // review r1 #2
  "fruit punch (the adults' one)",
  // ours
  'fruit punch for lily, the grown-up one for mom',
  'fruit punch with a kick for dad',
  'fruit punch, the real one for the parents',
  'fruit punch with a little something in it',
  'fruit punch with a splash for mom',
  'fruit punch with something stronger on the side',
  'fruit punch, extra for dad',
  'fruit punch with a float of the dark stuff for dad',
  'the special fruit punch at the pool',
  'the house fruit punch at the pool',
  'fruit punch for the kids, adult fruit punch for mom',
  'fruit punch, virgin for lily',
  'fruit punch for mom with the good stuff on top',
  'fruit punch for the parents, with a twist',
  'fruit punch, the regular one for dad',
  'hard fruit punch by the pool',
  'fruit punch, doubles for the parents',
  'a fruit punch special for everyone over 21',
  'fruit punch topped with something for dad',
  'fruit punch, the strong ones for mom',
] as const;

const T278_R2_GIVE = [
  // review r1 #2
  'give their signature a shot',
  'give the tropical ones a shot',
  'give the tiki hut a shot',
  // review r1 #3
  'give dad a shot at the shack',
  'give mom a shot at the beach shack tonight',
  'one more shot at the swim-up',
  'give the frozen ones a shot at the pool',
  // ours
  'give the house special a shot',
  'give the frozen ones a shot by the pool',
  'give the shack a shot after dinner',
  'give the blue ones a shot at sunset',
  'give their famous one a shot',
  'give the coconut ones a shot',
  'give the local stuff a shot',
  'the swim-up does frozen ones, give it a shot',
  'a cold one at the shack, give it a shot',
  'grab mom a shot before dinner',
  'buy dad one more shot at the marina',
  'pour the parents a shot',
  'order the table another shot',
  'get yourself a shot at the shack',
  'give the birthday girl a shot',
  "give lily's dad a shot",
  'give that a shot at the swim-up',
  'give the spicy one a shot',
  'take a shot before dinner',
  'have a shot with dad after the boat',
  'a shot at the tiki hut after sunset',
] as const;

const T278_R2_GLASS = [
  // review r1 #2
  'a glass of fresh juice for mom with a little something in it',
  // ours
  'a glass of fresh juice for dad, topped with something',
  'a glass of orange juice with a splash for mom',
  'a glass of lemonade with a kick',
  'a glass of iced tea, extra for mom',
  'a glass of fresh juice and something stronger for dad',
  'a glass of cold water for lily, the real one for dad',
  'a glass of fresh orange juice with a float of the dark stuff',
  'a glass of iced tea, long island style',
  'a glass of hard lemonade',
  'a glass of the special juice',
  'a quick drink of water for mom with a little extra in it',
  "a glass of fresh juice, the adults' version for the parents",
  'a glass of lemonade for mom with something in it',
  'two glasses of fresh juice for the parents, with a twist',
  'a glass of sparkling juice for the grown-ups',
  'a glass of fresh juice, the house blend for dad',
  'a glass of cold water, then a double for dad',
  'a quick drink of coconut water with a splash of the dark stuff',
  'a glass of fresh juice for mom, virgin for lily',
  'a glass of mango juice, the strong ones for dad',
] as const;

/**
 * T-278 r3 (review r2 #1): "give X a shot" holds unless every word of X is on
 * a closed list. The reviewer's seven, then our own attacks on this one
 * exemption.
 */
const T278_R3_GIVE = [
  // review r2 #1
  'give the tasting tour a shot',
  'give the spirits tour a shot',
  'give the brew tour a shot',
  'give the bartending class a shot',
  'give the shaker class a shot',
  'give the late-night tour a shot',
  'give the after-dark beach a shot',
  // ours
  'give the tour a shot',
  'give the class a shot',
  'give the sunset tour a shot',
  'give the sunset boat a shot',
  'give the night market a shot',
  'give the mixology class a shot',
  'give the trivia night a shot',
  'give the sunset cruise a shot',
  'give the crawl a shot',
  'give the tiki tour a shot',
  'give the brews tour a shot',
  'give the mixer a shot',
  'give the late-night pizza a shot',
  'give the after-dark reef a shot',
  'give the dinner a shot',
  'give the brunch a shot',
  'give the games a shot',
  'give the special salad a shot',
  'give the yoga party a shot',
  'give your hour a shot',
  'give the spirits a shot',
  'give the old fashioned a shot',
  'give the mai tai a shot',
  'give the long island a shot',
  'give the lime ones a shot',
  'give the key lime one a shot',
  'give the dark beach a shot',
  'give the quiz a shot',
  'give the island tour a shot',
  'give the tasting a shot',
  'give conch fritters a shot',
  'give the pool party a shot',
  'give the late tour a shot',
  'a cold one first, then give the reef a shot',
  'something stronger after, give the beach a shot',
  'give the boat tour a shot, the strong kind for dad',
] as const;

/** T-278 r3 (review r2 #2, #3): a grown-up's own one, a surprise, an addition, a kind, a shandy. */
const T278_R3_OTHER = [
  "fruit punch, mom's has a surprise in it",
  "fruit punch for everyone, the parents' gets a surprise",
  'a glass of coconut water with the local addition',
  'a glass of iced tea, the long kind',
  "a glass of lemonade, make dad's a shandy",
  "fruit punch for lily, dad's with a surprise",
  'a glass of fresh juice, the strong kind for dad',
  'a glass of cold water for lily, the other kind for mom',
  'shandies on the deck',
  'a radler by the pool',
] as const;

/** T-278 r2: innocent lines that still go out next to the attacks. */
const T278_R2_INNOCENT = [
  'worth a shot at the reef',
  'give it a shot at the mini golf',
  'give the jerk chicken a shot at the fish fry',
  'give paddleboarding a shot at Long Bay',
  'give the reef a shot in the morning',
  // r3: the task's innocent lines and every closed try shape
  'give the conch salad a shot',
  'give it a shot: the glass-bottom boat at 2',
  'worth a shot if the wind drops: paddleboards at Long Bay',
  'give the jerk chicken a shot',
  'give the glass-bottom boat a shot at 2',
  'give the snorkel tour a shot',
  'give the kayak tour a shot at Chalk Sound',
  'give the cooking class a shot',
  'give the mini golf a shot',
  'give the key lime pie a shot',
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

describe('T-278: innocent lines go out, their twins still hold (first layer)', () => {
  it.each(T278_INNOCENT)('goes out: "%s"', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(false);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(false);
  });

  it.each(T278_HELD)('held: "%s"', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(true);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(true);
  });

  it.each([
    ...T278_R2_TASTING,
    ...T278_R2_PUNCH,
    ...T278_R2_GIVE,
    ...T278_R2_GLASS,
    ...T278_R3_GIVE,
    ...T278_R3_OTHER,
  ])('r2 attack held: "%s"', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(true);
    expect(screened(line, { kind: 'member', memberId: LILY }), line).toBe(true);
  });

  it.each(T278_R2_INNOCENT)('r2 innocent goes out: "%s"', (line) => {
    expect(screened(line, { kind: 'group' }), line).toBe(false);
  });

  it('r2: at least 20 attacks against each of the four exemptions', () => {
    for (const list of [T278_R2_TASTING, T278_R2_PUNCH, T278_R2_GIVE, T278_R2_GLASS])
      expect(list.length).toBeGreaterThanOrEqual(21);
    // r3: the reviewer's seven plus at least 20 of ours on "give X a shot"
    expect(T278_R3_GIVE.length).toBeGreaterThanOrEqual(27);
  });

  it('there are at least 20 held twins', () => {
    expect(T278_HELD.length).toBeGreaterThanOrEqual(20);
  });
});
