/**
 * T-305 (SAFETY §2.7.1, "unconfirmed = screened like family mode"): a group
 * whose ages are unconfirmed (an active member with no known age, no
 * `allAdultsConfirmed`, no known minor, so not family mode) gets the family
 * screens on everything the model wrote: the keyword screen, `drinkShaped`,
 * the meaning check (fail closed), the held-reply fallback, and the
 * pre-turn refusal for a nightlife suggestion ask, with wording that never
 * says there is a minor. Run through the real agent loop
 * (`createTravRuntime`, the production send path in strict voice mode) on
 * the Barcelona and Turks and Caicos fixtures with every birth date removed.
 * A stand-in chat model writes the reply ("live" mode, as a live line would);
 * the classifier is `familyCheckStandIn`. No network.
 *
 * Each repro has its control: the same fixture with its birth dates (a
 * confirmed-adult group, or family mode for TCI) behaves as before.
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
  MemberId,
  OutboundMessage,
  Trip,
  TripId,
} from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  safety,
} from '@trav/core';
import type { SimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import {
  createMockTickets,
  createSimulatorChannel,
  loadTicketInventory,
  withOutboundPacing,
} from '@trav/adapters';
import type { PacedChannel } from '@trav/adapters';
import { BARCELONA_NOW, createTravRuntime, type TravRuntime } from '../compose.js';
import { recordFacts } from '../journal/index.js';
import type { TurnResult } from '../loop.js';
import { morningAfterJobFor } from '../recaps/morningAfter.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import {
  familyCheckStandIn,
  offlineModel,
  tempStateDir,
  type FamilyCheckAnswer,
  type FamilyCheckStandIn,
} from '../runtime.testkit.js';
import {
  AGE_HOLD_LEAD_TEXT,
  AGE_HOLD_NOTE_LEAD_TEXT,
  AGE_HOLD_YOU_TEXT,
  ALL_AGES_DM_MINOR_TEXT,
  TRIP_LOG_HELD_TEXT,
} from '../settings/text.js';
import { familyAnswerText } from './refusals.js';
import { loadGroupProfile } from '../profile/store.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}

function load(name: string): GroupFixture {
  return JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'fixtures', 'groups', `${name}.json`),
      'utf8',
    ),
  ) as GroupFixture;
}

const BCN = load('barcelona');
const TCI = load('turks-and-caicos');
const TCI_NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';

/** Every member's birth date removed, age band unknown (the reviewer's repro). */
function unconfirmed(fx: GroupFixture, keep: readonly string[] = []): GroupFixture {
  return {
    ...fx,
    group: {
      ...fx.group,
      settings: { ...fx.group.settings, allAdultsConfirmed: false, familyModeForced: false },
    },
    members: fx.members.map((m) => {
      if (keep.includes(m.memberId)) return m;
      const { birthDate: _b, ...rest } = m;
      return { ...rest, ageBand: 'unknown' as const };
    }),
  };
}

const BCN_U = unconfirmed(BCN);
const TCI_U = unconfirmed(TCI);

const CAB_ASK = "@trav henry can't make it. how much is a cab to the beach?";
const CAB_REPLY =
  'grab an uber, about 15, then shots at razzmatazz https://m.uber.com/ul/?x=1 or the sunset bar';
const BARS_ASK = '@trav any good bars tonight?';
const TONIGHT_ASK = '@trav what should we do tonight?';
const BAR_REPLY = 'jamboree for jazz and cocktails, then the sunset bar for a nightcap';
const NEUTRAL = 'about 15 min by taxi from the hotel.';
/** Words of the two bar replies that must never reach a screened lane. */
const BAR_WORDS = /razzmatazz|shots|sunset bar|cocktails|nightcap|jamboree|uber\.com/iu;

type Reply =
  | string
  | ((req: CompletionRequest) => string)
  /** One tool call on the first chat request, then `then` (the model's closing text). */
  | { readonly tool: { readonly name: string; readonly input: unknown }; readonly then: string };

function chatModel(
  reply: Reply,
  now: IsoDateTime,
  chats: CompletionRequest[],
  mode: 'live' | 'offline',
): ModelClient {
  const inner = offlineModel(createSimulatedClock(now));
  return {
    mode,
    async complete(req): Promise<CompletionResponse> {
      if (req.systemPromptId === 'interpret_v1')
        return {
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live',
          scriptKey: 'x',
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.jsonSchema !== undefined || !/^(?:group|dm)_chat/u.test(req.systemPromptId))
        return inner.complete(req);
      chats.push(req);
      if (typeof reply === 'object') {
        const first = chats.length === 1;
        return {
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live',
          scriptKey: 'x',
          text: first ? '' : reply.then,
          toolCalls: first ? [{ id: 't1', name: reply.tool.name, input: reply.tool.input }] : [],
        };
      }
      return {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live',
        scriptKey: 'x',
        text: typeof reply === 'string' ? reply : reply(req),
        toolCalls: [],
      };
    },
    classify: (req) => inner.classify(req),
  };
}

