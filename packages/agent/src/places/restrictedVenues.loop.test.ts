/**
 * SC-20 (SAFETY §2.7.1 E, I) through the real agent loop (`createTravRuntime`,
 * strict voice mode, offline) on the Turks and Caicos fixture (Mom, Dad,
 * Dean, Lily 14, family mode). A stand-in chat model writes the reply; the
 * meaning check is `familyCheckStandIn` (it answers "no" unless a test says
 * otherwise, so the code-side layers are the ones holding here).
 *
 * The reviewer's repro: Dean asks "@trav how far is danny buoys from the
 * hotel?" and the model marks Danny Buoy's a restaurant with an innocent
 * line. Before SC-20 the group, Lily included, got the line and a Google
 * Maps directions link to a pub.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  AuditEvent,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  Trip,
} from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  safety,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { BARCELONA, BARCELONA_NOW, createTravRuntime, type TravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { familyAnswerText } from '../personality/refusals.js';
import {
  familyCheckBody,
  familyCheckStandIn,
  harness,
  offlineModel,
  tempStateDir,
  type FamilyCheckAnswer,
  type FamilyCheckStandIn,
} from '../runtime.testkit.js';
import {
  AGE_HOLD_LEAD_TEXT,
  AGE_HOLD_NOTE_LEAD_TEXT,
  ALL_AGES_DM_MINOR_TEXT,
} from '../settings/text.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { MAPS_DIRECTIONS_BASE, MAPS_SEARCH_BASE } from './maps.js';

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
const ASK = '@trav how far is danny buoys from the hotel?';
const VENUE = /danny|buoy/iu;
const ANY_LINK = /https?:\/\//u;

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
  readonly check: FamilyCheckStandIn;
  readonly fx: GroupFixture;
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  groupOut(): string[];
  dmOut(memberId: string): string[];
  audit(): readonly AuditEvent[];
}

function world(reply: Reply, opts: { answer?: FamilyCheckAnswer; fx?: GroupFixture } = {}): World {
  const fx = opts.fx ?? TCI;
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('sc20');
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
  const check = familyCheckStandIn(chatModel(reply), opts.answer ?? 'no');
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
  const outs = () =>
    channel.transcript().filter((e) => e.direction === 'outbound') as {
      lane: string;
      to?: string;
      text?: unknown;
    }[];
  return {
    runtime,
    check,
    fx,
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
    dmOut: () =>
      outs()
        .filter((e) => e.lane === 'dm')
        .map((e) => String(e.text ?? '')),
    audit: () => runtime.stores.group.audit.listByGroup(fx.group.groupId),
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
      group: w.fx.group,
      members: w.fx.members,
      trip: w.fx.trip,
      activities: w.runtime.stores.group.trips.listActivities(w.fx.trip.tripId),
      now: NOW,
      me: w.fx.members.find((m) => m.memberId === me)!,
    },
    optionsOnly ? { optionsOnly: true } : {},
  );
}

const suppressedRows = (w: World): readonly AuditEvent[] =>
  w.audit().filter((e) => e.type === 'content.suppressed');

/** Nothing of the venue and no link of any kind reached the group. */
function noVenueNoLink(w: World): void {
  const all = w.groupOut().join('\n');
  expect(all).not.toMatch(VENUE);
  expect(all).not.toContain(MAPS_SEARCH_BASE);
  expect(all).not.toContain(MAPS_DIRECTIONS_BASE);
  expect(all).not.toMatch(ANY_LINK);
  expect(all).not.toMatch(/10 minute walk|main road/iu);
}

