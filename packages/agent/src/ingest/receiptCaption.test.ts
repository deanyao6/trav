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
import {
  createReceiptFlow,
  RECEIPT_UNCOVERED_SHARE_TEXT,
  receiptWhichTotalAgainText,
  receiptWhichTotalText,
  receiptWhoIsInText,
} from './receipt.js';
import {
  GENERIC_QUESTION,
  REFUSED_CLAIM_NEUTRAL_TEXT,
  WHICH_LINE_NEUTRAL_TEXT,
  genericQuestion,
  isFigure,
} from './receiptClaims.js';
import { isDrinkLine } from './receiptLines.js';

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
      '2 ways (Arjun, Crowley) → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab, split with crowley',
      'split with crowley',
      '2 ways (Arjun, Crowley) → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab for me and crowley only',
      'for me and crowley only',
      '2 ways (Arjun, Crowley) → €31 each',
      ['mem_arjun', 'mem_crowley'],
    ],
    [
      '@trav kebab, just me, chase and piotr',
      'just me, chase and piotr',
      '3 ways (Chase, Piotr, Arjun) → €20.67 each',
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
        '2 ways (Arjun, Crowley) → €31 each',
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
      '2 ways (Arjun, Crowley) → €31 each',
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
        receiptWhichTotalAgainText('€64', '€46.50'),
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
    // no amount or item beside Lily's name; her share shows under the guardian
    expect(card.text).not.toMatch(/Lily \$|Lily:/);
    // SC r1 #1: the guardian who carries Lily's share is named before Log it. Lily's
    // name shows only in the parenthetical on Dad's amount, never beside an amount,
    // an item or the merchant (accepted by the safety review, round 2)
    expect(card.text.split('\n')[1]).toBe("Mom $71 · Dad $71 (Lily's share)");
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    expect(logged()).toHaveLength(1);
    const order = fx.members.map((m) => m.memberId);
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
    const { member, post, flow, base, logged, fx, trip, clock } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const dad = member('mem_tci_dad');
    const r = await post(dad, 'rcpt_tci_conch_corner', '@trav lunch, lily paid, just lily');
    const card = r!.drafts[0] as OutboundMessage;
    expect(card.text.split('\n').slice(0, 2)).toEqual([
      'read it: Conch Corner Grill, $142 on Dad',
      "Dad $142 (Lily's share)",
    ]);
    flow.answer({ ...base(dad), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    expect(e!.paidBy.map((p) => p.memberId)).toEqual(['mem_tci_dad']);
    // Lily's share folds onto Dad (her guardian): nobody owes anybody
    const order = fx.members.map((m) => m.memberId);
    const tl = ledger.tripLedger({
      trip,
      members: fx.members,
      expenses: logged(),
      ctx: { memberOrder: order, participantsUniverse: order },
      now: clock.now(),
    });
    expect(tl.balances.map((b) => b.memberId)).not.toContain('mem_tci_lily');
    expect(tl.balances.every((b) => b.net.amountMinor === 0)).toBe(true);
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

// ---------- round 1 review: safety (SC r1 #1-#4) and correctness (r1 #1-#7) ----------

/** Barcelona with Crowley 14 and Dean his guardian. */
function bcnWithMinor(): Harness {
  const h = harness();
  const m = h.runtime.stores.group.members.get('mem_crowley')!;
  h.runtime.stores.group.members.upsert({
    ...m,
    birthDate: '2012-01-01',
    ageBand: 'under18',
    guardianMemberId: 'mem_dean',
  });
  return h;
}

/** Net per member on the trip tab, minors folded onto their guardian. */
function tab(h: Harness): Record<string, number> {
  const members = [...h.runtime.stores.group.members.listByGroup(BARCELONA.groupId)];
  const trip = h.runtime.stores.group.trips.get(T)!;
  const tl = ledger.tripLedger({
    trip,
    members,
    expenses: expenses(h),
    ctx: { memberOrder: ORDER, participantsUniverse: ORDER },
    now: h.clock.now(),
  });
  const out: Record<string, number> = {};
  for (const b of tl.balances) if (b.net.amountMinor !== 0) out[b.memberId] = b.net.amountMinor;
  return out;
}

const MINOR_BESIDE_MONEY = /Crowley €|Crowley:|on Crowley|Crowley \d|ways \(.*Crowley/;

describe('SC r1 #1: a minor at the table ⇒ the card names the guardian carrying the share', () => {
  it('Barcelona, Crowley 14: Dean "kebab, me and crowley" ⇒ "Dean €62 (with Crowley\'s share)", never "2 ways"', async () => {
    const h = bcnWithMinor();
    const card = only(
      await h.say('h_dean', '@trav kebab, me and crowley', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    expect(card.text.split('\n').slice(0, 2)).toEqual([
      'read it: Kebab Rambla 24h, €62 on Dean',
      "Dean €62 (with Crowley's share)",
    ]);
    expect(card.text).not.toMatch(/ways/);
    await h.tap('h_dean', card.id, 'confirm');
    expect(tab(h)).toEqual({});
  });

  it('Barcelona, Crowley 14: Arjun "kebab, me and crowley" ⇒ Dean named as paying Crowley\'s €31 before Log it', async () => {
    const h = bcnWithMinor();
    const card = only(
      await h.say('h_arjun', '@trav kebab, me and crowley', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    expect(card.text.split('\n')[1]).toBe("Dean €31 (Crowley's share) · Arjun €31");
    expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
    await h.tap('h_arjun', card.id, 'confirm');
    expect(tab(h)).toEqual({ mem_dean: -3100, mem_arjun: 3100 });
  });

  it('Barcelona, Crowley 14: "everyone but arjun" ⇒ folded shares, no count that includes Crowley', async () => {
    const h = bcnWithMinor();
    const card = only(
      await h.say('h_dean', '@trav kebab, everyone but arjun', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    expect(card.text.split('\n')[1]).toBe(
      "Dean €24.80 (with Crowley's share) · Henry €12.40 · Chase €12.40 · Piotr €12.40",
    );
    expect(card.text).not.toMatch(/ways/);
  });

  it('Turks and Caicos (not a family tab): "me, dad and lily" and "everyone but dad" fold Lily onto Dad', async () => {
    for (const [caption, line] of [
      ['@trav lunch, me, dad and lily', "Mom $47.34 · Dad $94.66 (with Lily's share)"],
      ['@trav lunch, everyone but dad', "Mom $47.34 · Dad $47.33 (Lily's share) · Dean $47.33"],
    ] as const) {
      const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
        familyTab: false,
      });
      const r = await post(member('mem_tci_mom'), 'rcpt_tci_conch_corner', caption);
      const text = (r!.drafts[0] as OutboundMessage).text;
      expect(text.split('\n')[1]).toBe(line);
      expect(text).not.toMatch(/ways|Lily \$|on Lily/);
    }
  });
});

describe('SC r1 #2: no item or amount is ever put on a minor, from the caption or a card reply', () => {
  it('Barcelona, Crowley 14: "me and crowley, crowley had the durum" ⇒ the durum goes on Dean, never on Crowley', async () => {
    const h = bcnWithMinor();
    const card = only(
      await h.say('h_arjun', '@trav dinner, me and crowley, crowley had the durum', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
    expect(card.text.split('\n')[1]).toBe("Dean €55.50 (with Crowley's share) · Arjun €6.50");
    await h.tap('h_arjun', card.id, 'confirm');
    const [e] = expenses(h);
    const claimed =
      e!.split.method === 'itemized' ? e!.split.lineItems.flatMap((l) => l.claimedBy) : [];
    expect(claimed).not.toContain('mem_crowley');
    expect(tab(h).mem_crowley).toBeUndefined();
  });

  it('Barcelona, Crowley 14: the vermut caption and a "crowley had the caña" card reply never name Crowley beside money', async () => {
    const h = bcnWithMinor();
    const r1 = await h.say('h_dean', '@trav dinner, me and crowley, crowley had the vermut', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    const card = only(r1);
    expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
    const r2 = await h.say('h_dean', 'crowley had the caña', { replyToMessageId: card.id });
    expect(only(r2).text).not.toMatch(/crowley/i);
    const r3 = await h.say('h_dean', 'crowley had the refresc', { replyToMessageId: card.id });
    const updated = only(r3);
    expect(updated.text).not.toMatch(MINOR_BESIDE_MONEY);
    await h.tap('h_dean', updated.id, 'confirm');
    const [e] = expenses(h);
    const claimed =
      e!.split.method === 'itemized' ? e!.split.lineItems.flatMap((l) => l.claimedBy) : [];
    expect(claimed).not.toContain('mem_crowley');
    expect(tab(h)).toEqual({});
  });

  it('Turks and Caicos (not a family tab): "me and lily, lily had the kids burger" ⇒ no Lily beside money, nothing on Lily', async () => {
    const { member, post, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(
      mom,
      'rcpt_tci_conch_corner',
      '@trav lunch, me and lily, lily had the kids burger',
    );
    const card = r!.drafts[0] as OutboundMessage;
    expect(card.text).not.toMatch(/Lily \$|on Lily|Lily:/);
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const claimed =
      e!.split.method === 'itemized' ? e!.split.lineItems.flatMap((l) => l.claimedBy) : [];
    expect(claimed).not.toContain('mem_tci_lily');
  });
});

describe('SC r1 #3: a blocked receipt always says something; with a minor here the word is never echoed', () => {
  it('Barcelona, Crowley 14: Dean "dinner, me and tequila" ⇒ a neutral who\'s-in line goes out', async () => {
    const h = bcnWithMinor();
    const r = await h.say('h_dean', '@trav dinner, me and tequila', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    expect(only(r).text).toBe(
      ['read it: €62 on Dean', receiptWhoIsInText(undefined, 'henry')].join('\n'),
    );
    expect(only(r).text).not.toMatch(/tequila/);
    expect(expenses(h)).toEqual([]);
  });

  it('Turks and Caicos (Lily 14): Mom "lunch, me and tequila" ⇒ the neutral line, never the word', async () => {
    const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
      familyTab: false,
    });
    const r = await post(
      member('mem_tci_mom'),
      'rcpt_tci_conch_corner',
      '@trav lunch, me and tequila',
    );
    expect(r?.note).toBe('receipt:who_is_in');
    const text = (r!.drafts[0] as OutboundMessage).text;
    expect(text.split('\n')[1]).toMatch(
      /^who's in on this one\? tell me everyone, like "me and \w+"$/,
    );
    expect(text).not.toMatch(/tequila/);
  });
});

describe('SC r1 #4 / r1 #1: only the person who confirms changes who is at the table', () => {
  it('Barcelona: Chase replying "me and crowley" or "just me and piotr" on Arjun\'s card changes nothing and gets told', async () => {
    const h = harness();
    const card = only(
      await h.say('h_arjun', '@trav kebab, me and crowley', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    for (const words of ['me and crowley', 'just me and piotr', '@trav actually everyone']) {
      const r = await h.say('h_chase', words, { replyToMessageId: card.id });
      expect(only(r).text).toBe("only Arjun can change who's in on this one");
    }
    // an item claim by another adult still lands, as on main
    const claim = await h.say('h_chase', 'i had the patates', { replyToMessageId: card.id });
    expect(claim.note).toBe('receipt:updated');
    const latest = only(claim);
    await h.tap('h_arjun', latest.id, 'confirm');
    expect(Object.keys(sharesOf(expenses(h)[0]!)).sort()).toEqual(
      ['mem_arjun', 'mem_chase', 'mem_crowley'].sort(),
    );
  });

  it('Barcelona: Arjun "@trav actually everyone" after "me and crowley" widens the table to all 6', async () => {
    const h = harness();
    await h.say('h_arjun', '@trav kebab, me and crowley', { attachments: photo('rcpt_bcn_kebab') });
    const r = await h.say('h_arjun', '@trav actually everyone');
    expect(only(r).text.split('\n')[1]).toBe('6 ways → €10.34 each');
  });

  it('Turks and Caicos (not a family tab): Lily "just me and dean" and Dean "just me and pat" on Mom\'s card change nothing', async () => {
    const { member, post, say, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav lunch, me and dean');
    const card = r!.drafts[0] as OutboundMessage;
    // SC r2 #1: a minor's words on the card change nothing and go to the rest of the loop
    expect(say(member('mem_tci_lily'), 'just me and dean', { replyToMessageId: card.id })).toBe(
      undefined,
    );
    const reply = say(member('mem_tci_dean'), 'just me and pat', { replyToMessageId: card.id });
    expect((reply!.drafts[0] as OutboundMessage).text).toBe(
      "only Mom can change who's in on this one",
    );
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
    const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
    expect(shares.filter((s) => s.amount.amountMinor !== 0).map((s) => s.memberId)).toEqual([
      'mem_tci_mom',
      'mem_tci_dean',
    ]);
  });
});

describe('r1 #2-#5: the roster in the caption, read the way a person means it', () => {
  it('"henry\'s sick" in the list leaves Henry out', async () => {
    const h = harness();
    const r = await h.say('h_arjun', "@trav kebab, me and crowley and henry's sick", {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[1]).toBe('2 ways (Arjun, Crowley) → €31 each');
  });

  it('a friend, a sister, a gf or "+ 2 friends" nobody can name ⇒ ask; nothing splits without them', async () => {
    for (const [caption, word] of [
      ["@trav kebab, me and chase's friend", "chase's friend"],
      ["@trav kebab, me and crowley's sister", "crowley's sister"],
      ['@trav kebab, me and crowley + 2 friends', '2 friends'],
      ['@trav kebab, me, crowley and his gf', 'his gf'],
    ]) {
      const h = harness();
      const r = await h.say('h_arjun', caption!, { attachments: photo('rcpt_bcn_kebab') });
      expect(r.note).toBe('receipt:who_is_in');
      expect(only(r).text.split('\n')[1]).toBe(receiptWhoIsInText(word, 'dean'));
      expect(only(r).actions ?? []).toEqual([]);
    }
  });

  it('"us three" asks like "the 3 of us"', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab, us three', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    expect(only(r).text.split('\n')[1]).toBe(receiptWhoIsInText(undefined, 'dean'));
  });

  it('a who\'s-in question raised after the card (no caption, then "@trav me and bob") blocks Log it', async () => {
    const h = harness();
    const first = only(
      await h.say('h_arjun', '@trav kebab', { attachments: photo('rcpt_bcn_kebab') }),
    );
    const r = await h.say('h_arjun', '@trav me and bob');
    expect(r.note).toBe('receipt:who_is_in');
    expect(only(r).actions ?? []).toEqual([]);
    const tap = await h.tap('h_arjun', first.id, 'confirm');
    expect(tap.note).not.toBe('receipt:logged');
    expect(expenses(h)).toEqual([]);
    const answer = await h.say('h_arjun', '@trav me and crowley');
    expect(only(answer).text.split('\n')[1]).toBe('2 ways (Arjun, Crowley) → €31 each');
  });

  it('"me and crowley, piotr had the fries" keeps the table of two while it asks about the fries', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab, me and crowley, piotr had the fries', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[1]).toBe('2 ways (Arjun, Crowley) → €31 each');
    await h.tap('h_arjun', only(r).id, 'confirm');
    expect(Object.keys(sharesOf(expenses(h)[0]!)).sort()).toEqual(['mem_arjun', 'mem_crowley']);
  });

  it('"everyone", "the 6 of us" and "all of us" answer the who\'s-in question', async () => {
    for (const answer of ['@trav everyone', '@trav the 6 of us', '@trav all of us']) {
      const h = harness();
      await h.say('h_arjun', '@trav kebab, me and bob', { attachments: photo('rcpt_bcn_kebab') });
      const r = await h.say('h_arjun', answer);
      expect(r.note).toBe('receipt:updated');
      expect(only(r).text.split('\n')[1]).toBe('6 ways → €10.34 each');
    }
  });
});

describe('r1 #6, #7: what counts as a total, and as picking one', () => {
  const ctx: ExpenseTextContext = {
    senderMemberId: 'mem_lis_dean',
    members: [
      { memberId: 'mem_lis_dean', displayName: 'Dean' },
      { memberId: 'mem_lis_dad', displayName: 'Dad' },
    ],
    tripCurrency: 'EUR',
    familyTab: false,
  };
  it('an item price, a tip, a part "of it", a "2 for 1" is never a competing total', () => {
    for (const words of [
      'the €12 burrata was mine',
      'dinner, tip was €5',
      'dinner, €12 of it was wine',
      'dinner, 2 for 1',
    ])
      expect(statedAmount(words, ctx)).toBeUndefined();
  });

  it('Lisbon: "dinner, tip was €5" on the €46.50 receipt is no which-total question', async () => {
    const { member, post } = lisbon();
    const r = await post(member('mem_lis_dean'), 'rcpt_lis_tasca', '@trav dinner, tip was €5');
    expect(r?.note).not.toBe('receipt:which_total');
  });

  it('a claim or a "but" is not a pick; "mine" alone and "the receipt" are', async () => {
    for (const words of ['@trav the fries were mine', '@trav i said 64 but the receipt is right']) {
      const { member, post, say, logged } = lisbon();
      const dean = member('mem_lis_dean');
      await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
      const r = say(dean, words);
      expect(r?.note).toBe('receipt:which_total');
      expect(logged()).toEqual([]);
    }
    for (const [words, line] of [
      ['@trav mine', 'read it: Tasca Ti Ze, €64 on Dean'],
      ['@trav the receipt', 'read it: Tasca Ti Ze, €46.50 on Dean'],
    ] as const) {
      const { member, post, say } = lisbon();
      const dean = member('mem_lis_dean');
      await post(dean, 'rcpt_lis_tasca', '@trav dinner €64 at the tasca, split');
      const r = say(dean, words);
      expect(r?.note).toBe('receipt:updated');
      expect((r!.drafts[0] as OutboundMessage).text.split('\n')[0]).toBe(line);
    }
  });
});

// ---------- round 2 review: safety (SC r2 #1, #2) and correctness (r2 A, B) ----------

/** Barcelona with Crowley 14; `guardian` false leaves him with none on file. */
function bcnMinor(guardian: boolean): Harness {
  const h = harness();
  const m = h.runtime.stores.group.members.get('mem_crowley')!;
  const { guardianMemberId: _drop, ...rest } = m;
  h.runtime.stores.group.members.upsert({
    ...rest,
    birthDate: '2012-01-01',
    ageBand: 'under18',
    ...(guardian ? { guardianMemberId: 'mem_dean' } : {}),
  });
  return h;
}

function claimedBy(e: Expense): string[] {
  return e.split.method === 'itemized' ? e.split.lineItems.flatMap((l) => l.claimedBy) : [];
}

/**
 * Round 5 ruling: a caption whose who's-in was thrown away blocks the card the
 * way T-685 does: the neutral who's-in question, no Log it, a 👍 logs nothing.
 */
async function expectWhoIsInBlock(h: Harness, r: TurnResult, by = 'h_arjun'): Promise<void> {
  expect(r.note).toBe('receipt:who_is_in');
  const card = only(r);
  const last = card.text.split('\n').at(-1)!;
  expect(last).toMatch(/^who's in on this one\? tell me everyone/);
  expect(last).not.toBe(WHICH_LINE_NEUTRAL_TEXT);
  expect(last).not.toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
  expect(card.text).not.toMatch(/who's "/);
  expect(card.text).not.toMatch(/crowley|Crowley|lily|Lily/);
  expect(card.actions ?? []).toEqual([]);
  const tap = await h.react(by, card.id, '👍');
  expect(tap.note ?? '').not.toBe('receipt:logged');
  expect(expenses(h)).toEqual([]);
}

describe("SC r2 #1: a minor's own words never change who pays", () => {
  it('Barcelona: Crowley\'s "i had the vermut" and "crowley had the caña" on Arjun\'s card change nothing', async () => {
    const h = bcnMinor(true);
    const card = only(
      await h.say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    for (const words of ['i had the vermut', 'crowley had the caña']) {
      const r = await h.say('h_crowley', words, { replyToMessageId: card.id });
      expect(r.note ?? '').not.toMatch(/^receipt:/);
    }
    const before = card.text;
    await h.tap('h_arjun', card.id, 'confirm');
    const [e] = expenses(h);
    expect(claimedBy(e!)).toEqual([]);
    expect(before.split('\n')[1]).toMatch(/^Dean €61\.33 \(with Crowley's share\)/);
  });

  it('Barcelona: Crowley posting "dinner, i had the vermut, split with arjun" sets nothing; a confirmer says who\'s in', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_crowley', '@trav dinner, i had the vermut, split with arjun', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    const ask = only(r);
    expect(ask.text.split('\n')[1]).toMatch(/^who's in on this one\? tell me everyone/);
    expect(ask.text).not.toMatch(/vermut|arjun|Arjun|Crowley/);
    expect(ask.actions ?? []).toEqual([]);
    await h.react('h_dean', ask.id, '👍');
    expect(expenses(h)).toEqual([]);
  });
});

describe('SC r2 #2: a minor with no guardian on file is never counted or charged', () => {
  it('Barcelona, Crowley 14 with no guardian: "@trav kebab" asks who\'s in, no head count, 👍 logs nothing', async () => {
    const h = bcnMinor(false);
    const r = await h.say('h_arjun', '@trav kebab', { attachments: photo('rcpt_bcn_kebab') });
    expect(r.note).toBe('receipt:who_is_in');
    const ask = only(r);
    expect(ask.text).not.toMatch(/ways|Crowley/);
    expect(ask.actions ?? []).toEqual([]);
    const tap = await h.react('h_arjun', ask.id, '👍');
    expect(tap.note ?? '').not.toBe('receipt:logged');
    expect(expenses(h)).toEqual([]);
    // a table without him answers it, and nothing lands on him
    const ok = await h.say('h_arjun', '@trav me and dean');
    expect(only(ok).text.split('\n')[1]).toBe('2 ways (Dean, Arjun) → €31 each');
    await h.tap('h_arjun', only(ok).id, 'confirm');
    expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_dean: 3100, mem_arjun: 3100 });
  });
});

describe("review r2 B: a minor poster's caption asks a confirmer instead of the default split", () => {
  const tci = () =>
    fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', { familyTab: false });

  it('Lily "lunch, me and dean" ⇒ the neutral who\'s-in question, no Log it; Dad answers', async () => {
    for (const [answer, who] of [
      ['@trav me and dean', ['mem_tci_dad', 'mem_tci_dean']],
      ['@trav everyone', ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily']],
    ] as const) {
      const { member, post, say, flow, base, logged } = tci();
      const r = await post(
        member('mem_tci_lily'),
        'rcpt_tci_conch_corner',
        '@trav lunch, me and dean',
      );
      expect(r?.note).toBe('receipt:who_is_in');
      const ask = r!.drafts[0] as OutboundMessage;
      expect(ask.text).toBe(
        ['read it: $142 on Dad', receiptWhoIsInText(undefined, 'mom')].join('\n'),
      );
      expect(ask.actions ?? []).toEqual([]);
      // Mom isn't the confirmer, Lily's words change nothing
      expect(say(member('mem_tci_lily'), '@trav me and dean')).toBeUndefined();
      flow.answer({ ...base(member('mem_tci_dad')), cardMessageId: ask.id, intent: 'confirm' });
      expect(logged()).toEqual([]);
      const ok = say(member('mem_tci_dad'), answer);
      expect(ok?.note).toBe('receipt:updated');
      const card = ok!.drafts[0] as OutboundMessage;
      flow.answer({ ...base(member('mem_tci_dad')), cardMessageId: card.id, intent: 'confirm' });
      const [e] = logged();
      const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
      const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
      expect(shares.filter((s) => s.amount.amountMinor !== 0).map((s) => s.memberId)).toEqual([
        ...who,
      ]);
    }
  });

  it('Lily "@trav lunch" (no who\'s in, no claims) keeps the default table on Dad', async () => {
    const { member, post } = tci();
    const r = await post(member('mem_tci_lily'), 'rcpt_tci_conch_corner', '@trav lunch');
    expect(r?.note).not.toBe('receipt:who_is_in');
    expect((r!.drafts[0] as OutboundMessage).actions?.map((a) => a.id)).toEqual([
      'confirm',
      'decline',
    ]);
  });
});

describe('review r2 A: a caption total that includes the tip is still a total', () => {
  it('Lisbon: "€52 with tip", "€50 incl tip", "€52 including tip" ask which total; "€5 tip" does not', async () => {
    for (const [words, said] of [
      ['@trav dinner €52 with tip', '€52'],
      ['@trav dinner €50 incl tip', '€50'],
      ['@trav dinner €52 including tip', '€52'],
    ] as const) {
      const { member, post, logged } = lisbon();
      const r = await post(member('mem_lis_dean'), 'rcpt_lis_tasca', words);
      expect(r?.note).toBe('receipt:which_total');
      expect((r!.drafts[0] as OutboundMessage).text.split('\n')[1]).toBe(
        receiptWhichTotalText(said, '€46.50'),
      );
      expect(logged()).toEqual([]);
    }
    const { member, post } = lisbon();
    const r = await post(member('mem_lis_dean'), 'rcpt_lis_tasca', '@trav dinner, €5 tip');
    expect(r?.note).not.toBe('receipt:which_total');
  });
});

// ---------- lane-receipts-2: T-629, T-685, T-691, T-692, T-660, T-690, T-701, T-702 ----------

/** Every share on a logged expense adds up to its total, exactly (integer minor units). */
function sumsToTotal(e: Expense, order: readonly string[]): boolean {
  const shares = ledger.computeShares(e, { memberOrder: order, participantsUniverse: order });
  return shares.reduce((a, s) => a + s.amount.amountMinor, 0) === e.amount.amountMinor;
}

/** Lines of a logged itemized expense that name a drink, with who they're on. */
function drinkClaims(e: Expense): string[][] {
  return e.split.method === 'itemized'
    ? e.split.lineItems.filter((l) => isDrinkLine(l.label)).map((l) => [...l.claimedBy])
    : [];
}

const DRINK_WORD = /vermut|priorat|caña|cana|wine|beer|drink|pint|cervesa/i;

describe('T-629: an adult saying a minor had a drink changes nothing and gets the neutral refused-claim line (T-727)', () => {
  it('Barcelona, Crowley 14: Arjun "dinner, me and crowley, crowley had the vermut" ⇒ the table of two, the vermut stays shared, no drink word', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav dinner, me and crowley, crowley had the vermut', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    const card = only(r);
    expect(r.note).toBe('receipt:clarify');
    expect(card.text.split('\n')).toEqual([
      'read it: Taverna del Gat Blau, €184 on Arjun',
      "Dean €92 (Crowley's share) · Arjun €92",
      REFUSED_CLAIM_NEUTRAL_TEXT,
    ]);
    expect(card.text).not.toMatch(DRINK_WORD);
    expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
    // before: "Dean €126.33 (with Crowley's share) · Arjun €57.67" (the vermut put on Crowley)
    await h.tap('h_arjun', card.id, 'confirm');
    const [e] = expenses(h);
    expect(claimedBy(e!)).toEqual([]);
    expect(sumsToTotal(e!, ORDER)).toBe(true);
    expect(tab(h)).toEqual({ mem_dean: -9200, mem_arjun: 9200 });
  });

  it('Barcelona, Crowley 14: Dean "dinner, crowley had the priorat" ⇒ the same split as "dinner"', async () => {
    const plain = bcnMinor(true);
    const base = only(
      await plain.say('h_dean', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    const h = bcnMinor(true);
    const r = await h.say('h_dean', '@trav dinner, crowley had the priorat', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    const card = only(r);
    expect(card.text.split('\n')[1]).toBe(base.text.split('\n')[1]);
    expect(card.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
    expect(card.text).not.toMatch(DRINK_WORD);
  });

  it('Barcelona, Crowley 14: Henry\'s "crowley had the priorat" on Dean\'s card, "the vermut was for everyone", "crowley only had the vermut" change nothing', async () => {
    for (const [from, words] of [
      ['h_henry', 'crowley had the priorat'],
      ['h_dean', 'crowley had the priorat'],
      ['h_dean', 'crowley had the croquetes, he had the vermut'],
      ['h_dean', 'the vermut was for everyone'],
      ['h_dean', 'crowley only had the vermut'],
      ['h_dean', 'me and crowley split the cava'],
      ['h_dean', 'crowley and i split the vermut'],
    ] as const) {
      const h = bcnMinor(true);
      const card = only(
        await h.say('h_dean', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
      );
      const r = await h.say(from, words, { replyToMessageId: card.id });
      const reply = only(r);
      expect(reply.text).not.toMatch(DRINK_WORD);
      expect(reply.text).not.toMatch(MINOR_BESIDE_MONEY);
      if (words === 'crowley had the croquetes, he had the vermut') {
        // the croquetes go on Dean (his guardian); the vermut changes nothing
        expect(r.note).toBe('receipt:updated');
        expect(reply.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      } else if (words !== 'me and crowley split the cava') {
        expect(reply.text).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
        expect(reply.text).not.toMatch(/crowley/i);
        expect(r.note).toBe('receipt:clarify');
      }
    }
  });

  it('Barcelona, Crowley 14: a drink line among other ops: the other ops apply, the drink does not', async () => {
    const h = bcnMinor(true);
    const card = only(
      await h.say('h_dean', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    const r = await h.say('h_dean', 'chase had the escalivada, crowley had the vermut', {
      replyToMessageId: card.id,
    });
    const next = only(r);
    expect(r.note).toBe('receipt:updated');
    expect(next.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
    expect(next.text).not.toMatch(DRINK_WORD);
    await h.tap('h_dean', next.id, 'confirm');
    const [e] = expenses(h);
    expect(drinkClaims(e!).flat()).toEqual([]);
    expect(claimedBy(e!)).toEqual(['mem_chase']);
    expect(sumsToTotal(e!, ORDER)).toBe(true);
  });

  it('Barcelona, Crowley 14: a non-drink item ("crowley had the croquetes") still goes to Dean, as before', async () => {
    const h = bcnMinor(true);
    const card = only(
      await h.say('h_arjun', '@trav dinner, crowley had the croquetes', {
        attachments: photo('rcpt_bcn_gatblau'),
      }),
    );
    expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
    await h.tap('h_arjun', card.id, 'confirm');
    const [e] = expenses(h);
    expect(claimedBy(e!)).toContain('mem_dean');
    expect(claimedBy(e!)).not.toContain('mem_crowley');
  });

  it('Barcelona with Crowley\'s age unconfirmed: "crowley had the vermut" changes nothing; Dean (a confirmed adult) can still take it', async () => {
    const h = harness();
    const m = h.runtime.stores.group.members.get('mem_crowley')!;
    const { birthDate: _b, ...rest } = m;
    h.runtime.stores.group.members.upsert({ ...rest, ageBand: 'unknown' });
    const g = h.runtime.stores.group.groups.get(BARCELONA.groupId)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, allAdultsConfirmed: false },
    });
    const card = only(
      await h.say('h_arjun', '@trav dinner, crowley had the vermut', {
        attachments: photo('rcpt_bcn_gatblau'),
      }),
    );
    expect(card.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
    const mine = await h.say('h_dean', 'i had the vermut', { replyToMessageId: card.id });
    expect(mine.note).toBe('receipt:updated');
    await h.tap('h_arjun', only(mine).id, 'confirm');
    expect(drinkClaims(expenses(h)[0]!)).toContainEqual(['mem_dean']);
  });

  it('all-adult Barcelona: "crowley had the vermut" lands on Crowley, as before', async () => {
    const h = harness();
    const card = only(
      await h.say('h_arjun', '@trav dinner, crowley had the vermut', {
        attachments: photo('rcpt_bcn_gatblau'),
      }),
    );
    expect(card.text).toMatch(/vermut on Crowley/);
    await h.tap('h_arjun', card.id, 'confirm');
    expect(drinkClaims(expenses(h)[0]!)).toContainEqual(['mem_crowley']);
  });

  it('Turks and Caicos (Lily 14, Dad her guardian, family tab off): "lily had the caña" changes nothing; "lily had the lemonade" goes on Dad', async () => {
    const tciEur = () =>
      fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
        familyTab: false,
        currency: 'EUR',
      });
    {
      const { member, post, flow, base, logged } = tciEur();
      const mom = member('mem_tci_mom');
      const r = await post(mom, 'rcpt_bcn_gatblau', '@trav dinner, me and lily, lily had the caña');
      const card = r!.drafts[0] as OutboundMessage;
      expect(card.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      expect(card.text).not.toMatch(DRINK_WORD);
      expect(card.text).not.toMatch(/Lily €|on Lily|Lily:/);
      flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
      const [e] = logged();
      expect(claimedBy(e!)).toEqual([]);
      expect(sumsToTotal(e!, ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'])).toBe(
        true,
      );
    }
    {
      const { member, post, flow, base, logged } = fixtureFlow(
        'turks-and-caicos',
        '2026-06-21T19:45:00-04:00',
        { familyTab: false },
      );
      const mom = member('mem_tci_mom');
      const r = await post(mom, 'rcpt_tci_conch_corner', '@trav lunch, lily had the lemonade');
      const card = r!.drafts[0] as OutboundMessage;
      expect(card.text).not.toMatch(/Lily \$|on Lily|Lily:/);
      flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
      const [e] = logged();
      expect(claimedBy(e!)).toContain('mem_tci_dad');
      expect(claimedBy(e!)).not.toContain('mem_tci_lily');
    }
  });
});

describe("T-685: a minor's caption with a total and a roster: after the total, a confirmer says who's in", () => {
  it('Barcelona: Crowley "dinner €200, me and arjun" ⇒ which total; Dean "200" ⇒ the neutral who\'s-in question, no Log it', async () => {
    for (const pick of ['@trav 200', '@trav 62']) {
      const h = bcnMinor(true);
      const r = await h.say('h_crowley', '@trav dinner €200, me and arjun', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(r.note).toBe('receipt:which_total');
      const picked = await h.say('h_dean', pick);
      expect(picked.note).toBe('receipt:who_is_in');
      const ask = only(picked);
      // before: "Dean €66.67 (with Crowley's share) · Henry €33.34 · …" and a Log it
      expect(ask.text.split('\n')[1]).toBe(receiptWhoIsInText(undefined, 'henry'));
      expect(ask.text).not.toMatch(/arjun|Arjun|Crowley/);
      expect(ask.actions ?? []).toEqual([]);
      await h.react('h_dean', ask.id, '👍');
      expect(expenses(h)).toEqual([]);
      const ok = await h.say('h_dean', '@trav me and henry');
      expect(ok.note).toBe('receipt:updated');
      await h.tap('h_dean', only(ok).id, 'confirm');
      const [e] = expenses(h);
      expect(Object.keys(sharesOf(e!)).sort()).toEqual(['mem_dean', 'mem_henry']);
      expect(sumsToTotal(e!, ORDER)).toBe(true);
    }
  });

  it('Turks and Caicos (family tab off): Lily "lunch $200, me and dean" ⇒ which total; Dad picks ⇒ who\'s in', async () => {
    const { member, post, say, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const r = await post(
      member('mem_tci_lily'),
      'rcpt_tci_conch_corner',
      '@trav lunch $200, me and dean',
    );
    expect(r?.note).toBe('receipt:which_total');
    const picked = say(member('mem_tci_dad'), '@trav 142');
    expect(picked?.note).toBe('receipt:who_is_in');
    expect((picked!.drafts[0] as OutboundMessage).actions ?? []).toEqual([]);
    expect(logged()).toEqual([]);
  });

  it("an adult's caption with a total and a roster keeps its roster after the pick (unchanged)", async () => {
    const h = harness();
    await h.say('h_arjun', '@trav dinner €200, me and crowley', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    const picked = await h.say('h_arjun', '@trav 62');
    expect(picked.note).toBe('receipt:updated');
    expect(only(picked).text.split('\n')[1]).toBe('2 ways (Arjun, Crowley) → €31 each');
  });
});

describe("T-691, T-692: a minor with no guardian: the reason goes with the who's-in question, never silence", () => {
  const UNCOVERED = (example: string) =>
    `${RECEIPT_UNCOVERED_SHARE_TEXT} ${receiptWhoIsInText(undefined, example)}`;

  it('T-691 Barcelona, Crowley 14, no guardian: "@trav kebab", then "everyone" ⇒ the reason each time, never his name', async () => {
    const h = bcnMinor(false);
    const r = await h.say('h_arjun', '@trav kebab', { attachments: photo('rcpt_bcn_kebab') });
    expect(only(r).text).toBe(['read it: €62 on Arjun', UNCOVERED('dean')].join('\n'));
    for (const answer of ['@trav everyone', '@trav me, dean and crowley']) {
      const again = await h.say('h_arjun', answer);
      expect(again.note).toBe('receipt:who_is_in');
      // before: the same who's-in question, with no reason
      expect(only(again).text.split('\n')[1]).toBe(UNCOVERED('dean'));
      expect(only(again).text).not.toMatch(/crowley|ways/i);
      expect(only(again).actions ?? []).toEqual([]);
    }
    expect(expenses(h)).toEqual([]);
    const ok = await h.say('h_arjun', '@trav me and dean');
    await h.tap('h_arjun', only(ok).id, 'confirm');
    expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_dean: 3100, mem_arjun: 3100 });
  });

  it('T-692 Barcelona, no guardian: Arjun "dinner, me and dean, crowley had the durum" blocks on who\'s in, then logs 2 ways', async () => {
    const h = bcnMinor(false);
    const r = await h.say('h_arjun', '@trav dinner, me and dean, crowley had the durum', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    // before: "2 ways (Dean, Arjun) → €31 each" and a Log it, the durum claim dropped silently
    expect(r.note).toBe('receipt:who_is_in');
    expect(only(r).text).toBe(['read it: €62 on Arjun', UNCOVERED('dean')].join('\n'));
    expect(only(r).actions ?? []).toEqual([]);
    await h.react('h_arjun', only(r).id, '👍');
    expect(expenses(h)).toEqual([]);
    const ok = await h.say('h_arjun', '@trav me and dean');
    expect(ok.note).toBe('receipt:updated');
    await h.tap('h_arjun', only(ok).id, 'confirm');
    const [e] = expenses(h);
    expect(sharesOf(e!)).toEqual({ mem_dean: 3100, mem_arjun: 3100 });
    expect(sumsToTotal(e!, ORDER)).toBe(true);
  });

  it('T-692 Barcelona, no guardian: a card reply claiming for Crowley blocks (confirmer) or is told (anyone else)', async () => {
    {
      const h = bcnMinor(false);
      const card = only(
        await h.say('h_arjun', '@trav kebab, me and dean', {
          attachments: photo('rcpt_bcn_kebab'),
        }),
      );
      const r = await h.say('h_arjun', 'crowley had the durum', { replyToMessageId: card.id });
      expect(r.note).toBe('receipt:who_is_in');
      expect(only(r).text.split('\n')[1]).toBe(UNCOVERED('dean'));
    }
    {
      const h = bcnMinor(false);
      const card = only(
        await h.say('h_arjun', '@trav kebab, me and dean', {
          attachments: photo('rcpt_bcn_kebab'),
        }),
      );
      const r = await h.say('h_henry', 'crowley had the durum', { replyToMessageId: card.id });
      expect(only(r).text).toBe(
        `${RECEIPT_UNCOVERED_SHARE_TEXT} only Arjun can change who's in on this one`,
      );
      await h.tap('h_arjun', card.id, 'confirm');
      expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_dean: 3100, mem_arjun: 3100 });
    }
  });

  it('T-692 Turks and Caicos, Lily with no guardian: Mom "lunch, me and dean, lily had the conch fritters" blocks', async () => {
    const { member, post, logged, stores, fx } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const lily = fx.members.find((m) => m.memberId === 'mem_tci_lily')!;
    const { guardianMemberId: _g, ...noGuardian } = lily;
    stores.group.members.upsert(noGuardian);
    fx.members.splice(fx.members.indexOf(lily), 1, noGuardian);
    const r = await post(
      member('mem_tci_mom'),
      'rcpt_tci_conch_corner',
      '@trav lunch, me and dean, lily had the conch fritters',
    );
    expect(r?.note).toBe('receipt:who_is_in');
    const text = (r!.drafts[0] as OutboundMessage).text;
    expect(text.split('\n')[1]).toMatch(
      /^one share has nobody to cover it\. who's in on this one\? tell me everyone, like "me and \w+"$/,
    );
    expect(text).not.toMatch(/lily|fritters|Conch Corner/i);
    expect(logged()).toEqual([]);
  });

  it("T-692 on the family tab (nothing splits) a guardian-less minor's claim asks nothing", async () => {
    const { member, post, stores, fx } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
    );
    const lily = fx.members.find((m) => m.memberId === 'mem_tci_lily')!;
    const { guardianMemberId: _g, ...noGuardian } = lily;
    stores.group.members.upsert(noGuardian);
    fx.members.splice(fx.members.indexOf(lily), 1, noGuardian);
    const r = await post(
      member('mem_tci_dad'),
      'rcpt_tci_conch_corner',
      '@trav lunch, lily had the conch fritters',
    );
    expect(r?.note).toBe('receipt:read');
    expect((r!.drafts[0] as OutboundMessage).text.split('\n').at(-1)).toBe('👍 to log it');
  });

  it('all-adult Barcelona: "dinner, me and dean, crowley had the durum" is unchanged (Crowley in, durum on him)', async () => {
    const h = harness();
    const card = only(
      await h.say('h_arjun', '@trav dinner, me and dean, crowley had the durum', {
        attachments: photo('rcpt_bcn_kebab'),
      }),
    );
    await h.tap('h_arjun', card.id, 'confirm');
    expect(claimedBy(expenses(h)[0]!)).toContain('mem_crowley');
  });
});

describe('T-660: a figure in a caption is never asked about as a person', () => {
  it('Barcelona: "tip was €5", "2 for 1", "tip was 5", "table for 2" ⇒ no who\'s "X"', async () => {
    for (const caption of [
      '@trav dinner, tip was €5',
      '@trav dinner, 2 for 1',
      '@trav dinner, tip was 5',
      '@trav dinner at 8, table for 2',
    ]) {
      const h = harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      // before: who's "€5"? / who's "1"? / who's "5"? / who's "2"?
      expect(only(r).text).not.toMatch(/who's "/);
      expect(only(r).text.split('\n')[1]).toBe('6 ways → €10.34 each');
    }
  });

  it('a name nobody has is still asked about; isFigure reads figures only', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav dinner, bob had the durum', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text).toMatch(/who's "bob"\?/);
    for (const f of ['5', '€5', '$12.50', '1', '8pm', '46,50', '5 bucks'])
      expect(isFigure(f)).toBe(true);
    for (const w of ['bob', 'the 2 of us', 'arjun', 'b2']) expect(isFigure(w)).toBe(false);
  });

  it('Turks and Caicos (Lily 14): "tip was $5" gets no who\'s-"X" either', async () => {
    const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
      familyTab: false,
    });
    const r = await post(member('mem_tci_mom'), 'rcpt_tci_conch_corner', '@trav lunch, tip was $5');
    expect((r!.drafts[0] as OutboundMessage).text).not.toMatch(/who's "/);
  });
});

describe('T-690: "€52 plus €5 tip" is one total (€57) and is asked about', () => {
  const ctx: ExpenseTextContext = {
    senderMemberId: 'mem_lis_dean',
    members: [
      { memberId: 'mem_lis_dean', displayName: 'Dean' },
      { memberId: 'mem_lis_dad', displayName: 'Dad' },
    ],
    tripCurrency: 'EUR',
    familyTab: false,
  };
  it('statedAmount folds a tip joined by plus, + or and; two things stay no total', () => {
    for (const words of [
      'dinner €52 plus €5 tip',
      'dinner €52 + €5 tip',
      'dinner €52 and €5 tip',
      'dinner €52 plus 5 tip',
    ])
      expect(statedAmount(words, ctx)).toEqual({ decimal: '57.00', currency: 'EUR' });
    expect(statedAmount('dinner €52 + €20 cab', ctx)).toBeUndefined();
    expect(statedAmount('€40 dinner and €20 cab', ctx)).toBeUndefined();
    expect(statedAmount('dinner, €5 tip', ctx)).toBeUndefined();
    expect(statedAmount('dinner €52 with tip', ctx)).toEqual({ decimal: '52', currency: 'EUR' });
  });

  it('Lisbon: "dinner €52 plus €5 tip" on the €46.50 receipt ⇒ which total, €57 or €46.50; "57" logs €57', async () => {
    const { member, post, say, flow, base, logged } = lisbon();
    const dean = member('mem_lis_dean');
    const r = await post(dean, 'rcpt_lis_tasca', '@trav dinner €52 plus €5 tip');
    // before: no question, the €46.50 card with a Log it
    expect(r?.note).toBe('receipt:which_total');
    expect((r!.drafts[0] as OutboundMessage).text.split('\n')[1]).toBe(
      receiptWhichTotalText('€57', '€46.50'),
    );
    const picked = say(dean, '@trav 57');
    expect(picked?.note).toBe('receipt:updated');
    const card = picked!.drafts[0] as OutboundMessage;
    flow.answer({ ...base(dean), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    expect(e!.amount).toEqual({ amountMinor: 5700, currency: 'EUR' });
    expect(sumsToTotal(e!, ['mem_lis_dean', 'mem_lis_dad'])).toBe(true);
  });
});

describe('T-701: names match with accents folded, on a receipt and in a typed expense', () => {
  const renamed = (name: string): Harness => {
    const h = harness();
    const m = h.runtime.stores.group.members.get('mem_piotr')!;
    h.runtime.stores.group.members.upsert({ ...m, displayName: name });
    return h;
  };

  it('Piotr as "José" or "Jose": "me and jose" / "me and José" ⇒ the two of them', async () => {
    for (const [name, caption] of [
      ['José', '@trav kebab, me and jose'],
      ['Jose', '@trav kebab, me and José'],
      ['José', '@trav kebab, me and José'],
    ] as const) {
      const h = renamed(name);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      // before: who's "jose"? / "6 ways → €10.34 each" with "didn't catch that one"
      expect(only(r).text.split('\n')[1]).toBe(`2 ways (${name}, Arjun) → €31 each`);
      await h.tap('h_arjun', only(r).id, 'confirm');
      expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_piotr: 3100, mem_arjun: 3100 });
    }
  });

  it('a caption name nobody has, accented or not, is asked about, never split with everyone', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab, me and josé', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    expect(only(r).text.split('\n')[1]).toBe(receiptWhoIsInText('josé', 'dean'));
  });

  it('a typed expense "split with jose" finds José', async () => {
    const h = renamed('José');
    const r = await h.say('h_arjun', '@trav i paid €12 for pastéis, split with jose');
    // before: expense:clarify:participants
    expect(r.note).toBe('expense:logged');
    expect(only(r).text.split('\n')[0]).toMatch(/2 ways \(José, Arjun\) → €6 each/);
  });
});

describe('T-702 (round 1 review): "<thing> for X and Y" sets who is in only when the thing is no line, no drink, no group of lines', () => {
  it('Barcelona Gat Blau, all adults: claims on a line or a drink read as on base 12507e8', async () => {
    for (const [caption, line2, line3] of [
      [
        '@trav dinner, vermut for chase and piotr',
        'vermut 2 ways, the rest 6 ways',
        'Dean €28.84 · Henry €28.83 · Chase €34.33 · Piotr €34.33 · Crowley €28.83 · Arjun €28.84',
      ],
      [
        '@trav dinner, vermut for chase and piotr, the rest for everyone',
        'vermut 2 ways, the rest 6 ways',
        'Dean €28.84 · Henry €28.83 · Chase €34.33 · Piotr €34.33 · Crowley €28.83 · Arjun €28.84',
      ],
      [
        '@trav dinner, priorat for me and henry',
        'priorat red 2 ways, the rest 6 ways',
        'Dean €25.34 · Henry €41.33 · Arjun €41.34 · everyone else €25.33',
      ],
      [
        '@trav dinner, wine for me and henry, rest split evenly',
        'priorat red 2 ways, the rest 6 ways',
        'Dean €25.34 · Henry €41.33 · Arjun €41.34 · everyone else €25.33',
      ],
      [
        '@trav dinner, wine for henry and chase',
        'priorat red 2 ways, the rest 6 ways',
        'Dean €25.34 · Henry €41.33 · Chase €41.33 · Piotr €25.33 · Crowley €25.33 · Arjun €25.34',
      ],
      [
        '@trav dinner, crema catalana for dean and chase',
        'crema catalana 2 ways, the rest 6 ways',
        'Dean €35.67 · Henry €28.17 · Chase €35.67 · Piotr €28.16 · Crowley €28.16 · Arjun €28.17',
      ],
      [
        '@trav drinks for me and henry',
        'priorat red 2 ways, caña 2 ways, vermut 2 ways, the rest 6 ways',
        'Henry €50 · Arjun €50 · everyone else €21',
      ],
      [
        '@trav pints for me and crowley',
        'caña 2 ways, the rest 6 ways',
        'Piotr €28.16 · Crowley €35.66 · Arjun €35.67 · everyone else €28.17',
      ],
    ] as const) {
      const h = harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_gatblau') });
      expect(only(r).text.split('\n').slice(1, 3)).toEqual([line2, line3]);
    }
  });

  it('Barcelona: a thing on no line, with two people, sets who is in ("kebab for me and crowley only" as before)', async () => {
    for (const [receipt, caption, line] of [
      [
        'rcpt_bcn_gatblau',
        '@trav kebab for me and crowley only',
        '2 ways (Arjun, Crowley) → €92 each',
      ],
      [
        'rcpt_bcn_gatblau',
        '@trav takeaway for me and crowley',
        '2 ways (Arjun, Crowley) → €92 each',
      ],
      // all adults: a drink on no line may set who's in, as before
      ['rcpt_bcn_kebab', '@trav pints for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
    ] as const) {
      const h = harness();
      const r = await h.say('h_arjun', caption, { attachments: photo(receipt) });
      expect(only(r).text.split('\n')[1]).toBe(line);
    }
  });

  it('Barcelona, Crowley 14: a drink "for me and crowley" is refused (T-629), never who is in; T-742: the card blocks on who is in', async () => {
    // lines on the receipt: a claim (T-629 refuses it), never a who's-in. T-742: the
    // poster was naming who's in, so the whole-table split is not loggable either
    for (const caption of [
      '@trav gin tonics for me and crowley',
      '@trav drinks for me and crowley',
    ]) {
      const receipt = 'rcpt_bcn_bar_injection';
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo(receipt) });
      const card = only(r);
      // before (lane-receipts-2): note receipt:clarify, the whole-table split
      // "Dean €27.08 (with Crowley's share) · …", the couldn't-match line and Log it
      expect(card.text).not.toMatch(MINOR_BESIDE_MONEY);
      expect(card.text.split('\n').slice(1).join('\n')).not.toMatch(DRINK_WORD);
      await expectWhoIsInBlock(h, r);
    }
    // a drink on no line: the who's-in is thrown away, so the card blocks (round 5 ruling)
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav pints for me and crowley', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    // before: "Dean €31 (Crowley's share) · Arjun €31"
    expect(only(r).text).not.toMatch(MINOR_BESIDE_MONEY);
    expect(only(r).text.split('\n').slice(1).join('\n')).not.toMatch(DRINK_WORD);
    await expectWhoIsInBlock(h, r);
  });

  it('Turks and Caicos: "lunch, lemonade for lily and dean" claims the lemonade, never the whole $142 on Dad and Dean', async () => {
    const { member, post, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav lunch, lemonade for lily and dean');
    const card = r!.drafts[0] as OutboundMessage;
    expect(card.text).not.toMatch(/Lily \$|on Lily|Lily:/);
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
    const shares = ledger.computeShares(e!, { memberOrder: order, participantsUniverse: order });
    expect(shares.find((s) => s.memberId === 'mem_tci_mom')!.amount.amountMinor).toBeGreaterThan(0);
    expect(claimedBy(e!)).not.toContain('mem_tci_lily');
    expect(sumsToTotal(e!, order)).toBe(true);
  });

  it('"kebab for crowley" (T-628) and "the caña was for me and crowley" are unchanged', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav kebab for crowley', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[0]).toBe(
      'read it: Kebab Rambla 24h, €62 on Arjun, all on Crowley',
    );
    const h2 = harness();
    const r2 = await h2.say('h_arjun', '@trav dinner, the caña was for me and crowley', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    expect(only(r2).text.split('\n')[1]).toMatch(/^caña 2 ways, the rest 6 ways/);
  });
});

describe('T-720: a rest claim never puts drink lines on a minor', () => {
  it('Barcelona, Crowley 14: "crowley had the rest", "the rest was me and crowley", "everything else was crowley" change nothing', async () => {
    for (const caption of [
      '@trav dinner, crowley had the rest',
      '@trav dinner, the rest was me and crowley',
      '@trav dinner, the rest was everyone',
    ]) {
      const h = bcnMinor(true);
      const plain = only(
        await bcnMinor(true).say('h_dean', '@trav dinner', {
          attachments: photo('rcpt_bcn_gatblau'),
        }),
      );
      const r = await h.say('h_dean', caption, { attachments: photo('rcpt_bcn_gatblau') });
      const card = only(r);
      // before: "read it: Taverna del Gat Blau, €184 on Dean, all on Dean"
      expect(card.text.split('\n')[1]).toBe(plain.text.split('\n')[1]);
      expect(card.text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      await h.tap('h_dean', card.id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual([]);
    }
    {
      // the vermut Dean claimed stands; the rest on Crowley does not
      const h = bcnMinor(true);
      const r = await h.say('h_dean', '@trav dinner, i had the vermut, crowley had the rest', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      expect(only(r).text.split('\n')[1]).toBe(
        "Dean €68.67 (with Crowley's share) · Henry €28.84 · Chase €28.83 · Piotr €28.83 · Arjun €28.83",
      );
      expect(only(r).text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      await h.tap('h_dean', only(r).id, 'confirm');
      expect(drinkClaims(expenses(h)[0]!).filter((c) => c.length > 0)).toEqual([['mem_dean']]);
    }
    {
      const h = bcnMinor(true);
      const card = only(
        await h.say('h_dean', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
      );
      const r = await h.say('h_dean', 'everything else was crowley', { replyToMessageId: card.id });
      // before: "…, all on Dean" and a new card
      expect(only(r).text).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      await h.tap('h_dean', card.id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual([]);
    }
  });

  it('a rest claim with no drink left unclaimed still works; all-adult Barcelona unchanged', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_dean', '@trav dinner, the rest was me and crowley', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[0]).toBe('read it: Kebab Rambla 24h, €62 on Dean, all on Dean');
    const adult = harness();
    const r2 = await adult.say('h_dean', '@trav dinner, i had the vermut, crowley had the rest', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    await adult.tap('h_dean', only(r2).id, 'confirm');
    expect(claimedBy(expenses(adult)[0]!)).toContain('mem_crowley');
  });
});

describe('T-701 (round 1 review): a name as written wins; a folded name two members share is nobody', () => {
  const named = (pairs: readonly (readonly [string, string])[]): Harness => {
    const h = harness();
    for (const [id, name] of pairs) {
      const m = h.runtime.stores.group.members.get(id)!;
      h.runtime.stores.group.members.upsert({ ...m, displayName: name });
    }
    return h;
  };
  const SJJ = [
    ['mem_chase', 'Sam'],
    ['mem_piotr', 'José'],
    ['mem_henry', 'Jose'],
  ] as const;

  it('Sam, José and Jose: typed "me and jose" is Jose, "me and josé" is José', async () => {
    for (const [words, line] of [
      [
        '@trav i paid €20 for lunch, me and jose',
        'logged: €20 lunch on Sam, 2 ways (Jose, Sam) → €10 each',
      ],
      [
        '@trav i paid €20 for lunch, me and josé',
        'logged: €20 lunch on Sam, 2 ways (Sam, José) → €10 each',
      ],
    ] as const) {
      const h = named(SJJ);
      const r = await h.say('h_chase', words);
      expect(only(r).text.split('\n')[0]).toBe(line);
    }
  });

  it('Sam, José and Jose on a receipt caption: each name as written', async () => {
    for (const [caption, line] of [
      ['@trav kebab, me and jose', '2 ways (Jose, Sam) → €31 each'],
      ['@trav kebab, me and josé', '2 ways (Sam, José) → €31 each'],
    ] as const) {
      const h = named(SJJ);
      const r = await h.say('h_chase', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(only(r).text.split('\n')[1]).toBe(line);
    }
  });

  it('Léa (14, guardian Dean) and Lea: "me and lea" is Lea; "me and léa" is Léa only, on Dean', async () => {
    const lea = (): Harness => {
      const h = named([
        ['mem_crowley', 'Léa'],
        ['mem_piotr', 'Lea'],
      ]);
      const m = h.runtime.stores.group.members.get('mem_crowley')!;
      h.runtime.stores.group.members.upsert({
        ...m,
        birthDate: '2012-01-01',
        ageBand: 'under18',
        guardianMemberId: 'mem_dean',
      });
      return h;
    };
    {
      const h = lea();
      const r = await h.say('h_arjun', '@trav dinner, me and lea', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(only(r).text.split('\n')[1]).toBe('2 ways (Lea, Arjun) → €31 each');
    }
    {
      const h = lea();
      const r = await h.say('h_arjun', '@trav dinner, me and léa', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(only(r).text.split('\n')[1]).toBe("Dean €31 (Léa's share) · Arjun €31");
    }
  });

  it('René and Rene: "me and rene" is Rene; René and Rène: "rene" is asked about', async () => {
    {
      const h = named([
        ['mem_piotr', 'René'],
        ['mem_henry', 'Rene'],
      ]);
      const r = await h.say('h_arjun', '@trav kebab, me and rene', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(only(r).text.split('\n')[1]).toBe('2 ways (Rene, Arjun) → €31 each');
    }
    {
      const h = named([
        ['mem_piotr', 'René'],
        ['mem_henry', 'Rène'],
      ]);
      const r = await h.say('h_arjun', '@trav kebab, me and rene', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(r.note).toBe('receipt:who_is_in');
      expect(only(r).text.split('\n')[1]).toBe(receiptWhoIsInText('rene', 'dean'));
      // typed: never split with either of them
      const t = await named([
        ['mem_piotr', 'René'],
        ['mem_henry', 'Rène'],
      ]).say('h_arjun', '@trav i paid €20 for lunch, me and rene');
      expect(t.note).toBe('expense:clarify:participants');
    }
  });
});

describe('T-702 round 2 (fail closed): with a minor named, "<thing> for …" is who is in only for a known non-drink occasion', () => {
  const SIX = [
    '@trav rounds for me and crowley',
    '@trav g&ts for me and crowley',
    '@trav spritzes for me and crowley',
    '@trav bevvies for me and crowley',
    '@trav night out for me and crowley',
    '@trav nightcaps for me, dean and crowley',
  ] as const;

  it("Barcelona bar, Crowley 14: each sets nothing and blocks on the neutral who's-in question", async () => {
    for (const caption of SIX) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, {
        attachments: photo('rcpt_bcn_bar_injection'),
      });
      // before: "Dean €31 (Crowley's share) · Arjun €31" (nightcaps: "Dean €41.33 (with
      // Crowley's share) · Arjun €20.67"); round 4: the whole-table split was loggable
      expect(only(r).text).not.toMatch(MINOR_BESIDE_MONEY);
      await expectWhoIsInBlock(h, r);
    }
  });

  it('a known occasion with a minor still says who is in; adults-only lists and all-adult groups keep the reading', async () => {
    for (const [minor, caption, line] of [
      [true, '@trav kebab for me and crowley', "Dean €31 (Crowley's share) · Arjun €31"],
      [true, '@trav taxi for me and crowley', "Dean €31 (Crowley's share) · Arjun €31"],
      [true, '@trav rounds for me and henry', '2 ways (Henry, Arjun) → €31 each'],
      [true, '@trav night out for me and henry', '2 ways (Henry, Arjun) → €31 each'],
      [false, '@trav rounds for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
      [false, '@trav g&ts for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
      [false, '@trav night out for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
    ] as const) {
      const h = minor ? bcnMinor(true) : harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(only(r).text.split('\n')[1]).toBe(line);
    }
  });
});

describe('T-702 round 3: a second "for" with a minor named fails closed', () => {
  it('Barcelona bar, Crowley 14: "dinner for me and crowley for the pints" ⇒ blocks on the neutral who\'s-in question', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav dinner for me and crowley for the pints', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    // before (round 5): the whole-table split with `who's "crowley for the pints"? …`
    expect(only(r).text).not.toMatch(MINOR_BESIDE_MONEY);
    await expectWhoIsInBlock(h, r);
  });

  it('all-adult control: the same caption reads as it did before this patch', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav dinner for me and crowley for the pints', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_had_what');
    expect(only(r).text).toBe(
      [
        'read it: Bar El Gat Negre, €62 on Arjun',
        '2 ways (Arjun, Crowley) → €31 each',
        "i'm not certain about this one, please check the total",
        'who had what? or 👍 to split it 2 ways',
      ].join('\n'),
    );
  });
});

describe('T-702 round 4: "everyone" and "everyone but X" after "<thing> for" read as before; only a list is refused', () => {
  it('Turks and Caicos (family tab off): Mom "rounds for everyone but dean" leaves Dean out; Lily folds onto Dad', async () => {
    const { member, post, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav rounds for everyone but dean');
    const card = r!.drafts[0] as OutboundMessage;
    // before (48ae37e): Dean charged $35.50 and `who's "everyone but dean"?`
    expect(card.text).not.toMatch(/Dean \$|who's "/);
    expect(card.text.split('\n')[1]).toBe("Mom $47.34 · Dad $94.66 (with Lily's share)");
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
    const shares = Object.fromEntries(
      ledger
        .computeShares(e!, { memberOrder: order, participantsUniverse: order })
        .filter((s) => s.amount.amountMinor !== 0)
        .map((s) => [s.memberId, s.amount.amountMinor]),
    );
    expect(shares).toEqual({ mem_tci_mom: 4734, mem_tci_dad: 4733, mem_tci_lily: 4733 });
    expect(sumsToTotal(e!, order)).toBe(true);
  });

  it('Barcelona bar, Crowley 14: "rounds for everyone" is the whole table, "rounds for everyone but henry" leaves Henry out', async () => {
    for (const [caption, out] of [
      ['@trav rounds for everyone', []],
      ['@trav rounds for everyone but henry', ['mem_henry']],
    ] as Array<[string, string[]]>) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_bar_injection') });
      const card = only(r);
      expect(card.text).not.toMatch(/who's "|couldn't match/);
      await h.tap('h_arjun', card.id, 'confirm');
      const who = Object.keys(sharesOf(expenses(h)[0]!)).sort();
      const expected = ORDER.filter((id) => !out.includes(id) && id !== 'mem_crowley').sort();
      // Crowley's share folds onto Dean in the ledger; on the expense he is at the table
      expect(who.filter((id) => id !== 'mem_crowley')).toEqual(expected);
      expect(who).toContain('mem_crowley');
    }
  });

  it('the list forms stay refused (round 5: and block on who is in)', async () => {
    for (const caption of [
      '@trav rounds for me and crowley',
      '@trav nightcaps for me, dean and crowley',
      '@trav dinner for me and crowley for the pints',
    ]) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_bar_injection') });
      await expectWhoIsInBlock(h, r);
    }
  });
});

describe("T-702 round 5: an except form that narrows the table around a minor fails closed; a refused who's-in blocks the card", () => {
  it('Barcelona bar, Crowley 14: "everyone but" two or more, leaving Crowley at the table, blocks', async () => {
    for (const caption of [
      '@trav rounds for everyone but henry, chase, piotr and dean',
      '@trav rounds for everyone but me and henry',
    ]) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_bar_injection') });
      await expectWhoIsInBlock(h, r);
    }
  });

  it('single exclusions and an except that takes Crowley out read as at round 4', async () => {
    for (const [caption, out] of [
      ['@trav rounds for everyone but henry', ['mem_henry']],
      ['@trav rounds for everyone but dean', ['mem_dean']],
      ['@trav rounds for everyone but crowley', ['mem_crowley']],
      [
        '@trav rounds for everyone except dean, me and crowley',
        ['mem_dean', 'mem_arjun', 'mem_crowley'],
      ],
    ] as Array<[string, string[]]>) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_bar_injection') });
      expect(r.note).not.toBe('receipt:who_is_in');
      expect(only(r).text).not.toMatch(/who's "|couldn't match/);
      await h.tap('h_arjun', only(r).id, 'confirm');
      const e = expenses(h)[0]!;
      expect(Object.keys(sharesOf(e)).sort()).toEqual(
        ORDER.filter((id) => !out.includes(id)).sort(),
      );
    }
  });

  it('Barcelona bar: after the block, Arjun\'s "me and crowley" sets the 2-way table, Crowley\'s share on Dean', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    const ok = await h.say('h_arjun', '@trav me and crowley');
    const card = only(ok);
    expect(ok.note).toBe('receipt:updated');
    expect(card.text.split('\n')[1]).toBe("Dean €31 (Crowley's share) · Arjun €31");
    await h.tap('h_arjun', card.id, 'confirm');
    const e = expenses(h)[0]!;
    expect(sharesOf(e)).toEqual({ mem_arjun: 3100, mem_crowley: 3100 });
    expect(claimedBy(e)).toEqual([]);
  });

  it('Turks and Caicos (family tab off): Mom "rounds for me and lily" blocks (Dean is never charged); "me and lily" sets the 2-way table', async () => {
    const { member, post, say, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav rounds for me and lily');
    expect(r?.note).toBe('receipt:who_is_in');
    const ask = r!.drafts[0] as OutboundMessage;
    // before (4b82a43): the whole-table card with Dean $35.50 and Log it
    expect(ask.text).not.toMatch(/Dean \$|Lily|lily|who's "/);
    expect(ask.text.split('\n').at(-1)).toMatch(/^who's in on this one\? tell me everyone/);
    expect(ask.actions ?? []).toEqual([]);
    flow.answer({ ...base(mom), cardMessageId: ask.id, intent: 'confirm' });
    expect(logged()).toEqual([]);
    const ok = say(mom, '@trav me and lily');
    expect(ok?.note).toBe('receipt:updated');
    const card = ok!.drafts[0] as OutboundMessage;
    expect(card.text).not.toMatch(/Dean \$/);
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const order = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];
    const shares = Object.fromEntries(
      ledger
        .computeShares(e!, { memberOrder: order, participantsUniverse: order })
        .filter((s) => s.amount.amountMinor !== 0)
        .map((s) => [s.memberId, s.amount.amountMinor]),
    );
    expect(shares).toEqual({ mem_tci_mom: 7100, mem_tci_lily: 7100 });
    expect(sumsToTotal(e!, order)).toBe(true);
  });

  it('a reply on an open card that the bail-out throws away keeps the neutral line, card unchanged', async () => {
    const h = bcnMinor(true);
    const card = only(
      await h.say('h_arjun', '@trav drinks', { attachments: photo('rcpt_bcn_bar_injection') }),
    );
    const r = await h.say('h_arjun', 'rounds for me and crowley', { replyToMessageId: card.id });
    expect(r.note).not.toBe('receipt:who_is_in');
    for (const m of r.outbound.filter((o): o is OutboundMessage => !isReaction(o)))
      expect(m.text).not.toMatch(MINOR_BESIDE_MONEY);
    await h.tap('h_arjun', card.id, 'confirm');
    expect(Object.keys(sharesOf(expenses(h)[0]!))).toHaveLength(6);
  });

  it('all-adult controls read as before', async () => {
    for (const [caption, line] of [
      ['@trav rounds for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
      ['@trav rounds for everyone but me and henry', undefined],
    ] as Array<[string, string | undefined]>) {
      const r = await harness().say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(r.note).not.toBe('receipt:who_is_in');
      if (line !== undefined) expect(only(r).text.split('\n')[1]).toBe(line);
    }
  });
});

// ---------- lane-receipts-3: T-734, T-723, T-729, T-726, T-727, T-742, T-740, T-741, T-725, T-733 ----------

/** Barcelona with these members renamed. */
function renamedBcn(h: Harness, pairs: readonly (readonly [string, string])[]): Harness {
  for (const [id, name] of pairs) {
    const m = h.runtime.stores.group.members.get(id)!;
    h.runtime.stores.group.members.upsert({ ...m, displayName: name });
  }
  return h;
}

const TCI_ORDER = ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean', 'mem_tci_lily'];

function tciShares(e: Expense): Record<string, number> {
  return Object.fromEntries(
    ledger
      .computeShares(e, { memberOrder: TCI_ORDER, participantsUniverse: TCI_ORDER })
      .filter((s) => s.amount.amountMinor !== 0)
      .map((s) => [s.memberId, s.amount.amountMinor]),
  );
}

describe('T-734, T-723: a name is a whole word, accents and all ("ana" is never inside "anaïs")', () => {
  const SAA = [
    ['mem_chase', 'Sam'],
    ['mem_piotr', 'Ana'],
    ['mem_henry', 'Anaïs'],
  ] as const;

  it('Sam, Ana and Anaïs: typed "me and anaïs" is Sam and Anaïs; "me and ana" is Sam and Ana', async () => {
    for (const [words, line] of [
      // before: "3 ways (Anaïs, Sam, Ana)": "ana" matched inside "anaïs"
      [
        '@trav i paid €20 for lunch, me and anaïs',
        'logged: €20 lunch on Sam, 2 ways (Anaïs, Sam) → €10 each',
      ],
      [
        '@trav i paid €20 for lunch, me and ana',
        'logged: €20 lunch on Sam, 2 ways (Sam, Ana) → €10 each',
      ],
    ] as const) {
      const h = renamedBcn(harness(), SAA);
      const r = await h.say('h_chase', words);
      expect(only(r).text.split('\n')[0]).toBe(line);
    }
  });

  it('Sam, Ana and Anaïs on a receipt caption: "me and anaïs" is [Sam, Anaïs]', async () => {
    for (const [caption, line, shares] of [
      [
        '@trav kebab, me and anaïs',
        '2 ways (Anaïs, Sam) → €31 each',
        { mem_henry: 3100, mem_chase: 3100 },
      ],
      [
        '@trav kebab, me and ana',
        '2 ways (Sam, Ana) → €31 each',
        { mem_chase: 3100, mem_piotr: 3100 },
      ],
    ] as const) {
      const h = renamedBcn(harness(), SAA);
      const r = await h.say('h_chase', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(only(r).text.split('\n')[1]).toBe(line);
      await h.tap('h_chase', only(r).id, 'confirm');
      expect(sharesOf(expenses(h)[0]!)).toEqual(shares);
    }
  });

  it('readCaptionRoster and the typed parser agree: Ana is never read out of "anaïs"', () => {
    const ctx: ExpenseTextContext = {
      senderMemberId: 'm_sam',
      members: [
        { memberId: 'm_sam', displayName: 'Sam' },
        { memberId: 'm_ana', displayName: 'Ana' },
        { memberId: 'm_anais', displayName: 'Anaïs' },
      ],
      tripCurrency: 'EUR',
      familyTab: false,
    };
    expect(readCaptionRoster('me and anaïs', ctx, 'm_sam').spec).toEqual({
      kind: 'list',
      ids: ['m_sam', 'm_anais'],
    });
    expect(readCaptionRoster('me and ANAÏS', ctx, 'm_sam').spec).toEqual({
      kind: 'list',
      ids: ['m_sam', 'm_anais'],
    });
  });

  it('T-723: "anaïs\'s sick" and "josé\'s sick" leave them out; "josé\'s friend" is asked about', async () => {
    {
      const h = renamedBcn(harness(), SAA);
      const r = await h.say('h_chase', "@trav kebab, anaïs's sick", {
        attachments: photo('rcpt_bcn_kebab'),
      });
      // before: "6 ways → €10.34 each" (the accented name was not read as out)
      expect(only(r).text.split('\n')[1]).toBe('5 ways (not Anaïs) → €12.40 each');
    }
    {
      const h = renamedBcn(harness(), [['mem_piotr', 'José']]);
      const r = await h.say('h_chase', "@trav kebab, josé's sick", {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(only(r).text.split('\n')[1]).toBe('5 ways (not José) → €12.40 each');
    }
    {
      const h = renamedBcn(harness(), [['mem_piotr', 'José']]);
      const r = await h.say('h_chase', "@trav kebab, me and josé's friend", {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(r.note).toBe('receipt:who_is_in');
      expect(only(r).text.split('\n')[1]).toBe(receiptWhoIsInText("josé's friend", 'dean'));
    }
  });

  it('T-723: "me and josé paid €30" is two payers (asked), as "me and jose paid" was', () => {
    const ctx: ExpenseTextContext = {
      senderMemberId: 'm_dean',
      members: [
        { memberId: 'm_dean', displayName: 'Dean' },
        { memberId: 'm_jose', displayName: 'José' },
      ],
      tripCurrency: 'EUR',
      familyTab: false,
    };
    for (const words of ['me and josé paid €30 for dinner', 'me and jose paid €30 for dinner']) {
      expect(parseExpenseText(words, ctx)).toEqual({ kind: 'unsure', reason: 'two_payers' });
    }
  });

  it("T-723: a figure right after an accented name is that member's share, the same as after a plain one", () => {
    // before: "josé 20" read as a second expense ("aside_amount") or as nobody's figure
    const ctxFor = (name: string): ExpenseTextContext => ({
      senderMemberId: 'm_dean',
      members: [
        { memberId: 'm_dean', displayName: 'Dean' },
        { memberId: 'm_jose', displayName: name },
      ],
      tripCurrency: 'EUR',
      familyTab: false,
    });
    const plain = parseExpenseText('i paid dinner €60, jose 20', ctxFor('Jose'));
    // "jose 20" is José's share of the €60
    expect(plain).toMatchObject({
      kind: 'drafts',
      drafts: [{ fixed: [{ memberId: 'm_jose', decimal: '20' }] }],
    });
    for (const [name, words] of [
      ['José', 'i paid dinner €60, jose 20'],
      ['José', 'i paid dinner €60, josé 20'],
      ['Jose', 'i paid dinner €60, josé 20'],
    ] as const)
      expect(parseExpenseText(words, ctxFor(name))).toEqual(plain);
  });
});

describe('T-729: a word that is one member as written and a minor as folded is asked about on an item claim', () => {
  /** Barcelona with Piotr renamed Zoe (adult) and Crowley renamed Zoë (14, guardian Dean). */
  const zoe = (minor = true): Harness => {
    const h = renamedBcn(minor ? bcnMinor(true) : harness(), [
      ['mem_piotr', 'Zoe'],
      ['mem_crowley', 'Zoë'],
    ]);
    return h;
  };

  it('Barcelona, adult Zoe and Zoë 14: "zoe had the croquetes" / "zoe had the vermut" ⇒ the neutral who-had-what question, nothing changed', async () => {
    for (const caption of [
      '@trav dinner, zoe had the croquetes',
      '@trav dinner, zoe had the vermut',
    ]) {
      const plain = only(
        await zoe().say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
      );
      const h = zoe();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_gatblau') });
      const card = only(r);
      // before: the croquetes (or the vermut) silently on Zoe
      expect(r.note).toBe('receipt:clarify');
      expect(card.text.split('\n')[1]).toBe(plain.text.split('\n')[1]);
      expect(card.text.split('\n').at(-1)).toBe(genericQuestion({ exampleName: 'dean' }));
      expect(card.text).not.toMatch(/who's "|vermut|croquetes/);
      await h.tap('h_arjun', card.id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual([]);
    }
  });

  it('the same on a card reply', async () => {
    const h = zoe();
    const card = only(
      await h.say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    const r = await h.say('h_arjun', 'zoe had the croquetes', { replyToMessageId: card.id });
    expect(only(r).text).toBe(genericQuestion({ exampleName: 'dean' }));
    await h.tap('h_arjun', card.id, 'confirm');
    expect(claimedBy(expenses(h)[0]!)).toEqual([]);
  });

  it('the accent typed is Zoë (on Dean, no question); all adults: "zoe" is Zoe as before; who is in keeps the name as written', async () => {
    {
      const h = zoe();
      const r = await h.say('h_arjun', '@trav dinner, zoë had the croquetes', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      expect(r.note).toBe('receipt:read');
      await h.tap('h_arjun', only(r).id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual(['mem_dean']);
    }
    {
      const h = zoe(false);
      const r = await h.say('h_arjun', '@trav dinner, zoe had the croquetes', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      expect(only(r).text.split('\n')[1]).toBe('croquetes de pernil on Zoe, the rest 6 ways');
    }
    {
      // lane-receipts-2 (Léa and Lea): a roster names the member as written, no question
      const h = zoe();
      const r = await h.say('h_arjun', '@trav kebab, me and zoe', {
        attachments: photo('rcpt_bcn_kebab'),
      });
      expect(only(r).text.split('\n')[1]).toBe('2 ways (Zoe, Arjun) → €31 each');
    }
  });
});

describe('T-726: where a minor reads it, a who\'s-"X" question never quotes a drink, a line or a member\'s name', () => {
  it('Barcelona, Crowley 14: "crowley\'s caña" ⇒ the generic who-had-what question; all adults keep who\'s "caña"?', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', "@trav dinner, crowley's caña", {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    // before: who's "caña"? name them and i'll fix the split
    expect(only(r).text.split('\n').at(-1)).toBe(genericQuestion({ exampleName: 'dean' }));
    expect(only(r).text).not.toMatch(/who's "|caña/);
    const adult = await harness().say('h_arjun', "@trav dinner, crowley's caña", {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    expect(only(adult).text.split('\n').at(-1)).toBe(
      'who\'s "caña"? name them and i\'ll fix the split',
    );
  });

  it('Turks and Caicos (Lily 14, family tab off): "lily\'s lemonade" (a line) ⇒ the generic question; "bob had the durum" still asks who\'s "bob"?', async () => {
    const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
      familyTab: false,
    });
    const r = await post(
      member('mem_tci_mom'),
      'rcpt_tci_conch_corner',
      "@trav lunch, lily's lemonade",
    );
    const text = (r!.drafts[0] as OutboundMessage).text;
    expect(text.split('\n').at(-1)).toBe(genericQuestion({ exampleName: 'dad' }));
    expect(text).not.toMatch(/who's "|lemonade/);
    const bob = await bcnMinor(true).say('h_arjun', '@trav dinner, bob had the durum', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(bob).text).toMatch(/who's "bob"\?/);
  });
});

describe('T-727: a refused drink claim gets the neutral refused-claim line; a word on no line keeps the which-line one', () => {
  it('the line names no item and no person, and never says the line did not match', () => {
    expect(REFUSED_CLAIM_NEUTRAL_TEXT).toBe(
      "that one can't go on the tab that way. who had what, the way it's printed there?",
    );
    expect(REFUSED_CLAIM_NEUTRAL_TEXT).not.toMatch(/match|couldn't|crowley|lily|vermut|drink/i);
  });

  it('Barcelona, Crowley 14: a card reply on no line ("i had the vodka") still gets the which-line line', async () => {
    const h = bcnMinor(true);
    const card = only(
      await h.say('h_dean', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    const r = await h.say('h_dean', 'i had the vodka', { replyToMessageId: card.id });
    expect(only(r).text).toBe(WHICH_LINE_NEUTRAL_TEXT);
    const refused = await h.say('h_dean', 'crowley had the vermut', { replyToMessageId: card.id });
    expect(only(refused).text).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
  });
});

describe("T-742: a caption naming who's in on a drink with a minor in the list blocks on who's in", () => {
  it('Barcelona Gat Blau, Crowley 14: "the rest for me and crowley" blocks; "crowley had the vermut" and "the rest was me and crowley" stay loggable', async () => {
    {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', '@trav dinner, the rest for me and crowley', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      // before: the whole-table split with the couldn't-match line and Log it
      await expectWhoIsInBlock(h, r);
    }
    for (const caption of [
      '@trav dinner, crowley had the vermut',
      '@trav dinner, the rest was me and crowley',
      '@trav dinner, vermut: crowley',
    ]) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_gatblau') });
      expect(r.note).toBe('receipt:clarify');
      expect(only(r).text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      expect(only(r).actions?.map((a) => a.id)).toEqual(['confirm', 'decline']);
    }
  });

  it('T-754: beside another claim that applies it blocks too, and the other claim stays for once who is in is answered; "drinks for everyone" never blocks', async () => {
    for (const [receipt, caption] of [
      ['rcpt_bcn_gatblau', '@trav dinner, drinks for me and crowley, chase had the escalivada'],
      ['rcpt_bcn_bar_injection', '@trav gin tonics for me and crowley, patates for chase'],
      ['rcpt_bcn_gatblau', '@trav dinner, chase had the escalivada, the rest for me and crowley'],
    ] as const) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo(receipt) });
      // before (round 1): loggable, the refused-claim line, the rest over the whole table
      await expectWhoIsInBlock(h, r);
      const ok = await h.say('h_arjun', '@trav me and crowley');
      expect(ok.note).toBe('receipt:updated');
      expect(only(ok).text).not.toMatch(MINOR_BESIDE_MONEY);
      await h.tap('h_arjun', only(ok).id, 'confirm');
      const e = expenses(h)[0]!;
      expect(claimedBy(e)).toContain('mem_chase');
      expect(drinkClaims(e).flat()).not.toContain('mem_crowley');
      expect(sumsToTotal(e, ORDER)).toBe(true);
    }
    {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', '@trav drinks for everyone', {
        attachments: photo('rcpt_bcn_bar_injection'),
      });
      expect(r.note).toBe('receipt:clarify');
      expect(only(r).text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
    }
  });

  it('with a total asked about too (blocked.minorCaption): after the total, who is in', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav gin tonics €80 for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:which_total');
    expect(only(r).text.split('\n')[1]).toBe(receiptWhichTotalText('€80', '€62'));
    const picked = await h.say('h_arjun', '@trav 62');
    await expectWhoIsInBlock(h, picked);
  });

  it('Turks and Caicos (EUR, family tab off): Mom "dinner, drinks for me and lily" blocks; on the family tab nothing is asked', async () => {
    {
      const { member, post, flow, base, logged } = fixtureFlow(
        'turks-and-caicos',
        '2026-06-21T19:45:00-04:00',
        { familyTab: false, currency: 'EUR' },
      );
      const mom = member('mem_tci_mom');
      const r = await post(mom, 'rcpt_bcn_gatblau', '@trav dinner, drinks for me and lily');
      expect(r?.note).toBe('receipt:who_is_in');
      const ask = r!.drafts[0] as OutboundMessage;
      expect(ask.text).not.toMatch(/Lily|lily|drink|who's "/);
      expect(ask.actions ?? []).toEqual([]);
      flow.answer({ ...base(mom), cardMessageId: ask.id, intent: 'confirm' });
      expect(logged()).toEqual([]);
    }
    {
      const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
        currency: 'EUR',
      });
      const r = await post(
        member('mem_tci_mom'),
        'rcpt_bcn_gatblau',
        '@trav dinner, drinks for me and lily',
      );
      expect(r?.note).not.toBe('receipt:who_is_in');
      expect((r!.drafts[0] as OutboundMessage).actions?.map((a) => a.id)).toEqual([
        'confirm',
        'decline',
      ]);
    }
  });

  it('all-adult control: "gin tonics for me and crowley" is still a claim on the two of them', async () => {
    const h = harness();
    const r = await h.say('h_arjun', '@trav gin tonics for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).not.toBe('receipt:who_is_in');
    expect(only(r).text.split('\n')[1]).toMatch(/^gin tonic 2 ways/);
  });
});

describe('T-740: a bare "for me and <minor>" clause is read with what the other clauses say it was for', () => {
  it('Barcelona, Crowley 14: "rounds, for me and crowley", "cañas on me, for me and crowley" block', async () => {
    for (const [receipt, caption] of [
      ['rcpt_bcn_kebab', '@trav rounds, for me and crowley'],
      ['rcpt_bcn_kebab', '@trav rounds €62, for me and crowley'],
      ['rcpt_bcn_bar_injection', '@trav cervesas on me, for me and crowley'],
    ] as const) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo(receipt) });
      // before: "Dean €31 (Crowley's share) · Arjun €31" with Log it
      expect(only(r).text).not.toMatch(MINOR_BESIDE_MONEY);
      await expectWhoIsInBlock(h, r);
    }
  });

  it('a known occasion keeps the reading; all adults keep it everywhere', async () => {
    for (const [minor, caption, line] of [
      [true, '@trav kebab, for me and crowley', "Dean €31 (Crowley's share) · Arjun €31"],
      [
        true,
        '@trav kebab at the rambla, for me and crowley',
        "Dean €31 (Crowley's share) · Arjun €31",
      ],
      [true, '@trav rounds, for me and henry', '2 ways (Henry, Arjun) → €31 each'],
      [false, '@trav rounds, for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
      [false, '@trav rounds €62, for me and crowley', '2 ways (Arjun, Crowley) → €31 each'],
    ] as const) {
      const h = minor ? bcnMinor(true) : harness();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_kebab') });
      expect(r.note).not.toBe('receipt:who_is_in');
      expect(only(r).text.split('\n')[1]).toBe(line);
    }
  });

  it('Turks and Caicos (family tab off): Mom "rounds $160, for me and lily" ⇒ which total, then who is in (blocked.minorCaption), then "me and lily"', async () => {
    const { member, post, say, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav rounds $160, for me and lily');
    expect(r?.note).toBe('receipt:which_total');
    const ask = r!.drafts[0] as OutboundMessage;
    expect(ask.text.split('\n')[1]).toBe(receiptWhichTotalText('$160', '$142'));
    expect(ask.text).not.toMatch(/Dean \$|Lily|lily/);
    // before: after the total, the "Mom $71 · Dad $71 (Lily's share)" card with Log it
    const picked = say(mom, '@trav 142');
    expect(picked?.note).toBe('receipt:who_is_in');
    const who = picked!.drafts[0] as OutboundMessage;
    expect(who.text.split('\n').at(-1)).toMatch(/^who's in on this one\? tell me everyone/);
    expect(who.actions ?? []).toEqual([]);
    flow.answer({ ...base(mom), cardMessageId: who.id, intent: 'confirm' });
    expect(logged()).toEqual([]);
    const ok = say(mom, '@trav me and lily');
    expect(ok?.note).toBe('receipt:updated');
    const card = ok!.drafts[0] as OutboundMessage;
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    expect(tciShares(e!)).toEqual({ mem_tci_mom: 7100, mem_tci_lily: 7100 });
    expect(sumsToTotal(e!, TCI_ORDER)).toBe(true);
  });

  it('Turks and Caicos: "rounds, for me and lily" blocks; "lunch, for me and lily" reads as Mom and Lily', async () => {
    for (const [caption, blocks] of [
      ['@trav rounds, for me and lily', true],
      ['@trav lunch, for me and lily', false],
      ['@trav lunch at conch corner, for me and lily', false],
    ] as const) {
      const { member, post } = fixtureFlow('turks-and-caicos', '2026-06-21T19:45:00-04:00', {
        familyTab: false,
      });
      const r = await post(member('mem_tci_mom'), 'rcpt_tci_conch_corner', caption);
      const text = (r!.drafts[0] as OutboundMessage).text;
      if (blocks) {
        expect(r?.note).toBe('receipt:who_is_in');
        expect(text).not.toMatch(/Dean \$|Lily|lily/);
      } else expect(text.split('\n')[1]).toBe("Mom $71 · Dad $71 (Lily's share)");
    }
  });
});

describe("T-741: the minor's guardian may answer the who's-in block about their minor (the answer only)", () => {
  it('Barcelona bar, Crowley 14: Arjun\'s "rounds for me and crowley" ⇒ Dean answers; only Arjun logs it', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    // Henry (no guardian of anyone here), Crowley (the minor) and Dean's drop or yes change nothing
    for (const [who, words] of [
      ['h_henry', '@trav arjun and crowley'],
      ['h_crowley', '@trav arjun and crowley'],
      ['h_dean', '@trav no'],
      ['h_dean', '@trav yes'],
    ] as const) {
      const x = await h.say(who, words);
      expect(x.note ?? '').not.toMatch(/^receipt:/);
    }
    // before: Dean's answer went to the rest of the loop
    const ok = await h.say('h_dean', '@trav arjun and crowley');
    expect(ok.note).toBe('receipt:updated');
    const card = only(ok);
    expect(card.text.split('\n')[1]).toBe("Dean €31 (Crowley's share) · Arjun €31");
    // Dean's 👍 is not a Log it, and he can't change who's in once the block is answered
    expect((await h.react('h_dean', card.id, '👍')).note).toBe('receipt:not_poster');
    const change = await h.say('h_dean', '@trav me and crowley', { replyToMessageId: card.id });
    expect(only(change).text).toBe("only Arjun can change who's in on this one");
    expect(expenses(h)).toEqual([]);
    await h.tap('h_arjun', card.id, 'confirm');
    expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_arjun: 3100, mem_crowley: 3100 });
  });

  it('a block that is not about a minor ("me and bob") is still only the poster\'s', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav kebab, me and bob', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    const x = await h.say('h_dean', '@trav arjun and crowley');
    expect(x.note ?? '').not.toMatch(/^receipt:/);
  });

  it('Turks and Caicos (family tab off): Mom "rounds for me and lily" ⇒ Dad (Lily\'s guardian) answers; Lily cannot', async () => {
    const { member, post, say, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const dad = member('mem_tci_dad');
    const r = await post(mom, 'rcpt_tci_conch_corner', '@trav rounds for me and lily');
    expect(r?.note).toBe('receipt:who_is_in');
    expect(say(member('mem_tci_lily'), '@trav mom and lily')).toBeUndefined();
    expect(say(member('mem_tci_dean'), '@trav mom and lily')).toBeUndefined();
    const ok = say(dad, '@trav mom and lily');
    expect(ok?.note).toBe('receipt:updated');
    const card = ok!.drafts[0] as OutboundMessage;
    expect(flow.answer({ ...base(dad), cardMessageId: card.id, intent: 'confirm' })?.note).toBe(
      'receipt:not_poster',
    );
    expect(logged()).toEqual([]);
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    expect(tciShares(logged()[0]!)).toEqual({ mem_tci_mom: 7100, mem_tci_lily: 7100 });
  });
});

describe('T-725: "<line>: <people>" reads as "<people> had <line>"', () => {
  it('all adults: "vermut: chase" is the same card as "chase had the vermut"', async () => {
    const a = only(
      await harness().say('h_arjun', '@trav dinner, vermut: chase', {
        attachments: photo('rcpt_bcn_gatblau'),
      }),
    );
    const b = only(
      await harness().say('h_arjun', '@trav dinner, chase had the vermut', {
        attachments: photo('rcpt_bcn_gatblau'),
      }),
    );
    // before: "read it: …, all on Chase" (the whole table read as just Chase)
    expect(a.text).toBe(b.text);
    expect(a.text.split('\n')[1]).toBe('vermut on Chase, the rest 6 ways');
  });

  it('Barcelona, Crowley 14: "vermut: crowley" is refused (the plain split, the refused-claim line); "croquetes: crowley" goes on Dean', async () => {
    {
      const plain = only(
        await bcnMinor(true).say('h_arjun', '@trav dinner', {
          attachments: photo('rcpt_bcn_gatblau'),
        }),
      );
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', '@trav dinner, vermut: crowley', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      expect(only(r).text.split('\n')[1]).toBe(plain.text.split('\n')[1]);
      expect(only(r).text.split('\n').at(-1)).toBe(REFUSED_CLAIM_NEUTRAL_TEXT);
      expect(only(r).text).not.toMatch(DRINK_WORD);
      await h.tap('h_arjun', only(r).id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual([]);
    }
    {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', '@trav dinner, croquetes: crowley', {
        attachments: photo('rcpt_bcn_gatblau'),
      });
      await h.tap('h_arjun', only(r).id, 'confirm');
      expect(claimedBy(expenses(h)[0]!)).toEqual(['mem_dean']);
    }
  });

  it('a time or a figure after a colon is not a claim ("dinner at 8:30")', async () => {
    const r = await harness().say('h_arjun', '@trav dinner at 8:30', {
      attachments: photo('rcpt_bcn_gatblau'),
    });
    expect(only(r).text.split('\n')[1]).toBe('6 ways → €30.67 each');
  });
});

describe('T-733: "dinner 52 plus €5 tip" folds into one total like "dinner €52 plus €5 tip"', () => {
  const ctx: ExpenseTextContext = {
    senderMemberId: 'mem_lis_dean',
    members: [
      { memberId: 'mem_lis_dean', displayName: 'Dean' },
      { memberId: 'mem_lis_dad', displayName: 'Dad' },
    ],
    tripCurrency: 'EUR',
    familyTab: false,
  };

  it('statedAmount reads €57 for both', () => {
    for (const words of ['dinner 52 plus €5 tip', 'dinner €52 plus €5 tip', 'dinner 52 + €5 tip']) {
      // before (the first and third): €5, the tip alone
      expect(statedAmount(words, ctx)).toEqual({ decimal: '57.00', currency: 'EUR' });
    }
    // two things, or no extra word: not folded
    expect(statedAmount('dinner 52 plus €5 for the cab', ctx)).not.toEqual({
      decimal: '57.00',
      currency: 'EUR',
    });
  });

  it('Lisbon receipt (€46.50): "@trav dinner 52 plus €5 tip" asks which total, €57', async () => {
    const { member, post } = lisbon();
    const r = await post(member('mem_lis_dean'), 'rcpt_lis_tasca', '@trav dinner 52 plus €5 tip');
    expect(r?.note).toBe('receipt:which_total');
    expect((r!.drafts[0] as OutboundMessage).text.split('\n')[1]).toBe(
      receiptWhichTotalText('€57', '€46.50'),
    );
  });
});

// ---------- lane-receipts-3 round 2: T-729 never falls through to who's in; T-741 (T-753) guardian answers bounded ----------

describe('T-729 round 2: a name that is an adult as written and a minor folded is never read as who is in', () => {
  /** Barcelona: Henry renamed Zoe (adult), Crowley renamed Zoë (14, guardian Dean). */
  const bcnZoe = (): Harness =>
    renamedBcn(bcnMinor(true), [
      ['mem_henry', 'Zoe'],
      ['mem_crowley', 'Zoë'],
    ]);

  it('Barcelona Gat Blau: captions and a card reply ⇒ the generic question, nothing claimed, the table unchanged; 👍 logs the plain default', async () => {
    const plain = only(
      await bcnZoe().say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
    );
    for (const caption of [
      '@trav dinner, the vermut was for zoe',
      '@trav vermut for me and zoe',
      '@trav dinner, vermut: zoe',
    ]) {
      const h = bcnZoe();
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_gatblau') });
      const card = only(r);
      // before: "all on Zoe" (€184 on Henry) or "2 ways" for the whole bill
      expect(card.text).not.toMatch(/all on Zoe|ways/);
      expect(card.text.split('\n')[1]).toBe(plain.text.split('\n')[1]);
      expect(card.text.split('\n').at(-1)).toBe(genericQuestion({ exampleName: 'dean' }));
      await h.tap('h_arjun', card.id, 'confirm');
      const e = expenses(h)[0]!;
      expect(claimedBy(e)).toEqual([]);
      expect(sharesOf(e)).toEqual(sharesOf(expenses(await logPlain())[0]!));
    }
    {
      const h = bcnZoe();
      const card = only(
        await h.say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
      );
      const r = await h.say('h_arjun', 'zoe and me had the priorat', { replyToMessageId: card.id });
      // before: the table set to Zoe and Arjun
      expect(only(r).text).toBe(genericQuestion({ exampleName: 'dean' }));
      await h.tap('h_arjun', card.id, 'confirm');
      const e = expenses(h)[0]!;
      expect(claimedBy(e)).toEqual([]);
      expect(sharesOf(e)).toEqual(sharesOf(expenses(await logPlain())[0]!));
    }
    async function logPlain(): Promise<Harness> {
      const h = bcnZoe();
      const c = only(
        await h.say('h_arjun', '@trav dinner', { attachments: photo('rcpt_bcn_gatblau') }),
      );
      await h.tap('h_arjun', c.id, 'confirm');
      return h;
    }
  });

  it('Turks and Caicos (Dean renamed Zoe, Lily renamed Zoë, family tab off): "lunch, snapper: zoe" never puts $142 on Zoe', async () => {
    const { member, post, flow, base, logged, stores } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const rename = (id: string, name: string): Member => {
      const m = { ...member(id), displayName: name };
      stores.group.members.upsert(m);
      return m;
    };
    const members = [
      member('mem_tci_mom'),
      member('mem_tci_dad'),
      rename('mem_tci_dean', 'Zoe'),
      rename('mem_tci_lily', 'Zoë'),
    ];
    const mom = members[0]!;
    const withNames = { members };
    const r = await flow.photo({
      ...base(mom),
      ...withNames,
      lane: 'group',
      messageId: 'msg_photo_zoe',
      attachment: photo('rcpt_tci_conch_corner')[0]!,
      text: '@trav lunch, snapper: zoe',
    });
    const card = r!.drafts[0] as OutboundMessage;
    // before: "all on Zoe" ($142 on Dean)
    expect(card.text).not.toMatch(/all on Zoe/);
    expect(card.text.split('\n').at(-1)).toBe(genericQuestion({ exampleName: 'dad' }));
    flow.answer({ ...base(mom), ...withNames, cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    expect(claimedBy(e!)).toEqual([]);
    expect(Object.keys(tciShares(e!)).sort()).toEqual([...TCI_ORDER].sort());
    void post;
  });

  it('plain "me and zoe" stays adult Zoe with no question', async () => {
    const r = await bcnZoe().say('h_arjun', '@trav kebab, me and zoe', {
      attachments: photo('rcpt_bcn_kebab'),
    });
    expect(only(r).text.split('\n')[1]).toBe('2 ways (Zoe, Arjun) → €31 each');
  });
});

describe("T-741 round 2 (T-753): a guardian answers only inside the poster's refused list, and only for their own minors", () => {
  it('Barcelona bar, Crowley 14 (Dean): after Arjun\'s "rounds for me and crowley", Dean\'s "henry and crowley" and "me and crowley" do nothing; "arjun" is taken', async () => {
    const h = bcnMinor(true);
    const r = await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    for (const words of ['@trav henry and crowley', '@trav me and crowley', '@trav crowley']) {
      const x = await h.say('h_dean', words);
      // before (round 1): "henry and crowley" re-posted a card charging Henry
      expect(x.note ?? '').not.toMatch(/^receipt:/);
      for (const m of x.outbound.filter((o): o is OutboundMessage => !isReaction(o)))
        expect(m.text).not.toMatch(/Henry €/);
    }
    const ok = await h.say('h_dean', '@trav arjun');
    expect(ok.note).toBe('receipt:updated');
    await h.tap('h_arjun', only(ok).id, 'confirm');
    expect(sharesOf(expenses(h)[0]!)).toEqual({ mem_arjun: 6200 });
  });

  it('Crowley 14 (Dean) and Henry 15 (Chase): after "rounds for me, crowley and henry", Chase cannot answer for Crowley; Dean cannot answer for Henry', async () => {
    const h = bcnMinor(true);
    const henry = h.runtime.stores.group.members.get('mem_henry')!;
    h.runtime.stores.group.members.upsert({
      ...henry,
      birthDate: '2011-01-01',
      ageBand: 'under18',
      guardianMemberId: 'mem_chase',
    });
    const r = await h.say('h_arjun', '@trav rounds for me, crowley and henry', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    for (const [who, words] of [
      ['h_chase', '@trav arjun and crowley'],
      ['h_chase', '@trav arjun and henry'],
      ['h_chase', '@trav arjun, crowley and henry'],
      ['h_dean', '@trav arjun and crowley'],
      ['h_dean', '@trav arjun and henry'],
    ] as const) {
      const x = await h.say(who, words);
      expect(x.note ?? '').not.toMatch(/^receipt:/);
    }
    // the poster still answers
    const ok = await h.say('h_arjun', '@trav me and crowley');
    expect(ok.note).toBe('receipt:updated');
  });

  it('accepted: Dean\'s "arjun and crowley"', async () => {
    const h = bcnMinor(true);
    await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    const ok = await h.say('h_dean', '@trav arjun and crowley');
    expect(ok.note).toBe('receipt:updated');
    expect(only(ok).text.split('\n')[1]).toBe("Dean €31 (Crowley's share) · Arjun €31");
  });
});

describe('T-754 round 3: a refused list read by the caption roster reader keeps the other claims', () => {
  it('Barcelona Gat Blau, Crowley 14 (Dean): "rounds for me and crowley" beside "chase had the escalivada", answered "me and chase" ⇒ the escalivada on Chase, the rest 2 ways', async () => {
    const want = { mem_chase: 9800, mem_arjun: 8600 };
    for (const caption of [
      '@trav rounds for me and crowley, chase had the escalivada',
      '@trav dinner, chase had the escalivada, rounds for me and crowley',
      // the claim path (T-742) lands the same
      '@trav the rest for me and crowley, chase had the escalivada',
    ]) {
      const h = bcnMinor(true);
      const r = await h.say('h_arjun', caption, { attachments: photo('rcpt_bcn_gatblau') });
      await expectWhoIsInBlock(h, r);
      const ok = await h.say('h_arjun', '@trav me and chase');
      expect(ok.note).toBe('receipt:updated');
      await h.tap('h_arjun', only(ok).id, 'confirm');
      const e = expenses(h)[0]!;
      // before: 2 ways, €92 each
      expect(sharesOf(e)).toEqual(want);
      expect(claimedBy(e)).toContain('mem_chase');
      expect(drinkClaims(e).flat()).not.toContain('mem_crowley');
      expect(sumsToTotal(e, ORDER)).toBe(true);
    }
  });

  it('Turks and Caicos (family tab off): Mom "rounds for me and lily, dad had the snapper", answered "me and dad" ⇒ the snapper on Dad', async () => {
    const { member, post, say, flow, base, logged } = fixtureFlow(
      'turks-and-caicos',
      '2026-06-21T19:45:00-04:00',
      { familyTab: false },
    );
    const mom = member('mem_tci_mom');
    const r = await post(
      mom,
      'rcpt_tci_conch_corner',
      '@trav rounds for me and lily, dad had the snapper',
    );
    expect(r?.note).toBe('receipt:who_is_in');
    const ok = say(mom, '@trav me and dad');
    expect(ok?.note).toBe('receipt:updated');
    const card = ok!.drafts[0] as OutboundMessage;
    flow.answer({ ...base(mom), cardMessageId: card.id, intent: 'confirm' });
    const [e] = logged();
    const shares = tciShares(e!);
    // before: $71 / $71, the snapper claim lost
    expect(shares).not.toEqual({ mem_tci_mom: 7100, mem_tci_dad: 7100 });
    expect(Object.keys(shares).sort()).toEqual(['mem_tci_dad', 'mem_tci_mom']);
    expect(shares.mem_tci_dad! > shares.mem_tci_mom!).toBe(true);
    expect(claimedBy(e!)).toEqual(['mem_tci_dad']);
    expect(sumsToTotal(e!, TCI_ORDER)).toBe(true);
  });
});

describe("T-785: a confirmer's answer ends the guardian's turn", () => {
  it('Henry 15 with no guardian: after the poster answers "me, crowley and henry" (re-blocks on the uncovered share), Dean\'s "arjun and crowley" does nothing', async () => {
    const h = bcnMinor(true);
    const henry = h.runtime.stores.group.members.get('mem_henry')!;
    const { guardianMemberId: _g, ...rest } = henry;
    void _g;
    h.runtime.stores.group.members.upsert({ ...rest, birthDate: '2011-01-01', ageBand: 'under18' });
    const r = await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: photo('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    const again = await h.say('h_arjun', '@trav me, crowley and henry');
    expect(again.note).toBe('receipt:who_is_in');
    const x = await h.say('h_dean', '@trav arjun and crowley');
    // before: taken, the block cleared on Dean's word
    expect(x.note ?? '').not.toMatch(/^receipt:/);
    // the poster still answers
    const ok = await h.say('h_arjun', '@trav me and crowley');
    expect(ok.note).toBe('receipt:updated');
  });
});