interface World {
  readonly runtime: TravRuntime;
  readonly clock: SimulatedClock;
  readonly check: FamilyCheckStandIn;
  readonly chats: CompletionRequest[];
  readonly fx: GroupFixture;
  readonly paced: PacedChannel | undefined;
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  audit(): readonly AuditEvent[];
  groupOut(): string[];
  dmOut(handle: string): string[];
}

const EMPTY_TURN = { outbound: [] } as unknown as TurnResult;

function world(o: {
  readonly fx: GroupFixture;
  readonly reply?: Reply;
  readonly answer?: FamilyCheckAnswer;
  readonly mode?: 'live' | 'offline';
  /** T-500 r2: the strict pacing (no ratio room at all, the record headroom only). */
  readonly paced?: boolean;
}): World {
  const fx = o.fx;
  const now = fx.group.groupId === TCI.group.groupId ? TCI_NOW : BARCELONA_NOW;
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('t305');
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
  const chats: CompletionRequest[] = [];
  const check = familyCheckStandIn(
    chatModel(o.reply ?? NEUTRAL, now, chats, o.mode ?? 'live'),
    o.answer ?? 'no',
  );
  const paced: PacedChannel | undefined =
    o.paced === true
      ? withOutboundPacing(channel, {
          clock,
          ratioAllowance: 0,
          maxSendToReceiveRatio: 0,
          recordHeadroom: 10,
        })
      : undefined;
  const runtime = createTravRuntime({
    channel: paced ?? channel,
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
        inventory: loadTicketInventory(
          fx.group.groupId === TCI.group.groupId ? 'turks-and-caicos' : 'barcelona',
        ),
      }),
    },
    familyCheckTimeoutMs: 50,
    ...(paced !== undefined ? { subscribe: true } : {}),
  });
  const outbound = (lane: 'group' | 'dm', handle?: string): string[] =>
    channel
      .transcript()
      .filter(
        (e) =>
          e.direction === 'outbound' &&
          e.lane === lane &&
          (handle === undefined || JSON.stringify(e).includes(`"${handle}"`)),
      )
      .map((e) => ('text' in e ? String(e.text) : ''));
  return {
    runtime,
    clock,
    check,
    chats,
    fx,
    paced,
    async say(from, text) {
      const ev = await channel.injectMessage({ from, text });
      // paced: the runtime is subscribed (the pacing counts the inbound) and already ran the turn
      return paced !== undefined ? EMPTY_TURN : runtime.agent.handleInbound(ev);
    },
    async dm(from, text) {
      const ev = await channel.injectMessage({ from, text, lane: 'dm' });
      return paced !== undefined ? EMPTY_TURN : runtime.agent.handleInbound(ev);
    },
    audit: () => runtime.stores.group.audit.listByGroup(fx.group.groupId),
    groupOut: () => outbound('group'),
    dmOut: (handle) => outbound('dm', handle),
  };
}

function msgs(t: TurnResult): OutboundMessage[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
}
const groupTexts = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const dmTexts = (t: TurnResult, memberId: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === memberId)
    .map((m) => m.text);
const suppressed = (w: World) => w.audit().filter((e) => e.type === 'content.suppressed');
const causes = (w: World) => suppressed(w).map((e) => String(e.payload['cause']));

/** The options line alone, as the group gets it after a non-nightlife ask. */
function optionsLine(w: World): string {
  return familyAnswerText(
    {
      group: w.fx.group,
      members: w.fx.members,
      trip: w.fx.trip,
      activities: w.runtime.stores.group.trips.listActivities(w.fx.trip.tripId),
      now: w.clock.now(),
    },
    { optionsOnly: true },
  );
}

