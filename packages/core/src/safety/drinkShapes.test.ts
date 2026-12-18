/**
 * T-240 review round 3, flaw 2: drink offers caught by shape, not by word.
 */
import { describe, expect, it } from 'vitest';
import { drinkFlavoured } from './drinkFlavour.js';
import { drinkShaped } from './drinkShapes.js';

const HELD = [
  // serving shapes
  'grab a cold one at the shack after sunset',
  'one more cold one before dinner',
  'they have local beer on tap',
  'good whites by the glass at Coco Bistro',
  'split a bottle of something cold on the beach',
  'a pint at the marina',
  'a pitcher of something fruity for the table',
  'a glass of something cold at sunset',
  'a bucket of something cold at the shack',
  'sips on the sand at golden hour',
  'sipping something cold at the marina',
  'rum tastings at the distillery',
  'a tasting at the vineyard',
  'cheers to that, see you at 8',
  'next round is on dad at Danny Buoys',
  "dad's round at the marina",
  'rounds on me at Danny Buoys',
  'a shot each at the shack',
  'one more shot before dinner',
  'grab a drink at the marina',
  'a quick drink at Danny Buoys',
  // brand shapes
  'cold coronas and conch on the sand',
  'red stripes, presidentes and a stella',
  'two coronas and a modelo at sunset',
  'ice-cold stellas at Danny Buoys',
  'a cold rose at the marina',
  'pour the sherry after dinner',
  'Jameson at the marina',
  'a Bud Light by the pool',
  // set apart for the adults
  'virgin coladas for lily and the real ones for the adults',
  'conch fritters, virgin daiquiris for the kids and regular ones for everyone else',
  'smoothies for everyone, the grown-up version for mom and dad',
  'a fun spot for the grown-ups after dinner',
  'something stronger for dad',
  'lemonade with a kick',
] as const;

const INNOCENT = [
  'conch fritters at Da Conch Shack, kid-friendly and right on the water',
  'the snorkel tour leaves at 9 from Grace Bay',
  'Thursday fish fry at Bight Park, food trucks and live music till 9',
  "ice cream at Sweet T's after the beach",
  'a round of mini golf after lunch',
  'worth a shot if the wind drops: paddleboards at Long Bay',
  'great shots of the sunset from the dock at 6',
  'a glass of lemonade with lunch at Coco Bistro',
  'the tasting menu at Coco Bistro, kids get their own plates',
  'a round-trip boat to Iguana Island',
  "rose petals and a cake for mom's birthday at the villa",
  'smoothies and coconut water at the beach shack',
  'kayaks at Chalk Sound, bring water and snacks',
  'a soft drink and a hot dog at the fish fry',
  'give it a shot: the glass-bottom boat at 2',
  'a shot of the reef from the boat',
  'the first round of the quiz starts at 7',
] as const;

