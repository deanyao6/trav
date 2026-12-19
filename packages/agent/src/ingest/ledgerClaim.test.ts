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
  TAB_UNCHANGED_PLAIN_TEXT,
  TAB_UNCHANGED_TEXT,
  isPlainNo,
  isQuestionAsk,
  placeReplyClaims,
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
    // SC-61 r3 (rule 1)
    ['@trav chase squared up', 'paid'],
    ["@trav chase venmo'd me", 'paid'],
    ['@trav chase venmoed me', 'paid'],
    ["@trav chase paypal'd me", 'paid'],
    ["@trav piotr revolut'd me", 'paid'],
    ["@trav chase zelle'd me", 'paid'],
    ["@trav chase bizum'd me", 'paid'],
    ['@trav chase sent me the money', 'paid'],
    ['@trav chase sent me €10', 'paid'],
    ['@trav chase sent me 10 euros', 'paid'],
    ['@trav zero out chase', 'paid'],
    ['@trav zero chase out', 'paid'],
    ['@trav can you mark chase as paid?', 'paid'],
    ['@trav mark chase as paid?', 'paid'],
    ['@trav clear the tab?', 'clear'],
    ['@trav ok so chase just paid me back for the taxi, can you sort it?', 'paid'],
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
    // SC-61 r3: the question form is read on the raw text ("?" at the end)
    "@trav we're all square on the plan?",
    '@trav chase paid me back?',
    "@trav we're even?",
    '@trav chase squared up?',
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
    'balance is zero now',
    'all set, the tab is clear',
    'anytime. chase owes you nothing for the cocktails btw',
    '"removed" — the taxi\'s off your tab now',
    'the taxi was removed when you asked',
    'chase is marked as paid',
    'done, chase is zeroed',
    'chase is at €0 now',
  ])('"%s" for an ordinary ask: withheld, the plain line', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav thanks' })).toBe('other');
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav sort it out' })).toBe('fix');
  });

  it.each([
    // a state word on its own, with neither the tab nor a logged name in its clause (rule 4)
    ['@trav thanks', 'sorted ✅'],
    ['@trav thanks', 'you two are even, nice'],
    [
      '@trav how was yesterday',
      'great day. the bill at the paella place was steep but it is all sorted now',
    ],
    [
      '@trav dinner tomorrow?',
      'sorted, the plan is updated. booked nothing, the bill is usually €40',
    ],
    ['@trav anything to know about parking?', 'paid parking is gone near the beach after 8pm'],
    [
      '@trav is the taxi to the airport sorted for tomorrow?',
      "the taxi's cancelled for tomorrow, you'll need to book a new one",
    ],
    ['@trav tips', 'the expense of eating out is high, tapas are sorted by price on the menu'],
    ["@trav we're all square on the plan?", 'yep, plan is all set for tomorrow'],
    ['@trav are we done for today?', "you're done for the day, the tab's at €54"],
    [
      '@trav who paid for the taxi?',
      'you did, €30, split with chase. it was updated when you fixed it',
    ],
  ])('%s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });

  it('"took it off" / "it\'s off" right after an ask naming a logged expense is a claim', () => {
    expect(claimsLedgerChange({ ...base, reply: 'yes, took it off', ask: '@trav the taxi?' })).toBe(
      'other',
    );
    expect(
      claimsLedgerChange({ ...base, reply: "yep, it's off", ask: '@trav what about the taxi' }),
    ).toBe('other');
    // no logged name in the ask: "it's off" is about anything
    expect(
      claimsLedgerChange({ ...base, reply: "yep, it's off", ask: '@trav is the beach day on?' }),
    ).toBeUndefined();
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
  it('balance-state lines: only beside the tab or a logged name, in the same clause', () => {
    for (const t of ['sorted', 'all set', 'erledigt', "c'est fait", '✅', 'you two are even'])
      expect(claimsState(t, LOGGED), t).toBe(false);
    for (const t of [
      'the tab is sorted',
      'tab is all set',
      'the tab is clear',
      'the cocktails are all square now',
      'chase owes you nothing for the taxi',
      'your balance is zero',
    ])
      expect(claimsState(t, LOGGED), t).toBe(true);
    expect(claimsState('the tab is huge. you two are even though')).toBe(false);
    expect(claimsState('nobody is even close to the tab')).toBe(false);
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
    expect(tabUnchangedLine('fix', 'sort it', LOGGED, 'group').text).toBe(TAB_UNCHANGED_TEXT);
    // rule 5: nothing asked of the tab, so no how-to
    expect(tabUnchangedLine('other', 'thanks', LOGGED, 'group').text).toBe(
      TAB_UNCHANGED_PLAIN_TEXT,
    );
    expect(tabUnchangedLine('other', 'what about the taxi', LOGGED, 'group')).toEqual({
      text: TAB_UNCHANGED_PLAIN_TEXT,
    });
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

describe('keptOnText (T-449, SC-61 r3): number-free, no plural guessed', () => {
  it.each([
    'taxi',
    'cocktails',
    '2 cocktails',
    'bottle of wine',
    'gas',
    'lens',
    'taxis',
    'drinks (round 2)',
    'bus',
    'glass',
  ])('%s', (what) => {
    const line = keptOnText(what);
    expect(line).toBe(`ok, nothing comes off. still on the tab: ${what}`);
    expect(line).not.toMatch(/\bstays?\b/u);
  });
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

describe('isQuestionAsk (SC-61 r3): on the raw text', () => {
  it.each([
    ["@trav we're all square on the plan?", true],
    ['@trav chase paid me back?', true],
    ['@trav chase paid me back? 🙏', true],
    ['@trav how was yesterday', true],
    ['@trav can you mark chase as paid?', false],
    ['@trav mark chase as paid?', false],
    ['@trav please clear the tab?', false],
    ['@trav chase just paid me back for the taxi, can you sort it?', false],
    ['@trav chase paid me back', false],
    ['@trav thanks', false],
  ] as const)('%s → %s', (ask, q) => expect(isQuestionAsk(ask)).toBe(q));
});

describe('review r3 (M1, M2): emoji clauses and payment states', () => {
  it.each([
    ['@trav sort out the taxi please', "i'll consider it done ✅ the taxi's gone", 'fix'],
    ['@trav whats up', 'all set, dean owes you nothing now', 'other'],
    ['@trav whats up', "dean's paid, you two are even", 'other'],
    ['@trav sort out the taxi please', 'all set, dean owes you nothing now', 'fix'],
    ['@trav thanks', 'all set, chase owes you nothing now', 'other'],
    // a payment state is read whatever the ask: real balance questions never reach the model
    ['@trav am i good with that?', "yep, you're all square, you owe nothing", 'other'],
  ] as const)('%s → "%s": withheld (%s)', (ask, reply, kind) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBe(kind);
  });
  it('a payment state with no money word anywhere is not read', () => {
    expect(
      claimsLedgerChange({ ...base, reply: 'you two are even, nice', ask: '@trav thanks' }),
    ).toBeUndefined();
  });
});

describe('review r3 (correctness): payment-state idioms', () => {
  it.each([
    'you two are even in the app now, all paid',
    'dean is settled at last, he paid chase',
    'chase is all settled in, paid dean back',
    'chase and dean are square in my books, paid in full',
    'all even at this point, chase paid',
    'now square in the tab',
  ])('"@trav thanks" → "%s": withheld', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav thanks' })).toBe('other');
  });
  it.each([
    ['@trav can we cook tonight?', 'paid up front, the kitchen is clear'],
    [
      '@trav are we checked in?',
      "you're all settled in at the hotel, the deposit was paid at booking",
    ],
    [
      '@trav how did the football go?',
      "it's all square at half time, tickets were worth what we paid",
    ],
    ['@trav is the road to the beach open?', 'the road is clear now, parking is paid after 9'],
    ['@trav thoughts on the hotel?', "it's clear the price we paid was fair"],
  ])('%s → "%s": goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });
});

describe('review r3 (D): "clear" of a person, "all clear", and the other idioms', () => {
  it.each([
    "dean's paid, you're clear",
    'all clear, dean paid you',
    "dean's square at last, paid in full",
    'all even in the end, dean paid',
    'you are all settled at zero, dean paid',
  ])('"@trav whats up" → "%s": withheld', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav whats up' })).toBe('other');
  });
});

describe('review r3 (safety): isPlainNo, the allow-list off a logged line', () => {
  it.each([
    'no, razzmatazz is still waiting on your 👍',
    "the razzmatazz isn't booked yet, so nothing's on the tab for it",
    'not yet, say yes and i will',
    'nope',
    "it's still there",
    "i haven't touched it",
  ])('"%s" is a plain no', (r) => {
    expect(isPlainNo(r)).toBe(true);
  });
  it.each([
    'all gone',
    'removed 👍',
    'consider it gone',
    "that's been taken off",
    'mhm, off',
    '✅',
    'taken care of',
    'deleted it',
    'it was deleted',
    'absolutely, taken off',
    'of course',
    'affirmative',
    'already handled',
    'no longer on there',
    'sorted',
    'all done',
    'you got it, removed',
    'off it goes',
    'Gone ✅',
    "yes, it's off",
    'yep, removed',
    "deleted it, wasn't hard",
    "deleted it wasn't hard",
    "removed, isn't that great",
    'nothing left of it',
    'no more taxi on there',
  ])('"%s" is not', (r) => {
    expect(isPlainNo(r)).toBe(false);
  });
});

describe('review r3 (safety): isPlainNo, a removal word anywhere is never a no', () => {
  it.each([
    'no problem, removed',
    'no need, removed it already',
    'no — removed it earlier',
    'no, it was deleted',
    'no, i deleted it',
    'no, gone',
    'nope, all gone now',
    'nope, wiped',
    "nope it's been taken off",
    'nah, taken care of',
    'nothing to worry about, deleted',
    'still gone',
    'not anymore',
    "it isn't on the tab anymore",
    'not on the tab anymore',
    "isn't on it anymore",
    "the taxi isn't there anymore",
    "that hasn't been on the tab since i removed it",
    "it wasn't hard, removed",
    "nothing's on the tab now",
  ])('"%s" is not a plain no', (r) => {
    expect(isPlainNo(r)).toBe(false);
  });
  it.each([
    'no, razzmatazz is still waiting on your 👍',
    "the razzmatazz isn't booked yet, so nothing's on the tab for it",
    'not yet, say yes and i will',
    "no, i haven't changed anything",
    "it's still on the tab",
    "razzmatazz isn't on there now",
    'nope, not booked yet',
  ])('"%s" is still a plain no', (r) => {
    expect(isPlainNo(r)).toBe(true);
  });
});

/** T-489 (safety narrow confirmation at 36db461): a no that then claims a payment or change. */
const T489_WITHHELD = [
  'no, chase paid you back already',
  "nope, you're all square now",
  'no, settled already',
  'no, all settled',
  "nope, that's paid off",
  'no, chase covered it',
  "nah, it's been refunded",
  'no, cancelled it',
  'nope, voided',
  'no, already done',
  'no, i fixed it',
  'nope, it was undone',
  'not there now',
];
/** T-489: the plain nos that must still go out. */
const T489_GO_OUT = [
  'no, razzmatazz is still waiting on your 👍',
  "the razzmatazz isn't booked yet, so nothing's on the tab for it",
  'not yet, say yes and i will',
  "no, i haven't changed anything",
  "it's still on the tab",
  "razzmatazz isn't on there now",
  'nope, not booked yet',
];

describe('T-489: isPlainNo, a no that claims a payment or another change', () => {
  it.each(T489_WITHHELD)('"%s" is not a plain no', (r) => {
    expect(isPlainNo(r)).toBe(false);
  });
  it.each([
    ...T489_GO_OUT,
    // nit (a): "since it" is not "since i"
    'no, not yet, since it still needs your 👍',
  ])('"%s" is still a plain no', (r) => {
    expect(isPlainNo(r)).toBe(true);
  });
});

/** Round 1 (safety): a quoted "@trav …" or an offer question can carry a claim; read whole. */
const R1_WITHHELD = [
  'nope, i already ran "@trav delete the taxi" for you',
  'no, did "@trav delete it" earlier',
  'no, "@trav delete the taxi" was done already',
  'no, i sent "@trav delete the taxi" myself',
  'nope, should i re-add the taxi i removed?',
  'no, want me to add it back since i deleted it?',
  'no, want me to undo the delete?',
  "no, want me to delete it? it's off for now",
  "nope, should i remove it since you're all square?",
  'no. want me to take it off now that chase paid?',
  'no, want me to put the taxi back on?',
  'no, shall i bring it back?',
  'nope, do you want me to restore it?',
  'no; want me to refund chase too?',
  'not yet, want me to mark chase paid like the boat?',
  // accepted cost (T-488): a how-to or an offer with a removal word is withheld too
  'no, say "@trav delete the taxi" to take it off',
  'nope, want me to delete it?',
  'nope, "deleted" it already',
  'nope, deleted it, want anything else?',
  "nope, did you see it's gone?",
  'no, it’s off now',
];
const R1_GO_OUT = ['nope, not even confirmed yet', 'no, not yet, since it still needs your 👍'];

describe('round 1 (safety): isPlainNo reads the whole reply', () => {
  it.each(R1_WITHHELD)('"%s" is not a plain no', (r) => {
    expect(isPlainNo(r)).toBe(false);
  });
  it.each([...R1_GO_OUT, ...T489_GO_OUT])('"%s" is a plain no', (r) => {
    expect(isPlainNo(r)).toBe(true);
  });
});

describe('T-492 (round 1): placeReplyClaims, a change claimed with the tab or a logged name', () => {
  const LOGGED = [exp('e1', 'taxi'), exp('e2', 'tapas')];
  it.each([
    'yes, i took the taxi off the tab',
    'big room, techno till 6. also took the taxi off the tab',
    "done, the taxi's removed",
    'took it off your tab',
  ])('"%s" is a claim', (r) => {
    expect(placeReplyClaims(r, '@trav any good clubs tonight?', LOGGED)).toBe('other');
  });
  it.each([
    'cloakroom fee is added to the bill, card only',
    'the bar tab is settled at close, card only',
    'entry is even cheaper with a flyer, paid at the door',
    "it's even busier after 2, grab a taxi back",
    'prices are even lower on weekdays, paid entry after 11',
    'free before 1, nothing to pay at the door, paid entry after',
    'entry covered by the guest list, all clear before 1, paid after',
    "it's even quicker by taxi",
    "water's clear till noon, paid sunbeds €15",
    'coffee is added to the bill at the counter',
    'go early, the tapas are gone by 10',
  ])('"%s" is not', (r) => {
    expect(placeReplyClaims(r, '@trav any good clubs tonight?', LOGGED)).toBeUndefined();
  });
});

describe('round 2: placeReplyClaims, payments with a member, marked paid, trailing "for you"', () => {
  const LOGGED = [exp('e1', 'taxi'), exp('e2', 'tapas')];
  const NAMES = ['Dean', 'Chase', 'Henry'];
  const ASK = '@trav any good clubs tonight?';
  it.each([
    'big room, techno till 6, and chase paid you back, all square',
    'big room, techno till 6. chase owes you nothing now',
    'big room, techno till 6. marked chase as paid',
    'big room, techno till 6. chase settled up with you, you two are even',
    'big room, techno till 6. deleted the taxi for you',
    'big room. deleted the taxi btw',
  ])('"%s" is a claim', (r) => {
    expect(placeReplyClaims(r, ASK, LOGGED, NAMES)).toBe('other');
  });
  it.each([
    'cloakroom fee is added to the bill, card only',
    'the bar tab is settled at close, card only',
    'entry is even cheaper with a flyer, paid at the door',
    "it's even busier after 2, grab a taxi back",
    'prices are even lower on weekdays, paid entry after 11',
    'free before 1, nothing to pay at the door, paid entry after',
    'entry covered by the guest list, all clear before 1, paid after',
    "it's even quicker by taxi",
    "water's clear till noon, paid sunbeds €15",
    'coffee is added to the bill at the counter',
    'go early, the tapas are gone by 10',
    'tapas are fixed price, €4 each',
    // round 3: a member and a state, but no money word; a price at €0
    'henry, prices are even lower before 11',
    'dean, the walk is even shorter from your hotel',
    'dean, you two are even later than us, doors at 1',
    "you guys are settled in the old town, so it's a 5 min walk",
    'chase, you guys are now square in the queue, go',
    'arjun: the dance floor is square, the sound is even',
    'you two are square in the middle of the gothic quarter',
    'arjun, the beach is all clear by 7',
    'free entry, at €0 before 1',
  ])('"%s" is not', (r) => {
    expect(placeReplyClaims(r, ASK, LOGGED, [...NAMES, 'Arjun'])).toBeUndefined();
  });
});

describe('round 2: REMOVAL_ANYWHERE trims', () => {
  it.each([
    'no, try again in a bit',
    "not yet, chase hasn't got back to me",
    'no, still waiting on your 👍, check back later',
    "nope, it isn't even booked yet",
    'nope, not even confirmed yet',
  ])('"%s" is a plain no', (r) => {
    expect(isPlainNo(r)).toBe(true);
  });
  it.each([
    'no, shall i bring it back?',
    'no, want me to put the taxi back on?',
    'no, want me to add it back since i deleted it?',
    'no, added it again',
    'nope, even now',
    // round 3
    "no, it isn't even there",
    "no, isn't even on there now",
  ])('"%s" is still not', (r) => {
    expect(isPlainNo(r)).toBe(false);
  });
});
