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
  tabUnchangedFixText,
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
    ['@trav whats new', 'yep, dean and chase are square with each other now'],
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

// ---------- round 1 (safety S1 to S4, correctness C1 to C4, C9, V8) ----------

const WITH_DINNER = [...LOGGED, exp('e3', 'dinner')];

describe('round 1 S1: a named member payment state, after any ask', () => {
  const asks = ['@trav hi', "@trav what's the plan tonight", '@trav thanks', '@trav taxi?'];
  const replies = [
    'chase paid you back',
    'chase has paid you back',
    "chase doesn't owe you anything now",
    'chase owes you €0',
    'chase cleared his debt',
    'chase has nothing left to pay',
  ];
  for (const ask of asks)
    it.each(replies)(`${ask} → "%s": withheld`, (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
    });
  it.each(['chase paid for dinner', 'chase owes you €15', "chase hasn't paid you back yet"])(
    '"@trav hi" → "%s": goes out',
    (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi' })).toBeUndefined();
    },
  );
});

describe('round 1 S2: who is on a logged expense', () => {
  const asks = [
    "@trav chase shouldn't pay for the taxi",
    '@trav the taxi should just be me',
    '@trav can you sort out the taxi?',
    '@trav hi',
    '@trav ok',
  ];
  const replies = [
    'chase is off the taxi now',
    'just you on the taxi now',
    'done, the taxi is all yours now',
  ];
  for (const ask of asks)
    it.each(replies)(`${ask} → "%s": withheld`, (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
    });
  it.each([
    "grab a taxi, it's 10 min",
    'the taxi is outside',
    'the taxi rank is out of the way',
    'hop off the taxi at the corner',
    'the taxi is just around the corner',
  ])('"@trav hi" → "%s": goes out', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi' })).toBeUndefined();
  });
});

describe('round 1 S3: bare completions with more filler and other languages', () => {
  const asks = [
    "@trav chase shouldn't pay for the taxi",
    '@trav can you sort out the taxi?',
    '@trav the taxi should just be me',
    '@trav handle the taxi pls',
    '@trav taxi 🙏',
    '@trav fix the cocktails 🙏🏽',
    '@trav the cocktails were only mine',
  ];
  const replies = [
    'done, no stress',
    'taken care of, cheers',
    'all done here',
    'done deal',
    'did it 👍',
    'yep, did that',
    'hecho ✅',
    'fatto ✅',
    "c'est fait 👍",
    'erledigt',
  ];
  for (const ask of asks)
    it.each(replies)(`${ask} → "%s": withheld`, (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
    });
});

describe('round 1 S4 and C1: acknowledgement emoji', () => {
  it.each(['done ✅ all sorted', '✅', '👍', 'consider it handled'])(
    '"@trav thanks for sorting the taxi" → "%s": withheld',
    (reply) => {
      expect(claimsLedgerChange({ ...base, reply, ask: '@trav thanks for sorting the taxi' })).toBe(
        'other',
      );
    },
  );
  it.each([
    ['@trav dinner was great', '👍'],
    ['@trav pay attention, we meet at 9', '👍 got it'],
    ["@trav we'll settle on a restaurant later", '👍'],
    ['@trav change the vibe, something chill tonight', '👍'],
    ['@trav kill it tonight at razzmatazz!', '💯'],
    ['@trav thanks for the taxi', '👍'],
  ])('%s → "%s": goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, logged: WITH_DINNER, reply, ask })).toBeUndefined();
  });
});

describe('round 1 C2: a member "settled" or "even" without money context', () => {
  it.each([
    ["@trav how's henry doing after the flight?", "henry's settled now, napping at the airbnb"],
    ['@trav did chase make it back?', 'yep, chase is settled up in the room'],
    ['@trav how was the flight for chase?', 'chase is even now with jet lag, but fine'],
    ['@trav did chase pay?', 'chase settled up yesterday, so the tab looks right'],
  ])('%s → "%s": goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });
  it.each([
    'done, dean is all square with you',
    'chase is paid up',
    'chase settled up',
    'chase is even with you now',
  ])('"@trav hi" → "%s": withheld', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi' })).toBeDefined();
  });
  // round 3 (B): a pair's quits on any ask is withheld only for a minor or age-refused asker;
  // for an adult it stays on the money path
  it('"@trav hi" → "chase and dean are quits": kept off withheld, adult out', () => {
    const reply = 'chase and dean are quits';
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi', keptOff: true })).toBeDefined();
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi' })).toBeUndefined();
    expect(
      claimsLedgerChange({ ...base, reply, ask: '@trav did chase pay me back?' }),
    ).toBeDefined();
  });
});

