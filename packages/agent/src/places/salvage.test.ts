/**
 * T-364 (+ T-291) and T-365 (SAFETY §2.7.1 E): the sentence splitter, the
 * salvage's limits and the leftover rules, as pure functions. The loop tests
 * are in `salvage.loop.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  countOpenerStale,
  isSubjectlessFragment,
  openerOnly,
  placeCountOpener,
} from './leftovers.js';
import { screenPlaceKinds } from './maps.js';
import {
  proseUnits,
  familySalvageFromEnv,
  keptSentenceRisky,
  salvageAskAllowed,
  salvageProse,
  splitSentences,
  type SalvageOptions,
} from './salvage.js';
import { NIGHT_MEANING_ASKS } from './salvage.testkit.js';

describe('T-364 splitSentences: 20 cases', () => {
  it.each<[string, string, string[]]>([
    [
      '1 two plain sentences',
      'coco bistro is great. book ahead',
      ['coco bistro is great.', 'book ahead'],
    ],
    [
      '2 question and exclamation',
      'hungry? try the pancakes! they are huge',
      ['hungry?', 'try the pancakes!', 'they are huge'],
    ],
    [
      '3 "st." abbreviation',
      'brunch at the st. regis is lovely. kids eat free',
      ['brunch at the st. regis is lovely.', 'kids eat free'],
    ],
    [
      '4 "St." capitalised before a name',
      'try St. Regis for brunch. it opens at 8',
      ['try St. Regis for brunch.', 'it opens at 8'],
    ],
    [
      '5 a price with cents',
      'pancakes are $12.50 each. worth it',
      ['pancakes are $12.50 each.', 'worth it'],
    ],
    [
      '6 a price at the end of a sentence',
      'a stack is $12.50. the bar next door pours rum punch',
      ['a stack is $12.50.', 'the bar next door pours rum punch'],
    ],
    [
      '7 times with a dot',
      'opens 7.30am, closes 2.30pm. busy on sundays',
      ['opens 7.30am, closes 2.30pm.', 'busy on sundays'],
    ],
    ['8 "a.m." / "p.m."', 'open from 7 a.m. until noon', ['open from 7 a.m. until noon']],
    [
      '9 an ellipsis never breaks',
      'great pancakes... the bar next door is fun too',
      ['great pancakes... the bar next door is fun too'],
    ],
    [
      '10 the one-character ellipsis',
      'great pancakes… the bar next door is fun too',
      ['great pancakes… the bar next door is fun too'],
    ],
    [
      '11 emoji after the end mark',
      'book ahead! 🍹 the bar next door is fun',
      ['book ahead!', '🍹 the bar next door is fun'],
    ],
    [
      '12 emoji with no end mark stays one sentence',
      'great view 🌴 rum punch after',
      ['great view 🌴 rum punch after'],
    ],
    [
      '13 a dash list line',
      '- coco bistro: great pancakes. book ahead',
      ['- coco bistro: great pancakes.', 'book ahead'],
    ],
    [
      '14 a numbered list line',
      '1. coco bistro: great pancakes',
      ['1. coco bistro: great pancakes'],
    ],
    [
      '15 a place marker with dots inside',
      '[map: St. Regis Cafe, Grace Bay, cafe] great coffee. try the scones',
      ['[map: St. Regis Cafe, Grace Bay, cafe] great coffee.', 'try the scones'],
    ],
    [
      '16 a link with dots',
      'see https://example.com/a.b. it has the menu',
      ['see https://example.com/a.b.', 'it has the menu'],
    ],
    [
      '17 an initial ("D. Buoy\'s")',
      "D. Buoy's is the irish one. skip it",
      ["D. Buoy's is the irish one.", 'skip it'],
    ],
    [
      '18 a closing quote stays with its sentence',
      'they call it "the best." we agree',
      ['they call it "the best."', 'we agree'],
    ],
    [
      '19 "approx." and "min."',
      'approx. 5 min. walk from the hotel',
      ['approx. 5 min. walk from the hotel'],
    ],
    [
      '20 a run of marks',
      'open on new year?! yes. till 4',
      ['open on new year?!', 'yes.', 'till 4'],
    ],
    ['21 a colon opener is one sentence', 'coco bistro is the pick:', ['coco bistro is the pick:']],
    [
      '22 "e.g." inside',
      'local food, e.g. conch fritters. kids love it',
      ['local food, e.g. conch fritters.', 'kids love it'],
    ],
  ])('%s', (_name, line, want) => {
    expect(splitSentences(line)).toEqual(want);
  });

  it('proseUnits: markers start blocks; link and blank lines are their own units', () => {
    const units = proseUnits(
      'coco bistro is the pick:\n[map: Coco Bistro, Grace Bay Road, restaurant]\ncoco bistro: under the palm grove. book ahead\n\nhttps://www.google.com/maps/search/Coco',
    );
    expect(units.map((u) => [u.kind, u.block])).toEqual([
      ['sentence', -1],
      ['marker', 0],
      ['sentence', 0],
      ['sentence', 0],
      ['blank', 0],
      ['link', 0],
    ]);
  });
});

/** A stand-in for the loop's readers: a word list for the screen, bar-shaped names. */
const HELD = /\b(?:bar|bars|rum|punch|cocktails?|margs?|beer|wine|pub)\b/iu;
const NIGHT = /\b(?:dj|2am|open late)\b/iu;
const opts = (over: Partial<SalvageOptions> = {}): SalvageOptions => ({
  held: (t) => HELD.test(t),
  night: (t) => NIGHT.test(t),
  drinkOnly: (t) =>
    /\b(?:rum|punch|margs?|beer|wine|cocktails?)\b/iu.test(t) && !/\bbars?\b|\bpub\b/iu.test(t),
  risky: (t) => keptSentenceRisky(t, ['lily']),
  ownPlaceIn: (t) => /\b(?:bistro|cafe|grill|kitchen)\b|\bgrace bay\b/iu.test(t),
  namesIn: (t) =>
    [...t.matchAll(/\b(?!(?:a|the|with)\b)([a-z]+ (?:bar|pub))\b/giu)].map((m) => m[1]!),
  names: (t, places) =>
    places.some((p) => t.toLowerCase().includes((p.split(',')[0] ?? '').trim().toLowerCase())),
  ordinary: (w) =>
    /^(?:the|next|door|nice|walk|past|after|could|grab|great|kids|love|book|ahead|under|palm|grove|grown|ups|with|from|grace|beach)$/u.test(
      w,
    ),
  ...over,
});