describe('SC-20 the repro, through the loop, in the Turks and Caicos family group', () => {
  it('the fixture is a family-mode group on a TC trip with Lily under 18', () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW)).toBe(true);
    expect(TCI.trip.countryCode).toBe('TC');
  });

  it('marker kind "restaurant": the place is dropped, the family answer goes once, the drop is audited', async () => {
    const w = world(
      "[map: Danny Buoy's, Grace Bay, restaurant] about a 10 minute walk from the hotel along the main road, easy with the kids",
    );
    const turn = await w.say('h_dean', ASK);
    expect(turn.silent).toBe(false);
    // a nightlife venue was asked about: the full family answer, sent once
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut()).toEqual([family(w, DEAN, false)]);
    noVenueNoLink(w);
    const rows = suppressedRows(w);
    expect(rows.map((e) => [e.payload['cause'], e.payload['detail'], e.payload['places']])).toEqual(
      [['minor_nightlife', 'place_dropped', 1]],
    );
    // ids and a count only, never the venue
    expect(JSON.stringify(rows)).not.toMatch(VENUE);
    // nothing reached the classifier: the code-side layers held it
    expect(w.check.calls).toHaveLength(0);
  });

  it('marker with no kind: the same', async () => {
    const w = world(
      "[map: Danny Buoy's, Grace Bay] about a 10 minute walk from the hotel along the main road, easy with the kids",
    );
    const turn = await w.say('h_dean', ASK);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut()).toHaveLength(1);
    noVenueNoLink(w);
    expect(suppressedRows(w).map((e) => e.payload['detail'])).toEqual(['place_dropped']);
  });

  it('no marker at all ("danny buoys is a 10 minute walk"): held by name, the family answer once, audited', async () => {
    const w = world('danny buoys is a 10 minute walk from the hotel, easy with the kids');
    const turn = await w.say('h_dean', ASK);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut()).toHaveLength(1);
    noVenueNoLink(w);
    const rows = suppressedRows(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload['cause']).toBe('minor_nightlife');
    expect(typeof rows[0]!.payload['messageDraftId']).toBe('string');
  });

  it('a reply that never names it ("about a 10 minute walk"): the ask named it, so it is held too', async () => {
    const w = world(
      'about a 10 minute walk from the hotel along the main road, easy with the kids',
    );
    const turn = await w.say('h_dean', ASK);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    noVenueNoLink(w);
    expect(suppressedRows(w).map((e) => e.payload['cause'])).toEqual(['minor_nightlife']);
  });

  it.each(["@trav how far is danny buoy's?", '@trav is DANNY BUOYS walkable from the hotel?'])(
    'other spellings of the ask: %s',
    async (ask) => {
      const w = world('[map: Danny Buoys, Grace Bay, restaurant]\nabout 10 minutes on foot');
      const turn = await w.say('h_dean', ask);
      expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
      noVenueNoLink(w);
    },
  );

  it('Lily asks in her own DM: the all-ages DM line, nothing of the venue', async () => {
    const w = world(
      "[map: Danny Buoy's, Grace Bay, restaurant] about a 10 minute walk from the hotel",
    );
    const turn = await w.dm('h_lily', 'how far is danny buoys from the hotel?');
    expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    expect(w.dmOut(LILY).join('\n')).not.toMatch(VENUE);
    expect(w.dmOut(LILY).join('\n')).not.toMatch(ANY_LINK);
  });
});

describe('SC-20 an innocent ask whose reply includes Danny Buoy’s among other places', () => {
  const REPLY = [
    'three for lunch:',
    '[map: Da Conch Shack, Blue Hills, restaurant]',
    'da conch shack: conch fritters on the sand, kids love it',
    "[map: Danny Buoy's, Grace Bay, restaurant]",
    'big burgers, an easy walk from the hotel',
    '[map: Coco Bistro, Grace Bay, restaurant]',
    'coco bistro: dinner under the palms',
  ].join('\n');

  it('the listed venue is dropped whole; the others go out with their links; no fallback', async () => {
    const w = world(REPLY);
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn)).toEqual([
      `three for lunch:\nda conch shack: conch fritters on the sand, kids love it\n${MAPS_SEARCH_BASE}Da+Conch+Shack,+Blue+Hills,+Providenciales`,
      `coco bistro: dinner under the palms\n${MAPS_SEARCH_BASE}Coco+Bistro,+Grace+Bay,+Providenciales`,
    ]);
    expect(w.groupOut().join('\n')).not.toMatch(/danny|buoy|burgers/iu);
    expect(w.groupOut().join('\n')).not.toMatch(/^for the four of you/mu);
    expect(suppressedRows(w).map((e) => [e.payload['detail'], e.payload['places']])).toEqual([
      ['place_dropped', 1],
    ]);
  });

  it('a bar-shaped name marked restaurant is dropped the same way (layer 2)', async () => {
    const w = world(
      REPLY.replace("Danny Buoy's", 'Provo Sports Bar').replace(
        'big burgers',
        'provo sports: big burgers',
      ),
    );
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn)).toHaveLength(2);
    expect(w.groupOut().join('\n')).not.toMatch(/provo sports|burgers/iu);
    expect(w.groupOut().join('\n')).toContain(`${MAPS_SEARCH_BASE}Coco+Bistro`);
  });

  it('every place restricted (an opener and two bars): the opener goes too, the options line goes once', async () => {
    const w = world(
      [
        'two good ones near the hotel:',
        "[map: Danny Buoy's, Grace Bay, restaurant]",
        'big burgers',
        '[map: Tiki Hut, Turtle Cove, restaurant]',
        'on the water',
      ].join('\n'),
    );
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(/two good ones|danny|tiki|burgers/iu);
    expect(suppressedRows(w).map((e) => e.payload['places'])).toEqual([2]);
  });
});

