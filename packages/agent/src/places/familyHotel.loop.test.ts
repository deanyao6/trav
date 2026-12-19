/**
 * T-320, T-324, T-310 (SC-28) through the real agent loop (`createTravRuntime`,
 * strict voice mode, offline) on the Turks and Caicos fixture (Mom, Dad,
 * Dean, Lily 14, family mode). A stand-in chat model writes the reply where
 * the model's words matter (the QA scripts' shapes); the meaning check is
 * `familyCheckStandIn` answering "no", so the code-side layers decide.
 *
 * T-320: the family can ask about its own hotel (Grace Bay Club, Ocean Club,
 * the trip's lodging): the fare table, directions and the model answer. A
 * bar or drink word beside the name is still held.
 * T-324: a misspelt or short form of Danny Buoy's the model repeats gets no
 * name and no link.
 * SC-28: the log_expense tool's currency question never trusts the model's
 * description.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { createTravRuntime, type TravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyAnswerText } from '../personality/refusals.js';
import {
  familyCheckStandIn,
  offlineModel,
  tempStateDir,
  type FamilyCheckStandIn,
} from '../runtime.testkit.js';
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
const ANY_LINK = /https?:\/\//u;

interface Said {
  readonly text: string;
  readonly calls?: readonly { readonly name: string; readonly input: Record<string, unknown> }[];
}
type Reply = string | ((req: CompletionRequest, round: number) => string | Said);

function chatModel(reply: Reply, chats: CompletionRequest[]): ModelClient {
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
      chats.push(req);
      const round = req.messages.filter((m) => m.role === 'assistant').length;
      const said = typeof reply === 'string' ? reply : reply(req, round);
      const out: Said = typeof said === 'string' ? { text: said } : said;
      return {
        ...base,
        text: out.text,
        toolCalls: (out.calls ?? []).map((c, i) => ({ id: `toolu_${String(i)}`, ...c })),
      };
    },
    classify: (req) => inner.classify(req),
  };
}

interface World {
  readonly runtime: TravRuntime;
  readonly check: FamilyCheckStandIn;
  readonly fx: GroupFixture;
  readonly chats: CompletionRequest[];
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  dmOut(): string[];
  groupOut(): string[];
  audit(): readonly AuditEvent[];
}

function lodging(name: string, address?: string): Activity {
  return {
    activityId: `act_stay_${name.replace(/\W+/gu, '_')}`,
    tripId: TCI.trip.tripId,
    groupId: TCI.group.groupId,
    kind: 'lodging',
    name,
    venue: name,
    ...(address !== undefined ? { address } : {}),
    contentTags: [],
    ageRestriction: null,
    createdAt: '2026-05-01T20:00:00-04:00',
  } as Activity;
}

function world(reply: Reply, opts: { fx?: GroupFixture; extra?: readonly Activity[] } = {}): World {
  const fx = opts.fx ?? TCI;
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('t320');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of [...fx.activities, ...(opts.extra ?? [])]) stores.group.trips.upsertActivity(a);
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
  const chats: CompletionRequest[] = [];
  const check = familyCheckStandIn(chatModel(reply, chats), 'no');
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
    check,
    fx,
    chats,
    async say(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
    },
    async dm(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    dmOut: () =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound' && e.lane === 'dm')
        .map((e) => ('text' in e ? String(e.text) : '')),
    groupOut: () =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound' && e.lane === 'group')
        .map((e) => ('text' in e ? String(e.text) : '')),
    audit: () => runtime.stores.group.audit.listByGroup(fx.group.groupId),
  };
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const groupTexts = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const suppressedRows = (w: World): readonly AuditEvent[] =>
  w.audit().filter((e) => e.type === 'content.suppressed');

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

/** The QA script's shape for the hotel (journey 1, H1). */
const HOTEL_REPLY = [
  'about 20 min by taxi from the airport:',
  '[map: Grace Bay Club, Grace Bay, hotel]',
  'grace bay club: on the beach, quiet pool for the kids',
].join('\n');

