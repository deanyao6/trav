/**
 * Seam (a), stack-batch-1219d (SAFETY §2.7.1 E, T-500): the emergency number line never waits
 * behind outbound pacing. It is sent `urgent: true`, so the real `withOutboundPacing` treats it as
 * a record at critical priority, and it does not take the turn's direct-answer credit: the line
 * after it (the expense restate in the window, the turn's own answer outside it) carries that
 * credit and goes out too. A line with no ratio room at all (`ratioAllowance: 0`,
 * `maxSendToReceiveRatio: 0`) is how these tests show nothing waits.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Activity, Group, Member, OutboundMessage, SimulatedClock, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import {
  createSimulatorChannel,
  withOutboundPacing,
  type OutboundPacingOptions,
} from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import { LEDGER_RESTATE_TEXT, type TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { essentialsFor, urgentLine } from './index.js';
import { AMOUNT_THEN_TROUBLE } from './urgentLines.testkit.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const TCI = JSON.parse(
  readFileSync(join(ROOT, 'fixtures', 'groups', 'turks-and-caicos.json'), 'utf8'),
) as GroupFixture;
const NUMBER = urgentLine(essentialsFor('TC')!)!;
const MODEL = "on it. tell me what's going on and i'll help";
/** No ratio room at all: only records and the turn's one direct answer may go. */
const NO_ROOM: Partial<OutboundPacingOptions> = { ratioAllowance: 0, maxSendToReceiveRatio: 0 };

vi.setConfig({ testTimeout: 20_000 });

function chatModel(clock: SimulatedClock): ModelClient {
  const inner = offlineModel(clock);
  return {
    mode: 'live',
    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      const base = {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live' as const,
        scriptKey: 'x',
      };
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.jsonSchema !== undefined || !/^(?:group|dm)_chat/u.test(req.systemPromptId))
        return inner.complete(req);
      const last = JSON.stringify(req.messages.at(-1) ?? '');
      return {
        ...base,
        text: /coco bar/u.test(last) ? 'coco is fun' : MODEL,
        toolCalls: [],
      };
    },
    classify: (req) => inner.classify(req),
  };
}

function world(pacing: Partial<OutboundPacingOptions>) {
  const fx = TCI;
  const clock = createSimulatedClock('2026-06-22T19:00:00-04:00');
  const ids = createDeterministicIdGenerator('urgentpace');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of fx.activities) stores.group.trips.upsertActivity(a);
  const sim = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: fx.group.conversationId,
        participants: fx.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const paced = withOutboundPacing(sim, { clock, ...pacing });
  const check = familyCheckStandIn(chatModel(clock), 'no');
  const runtime = createTravRuntime({
    channel: paced,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    familyCheckTimeoutMs: 50,
  });
  /** What reached the wire (the simulator behind pacing), group lane. */
  const wire = (): string[] =>
    sim
      .transcript()
      .filter((e) => e.direction === 'outbound' && 'text' in e && e.lane === 'group')
      .map((e) => String((e as { text: unknown }).text));
  return {
    clock,
    paced,
    wire,
    async say(from: string, text: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(await sim.injectMessage({ from, text }));
    },
    /** A plain group line straight into the paced channel (fills the day's slots). */
    async direct(text: string, extra: Partial<OutboundMessage> = {}) {
      return paced.sendGroup(fx.group.conversationId, {
        id: ids.next('msg'),
        groupId: fx.group.groupId,
        to: { kind: 'group' },
        text,
        ...extra,
      } as OutboundMessage);
    },
  };
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));

describe('seam (a): the number line never waits behind pacing', () => {
  it.each(AMOUNT_THEN_TROUBLE)(
    'in the window, %j: the number line and the restate both go, nothing queued',
    async (line) => {
      const w = world(NO_ROOM);
      // the window: Dean's bar ask is held (the model text never goes), 30 s ago
      await w.say('h_dean', '@trav is coco bar any good?');
      w.clock.advanceMs(30_000);
      const before = w.wire().length;
      const t = await w.say('h_mom', `@trav ${line}`);
      expect(w.wire().slice(before)).toEqual([NUMBER, LEDGER_RESTATE_TEXT]);
      expect(w.paced.queue()).toEqual([]);
      const [num, restate] = msgs(t);
      expect(num?.urgent).toBe(true);
      expect(num?.answersInbound).toBeUndefined();
      // the restate is not marked urgent: it goes as the turn's direct answer
      expect(restate?.urgent).toBeUndefined();
      expect(restate?.answersInbound).toBeDefined();
    },
  );

  it('outside the window, "sos, did you take the taxi off?": the number line and the answer both go', async () => {
    const w = world(NO_ROOM);
    const t = await w.say('h_mom', '@trav sos, did you take the taxi off?');
    const out = w.wire();
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(NUMBER);
    expect(out[1]).not.toBe(NUMBER);
    expect(w.paced.queue()).toEqual([]);
    const [num, answer] = msgs(t);
    expect(num?.urgent).toBe(true);
    expect(answer?.urgent).toBeUndefined();
    expect(answer?.answersInbound).toBeDefined();
  });

  it("goes when the day's ordinary slots are used up; a proactive line still waits", async () => {
    // 6 a day, the last 3 kept for critical messages: 3 ordinary sends fill the day
    const w = world({ maxSendsPerDay: 6, criticalReserve: 3 });
    for (const n of [1, 2, 3]) expect((await w.direct(`line ${n}`)).ok).toBe(true);
    expect(w.paced.stats().sentInDay).toBe(3);
    const before = w.wire().length;
    await w.say('h_mom', '@trav sos');
    expect(w.wire().slice(before)[0]).toBe(NUMBER);
    expect(w.paced.stats().sentInDay).toBe(4);
    // the turn's ordinary answer waits for the day like any other line (it carries the credit)
    expect(w.paced.queue().map((q) => [q.priority, q.record])).toEqual([['normal', true]]);
    // a proactive line is still held at the cap, behind it, at low priority
    const r = await w.direct('morning! recap at 10', { proactive: true });
    expect(r.ok && r.value.queued).toBe(true);
    expect(w.wire()).not.toContain('morning! recap at 10');
    expect(w.paced.queue().map((q) => [q.priority, q.record])).toEqual([
      ['normal', true],
      ['low', false],
    ]);
  });
});
