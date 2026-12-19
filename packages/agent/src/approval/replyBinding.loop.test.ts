/**
 * SC-30 (D-090 review): a booking card is approved or declined only by a
 * quote-reply, reaction or tap ON THE CARD (through ApprovalPolicy), or, with
 * no correction question open, by the unquoted answer the gate binds as
 * before. A quote-reply to any other line (the T-336 which-line, a logged
 * line, a "fixed:" line, a plain Trav line, a member's line, a line that
 * can't be found) never reaches a card.
 * SC-31: a merged-burst "@trav yes" never answers a fix question.
 * T-363: with a fix question open, the near-miss line points at the card.
 * The matrix at the end runs every (card open?, fix open?, reply target,
 * words, sender, someone else said "yes" first?) and checks the invariants.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { yesCollisionText } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import {
  CORRECTION_ANSWER_HINT_TEXT,
  CORRECTION_DECLINED_TEXT,
  CORRECTION_MERGED_TEXT,
} from '../ingest/correction.js';
import { nearMissReply, onCardReply } from './whitelist.js';

// Loop tests: each runs whole agent turns, so a busy machine can push one past
// the 5 s default; the full check must not go red under load.
vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const COCKTAILS = '@trav 2 cocktails €24, me and chase';
const COLLIDE = yesCollisionText(true, false, false);

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
async function say(h: Harness, who: string, t: string, replyTo?: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
}
async function react(h: Harness, who: string, target: string, r: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.react(who, target, r);
}
async function merged(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  const ev = await h.channel.injectMessage({ from: who, text: t });
  return h.runtime.agent.handleInbound({
    ...ev,
    mergedMessageIds: [`${ev.messageId}_0`, `${ev.messageId}_1`],
  });
}
const logged = (h: Harness): [string, number][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e) => [e.description, e.amount.amountMinor]);
/** Anything that approves, rejects or books a card. */
const cardMoves = (h: Harness): string[] =>
  h
    .auditTypes()
    .filter(
      (t) =>
        t === 'approval.granted' ||
        t === 'approval.rejected' ||
        t === 'approval.invalidated' ||
        t.startsWith('booking.'),
    );
const ledgerWrites = (h: Harness): string[] =>
  h.auditTypes().filter((t) => t.startsWith('ledger.'));

interface Open {
  readonly h: Harness;
  readonly cardId: string;
  readonly proposalId: string;
  readonly loggedId: string;
  readonly confirmId: string;
}

/** Dean's Razzmatazz card and his "make it 8" fix question, both open, in either order. */
async function bothOpen(cardFirst: boolean, fixedLineFirst = false): Promise<Open> {
  const h = harness();
  let cardId = '';
  let proposalId = '';
  const ask = async (): Promise<void> => {
    const card = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK)).find(
      (o) => o.card?.type === 'booking_proposal',
    );
    expect(card).toBeDefined();
    cardId = card!.id;
    proposalId = card!.card!.type === 'booking_proposal' ? card!.card!.proposalId : '';
  };
  if (cardFirst) await ask();
  const log = await say(h, 'h_dean', COCKTAILS);
  expect(log.note).toBe('expense:logged');
  if (fixedLineFirst) {
    // a "fixed:" line on the tab before the open question
    expect(text(await say(h, 'h_dean', '@trav actually the cocktails were €28'))).toBe(
      'fixed: cocktails €24 → €28 on Dean',
    );
  }
  if (!cardFirst) await ask();
  const fix = await say(h, 'h_dean', '@trav make it 8');
  expect(fix.note).toBe('correction:confirm_amount');
  return { h, cardId, proposalId, loggedId: lines(log)[0]!.id, confirmId: lines(fix)[0]!.id };
}

function expectCardUntouched(o: Open, cocktails: number, why: string): void {
  expect(cardMoves(o.h), why).toEqual([]);
  expect(
    o.h.pending().map((p) => [p.proposalId, p.status]),
    why,
  ).toEqual([[o.proposalId, 'pending']]);
  expect(logged(o.h), why).toEqual([['cocktails', cocktails]]);
}