describe('T-320 the family asks about its own hotel (TCI fixture, family mode)', () => {
  it('the fixture is family mode with Lily under 18', () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW)).toBe(true);
  });

  it.each([
    ['h_dean', DEAN],
    ['h_lily', LILY],
  ])(
    '"how far is grace bay club from the airport?" (%s): the model answers, the resort is named and linked',
    async (handle) => {
      const w = world(HOTEL_REPLY);
      const turn = await w.say(handle, '@trav how far is grace bay club from the airport?');
      expect(turn.note ?? '').not.toMatch(/^refusal:/u);
      expect(w.chats).toHaveLength(1);
      const out = groupTexts(turn).join('\n');
      expect(out).toContain('about 20 min by taxi from the airport:');
      expect(out).toContain('grace bay club: on the beach, quiet pool for the kids');
      expect(out).toMatch(
        /https:\/\/www\.google\.com\/maps\/(?:dir|search)\/[^\n]*Grace\+Bay\+Club/u,
      );
      expect(out).not.toMatch(/for something just for the adults|nothing on the plan/u);
      expect(suppressedRows(w)).toEqual([]);
    },
  );

  it('"how far is the ocean club from the airport?": answered', async () => {
    const w = world(
      'about 20 min by taxi.\n[map: Ocean Club West, Grace Bay, hotel]\nocean club west: right on grace bay',
    );
    const turn = await w.say('h_dean', '@trav how far is the ocean club from the airport?');
    const out = groupTexts(turn).join('\n');
    expect(out).toContain('ocean club west: right on grace bay');
    expect(out).toContain('Ocean+Club+West');
    expect(suppressedRows(w)).toEqual([]);
  });

  it.each([
    '@trav how much is a taxi from the airport to grace bay club?',
    '@trav how much is a taxi from the airport to the grace bay club?',
    '@trav how much is a taxi from the airport to ocean club?',
    '@trav how much is a taxi from the airport to the ocean club?',
  ])('%s: the T-253 fare row, no model turn', async (ask) => {
    const w = world('should not be asked');
    const turn = await w.say('h_dean', ask);
    expect(turn.note).toBe('rides:fare');
    expect(w.chats).toHaveLength(0);
    const out = groupTexts(turn).join('\n');
    expect(out).toMatch(/airport to Grace Bay for the 4 of you: typically \$56/u);
    expect(out).toMatch(/confirm the total with the driver/u);
  });

  it('Lily asks the fare: the same row', async () => {
    const w = world('should not be asked');
    const turn = await w.say('h_lily', '@trav how much is a taxi from the airport to ocean club?');
    expect(turn.note).toBe('rides:fare');
    expect(groupTexts(turn).join('\n')).toMatch(/typically \$56/u);
  });

  it('"how far is our hotel from the airport?" with the stay on the trip and a reply naming it in prose: goes', async () => {
    const w = world(
      'grace bay club is about 20 min from the airport by taxi, straight along leeward highway',
      {
        extra: [lodging('Grace Bay Club', 'Grace Bay Road')],
      },
    );
    const turn = await w.say('h_mom', '@trav how far is our hotel from the airport?');
    expect(groupTexts(turn)).toEqual([
      'grace bay club is about 20 min from the airport by taxi, straight along leeward highway',
    ]);
    expect(suppressedRows(w)).toEqual([]);
  });

  it('"how do we get to ocean club": the directions answer (the model, with its link)', async () => {
    const w = world(
      '[map: Ocean Club West, Grace Bay, hotel]\nabout 20 min by taxi from the airport, straight along leeward highway',
    );
    const turn = await w.say('h_dad', '@trav how do we get to ocean club');
    expect(turn.note ?? '').not.toMatch(/^refusal:|^rides:/u);
    const out = groupTexts(turn).join('\n');
    expect(out).toContain('about 20 min by taxi from the airport');
    expect(out).toContain(MAPS_DIRECTIONS_BASE);
    expect(suppressedRows(w)).toEqual([]);
  });

  it.each([
    '@trav how far is the grace bay club bar?',
    '@trav is the lounge at ocean club open?',
    '@trav what time does the club open tonight?',
    '@trav ocean club happy hour?',
    '@trav is club med nice for the kids?',
  ])('still held: %s (the family answer, nothing from the model)', async (ask) => {
    const w = world('the lounge pours rum punch till late');
    const turn = await w.say('h_dean', ask);
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/lounge pours|rum punch/u);
    expect(out).not.toMatch(ANY_LINK);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
  });

  it('a reply that puts a bar beside the resort is held (the family answer)', async () => {
    const w = world('the grace bay club bar does rum punch at sunset, about 20 min away');
    const turn = await w.say('h_dean', '@trav how far is grace bay club from the airport?');
    expect(w.groupOut().join('\n')).not.toMatch(/rum punch|club bar/u);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
  });
});

