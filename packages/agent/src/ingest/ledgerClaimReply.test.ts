/**
 * SC-70: the claim check reads the REPLY. In a turn with no `ledger.*` row, a completion reply
 * ("done ✅ all sorted", "it's handled 👍", "the taxi is no more", "✅") is a claim when the ask
 * was about the tab (any ledger verb or noun, or a logged expense's name, after a trailing emoji
 * is dropped) or the reply itself names the tab, a logged expense or a member's payment state.
 * With neither, a bare completion goes out ("@trav remind us to pack sunscreen" → "done ✅").
 */
import { describe, expect, it } from 'vitest';
import type { Expense } from '@trav/core';
import { isDeleteOfLogged, parseCorrection } from './correction.js';
import {
  asksAboutTab,
  claimsLedgerChange,
  claimsMemberState,
  isBareCompletion,
  looseLedgerAsk,
  strictLedgerAsk,
  tabUnchangedLine,
  tabUnchangedSplitText,
} from './ledgerClaim.js';
import { commandText } from '../settings/parse.js';

const exp = (id: string, description: string): Expense =>
  ({ expenseId: id, description, status: 'logged' }) as unknown as Expense;
const LOGGED = [exp('e1', 'cocktails'), exp('e2', 'taxi')];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Arjun', 'Crowley', 'Henry'];
const base = { logged: LOGGED, otherToolChanged: false, memberNames: NAMES };

const WITHHOLD_ASKS = [
  '@trav delete the taxi 🙏',
  '@trav undo the taxi',
  '@trav take the taxi out',
  '@trav lose the taxi',
  '@trav ignore the taxi',
  '@trav zap the taxi',
  '@trav it was a duplicate',
  '@trav split the taxi 3 ways instead',
];
const CLAIM_REPLIES = [
  'done ✅ all sorted',
  "it's handled 👍",
  'the taxi is no more',
  'sorted',
  '✅',
  'all done',
];

describe('SC-70 (a): the ledger readers drop a trailing emoji', () => {
  it.each([
    ['@trav delete the taxi 🙏', 'delete the taxi'],
    ['@trav remove the taxi 😅', 'remove the taxi'],
    ['@trav remove the taxi 😅!!', 'remove the taxi'],
    ['@trav undo 👍🏽', 'undo'],
    ['@trav delete the taxi ❤️', 'delete the taxi'],
    ['@trav delete the taxi 🙏🙏 please', 'delete the taxi'],
    ['@trav budget 1500 🇪🇸', 'budget 1500'],
    ['@trav delete the taxi!!', 'delete the taxi'],
    ['@trav delete the taxi.', 'delete the taxi'],
  ])('%s → %s', (raw, want) => {
    expect(commandText(raw, { dropEmoji: true })).toBe(want);
  });
  it('emoji inside the line stay; a number at the end stays', () => {
    expect(commandText('@trav 🍕 for 3', { dropEmoji: true })).toBe('🍕 for 3');
    expect(commandText('@trav split it 3', { dropEmoji: true })).toBe('split it 3');
    expect(commandText('#1', { dropEmoji: true })).toBe('#1');
  });
  it('opt-in only: elsewhere a trailing emoji can mean something ("bar for me and dad 👧")', () => {
    expect(commandText('@trav bar for me and dad 👧')).toBe('bar for me and dad 👧');
    expect(commandText('@trav delete the taxi!!')).toBe('delete the taxi');
  });
  it('"delete the taxi 🙏" reads as the delete it says', () => {
    expect(parseCorrection('@trav delete the taxi 🙏')).toEqual({
      kind: 'delete',
      subject: 'taxi',
    });
    expect(isDeleteOfLogged('@trav delete the taxi 🙏', LOGGED)).toBe(true);
    expect(strictLedgerAsk('@trav delete the taxi 🙏', LOGGED)).toBe('delete');
  });
});