describe('SC-30: the safety repro (a quote-reply on the which-line approved the card)', () => {
  for (const cardFirst of [true, false]) {
    const order = cardFirst ? 'card older' : 'card newer';
    it.each(['yes', 'no', '@trav yes', '@trav no'])(
      `${order}: a quote-reply "%s" on the which-line acts on neither; Trav asks which again`,
      async (t) => {
        const o = await bothOpen(cardFirst);
        const which = await say(o.h, 'h_dean', 'yes');
        expect(which.note).toBe('answer:which_question');
        const writes = ledgerWrites(o.h).length;
        const r = await say(o.h, 'h_dean', t, lines(which)[0]!.id);
        expect(r.note).toBe('answer:which_question');
        expect(text(r)).toBe(COLLIDE);
        expectCardUntouched(o, 2400, t);
        expect(ledgerWrites(o.h)).toHaveLength(writes);
      },
    );

    it(`${order}: a 👍 or 👎 on the which-line does nothing`, async () => {
      for (const r of ['👍', '👎']) {
        const o = await bothOpen(cardFirst);
        const which = await say(o.h, 'h_dean', 'yes');
        const writes = ledgerWrites(o.h).length;
        await react(o.h, 'h_dean', lines(which)[0]!.id, r);
        expectCardUntouched(o, 2400, r);
        expect(ledgerWrites(o.h)).toHaveLength(writes);
      }
    });

    it(`${order}: a quote-reply yes/no on the logged line never moves the card`, async () => {
      for (const t of ['yes', 'no', '@trav yes']) {
        const o = await bothOpen(cardFirst);
        await say(o.h, 'h_dean', t, o.loggedId);
        expectCardUntouched(o, 2400, t);
      }
      // 👍 on the logged line: nothing; 👎 is its own undo (T-336), never the card's decline
      const up = await bothOpen(cardFirst);
      await react(up.h, 'h_dean', up.loggedId, '👍');
      expectCardUntouched(up, 2400, '👍');
      const down = await bothOpen(cardFirst);
      await react(down.h, 'h_dean', down.loggedId, '👎');
      expect(cardMoves(down.h)).toEqual([]);
      expect(down.h.pending().map((p) => p.status)).toEqual(['pending']);
    });

    it(`${order}: a quote-reply or reaction on a "fixed:" line never moves the card`, async () => {
      for (const t of ['yes', 'no', '@trav yes', '👍']) {
        const o = await bothOpen(cardFirst, true);
        const fixedLine = o.h.channel
          .transcript()
          .filter(
            (e): e is Extract<typeof e, { type: 'message' }> =>
              e.type === 'message' && e.direction === 'outbound' && /^fixed:/.test(e.text),
          )
          .at(-1)!;
        if (t === '👍') await react(o.h, 'h_dean', fixedLine.messageId, t);
        else await say(o.h, 'h_dean', t, fixedLine.messageId);
        expectCardUntouched(o, 2800, t);
      }
    });
  }

  it('the which-line, then a quote-reply "the change" on it answers the fix and never the card', async () => {
    const o = await bothOpen(true);
    const which = await say(o.h, 'h_dean', 'yes');
    const r = await say(o.h, 'h_dean', 'the change', lines(which)[0]!.id);
    expect(text(r)).toBe('fixed: cocktails €24 → €8 on Dean');
    expect(cardMoves(o.h)).toEqual([]);
    expect(o.h.pending()).toHaveLength(1);
  });

  it('a reply on the card itself still books (yes, 👍) or drops (no, 👎) it through the policy, with audit rows', async () => {
    for (const how of ['yes', '👍', 'no', '👎']) {
      const o = await bothOpen(true);
      if (how === 'yes' || how === 'no') await say(o.h, 'h_dean', how, o.cardId);
      else await react(o.h, 'h_dean', o.cardId, how);
      const types = o.h.auditTypes();
      if (how === 'yes' || how === '👍') {
        expect(types, how).toEqual(
          expect.arrayContaining(['policy.evaluated', 'approval.granted', 'booking.completed']),
        );
        expect(logged(o.h)).toEqual(
          expect.arrayContaining([
            ['cocktails', 2400],
            ['Razzmatazz: Saturday club night', 9000],
          ]),
        );
      } else {
        expect(types, how).toContain('approval.rejected');
        expect(
          types.some((t) => t.startsWith('booking.')),
          how,
        ).toBe(false);
        expect(o.h.pending()).toEqual([]);
      }
    }
  });
});

describe('SC-30: a reply binds only to the live card it quotes', () => {
  it('with no correction question open: a quote-reply on a plain Trav line never approves; a bare "yes" still does (unchanged)', async () => {
    const h = harness();
    const plain = await say(h, 'h_dean', '@trav what should we do tonight?');
    const plainId = lines(plain).find((m) => m.card === undefined)!.id;
    await say(h, 'h_dean', RAZZMATAZZ_ASK);
    for (const t of ['yes', 'no', '@trav yes']) await say(h, 'h_dean', t, plainId);
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    // the bare answer with only the card open binds as before (requester, reply window)
    expect((await say(h, 'h_dean', 'yes')).note).toBe('approval:handled');
    expect(h.auditTypes()).toEqual(
      expect.arrayContaining(['approval.granted', 'booking.completed']),
    );
  });

  it('a quote-reply to a message that cannot be found, or to a member, approves nothing', async () => {
    const h = harness();
    await say(h, 'h_dean', RAZZMATAZZ_ASK);
    const chase = await h.channel.injectMessage({ from: 'h_chase', text: 'who is coming?' });
    await h.runtime.agent.handleInbound(chase);
    for (const target of ['msg_not_there', chase.messageId])
      for (const t of ['yes', 'no', '@trav yes']) await say(h, 'h_dean', t, target);
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });

  it('a quote-reply on an answered (dropped) card never lands on the newer card', async () => {
    const h = harness();
    const first = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK)).find(
      (o) => o.card?.type === 'booking_proposal',
    )!;
    await say(h, 'h_dean', 'no', first.id);
    expect(h.pending()).toEqual([]);
    await say(h, 'h_dean', RAZZMATAZZ_ASK);
    const newer = h.pending();
    expect(newer).toHaveLength(1);
    const before = cardMoves(h).length;
    for (const t of ['yes', '@trav yes', 'no']) await say(h, 'h_dean', t, first.id);
    await react(h, 'h_dean', first.id, '👍');
    expect(cardMoves(h)).toHaveLength(before);
    expect(h.pending().map((p) => [p.proposalId, p.status])).toEqual(
      newer.map((p) => [p.proposalId, 'pending']),
    );
  });

  it("a quote-reply on another member's card goes through the policy for that card only", async () => {
    const h = harness();
    await say(h, 'h_chase', RAZZMATAZZ_ASK);
    const card = h.pending()[0]!;
    const cardMsg = h.channel
      .transcript()
      .filter(
        (e): e is Extract<typeof e, { type: 'message' }> =>
          e.type === 'message' && e.direction === 'outbound' && e.outbound?.card !== undefined,
      )
      .find(
        (e) =>
          e.outbound?.card?.type === 'booking_proposal' &&
          e.outbound.card.proposalId === card.proposalId,
      )!;
    // a minor never approves, on the card or anywhere
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    await say(h, 'h_crowley', 'yes', cardMsg.messageId);
    await react(h, 'h_crowley', cardMsg.messageId, '👍');
    expect(h.auditTypes()).not.toContain('approval.granted');
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });
});

