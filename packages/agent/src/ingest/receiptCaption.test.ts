/**
 * T-585, T-596, T-589: what a receipt photo's caption says about who's in and
 * the total, and the follow-up asks.
 *
 *  - T-585: the caption's roster ("me and crowley", "split with crowley",
 *    "just me, chase and piotr") sets who's at the table on the read-it card
 *    and on Log it, read by the chat-text parser so a receipt and a typed
 *    expense agree. A name nobody in the chat has is a question, and nothing
 *    logs until it's answered. A minor is never charged.
 *  - T-596: a caption total that isn't the receipt's is asked about, nothing
 *    logged until the poster says which.
 *  - T-589: no who-had-what on a family tab; examples use this chat's names.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Expense, Group, Member, OutboundMessage, Trip } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  ledger,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import type { Attachment } from '@trav/adapters';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { repoRoot } from '../model/paths.js';
import { harness, offlineModel, spyModel, type Harness } from '../runtime.testkit.js';
import {
  evaluateDrafts,
  parseExpenseText,
  readCaptionRoster,
  statedAmount,
  type ExpenseTextContext,
} from './expenseText.js';
import { createReceiptFlow, receiptWhichTotalText, receiptWhoIsInText } from './receipt.js';
import { GENERIC_QUESTION, genericQuestion } from './receiptClaims.js';

const T = BARCELONA.tripId;
const ORDER = BARCELONA.members.map((m) => m.memberId);

const photo = (id: string): Attachment[] => [
  { kind: 'image', mimeType: 'image/png', uri: `fixtures/receipts/${id}.png` },
];

function only(r: TurnResult): OutboundMessage {
  const ms = r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
  if (ms.length !== 1) throw new Error(`expected one message, got ${ms.length} (note ${r.note})`);
  return ms[0]!;
}

function expenses(h: Harness): Expense[] {
  return [...h.runtime.stores.group.expenses.listByTrip(T)];
}

function sharesOf(e: Expense): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of ledger.computeShares(e, { memberOrder: ORDER, participantsUniverse: ORDER }))
    if (s.amount.amountMinor !== 0) out[s.memberId] = s.amount.amountMinor;
  return out;
}

/** Who a typed expense with the same words charges (the chat-text parser, end to end). */
function typedParticipants(phrase: string, sender: string): string[] {
  const ctx: ExpenseTextContext = {
    senderMemberId: sender,
    members: BARCELONA.members.map((m) => ({ memberId: m.memberId, displayName: m.name })),
    tripCurrency: 'EUR',
    familyTab: false,
  };
  const parsed = parseExpenseText(`i paid €62 for kebabs, ${phrase}`, ctx);
  if (parsed.kind !== 'drafts') throw new Error(`typed: ${parsed.kind}`);
  const ev = evaluateDrafts(parsed.drafts, ctx);
  if (ev.kind !== 'ready') throw new Error(`typed: ${ev.kind}`);
  const e = ev.expenses[0]!;
  return ledger
    .computeShares(
      {
        expenseId: 'x',
        groupId: 'g',
        tripId: 't',
        description: 'x',
        category: 'food',
        amount: e.amount,
        paidBy: [{ memberId: e.payer, amount: e.amount }],
        split: e.split,
        source: 'chat',
        sourceRef: { kind: 'message', id: 'm' },
        occurredAt: '2026-03-15T02:05:00+01:00',
        createdAt: '2026-03-15T02:05:00+01:00',
        createdBy: e.payer,
        status: 'logged',
      },
      { memberOrder: ORDER, participantsUniverse: ORDER },
    )
    .filter((s) => s.amount.amountMinor !== 0)
    .map((s) => s.memberId);
}

