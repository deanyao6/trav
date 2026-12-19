/**
 * T-226: the Lisbon trip Dean runs for real, scripted. Two adults (Dean, the
 * lead, and Dad) on one family pot, provisioned from a groups file with
 * `trip.splitStyle: "family"` and a budget, over two days: chat expenses, a
 * dollar amount on a euro trip, a receipt photo, the money asks, a Morning
 * After and the Wrapped. Offline, deterministic.
 *
 * The bar: not one outbound line, anywhere (group or DM), says who owes whom,
 * "each", "N ways", a transfer arrow, a payment app or a pay link. Family style
 * is not family mode (minors): two adults get no all-ages restrictions. And
 * the ledger stays lossless: "@trav split evenly" brings back the friends
 * balances from the same rows.
 */
import { describe, expect, it } from 'vitest';
import type { Outbound, OutboundMessage } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  ledger,
  safety,
} from '@trav/core';
import { createSimulatorChannel } from '@trav/adapters';
import {
  buildGroupContext,
  createTravRuntime,
  parseCorrection,
  renderGroupPrompt,
} from '@trav/agent';
import type { TurnResult } from '@trav/agent';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGroupsFile, provisionGroups } from './provision.js';

const DEAN = '+15555550101';
const DAD = '+15555550102';
const CHAT = 'iMessage;+;chat_lisbon_test';
const GROUP = 'grp_lisbon';
const TRIP = 'trip_lisbon';

/** What must never appear in a family pot's outbound text. */
export const DEBT_WORDING =
  /\bowes?\b|\bowed\b|\bowing\b|[a-z] → [a-z]|\beach\b|\d+ ways\b|\bvenmo\b|\bzelle\b|cash ?app|paypal|revolut|bizum|pay link|tap sent|\bsettle up\b|square up|your share|\bsplit \d/i;

const FILE = {
  groups: [
    {
      groupId: GROUP,
      name: 'lisbon',
      chatId: CHAT,
      currency: 'EUR',
      members: [
        {
          memberId: 'mem_dean',
          name: 'Dean',
          address: DEAN,
          birthDate: '1998-05-02',
          role: 'lead',
        },
        { memberId: 'mem_dad', name: 'Dad', address: DAD, birthDate: '1966-09-14', role: 'member' },
      ],
      trip: {
        tripId: TRIP,
        name: 'lisbon',
        city: 'Lisbon',
        countryCode: 'PT',
        timeZone: 'Europe/Lisbon',
        startDate: '2026-04-15',
        endDate: '2026-04-18',
        splitStyle: 'family',
        budgetMinor: 150000,
      },
    },
  ],
};

function world(file: typeof FILE = FILE, start = '2026-04-15T10:00:00+01:00') {
  const clock = createSimulatedClock(start);
  const ids = createDeterministicIdGenerator('lis');
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: CHAT,
        participants: [
          { handle: DEAN, displayName: 'Dean' },
          { handle: DAD, displayName: 'Dad' },
        ],
      },
    ],
  });
  const stateDir = mkdtempSync(join(tmpdir(), 'trav-lisbon-'));
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir },
    seed: 'none',
    voice: 'strict',
  });
  provisionGroups(runtime.stores, parseGroupsFile(file), clock.now());
  runtime.scheduleTripJobs([GROUP]);

  const transcript: string[] = [];
  const out: OutboundMessage[] = [];
  const record = (turns: readonly TurnResult[]): void => {
    for (const t of turns) {
      for (const o of t.outbound as readonly Outbound[]) {
        if (isReaction(o)) continue;
        out.push(o);
        const to = o.to.kind === 'group' ? 'trav' : `trav → DM ${o.to.memberId}`;
        transcript.push(`${to}: ${o.text.replaceAll('\n', '\n      ')}`);
      }
    }
  };
  const name = (from: string) => (from === DEAN ? 'Dean' : 'Dad');
  return {
    runtime,
    clock,
    out,
    transcript,
    async say(
      from: string,
      text: string,
      attachments?: readonly { kind: 'image'; mimeType: string; uri: string }[],
      replyToMessageId?: string,
    ) {
      transcript.push(
        `${name(from)}: ${replyToMessageId !== undefined ? '(reply) ' : ''}${text}${attachments !== undefined ? ' [photo]' : ''}`,
      );
      const ev = await channel.injectMessage({
        from,
        text,
        ...(attachments !== undefined ? { attachments: [...attachments] } : {}),
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
      });
      const r = await runtime.agent.handleInbound(ev);
      record([r]);
      return r;
    },
    async react(from: string, target: string, reaction: string) {
      transcript.push(`${name(from)} reacted ${reaction}`);
      const ev = await channel.injectReaction({ from, targetMessageId: target, reaction });
      const r = await runtime.agent.handleInbound(ev);
      record([r]);
      return r;
    },
    async at(iso: string) {
      clock.set(iso);
      transcript.push(`-- ${iso} --`);
      record(await runtime.drain({ groupId: GROUP }));
    },
    trip: () => runtime.stores.group.trips.get(TRIP)!,
  };
}

const textOf = (r: TurnResult): string =>
  r.outbound
    .filter((o): o is OutboundMessage => !isReaction(o))
    .map((o) => o.text)
    .join('\n');

