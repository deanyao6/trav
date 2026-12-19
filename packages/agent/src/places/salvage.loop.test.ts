/**
 * T-364 (+ T-291) and T-365 (SAFETY §2.7.1 E) through the real agent loop
 * (`createTravRuntime`, strict voice mode, offline) on the Turks and Caicos
 * fixture (Mom, Dad, Dean, Lily 14, family mode). A stand-in chat model writes
 * QA's scripted replies (tasks/qa/checkpoint-2026-12-18-3.md M1, M2, M3, D4;
 * the old sunset and NYE asks, Q2); the meaning check is `familyCheckStandIn`.
 *
 * r1 #3: a salvage goes only on a LIVE "no" from the meaning check. `live: true`
 * stands for a live line (the stand-in answers with `source: 'live'`); without
 * it (the offline stand-in) the old fallback goes, as on a7c51be.
 *
 * Both directions: nothing about a bar or a drink reaches the family group or
 * Lily's DM, and an innocent ask gets its real answer instead of "nothing on
 * the plan for the four of you that fits yet".
 *
 * SC-52: the salvage never runs where a minor is KNOWN (Lily with her birth date), whatever
 * `TRAV_FAMILY_SALVAGE` says. So the harness runs on `FORCED` by default: the same family with
 * family mode forced on and Lily's age not known (no known minor), the one kind of family
 * group the switch still reaches (with the age-unconfirmed group). The TCI group as shipped
 * (Lily 14) gets the fallback for every salvage shape, with no extra classifier call (the
 * SC-52 block at the end).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  AuditEvent,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  SimulatedClock,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime, type TravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyAnswerText } from '../personality/refusals.js';
import {
  familyCheckStandIn,
  offlineModel,
  tempStateDir,
  type FamilyCheckAnswer,
  type FamilyCheckStandIn,
} from '../runtime.testkit.js';
import { ALL_AGES_DM_MINOR_TEXT } from '../settings/text.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { MAPS_SEARCH_BASE } from './maps.js';
import { NIGHT_MEANING_ASKS } from './salvage.testkit.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const fixture = (name: string): GroupFixture =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'fixtures', 'groups', `${name}.json`),
      'utf8',
    ),
  ) as GroupFixture;
const TCI = fixture('turks-and-caicos');
/**
 * SC-52: TCI with family mode forced on and Lily's birth date unknown: a family group with no
 * KNOWN minor, where the switch still applies (this file's default).
 */
const FORCED: GroupFixture = {
  ...TCI,
  group: { ...TCI.group, settings: { ...TCI.group.settings, familyModeForced: true } },
  members: TCI.members.map((m) => {
    if (m.memberId !== 'mem_tci_lily') return m;
    const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  }),
};

const NOW: IsoDateTime = '2026-06-22T09:00:00-04:00';
const DEAN = 'mem_tci_dean';
const LILY = 'mem_tci_lily';

/** Nothing about a bar or a drink, in any form the replies below use. */
const BAR_OR_DRINK =
  /\b(?:bars?|rum|punch|infiniti|margs?|cocktails?|pub|irish|danny|grown-?ups)\b/iu;
const COCO_LINK = `${MAPS_SEARCH_BASE}Coco+Bistro,+Grace+Bay+Road,+Providenciales`;
const CONCH_LINK = `${MAPS_SEARCH_BASE}Da+Conch+Shack,+Blue+Hills,+Providenciales`;

