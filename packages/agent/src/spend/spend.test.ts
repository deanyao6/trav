/**
 * T-244: the spend ask reader, the figures and lines, who counts as a lead,
 * and when the budget DM is due. Pure, offline.
 */
import { describe, expect, it } from 'vitest';
import type { Member, Trip } from '@trav/core';
import { parseBalanceAsk } from '../balances/ask.js';
import { fakeReader, record, SPEND_NOW } from './spend.testkit.js';
import {
  alertLeadOf,
  dueSpendAlert,
  isSpendLead,
  parseSpendAsk,
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_LEAD_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertLevel,
  spendAlertText,
  spendAnswerText,
  spendFigures,
  spendTurn,
  spentSince,
  usdText,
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
    'spend?',
    '@trav spend',
    'trav spend',
    '@trav spend?',
    'hey trav, spend',
    'Spend.',
    'spend check',
    'how much have you spent',
    'how much have you spent so far?',
    '@trav how much have you spent today',
    'how much did you spend',
    'what have you cost us',
    'how much do you cost',
    'how much are you costing us?',
    "what's your spend",
    'your spend today?',
    "trav's budget left",
    'how much of your budget is left',
    'how much budget do you have left',
    'model spend so far',
  ])('explicit: %s', (t) => {
    expect(parseSpendAsk(t)).toBe('explicit');
  });

  it.each(['budget left?', '@trav budget left', 'any budget left?', 'budget remaining'])(
    'bare budget: %s',
    (t) => {
      expect(parseSpendAsk(t)).toBe('budget_left');
    },
  );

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
  ])('not a spend ask: %s', (t) => {
    expect(parseSpendAsk(t)).toBeUndefined();
  });

  it('never overlaps the balance asks', () => {
    for (const t of ['spend so far', 'how much budget left', 'how much have we spent'])
      expect(parseBalanceAsk(t)).toBeDefined();
    for (const t of ['spend', 'how much have you spent', 'budget left'])
      expect(parseBalanceAsk(t)).toBeUndefined();
  });
});

