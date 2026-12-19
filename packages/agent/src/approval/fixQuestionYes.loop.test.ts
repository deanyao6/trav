/**
 * SC-37, SC-40, SC-41, SC-42 (D-090): yeses around an open fix question.
 *  - SC-37: the asker's "yes ok" (and other loose yeses) answers their own fix
 *    question through the usual checks, or gets the answer pointer; never silent.
 *  - SC-42: "yess", "y", "yup", "send it", "lets do it" while another member's
 *    fix question is in front get the on-card line a bare "yes" gets; nothing moves.
 *  - SC-40: the requester's addressed booking verb ("@trav book it") goes to the
 *    gate and ApprovalPolicy as before; a bare yes, 👍 off the card or an
 *    unaddressed "do it" is still blocked.
 *  - SC-41: another member's fix question still open but no longer Trav's latest
 *    line: a bare yes or no acts on neither (the on-card line); a reply or
 *    reaction on the card still books it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction, ledger } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { yesCollisionText } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import {
  CORRECTION_ANSWER_HINT_TEXT,
  CORRECTION_MERGED_TEXT,
  CORRECTION_QUESTION_TTL_MS,
} from '../ingest/correction.js';
import { isAddressedBookingVerb, looseYes, onCardReply } from './whitelist.js';

vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const COCKTAILS = '@trav 2 cocktails €24, me and chase';
const FIXED_28 = 'fixed: cocktails €24 → €28 on Dean';
const LOOSE = ['yess', 'y', 'yup', 'send it', 'lets do it'] as const;

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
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
async function merged(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(10_000);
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
function makeMinor(h: Harness): void {
  const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
  h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
}
async function chaseCard(h: Harness): Promise<string> {
  const card = lines(await at(h, 10_000, 'h_chase', RAZZMATAZZ_ASK)).find(
    (o) => o.card?.type === 'booking_proposal',
  );
  expect(card).toBeDefined();
  return card!.id;
}
async function deanFix(h: Harness): Promise<string> {
  expect((await at(h, 10_000, 'h_dean', COCKTAILS)).note).toBe('expense:logged');
  const q = await at(h, 10_000, 'h_dean', '@trav make it 28');
  expect(q.note).toBe('correction:confirm_amount');
  return lines(q)[0]!.id;
}
function expectBooked(h: Harness, why: string): void {
  expect(h.auditTypes(), why).toEqual(
    expect.arrayContaining(['policy.evaluated', 'approval.granted', 'booking.completed']),
  );
  expect(logged(h), why).toEqual(
    expect.arrayContaining([['Razzmatazz: Saturday club night', 9000]]),
  );
}
function expectCardPending(h: Harness, why: string): void {
  expect(cardMoves(h), why).toEqual([]);
  expect(
    h.pending().map((p) => p.status),
    why,
  ).toEqual(['pending']);
}

describe('whitelist helpers', () => {
  it('looseYes: the SC-37 / SC-42 shapes, never a whitelisted reply, a no, or a bare ok', () => {
    for (const t of [...LOOSE, 'yes ok', 'ok yes', 'yeah', 'Yesss!', "let's do it", 'yes yes'])
      expect(looseYes(t), t).toBe(true);
    for (const t of [
      'yes',
      'yep',
      'do it',
      'book it',
      'ok',
      'sure',
      'ok sure',
      'no',
      'yes but not me',
      'yes book dinner',
    ])
      expect(looseYes(t), t).toBe(false);
  });

  it('isAddressedBookingVerb: "@trav book it" / "trav, do it" only', () => {
    for (const t of [
      '@trav book it',
      '@trav do it',
      'trav, book it',
      '@trav yes book it',
      '@Trav do it!',
    ])
      expect(isAddressedBookingVerb(t), t).toBe(true);
    for (const t of [
      'book it',
      'do it',
      '@trav yes',
      '@trav 👍',
      '@trav approve',
      'yes @trav book it',
      '@trav book it for henry',
    ])
      expect(isAddressedBookingVerb(t), t).toBe(false);
  });
});

describe('SC-37: the asker\'s "yes ok" after their own fix question', () => {
  it.each(['yes ok', 'ok yes', 'yess', 'yup', 'send it', 'lets do it'])(
    'next message "%s": applies the fix through the usual checks',
    async (t) => {
      const h = harness();
      await deanFix(h);
      const r = await at(h, 10_000, 'h_dean', t);
      expect(text(r)).toBe(FIXED_28);
      expect(logged(h)).toEqual([['cocktails', 2800]]);
    },
  );

  it('quote-reply "yes ok" on the question applies it', async () => {
    const h = harness();
    const q = await deanFix(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    expect(text(await at(h, 10_000, 'h_dean', 'yes ok', q))).toBe(FIXED_28);
  });

  it('after a line in between: the answer pointer once, nothing changes, never silent', async () => {
    const h = harness();
    await deanFix(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    const r = await at(h, 10_000, 'h_dean', 'yes ok');
    expect(r.note).toBe('correction:answer_hint');
    expect(text(r)).toBe(CORRECTION_ANSWER_HINT_TEXT);
    expect(r.modelSources).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes ok'))).toBe(FIXED_28);
  });

  it('with his own card also open: the which-line, nothing booked, nothing changed', async () => {
    const h = harness();
    await at(h, 10_000, 'h_dean', RAZZMATAZZ_ASK);
    await deanFix(h);
    const r = await at(h, 10_000, 'h_dean', 'yes ok');
    expect(r.note).toBe('answer:which_question');
    expect(text(r)).toBe(yesCollisionText(true, false, false));
    expectCardPending(h, 'yes ok');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // "the change" then answers the fix, never the card
    expect(text(await at(h, 10_000, 'h_dean', 'the change'))).toBe(FIXED_28);
    expectCardPending(h, 'the change');
  });

  it('a merged "yes ok" is the merged line; nothing changes', async () => {
    const h = harness();
    await deanFix(h);
    const m = await merged(h, 'h_dean', 'yes ok');
    expect(m.note).toBe('correction:merged');
    expect(text(m)).toBe(CORRECTION_MERGED_TEXT);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it("another member's or a minor's \"yes ok\" never answers Dean's question", async () => {
    const h = harness();
    await deanFix(h);
    makeMinor(h);
    for (const who of ['h_chase', 'h_crowley']) await at(h, 10_000, who, 'yes ok');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
  });
});

describe("SC-42: loose yeses while another member's fix question is in front", () => {
  it.each(LOOSE)('Chase "%s": the on-card line a "yes" gets; nothing moves', async (t) => {
    const h = harness();
    await chaseCard(h);
    await deanFix(h);
    const yes = harness();
    await chaseCard(yes);
    await deanFix(yes);
    const base = await at(yes, 10_000, 'h_chase', 'yes');
    const r = await at(h, 10_000, 'h_chase', t);
    expect(r.note).toBe('correction:not_theirs_card');
    expect(text(r)).toBe(text(base));
    expect(text(r)).toBe(onCardReply('generic'));
    expect(r.modelSources).toEqual([]);
    expectCardPending(h, t);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // a second one right after Trav's pointer is no answer either
    expect((await at(h, 5_000, 'h_chase', t)).note).toBe('correction:not_theirs_card');
    expectCardPending(h, `${t} again`);
    // Dean's own question is untouched
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
    expectCardPending(h, `${t} then dean`);
  });

  it.each(LOOSE)('a minor\'s or a non-attendee\'s "%s" is quiet and moves nothing', async (t) => {
    const h = harness();
    await chaseCard(h);
    await deanFix(h);
    makeMinor(h);
    for (const who of ['h_crowley', 'h_henry']) {
      const r = await at(h, 10_000, who, t);
      expect(r.note, who).toBe('correction:not_theirs');
      expect(lines(r), who).toEqual([]);
      expect(r.modelSources, who).toEqual([]);
    }
    expectCardPending(h, t);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('a reply "yes" on his card still books it through the policy', async () => {
    const h = harness();
    const card = await chaseCard(h);
    await deanFix(h);
    await at(h, 10_000, 'h_chase', 'yup');
    await at(h, 10_000, 'h_chase', 'yes', card);
    expectBooked(h, 'reply on card');
  });
});

describe("SC-40: the requester's addressed booking verb with another member's fix question in front", () => {
  it.each(['@trav book it', '@trav do it', 'trav, book it', '@trav yes book it'])(
    '"%s" from Chase books his card through the gate and ApprovalPolicy, with audit rows',
    async (t) => {
      for (const cardFirst of [true, false]) {
        const h = harness();
        if (cardFirst) await chaseCard(h);
        await deanFix(h);
        if (!cardFirst) await chaseCard(h);
        if (!cardFirst) {
          // the card is newer: push Dean's question back in front
          await at(h, 10_000, 'h_dean', '@trav make it 28');
        }
        const r = await at(h, 10_000, 'h_chase', t);
        expect(r.note, t).toBe('approval:handled');
        expectBooked(h, t);
        // split among only the 5 on the card (Henry's sick): Henry owes nothing
        const henry = ledger
          .computeBalances(
            h.runtime.stores.group.expenses.listEntries(T),
            'EUR',
            BARCELONA.members.map((m) => m.memberId),
          )
          .find((b) => b.memberId === 'mem_henry');
        expect(henry?.net.amountMinor ?? 0, t).toBe(0);
        // Dean's fix question is still his
        expect(text(await at(h, 10_000, 'h_dean', '@trav yes')), t).toBe(FIXED_28);
      }
    },
  );

  it.each(['yes', 'no', '@trav yes', 'do it', 'book it', 'yup'])(
    'still blocked: Chase\'s "%s" (bare or unaddressed) gets the on-card line',
    async (t) => {
      const h = harness();
      await chaseCard(h);
      await deanFix(h);
      const r = await at(h, 10_000, 'h_chase', t);
      expect(r.note, t).toBe('correction:not_theirs_card');
      expectCardPending(h, t);
    },
  );

  it('a 👍 on Dean\'s fix question, or Chase\'s merged "@trav book it", moves nothing', async () => {
    const h = harness();
    await chaseCard(h);
    const q = await deanFix(h);
    h.clock.advanceMs(10_000);
    await h.react('h_chase', q, '👍');
    expectCardPending(h, '👍 on the question');
    const m = await merged(h, 'h_chase', '@trav book it');
    expect(m.note).not.toBe('approval:handled');
    expectCardPending(h, 'merged');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('never for a non-requester or a minor: "@trav book it" from Piotr, Henry or a minor books nothing', async () => {
    const h = harness();
    await chaseCard(h);
    await deanFix(h);
    makeMinor(h);
    for (const who of ['h_piotr', 'h_henry', 'h_crowley', 'h_arjun']) {
      const r = await at(h, 10_000, who, '@trav book it');
      expect(r.note, who).not.toBe('approval:handled');
    }
    expectCardPending(h, 'others');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('with no fix question open, "@trav book it" books as before (unchanged)', async () => {
    const h = harness();
    await chaseCard(h);
    await at(h, 10_000, 'h_dean', COCKTAILS);
    expect((await at(h, 10_000, 'h_chase', '@trav book it')).note).toBe('approval:handled');
    expectBooked(h, 'no fix');
  });
});

describe("SC-41: another member's fix question still open, no longer Trav's latest line", () => {
  async function setup(h: Harness): Promise<{ card: string; question: string }> {
    const card = await chaseCard(h);
    const question = await deanFix(h);
    // Trav answers someone else: the fix question is no longer Trav's latest line
    const other = await at(h, 10_000, 'h_piotr', '@trav what time is it in barcelona');
    expect(lines(other).length).toBeGreaterThan(0);
    return { card, question };
  }

  it.each([
    ['yes', 'generic'],
    ['no', 'decline'],
    ['yup', 'generic'],
  ] as const)('Chase\'s bare "%s": the on-card line, his card untouched', async (t, kind) => {
    const h = harness();
    await setup(h);
    const r = await at(h, 10_000, 'h_chase', t);
    expect(r.note).toBe('correction:not_theirs_card');
    expect(text(r)).toBe(onCardReply(kind));
    expect(r.modelSources).toEqual([]);
    expectCardPending(h, t);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
  });

  it('a reply "yes" or a 👍 on the card still books it', async () => {
    for (const how of ['reply', '👍']) {
      const h = harness();
      const { card } = await setup(h);
      if (how === 'reply') await at(h, 10_000, 'h_chase', 'yes', card);
      else {
        h.clock.advanceMs(10_000);
        await h.react('h_chase', card, '👍');
      }
      expectBooked(h, how);
    }
  });

  it('"@trav book it" from Chase books it (SC-40); from Henry or a minor, nothing is booked', async () => {
    const h = harness();
    await setup(h);
    expect((await at(h, 10_000, 'h_henry', '@trav book it')).note).not.toBe('approval:handled');
    expectCardPending(h, 'henry');
    expect((await at(h, 10_000, 'h_chase', '@trav book it')).note).toBe('approval:handled');
    expectBooked(h, 'chase');
    // a minor (made one after the card, so the gate's own refusal path runs): never a grant
    const m = harness();
    await setup(m);
    makeMinor(m);
    await at(m, 10_000, 'h_crowley', '@trav book it');
    expect(m.auditTypes()).not.toContain('approval.granted');
    expect(m.auditTypes().some((t) => t.startsWith('booking.'))).toBe(false);
  });

  it('a minor\'s bare "yes" is quiet as before and moves nothing', async () => {
    const h = harness();
    await setup(h);
    makeMinor(h);
    const r = await at(h, 10_000, 'h_crowley', 'yes');
    expect(lines(r)).toEqual([]);
    expectCardPending(h, 'minor');
  });

  it('once Dean answered his question, Chase\'s bare "yes" books his card as before', async () => {
    const h = harness();
    await setup(h);
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
    expect((await at(h, 10_000, 'h_chase', 'yes')).note).toBe('approval:handled');
    expectBooked(h, 'after the answer');
  });

  it('past the question\'s window, a bare "yes" on a fresh card books it as before', async () => {
    const h = harness();
    await deanFix(h);
    h.clock.advanceMs(CORRECTION_QUESTION_TTL_MS + 1_000);
    await chaseCard(h);
    expect((await at(h, 10_000, 'h_chase', 'yes')).note).toBe('approval:handled');
    expectBooked(h, 'expired');
  });

  it('with no fix question at all, a bare "yes" books as before', async () => {
    const h = harness();
    await chaseCard(h);
    await at(h, 10_000, 'h_dean', COCKTAILS);
    await at(h, 10_000, 'h_piotr', '@trav what time is it in barcelona');
    expect((await at(h, 10_000, 'h_chase', 'yes')).note).toBe('approval:handled');
    expectBooked(h, 'no fix');
  });
});

describe('SC-50: a reply on a re-ask line counts only for the question it asked', () => {
  const TAXI = '@trav i paid €30 for the taxi, split with chase';
  const tab = (h: Harness): [string, number][] =>
    logged(h).sort((a, b) => a[0].localeCompare(b[0]));
  const BEFORE: [string, number][] = [
    ['cocktails', 2400],
    ['taxi', 3000],
  ];
  /** Dean's cocktails question gets a pointer (or a merged line), then his taxi question replaces it. */
  async function replaced(
    via: 'pointer' | 'merged',
  ): Promise<{ h: Harness; oldLine: string; oldQuestion: string; newQuestion: string }> {
    const h = harness();
    await at(h, 10_000, 'h_dean', COCKTAILS);
    await at(h, 10_000, 'h_dean', TAXI);
    const q = await at(h, 10_000, 'h_dean', '@trav actually the cocktails were €2');
    expect(q.note).toBe('correction:confirm_amount');
    let oldLine: string;
    if (via === 'pointer') {
      await at(h, 10_000, 'h_chase', 'lol');
      const p = await at(h, 5 * 60_000, 'h_dean', 'yes');
      expect(p.note).toBe('correction:answer_hint');
      oldLine = lines(p)[0]!.id;
    } else {
      const m = await merged(h, 'h_dean', '@trav yes');
      expect(m.note).toBe('correction:merged');
      oldLine = lines(m)[0]!.id;
    }
    const n = await at(h, 10_000, 'h_dean', '@trav actually the taxi was €3');
    expect(n.note).toBe('correction:confirm_amount');
    expect(tab(h)).toEqual(BEFORE);
    return { h, oldLine, oldQuestion: lines(q)[0]!.id, newQuestion: lines(n)[0]!.id };
  }

  for (const via of ['pointer', 'merged'] as const)
    it.each(['yes', '@trav yes', 'yes ok', 'no'])(
      `a quote-reply "%s" on the old ${via} line applies nothing`,
      async (t) => {
        const { h, oldLine } = await replaced(via);
        const r = await at(h, 10_000, 'h_dean', t, oldLine);
        expect(text(r), t).not.toMatch(/^fixed:/);
        expect(r.note, t).not.toBe('correction:declined');
        expect(r.modelSources, t).toEqual([]);
        expect(tab(h), t).toEqual(BEFORE);
        // the taxi question is still open for Dean's own answer
        expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(
          'fixed: taxi €30 → €3 on Dean',
        );
      },
    );

  it('a quote-reply on the old question line itself applies nothing either', async () => {
    const { h, oldQuestion } = await replaced('pointer');
    for (const t of ['yes', '@trav yes']) await at(h, 10_000, 'h_dean', t, oldQuestion);
    expect(tab(h)).toEqual(BEFORE);
  });

  it('control: a quote-reply "yes" on the current question\'s pointer applies it', async () => {
    const { h } = await replaced('pointer');
    await at(h, 10_000, 'h_piotr', 'lol');
    const p = await at(h, 10_000, 'h_dean', 'yes');
    expect(p.note).toBe('correction:answer_hint');
    expect(text(await at(h, 10_000, 'h_dean', 'yes', lines(p)[0]!.id))).toBe(
      'fixed: taxi €30 → €3 on Dean',
    );
  });

  it('control: a quote-reply "yes" on the current question applies it', async () => {
    const { h, newQuestion } = await replaced('merged');
    expect(text(await at(h, 10_000, 'h_dean', 'yes', newQuestion))).toBe(
      'fixed: taxi €30 → €3 on Dean',
    );
  });

  it("an expired question's pointer no longer keeps another member's bare yes off the card", async () => {
    const h = harness();
    await chaseCard(h);
    await deanFix(h);
    await at(h, 10_000, 'h_piotr', 'lol');
    expect((await at(h, 10_000, 'h_dean', 'yes')).note).toBe('correction:answer_hint');
    expect((await at(h, 10_000, 'h_chase', 'yes')).note).toBe('correction:not_theirs_card');
    expect(text(await at(h, 10_000, 'h_dean', '@trav yes'))).toBe(FIXED_28);
    // Dean's question is answered: the pointer and the on-card line stand for nothing now
    expect((await at(h, 10_000, 'h_chase', 'yes')).note).toBe('approval:handled');
  });
});