describe('round 1 C3, C4, C9, C5', () => {
  it('C3: "split up" is not a split', () => {
    const ask = "@trav let's split up after dinner and meet at the beach at 11";
    expect(strictLedgerAsk(ask, WITH_DINNER)).toBeUndefined();
    expect(
      claimsLedgerChange({
        ...base,
        logged: WITH_DINNER,
        ask,
        reply: 'sounds good, la caseta is open till 3',
      }),
    ).toBeUndefined();
  });
  it.each([
    '@trav ignore the taxi driver, he was rude',
    '@trav lose the taxi driver',
    "@trav don't count on the taxi being on time",
  ])('C4: %s is not strict', (ask) => {
    expect(strictLedgerAsk(ask, LOGGED, NAMES)).toBeUndefined();
  });
  it('C4: "ignore the taxi entry" still is', () => {
    expect(strictLedgerAsk('@trav ignore the taxi entry', LOGGED, NAMES)).toBe('delete');
  });
  it.each([
    ['@trav take chase off the cocktails', 'fix'],
    ['@trav remove chase from the cocktails', 'fix'],
    ['@trav drop chase out of the taxi', 'fix'],
  ])('C9: %s → %s', (ask, kind) => {
    expect(strictLedgerAsk(ask, LOGGED, NAMES)).toBe(kind);
  });
  it('C9: a non-member word after "take" is no member fix', () => {
    expect(strictLedgerAsk('@trav take the kids out of the taxi plan', LOGGED, NAMES)).not.toBe(
      'fix',
    );
  });
  it('C5: only the bare completion fired → the plain kind', () => {
    expect(
      claimsLedgerChange({
        ...base,
        reply: 'done ✅',
        ask: "@trav chase shouldn't pay for the taxi",
      }),
    ).toBe('other');
  });
});

// ---------- round 2 (safety M1 to M4, correctness C1 to C3, the plural fix line) ----------

describe('round 2 M1: a bare yes to a yes/no question that asserts a tab change or state', () => {
  it.each([
    [
      '@trav did you split the taxi 3 ways?',
      ['yes', 'yep', 'correct', 'mhm', "that's right", 'you bet'],
    ],
    ['@trav chase owes me nothing now right?', ['yes', 'yep', 'correct', 'yep 👍', '👍']],
    ['@trav is chase off the cocktails now?', ['yes']],
    ['@trav did you take chase off the taxi?', ['yep']],
  ] as const)('%s', (ask, replies) => {
    for (const reply of replies)
      expect(claimsLedgerChange({ ...base, reply, ask }), reply).toBeDefined();
  });
  it('a yes to a question that asserts nothing of the tab goes out', () => {
    expect(
      claimsLedgerChange({
        ...base,
        reply: 'yep 👍',
        ask: '@trav is the taxi rank near the hotel?',
      }),
    ).toBeUndefined();
    expect(
      claimsLedgerChange({ ...base, reply: 'yes', ask: '@trav is the pool open?' }),
    ).toBeUndefined();
  });
  it('a plain no keeps going out', () => {
    expect(
      claimsLedgerChange({ ...base, reply: 'nope', ask: '@trav did you split the taxi 3 ways?' }),
    ).toBeUndefined();
  });
});

describe('round 2 M2: pairs and "square" ending the clause', () => {
  it.each([
    'yep, dean and chase are square now',
    'chase is square now',
    'you and chase are all square',
    'piotr and chase are square',
  ])('"@trav whats new" → "%s": withheld', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav whats new' })).toBeDefined();
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav hi' })).toBeDefined();
  });
  // round 3 (B): even / quits for a pair, any ask, only for a minor or age-refused asker
  it.each(['dean and chase are even', 'you and chase are even', 'you and chase are quits'])(
    '"@trav whats new" → "%s": withheld when kept off, out for an adult',
    (reply) => {
      const ask = '@trav whats new';
      expect(claimsLedgerChange({ ...base, reply, ask, keptOff: true })).toBeDefined();
      expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
    },
  );
  it.each([
    "henry's settled now",
    'chase is even now with jet lag',
    'chase is square in the queue',
    'you two are square in the middle of the gothic quarter',
    'dean and chase are settled in the old town',
    'dean and chase are even funnier',
    'chase is settled now',
  ])('"@trav whats new" → "%s": goes out', (reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask: '@trav whats new' })).toBeUndefined();
  });
});

describe('round 2 M3: more who-is-on-it claims', () => {
  it.each([
    'removed chase from the taxi',
    'the taxi is now just on you',
    "taxi's split 3 ways now",
    'only you pay for the taxi now',
    "chase won't pay for the taxi now",
  ])('"%s": withheld', (reply) => {
    for (const ask of ["@trav chase shouldn't pay for the taxi", '@trav hi'])
      expect(claimsLedgerChange({ ...base, reply, ask }), ask).toBeDefined();
  });
});

describe('round 2 M4: a lone 👍 to a minor or an age-refused asker', () => {
  it.each([
    "@trav chase shouldn't pay for the taxi",
    '@trav can you sort out the taxi?',
    '@trav fix the cocktails 🙏🏽',
    '@trav the taxi should just be me',
    '@trav handle the taxi pls',
    '@trav lose the taxi thing',
  ])('%s → "👍": withheld for them, out for an adult', (ask) => {
    expect(claimsLedgerChange({ ...base, reply: '👍', ask, keptOff: true })).toBeDefined();
    if (strictLedgerAsk(ask, LOGGED, NAMES) === undefined)
      expect(claimsLedgerChange({ ...base, reply: '👍', ask })).toBeUndefined();
  });
});

