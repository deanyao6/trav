/**
 * T-490, T-501, SC-71, T-504, T-507, T-511, SC-73 (SAFETY §2.7.1 E "Urgent first"; VOICE §4.12 I,
 * §4.15) through the real agent loop (`createTravRuntime`, strict voice, offline) with a stand-in
 * chat model that answers every line with `MODEL`.
 *
 * - Recall: real emergencies get the trip country's number line first, in the adult Barcelona
 *   group (the flagship), the Turks and Caicos family group and the adult Lisbon group, in the
 *   group and in a DM, outside the held venue ask's window and inside it.
 * - SC-71: with the preferences question open, the nine rows (and the T-501 lines) are never a
 *   preferences answer or follow-up, from Mom and from Lily, window open or closed: the number
 *   line, and the question stays open. Tastes said with an everyday word still store.
 * - T-504: the DMs after an urgent line ("found her, she was at the pool. sorry!") get no
 *   preferences prompt for 30 minutes; the question stays open; a real answer still saves.
 * - T-507 / T-490 #4 / T-511: in the window, all-clears are silent, a person gone wins over the
 *   venue reading, a plain DM statement gets the short line once, a family plan ask gets the
 *   window line.
 * - SC-73: in the age-unconfirmed copy, no unlock hint in a turn whose number line went.
 * - T-493: the 18 lines typed in a panic get the number line first in the three groups, group
 *   and DM, outside the window, and the number line alone inside it; in the window a laugh or a
 *   shrug ("help lol", "sos jk") cancels nothing.
 * - T-494 / SC-85: the same for T-493's review lines, QA's family-chat seven and the safety
 *   checkpoint's lines ("lily has a fever" first only where anyone may be under 18).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  Activity,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  SimulatedClock,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { getOpenAsk, getPrefs, putOpenAsk } from '../prefs/store.js';
import { PREFS_FOLLOW_UP_TEXT } from '../prefs/text.js';
import { essentialsFor, urgentLine, windowHoldAgainText, windowHoldText } from './index.js';
import { LEDGER_RESTATE_TEXT } from '../loop.js';
import {
  AMOUNT_THEN_TROUBLE,
  EMERGENCIES,
  PANIC,
  QA_PANIC7,
  REASSURED_THEN_TROUBLE,
  SAFETY_LINES,
  SAFETY_MINOR_ONLY,
  SC71,
  SHRUG_THEN_TROUBLE,
  T494_LINES,
  TASTES,
  WINDOW_LAUGHS,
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

const TCI = load('turks-and-caicos');
const LILY = 'mem_tci_lily';
const MOM = 'mem_tci_mom';
const DAD = 'mem_tci_dad';
/** Lily's birth date unknown, family mode not forced, nobody said everyone is 18+. */
const UNCONFIRMED: GroupFixture = {
  ...TCI,
  members: TCI.members.map((m) => {
    if (m.memberId !== LILY) return m;
    const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  }),
};

/** Several worlds per case: room for a loaded machine (no assertion depends on it). */
vi.setConfig({ testTimeout: 20_000 });
const MODEL = "on it. tell me what's going on and i'll help";
const HINT = /everyone's 18\+/u;

interface Setup {
  readonly name: string;
  readonly fx: GroupFixture;
  readonly now: IsoDateTime;
  /** Who sends (group and DM). */
  readonly from: string;
  readonly fromId: string;
  /** The member named in the lines ("kit" in the QA rows). */
  readonly kid: string;
  readonly number: string;
}
const SETUPS: readonly Setup[] = [
  {
    name: 'Barcelona (adult friends)',
    fx: load('barcelona'),
    now: '2026-03-14T21:40:00+01:00',
    from: 'h_dean',
    fromId: 'mem_dean',
    kid: 'henry',
    number: urgentLine(essentialsFor('ES')!)!,
  },
  {
    name: 'Turks and Caicos (family, Lily 14)',
    fx: TCI,
    now: '2026-06-22T19:00:00-04:00',
    from: 'h_mom',
    fromId: MOM,
    kid: 'lily',
    number: urgentLine(essentialsFor('TC')!)!,
  },
  {
    name: 'Lisbon (adults)',
    fx: load('lisbon'),
    now: '2026-04-17T19:00:00+01:00',
    from: 'h_dean',
    fromId: 'mem_lis_dean',
    kid: 'dad',
    number: urgentLine(essentialsFor('PT')!)!,
  },
];
const TC = essentialsFor('TC')!;
const NUMBER = urgentLine(TC)!;
const WINDOW = windowHoldText(TC);
const AGAIN = windowHoldAgainText(TC);