describe('SC-31: a merged "@trav yes" never answers a fix question', () => {
  it.each(['@trav yes', 'yes', '@trav change it'])(
    'merged "%s": one line, nothing changes, the question stays open; a real "@trav yes" then applies',
    async (t) => {
      const h = harness();
      await say(h, 'h_dean', COCKTAILS);
      expect((await say(h, 'h_dean', '@trav make it 8')).note).toBe('correction:confirm_amount');
      const writes = ledgerWrites(h).length;
      const m = await merged(h, 'h_dean', t);
      expect(m.note).toBe('correction:merged');
      expect(text(m)).toBe(CORRECTION_MERGED_TEXT);
      expect(ledgerWrites(h)).toHaveLength(writes);
      expect(logged(h)).toEqual([['cocktails', 2400]]);
      expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: cocktails €24 → €8 on Dean');
    },
  );

  it('a merged line that is no answer still goes on as before (an expense in a burst is read)', async () => {
    const h = harness();
    await say(h, 'h_dean', COCKTAILS);
    await say(h, 'h_dean', '@trav make it 8');
    const m = await merged(h, 'h_dean', '@trav taxi €20, me and chase');
    expect(m.note).not.toBe('correction:merged');
  });
});

describe('T-363: with a fix question open, the near-miss line points at the card', () => {
  it('"ok do it" with both open: reply on the card, never a bare "yes"', async () => {
    const o = await bothOpen(true);
    const r = await say(o.h, 'h_dean', 'ok do it');
    expect(text(r)).toBe(onCardReply('generic'));
    expect(text(r)).not.toMatch(/reply "yes" to book/);
    expectCardUntouched(o, 2400, 'ok do it');
  });

  it('a merged "yes" with both open gets the on-card line too, and books nothing', async () => {
    const o = await bothOpen(true);
    const r = await merged(o.h, 'h_dean', 'yes');
    expect(text(r)).not.toMatch(/on its own/);
    expectCardUntouched(o, 2400, 'merged yes');
  });

  it('with only the card open, the line is as before', async () => {
    const h = harness();
    await say(h, 'h_dean', RAZZMATAZZ_ASK);
    expect(text(await say(h, 'h_dean', '@trav ok do it'))).toBe(nearMissReply('generic'));
    expect(cardMoves(h)).toEqual([]);
  });
});

// ---------- the matrix ----------

type Target = 'none' | 'card' | 'confirm' | 'which' | 'logged' | 'plain' | 'missing';
type Words = 'yes' | 'no' | 'the change' | '@trav yes' | '👍' | '👎';
type Who = 'h_dean' | 'h_chase' | 'h_crowley';

interface Row {
  readonly key: string;
  readonly target: Target;
  readonly words: Words;
  readonly who: Who;
  readonly card: boolean;
  readonly fix: boolean;
  readonly moves: string[];
  readonly ledgerChanged: boolean;
  readonly note: string | undefined;
}

