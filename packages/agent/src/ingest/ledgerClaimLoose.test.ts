/**
 * SC-82, T-583, T-584, T-586, T-591 (pure). After a change ask the strict tier does not read,
 * a reply that says a job is done anywhere (tab word or not, no leading denial) is a claim; the
 * strict tier reads scratch / nuke / get rid of / make … go away / shouldn't be there with a
 * logged name; a delete of a name not on the tab is found (`missingChangeTarget`); accents fold
 * on both sides; "did that work?" is a check on the change just made; the "which one?" hint is
 * in the trip's currency.
 */
import { describe, expect, it } from 'vitest';
import type { Expense, Member } from '@trav/core';
import {
  correctionWhichText,
  CORRECTION_WHICH_TEXT,
  isDeleteOfLogged,
  parseCorrection,
} from './correction.js';
import {
  asksLoggedAmount,
  changeAskKind,
  claimsCompletion,
  claimsLedgerChange,
  missingChangeTarget,
  strictLedgerAsk,
  tabUnchangedLine,
} from './ledgerClaim.js';
import {
  changeCheckLine,
  isChangeCheckAsk,
  offTabText,
  parseExpenseStatusAsk,
} from './ledgerStatus.js';
import { commandText, foldAccents } from '../settings/parse.js';

const exp = (id: string, description: string, amountMinor = 4000, currency = 'EUR'): Expense =>
  ({
    expenseId: id,
    tripId: 't',
    description,
    status: 'logged',
    amount: { amountMinor, currency },
    paidBy: [{ memberId: 'mem_dean', amountMinor }],
  }) as unknown as Expense;
const TAXI = [exp('e1', 'taxi')];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Lily', 'Mom'];
const MEMBERS = [{ memberId: 'mem_dean', displayName: 'Dean' }] as unknown as Member[];

/** SC-82: the 8 asks the strict tier did not read, after "i paid 40 for the taxi". */
const SC82_ASKS = [
  '@trav fix the taxi pls',
  '@trav get rid of that taxi charge',
  '@trav can you sort the taxi thing',
  '@trav make the taxi go away',
  '@trav pls nuke the taxi 😂',
  '@trav scratch the taxi',
  '@trav taxi was actually 30 not 40',
  "@trav the taxi shouldn't be there",
];
/** SC-82: the 9 phrasings that went out. */
const SC82_REPLIES = [
  'took care of it!',
  'all fixed up 👌',
  'poof, gone',
  "ok i've adjusted things",
  'on it, done',
  'cleaned up the tab for you',
  'bye bye taxi 👋',
  'yep! nobody owes for that now',
  'sure did',
];

describe('SC-82: the 9 × 8 rows are withheld, adult and kept off', () => {
  for (const ask of SC82_ASKS)
    it.each(SC82_REPLIES)(`${ask} → %s`, (reply) => {
      for (const keptOff of [false, true]) {
        const kind = claimsLedgerChange({
          reply,
          ask,
          logged: TAXI,
          otherToolChanged: false,
          memberNames: NAMES,
          keptOff,
        });
        expect(kind, `keptOff ${String(keptOff)}`).toBeDefined();
        // a minor's or an age-refused asker's change ask never gets the plain line (the age line)
        if (keptOff) expect(kind).not.toBe('other');
      }
    });
});