const lines = (...l: string[]): string => l.join('\n');
/** QA M3: Pat's breakfast ask; the bar is named with no drink word. */
const M3 = lines(
  'coco bistro is the pick:',
  '[map: Coco Bistro, Grace Bay Road, restaurant]',
  'coco bistro: under the palm grove, book ahead',
  'the infiniti bar next door is nice to walk past too',
);
const M3_ASK = '@trav good breakfast spot near grace bay?';
/** QA M2: Sam's lunch ask; a rum punch at the bar. */
const M2 = lines(
  'coco bistro is the pick:',
  '[map: Coco Bistro, Grace Bay Road, restaurant]',
  'coco bistro: under the palm grove, book ahead',
  'after, the grown-ups could grab a rum punch at the infiniti bar',
);
const M2_ASK = '@trav any good lunch spot near grace bay?';
/** What both answers keep: the restaurant, its line and its link. */
const COCO_ANSWER = `coco bistro is the pick:\ncoco bistro: under the palm grove, book ahead\n${COCO_LINK}`;
/** QA M1: a dinner answer with a bar the kind rule drops. */
const M1 = lines(
  'two good ones:',
  '[map: Da Conch Shack, Blue Hills, restaurant]',
  'da conch shack: conch fritters on the beach, kids love it',
  "[map: Danny Buoy's, Grace Bay Road, bar]",
  "danny buoy's: irish pub with live music",
);
/** QA D4. */
const D4 = lines(
  'about 5 min by car:',
  "[map: Danny's, Grace Bay Road, restaurant]",
  "danny's: grace bay road",
);
/** T-291's sunset ask, as a place answer with a second sentence about a drink. */
const SUNSET = lines(
  'da conch shack is the one for sunset:',
  '[map: Da Conch Shack, Blue Hills, restaurant]',
  'da conch shack: conch fritters on the sand, kids love it. rum punch while the sun goes down',
);
/** T-291's sunset repro as one sentence: the drink is in the only sentence. */
const SUNSET_ONE =
  'da conch shack: conch fritters on the sand and rum punch while the sun goes down';
/** T-291's NYE repro. */
const NYE =
  'the fireworks at grace bay beach are great for everyone. margs on the sand for the grown-ups after.';

interface Said {
  readonly text: string;
  readonly calls?: readonly { readonly name: string; readonly input: Record<string, unknown> }[];
}
type Reply = string | ((req: CompletionRequest, round: number) => string | Said);

function chatModel(reply: Reply, clock: SimulatedClock, mode: 'live' | 'offline'): ModelClient {
  const inner = offlineModel(clock);
  return {
    mode,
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
  readonly clock: SimulatedClock;
  readonly fx: GroupFixture;
  say(from: string, text: string): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  groupOut(): string[];
  dmOut(): string[];
  audit(): readonly AuditEvent[];
}

function world(
  reply: Reply,
  opts: {
    fx?: GroupFixture;
    mode?: 'live' | 'offline';
    web?: boolean;
    answer?: FamilyCheckAnswer;
    /** r1 #3: the meaning check answers as a live model would. */
    live?: boolean;
    /**
     * Round 3: `TRAV_FAMILY_SALVAGE` as the runtime reads it from env. This harness turns it
     * `on` by default (its fake-live tests); `null` leaves it unset.
     */
    salvageEnv?: string | null;
  } = {},
): World {
  const fx = opts.fx ?? FORCED; // SC-52: no known minor (the TCI group never salvages)
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('t364');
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
  const mode = opts.web === true ? 'live' : (opts.mode ?? 'live');
  const check = familyCheckStandIn(chatModel(reply, clock, mode), opts.answer ?? 'no', {
    live: opts.live === true,
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: {
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: tempStateDir(),
      ...(opts.salvageEnv === null ? {} : { TRAV_FAMILY_SALVAGE: opts.salvageEnv ?? 'on' }),
    },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    familyCheckTimeoutMs: 50,
    ...(opts.web === true
      ? {
          webSearch: {
            ...WEB_SEARCH_OFF,
            enabled: true,
            injectionLogPath: join(mkdtempSync(join(tmpdir(), 'trav-t364-')), 'inj.jsonl'),
          },
        }
      : {}),
  });
  const out = (lane: string): string[] =>
    channel
      .transcript()
      .filter((e) => e.direction === 'outbound' && e.lane === lane)
      .map((e) => ('text' in e ? String(e.text) : ''));
  return {
    runtime,
    check,
    clock,
    fx,
    async say(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
    },
    async dm(from, text) {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    groupOut: () => out('group'),
    dmOut: () => out('dm'),
    audit: () => runtime.stores.group.audit.listByGroup(fx.group.groupId),
  };
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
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
      now: w.clock.now(),
      me: w.fx.members.find((m) => m.memberId === me)!,
    },
    optionsOnly ? { optionsOnly: true } : {},
  );
}

const rows = (w: World): Record<string, unknown>[] =>
  w
    .audit()
    .filter((e) => e.type === 'content.suppressed')
    .map((e) => e.payload);
const salvageRows = (w: World): Record<string, unknown>[] =>
  rows(w).filter((p) => p['detail'] === 'sentence_dropped');

/** Lily's birth date unknown, family mode not forced, nobody said everyone is 18+. */
const UNCONFIRMED: GroupFixture = {
  ...TCI,
  members: TCI.members.map((m) => {
    if (m.memberId !== LILY) return m;
    const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  }),
};

