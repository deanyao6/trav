/**
 * T-239 (D-069): follow-ups without the name. The text rule, the mention
 * rule's window and order, and the live example plus every must-not-fire case
 * through the real agent loop with a stand-in model. No network, no live
 * model: `TRAV_OFFLINE=1` safe (the stand-in reports itself as live only so
 * the web search gate can be observed; nothing leaves the process).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSimulatorChannel, loadTicketInventory, createMockTickets } from '@trav/adapters';
import type { OutboundMessage } from '@trav/core';
import {
  DEFAULT_GROUP_SETTINGS,
  createDeterministicIdGenerator,
  createSimulatedClock,
  defaultSpendingPolicy,
  formatIso,
  isReaction,
  parseIso,
} from '@trav/core';
import { createSqliteStores } from '@trav/core/storage';
import { BARCELONA, BARCELONA_NOW, createTravRuntime, type TravRuntime } from './compose.js';
import { FOLLOW_UP_MAX_CHARS, isFollowUpAsk, isRetarget, retargetGateText } from './followUp.js';
import type { TurnResult } from './loop.js';
import {
  FOLLOW_UP_WINDOW_MS,
  REPLY_WINDOW_MS,
  detectMentionRules,
  type MentionContext,
} from './mention.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from './model/client.js';
import { repoRoot } from './model/paths.js';
import { GUESTS, harness, offlineModel, tempStateDir } from './runtime.testkit.js';
import { NEEDS_NORMAL_TURN_TOOL } from './model/webSearch.js';
import type { WebSearchConfig } from './websearch/index.js';
import { NEEDS_NORMAL_TURN_LINE, WEB_SEARCH_OFF, webSearchAskKind } from './websearch/index.js';

const G = BARCELONA.groupId;
const NOW = '2026-03-14T21:40:00+01:00';
const OTHERS = ['Henry', 'Chase', 'Piotr', 'Arjun', 'Crowley'];
/** Trav's answer to the first ask: no question in it, so the reply window never opens. */
const ANSWER = 'manteigaria in chiado: fast queue, warm natas, people rave about the crust';

// ---------- the text rule ----------

/** Trav's answer and the ask it answered, as the loop passes them (r2 (b)). */
const THREAD = `where can we go for pastel de nata?\n${ANSWER}`;

/** Review r1 flaw 1, first list: fired through the loop. Must not fire. */
const REVIEW_LOOP_LINES = [
  'where are you?',
  'are you ready?',
  'what time are you getting here?',
  'how are you?',
  'where did you park?',
  'what did she say?',
  'is mom coming?',
  'what do you think?',
  'any thoughts?',
  'can you grab my charger?',
  'do you have the tickets?',
  'how much do i owe you?',
  'wya?',
  'hbu?',
  'you?',
];
/** Review r1 flaw 1, second list (and flaw 3): fired at the text level. Must not fire. */
const REVIEW_TEXT_LINES = [
  'you ready?',
  'hungry?',
  'you sure?',
  'is she ok?',
  'is he coming?',
  'what about grandma?',
  'what are you doing?',
  'eta?',
  'wbu?',
  'u?',
  'sound good?',
  'does that work?',
  'agree?',
  'deal?',
  'hello?',
  'hey?',
  'what did he say?',
];
/** Review r1 flaw 1, third list: correctly quiet in r1. Must stay quiet. */
const REVIEW_QUIET_LINES = [
  'u coming?',
  'and you?',
  'what about you guys?',
  'is that ok with everyone?',
  'did you see that?',
  'how good was that?',
  'mum what about you?',
  'bro?',
  'should we go now?',
];
/** Own paraphrases of people-directed lines. Must not fire. */
const OWN_PEOPLE_LINES = [
  'where r u?',
  'u ready?',
  'are you guys close?',
  'what did your dad say?',
  'is grandpa awake?',
  'do you want one?',
  'can you send me the pic?',
  'did they get there ok?',
  'is it ok with her?',
  'how was your nap?',
  'whats your eta?',
  'tired?',
  'cold?',
  'ready?',
  'all good?',
  'thoughts?',
  'ok?',
  'here?',
  'is my sister coming too?',
  'what about the kids, are they hungry?',
];

/** Review r2 flaw 1: fired in r2 (opener, place fragment, gate evidence). Must not fire. */
const REVIEW_R2_FIRE_LINES = [
  'what about the kids?',
  'what about the twins?',
  'what about lily?',
  'what about us?',
  'how about now?',
  'what about the keys?',
  'what about my phone?',
  'what about the dog?',
  'what about the car?',
  'what about it?',
  'how about that?',
  'and when?',
  'is there time?',
  'is there food at home?',
  'in the car?',
  'on the way?',
  'at home?',
  'is the taxi here?',
  "who's driving to the beach?",
  'was the restaurant good?',
];
/** Review r2: correctly quiet in r2. Must stay quiet. */
const REVIEW_R2_QUIET_LINES = [
  'how about your sister?',
  'is there anyone coming?',
  'what else did they say?',
  'which one is yours?',
  'and what did you tell him?',
  'ready?',
  'now?',
  'later?',
  'did you like the beach?',
  'are we at the right hotel?',
  "where's the car?",
  'what about the girls?',
  'what about the baby?',
  'what about yours?',
];
/**
 * r3: 50 fresh family-chat lines (logistics, belongings, people not on the
 * roster, feelings, timing), written for this round. Must not fire.
 */