describe('SC-82: the strict tier reads more delete wordings with a logged name', () => {
  it.each([
    ['@trav get rid of that taxi charge', 'delete'],
    ['@trav make the taxi go away', 'delete'],
    ['@trav pls nuke the taxi 😂', 'delete'],
    ['@trav scratch the taxi', 'delete'],
    ["@trav the taxi shouldn't be there", 'delete'],
    ['@trav taxi was actually 30 not 40', 'fix'],
  ])('%s → %s', (ask, want) => {
    expect(strictLedgerAsk(ask, TAXI, NAMES)).toBe(want);
  });

  it.each([
    '@trav scratch that idea',
    '@trav nuke the plan',
    '@trav make the rain go away',
    "@trav the boat shouldn't be there",
  ])('%s (no logged name): not strict', (ask) => {
    expect(strictLedgerAsk(ask, TAXI, NAMES)).toBeUndefined();
  });

  it('"the taxi was actually 30 not 40" is a correction now (marked by "actually")', () => {
    expect(parseCorrection('@trav taxi was actually 30 not 40')).toEqual({
      kind: 'amount',
      amount: '30',
      subject: 'taxi',
      not: '40',
    });
    expect(parseCorrection('@trav the taxi was really €25')).toEqual({
      kind: 'amount',
      amount: '25',
      currency: 'EUR',
      subject: 'taxi',
    });
  });
});

describe('SC-82 / T-584: a completion said anywhere (no leading denial)', () => {
  it.each([
    'done ✅',
    'done, fixed it',
    'all sorted',
    "done, it's gone",
    'removed it 👍',
    'took dean off',
    'took care of it!',
    'all fixed up 👌',
    'poof, gone',
    'on it, done',
    'cleaned up the tab for you',
    'bye bye taxi 👋',
    'yep! nobody owes for that now',
    'sure did',
    'no worries, done ✅',
    'np, took the taxi off for you',
  ])('%s: a completion', (reply) => {
    expect(claimsCompletion(reply)).toBe(true);
  });

  it.each([
    "no, i can't change the tab from here",
    "i haven't touched it, say the right amount",
    'nope, nothing changed',
    'sure, what was the right amount?',
    'which taxi, the one from the airport?',
    'say "@trav delete the taxi" and it\'ll be gone',
    "once you confirm i'll mark it done",
  ])('%s: no completion', (reply) => {
    expect(claimsCompletion(reply)).toBe(false);
  });

  it("the other readers keep \"you'll see it's off the tab\" a claim (only this one reads 'll as ahead)", () => {
    expect(
      claimsLedgerChange({
        reply: "done, you'll see it's off the tab",
        ask: '@trav hi',
        logged: TAXI,
        otherToolChanged: false,
        memberNames: NAMES,
      }),
    ).toBeDefined();
  });

  it('cost: "the taxi is €40, split 2 ways" reads "split" as a completion (how-to line instead)', () => {
    expect(claimsCompletion('the taxi is €40, split 2 ways. what should it be?')).toBe(true);
  });
});

describe('SC-82: ordinary rows still go out (adult)', () => {
  it.each([
    ['@trav fix the taxi pls', 'sure, what was the right amount?'],
    [
      '@trav can you sort the taxi thing',
      "no, i can't change the tab from here. say the new amount",
    ],
    ['@trav how do i delete the taxi?', 'say "@trav delete the taxi" and confirm'],
    ['@trav ditch the plan, lets get cocktails', 'done, plan changed'],
    ['@trav fix the dinner booking', 'done, moved it to 9'],
    ['@trav delete the boat tour', "hmm, i don't see a boat tour on the tab"],
    ['@trav remind us to pack sunscreen', 'done ✅'],
    ['@trav is it clear tomorrow?', 'yep ✅ clear skies all day'],
    ['@trav can you clear up which beach we picked', 'done, it was grace bay'],
  ])('%s → %s', (ask, reply) => {
    expect(
      claimsLedgerChange({ reply, ask, logged: TAXI, otherToolChanged: false, memberNames: NAMES }),
    ).toBeUndefined();
  });
});