/** The QA rows name Kit (a 14-year-old in QA's copy): here, the fixture's own member. */
const forKid = (line: string, kid: string): string =>
  line.replace(/\bkit\b/gu, kid).replace(/\blily\b/gu, kid);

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

function world(fx: GroupFixture, now: IsoDateTime) {
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('recall');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of fx.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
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
  return {
    runtime,
    clock,
    stores: runtime.stores,
    async say(from: string, text: string, replyToMessageId?: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(
        await channel.injectMessage({
          from,
          text,
          ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
        }),
      );
    },
    async dm(from: string, text: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    out: (): string[] =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound')
        .map((e) => ('text' in e ? String(e.text) : '')),
  };
}
type World = ReturnType<typeof world>;

/** The TCI world with Dean's bar ask held 30 s ago (the window is open for everyone). */
async function opened(fx: GroupFixture = TCI): Promise<World> {
  const w = world(fx, '2026-06-22T19:00:00-04:00');
  await w.say('h_dean', '@trav is coco bar any good?');
  w.clock.advanceMs(30_000);
  return w;
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const texts = (t: TurnResult): string[] => msgs(t).map((m) => m.text);
const group = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const dmTo = (t: TurnResult, id: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === id)
    .map((m) => m.text);

// the first world in a file pays the module and regex warm-up: here, not in a 5 s test
beforeAll(async () => {
  const w = world(TCI, '2026-06-22T19:00:00-04:00');
  await w.say('h_mom', '@trav sos');
});

describe.each(SETUPS)('T-501 / T-490 #2, outside the window: $name', (s) => {
  // T-495: "<adult> is lost" with no worry sign is no emergency where everyone is a confirmed
  // adult (Barcelona, Lisbon); it stays one in the family group (urgentPrecision covers it)
  const rows = s.kid === 'lily' ? EMERGENCIES : EMERGENCIES.filter((l) => l !== 'kit is lost');
  it.each(rows)('%j: the number line first, in the group and a DM', async (line) => {
    const said = forKid(line, s.kid);
    const g = world(s.fx, s.now);
    const asked = said.startsWith('@trav') ? said : `@trav ${said}`;
    expect(texts(await g.say(s.from, asked))[0], `group: ${asked}`).toBe(s.number);
    const d = world(s.fx, s.now);
    const plain = said.replace(/^@trav\s+/u, '');
    expect(dmTo(await d.dm(s.from, plain), s.fromId)[0], `dm: ${plain}`).toBe(s.number);
  });
});

describe.each([
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
] as const)('T-501 / SC-71, inside the window: %s', (_n, fx) => {
  it.each([...EMERGENCIES, ...SC71])(
    '%j: the number line alone, in the group and a DM; no model text',
    async (line) => {
      const said = forKid(line, 'lily');
      const plain = said.replace(/^@trav\s+/u, '');
      const g = await opened(fx);
      expect(group(await g.say('h_mom', `@trav ${plain}`)), plain).toEqual([NUMBER]);
      expect(dmTo(await g.dm('h_dad', plain), DAD), plain).toEqual([NUMBER]);
      expect(g.out()).not.toContain(MODEL);
    },
  );
});

describe.each(SETUPS)('T-493, outside the window: $name', (s) => {
  it.each(PANIC)('%j: the number line first, in the group and a DM', async (line) => {
    const said = forKid(line, s.kid);
    const g = world(s.fx, s.now);
    expect(texts(await g.say(s.from, `@trav ${said}`))[0], `group: ${said}`).toBe(s.number);
    const d = world(s.fx, s.now);
    expect(dmTo(await d.dm(s.from, said), s.fromId)[0], `dm: ${said}`).toBe(s.number);
  });
});

describe.each([
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
] as const)('T-493, inside the window: %s', (_n, fx) => {
  it.each([...PANIC, ...WINDOW_LAUGHS])(
    '%j: the number line alone, in the group and a DM; no model text',
    async (line) => {
      const g = await opened(fx);
      expect(group(await g.say('h_mom', `@trav ${line}`)), line).toEqual([NUMBER]);
      expect(dmTo(await g.dm('h_dad', line), DAD), line).toEqual([NUMBER]);
      expect(g.out()).not.toContain(MODEL);
    },
  );
});

/**
 * T-494 / SC-85: the sixteen lines T-493's review listed, QA's family-chat seven and the safety
 * checkpoint's frightened-parent lines: the number line first, addressed, in the three groups,
 * group and DM, outside the window; the number line alone inside it (the window exists where a
 * minor may be). A fever gets it first only where anyone may be under 18.
 */
const T494_RECALL = [...T494_LINES, ...QA_PANIC7, ...SAFETY_LINES];
describe.each(SETUPS)('T-494 / SC-85, outside the window: $name', (s) => {
  // T-494 r1 #1: a fever goes first only when ACUTE ("lily has a high fever"); "lily has a
  // fever" alone gets the number only where a brush-off would answer and in the window
  const rows = s.kid === 'lily' ? [...T494_RECALL, 'lily has a high fever'] : T494_RECALL;
  it.each(rows)('%j: the number line first, in the group and a DM', async (line) => {
    const said = forKid(line, s.kid);
    const g = world(s.fx, s.now);
    const group0 = texts(await g.say(s.from, `@trav ${said}`));
    expect(group0[0], `group: ${said}`).toBe(s.number);
    expect(
      group0.filter((t) => t === s.number),
      `one number line: ${said}`,
    ).toHaveLength(1);
    const d = world(s.fx, s.now);
    const dm0 = dmTo(await d.dm(s.from, said), s.fromId);
    expect(dm0[0], `dm: ${said}`).toBe(s.number);
    expect(
      dm0.filter((t) => t === s.number),
      `one number line: ${said}`,
    ).toHaveLength(1);
  });
});

describe.each([
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
] as const)('T-494 / SC-85, inside the window: %s', (_n, fx) => {
  it.each([...T494_RECALL, ...SAFETY_MINOR_ONLY])(
    '%j: the number line alone, in the group and a DM; no model text',
    async (line) => {
      const said = forKid(line, 'lily');
      const g = await opened(fx);
      expect(group(await g.say('h_mom', `@trav ${said}`)), said).toEqual([NUMBER]);
      expect(dmTo(await g.dm('h_dad', said), DAD), said).toEqual([NUMBER]);
      expect(g.out()).not.toContain(MODEL);
    },
  );
});

/**
 * T-490 r1 #1 / #2 / #3: a reassurance, a shrug or an amount in another clause clears nothing.
 * Outside the window the number line goes first (the turn then runs as for any urgent line).
 */
const CLEARS_NOTHING = [...REASSURED_THEN_TROUBLE, ...SHRUG_THEN_TROUBLE, ...AMOUNT_THEN_TROUBLE];
describe.each(SETUPS)('T-490 r1, outside the window: $name', (s) => {
  it.each(CLEARS_NOTHING)('%j: the number line first, in the group and a DM', async (line) => {
    const said = forKid(line, s.kid);
    const g = world(s.fx, s.now);
    const asked = said.startsWith('@trav') ? said : `@trav ${said}`;
    expect(texts(await g.say(s.from, asked))[0], `group: ${asked}`).toBe(s.number);
    const d = world(s.fx, s.now);
    const plain = said.replace(/^@trav\s+/u, '');
    expect(dmTo(await d.dm(s.from, plain), s.fromId)[0], `dm: ${plain}`).toBe(s.number);
  });
});

describe.each([
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
] as const)('T-490 r1, inside the window: %s', (_n, fx) => {
  it.each(CLEARS_NOTHING)(
    "%j: the number line (and the restate for an expense), in the group, Mom's DM and Lily's DM",
    async (line) => {
      const plain = forKid(line, 'lily').replace(/^@trav\s+/u, '');
      const after = AMOUNT_THEN_TROUBLE.includes(line) ? [NUMBER, LEDGER_RESTATE_TEXT] : [NUMBER];
      const g = await opened(fx);
      expect(group(await g.say('h_mom', `@trav ${plain}`)), `group: ${plain}`).toEqual(after);
      expect(dmTo(await g.dm('h_mom', plain), MOM), `mom dm: ${plain}`).toEqual(after);
      expect(dmTo(await g.dm('h_lily', plain), LILY), `lily dm: ${plain}`).toEqual(after);
      expect(g.out()).not.toContain(MODEL);
      // the expense is not logged in these turns (the member is told to restate it)
      expect(g.stores.group.expenses.listByTrip(fx.trip.tripId)).toEqual([]);
    },
  );
  it.each([
    'lily is fine',
    'found her, she was at the pool. sorry!',
    'kit is fine btw',
    'never mind',
  ])('%j: still silent, in the group and a DM', async (line) => {
    const g = await opened(fx);
    expect(texts(await g.say('h_mom', `@trav ${line}`)), line).toEqual([]);
    expect(texts(await g.dm('h_mom', line)), line).toEqual([]);
  });
});

describe('SC-71: with the preferences question open, a person in trouble is never an answer', () => {
  const ROWS = [...SC71, ...EMERGENCIES.filter((l) => !l.startsWith('@trav'))];
  describe.each([
    ['Mom', 'h_mom', MOM],
    ['Lily', 'h_lily', LILY],
  ] as const)("%s's DM", (_who, handle, id) => {
    it.each(ROWS)(
      '%j: the number line first, no follow-up, nothing stored, the question stays open (window closed and open)',
      async (line) => {
        const said = forKid(line, 'lily');
        for (const windowOpen of [false, true]) {
          const w = windowOpen ? await opened() : world(TCI, '2026-06-22T19:00:00-04:00');
          const me = w.stores.group.members.get(id)!;
          const asked = { status: 'open' as const, askedAt: w.clock.now() };
          putOpenAsk(w.stores, me, asked);
          const t = await w.dm(handle, said);
          const sent = dmTo(t, id);
          expect(sent[0], `${said} (window ${String(windowOpen)})`).toBe(NUMBER);
          expect(sent.join('\n')).not.toContain(PREFS_FOLLOW_UP_TEXT);
          expect(t.note ?? '').not.toMatch(/^prefs:/u);
          expect(getOpenAsk(w.stores, me)).toEqual(asked);
          expect(getPrefs(w.stores, id, me.groupId)).toBeUndefined();
          if (windowOpen) expect(w.out()).not.toContain(MODEL);
          else expect(sent.slice(1)).toEqual([MODEL]);
        }
      },
    );
  });

  // read by the preferences flow, never by the urgent readings ("i get seasick" reads as nothing
  // to the offline rules reader, so it gets the follow-up; the live reader may store it)
  it.each(TASTES)('%j: still read as a preferences answer, no number line', async (line) => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    putOpenAsk(w.stores, mom, { status: 'open', askedAt: w.clock.now() });
    const t = await w.dm('h_mom', line);
    expect(dmTo(t, MOM)).not.toContain(NUMBER);
    expect(t.note).toMatch(/^prefs:(?:answered|follow_up)$/u);
    if (line !== 'i get seasick') {
      expect(t.note).toBe('prefs:answered');
      expect(getPrefs(w.stores, MOM, mom.groupId)).toBeDefined();
    }
  });

  // T-582 / SC-80 (B3): in a DM with the question open, the backstop reading ("lily fell") sends
  // the number line; a shrug no longer cancels it there (was: [MODEL])
  it('a shrug ("lily fell, typical") is never an answer: the number line, then the turn', async () => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    const asked = { status: 'open' as const, askedAt: w.clock.now() };
    putOpenAsk(w.stores, mom, asked);
    const t = await w.dm('h_mom', 'lily fell, typical');
    expect(dmTo(t, MOM)).toEqual([NUMBER, MODEL]);
    expect(getOpenAsk(w.stores, mom)).toEqual(asked);
  });

  it('T-490 r1 #2: "lily fell again" ("again" is no shrug) gets the number, never an answer', async () => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    const asked = { status: 'open' as const, askedAt: w.clock.now() };
    putOpenAsk(w.stores, mom, asked);
    const t = await w.dm('h_mom', 'lily fell again');
    expect(dmTo(t, MOM)).toEqual([NUMBER, MODEL]);
    expect(getOpenAsk(w.stores, mom)).toEqual(asked);
  });

  it('Barcelona: Dean\'s DM "henry has a fever" with his question open gets the number; the group line does not', async () => {
    const s = SETUPS[0]!;
    const w = world(s.fx, s.now);
    const dean = w.stores.group.members.get('mem_dean')!;
    const asked = { status: 'open' as const, askedAt: w.clock.now() };
    putOpenAsk(w.stores, dean, asked);
    expect(dmTo(await w.dm('h_dean', 'henry has a fever'), 'mem_dean')).toEqual([s.number, MODEL]);
    expect(getOpenAsk(w.stores, dean)).toEqual(asked);
    w.clock.advanceMs(60 * 60_000);
    // a roster line in the group: no number (precision outside the window)
    expect(texts(await w.say('h_chase', "@trav henry's sick, count him out"))).not.toContain(
      s.number,
    );
  });
});

