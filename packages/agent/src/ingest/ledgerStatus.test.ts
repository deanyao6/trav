/** SC-61 r3: the ask-side readers (expense status, balance questions) and their lines. */
import { describe, expect, it } from 'vitest';
import type { Expense, Member } from '@trav/core';
import { parseBalanceAsk, parseBalanceQuestion } from '../balances/ask.js';
import {
  askClauses,
  expenseStatusLine,
  notFoundOnTabText,
  notOnTabText,
  parseExpenseStatusAsk,
  parseExpenseStatusClause,
  stillOnTabText,
  TAB_STATUS_NEUTRAL_TEXT,
  TAB_STATUS_WHICH_TEXT,
} from './ledgerStatus.js';

const exp = (
  id: string,
  description: string,
  amountMinor = 2000,
  status: 'logged' | 'undone' = 'logged',
): Expense =>
  ({
    expenseId: id,
    description,
    status,
    amount: { amountMinor, currency: 'EUR' },
    paidBy: [{ memberId: 'mem_chase', amount: { amountMinor, currency: 'EUR' } }],
    occurredAt: '2026-04-10T20:00:00Z',
    createdAt: '2026-04-10T20:00:00Z',
  }) as unknown as Expense;
const MEMBERS = [
  { memberId: 'mem_chase', displayName: 'Chase' },
  { memberId: 'mem_dean', displayName: 'Dean' },
] as unknown as Member[];
const NAMES = ['chase', 'dean'];
const ALL = [exp('e1', 'taxi'), exp('e2', 'cocktails', 2400), exp('e3', 'gelato', 1200, 'undone')];

describe('parseExpenseStatusAsk', () => {
  it.each([
    ['@trav did you take the taxi off?', 'off', 'taxi'],
    ['@trav did you take the taxi off the tab?', 'off', 'taxi'],
    ['@trav have you taken the cocktails off yet?', 'off', 'cocktails'],
    ['@trav did you remove the taxi from the tab', 'off', 'taxi'],
    ['@trav did you delete the taxi?', 'off', 'taxi'],
    ['@trav did u get rid of the taxi', 'off', 'taxi'],
    ['@trav is the taxi off the tab?', 'off', 'taxi'],
    ['@trav is the taxi off?', 'off', 'taxi'],
    ['@trav is the taxi gone?', 'off', 'taxi'],
    ['@trav was the taxi removed?', 'off', 'taxi'],
    ['@trav has the taxi been removed?', 'off', 'taxi'],
    ['@trav have the cocktails been taken off?', 'off', 'cocktails'],
    ['@trav is the taxi still on the tab?', 'off', 'taxi'],
    ['@trav is the gelato off?', 'off', 'gelato'],
    ['@trav is the uber off the tab?', 'off', 'uber'],
    ['@trav did you fix the taxi?', 'fix', 'taxi'],
    ['@trav did you change the taxi to €25?', 'fix', 'taxi'],
    ['@trav has the taxi been updated?', 'fix', 'taxi'],
    ['@trav did you take it off?', 'off', undefined],
    ['@trav is that off the tab?', 'off', undefined],
  ] as const)('%s → %s %s', (ask, mode, subject) =>
    expect(parseExpenseStatusAsk(ask, ALL, NAMES)).toEqual({ mode, subject }),
  );

  it.each([
    '@trav is the beach day off?', // a plan, not the tab
    '@trav did you delete the photo?',
    '@trav did you delete it?', // "it" with no tab word may be anything
    '@trav did you remove chase from the tab?', // a person
    '@trav did you take dean off?',
    '@trav did you cancel the tickets?',
    '@trav is the taxi to the airport sorted for tomorrow?',
    '@trav take the taxi off the tab', // a change ask, not a question
    '@trav is everyone out tonight?',
    '@trav did you fix the plan?',
  ])('%s → not a status ask', (ask) =>
    expect(parseExpenseStatusAsk(ask, ALL, NAMES)).toBeUndefined(),
  );
});