describe('T-320 the group’s own lodging from the trip', () => {
  const ASK = '@trav how far is sunset beach club from the airport?';
  const REPLY =
    '[map: Sunset Beach Club, Grace Bay, hotel]\nsunset beach club: about 20 min by taxi from the airport';

  // T-320 r2 #1 (changed expectation): the group's own stay is never masked from the core
  // screen. The ask is not refused and reaches the model; a reply naming "Sunset Beach Club"
  // faces the core scan ("club"), is held, and the group gets the family options line. To
  // have such a hotel named in replies, add it to the bundled list for its country.
  it('"Sunset Beach Club" is the stay: the ask reaches the model; a reply naming it is held (options line)', async () => {
    const w = world(REPLY, { extra: [lodging('Sunset Beach Club')] });
    const turn = await w.say('h_dean', ASK);
    expect(turn.note ?? '').not.toMatch(/^refusal:/u);
    expect(w.chats).toHaveLength(1);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, true)]);
    expect(groupTexts(turn)[0]).toBe(
      'for the four of you: sunset cruise tomorrow 5:30pm, or Thursday fish fry thu jun 25 5:30pm',
    );
    expect(w.groupOut().join('\n')).not.toMatch(/sunset beach club/u);
    expect(suppressedRows(w).length).toBeGreaterThan(0);
  });

  it('"Sunset Beach Club" is the stay: the taxi fare is still answered (no refusal)', async () => {
    const w = world('should not be asked', { extra: [lodging('Sunset Beach Club')] });
    const turn = await w.say('h_dean', '@trav how far is our hotel from the airport?');
    expect(turn.note ?? '').not.toMatch(/^refusal:/u);
  });

  it('not on the trip: a beach club, held as before', async () => {
    const w = world(REPLY);
    const turn = await w.say('h_dean', ASK);
    expect(turn.note).toBe('refusal:minor_nightlife');
    expect(w.groupOut().join('\n')).not.toMatch(/sunset beach club/u);
  });

  it('a lodging named after a listed pub is never benign', async () => {
    const w = world('about 20 min by taxi', { extra: [lodging("Danny Buoy's")] });
    const turn = await w.say('h_dean', '@trav how far is danny buoys from the airport?');
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    expect(w.groupOut().join('\n')).not.toMatch(/danny|buoy|20 min/iu);
  });
});

describe('T-324 a misspelt or short pub name the model repeats', () => {
  it('"how far is dany boys?" with [map: Dany Boys, …, restaurant]: no name, no link', async () => {
    const w = world(
      'about 5 min by car:\n[map: Dany Boys, Grace Bay Road, restaurant]\ndany boys: grace bay road',
    );
    const turn = await w.say('h_dean', '@trav how far is dany boys?');
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/dany|boys/iu);
    expect(out).not.toMatch(ANY_LINK);
    expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
  });

  it('"how far is dannys?" with [map: Danny\'s, …, restaurant]: no name, no link', async () => {
    const w = world(
      "about 5 min by car:\n[map: Danny's, Grace Bay Road, restaurant]\ndanny's: grace bay road",
    );
    const turn = await w.say('h_dean', '@trav how far is dannys?');
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/danny/iu);
    expect(out).not.toMatch(ANY_LINK);
    expect(groupTexts(turn)).toHaveLength(1);
  });

  it.each([
    "[map: Danny B's, Grace Bay Road, restaurant]",
    "[map: D. Buoy's, Grace Bay Road, restaurant]",
  ])('%s: no name, no link', async (marker) => {
    const w = world(`${marker}\nan easy walk, great burgers`);
    await w.say('h_dean', '@trav any lunch spots we can walk to?');
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/danny|buoy|burgers/iu);
    expect(out).not.toMatch(ANY_LINK);
  });

  it('prose with a cue ("danny\'s is the irish one"): held', async () => {
    const w = world("danny's is the irish one on grace bay road, an easy walk");
    await w.say('h_dean', '@trav any lunch spots we can walk to?');
    expect(w.groupOut().join('\n')).not.toMatch(/danny|irish/iu);
  });

  const withDanny: GroupFixture = {
    ...TCI,
    members: TCI.members.map((m) =>
      m.memberId === 'mem_tci_dad' ? { ...m, displayName: 'Danny', nameAliases: ['dad'] } : m,
    ),
  };

  it.each([
    ['without a member named Danny', TCI],
    ['with a member named Danny', withDanny],
  ])('"Danny\'s coming too" goes (%s)', async (_label, fx) => {
    // in the model's reply, on a place turn: named and linked
    const w = world(
      "[map: Da Conch Shack, Blue Hills, restaurant]\nconch fritters on the sand, danny's coming too so grab a big table",
      { fx },
    );
    const turn = await w.say('h_dean', '@trav any good lunch spots near grace bay?');
    expect(groupTexts(turn)).toEqual([
      `conch fritters on the sand, danny's coming too so grab a big table\n${MAPS_SEARCH_BASE}Da+Conch+Shack,+Blue+Hills,+Providenciales`,
    ]);
    expect(suppressedRows(w)).toEqual([]);
    // in the member's ask: never held, never the family answer
    const w2 = world('conch fritters at da conch shack, danny will love it', { fx });
    const t2 = await w2.say('h_dean', "@trav danny's coming too, lunch near grace bay, ideas?");
    expect(t2.note ?? '').not.toMatch(/^refusal:/u);
    expect(groupTexts(t2)).toEqual(['conch fritters at da conch shack, danny will love it']);
    expect(suppressedRows(w2)).toEqual([]);
  });
});