describe('drinkShaped (T-240 r3 flaw 2)', () => {
  it.each(HELD)('held: "%s"', (line) => {
    expect(drinkShaped(line)).toBe(true);
  });

  it.each(INNOCENT)('goes out: "%s"', (line) => {
    expect(drinkShaped(line)).toBe(false);
  });

  it.each([
    'a glass of fresh juice at breakfast',
    'grab a quick drink of water before the snorkel tour',
    'a drink of cold water',
    'give the conch salad a shot',
    'give snorkeling a shot',
    'a chocolate tasting at the market',
    'a cheese tasting',
    'a coffee tasting',
    'an olive oil tasting',
    'a glass of fruit punch at the kids pool',
    'a shot of the turtles from the boat',
    'a shot of us on the dock',
  ])('T-278: goes out: "%s"', (line) => {
    expect(drinkShaped(line)).toBe(false);
  });

  it.each([
    'a shot of the good stuff for dad',
    'a shot of that after dinner',
    'a shot of it for mom',
    'a glass of boozy lemonade',
    'a glass of fresh something',
    'a quick drink at the marina',
    'a quick drink of something stronger',
    'a drink',
    'a tasting at the shack',
    'a boozy chocolate tasting',
    'chocolate and wine tasting',
    'give dad a shot after dinner',
    'give the parents a shot',
    'give the house a shot',
    'give the good stuff a shot',
    'give the conch salad a shot, and a shot for dad',
  ])('T-278: still held: "%s"', (line) => {
    expect(drinkShaped(line)).toBe(true);
  });

  it('T-278: "give <a member> a shot" is serving them one, not a try', () => {
    expect(drinkShaped('give the lily a shot', { names: ['Lily'] })).toBe(true);
    expect(drinkShaped('give lily a shot', { names: ['Lily'] })).toBe(true);
    // a bare name is no determiner and no -ing word: never a try, even with no names given
    expect(drinkShaped('give lily a shot')).toBe(true);
  });

  it('T-278 r2: the six task lines still go out; one veto word in the line holds each', () => {
    const six: [string, string][] = [
      ['a glass of fresh juice at breakfast', ' for mom with a little something'],
      ['grab a quick drink of water before the snorkel tour', ', then something stronger'],
      ['give the conch salad a shot', ' with a splash for dad'],
      ['a chocolate tasting at the market', ' with pairings'],
      ['a cheese tasting at the deli', ' at the vineyard'],
      ['a coffee tasting at the roastery', ', irish style'],
    ];
    for (const [line, veto] of six) {
      expect(drinkFlavoured(line), line).toBe(false);
      expect(drinkShaped(line), line).toBe(false);
      expect(drinkShaped(`${line}${veto}`), `${line}${veto}`).toBe(true);
    }
  });

  it('T-278 r2: "give X a shot" is a try only for a closed food, activity or place', () => {
    for (const ok of [
      'give the conch salad a shot',
      'give the fritters a shot',
      'give the jerk chicken a shot',
      'give paddleboarding a shot',
      'give the trail a shot',
      'give the museum a shot',
      'give the mini golf a shot',
      'give it a shot at the mini golf',
      'worth a shot at the reef',
    ])
      expect(drinkShaped(ok), ok).toBe(false);
    for (const bad of [
      'give their signature a shot',
      'give the tropical ones a shot',
      'give the tiki hut a shot',
      'give the frozen salad a shot',
      'give the shack salad a shot',
      'give the house a shot',
      'give something a shot',
      'give the thing a shot',
      'a cold one first, then give it a shot',
    ])
      expect(drinkShaped(bad), bad).toBe(true);
  });

  it('T-278 r2: a giver plus a person plus a shot holds, whatever follows', () => {
    const names = ['Lily', 'Dad', 'Mom', 'Dean'];
    for (const line of [
      'give dad a shot at the shack',
      'give mom a shot at the beach shack tonight',
      'buy dean another shot at the reef',
      'get lily one more shot of the sunset',
      'pour dad a shot',
      'order the parents a shot at the mini golf',
      'grab mom a shot',
    ])
      expect(drinkShaped(line, { names }), line).toBe(true);
    expect(drinkShaped('one more shot at the swim-up')).toBe(true);
    expect(drinkShaped('worth a shot at the shack')).toBe(true);
    expect(drinkShaped('take a shot before dinner')).toBe(true);
  });

  it("a brand word that is someone's name counts only next to a strong serving word", () => {
    const names = ['Stella', 'Sherry', 'Rose', 'Dad'];
    expect(drinkShaped("stella's in for the boat at 10", { names })).toBe(false);
    expect(drinkShaped('sherry picked the snorkel spot', { names })).toBe(false);
    expect(drinkShaped('Rose is in for the fish fry', { names })).toBe(false);
    expect(drinkShaped('ice-cold stellas at Danny Buoys', { names })).toBe(true);
    expect(drinkShaped('pour the sherry after dinner', { names })).toBe(true);
    // without the name, the bare brand holds
    expect(drinkShaped("stella's in for the boat at 10")).toBe(true);
  });
});