describe('expenseStatusLine', () => {
  it('logged: still on the tab, with amount and payer; a ledger record with a neutral form', () => {
    const l = expenseStatusLine({ mode: 'off', subject: 'taxi' }, ALL, MEMBERS);
    expect(l.text).toBe('still on the tab: taxi €20 on Chase');
    expect(l.echoes).toContain('taxi');
    expect(l.neutral).toBe(TAB_STATUS_NEUTRAL_TEXT);
    expect(expenseStatusLine({ mode: 'fix', subject: 'taxi' }, ALL, MEMBERS).text).toBe(
      'on the tab now: taxi €20 on Chase',
    );
  });
  it('two of a name: both, newest first; more than three: "and N more"', () => {
    const two = [exp('a', 'taxi', 2000), exp('b', 'taxi', 3000)];
    expect(expenseStatusLine({ mode: 'off', subject: 'taxi' }, two, MEMBERS).text).toMatch(
      /^still on the tab: taxi €\d+ on Chase · taxi €\d+ on Chase$/u,
    );
    const five = [1, 2, 3, 4, 5].map((i) => exp(`t${String(i)}`, 'taxi', i * 100));
    expect(expenseStatusLine({ mode: 'off', subject: 'taxi' }, five, MEMBERS).text).toMatch(
      / · and 2 more$/u,
    );
  });
  it('undone only: "no … on the tab now"; never logged: "i can\'t find…"; "it": which', () => {
    expect(expenseStatusLine({ mode: 'off', subject: 'gelato' }, ALL, MEMBERS).text).toBe(
      notOnTabText('gelato'),
    );
    expect(expenseStatusLine({ mode: 'off', subject: 'uber' }, ALL, MEMBERS).text).toBe(
      notFoundOnTabText('uber'),
    );
    expect(expenseStatusLine({ mode: 'off', subject: undefined }, ALL, MEMBERS).text).toBe(
      TAB_STATUS_WHICH_TEXT,
    );
  });
  it('number-free: no plural is guessed', () => {
    for (const what of ['gas', 'lens', 'taxis', 'drinks (round 2)']) {
      expect(notOnTabText(what)).toBe(`no ${what} on the tab now`);
      expect(stillOnTabText('off', [{ what, amount: '€5', payer: 'Chase' }])).toBe(
        `still on the tab: ${what} €5 on Chase`,
      );
    }
  });
});

describe('parseBalanceAsk (SC-61 r3 rule 3): balance questions', () => {
  it.each([
    ['@trav am i good with everyone?', 'mine'],
    ['@trav am i square with chase', 'mine'],
    ['@trav am i all good money wise', 'mine'],
    ['@trav quick check, do i owe chase anything', 'mine'],
    ['@trav do i still owe chase', 'mine'],
    ['@trav is chase square with me now?', 'mine'],
    ['@trav are chase and i even?', 'mine'],
    ['@trav does chase owe me anything?', 'mine'],
    ['@trav did chase pay me back?', 'mine'],
    ['@trav has chase paid me?', 'mine'],
    ['@trav did chase settle up?', 'tab'],
    ['@trav has everyone paid up?', 'tab'],
    ['@trav did you mark chase as paid?', 'tab'],
    ['@trav is chase marked as paid?', 'tab'],
    ['@trav is the tab clear?', 'tab'],
    ['@trav did you clear the tab?', 'tab'],
    ['@trav are we all square?', 'tab'],
    ['@trav is everyone settled up?', 'tab'],
  ] as const)('%s → %s', (ask, kind) => expect(parseBalanceAsk(ask)).toBe(kind));

  it.each([
    '@trav am i good',
    '@trav am i ok to drive',
    "@trav we're all square on the plan?",
    '@trav do i owe for dinner',
    '@trav is the hotel paid?',
    '@trav did chase pay for dinner?',
    '@trav is it good with you?',
    // SC-61 r3 review: "good / ok" is a balance only with the whole group, or a money word
    '@trav am i good with that?',
    '@trav am i ok with heights?',
    '@trav is henry good with me?',
    '@trav is chase ok with me now',
    '@trav am i good now',
  ])('%s → not a balance ask', (ask) => expect(parseBalanceAsk(ask)).toBeUndefined());
});

describe('parseBalanceQuestion (SC-61 r3 rule 1): a payment statement with "?"', () => {
  it.each([
    ['@trav chase paid me back?', 'mine'],
    ["@trav chase venmo'd me?", 'mine'],
    ['@trav chase paid me back for the taxi?', 'mine'],
    ["@trav chase venmo'd me for dinner?", 'mine'],
    ["@trav i'm square with everyone?", 'mine'],
    ['@trav chase squared up?', 'tab'],
    ["@trav we're even?", 'tab'],
    ["@trav we're all square?", 'tab'],
  ] as const)('%s → %s', (ask, kind) => expect(parseBalanceQuestion(ask)).toBe(kind));

  it.each([
    '@trav chase paid me back', // no "?": the strict change ask
    "@trav we're all square on the plan?",
    '@trav chase paid me back, should i log the rest?',
    "@trav i'm good?",
    "@trav i'm all good?",
  ])('%s → none', (ask) => expect(parseBalanceQuestion(ask)).toBeUndefined());
});