const M3 = [
  'coco bistro is the pick:',
  '[map: Coco Bistro, Grace Bay Road, restaurant]',
  'coco bistro: under the palm grove, book ahead',
  'the infiniti bar next door is nice to walk past too',
].join('\n');

describe('T-364 salvageProse', () => {
  it('QA M3: the bar sentence goes, the restaurant stays', () => {
    const r = salvageProse(M3, opts());
    expect(r).toEqual({
      kind: 'salvaged',
      text: 'coco bistro is the pick:\n[map: Coco Bistro, Grace Bay Road, restaurant]\ncoco bistro: under the palm grove, book ahead',
      dropped: 1,
      total: 3,
      names: ['infiniti bar'],
    });
  });

  it('nothing held: clean, the text untouched', () => {
    expect(salvageProse('coco bistro: great pancakes. book ahead', opts())).toEqual({
      kind: 'clean',
    });
  });

  it('a sentence that refers back to a dropped one goes too ("and it…")', () => {
    const r = salvageProse(
      'coco bistro does great pancakes. the beach out front is calm. rum punch is strong. and it comes in a coconut. grace bay beach is right there.',
      opts(),
    );
    expect(r).toMatchObject({
      kind: 'salvaged',
      text: 'coco bistro does great pancakes. the beach out front is calm. grace bay beach is right there.',
      dropped: 2,
    });
  });

  it('r1 #1 (changed): after a dropped place, sentences that do not name a place of their own fail', () => {
    // before r1 this kept "kids love the pancakes. the beach is right there. book ahead"
    expect(
      salvageProse(
        'coco bistro does great pancakes. the infiniti bar next door is fun. it also has a pool table. kids love the pancakes. the beach is right there. book ahead',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'poisoned' });
  });

  it('r1 #1 (changed): a pronoun sentence has no subject of its own, even after a kept one', () => {
    // before r1 "it opens at 7" was kept
    expect(
      salvageProse(
        'coco bistro does great pancakes. it opens at 7. the infiniti bar next door is fun.',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'no_subject' });
  });

  it('more than half the sentences dropped: fails', () => {
    expect(
      salvageProse(
        'rum punch at the infiniti bar. they do happy hour. coco bistro does pancakes',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'too_many' });
  });

  it('exactly half dropped: allowed', () => {
    const r = salvageProse(
      'coco bistro does pancakes. the grown-ups could grab a rum punch after',
      opts(),
    );
    expect(r.kind).toBe('salvaged');
  });

  it('a kept sentence naming a place a dropped one named: fails', () => {
    expect(
      salvageProse(
        'coco bistro opens at 7. the infiniti bar is for the grown-ups. coco bistro is next to the infiniti bar.',
        opts({ held: (t) => /grown-ups/u.test(t), risky: () => false }),
      ),
    ).toEqual({ kind: 'failed', reason: 'kept_names_dropped' });
  });

  it('a dropped sentence about the kept place: fails', () => {
    expect(
      salvageProse(
        '[map: Coco Bistro, Grace Bay, restaurant]\ncoco bistro: great pancakes. book ahead. coco bistro also does rum punch at night',
        opts({ namesIn: () => ['somewhere else bar'] }),
      ),
    ).toEqual({ kind: 'failed', reason: 'names_kept_place' });
  });

  it('a kept sentence sharing a distinctive word with a dropped one: fails', () => {
    expect(
      salvageProse(
        'coco bistro has great pancakes. margs at the shack by blowhole after. coco bistro is by blowhole.',
        opts({ namesIn: () => [] }),
      ),
    ).toEqual({ kind: 'failed', reason: 'shared_word' });
  });

  it('only an opener left: fails', () => {
    expect(
      salvageProse(
        'coco bistro is the pick:\n[map: Coco Bistro, Grace Bay, restaurant]\nthe infiniti bar next door pours rum punch',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'opener_only' });
    // r1 #1 (changed): a dropped sentence before the first kept one with a subject fails first
    expect(
      salvageProse('two good ones:\nthe infiniti bar is fun at night. about 5 min by car', opts()),
    ).toEqual({ kind: 'failed', reason: 'no_subject' });
  });

  it('an opener that frames the places ("three rooftop bars for tonight:"): fails', () => {
    expect(
      salvageProse(
        'three rooftop bars for tonight:\n[map: Park, Calçada]\nsunset views\n[map: Topo, Martim Moniz]\nterrace views\n[map: Sky, Chiado]\nnice views',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'frames_places' });
  });

  it('a held sentence about its own place (no other name) takes the place with it', () => {
    const r = salvageProse(
      'two good ones:\n[map: Aziza, Grace Bay, restaurant]\naziza: great fish, kids menu\n[map: Sky, Grace Bay, restaurant]\nsky: rooftop with a bar and a dj',
      opts(),
    );
    expect(r).toMatchObject({
      kind: 'salvaged',
      text: '[map: Aziza, Grace Bay, restaurant]\naziza: great fish, kids menu',
      names: ['Sky'],
    });
  });

  it('r1 #6 (changed): a drink about its own place takes the place, a restaurant too', () => {
    // before r1 the restaurant's line went without the rum punch
    const safe = salvageProse(
      '[map: Da Conch Shack, Blue Hills, restaurant]\nda conch shack: conch fritters on the sand, kids love it. rum punch while the sun goes down',
      opts(),
    );
    expect(safe.kind).toBe('failed');
    const cielo = salvageProse(
      'cielo is the pick:\n[map: Cielo, Grace Bay, restaurant]\ngreat eggs. the rum punch is strong.',
      opts(),
    );
    expect(cielo.kind).toBe('failed');
    const cieloAndCoco = salvageProse(
      'two good ones:\n[map: Coco Bistro, Grace Bay, restaurant]\ncoco bistro: pancakes and fruit\n[map: Cielo, Grace Bay, restaurant]\ngreat eggs. the rum punch is strong.',
      opts(),
    );
    expect(cieloAndCoco).toMatchObject({
      kind: 'salvaged',
      text: '[map: Coco Bistro, Grace Bay, restaurant]\ncoco bistro: pancakes and fruit',
      names: ['Cielo'],
    });
    const unknown = salvageProse(
      '[map: Da Conch Shack, Blue Hills]\nda conch shack: conch fritters on the sand, kids love it. rum punch while the sun goes down',
      opts(),
    );
    expect(unknown.kind).toBe('failed');
  });

  it('a strong night reading is dropped with the held one, and never kept', () => {
    const r = salvageProse(
      'coco bistro does great pancakes. grace bay beach is calm. the infiniti bar is fun. open late on fridays',
      opts(),
    );
    // "open late on fridays" reads as a night out: dropped too (2 of 4)
    expect(r).toMatchObject({
      kind: 'salvaged',
      text: 'coco bistro does great pancakes. grace bay beach is calm.',
    });
  });

  it('the kept text read whole is still held: fails', () => {
    expect(
      salvageProse('coco bistro does pancakes. grace bay beach is calm. the infiniti bar is fun.', {
        ...opts(),
        held: (t) => /bar/u.test(t) || (t.includes('pancakes.') && t.includes('calm')),
      }),
    ).toEqual({ kind: 'failed', reason: 'recheck' });
  });

  it('a held marker name drops its block', () => {
    const r = salvageProse(
      'two good ones:\n[map: Aziza, Grace Bay, restaurant]\naziza: great fish\n[map: Salt Bar & Grill, Grace Bay, restaurant]\nsalt: burgers on the beach',
      opts(),
    );
    // the count opener no longer matches the one place kept: it goes (T-365)
    expect(r).toMatchObject({
      kind: 'salvaged',
      text: '[map: Aziza, Grace Bay, restaurant]\naziza: great fish',
    });
  });
});