describe('T-226: Lisbon, Dean and Dad, one family pot', () => {
  it('two days of expenses, a receipt, the money asks, Morning After and Wrapped: never a debt', async () => {
    const w = world();
    const members = w.runtime.stores.group.members.listByGroup(GROUP);
    const group = w.runtime.stores.group.groups.get(GROUP)!;
    // family style, two adults: not family mode
    expect(w.trip()).toMatchObject({ splitStyle: 'family', familyTab: true });
    expect(w.trip().budget?.total).toEqual({ amountMinor: 150000, currency: 'EUR' });
    expect(safety.isFamilyMode(group, members, w.clock.now())).toBe(false);

    // ---- day 1 ----
    const dinner = await w.say(DEAN, '@trav I paid €84 for dinner');
    expect(textOf(dinner)).toMatch(/^logged: €84 dinner on Dean · €84 of €1,500 so far/m);
    w.clock.set('2026-04-15T18:30:00+01:00');
    const taxi = await w.say(DAD, '@trav I paid €12.50 for the taxi');
    expect(textOf(taxi)).toMatch(/€96\.50 of €1,500 so far/);
    // a dollar amount on a euro trip: converted with the rate shown, never €40
    const museum = await w.say(DEAN, '@trav I paid $40 for the museum');
    expect(textOf(museum)).toMatch(/\$40 museum \(≈€[\d.,]+\)/);
    expect(textOf(museum)).not.toMatch(/€40\b/);

    // ---- day 2 ----
    await w.at('2026-04-16T10:00:00+01:00');
    w.clock.set('2026-04-16T23:10:00+01:00');
    const read = await w.say(DAD, '@trav dinner, i paid', [
      { kind: 'image', mimeType: 'image/png', uri: 'fixtures/receipts/rcpt_lis_tasca.png' },
    ]);
    expect(read.note).toBe('receipt:read');
    const card = read.outbound.find((o): o is OutboundMessage => !isReaction(o))!;
    const ok = await w.react(DAD, card.id, '👍');
    expect(ok.note).toBe('receipt:logged');
    expect(textOf(ok)).toMatch(/^logged: €46\.50 /m);
    // the itemized receipt collapses to its total: no per-item participants
    const tasca = w.runtime.stores.group.expenses
      .listByTrip(TRIP)
      .find((e) => e.amount.amountMinor === 4650)!;
    expect(tasca.paidBy.map((p) => p.memberId)).toEqual(['mem_dad']);

    // the money asks
    for (const ask of [
      '@trav balances',
      '@trav what do i owe',
      '@trav how much have we spent',
      '@trav settle up',
    ]) {
      const r = await w.say(DEAN, ask);
      const t = textOf(r);
      expect(t, ask).toMatch(/€[\d,.]+ (?:on the family tab )?so far/);
      expect(t, ask).toMatch(/Dad's paid €|Dean's paid €/);
      expect(
        r.outbound.some((o) => !isReaction(o) && o.card?.type === 'settle_up'),
        ask,
      ).toBe(false);
    }

    // ---- day 3 morning: the Morning After for day 2 ----
    await w.at('2026-04-17T10:00:00+01:00');
    const morning = w.out.filter((o) => o.card?.type === 'recap').at(-1);
    expect(morning?.text).toMatch(/^yesterday: /m);
    expect(morning?.text).toMatch(/€46\.50 yesterday · €[\d,.]+ so far, about €\d+ a day/);
    expect(morning?.text).toMatch(/of the €1,500 budget left/);

    // ---- after the trip: Wrapped ----
    await w.at('2026-04-19T18:00:00+01:00');
    await w.at('2026-04-20T12:00:00+01:00');
    const wrapped = w.out.find((o) => o.card?.type === 'wrapped');
    expect(wrapped?.text).toMatch(/on the family tab · about €\d+ a day/);
    expect(wrapped?.text).toMatch(/under the €1,500 budget/);
    // r3 #5: nothing debt-flavoured, no count award of 1 ("Uber Captain: Dad (1 ride)")
    expect(wrapped?.text).not.toMatch(/Most Fronted|\(1 [a-z]+\)/);
    // r4 #8: no ranking by spend, no per-person figure in the card JSON
    expect(wrapped?.text).not.toMatch(/MVP Spender/);
    const wcard = wrapped?.card;
    expect(wcard?.type).toBe('wrapped');
    expect(wcard?.type === 'wrapped' && 'perPerson' in wcard.totals).toBe(false);
    expect(JSON.stringify(wcard)).not.toMatch(/perPerson|mvp/i);

    // ---- nowhere a debt ----
    for (const o of w.out) {
      expect(o.text, o.text).not.toMatch(DEBT_WORDING);
      expect(JSON.stringify(o.actions ?? []), o.text).not.toMatch(/pay|settle|venmo/i);
    }
    // family style is not family mode: nothing was suppressed for all-ages
    expect(
      w.runtime.stores.group.audit.listByGroup(GROUP).some((e) => e.type === 'content.suppressed'),
    ).toBe(false);

    // ---- lossless: back to splitting evenly, the same rows give the friends balances ----
    const back = await w.say(DEAN, '@trav split evenly');
    expect(textOf(back)).toMatch(/^splitting evenly from here/);
    const L = ledger.tripLedger({
      trip: w.trip(),
      members,
      expenses: w.runtime.stores.group.expenses.listByTrip(TRIP),
      entries: w.runtime.stores.group.expenses.listEntries(TRIP),
      now: w.clock.now(),
    });
    expect(L.mode).not.toBe('family_tab');
    expect(L.transfers).toHaveLength(1);
    const total = w.runtime.stores.group.expenses
      .listByTrip(TRIP)
      .filter((e) => e.status === 'logged')
      .reduce((s, e) => s + e.amount.amountMinor, 0);
    const deanPaid = w.runtime.stores.group.expenses
      .listByTrip(TRIP)
      .filter((e) => e.status === 'logged')
      .reduce(
        (s, e) =>
          s +
          e.paidBy
            .filter((p) => p.memberId === 'mem_dean')
            .reduce((a, p) => a + p.amount.amountMinor, 0),
        0,
      );
    const dean = L.balances.find((b) => b.memberId === 'mem_dean')!;
    // even halves: Dean's net is what he paid minus half the total (to the cent, either way)
    expect(Math.abs(dean.net.amountMinor - (deanPaid - total / 2))).toBeLessThanOrEqual(1);

    const dump = process.env['T226_TRANSCRIPT'];
    if (dump !== undefined && dump.length > 0) writeFileSync(dump, w.transcript.join('\n'));
    w.runtime.close();
  });

  it('r2 #1: a 00:20 taxi is in the recap\'s "so far" and budget, the same as "@trav balances" then', async () => {
    const w = world();
    w.clock.set('2026-04-15T13:00:00+01:00');
    await w.say(DEAN, '@trav I paid €20 for lunch');
    w.clock.set('2026-04-16T23:40:00+01:00');
    await w.say(DAD, '@trav I paid €60 for the fado dinner');
    w.clock.set('2026-04-17T00:20:00+01:00');
    await w.say(DEAN, '@trav I paid €15 for the taxi');
    await w.at('2026-04-17T10:00:00+01:00');
    const recap = w.out.filter((o) => o.card?.type === 'recap').at(-1)!;
    const lines = recap.text.split('\n');
    // yesterday is 06:00 → 06:00: the dinner and the taxi
    expect(lines[1]).toMatch(/^yesterday: .*€60 on Dad · .*€15 on Dean$/);
    // two days have ended (15th, 16th): €95 / 2 → about €48 a day
    expect(lines[2]).toBe('€75 yesterday · €95 so far, about €48 a day');
    // today and tomorrow are ahead: €1,405 / 2
    expect(lines[3]).toBe('€1,405 of the €1,500 budget left, about €702 a day for 2 days');
    // "@trav balances" at the same moment agrees
    const b = textOf(await w.say(DEAN, '@trav balances'));
    expect(b.split('\n')[0]).toMatch(/^€95 on the family tab so far/);
    expect(b).toContain('€1,405 of the €1,500 budget left, about €702 a day for 2 days');
    w.runtime.close();
  });

  it('r3 #1: the recap and the live prompt divide by the same days ("about €80 a day")', async () => {
    const w = world();
    w.clock.set('2026-04-15T13:00:00+01:00');
    await w.say(DEAN, '@trav I paid €100 for lunch');
    w.clock.set('2026-04-16T20:00:00+01:00');
    await w.say(DAD, '@trav I paid €60 for dinner');
    await w.at('2026-04-17T10:00:00+01:00');
    const recap = w.out.filter((o) => o.card?.type === 'recap').at(-1)!;
    expect(recap.text.split('\n')[2]).toBe('€60 yesterday · €160 so far, about €80 a day');
    const gc = buildGroupContext({ group: w.runtime.stores.group, clock: w.clock }, GROUP, TRIP);
    const { context } = renderGroupPrompt(gc, { systemPromptId: 'x', persona: 'trav' });
    // nothing yet today: "nothing today", never "€0 today"; the same €80 a day
    expect(context.split('\n').find((l) => l.startsWith('pot: '))).toBe(
      'pot: €160 so far · nothing today · about €80 a day · food €160',
    );
    expect(context).toContain('a correction or refund');
    w.runtime.close();
  });

  it('r3 #2: "today" starts at 06:00, so yesterday + today = so far', async () => {
    const w = world();
    w.clock.set('2026-04-15T13:00:00+01:00');
    await w.say(DEAN, '@trav I paid €20.10 for lunch');
    w.clock.set('2026-04-15T23:59:00+01:00');
    await w.say(DAD, '@trav I paid €33.33 for dinner');
    w.clock.set('2026-04-16T00:20:00+01:00');
    await w.say(DEAN, '@trav I paid €15 for the taxi');
    w.clock.set('2026-04-16T05:59:00+01:00');
    await w.say(DAD, '@trav I paid €7.77 for snacks');
    w.clock.set('2026-04-16T06:01:00+01:00');
    await w.say(DEAN, '@trav I paid €3.50 for coffee');
    await w.at('2026-04-16T10:00:00+01:00');
    const recap = w.out.filter((o) => o.card?.type === 'recap').at(-1)!;
    expect(recap.text).toContain('€76.20 yesterday · €79.70 so far');
    const b = textOf(await w.say(DEAN, '@trav balances'));
    expect(b.split('\n')[0]).toBe('€79.70 on the family tab so far · €3.50 today');
    w.runtime.close();
  });

  it('T-236 S1: an April-printed receipt sent on day 1 counts on day 1, so yesterday + today = so far', async () => {
    const december = {
      groups: FILE.groups.map((g) => ({
        ...g,
        trip: { ...g.trip, startDate: '2026-12-13', endDate: '2026-12-17' },
      })),
    };
    const w = world(december, '2026-12-13T09:00:00Z');
    w.clock.set('2026-12-13T12:40:00Z');
    await w.say(DEAN, '@trav I paid €18 for lunch');
    w.clock.set('2026-12-13T16:00:00Z');
    // the fixture is printed 16/04/2026 23:02: outside the trip, so the photo's time counts
    const read = await w.say(DAD, '@trav lunch receipt, i paid', [
      { kind: 'image', mimeType: 'image/png', uri: 'fixtures/receipts/rcpt_lis_tasca.png' },
    ]);
    expect(read.note).toBe('receipt:read');
    expect(textOf(await w.say(DAD, 'yes'))).toMatch(/^logged: €46\.50 /m);
    const tasca = w.runtime.stores.group.expenses
      .listByTrip(TRIP)
      .find((e) => e.amount.amountMinor === 4650)!;
    expect(tasca.occurredAt.slice(0, 10)).toBe('2026-12-13');
    w.clock.set('2026-12-14T09:30:00Z');
    await w.say(DEAN, '@trav I paid €4 for coffee');
    await w.at('2026-12-14T10:00:00Z');
    const recap = w.out.filter((o) => o.card?.type === 'recap').at(-1)!;
    // €18 + €46.50 yesterday; the €4 coffee is today's: yesterday + today = so far
    expect(recap.text).toContain('€64.50 yesterday · €68.50 so far');
    const b = textOf(await w.say(DEAN, '@trav balances'));
    expect(b.split('\n')[0]).toBe('€68.50 on the family tab so far · €4 today');
    w.runtime.close();
  });

  it('T-236 C5: the morning and Wrapped count the same rides (a tram is not one)', async () => {
    const w = world();
    w.clock.set('2026-04-15T12:40:00+01:00');
    await w.say(DAD, '@trav €12 for the tram');
    w.clock.set('2026-04-15T13:30:00+01:00');
    await w.say(DAD, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T23:40:00+01:00');
    await w.say(DAD, '@trav I paid €22 for the taxi back');
    w.clock.set('2026-04-16T00:10:00+01:00');
    await w.say(DEAN, '@trav I paid €30 for the tuk tuk');
    await w.at('2026-04-16T10:00:00+01:00');
    const recap = w.out.filter((o) => o.card?.type === 'recap').at(-1)!;
    expect(recap.text).toMatch(/3 rides €92/);
    expect(recap.text).toMatch(/tram €12 on Dad/);
    await w.at('2026-04-19T18:00:00+01:00');
    await w.at('2026-04-20T12:00:00+01:00');
    const wrapped = w.out.find((o) => o.card?.type === 'wrapped')!;
    expect(wrapped.text).toMatch(/^3 rides/m);
    expect(wrapped.text).toContain('getting around €104');
    w.runtime.close();
  });

  it('T-236 C2: on the last day the budget line is what is left for today, no "a day" pace', async () => {
    const w = world();
    w.clock.set('2026-04-15T13:00:00+01:00');
    await w.say(DEAN, '@trav I paid €207.50 for lunch');
    w.clock.set('2026-04-18T12:00:00+01:00');
    const b = textOf(await w.say(DEAN, '@trav balances'));
    expect(b).toContain('€1,292.50 of the €1,500 budget left for today');
    expect(b).not.toMatch(/a day for the last day|last day/);
    w.runtime.close();
  });

  it('T-236 S3: every running-total ask is the pot summary, by rules, never the model', async () => {
    const w = world();
    await w.say(DEAN, '@trav I paid €40 for dinner');
    for (const ask of [
      '@trav how much so far',
      'trav, how much so far?',
      '@trav total so far',
      "@trav what's the total",
      "@trav what's the total so far",
      '@trav how much have we spent so far',
      '@trav where are we at',
      "@trav what's the damage",
      '@trav spend so far',
      '@trav how are we doing on budget',
      '@trav how much is left',
    ]) {
      const r = await w.say(DAD, ask);
      expect(r.note, ask).toBe('balances:family_pot');
      expect(r.modelSources, ask).toEqual([]);
      const t = textOf(r);
      expect(t.split('\n')[0], ask).toBe('€40 on the family tab so far · €40 today');
      expect(t, ask).toContain('€1,460 of the €1,500 budget left');
      expect(t, ask).not.toMatch(DEBT_WORDING);
    }
    for (const ask of ['@trav how much is the tram', '@trav how much was dinner']) {
      expect((await w.say(DAD, ask)).note ?? '', ask).not.toMatch(/^balances:/);
    }
    w.runtime.close();
  });

  it('r3 #3: a bare amount replying to the "logged:" line edits that expense', async () => {
    const w = world();
    const taxi = await w.say(DEAN, '@trav I paid €45 for the taxi');
    const card = taxi.outbound.find((o): o is OutboundMessage => !isReaction(o))!;
    w.clock.set('2026-04-15T16:00:00+01:00');
    const r = await w.say(DEAN, '€40', undefined, card.id);
    expect(textOf(r)).toBe('fixed: taxi €45 → €40 on Dean · €40 of €1,500 so far');
    expect(
      w.runtime.stores.group.expenses.listByTrip(TRIP).filter((e) => e.status === 'logged'),
    ).toHaveLength(1);
    w.runtime.close();
  });

  it('r3 #3: a booking expense is never edited from chat', async () => {
    const w = world();
    const amount = { amountMinor: 6000, currency: 'EUR' };
    const expense = {
      expenseId: 'exp_lis_fado_booking',
      groupId: GROUP,
      tripId: TRIP,
      description: 'fado tickets',
      category: 'tickets' as const,
      amount,
      paidBy: [{ memberId: 'mem_dean', amount }],
      split: { method: 'exclude' as const, excluded: [] },
      source: 'booking' as const,
      sourceRef: { kind: 'booking' as const, id: 'bkg_lis_fado' },
      occurredAt: '2026-04-15T09:00:00+01:00',
      createdAt: '2026-04-15T09:00:00+01:00',
      createdBy: 'mem_dean',
      status: 'logged' as const,
    };
    const ctx = {
      memberOrder: ['mem_dean', 'mem_dad'],
      participantsUniverse: ['mem_dean', 'mem_dad'],
    };
    w.runtime.stores.group.expenses.create(expense, ledger.buildLedgerEntries(expense, ctx));
    // (the first @trav also sends Dean's one preferences DM: the group line is first)
    const fix = await w.say(DEAN, '@trav actually the fado tickets were €40');
    expect(textOf(fix).split('\n')[0]).toBe(
      "that one came from a booking, so its price follows the receipt. i can't change it here",
    );
    expect(w.runtime.stores.group.expenses.listByTrip(TRIP)[0]?.amount.amountMinor).toBe(6000);
    w.runtime.close();
  });

  it('r3 #4: a one-day trip asked before it starts says "for the day"', async () => {
    const w = world();
    w.runtime.stores.group.trips.update({
      ...w.trip(),
      startDate: '2026-04-20',
      endDate: '2026-04-20',
    });
    const b = textOf(await w.say(DEAN, '@trav balances'));
    expect(b.split('\n')).toContain('€1,500 of the €1,500 budget left for the day');
    expect(b).not.toMatch(/last day/);
    w.runtime.close();
  });

  it('r3 #3: corrections, refunds and deletes edit the pot, never add to it', async () => {
    const w = world();
    const logged = () =>
      w.runtime.stores.group.expenses.listByTrip(TRIP).filter((e) => e.status === 'logged');
    const firstLine = (r: TurnResult) => textOf(r).split('\n')[0];
    const taxi = await w.say(DEAN, '@trav I paid €45 for the taxi');
    expect(firstLine(taxi)).toBe('logged: €45 taxi on Dean · €45 of €1,500 so far');
    // a correction, before any model call
    const fix = await w.say(DEAN, '@trav actually the taxi was €40');
    expect(fix.modelSources).toEqual([]);
    expect(textOf(fix)).toBe('fixed: taxi €45 → €40 on Dean · €40 of €1,500 so far');
    expect(logged().map((e) => e.amount.amountMinor)).toEqual([4000]);
    const edit = w.runtime.stores.group.audit
      .listByGroup(GROUP)
      .filter((e) => e.type === 'ledger.entry_edited');
    expect(edit.at(-1)?.payload).toMatchObject({
      before: { amountMinor: 4500 },
      after: { amountMinor: 4000 },
      cause: 'correction',
    });
    // a refund takes it off the dinner
    await w.say(DAD, '@trav I paid €84 for dinner');
    const refund = await w.say(DAD, '@trav got a €20 refund for the dinner');
    expect(textOf(refund)).toBe('refund: dinner €84 → €64 on Dad · €104 of €1,500 so far');
    expect(logged().reduce((s, e) => s + e.amount.amountMinor, 0)).toBe(10400);
    // a reply to the logged line with "@trav it was €40" edits that line's expense
    const wine = await w.say(DEAN, '@trav I paid €30 for wine');
    const card = wine.outbound.find((o): o is OutboundMessage => !isReaction(o))!;
    const reply = await w.say(DEAN, '@trav it was €40', undefined, card.id);
    expect(textOf(reply)).toBe('fixed: wine €30 → €40 on Dean · €144 of €1,500 so far');
    expect(logged()).toHaveLength(3);
    // r4 #7, narrowed by T-336: "make that" names nothing, so it is the expense
    // just changed when that is the group's latest ledger change and Dean's own
    // (the wine he just fixed); a reply to its line says so too
    expect(textOf(await w.say(DEAN, '@trav make that €35'))).toBe(
      'fixed: wine €40 → €35 on Dean · €139 of €1,500 so far',
    );
    expect(logged().map((e) => e.amount.amountMinor)).toEqual([4000, 6400, 3500]);
    expect(textOf(await w.say(DEAN, '@trav make that €35', undefined, card.id))).toBe(
      'wine is already €35',
    );
    expect(textOf(await w.say(DEAN, '@trav change the taxi to €42'))).toBe(
      'fixed: taxi €40 → €42 on Dean · €141 of €1,500 so far',
    );
    // the pot's totals, categories and who paid still sum
    const balances = textOf(await w.say(DEAN, '@trav balances'));
    expect(balances.split('\n')[0]).toMatch(/^€141 on the family tab so far/);
    expect(balances).toContain("Dean's paid €77, Dad €64");
    // nothing named and nothing just logged: one question, nothing changes
    w.clock.set('2026-04-15T15:00:00+01:00');
    expect(textOf(await w.say(DEAN, '@trav it was €10'))).toBe(
      'which one? say it like "@trav the taxi was €40", or reply to its logged line',
    );
    // delete by name. // T-380 r2 #3: a family-pot delete is confirmed first; only the asker's "yes" takes it off
    expect(textOf(await w.say(DEAN, '@trav delete the taxi'))).toMatch(
      /^you mean the taxi €42 on Dean, [^?]+\? "yes" and i'll take off that one$/,
    );
    expect(logged()).toHaveLength(3);
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      "undone: €42 taxi on Dean, it's off the tab · €99 of €1,500 so far",
    );
    expect(logged()).toHaveLength(2);
    // a refund bigger than the expense is asked about; the whole amount takes it off
    expect(textOf(await w.say(DAD, '@trav got €70 back on the dinner'))).toBe(
      'dinner was only €64. how much came back?',
    );
    expect(textOf(await w.say(DAD, '@trav got €64 back on the dinner'))).toBe(
      "refund: dinner €64 on Dad back in full, it's off the tab · €35 of €1,500 so far",
    );
    // another currency: asked, nothing changes; nothing by that name: asked
    expect(textOf(await w.say(DEAN, '@trav actually the wine was $30'))).toBe(
      "the tab's in EUR, so give me the new amount in EUR",
    );
    expect(textOf(await w.say(DEAN, '@trav actually the museum was €12'))).toMatch(/^which one\?/);
    expect(logged().reduce((s, e) => s + e.amount.amountMinor, 0)).toBe(3500);
    // "@trav undo" right after a logged line still undoes it
    await w.say(DAD, '@trav I paid €12 for coffee');
    expect(textOf(await w.say(DAD, '@trav undo'))).toMatch(/^undone: €12 coffee on Dad/);
    for (const o of w.out) expect(o.text, o.text).not.toMatch(DEBT_WORDING);
    w.runtime.close();
  });

  it('r2 #2: "budget off" and "split evenly" in chat survive re-provisioning from the groups file', async () => {
    const w = world();
    // (the first "@trav" also sends each member the one preferences DM)
    expect(textOf(await w.say(DEAN, '@trav budget off')).split('\n')[0]).toBe(
      "budget's off. i'll still keep the totals",
    );
    expect(w.trip().budget).toBeUndefined();
    // the next boot re-reads the same file: the choice stands
    provisionGroups(w.runtime.stores, parseGroupsFile(FILE), w.clock.now());
    expect(w.trip().budget).toBeUndefined();
    expect(ledger.splitStyleOf(w.trip())).toBe('family');
    await w.say(DEAN, '@trav split evenly');
    expect(ledger.splitStyleOf(w.trip())).toBe('friends');
    provisionGroups(w.runtime.stores, parseGroupsFile(FILE), w.clock.now());
    expect(ledger.splitStyleOf(w.trip())).toBe('friends');
    expect(w.trip().budget).toBeUndefined();
    w.runtime.close();
  });
});

