/**
 * T-226 (D-060): the trip's split style and budget, set in chat.
 *
 * "@trav we're one pot" / "@trav split evenly" is a lead call, applied at once
 * and confirmed in one line, audited; it is lossless both ways. "@trav budget
 * 1500" sets the trip budget in the trip currency (any adult). Both show in
 * "@trav settings". Deterministic: no model call.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage, Trip } from '@trav/core';
import { isReaction, ledger, money } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { foldAnswerIntent } from './flow.js';
import { parseSettingsCommand } from './parse.js';
import * as T from './text.js';

function only(r: TurnResult): OutboundMessage {
  const msgs = r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
  expect(msgs).toHaveLength(1);
  return msgs[0]!;
}

const trip = (h: Harness): Trip => h.runtime.stores.group.trips.get(BARCELONA.tripId)!;
const changes = (h: Harness) =>
  h
    .audit()
    .filter((e) => e.type === 'settings.changed')
    .map((e) => e.payload);

describe('parseSettingsCommand: split style and budget', () => {
  it.each([
    "we're one pot",
    'we are one pot',
    'one pot',
    'one family pot',
    'family pot',
    'make it one pot',
    "let's do one pot",
    'split style family',
    'set split style to family',
    'family style',
    'no splitting',
    "don't split anything",
    'just track totals',
    "we're family",
    'turn on the family tab',
  ])('"%s" is one pot', (t) => {
    expect(parseSettingsCommand(t)).toEqual({ kind: 'split_style', style: 'family' });
  });

  it.each([
    'split evenly',
    'split it evenly',
    'split everything evenly',
    "let's split evenly",
    'split equally',
    'back to splitting',
    'go back to splitting',
    "we're splitting",
    'split style friends',
    'family tab off',
    'no more family pot',
  ])('"%s" is splitting evenly', (t) => {
    expect(parseSettingsCommand(t)).toEqual({ kind: 'split_style', style: 'friends' });
  });

  it.each([
    ['budget 1500', { kind: 'budget', amount: '1500' }],
    ['set the budget to €1,500', { kind: 'budget', amount: '1500', currency: 'EUR' }],
    ['trip budget 1500', { kind: 'budget', amount: '1500' }],
    ['our budget is 1500', { kind: 'budget', amount: '1500' }],
    ['budget 100 a day', { kind: 'budget', amount: '100', perDay: true }],
    ['daily budget 100', { kind: 'budget', amount: '100', perDay: true }],
    ['budget $2000', { kind: 'budget', amount: '2000', currency: 'USD' }],
    ['budget off', { kind: 'budget', amount: null }],
    ['remove the budget', { kind: 'budget', amount: null }],
    ['budget', { kind: 'budget' }],
    ["how's the budget", { kind: 'budget' }],
    ['budget lots', { kind: 'budget_unreadable' }],
    ['budget 0', { kind: 'budget_unreadable' }],
  ])('"%s"', (t, want) => {
    expect(parseSettingsCommand(t)).toEqual(want);
  });

  it('leaves expense talk, questions and the trip cap alone', () => {
    for (const t of [
      'split it with everyone but Henry',
      'I paid €84 for dinner, split evenly',
      'split the taxi 3 ways',
      'how should we split this',
      'is it one pot?',
      'what did we spend on the family dinner',
      'budget cap 500',
      'how much is left in the budget for drinks tonight',
      'set the trip cap to €900',
    ]) {
      const c = parseSettingsCommand(t);
      expect(c?.kind === 'split_style' || c?.kind === 'budget', t).toBe(false);
    }
  });
});

describe("@trav we're one pot / split evenly (a lead call)", () => {
  it('a lead switches to one pot: one line back, audited, stored, shown in settings', async () => {
    const h = harness();
    expect(ledger.splitStyleOf(trip(h))).toBe('friends');
    const r = await h.say('h_dean', "@trav we're one pot");
    expect(r.modelSources).toEqual([]);
    const m = only(r);
    expect(m.to).toEqual({ kind: 'group' });
    expect(m.text.split('\n')).toHaveLength(1);
    expect(m.text).toMatch(/^one family pot from here/);
    expect(m.text).not.toMatch(/owes?\b/);
    expect(trip(h)).toMatchObject({ splitStyle: 'family', familyTab: true });
    expect(changes(h)).toEqual([
      expect.objectContaining({
        memberId: 'mem_dean',
        setting: 'splitStyle',
        before: 'friends',
        after: 'family',
      }),
    ]);
    const s = only(await h.say('h_crowley', '@trav settings')).text;
    expect(s.split('\n')[0]).toContain('· one family pot');
    expect((await h.say('h_dean', '@trav one pot')).note).toBe('settings:split_style:already');
  });

  it('a non-lead is told it is a lead call; nothing changes', async () => {
    const h = harness();
    const r = await h.say('h_crowley', '@trav one pot');
    expect(only(r).text).toBe(T.LEAD_ONLY_TEXT);
    expect(ledger.splitStyleOf(trip(h))).toBe('friends');
    expect(changes(h)).toEqual([]);
  });

  it('switching back to splitting evenly: one line, the same ledger gives the friends balances', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    const before = ledger.tripLedger({
      trip: trip(h),
      members: h.runtime.stores.group.members.listByGroup(BARCELONA.groupId),
      expenses: h.runtime.stores.group.expenses.listByTrip(BARCELONA.tripId),
      entries: h.runtime.stores.group.expenses.listEntries(BARCELONA.tripId),
      now: h.clock.now(),
    });
    // money is open between members: Trav asks once, "fold it in" switches
    expect((await h.say('h_dean', '@trav one pot')).note).toBe('settings:split_style:ask_fold');
    expect((await h.say('h_dean', 'fold it in')).note).toBe('settings:split_style:family');
    const back = only(await h.say('h_dean', '@trav split evenly'));
    expect(back.text).toBe(T.splitEvenlyText(true));
    expect(trip(h)).toMatchObject({ splitStyle: 'friends', familyTab: false });
    const after = ledger.tripLedger({
      trip: trip(h),
      members: h.runtime.stores.group.members.listByGroup(BARCELONA.groupId),
      expenses: h.runtime.stores.group.expenses.listByTrip(BARCELONA.tripId),
      entries: h.runtime.stores.group.expenses.listEntries(BARCELONA.tripId),
      now: h.clock.now(),
    });
    expect(after).toEqual(before);
    expect(after.transfers.length).toBeGreaterThan(0);
    // a no-op "split evenly" is not a settings command (it may answer an expense question)
    expect((await h.say('h_dean', '@trav split evenly')).note).not.toMatch(/^settings:/);
  });
});

describe('T-226 r2: friends → family mid-trip with money open (review #3)', () => {
  it('foldAnswerIntent reads "fold it in" as yes and "settle first" as no, nothing else', () => {
    for (const t of [
      'fold it in',
      '@trav fold it in',
      'yes, fold it in',
      'fold it into the pot',
      'just fold it in',
      'put it in the pot',
      'fold everything in',
    ]) {
      expect(foldAnswerIntent(t), t).toBe('approve');
    }
    for (const t of [
      'settle first',
      "let's settle up first",
      'no, settle first',
      '@trav settle up first',
    ]) {
      expect(foldAnswerIntent(t), t).toBe('decline');
    }
    for (const t of [
      'settle up',
      '@trav balances',
      'yes',
      'what does fold mean',
      'folding chairs',
    ]) {
      expect(foldAnswerIntent(t), t).toBeUndefined();
    }
  });

  it('a balance open: one short message says what is open and asks once; "fold it in" switches', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    const ask = await h.say('h_dean', "@trav we're one pot");
    expect(ask.note).toBe('settings:split_style:ask_fold');
    const q = only(ask).text.split('\n');
    expect(q).toHaveLength(2);
    expect(q[0]).toMatch(/^still open: \w+ → Dean €16\.80 · \w+ → Dean €16\.80 · \+2 more$/);
    expect(q[1]).toBe('fold it into the pot, or settle first?');
    // nothing changed yet, nothing audited
    expect(ledger.splitStyleOf(trip(h))).toBe('friends');
    expect(changes(h)).toEqual([]);
    const yes = only(await h.say('h_dean', 'fold it in'));
    expect(yes.text).toBe(T.onePotText('€84'));
    expect(trip(h)).toMatchObject({ splitStyle: 'family', familyTab: true });
    expect(changes(h)).toEqual([
      expect.objectContaining({ setting: 'splitStyle', after: 'family', folded: true }),
    ]);
  });

  it('"yes" also folds it in; "settle first" (or no) keeps splitting evenly', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    await h.say('h_dean', '@trav one pot');
    const no = only(await h.say('h_dean', 'settle first'));
    expect(no.text).toBe(T.FOLD_DECLINED_TEXT);
    expect(ledger.splitStyleOf(trip(h))).toBe('friends');
    expect(changes(h)).toEqual([]);
    // asked again, a plain "yes" folds it in
    expect((await h.say('h_dean', '@trav one pot')).note).toBe('settings:split_style:ask_fold');
    expect((await h.say('h_dean', 'yes')).note).toBe('settings:split_style:family');
    expect(ledger.splitStyleOf(trip(h))).toBe('family');
  });

  it('a payment sent and not confirmed is named in the question too', async () => {
    const h = harness();
    await h.say('h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
    const t = trip(h);
    h.runtime.stores.group.settlements.record({
      paymentId: 'pay_1',
      groupId: t.groupId,
      tripId: t.tripId,
      from: 'mem_chase',
      to: 'mem_dean',
      amount: money(1680, 'EUR'),
      markedBy: 'mem_chase',
      markedAt: h.clock.now(),
      via: 'text',
      cardMessageId: 'msg_card',
      status: 'sent',
      sentAt: h.clock.now(),
    });
    const q = only(await h.say('h_dean', '@trav one pot')).text;
    expect(q).toMatch(/Chase's €16\.80 to Dean is sent, not confirmed yet/);
    expect(q.split('\n')).toHaveLength(2);
  });

  it('nothing open: still one line, no question', async () => {
    const h = harness();
    const r = await h.say('h_dean', '@trav one pot');
    expect(r.note).toBe('settings:split_style:family');
    expect(only(r).text.split('\n')).toHaveLength(1);
  });
});

describe('@trav budget 1500', () => {
  it('sets the trip budget in the trip currency, shows the pace, audited; settings shows it', async () => {
    const h = harness();
    const r = await h.say('h_crowley', '@trav budget 1500');
    expect(r.modelSources).toEqual([]);
    const m = only(r);
    expect(m.text.split('\n')[0]).toBe('trip budget is €1,500');
    expect(m.text.split('\n').length).toBeLessThanOrEqual(2);
    expect(trip(h).budget).toEqual({ total: money(150000, 'EUR') });
    expect(changes(h)).toEqual([
      expect.objectContaining({
        setting: 'tripBudget',
        before: null,
        after: { kind: 'total', amountMinor: 150000, currency: 'EUR' },
      }),
    ]);
    expect(only(await h.say('h_dean', '@trav settings')).text).toContain('budget €1,500');
    const show = only(await h.say('h_dean', '@trav budget'));
    expect(show.text).toMatch(/€1,500 budget/);
  });

  it('another currency is refused, not converted; "budget off" clears it', async () => {
    const h = harness();
    expect(only(await h.say('h_dean', '@trav budget $2000')).text).toBe(
      T.budgetCurrencyText('EUR'),
    );
    expect(trip(h).budget).toBeUndefined();
    await h.say('h_dean', '@trav budget 100 a day');
    expect(trip(h).budget).toEqual({ perDay: money(10000, 'EUR') });
    expect(only(await h.say('h_dean', '@trav budget off')).text).toBe(T.BUDGET_OFF_TEXT);
    expect(trip(h).budget).toBeUndefined();
    expect(only(await h.say('h_dean', '@trav budget')).text).toBe(T.NO_BUDGET_TEXT);
    expect(only(await h.say('h_dean', '@trav budget lots')).text).toBe(T.UNREADABLE_BUDGET_TEXT);
  });
});
