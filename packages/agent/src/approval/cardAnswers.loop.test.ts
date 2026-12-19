/**
 * T-382: answers to a booking card that used to get no line. The requester's
 * unaddressed "ok do it" / "go for it" gets the near-miss question (never a
 * booking); an addressed "@trav yes" from a member whose 👍 would count gets
 * one pointer at the card. Nobody new may approve; one purchase at most.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { nearMissReply, onCardReply } from './whitelist.js';

vi.setConfig({ testTimeout: 30_000 });

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
async function at(h: Harness, who: string, t: string, replyTo?: string): Promise<TurnResult> {
  h.clock.advanceMs(10_000);
  return h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
}
const bookings = (h: Harness): number =>
  h.auditTypes().filter((t) => t === 'booking.completed').length;
const grants = (h: Harness): number =>
  h.auditTypes().filter((t) => t === 'approval.granted').length;
async function card(h: Harness): Promise<string> {
  const c = lines(await at(h, 'h_dean', RAZZMATAZZ_ASK)).find(
    (o) => o.card?.type === 'booking_proposal',
  );
  expect(c).toBeDefined();
  return c!.id;
}

describe('T-382: the requester\'s "ok do it" / "go for it" with only the card open', () => {
  it.each(['ok do it', 'go for it', 'ok go for it'])(
    '"%s": the near-miss line, nothing booked',
    async (t) => {
      const h = harness();
      await card(h);
      const r = await at(h, 'h_dean', t);
      expect(text(r)).toBe(nearMissReply('generic'));
      expect(r.modelSources).toEqual([]);
      expect(bookings(h)).toBe(0);
      expect(h.pending().map((p) => p.status)).toEqual(['pending']);
      // the exact reply still books, once
      await at(h, 'h_dean', 'do it');
      expect(bookings(h)).toBe(1);
      await at(h, 'h_dean', 'do it');
      expect(bookings(h)).toBe(1);
    },
  );

  it('from anyone else, unaddressed, it stays quiet', async () => {
    const h = harness();
    await card(h);
    for (const who of ['h_chase', 'h_henry']) {
      const r = await at(h, who, 'ok do it');
      expect(lines(r), who).toEqual([]);
    }
    expect(bookings(h)).toBe(0);
  });
});

describe('T-382: an addressed "@trav yes" from a member whose 👍 counts', () => {
  it('Chase gets one pointer at the card; his 👍 then books it', async () => {
    const h = harness();
    const c = await card(h);
    const r = await at(h, 'h_chase', '@trav yes');
    expect(r.note).toBe('approval:point_to_card');
    expect(text(r)).toBe(onCardReply('generic'));
    expect(grants(h)).toBe(0);
    // once per card
    expect(lines(await at(h, 'h_chase', '@trav book it'))).toEqual([]);
    expect(grants(h)).toBe(0);
    h.clock.advanceMs(10_000);
    await h.react('h_chase', c, '👍');
    expect(bookings(h)).toBe(1);
  });

  it('never for Henry (not on the card), a minor, or a bare unaddressed "yes"', async () => {
    const h = harness();
    await card(h);
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    expect(lines(await at(h, 'h_henry', '@trav yes'))).toEqual([]);
    expect(lines(await at(h, 'h_crowley', '@trav yes'))).toEqual([]);
    expect(lines(await at(h, 'h_chase', 'yes'))).toEqual([]);
    expect(grants(h)).toBe(0);
  });
});
