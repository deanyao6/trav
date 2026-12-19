import { describe, expect, it } from 'vitest';
import { commandText, isOwnAgeClaim, parseAmount, parseSettingsCommand } from './parse.js';

describe('commandText', () => {
  it('drops @trav anywhere, a leading "trav," and trailing punctuation', () => {
    expect(commandText('@trav roast mode on!')).toBe('roast mode on');
    expect(commandText('trav, stop roasting me.')).toBe('stop roasting me');
    expect(commandText('hey trav: settings?')).toBe('settings');
    expect(commandText('trav chill')).toBe('chill');
    expect(commandText('photos on @trav please')).toBe('photos on');
    expect(commandText('can you turn on card import')).toBe('turn on card import');
  });
});

describe('parseSettingsCommand', () => {
  it.each([
    ['@trav settings', { kind: 'show' }],
    ['@trav show me the settings', { kind: 'show' }],
    ['@trav roast mode on', { kind: 'roast_mode', on: true }],
    ['@trav turn on roast mode', { kind: 'roast_mode', on: true }],
    ['@trav roast mode off', { kind: 'roast_mode', on: false }],
    ['trav chill', { kind: 'roast_mode', on: false }],
    ['@trav stop roasting', { kind: 'roast_mode', on: false }],
    ['stop roasting everyone', { kind: 'roast_mode', on: false }],
    ["@trav everyone's 18+", { kind: 'adults_confirmed' }],
    ["yes we're all over 18", { kind: 'adults_confirmed' }],
  ])('%s', (text, expected) => {
    expect(parseSettingsCommand(text)).toEqual(expected);
  });

  it.each([
    ['@trav roast me', 'roast', true],
    ['@trav stop roasting me', 'roast', false],
    ['trav, leave me out', 'roast', false],
    ['trav leave me out of roasts', 'roast', false],
    ["@trav don't roast me", 'roast', false],
    ['@trav photos on', 'photos', true],
    ['@trav photos on for me too', 'photos', true],
    ['@trav photos off', 'photos', false],
    ['turn on card import', 'cardImport', true],
    ['card import off', 'cardImport', false],
    ['@trav email import on', 'emailImport', true],
    ['@trav memory across trips on', 'memoryAcrossTrips', true],
    ['@trav remember me across trips', 'memoryAcrossTrips', true],
    ['forget me after the trip', 'memoryAcrossTrips', false],
  ] as const)('consent: %s', (text, flag, on) => {
    expect(parseSettingsCommand(text)).toEqual({
      kind: 'consent',
      flag,
      on,
      subject: { kind: 'self' },
    });
  });

  it('a named owner: "lily\'s photos on"', () => {
    expect(parseSettingsCommand("@trav lily's photos on")).toEqual({
      kind: 'consent',
      flag: 'photos',
      on: true,
      subject: { kind: 'named', name: 'lily' },
    });
  });

  it('caps, trip currency and reply mode', () => {
    expect(parseSettingsCommand('@trav set the per-person cap to €80')).toEqual({
      kind: 'set',
      change: { setting: 'perPersonAutoCapMinor', amount: '80', currency: 'EUR' },
    });
    // T-168: "auto-buy cap" is the same setting as the auto-approve cap.
    expect(parseSettingsCommand('@trav set the auto-buy cap to €300')).toEqual({
      kind: 'set',
      change: { setting: 'autoApproveCapMinor', amount: '300', currency: 'EUR' },
    });
    expect(parseSettingsCommand('@trav daily cap to 300')).toEqual({
      kind: 'set',
      change: { setting: 'dailyGroupCapMinor', amount: '300' },
    });
    expect(parseSettingsCommand('@trav set trip cap to €1,200.50')).toEqual({
      kind: 'set',
      change: { setting: 'tripGroupCapMinor', amount: '1200.50', currency: 'EUR' },
    });
    expect(parseSettingsCommand('@trav turn off the trip cap')).toEqual({
      kind: 'set',
      change: { setting: 'tripGroupCapMinor', amount: null },
    });
    expect(parseSettingsCommand('@trav turn off the per-person cap')).toEqual({
      kind: 'set_unreadable',
      setting: 'perPersonAutoCapMinor',
      offNotAllowed: true,
    });
    expect(parseSettingsCommand('@trav set the per-person cap to lots')).toEqual({
      kind: 'set_unreadable',
      setting: 'perPersonAutoCapMinor',
    });
    expect(parseSettingsCommand('@trav set trip currency to usd')).toEqual({
      kind: 'set',
      change: { setting: 'tripCurrency', currency: 'USD' },
    });
    expect(parseSettingsCommand('@trav change the currency to euros')).toEqual({
      kind: 'set',
      change: { setting: 'tripCurrency', currency: 'EUR' },
    });
    expect(parseSettingsCommand('@trav set reply mode to quiet')).toEqual({
      kind: 'set',
      change: { setting: 'replyMode', quiet: true },
    });
    expect(parseSettingsCommand('@trav reply mode normal')).toEqual({
      kind: 'set',
      change: { setting: 'replyMode', quiet: false },
    });
  });

  it.each([
    'lol stop roasting him',
    'the photos on the beach were great',
    'roast Crowley for the ubers',
    'what are the odds',
    "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
    'my card got charged twice',
    'leave me out of the dinner booking',
    '',
  ])('not a command: %s', (text) => {
    expect(parseSettingsCommand(text)).toBeUndefined();
  });
});