describe('T-585: the caption sets who is in on a receipt photo (Barcelona kebab, €62)', () => {
  const cases: readonly [caption: string, phrase: string, card: string, who: string[]][] = [
    [
      '@trav kebab run, me and crowley',
      'me and crowley',
      '2 ways → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab, split with crowley',
      'split with crowley',
      '2 ways → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab for me and crowley only',
      'for me and crowley only',
      '2 ways → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab, just me, chase and piotr',
      'just me, chase and piotr',
      '3 ways → €20.67 each',
      ['mem_chase', 'mem_arjun', 'mem_piotr'],
    ],
    [
      '@trav kebab, everyone but henry',
      'everyone but henry',
      '5 ways (not Henry) → €12.40 each',
      ['mem_dean', 'mem_chase', 'mem_arjun', 'mem_piotr', 'mem_crowley'],
    ],
  ];
  for (const [caption, phrase, cardLine, who] of cases) {
    it(`"${caption}" ⇒ ${cardLine}; Log it charges only them, as the typed expense would`, async () => {
      const h = harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      const card = only(r);
      expect(card.text.split('\n').slice(0, 2)).toEqual([
        'read it: Kebab Rambla 24h, €62 on Arjun',
        cardLine,
      ]);
      expect(card.actions?.map((a) => a.id)).toEqual(['confirm', 'decline']);
      expect(expenses(h)).toEqual([]);
      const ok = await h.tap('h_arjun', card.id, 'confirm');
      expect(ok.note).toBe('receipt:logged');
      const [e] = expenses(h);
      const shares = sharesOf(e!);
      expect(Object.keys(shares).sort()).toEqual([...who].sort());
      expect(Object.values(shares).reduce((a, b) => a + b, 0)).toBe(6200);
      // the receipt and the typed expense agree on who's in
      expect(typedParticipants(phrase, 'mem_arjun').sort()).toEqual([...who].sort());
    });
  }

  it('the QA repro: "me and crowley" + Log it ⇒ the tab has Crowley owing €31, Henry owes nothing', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab run, me and crowley', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    const card = only(r);
    expect(card.text).toBe(
      [
        'read it: Kebab Rambla 24h, €62 on Arjun',
        '2 ways → €31 each',
        'who had what? or 👍 to split it 2 ways',
      ].join('\n'),
    );
    await h.tap('h_arjun', card.id, 'confirm');
    const [e] = expenses(h);
    expect(sharesOf(e!)).toEqual({ mem_arjun: 3100, mem_crowley: 3100 });
  });

  it('no roster in the caption keeps the table it had (everyone here); "everyone" says the same', async () => {
    for (const caption of ['@trav kebab', '@trav kebab, split with everyone']) {
      const h = harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(only(r).text.split('\n')[1]).toBe('6 ways → €10.34 each');
    }
  });

  it('a name nobody in the chat has ⇒ ask; Log it and 👍 ask again; nothing logs until answered', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab, me and bob', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    const ask = only(r);
    expect(ask.text).toBe(
      [
        'read it: Kebab Rambla 24h, €62 on Arjun',
        `who's "bob"? tell me everyone who's in, like "me and dean"`,
      ].join('\n'),
    );
    expect(ask.actions ?? []).toEqual([]);
    const thumb = await h.react('h_arjun', ask.id, '👍');
    expect(thumb.note).toBe('receipt:clarify:blocked');
    expect(only(thumb).text).toBe(ask.text);
    const yes = await h.say('h_arjun', '@trav yes');
    expect(only(yes).text.split('\n').at(-1)).toBe(
      `who's "bob"? tell me everyone who's in, like "me and dean"`,
    );
    expect(expenses(h)).toEqual([]);
    // a balance ask while it's open is answered as usual; the question stays open
    const tab = await h.say('h_arjun', "@trav what's the tab");
    expect(tab.note).not.toMatch(/^receipt:/);
    // someone else's answer doesn't settle it
    const chase = await h.say('h_chase', '@trav me and crowley');
    expect(chase.note).not.toMatch(/^receipt:/);
    expect(expenses(h)).toEqual([]);
    // the poster's answer is read like the caption: the card, then Log it
    const fixed = await h.say('h_arjun', '@trav me and crowley');
    expect(fixed.note).toBe('receipt:updated');
    const card = only(fixed);
    expect(card.text.split('\n').slice(0, 2)).toEqual([
      'read it: Kebab Rambla 24h, €62 on Arjun',
      '2 ways → €31 each',
    ]);
    const ok = await h.tap('h_arjun', card.id, 'confirm');
    expect(ok.note).toBe('receipt:logged');
    expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_arjun: 3100, mem_crowley: 3100 });
  });

  it('"me and the girls" is a group nobody can name for them: ask; "no" drops it', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab, me and the girls', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[1]).toBe(
      'who\'s in on this one? tell me everyone, like "me and dean"',
    );
    const no = await h.say('h_arjun', '@trav no');
    expect(no.note).toBe('receipt:dropped');
    expect(expenses(h)).toEqual([]);
  });

  it('a who-is-in answer that still names a stranger asks again', async () => {
    const h = harness();
    await h.say('h_arjun', '@trav kebab, me and bob', { attachments: photo('rcpt_bcn_kebab') });
    const again = await h.say('h_arjun', '@trav me, crowley and carla');
    expect(again.note).toBe('receipt:who_is_in');
    expect(only(again).text.split('\n')[1]).toBe(
      `who's "carla"? tell me everyone who's in, like "me and dean"`,
    );
    expect(expenses(h)).toEqual([]);
  });

  it('readCaptionRoster: lists, leads and strangers', () => {
    const ctx: ExpenseTextContext = {
      senderMemberId: 'mem_arjun',
      members: BARCELONA.members.map((m) => ({ memberId: m.memberId, displayName: m.name })),
      tripCurrency: null,
      familyTab: false,
    };
    const read = (t: string) => readCaptionRoster(t, ctx, 'mem_arjun');
    expect(read('kebab run, me and crowley').spec).toEqual({
      kind: 'list',
      ids: ['mem_arjun', 'mem_crowley'],
    });
    expect(read('kebab run').spec).toBeUndefined();
    expect(read('drinks with Bob')).toEqual({ unknown: 'bob' });
    expect(read('just me and sam')).toEqual({ unknown: 'sam' });
    // a thing after "for", lowercase and alone, is not a person
    expect(read('drinks for dessert')).toEqual({});
    expect(read('dinner for two')).toEqual({});
    expect(read('tapas with cash')).toEqual({});
  });
});

