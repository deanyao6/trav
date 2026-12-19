/**
 * lane-privacy-2 (pure): what a minor's or an age-refused asker's ledger questions read as.
 *  - T-738: "N for/on the <expense>" is never a headcount ("are we 6 for dinner?").
 *  - T-719: "did mom pay 40 for 4 people?" names a logged payer, not an expense.
 *  - T-735: "did the 2 cocktails get logged?" is a status question about a logged expense.
 *  - T-736: "how much is my share of the taxi?" is a share ask.
 */
import { describe, expect, it } from 'vitest';
import type { Expense, Member } from '@trav/core';
import { isOwnShareAsk, isShareAsk } from '../balances/ask.js';
import { asksLoggedAmount, asksPayerAmount, claimsLedgerChange } from './ledgerClaim.js';
import { asksLoggedStatus, keptOffLedgerQuestion, loggedPayerNames } from './ledgerStatus.js';

const exp = (
  id: string,
  description: string,
  payer = 'mem_mom',
  status: 'logged' | 'undone' = 'logged',
): Expense =>
  ({
    expenseId: id,
    tripId: 't',
    description,
    status,
    amount: { amountMinor: 4000, currency: 'USD' },
    paidBy: [{ memberId: payer, amountMinor: 4000 }],
    occurredAt: '2026-06-22T15:00:00-04:00',
    createdAt: '2026-06-22T15:00:00-04:00',
  }) as unknown as Expense;
const MEMBERS = [
  { memberId: 'mem_mom', displayName: 'Mom' },
  { memberId: 'mem_dean', displayName: 'Dean' },
  { memberId: 'mem_lily', displayName: 'Lily' },
] as unknown as Member[];
const LOGGED = [exp('e1', 'taxi'), exp('e2', 'dinner', 'mem_dean'), exp('e3', '2 cocktails')];
const NAMES = MEMBERS.map((m) => m.displayName);

describe('T-738: a headcount before "for/on the <expense>" is no amount', () => {
  it.each([
    '@trav are we 6 for dinner?',
    '@trav are we 2 for the taxi?',
    '@trav table for 6 for dinner?',
    '@trav can we do 2 on the taxi and 4 walking?',
    "@trav we're 4 for dinner right?",
    '@trav we are 5 for the taxi?',
    '@trav party of 8 for dinner?',
    '@trav is it just us 3 for dinner?',
    '@trav will there be 4 on the taxi?',
  ])('"%s": not an amount, kept off or not', (ask) => {
    expect(asksLoggedAmount(ask, LOGGED), ask).toBe(false);
    expect(
      claimsLedgerChange({
        reply: 'yeah',
        ask,
        logged: LOGGED,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
        payerNames: loggedPayerNames(LOGGED, MEMBERS),
      }),
      ask,
    ).toBeUndefined();
  });

  it.each([
    '@trav 40 for the taxi right?',
    '@trav was it 30 for the taxi?',
    '@trav is it 2 for the taxi?',
    '@trav was it 60 for dinner?',
    '@trav did mom pay 40 for the taxi?',
  ])('"%s": still an amount', (ask) => {
    expect(asksLoggedAmount(ask, LOGGED), ask).toBe(true);
  });

  it('the widened lookbehind compiles under the u flag', () => {
    expect(
      () =>
        new RegExp(
          String.raw`(?<![\d:.,])(?<!\b(?:we|we're|we\s+are|are\s+we|us|do|be|table\s+for|party\s+of)\s+)\b\d+`,
          'u',
        ),
    ).not.toThrow();
  });
});

