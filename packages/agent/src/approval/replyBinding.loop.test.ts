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
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { yesCollisionText } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { CORRECTION_MERGED_TEXT } from '../ingest/correction.js';
import { nearMissReply, onCardReply } from './whitelist.js';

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
  it('every combination keeps the binding rules', { timeout: 180_000 }, async () => {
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