// ---------- a group on its own stores (Lisbon, Turks and Caicos) ----------

function fixtureFlow(
  file: 'lisbon' | 'turks-and-caicos',
  now: string,
  tripPatch: Partial<Trip> = {},
) {
  const fx = JSON.parse(
    readFileSync(join(repoRoot(), 'fixtures', 'groups', `${file}.json`), 'utf8'),
  ) as { group: Group; members: Member[]; trip: Trip };
  const trip: Trip = { ...fx.trip, ...tripPatch };
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('c');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(trip);
  const flow = createReceiptFlow({
    stores,
    model: spyModel(offlineModel(clock)).client,
    ids,
    clock,
  });
  const member = (id: string): Member => fx.members.find((m) => m.memberId === id)!;
  const base = (me: Member) => ({
    group: fx.group,
    members: fx.members,
    trip,
    me,
    at: clock.now(),
  });
  const logged = (): Expense[] => [...stores.group.expenses.listByTrip(trip.tripId)];
  let n = 0;
  const post = async (me: Member, receipt: string, words: string) =>
    flow.photo({
      ...base(me),
      lane: 'group',
      messageId: `msg_photo_${String((n += 1))}`,
      attachment: photo(receipt)[0]!,
      text: words,
    });
  const say = (me: Member, words: string, extra: { replyToMessageId?: string } = {}) =>
    flow.text({
      ...base(me),
      messageId: `msg_text_${String((n += 1))}`,
      text: words,
      addressed: true,
      mentioned: true,
      ...extra,
    });
  return { fx, trip, clock, stores, flow, member, base, logged, post, say };
}

const lisbon = () => fixtureFlow('lisbon', '2026-04-16T21:30:00+01:00');

