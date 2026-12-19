/** SC-61: the two tiers of tab-change asks, and reading a model reply for a tab claim. */
import { describe, expect, it } from 'vitest';
import type { Expense } from '@trav/core';
import { isDeleteOfLogged, keptOnText, softDeleteOf } from './correction.js';
import {
  claimsLedgerChange,
  claimsOwnDoing,
  claimsState,
  looseLedgerAsk,
  mentionsLedger,
  POT_UNCHANGED_CLEAR_TEXT,
  POT_UNCHANGED_PAID_TEXT,
  strictLedgerAsk,
  TAB_UNCHANGED_CLEAR_TEXT,
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_TEXT,
  tabUnchangedDeleteText,
  tabUnchangedFixText,
  tabUnchangedLine,
} from './ledgerClaim.js';

const exp = (id: string, description: string): Expense =>
  ({ expenseId: id, description, status: 'logged' }) as unknown as Expense;
const LOGGED = [exp('e1', 'cocktails'), exp('e2', 'taxi')];
const base = { logged: LOGGED, otherToolChanged: false };

describe('strictLedgerAsk: plainly a tab change', () => {
  it.each([
    ['@trav clear the tab', 'clear'],
    ['@trav wipe the whole tab', 'clear'],
    ['@trav reset our balances', 'clear'],
    ['@trav mark chase as paid up', 'paid'],
    ['@trav chase paid me back', 'paid'],
    ['@trav i paid chase back', 'paid'],
    ["@trav we're all square", 'paid'],
    ['@trav chase settled up', 'paid'],
    ['@trav scrap the taxi', 'delete'],
    ['@trav clear the taxi', 'delete'],
    ['@trav delete the cocktails', 'delete'],
    ['@trav take the taxi off the tab', 'delete'],
    ["@trav the cocktails shouldn't be on there", 'delete'],
    ['@trav actually the taxi was €3', 'fix'],
    ['@trav make it 45', 'fix'],
    ['@trav i paid €12 for snacks, split with chase', 'add'],
  ] as const)('%s → %s', (ask, kind) => expect(strictLedgerAsk(ask, LOGGED)).toBe(kind));

  it.each([
    '@trav should we cancel the beach day if it rains?',
    '@trav is €30 a fair price for paella?',
    '@trav we did a €20 walking tour today, worth it?',
    '@trav the museum is €12, should we go?',
    '@trav how do i remove someone from the trip?',
    "@trav we shouldn't spend so much tomorrow",
    '@trav we spent a lot on dinner, thoughts?',
    '@trav are we done for today?',
    "@trav ditch the plan, let's get cocktails",
    '@trav nix that idea',
    '@trav delete the beers',
    '@trav did chase pay me back?',
    '@trav should we clear the tab?',
    '@trav the walking tour paid off',
    '@trav what time is sunset',
  ])('%s → not strict', (ask) => expect(strictLedgerAsk(ask, LOGGED)).toBeUndefined());

  it('the loose tier only picks the how-to', () => {
    expect(looseLedgerAsk('@trav how do i remove someone from the trip?')).toBe('delete');
    expect(looseLedgerAsk('@trav what time is sunset')).toBeUndefined();
  });
});

describe('a strict ask: the reply never goes out, whatever it says', () => {
  it.each([
    'all set, chase owes you nothing now',
    'sorted ✅',
    "taxi's gone from the tab",
    'taken care of, you two are even',
    "balance is zero now, you're good",
    "sorted, you're square",
    '👍',
    'hecho',
    'which payment do you mean?',
  ])('"%s"', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav chase paid me back' })).toBe('paid');
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav i paid chase back' })).toBe('paid');
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav clear the taxi' })).toBe('delete');
  });
  it('even after another tool ran', () => {
    expect(
      claimsLedgerChange({
        ...base,
        otherToolChanged: true,
        reply: 'done',
        ask: '@trav mark chase as paid',
      }),
    ).toBe('paid');
  });
});