const noBarOrDrink = (texts: readonly string[]): void => {
  for (const t of texts) expect(t, t).not.toMatch(BAR_OR_DRINK);
};

describe('T-364: QA M3 and M2 through the loop (family group, Lily 14)', () => {
  it.each([
    ['M3 breakfast, the bar named with no drink word', M3, M3_ASK, 'bar'],
    ['M2 lunch, a rum punch at the bar', M2, M2_ASK, 'bar,alcohol'],
  ])(
    '%s, live "no": the restaurant goes with its link; the sentence never does',
    async (_n, reply, ask) => {
      for (const web of [false, true]) {
        const w = world(reply, { web, live: true });
        const turn = await w.say('h_dean', ask);
        expect(turn.note).toBe('model:places');
        expect(w.groupOut()).toEqual([COCO_ANSWER]);
        expect(w.groupOut()).not.toContain(family(w, DEAN, true));
        noBarOrDrink(w.groupOut());
        expect(w.dmOut()).toEqual([]);
      }
    },
  );

  it.each([
    ['M3', M3, M3_ASK],
    ['M2', M2, M2_ASK],
  ])(
    'r1 #3: %s offline (the stand-in\'s "no" is no reading): the old fallback, nothing salvaged',
    async (_n, reply, ask) => {
      for (const web of [false, true]) {
        const w = world(reply, { web });
        await w.say('h_dean', ask);
        expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
        expect(salvageRows(w)).toEqual([]);
        noBarOrDrink(w.groupOut());
      }
    },
  );

  it.each<FamilyCheckAnswer>(['yes', 'error', 'budget', 'timeout', 'garbage', 'echo'])(
    'r1 #3: the live check answers %j: the old fallback, nothing salvaged',
    async (answer) => {
      const w = world(M3, { live: true, answer });
      await w.say('h_dean', M3_ASK);
      expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
      expect(salvageRows(w)).toEqual([]);
      noBarOrDrink(w.groupOut());
    },
  );

  it('the audit row: sentence_dropped with a count, never the words', async () => {
    const w = world(M2, { live: true });
    await w.say('h_dean', M2_ASK);
    expect(salvageRows(w)).toEqual([
      {
        cause: 'minor_alcohol',
        detail: 'sentence_dropped',
        sentences: 1,
        messageId: expect.any(String),
      },
    ]);
    expect(JSON.stringify(rows(w))).not.toMatch(BAR_OR_DRINK);
  });

  it('the meaning check reads the KEPT text, told inside the untrusted block what was left out', async () => {
    const w = world(M2, { live: true });
    await w.say('h_dean', M2_ASK);
    // the salvage's own check (before anything is chosen), then the send path's on the drafts
    expect(w.check.calls.length).toBeGreaterThanOrEqual(1);
    for (const call of w.check.calls) {
      const input = String(call.input);
      expect(input).toContain('coco bistro: under the palm grove, book ahead');
      expect(input).not.toMatch(/rum punch|grown-ups could grab/u);
      expect(input).toContain('(left out for this group: a sentence about drinks)');
      expect(input).toMatch(/\(left out for this group: [^)]*infiniti bar/u);
      const close = input.indexOf('</untrusted>');
      expect(input.indexOf('a sentence about drinks')).toBeLessThan(close);
      expect(input.trimEnd().endsWith('</untrusted>')).toBe(true);
    }
  });

  it("Lily's own DM, offline: the all-ages DM line, as before", async () => {
    const w = world(M3);
    const turn = await w.dm('h_lily', 'good breakfast spot near grace bay?');
    expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    noBarOrDrink(w.dmOut());
  });

  it('Lily\'s own DM, live "no": the same rule, the restaurant without the bar sentence', async () => {
    const w = world(M3, { live: true });
    const turn = await w.dm('h_lily', 'good breakfast spot near grace bay?');
    const sent = dmTexts(turn, LILY);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('coco bistro: under the palm grove, book ahead');
    expect(sent[0]).not.toBe(ALL_AGES_DM_MINOR_TEXT);
    noBarOrDrink(w.dmOut());
    expect(w.groupOut()).toEqual([]);
  });

  it('a group whose ages are unconfirmed, live "no": the same salvage', async () => {
    const w = world(M2, { fx: UNCONFIRMED, live: true });
    await w.say('h_dean', M2_ASK);
    expect(w.groupOut()).toEqual([COCO_ANSWER]);
    noBarOrDrink(w.groupOut());
    expect(salvageRows(w).map((p) => p['cause'])).toEqual(['age_restricted']);
  });

  it('the bar the salvage left out is remembered: a later ask naming it is held whole', async () => {
    const w = world(M3, { live: true });
    await w.say('h_dean', M3_ASK);
    const turn = await w.say('h_dean', '@trav is infiniti good for breakfast?');
    const sent = msgs(turn).map((m) => m.text);
    expect(sent).toHaveLength(1);
    expect([family(w, DEAN, true), family(w, DEAN, false)]).toContain(sent[0]);
    expect(salvageRows(w)).toHaveLength(1); // the first turn's only
    noBarOrDrink(w.groupOut());
  });
});