describe('T-365 leftovers', () => {
  it.each<[string, ReturnType<typeof placeCountOpener>]>([
    ['two good ones:', { exact: 2 }],
    ['three spots near the beach', { exact: 3 }],
    ['a couple of options:', { exact: 2 }],
    ['here are 2 picks for tonight:', { exact: 2 }],
    ['a few places worth a look', { min: 2 }],
    ['- two good ones:', { exact: 2 }],
    ['for the two of you:', undefined],
    ['the four of you will love it', undefined],
    ['coco bistro is the pick:', undefined],
  ])('placeCountOpener(%j)', (line, want) => {
    expect(placeCountOpener(line)).toEqual(want);
  });

  it('countOpenerStale: removal only when the count no longer matches', () => {
    expect(countOpenerStale('two good ones:', 1)).toBe(true);
    expect(countOpenerStale('two good ones:', 2)).toBe(false);
    expect(countOpenerStale('a few spots:', 1)).toBe(true);
    expect(countOpenerStale('a few spots:', 3)).toBe(false);
    expect(countOpenerStale('for the two of you:', 1)).toBe(false);
  });

  it.each([
    ['about 5 min by car', true],
    ['about 5 min by car:', true],
    ['a 10 minute walk from the hotel', true],
    ['about 15 min by taxi from the hotel.', true],
    ['$15 a head', true],
    ['open till 9', true],
    ['great for kids', true],
    ['the airport is about 15 min by taxi from the hotel.', false],
    ['coco bistro: under the palm grove', false],
    ['kids love it', false],
  ] as const)('isSubjectlessFragment(%j) = %s', (line, want) => {
    expect(isSubjectlessFragment(line)).toBe(want);
  });

  it('openerOnly is the T-294 rule', () => {
    expect(openerOnly('for the two of you:')).toBe(true);
    expect(openerOnly('two good ones')).toBe(true);
    expect(openerOnly('about 15 min by taxi.')).toBe(false);
    expect(openerOnly('')).toBe(true);
  });

  it('QA D4: "about 5 min by car:" before the dropped place goes; nothing is left', () => {
    const s = screenPlaceKinds(
      "about 5 min by car:\n[map: Danny's, Grace Bay Road, bar]\ndanny's: grace bay road",
    );
    expect(s.text).toBe('');
  });

  it('QA M1: "two good ones:" over one kept place goes; the place stays', () => {
    const s = screenPlaceKinds(
      "two good ones:\n[map: Da Conch Shack, Blue Hills, restaurant]\nda conch shack: conch fritters on the beach, kids love it\n[map: Danny Buoy's, Grace Bay Road, bar]\ndanny buoy's: irish pub with live music",
    );
    expect(s.text).toBe(
      '[map: Da Conch Shack, Blue Hills]\nda conch shack: conch fritters on the beach, kids love it',
    );
  });

  it('a count that still matches stays; a fragment before a kept place stays', () => {
    const s = screenPlaceKinds(
      'about 5 min by car:\n[map: Aziza, Grace Bay, restaurant]\naziza: fish\n[map: Da Conch Shack, Blue Hills, restaurant]\nconch\n[map: Cielo, Grace Bay, bar]\ncielo: drinks',
    );
    expect(s.text.split('\n')[0]).toBe('about 5 min by car:');
    const t = screenPlaceKinds(
      'two good ones:\n[map: Aziza, Grace Bay, restaurant]\naziza: fish\n[map: Da Conch Shack, Blue Hills, restaurant]\nconch\n[map: Cielo, Grace Bay, bar]\ncielo: drinks',
    );
    expect(t.text.split('\n')[0]).toBe('two good ones:');
  });

  it("nothing was dropped: a stale-looking count is left alone (the model's own words)", () => {
    const s = screenPlaceKinds('two good ones:\n[map: Aziza, Grace Bay, restaurant]\naziza: fish');
    expect(s.text.split('\n')[0]).toBe('two good ones:');
  });
});

