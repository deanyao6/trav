/** SC-61: reading a model reply for a ledger claim, and the ask for a tab change. */
import { describe, expect, it } from 'vitest';
import type { Expense } from '@trav/core';
import { isDeleteOfLogged, softDeleteOf } from './correction.js';
import {
  claimsDone,
  claimsLedgerChange,
  ledgerChangeAsk,
  mentionsLedger,
  tabUnchangedLine,
  TAB_UNCHANGED_CLEAR_TEXT,
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_TEXT,
  tabUnchangedDeleteText,
  tabUnchangedFixText,
} from './ledgerClaim.js';

const exp = (id: string, description: string): Expense =>
  ({ expenseId: id, description, status: 'logged' }) as unknown as Expense;
const LOGGED = [exp('e1', 'cocktails'), exp('e2', 'taxi')];

describe('claimsDone', () => {
  it.each([
    'done, took it off the tab',
    'Done ✅',
    'all done',
    'removed!',
    'deleted the taxi',
    "taken off, you're good",
    "it's off the tab now",
    'marked chase as paid',
    'settled up',
    'cleared the tab',
    'got rid of it',
    'updated, chase owes you €12',
    'fixed it',
    'you two are all square',
    'done! nothing else changed',
  ])('claims: %s', (t) => expect(claimsDone(t)).toBe(true));

  it.each([
    "i didn't change the tab",
    "i haven't removed anything",
    "i can't delete expenses from here",
    'nothing changed, the taxi is still on the tab',
    'want me to take it off? say "@trav delete the taxi"',
    'the tab: chase owes dean €27',
    'sure, no worries',
  ])('no claim: %s', (t) => expect(claimsDone(t)).toBe(false));
});

describe('ledgerChangeAsk', () => {
  it.each([
    ['@trav clear the tab', 'clear'],
    ['@trav wipe the whole tab', 'clear'],
    ['@trav reset our balances', 'clear'],
    ['@trav mark chase as paid up', 'paid'],
    ['@trav chase paid me back', 'paid'],
    ["@trav we're all square", 'paid'],
    ['@trav scrap the taxi', 'delete'],
    ['@trav delete the beers', 'delete'],
    ['@trav take the wine off', 'delete'],
    ["@trav the cocktails shouldn't be on there", 'delete'],
    ['@trav actually the taxi was €3', 'fix'],
    ['@trav i paid €12 for snacks', 'add'],
    ['@trav what time is sunset', undefined],
    ['@trav add the sagrada familia to the plan', undefined],
  ] as const)('%s → %s', (ask, kind) => expect(ledgerChangeAsk(ask, LOGGED)).toBe(kind));
});

describe('claimsLedgerChange', () => {
  const base = { logged: LOGGED, otherToolChanged: false };
  it('a tab-change ask with any "done": a claim', () => {
    expect(claimsLedgerChange({ ...base, reply: 'done!', ask: '@trav clear the tab' })).toBe(
      'clear',
    );
  });
  it('a non-ledger ask: only a reply about the tab', () => {
    expect(
      claimsLedgerChange({ ...base, reply: 'done, added to the plan', ask: '@trav add gaudi' }),
    ).toBeUndefined();
    expect(
      claimsLedgerChange({ ...base, reply: 'done, off the tab', ask: '@trav sort it out' }),
    ).toBe('other');
    // Trav's own doing only: a report of what a member did is not a claim
    for (const reply of [
      'deleted the taxi, chase owes you €12 now',
      "i've cleared the tab",
      'updated the tab',
      "it's off the tab now",
    ])
      expect(claimsLedgerChange({ ...base, reply, ask: '@trav sort it out' }), reply).toBe('other');
    for (const reply of [
      'chase settled up yesterday, so the tab looks right',
      'dean already paid, nothing changed on the tab',
      'the tab was updated by dean this morning',
    ])
      expect(
        claimsLedgerChange({ ...base, reply, ask: '@trav did chase pay?' }),
        reply,
      ).toBeUndefined();
  });
  it('after another tool changed something: only a plainly ledger ask', () => {
    const t = { ...base, otherToolChanged: true };
    expect(
      claimsLedgerChange({
        ...t,
        reply: "done, henry's out of the split",
        ask: '@trav remove henry from dinner tonight',
      }),
    ).toBeUndefined();
    expect(
      claimsLedgerChange({ ...t, reply: 'done, added to the plan', ask: '@trav add gaudi' }),
    ).toBeUndefined();
    expect(claimsLedgerChange({ ...t, reply: 'done', ask: '@trav scrap the taxi' })).toBe('delete');
    expect(claimsLedgerChange({ ...t, reply: 'done', ask: '@trav mark chase as paid' })).toBe(
      'paid',
    );
  });
  it('a denial is not a claim', () => {
    expect(
      claimsLedgerChange({ ...base, reply: "i didn't change the tab", ask: '@trav clear the tab' }),
    ).toBeUndefined();
  });
  it('mentionsLedger', () => {
    expect(mentionsLedger('chase owes you €12')).toBe(true);
    expect(mentionsLedger('see you at the beach')).toBe(false);
  });
});