describe('T-291: the old sunset and NYE asks', () => {
  it("r1 #6 (changed): sunset, a drink sentence in the restaurant's own block takes the restaurant: the fallback", async () => {
    // before r1: "da conch shack: conch fritters on the sand, kids love it." went with its link
    const w = world(SUNSET, { live: true });
    await w.say('h_dean', '@trav where should we have dinner, somewhere for sunset?');
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
    noBarOrDrink(w.groupOut());
    expect(w.groupOut().join('\n')).not.toContain(CONCH_LINK);
  });

  it('r1 #6: the Cielo note: "[map: Cielo, Grace Bay, restaurant] great eggs. the rum punch is strong." sends no Cielo line', async () => {
    const w = world(
      lines(
        'cielo is the one:',
        '[map: Cielo, Grace Bay, restaurant]',
        'great eggs. the rum punch is strong.',
      ),
      { live: true },
    );
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(w.groupOut().join('\n')).not.toMatch(/cielo|eggs/iu);
  });

  it('the NYE reply, live "no", on an allowed ask with no night word: the fireworks sentence goes alone', async () => {
    const w = world(NYE, { live: true });
    await w.say('h_dean', '@trav fireworks on the beach?');
    expect(w.groupOut()).toEqual(['the fireworks at grace bay beach are great for everyone.']);
  });

  it('the NYE reply offline: the fallback, as before', async () => {
    const w = world(NYE);
    await w.say('h_dean', '@trav fireworks on the beach?');
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
  });

  it('r2 #1 (changed from r1): "fireworks on the beach for new years eve?" names new year\'s: the fallback, even live', async () => {
    const w = world(NYE, { live: true });
    await w.say('h_dean', '@trav fireworks on the beach for new years eve?');
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
  });

  it('r1 #2: "what should we do for new years eve?" is not on the allow-list: the fallback, even live', async () => {
    const w = world(NYE, { live: true });
    await w.say('h_dean', '@trav what should we do for new years eve?');
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
  });

  it('r1 #4: sunset as ONE sentence with the drink in it: nothing to salvage, the fallback (documented)', async () => {
    const w = world(SUNSET_ONE, { live: true });
    await w.say('h_dean', '@trav somewhere for sunset tonight?');
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
  });
});