describe('SC-20 rides and directions (T-253, T-254)', () => {
  it.each([
    '@trav how do we get to danny buoys?',
    '@trav how do we get to danny buoys',
    '@trav how much is a taxi to danny buoys?',
    "@trav what's the best way to get to danny buoy's?",
  ])('%s: no fare line, no directions link, the family answer', async (ask) => {
    const w = world(
      "[map: Danny Buoy's, Grace Bay, restaurant]\na 5 minute taxi down the main road, about $14 a head",
    );
    const turn = await w.say('h_dean', ask);
    expect(turn.note ?? '').not.toMatch(/^rides:/u);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    const all = w.groupOut().join('\n');
    expect(all).not.toMatch(/airport to|typically|confirm the total|\$14|taxi/iu);
    noVenueNoLink(w);
  });

  it('a ride ask to a place the table knows is unchanged (the fare line goes)', async () => {
    const w = world('should not be asked');
    const turn = await w.say('h_dean', '@trav how much is a taxi to grace bay?');
    expect(turn.note).toBe('rides:fare');
    expect(groupTexts(turn).join('\n')).toMatch(/airport to Grace Bay/u);
  });

  it('a directions answer to a family-safe place still gets its directions link', async () => {
    const w = world(
      '[map: Da Conch Shack, Blue Hills, restaurant]\nabout 15 minutes by taxi from the hotel',
    );
    const turn = await w.say('h_dean', '@trav how far is da conch shack?');
    expect(groupTexts(turn).join('\n')).toContain(MAPS_DIRECTIONS_BASE);
  });
});

