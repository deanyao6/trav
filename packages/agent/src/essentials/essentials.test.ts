/**
 * T-271: the essentials reader, lines and table (pure). The loop and the
 * family rules are in `essentialsRuntime.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { safety } from '@trav/core';
import type { CountryEssentials } from './index.js';
import {
  ESSENTIALS,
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
  it('has TC, PT and ES with every fact sourced and dated', () => {
    for (const cc of ['TC', 'PT', 'ES']) {
      const c = essentialsFor(cc)!;
      expect(c).toBeDefined();
      for (const f of [c.emergency, c.tipping, c.plugs]) {
        expect(f).toBeDefined();
        expect(f!.source.length).toBeGreaterThan(0);
        expect(f!.asOf).toMatch(/^\d{4}-\d{2}$/u);
      }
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
      'emergency in Turks and Caicos: call 911 (999 works too) for police, ambulance or fire\nsource: the TCI police, as of dec 2026',
      "tipping in Turks and Caicos: restaurants often add a 10 to 15% service charge, so check the bill first. if there isn't one, about 15% is usual\nsource: my notes, as of dec 2026",
      'plugs in Turks and Caicos: type A and B (the US kind), 120V. chargers marked 100-240V work fine\nsource: the IEC world plugs list, as of dec 2026',
      "can't look up the nearest pharmacy from here. the hotel front desk will know\nif it's urgent, call 911 (999 works too) for police, ambulance or fire\nsource for 911: the TCI police, as of dec 2026",
      "if it's urgent, call 911 (999 works too) for police, ambulance or fire\ncan't look up the nearest hospital from here. the hotel front desk will know\nsource for 911: the TCI police, as of dec 2026",
    ]);
  });

  it('Portugal and Spain, exactly', () => {
    expect(lines('PT').slice(0, 3)).toEqual([
      "emergency in Portugal: call 112 for police, ambulance or fire\nsource: the EU's 112 page, as of dec 2026",
      'tipping in Portugal: not expected. 5 to 10% at a sit-down meal is a nice extra, and leaving the change is fine for coffee or a taxi\nsource: my notes, as of dec 2026',
      'plugs in Portugal: type C and F (the European two-pin kind), 230V. chargers marked 100-240V work fine\nsource: the IEC world plugs list, as of dec 2026',
    ]);
    expect(lines('ES').slice(0, 3)).toEqual([
      "emergency in Spain: call 112 for police, ambulance or fire\nsource: the EU's 112 page, as of dec 2026",
      'tipping in Spain: not expected. leaving the change, or 5 to 10% at a sit-down meal for good service, is plenty\nsource: my notes, as of dec 2026',
      'plugs in Spain: type C and F (the European two-pin kind), 230V. chargers marked 100-240V work fine\nsource: the IEC world plugs list, as of dec 2026',
    ]);
  });

  it('every line passes the voice lint and names its source; the number opens every emergency line', () => {
    for (const cc of ['TC', 'PT', 'ES']) {
      const c = essentialsFor(cc)!;
      for (const l of lines(cc)) {
        const lint = safety.lintVoice(l, {
          kind: 'reply',
          properNouns: [c.name, 'Turks', 'Portugal', 'Spain'],
        });
        expect(lint.violations).toEqual([]);
        expect(l).toMatch(/source(?: for \d+)?: .+, as of dec 2026$/u);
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
      "don't have the emergency number for Testland in my notes. the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'tipping' }, bare)).toBe(
      "don't have the tipping custom for Testland in my notes. the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'plugs' }, bare)).toBe(
      "don't have the plug type for Testland in my notes. the hotel front desk will know",
    );
    expect(essentialsLine({ topic: 'nearest', place: 'hospital' }, bare)).toBe(
      "can't look up the nearest hospital from here. the hotel front desk will know",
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

  it('a nearest ask is left to a turn that offers web search; the others never are', () => {
    expect(reply("@trav where's the nearest pharmacy?", TC, on)).toBeUndefined();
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
});