describe('tabUnchangedLine', () => {
  it('paid, clear, generic', () => {
    expect(tabUnchangedLine('paid', 'x', LOGGED, 'group').text).toBe(TAB_UNCHANGED_PAID_TEXT);
    expect(tabUnchangedLine('clear', 'x', LOGGED, 'group').text).toBe(TAB_UNCHANGED_CLEAR_TEXT);
    expect(tabUnchangedLine('other', 'sort it', LOGGED, 'group').text).toBe(TAB_UNCHANGED_TEXT);
  });
  it('naming a logged expense: its own how-to, a ledger record with a neutral form', () => {
    const d = tabUnchangedLine('delete', 'bin the taxi pls', LOGGED, 'dm');
    expect(d.text).toBe(tabUnchangedDeleteText('taxi', 'dm'));
    expect(d.text).toMatch(/in the group$/);
    expect(d.echoes).toContain('taxi');
    expect(d.neutral).toBe(TAB_UNCHANGED_TEXT);
    const f = tabUnchangedLine('fix', 'the cocktails are wrong', LOGGED, 'group');
    expect(f.text).toBe(tabUnchangedFixText('cocktails', 'group'));
  });
  it('every line fits a reply (4 lines, 279 chars)', () => {
    for (const t of [
      TAB_UNCHANGED_TEXT,
      TAB_UNCHANGED_PAID_TEXT,
      TAB_UNCHANGED_CLEAR_TEXT,
      tabUnchangedDeleteText('a forty character long expense name here', 'dm'),
      tabUnchangedFixText('a forty character long expense name here', 'dm'),
    ])
      expect(t.length).toBeLessThanOrEqual(279);
  });
});

describe('softDeleteOf (SC-61)', () => {
  it.each([
    ['@trav scrap the taxi', 'taxi'],
    ['@trav forget the taxi', 'taxi'],
    ['@trav nix the cocktails', 'cocktails'],
    ["@trav the cocktails shouldn't be on there", 'cocktails'],
    ['@trav get rid of the taxi', 'taxi'],
    ['@trav wipe the cocktails', 'cocktails'],
    ['@trav cancel the taxi expense', 'taxi'],
    ['@trav ditch the taxi off the tab', 'taxi'],
  ])('%s → delete %s', (t, subject) =>
    expect(softDeleteOf(t, LOGGED)).toEqual({ kind: 'delete', subject }),
  );
  it.each([
    '@trav scrap the beach day',
    '@trav forget it',
    '@trav cancel the taxi',
    '@trav cancel the razzmatazz tickets',
    '@trav forget park guell',
    '@trav scrap the trip',
    '@trav forget me',
  ])('%s → not a delete', (t) => expect(softDeleteOf(t, LOGGED)).toBeUndefined());
  it('isDeleteOfLogged reads them too (T-394)', () => {
    expect(isDeleteOfLogged('@trav nix the cocktails', LOGGED)).toBe(true);
    expect(isDeleteOfLogged('@trav nix the beers', LOGGED)).toBe(false);
  });
});

describe('"cancel the taxi" (no "expense"): not routed, but its how-to is the delete one', () => {
  it('kind delete only after a claim; after a card was cancelled by its tool, not a claim', () => {
    expect(ledgerChangeAsk('@trav cancel the taxi', LOGGED)).toBe('delete');
    expect(
      claimsLedgerChange({
        reply: 'done, cancelled',
        ask: '@trav cancel the razzmatazz tickets',
        logged: LOGGED,
        otherToolChanged: true,
      }),
    ).toBeUndefined();
  });
});