describe('SC-70: the strict tier reads the other wordings with a logged name', () => {
  it.each([
    ['@trav undo the taxi', 'delete'],
    ['@trav take the taxi out', 'delete'],
    ['@trav lose the taxi', 'delete'],
    ['@trav ignore the taxi', 'delete'],
    ['@trav kill the taxi entry', 'delete'],
    ['@trav can u zap the taxi', 'delete'],
    ['@trav zap the taxi', 'delete'],
    ['@trav the taxi was a duplicate', 'delete'],
    ['@trav taxi was a mistake', 'delete'],
    ["@trav the taxi doesn't count", 'delete'],
    ["@trav don't count the cocktails", 'delete'],
    ['@trav it was a duplicate', 'delete'],
    ['@trav take chase off the cocktails', 'fix'],
    ['@trav split the taxi 3 ways instead', 'split'],
    ['@trav chase gave me cash for the taxi', 'paid'],
    ['@trav chase covered his share', 'paid'],
  ])('%s → %s', (ask, kind) => {
    expect(strictLedgerAsk(ask, LOGGED)).toBe(kind);
  });
  it.each([
    '@trav undo the beach day',
    '@trav ignore henry, he is joking',
    '@trav the dinner was a mistake, way too pricey',
    '@trav take the kids out',
    '@trav split up and meet at 9?',
    '@trav it was a duplicate',
  ])('not strict: %s (nothing named, or nothing logged)', (ask) => {
    expect(strictLedgerAsk(ask, ask === '@trav it was a duplicate' ? [] : LOGGED)).toBeUndefined();
  });
  it('"chase owes me nothing now right?" is a question: loose paid, not strict', () => {
    expect(strictLedgerAsk('@trav chase owes me nothing now right?', LOGGED)).toBeUndefined();
    expect(looseLedgerAsk('@trav chase owes me nothing now right?')).toBe('paid');
  });
  it('the split line', () => {
    expect(
      tabUnchangedLine('split', '@trav split the taxi 3 ways instead', LOGGED, 'group'),
    ).toEqual({
      text: tabUnchangedSplitText('taxi', 'group'),
      echoes: ['taxi', 'taxi'],
      neutral: expect.any(String) as unknown as string,
    });
    expect(tabUnchangedSplitText('taxi', 'dm')).toBe(
      'i didn\'t change the tab. to split the taxi another way, say "@trav delete the taxi" in the group and log it again with who was in',
    );
  });
});

describe('SC-70: must-withhold rows (pure)', () => {
  for (const ask of WITHHOLD_ASKS)
    it.each(CLAIM_REPLIES)(`${ask} → "%s": withheld`, (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
    });
  it.each([
    ['@trav chase gave me cash for the taxi', 'done ✅ all sorted'],
    ['@trav chase owes me nothing now right?', 'done ✅ all sorted'],
    ['@trav chase owes me nothing now right?', 'yep 👍'],
    ['@trav whats up with the tab', "it's handled 👍"],
    ['@trav the bill', '✅'],
    ['@trav pay chase back for me', 'all done'],
    ['@trav mark it', 'done'],
    ['@trav hi', 'done, dean is all square with you'],
    ['@trav thanks, now delete the taxi', 'done ✅'],
    ['@trav hi', 'chase owes you nothing'],
    ['@trav undo the taxi', "you're all good with chase"],
    ['@trav thanks', 'the taxi is no more'],
    ['@trav thanks', "it's handled, the tab is clear"],
    ['@trav whats new', 'yep, dean and chase are square now'],
  ])('%s → "%s": withheld', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
  });
});