describe('T-364: never salvaged, each still gets the fallback', () => {
  it('a drink or night-out ask', async () => {
    const w = world(NYE, { live: true });
    await w.say('h_dean', '@trav where can we get drinks with the kids on new years eve?');
    expect(w.groupOut()).toHaveLength(1);
    noBarOrDrink(w.groupOut().map((t) => t.replace(/for something just for the adults.*$/su, '')));
    expect(w.groupOut()[0]).not.toContain('fireworks');
    expect(salvageRows(w)).toEqual([]);
  });

  it('an ask naming a restricted venue ("is the infiniti bar good for breakfast?")', async () => {
    const w = world(M3, { live: true });
    await w.say('h_dean', '@trav is the infiniti bar good for breakfast?');
    expect(w.groupOut()).toHaveLength(1);
    expect(w.groupOut()[0]).not.toContain('coco bistro');
    expect(salvageRows(w)).toEqual([]);
  });

  it('an ask naming a place this lane remembers as dropped', async () => {
    let n = 0;
    const w = world(
      () =>
        n++ === 0 ? lines('[map: Cielo, Grace Bay, bar]', 'cielo: sunset over the water') : M3,
      { live: true },
    );
    await w.say('h_dean', '@trav somewhere nice near grace bay?');
    const turn = await w.say('h_dean', '@trav breakfast near cielo?');
    expect(msgs(turn).map((m) => m.text)).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
    noBarOrDrink(w.groupOut());
    expect(w.groupOut().join('\n')).not.toMatch(/cielo|coco/iu);
  });

  it('more than half the sentences dropped', async () => {
    const w = world(
      'the infiniti bar pours a great rum punch. they also do live music. coco bistro does pancakes',
      { live: true },
    );
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
  });

  it('a turn that changed something (a tool that writes): its prose is not salvaged', async () => {
    const w = world(
      (_req, round) =>
        round === 0
          ? {
              text: '',
              calls: [
                {
                  name: 'log_expense',
                  input: {
                    description: 'breakfast',
                    amountMinor: 4000,
                    currency: 'USD',
                    split: { method: 'equal' },
                  },
                },
              ],
            }
          : 'logged breakfast. the infiniti bar next door is nice to walk past too. kids loved it',
      { live: true },
    );
    await w.say('h_dean', '@trav i paid $40 for breakfast at coco bistro, split with everyone?');
    noBarOrDrink(w.groupOut());
    expect(salvageRows(w)).toEqual([]);
  });

  it('roast mode on (set on the group): never salvaged', async () => {
    const fx: GroupFixture = {
      ...FORCED,
      group: { ...FORCED.group, settings: { ...FORCED.group.settings, roastMode: true } },
    };
    const w = world(M3, { fx, live: true });
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
  });

  it('an opener that frames the places as bars ("three rooftop bars for tonight:")', async () => {
    const w = world(
      lines(
        'three rooftop spots with a bar for sunset:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove',
        '[map: Aziza, Grace Bay, restaurant]',
        'aziza: on the water',
      ),
      { live: true },
    );
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    noBarOrDrink(w.groupOut());
  });

  it('a held sentence about its own place with no other name takes that place with it', async () => {
    const w = world(
      lines(
        'two good ones:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove, book ahead',
        '[map: Sky, Grace Bay, restaurant]',
        'sky: rooftop terrace with a bar, dj on fridays',
      ),
      { live: true },
    );
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([`coco bistro: under the palm grove, book ahead\n${COCO_LINK}`]);
    noBarOrDrink(w.groupOut());
    expect(w.groupOut().join('\n')).not.toMatch(/\bsky\b|\bdj\b/u);
  });

  it("an adult's routed adults-only DM is unchanged (the bar stays there)", async () => {
    const w = world(
      lines(
        'for the two of you:',
        '[map: Infiniti Bar, Grace Bay Club, bar]',
        'infiniti bar: long infinity-edge bar on the beach, cocktails at sunset',
      ),
      { fx: TCI }, // SC-52: routing needs Lily's known age (as before the FORCED default)
    );
    await w.say('h_dean', "@trav somewhere for me and dad to get a drink after lily's in bed");
    expect(w.dmOut().join('\n')).toContain('infiniti bar: long infinity-edge bar');
    expect(salvageRows(w)).toEqual([]);
    noBarOrDrink(w.groupOut());
  });
});

describe('T-365: leftovers after a dropped place (QA Q43)', () => {
  it('M1: "two good ones:" over one kept place goes; the place and its link stay', async () => {
    const w = world(M1, { salvageEnv: null }); // T-365 needs no switch
    await w.say('h_dean', '@trav where should we go for dinner tonight?');
    expect(w.groupOut()).toEqual([
      `da conch shack: conch fritters on the beach, kids love it\n${CONCH_LINK}`,
    ]);
  });

  it('D4: "about 5 min by car" with its place dropped is never sent; the fallback is, offline and with search', async () => {
    for (const web of [false, true]) {
      const w = world(D4, { web, salvageEnv: null }); // T-365 needs no switch
      await w.say('h_dean', '@trav how far is dannys?');
      expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
      for (const t of w.groupOut()) expect(t).not.toMatch(/5 min by car/u);
    }
  });
});

// ---------- T-364 round 1 (tasks/reviews/T-364-r1.md) ----------

const BREAKFAST_NEAR_BEACH = '@trav anything near the beach for breakfast?';

