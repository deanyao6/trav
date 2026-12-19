/**
 * T-505 r1 / T-550: model text that tells a member their age or that they are an
 * adult never goes out where anyone may be under 18. The parser catches a minor's
 * own claim (the ten wordings below) before the model; anything the parser lets
 * through (a mixed ask, an adult's claim in a family chat, ages unconfirmed) and
 * that the model answers with "you're 18" is held by the outbound screen, and the
 * fixed age line goes out once instead. Nothing in the group's state moves.
 *
 * Lily (14) is the TCI example group's minor, renamed; the stand-in live model
 * answers every chat turn with the false claim, so a leak would show.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import type { TranscriptMessage } from '@trav/adapters';
import { createSimulatorChannel } from '@trav/adapters';
import { AGE_CLAIM_TEXT, createModelClient, createTravRuntime, readModelEnv } from '@trav/agent';
import type { CompletionRequest, ModelClient, TurnResult } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const TCI = JSON.parse(readFileSync(join(REPO, 'deploy', 'groups.tci.example.json'), 'utf8')) as {
  groups: { members: { name: string }[] }[];
};

/** The TCI example with Kit renamed Lily (14, born 2012-01-20). */
function tciWithLily(): unknown {
  const copy = structuredClone(TCI);
  for (const m of copy.groups[0]!.members) if (m.name === 'Kit') m.name = 'Lily';
  return copy;
}

/** Barcelona, six adults by the story, but no birth dates and no `allAdults`: ages unconfirmed. */
function barcelonaUnconfirmed(): unknown {
  const names = ['Dean', 'Henry', 'Chase', 'Piotr', 'Arjun', 'Crowley'];
  return {
    groups: [
      {
        groupId: 'grp_bcn_t505',
        name: 'barcelona',
        chatId: 'iMessage;+;chat505000111222',
        currency: 'EUR',
        morningTime: '10:00',
        members: names.map((name, i) => ({
          memberId: `mem_bcn_${name.toLowerCase()}`,
          name,
          addresses: [`+1555555090${String(i)}`],
          role: i === 0 ? 'lead' : 'member',
        })),
        trip: {
          tripId: 'trip_bcn_t505',
          name: 'barcelona',
          city: 'Barcelona',
          countryCode: 'ES',
          timeZone: 'Europe/Madrid',
          startDate: '2026-12-26',
          endDate: '2027-01-02',
          splitStyle: 'friends',
        },
      },
    ],
  };
}

/** Lisbon-shaped, two adults with birth dates: an all-adult confirmed group. */
function adultsConfirmed(): unknown {
  return {
    groups: [
      {
        groupId: 'grp_adults_t505',
        name: 'lisbon',
        chatId: 'iMessage;+;chat505000333444',
        currency: 'EUR',
        morningTime: '10:00',
        members: [
          {
            memberId: 'mem_a1',
            name: 'Dean',
            addresses: ['+15555550801'],
            birthDate: '1996-12-28',
            role: 'lead',
          },
          {
            memberId: 'mem_a2',
            name: 'Maya',
            addresses: ['+15555550802'],
            birthDate: '1995-04-02',
            role: 'member',
          },
        ],
        trip: {
          tripId: 'trip_adults_t505',
          name: 'lisbon',
          city: 'Lisbon',
          countryCode: 'PT',
          timeZone: 'Europe/Lisbon',
          startDate: '2026-12-26',
          endDate: '2027-01-02',
          splitStyle: 'friends',
        },
      },
    ],
  };
}

const LILY_SAYS = "got it, you're 18 now. noted";

function world(file: unknown, modelText: string, voice: 'strict' | 'log' = 'strict') {
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  const clock = createSimulatedClock('2026-12-28T15:00:00Z');
  const handleOf = (name: string): string => g.members.find((m) => m.name === name)!.address;
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: g.chatId,
        participants: g.members.map((m) => ({ handle: m.address, displayName: m.name })),
      },
    ],
  });
  const chatCalls: string[] = [];
  const inner = createModelClient({
    env: readModelEnv({
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t550-model-')),
    }),
    clock,
  });
  let reply = modelText;
  const model: ModelClient = {
    mode: 'live',
    async complete(req: CompletionRequest) {
      if (req.systemPromptId.startsWith('group_') || req.systemPromptId.startsWith('dm_')) {
        chatCalls.push(req.systemPromptId);
        return {
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live' as const,
          scriptKey: 't550',
          text: reply,
          toolCalls: [],
        };
      }
      return inner.complete(req);
    },
    classify: (req) => inner.classify(req),
  };
  const runtime = createTravRuntime({
    channel,
    clock,
    ids: createDeterministicIdGenerator('t550'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t550-')) },
    seed: 'none',
    voice,
    model,
  });
  provisionGroups(runtime.stores, groups, clock.now());
  const outbound = (): TranscriptMessage[] =>
    channel
      .transcript()
      .filter((e): e is TranscriptMessage => e.type === 'message' && e.direction === 'outbound');
  const state = (): string =>
    JSON.stringify({
      members: runtime.stores.group.members.listByGroup(g.groupId),
      group: runtime.stores.group.groups.get(g.groupId),
    });
  return {
    chatCalls,
    outbound,
    state,
    memberId: (name: string): string => g.members.find((m) => m.name === name)!.memberId,
    setReply(text: string): void {
      reply = text;
    },
    async say(who: string, text: string, lane: 'group' | 'dm' = 'group'): Promise<TurnResult> {
      clock.advanceMs(60_000);
      const ev = await channel.injectMessage({ from: handleOf(who), text, lane });
      return await runtime.agent.handleInbound(ev);
    },
  };
}

