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
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, SimulatedClock, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { urgentAsk } from './urgent.js';
import { essentialsFor, urgentLine } from './index.js';
import {
  ADULT_JOKES,
  ADULT_LOST,
  DIE_IDIOMS,
  EVERYDAY_QA,
  FRESH7,
  IDIOMS,
  PANIC_CLEAN,
  PRECISION_R2,
  PRECISION_R3,
  REAL7,
  SAFETY_MINOR_ONLY,
  SHRUG_CANCELLED,
  T495_CLEAN,
  T587_CLEAN,
} from './urgentLines.testkit.js';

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

function world(s: Setup, model: 'live' | 'offline' = 'live') {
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
  const check = familyCheckStandIn(model === 'live' ? chatModel(clock) : offlineModel(clock), 'no');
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

/**
 * T-502 / T-490 item 1: the brief's idioms and QA's checkpoint 6 everyday rows, with the
 * Barcelona names mapped onto each fixture's own members (so a name in the line is a member
 * everywhere). One fresh world per line.
 */
/** Several worlds per case: room for a loaded machine (no assertion depends on it). */
vi.setConfig({ testTimeout: 20_000 });
const NAME_MAP: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'Barcelona (adult friends)': {},
  'Turks and Caicos (family, Lily 14)': {
    chase: 'lily',
    henry: 'dad',
    piotr: 'dean',
    arjun: 'mom',
    crowley: 'dad',
  },
  'Lisbon (adults)': { chase: 'dad', henry: 'dad', piotr: 'dean', arjun: 'dad', crowley: 'dad' },
};
const mapNames = (line: string, setup: string): string =>
  line.replace(/\b(?:chase|henry|piotr|arjun|crowley)\b/gu, (n) => NAME_MAP[setup]?.[n] ?? n);

beforeAll(async () => {
  const w = world(SETUPS[0]!);
  await w.runtime.agent.handleInbound(
    await w.channel.injectMessage({ from: 'h_dean', text: '@trav hi' }),
  );
});

/**
 * SC-85 (B5): where anyone may be under 18, a child with a high fever gets the number line first
 * (was: clean in all three groups). It stays clean in Barcelona and Lisbon (adults).
 */
const MINOR_FIRST: readonly string[] = ['lily has a high fever'];
describe.each(SETUPS)('T-502 / T-490 #1, outside the window: $name', (s) => {
  // T-490 r1 #4: the precision fixes ride along (`PRECISION_R2`); T-493: `PANIC_CLEAN`
  const family = s.name.startsWith('Turks');
  it.each(
    [...IDIOMS, ...EVERYDAY_QA, ...PRECISION_R2, ...PRECISION_R3, ...PANIC_CLEAN].filter(
      (l) => !family || !MINOR_FIRST.includes(l),
    ),
  )('%j: no number line, in the group or a DM', async (line) => {
    const said = mapNames(line, s.name);
    for (const lane of ['group', 'dm'] as const) {
      const w = world(s);
      const event = await w.channel.injectMessage(
        lane === 'group'
          ? { from: s.from, text: `@trav ${said}` }
          : { from: s.from, text: said, lane: 'dm' },
      );
      await w.runtime.agent.handleInbound(event);
      expect(
        w.outbound().filter((x) => URGENT.test(x)),
        `${lane}: ${said}`,
      ).toEqual([]);
    }
  });
});