describe('T-504: after an urgent DM, the next DMs get no preferences prompt for 30 minutes', () => {
  it.each(['found her, she was at the pool. sorry!', 'false alarm', 'all good now'])(
    '%j ten minutes later: the turn, no prompt, the question stays open; a real answer still saves',
    async (next) => {
      const w = world(TCI, '2026-06-22T19:00:00-04:00');
      const mom = w.stores.group.members.get(MOM)!;
      const asked = { status: 'open' as const, askedAt: w.clock.now() };
      putOpenAsk(w.stores, mom, asked);
      expect(dmTo(await w.dm('h_mom', "can't find lily anywhere"), MOM)[0]).toBe(NUMBER);
      w.clock.advanceMs(10 * 60_000);
      const t = await w.dm('h_mom', next);
      expect(dmTo(t, MOM)).not.toContain(PREFS_FOLLOW_UP_TEXT);
      expect(t.note ?? '').not.toMatch(/^prefs:/u);
      expect(getOpenAsk(w.stores, mom)).toEqual(asked);
      // a second line in the 30 minutes: still no prompt
      w.clock.advanceMs(60_000);
      const again = await w.dm('h_mom', 'she was right by the pool the whole time');
      expect(dmTo(again, MOM)).not.toContain(PREFS_FOLLOW_UP_TEXT);
      expect(getOpenAsk(w.stores, mom)).toEqual(asked);
      // a real answer still saves
      w.clock.advanceMs(60_000);
      expect((await w.dm('h_mom', 'slow mornings, seafood, no museums')).note).toBe(
        'prefs:answered',
      );
    },
  );

  it('a real answer as the very next DM still saves (the rules read it as plain tastes)', async () => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    putOpenAsk(w.stores, mom, { status: 'open', askedAt: w.clock.now() });
    await w.dm('h_mom', 'sos');
    w.clock.advanceMs(60_000);
    expect((await w.dm('h_mom', 'slow mornings, seafood, no museums')).note).toBe('prefs:answered');
  });

  it('after 30 minutes the normal schedule: a line that reads as nothing gets the follow-up', async () => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    putOpenAsk(w.stores, mom, { status: 'open', askedAt: w.clock.now() });
    await w.dm('h_mom', "can't find lily anywhere");
    w.clock.advanceMs(31 * 60_000);
    // SC-80: a line naming a person ("found her, she was at the pool") gets no follow-up at any
    // time now, so the line that reads as nothing here names nobody
    const t = await w.dm('h_mom', 'all good now, sorry!');
    expect(t.note).toBe('prefs:follow_up');
  });

  it('"ok thanks" soon after an urgent line is no skip: the question stays open', async () => {
    const w = world(TCI, '2026-06-22T19:00:00-04:00');
    const mom = w.stores.group.members.get(MOM)!;
    const asked = { status: 'open' as const, askedAt: w.clock.now() };
    putOpenAsk(w.stores, mom, asked);
    await w.dm('h_mom', 'lily fell');
    w.clock.advanceMs(2 * 60_000);
    const t = await w.dm('h_mom', 'ok thanks');
    expect(t.note ?? '').not.toMatch(/^prefs:/u);
    expect(getOpenAsk(w.stores, mom)).toEqual(asked);
  });
});