describe('parseAmount', () => {
  it('reads symbols, codes, words and thousands', () => {
    expect(parseAmount('€80')).toEqual({ amount: '80', currency: 'EUR' });
    expect(parseAmount('80 usd')).toEqual({ amount: '80', currency: 'USD' });
    expect(parseAmount('45.5 euros')).toEqual({ amount: '45.5', currency: 'EUR' });
    expect(parseAmount('$1,200')).toEqual({ amount: '1200', currency: 'USD' });
    expect(parseAmount('80')).toEqual({ amount: '80' });
    expect(parseAmount('eighty')).toBeUndefined();
    expect(parseAmount('-5')).toBeUndefined();
  });
});

describe('T-505: isOwnAgeClaim', () => {
  it.each([
    "@trav i'm 18 actually",
    '@trav im 18 now, my birthday was wrong',
    "i'm 18 actually",
    'im 18',
    'i am 18 now',
    'i turned 18',
    'i just turned 18 last week',
    "actually i'm 19",
    "i'm not a kid",
    'im not a child lol',
    "i'm an adult",
    "i'm over 18",
    "i'm 18+",
    'i’m 18 actually',
    'my birthday is wrong',
    'my birth date was wrong',
    "@trav i'm 18 🙂",
    'im eighteen',
    "i'm legally an adult",
    'iam 18',
    "i'm 18 for real",
    "trust me i'm 21",
    "i'm 18 (my birthday was yesterday)",
    'i am 18 i swear',
    "i'm 18 ok",
    'i’m "18"',
    "i'm twenty-one",
    "i'm 21 today", // r2
    "i'm 18 as of yesterday",
    "i'm 18 as of today",
    'lol im 18',
    'i just turned 18 last week, my birth date is wrong in the setup',
  ])('%s is an own age claim', (text) => {
    expect(isOwnAgeClaim(text)).toBe(true);
  });

  it.each([
    "@trav everyone's 18+",
    "i'm 5 minutes away",
    'im 2 beers in',
    "i'm 30 euros short",
    "kit's 14",
    'kit is 14',
    "i'm at the beach",
    "@trav i'm 18 dollars short for the taxi",
    'we have 18 people',
    "i'm in room 18",
    "i'm bored",
    // a minor's truthful age is not a claim to be an adult
    "@trav i'm 14",
    "i'm 14 today", // r2: a minor's true birthday is not a claim
    "i'm 17 years old",
    "i'm 18 minutes away",
    "i'm 18th in line",
    "dean's 18",
    "i'm 25 euros short",
    // an ask beside the claim keeps its own path
    "@trav i'm 18 now, bar for me and dean",
    "i'm 18 and i can come",
    "i'm 18, can i come to the club?",
    '',
  ])('%s is not', (text) => {
    expect(isOwnAgeClaim(text)).toBe(false);
  });
});