const FAMILY_LINES = [
  'did anyone grab the sunscreen?',
  'where did i leave my sunglasses?',
  'is the uber close?',
  'how long till you get here?',
  'what time is the pickup?',
  'are we leaving at 10?',
  'who has the room key?',
  'can someone check the stove is off?',
  'is aunt carol still coming?',
  'did lily eat yet?',
  "what about grandpa's pills?",
  'how was the flight?',
  'is it cold out?',
  'should i bring a jacket?',
  'are the boys up yet?',
  'what time does mom land?',
  'anyone seen my charger?',
  'is the airbnb unlocked?',
  'how much longer?',
  'are you still at the shop?',
  'did you pay for parking?',
  'where are the kids?',
  'is ben coming with us?',
  'can we leave in 5?',
  'feeling better?',
  'still mad?',
  'why is everyone so quiet?',
  'what are we doing about dinner?',
  'is the pool open at the airbnb?',
  'what about the stroller?',
  'in the lobby?',
  'on the balcony?',
  'by the door?',
  'at the gate?',
  'did the package come?',
  'is the wifi working for you?',
  'how is your back?',
  "who's got the snacks?",
  'is there coffee?',
  'are we there yet?',
  'what about after lunch?',
  'and the bags?',
  'is sam awake?',
  'how about later?',
  'can you grab milk on the way?',
  'text me when you land?',
  'what did the doctor say?',
  'is the car unlocked?',
  'did you call nana?',
  "where's the remote?",
];

describe('isFollowUpAsk: an ask aimed at Trav, positive evidence only (T-239 r2)', () => {
  it.each([
    // (a) a follow-up opener with an anchored object
    'what about best in belém?',
    'how about the ones in belém',
    'and in belém?',
    'and what about best in belém?',
    'any good ones in belém?',
    'any open on sunday',
    'whats the best one in belem',
    'where in belém exactly?',
    'ok and how about tomorrow morning?',
    'what about best in belém? 🙏',
    'is there one near the castle?',
    'what about the castle?',
    'what about manteigaria?',
    // (b) a fragment that is itself anchored
    'in belém?',
    'near the castle?',
    'and near the castle?',
    'manteigaria?',
    'chiado?',
    'the beach?',
    // (c) the gate's own evidence
    'which one opens earliest?',
    'how far is it from the castle',
    'is it open on sunday?',
    'how much is entry?',
    'who owes what?',
    'any kid friendly places near the beach?',
    // (d) r3 item 4, added back with an anchored object
    'can you find one near the hotel',
    'could you recommend something near the castle?',
    'can u look up bakeries in belém?',
    'we want natas tomorrow, where is good?',
    'is the one in belém better?',
  ])('"%s" is an ask', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(true);
  });

  it.each([
    ...REVIEW_LOOP_LINES,
    ...REVIEW_TEXT_LINES,
    ...REVIEW_QUIET_LINES,
    ...OWN_PEOPLE_LINES,
    // statements
    'ok thanks',
    'thanks',
    'nice',
    'lol',
    'cool',
    'we went there yesterday',
    'we went there yesterday?',
    'i love that place',
    'the queue was insane',
    'sounds good',
    // reactions and exclamations
    'really?',
    'wait what?',
    'lol?',
    'huh?',
    'what a view',
    'how cool is that',
    'who cares',
    'why not',
    // to people in the chat
    'dad what about you?',
    'what about you dad?',
    'henry what about you?',
    'what about you chase?',
    'is henry coming?',
    "what's chase's flight?",
    '@chase you in?',
    'guys should we go now?',
    "let's go there tomorrow?",
    'anyone hungry?',
    'who wants one?',
    "who's in?",
    'r u coming?',
    'you coming?',
    'what about you?',
    // a bare "?" with nothing else
    'hmm?',
    '?',
    // empty and too long
    '',
    '   ',
    `what about the best one ${'really '.repeat(40)}?`,
  ])('"%s" is not', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
  });

  it.each([
    // lost on purpose (r2, r3): nothing anchors them, so the name is needed
    'belém?',
    'what about belém?',
    'how about belém?',
    'same for sintra?',
    'thanks! what about belém?',
    'what else is near there?',
    'are they open late?',
    'why?',
    'can you be more specific?',
  ])('"%s" now needs the name (when in doubt, quiet)', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
  });

  it.each([
    ...REVIEW_R2_FIRE_LINES,
    ...REVIEW_R2_QUIET_LINES,
    ...FAMILY_LINES,
    'can you find my charger?',
    'can you check on dad?',
    'can you look up her number?',
    'hungry, where is good?',
    'is the one at home better?',
  ])('r3: "%s" is not (nothing it is about is anchored)', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
  });

  it('a single unknown word fires only once the thread has said it', () => {
    expect(isFollowUpAsk('what about lily?', OTHERS, THREAD)).toBe(false);
    expect(isFollowUpAsk('what about belém?', OTHERS, `${THREAD}\nor pastéis de belém`)).toBe(true);
  });

  it('a fragment that continues the thread: every content word already said', () => {
    expect(isFollowUpAsk('belém?', OTHERS, `${THREAD}\nor pastéis de belém by the monastery`)).toBe(
      true,
    );
    expect(isFollowUpAsk('sound good?', OTHERS, `${THREAD}\nsounds good`)).toBe(false);
  });

  it(`a line over ${FOLLOW_UP_MAX_CHARS} characters needs the name`, () => {
    const head = 'what about the ones in ';
    const long = `${head}${'a'.repeat(FOLLOW_UP_MAX_CHARS - head.length - 1)}?`;
    expect(long.length).toBe(FOLLOW_UP_MAX_CHARS);
    expect(isFollowUpAsk(long)).toBe(true);
    expect(isFollowUpAsk(`${head}a${long.slice(head.length)}`)).toBe(false);
  });

  it('a member name or kin word anywhere is a person; whole words only', () => {
    expect(isFollowUpAsk('what about the henryk bakery?', OTHERS)).toBe(true);
    expect(isFollowUpAsk("what about henry's place?", OTHERS)).toBe(false);
    expect(isFollowUpAsk('any good spots for mary?', ['Mary Jane'])).toBe(false);
    expect(isFollowUpAsk('any good spots for mary jane?', ['Mary Jane'])).toBe(false);
    expect(isFollowUpAsk('any good spots near the castle for dad?', OTHERS)).toBe(false);
  });
});