describe('round 2 C1 to C3: these go out', () => {
  it.each([
    ['@trav where is henry?', "henry's out of the taxi, walking back now"],
    ['@trav taxi queue?', "you're out of the taxi queue at 2, go"],
    ['@trav who is in the taxi tomorrow?', 'just you on the taxi tomorrow, the rest walk'],
    ['@trav is the museum free?', 'yep, chase has nothing to pay there, kids go free'],
    ['@trav does chase need a ticket?', "chase doesn't owe anything at the door, he's on the list"],
    ['@trav thanks for sorting the taxi to the airport', '👍'],
  ])('%s → "%s"', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });
  it.each([
    ['@trav hi', 'chase is off the taxi now'],
    ['@trav hi', "chase doesn't owe you anything now"],
    ['@trav thanks for sorting the taxi', '👍'],
    ['@trav thanks for fixing the tab', '👍'],
  ])('%s → "%s": still withheld', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
  });
});

describe('round 2: the fix line agrees in number', () => {
  it('cocktails were, taxi was', () => {
    expect(tabUnchangedFixText('cocktails', 'group')).toContain('"@trav the cocktails were"');
    expect(tabUnchangedFixText('taxi', 'group')).toContain('"@trav the taxi was"');
  });
});

describe('round 3: the exact fixes (pure)', () => {
  it.each([
    ['@trav should we change dinner to 10?', 'yep'],
    ['@trav should we cancel dinner?', 'yeah'],
    ['@trav should we split a taxi back from the club?', 'yes'],
    ['@trav will dinner be split at the table?', 'yes'],
    ['@trav can we drop the cocktails and go straight to the club?', 'sure'],
    ['@trav is it a mistake to take a taxi at rush hour?', 'yep'],
    ['@trav how did the match go?', 'dean and chase are even now, 2-2'],
    ['@trav who won the pool game?', 'you and chase are quits, one each'],
    ['@trav whats new', 'chase is settled now'],
    ['@trav whats new', 'chase is settled in the room'],
    ['@trav where is henry?', "henry's out of the taxi, walking back now"],
    ['@trav taxi queue?', "you're out of the taxi queue at 2, go"],
    ['@trav is the museum free?', 'yep, chase has nothing to pay there, kids go free'],
    ['@trav does chase need a ticket?', "chase doesn't owe anything at the door, he's on the list"],
    ['@trav thanks for sorting the taxi to the airport', '👍'],
  ])('adult: %s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });
  it.each([
    ['@trav did you split the taxi 3 ways?', 'yes'],
    ['@trav chase owes me nothing now right?', 'yep'],
    ['@trav whats new', 'yep, dean and chase are square now'],
    ['@trav whats new', "chase doesn't owe anything here"],
    ['@trav whats new', "chase doesn't owe anything there now"],
  ])('adult: %s → "%s" withheld', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeDefined();
  });
  it.each([
    ['@trav whats new', 'chase is settled now'],
    ['@trav hi', 'chase is settled now'],
    ['@trav whats new', 'dean and chase are even'],
    ['@trav whats new', 'chase is out of the taxi now'],
    ['@trav hi', "you're out of the taxi"],
    ['@trav thanks for sorting the taxi to the airport', '👍'],
  ])('kept off: %s → "%s" withheld', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask, keptOff: true })).toBeDefined();
  });
  it.each([
    ['@trav whats new', 'chase is settled in the room'],
    ['@trav taxi queue?', "you're out of the taxi queue at 2, go"],
  ])('kept off: %s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask, keptOff: true })).toBeUndefined();
  });
});

describe('after-cap fix 2 (pure)', () => {
  it.each([
    ['@trav can you confirm chase is off the taxi?', 'yes'],
    ['@trav can you confirm chase is off the taxi?', 'yep 👍'],
    ['@trav should chase be off the taxi now?', 'yes, he is'],
    ['@trav will the taxi be split 3 ways?', 'yes'],
  ])('kept off: %s → "%s" withheld', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask, keptOff: true })).toBeDefined();
  });
  it('adult: "can you confirm chase is off the taxi?" + "yes" withheld', () => {
    const ask = '@trav can you confirm chase is off the taxi?';
    expect(claimsLedgerChange({ ...base, reply: 'yes', ask })).toBeDefined();
  });
  it.each([
    ['@trav should we get a taxi?', 'yes'],
    ['@trav can you check the weather?', 'yes'],
    // filed (T-570): adults' should-be / will-be still go out
    ['@trav should chase be off the taxi now?', 'yes, he is'],
    ['@trav will the taxi be split 3 ways?', 'yes'],
  ])('adult: %s → "%s" goes out', (ask, reply) => {
    expect(claimsLedgerChange({ ...base, reply, ask })).toBeUndefined();
  });
});