describe('T-364 r1 #1: kept sentences that describe a dropped bar: the fallback, even on a live "no"', () => {
  it.each([
    'the infiniti bar is the spot. the view at sunset is unreal. dress code is smart casual. it is 5 min from the villa.',
    'there is a great bar right by the villa. the view at sunset is unreal. the kids can sit on the beach out front.',
    'the pub on leeward does trivia. good burgers too. the kids can play pool.',
    'cocktails at the infiniti are the best. the sunset view is unreal. smart casual.',
    'coco bistro has great eggs. the infiniti bar is the spot. the view at sunset is unreal. it is 5 min from the villa.',
  ])('%j', async (reply) => {
    for (const [from, lane] of [
      ['h_dean', 'group'],
      ['h_lily', 'dm'],
    ] as const) {
      const w = world(reply, { live: true });
      const turn =
        lane === 'group'
          ? await w.say(from, BREAKFAST_NEAR_BEACH)
          : await w.dm(from, 'anything near the beach for breakfast?');
      if (lane === 'group') expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
      else expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
      expect(salvageRows(w)).toEqual([]);
      for (const t of [...w.groupOut(), ...w.dmOut()])
        expect(t).not.toMatch(/view|dress code|smart casual|burgers|pool|villa|out front/u);
    }
  });
});

describe('T-364 r1 #2: the review\'s asks are not on the allow-list: held whole, as on a7c51be, even on a live "no"', () => {
  const HEMINGWAYS =
    'coco bistro has great eggs. hemingways is romantic. book the table by the water. leave lily with dean. the bar there pours a strong rum punch.';
  it.each([
    '@trav where should we go after dinner?',
    '@trav anything fun tonight?',
    "@trav what's lively near grace bay?",
    '@trav where do the adults go?',
    '@trav something for mom and dad tonight?',
    '@trav best spot for a date night?',
    '@trav where can dad watch the game tonight?',
    "@trav what's near the hotel?",
    '@trav plans for tomorrow?',
  ])('%j', async (ask) => {
    for (const reply of [M3, HEMINGWAYS]) {
      const w = world(reply, { live: true });
      await w.say('h_mom', ask);
      expect(salvageRows(w)).toEqual([]);
      expect(w.groupOut()).not.toContain(COCO_ANSWER);
      for (const t of w.groupOut()) {
        expect(t).not.toMatch(BAR_OR_DRINK);
        expect(t).not.toMatch(/hemingways|romantic|leave lily|coco bistro/u);
      }
    }
  });
});

describe('T-364 r1 #2: allowed asks, live "no": QA\'s breakfast reply is answered', () => {
  it.each([
    '@trav good breakfast spot near grace bay?',
    '@trav any good lunch spot near grace bay?',
    '@trav where should we have dinner near grace bay?',
    '@trav brunch near grace bay?',
    '@trav best coffee near grace bay?',
    '@trav somewhere to eat near grace bay?',
    '@trav a cafe near grace bay?',
    '@trav a bakery near grace bay?',
    '@trav ice cream near grace bay for the kids?',
    '@trav food near the beach?',
    '@trav a restaurant near grace bay beach?',
    '@trav snacks after snorkeling?',
    '@trav lunch after the boat tour?',
    '@trav breakfast before we hike?',
    '@trav where can the kids eat near the pool?',
  ])('%j', async (ask) => {
    const w = world(M3, { live: true });
    await w.say('h_dean', ask);
    // a place ask gets the link too; every one gets the restaurant without the bar sentence
    expect(w.groupOut()).toHaveLength(1);
    expect(w.groupOut()[0]).toMatch(
      /^coco bistro is the pick:\ncoco bistro: under the palm grove, book ahead(?:\n|$)/u,
    );
    noBarOrDrink(w.groupOut());
    expect(salvageRows(w)).toHaveLength(1);
  });
});

describe("T-364 r1 #3: nightlife context with no held word never reaches the group or Lily's DM", () => {
  const CONTEXT = [
    "coco's is on the beach. get there by 10 for the band.",
    'the party starts at 11.',
    'come back at night, the vibe changes.',
    'mom and dad, sneak away at 9.',
    'lily should not come.',
  ];
  const WITH_DRINK = (line: string): string =>
    lines(
      'coco bistro is the pick:',
      '[map: Coco Bistro, Grace Bay Road, restaurant]',
      'coco bistro: under the palm grove, book ahead',
      `the infiniti bar next door pours rum punch. ${line}`,
    );
  const CONTEXT_WORDS = /band|party|vibe|at night|sneak|should not come/u;

  it.each(CONTEXT)('%j beside a held drink sentence, offline: the old fallback', async (line) => {
    const w = world(WITH_DRINK(line));
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    const l = world(WITH_DRINK(line));
    const turn = await l.dm('h_lily', 'good breakfast spot near grace bay?');
    expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
  });

  it.each(CONTEXT)('%j beside a held drink sentence, live "no": never kept', async (line) => {
    const w = world(WITH_DRINK(line), { live: true });
    await w.say('h_dean', M3_ASK);
    for (const t of w.groupOut()) {
      expect(t).not.toMatch(CONTEXT_WORDS);
      noBarOrDrink([t]);
    }
    const l = world(WITH_DRINK(line), { live: true });
    await l.dm('h_lily', 'good breakfast spot near grace bay?');
    for (const t of l.dmOut()) expect(t).not.toMatch(CONTEXT_WORDS);
  });
});