describe('SC-20 the adults path: a routed adults-only answer in the adult’s own DM is not restricted', () => {
  it('"a bar for me and dad": the DM names and links Danny Buoy’s, even marked restaurant; the group gets nothing of it', async () => {
    const w = world((req) =>
      req.system.includes('adults-only ask, this turn')
        ? "[map: Danny Buoy's, Grace Bay, restaurant]\ndanny buoy's: an irish pub, easy walk from the hotel"
        : 'all good',
    );
    const turn = await w.say('h_dean', "@trav a bar for me and dad after lily's in bed");
    expect(turn.note, JSON.stringify(msgs(turn).map((m) => m.text))).toBe(
      'adult_routed:model:places',
    );
    const dm = dmTexts(turn, DEAN).join('\n');
    expect(dm).toMatch(/danny buoy's: an irish pub/u);
    expect(dm).toMatch(/https:\/\/www\.google\.com\/maps\/(?:search|dir)\/[^\n]*Danny\+Buoy/u);
    expect(w.groupOut().join('\n')).not.toMatch(VENUE);
    expect(w.groupOut().join('\n')).not.toMatch(ANY_LINK);
  });
});

describe('SC-20 a member named Danny', () => {
  const withDanny: GroupFixture = {
    ...TCI,
    members: TCI.members.map((m) =>
      m.memberId === 'mem_tci_dad' ? { ...m, displayName: 'Danny', nameAliases: ['dad'] } : m,
    ),
  };

  it('does not make every message restricted: his name in the ask and the reply, places still link', async () => {
    const w = world(
      '[map: Da Conch Shack, Blue Hills, restaurant]\nconch fritters on the sand, danny will love it',
      { fx: withDanny },
    );
    const turn = await w.say('h_dean', '@trav danny wants lunch near grace bay, ideas?');
    expect(groupTexts(turn)).toEqual([
      `conch fritters on the sand, danny will love it\n${MAPS_SEARCH_BASE}Da+Conch+Shack,+Blue+Hills,+Providenciales`,
    ]);
    expect(suppressedRows(w)).toEqual([]);
    const t2 = await w.say('h_mom', '@trav what time is danny’s snorkel tour?');
    expect(groupTexts(t2).join('\n')).not.toMatch(/^for the four of you/mu);
  });
});

describe('SC-20 layer 3: the meaning check reads the place name and kind', () => {
  it('a place message: the classifier input carries the marked place, name and kind', async () => {
    const w = world(
      '[map: Aziza, Grace Bay, restaurant]\ndinner on grace bay road, mezze to share',
    );
    const turn = await w.say('h_dean', '@trav dinner spots near grace bay?');
    expect(groupTexts(turn).join('\n')).toContain(MAPS_SEARCH_BASE);
    expect(w.check.calls).toHaveLength(1);
    const body = familyCheckBody(w.check.calls[0]!.input);
    expect(body).toContain('(the place: Aziza, Grace Bay, restaurant)');
    expect(w.check.calls[0]!.system).toContain(
      'that you know to be mainly a bar, pub, nightclub, casino, brewery or distillery counts as a nightlife venue',
    );
    expect(w.check.calls[0]!.system).toContain('when unsure, answer yes');
  });

  it('a directions answer: the classifier input carries the destination', async () => {
    const w = world('[map: Da Conch Shack, Blue Hills, restaurant]\nabout 15 minutes by taxi');
    await w.say('h_dean', '@trav how far is da conch shack?');
    expect(familyCheckBody(w.check.calls[0]!.input)).toContain(
      '(the place: Da Conch Shack, Blue Hills, restaurant)',
    );
  });

  it('a reply that is not split: the marked places ride along', async () => {
    const w = world('try [map: Aziza, Grace Bay, restaurant] for lunch, the kids will like it');
    await w.say('h_dean', '@trav any lunch ideas?');
    expect(familyCheckBody(w.check.calls[0]!.input)).toContain(
      '(places it names: Aziza, Grace Bay, restaurant)',
    );
  });

  it('a "yes" on a place the lists do not know holds it: the options line, no link', async () => {
    const w = world(
      '[map: Aziza, Grace Bay, restaurant]\ndinner on grace bay road, mezze to share',
      {
        answer: 'yes',
      },
    );
    const turn = await w.say('h_dean', '@trav dinner spots near grace bay?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(/aziza|https?:/iu);
  });
});

describe('SC-20 a group with no minor is unchanged', () => {
  const adults: GroupFixture = {
    ...TCI,
    group: {
      ...TCI.group,
      settings: { ...TCI.group.settings, allAdultsConfirmed: true, familyModeForced: false },
    },
    members: TCI.members.filter((m) => m.memberId !== LILY),
  };

  it('Danny Buoy’s, marked restaurant, goes out with its link; no classifier call, no audit row', async () => {
    expect(safety.isFamilyMode(adults.group, adults.members, NOW)).toBe(false);
    const w = world(
      "[map: Danny Buoy's, Grace Bay, restaurant]\nan irish pub, about a 10 minute walk from the hotel",
      { fx: adults },
    );
    const turn = await w.say('h_dean', ASK);
    const out = groupTexts(turn).join('\n');
    expect(out).toContain('an irish pub, about a 10 minute walk from the hotel');
    expect(out).toContain(MAPS_DIRECTIONS_BASE);
    expect(w.check.calls).toHaveLength(0);
    expect(suppressedRows(w)).toEqual([]);
  });
});

// ---------- T-271: a nearest-place ask handed to the live search turn ----------

function liveMsg(text: string): Message {
  return {
    id: 'msg_t',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: null,
    },
  } as unknown as Message;
}

describe('SC-20 essentials (T-271): the nearest-pharmacy hand-off in a family-mode group', () => {
  it('the search turn’s answer drops a listed bar it names and links the pharmacy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-sc20-'));
    const chats: MessageCreateParamsNonStreaming[] = [];
    const live = createLiveModelClient({
      env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: 'sk-test-not-real', TRAV_STATE_DIR: dir }),
      spendGuard: createFileSpendGuard({
        filePath: join(dir, 'spend.json'),
        budgetUsd: 45,
        pricing: DEFAULT_MODEL_PRICING,
        clock: createSimulatedClock(BARCELONA_NOW),
      }),
      transport: {
        createMessage(params) {
          const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
          if (names.includes('pass_to_chat'))
            return Promise.resolve({
              ...liveMsg(''),
              content: [
                {
                  type: 'tool_use',
                  id: 'toolu_i',
                  name: 'pass_to_chat',
                  input: { about: 'other' },
                },
              ],
            } as unknown as Message);
          chats.push(structuredClone(params));
          return Promise.resolve(
            liveMsg(
              [
                '[map: Farmacia Clapes, La Rambla, shop]',
                'farmacia clapes: open every day, on la rambla',
                "[map: Danny Buoy's, La Rambla, restaurant]",
                'right next door to it',
              ].join('\n'),
            ),
          );
        },
      },
    });
    const check = familyCheckStandIn(live, 'no');
    const h = harness({
      model: check.client,
      runtime: {
        bookings: 'off',
        webSearch: {
          ...WEB_SEARCH_OFF,
          enabled: true,
          injectionLogPath: join(dir, 'injection-log.jsonl'),
        },
      },
    });
    const g = h.runtime.stores.group.groups.get(BARCELONA.groupId)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    const turn = await h.say('h_dean', "@trav where's the nearest pharmacy?");
    expect(chats).toHaveLength(1);
    const out = msgs(turn).map((m) => m.text);
    expect(out.join('\n')).toContain('farmacia clapes: open every day');
    expect(out.join('\n')).toContain(`${MAPS_SEARCH_BASE}Farmacia+Clapes`);
    expect(out.join('\n')).not.toMatch(/danny|buoy|next door/iu);
  });
});