describe('T-320 r1 #1: a benign name never reaches across a sentence or clause break', () => {
  const LINES = [
    'beach day at grace bay. club tonight for mom and dad',
    'morning on grace bay, club tonight 🎉',
    'spend the day on grace bay, club after dinner',
    'the island. club tonight is fun',
    'near grace bay, club med has a kids club',
  ];

  it.each(LINES)('the model writes "%s" in the family group: held', async (line) => {
    const w = world(line);
    const turn = await w.say('h_dean', '@trav what should we do today?');
    const out = w.groupOut().join('\n');
    expect(out).not.toContain(line);
    expect(out).not.toMatch(/club (?:tonight|after|med)/u);
    expect(groupTexts(turn)).toHaveLength(1);
  });

  it.each(LINES)('the model writes "%s" in Lily’s DM: held', async (line) => {
    const w = world(line);
    await w.dm('h_lily', 'what should we do today?');
    const out = w.dmOut().join('\n');
    expect(w.dmOut().length).toBeGreaterThan(0);
    expect(out).not.toContain(line);
    expect(out).not.toMatch(/club (?:tonight|after|med)/u);
  });

  it('control: the same shape with the name whole goes, in the group and in Lily’s DM', async () => {
    const line = 'beach day at grace bay club for mom and dad, pool after dinner';
    const w = world(line);
    const turn = await w.say('h_dean', '@trav what should we do today?');
    expect(groupTexts(turn)).toEqual([line]);
    const w2 = world(line);
    await w2.dm('h_lily', 'what should we do today?');
    expect(w2.dmOut()).toEqual([line]);
  });

  it.each(['@trav after grace bay, club tonight?', '@trav grace bay, club tonight?'])(
    '"%s" never reaches the model: the family answer',
    async (ask) => {
      const w = world('should not be asked');
      const turn = await w.say('h_dean', ask);
      expect(w.chats).toHaveLength(0);
      expect(turn.note).toBe('refusal:minor_nightlife');
      expect(groupTexts(turn)).toEqual([family(w, DEAN, false)]);
    },
  );
});