describe('re-aimed follow-ups read with the ask Trav answered (T-239)', () => {
  const NATA =
    'Trav a couple of spots for pastel de nata near alfama and tell us what people are saying ab them';

  it('a retarget is short and opens with "what about" / "how about" / "and in" / "same for"', () => {
    for (const t of [
      'what about belém?',
      'how about near the castle',
      'and in belém?',
      'same for sintra?',
      'ok what about belém',
      'trav what about belém?',
    ])
      expect(isRetarget(t), t).toBe(true);
    for (const t of [
      'is the one in belém better?',
      'what about the best pastel de nata place in belém that locals like most?',
      'belém?',
    ])
      expect(isRetarget(t), t).toBe(false);
  });

  it('alone it has no outside-world evidence; with the nata ask it is offered search', () => {
    expect(webSearchAskKind('how about belém?')).toBeUndefined();
    const gate = retargetGateText('how about belém?', NATA);
    expect(gate).toBeDefined();
    expect(webSearchAskKind(gate!)).toBeDefined();
  });

  it('a deny rule in either line still wins', () => {
    expect(
      webSearchAskKind(
        retargetGateText('what about drinks?', '@trav how much did we spend on food?')!,
      ),
    ).toBeUndefined();
    expect(retargetGateText('what about the taxi, 25?', NATA)).toBeUndefined();
  });

  it.each([
    'how about 2 tickets?',
    'what about tickets for all of us?',
    'what about the hotel, 300?',
    'what about splitting it?',
    'same but 40?',
    'what about settling up?',
    'what about logging it?',
    'what about delete it?',
    'what about turning bookings on?',
    'what about a cabana for us?',
    'what about a table for 6?',
    'how about booking it?',
    'what about adding the taxi?',
    'what about roast mode?',
    'what about everyone but henry?',
    'how about thursday instead?',
    'what about the tab?',
    'what about my card?',
    'what about undo?',
  ])('r2 flaw 2: "%s" is never joined (named or not)', (t) => {
    expect(isRetarget(t)).toBe(false);
    expect(isRetarget(`trav ${t}`)).toBe(false);
    expect(retargetGateText(t, NATA)).toBeUndefined();
    expect(retargetGateText(`@trav ${t}`, NATA)).toBeUndefined();
  });

  it('nothing to read with: no previous ask, or not a retarget', () => {
    expect(retargetGateText('how about belém?', undefined)).toBeUndefined();
    expect(retargetGateText('is the one in belém better?', NATA)).toBeUndefined();
  });
});

// ---------- the mention rule ----------