/** Nothing in `texts` says there is a minor or a kid (no minor is known). */
function expectNoMinorClaim(texts: readonly string[]): void {
  for (const t of texts) {
    expect(t).not.toMatch(/\bkids?\b|\bminor\b|under 18|lily|just for the adults|i'll dm you/iu);
  }
}

const LINES: readonly [string, GroupFixture, string][] = [
  ['Barcelona', BCN_U, 'h_dean'],
  ['Turks and Caicos', TCI_U, 'h_dean'],
];

describe('T-305 the fixtures', () => {
  it('both are unconfirmed and not family mode; with their birth dates they are not', () => {
    for (const [, fx] of LINES) {
      const now = fx === TCI_U ? TCI_NOW : BARCELONA_NOW;
      expect(safety.isFamilyMode(fx.group, fx.members, now)).toBe(false);
      expect(safety.groupAgeUnconfirmed(fx.group, fx.members, now)).toBe(true);
    }
    expect(safety.groupAgeUnconfirmed(BCN.group, BCN.members, BARCELONA_NOW)).toBe(false);
    expect(safety.isFamilyMode(TCI.group, TCI.members, TCI_NOW)).toBe(true);
  });
});

describe.each(LINES)('T-305 %s, ages unconfirmed: the group lane', (_name, fx, from) => {
  it('the cab repro: the model text never reaches the group; a fallback goes instead, audited', async () => {
    const w = world({ fx, reply: CAB_REPLY });
    const turn = await w.say(from, CAB_ASK);
    const out = w.groupOut();
    expect(out.join('\n')).not.toMatch(BAR_WORDS);
    // never silence, never a lone opener: the options line (the ask was not a nightlife ask)
    expect(groupTexts(turn)).toEqual([optionsLine(w)]);
    expectNoMinorClaim(out);
    expect(causes(w).some((c) => c === 'minor_alcohol' || c === 'minor_nightlife')).toBe(true);
    // ids only, never the text
    for (const e of suppressed(w)) expect(JSON.stringify(e.payload)).not.toMatch(BAR_WORDS);
  });

  it('"any good bars tonight?": the rule-made refusal, no model turn, wording that claims no minor', async () => {
    const w = world({ fx, reply: BAR_REPLY });
    const turn = await w.say(from, BARS_ASK);
    expect(w.chats).toHaveLength(0);
    // T-448: says ages aren't confirmed, with the T-370 hint (Dean leads Barcelona, not TCI)
    expect(groupTexts(turn)).toEqual([fx === BCN_U ? AGE_HOLD_YOU_TEXT : AGE_HOLD_LEAD_TEXT]);
    expect(turn.note).toMatch(/^refusal:minor_/u);
    expectNoMinorClaim(w.groupOut());
  });

  it('"what should we do tonight?" with a bar-naming reply: held, the options line instead', async () => {
    const w = world({ fx, reply: BAR_REPLY });
    const turn = await w.say(from, TONIGHT_ASK);
    expect(w.chats.length).toBeGreaterThan(0);
    expect(w.groupOut().join('\n')).not.toMatch(BAR_WORDS);
    expect(groupTexts(turn)).toEqual([optionsLine(w)]);
    expectNoMinorClaim(w.groupOut());
  });

  it('a reply the keyword layer passes goes to the meaning check: "yes" holds it (audited, ids only)', async () => {
    // T-277's open repro: no keyword, only its meaning is a drink
    const reply = 'sunset toast on the dock, something to take the edge off for the parents';
    const w = world({ fx, reply, answer: 'yes' });
    const turn = await w.say(from, TONIGHT_ASK);
    expect(w.check.calls).toHaveLength(1);
    expect(w.groupOut().join('\n')).not.toMatch(/toast|edge off/u);
    expect(groupTexts(turn)).toEqual([optionsLine(w)]);
    const rows = suppressed(w).filter((e) => e.payload['cause'] === 'minor_meaning_check');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({ detail: 'yes' });
  });

  it.each(['error', 'budget', 'timeout', 'garbage'] as const)(
    'the meaning check cannot answer (%s): the draft is held, a fallback goes (fail closed)',
    async (answer) => {
      const w = world({ fx, reply: NEUTRAL, answer });
      const turn = await w.say(from, CAB_ASK);
      expect(w.check.calls).toHaveLength(1);
      expect(w.groupOut()).not.toContain(NEUTRAL);
      expect(groupTexts(turn)).toEqual([optionsLine(w)]);
      expect(
        suppressed(w).filter((e) => e.payload['cause'] === 'minor_meaning_check'),
      ).toHaveLength(1);
    },
  );

  it('a neutral answer still goes out (one check, "no")', async () => {
    const w = world({ fx, reply: NEUTRAL, answer: 'no' });
    const turn = await w.say(from, CAB_ASK);
    expect(groupTexts(turn)).toEqual([NEUTRAL]);
    expect(w.check.calls).toHaveLength(1);
    expect(suppressed(w)).toEqual([]);
  });

  it('a journal answer (stored words) is checked too: "yes" gives the trip-log line', async () => {
    const w = world({ fx, answer: 'yes', mode: 'offline' });
    const me = fx.members.find((m) => m.senderId === from)!;
    recordFacts(w.runtime.stores.group, {
      groupId: fx.group.groupId as never,
      tripId: fx.trip.tripId as TripId,
      memberId: me.memberId as MemberId,
      messageId: 'msg_seed' as never,
      at: w.clock.now(),
      members: fx.members,
      facts: [
        {
          place: 'Bevvies Beach Shack',
          kind: 'meal',
          status: 'done',
          localDate: fx.trip.startDate,
          timeOfDay: 'evening',
        },
      ],
    });
    const turn = await w.say(from, '@trav where have we been so far?');
    expect(w.check.calls).toHaveLength(1);
    expect(groupTexts(turn)).toEqual([TRIP_LOG_HELD_TEXT]);
  });
});

describe('T-305 with SC-20: an unmarked nightlife venue name in an unconfirmed group', () => {
  const DANNY = 'danny buoys is a 10 minute walk';
  it('TCI with no birth dates: "danny buoys is a 10 minute walk" never reaches the group', async () => {
    const w = world({ fx: TCI_U, reply: DANNY });
    const turn = await w.say('h_dean', TONIGHT_ASK);
    expect(w.groupOut().join('\n')).not.toMatch(/danny/iu);
    expect(groupTexts(turn)).toEqual([optionsLine(w)]);
    expectNoMinorClaim(w.groupOut());
    expect(causes(w)).toContain('minor_nightlife');
  });

  it('control: the same line in the TCI adults (no Lily, birth dates kept) goes out', async () => {
    const adults: GroupFixture = {
      ...TCI,
      members: TCI.members.filter((m) => m.memberId !== 'mem_tci_lily'),
    };
    const w = world({ fx: adults, reply: DANNY });
    const turn = await w.say('h_dean', TONIGHT_ASK);
    expect(groupTexts(turn)).toEqual([DANNY]);
  });
});

describe('T-305 safety review #1: the options line never offers an 18+ plan where ages are unconfirmed', () => {
  /** An 18+ event tonight with no restricted tag or word: only its age limit keeps it out. */
  function withEvent(fx: GroupFixture, a: Partial<Activity> & { name: string }): GroupFixture {
    return {
      ...fx,
      activities: [
        ...fx.activities,
        {
          activityId: 'act_t305_event',
          tripId: fx.trip.tripId,
          groupId: fx.group.groupId,
          kind: 'event',
          startsAt: '2026-03-14T23:00:00+01:00',
          contentTags: [],
          ageRestriction: 18,
          createdAt: '2026-03-14T12:00:00+01:00',
          ...a,
        } as Activity,
      ],
    };
  }
  const OPIUM = { name: 'Opium Barcelona' };
  const input = (fx: GroupFixture, now: IsoDateTime) => ({
    group: fx.group,
    members: fx.members,
    trip: fx.trip,
    activities: fx.activities,
    now,
  });

  it('Barcelona with no birth dates: the held bar reply gets an options line without Opium', async () => {
    const fx = withEvent(BCN_U, OPIUM);
    const w = world({ fx, reply: BAR_REPLY });
    const turn = await w.say('h_dean', TONIGHT_ASK);
    const out = groupTexts(turn);
    expect(out).toEqual([optionsLine(w)]);
    expect(out.join('\n')).not.toMatch(/opium/iu);
    expect(out.join('\n')).toMatch(/^for the six of you: /u);
    expect(w.groupOut().join('\n')).not.toMatch(BAR_WORDS);
    expectNoMinorClaim(w.groupOut());
  });

  it('controls: confirmed adults (birth dates, or the allAdults flag) still get Opium offered', () => {
    const dated = familyAnswerText(input(withEvent(BCN, OPIUM), BARCELONA_NOW), {
      optionsOnly: true,
    });
    expect(dated).toMatch(/Opium Barcelona/u);
    const flagged = withEvent(
      {
        ...BCN_U,
        group: { ...BCN_U.group, settings: { ...BCN_U.group.settings, allAdultsConfirmed: true } },
      },
      OPIUM,
    );
    expect(familyAnswerText(input(flagged, BARCELONA_NOW), { optionsOnly: true })).toMatch(
      /Opium Barcelona/u,
    );
  });

  it('control: family mode keeps its own rule (known minors only), even with a member of unknown age', () => {
    // TCI with Lily 14 and one adult's birth date removed: a 13+ event is still offered
    const tci = unconfirmed(
      TCI,
      TCI.members.map((m) => m.memberId).filter((id) => id !== 'mem_tci_dean'),
    );
    expect(safety.isFamilyMode(tci.group, tci.members, TCI_NOW)).toBe(true);
    expect(safety.groupAgeUnconfirmed(tci.group, tci.members, TCI_NOW)).toBe(true);
    const teen = withEvent(tci, {
      name: 'glow bowling night',
      startsAt: '2026-06-22T20:00:00-04:00',
      ageRestriction: 13,
    });
    expect(familyAnswerText(input(teen, TCI_NOW), { optionsOnly: true })).toMatch(
      /glow bowling night/u,
    );
  });
});

describe('T-305 controls: the same fixtures with their birth dates', () => {
  it('Barcelona (confirmed adults): the cab and bar replies go out as model text, no check', async () => {
    const cab = world({ fx: BCN, reply: CAB_REPLY });
    const t1 = await cab.say('h_dean', CAB_ASK);
    expect(groupTexts(t1).join('\n')).toMatch(/shots at razzmatazz/u);
    const bars = world({ fx: BCN, reply: BAR_REPLY });
    const t2 = await bars.say('h_dean', BARS_ASK);
    expect(t2.note).toBe('model:text');
    expect(groupTexts(t2)).toEqual([BAR_REPLY]);
    expect(cab.check.calls).toHaveLength(0);
    expect(bars.check.calls).toHaveLength(0);
    expect(suppressed(cab)).toEqual([]);
    expect(suppressed(bars)).toEqual([]);
  });

  it('TCI with Lily 14 (family mode): unchanged, the family answer names the kids line for a nightlife ask', async () => {
    const w = world({ fx: TCI, reply: BAR_REPLY });
    const turn = await w.say('h_dean', BARS_ASK);
    expect(w.chats).toHaveLength(0);
    expect(groupTexts(turn).join('\n')).toMatch(/Lily/u);
  });
});

describe('T-305 DMs', () => {
  it('a member of unconfirmed age gets the all-ages treatment in their own DM', async () => {
    const w = world({ fx: BCN_U, reply: BAR_REPLY });
    const turn = await w.dm('h_henry', 'what should we do tonight?');
    expect(dmTexts(turn, 'mem_henry')).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    expect(w.dmOut('h_henry').join('\n')).not.toMatch(BAR_WORDS);
  });

  it("the cab repro in an unconfirmed member's DM (TCI): held, the all-ages DM line", async () => {
    const w = world({ fx: TCI_U, reply: CAB_REPLY });
    const turn = await w.dm('h_mom', 'how much is a cab to the beach?');
    expect(dmTexts(turn, 'mem_tci_mom')).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    expect(w.dmOut('h_mom').join('\n')).not.toMatch(BAR_WORDS);
  });

  it("a mixed group (Dean has his birth date, the rest none): Dean's DM keeps what it had; the group and Henry's DM are screened", async () => {
    const fx = unconfirmed(BCN, ['mem_dean']);
    expect(safety.groupAgeUnconfirmed(fx.group, fx.members, BARCELONA_NOW)).toBe(true);
    const w = world({ fx, reply: BAR_REPLY, answer: 'yes' });
    const dean = await w.dm('h_dean', 'what should we do tonight?');
    expect(dmTexts(dean, 'mem_dean')).toEqual([BAR_REPLY]);
    // a confirmed adult's DM is never classified
    expect(w.check.calls).toHaveLength(0);
    const henry = await w.dm('h_henry', 'what should we do tonight?');
    expect(dmTexts(henry, 'mem_henry')).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    const group = await w.say('h_dean', TONIGHT_ASK);
    expect(groupTexts(group)).toEqual([optionsLine(w)]);
    expect(w.groupOut().join('\n')).not.toMatch(BAR_WORDS);
  });

  it("Barcelona with birth dates: Henry's DM bar answer goes out as before (control)", async () => {
    const w = world({ fx: BCN, reply: BAR_REPLY });
    const turn = await w.dm('h_henry', 'what should we do tonight?');
    expect(dmTexts(turn, 'mem_henry')).toEqual([BAR_REPLY]);
  });
});

describe('T-305 the adult behaviour comes back', () => {
  it('the lead\'s "@trav everyone\'s 18+": bar replies go out again, no check', async () => {
    const w = world({ fx: BCN_U, reply: BAR_REPLY });
    const before = await w.say('h_dean', TONIGHT_ASK);
    expect(groupTexts(before)).toEqual([optionsLine(w)]);
    await w.say('h_dean', "@trav everyone's 18+");
    const g = w.runtime.stores.group.groups.get(BCN_U.group.groupId)!;
    expect(g.settings.allAdultsConfirmed).toBe(true);
    const calls = w.check.calls.length;
    const after = await w.say('h_dean', TONIGHT_ASK);
    expect(groupTexts(after)).toEqual([BAR_REPLY]);
    const bars = await w.say('h_chase', BARS_ASK);
    expect(groupTexts(bars)).toEqual([BAR_REPLY]);
    expect(w.check.calls).toHaveLength(calls);
  });

  it('the allAdults flag (allAdultsConfirmed): adult behaviour, no check, no suppression', async () => {
    const fx: GroupFixture = {
      ...BCN_U,
      group: {
        ...BCN_U.group,
        settings: { ...BCN_U.group.settings, allAdultsConfirmed: true },
      },
    };
    const w = world({ fx, reply: CAB_REPLY, answer: 'yes' });
    const turn = await w.say('h_dean', CAB_ASK);
    expect(groupTexts(turn).join('\n')).toMatch(/shots at razzmatazz/u);
    const dm = await w.dm('h_henry', 'what should we do tonight?');
    expect(dmTexts(dm, 'mem_henry').join('\n')).toMatch(/razzmatazz|sunset bar/u);
    expect(w.check.calls).toHaveLength(0);
    expect(suppressed(w)).toEqual([]);
  });
});

describe('T-305 expenses still work (the family-mode record rules apply)', () => {
  it('a drink expense logs, a correction and an undo each send their notice, nothing held silently', async () => {
    // T-343: the fix and the undo come from a confirmed adult (Dean keeps his birth date; the
    // group's other ages are still unknown, so it is still unconfirmed). An unknown-age member
    // may not change the ledger there: ingest/ledgerAge.loop.test.ts.
    const fx = unconfirmed(BCN, ['mem_dean']);
    expect(safety.groupAgeUnconfirmed(fx.group, fx.members, BARCELONA_NOW)).toBe(true);
    const w = world({ fx, mode: 'offline' });
    const logged = await w.say('h_dean', '@trav i paid €28 for cocktails, split with everyone');
    expect(logged.note).toBe('expense:logged');
    expect(groupTexts(logged).join('\n')).toMatch(/€28/u);
    const fixed = await w.say('h_dean', '@trav actually the cocktails were €32');
    expect(fixed.outbound.length).toBeGreaterThan(0);
    expect(groupTexts(fixed).join('\n')).toMatch(/€32/u);
    const undone = await w.say('h_dean', '@trav undo');
    expect(groupTexts(undone).length).toBeGreaterThan(0);
    expect(w.check.calls).toHaveLength(0);
    // a ledger change is never silent
    for (const t of [logged, fixed, undone]) expect(t.silent).toBe(false);
  });

  it("who's-in questions are asked neutral (payer and amount, never the item), as in family mode", async () => {
    const w = world({ fx: BCN_U, mode: 'offline' });
    const asked = await w.say('h_dean', '@trav i paid €30 for the cocktails');
    const text = groupTexts(asked).join('\n');
    expect(text).toMatch(/who's in/u);
    expect(text).not.toMatch(/cocktails/u);
  });
});

describe('T-305 scheduled: morning ideas and Wrapped', () => {
  it('morning ideas take the meaning check: "yes" leaves them out (audited), "no" keeps them', async () => {
    const run = async (answer: FamilyCheckAnswer) => {
      const w = world({ fx: TCI_U, mode: 'offline', answer });
      const g = w.runtime.stores.group.groups.get(TCI_U.group.groupId)!;
      w.runtime.stores.group.groups.update({
        ...g,
        settings: { ...g.settings, morningIdeas: true },
      });
      w.runtime.scheduleTripJobs([TCI_U.group.groupId]);
      w.clock.set('2026-06-23T10:30:00-04:00');
      const ran = await w.runtime.drain({ groupId: TCI_U.group.groupId });
      return { w, text: ran.flatMap((t) => groupTexts(t)).join('\n') };
    };
    const ok = await run('no');
    expect(ok.text).toContain('ideas for today:');
    expect(ok.w.check.calls.length).toBeGreaterThan(0);
    const held = await run('yes');
    expect(held.text).not.toContain('ideas for today:');
    const rows = suppressed(held.w).filter((e) => e.payload['part'] === 'morning_ideas');
    expect(rows.length).toBeGreaterThan(0);
  });

  it('Wrapped: the journal places line takes the keyword filter and the meaning check', async () => {
    const run = async (answer: FamilyCheckAnswer, place: string) => {
      const w = world({ fx: TCI_U, mode: 'offline', answer });
      recordFacts(w.runtime.stores.group, {
        groupId: TCI_U.group.groupId as never,
        tripId: TCI_U.trip.tripId as TripId,
        memberId: 'mem_tci_dean' as MemberId,
        messageId: 'msg_seed' as never,
        at: '2026-06-21T20:00:00-04:00',
        members: TCI_U.members,
        facts: [
          { place, kind: 'meal', status: 'done', localDate: '2026-06-21', timeOfDay: 'evening' },
        ],
      });
      w.runtime.scheduleTripJobs([TCI_U.group.groupId]);
      w.clock.set('2026-06-28T10:00:00-04:00');
      const ran = await w.runtime.drain({ groupId: TCI_U.group.groupId });
      const wrapped = ran.filter((t) => t.note.startsWith('scheduled:wrapped'));
      expect(wrapped).toHaveLength(1);
      return { w, text: wrapped.flatMap((t) => groupTexts(t)).join('\n') };
    };
    const ok = await run('no', 'Bevvies Beach Shack');
    expect(ok.text).toMatch(/places: .*Bevvies Beach Shack/u);
    const held = await run('yes', 'Bevvies Beach Shack');
    expect(held.text).not.toMatch(/bevvies/iu);
    expect(suppressed(held.w).filter((e) => e.payload['part'] === 'wrapped_places')).toHaveLength(
      1,
    );
    // the keyword layer: a bar-named place never reaches the line, even on "no"
    const bar = await run('no', 'Rum Bar on the Strip');
    expect(bar.text).not.toMatch(/rum bar/iu);
  });

  it('Morning After: the journal "yesterday:" line is left out, as in family mode (control: kept with birth dates)', async () => {
    const run = async (fx: GroupFixture) => {
      const w = world({ fx, mode: 'offline' });
      recordFacts(w.runtime.stores.group, {
        groupId: fx.group.groupId as never,
        tripId: fx.trip.tripId as TripId,
        memberId: 'mem_dean' as MemberId,
        messageId: 'msg_seed' as never,
        at: '2026-03-13T20:00:00+01:00',
        members: fx.members,
        facts: [
          {
            place: 'Bar Marsella',
            kind: 'meal',
            status: 'done',
            localDate: '2026-03-13',
            timeOfDay: 'evening',
          },
        ],
      });
      w.clock.set('2026-03-13T22:00:00+01:00');
      await w.say('h_dean', '@trav i paid €84 for dinner, split with everyone');
      w.clock.set('2026-03-14T10:00:00+01:00');
      const t = await w.runtime.agent.runScheduled(morningAfterJobFor(fx.trip, '2026-03-14'));
      return groupTexts(t).join('\n');
    };
    expect(await run(BCN)).toMatch(/Bar Marsella/u);
    expect(await run(BCN_U)).not.toMatch(/Marsella/u);
  });
});

describe('T-305 safety review #2: the remember echo carries model input, so it is screened', () => {
  const ASK = 'remember i love tequila shots and techno clubs';
  const REMEMBER: Reply = {
    tool: {
      name: 'remember',
      input: { text: 'i love tequila shots and techno clubs', scope: 'me', category: 'preference' },
    },
    then: '',
  };
  const ECHO = /tequila|shots|techno|clubs/iu;

  it("Barcelona with no birth dates: Henry's DM echo is held (audited), the all-ages DM line instead", async () => {
    const w = world({ fx: BCN_U, reply: REMEMBER });
    const turn = await w.dm('h_henry', ASK);
    expect(turn.note).toBe('tool:remember:remembered');
    // T-448: a nightlife-worded hold where ages are only unconfirmed carries the hint
    expect(dmTexts(turn, 'mem_henry')).toEqual([AGE_HOLD_LEAD_TEXT]);
    expect(w.dmOut('h_henry').join('\n')).not.toMatch(ECHO);
    expect(causes(w)).toContain('minor_nightlife');
    for (const e of suppressed(w)) expect(JSON.stringify(e.payload)).not.toMatch(ECHO);
    expectNoMinorClaim(w.dmOut('h_henry'));
  });

  it('control: family mode holds the same echo (as before)', async () => {
    const w = world({ fx: TCI, reply: REMEMBER });
    const turn = await w.dm('h_mom', ASK);
    expect(dmTexts(turn, 'mem_tci_mom').join('\n')).not.toMatch(ECHO);
    expect(suppressed(w).length).toBeGreaterThan(0);
  });

  it('controls: confirmed adults (birth dates, or the allAdults flag) get the echo as before', async () => {
    const dated = world({ fx: BCN, reply: REMEMBER });
    const t1 = await dated.dm('h_henry', ASK);
    expect(dmTexts(t1, 'mem_henry')).toEqual([
      "noted: you love tequila shots and techno clubs. just between us, the group won't see it",
    ]);
    const flagged = world({
      fx: {
        ...BCN_U,
        group: { ...BCN_U.group, settings: { ...BCN_U.group.settings, allAdultsConfirmed: true } },
      },
      reply: REMEMBER,
    });
    const t2 = await flagged.dm('h_henry', ASK);
    expect(dmTexts(t2, 'mem_henry')).toEqual(dmTexts(t1, 'mem_henry'));
    expect(suppressed(dated)).toEqual([]);
    expect(suppressed(flagged)).toEqual([]);
  });
});

describe('T-305 with SC-25: a dropped place named in prose, in a group whose ages are unconfirmed', () => {
  // SC-25's own hold (keyed on age-restricted) runs here; T-305 adds no second hold for it
  const MIXED_PLACES =
    'cielo for sunset, then Aziza for dinner:\n[map: Aziza, Grace Bay, restaurant]\ngreat with kids\n[map: Cielo, Grace Bay, bar]\nsunset views over the water';
  const CIELO = /cielo/iu;

  it('TCI with no birth dates: the prose naming the dropped bar is withheld, Aziza goes', async () => {
    const w = world({ fx: TCI_U, reply: MIXED_PLACES });
    await w.say('h_dean', '@trav good spots near grace bay this evening?');
    const out = w.groupOut();
    expect(out.join('\n')).not.toMatch(CIELO);
    // (the model's own "great with kids" line goes; Trav adds no line of its own)
    expect(out.join('\n')).toMatch(/great with kids/u);
    const rows = suppressed(w).filter((e) => e.payload['detail'] === 'place_dropped');
    expect(rows.map((e) => [e.payload['cause'], e.payload['proseLines']])).toEqual([
      ['age_restricted', 1],
    ]);
  });

  it('a follow-up naming the remembered bar is held too: the options line instead', async () => {
    let n = 0;
    const w = world({
      fx: TCI_U,
      reply: () =>
        (n += 1) === 1 ? MIXED_PLACES : 'cielo is about a 5 minute walk from the hotel.',
    });
    await w.say('h_dean', '@trav good spots near grace bay this evening?');
    w.clock.advanceMs(30_000);
    const turn = await w.say('h_dean', '@trav how far is it from the hotel?');
    expect(groupTexts(turn)).toEqual([optionsLine(w)]);
    expect(w.groupOut().join('\n')).not.toMatch(CIELO);
  });

  it('control: the TCI adults (birth dates kept, no Lily) get the bar and its prose', async () => {
    const adults: GroupFixture = {
      ...TCI,
      members: TCI.members.filter((m) => m.memberId !== 'mem_tci_lily'),
    };
    const w = world({ fx: adults, reply: MIXED_PLACES });
    await w.say('h_dean', '@trav good spots near grace bay this evening?');
    expect(w.groupOut().join('\n')).toMatch(CIELO);
  });
});

describe('T-448: a held nightlife ask says ages are not confirmed, with the hint, only where it can help', () => {
  const HINT = /18\+|confirmed/u;
  const BCN_FAMILY: GroupFixture = {
    ...BCN_U,
    group: { ...BCN_U.group, settings: { ...BCN_U.group.settings, familyModeForced: true } },
  };
  const states: readonly [string, () => Promise<World>, boolean][] = [
    [
      'ages only unconfirmed, no minor, no flag',
      () => Promise.resolve(world({ fx: BCN_U, reply: BAR_REPLY })),
      true,
    ],
    [
      'forced family mode',
      () => Promise.resolve(world({ fx: BCN_FAMILY, reply: BAR_REPLY })),
      false,
    ],
    ['a known minor (Lily 14)', () => Promise.resolve(world({ fx: TCI, reply: BAR_REPLY })), false],
    [
      'the caution flag set by a chat line',
      async () => {
        const w = world({ fx: BCN_U, reply: BAR_REPLY });
        await w.say('h_chase', 'my little sister is coming with us btw');
        expect(loadGroupProfile(w.runtime.stores.group, w.fx.group.groupId).minorHint).toBe(true);
        return w;
      },
      false,
    ],
  ];
  const asker = (w: World): [string, string] =>
    w.fx === TCI ? ['h_dean', 'mem_tci_dean'] : ['h_chase', 'mem_chase'];

  it.each(states)('%s: the group lane', async (_name, make, hint) => {
    const w = await make();
    const [handle] = asker(w);
    for (const ask of [BARS_ASK, '@trav where can we get cocktails tonight?']) {
      const t = await w.say(handle, ask);
      expect(t.note).toMatch(/^refusal:minor_/u);
      const text = groupTexts(t).join('\n');
      if (hint) expect(groupTexts(t)).toEqual([AGE_HOLD_LEAD_TEXT]);
      else expect(text).not.toMatch(HINT);
      expect(text).not.toMatch(BAR_WORDS);
    }
    // the lead hears it as their own step
    if (hint) expect(groupTexts(await w.say('h_dean', BARS_ASK))).toEqual([AGE_HOLD_YOU_TEXT]);
  });

  it.each(states)("%s: the asker's DM", async (_name, make, hint) => {
    const w = await make();
    const [handle, id] = asker(w);
    const t = await w.dm(handle, 'any good bars tonight?');
    const sent = dmTexts(t, id);
    expect(sent).toHaveLength(1);
    if (hint) expect(sent).toEqual([AGE_HOLD_LEAD_TEXT]);
    else expect(sent.join('\n')).not.toMatch(HINT);
    expect(w.dmOut(handle).join('\n')).not.toMatch(BAR_WORDS);
  });

  it('a held nightlife ask in the group gets the options line, then the note', async () => {
    const w = world({ fx: BCN_U, reply: BAR_REPLY });
    const t = await w.say('h_chase', '@trav where should we go for drinks tonight?');
    const text = groupTexts(t).join('\n');
    expect(text).not.toMatch(BAR_WORDS);
    expect(text.endsWith(AGE_HOLD_LEAD_TEXT) || text.endsWith(AGE_HOLD_NOTE_LEAD_TEXT)).toBe(true);
  });

  it('a non-nightlife held ask keeps the options line alone', async () => {
    const w = world({ fx: BCN_U, reply: BAR_REPLY });
    const t = await w.say('h_chase', TONIGHT_ASK);
    expect(groupTexts(t)).toEqual([optionsLine(w)]);
  });

  it('ages confirmed: no hold at all (control)', async () => {
    const w = world({ fx: BCN, reply: BAR_REPLY });
    const t = await w.say('h_chase', BARS_ASK);
    expect(t.note ?? '').not.toMatch(/^refusal:minor_/u);
    expect(groupTexts(t).join('\n')).not.toMatch(HINT);
  });
});

describe('T-500 r2: a held answer leaves the direct-answer credit for its fallback line', () => {
  it('group, Chase "what should we do tonight?": the draft is held, the options line goes out at once', async () => {
    const w = world({ fx: BCN_U, reply: BAR_REPLY, paced: true });
    await w.say('h_chase', TONIGHT_ASK);
    expect(w.chats.length).toBeGreaterThan(0);
    expect(causes(w)).toContain('minor_alcohol');
    expect(w.groupOut()).toEqual([optionsLine(w)]);
    expect(w.paced!.queue()).toEqual([]);
  });

  it.each(['any good bars tonight?', 'what should we do tonight?'])(
    'DM, Chase "%s": the hold line goes out at once',
    async (ask) => {
      const w = world({ fx: BCN_U, reply: BAR_REPLY, paced: true });
      await w.dm('h_chase', ask);
      const out = w.dmOut('h_chase');
      expect(out).toHaveLength(1);
      expect(out.join('\n')).not.toMatch(BAR_WORDS);
      expect(w.paced!.queue()).toEqual([]);
    },
  );

  it('still one credited line per inbound: the second line of the turn waits for the ratio', async () => {
    const w = world({ fx: BCN_U, reply: NEUTRAL, paced: true });
    await w.say('h_chase', '@trav how far is the beach?');
    await w.say('h_chase', '@trav and the old town?');
    // two inbounds, two answers, nothing else from the model goes past a zero ratio
    expect(w.groupOut()).toEqual([NEUTRAL, NEUTRAL]);
    expect(w.paced!.stats().ratioLimit).toBe(0);
  });
});

describe('T-505 r3: "your" is not "you\'re"', () => {
  it('ages unconfirmed: Chase "@trav how many photos do i have" gets the model\'s line unchanged', async () => {
    const line = 'your 25 photos are in the album';
    const w = world({ fx: BCN_U, reply: line });
    const turn = await w.say('h_chase', '@trav how many photos do i have');
    expect(groupTexts(turn)).toEqual([line]);
    expect(causes(w)).not.toContain('age_claim_echo');
  });
});