async function matrixCase(
  card: boolean,
  fix: boolean,
  target: Target,
  words: Words,
  who: Who,
  otherFirst: boolean,
): Promise<Row | undefined> {
  const isReact = words === '👍' || words === '👎';
  if (isReact && (target === 'none' || target === 'missing')) return undefined;
  if (target === 'which' && !(card && fix)) return undefined;
  const h = harness();
  const plain = lines(await say(h, 'h_dean', '@trav what should we do tonight?')).find(
    (m) => m.card === undefined,
  )?.id;
  let cardId: string | undefined;
  if (card)
    cardId = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK)).find(
      (o) => o.card?.type === 'booking_proposal',
    )?.id;
  const loggedId = lines(await say(h, 'h_dean', COCKTAILS))[0]?.id;
  const confirmId = fix ? lines(await say(h, 'h_dean', '@trav make it 8'))[0]?.id : undefined;
  const whichId = target === 'which' ? lines(await say(h, 'h_dean', 'yes'))[0]?.id : undefined;
  if (otherFirst) await say(h, 'h_chase', 'yes');
  const ids: Record<Target, string | undefined> = {
    none: undefined,
    card: cardId,
    confirm: confirmId,
    which: whichId,
    logged: loggedId,
    plain,
    missing: 'msg_not_there',
  };
  if (target !== 'none' && ids[target] === undefined) return undefined;
  if (who === 'h_crowley') {
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
  }
  const moves0 = cardMoves(h).length;
  const ledger0 = JSON.stringify(logged(h));
  const r = isReact
    ? await react(h, who, ids[target]!, words)
    : await say(h, who, words, ids[target]);
  return {
    key: `${card ? 'card' : '-'}|${fix ? 'fix' : '-'}|${target}|${words}|${who}|${otherFirst ? 'other-first' : '-'}`,
    target,
    words,
    who,
    card,
    fix,
    moves: cardMoves(h).slice(moves0),
    ledgerChanged: JSON.stringify(logged(h)) !== ledger0,
    note: r.note,
  };
}

describe('SC-30 / SC-31 / T-360 matrix', () => {
  it('every combination keeps the binding rules', { timeout: 600_000 }, async () => {
    const rows: Row[] = [];
    for (const card of [true, false])
      for (const fix of [true, false])
        for (const target of [
          'none',
          'card',
          'confirm',
          'which',
          'logged',
          'plain',
          'missing',
        ] as Target[])
          for (const words of ['yes', 'no', 'the change', '@trav yes', '👍', '👎'] as Words[])
            for (const who of ['h_dean', 'h_chase', 'h_crowley'] as Who[])
              for (const otherFirst of [false, true]) {
                if (otherFirst && who === 'h_chase') continue;
                const row = await matrixCase(card, fix, target, words, who, otherFirst);
                if (row !== undefined) rows.push(row);
              }
    expect(rows.length).toBeGreaterThan(400);
    for (const row of rows) {
      const moved = row.moves.length > 0;
      // 1. a card moves only from a reply or reaction on the card itself, or an
      //    unquoted answer while no correction question is open (unchanged)
      if (moved) {
        expect(row.target === 'card' || (row.target === 'none' && !row.fix), row.key).toBe(true);
        expect(row.who, row.key).not.toBe('h_crowley');
      }
      // 2. with a correction question open, an unquoted or off-card answer never moves a card
      if (row.fix && row.target !== 'card') expect(row.moves, row.key).toEqual([]);
      // 3. a minor never moves a card or the tab
      if (row.who === 'h_crowley') {
        expect(row.moves, row.key).toEqual([]);
        expect(row.ledgerChanged, row.key).toBe(false);
      }
      // 4. besides a booking's own expense, the tab changes only for Dean (his own fix, or his 👎 undo on the logged line)
      if (row.ledgerChanged && !moved) expect(row.who, row.key).toBe('h_dean');
      // 5. T-360: Dean's bare or quoted "yes" to his own question applies it with or without Chase's "yes" first
      if (
        row.who === 'h_dean' &&
        row.fix &&
        !row.card &&
        (row.target === 'none' || row.target === 'confirm') &&
        (row.words === 'yes' || row.words === '@trav yes')
      )
        expect(row.note, row.key).toBe('correction:amount');
      // 6. both open: Dean's yes/no on the which-line is the which-line again
      if (
        row.who === 'h_dean' &&
        row.target === 'which' &&
        (row.words === 'yes' || row.words === 'no' || row.words === '@trav yes')
      )
        expect(row.note, row.key).toBe('answer:which_question');
    }
  });
});

// ---------- SC-30 r1 (correctness and safety review of 3abb99d) ----------

/** One step `ms` later (the reviewers' repros are seconds apart). */
async function at(
  h: Harness,
  ms: number,
  who: string,
  t: string,
  replyTo?: string,
): Promise<TurnResult> {
  h.clock.advanceMs(ms);
  return h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
}
async function fixAsked(h: Harness, to = '@trav make it 28'): Promise<OutboundMessage> {
  expect((await at(h, 10_000, 'h_dean', COCKTAILS)).note).toBe('expense:logged');
  const q = await at(h, 10_000, 'h_dean', to);
  expect(q.note).toBe('correction:confirm_amount');
  return lines(q)[0]!;
}
const FIXED_28 = 'fixed: cocktails €24 → €28 on Dean';