describe('T-226 r4: the correction reader never puts a wrong number on the tab', () => {
  const loggedOf = (w: ReturnType<typeof world>) =>
    w.runtime.stores.group.expenses.listByTrip(TRIP).filter((e) => e.status === 'logged');
  const amounts = (w: ReturnType<typeof world>) =>
    Object.fromEntries(loggedOf(w).map((e) => [e.description, e.amount.amountMinor]));
  const first = (r: TurnResult) => textOf(r).split('\n')[0];
  const lineOf = (r: TurnResult): OutboundMessage =>
    r.outbound.find((o): o is OutboundMessage => !isReaction(o))!;

  it('#2: an exact name wins over a longer one; two of the same are asked about, the reply picks one', async () => {
    const w = world();
    w.clock.set('2026-04-15T11:00:00+01:00');
    await w.say(DAD, '@trav I paid €12 for the museum');
    w.clock.set('2026-04-15T13:00:00+01:00');
    await w.say(DEAN, '@trav I paid €30 for wine at the museum bar');
    expect(amounts(w)).toEqual({ museum: 1200, 'wine at the museum bar': 3000 });
    w.clock.set('2026-04-15T14:00:00+01:00');
    // T-336 r1: no € and no "not N", so confirmed first
    expect(textOf(await w.say(DEAN, '@trav actually the museum was 10'))).toBe(
      'change the €12 museum on Dad to €10? "yes" and i\'ll do it',
    );
    expect(amounts(w)).toEqual({ museum: 1200, 'wine at the museum bar': 3000 });
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      'fixed: museum €12 → €10 on Dad · €40 of €1,500 so far',
    );
    expect(amounts(w)).toEqual({ museum: 1000, 'wine at the museum bar': 3000 });
    // two taxis
    w.clock.set('2026-04-15T09:10:00+01:00');
    await w.say(DAD, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T18:00:00+01:00');
    await w.say(DEAN, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T18:30:00+01:00');
    expect(textOf(await w.say(DEAN, '@trav actually the taxi was €35'))).toBe(
      'which taxi? taxi €40 on Dean, 6pm · taxi €40 on Dad, 9:10am',
    );
    expect(
      loggedOf(w)
        .filter((e) => e.description === 'taxi')
        .map((e) => e.amount.amountMinor),
    ).toEqual([4000, 4000]);
    expect(textOf(await w.say(DEAN, "Dad's"))).toBe(
      "fixed: taxi (Dad's, 9:10am) €40 → €35 · €115 of €1,500 so far",
    );
    const taxis = loggedOf(w).filter((e) => e.description === 'taxi');
    expect(taxis.map((e) => [e.paidBy[0]!.memberId, e.amount.amountMinor])).toEqual([
      ['mem_dad', 3500],
      ['mem_dean', 4000],
    ]);
    w.runtime.close();
  });

  it('#3: a correction word at either end edits; "<thing> was N" alone asks change or new', async () => {
    const w = world();
    w.clock.set('2026-04-15T20:00:00+01:00');
    await w.say(DAD, '@trav I paid €64 for dinner');
    w.clock.set('2026-04-15T21:00:00+01:00');
    // T-336 r1: a bare number is confirmed first; with € it edits
    expect(textOf(await w.say(DEAN, '@trav dinner was 46 actually'))).toBe(
      'change the €64 dinner on Dad to €46? "yes" and i\'ll do it',
    );
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      'fixed: dinner €64 → €46 on Dad · €46 of €1,500 so far',
    );
    expect(textOf(await w.say(DEAN, '@trav sorry, dinner was €48'))).toBe(
      'fixed: dinner €46 → €48 on Dad · €48 of €1,500 so far',
    );
    for (const t of [
      '@trav sorry, dinner was 46',
      '@trav dinner was 46 actually',
      '@trav my bad, dinner was 47',
      '@trav dinner was 47 i mean',
      '@trav oops dinner was 47',
      '@trav correction: dinner was 47',
    ]) {
      expect(parseCorrection(t), t).toMatchObject({ kind: 'amount', subject: 'dinner' });
    }
    expect(loggedOf(w)).toHaveLength(1);
    // no correction word, same trip day: one question
    expect(textOf(await w.say(DEAN, '@trav dinner was 46'))).toBe(
      'change the €48 dinner to €46, or a new one?',
    );
    expect(loggedOf(w)).toHaveLength(1);
    expect(textOf(await w.say(DEAN, 'change'))).toBe(
      'fixed: dinner €48 → €46 on Dad · €46 of €1,500 so far',
    );
    expect(textOf(await w.say(DEAN, '@trav dinner was 30'))).toBe(
      'change the €46 dinner to €30, or a new one?',
    );
    expect(first(await w.say(DEAN, 'new'))).toBe(
      'logged: €30 dinner on Dean · €76 of €1,500 so far',
    );
    expect(loggedOf(w).map((e) => e.amount.amountMinor)).toEqual([4600, 3000]);
    // the next trip day there is no "lunch" yet: a new expense, as before
    w.clock.set('2026-04-16T20:30:00+01:00');
    expect(first(await w.say(DAD, '@trav lunch was 22'))).toMatch(/^logged: €22 lunch on Dad/);
    w.runtime.close();
  });

  it('#4: an edit, a refund and a delete are each undone by 👎, a reply "undo" or "@trav undo"', async () => {
    const w = world();
    w.clock.set('2026-04-15T11:00:00+01:00');
    await w.say(DAD, '@trav I paid €12 for the museum');
    w.clock.set('2026-04-15T12:00:00+01:00');
    // "@trav undo" while the edit is the latest ledger change
    expect(textOf(await w.say(DEAN, '@trav actually the museum was €18'))).toBe(
      'fixed: museum €12 → €18 on Dad · €18 of €1,500 so far',
    );
    expect(textOf(await w.say(DEAN, '@trav undo'))).toBe(
      'put back: museum €12 on Dad · €12 of €1,500 so far',
    );
    expect(amounts(w)).toEqual({ museum: 1200 });
    // a reply "undo" on the "fixed:" line, hours later
    const fix = await w.say(DEAN, '@trav actually the museum was €18');
    w.clock.set('2026-04-15T15:00:00+01:00');
    expect(textOf(await w.say(DEAN, 'undo', undefined, lineOf(fix).id))).toBe(
      'put back: museum €12 on Dad · €12 of €1,500 so far',
    );
    // 👎 on the "fixed:" line
    const fix2 = await w.say(DEAN, '@trav actually the museum was €18');
    expect(textOf(await w.react(DAD, lineOf(fix2).id, '👎'))).toBe(
      'put back: museum €12 on Dad · €12 of €1,500 so far',
    );
    // a second 👎 does nothing more
    expect(textOf(await w.react(DAD, lineOf(fix2).id, '👎'))).toBe('');
    expect(amounts(w)).toEqual({ museum: 1200 });
    // a delete (confirmed first, T-380 r2 #3), then "@trav undo"
    expect(textOf(await w.say(DEAN, '@trav delete the museum'))).toMatch(
      /^you mean the museum €12 on Dad, [^?]+\? "yes" and i'll take off that one$/,
    );
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      "undone: €12 museum on Dad, it's off the tab · €0 of €1,500 so far",
    );
    expect(textOf(await w.say(DEAN, '@trav undo'))).toBe(
      'put back: €12 museum on Dad · €12 of €1,500 so far',
    );
    // a refund, then 👎 on its line
    const refund = await w.say(DAD, '@trav got €2 back on the museum');
    expect(textOf(refund)).toBe('refund: museum €12 → €10 on Dad · €10 of €1,500 so far');
    expect(textOf(await w.react(DEAN, lineOf(refund).id, '👎'))).toBe(
      'put back: museum €12 on Dad · €12 of €1,500 so far',
    );
    // every undo is audited
    const undos = w.runtime.stores.group.audit
      .listByGroup(GROUP)
      .filter((e) => e.payload['cause'] === 'undo');
    expect(undos).toHaveLength(5);
    // an undo never clobbers a later change
    const a = await w.say(DEAN, '@trav actually the museum was €20');
    await w.say(DEAN, '@trav change the museum to €25');
    expect(textOf(await w.say(DEAN, 'undo', undefined, lineOf(a).id))).toBe(
      'that one changed again since, so i left it as it is',
    );
    expect(amounts(w)).toEqual({ museum: 2500 });
    w.runtime.close();
  });

  it('#5: "delete" only deletes an expense of exactly that name; other deletes are not ours', async () => {
    const w = world();
    await w.say(DEAN, '@trav I paid €15 for esim data');
    for (const t of [
      '@trav delete my data',
      '@trav remove me',
      '@trav remove my card',
      '@trav delete the album',
      '@trav delete my email',
    ])
      expect(parseCorrection(t), t).toBeUndefined();
    // a word inside a longer name is asked about, never deleted outright
    expect(textOf(await w.say(DEAN, '@trav delete the data'))).toBe(
      'you mean the esim data €15 on Dean, 10am? "yes" and i\'ll take off that one',
    );
    expect(amounts(w)).toEqual({ 'esim data': 1500 });
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      "undone: €15 esim data on Dean, it's off the tab · €0 of €1,500 so far",
    );
    expect(amounts(w)).toEqual({});
    await w.say(DEAN, '@trav undo');
    expect(amounts(w)).toEqual({ 'esim data': 1500 });
    // a delete naming nothing on the tab is not the expense question
    expect(textOf(await w.say(DEAN, '@trav delete the photos'))).not.toMatch(/which one/);
    expect(amounts(w)).toEqual({ 'esim data': 1500 });
    w.runtime.close();
  });

  it('#6: a bare number with a unit is no expense, on the pot', async () => {
    const w = world();
    for (const t of ['@trav it was 30 degrees today', '@trav that is 2 km away']) {
      expect(textOf(await w.say(DEAN, t)), t).not.toContain('logged:');
    }
    expect(loggedOf(w)).toHaveLength(0);
    w.runtime.close();
  });

  it('#7 (T-336): "make it 8" right after the taxi fixes the taxi; once it is not the latest change, asked unless it replies to the logged line', async () => {
    const w = world();
    const taxi = await w.say(DEAN, '@trav I paid €9 for the taxi');
    // T-336 r1: no € and no "not N", so confirmed first even right after
    expect(first(await w.say(DEAN, '@trav make it 8'))).toBe(
      'change the €9 taxi on Dean to €8? "yes" and i\'ll do it',
    );
    expect(amounts(w)).toEqual({ taxi: 900 });
    expect(first(await w.say(DEAN, 'yes'))).toBe(
      'fixed: taxi €9 → €8 on Dean · €8 of €1,500 so far',
    );
    expect(amounts(w)).toEqual({ taxi: 800 });
    // Dad's lunch is now the latest change: Dean's "make it 7" is not his to aim, so asked
    await w.say(DAD, '@trav I paid €20 for lunch');
    expect(first(await w.say(DEAN, '@trav make it 7'))).toMatch(
      /^you mean the lunch €20 on Dad, .*\? "yes" and i'll change that one$/,
    );
    expect(amounts(w)).toEqual({ taxi: 800, lunch: 2000 });
    // a reply names the taxi; the bare 7 is still confirmed first (T-336 r1)
    expect(textOf(await w.say(DEAN, '@trav make it 7', undefined, lineOf(taxi).id))).toBe(
      'change the €8 taxi on Dean to €7? "yes" and i\'ll do it',
    );
    expect(textOf(await w.say(DEAN, 'yes'))).toBe(
      'fixed: taxi €8 → €7 on Dean · €27 of €1,500 so far',
    );
    expect(textOf(await w.say(DEAN, '@trav make it €6', undefined, lineOf(taxi).id))).toBe(
      'fixed: taxi €7 → €6 on Dean · €26 of €1,500 so far',
    );
    w.runtime.close();
  });
});