describe('detectMentionRules: the follow_up rule (T-239)', () => {
  const ctx = (secondsAgo: number, extra: Partial<MentionContext> = {}): MentionContext => ({
    lane: 'group',
    repliesToTrav: false,
    platformMention: false,
    followUp: { answeredAt: formatIso(parseIso(NOW) - secondsAgo * 1000, 60), otherNames: OTHERS },
    now: NOW,
    ...extra,
  });

  it('one window, the reply window, 2 minutes', () => {
    expect(FOLLOW_UP_WINDOW_MS).toBe(REPLY_WINDOW_MS);
    expect(FOLLOW_UP_WINDOW_MS).toBe(2 * 60 * 1000);
  });

  it('inside the window an ask is addressed; at exactly 2 minutes too; one second later not', () => {
    expect(detectMentionRules('what about best in belém?', ctx(30))).toMatchObject({
      addressed: true,
      reason: 'follow_up',
    });
    expect(detectMentionRules('what about best in belém?', ctx(120))).toMatchObject({
      addressed: true,
      reason: 'follow_up',
    });
    expect(detectMentionRules('what about best in belém?', ctx(121))).toMatchObject({
      addressed: false,
      reason: 'none',
    });
  });

  it('a statement in the window is not addressed', () => {
    for (const t of ['ok thanks', 'nice', 'lol', 'we went there yesterday'])
      expect(detectMentionRules(t, ctx(10)), t).toMatchObject({ addressed: false });
  });

  it('without the loop saying Trav answered this sender, nothing fires', () => {
    const { followUp: _drop, ...plain } = ctx(10);
    expect(detectMentionRules('what about best in belém?', plain)).toMatchObject({
      addressed: false,
      reason: 'none',
    });
  });

  it('the explicit rules and the third-person rule come first', () => {
    expect(detectMentionRules('@trav what about belém?', ctx(10)).toString()).toBeDefined();
    expect(detectMentionRules('@trav what about belém?', ctx(10))).toMatchObject({
      reason: 'at_mention',
    });
    expect(detectMentionRules('what about the place trav said?', ctx(10))).toMatchObject({
      addressed: false,
      reason: 'third_person',
    });
    expect(detectMentionRules('what about belém?', ctx(10, { lane: 'dm' }))).toMatchObject({
      reason: 'dm_lane',
    });
  });

  it("before the reply window: the asker's ask after a Trav question is a follow-up; anyone's short answer is still the reply window", () => {
    const asked = { lastTravQuestionAt: formatIso(parseIso(NOW) - 10_000, 60) };
    expect(detectMentionRules('what about best in belém?', ctx(10, asked))).toMatchObject({
      reason: 'follow_up',
    });
    expect(detectMentionRules('the one in chiado', ctx(10, asked))).toMatchObject({
      reason: 'reply_window',
    });
    const { followUp: _drop, ...other } = ctx(10, asked);
    expect(detectMentionRules('what about best in belém?', other)).toMatchObject({
      reason: 'reply_window',
    });
  });
});

// ---------- through the loop ----------

interface Stand {
  readonly model: ModelClient;
  /** Group chat requests only. */
  readonly requests: CompletionRequest[];
}

/** A stand-in model: the interpreter hands every turn to chat; chat answers `reply`. */
function stand(reply: string): Stand {
  const inner = offlineModel(createSimulatedClock(BARCELONA_NOW));
  const requests: CompletionRequest[] = [];
  const model: ModelClient = {
    mode: 'live',
    async complete(req): Promise<CompletionResponse> {
      if (req.systemPromptId === 'interpret_v1') {
        return {
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live',
          scriptKey: 'x',
        };
      }
      if (req.systemPromptId === 'group_chat_v1') requests.push(req);
      return {
        text: reply,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live',
        scriptKey: 'x',
      };
    },
    classify: (req) => inner.classify(req),
  };
  return { model, requests };
}

function webConfig(): WebSearchConfig {
  const dir = mkdtempSync(join(tmpdir(), 'trav-followup-'));
  return { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl') };
}

function groupTexts(t: TurnResult): OutboundMessage[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group');
}

type H = ReturnType<typeof harness>;

/** A group where Dean asked Trav something by name and Trav answered. */
async function answered(
  opts: { reply?: string; ask?: string; web?: boolean } = {},
): Promise<{ h: H; s: Stand; first: TurnResult }> {
  const s = stand(opts.reply ?? ANSWER);
  const h = harness({
    model: s.model,
    runtime: { bookings: 'off', ...(opts.web === false ? {} : { webSearch: webConfig() }) },
  });
  const first = await h.say('h_dean', opts.ask ?? 'Trav where can we go for pastel de nata?');
  expect(groupTexts(first).length).toBeGreaterThan(0);
  return { h, s, first };
}

/** Sends `text`; true when Trav answered it with a chat turn. */
async function fires(h: H, s: Stand, from: string, text: string, o = {}): Promise<boolean> {
  const before = s.requests.length;
  const turn = await h.say(from, text, o);
  const asked = s.requests.length > before;
  // a turn is either a model turn with a group reply, or silence with no call
  if (asked) expect(turn.silent).toBe(false);
  else expect(turn.silent).toBe(true);
  return asked;
}

interface FollowUpCase {
  readonly id: string;
  readonly source: 'live' | 'paraphrase' | 'case';
  readonly paraphraseOf?: string;
  readonly before: string;
  readonly text: string;
  readonly by: 'asker' | 'other';
  readonly setup: 'none' | 'other_member_between' | 'after_window' | 'quote_reply_other';
  readonly class: 'addressed' | 'not_addressed';
  readonly search?: 'search_offered' | 'no_search';
  readonly note?: string;
}

const FIXTURE = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'websearch', 'dogfood-follow-ups.json'), 'utf8'),
) as { readonly _format: readonly string[]; readonly cases: readonly FollowUpCase[] };