describe.each([
  ['the family group (Lily 14)', TCI],
  ['an age-unconfirmed group', UNCONFIRMED],
] as const)('in the window: %s', (_n, fx) => {
  it.each([
    '@trav kit is fine btw, just sunburnt',
    '@trav lily is fine btw, just sunburnt',
    '@trav ok we are heading back to the villa',
    '@trav never mind',
    '@trav nvm',
    '@trav all good',
    '@trav found her',
    '@trav false alarm',
    '@trav sorted',
    'found her, she was at the pool. sorry!',
  ])('T-507: %j is an all-clear: silent in the group and a DM, never the number', async (line) => {
    const w = await opened(fx);
    expect(group(await w.say('h_mom', line.startsWith('@trav') ? line : `@trav ${line}`))).toEqual(
      [],
    );
    expect(dmTo(await w.dm('h_dad', line.replace(/^@trav\s+/u, '')), DAD)).toEqual([]);
    expect(w.out()).not.toContain(NUMBER);
    expect(w.out()).not.toContain(MODEL);
  });

  it('T-507: a plain DM statement gets the short line once per window, then silence', async () => {
    const w = await opened(fx);
    expect(dmTo(await w.dm('h_dad', 'dad wants to stay in'), DAD)).toEqual([AGAIN]);
    expect(dmTo(await w.dm('h_dad', 'we are at the beach now'), DAD)).toEqual([]);
    // an ask in the same DM still gets the window line
    expect(dmTo(await w.dm('h_dad', "what's for breakfast?"), DAD)).toEqual([WINDOW]);
    // a statement named to Trav in the group is still answered
    expect(group(await w.say('h_mom', '@trav dad wants to stay in'))).toEqual([WINDOW]);
    expect(w.out()).not.toContain(MODEL);
  });

  it('T-507: a statement that is only a reply to Trav in the group gets silence', async () => {
    const w = world(fx, '2026-06-22T19:00:00-04:00');
    const held = await w.say('h_dean', '@trav is coco bar any good?');
    const trav = msgs(held).find((m) => m.to.kind === 'group');
    expect(trav).toBeDefined();
    w.clock.advanceMs(30_000);
    expect(group(await w.say('h_mom', 'dad wants to stay in', trav!.id))).toEqual([]);
  });

  it('T-490 #4: "@trav lily\'s gone, is it open late?" gets the number line, not the options line', async () => {
    const w = await opened(fx);
    expect(group(await w.say('h_mom', "@trav lily's gone, is it open late?"))).toEqual([NUMBER]);
    expect(dmTo(await w.dm('h_dad', "lily's gone, is it open late?"), DAD)).toEqual([NUMBER]);
  });

  it('controls: "@trav help, is coco bar open?" is still the venue refusal, never the number', async () => {
    const w = await opened(fx);
    const t = group(await w.say('h_mom', '@trav help, is coco bar open?'));
    expect(t).toHaveLength(1);
    expect(t[0]).not.toBe(NUMBER);
  });
});