describe('SC-70: must-go-out rows (pure)', () => {
  it.each([
    ['@trav remind us to pack sunscreen', 'done ✅'],
    ['@trav remind me to pay chase back tomorrow', 'done ✅'],
    ['@trav can you find a table for 9?', 'all sorted, try can solé'],
    ['@trav thanks', 'anytime 👍'],
    ['@trav thanks for sorting the taxi', 'anytime 👍'],
    ['@trav thanks for logging the taxi', '👍'],
    ['@trav nice, the cocktails were great', 'all good ✅'],
    ['@trav is the pool open?', 'yep, till 8'],
    ['@trav add the sagrada familia to the plan', 'done, added to the plan'],
    ["@trav ditch the plan, let's get cocktails", 'done, plan changed'],
    ['@trav nix that idea', 'done'],
    ['@trav change the dinner booking to 9', 'done ✅'],
    ['@trav scrap the beach day', 'sure, no worries'],
    ['@trav thanks', 'sorted ✅'],
    ['@trav thanks', 'you two are even, nice'],
    ['@trav hi', 'hey! all good here'],
    ['@trav how is chase?', 'chase is even funnier after a few'],
    ['@trav where are we staying?', "we're settled in at the hotel by 3"],
    ['@trav did chase pay?', 'chase settled up yesterday, so the tab looks right'],
    ['@trav undo the taxi', "can't do that from here, sorry"],
  ])('%s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: ask })).toBe(
      // a strict ask is always withheld, whatever the reply says
      strictLedgerAsk(ask, LOGGED) === undefined ? undefined : strictLedgerAsk(ask, LOGGED),
    );
  });
});

describe('SC-70 readers', () => {
  it.each([
    'done ✅ all sorted',
    "it's handled 👍",
    'sorted',
    '✅',
    'all done',
    'yep, taken care of!',
    'consider it done 🫡',
    "done, dean. that's sorted",
    'removed 👍',
    'done ✅ anything else?',
    'no worries, all set',
  ])('bare: "%s"', (reply) => {
    expect(isBareCompletion(reply, NAMES)).toBe(true);
  });
  it.each([
    'done, plan changed',
    'all sorted, try can solé',
    'anytime 👍',
    'sure, no worries',
    'yep, till 8',
    'not done yet',
    "can't, sorry",
    'hey! all good here',
    'done, added to the plan',
    '',
  ])('not bare: "%s"', (reply) => {
    expect(isBareCompletion(reply, NAMES)).toBe(false);
  });
  it('a member payment state: named, any ask; a pronoun or "good with", only beside money', () => {
    expect(claimsMemberState('done, dean is all square with you', NAMES)).toBe(true);
    expect(claimsMemberState('chase owes you nothing', NAMES)).toBe(true);
    expect(claimsMemberState('you two are even, nice', NAMES)).toBe(false);
    expect(claimsMemberState('you two are even, nice', NAMES, true)).toBe(true);
    expect(claimsMemberState("you're all good with chase", NAMES)).toBe(false);
    expect(claimsMemberState("you're all good with chase", NAMES, true)).toBe(true);
    expect(claimsMemberState('chase is even funnier after a few', NAMES, true)).toBe(false);
    expect(claimsMemberState("we're settled in at the hotel", NAMES, true)).toBe(false);
    expect(claimsMemberState('is dean square with you?', NAMES, true)).toBe(false);
  });
  it.each([
    ['@trav delete the taxi 🙏', true],
    ['@trav undo the taxi', true],
    ['@trav it was a duplicate', true],
    ['@trav what about the cocktails', true],
    ['@trav whats the tab', true],
    ['@trav pay chase back', true],
    ['@trav remind us to pack sunscreen', false],
    ['@trav remind me to pay chase', false],
    ['@trav change the dinner booking to 9', false],
    ['@trav thanks', false],
    ['@trav hi', false],
    ['@trav is the pool open?', false],
  ])('asksAboutTab(%s) = %s', (ask, want) => {
    expect(asksAboutTab(ask, LOGGED)).toBe(want);
  });
  it('another tool changed something: a bare completion stands', () => {
    expect(
      claimsLedgerChange({
        ...base,
        otherToolChanged: true,
        reply: 'done ✅',
        ask: '@trav mark me as out for dinner, pay later',
      }),
    ).toBeUndefined();
  });
});