describe('parseExpenseStatusAsk with replyBound (review r3, C)', () => {
  it.each([
    '@trav is it gone?',
    '@trav has it been removed?',
    '@trav did you delete it?',
    '@trav are they off?',
    '@trav that one off yet?',
    '@trav did you take it off?',
  ])(
    '%s quoting a line: unnamed status ask; without the quote only the tab shapes count',
    (ask) => {
      expect(parseExpenseStatusAsk(ask, ALL, NAMES, true)).toEqual({
        mode: 'off',
        subject: undefined,
      });
    },
  );
  it('without a quote, "did you delete it?" / "that one off yet?" are not status asks', () => {
    expect(parseExpenseStatusAsk('@trav did you delete it?', ALL, NAMES)).toBeUndefined();
    expect(parseExpenseStatusAsk('@trav that one off yet?', ALL, NAMES)).toBeUndefined();
  });
});

describe('T-491: a status ask that is one clause of several', () => {
  it.each([
    ['@trav did you take the taxi off? also any good clubs tonight?', 'taxi'],
    ['@trav any good clubs tonight? did you take the taxi off?', 'taxi'],
    ['@trav any good clubs tonight. is the taxi still on the tab', 'taxi'],
    ['@trav did you take the taxi off, also any good clubs tonight?', 'taxi'],
    ['@trav any good clubs tonight?\nhas the taxi been removed from the tab?', 'taxi'],
    // round 2: the delete verbs count in a clause
    ['@trav any good clubs tonight?\nhas the taxi been removed?', 'taxi'],
    ['@trav did you delete the taxi? also any good clubs tonight?', 'taxi'],
    ['@trav did you scrap the taxi? btw weather', 'taxi'],
    ['@trav where is dinner? did you delete the taxi', 'taxi'],
    ['@trav did you take it off? any good clubs tonight?', undefined],
    ['@trav any good clubs tonight? did you take it off?', undefined],
  ])('"%s" → a status ask about %s, one clause of several', (ask, subject) => {
    const s = parseExpenseStatusClause(ask, ALL, NAMES);
    expect(s).toEqual({ mode: 'off', subject, clause: true });
  });

  it('a whole status ask is not a clause', () => {
    expect(parseExpenseStatusClause('@trav did you take the taxi off?', ALL, NAMES)).toEqual({
      mode: 'off',
      subject: 'taxi',
      clause: false,
    });
  });

  it.each([
    '@trav any good clubs tonight? is the beach day off?',
    '@trav any good clubs tonight? did you delete the photo?',
    '@trav any good clubs tonight? also is chase gone?',
    '@trav any good clubs tonight?',
    '@trav the taxi was €30. any good clubs tonight?',
    // round 1: no tab word and no take-off or delete verb in the clause
    '@trav is the taxi off? also any good clubs tonight?',
    '@trav is the pool open? and is the taxi gone today?',
    '@trav did you change the taxi? where are we eating now?',
    '@trav is it gone? also any good clubs',
  ])('"%s" has no status clause', (ask) => {
    expect(parseExpenseStatusClause(ask, ALL, NAMES)).toBeUndefined();
  });

  it('round 1: "it" in a quote-reply clause still counts', () => {
    expect(
      parseExpenseStatusClause('@trav is it gone? also any good clubs', ALL, NAMES, true),
    ).toEqual({
      mode: 'off',
      subject: undefined,
      clause: true,
    });
  });

  it('askClauses cuts at sentence ends and a comma before also / and, never inside an amount', () => {
    expect(askClauses('@trav taxi was €30.50. did you take it off? also, clubs?')).toEqual([
      '@trav taxi was €30.50',
      'did you take it off?',
      'also, clubs?',
    ]);
    expect(askClauses('did you take the taxi off, and any good clubs')).toEqual([
      'did you take the taxi off',
      'and any good clubs',
    ]);
  });
});

describe('round 1 (V8): offTabText agrees in number', () => {
  it('singular and plural', async () => {
    const { offTabText } = await import('./ledgerStatus.js');
    expect(offTabText('taxi', '€30')).toBe('yes, the taxi €30 is off the tab');
    expect(offTabText('cocktails', '€24')).toBe('yes, the cocktails €24 are off the tab');
    expect(offTabText('2 beers', '€8')).toBe('yes, the 2 beers €8 are off the tab');
    expect(offTabText('bus', '€3')).toBe('yes, the bus €3 is off the tab');
  });
});
