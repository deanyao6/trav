/**
 * T-271: the essentials reader, lines and table (pure). The loop and the
 * family rules are in `essentialsRuntime.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { safety } from '@trav/core';
import type { CountryEssentials } from './index.js';
import {
  ESSENTIALS,
  emergencySignal,
  urgentLine,
  asOfText,
  essentialsAskOf,
  essentialsFor,
  essentialsLine,
  essentialsReply,
} from './index.js';

const TC = { city: 'Providenciales', countryCode: 'TC' };
const PT = { city: 'Lisbon', countryCode: 'PT' };
const ES = { city: 'Barcelona', countryCode: 'ES' };
const NAMES = ['Dean', 'Dad', 'Mom', 'Lily'];
const off = (): boolean => false;
const on = (): boolean => true;

function reply(text: string, trip = TC, searchOffered = off) {
  return essentialsReply(text, { trip, memberNames: NAMES, searchOffered });
}

describe('the table', () => {
  it('has TC, PT and ES with every fact dated and a page to check it on', () => {
    for (const cc of ['TC', 'PT', 'ES']) {
      const c = essentialsFor(cc)!;
      expect(c).toBeDefined();
      for (const f of [c.emergency, c.tipping, c.plugs]) {
        expect(f).toBeDefined();
        expect(f!.asOf).toMatch(/^\d{4}-\d{2}$/u);
      }
      // r2 flaw 1: a page to check on for the emergency number and the plugs; tipping is notes only
      expect(c.emergency!.checkAt).toMatch(/ (?:site|page)$/u);
      expect(c.plugs!.checkAt).toBe('the IEC world plugs page');
      expect(c.tipping!.checkAt).toBeUndefined();
    }
    expect(essentialsFor('tc')?.name).toBe('Turks and Caicos');
    expect(essentialsFor('FR')).toBeUndefined();
    expect(essentialsFor('US')).toBeUndefined();
  });

  it('pins the facts (a change here must be checked by hand)', () => {
    const facts = ESSENTIALS.map((c) => [
      c.countryCode,
      c.emergency?.number,
      c.emergency?.alsoWorks,
      c.plugs?.types.join(''),
      c.plugs?.volts,
    ]);
    expect(facts).toEqual([
      ['TC', '911', '999', 'AB', 120],
      ['PT', '112', undefined, 'CF', 230],
      ['ES', '112', undefined, 'CF', 230],
    ]);
  });

  it('holds nothing about drinking, bars or nightlife', () => {
    const all = JSON.stringify(ESSENTIALS).toLowerCase();
    for (const w of [
      'drink',
      'alcohol',
      'beer',
      'wine',
      'rum',
      'cocktail',
      'bar',
      'club',
      'shot',
      'round',
      'punch',
      'nightlife',
      'legal age',
    ])
      expect(all).not.toMatch(new RegExp(`\\b${w}`, 'u'));
  });
});

describe('essentialsAskOf: whole-line templates', () => {
  const places = ['Providenciales', 'Turks and Caicos', 'tci', 'provo'];
  const yes: readonly [string, string][] = [
    ["@trav what's the emergency number?", 'emergency'],
    ['trav, what is the emergency number here', 'emergency'],
    ['@trav emergency number?', 'emergency'],
    ['@trav what number do we call in an emergency?', 'emergency'],
    ["@trav what's the number for an ambulance", 'emergency'],
    ['@trav who do we call in an emergency?', 'emergency'],
    ['@trav is it 911 here?', 'emergency'],
    ['@trav does 112 work here?', 'emergency'],
    ["@trav what's the emergency number in Turks and Caicos?", 'emergency'],
    ['@trav do we tip here?', 'tipping'],
    ['@trav should we tip at restaurants?', 'tipping'],
    ['@trav how much do we tip', 'tipping'],
    ['@trav how much to tip in provo?', 'tipping'],
    ['@trav is tipping expected here?', 'tipping'],
    ["@trav what's the tipping etiquette", 'tipping'],
    ['@trav tipping?', 'tipping'],
    ['@trav do we need to tip on the island?', 'tipping'],
    ['@trav what plugs do they use here?', 'plugs'],
    ['@trav do we need an adapter?', 'plugs'],
    ['@trav do i need a plug adapter in tci', 'plugs'],
    ["@trav what's the voltage", 'plugs'],
    ['@trav will our chargers work here?', 'plugs'],
    ['@trav plug type?', 'plugs'],
    ["@trav where's the nearest pharmacy?", 'nearest'],
    ['@trav nearest hospital?', 'nearest'],
    ['@trav is there a pharmacy nearby?', 'nearest'],
    ['@trav where can we find a doctor near the hotel', 'nearest'],
    ['@trav closest urgent care?', 'nearest'],
    // r2 flaw 4: "where's the <place>" without "nearest"
    ["@trav where's the hospital?", 'nearest'],
    ['@trav where is the pharmacy near the hotel', 'nearest'],
    ['@trav do we need an adapter here?', 'plugs'],
    // T-301 (QA Q15): whom a tip goes to, in general
    ['trav do we tip taxi drivers here?', 'tipping'],
    ['@trav should we tip cab drivers?', 'tipping'],
    ['@trav how much should we tip waiters here?', 'tipping'],
    ['@trav do we tip housekeeping', 'tipping'],
    ['@trav do i tip tour guides in tci?', 'tipping'],
  ];
  it.each(yes)('%s → %s', (text, topic) => {
    expect(essentialsAskOf(text, places, NAMES)?.topic).toBe(topic);
  });

  it('reads the place kind for a nearest ask', () => {
    expect(essentialsAskOf('@trav nearest chemist?', places)).toEqual({
      topic: 'nearest',
      place: 'pharmacy',
    });
    expect(essentialsAskOf('@trav closest emergency room', places)?.place).toBe('emergency room');
    expect(essentialsAskOf('@trav any clinics nearby?', places)?.place).toBe('clinic');
  });

  const no = [
    // anything around the template
    '@trav what plugs do they use here, and is it 120v?',
    '@trav i paid $40 for an adapter',
    '@trav do we tip the guide?',
    '@trav should we tip the driver $20?',
    '@trav how much should we tip for the boat trip?',
    '@trav do we tip at the club?',
    '@trav do we tip at the bar?',
    // T-301: one person on this trip, not the custom
    '@trav do we tip the driver?',
    '@trav do we tip the taxi driver?',
    '@trav should we tip our guide?',
    '@trav do we tip bartenders?',
    // a person
    '@trav does lily need an adapter?',
    "@trav what's dad's emergency number?",
    '@trav where is the nearest hospital for mom',
    // another place
    "@trav what's the emergency number in mexico?",
    '@trav do we tip in miami?',
    '@trav nearest pharmacy to grace bay?',
    // other numbers, other things
    '@trav is it 999 or 911?',
    '@trav is it 411 here?',
    '@trav where is the nearest beach?',
    "@trav where's the nearest bar?",
    '@trav where can we get sunscreen?',
    // r2 flaw 5: about this bill, not the custom
    '@trav is tipping included?',
    '@trav is tipping mandatory here?',
    '@trav is tipping required?',
    // r2: "where's the doctor?" may be someone they're waiting for
    "@trav where's the doctor?",
    '@trav outlets?',
    '@trav what are the outlets like here?',
    '@trav what time does the pharmacy close?',
    '@trav is the hospital open?',
    '@trav emergency!',
    '@trav tipping was 15% last night',
    '@trav remind me about tipping tomorrow',
    '@trav what should we do today?',
    '',
    '@trav',
  ];
  it.each(no)('not an essentials ask: %s', (text) => {
    expect(essentialsAskOf(text, places, NAMES)).toBeUndefined();
  });

  it('a long or multi-line message is never one', () => {
    expect(essentialsAskOf(`@trav ${'what '.repeat(30)}is the emergency number`)).toBeUndefined();
    expect(essentialsAskOf("@trav what's the emergency number?\nand plugs?")).toBeUndefined();
  });
});

describe('essentialsLine: the lines', () => {
  const lines = (cc: string): string[] => {
    const c = essentialsFor(cc)!;
    return [
      essentialsLine({ topic: 'emergency' }, c),
      essentialsLine({ topic: 'tipping' }, c),
      essentialsLine({ topic: 'plugs' }, c),
      essentialsLine({ topic: 'nearest', place: 'pharmacy' }, c),
      essentialsLine({ topic: 'nearest', place: 'hospital' }, c),
    ];
  };

  it('Turks and Caicos, exactly', () => {
    expect(lines('TC')).toEqual([
      'emergency in Turks and Caicos: call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026). the TCI police site lists it',
      "tipping in Turks and Caicos: restaurants often add a 10 to 15% service charge, so check the bill first. if there isn't one, about 15% is usual. taxi drivers: about 10 to 15% of the fare\nfrom my notes (dec 2026)",
      'plugs in Turks and Caicos: type A and B (the US kind), 120V. chargers marked 100-240V work fine\nfrom my notes (dec 2026). the IEC world plugs page lists it',
      "can't look up the nearest pharmacy from here. your host or the hotel front desk will know\nif it's urgent, call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026)",
      "if it's urgent, call 911 (999 works too) for police, ambulance or fire\ncan't look up the nearest hospital from here. your host or the hotel front desk will know\nfrom my notes (dec 2026)",
    ]);
  });

  it('Portugal and Spain, exactly', () => {
    expect(lines('PT').slice(0, 3)).toEqual([
      "emergency in Portugal: call 112 for police, ambulance or fire\nfrom my notes (dec 2026). the EU's 112 page lists it",
      'tipping in Portugal: not expected. 5 to 10% at a sit-down meal is a nice extra, and leaving the change is fine for coffee or a taxi\nfrom my notes (dec 2026)',
      'plugs in Portugal: type C and F (the European two-pin kind), 230V. chargers marked 100-240V work fine with a plug adapter\nfrom my notes (dec 2026). the IEC world plugs page lists it',
    ]);
    expect(lines('ES').slice(0, 3)).toEqual([
      "emergency in Spain: call 112 for police, ambulance or fire\nfrom my notes (dec 2026). the EU's 112 page lists it",
      'tipping in Spain: not expected. leaving the change, or 5 to 10% at a sit-down meal for good service, is plenty\nfrom my notes (dec 2026)',
      'plugs in Spain: type C and F (the European two-pin kind), 230V. chargers marked 100-240V work fine with a plug adapter\nfrom my notes (dec 2026). the IEC world plugs page lists it',
    ]);
  });

  it('every line passes the voice lint and says where it came from; the number opens every emergency line', () => {
    for (const cc of ['TC', 'PT', 'ES']) {
      const c = essentialsFor(cc)!;
      for (const l of lines(cc)) {
        const lint = safety.lintVoice(l, {
          kind: 'reply',
          properNouns: [c.name, 'Turks', 'Portugal', 'Spain'],
        });
        expect(lint.violations).toEqual([]);
        expect(l).toMatch(
          /(?:^|\n)(?:\d+ )?from my notes \(dec 2026\)(?:\. the .+ (?:site|page) lists it)?$/u,
        );
        expect(l).not.toMatch(/[!]/u);
      }
      expect(lines(cc)[0]).toMatch(
        new RegExp(`^emergency in ${c.name}: call ${c.emergency!.number}`, 'u'),
      );
      expect(lines(cc)[4]!.split('\n')[0]).toMatch(/^if it's urgent, call \d+/u);
    }
  });

  it('every line passes the outbound restricted-content check for a family group', () => {
    for (const cc of ['TC', 'PT', 'ES'])
      for (const l of lines(cc)) expect(safety.isRestrictedText(l)).toBe(false);
  });

  it("a fact the table doesn't have: says so and points to the front desk, invents nothing", () => {
    const bare: CountryEssentials = { countryCode: 'XX', name: 'Testland', aliases: [] };
    expect(essentialsLine({ topic: 'emergency' }, bare)).toBe(
      "don't have the emergency number for Testland in my notes. your host or the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'tipping' }, bare)).toBe(
      "don't have the tipping custom for Testland in my notes. your host or the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'plugs' }, bare)).toBe(
      "don't have the plug type for Testland in my notes. your host or the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'nearest', place: 'hospital' }, bare)).toBe(
      "can't look up the nearest hospital from here. your host or the hotel front desk will know",
    );
    for (const l of [
      essentialsLine({ topic: 'emergency' }, bare),
      essentialsLine({ topic: 'nearest', place: 'pharmacy' }, bare),
    ])
      expect(l).not.toMatch(/\d/u);
  });

  it('asOfText', () => {
    expect(asOfText('2026-12')).toBe('dec 2026');
    expect(asOfText('2027-01')).toBe('jan 2027');
    expect(asOfText('soon')).toBe('soon');
  });
});

describe('essentialsReply', () => {
  it('answers for the trip country, with a note', () => {
    expect(reply("@trav what's the emergency number?")).toEqual({
      kind: 'answer',
      text: expect.stringMatching(/^emergency in Turks and Caicos: call 911/u) as string,
      note: 'essentials:emergency',
    });
    expect(reply('@trav do we tip here?', PT)?.note).toBe('essentials:tipping');
    expect(reply('@trav do we need an adapter in barcelona?', ES)?.note).toBe('essentials:plugs');
    expect(reply('@trav closest urgent care?')?.note).toBe('essentials:nearest:urgent_care');
  });

  it('a country with no entry: never', () => {
    for (const cc of ['FR', 'US', 'GB', ''])
      expect(
        reply("@trav what's the emergency number?", { city: 'Paris', countryCode: cc }),
      ).toBeUndefined();
  });

  it('a nearest ask is left to a search turn that will run; the others never are', () => {
    expect(reply("@trav where's the nearest pharmacy?", TC, on)).toBeUndefined();
    expect(reply("@trav where's the nearest pharmacy?", TC, off)?.kind).toBe('answer');
    expect(reply("@trav where's the nearest pharmacy?", TC, off)?.note).toBe(
      'essentials:nearest:pharmacy',
    );
    expect(reply("@trav what's the emergency number?", TC, on)?.note).toBe('essentials:emergency');
  });

  it('only asks search when it is a nearest ask', () => {
    let asked = 0;
    const spy = (): boolean => {
      asked += 1;
      return false;
    };
    essentialsReply('@trav do we tip here?', { trip: TC, memberNames: NAMES, searchOffered: spy });
    essentialsReply('@trav hello', { trip: TC, memberNames: NAMES, searchOffered: spy });
    expect(asked).toBe(0);
  });

  it("another country's city is not here", () => {
    expect(reply('@trav do we tip in lisbon?', TC)).toBeUndefined();
    expect(reply('@trav do we tip in lisbon?', PT)?.note).toBe('essentials:tipping');
  });

  it('r2 flaw 2: a hospital-type ask left to search gets the number line first; a pharmacy does not', () => {
    for (const t of [
      "@trav where's the nearest hospital?",
      '@trav closest urgent care?',
      '@trav nearest clinic',
      "@trav where's the closest emergency room?",
      '@trav nearest doctor?',
    ])
      expect(reply(t, TC, on)).toEqual({
        kind: 'first',
        text: "if it's urgent, call 911 (999 works too) for police, ambulance or fire\nfrom my notes (dec 2026)",
        note: 'essentials:urgent_first',
      });
    expect(reply("@trav where's the nearest hospital?", PT, on)?.text).toBe(
      "if it's urgent, call 112 for police, ambulance or fire\nfrom my notes (dec 2026)",
    );
    expect(reply('@trav nearest pharmacy', TC, on)).toBeUndefined();
    // no emergency number in the table: nothing to send first
    const bare: CountryEssentials = { countryCode: 'XX', name: 'Testland', aliases: [] };
    expect(
      essentialsReply(
        '@trav nearest hospital?',
        { trip: { city: 'X', countryCode: 'XX' }, memberNames: NAMES, searchOffered: on },
        [bare],
      ),
    ).toBeUndefined();
    expect(urgentLine(bare)).toBeUndefined();
  });

  it('r2 flaw 4: a line that sounds like someone needs help: the number first, never the whole turn', () => {
    for (const t of [
      "@trav lily got stung, where's the hospital",
      '@trav someone is hurt',
      '@trav call 911',
      '@trav dad hurt himself on the rocks, what do we do',
      "@trav mom's having an allergic reaction",
      "@trav he can't breathe",
      '@trav we need an ambulance',
    ])
      expect(reply(t, TC)?.kind, t).toBe('first');
    for (const t of [
      '@trav that dinner bill hurt',
      '@trav that price stung',
      '@trav we are bleeding money on taxis',
      '@trav i paid $40 at the clinic, lily got stung',
      "@trav i can't breathe lol that sunset",
      '@trav my feelings are hurt you forgot me',
      '@trav what should we do today?',
    ])
      expect(reply(t, TC), t).toBeUndefined();
    // a country with no entry: nothing at all
    expect(reply('@trav someone is hurt', { city: 'Paris', countryCode: 'FR' })).toBeUndefined();
  });
});

describe('emergencySignal', () => {
  it('whole words and person-shaped phrasing only', () => {
    expect(emergencySignal('lily got stung by a jellyfish')).toBe(true);
    expect(emergencySignal('he is badly hurt')).toBe(true);
    expect(emergencySignal('she’s unconscious')).toBe(true);
    expect(emergencySignal('anyone have an epipen')).toBe(true);
    expect(emergencySignal('hurtful')).toBe(false);
    expect(emergencySignal('call 9111')).toBe(false);
    expect(emergencySignal('the stingrays were amazing')).toBe(false);
    expect(emergencySignal('ambulances everywhere haha')).toBe(false);
    expect(emergencySignal('')).toBe(false);
  });
});

describe('emergencySignal follow-ups (review of 409b430)', () => {
  it.each([
    'mom fainted',
    'he passed out',
    "dad fell and can't walk",
    "she's having trouble breathing",
    'we need a doctor',
    'lily hit her head',
    'henry cut his hand on the coral',
    'grandpa collapsed by the pool',
  ])('a family would type it: %s → the number line first', (t) => {
    expect(emergencySignal(t)).toBe(true);
    expect(reply(`@trav ${t}`, TC)?.kind).toBe('first');
  });

  it.each([
    'nobody got hurt, all good',
    'no one got stung',
    'he never fainted',
    'it was not an ambulance, just a tour bus',
    'henry is choking on his words',
    'we are drowning in receipts',
    "i can't breathe from laughing",
    'got stung by the resort fee',
    'i paid 80 for the epipen, split with everyone',
    'spent 40 at the pharmacy, lily got stung',
    'she cut her hair',
  ])('not an emergency: %s', (t) => {
    expect(emergencySignal(t)).toBe(false);
    expect(reply(`@trav ${t}`, TC)).toBeUndefined();
  });
});