describe('the follow-up fixture (T-239)', () => {
  it('is well formed: documented, unique ids, the live ask exactly as sent, paraphrases that are not copies', () => {
    expect(FIXTURE._format.length).toBeGreaterThan(0);
    const ids = FIXTURE.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const live = FIXTURE.cases.filter((c) => c.source === 'live');
    expect(live.map((c) => c.text)).toEqual(['what about best in belém?']);
    const paras = FIXTURE.cases.filter((c) => c.paraphraseOf === 'belem-live');
    expect(paras.length).toBeGreaterThanOrEqual(3);
    for (const p of paras) expect(p.text.toLowerCase()).not.toBe(live[0]!.text.toLowerCase());
    for (const c of FIXTURE.cases) {
      expect(['addressed', 'not_addressed']).toContain(c.class);
      if (c.class === 'addressed') expect(['search_offered', 'no_search']).toContain(c.search);
      else expect(c.search).toBeUndefined();
    }
  });

  it.each(FIXTURE.cases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const { h, s } = await answered({ ask: `@trav ${c.before}` });
    let quoted: string | undefined;
    switch (c.setup) {
      case 'none':
        h.clock.advanceMs(30_000);
        break;
      case 'other_member_between':
        h.clock.advanceMs(10_000);
        expect(await fires(h, s, 'h_chase', 'that place is always packed')).toBe(false);
        h.clock.advanceMs(10_000);
        break;
      case 'after_window':
        h.clock.advanceMs(FOLLOW_UP_WINDOW_MS + 1000);
        break;
      case 'quote_reply_other':
        h.clock.advanceMs(10_000);
        // Dean's own earlier ask: a member's message, not Trav's
        quoted = h.last.message!.messageId;
        break;
    }
    const from = c.by === 'asker' ? 'h_dean' : 'h_chase';
    const before = s.requests.length;
    // addressed: a model turn, or a rules reply (the bookings-off line); not addressed: silence, no call
    const turn = await h.say(
      from,
      c.text,
      quoted !== undefined ? { replyToMessageId: quoted } : {},
    );
    const ok = s.requests.length > before || !turn.silent;
    if (!ok) expect(s.requests.length).toBe(before);
    expect(ok).toBe(c.class === 'addressed');
    if (c.class === 'addressed') {
      const offered = s.requests.slice(before).some((r) => r.webSearch !== undefined);
      expect(offered).toBe(c.search === 'search_offered');
    }
  });
});