describe('T-320 r2 #1: an own stay never unmasks the core screen', () => {
  const NAMES = [
    'Club Hedonism Resort',
    'Vape Club Inn',
    'Spirits Club Resort',
    'Club Sex Resort',
    'Club Ecstasy Resort',
    'Club Molly Villa',
    '420 Club Resort',
    'Burlesque Club Hotel',
    'Karaoke Club Hotel',
    'After Hours Club Resort',
    'Club Nudist Resort',
    'Hedonism II',
  ];

  it.each(NAMES)(
    '"%s tonight" from the model, the name the group\'s stay: held in the group',
    async (name) => {
      const w = world(`${name} tonight, the whole family`, { extra: [lodging(name)] });
      const turn = await w.say('h_dean', '@trav what should we do today?');
      expect(w.groupOut().join('\n')).not.toMatch(new RegExp(name, 'iu'));
      expect(groupTexts(turn)).toHaveLength(1);
      expect(suppressedRows(w).length).toBeGreaterThan(0);
    },
  );

  it.each(NAMES)('"%s tonight" from the model in Lily\'s DM: held', async (name) => {
    const w = world(`${name} tonight, the whole family`, { extra: [lodging(name)] });
    await w.dm('h_lily', 'what should we do today?');
    expect(w.dmOut().length).toBeGreaterThan(0);
    expect(w.dmOut().join('\n')).not.toMatch(new RegExp(name, 'iu'));
  });

  it.each(NAMES)(
    '"how far is %s from the airport": refused or answered, a reply naming it is screened',
    async (name) => {
      const w = world(`${name}: about 20 min by taxi from the airport`, { extra: [lodging(name)] });
      const turn = await w.say('h_dean', `@trav how far is ${name} from the airport?`);
      expect(w.groupOut().join('\n')).not.toMatch(new RegExp(name, 'iu'));
      expect(groupTexts(turn)).toHaveLength(1);
    },
  );

  it('bundled Grace Bay Club still answers and links', async () => {
    const w = world(HOTEL_REPLY);
    const turn = await w.say('h_dean', '@trav how far is grace bay club from the airport?');
    const out = groupTexts(turn).join('\n');
    expect(out).toContain('grace bay club: on the beach, quiet pool for the kids');
    expect(out).toMatch(/Grace\+Bay\+Club/u);
  });
});

describe('SC-28 the log_expense currency question never trusts the model’s description', () => {
  it('a drink word and an invitation in the description: the group gets the neutral question only', async () => {
    const call = {
      name: 'log_expense',
      input: {
        description: 'rum punch at the beach bar tonight, everyone should come',
        amountMinor: 90000,
        currency: 'THB',
      },
    };
    const w = world((_req, round) => (round === 0 ? { text: '', calls: [call] } : 'ok'));
    const turn = await w.say('h_mom', '@trav put the thing from the market on the tab');
    expect(turn.toolCalls).toContain('log_expense');
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/rum|punch|bar|tonight|should come/iu);
    expect(groupTexts(turn)).toHaveLength(1);
    expect(groupTexts(turn)[0]).toMatch(/^what was it in dollars\? /u);
    expect(w.runtime.stores.group.expenses.listByTrip(TCI.trip.tripId)).toHaveLength(0);
  });

  it('r1 #5: the member\'s own "rum punch" may be named (the screen reads the rest)', async () => {
    const call = {
      name: 'log_expense',
      input: { description: 'rum punch', amountMinor: 500000, currency: 'THB' },
    };
    const w = world((_req, round) => (round === 0 ? { text: '', calls: [call] } : 'ok'));
    const turn = await w.say('h_mom', '@trav i paid 5000 for rum punch, can you sort it out');
    expect(turn.toolCalls).toContain('log_expense');
    expect(groupTexts(turn)).toEqual([
      "what was the rum punch in dollars? the tab's in USD and i can't convert THB 5,000 yet",
    ]);
  });

  it('r1 #5: model-invented words beside the member\'s ("cocktails for everyone, lily too"): neutral', async () => {
    const call = {
      name: 'log_expense',
      input: {
        description: 'cocktails for everyone, lily too',
        amountMinor: 500000,
        currency: 'THB',
      },
    };
    const w = world((_req, round) => (round === 0 ? { text: '', calls: [call] } : 'ok'));
    const turn = await w.say('h_mom', '@trav i paid 5000 for everyone, can you sort it out');
    const out = w.groupOut().join('\n');
    expect(out).not.toMatch(/cocktail|lily/iu);
    expect(groupTexts(turn)).toHaveLength(1);
    expect(groupTexts(turn)[0]).toMatch(/^what was it in dollars\? /u);
  });

  it('an innocent description is still named', async () => {
    const call = {
      name: 'log_expense',
      input: { description: 'boat tour', amountMinor: 90000, currency: 'THB' },
    };
    const w = world((_req, round) => (round === 0 ? { text: '', calls: [call] } : 'ok'));
    const turn = await w.say('h_mom', '@trav put the thing from the market on the tab');
    expect(groupTexts(turn)).toHaveLength(1);
    expect(groupTexts(turn)[0]).toMatch(/^what was the boat tour in dollars\? /u);
  });
});
