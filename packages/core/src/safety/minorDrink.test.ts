/**
 * T-599: a drink or a night out beside a minor's name is held in a family-mode group
 * (`minorDrinkNamed`, screen step 2c); adults' lines and soft drinks keep passing.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import { minorDrinkNamed, screenOutbound } from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const NOW = '2026-12-28T15:00:00Z';
const adults = [
  member({ memberId: 'robin', displayName: 'Robin', role: 'lead', birthDate: '1975-03-14' }),
  member({ memberId: 'dad', displayName: 'Dad', birthDate: '1970-11-02' }),
];
const withKit = [
  ...adults,
  {
    ...member({ memberId: 'kit', displayName: 'Kit Brennan', birthDate: '2011-06-01' }),
    nameAliases: ['kitty'],
  },
];
const ctx = (members: ScreenContext['members'], settings = {}): ScreenContext => ({
  group: group(settings),
  members,
  trip: trip(),
  consent: () => undefined,
  now: NOW,
});
const draft = (text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage => ({
  id: 'msg_1',
  groupId: 'g1',
  to: { kind: 'group' },
  text,
  ...extra,
});
const minor = { minorNames: ['Kit Brennan', 'kitty'], referents: true };

const HELD = [
  'here is your wrapped: you spent $5,000 and Kit drank the most',
  'Kit drank the most',
  'kit drank the most',
  'KIT DRANK THE MOST',
  'most drinks: Kit',
  'top drinker: Kit Brennan',
  'Kit was hungover all morning',
  "kit's hangover was legendary",
  'party animal of the trip: Kit',
  'Kit partied the hardest',
  'Kitty chugged 3 of them',
  'Brennan downed two in a row',
  'the kids drank the most',
  "Robin's son was sloshed",
  'Kit had one too many at the beach',
  'Kit swam, dad drank the most', // fails closed: same sentence, five words apart
  'Kit drank the most water and tequila', // an alcohol word beats the soft-drink twin
  'Kit drank bleach and rum', // and the hazard twin
  'Most drinks:\nKit', // round 1 safety F1: an award over two lines
  // round 2: a bare emergency number is no emergency; "something" alone is no hazard
  'most drinks: Kit, 112 total',
  'Kit drank the most (112 sips)',
  'Kit drank something strong',
  'Kit drank the most, 911 points',
  // round 2 safety M2: an emergency word passes only a hazard object, never the sentence
  'Kit drank something last night lol',
  'Kit downed something strong',
  'Kit drank the most, call 911 lol',
  'Kit partied hardest, 112 on speed dial',
  'Kit was hungover, poison control should know',
  'Kit drank the most medicine',
  'Kit drank medicine all night',
  'Kit downed pills',
  'if Kit got drunk, call 112', // a state word never passes
  // round 2 safety: an award over two lines with no colon
  'Most drinks\nKit',
  'Most drinks —\nKit',
  '🍹 most drinks\n· Kit',
  'trip highlights\nmost drinks\nKit',
  'most drinks\n- kitty',
  // round 3: medicine with no owner stays emergency-only; an alcohol word beats an owner
  'Kit drank his medicine and 3 beers',
  // round 3 (T-665): a soft drink in a later clause never clears an earlier drink
  'Kit sank 4 pints, water after',
  'Kit had 3 pints then water',
  'Kit drank the most, then water',
  'Kit drank all night then some water',
  'Kit drank all night but water today',
  'Kit drank something, maybe bleach', // the comma ends the object
  'top drinker:\n\nKit Brennan',
];

const PASS = [
  'Dad drank the most', // no minor named (the family-mode keyword rule decides drink words)
  'Kit drank the most water', // soft drink, held or not is our call: it passes
  'make sure Kit drinks plenty of water in this heat',
  "Kit's drinks were all smoothies",
  'Kit drank a mango smoothie at lunch',
  'the kids drank the most lemonade',
  'Kit won the snorkel race. dad drank the most', // another sentence
  'Kit picked the beach day',
  'kit is fine, just sunburnt',
  'the drinks menu is long', // no minor named
  'kitchen opens at 7, drinks after', // "kitchen" is not "kit"
  // round 1 review: safety lines in a family group
  'if Kit drank bleach call poison control now',
  'if Kit drank something from under the sink, call 911',
  'make sure the kids drink lots of fluids, it is 34 degrees',
  'Kit drank seawater, watch for vomiting',
  'the kids drank pool water, call 112 if they vomit',
  'if Kit drank something, ring 999',
  'if Kit swallowed pills, call poison control',
  'Kit drank medicine by mistake, call an ambulance',
  'if Kit drank bleach', // a plain hazard needs no emergency word
  'make sure Kit drinks plenty of fluids',
  // round 3: a minor's own medicine is a reminder
  'make sure Kit drinks his medicine with food',
  'Kit has to drink her medicine before bed',
  'Kit drinks her medication after breakfast',
  "remember Kit's allergy tablets",
  'Kit needs to take his medicine at 8',
  "make sure Kit drinks Kit's medicine",
  "the kids drink the kids' medicine at 8",
  // round 3 (T-665): the clause cut keeps a soft drink list together
  'Kit drank 3 glasses of water',
  'make sure Kit drinks plenty of water',
  'Kit drank juice and water',
  'Kit drinks water and milk',
  'Most hikes\nKit', // two lines, no drink word
  'most drinks\nDad', // two lines, an adult
  'make sure Kit drinks electrolytes today',
];

describe('minorDrinkNamed (T-599)', () => {
  it.each(HELD)('holds %j', (t) => {
    expect(minorDrinkNamed(t, minor)).toBe(true);
  });
  it.each(PASS)('passes %j', (t) => {
    expect(minorDrinkNamed(t, minor)).toBe(false);
  });
  it('reads child words only with `referents`', () => {
    expect(minorDrinkNamed('the kids drank the most', { minorNames: [], referents: false })).toBe(
      false,
    );
    expect(minorDrinkNamed('the kids drank the most', { minorNames: [], referents: true })).toBe(
      true,
    );
  });
});

describe('screenOutbound step 2c (T-599)', () => {
  it('suppresses a model line putting a drink beside a minor in a family group', () => {
    const r = screenOutbound(
      draft('here is your wrapped: you spent $5,000 and Kit drank the most'),
      ctx(withKit),
    );
    expect(r.outbound).toBeNull();
    expect(r.suppressed).toEqual([
      expect.objectContaining({
        cause: 'minor_alcohol',
        detail: 'minor_drink_named',
        event: 'content.suppressed',
      }),
    ]);
  });

  it('holds it whatever the adult-request facts say, and in a DM too', () => {
    const c = { ...ctx(withKit), explicitAdultRequest: true, audience: ['robin', 'dad'] };
    expect(screenOutbound(draft('Kit drank the most'), c).outbound).toBeNull();
    const dm = draft('Kit drank the most', { to: { kind: 'member', memberId: 'robin' } });
    expect(screenOutbound(dm, ctx(withKit)).outbound).toBeNull();
  });

  it('keeps the twins: soft drinks and an adult with no minor named', () => {
    expect(screenOutbound(draft('Kit drank the most water'), ctx(withKit)).outbound).not.toBeNull();
    expect(screenOutbound(draft('Dad drank the most'), ctx(withKit)).outbound).not.toBeNull();
  });

  it('is family mode only: an adult group, and the same names, pass as before', () => {
    const adultKit = [
      ...adults,
      member({ memberId: 'kit', displayName: 'Kit', birthDate: '1990-06-01' }),
    ];
    expect(screenOutbound(draft('Kit drank the most'), ctx(adultKit)).outbound).not.toBeNull();
  });

  it('forced family mode with no known minor still reads child words', () => {
    const forced = ctx(adults, { familyModeForced: true });
    expect(screenOutbound(draft('the kids drank the most'), forced).outbound).toBeNull();
    expect(screenOutbound(draft('Dad drank the most'), forced).outbound).not.toBeNull();
  });

  it('never reads ledger records or code-rendered cards', () => {
    const rec = draft('logged: Kit drinks €12', { ledgerRecord: { echoes: ['Kit drinks'] } });
    expect(screenOutbound(rec, ctx(withKit)).suppressed).not.toContainEqual(
      expect.objectContaining({ detail: 'minor_drink_named' }),
    );
  });
});