describe('T-244: money from the spend record', () => {
  it('rounds to cents with VOICE §3.4 money', () => {
    expect(usdText(0)).toBe('$0');
    expect(usdText(0.004)).toBe('under $0.01');
    expect(usdText(0.005)).toBe('$0.01');
    expect(usdText(3.1000000000000005)).toBe('$3.10');
    expect(usdText(45)).toBe('$45');
    expect(usdText(1234.5)).toBe('$1,234.50');
    expect(usdText(-2)).toBe('$0');
  });

  it('today and this trip come from the hourly record, in the trip time zone', () => {
    const f = spendFigures(record(), 45, {
      now: NOW,
      today: '2026-03-14',
      timeZone: 'Europe/Madrid',
      tripStart: '2026-03-12',
    });
    expect(usdText(f.todayUsd!)).toBe('$0.42');
    expect(usdText(f.tripUsd!)).toBe('$3.10');
    expect(f.totalUsd).toBe(8.1);
  });

  it('no trip: today in UTC and no trip figure', () => {
    const f = spendFigures(record(), 45, { now: NOW, today: '2026-03-14' });
    expect(usdText(f.todayUsd!)).toBe('$0.42');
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

  it('the answer: today, this trip, budget left, searches, and that it is an estimate', () => {
    const f = spendFigures(record(), 45, {
      now: NOW,
      today: '2026-03-14',
      timeZone: 'Europe/Madrid',
      tripStart: '2026-03-12',
    });
    expect(spendAnswerText(f, { enabled: true, usedToday: 3, maxPerDay: 40 }, { offline: false }))
      .toBe(`what i've cost to run, estimated from this machine's count:
today $0.42 · this trip $3.10 · $36.90 of $45 left
web searches today: 3 of 40 for this chat`);
    expect(spendAnswerText(f, OFF_SEARCH, { offline: true })).toBe(
      `what i've cost to run, estimated from this machine's count:
today $0.42 · this trip $3.10 · $36.90 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    );
  });

  it('unknown trip dates or an uncovered trip: since the count began; over budget says so', () => {
    const f = { todayUsd: undefined, tripUsd: undefined, totalUsd: 45.2, budgetUsd: 45 };
    expect(spendAnswerText(f, OFF_SEARCH, { offline: false })).toBe(
      `what i've cost to run, estimated from this machine's count:
since the count began $45.20 · $0 of $45 left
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

describe('T-244: who is a lead', () => {
  it('lead and guardian adults; never a member, a minor, someone who left or an inactive row', () => {
    expect(isSpendLead(member(), NOW)).toBe(true);
    expect(isSpendLead(member({ role: 'guardian' }), NOW)).toBe(true);
    expect(isSpendLead(member({ role: 'member' }), NOW)).toBe(false);
    expect(isSpendLead(member({ role: 'guest' }), NOW)).toBe(false);
    expect(isSpendLead(member({ birthDate: '2011-05-05', ageBand: 'under18' }), NOW)).toBe(false);
    const { birthDate: _b, ...noBirthDate } = member({ ageBand: 'under18' });
    expect(isSpendLead(noBirthDate, NOW)).toBe(false);
    expect(isSpendLead(member({ leftAt: NOW }), NOW)).toBe(false);
    expect(isSpendLead(member({ active: false }), NOW)).toBe(false);
  });

  it('the budget DM goes to one person: the lead, else the first guardian', () => {
    const mom = member({ memberId: 'mem_mom', role: 'guardian' });
    const dad = member({ memberId: 'mem_dad', role: 'guardian' });
    const dean = member({ memberId: 'mem_dean', role: 'lead' });
    expect(alertLeadOf([mom, dad, dean], NOW)?.memberId).toBe('mem_dean');
    expect(alertLeadOf([mom, dad], NOW)?.memberId).toBe('mem_mom');
    expect(
      alertLeadOf([member({ role: 'lead', birthDate: '2012-01-01', ageBand: 'under18' })], NOW),
    ).toBeUndefined();
  });
});

describe('T-244: spendTurn', () => {
  const base = {
    text: 'spend',
    lane: 'dm' as const,
    named: true,
    me: member(),
    trip: null,
    now: NOW,
    searches: OFF_SEARCH,
    offline: true,
  };

  it('a lead in their DM gets the numbers; the group, a member, a minor never do', () => {
    const reader = fakeReader();
    expect(spendTurn({ ...base, reader })?.note).toBe('spend:answer');
    expect(spendTurn({ ...base, reader, lane: 'group' })).toEqual({
      text: SPEND_IN_GROUP_TEXT,
      note: 'spend:group',
    });
    expect(spendTurn({ ...base, reader, me: member({ role: 'member' }) })).toEqual({
      text: SPEND_NOT_LEAD_TEXT,
      note: 'spend:not_lead',
    });
    expect(
      spendTurn({ ...base, reader, me: member({ birthDate: '2011-01-01', ageBand: 'under18' }) })
        ?.note,
    ).toBe('spend:not_lead');
    for (const t of [SPEND_IN_GROUP_TEXT, SPEND_NOT_LEAD_TEXT]) expect(t).not.toMatch(/\$|\d/);
  });

  it('an unnamed line (reply window, follow-up, classifier) is never taken', () => {
    expect(spendTurn({ ...base, named: false, reader: fakeReader() })).toBeUndefined();
  });

  it('a bare "budget left?" only in a lead DM with no trip budget', () => {
    const reader = fakeReader();
    const ask = { ...base, text: 'budget left?', reader };
    expect(spendTurn(ask)?.note).toBe('spend:answer');
    expect(spendTurn({ ...ask, lane: 'group' })).toBeUndefined();
    expect(spendTurn({ ...ask, me: member({ role: 'member' }) })).toBeUndefined();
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
    expect(spendTurn({ ...ask, trip })?.note).toBe('spend:answer');
    expect(
      spendTurn({
        ...ask,
        trip: { ...trip, budget: { total: { amountMinor: 1, currency: 'EUR' } } },
      }),
    ).toBeUndefined();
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
    const first = dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane });
    expect(first).toMatchObject({ kind: 'send', level: 80 });
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toBeUndefined();
    reader.rec = { ...reader.rec, estimatedUsd: 45.5 };
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toMatchObject({
      kind: 'send',
      level: 100,
    });
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toBeUndefined();
    expect(reader.claims).toEqual([80, 100]);
  });

  it('a jump straight past the budget sends only the 100% line', () => {
    const reader = fakeReader(record({ estimatedUsd: 50 }));
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toMatchObject({
      level: 100,
    });
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toBeUndefined();
  });

  it('a new budget is a new period', () => {
    const reader = fakeReader(
      record({ estimatedUsd: 170, alerts: [{ level: 80, budgetUsd: 45, at: NOW }] }),
      200,
    );
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toMatchObject({
      level: 80,
    });
  });

  it('no lead, or no DM lane to them: nothing claimed', () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    expect(
      dueSpendAlert({ reader, members: [member({ role: 'member' })], now: NOW, hasLane: lane }),
    ).toEqual({ kind: 'no_lane', level: 80 });
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: () => false })).toEqual({
      kind: 'no_lane',
      level: 80,
    });
    expect(reader.claims).toEqual([]);
  });

  it('an unreadable file never alerts', () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    reader.fail = true;
    expect(dueSpendAlert({ reader, members: [lead], now: NOW, hasLane: lane })).toBeUndefined();
  });
});