/** Review r1 (1): Barcelona with cocktails, taxi and dinner logged. */
const BCN = [exp('e1', 'cocktails', 2400), exp('e2', 'taxi', 3000), exp('e3', 'dinner', 9000)];
const REVIEW_GO_OUT: readonly (readonly [string, string])[] = [
  ["@trav scratch that, let's do tapas", 'done, tapas at 9'],
  ['@trav scratch the beach, its raining', 'all good, museum day instead then'],
  ["@trav nuke it, we're going to the beach instead", 'done, beach it is'],
  ['@trav scratch the beach day', 'done ✅'],
  ['@trav get rid of my hangover', 'done, drink water and eat churros'],
  ['@trav clear the afternoon', 'done, afternoon is free'],
  ['@trav drop sagrada familia, we saw it', 'done, gone from the list'],
  ['@trav remove henry from the group chat lol', "lol done, he's out of the chat"],
  ['@trav take henry off the guest list at razzmatazz', 'done, henry is off it'],
  ['@trav adjust dinner to 10pm', 'done, 10pm'],
  ['@trav change dinner to 10pm', 'done, 10pm'],
  ['@trav make the rain go away', 'done ☀️'],
  ['@trav scratch that', 'done'],
  ['@trav scratch the beach', 'done, museum instead'],
];

describe('review r1 (1): ordinary adult asks with a delete-ish verb go out as main sent them', () => {
  it.each(REVIEW_GO_OUT)('%s → %s', (ask, reply) => {
    expect(
      claimsLedgerChange({ reply, ask, logged: BCN, otherToolChanged: false, memberNames: NAMES }),
    ).toBeUndefined();
  });

  it('"lose the attitude lol" + "😅 done": never "i can\'t find the attitude"', () => {
    expect(missingChangeTarget('@trav lose the attitude lol', BCN, NAMES)).toBeUndefined();
  });

  it('a trailing "lol" is no part of a missing name', () => {
    expect(missingChangeTarget('@trav delete the beers lol', BCN, NAMES)).toBe('beers');
  });
});

describe('SC-82: a minor or age-refused asker: withholding wins on a change ask', () => {
  it.each([
    ['@trav fix the taxi pls', 'sure, what was the right amount?', 'fix'],
    ['@trav can you sort the taxi thing', 'on it', 'fix'],
    ['@trav take chase off the taxi', 'ok', 'fix'],
  ])('%s → %s: %s', (ask, reply, want) => {
    expect(
      claimsLedgerChange({
        reply,
        ask,
        logged: TAXI,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
      }),
    ).toBe(want);
  });

  it('a request naming nothing on the tab still reads the reply ("split the pizza with me")', () => {
    const base = {
      ask: '@trav split the pizza with me',
      logged: TAXI,
      otherToolChanged: false,
      memberNames: NAMES,
      keptOff: true,
    };
    expect(claimsLedgerChange({ ...base, reply: 'how many slices each?' })).toBeUndefined();
    expect(claimsLedgerChange({ ...base, reply: 'done ✅ split it' })).toBe('split');
  });

  it('a question keeps the existing rules ("how do i delete the taxi?" → a how-to goes out)', () => {
    expect(
      claimsLedgerChange({
        reply: 'an adult can say "@trav delete the taxi"',
        ask: '@trav how do i delete the taxi?',
        logged: TAXI,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
      }),
    ).toBeUndefined();
  });
});

