/**
 * T-276 r3 (A1/A3): the answer to Trav's place question on the Turks and
 * Caicos fixture (city Providenciales, Mom, Dad, Dean, Lily 14: a family-mode
 * group). Bare names like "provo" and "chalk sound" are places only by the
 * trip's own data (T-245's fares table), so they are tested here, through the
 * real runtime, against the same runtime with `placeAnswers: 'off'`.
 *
 * No network, no live model: the stand-in reports itself as live only so the
 * web search gate can be observed. `TRAV_OFFLINE=1` safe.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import { answersPlaceQuestion } from '../followUp.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { MAPS_SEARCH_BASE } from '../places/maps.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { WEB_SEARCH_OFF } from './index.js';
import { tripPlaceNames } from './placeAnswerOwner.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;

const NOW: IsoDateTime = '2026-06-22T16:00:00-04:00';
const ASK = '@trav where can we go for conch fritters near the sunset place?';
const QUESTION = 'which sunset spot do you mean, out west or up on the north shore?';
const PLACES = '[map: Da Conch Shack, Blue Hills, restaurant]\nda conch shack, right on the sand';

interface Run {
  readonly chats: CompletionRequest[];
  readonly turns: unknown[];
  readonly requests: string;
}

/** Dean asks, Trav asks which spot, Dean answers `answer` 30 s later. */
async function run(answer: string, off: boolean): Promise<Run> {
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('t276tci');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(TCI.group);
  for (const m of TCI.members) stores.group.members.upsert(m);
  stores.group.trips.create(TCI.trip);
  for (const a of TCI.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: TCI.group.conversationId,
        participants: TCI.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const inner = offlineModel(clock);
  const chats: CompletionRequest[] = [];
  const completions: CompletionRequest[] = [];
  const replies = [QUESTION, PLACES];
  const model: ModelClient = {
    mode: 'live',
    async complete(req): Promise<CompletionResponse> {
      completions.push(req);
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
      if (req.jsonSchema !== undefined || req.systemPromptId !== 'group_chat_v1')
        return inner.complete(req);
      const n = chats.length;
      chats.push(req);
      return { ...base, text: replies[Math.min(n, replies.length - 1)]!, toolCalls: [] };
    },
    classify: (req) => inner.classify(req),
  };
  const check = familyCheckStandIn(model, 'no');
  const dir = mkdtempSync(join(tmpdir(), 'trav-t276tci-'));
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    webSearch: { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl') },
    providers: {
      tickets: createMockTickets({
        clock,
        ids,
        inventory: loadTicketInventory('turks-and-caicos'),
      }),
    },
    familyCheckTimeoutMs: 50,
    ...(off ? { placeAnswers: 'off' as const } : {}),
  });
  const turns: unknown[] = [];
  for (const text of [ASK, answer]) {
    const turn = await runtime.agent.handleInbound(
      await channel.injectMessage({ from: 'h_dean', text }),
    );
    turns.push({
      note: turn.note,
      silent: turn.silent,
      out: turn.outbound.map((x) => (isReaction(x) ? ['reaction', x] : [x.to, x.text])),
    });
    clock.advanceMs(30_000);
  }
  return { chats, turns, requests: JSON.stringify(completions) };
}

/** r3 (A3): must still inherit on a Turks and Caicos trip. */
const MUST_INHERIT = [
  'grace bay',
  'near the resort',
  'long bay side',
  'somewhere on the north shore',
  'the one by the marina',
  'provo',
  'idk, maybe near turtle cove',
  'either',
  'the one near the lighthouse',
  'north - towards praia das macas.',
  'chalk sound',
  'the north side tho',
  'by the water',
  'anywhere in town',
];

describe('T-276 r3 on the Turks and Caicos trip (family mode, city Providenciales)', () => {
  it('the fixture is what this file assumes', async () => {
    expect(TCI.trip.city).toBe('Providenciales');
    expect(TCI.trip.countryCode).toBe('TC');
    const first = await run('provo', false);
    // Trav asked, and the ask itself searched
    expect(JSON.stringify(first.turns[0])).toContain(QUESTION);
    expect(first.chats[0]!.webSearch).toBeDefined();
  });

  it.each(MUST_INHERIT)('%j gets the search turn and its maps link', async (answer) => {
    const on = await run(answer, false);
    expect(on.chats[1]!.webSearch).toBeDefined();
    expect((on.turns[1] as { note: string }).note).toBe('model:places');
    const out = JSON.stringify(on.turns[1]);
    expect(out).toContain(MAPS_SEARCH_BASE);
    expect(out).toContain('da conch shack, right on the sand');
    const off = await run(answer, true);
    expect(off.chats[1]!.webSearch).toBeUndefined();
  });

  it('"provo" and "chalk sound" are places only by the trip data (T-245 fares table)', () => {
    const known = tripPlaceNames({
      city: TCI.trip.city,
      countryCode: TCI.trip.countryCode,
      activities: TCI.activities,
    });
    for (const line of ['provo', 'chalk sound']) {
      expect(answersPlaceQuestion(line, ASK, QUESTION, ['Dean'], known), line).toBe(true);
      expect(answersPlaceQuestion(line, ASK, QUESTION, ['Dean']), line).toBe(false);
    }
  });

  // known misses, pinned: a statement naming a place keeps the reply-window turn
  // r3 (A1): no evidence, or a member's name, keeps it too
  it.each([
    "we're staying in grace bay",
    "it's near the airport",
    'brb',
    'lily',
    'Lily and Sam',
    'pass',
    'beach vibes',
  ])('%j: byte-identical to the hook off', async (answer) => {
    const on = await run(answer, false);
    const off = await run(answer, true);
    expect(on.turns).toEqual(off.turns);
    expect(on.requests).toBe(off.requests);
  });
});