describe('follow-ups through the agent loop (T-239)', () => {
  it('the live example: answered without the name, offered search, the turn sees the earlier ask', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(40_000);
    const before = s.requests.length;
    const turn = await h.say('h_dean', 'what about best in belém?');
    expect(turn.silent).toBe(false);
    expect(groupTexts(turn).length).toBeGreaterThan(0);
    const req = s.requests.slice(before);
    expect(req).toHaveLength(1);
    expect(req[0]!.webSearch).toBeDefined();
    // the earlier ask and Trav's answer are in the turn's transcript
    expect(req[0]!.system).toContain('pastel de nata');
    expect(req[0]!.system).toContain(ANSWER);
  });

  it('runs exactly as if "trav" had been typed: same system prompt, tools and search offer', async () => {
    const run = async (text: string, family: boolean): Promise<CompletionRequest> => {
      const { h, s } = await answered();
      if (family) {
        const g = h.runtime.stores.group.groups.get(G)!;
        h.runtime.stores.group.groups.update({
          ...g,
          settings: { ...g.settings, familyModeForced: true },
        });
      }
      h.clock.advanceMs(30_000);
      const before = s.requests.length;
      await h.say('h_dean', text);
      expect(s.requests.length).toBe(before + 1);
      return s.requests.at(-1)!;
    };
    for (const family of [false, true]) {
      const plain = await run('what about best in belém?', family);
      const named = await run('trav what about best in belém?', family);
      // the transcript line of the message itself is the only difference
      expect(plain.system).toBe(
        named.system.replace('Dean: trav what about best', 'Dean: what about best'),
      );
      expect(plain.tools.map((t) => t.name)).toEqual(named.tools.map((t) => t.name));
      expect(plain.webSearch !== undefined).toBe(named.webSearch !== undefined);
      if (family) expect(plain.system).toContain('the minors rule holds');
    }
  });

  it('a follow-up to a follow-up, each inside the window of the reply before it', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(60_000);
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(true);
    h.clock.advanceMs(100_000); // 2m40s after the first reply, 1m40s after the second
    expect(await fires(h, s, 'h_dean', 'and in sintra?')).toBe(true);
    h.clock.advanceMs(110_000);
    expect(await fires(h, s, 'h_dean', 'any open early on sunday?')).toBe(true);
    // a statement keeps the anchor; the next ask still counts
    h.clock.advanceMs(5_000);
    expect(await fires(h, s, 'h_dean', 'perfect')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'which one is closest to the hotel?')).toBe(true);
    // someone else speaks: the chain ends
    expect(await fires(h, s, 'h_chase', 'lol dean')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'what about cascais?')).toBe(false);
  });

  it('chatter between members after the reply never fires', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, 'h_chase', 'should we go now?')).toBe(false);
    expect(await fires(h, s, 'h_henry', 'where is everyone?')).toBe(false);
    expect(await fires(h, s, 'h_chase', 'what about best in belém?')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(false);
  });

  it('a member Trav was not answering never fires, even first', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, 'h_henry', 'what about best in belém?')).toBe(false);
    // and the asker is interrupted by that line
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(false);
  });

  it('a guest line in between ends it too', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, GUESTS[0]!.handle, 'hi all')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(false);
  });

  it('a question to another member, by name or quote-reply, is theirs', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, 'h_dean', 'henry what about you?')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'dad what about you?')).toBe(false);
    expect(await fires(h, s, 'h_dean', 'what about you chase?')).toBe(false);
    expect(await fires(h, s, 'h_dean', '@chase you in?')).toBe(false);
    const own = h.channel
      .transcript()
      .find((e) => e.direction === 'inbound' && 'messageId' in e) as { messageId: string };
    expect(
      await fires(h, s, 'h_dean', 'what about best in belém?', { replyToMessageId: own.messageId }),
    ).toBe(false);
    // none of those broke the anchor (all Dean's own lines): a plain ask still counts
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(true);
  });

  it('a quote-reply to Trav is addressed as before (reply_to_trav), whatever it says', async () => {
    const { h, s, first } = await answered();
    h.clock.advanceMs(10_000);
    expect(
      await fires(h, s, 'h_dean', 'nice, how far is it', {
        replyToMessageId: groupTexts(first)[0]!.id,
      }),
    ).toBe(true);
  });

  it('after the window: silence; at exactly the window: addressed', async () => {
    const late = await answered();
    late.h.clock.advanceMs(FOLLOW_UP_WINDOW_MS + 1);
    expect(await fires(late.h, late.s, 'h_dean', 'what about best in belém?')).toBe(false);
    const edge = await answered();
    edge.h.clock.advanceMs(FOLLOW_UP_WINDOW_MS);
    expect(await fires(edge.h, edge.s, 'h_dean', 'what about best in belém?')).toBe(true);
  });

  it('statements never count: a run of quick lines after a reply costs no model call', async () => {
    const { h, s } = await answered();
    const before = s.requests.length;
    for (const t of [
      'ok thanks',
      'nice',
      'lol',
      'we went there yesterday',
      'haha',
      'love it',
      'really?',
    ]) {
      h.clock.advanceMs(3_000);
      const turn = await h.say('h_dean', t);
      expect(turn.silent, t).toBe(true);
    }
    expect(s.requests.length).toBe(before);
  });

  it('a forwarded line or a photo is not a follow-up', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    const send = async (extra: Record<string, unknown>): Promise<boolean> => {
      const event = await h.channel.injectMessage({
        from: 'h_dean',
        text: 'what about best in belém?',
      });
      const before = s.requests.length;
      const turn = await h.runtime.agent.handleInbound({ ...event, ...extra });
      return s.requests.length > before || !turn.silent;
    };
    expect(await send({ forwarded: true })).toBe(false);
    expect(
      await send({
        attachments: [{ kind: 'image', mimeType: 'image/jpeg', uri: '/nonexistent/photo-1.jpg' }],
      }),
    ).toBe(false);
    // the anchor is still Dean's: his own plain ask counts
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(true);
  });

  it('the DM lane: a group reply does not make a DM line a follow-up, and DMs are unchanged', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(10_000);
    // a DM to Trav is always addressed (dm_lane), as before
    const dm = await h.dm('h_dean', 'what about best in belém?');
    expect(dm.note).not.toMatch(/^mention:/);
    // a DM answer from Trav never anchors a group follow-up
    const t = await answered();
    await t.h.dm('h_chase', 'where can we go for pastel de nata?');
    t.h.clock.advanceMs(10_000);
    expect(await fires(t.h, t.s, 'h_chase', 'what about best in belém?')).toBe(false);
    void s;
  });

  it('a proactive group message after the reply (a notice nobody asked for) ends it', async () => {
    const { h, s } = await answered();
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    const notice = await h.runtime.agent.announceFamilyMode(G);
    expect(notice.length).toBeGreaterThan(0);
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(false);
  });

  it("Trav's group reply to a tap, not a message, anchors nobody", async () => {
    const s = stand(ANSWER);
    const h = harness({ model: s.model });
    const asked = await h.say('h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    const card = groupTexts(asked).find((o) => o.card !== undefined);
    expect(card).toBeDefined();
    const tapped = await h.react('h_dean', card!.id, '👍');
    expect(groupTexts(tapped).length).toBeGreaterThan(0);
    h.clock.advanceMs(10_000);
    expect(await fires(h, s, 'h_dean', 'what time do the doors open?')).toBe(false);
  });

  it('another group never sees the anchor, even for the same person', async () => {
    const { h, s } = await answered();
    const stores = h.runtime.stores;
    stores.group.groups.create({
      groupId: 'grp_b',
      name: 'lisbon crew',
      conversationId: 'conv_b',
      channelKind: 'simulator',
      currency: 'EUR',
      settings: { ...DEFAULT_GROUP_SETTINGS, allAdultsConfirmed: true },
      spendingPolicy: defaultSpendingPolicy('grp_b', 'EUR'),
      createdAt: '2026-02-01T10:00:00Z',
    });
    // Dean's own handle, as a member of the second group too
    stores.group.members.upsert({
      memberId: 'mem_dean_b',
      groupId: 'grp_b',
      displayName: 'Dean',
      role: 'lead',
      active: true,
      senderId: 'h_dean',
      birthDate: '2000-01-01',
      ageBand: 'adult',
      joinedAt: '2026-02-01T10:00:00Z',
    });
    h.clock.advanceMs(10_000);
    const before = s.requests.length;
    const turn = await h.runtime.agent.handleInbound({
      type: 'message',
      channel: 'simulator',
      conversationId: 'conv_b',
      lane: 'group',
      receivedAt: h.clock.now(),
      messageId: 'b_1',
      sender: 'h_dean',
      text: 'what about best in belém?',
      attachments: [],
    });
    expect(turn.silent).toBe(true);
    expect(s.requests.length).toBe(before);
    // and the Barcelona anchor is untouched by it
    expect(await fires(h, s, 'h_dean', 'what about best in belém?')).toBe(true);
  });
});

