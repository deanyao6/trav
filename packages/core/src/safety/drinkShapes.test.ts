/**
 * T-240 review round 3, flaw 2: drink offers caught by shape, not by word.
 */
import { describe, expect, it } from 'vitest';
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