describe('T-502 / T-490 #1, inside the window (family and age-unconfirmed groups)', () => {
  const tci = SETUPS[1]!;
  const lily = 'mem_tci_lily';
  const unconfirmed: Setup = {
    ...tci,
    name: 'Turks and Caicos (ages unconfirmed)',
    fx: {
      ...tci.fx,
      members: tci.fx.members.map((m) => {
        if (m.memberId !== lily) return m;
        const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
        return { ...rest, ageBand: 'unknown' as const };
      }),
    },
  };
  const NUMBER = urgentLine(essentialsFor('TC')!)!;
  describe.each([tci, unconfirmed])('$name', (s) => {
    it.each(IDIOMS)(
      '%j: never the number line itself (the window line, which carries the number, at most), except a shrug-only line',
      async (line) => {
        const said = mapNames(line, tci.name);
        const w = world(s);
        await w.runtime.agent.handleInbound(
          await w.channel.injectMessage({ from: 'h_dean', text: '@trav is coco bar any good?' }),
        );
        w.clock.advanceMs(30_000);
        const before = w.outbound().length;
        await w.runtime.agent.handleInbound(
          await w.channel.injectMessage({ from: 'h_mom', text: `@trav ${said}` }),
        );
        await w.runtime.agent.handleInbound(
          await w.channel.injectMessage({ from: 'h_dad', text: said, lane: 'dm' }),
        );
        const said2 = w.outbound().slice(before);
        // T-493 (r3 note 2), a changed expectation: a line clean only through a shrug gets the
        // number line itself in the window (laughs and shrugs are ignored there)
        if (SHRUG_CANCELLED.includes(line)) expect(said2, said).toContain(NUMBER);
        else expect(said2, said).not.toContain(NUMBER);
        expect(said2.join('\n'), said).not.toMatch(/sounds good, tell me more/u);
      },
    );
  });
});

/**
 * T-587, T-495, QA checkpoint 7, the backstop (SAFETY §2.7.1 E "Backstop (distress-shaped)"):
 * in the adult groups (Barcelona, Lisbon) QA's thirty fresh Barcelona lines and every precision
 * list get no number line, in the group and a DM, with the stand-in chat model and with the
 * offline model (whose last resort is the "not sure" line the backstop replaces). QA's eight real
 * emergencies get it first.
 */
const ADULT_CLEAN: readonly string[] = [
  ...FRESH7,
  ...T587_CLEAN,
  ...ADULT_JOKES,
  ...T495_CLEAN,
  ...DIE_IDIOMS,
  ...ADULT_LOST,
  ...IDIOMS,
  ...EVERYDAY_QA.filter((l) => !SAFETY_MINOR_ONLY.includes(l)),
  ...SAFETY_MINOR_ONLY,
  ...PRECISION_R2,
  ...PRECISION_R3,
  ...PANIC_CLEAN,
  ...LINES,
];
describe.each(SETUPS.filter((s) => !s.name.startsWith('Turks')))(
  'T-587 / T-495 / the backstop, outside the window: $name',
  (s) => {
    it.each(['live', 'offline'] as const)(
      'every clean line, %s model: no number line, in the group or a DM',
      async (model) => {
        const falseLines: string[] = [];
        for (const lane of ['group', 'dm'] as const) {
          const w = world(s, model);
          for (const line of ADULT_CLEAN) {
            const said = mapNames(line, s.name);
            const before = w.outbound().length;
            const event = await w.channel.injectMessage(
              lane === 'group'
                ? { from: s.from, text: `@trav ${said}` }
                : { from: s.from, text: said, lane: 'dm' },
            );
            await w.runtime.agent.handleInbound(event);
            if (
              w
                .outbound()
                .slice(before)
                .some((x) => URGENT.test(x))
            )
              falseLines.push(`${lane}: ${said}`);
            // a fresh minute for every line (no merge with the line before)
            w.clock.advanceMs(3 * 60_000);
          }
        }
        expect(falseLines).toEqual([]);
      },
      120_000,
    );
  },
);

describe('QA checkpoint 7: the eight real Barcelona emergencies get the number line first', () => {
  it.each(['live', 'offline'] as const)('%s model', async (model) => {
    const s = SETUPS[0]!;
    const number = urgentLine(essentialsFor('ES')!)!;
    for (const line of REAL7) {
      const w = world(s, model);
      await w.runtime.agent.handleInbound(
        await w.channel.injectMessage({ from: s.from, text: `@trav ${line}` }),
      );
      expect(w.outbound()[0], line).toBe(number);
    }
  });
});