describe('T-596: the caption says one total, the receipt another (Lisbon, Tasca Ti Ze €46.50)', () => {
  it('the QA repro: "dinner €64 at the tasca, split" ⇒ which one? no Log it; a 👍 asks again', async () => {
    const { member, post, flow, base, logged } = lisbon();
    const dean = member('mem_lis_dean');
    const r = await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
    expect(r?.note).toBe('receipt:which_total');
    const ask = r!.drafts[0] as OutboundMessage;
    expect(ask.text).toBe(
      ['read it: Tasca Ti Ze, €46.50 on Dean', receiptWhichTotalText('€64', '€46.50')].join('\n'),
    );
    expect(ask.text.split('\n')[1]).toBe(
      'you said €64, the receipt says €46.50. which one goes on the tab?',
    );
    expect(ask.actions ?? []).toEqual([]);
    const thumb = flow.answer({ ...base(dean), cardMessageId: ask.id, intent: 'confirm' });
    expect(thumb?.note).toBe('receipt:clarify:blocked');
    expect(logged()).toEqual([]);
  });

  it('"€46.50" or "the receipt" ⇒ the receipt total, itemized, then the 👍 logs it', async () => {
    for (const answer of ['@trav €46.50', '@trav 46,50', '@trav the receipt']) {
      const { member, post, say, flow, base, logged } = lisbon();
      const dean = member('mem_lis_dean');
      await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
      const r = say(dean, answer);
      expect(r?.note).toBe('receipt:updated');
      const card = r!.drafts[0] as OutboundMessage;
      expect(card.text.split('\n')[0]).toBe('read it: Tasca Ti Ze, €46.50 on Dean');
      const ok = flow.answer({ ...base(dean), cardMessageId: card.id, intent: 'confirm' });
      expect(ok?.note).toBe('receipt:logged');
      expect(logged()[0]!.amount).toEqual({ amountMinor: 4650, currency: 'EUR' });
      expect(logged()[0]!.split.method).toBe('itemized');
    }
  });

  it('"64" or "mine" ⇒ €64 split by head (the printed lines no longer add up to it)', async () => {
    for (const answer of ['@trav 64', '@trav mine']) {
      const { member, post, say, flow, base, logged } = lisbon();
      const dean = member('mem_lis_dean');
      await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
      const r = say(dean, answer);
      const card = r!.drafts[0] as OutboundMessage;
      expect(card.text.split('\n').slice(0, 2)).toEqual([
        'read it: Tasca Ti Ze, €64 on Dean',
        '2 ways → €32 each',
      ]);
      flow.answer({ ...base(dean), cardMessageId: card.id, intent: 'confirm' });
      const [e] = logged();
      expect(e!.amount).toEqual({ amountMinor: 6400, currency: 'EUR' });
      const order = ['mem_lis_dean', 'mem_lis_dad'];
      const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
      expect(shares.map((s) => s.amount.amountMinor)).toEqual([3200, 3200]);
    }
  });

  it('an answer that picks neither (a third figure, both, a bare yes) asks again; Dad cannot answer for Dean', async () => {
    const { member, post, say, logged } = lisbon();
    const dean = member('mem_lis_dean');
    await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
    for (const answer of [
      '@trav 50',
      '@trav 64 or 46.50?',
      '@trav yes',
      '@trav the receipt or mine?',
    ]) {
      const r = say(dean, answer);
      expect(r?.note).toBe('receipt:which_total');
      expect((r!.drafts[0] as OutboundMessage).text.split('\n')[1]).toBe(
        receiptWhichTotalText('€64', '€46.50'),
      );
    }
    expect(say(member('mem_lis_dad'), '@trav 64')).toBeUndefined();
    expect(logged()).toEqual([]);
  });

  it('the QA repro next line: "@trav how are we doing on budget?" goes to the rest of the loop; the question stays open', async () => {
    const { member, post, say, flow, base, logged } = lisbon();
    const dean = member('mem_lis_dean');
    const r = await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
    expect(say(dean, '@trav how are we doing on budget?')).toBeUndefined();
    const thumb = flow.answer({
      ...base(dean),
      cardMessageId: (r!.drafts[0] as OutboundMessage).id,
      intent: 'confirm',
    });
    expect(thumb?.note).toBe('receipt:clarify:blocked');
    expect(say(dean, '@trav 46.50')?.note).toBe('receipt:updated');
    expect(logged()).toEqual([]);
  });

  it('no ask when the caption agrees, has no total, or gives a per-person figure', async () => {
    for (const caption of [
      '@trav dinner €46.50 at the tasca, split',
      '@trav dinner at the tasca, split',
      '@trav dinner at the tasca, €23.25 each',
    ]) {
      const { member, post } = lisbon();
      const r = await post(member('mem_lis_dean'), 'rcpt_lis_tasca', caption);
      expect(r?.note).not.toBe('receipt:which_total');
    }
  });

  it('statedAmount: one total, never an "each" or two figures', () => {
    const ctx: ExpenseTextContext = {
      senderMemberId: 'mem_lis_dean',
      members: [
        { memberId: 'mem_lis_dean', displayName: 'Dean' },
        { memberId: 'mem_lis_dad', displayName: 'Dad' },
      ],
      tripCurrency: 'EUR',
      familyTab: false,
    };
    expect(statedAmount('dinner €64 at the tasca, split', ctx)).toEqual({
      decimal: '64',
      currency: 'EUR',
    });
    expect(statedAmount('dinner, €23.25 each', ctx)).toBeUndefined();
    expect(statedAmount('€40 dinner and €20 cab', ctx)).toBeUndefined();
    expect(statedAmount('dinner at the tasca', ctx)).toBeUndefined();
  });
});

