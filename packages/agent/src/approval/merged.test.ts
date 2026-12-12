/**
 * T-217 part 1 (D-048 §4): the relay's burst debounce joins a member's quick
 * messages into one event with `mergedMessageIds`. Joined text can read as an
 * exact approval nobody typed ("do" + "it" ⇒ "do it", "yes" + "please"), so a
 * merged event never approves by text and never picks an option: Trav asks
 * for one clear reply instead. A single "yes" still approves; a 👍 is never
 * merged; a merged "drop" + "it" still drops the card (it never spends).
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { DEFAULT_AUTO_BUY_CAP_MINOR, isReaction } from '@trav/core';
import type { InboundEvent, InboundMessage } from '@trav/adapters';
import { withInboundDebounce } from '@trav/adapters';
import type { TurnResult } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { isMergedBurst, normalizeApprovalEvent } from './events.js';
import { approvalCounts, MERGED_APPROVAL_TEXT } from './whitelist.js';

function texts(t: TurnResult): string[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
}

/** The flagship ask with auto-buy off: a pending card from Dean. */
async function withCard(): Promise<{ h: Harness; cardId: string }> {
  const h = harness();
  const turn = await h.say('h_dean', RAZZMATAZZ_ASK);
  const card = turn.outbound.find(
    (o): o is OutboundMessage => !isReaction(o) && o.card?.type === 'booking_proposal',
  );
  expect(card).toBeDefined();
  return { h, cardId: card!.id };
}

/** A member's burst as the debounce delivers it: the first id, text joined by line breaks, 2+ ids. */
async function merged(
  h: Harness,
  parts: readonly string[],
  opts: { readonly replyToMessageId?: string } = {},
): Promise<InboundMessage> {
  const first = await h.channel.injectMessage({
    from: 'h_dean',
    text: parts.join('\n'),
    ...(opts.replyToMessageId !== undefined ? { replyToMessageId: opts.replyToMessageId } : {}),
  });
  return { ...first, mergedMessageIds: parts.map((_, i) => `${first.messageId}_${String(i)}`) };
}

function grants(h: Harness): number {
  return h.auditTypes().filter((t) => t === 'approval.granted').length;
}

describe('T-217: a merged burst is never an exact text approval', () => {
  it.each([[['do', 'it']], [['yes', 'please']], [['yes', 'book it']], [['book', 'it']]])(
    '%j bare: no grant, nothing bought, one ask for a single clear reply',
    async (parts) => {
      const { h } = await withCard();
      const before = grants(h);
      const turn = await h.runtime.agent.handleInbound(await merged(h, parts));
      expect(texts(turn)).toEqual([MERGED_APPROVAL_TEXT]);
      expect(turn.note).toBe('approval:merged');
      expect(grants(h)).toBe(before);
      expect(h.tickets.purchaseCount()).toBe(0);
      expect(h.pending()).toHaveLength(1);
      const attempt = h
        .audit()
        .filter((e) => e.type === 'approval.invalid_attempt')
        .at(-1);
      expect(attempt?.payload).toMatchObject({ cause: 'not_whitelisted', merged: true });
    },
  );

  it('quote-replying the card: the same', async () => {
    const { h, cardId } = await withCard();
    const turn = await h.runtime.agent.handleInbound(
      await merged(h, ['yes', 'please'], { replyToMessageId: cardId }),
    );
    expect(texts(turn)).toEqual([MERGED_APPROVAL_TEXT]);
    expect(h.tickets.purchaseCount()).toBe(0);
  });

  it('then a single "yes" approves as always', async () => {
    const { h } = await withCard();
    await h.runtime.agent.handleInbound(await merged(h, ['do', 'it']));
    const yes = await h.say('h_dean', 'yes');
    expect(yes.note).toBe('approval:handled');
    expect(h.tickets.purchaseCount()).toBe(1);
  });

  it('a merged "drop" + "it" still drops the card (a decline never spends)', async () => {
    const { h } = await withCard();
    const turn = await h.runtime.agent.handleInbound(await merged(h, ['drop', 'it']));
    expect(turn.note).toBe('approval:handled');
    expect(h.pending()).toHaveLength(0);
    expect(h.tickets.purchaseCount()).toBe(0);
  });

  it('end to end through the debounce decorator: "do" then "it" 400 ms apart', async () => {
    const { h } = await withCard();
    const debounced = withInboundDebounce(h.channel, { clock: h.clock });
    const turns: Promise<TurnResult>[] = [];
    const seen: InboundEvent[] = [];
    debounced.onEvent((e) => {
      seen.push(e);
      turns.push(h.runtime.agent.handleInbound(e));
    });
    await h.channel.injectMessage({ from: 'h_dean', text: 'do' });
    h.clock.advanceMs(400);
    await h.channel.injectMessage({ from: 'h_dean', text: 'it' });
    h.clock.advanceMs(3_000);
    await debounced.tick();
    expect(seen).toHaveLength(1);
    expect(isMergedBurst(seen[0]!)).toBe(true);
    const [turn] = await Promise.all(turns);
    expect(texts(turn!)).toEqual([MERGED_APPROVAL_TEXT]);
    expect(h.tickets.purchaseCount()).toBe(0);
  });

  it('a merged "2" on a ticket options card is not a pick', async () => {
    const h = harness({ autoBuyCapMinor: DEFAULT_AUTO_BUY_CAP_MINOR });
    const turn = await h.say('h_dean', '@trav get the 6 of us barça tickets for sunday');
    const card = turn.outbound.find(
      (o): o is OutboundMessage => !isReaction(o) && o.card?.type === 'options',
    )!;
    expect(card).toBeDefined();
    const pick = await h.runtime.agent.handleInbound(
      await merged(h, ['option', '2'], { replyToMessageId: card.id }),
    );
    expect(pick.note).not.toMatch(/^pick:/);
    expect(h.tickets.purchaseCount()).toBe(0);
    expect(h.auditTypes()).not.toContain('booking.completed');
  });

  it('the whitelist and the normalizer refuse it on their own too', async () => {
    expect(approvalCounts({ via: 'text', intent: 'approve', text: 'do it', merged: true })).toBe(
      false,
    );
    expect(approvalCounts({ via: 'text', intent: 'approve', text: 'do it' })).toBe(true);
    // A tapback is never merged by the debounce, and the flag only reads text.
    expect(approvalCounts({ via: 'reaction', intent: 'approve', text: '', merged: true })).toBe(
      true,
    );
    const { h } = await withCard();
    const event = await merged(h, ['do', 'it']);
    const index = h.runtime.agent.pendingCards;
    const single: InboundMessage = { ...event, mergedMessageIds: [event.messageId] };
    expect(normalizeApprovalEvent(event, index, 'mem_dean', h.clock.now()).kind).toBe('none');
    // The same words as one message do read as an approval.
    const { mergedMessageIds: _ids, ...plain } = event;
    expect(normalizeApprovalEvent(plain, index, 'mem_dean', h.clock.now()).kind).toBe('event');
    expect(isMergedBurst(single)).toBe(false);
    expect(isMergedBurst(plain)).toBe(false);
    expect(isMergedBurst(event)).toBe(true);
  });
});