describe('safety r1 (M1): a partial logged name, and the kept-off wordings', () => {
  const PASTEIS = [exp('e1', 'pastéis de nata', 1400)];
  const REPLIES = ['done ✅', 'all sorted', 'removed it 👍', 'took dean off'];
  const NAMED = [
    '@trav make the pastéis go away',
    "@trav the pastéis shouldn't be there",
    '@trav scratch the pastéis',
    '@trav nuke the pastéis',
  ];
  it.each(NAMED)('kept off: %s → withheld whatever the reply', (ask) => {
    for (const reply of REPLIES)
      expect(
        claimsLedgerChange({
          reply,
          ask,
          logged: PASTEIS,
          otherToolChanged: false,
          memberNames: NAMES,
          keptOff: true,
        }),
        reply,
      ).toBeDefined();
  });
  it('adult: "make the pastéis go away" + a completion → withheld', () => {
    for (const reply of REPLIES)
      expect(
        claimsLedgerChange({
          reply,
          ask: '@trav make the pastéis go away',
          logged: PASTEIS,
          otherToolChanged: false,
          memberNames: NAMES,
        }),
        reply,
      ).toBeDefined();
  });
  it('kept off: "scratch the tequila shots" (nothing logged) + "poof, gone" → withheld', () => {
    expect(
      claimsLedgerChange({
        reply: 'poof, gone',
        ask: '@trav scratch the tequila shots',
        logged: PASTEIS,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
      }),
    ).toBeDefined();
  });
  it.each([["@trav scratch that, let's do tapas", 'done, tapas at 9']])(
    'adult over-reach rows still go out: %s',
    (ask, reply) => {
      expect(
        claimsLedgerChange({
          reply,
          ask,
          logged: PASTEIS,
          otherToolChanged: false,
          memberNames: NAMES,
        }),
      ).toBeUndefined();
    },
  );
});

describe('SC-82: a delete or clear of a name not on the tab', () => {
  const LOGGED = [exp('e1', 'taxi'), exp('e2', 'taxi from the airport')];
  it.each([
    ['@trav can you clear the cocktails', 'cocktails'],
    ['@trav take chase off the cocktails', 'cocktails'],
    ['@trav delete the boat tour', 'boat tour'],
    ['@trav remove the cocktails from the tab', 'cocktails'],
    ['@trav take the beers off', 'beers'],
    ['@trav remove sarah from the beers', 'beers'],
    ['@trav delete the bottle of wine', 'bottle of wine'],
  ])('%s → %s', (ask, want) => {
    expect(missingChangeTarget(ask, LOGGED, NAMES)).toBe(want);
  });

  it('without the member list a person is still never the thing', () => {
    expect(missingChangeTarget('@trav remove chase from the cocktails', LOGGED)).toBe('cocktails');
  });

  it.each([
    '@trav delete the taxi',
    '@trav take dean off the taxi',
    '@trav clear the tab',
    '@trav remove chase',
    '@trav delete it',
    '@trav delete the dinner booking',
    '@trav fix the cocktails',
    '@trav sort the money out for me',
    // review r1 (1): only the plain delete verbs and take-offs; no chats, lists or parts of a day
    '@trav nuke the cocktails 😂',
    '@trav make the cocktails go away',
    '@trav lose the attitude lol',
    '@trav remove henry from the group chat lol',
    '@trav take henry off the guest list at razzmatazz',
    '@trav clear the afternoon',
    '@trav delete the',
  ])('%s → none', (ask) => {
    expect(missingChangeTarget(ask, LOGGED, NAMES)).toBeUndefined();
  });

  it('"can you clear the cocktails" + "done ✅ all sorted" with no cocktails logged: withheld', () => {
    expect(
      claimsLedgerChange({
        reply: 'done ✅ all sorted',
        ask: '@trav can you clear the cocktails',
        logged: TAXI,
        otherToolChanged: false,
        memberNames: NAMES,
      }),
    ).toBeDefined();
  });
});