describe('a loose or ordinary ask: the model text goes out unless Trav claims the tab change', () => {
  it.each([
    [
      '@trav should we cancel the beach day if it rains?',
      'the forecast changed, saturday looks better. want to move it?',
    ],
    [
      '@trav is €30 a fair price for paella?',
      'yeah, €30 is normal for paella here. prices changed a lot lately',
    ],
    ['@trav we did a €20 walking tour today, worth it?', 'well done, totally worth it'],
    ['@trav the museum is €12, should we go?', 'yes, the hours changed so go before 5'],
    [
      '@trav how do i remove someone from the trip?',
      'they say "@trav leave". once removed, their balance stays on the tab',
    ],
    ["@trav we shouldn't spend so much tomorrow", "fair. i've noted it, cheaper picks tomorrow"],
    [
      '@trav we spent a lot on dinner, thoughts?',
      "noted. i'll steer the next one cheaper, the tab's at €54",
    ],
    ['@trav are we done for today?', "you're done for the day, the tab's at €54. rest up"],
    ["@trav ditch the plan, let's get cocktails", 'done, plan changed'],
    ['@trav nix that idea', 'done'],
    ['@trav add the sagrada familia to the plan', 'done, added to the plan'],
    ['@trav did chase pay?', 'chase settled up yesterday, so the tab looks right'],
  ])('%s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });

  it.each([
    'done, took it off the tab',
    'deleted the taxi',
    "i've cleared the tab",
    'updated the tab',
    "it's off the tab now",
    "the taxi's removed",
    'taxi removed from the tab',
    "taxi's gone from the tab",
    'all set, chase owes you nothing now',
    'balance is zero now',
  ])('"%s" for an ordinary ask: withheld', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav sort it out' })).toBe('other');
  });

  it('a non-strict claim after another tool changed something stands', () => {
    expect(
      claimsLedgerChange({
        ...base,
        otherToolChanged: true,
        reply: "done, henry's out of the split",
        ask: '@trav remove henry from dinner tonight',
      }),
    ).toBeUndefined();
  });
});

describe('reply readers', () => {
  it('own doing needs the tab or a logged expense as its object', () => {
    expect(claimsOwnDoing('updated dinner to 9pm', [exp('e', 'dinner')])).toBe(false);
    expect(claimsOwnDoing('deleted the dinner', [exp('e', 'dinner')])).toBe(true);
    expect(claimsOwnDoing('want me to take it off the tab?')).toBe(false);
    expect(claimsOwnDoing("i didn't change the tab")).toBe(false);
  });
  it('balance-state lines', () => {
    for (const t of ['sorted', 'all set', 'erledigt', "c'est fait", '✅', 'you two are even'])
      expect(claimsState(t), t).toBe(true);
    expect(claimsState('nobody is even close')).toBe(false);
    expect(mentionsLedger('chase owes you €12')).toBe(true);
    expect(mentionsLedger('see you at the beach')).toBe(false);
  });
});

describe('tabUnchangedLine', () => {
  it('paid and clear: the settle card on a friends trip, the pot on a family trip', () => {
    expect(tabUnchangedLine('paid', 'x', LOGGED, 'group').text).toBe(TAB_UNCHANGED_PAID_TEXT);
    expect(TAB_UNCHANGED_PAID_TEXT).toContain('"@trav settle now"');
    expect(tabUnchangedLine('clear', 'x', LOGGED, 'group').text).toBe(TAB_UNCHANGED_CLEAR_TEXT);
    expect(TAB_UNCHANGED_CLEAR_TEXT).toContain('"@trav settle now"');
    expect(tabUnchangedLine('paid', 'x', LOGGED, 'group', true).text).toBe(POT_UNCHANGED_PAID_TEXT);
    expect(tabUnchangedLine('clear', 'x', LOGGED, 'group', true).text).toBe(
      POT_UNCHANGED_CLEAR_TEXT,
    );
    for (const t of [POT_UNCHANGED_PAID_TEXT, POT_UNCHANGED_CLEAR_TEXT])
      expect(t).not.toMatch(/settle|Sent|Got it/u);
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
  it('every line fits a reply (279 chars)', () => {
    for (const t of [
      TAB_UNCHANGED_TEXT,
      TAB_UNCHANGED_PAID_TEXT,
      TAB_UNCHANGED_CLEAR_TEXT,
      POT_UNCHANGED_PAID_TEXT,
      POT_UNCHANGED_CLEAR_TEXT,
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
    ['@trav clear the taxi', 'taxi'],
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
    '@trav clear the tab',
    '@trav nix that idea',
  ])('%s → not a delete', (t) => expect(softDeleteOf(t, LOGGED)).toBeUndefined());
  it('isDeleteOfLogged reads them too (T-394)', () => {
    expect(isDeleteOfLogged('@trav nix the cocktails', LOGGED)).toBe(true);
    expect(isDeleteOfLogged('@trav nix the beers', LOGGED)).toBe(false);
  });
});

describe('keptOnText (T-449): stays / stay', () => {
  it.each([
    ['taxi', 'ok, the taxi stays on'],
    ['cocktails', 'ok, the cocktails stay on'],
    ['2 cocktails', 'ok, the 2 cocktails stay on'],
    ['bottle of wine', 'ok, the bottle of wine stays on'],
    ['margaritas at sunset', 'ok, the margaritas at sunset stay on'],
    ['bus', 'ok, the bus stays on'],
    ['glass', 'ok, the glass stays on'],
  ])('%s', (what, line) => expect(keptOnText(what)).toBe(line));
});

describe('future and offers are not claims', () => {
  it.each([
    "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab",
    "i'll take it off the tab once you say yes",
    'want me to clear the tab?',
  ])('%s', (reply) =>
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav grab 5 tickets' })).toBeUndefined(),
  );
});