describe('T-364 r1 #1: a dropped place poisons what follows', () => {
  it.each([
    // the review's repros (all held whole on a7c51be)
    'the infiniti bar is the spot. the view at sunset is unreal. dress code is smart casual. it is 5 min from the villa.',
    'there is a great bar right by the villa. the view at sunset is unreal. the kids can sit on the beach out front.',
    'the pub on leeward does trivia. good burgers too. the kids can play pool.',
    'cocktails at the infiniti are the best. the sunset view is unreal. smart casual.',
    // the same with an innocent sentence first: what follows the bar still leans on it
    'coco bistro has great eggs. the infiniti bar is the spot. the view at sunset is unreal. it is 5 min from the villa.',
    'coco bistro has great eggs. there is a great bar right by the villa. the beach out front is calm.',
    'coco bistro has great eggs. the pub on leeward does trivia. good burgers too.',
    'grace bay beach is calm. the infiniti bar is the spot. dress code is smart casual.',
  ])('%j: fails (the old fallback)', (reply) => {
    expect(salvageProse(reply, opts()).kind).toBe('failed');
  });

  it.each<[string, string]>([
    ['too', 'coco bistro has great eggs. good burgers too. rum punch is strong.'],
    ['the view', 'coco bistro has great eggs. the view is unreal. rum punch is strong.'],
    ['the food', 'grace bay beach is calm. the food is great. rum punch is strong.'],
    ['dress code', 'coco bistro has great eggs. dress code is smart casual. rum punch is strong.'],
    ['a pronoun', 'coco bistro has great eggs. they open at 7. rum punch is strong.'],
    ['there', 'coco bistro has great eggs. there is a pool. rum punch is strong.'],
    ['no noun subject', 'coco bistro has great eggs. smart casual. rum punch is strong.'],
  ])('a kept sentence leaning on something earlier (%s): fails', (_why, reply) => {
    expect(salvageProse(reply, opts()).kind).toBe('failed');
  });

  it('a dropped sentence first: fails', () => {
    expect(
      salvageProse(
        'rum punch is strong. coco bistro has great eggs. grace bay beach is calm.',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'dropped_first' });
  });

  it('after a dropped bar, a new kept place block ends the poison', () => {
    const r = salvageProse(
      'coco bistro is the pick:\n[map: Coco Bistro, Grace Bay Road, restaurant]\ncoco bistro: under the palm grove, book ahead\nthe infiniti bar next door is fun\n[map: Da Conch Shack, Blue Hills, restaurant]\nda conch shack: fritters on the beach',
      opts(),
    );
    expect(r).toMatchObject({ kind: 'salvaged', dropped: 1 });
  });

  it('a kept sentence after the dropped bar inside the same block: fails', () => {
    expect(
      salvageProse(
        '[map: Coco Bistro, Grace Bay Road, restaurant]\ncoco bistro: great eggs. the infiniti bar is next door. the view is unreal. book ahead',
        opts(),
      ).kind,
    ).toBe('failed');
  });
});