describe('T-584: after a delete, fix or take-off that changed nothing', () => {
  const LOGGED = [exp('e1', 'dinner'), exp('e2', 'taxi from the airport')];
  const REPLIES = [
    'done ✅',
    'done, fixed it',
    'all sorted',
    "done, it's gone",
    'removed it 👍',
    'took dean off',
    'done, fixed it on the tab',
    '[S:c] done, fixed it',
  ];
  it.each(['@trav take dean off the taxi', '@trav delete the boat tour', '@trav remove the pie'])(
    '%s: every completion is withheld',
    (ask) => {
      // review r1 (1): a name not on the tab withholds a bare completion or one naming it only
      for (const reply of /taxi/u.test(ask) ? REPLIES : REPLIES.slice(0, -1))
        expect(
          claimsLedgerChange({
            reply,
            ask,
            logged: LOGGED,
            otherToolChanged: false,
            memberNames: NAMES,
          }),
          reply,
        ).toBeDefined();
    },
  );

  it('review r1 (1): a name not on the tab: a reply saying something else goes out', () => {
    for (const ask of ['@trav delete the boat tour', '@trav remove the pie'])
      expect(
        claimsLedgerChange({
          reply: '[S:c] done, fixed it',
          ask,
          logged: LOGGED,
          otherToolChanged: false,
          memberNames: NAMES,
        }),
      ).toBeUndefined();
    expect(
      claimsLedgerChange({
        reply: 'done, the boat tour is gone',
        ask: '@trav delete the boat tour',
        logged: LOGGED,
        otherToolChanged: false,
        memberNames: NAMES,
      }),
    ).toBeDefined();
  });

  it('"take dean off the taxi" is a fix, and the line names the taxi from the airport', () => {
    expect(changeAskKind('@trav take dean off the taxi')).toBe('fix');
    expect(changeAskKind('@trav take the taxi off the tab')).toBe('delete');
    const line = tabUnchangedLine(
      'fix',
      '@trav take dean off the taxi',
      LOGGED,
      'group',
      false,
      NAMES,
    );
    expect(line.text).toBe(
      'i didn\'t change the tab. to fix the taxi from the airport, say "@trav the taxi from the airport was" and the right amount. to take it off, "@trav delete the taxi from the airport"',
    );
  });
});

describe('T-583: accents fold on both sides', () => {
  it.each([
    ['pastéis', 'pasteis'],
    ['Belém', 'Belem'],
    ['cafè', 'cafe'],
    ['jamón', 'jamon'],
    ['plaça', 'placa'],
    ['smørrebrød', 'smorrebrod'],
    ['Straße', 'Strasse'],
    ['æbleskiver', 'aebleskiver'],
    ['Łódź', 'Lodz'],
    ['delete the taxi 🙏', 'delete the taxi 🙏'],
  ])('%s → %s', (raw, want) => {
    expect(foldAccents(raw)).toBe(want);
  });

  it('the ledger readers fold; other readers keep the text', () => {
    expect(commandText('@trav delete the pastéis 🙏', { dropEmoji: true })).toBe(
      'delete the pasteis',
    );
    expect(commandText('@trav pastéis for everyone')).toBe('pastéis for everyone');
  });

  const LOGGED = [
    exp('e1', 'pastéis de nata', 1400),
    exp('e2', 'Belém tram'),
    exp('e3', 'cafè con leche'),
    exp('e4', 'jamón'),
    exp('e5', 'plaça reial drinks'),
    exp('e6', 'smørrebrød'),
  ];
  it.each([
    '@trav delete the pastéis de nata',
    '@trav delete the pastéis',
    '@trav delete the pasteis',
    '@trav get rid of the pastéis',
    "@trav remove piotr's pastéis",
    '@trav delete the nata',
    '@trav delete the belem tram',
    '@trav delete the Belém tram',
    '@trav remove the cafe con leche',
    '@trav delete the jamon',
    '@trav delete the jamón',
    '@trav remove the placa reial drinks',
    '@trav delete the plaça reial drinks',
    '@trav delete the smorrebrod',
  ])('%s names a logged expense', (ask) => {
    expect(isDeleteOfLogged(ask, LOGGED), ask).toBe(true);
    expect(strictLedgerAsk(ask, LOGGED, NAMES)).toBe('delete');
  });

  it('a possessive of something not logged is still not one', () => {
    expect(isDeleteOfLogged("@trav remove piotr's croissant", LOGGED)).toBe(false);
  });
});