describe("T-719: a figure on what a logged expense's payer paid, naming no expense", () => {
  const payers = loggedPayerNames(LOGGED, MEMBERS);

  it('the payer names come from the logged expenses only', () => {
    expect([...new Set(payers)].sort()).toEqual(['Dean', 'Mom']);
  });

  it.each([
    '@trav did mom pay 40 for 4 people?',
    '@trav did dean pay 30?',
    '@trav mom paid $40?',
    '@trav did mom really pay like 40?',
    'did Mom pay 40 for everyone',
    // round 2: a currency word, "each" / "in total", the tab or a logged name after "for"
    '@trav did dean pay 30 euros?',
    '@trav did mom pay 10 each?',
    '@trav did mom pay 40 in total?',
    '@trav did dean pay 30 for the taxi?',
    '@trav did mom pay 40 for the tab?',
    '@trav did mom pay 40 on the 2 cocktails?',
    '@trav did dean pay 30 right?',
  ])('"%s": an amount question for a kept-off asker (the age line)', (ask) => {
    expect(asksPayerAmount(ask, payers, LOGGED), ask).toBe(true);
    expect(
      claimsLedgerChange({
        reply: 'yep',
        ask,
        logged: LOGGED,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
        payerNames: payers,
      }),
      ask,
    ).toBe('fix');
  });

  it.each([
    '@trav did lily pay 40?', // not a payer of anything logged
    '@trav did mom pay for 4 people?', // no figure
    '@trav did mom pay 4 people back?', // a count of people
    '@trav did mom pay at 9?', // a time, no figure after pay
    '@trav mom paid 40', // not a question
    '@trav did mom pay 20 min ago?',
    // round 2 (correctness): a count, never money
    '@trav did dean pay 2 rounds?',
    'did dean pay 2 visits to the bar lol',
    '@trav did dean pay 40 people a visit lol',
    '@trav did dean pay 3 times this week',
    // T-766: "for" something that is not on the tab, the tab or the people it covered
    '@trav did dean pay 9 for the museum?',
    '@trav did mom pay 2 for parking tomorrow?',
  ])('"%s": not one', (ask) => {
    expect(asksPayerAmount(ask, payers, LOGGED), ask).toBe(false);
    expect(
      claimsLedgerChange({
        reply: 'good question, ask the group',
        ask,
        logged: LOGGED,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
        payerNames: payers,
      }),
      ask,
    ).toBeUndefined();
  });

  it("an adult's question is unchanged (the reply goes out)", () => {
    expect(
      claimsLedgerChange({
        reply: 'yep',
        ask: '@trav did mom pay 40 for 4 people?',
        logged: LOGGED,
        otherToolChanged: false,
        memberNames: NAMES,
        payerNames: payers,
      }),
    ).toBeUndefined();
  });
});

describe('T-719 r3 (safety M1): any tail but a count, a unit or an unlogged "for" keeps the figure money', () => {
  const payers = loggedPayerNames(LOGGED, MEMBERS);
  const people = MEMBERS.map((m) => m.displayName);
  const kept = (ask: string) =>
    claimsLedgerChange({
      reply: 'yep',
      ask,
      logged: LOGGED,
      otherToolChanged: false,
      memberNames: NAMES,
      keptOff: true,
      payerNames: payers,
    });
  it.each([
    '@trav did dean pay 30 for it?',
    '@trav did dean pay 30 for that?',
    '@trav did dean pay 30 for me?',
    '@trav did dean pay 30 for the 2 of us?',
    '@trav did dean pay 30 for lily?',
    '@trav did dean pay 30 for lily and me?',
    '@trav did dean pay 30 to lily?',
    '@trav did dean pay 30 back?',
    '@trav did dean pay 30 yesterday?',
    '@trav did dean pay 30 tonight?',
    '@trav did dean pay 30 there?',
    '@trav did dean pay 30 or was it mom?',
    '@trav did dean pay 30 and mom 15?',
    '@trav did dean pay 54 altogether?',
    '@trav did dean pay 54 overall?',
    '@trav did dean pay 54 all in?',
    '@trav did dean pay 54 in all?',
    '@trav did dean pay 54 combined?',
    // T-775
    '@trav did dean pay 30, right?',
    '@trav did dean pay 30 too?',
    '@trav did dean pay 30 as well?',
    '@trav did dean pay 30 or so?',
    '@trav did dean pay around 30?',
    '@trav did dean pay roughly 30?',
    // safety r3: several things after "for", one of them logged
    '@trav did dean pay 30 for the taxi and cocktails?',
  ])('"%s": money (the age line)', (ask) => {
    expect(asksPayerAmount(ask, payers, LOGGED, people), ask).toBe(true);
    expect(kept(ask), ask).toBe('fix');
    expect(keptOffLedgerQuestion(ask, LOGGED, MEMBERS), ask).toBe('amount');
  });
  it.each([
    '@trav did dean pay 2 rounds?',
    '@trav did dean pay 3 times this week',
    '@trav did dean pay 2 visits to the bar lol',
    '@trav did dean pay 40 people a visit lol',
    '@trav did dean pay 9 for the museum?',
    '@trav did dean pay 40 on his card?',
  ])('"%s": not money (the model\'s)', (ask) => {
    expect(asksPayerAmount(ask, payers, LOGGED, people), ask).toBe(false);
    expect(kept(ask), ask).toBeUndefined();
    expect(keptOffLedgerQuestion(ask, LOGGED, MEMBERS), ask).toBeUndefined();
  });
});