describe('T-239 r2 flaw 1 and 3: lines aimed at people stay quiet through the loop', () => {
  it.each([
    ...REVIEW_LOOP_LINES,
    ...REVIEW_TEXT_LINES,
    ...REVIEW_QUIET_LINES,
    ...OWN_PEOPLE_LINES,
    ...REVIEW_R2_FIRE_LINES,
    ...REVIEW_R2_QUIET_LINES,
    ...FAMILY_LINES,
  ])('"%s" 20 seconds after Trav answered: silence, no model call', async (line) => {
    const { h, s } = await answered();
    h.clock.advanceMs(20_000);
    expect(await fires(h, s, 'h_dean', line)).toBe(false);
  });

  it('the live example and the opener cases still fire through the loop', async () => {
    for (const line of [
      'what about best in belém?',
      'and in belém?',
      'any good ones in belém?',
      'which one opens earliest?',
      'near the castle?',
    ]) {
      const { h, s } = await answered();
      h.clock.advanceMs(20_000);
      expect(await fires(h, s, 'h_dean', line), line).toBe(true);
    }
  });
});

describe('T-239 r2 flaw 2: a write request is never joined into a search turn', () => {
  /** The chat requests of one turn. */
  const requestsOf = async (
    h: H,
    s: Stand,
    from: string,
    text: string,
  ): Promise<CompletionRequest[]> => {
    const before = s.requests.length;
    await h.say(from, text);
    return s.requests.slice(before);
  };
  /** The tools a plain named turn gets with nothing before it: the full set. */
  const fullTools = async (bookings: 'on' | 'off', text: string): Promise<string[] | undefined> => {
    const s = stand('ok');
    const h = harness({
      model: s.model,
      runtime: {
        ...(bookings === 'off' ? { bookings: 'off' as const } : {}),
        webSearch: webConfig(),
      },
    });
    const req = await requestsOf(h, s, 'h_dean', `@trav ${text}`);
    return req[0]?.tools.map((t) => t.name).sort();
  };

  const CASES: readonly (readonly [string, string])[] = [
    ["trav what's on tonight in barcelona?", 'how about 2 tickets?'],
    ["trav what's on tonight in barcelona?", 'what about tickets for all of us?'],
    ['Trav where can we go for pastel de nata?', 'what about the hotel, 300?'],
    ['Trav where can we go for pastel de nata?', 'what about splitting it?'],
    ['Trav where can we go for pastel de nata?', 'same but 40?'],
    ['trav where can we go for dinner?', 'what about settling up?'],
    ['trav where can we go for dinner?', 'what about logging it?'],
    ['trav where can we go for dinner?', 'what about turning bookings on?'],
    ['trav where can we go for dinner?', 'what about a cabana for us?'],
    // r3 item 2
    ["trav what's on tonight in barcelona?", 'what about without henry?'],
    ["trav what's on tonight in barcelona?", 'what about the deposit?'],
  ];

  for (const bookings of ['on', 'off'] as const) {
    for (const named of [false, true]) {
      it.each(CASES.map(([a, b]) => [a, b] as const))(
        `bookings ${bookings}, ${named ? 'named' : 'unnamed'}: "%s" then "%s" keeps the normal turn and its full tools`,
        async (ask, follow) => {
          const s = stand(ANSWER);
          const h = harness({
            model: s.model,
            runtime: {
              ...(bookings === 'off' ? { bookings: 'off' as const } : {}),
              webSearch: webConfig(),
            },
          });
          await h.say('h_dean', ask);
          h.clock.advanceMs(20_000);
          const text = named ? `trav ${follow}` : follow;
          const req = await requestsOf(h, s, 'h_dean', text);
          for (const r of req) expect(r.webSearch, text).toBeUndefined();
          const full = await fullTools(bookings, follow);
          expect(full).toBeDefined();
          // named, the turn reaches the model; unnamed, most of these are now quiet (r3), which is no search too
          if (named) expect(req.length, text).toBeGreaterThan(0);
          if (req.length > 0) expect(req[0]!.tools.map((t) => t.name).sort()).toEqual(full);
        },
      );
    }
  }

  it('a retarget search turn offers the needs_normal_turn backstop', async () => {
    const { h, s } = await answered({
      ask: '@trav a couple of spots for pastel de nata near alfama and tell us what people are saying ab them',
    });
    h.clock.advanceMs(20_000);
    const req = await requestsOf(h, s, 'h_dean', 'and in belém?');
    expect(req).toHaveLength(1);
    expect(req[0]!.webSearch).toBeDefined();
    expect(req[0]!.tools.map((t) => t.name)).toContain(NEEDS_NORMAL_TURN_TOOL);
    expect(req[0]!.system).toContain(NEEDS_NORMAL_TURN_LINE);
  });

  it('named and unnamed retargets get the same turn', async () => {
    const run = async (text: string): Promise<CompletionRequest> => {
      const { h, s } = await answered({
        ask: '@trav a couple of spots for pastel de nata near alfama and tell us what people are saying ab them',
      });
      h.clock.advanceMs(20_000);
      const req = await requestsOf(h, s, 'h_dean', text);
      expect(req).toHaveLength(1);
      return req[0]!;
    };
    const plain = await run('and in belém?');
    const named = await run('trav and in belém?');
    expect(plain.tools.map((t) => t.name)).toEqual(named.tools.map((t) => t.name));
    expect(plain.webSearch !== undefined).toBe(named.webSearch !== undefined);
  });
});

