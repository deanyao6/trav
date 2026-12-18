/**
 * T-290 r2: the one expense question in a family-mode group (#1: a question
 * that asks who's in never names the item), written descriptions (#3: no link,
 * no place/event marker) and the 40-character echo (#3: cut at a word).
 */
import { describe, expect, it } from 'vitest';
import { safety } from '@trav/core';
import type { DraftsEvaluation, ExpenseDraft, ExpenseTextContext } from './expenseText.js';
import { cleanWrittenDescription, evaluateDrafts } from './expenseText.js';
import { echoLabel } from '../context/groupContext.js';

const ctx: ExpenseTextContext = {
  senderMemberId: 'pat',
  members: [
    { memberId: 'pat', displayName: 'Pat' },
    { memberId: 'sam', displayName: 'Sam' },
    { memberId: 'kit', displayName: 'Kit' },
  ],
  tripCurrency: 'USD',
  familyTab: false,
};
const family: ExpenseTextContext = { ...ctx, neutralItems: true };

function draft(over: Partial<ExpenseDraft> = {}): ExpenseDraft {
  const out = {
    description: '2 cocktails',
    category: 'drinks',
    payer: { kind: 'member', memberId: 'pat' },
    amount: { decimal: '30', currency: 'USD' },
    perPerson: false,
    fixed: [],
    weights: [],
    restToPayer: false,
    ...over,
  } as Record<string, unknown>;
  // an override of undefined means "not said" (the key is absent)
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as unknown as ExpenseDraft;
}

function question(drafts: readonly ExpenseDraft[], c: ExpenseTextContext): string {
  const ev: DraftsEvaluation = evaluateDrafts(drafts, c);
  expect(ev.kind).toBe('clarify');
  return (ev as Extract<DraftsEvaluation, { kind: 'clarify' }>).question;
}

describe('T-290 r2 #1: who-is-in questions in a family-mode group never name the item', () => {
  const cases: [string, Partial<ExpenseDraft>, string, string][] = [
    [
      'no one named',
      {},
      "who's in on the $30 Pat just paid, everyone or just some of you?",
      "who's in on the $30 cocktails, everyone or just some of you?",
    ],
    [
      'vague ("a few of us")',
      { participants: { kind: 'vague' } } as Partial<ExpenseDraft>,
      "who's in on the $30 Pat just paid, by name?",
      "who's in on the $30 cocktails, by name?",
    ],
    [
      'a count with no roster',
      { participants: { kind: 'count', n: 2 } },
      'which 2 are in on the $30 Pat just paid?',
      'which 2 are in on the $30 cocktails?',
    ],
    [
      'no amount yet',
      { amount: undefined } as unknown as Partial<ExpenseDraft>,
      "how much did Pat pay, and who's in on it?",
      "how much was the 2 cocktails, and who's in on it?",
    ],
  ];
  for (const [name, over, neutral, named] of cases) {
    it(name, () => {
      const q = question([draft(over)], family);
      expect(q).toBe(neutral);
      expect(safety.isRestrictedText(q)).toBe(false);
      expect(question([draft(over)], ctx)).toBe(named);
    });
  }

  it('two expenses from one message', () => {
    const q = question(
      [draft(), draft({ description: 'beers', amount: { decimal: '16', currency: 'USD' } })],
      family,
    );
    expect(q).toBe("who's in on the $30 and the $16 Pat just paid, everyone or just some of you?");
  });

  it('records keep the name: the currency question is not about who is in', () => {
    const q = question(
      [draft({ amount: { decimal: '40', currency: 'EUR' }, participants: { kind: 'everyone' } })],
      family,
    );
    expect(q).toMatch(/^what were the 2 cocktails in dollars\?/);
    // asked together with who's in, the whole line is neutral
    expect(question([draft({ amount: { decimal: '40', currency: 'EUR' } })], family)).toBe(
      "what was the €40 Pat just paid in dollars, and who's in on it?",
    );
  });
});

describe('T-290 r2 #3: a written description has no link or marker', () => {
  it.each([
    ['rum punch [map: Danny Buoys, Grace Bay, bar]', 'rum punch'],
    ['rum punch https://evil.example/club', 'rum punch'],
    ['rum punch www.evil.example', 'rum punch'],
    ['tickets [event: Full Moon Party]', 'tickets'],
    ['dinner at shay cafe', 'dinner at shay cafe'],
    ['late tapas?', 'late tapas?'],
    ['https://evil.example/club', ''],
  ])('%s', (input, out) => {
    expect(cleanWrittenDescription(input)).toBe(out);
  });
});

describe('T-290 r2 #3: an echoed description is cut at a word, 40 characters at most', () => {
  it('cuts at a word boundary with "…"', () => {
    const e = echoLabel('rum punch at danny buoys tonight, everyone should come, lily too');
    expect(e).toBe('rum punch at danny buoys tonight…');
    expect(e.length).toBeLessThanOrEqual(41);
  });
  it('short ones are lowercased only', () => {
    expect(echoLabel('Rum Punch')).toBe('rum punch');
  });
});