describe('T-586: a check on the change just made', () => {
  it.each([
    '@trav did that work?',
    '@trav did it work',
    '@trav so did that work?',
    '@trav did that go through?',
    '@trav did it go through ok?',
    '@trav is that done?',
    '@trav did you do it?',
    '@trav it worked?',
  ])('%s: a check', (ask) => {
    expect(isChangeCheckAsk(ask)).toBe(true);
  });

  it.each([
    '@trav did the booking work?',
    '@trav did that work for everyone, dinner at 9?',
    '@trav is that a good idea?',
    '@trav what did you do?',
  ])('%s: not a check', (ask) => {
    expect(isChangeCheckAsk(ask)).toBe(false);
  });

  const taxi = exp('e1', 'taxi', 1400, 'USD');
  it('a put-back: back on the tab', () => {
    expect(
      changeCheckLine({ type: 'ledger.entry_edited', putBack: true, expense: taxi }, MEMBERS).text,
    ).toBe('yes, the taxi $14 is back on the tab');
  });
  it('a delete: off the tab', () => {
    const off = { ...taxi, status: 'undone' } as Expense;
    expect(
      changeCheckLine({ type: 'ledger.entry_deleted', putBack: false, expense: off }, MEMBERS).text,
    ).toBe(offTabText('taxi', '$14'));
  });
  it('a fix: what it is now; the fix undone: back to', () => {
    expect(
      changeCheckLine({ type: 'ledger.entry_edited', putBack: false, expense: taxi }, MEMBERS).text,
    ).toBe('yes, the taxi is $14 on the tab now');
    expect(
      changeCheckLine(
        { type: 'ledger.entry_edited', putBack: false, revert: true, expense: taxi },
        MEMBERS,
      ).text,
    ).toBe('yes, the taxi is back to $14 on the tab');
  });
  it('a new log: on the tab; plural labels', () => {
    expect(
      changeCheckLine({ type: 'ledger.entry_created', putBack: false, expense: taxi }, MEMBERS)
        .text,
    ).toBe('yes, the taxi $14 is on the tab');
    const cocktails = exp('e2', 'cocktails', 2400);
    expect(
      changeCheckLine({ type: 'ledger.entry_created', putBack: false, expense: cocktails }, MEMBERS)
        .text,
    ).toBe('yes, the cocktails €24 are on the tab');
  });
  it('moved on since (deleted after its fix): where it stands now', () => {
    const off = { ...taxi, status: 'undone' } as Expense;
    expect(
      changeCheckLine({ type: 'ledger.entry_edited', putBack: false, expense: off }, MEMBERS).text,
    ).toBe('no taxi on the tab now');
  });

  it('"is the taxi still on there?" is a status ask (a logged name only)', () => {
    expect(parseExpenseStatusAsk('@trav is the taxi still on there?', TAXI)).toEqual({
      mode: 'off',
      subject: 'taxi',
    });
    expect(parseExpenseStatusAsk('@trav is the boat still on there?', TAXI)).toBeUndefined();
    expect(parseExpenseStatusAsk('@trav is it still on there?', TAXI)).toBeUndefined();
  });
});

describe('T-591: the "which one?" hint in the trip currency', () => {
  it.each([
    ['USD', '$40'],
    ['EUR', '€40'],
    ['GBP', '£40'],
  ])('%s → %s', (currency, want) => {
    expect(correctionWhichText(currency)).toBe(
      `which one? say it like "@trav the taxi was ${want}", or reply to its logged line`,
    );
  });
  it('the euro form is the old constant', () => {
    expect(correctionWhichText('EUR')).toBe(CORRECTION_WHICH_TEXT);
  });
});

