/**
 * T-500 (QA checkpoint 2026-12-19 run 6, bcnLive6 DBG): in a 6-person group the
 * opening burst (the "logged:" line, two payment-app asks and six preferences
 * DMs) used up the T-071 send-to-receive allowance, so the third expense was
 * logged but its "logged:" line waited until another member wrote; neither
 * waiting nor the clock released it.
 *
 * Offline, on the simulator channel behind the real `withOutboundPacing`
 * (the live server's composition), with a fake clock. Members' lines go
 * through the paced channel's events, so the ratio counts them as on the line.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import type { OutboundPacingOptions, TranscriptMessage } from '@trav/adapters';
import { createSimulatorChannel, withOutboundPacing } from '@trav/adapters';
import { createTravRuntime } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const NAMES = ['Dean', 'Chase', 'Henry', 'Piotr', 'Arjun', 'Crowley'] as const;
type Name = (typeof NAMES)[number];
const HANDLE = Object.fromEntries(
  NAMES.map((n, i) => [n, `+155555503${String(20 + i)}`]),
) as Record<Name, string>;
const CHAT = 'iMessage;+;chat-t500';

function world(pacing: Partial<OutboundPacingOptions> = {}) {
  const groups = parseGroupsFile({
    groups: [
      {
        groupId: 'grp_t500',
        name: 'bcn boys',
        chatId: CHAT,
        currency: 'EUR',
        morningTime: '10:00',
        allAdults: true,
        members: NAMES.map((name, i) => ({
          memberId: `mem_t500_${name.toLowerCase()}`,
          name,
          addresses: [HANDLE[name]],
          role: i === 0 ? 'lead' : 'member',
        })),
        trip: {
          tripId: 'trip_t500',
          name: 'bcn boys',
          city: 'Barcelona',
          countryCode: 'ES',
          timeZone: 'Europe/Madrid',
          startDate: '2026-12-17',
          endDate: '2026-12-21',
          splitStyle: 'friends',
        },
      },
    ],
  });
  const clock = createSimulatedClock('2026-12-19T12:00:00Z');
  const sim = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: CHAT,
        participants: NAMES.map((n) => ({ handle: HANDLE[n], displayName: n })),
      },
    ],
  });
  // The live server's pacing (apps/server/src/server.ts), defaults unless the test says.
  const paced = withOutboundPacing(sim, { clock, ...pacing });
  const runtime = createTravRuntime({
    channel: paced,
    clock,
    ids: createDeterministicIdGenerator('t500'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t500-')) },
    seed: 'none',
    voice: 'strict',
    subscribe: true,
  });
  provisionGroups(runtime.stores, groups, clock.now());
  const outbound = (): TranscriptMessage[] =>
    sim
      .transcript()
      .filter((e): e is TranscriptMessage => e.type === 'message' && e.direction === 'outbound');
  const group = (): string[] =>
    outbound()
      .filter((m) => m.lane === 'group')
      .map((m) => m.text);
  return {
    clock,
    paced,
    outbound,
    group,
    /** One member line 30 s after the last; returns what Trav sent during the turn. */
    async say(who: Name, text: string): Promise<TranscriptMessage[]> {
      clock.advanceMs(30_000);
      const before = outbound().length;
      await sim.injectMessage({ from: HANDLE[who], text });
      return outbound().slice(before);
    },
  };
}

const groupTexts = (sent: readonly TranscriptMessage[]): string[] =>
  sent.filter((m) => m.lane === 'group').map((m) => m.text);