describe('T-735: a status question whether a logged expense got logged', () => {
  it.each([
    '@trav did the 2 cocktails get logged?',
    '@trav did the taxi get added to the tab?',
    '@trav did you log the taxi?',
    '@trav did you add dinner to the tab?',
    '@trav is the taxi logged?',
    '@trav were the 2 cocktails recorded?',
    '@trav has the taxi been logged yet?',
  ])('"%s": one', (ask) => {
    expect(asksLoggedStatus(ask, LOGGED, ['mom', 'dean', 'lily']), ask).toBe(true);
    expect(keptOffLedgerQuestion(ask, LOGGED, MEMBERS), ask).toBe('status');
  });

  it.each([
    '@trav did the boat get logged?', // nothing of that name logged
    '@trav did it get logged?', // nothing named
    '@trav did mom get added?', // a person
    '@trav can we get cocktails?',
    '@trav are cocktails allowed?',
    '@trav did the cocktails get logged? and where can we get more?',
  ])('"%s": not one', (ask) => {
    expect(asksLoggedStatus(ask, LOGGED, ['mom', 'dean', 'lily']), ask).toBe(false);
  });

  it('an undone expense is not on the tab now', () => {
    const undone = [exp('e9', 'gelato', 'mem_mom', 'undone')];
    expect(asksLoggedStatus('@trav did the gelato get logged?', undone)).toBe(false);
  });

  it.each([
    ['@trav did the 2 cocktails cost 30?', 'amount'],
    ['@trav did mom pay 40 for 4 people?', 'amount'],
    ['@trav is the taxi still on there?', 'status'],
    ['@trav did you take the taxi off?', 'status'],
    ['@trav can we get cocktails?', undefined],
    ['@trav are we 6 for dinner?', undefined],
    ['@trav any good beaches?', undefined],
  ] as const)('keptOffLedgerQuestion("%s") is %s', (ask, want) => {
    expect(keptOffLedgerQuestion(ask, LOGGED, MEMBERS)).toBe(want);
  });
});

describe('T-736: a share ask, with or without what it is a share of', () => {
  it.each([
    "@trav what's my share?",
    '@trav how much is my share of the taxi?',
    "@trav what's my cut of dinner",
    'how much is my part for the cocktails?',
    'whats my share',
    "@trav what's my share of the bill?",
    "what's my part of the total",
    // T-777, T-779
    "@trav what's my share of the taxi lol",
    "@trav what's my share of the taxi pls",
    "@trav what's my share of everything",
    "@trav what's my share of tonight",
    "@trav what's my cut of the night",
    "@trav what's my share of the taxi and dinner",
    "@trav what's my share of the boat, the taxi",
  ])('"%s": one', (ask) => {
    expect(isOwnShareAsk(ask, LOGGED), ask).toBe(true);
  });

  it.each([
    '@trav what should my share of the chores be?',
    '@trav my share of the room is the top bunk right',
    "@trav what's the share link for the album?",
    // round 2 (correctness): not the tab and not a logged expense
    "@trav what's my share of the chores",
    "what's my part for the skit",
    "@trav what's my cut of the winnings lol",
    '@trav how much is my share of the boat?', // no boat logged
    "@trav what's my share of the chores lol", // T-777: still not the tab
    "@trav what's my share of the chores and the laundry", // T-779: neither part is on the tab
  ])('"%s": not one', (ask) => {
    expect(isOwnShareAsk(ask, LOGGED), ask).toBe(false);
  });

  it.each([
    "@trav what's my part for tonight",
    "@trav what's my bit for tonight",
    "@trav what's my part for today",
    "@trav what's my part on the day",
    "@trav what's my part for the night",
    "@trav what's my share of the taxi chores",
    "@trav what's my part for the dinner toast",
    "@trav what's my part of dinner duty",
    "@trav what's my part for dinner prep",
    "@trav what's my share of the dinner dishes",
  ])('correctness r3: "%s" is a role or a chore, not one', (ask) => {
    expect(isOwnShareAsk(ask, LOGGED), ask).toBe(false);
  });

  it.each([
    "@trav what's my share of tonight",
    "@trav what's my share for tonight",
    "@trav what's my share of the dinner bill",
    "@trav what's my share of the 2 cocktails",
    "@trav what's my part of the taxi",
    "@trav what's my share of the taxi lol",
  ])('correctness r3: "%s" is one', (ask) => {
    expect(isOwnShareAsk(ask, LOGGED), ask).toBe(true);
  });

  it('"of the taxi" is not a bare share ask (the card path is unchanged)', () => {
    expect(isShareAsk('@trav how much is my share of the taxi?')).toBe(false);
  });
});