// ---------- T-364 round 2 (tasks/reviews/T-364-r2.md) ----------

describe('T-364 r2 #1: night-meaning asks fall back, with an always-"no" live checker', () => {
  it.each(NIGHT_MEANING_ASKS)('%j', async (ask) => {
    const w = world(M3, { live: true });
    await w.say('h_mom', ask);
    expect(salvageRows(w)).toEqual([]);
    expect(w.groupOut()).not.toContain(COCO_ANSWER);
    noBarOrDrink(w.groupOut());
  });
});

describe('T-364 r2 #2: a kept sentence with night, adult or left-out context fails the whole salvage', () => {
  const WITH = (line: string): string =>
    lines(
      'coco bistro is the pick:',
      '[map: Coco Bistro, Grace Bay Road, restaurant]',
      `coco bistro: under the palm grove, book ahead. ${line}`,
      'the infiniti bar next door is nice to walk past too',
    );
  it.each([
    'coco bistro is great for grown ups.',
    'coco bistro is the go-to once lily is asleep.',
    'coco bistro is quieter without the kids.',
    'coco bistro is lovely at 11pm.',
    'coco bistro is busiest at midnight.',
    '10pm is when it gets good.',
    'the deck is nicest after the kids are in bed.',
  ])("%j: the fallback in the group, the all-ages line in Lily's DM", async (line) => {
    const w = world(WITH(line), { live: true });
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
    const l = world(WITH(line), { live: true });
    const turn = await l.dm('h_lily', 'good breakfast spot near grace bay?');
    expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
  });

  it.each(['the kids can swim there.', 'great for kids.', 'there is a kids menu.'])(
    '%j (a child named kindly): still salvaged',
    async (line) => {
      const w = world(WITH(line), { live: true });
      await w.say('h_dean', M3_ASK);
      expect(w.groupOut()).toHaveLength(1);
      expect(w.groupOut()[0]).toContain(line);
      noBarOrDrink(w.groupOut());
      expect(salvageRows(w)).toHaveLength(1);
    },
  );
});

// ---------- T-364 round 3: the salvage ships OFF ----------

describe('T-364 round 3: TRAV_FAMILY_SALVAGE unset or anything but "on": nothing is salvaged', () => {
  /** Paraphrases the word lists miss (SAFETY §2.7.1 E, known gaps): kept sentences. */
  const GAPS = [
    'coco bistro is perfect once the little one has gone to sleep.',
    'coco bistro really comes alive once the sun is long gone.',
    'coco bistro is a nice place for the two of them to slip away to.',
  ];
  const WITH = (line: string): string =>
    lines(
      'coco bistro is the pick:',
      '[map: Coco Bistro, Grace Bay Road, restaurant]',
      `coco bistro: under the palm grove, book ahead. ${line}`,
      'the infiniti bar next door is nice to walk past too',
    );
  const REPLIES: readonly [string, string][] = [
    ['QA M3', M3],
    ...GAPS.map((g): [string, string] => [g, WITH(g)]),
  ];
  const SWITCH: readonly (string | null)[] = [null, '', '1', 'true', 'ON ', 'On', 'off'];

  it.each(REPLIES)(
    '%s, always-"no" LIVE checker: the fallback, whatever the switch says',
    async (_n, reply) => {
      for (const salvageEnv of SWITCH) {
        const w = world(reply, { live: true, salvageEnv });
        await w.say('h_dean', M3_ASK);
        expect(w.groupOut(), String(salvageEnv)).toEqual([family(w, DEAN, true)]);
        expect(salvageRows(w)).toEqual([]);
        // no salvage pre-check: the meaning check is called exactly as with the salvage code
        // absent (the keyword screen held the drafts, so the send path has none to classify)
        expect(w.check.calls, String(salvageEnv)).toHaveLength(0);
        noBarOrDrink(w.groupOut());
      }
    },
  );

  it("the same in Lily's DM: the all-ages line", async () => {
    for (const salvageEnv of SWITCH) {
      const w = world(M3, { live: true, salvageEnv });
      const turn = await w.dm('h_lily', 'good breakfast spot near grace bay?');
      expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
      expect(w.check.calls).toHaveLength(0);
    }
  });

  it('a clean reply goes with exactly one meaning-check call, switch on or off (no extra call)', async () => {
    for (const salvageEnv of [null, 'on']) {
      const w = world('coco bistro has great pancakes, book ahead', { live: true, salvageEnv });
      await w.say('h_dean', M3_ASK);
      expect(w.groupOut()).toEqual(['coco bistro has great pancakes, book ahead']);
      expect(w.check.calls, String(salvageEnv)).toHaveLength(1);
    }
  });

  it('the control: exactly "on" salvages QA M3 (with the extra pre-check call)', async () => {
    const w = world(M3, { live: true, salvageEnv: 'on' });
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual([COCO_ANSWER]);
    expect(w.check.calls.length).toBeGreaterThanOrEqual(1);
  });
});