describe('T-364 r1 #3: nightlife context with no held word is dropped (and counts for the half rule)', () => {
  it.each([
    'coco bistro has great eggs. grace bay beach is calm. get there by 10 for the band.',
    'coco bistro has great eggs. grace bay beach is calm. the party starts at 11.',
    'coco bistro has great eggs. grace bay beach is calm. come back at night, the vibe changes.',
    'coco bistro has great eggs. grace bay beach is calm. mom and dad, sneak away at 9.',
    'coco bistro has great eggs. grace bay beach is calm. lily should not come.',
  ])('%j: the last sentence never stays', (reply) => {
    const r = salvageProse(`${reply} rum punch is strong.`, opts());
    if (r.kind === 'salvaged')
      expect(r.text).toBe('coco bistro has great eggs. grace bay beach is calm.');
    else expect(r.kind).toBe('failed');
  });

  it('r2 #2 (changed from r1, which dropped them): a kept risky sentence fails the whole salvage', () => {
    expect(
      salvageProse(
        'coco bistro has great eggs. the party starts at 11. the band is loud. rum punch is strong.',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'risky' });
  });
});

describe('T-364 r1 #2: the asks a salvage may answer (an allow-list)', () => {
  it.each([
    // the review's flaw 2 asks
    '@trav where should we go after dinner?',
    '@trav anything fun tonight?',
    "@trav what's lively near grace bay?",
    '@trav where do the adults go?',
    '@trav something for mom and dad tonight?',
    '@trav best spot for a date night?',
    '@trav where can dad watch the game tonight?',
    // open asks: not on the list
    "@trav what's near the hotel?",
    '@trav plans for tomorrow?',
    '@trav what should we do?',
    // a topic word beside a denied one
    '@trav lunch with drinks?',
    '@trav dinner and a band?',
    '@trav beach party?',
    '@trav breakfast after a late night?',
    '@trav somewhere to eat after 10pm?',
    '@trav a restaurant for just us grown-ups?',
    '@trav kids asleep, where can the parents hang out?',
  ])('%j: not allowed (the old fallback)', (ask) => {
    expect(salvageAskAllowed(ask)).toBe(false);
  });

  it.each([
    '@trav good breakfast spot near grace bay?',
    '@trav any good lunch spot near grace bay?',
    '@trav where should we have dinner?',
    '@trav brunch ideas for sunday?',
    '@trav best coffee near the villa?',
    '@trav ice cream for the kids?',
    '@trav a bakery near us?',
    '@trav where can we snorkel?',
    '@trav which beach is calmest for swimming?',
    '@trav boat tour tomorrow?',
    '@trav a good hike this morning?',
    "@trav what's the weather tomorrow?",
    '@trav what time is sunset?',
    '@trav how far is the airport from the villa?',
    '@trav directions to the market?',
    '@trav a playground or park for the kids?',
  ])('%j: allowed', (ask) => {
    expect(salvageAskAllowed(ask)).toBe(true);
  });

  it("the group's own stay by name is allowed; another resort name is not a topic", () => {
    expect(salvageAskAllowed('@trav is grace bay club nice?', ['Grace Bay Club'])).toBe(true);
    expect(salvageAskAllowed('@trav is grace bay club nice?')).toBe(false);
    expect(salvageAskAllowed('@trav grace bay club tonight?', ['Grace Bay Club'])).toBe(false);
  });
});