describe('T-585: a minor is never charged, whatever the caption says (Turks and Caicos, Lily 14)', () => {
  it('not a family tab: "me and lily" from Mom ⇒ Lily\'s share is on Dad (her guardian), never on Lily', async () => {
    const { member, post, flow, base, logged, fx, trip, clock } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav conch corner lunch, me and lily');
    const card = r!.drafts[0] as OutboundMessage;
    expect(card.text).not.toMatch(/Lily/);
    expect(card.text.split('\n')[1]).toBe('2 ways → $71 each');
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const order = fx.members.map((m) => m.memberId);
    const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
    expect(shares.find((s) => s.memberId === 'mem_tci_lily')?.amount.amountMinor ?? 0).toBe(0);
    const tl = ledger.tripLedger({
      trip,
      members: fx.members,
      expenses: logged(),
      ctx: { memberOrder: order, participantsUniverse: order },
      now: clock.now(),
    });
    expect(tl.balances.map((b) => b.memberId)).not.toContain('mem_tci_lily');
    expect(tl.balances.find((b) => b.memberId === 'mem_tci_dad')?.net.amountMinor).toBe(-7100);
    expect(tl.balances.find((b) => b.memberId === 'mem_tci_mom')?.net.amountMinor).toBe(7100);
  });

  it('"lily paid, just lily" never puts Lily on the tab as payer or debtor', async () => {
    const { member, post, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const dad = member('mem_tci_dad');
    const r = await post(dad, 'rcpt_tci_conch_corner', '@trav lunch, lily paid, just lily');
    const card = r!.drafts[0] as OutboundMessage;
    expect(card.text.split('\n')[0]).toBe('read it: Conch Corner Grill, $142 on Dad, all on Dad');
    flow.answer({ ...base(dad), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    expect(e!.paidBy.map((p) => p.memberId)).toEqual(['mem_tci_dad']);
    const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
    const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
    expect(shares.filter((s) => s.amount.amountMinor !== 0).map((s) => s.memberId)).toEqual([
      'mem_tci_dad',
    ]);
  });
});

describe('T-589: no who-had-what where nothing splits; examples use names from this chat', () => {
  it('the QA repro: Dad, "conch corner lunch, everyone" on the family tab ⇒ no who-had-what ask', async () => {
    const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00');
    const r = await post(
      member('mem_tci_dad'),
      'rcpt_tci_conch_corner',
      '@trav conch corner lunch, everyone',
    );
    expect(r?.note).toBe('receipt:read');
    expect((r!.drafts[0] as OutboundMessage).text).toBe(
      [
        'read it: Conch Corner Grill, $142 on Dad',
        'on the family tab, nothing to split',
        '👍 to log it',
      ].join('\n'),
    );
  });

  it('on the family tab a roster or a stranger in the caption is never asked about either', async () => {
    for (const caption of ['@trav lunch, me and lily', '@trav lunch, me and bob']) {
      const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00');
      const r = await post(member('mem_tci_dad'), 'rcpt_tci_conch_corner', caption);
      expect(r?.note).toBe('receipt:read');
      expect((r!.drafts[0] as OutboundMessage).text.split('\n').at(-1)).toBe('👍 to log it');
    }
  });

  it('the generic who-had-what example names someone in this chat, never a name from another trip', async () => {
    const h = harness();
    const r = await h.say('h_piotr', '@trav dinner, arjun maybe kinda the burrata thing', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    expect(only(r).text.split('\n').at(-1)).toBe(
      'didn\'t catch that one. who had what? like "dean had the burrata, the fries were mine"',
    );
    expect(genericQuestion({ exampleName: 'Mom' })).toBe(
      'didn\'t catch that one. who had what? like "mom had the burrata, the fries were mine"',
    );
    expect(genericQuestion({})).toBe(GENERIC_QUESTION);
    expect(GENERIC_QUESTION).not.toMatch(/arjun/i);
    expect(receiptWhoIsInText('bob', undefined)).toBe('who\'s "bob"? tell me everyone who\'s in');
  });
});