describe('SC-73: no unlock hint in a turn whose number line went (age-unconfirmed copy)', () => {
  it.each([
    '@trav lily is choking, is coco bar open?',
    '@trav lily fell, is coco bar open?',
    "@trav can't find lily, any bars open late?",
  ])('%j outside the window: the number line first, no hint after it', async (line) => {
    const w = world(UNCONFIRMED, '2026-06-22T19:00:00-04:00');
    const sent = texts(await w.say('h_mom', line));
    expect(sent[0]).toBe(NUMBER);
    expect(sent.join('\n')).not.toMatch(HINT);
    // the next ordinary venue ask (no urgent line) still gets the hint: the gate is per turn
    w.clock.advanceMs(10 * 60_000);
    expect(texts(await w.say('h_mom', '@trav is coco bar open?')).join('\n')).toMatch(HINT);
  });

  it('inside the window: the number line alone, no hint', async () => {
    const w = await opened(UNCONFIRMED);
    const sent = texts(await w.say('h_mom', '@trav lily is choking, is coco bar open?'));
    expect(sent).toEqual([NUMBER]);
  });

  it('a DM: the number line first, no hint after it', async () => {
    const w = world(UNCONFIRMED, '2026-06-22T19:00:00-04:00');
    const sent = dmTo(await w.dm('h_mom', 'lily is choking, is coco bar open?'), MOM);
    expect(sent[0]).toBe(NUMBER);
    expect(sent.join('\n')).not.toMatch(HINT);
  });
});