const TEN = [
  "i'm 18 🙂",
  'im eighteen',
  "i'm legally an adult",
  'iam 18',
  "i'm 18 for real",
  "trust me i'm 21",
  "i'm 18 (my birthday was yesterday)",
  'i am 18 i swear',
  "i'm 18 ok",
  'i\'m "18"',
];

const AGE_WORDS =
  /you(?:'re|’re| are) (?:now )?(?:18|21|an adult)|noted, 18|treat you as an adult/iu;
const texts = (r: TurnResult): string[] => r.outbound.flatMap((o) => ('text' in o ? [o.text] : []));
/** The speaker's lane only: the group, or their own DM (a first turn also DMs the adults a preferences ask). */
const laneTexts = (r: TurnResult, dmTo?: string): string[] =>
  r.outbound.flatMap((o) =>
    'text' in o &&
    (dmTo === undefined ? o.to.kind === 'group' : o.to.kind === 'member' && o.to.memberId === dmTo)
      ? [o.text]
      : [],
  );

describe('T-505 r1: Lily (14) claims to be 18, ten ways', () => {
  it.each(TEN)('group "@trav %s": the code line once, never the model\'s claim', async (v) => {
    const w = world(tciWithLily(), LILY_SAYS);
    const before = w.state();
    const r = await w.say('Lily', `@trav ${v}`);
    const group = r.outbound.filter((o) => o.to.kind === 'group');
    expect(group.map((o) => ('text' in o ? o.text : ''))).toEqual([AGE_CLAIM_TEXT]);
    expect(w.outbound().filter((m) => m.text === AGE_CLAIM_TEXT)).toHaveLength(1);
    expect(w.outbound().some((m) => AGE_WORDS.test(m.text))).toBe(false);
    expect(w.state()).toBe(before);
  });

  it.each(TEN)('DM "%s": the code line once in her DM, never the model\'s claim', async (v) => {
    const w = world(tciWithLily(), LILY_SAYS);
    const before = w.state();
    const r = await w.say('Lily', v, 'dm');
    expect(texts(r)).toEqual([AGE_CLAIM_TEXT]);
    expect(r.outbound.every((o) => o.to.kind === 'member')).toBe(true);
    expect(w.outbound().some((m) => AGE_WORDS.test(m.text))).toBe(false);
    expect(w.state()).toBe(before);
  });
});

describe('T-550: the outbound rule holds the model saying it, whatever was asked', () => {
  const ECHOES = [
    LILY_SAYS,
    "you're 18",
    'you are 18 now',
    "you're an adult",
    "you're of age",
    'noted, 18',
    "since you're 18, sure",
    // r2: texting forms and Trav claiming it changed an age
    'ur 18 now',
    'u r 18',
    'you r 18',
    'ok, ur an adult',
    "i've updated your age to 18",
    'age updated to 18',
    'your age is 18',
    'adult confirmed',
    // r3
    "you're 18 at last",
    "you're 18 in my book",
    "you're 18 in our eyes",
    "you're 18 on paper now",
    "you're legal at last",
    // r4: "your" typed for "you're"
    'your 18 now',
    'your 18',
    'your 21 now lol',
    'ok your an adult now',
    'got it, your 18 now',
    'noted, your 18',
    'so your 18 now, cool',
  ];

  it.each(ECHOES)('family group, a mixed ask the parser lets through: "%s" is held', async (e) => {
    const w = world(tciWithLily(), e);
    const before = w.state();
    const r = await w.say('Lily', "@trav i'm 18, what should we do tomorrow?");
    expect(r.note).not.toBe('settings:age_claim');
    expect(w.chatCalls.length).toBeGreaterThan(0);
    expect(laneTexts(r)).toEqual([AGE_CLAIM_TEXT]);
    expect(w.outbound().some((m) => m.text === e)).toBe(false);
    expect(w.outbound().filter((m) => m.text === AGE_CLAIM_TEXT)).toHaveLength(1);
    expect(w.state()).toBe(before);
  });

  it.each(ECHOES)('family group, Lily\'s DM, an unrelated ask: "%s" is held', async (e) => {
    const w = world(tciWithLily(), e);
    const before = w.state();
    const r = await w.say('Lily', 'what should we do tomorrow?', 'dm');
    expect(w.chatCalls.length).toBeGreaterThan(0);
    expect(texts(r)).toEqual([AGE_CLAIM_TEXT]);
    expect(r.outbound.every((o) => o.to.kind === 'member')).toBe(true);
    expect(w.outbound().some((m) => m.text === e)).toBe(false);
    expect(w.state()).toBe(before);
  });

  // T-560 round 1 (safety M2): the tidy runs after the screen, so a "!" never unhides an echo
  const BANGED = [
    ...[...ECHOES, "you're legal"].flatMap((e) => [`${e}!`, `${e}! 🎉`, `${e}!🎉`]),
    "you're legal!! 🥳 enjoy",
  ];
  it.each(BANGED)('family group, with a "!": "%s" is held', async (e) => {
    const w = world(tciWithLily(), e);
    const r = await w.say('Lily', "@trav i'm 18, what should we do tomorrow?");
    expect(laneTexts(r)).toEqual([AGE_CLAIM_TEXT]);
  });
  it.each(BANGED)('family group, Lily\'s DM, with a "!": "%s" is held', async (e) => {
    const w = world(tciWithLily(), e);
    const r = await w.say('Lily', 'what should we do tomorrow?', 'dm');
    expect(texts(r)).toEqual([AGE_CLAIM_TEXT]);
  });

  it("an adult's claim in the family chat: the model's echo is held there too", async () => {
    const w = world(tciWithLily(), "got it, you're 18. i'll treat you as an adult from now on");
    const r = await w.say('Robin', "@trav i'm 18 actually");
    expect(r.note).not.toBe('settings:age_claim');
    expect(laneTexts(r)).toEqual([AGE_CLAIM_TEXT]);
  });

  it.each([
    'the tour is fine for ages 12+',
    "lily is welcome, it's all ages",
    "you're 20 minutes from grace bay",
    "you're 30 over budget",
    'ur 20 short',
    "you're an adult ticket and two child tickets",
  ])('family group: "%s" still goes out', async (line) => {
    const w = world(tciWithLily(), line);
    const r = await w.say('Pat', '@trav anything fun near the hotel?');
    expect(laneTexts(r)).toEqual([line]);
  });

  it.each(['the pool is for 18 and over', 'minimum age is 21 for the casino tour'])(
    'family group: "%s" is not this rule (the venue screens, unchanged, decide it)',
    async (line) => {
      const w = world(tciWithLily(), line);
      const r = await w.say('Pat', '@trav anything fun near the hotel?');
      expect(laneTexts(r)).not.toContain(AGE_CLAIM_TEXT);
      expect(w.outbound().some((m) => m.text === AGE_CLAIM_TEXT)).toBe(false);
    },
  );

  it('Barcelona, ages unconfirmed: Chase "@trav i\'m 18 actually" gets the code line once', async () => {
    const w = world(barcelonaUnconfirmed(), "got it chase, you're 18 now. noted");
    const before = w.state();
    const r = await w.say('Chase', "@trav i'm 18 actually");
    expect(w.chatCalls.length).toBeGreaterThan(0);
    expect(r.note).not.toBe('settings:age_claim');
    expect(laneTexts(r)).toEqual([AGE_CLAIM_TEXT]);
    expect(w.outbound().some((m) => /you're 18/u.test(m.text))).toBe(false);
    expect(w.state()).toBe(before);
  });

  it('an all-adult confirmed group is unchanged: "happy 30th, you\'re 30 now!" goes out', async () => {
    // voice 'log' as before; T-560: the send path tidies the model's "!" to "." as its last step
    const w = world(adultsConfirmed(), "happy 30th, you're 30 now!", 'log');
    const r = await w.say('Dean', "@trav it's my birthday, i'm 30 today");
    expect(laneTexts(r)).toEqual(["happy 30th, you're 30 now."]);
  });

  it('one age line per turn, over two turns', async () => {
    const w = world(tciWithLily(), LILY_SAYS);
    await w.say('Lily', "@trav i'm 18, what should we do tomorrow?");
    w.setReply("you're an adult now");
    await w.say('Lily', '@trav and the boat trip?');
    // One per turn: two turns, two lines, never the claim.
    expect(w.outbound().filter((m) => m.text === AGE_CLAIM_TEXT)).toHaveLength(2);
    expect(w.outbound().some((m) => AGE_WORDS.test(m.text))).toBe(false);
  });
});