describe('T-500: the opening burst never holds a ledger line', () => {
  it('six members, three quick expenses: each "logged:" line goes out in its own turn, once, in order', async () => {
    const w = world();
    const t1 = await w.say('Dean', '@trav 2 cocktails €24, me and chase');
    expect(groupTexts(t1)).toEqual([expect.stringMatching(/^logged: €24 cocktails on Dean/)]);
    // The burst: two payment-app asks and six preferences DMs went out with it.
    expect(t1.filter((m) => m.lane === 'dm')).toHaveLength(8);
    const t2 = await w.say('Dean', '@trav i paid €30 for the taxi, split with chase');
    expect(groupTexts(t2)).toEqual([expect.stringMatching(/^logged: €30 taxi on Dean/)]);
    // The ratio allowance (10 in 24 h with 2 member lines) is used up here.
    expect(w.paced.stats()).toMatchObject({ sentInRatioWindow: 10, ratioLimit: 10 });

    const t3 = await w.say('Dean', '@trav 2 beers €8, me and piotr');
    // Before T-500 this turn sent nothing until Henry wrote.
    expect(groupTexts(t3)).toEqual([expect.stringMatching(/^logged: €8 beers on Dean/)]);
    expect(w.group()).toEqual([
      expect.stringMatching(/^logged: €24 cocktails/),
      expect.stringMatching(/^logged: €30 taxi/),
      expect.stringMatching(/^logged: €8 beers/),
    ]);
    // Piotr's payment-app ask is not a ledger line: it waits for the ratio.
    const held = w.paced.queue();
    expect(held).toEqual([expect.objectContaining({ lane: 'dm', record: false })]);
    w.clock.advanceMs(60_000);
    await w.paced.tick();
    expect(w.paced.queue()).toHaveLength(1);

    // The next member line raises the limit: Piotr's ask goes, once; "nice" gets no reply.
    const t4 = await w.say('Henry', 'nice');
    expect(t4.map((m) => m.messageId)).toEqual([held[0]!.messageId]);
    expect(t4[0]!.dmName).toBe('Piotr');
    expect(w.paced.queue()).toEqual([]);

    const ids = w.outbound().map((m) => m.messageId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(w.group().filter((t) => t.startsWith('logged: €8 beers'))).toHaveLength(1);
  });

  it('under a strict ratio the tab, "what do i owe" and undo still answer at once; model text waits', async () => {
    // One send per member line: every turn after the burst is over the ratio.
    const w = world({ maxSendToReceiveRatio: 1 });
    await w.say('Dean', '@trav 2 cocktails €24, me and chase');
    await w.say('Dean', '@trav i paid €30 for the taxi, split with chase');
    expect(groupTexts(await w.say('Dean', '@trav 2 beers €8, me and piotr'))).toEqual([
      expect.stringMatching(/^logged: €8 beers/),
    ]);
    expect(groupTexts(await w.say('Dean', '@trav whats the tab'))).toEqual([
      expect.stringMatching(/^running tab, €62 so far/),
    ]);
    expect(groupTexts(await w.say('Dean', '@trav how much do i owe'))).toEqual([
      expect.stringMatching(/^you're owed €31/),
    ]);
    expect(groupTexts(await w.say('Dean', 'undo'))).toEqual([
      "undone: €8 beers on Dean, it's off the tab",
    ]);
    // A chat answer is not a ledger line: the ratio holds it.
    expect(groupTexts(await w.say('Chase', '@trav where should we eat tonight?'))).toEqual([]);
    const s = w.paced.stats();
    expect(s.sentInRatioWindow).toBeGreaterThan(s.ratioLimit);
    expect(w.paced.queue().some((q) => q.lane === 'group' && !q.record)).toBe(true);
    // Members keep talking; the held answer goes out once there is room, once.
    for (const who of ['Henry', 'Arjun', 'Crowley', 'Piotr', 'Henry', 'Arjun'] as const) {
      await w.say(who, 'ok');
    }
    expect(w.group().filter((t) => t.startsWith('dinner ideas'))).toHaveLength(0);
    for (let i = 0; i < 6; i++) await w.say('Crowley', 'lol');
    expect(w.group().filter((t) => t.startsWith('dinner ideas'))).toHaveLength(1);
    const ids = w.outbound().map((m) => m.messageId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