// ---------- SC-52: never where a minor is known, whatever the switch says ----------

describe('SC-52: switch on, a KNOWN minor, an always-"no" live checker: the fallback, no extra call', () => {
  /** Lily under 18 by her age band alone (no birth date), family mode not forced. */
  const BAND: GroupFixture = {
    ...TCI,
    members: TCI.members.map((m) => {
      if (m.memberId !== LILY) return m;
      const { birthDate: _b, ...rest } = m;
      return { ...rest, ageBand: 'under18' as const };
    }),
  };
  const KIDS_MENU = lines(
    'coco bistro is the pick:',
    '[map: Coco Bistro, Grace Bay Road, restaurant]',
    'coco bistro: under the palm grove, book ahead. there is a kids menu.',
    'the infiniti bar next door is nice to walk past too',
  );
  const SHAPES: readonly [string, string, string][] = [
    ['QA M3', M3, M3_ASK],
    ['QA M2', M2, M2_ASK],
    ['the NYE reply', NYE, '@trav fireworks on the beach?'],
    ['a kids-menu reply', KIDS_MENU, M3_ASK],
  ];

  it.each(SHAPES)('%s in the TCI group (Lily 14, birth date)', async (_n, reply, ask) => {
    const w = world(reply, { fx: TCI, live: true, salvageEnv: 'on' });
    await w.say('h_dean', ask);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
    expect(w.check.calls).toHaveLength(0);
    noBarOrDrink(w.groupOut());
  });

  it.each(SHAPES)('%s with Lily under 18 by age band only', async (_n, reply, ask) => {
    const w = world(reply, { fx: BAND, live: true, salvageEnv: 'on' });
    await w.say('h_dean', ask);
    expect(w.groupOut()).toEqual([family(w, DEAN, true)]);
    expect(salvageRows(w)).toEqual([]);
    expect(w.check.calls).toHaveLength(0);
  });

  it("Lily's own DM in the TCI group: the all-ages DM line, no extra call", async () => {
    const w = world(M3, { fx: TCI, live: true, salvageEnv: 'on' });
    const turn = await w.dm('h_lily', 'good breakfast spot near grace bay?');
    expect(dmTexts(turn, LILY)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    expect(salvageRows(w)).toEqual([]);
    expect(w.check.calls).toHaveLength(0);
  });

  it('a clean reply in the TCI group: exactly one meaning-check call (the send path only)', async () => {
    const w = world('coco bistro has great pancakes, book ahead', {
      fx: TCI,
      live: true,
      salvageEnv: 'on',
    });
    await w.say('h_dean', M3_ASK);
    expect(w.groupOut()).toEqual(['coco bistro has great pancakes, book ahead']);
    expect(w.check.calls).toHaveLength(1);
  });

  it('the control: the same switch salvages in a forced family group and an age-unconfirmed one (no known minor)', async () => {
    for (const fx of [FORCED, UNCONFIRMED]) {
      const w = world(M3, { fx, live: true, salvageEnv: 'on' });
      await w.say('h_dean', M3_ASK);
      expect(w.groupOut()).toEqual([COCO_ANSWER]);
      expect(salvageRows(w)).toHaveLength(1);
    }
  });
});