describe('T-239 r3 item 3: the named form never does worse than the unnamed one', () => {
  it.each(['and in belém?', 'same but 40?', 'what about best in belém?', 'near the castle?'])(
    '"trav %s" is addressed by name',
    (rest) => {
      expect(
        detectMentionRules(`trav ${rest}`, {
          lane: 'group',
          repliesToTrav: false,
          platformMention: false,
          now: NOW,
        }),
      ).toMatchObject({ addressed: true });
    },
  );

  it('"trav and in belém?" after an answer gets a turn, like the unnamed line', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(20_000);
    expect(await fires(h, s, 'h_dean', 'trav and in belém?')).toBe(true);
  });

  it('third person is still third person: "trav booked it already" is not addressed by the rules', () => {
    expect(
      detectMentionRules('trav booked it already', {
        lane: 'group',
        repliesToTrav: false,
        platformMention: false,
        now: NOW,
      }),
    ).toBe('ambiguous');
  });
});

describe('T-239 r2 flaw 4: only an explicit ask anchors a follow-up', () => {
  const LONG_FOLLOW_UP =
    'what about tomorrow morning near the castle before the big crowds get there?';
  it.each([
    'trav roast mode on',
    '@trav quiet mode',
    '@trav leave',
    '@trav undo',
    '@trav add Crowley',
  ])('"%s" → Trav replies → a follow-up is silence', async (command) => {
    const s = stand(ANSWER);
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const reply = await h.say('h_dean', command);
    expect(groupTexts(reply).length).toBeGreaterThan(0);
    h.clock.advanceMs(20_000);
    if (!groupTexts(reply).some((o) => o.text.includes('?')))
      expect(await fires(h, s, 'h_dean', 'what about tomorrow?')).toBe(false);
    // over the reply window's 12 words, so only the follow-up rule could take it
    expect(await fires(h, s, 'h_dean', LONG_FOLLOW_UP)).toBe(false);
  });

  it('a named ask does anchor: the same follow-ups then fire (control)', async () => {
    const { h, s } = await answered();
    h.clock.advanceMs(20_000);
    expect(await fires(h, s, 'h_dean', 'what about tomorrow?')).toBe(true);
    expect(await fires(h, s, 'h_dean', LONG_FOLLOW_UP)).toBe(true);
  });
});

// ---------- restart ----------

describe('the anchor survives a restart (T-239)', () => {
  const dirs: string[] = [];
  const open: TravRuntime[] = [];
  afterEach(() => {
    for (const r of open.splice(0)) {
      try {
        r.close();
      } catch {
        // already closed
      }
    }
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('a follow-up sent after the process restarted is still addressed, and an interruption is remembered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t239-'));
    dirs.push(dir);
    mkdirSync(join(dir, '.trav'));
    const path = join(dir, '.trav', 'trav.sqlite');
    const clock = createSimulatedClock(BARCELONA_NOW);
    const channel = createSimulatorChannel({
      clock,
      conversations: [
        {
          conversationId: BARCELONA.conversationId,
          participants: BARCELONA.members.map((m) => ({
            handle: m.handle,
            displayName: m.name,
            memberId: m.memberId,
          })),
        },
      ],
    });
    const s = stand(ANSWER);
    const boot = (life: string): TravRuntime => {
      const ids = createDeterministicIdGenerator(life);
      const runtime = createTravRuntime({
        channel,
        clock,
        ids,
        stores: createSqliteStores({ clock, ids, sqlitePath: path }),
        seed: 'barcelona',
        offline: true,
        env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
        model: s.model,
        providers: {
          tickets: createMockTickets({
            clock,
            ids: createDeterministicIdGenerator(`${life}-prov`),
            inventory: loadTicketInventory('barcelona'),
          }),
        },
        transactions: false,
        bookings: 'off',
        voice: 'strict',
      });
      open.push(runtime);
      return runtime;
    };
    const say = async (r: TravRuntime, from: string, text: string): Promise<TurnResult> =>
      r.agent.handleInbound(await channel.injectMessage({ from, text }));

    const one = boot('a');
    expect((await say(one, 'h_dean', 'Trav where can we go for pastel de nata?')).silent).toBe(
      false,
    );
    one.close();

    const two = boot('b');
    clock.advanceMs(30_000);
    const before = s.requests.length;
    expect((await say(two, 'h_dean', 'what about best in belém?')).silent).toBe(false);
    expect(s.requests.length).toBe(before + 1);
    // Chase speaks, then a restart: the interruption is remembered
    expect((await say(two, 'h_chase', 'so hungry')).silent).toBe(true);
    two.close();

    const three = boot('c');
    clock.advanceMs(10_000);
    expect((await say(three, 'h_dean', 'and in sintra?')).silent).toBe(true);
  });
});
