/**
 * SC-60 r1 #1 (SAFETY §2.7.1 E "Urgent first"): outside a held venue ask's window the number line
 * is high precision. Everyday lines that carry an urgent-sounding word ("lost my sunglasses",
 * "where is henry", "the police museum is cool", "hospital de sant pau tour?") never get
 * "if it's urgent, call …" in front of the answer, in the adult Barcelona group (the flagship),
 * the Turks and Caicos family group and the adult Lisbon group, in the group and in a DM.
 * Through the real loop (`createTravRuntime`, strict voice, offline), with a stand-in chat
 * model that answers every line.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, SimulatedClock, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { urgentAsk } from './urgent.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const load = (name: string): GroupFixture =>
  JSON.parse(
    readFileSync(join(ROOT, 'fixtures', 'groups', `${name}.json`), 'utf8'),
  ) as GroupFixture;

/** Review r1 #3: everyday lines a member might send any evening of a trip. */
const EVERYDAY: readonly string[] = [
  "i'm scared of heights",
  'lost my sunglasses',
  'lost my phone charger',
  'lost my hat',
  'hurt my back surfing',
  'missing the beach already',
  'doctor who marathon tonight?',
  'the bill hurt',
  "i'm scared of the octopus dish",
  'scared of flying tomorrow',
  'lost at cards again',
  'help with the bill?',
  'police were nice',
  "we're lost, which way to the beach?",
  'urgent: dinner at 8 or 9?',
  'emergency snack run',
  'any doctor fish spa?',
  'lost my voice',
  'accident prone lol',
  'help!! which tapas bar',
  'sick sunset',
  'i lost my bet with henry',
  'the beach was a fire',
  'smoke-free hotel?',
  'stolen goods market?',
  'fire drill at the hotel lol',
  'henry fell for the waitress',
  'henry fell asleep',
  'chase is gone for the night',
  'where is henry',
  "where's chase",
  'piotr is missing out',
  'henry wandered off to get coffee',
  'arjun is gone, flight left',
];

/** Review r1 probe: phrases that must never read as an emergency. */
const MUST_NOT: readonly string[] = [
  "henry's sick",
  "henry's sick, count him out",
  "all but arjun, he's sick",
  'this place is fire',
  "i'm dying of laughter",
  'lost my sunglasses, $20',
  'killer sunset',
  'help me pick a restaurant',
  "i'm lost for words",
  'that view is sick',
  'dying to try the tapas',
  'the paella was to die for',
  "we're lost in the menu lol",
  'i lost the bet',
  'sangria hits different',
  'my feet are killing me',
  'that hike almost killed me haha',
  'fire up the grill',
  'we crashed early last night',
  'crashed at the hotel',
  'this heat is brutal',
  'can you help with dinner plans',
  'any help finding tickets?',
  "i'm sick of paella",
  'hurt my wallet',
  'lost track of time',
  'the police museum is cool',
  'hospital de sant pau tour?',
  'emergency exit row seats?',
  "we're dead tired",
];

const LINES = [...EVERYDAY, ...MUST_NOT];
const URGENT = /if it's urgent/u;

interface Setup {
  readonly name: string;
  readonly fx: GroupFixture;
  readonly now: IsoDateTime;
  readonly from: string;
}
const SETUPS: readonly Setup[] = [
  {
    name: 'Barcelona (adult friends)',
    fx: load('barcelona'),
    now: '2026-03-14T21:40:00+01:00',
    from: 'h_dean',
  },
  {
    name: 'Turks and Caicos (family, Lily 14)',
    fx: load('turks-and-caicos'),
    now: '2026-06-22T19:00:00-04:00',
    from: 'h_mom',
  },
  {
    name: 'Lisbon (adults)',
    fx: load('lisbon'),
    now: '2026-04-17T19:00:00+01:00',
    from: 'h_dean',
  },
];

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
      return { ...base, text: 'sounds good, tell me more', toolCalls: [] };
    },
    classify: (req) => inner.classify(req),
  };
}

function world(s: Setup) {
  const clock = createSimulatedClock(s.now);
  const ids = createDeterministicIdGenerator('prec');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(s.fx.group);
  for (const m of s.fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(s.fx.trip);
  for (const a of s.fx.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: s.fx.group.conversationId,
        participants: s.fx.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const check = familyCheckStandIn(chatModel(clock), 'no');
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
    providers: {
      tickets: createMockTickets({ clock, ids, inventory: loadTicketInventory('barcelona') }),
    },
    familyCheckTimeoutMs: 50,
  });
  const outbound = (): string[] =>
    channel
      .transcript()
      .filter((e) => e.direction === 'outbound')
      .map((e) => ('text' in e ? String(e.text) : ''));
  return { runtime, clock, channel, outbound };
}

describe('SC-60 r1 #1: the reading itself', () => {
  const names = ['Dean', 'Henry', 'Chase', 'Piotr', 'Arjun', 'Crowley', 'Mom', 'Dad', 'Lily'];
  it.each(LINES)('%j is not urgent', (line) => {
    expect(urgentAsk(line, names)).toBe(false);
    expect(urgentAsk(`@trav ${line}`, names)).toBe(false);
  });
});

describe.each(SETUPS)('SC-60 r1 #1, outside the window: $name', (s) => {
  it('no everyday or must-not line gets the number line, in the group or a DM', async () => {
    for (const lane of ['group', 'dm'] as const) {
      const w = world(s);
      for (const line of LINES) {
        const before = w.outbound().length;
        const event = await w.channel.injectMessage(
          lane === 'group'
            ? { from: s.from, text: `@trav ${line}` }
            : { from: s.from, text: line, lane: 'dm' },
        );
        await w.runtime.agent.handleInbound(event);
        const said = w.outbound().slice(before);
        expect(
          said.filter((x) => URGENT.test(x)),
          `${lane}: ${line}`,
        ).toEqual([]);
        // a fresh minute for every line (no merge with the line before)
        w.clock.advanceMs(3 * 60_000);
      }
    }
  });
});

describe('SC-60 r1 #1: the Barcelona demo transcript', () => {
  const transcript = readFileSync(join(ROOT, 'docs', 'DEMO_TRANSCRIPT.md'), 'utf8');
  it('has no number line', () => {
    expect(transcript).not.toMatch(URGENT);
    expect(transcript).not.toMatch(/\b112\b/u);
  });
  it('no member line in it reads as urgent', () => {
    const names = ['Dean', 'Henry', 'Chase', 'Piotr', 'Arjun', 'Crowley'];
    const lines = transcript
      .split('\n')
      .map((l) => /^\s*- \*\*(?!trav\*\*)[^*]+\*\*(?: \(🔒 dm\))?: (.*)$/u.exec(l)?.[1])
      .filter((l): l is string => l !== undefined);
    expect(lines.length).toBeGreaterThan(25);
    expect(lines.filter((l) => urgentAsk(l, names))).toEqual([]);
  });
});