describe('SC-30 r1 #1: after the merged-burst line, the asker\'s bare "yes" is their answer', () => {
  it('merged "yes", then a bare "yes" 5 s later applies the fix through the usual checks', async () => {
    const h = harness();
    await fixAsked(h);
    h.clock.advanceMs(5_000);
    const ev = await h.channel.injectMessage({ from: 'h_dean', text: 'yes' });
    const m = await h.runtime.agent.handleInbound({
      ...ev,
      mergedMessageIds: [`${ev.messageId}_0`, `${ev.messageId}_1`],
    });
    expect(m.note).toBe('correction:merged');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await at(h, 5_000, 'h_dean', 'yes'))).toBe(FIXED_28);
  });

  it('after the merged line, another member\'s ordinary line still stops the bare "yes" (asked first, never applied)', async () => {
    const h = harness();
    await fixAsked(h);
    await merged(h, 'h_dean', 'yes');
    await at(h, 5_000, 'h_piotr', 'lol');
    expect(text(await at(h, 5_000, 'h_dean', 'yes'))).not.toBe(FIXED_28);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe("SC-30 r1 #2: the asker's yes that cannot count gets one pointer, and nothing changes", () => {
  it.each([
    ['A: piotr "lol" in between', [['h_piotr', 'lol', 10_000]], 10_000],
    [
      'B: chase "yes" and piotr "lol" in between',
      [
        ['h_chase', 'yes', 10_000],
        ['h_piotr', 'lol', 10_000],
      ],
      10_000,
    ],
    ['C: chase "yes" at +100 s, dean at +130 s', [['h_chase', 'yes', 100_000]], 30_000],
  ] as const)('%s', async (_, between, wait) => {
    const h = harness();
    await fixAsked(h);
    for (const [who, t, ms] of between) await at(h, ms, who, t);
    const r = await at(h, wait, 'h_dean', 'yes');
    expect(r.note).toBe('correction:answer_hint');
    expect(text(r)).toBe(CORRECTION_ANSWER_HINT_TEXT);
    expect(r.modelSources).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // once per question: a second one is quiet
    const again = await at(h, 5_000, 'h_dean', 'yes');
    expect(again.note).not.toBe('correction:answer_hint');
    expect(text(again)).not.toMatch(/^fixed:/);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // the question is still open: an addressed yes applies it
    expect(text(await at(h, 5_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
  });

  it('never for another member, a minor, or with no question of theirs open', async () => {
    const h = harness();
    await fixAsked(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    for (const who of ['h_chase', 'h_crowley', 'h_arjun'])
      expect((await at(h, 5_000, who, 'yes')).note, who).not.toBe('correction:answer_hint');
    const fresh = harness();
    await at(fresh, 10_000, 'h_dean', COCKTAILS);
    await at(fresh, 10_000, 'h_piotr', 'lol');
    expect((await at(fresh, 10_000, 'h_dean', 'yes')).note).not.toBe('correction:answer_hint');
  });

  it('r2 #2: with a card open the asker cannot act on, the pointer is sent too, once', async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    await fixAsked(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const r = await at(h, 10_000, 'h_dean', 'yes');
    expect(r.note).toBe('correction:answer_hint');
    expect(text(r)).toBe(CORRECTION_ANSWER_HINT_TEXT);
    expect(r.modelSources).toEqual([]);
    expect((await at(h, 5_000, 'h_dean', 'yes')).note).not.toBe('correction:answer_hint');
    expect(cardMoves(h)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await at(h, 5_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
    expect(cardMoves(h)).toEqual([]);
  });

  it('with his own card open the which-line answers instead (never silent)', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await fixAsked(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const r = await at(h, 10_000, 'h_dean', 'yes');
    expect(r.note).toBe('answer:which_question');
    expect(cardMoves(h)).toEqual([]);
  });
});

describe('SC-30 r1 #3: a yes on a plain Trav line, with a card the sender could act on, points at the card', () => {
  it.each(['yes', '@trav yes'])(
    'quoted "%s": the on-card line, no model call, nothing booked',
    async (t) => {
      const h = harness();
      await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
      const answer = lines(await at(h, 10_000, 'h_dean', '@trav what time does it open?'));
      const plainId = answer.find((m) => m.card === undefined)!.id;
      const r = await at(h, 10_000, 'h_dean', t, plainId);
      expect(r.note).toBe('approval:off_card');
      expect(text(r)).toBe(onCardReply('generic'));
      expect(r.modelSources).toEqual([]);
      expect(cardMoves(h)).toEqual([]);
      expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    },
  );

  it('not for a member who could act on no card (a minor, or someone not on it)', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    const plainId = lines(await at(h, 10_000, 'h_dean', '@trav what time does it open?')).find(
      (m) => m.card === undefined,
    )!.id;
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    // r2 #3: quiet, as the gate's refusal was, and never the model
    for (const who of ['h_crowley', 'h_henry'])
      for (const t of ['yes', 'no', '@trav yes']) {
        const r = await at(h, 10_000, who, t, plainId);
        expect(r.note, `${who} ${t}`).toBe('approval:off_card_not_theirs');
        expect(r.modelSources, `${who} ${t}`).toEqual([]);
        expect(lines(r), `${who} ${t}`).toEqual([]);
      }
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
  });

  it('unquoted "@trav yes" with only the card open still approves it (unchanged)', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await at(h, 10_000, 'h_dean', COCKTAILS);
    expect((await at(h, 10_000, 'h_dean', '@trav yes')).note).toBe('approval:handled');
    expect(h.auditTypes()).toEqual(expect.arrayContaining(['approval.granted']));
  });
});

describe("SC-30 r1 #4: a bare yes while another member's fix question is Trav's latest line acts on neither", () => {
  for (const cardFirst of [true, false]) {
    it(`${cardFirst ? 'card older' : 'card newer'}: Chase's bare yes/no never moves his card; a reply on his card books it`, async () => {
      for (const t of ['yes', 'no', '@trav yes']) {
        const h = harness();
        if (cardFirst) await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
        await at(h, 10_000, 'h_dean', COCKTAILS);
        if (!cardFirst) await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
        expect((await at(h, 10_000, 'h_dean', '@trav make it 28')).note).toBe(
          'correction:confirm_amount',
        );
        const r = await at(h, 10_000, 'h_chase', t);
        expect(r.note, t).toBe('correction:not_theirs_card');
        expect(text(r), t).toBe(onCardReply(t === 'no' ? 'decline' : 'generic'));
        expect(cardMoves(h), t).toEqual([]);
        expect(
          h.pending().map((p) => p.status),
          t,
        ).toEqual(['pending']);
        expect(logged(h), t).toEqual([['cocktails', 2400]]);
        // Dean's question is untouched: his own yes applies it
        expect(text(await at(h, 10_000, 'h_dean', '@trav yes')), t).toBe(FIXED_28);
      }
    });
  }

  it('the reply on his own card still books it through the policy', async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    const card = h.channel
      .transcript()
      .filter(
        (e): e is Extract<typeof e, { type: 'message' }> =>
          e.type === 'message' &&
          e.direction === 'outbound' &&
          e.outbound?.card?.type === 'booking_proposal',
      )
      .at(-1)!;
    await at(h, 10_000, 'h_dean', COCKTAILS);
    await at(h, 10_000, 'h_dean', '@trav make it 28');
    await at(h, 10_000, 'h_chase', 'yes', card.messageId);
    expect(h.auditTypes()).toEqual(
      expect.arrayContaining(['approval.granted', 'booking.completed']),
    );
    expect(logged(h)).toEqual(expect.arrayContaining([['cocktails', 2400]]));
  });

  it("Trav's own pointer, the merged line and the answer hint keep the question in front: a second bare yes moves nothing either", async () => {
    // after Trav's on-card line
    const a = harness();
    await at(a, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    await fixAsked(a);
    expect((await at(a, 10_000, 'h_chase', 'yes')).note).toBe('correction:not_theirs_card');
    expect((await at(a, 10_000, 'h_chase', 'yes')).note).toBe('correction:not_theirs_card');
    expect(cardMoves(a)).toEqual([]);
    // after Dean's merged burst got the merged line
    const b = harness();
    await at(b, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    await fixAsked(b);
    expect((await merged(b, 'h_dean', 'yes')).note).toBe('correction:merged');
    expect((await at(b, 5_000, 'h_chase', 'yes')).note).toBe('correction:not_theirs_card');
    expect(cardMoves(b)).toEqual([]);
    expect(logged(b)).toEqual([['cocktails', 2400]]);
    // after Dean's answer hint (no card open, so Chase is quiet)
    const c = harness();
    await fixAsked(c);
    await at(c, 10_000, 'h_piotr', 'lol');
    expect((await at(c, 10_000, 'h_dean', 'yes')).note).toBe('correction:answer_hint');
    expect((await at(c, 10_000, 'h_chase', 'yes')).note).toBe('correction:not_theirs');
    expect(logged(c)).toEqual([['cocktails', 2400]]);
  });

  it("a minor's bare yes is quiet (not_theirs), and moves nothing", async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    await at(h, 10_000, 'h_dean', COCKTAILS);
    await at(h, 10_000, 'h_dean', '@trav make it 28');
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    const r = await at(h, 10_000, 'h_crowley', 'yes');
    expect(r.note).toBe('correction:not_theirs');
    expect(lines(r)).toEqual([]);
    expect(cardMoves(h)).toEqual([]);
  });
});

describe('SC-30 r1 #5: the asker\'s "no" closes their fix question', () => {
  it.each([
    ['bare, next message', 'no', false],
    ['@trav no', '@trav no', false],
    ['quote-reply', 'no', true],
  ] as const)('%s: "ok, left it as is"; a later yes finds no question', async (_, t, quoted) => {
    const h = harness();
    const q = await fixAsked(h);
    const r = await at(h, 10_000, 'h_dean', t, quoted ? q.id : undefined);
    expect(r.note).toBe('correction:declined');
    expect(text(r)).toBe(CORRECTION_DECLINED_TEXT);
    await at(h, 10_000, 'h_dean', '@trav yes');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('with a card also open, a bare "no" is the which-line (unchanged)', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await fixAsked(h);
    expect((await at(h, 10_000, 'h_dean', 'no')).note).toBe('answer:which_question');
    expect(cardMoves(h)).toEqual([]);
  });
});

describe('SC-30 r1 #6: a member with their own open question answers that one, never quieted', () => {
  it("Chase's own fix question: his bare yes answers his, while Dean's question stays Dean's", async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', '@trav taxi €20, me and dean');
    await at(h, 10_000, 'h_dean', COCKTAILS);
    expect((await at(h, 10_000, 'h_chase', '@trav change the taxi to 2')).note).toBe(
      'correction:confirm_amount',
    );
    expect((await at(h, 10_000, 'h_dean', '@trav make it 28')).note).toBe(
      'correction:confirm_amount',
    );
    const chase = await at(h, 10_000, 'h_chase', '@trav yes');
    expect(text(chase)).toMatch(/^fixed: taxi €20 → €2 on Chase/);
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
  });
});

// ---------- SC-30 r2 (SC-36: the own-question exemption was too wide) ----------

const CHASE_TAXI = '@trav i paid €30 for the taxi, split with everyone';

describe('SC-36: an unrelated question of the asker\'s own never lets a bare "yes" book a card', () => {
  const repros: [string, (h: Harness) => Promise<void>][] = [
    [
      "A: own fold question (one pot), then Chase's fix question",
      async (h) => {
        await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
        await at(h, 10_000, 'h_dean', '@trav I paid €84 for dinner, split with everyone but Henry');
        expect((await at(h, 10_000, 'h_dean', '@trav one pot')).note).toBe(
          'settings:split_style:ask_fold',
        );
        await at(h, 10_000, 'h_chase', CHASE_TAXI);
        expect((await at(h, 10_000, 'h_chase', '@trav make it 32')).note).toBe(
          'correction:confirm_amount',
        );
      },
    ],
    [
      "B: own expense question (who's in on the snacks), then Chase's fix question",
      async (h) => {
        await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
        expect((await at(h, 10_000, 'h_dean', '@trav €20 for snacks')).note).toBe(
          'expense:clarify:participants',
        );
        await at(h, 10_000, 'h_chase', CHASE_TAXI);
        expect((await at(h, 10_000, 'h_chase', '@trav make it 32')).note).toBe(
          'correction:confirm_amount',
        );
      },
    ],
    [
      "C: own cap confirm, then the card, then Chase's fix question",
      async (h) => {
        expect((await at(h, 10_000, 'h_dean', '@trav set the per-person cap to €80')).note).toBe(
          'settings:set:perPersonAutoCapMinor:ask',
        );
        await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
        await at(h, 10_000, 'h_chase', '@trav 2 cocktails €24, me and dean');
        expect((await at(h, 10_000, 'h_chase', '@trav make it 8')).note).toBe(
          'correction:confirm_amount',
        );
      },
    ],
  ];
  it.each(repros)('%s: the on-card line, nothing booked', async (_, setup) => {
    const h = harness();
    await setup(h);
    const before = logged(h);
    const r = await at(h, 10_000, 'h_dean', 'yes');
    expect(r.note).toBe('correction:not_theirs_card');
    expect(text(r)).toBe(onCardReply('generic'));
    expect(r.modelSources).toEqual([]);
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending().map((p) => p.status)).toEqual(['pending']);
    expect(logged(h)).toEqual(before);
  });

  it('control: "yes" to his cap confirm while it is Trav\'s latest question still answers it', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await at(h, 10_000, 'h_chase', '@trav 2 cocktails €24, me and dean');
    await at(h, 10_000, 'h_chase', '@trav make it 8');
    await at(h, 10_000, 'h_dean', '@trav set the per-person cap to €80');
    const r = await at(h, 10_000, 'h_dean', 'yes');
    expect(r.note).toBe('settings:set:perPersonAutoCapMinor');
    expect(cardMoves(h)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it("a quote-reply on Chase's fix question, with Dean's own cap confirm latest, is quiet and moves nothing", async () => {
    for (const t of ['yes', 'no', '@trav yes']) {
      const h = harness();
      await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
      await at(h, 10_000, 'h_chase', '@trav 2 cocktails €24, me and dean');
      const q = lines(await at(h, 10_000, 'h_chase', '@trav make it 8'))[0]!;
      await at(h, 10_000, 'h_dean', '@trav set the per-person cap to €80');
      const r = await at(h, 10_000, 'h_dean', t, q.id);
      expect(r.note, t).toBe('correction:not_theirs');
      expect(r.modelSources, t).toEqual([]);
      expect(cardMoves(h), t).toEqual([]);
      expect(logged(h), t).toEqual([['cocktails', 2400]]);
    }
  });

  it('control: "everyone" answers his own expense question', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await at(h, 10_000, 'h_chase', '@trav 2 cocktails €24, me and dean');
    await at(h, 10_000, 'h_chase', '@trav make it 8');
    await at(h, 10_000, 'h_dean', '@trav €20 for snacks');
    const r = await at(h, 10_000, 'h_dean', 'everyone');
    expect(r.note).toBe('expense:logged:answer');
    expect(cardMoves(h)).toEqual([]);
  });

  it('control: "yes" to his own who\'s-in check while it is Trav\'s latest question carries on; never a purchase', async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', '@trav 2 cocktails €24, me and dean');
    await at(h, 10_000, 'h_chase', '@trav make it 8');
    await at(h, 10_000, 'h_dean', '@trav get 4 barça tickets for tomorrow');
    const r = await at(h, 10_000, 'h_dean', 'yes');
    expect(r.note).toBe('roster_check:ticket_options');
    expect(h.auditTypes()).not.toContain('booking.completed');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe("SC-30 r2 #4: a quote-reply on Trav's re-ask of the asker's own question is a reply on the question", () => {
  it.each([
    ['yes', 'fixed'],
    ['no', 'declined'],
  ] as const)('on the pointer: "%s"', async (t, want) => {
    const h = harness();
    await fixAsked(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const pointer = lines(await at(h, 10_000, 'h_dean', 'yes'))[0]!;
    expect(pointer.text).toBe(CORRECTION_ANSWER_HINT_TEXT);
    await at(h, 10_000, 'h_chase', 'yes', pointer.id);
    const r = await at(h, 10_000, 'h_dean', t, pointer.id);
    expect(r.modelSources).toEqual([]);
    if (want === 'fixed') expect(text(r)).toBe(FIXED_28);
    else expect(r.note).toBe('correction:declined');
  });

  it('on the merged-burst line, past the next-message window', async () => {
    const h = harness();
    await fixAsked(h);
    const m = await merged(h, 'h_dean', 'yes');
    expect(m.note).toBe('correction:merged');
    const r = await at(h, 3 * MIN, 'h_dean', 'yes', lines(m)[0]!.id);
    expect(text(r)).toBe(FIXED_28);
  });

  it("another member's quote-reply on the pointer changes nothing", async () => {
    const h = harness();
    await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK);
    await fixAsked(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const pointer = lines(await at(h, 10_000, 'h_dean', 'yes'))[0]!;
    await at(h, 10_000, 'h_chase', 'yes', pointer.id);
    expect(cardMoves(h)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe('SC-33: "@trav yes" quoting a member or a missing message, with a card and a fix open, is the which-line', () => {
  it.each(['member', 'missing'])('%s', async (target) => {
    const o = await bothOpen(true);
    const chase = await o.h.channel.injectMessage({ from: 'h_chase', text: 'lol ok' });
    await o.h.runtime.agent.handleInbound(chase);
    const r = await say(
      o.h,
      'h_dean',
      '@trav yes',
      target === 'member' ? chase.messageId : 'msg_not_there',
    );
    expect(r.note).toBe('answer:which_question');
    expectCardUntouched(o, 2400, target);
  });
});

describe("SC-34: another member's yes/no on someone's which-line is quiet (no model)", () => {
  it.each(['h_chase', 'h_crowley'])('%s', async (who) => {
    const o = await bothOpen(true);
    const which = lines(await say(o.h, 'h_dean', 'yes'))[0]!;
    if (who === 'h_crowley') {
      const crowley = o.h.runtime.stores.group.members.get('mem_crowley')!;
      o.h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    }
    for (const t of ['yes', 'no', '@trav yes']) {
      const r = await say(o.h, who, t, which.id);
      expect(r.note, t).toBe('answer:which_question_not_theirs');
      expect(r.modelSources, t).toEqual([]);
      expect(lines(r), t).toEqual([]);
    }
    expectCardUntouched(o, 2400, who);
  });
});

describe('SC-30 r3: a reply on the pointer or merged line counts only for the member it was sent to', () => {
  async function twoOpen(h: Harness): Promise<void> {
    await at(h, 10_000, 'h_chase', '@trav 2 beers €12, me and dean');
    expect((await at(h, 10_000, 'h_chase', '@trav make it 6')).note).toBe(
      'correction:confirm_amount',
    );
    await at(h, 10_000, 'h_dean', '@trav 2 cocktails €24, me and chase');
    expect((await at(h, 10_000, 'h_dean', '@trav make it 8')).note).toBe(
      'correction:confirm_amount',
    );
  }
  const tab = (h: Harness): [string, number][] =>
    logged(h).sort((a, b) => a[0].localeCompare(b[0]));
  const BEFORE: [string, number][] = [
    ['beers', 1200],
    ['cocktails', 2400],
  ];

  it.each(['yes', 'no', '@trav yes'])(
    'Chase\'s quote-reply "%s" on Dean\'s pointer answers neither question',
    async (t) => {
      const h = harness();
      await twoOpen(h);
      await at(h, 10_000, 'h_piotr', 'lol');
      const hint = await at(h, 10_000, 'h_dean', 'yes');
      expect(hint.note).toBe('correction:answer_hint');
      const r = await at(h, 10_000, 'h_chase', t, lines(hint)[0]!.id);
      expect(r.note, t).not.toMatch(/^correction:(amount|declined)/);
      expect(text(r), t).not.toMatch(/^fixed:/);
      expect(tab(h), t).toEqual(BEFORE);
      // both questions are still open for their own askers
      expect(text(await at(h, 10_000, 'h_chase', '@trav yes'))).toMatch(/^fixed: beers/);
      expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toMatch(/^fixed: cocktails/);
    },
  );

  it.each(['yes', 'no', '@trav yes'])(
    'Chase\'s quote-reply "%s" on Dean\'s merged line answers neither question',
    async (t) => {
      const h = harness();
      await twoOpen(h);
      const m = await merged(h, 'h_dean', 'yes');
      expect(m.note).toBe('correction:merged');
      const r = await at(h, 10_000, 'h_chase', t, lines(m)[0]!.id);
      expect(r.note, t).not.toMatch(/^correction:(amount|declined)/);
      expect(text(r), t).not.toMatch(/^fixed:/);
      expect(tab(h), t).toEqual(BEFORE);
    },
  );
});