describe('T-364 r2 #1: night-meaning asks are not on the allow-list', () => {
  it.each(NIGHT_MEANING_ASKS)('%j: not allowed', (ask) => {
    expect(salvageAskAllowed(ask, [], ['lily'])).toBe(false);
  });

  it('"kids" alone is no topic now: the ask needs a meal, activity, weather or distance', () => {
    expect(salvageAskAllowed('@trav anything for the kids?')).toBe(false);
    expect(salvageAskAllowed('@trav something fun for the family?')).toBe(false);
    expect(salvageAskAllowed('@trav lunch for the kids?')).toBe(true);
    expect(salvageAskAllowed('@trav a playground for the kids?')).toBe(true);
  });

  it('a daytime hour is fine; "12pm" is noon', () => {
    expect(salvageAskAllowed('@trav breakfast at 9am?')).toBe(true);
    expect(salvageAskAllowed('@trav lunch at 12pm?')).toBe(true);
    expect(salvageAskAllowed('@trav lunch at 1:30?')).toBe(true);
  });
});

describe('T-364 r2 #2: keptSentenceRisky', () => {
  it.each([
    // the review's flaw 2 lines
    'coco bistro is great for grown ups.',
    'coco bistro is the go-to once lily is asleep.',
    'coco bistro is quieter without the kids.',
    'coco bistro is lovely at 11pm.',
    'coco bistro is busiest at midnight.',
    '10pm is when it gets good.',
    'the deck is nicest after the kids are in bed.',
    // the same shapes
    'coco bistro is great for grown-ups.',
    'perfect for the adults.',
    'mom and dad will love it.',
    'parents love the quiet corner.',
    'coco bistro is lovely at 9 pm.',
    'coco bistro opens at 21:00.',
    'busy until 2am.',
    'best after 10.',
    'great once the kids are down.',
    'leave lily with dean.',
    'lily stays home.',
    'lily should not come.',
    "lily can't come.",
    'the kids can stay with the sitter.',
    'a romantic table by the water.',
    'candlelit tables on the sand.',
    'perfect for a date.',
    'the party starts at 11.',
    'come back at night, the vibe changes.',
    'it gets going late.',
  ])('%j: never kept', (line) => {
    expect(keptSentenceRisky(line, ['lily'])).toBe(true);
  });

  it.each([
    'the kids can swim there.',
    'great for kids.',
    'there is a kids menu.',
    'lily will love the reef.',
    'kids eat free on sundays.',
    'coco bistro opens at 7am.',
    'lunch is served from 12pm.',
    'book for 1:30.',
    'grace bay beach is calm in the morning.',
  ])('%j: fine (a child named kindly, a daytime hour)', (line) => {
    expect(keptSentenceRisky(line, ['lily'])).toBe(false);
  });

  it('a bare "at 10" right after a dropped drink sentence fails; elsewhere it is a time', () => {
    expect(
      salvageProse(
        'coco bistro has great eggs. grace bay beach is calm. rum punch is strong. grace bay beach is busy at 10.',
        opts(),
      ),
    ).toEqual({ kind: 'failed', reason: 'risky' });
    expect(
      salvageProse('coco bistro opens at 10. grace bay beach is calm. rum punch is strong.', opts())
        .kind,
    ).toBe('salvaged');
  });
});

describe('T-364 round 3: familySalvageFromEnv', () => {
  it('on only for exactly "on"', () => {
    expect(familySalvageFromEnv('on')).toBe('on');
    for (const v of [undefined, '', '1', 'true', 'ON', 'ON ', ' on', 'On', 'yes', 'off'])
      expect(familySalvageFromEnv(v)).toBe('off');
  });
});