describe('T-226 r5: an open question never takes chat meant for someone else', () => {
  const loggedOf = (w: ReturnType<typeof world>) =>
    w.runtime.stores.group.expenses.listByTrip(TRIP).filter((e) => e.status === 'logged');
  const amounts = (w: ReturnType<typeof world>) =>
    loggedOf(w).map((e) => [e.description, e.amount.amountMinor] as const);
  const first = (r: TurnResult) => textOf(r).split('\n')[0];
  const lineOf = (r: TurnResult): OutboundMessage =>
    r.outbound.find((o): o is OutboundMessage => !isReaction(o))!;

  it('#1: "no" / "yeah" said to someone else change nothing', async () => {
    const w = world();
    w.clock.set('2026-04-15T20:00:00+01:00');
    await w.say(DAD, '@trav I paid €64 for dinner');
    // "no" after Dad's gelato question: nothing logged
    expect(textOf(await w.say(DEAN, '@trav dinner was 46'))).toBe(
      'change the €64 dinner to €46, or a new one?',
    );
    await w.say(DAD, 'want gelato on the way back?');
    expect(textOf(await w.say(DEAN, 'no'))).not.toMatch(/logged|fixed/);
    expect(amounts(w)).toEqual([['dinner', 6400]]);
    // "yeah" to "shall we walk back?": the dinner is not edited
    await w.say(DAD, 'shall we walk back?');
    expect(textOf(await w.say(DEAN, 'yeah'))).not.toMatch(/fixed/);
    expect(amounts(w)).toEqual([['dinner', 6400]]);
    w.runtime.close();
  });

  it('#1: "dad" to "who wants to shower first?" picks no taxi; "yes" to "ready to go?" deletes nothing', async () => {
    const w = world();
    w.clock.set('2026-04-15T09:10:00+01:00');
    await w.say(DAD, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T18:00:00+01:00');
    await w.say(DEAN, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T18:30:00+01:00');
    expect(textOf(await w.say(DEAN, '@trav actually the taxi was €35'))).toBe(
      'which taxi? taxi €40 on Dean, 6pm · taxi €40 on Dad, 9:10am',
    );
    await w.say(DAD, 'who wants to shower first?');
    expect(textOf(await w.say(DEAN, 'dad'))).not.toMatch(/fixed/);
    expect(amounts(w)).toEqual([
      ['taxi', 4000],
      ['taxi', 4000],
    ]);
    await w.say(DEAN, '@trav I paid €15 for esim data');
    expect(first(await w.say(DEAN, '@trav delete the data'))).toBe(
      'you mean the esim data €15 on Dean, 6:30pm? "yes" and i\'ll take off that one',
    );
    await w.say(DAD, 'ready to go?');
    expect(textOf(await w.say(DEAN, 'yes'))).not.toMatch(/undone/);
    expect(amounts(w)).toContainEqual(['esim data', 1500]);
    w.runtime.close();
  });

  it('#1: the three ways an answer counts: a quote-reply, "@trav …", the very next message', async () => {
    const w = world();
    w.clock.set('2026-04-15T20:00:00+01:00');
    await w.say(DAD, '@trav I paid €64 for dinner');
    // (a) a quote-reply to the question, even after someone else spoke
    const q = await w.say(DEAN, '@trav dinner was 46');
    await w.say(DAD, 'want gelato on the way back?');
    expect(textOf(await w.say(DEAN, 'change', undefined, lineOf(q).id))).toBe(
      'fixed: dinner €64 → €46 on Dad · €46 of €1,500 so far',
    );
    // (b) addressed to Trav, after someone else spoke
    await w.say(DEAN, '@trav dinner was 50');
    await w.say(DAD, 'shall we walk back?');
    expect(textOf(await w.say(DEAN, '@trav change'))).toBe(
      'fixed: dinner €46 → €50 on Dad · €50 of €1,500 so far',
    );
    // (c) the asker's very next message, nobody in between, inside 2 minutes
    expect(textOf(await w.say(DEAN, '@trav dinner was 52'))).toBe(
      'change the €50 dinner to €52, or a new one?',
    );
    expect(textOf(await w.say(DEAN, 'change'))).toBe(
      'fixed: dinner €50 → €52 on Dad · €52 of €1,500 so far',
    );
    // past 2 minutes, the next message alone is not an answer
    await w.say(DEAN, '@trav dinner was 55');
    w.clock.set('2026-04-15T20:03:00+01:00');
    expect(textOf(await w.say(DEAN, 'change'))).not.toMatch(/fixed/);
    expect(amounts(w)).toEqual([['dinner', 5200]]);
    // "trav, …" still counts while the question is open
    expect(textOf(await w.say(DEAN, 'trav, change it'))).toBe(
      'fixed: dinner €52 → €55 on Dad · €55 of €1,500 so far',
    );
    w.runtime.close();
  });

  it('#2: the same thing at the same price today is asked about; "I paid" lines still log at once', async () => {
    const w = world();
    w.clock.set('2026-04-15T18:00:00+01:00');
    expect(first(await w.say(DEAN, '@trav taxi was 12'))).toBe(
      'logged: €12 taxi on Dean · €12 of €1,500 so far',
    );
    w.clock.set('2026-04-15T18:10:00+01:00');
    expect(textOf(await w.say(DAD, '@trav taxi was 12'))).toBe(
      'already have a €12 taxi on Dean from 6pm. another one?',
    );
    expect(textOf(await w.say(DAD, 'no'))).toBe('ok, nothing added');
    expect(textOf(await w.say(DAD, '@trav the taxi was €12'))).toBe(
      'already have a €12 taxi on Dean from 6pm. another one?',
    );
    expect(first(await w.say(DAD, 'yes'))).toBe('logged: €12 taxi on Dad · €24 of €1,500 so far');
    expect(amounts(w)).toEqual([
      ['taxi', 1200],
      ['taxi', 1200],
    ]);
    // two of that name today: which one, or a new one
    w.clock.set('2026-04-15T18:20:00+01:00');
    expect(textOf(await w.say(DEAN, '@trav taxi was 15'))).toBe(
      'change one of these, or a new one? taxi €12 on Dad, 6:10pm · taxi €12 on Dean, 6pm',
    );
    expect(textOf(await w.say(DEAN, 'mine'))).toBe(
      "fixed: taxi (Dean's, 6pm) €12 → €15 · €27 of €1,500 so far",
    );
    expect(textOf(await w.say(DEAN, '@trav taxi was 9'))).toMatch(/^change one of these/);
    expect(first(await w.say(DEAN, 'a new one'))).toBe(
      'logged: €9 taxi on Dean · €36 of €1,500 so far',
    );
    // "I paid €4 for coffee" twice, minutes apart: both logged, no question
    w.clock.set('2026-04-15T19:00:00+01:00');
    expect(first(await w.say(DEAN, '@trav I paid €4 for coffee'))).toMatch(/^logged: €4 coffee/);
    w.clock.set('2026-04-15T19:30:00+01:00');
    expect(first(await w.say(DEAN, '@trav I paid €4 for coffee'))).toMatch(/^logged: €4 coffee/);
    // the same message within a minute: a double-send, asked
    w.clock.set('2026-04-15T19:30:20+01:00');
    expect(textOf(await w.say(DEAN, '@trav I paid €4 for coffee'))).toBe('log that twice?');
    expect(loggedOf(w).filter((e) => e.description === 'coffee')).toHaveLength(2);
    expect(first(await w.say(DEAN, 'yes'))).toMatch(/^logged: €4 coffee/);
    expect(loggedOf(w).filter((e) => e.description === 'coffee')).toHaveLength(3);
    w.runtime.close();
  });

  it('#5: a second "@trav undo" after a fix was put back voids nothing else', async () => {
    const w = world();
    w.clock.set('2026-04-15T11:00:00+01:00');
    await w.say(DAD, '@trav I paid €12 for the museum');
    w.clock.set('2026-04-15T11:30:00+01:00');
    await w.say(DEAN, '@trav I paid €4 for coffee');
    await w.say(DEAN, '@trav actually the museum was €18');
    expect(textOf(await w.say(DEAN, '@trav undo'))).toBe(
      'put back: museum €12 on Dad · €16 of €1,500 so far',
    );
    expect(textOf(await w.say(DEAN, '@trav undo'))).toBe(
      'nothing more to undo. reply undo on a logged line to take that one off',
    );
    expect(amounts(w)).toEqual([
      ['museum', 1200],
      ['coffee', 400],
    ]);
    w.runtime.close();
  });

  it('#6: the weekday across days; "yesterday" and "mine" pick one; still two asks once more, then drops', async () => {
    const w = world();
    w.clock.set('2026-04-15T09:10:00+01:00');
    await w.say(DAD, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-16T09:10:00+01:00');
    await w.say(DEAN, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-16T12:00:00+01:00');
    const list = 'which taxi? taxi €40 on Dean, thu 9:10am · taxi €40 on Dad, wed 9:10am';
    expect(textOf(await w.say(DEAN, '@trav actually the taxi was €35'))).toBe(list);
    // "9:10" fits both: asked once more, then dropped
    expect(textOf(await w.say(DEAN, '9:10'))).toBe(list);
    expect(textOf(await w.say(DEAN, '9:10am'))).toBe(
      "still can't tell which, so i left them as they are",
    );
    expect(amounts(w)).toEqual([
      ['taxi', 4000],
      ['taxi', 4000],
    ]);
    await w.say(DEAN, '@trav actually the taxi was €35');
    expect(textOf(await w.say(DEAN, 'yesterday'))).toBe(
      "fixed: taxi (Dad's, 9:10am) €40 → €35 · €75 of €1,500 so far",
    );
    await w.say(DEAN, '@trav actually the taxi was €30');
    expect(textOf(await w.say(DEAN, 'mine'))).toBe(
      "fixed: taxi (Dean's, 9:10am) €40 → €30 · €65 of €1,500 so far",
    );
    w.runtime.close();
  });

  it('#6: "9:10" picks the one at 9:10am', async () => {
    const w = world();
    w.clock.set('2026-04-15T09:10:00+01:00');
    await w.say(DAD, '@trav I paid €40 for the taxi');
    w.clock.set('2026-04-15T18:00:00+01:00');
    await w.say(DEAN, '@trav I paid €40 for the taxi');
    await w.say(DEAN, '@trav actually the taxi was €35');
    expect(textOf(await w.say(DEAN, '9:10'))).toBe(
      "fixed: taxi (Dad's, 9:10am) €40 → €35 · €75 of €1,500 so far",
    );
    w.runtime.close();
  });

  it('#7: thousands separators read like the expense parser', () => {
    for (const [t, amount] of [
      ['@trav actually the hotel was 1,405.30', '1405.30'],
      ['@trav actually the hotel was 1.405,30', '1405.30'],
      ['@trav actually the hotel was €1,405', '1405'],
      ['@trav actually the hotel was 12,50', '12.50'],
    ] as const) {
      expect(parseCorrection(t), t).toMatchObject({ kind: 'amount', amount, subject: 'hotel' });
    }
  });

  it('r5: "@trav undo" takes the newest of two lines logged at the same instant', async () => {
    const w = world();
    w.clock.set('2026-04-15T11:00:00+01:00');
    await w.say(DEAN, '@trav I paid €4 for coffee');
    await w.say(DAD, '@trav I paid €6 for pastries');
    await w.say(DAD, '@trav undo');
    expect(amounts(w)).toEqual([['coffee', 400]]);
    w.runtime.close();
  });
});