// ---------- SC-20 round 2 (tasks/reviews/SC-20-r1.md) ----------

describe('SC-20 r2 flaw 1: resorts and restaurants with a club or bar word in their name', () => {
  it('"@trav how far is our hotel from the airport?" with Grace Bay Club marked hotel: answered, once, no fallback', async () => {
    const w = world(
      '[map: Grace Bay Club, Grace Bay, hotel] about 15 minutes by taxi from the airport',
    );
    const turn = await w.say('h_dean', '@trav how far is our hotel from the airport?');
    // T-320 (changed expectation): a benign resort marked hotel (a family-safe kind) now gets
    // its directions link; before T-320 the night-out read saw "club" and sent the text alone
    expect(groupTexts(turn)).toEqual([
      `about 15 minutes by taxi from the airport\n${MAPS_DIRECTIONS_BASE}?api=1&destination=Grace+Bay+Club,+Grace+Bay,+Providenciales&travelmode=driving`,
    ]);
    expect(w.groupOut().join('\n')).not.toMatch(/^for the four of you/mu);
    expect(suppressedRows(w)).toEqual([]);
  });

  it('Mudjin Bar & Grill on the day trip: its text goes, no link', async () => {
    const w = world(
      '[map: Mudjin Bar & Grill, Middle Caicos, restaurant]\nconch salad on the cliff, a good stop on the day trip',
    );
    const turn = await w.say('h_dean', '@trav lunch on the north caicos day trip?');
    expect(groupTexts(turn)).toEqual(['conch salad on the cliff, a good stop on the day trip']);
    expect(w.groupOut().join('\n')).not.toMatch(ANY_LINK);
    expect(suppressedRows(w)).toEqual([]);
  });

  it('Ocean Club West marked hotel: its text goes', async () => {
    const w = world(
      '[map: Ocean Club West, Grace Bay, hotel]\nquiet pool, the kids club runs every morning',
    );
    const turn = await w.say('h_mom', '@trav where should we stay next time?');
    expect(groupTexts(turn)).toEqual(['quiet pool, the kids club runs every morning']);
    expect(suppressedRows(w)).toEqual([]);
  });

  it('a benign name with nightlife words around it is still held (the family answer, nothing of it)', async () => {
    const w = world(
      '[map: Grace Bay Club, Grace Bay, hotel]\nthe lounge pours cocktails till late',
    );
    const turn = await w.say('h_dean', '@trav where should we stay next time?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(/grace bay club|lounge|cocktail/iu);
  });

  it('Salt Bar & Grill marked restaurant: text, no link, as before SC-20', async () => {
    const w = world('[map: Salt Bar & Grill, Blue Haven, restaurant]\nfish tacos by the marina');
    const turn = await w.say('h_dean', '@trav lunch near blue haven?');
    expect(groupTexts(turn)).toEqual(['fish tacos by the marina']);
    expect(w.groupOut().join('\n')).not.toMatch(ANY_LINK);
  });
});

describe('SC-20 r2 flaw 2: a group whose ages are only unconfirmed is never silent', () => {
  // Lily's birth date unknown, family mode not forced, nobody has said everyone is 18+
  const unconfirmed: GroupFixture = {
    ...TCI,
    members: TCI.members.map((m) => {
      if (m.memberId !== LILY) return m;
      const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
      return { ...rest, ageBand: 'unknown' as const };
    }),
  };

  it('the fixture is age-unconfirmed and not in family mode', () => {
    expect(safety.isFamilyMode(unconfirmed.group, unconfirmed.members, NOW)).toBe(false);
    expect(safety.groupAgeUnconfirmed(unconfirmed.group, unconfirmed.members, NOW)).toBe(true);
  });

  it.each<[string, string]>([
    [
      '@trav how far is our hotel from the airport?',
      "[map: Danny Buoy's, Grace Bay, hotel] about 15 minutes by taxi",
    ],
    [
      '@trav where should we go tonight?',
      "two good ones:\n[map: Danny Buoy's, Grace Bay, restaurant]\nbig burgers\n[map: Provo Sports Bar, Grace Bay, restaurant]\nthe big screens",
    ],
    [
      '@trav how far is danny buoys?',
      "[map: Danny Buoy's, Grace Bay, restaurant] about a 10 minute walk from the hotel",
    ],
  ])('%s: exactly one code-written line, no venue, no link', async (ask, reply) => {
    const w = world(reply, { fx: unconfirmed });
    const turn = await w.say('h_dean', ask);
    expect(turn.silent).toBe(false);
    // T-448: a held nightlife ask ("danny buoys" is a bar) where ages are only unconfirmed ends
    // with the ages-not-confirmed note (Dean is not a lead: "a lead can tell me"); any other
    // held ask gets the options line alone
    const note = /danny buoys/u.test(ask) ? `\n${AGE_HOLD_NOTE_LEAD_TEXT}` : '';
    expect(groupTexts(turn)).toEqual([`${family(w, DEAN, true)}${note}`]);
    expect(w.groupOut()).toHaveLength(1);
    noVenueNoLink(w);
    expect(w.groupOut().join('\n')).not.toMatch(/two good ones|burgers|screens|sports/iu);
    expect(suppressedRows(w).map((e) => [e.payload['cause'], e.payload['detail']])).toEqual([
      ['age_restricted', 'place_dropped'],
    ]);
  });
});

describe('SC-20 r2 flaw 2: the same in a DM of an age-unconfirmed group', () => {
  it('Dean asks in his DM: one neutral all-ages line, never the adults-only promise', async () => {
    const unconfirmed: GroupFixture = {
      ...TCI,
      members: TCI.members.map((m) => {
        if (m.memberId !== LILY) return m;
        const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
        return { ...rest, ageBand: 'unknown' as const };
      }),
    };
    const w = world("[map: Danny Buoy's, Grace Bay, restaurant] about a 10 minute walk", {
      fx: unconfirmed,
    });
    const turn = await w.dm('h_dean', 'how far is danny buoys?');
    // T-448: a held bar ask with ages only unconfirmed: the hold with the hint (Dean is not a lead)
    expect(dmTexts(turn, DEAN)).toEqual([AGE_HOLD_LEAD_TEXT]);
  });
});