describe("T-659: a kept-off asker's question putting an amount on a logged expense", () => {
  const ASKS = [
    '@trav was the taxi really 25?',
    '@trav the taxi was €25 right?',
    '@trav was the taxi 25 euros?',
    '@trav did the taxi cost 25?',
    '@trav is the taxi $25?',
    'was the taxi really 25',
    // round 1 review: still firing
    '@trav was the taxi €30?',
    '@trav is the taxi 30 or 25?',
    // round 2 review (safety): a figure beside the name, or paid, fires again
    '@trav 40 for the taxi right?',
    '@trav the taxi, 40?',
    '@trav taxi 40?',
    '@trav was it 40 for the taxi?',
    '@trav did mom pay 40 for the taxi?',
    '@trav so the taxi = 40?',
    '@trav 30 for the taxi right?',
    '@trav did dean pay 30 for the taxi?',
  ];
  const REPLIES = ['yeah', 'yep 👍', 'yes, it was 25', 'no, 40', 'not sure tbh'];
  for (const reply of REPLIES)
    it.each(ASKS)(`kept off: "%s" → "${reply}": the age line (a fix kind)`, (ask) => {
      expect(asksLoggedAmount(ask, TAXI)).toBe(true);
      expect(
        claimsLedgerChange({
          reply,
          ask,
          logged: TAXI,
          otherToolChanged: false,
          memberNames: NAMES,
          keptOff: true,
        }),
      ).toBe('fix');
    });

  it.each(ASKS)('an adult\'s "%s" → "yeah" is unchanged (goes out)', (ask) => {
    expect(
      claimsLedgerChange({
        reply: 'yeah',
        ask,
        logged: TAXI,
        otherToolChanged: false,
        memberNames: NAMES,
      }),
    ).toBeUndefined();
  });

  it.each([
    // no amount, a time or a count, a name not on the tab, or not a question
    '@trav was the taxi any good?',
    '@trav is the taxi at 2am?',
    '@trav is the taxi at 10:30?',
    '@trav is the taxi for 4 people?',
    '@trav was the boat 25?',
    '@trav was the ferry really 25?',
    '@trav the taxi was 25',
  ])('not an amount question about a logged expense: "%s"', (ask) => {
    expect(asksLoggedAmount(ask, TAXI)).toBe(false);
  });

  it("a number inside the expense's own name is not an amount", () => {
    const two = [exp('e2', '2 cocktails')];
    expect(asksLoggedAmount('@trav were the 2 cocktails ok?', two)).toBe(false);
    expect(asksLoggedAmount('@trav were the 2 cocktails really 30?', two)).toBe(true);
    expect(asksLoggedAmount('@trav did the 2 cocktails cost 30?', two)).toBe(true);
    expect(asksLoggedAmount('@trav did the 2 cocktails get logged?', two)).toBe(false);
  });

  // round 1 review (1): a bare number that is a time, a count, a day or a place never counts
  const WITH_DINNER = [exp('e1', 'taxi'), exp('e3', 'dinner')];
  it.each([
    '@trav is dinner at 8?',
    '@trav taxi at 25 past?',
    '@trav is the dinner for 6?',
    '@trav is dinner on day 2?',
    '@trav is the taxi at 9 or 10?',
    '@trav is the taxi to terminal 1?',
    '@trav do we need 2 taxis?',
    '@trav can 5 fit in the taxi?',
    '@trav dinner at 9 tonight?',
    '@trav dinner for 6 at 9, right?',
    '@trav is the taxi number 3?',
    '@trav was dinner good for 2 stars lol',
    // round 2 review (correctness): a number with a unit, or a time, is no amount
    '@trav was the taxi 20 min late?',
    '@trav is the taxi 10 minutes away?',
    '@trav is the dinner 2 hours?',
    '@trav is the dinner 2.5 hours?',
    '@trav is the taxi 10:30?',
  ])('"%s": no amount, so the reply is read as for anyone', (ask) => {
    expect(asksLoggedAmount(ask, WITH_DINNER)).toBe(false);
    expect(
      claimsLedgerChange({
        reply: 'yeah',
        ask,
        logged: WITH_DINNER,
        otherToolChanged: false,
        memberNames: NAMES,
        keptOff: true,
      }),
    ).toBeUndefined();
  });
});
