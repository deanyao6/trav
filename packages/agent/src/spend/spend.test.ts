/**
 * T-244: the spend ask reader, the figures and lines, who is an operator,
 * and when the budget DM is due. Pure, offline.
 */
import { describe, expect, it } from 'vitest';
import type { Group, Member, Trip } from '@trav/core';
import { parseBalanceAsk } from '../balances/ask.js';
import { fakeReader, record, SPEND_NOW } from './spend.testkit.js';
import type { SpendDirectory, SpendPeople } from './index.js';
import {
  alertRecipients,
  confirmedAdultForSpend,
  dueSpendAlert,
  leftUsdText,
  parseSpendAsk,
  seesSpend,
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_FOR_YOU_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertLevel,
  spendAlertText,
  spendAnswerText,
  spendFigures,
  spendTurn,
  spentSince,
  spentUsdText,
  usedPercent,
} from './index.js';

const NOW = SPEND_NOW;

function member(over: Partial<Member> = {}): Member {
  return {
    memberId: 'mem_dean',
    groupId: 'grp',
    displayName: 'Dean',
    role: 'lead',
    active: true,
    senderId: 'h_dean',
    ageBand: 'adult',
    birthDate: '1998-01-01',
    joinedAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

const OFF_SEARCH = { enabled: false, usedToday: 0, maxPerDay: 40 } as const;

describe('T-244: which messages are a spend ask', () => {
  it.each([
    'spend',
    '@trav spend',
    'trav spend',
    'hey trav, spend',
    'Spend.',
    'your api budget',
    "what's your model spend so far",
    "trav's api bill",
    'model spend so far',
    'api usage today',
    'what do you cost to run',
    'how much do you cost',
    'how much does trav cost to run?',
  ])('plain (any lane): %s', (t) => {
    expect(parseSpendAsk(t)).toBe('plain');
  });

  it.each([
    'how much have you spent',
    'how much have you spent so far?',
    '@trav how much have you spent today',
    'how much did you spend',
    'how much did you spend?',
    'what did you spend',
    'how much have you spent this trip',
    'how much did you spend in total',
    'what have you cost us',
    'how much are you costing us?',
    "what's your spend",
    'your spend today?',
    "trav's budget left",
    'how much of your budget is left',
    'how much budget do you have left',
    // r3 #1: in a trip chat these are ledger asks
    'spend?',
    '@trav spend?',
    'spend?!',
    'spend check',
    'spend report',
    'spend report?',
    'spend update',
    'spend update pls',
    'spend stats',
    'spend numbers',
  ])("operator's DM only: %s", (t) => {
    expect(parseSpendAsk(t)).toBe('operator_only');
  });

  // Expenses and ledger asks keep their readers (ingest, balances/ask.ts, settings budget).
  it.each([
    'i spend €40 on dinner',
    'we spent 30 on taxis',
    'how much did we spend on food?',
    'how much have we spent?',
    'how much have we spent so far',
    'how much did we spend today',
    'spend so far',
    'our spend so far?',
    'spending so far',
    'how much is left in the budget?',
    'how much budget is left',
    'how much budget left',
    'how are we doing on budget?',
    'budget 1500',
    'budget',
    "what's the budget",
    'budget off',
    'i spent €12 on coffee, split with everyone',
    'total spent?',
    'what did i spend today?',
    'how much did i spend',
    'spent €20 on snacks',
    'spend €50 max on dinner',
    "what's our spend?",
    'set a daily budget of 100',
    'we spent too much lol',
    'dad spent 40 on lunch',
    "don't spend more than 30 on dinner",
    'how much did you spend on the tickets for us, the 5 of us?',
    'budget left?',
    '@trav budget left',
    'any budget left?',
    'budget remaining',
    // r3: tickets and rides asks with "cost"
    'how much do the tickets cost',
    'how much do the tickets cost?',
    'what does an uber cost',
    'what does an uber cost to the airport?',
    'how much does the tour cost',
    'what does it cost',
    'how much does a taxi cost',
    'what do tickets cost',
  ])('not a spend ask: %s', (t) => {
    expect(parseSpendAsk(t)).toBeUndefined();
  });

  it('never overlaps the balance asks', () => {
    for (const t of ['spend so far', 'how much budget left', 'how much have we spent'])
      expect(parseBalanceAsk(t)).toBeDefined();
    for (const t of ['spend', 'how much have you spent', 'what do you cost to run'])
      expect(parseBalanceAsk(t)).toBeUndefined();
  });
});

describe('T-244: money from the spend record', () => {
  it('spent rounds up, left rounds down, percent rounds down (VOICE §3.4 money)', () => {
    expect(spentUsdText(0)).toBe('$0');
    expect(spentUsdText(0.004)).toBe('$0.01');
    expect(spentUsdText(3.1000000000000005)).toBe('$3.10');
    expect(spentUsdText(44.004)).toBe('$44.01');
    expect(spentUsdText(45)).toBe('$45');
    expect(spentUsdText(1234.5)).toBe('$1,234.50');
    expect(spentUsdText(-2)).toBe('$0');
    expect(leftUsdText(45 - 44.004)).toBe('$0.99');
    expect(leftUsdText(45 - 36.9)).toBe('$8.10');
    expect(leftUsdText(0.009)).toBe('$0');
    expect(leftUsdText(-1)).toBe('$0');
    expect(usedPercent(35.99, 45)).toBe(79);
    expect(usedPercent(36, 45)).toBe(80);
    expect(usedPercent(44.999, 45)).toBe(99);
    expect(usedPercent(1, 0)).toBe(0);
  });

  it('never shows more left than there is: $44.004 of $45 is "$0.99 of $45 left"', () => {
    const f = { todayUsd: undefined, tripUsd: undefined, totalUsd: 44.004, budgetUsd: 45 };
    expect(spendAnswerText(f, OFF_SEARCH, { offline: false }).split('\n')[1]).toBe(
      'since the count began $44.01, all chats on this machine · $0.99 of $45 left',
    );
    expect(spendAlertText(80, 44.999, 45).split('\n')[0]).toContain('99%');
    expect(spendAlertText(80, 36.0000001, 45).split('\n')[0]).toContain(' 80% ');
  });

  it('today and this trip come from the hourly record, in the trip time zone', () => {
    const f = spendFigures(record(), 45, {
      now: NOW,
      today: '2026-03-14',
      timeZone: 'Europe/Madrid',
      tripStart: '2026-03-12',
    });
    expect(spentUsdText(f.todayUsd!)).toBe('$0.42');
    expect(spentUsdText(f.tripUsd!)).toBe('$3.10');
    expect(f.totalUsd).toBe(8.1);
  });

  it('no trip: today in UTC and no trip figure', () => {
    const f = spendFigures(record(), 45, { now: NOW, today: '2026-03-14' });
    expect(spentUsdText(f.todayUsd!)).toBe('$0.42');
    expect(f.tripUsd).toBeUndefined();
  });

  it('a window the record cannot cover is undefined, never a partial sum', () => {
    // a file from before T-244: no breakdown at all
    const { byHour: _h, ...old } = record();
    expect(spentSince(old, Date.parse('2026-03-14T00:00:00Z'))).toBeUndefined();
    // the breakdown starts after its last pre-T-244 write
    const upgraded = record({ hourlyFrom: '2026-03-13T12:00:00.000Z' });
    expect(spentSince(upgraded, Date.parse('2026-03-13T23:00:00Z'))).toBeCloseTo(0.42, 6);
    expect(spentSince(upgraded, Date.parse('2026-03-11T23:00:00Z'))).toBeUndefined();
    // nothing spent ever: zero for any window
    expect(spentSince(record({ calls: 0, estimatedUsd: 0, byHour: {} }), 0)).toBe(0);
  });

  it('the answer: today, since this trip began, budget left, searches; machine-wide and estimated', () => {
    const f = spendFigures(record(), 45, {
      now: NOW,
      today: '2026-03-14',
      timeZone: 'Europe/Madrid',
      tripStart: '2026-03-12',
    });
    expect(spendAnswerText(f, { enabled: true, usedToday: 3, maxPerDay: 40 }, { offline: false }))
      .toBe(`what i've cost to run, estimated from this machine's count:
today $0.42 · since this trip began $3.10, all chats on this machine · $36.90 of $45 left
web searches today: 3, all chats (up to 40 a chat)`);
    expect(spendAnswerText(f, OFF_SEARCH, { offline: true })).toBe(
      `what i've cost to run, estimated from this machine's count:
today $0.42 · since this trip began $3.10, all chats on this machine · $36.90 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    );
  });

  it('unknown trip dates or an uncovered trip: since the count began; over budget says so', () => {
    const f = { todayUsd: undefined, tripUsd: undefined, totalUsd: 45.2, budgetUsd: 45 };
    expect(spendAnswerText(f, OFF_SEARCH, { offline: false })).toBe(
      `what i've cost to run, estimated from this machine's count:
since the count began $45.20, all chats on this machine · $0 of $45 left
web search is off
budget's used up, so i'm on fixed replies until it's raised`,
    );
  });

  it('alert lines', () => {
    expect(spendAlertText(80, 36.2, 45)).toBe(
      `heads up: i've used 80% of my model budget on this machine ($36.20 of $45, estimated)
past $45 i switch to fixed replies. DM me "spend" any time`,
    );
    expect(spendAlertText(80, 41, 45).split('\n')[0]).toContain('91%');
    expect(spendAlertText(100, 45.01, 45)).toBe(
      `heads up: my model budget on this machine is used up ($45.01 of $45, estimated)
i'm on fixed replies until it's raised. DM me "spend" any time`,
    );
  });
});

function directory(groups: Record<string, Member[]>): SpendDirectory {
  const all = Object.values(groups).flat();
  return {
    groups: () => Object.keys(groups).map((groupId) => ({ groupId }) as Group),
    membersOf: (groupId) => groups[groupId] ?? [],
    member: (id) => all.find((m) => m.memberId === id),
  };
}

describe('T-244: who is an operator', () => {
  // group A: Dean (lead) and Dad; group B: Mom (lead), Lily (14) and Dean again, same address
  const deanA = member({ memberId: 'mem_dean_a', groupId: 'a' });
  const dad = member({ memberId: 'mem_dad', groupId: 'a', role: 'member', senderId: 'h_dad' });
  const mom = member({ memberId: 'mem_mom', groupId: 'b', role: 'lead', senderId: 'h_mom' });
  const lily = member({
    memberId: 'mem_lily',
    groupId: 'b',
    role: 'member',
    senderId: 'h_lily',
    birthDate: '2012-02-02',
    ageBand: 'under18',
  });
  const deanB = member({ memberId: 'mem_dean_b', groupId: 'b', role: 'member' });
  const dir = directory({ a: [deanA, dad], b: [mom, lily, deanB] });
  const flagged: SpendPeople = {
    operators: ['mem_dean_a', 'mem_dean_b'],
    leads: ['mem_dean_a', 'mem_mom'],
  };

  it('flagged: only the operator sees the numbers, in either chat (matched by address)', () => {
    expect(seesSpend(deanA, flagged, dir, NOW)).toBe(true);
    expect(seesSpend(deanB, flagged, dir, NOW)).toBe(true);
    expect(seesSpend(mom, flagged, dir, NOW)).toBe(false); // a lead who isn't an operator
    expect(seesSpend(dad, flagged, dir, NOW)).toBe(false);
    expect(seesSpend(lily, flagged, dir, NOW)).toBe(false);
  });

  it('flagged: every distinct operator address gets the DM once, never anyone else', () => {
    expect(alertRecipients(flagged, dir, NOW).map((m) => m.memberId)).toEqual(['mem_dean_a']);
    const two = directory({ a: [deanA, dad], b: [mom, lily] });
    expect(
      alertRecipients({ operators: ['mem_mom', 'mem_dean_a'], leads: [] }, two, NOW).map(
        (m) => m.memberId,
      ),
    ).toEqual(['mem_mom', 'mem_dean_a']);
  });

  it('flagged: a minor, someone who left or an inactive row is never an operator', () => {
    const people: SpendPeople = { operators: ['mem_lily'], leads: [] };
    expect(seesSpend(lily, people, dir, NOW)).toBe(false);
    expect(alertRecipients(people, dir, NOW)).toEqual([]);
    const gone = member({ memberId: 'mem_gone', leftAt: NOW });
    const off = member({ memberId: 'mem_off', active: false, senderId: 'h_off' });
    const d2 = directory({ a: [gone, off] });
    const p2: SpendPeople = { operators: ['mem_gone', 'mem_off'], leads: [] };
    expect(seesSpend(gone, p2, d2, NOW)).toBe(false);
    expect(seesSpend(off, p2, d2, NOW)).toBe(false);
  });

  it('nobody flagged: adult leads see the numbers; a guardian, member or minor never', () => {
    const none: SpendPeople = { operators: [], leads: ['mem_dean_a', 'mem_mom'] };
    expect(seesSpend(deanA, none, dir, NOW)).toBe(true);
    expect(seesSpend(mom, none, dir, NOW)).toBe(true);
    expect(seesSpend(dad, none, dir, NOW)).toBe(false);
    expect(seesSpend(lily, none, dir, NOW)).toBe(false);
    const guardian = member({ memberId: 'mem_g', role: 'guardian', senderId: 'h_g' });
    expect(seesSpend(guardian, none, directory({ c: [guardian] }), NOW)).toBe(false);
    const minorLead = member({ memberId: 'mem_kid', birthDate: '2012-01-01', ageBand: 'under18' });
    expect(seesSpend(minorLead, none, directory({ c: [minorLead] }), NOW)).toBe(false);
    // no groups-file info at all (the simulator): the same rule over the stores
    expect(seesSpend(mom, undefined, dir, NOW)).toBe(true);
  });

  it('nobody flagged: the DM goes to the first adult lead in groups-file order, only', () => {
    expect(
      alertRecipients({ operators: [], leads: ['mem_mom', 'mem_dean_a'] }, dir, NOW).map(
        (m) => m.memberId,
      ),
    ).toEqual(['mem_mom']);
    expect(
      alertRecipients({ operators: [], leads: ['mem_dean_a', 'mem_mom'] }, dir, NOW).map(
        (m) => m.memberId,
      ),
    ).toEqual(['mem_dean_a']);
    const kid = member({ memberId: 'mem_kid', birthDate: '2012-01-01', ageBand: 'under18' });
    expect(
      alertRecipients(
        { operators: [], leads: ['mem_kid', 'mem_mom'] },
        directory({ a: [kid], b: [mom] }),
        NOW,
      ).map((m) => m.memberId),
    ).toEqual(['mem_mom']);
    expect(alertRecipients(undefined, dir, NOW).map((m) => m.memberId)).toEqual(['mem_dean_a']);
  });
});

describe('T-307: nobody flagged, only a lead who is a confirmed adult sees the numbers', () => {
  // A directory whose groups carry settings (the stores' shape), for the no-file path.
  function dirWith(
    groups: Record<string, { readonly allAdultsConfirmed: boolean; readonly members: Member[] }>,
  ): SpendDirectory {
    const all = Object.values(groups).flatMap((g) => g.members);
    return {
      groups: () =>
        Object.entries(groups).map(
          ([groupId, g]) =>
            ({ groupId, settings: { allAdultsConfirmed: g.allAdultsConfirmed } }) as Group,
        ),
      membersOf: (groupId) => groups[groupId]?.members ?? [],
      member: (id) => all.find((m) => m.memberId === id),
    };
  }
  const { birthDate: _b, ...noDate } = member();
  const unknownLead: Member = { ...noDate, memberId: 'mem_u', senderId: 'h_u', ageBand: 'unknown' };
  const datedLead = member({ memberId: 'mem_d', senderId: 'h_d' });
  const none = (allAdultsGroups?: string[]): SpendPeople => ({
    operators: [],
    leads: ['mem_u', 'mem_d'],
    ...(allAdultsGroups !== undefined ? { allAdultsGroups } : {}),
  });

  it('a lead of unknown age never sees them, and never gets the budget DM', () => {
    const dir = dirWith({ grp: { allAdultsConfirmed: false, members: [unknownLead] } });
    expect(seesSpend(unknownLead, none([]), dir, NOW)).toBe(false);
    expect(seesSpend(unknownLead, undefined, dir, NOW)).toBe(false);
    expect(alertRecipients(none([]), dir, NOW)).toEqual([]);
    expect(alertRecipients(undefined, dir, NOW)).toEqual([]);
    // the ask gets the existing line, never numbers
    const turn = spendTurn({
      text: 'spend',
      lane: 'dm',
      named: true,
      sees: seesSpend(unknownLead, none([]), dir, NOW),
      trip: null,
      now: NOW,
      reader: fakeReader(),
      searches: OFF_SEARCH,
      offline: true,
    });
    expect(turn).toEqual({ text: SPEND_NOT_FOR_YOU_TEXT, note: 'spend:not_for_you' });
  });

  it('the budget DM skips an unknown-age lead for the first confirmed adult lead', () => {
    const dir = dirWith({ grp: { allAdultsConfirmed: false, members: [unknownLead, datedLead] } });
    expect(alertRecipients(none([]), dir, NOW).map((m) => m.memberId)).toEqual(['mem_d']);
    expect(seesSpend(datedLead, none([]), dir, NOW)).toBe(true);
  });

  it('an "adult" band with no birth date (a self-attested answer) is not enough', () => {
    const selfSaid: Member = { ...unknownLead, ageBand: 'adult', ageSelfAttested: true };
    const dir = dirWith({ grp: { allAdultsConfirmed: false, members: [selfSaid] } });
    expect(confirmedAdultForSpend(selfSaid, none([]), dir, NOW)).toBe(false);
    expect(seesSpend(selfSaid, none([]), dir, NOW)).toBe(false);
  });

  it('no birth date counts only in a group the groups file marks allAdults', () => {
    const dir = dirWith({ grp: { allAdultsConfirmed: true, members: [unknownLead] } });
    expect(seesSpend(unknownLead, none(['grp']), dir, NOW)).toBe(true);
    expect(alertRecipients(none(['grp']), dir, NOW).map((m) => m.memberId)).toEqual(['mem_u']);
    // stored "everyone's 18+" (said in the chat) never widens it when a groups file is read
    expect(seesSpend(unknownLead, none([]), dir, NOW)).toBe(false);
    expect(seesSpend(unknownLead, none(['other']), dir, NOW)).toBe(false);
    // no groups file at all (the simulator): the stored setting
    expect(seesSpend(unknownLead, undefined, dir, NOW)).toBe(true);
    const unconfirmed = dirWith({ grp: { allAdultsConfirmed: false, members: [unknownLead] } });
    expect(seesSpend(unknownLead, undefined, unconfirmed, NOW)).toBe(false);
  });

  it('an unreadable or under-18 birth date is never an adult, allAdults or not', () => {
    const typo = member({ memberId: 'mem_t', senderId: 'h_t', birthDate: '1800-01-01' });
    const kid = member({ memberId: 'mem_k', senderId: 'h_k', birthDate: '2010-01-01' });
    const dir = dirWith({ grp: { allAdultsConfirmed: true, members: [typo, kid] } });
    for (const m of [typo, kid]) {
      expect(confirmedAdultForSpend(m, none(['grp']), dir, NOW)).toBe(false);
      expect(seesSpend(m, none(['grp']), dir, NOW)).toBe(false);
    }
    expect(alertRecipients(none(['grp']), dir, NOW)).toEqual([]);
  });

  it('a guest, member, guardian, inactive or departed row is never a viewer', () => {
    const rows = [
      member({ memberId: 'mem_g', senderId: 'h_g', role: 'guest' }),
      member({ memberId: 'mem_m', senderId: 'h_m', role: 'member' }),
      member({ memberId: 'mem_gd', senderId: 'h_gd', role: 'guardian' }),
      member({ memberId: 'mem_off', senderId: 'h_off', active: false }),
      member({ memberId: 'mem_left', senderId: 'h_left', leftAt: NOW }),
      member({ memberId: 'mem_new', senderId: 'h_new', onboarding: 'pending' }),
    ];
    const dir = dirWith({ grp: { allAdultsConfirmed: true, members: rows } });
    const people: SpendPeople = {
      operators: [],
      leads: rows.map((m) => m.memberId),
      allAdultsGroups: ['grp'],
    };
    for (const m of rows) expect(seesSpend(m, people, dir, NOW), m.memberId).toBe(false);
    expect(alertRecipients(people, dir, NOW)).toEqual([]);
  });

  it('the same address with an unknown age in another chat is not enough from that chat', () => {
    const inA = member({ memberId: 'mem_a', groupId: 'a', senderId: 'h_x' });
    const { birthDate: _x, ...inBRest } = member({
      memberId: 'mem_b',
      groupId: 'b',
      senderId: 'h_x',
      role: 'member',
    });
    const inB: Member = { ...inBRest, ageBand: 'unknown' };
    const dir = dirWith({
      a: { allAdultsConfirmed: false, members: [inA] },
      b: { allAdultsConfirmed: false, members: [inB] },
    });
    const people: SpendPeople = { operators: [], leads: ['mem_a'], allAdultsGroups: [] };
    expect(seesSpend(inA, people, dir, NOW)).toBe(true);
    expect(seesSpend(inB, people, dir, NOW)).toBe(false);
  });

  it('a merged burst never gets the numbers with nobody flagged; flagged is unchanged', () => {
    const dir = dirWith({ grp: { allAdultsConfirmed: false, members: [datedLead] } });
    expect(seesSpend(datedLead, none([]), dir, NOW, { mergedBurst: true })).toBe(false);
    expect(seesSpend(datedLead, undefined, dir, NOW, { mergedBurst: true })).toBe(false);
    const flagged: SpendPeople = { operators: ['mem_d'], leads: [] };
    expect(seesSpend(datedLead, flagged, dir, NOW, { mergedBurst: true })).toBe(true);
  });

  it('flagged: an operator with no birth date (the file allowed it with allAdults) still sees them', () => {
    const dir = dirWith({ grp: { allAdultsConfirmed: false, members: [unknownLead] } });
    const flagged: SpendPeople = { operators: ['mem_u'], leads: [], allAdultsGroups: [] };
    expect(seesSpend(unknownLead, flagged, dir, NOW)).toBe(true);
    expect(alertRecipients(flagged, dir, NOW).map((m) => m.memberId)).toEqual(['mem_u']);
  });
});

describe('T-244: spendTurn', () => {
  const base = {
    text: 'spend',
    lane: 'dm' as const,
    named: true,
    sees: true,
    trip: null,
    now: NOW,
    searches: OFF_SEARCH,
    offline: true,
  };

  it('an operator in their DM gets the numbers; the group and anyone else never do', () => {
    const reader = fakeReader();
    expect(spendTurn({ ...base, reader })?.note).toBe('spend:answer');
    expect(spendTurn({ ...base, reader, lane: 'group' })).toEqual({
      text: SPEND_IN_GROUP_TEXT,
      note: 'spend:group',
    });
    expect(spendTurn({ ...base, reader, lane: 'group', sees: false })?.note).toBe('spend:group');
    expect(spendTurn({ ...base, reader, sees: false })).toEqual({
      text: SPEND_NOT_FOR_YOU_TEXT,
      note: 'spend:not_for_you',
    });
    for (const t of [SPEND_IN_GROUP_TEXT, SPEND_NOT_FOR_YOU_TEXT, SPEND_UNAVAILABLE_TEXT])
      expect(t).not.toMatch(/\$|\d/);
    // neither promises the trip lead the numbers
    for (const t of [SPEND_IN_GROUP_TEXT, SPEND_NOT_FOR_YOU_TEXT]) expect(t).not.toMatch(/lead/);
  });

  it('"how much did you spend" is an ask only in an operator\'s DM', () => {
    const reader = fakeReader();
    for (const text of [
      'how much did you spend?',
      'what did you spend',
      'how much have you spent this trip',
      'how much did you spend in total',
    ]) {
      expect(spendTurn({ ...base, text, reader })?.note).toBe('spend:answer');
      expect(spendTurn({ ...base, text, reader, sees: false })).toBeUndefined();
      expect(spendTurn({ ...base, text, reader, lane: 'group' })).toBeUndefined();
      expect(spendTurn({ ...base, text, reader, lane: 'group', sees: false })).toBeUndefined();
    }
  });

  it('"budget left?" is never a spend ask, in any lane', () => {
    const reader = fakeReader();
    const trip: Trip = {
      tripId: 't',
      groupId: 'grp',
      name: 'x',
      city: 'Lisbon',
      countryCode: 'PT',
      familyTab: false,
      timeZone: 'Europe/Lisbon',
      startDate: '2026-03-12',
      endDate: '2026-03-17',
      currency: 'EUR',
      status: 'active',
      createdBy: 'mem_dean',
      createdAt: NOW,
    };
    for (const lane of ['dm', 'group'] as const)
      for (const sees of [true, false])
        for (const t of [null, trip])
          expect(
            spendTurn({ ...base, text: 'budget left?', reader, lane, sees, trip: t }),
          ).toBeUndefined();
  });

  it('an unnamed line (reply window, follow-up, classifier) is never taken', () => {
    expect(spendTurn({ ...base, named: false, reader: fakeReader() })).toBeUndefined();
  });

  it('a locked or damaged file, or no reader: one honest line, no numbers', () => {
    const reader = fakeReader();
    reader.fail = true;
    expect(spendTurn({ ...base, reader })).toEqual({
      text: SPEND_UNAVAILABLE_TEXT,
      note: 'spend:unavailable',
    });
    expect(spendTurn({ ...base, reader: undefined })?.note).toBe('spend:unavailable');
  });
});

describe('T-244: when the budget DM is due', () => {
  const lead = member();
  const lane = (): boolean => true;

  it('levels: under 80% nothing, at 80% exactly, at the budget exactly 100, a zero budget never', () => {
    expect(spendAlertLevel(35.99, 45)).toBeUndefined();
    expect(spendAlertLevel(36, 45)).toBe(80);
    expect(spendAlertLevel(44.99, 45)).toBe(80);
    expect(spendAlertLevel(45, 45)).toBe(100);
    expect(spendAlertLevel(3, 0)).toBeUndefined();
  });

  it('claims once per level and budget; then nothing', () => {
    const reader = fakeReader(record({ estimatedUsd: 37 }));
    const first = dueSpendAlert({ reader, recipients: [lead], hasLane: lane });
    expect(first).toMatchObject({ kind: 'send', level: 80 });
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toBeUndefined();
    reader.rec = { ...reader.rec, estimatedUsd: 45.5 };
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toMatchObject({
      kind: 'send',
      level: 100,
    });
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toBeUndefined();
    expect(reader.claims).toEqual([80, 100]);
  });

  it('a jump straight past the budget sends only the 100% line', () => {
    const reader = fakeReader(record({ estimatedUsd: 50 }));
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toMatchObject({
      level: 100,
    });
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toBeUndefined();
  });

  it('a new budget is a new period', () => {
    // the fake keeps claims per reader; the guard's own budget check is in model/spend.test.ts
    const reader = fakeReader(record({ estimatedUsd: 170 }), 200);
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toMatchObject({
      level: 80,
    });
  });

  it('every recipient gets the same line, claimed once', () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    const other = member({ memberId: 'mem_x', senderId: 'h_x' });
    const due = dueSpendAlert({ reader, recipients: [lead, other], hasLane: lane });
    expect(due).toMatchObject({ kind: 'send', level: 80 });
    expect(due?.kind === 'send' ? due.to.map((m) => m.memberId) : []).toEqual([
      'mem_dean',
      'mem_x',
    ]);
    expect(reader.claims).toEqual([80]);
  });

  it('nobody to tell, or no DM lane to them: nothing claimed', () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    expect(dueSpendAlert({ reader, recipients: [], hasLane: lane })).toEqual({
      kind: 'no_lane',
      level: 80,
    });
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: () => false })).toEqual({
      kind: 'no_lane',
      level: 80,
    });
    expect(reader.claims).toEqual([]);
  });

  it('an unreadable file never alerts', () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    reader.fail = true;
    expect(dueSpendAlert({ reader, recipients: [lead], hasLane: lane })).toBeUndefined();
  });
});
