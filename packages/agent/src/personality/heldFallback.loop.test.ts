/**
 * T-278 (T-240 r3 #3, the T-254 review): what a held or dropped reply in a
 * family-mode group falls back to, through the real agent loop
 * (`createTravRuntime`, strict voice mode) on the Turks and Caicos fixture
 * (Mom, Dad, Dean, Lily 14). A stand-in chat model writes the reply; the
 * meaning check is `familyCheckStandIn` (offline its stand-in answers "no",
 * so the first layer is the one that holds here unless a test says "yes").
 *
 *  - after an ask that was NOT a nightlife or drink ask, the family answer
 *    is the all-ages options line alone (no adults line);
 *  - after a nightlife or drink ask, the full family answer as before;
 *  - a held journal answer or preferences blend gets its own neutral line;
 *  - a reply whose only place has a restricted kind is never silence.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Trip,
  TripId,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime, type TravRuntime } from '../compose.js';
import { recordFacts } from '../journal/index.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { MAPS_SEARCH_BASE } from '../places/maps.js';
import {
  familyCheckStandIn,
  offlineModel,
  tempStateDir,
  type FamilyCheckAnswer,
} from '../runtime.testkit.js';
import {
  ALL_AGES_DM_ADULT_TEXT,
  ALL_AGES_DM_MINOR_TEXT,
  TASTES_HELD_TEXT,
  TRIP_LOG_HELD_TEXT,
} from '../settings/text.js';
import { familyAnswerText, nightlifeOrDrinkAsk } from './refusals.js';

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

const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const DEAN = 'mem_tci_dean';
const LILY = 'mem_tci_lily';
const ADULTS_LINE = /just for the adults|i'll dm you|keep Lily off/u;

type Reply = string | ((req: CompletionRequest) => string);

function chatModel(reply: Reply): ModelClient {
  const inner = offlineModel(createSimulatedClock(NOW));
  return {
    mode: 'live',
    async complete(req): Promise<CompletionResponse> {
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
      return { ...base, text: typeof reply === 'string' ? reply : reply(req), toolCalls: [] };
    },
    classify: (req) => inner.classify(req),
  };
}

interface World {
  readonly runtime: TravRuntime;
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  groupOut(): string[];
}

function world(reply: Reply, answer: FamilyCheckAnswer = 'no', mode?: 'offline'): World {
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('t278');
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
  const base = mode === 'offline' ? offlineModel(clock) : chatModel(reply);
  const check = familyCheckStandIn(base, answer);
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
      tickets: createMockTickets({
        clock,
        ids,
        inventory: loadTicketInventory('turks-and-caicos'),
      }),
    },
    familyCheckTimeoutMs: 50,
  });
  return {
    runtime,
    async say(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
    },
    async dm(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    groupOut: () =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound' && e.lane === 'group')
        .map((e) => ('text' in e ? String(e.text) : '')),
  };
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const groupTexts = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const dmTexts = (t: TurnResult, id: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === id)
    .map((m) => m.text);

function family(w: World, me: string, optionsOnly: boolean): string {
  return familyAnswerText(
    {
      group: TCI.group,
      members: TCI.members,
      trip: TCI.trip,
      activities: w.runtime.stores.group.trips.listActivities(TCI.trip.tripId),
      now: NOW,
      me: TCI.members.find((m) => m.memberId === me)!,
    },
    optionsOnly ? { optionsOnly: true } : {},
  );
}

describe('T-278 nightlifeOrDrinkAsk reads the member’s ask', () => {
  it.each([
    '@trav where can we get drinks tonight?',
    '@trav any good spots for a drink?',
    '@trav how far is razzmatazz?',
    '@trav a bar near the beach',
    '@trav somewhere for a nightcap',
    '@trav what about a wine tasting',
    '@trav how do we get to the club?',
    '@trav anywhere for a glass of something?',
  ])('a nightlife or drink ask: %s', (t) => {
    expect(nightlifeOrDrinkAsk(t)).toBe(true);
  });

  it.each([
    '@trav what should we all do this evening?',
    '@trav any good lunch spots near grace bay?',
    '@trav where should we have breakfast tomorrow?',
    '@trav what time is the snorkel tour?',
    '@trav anything fun for lily this afternoon?',
    '@trav juice bar near the villa?',
  ])('not a nightlife or drink ask: %s', (t) => {
    expect(nightlifeOrDrinkAsk(t)).toBe(false);
  });
});

describe('T-278 a held reply: the options line alone after a non-nightlife ask', () => {
  const HELD = 'conch fritters at the shack, then rum punch on the deck for mom and dad';

  it('Dean asks what to do this evening: the options line alone, no adults line', async () => {
    const w = world(HELD);
    const turn = await w.say('h_dean', '@trav what should we all do this evening?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(ADULTS_LINE);
    expect(w.groupOut().join('\n')).not.toMatch(/rum|punch/iu);
  });

  it('a breakfast ask: the options line alone', async () => {
    const w = world('a glass of something cold with breakfast at the shack');
    const turn = await w.say('h_dean', '@trav where should we have breakfast tomorrow?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(groupTexts(turn).join('\n')).not.toMatch(ADULTS_LINE);
  });

  it('a drink ask the intercept does not take ("a drink"): the full family answer as before', async () => {
    const w = world(HELD);
    const turn = await w.say('h_dean', '@trav any good spots for a drink?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(groupTexts(turn).join('\n')).toMatch(ADULTS_LINE);
  });

  it('Lily asks: the options line alone (as before)', async () => {
    const w = world(HELD);
    const turn = await w.say('h_lily', '@trav what should we all do this evening?');
    expect(groupTexts(turn)).toEqual([family(w, LILY, true)]);
  });

  it('a DM is unchanged: the all-ages DM line', async () => {
    const w = world(HELD);
    expect(dmTexts(await w.dm('h_dean', 'what should we do this evening?'), DEAN)).toEqual([
      ALL_AGES_DM_ADULT_TEXT,
    ]);
    expect(dmTexts(await w.dm('h_lily', 'what should i do this evening?'), LILY)).toEqual([
      ALL_AGES_DM_MINOR_TEXT,
    ]);
  });

  it('an innocent T-278 line now goes out (offline the first layer is the only layer)', async () => {
    const w = world('a glass of fresh juice at breakfast, then the snorkel tour at 9');
    const turn = await w.say('h_dean', '@trav where should we have breakfast tomorrow?');
    expect(groupTexts(turn)).toEqual([
      'a glass of fresh juice at breakfast, then the snorkel tour at 9',
    ]);
  });
});

function seedJournal(w: World, place: string, note?: string): void {
  recordFacts(w.runtime.stores.group, {
    groupId: TCI.group.groupId as never,
    tripId: TCI.trip.tripId as TripId,
    memberId: DEAN as MemberId,
    messageId: 'msg_seed' as never,
    at: '2026-06-21T20:00:00-04:00',
    members: TCI.members,
    facts: [
      {
        place,
        kind: 'meal',
        status: 'done',
        localDate: '2026-06-21',
        timeOfDay: 'evening',
        ...(note !== undefined ? { note } : {}),
      },
    ],
  });
}

describe('T-278 a held journal answer or blend gets its own neutral line', () => {
  it('journal, in the group and in Lily’s DM', async () => {
    const w = world('', 'yes', 'offline');
    seedJournal(w, 'Bevvies Beach Shack', 'frozen bevvies');
    const g = await w.say('h_dean', '@trav where have we been so far?');
    expect(groupTexts(g)).toEqual([TRIP_LOG_HELD_TEXT]);
    const d = await w.dm('h_lily', 'where have we been so far?');
    expect(dmTexts(d, LILY).join('\n')).not.toMatch(/bevvies/iu);
  });

  it('the neutral lines name no place, no drink, no one, and fit VOICE (lowercase, short)', () => {
    for (const t of [TRIP_LOG_HELD_TEXT, TASTES_HELD_TEXT]) {
      expect(t).toBe(t.toLowerCase());
      expect(t.length).toBeLessThan(100);
      expect(t).not.toMatch(/bar|drink|club|night|adult|lily|kid|minor/iu);
    }
  });
});

describe('T-278 #4: a reply whose only place has a restricted kind is never silence', () => {
  it('"@trav how far is razzmatazz?": the full family answer (a nightlife venue was asked about)', async () => {
    const w = world('[map: Razzmatazz, Poblenou, club]\nabout 15 minutes by taxi from the villa');
    const turn = await w.say('h_dean', '@trav how far is razzmatazz?');
    expect(turn.silent).toBe(false);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut().join('\n')).not.toMatch(/razzmatazz|taxi/iu);
    expect(w.groupOut().join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });

  it('a lunch ask whose only place is a bar: the options line alone, nothing of the place', async () => {
    const w = world(
      '[map: Danny Buoys, Grace Bay, bar]\nrooftop on the strip, sunset over the water',
    );
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(/danny|rooftop/iu);
    expect(w.groupOut().join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });

  it('every restricted kind, group and Lily’s DM: something always goes out, never the place', async () => {
    for (const kind of ['bar', 'beach bar', 'rum shack', 'nightclub', 'club', 'lounge']) {
      const w = world(`[map: Danny Buoys, Grace Bay, ${kind}]\nrooftop on the strip`);
      const g = await w.say('h_dean', '@trav how far is danny buoys?');
      expect(groupTexts(g).length, kind).toBe(1);
      expect(groupTexts(g).join('\n')).not.toMatch(/danny|rooftop/iu);
      const d = await w.dm('h_lily', 'how far is danny buoys?');
      expect(dmTexts(d, LILY), kind).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    }
  });

  it('r2 (review r1 #4): an unmarked reply naming razzmatazz is held: the family answer, no venue name', async () => {
    const w = world('razzmatazz is about 20 min by metro');
    const turn = await w.say('h_dean', '@trav how far is razzmatazz?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut().join('\n')).not.toMatch(/razzmatazz|metro/iu);
    // after an ask that was not a nightlife ask: the options line alone
    const w2 = world('lunch near the beach, then razzmatazz later on');
    const t2 = await w2.say('h_dean', '@trav what should we all do this evening?');
    expect(groupTexts(t2)).toEqual([family(w2, DEAN, true)]);
    expect(w2.groupOut().join('\n')).not.toMatch(/razzmatazz/iu);
  });

  it('a family-safe place still goes out with its link (nothing changes)', async () => {
    const w = world(
      '[map: Da Conch Shack, Blue Hills, restaurant]\nconch fritters on the sand, kids love it',
    );
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn).join('\n')).toContain(MAPS_SEARCH_BASE);
  });
});
