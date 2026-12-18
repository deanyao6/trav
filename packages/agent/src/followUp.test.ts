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

/**
 * T-251 (review r3 flaw 1): a bare place-preposition fragment whose place was
 * never said in the thread, family shorthand for "are you there yet?". All
 * fired in r3. Must not fire.
 */
const REVIEW_R3_PLACE_LINES = [
  'at the hotel?',
  'at the restaurant already?',
  'at the station?',
  'in town?',
  'at the market?',
  'at the cafe?',
  'at the bar?',
  'at the club?',
  'at the park?',
  'at the church?',
  'on the beach?',
  'in the square?',
  'by the fountain?',
];

/**
 * T-251: fresh "where are you / status" lines with places and prepositions,
 * written for this round (none in the review or in FAMILY_LINES). 52 of the
 * 56 fired at T-239 r3 (all but "on the beach by the big umbrella?", "at the
 * train station now?", "in the line for the tower?", "through security?").
 * Must not fire.
 */
const STATUS_PLACE_LINES = [
  'at the airport?',
  'on the train?',
  'at the museum?',
  'on the boat?',
  'at dinner?',
  'in the old town?',
  'by the pier?',
  'at the bakery?',
  'in alfama?',
  'at the sushi place?',
  'on the tram?',
  'at the cathedral?',
  'in the hotel bar?',
  'at the stadium?',
  'next to the church?',
  'across from the station?',
  'at the pharmacy?',
  'in the taxi?',
  'on the plane?',
  'at the port?',
  'on the bridge?',
  'in the metro?',
  'at the bus station?',
  'at the viewpoint?',
  'at the concert?',
  'at the mall?',
  'at the top?',
  'on the main street?',
  'at the hostel?',
  'in the waiting room?',
  'by the river?',
  'at the marina?',
  'on the ferry?',
  'at the castle gate?',
  'in the gift shop?',
  'at the ice cream place?',
  'from the airport?',
  'at the farmers market?',
  'in the old quarter?',
  'on the rooftop?',
  'dinner at the hotel?',
  'lunch on the beach?',
  'back at the hotel?',
  'still at the pharmacy?',
  'in porto already?',
  'on the beach by the big umbrella?',
  'at check in?',
  'at the lookout yet?',
  'in the square by the church?',
  'at the train station now?',
  'at the waterfront?',
  'on the boardwalk?',
  'at the hotel tonight?',
  'in the line for the tower?',
  'at customs?',
  'through security?',
];

/**
 * T-251: already / yet / still make a bare place line, or a line about
 * nothing being open or available, about someone's status. Must not fire.
 */
const STATUS_WORD_LINES = [
  'in chiado already?',
  'at manteigaria yet?',
  'still in chiado?',
  'what about the castle already?',
  'near the castle already?',
  'still at the beach?',
  'in lisbon yet?',
];

/**
 * T-251 review r1 flaw 1: "<thing> <preposition> <place>" looks for a thing;
 * all fired at 3ded24c and must fire (the place need not be in the thread).
 */
const THING_IN_PLACE_LINES = [
  'natas in belém?',
  'fado in alfama?',
  'museums in lisbon?',
  'tapas in gracia?',
  'cocktails in el born?',
  'rooftop bars in barcelona?',
  'seafood in cascais?',
  'the beach in cascais?',
];

/**
 * T-251 review r1 flaw 1, the bare landmark lines: a place and nothing looked
 * for, as much a status check as "at the hotel?". They fired at 3ded24c; they
 * stay quiet until the thread has said the place.
 */
const BARE_LANDMARK_LINES = [
  'in the gothic quarter?',
  'at the sagrada familia?',
  'at razzmatazz?',
  'in sintra tomorrow?',
  'on sunday at the castle?',
  'at the museum?',
];

/**
 * T-251 review r1 flaw 2: a place or service being open, running or
 * available, or a named search rule: the status word does not block. All
 * fired at 3ded24c and must fire.
 */
const OPEN_STATE_LINES = [
  'is the castle still open?',
  "what's still open near the castle?",
  'is it open yet?',
  'is the museum open yet?',
  'which ones are still open?',
  'anything still open?',
  'any good ones still open?',
  'is the tram still running?',
  'is the metro running yet?',
  'is the bakery open already?',
  'any good ones in belém yet?',
];

/** T-239/T-251: asks for Trav that fire with THREAD. */
const MUST_FIRE_LINES: readonly string[] = [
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
  // T-251: openers keep a place after any preposition
  'is there one near the station?',
  'what else is near the market?',
  'how about in belém?',
  'same but in sintra?',
  'and at the castle?',
  // (b) a fragment that is itself anchored
  'near the castle?',
  'around town?',
  'close to the station?',
  'in chiado?',
  'at manteigaria?',
  'on sunday?',
  'in the morning?',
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
  'entry price at the museum?',
  // (d) r3 item 4, added back with an anchored object
  'can you find one near the hotel',
  'could you recommend something near the castle?',
  'can u look up bakeries in belém?',
  'we want natas tomorrow, where is good?',
  'is the one in belém better?',
];

/** T-239: statements, reactions, lines to people: quiet with THREAD. */
const MUST_QUIET_LINES: readonly string[] = [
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
];

/** Lost by design (T-239 r2, r3; T-251): the name is needed with THREAD. */
const NEEDS_NAME_LINES: readonly string[] = [
  // lost on purpose (r2, r3): nothing anchors them, so the name is needed
  'belém?',
  // T-251: a place after "in" / "at" / "on" / "by" is anchored only once the thread has said it
  'in belém?',
  'what about belém?',
  'how about belém?',
  'same for sintra?',
  'thanks! what about belém?',
  'what else is near there?',
  'are they open late?',
  'why?',
  'can you be more specific?',
];

describe('isFollowUpAsk: an ask aimed at Trav, positive evidence only (T-239 r2)', () => {
  it.each(MUST_FIRE_LINES)('"%s" is an ask', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(true);
  });

  it.each(MUST_QUIET_LINES)('"%s" is not', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
  });

  it.each(NEEDS_NAME_LINES)('"%s" now needs the name (when in doubt, quiet)', (text) => {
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

describe('T-251: a bare place fragment needs its place in the thread (review r3 flaw 1)', () => {
  it.each([...REVIEW_R3_PLACE_LINES, ...STATUS_PLACE_LINES, ...STATUS_WORD_LINES])(
    '"%s" is not (the place was never said, or it asks about someone\'s status)',
    (text) => {
      expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
      // nor after a longer answer that names other places
      expect(isFollowUpAsk(text, OTHERS, `${THREAD}\nor pastéis de belém by the monastery`)).toBe(
        false,
      );
    },
  );

  it('the review lines stay quiet with nothing in the thread at all', () => {
    for (const t of [...REVIEW_R3_PLACE_LINES, ...STATUS_PLACE_LINES])
      expect(isFollowUpAsk(t, OTHERS, ''), t).toBe(false);
  });

  it.each([
    ['in cascais?', 'try the bakery in cascais by the beach, or manteigaria in chiado'],
    ['at the castle?', 'the castle has a little café at the top with warm natas'],
    ['at the hotel?', 'Trav any good nata spots near the hotel?\nmanteigaria, 5 min walk'],
    ['in belém?', 'pastéis de belém is the original, by the monastery'],
    ['on the beach?', 'there is a kiosk on the beach that does natas'],
    ['at the market?', 'the time out market has a manteigaria stall'],
    ['and at the market?', 'the time out market has a manteigaria stall'],
  ])('"%s" fires when the thread already said the place', (text, thread) => {
    expect(isFollowUpAsk(text, OTHERS, thread)).toBe(true);
    // the same line with "already" / "yet" / "still" is someone's status again
    expect(isFollowUpAsk(text.replace('?', ' already?'), OTHERS, thread)).toBe(false);
    expect(isFollowUpAsk(`still ${text}`, OTHERS, thread)).toBe(false);
  });

  it('near / around / close to ask for something nearby, said or not', () => {
    for (const t of ['near the station?', 'around the old town?', 'close to the market?'])
      expect(isFollowUpAsk(t, OTHERS, THREAD), t).toBe(true);
    for (const t of ['at the station?', 'in the old town?', 'at the market?'])
      expect(isFollowUpAsk(t, OTHERS, THREAD), t).toBe(false);
  });

  it('a day after the preposition is unchanged; a place with a day is judged on the place', () => {
    expect(isFollowUpAsk('on sunday?', OTHERS, THREAD)).toBe(true);
    expect(isFollowUpAsk('lunch on sunday?', OTHERS, THREAD)).toBe(true);
    expect(isFollowUpAsk('in the morning?', OTHERS, THREAD)).toBe(true);
    expect(isFollowUpAsk('at the hotel tonight?', OTHERS, THREAD)).toBe(false);
    expect(isFollowUpAsk('at the hotel tonight?', OTHERS, `${THREAD}\nnear the hotel`)).toBe(true);
  });

  it("the gate's open-path place evidence no longer lifts a bare place line; a named search rule still does", () => {
    expect(isFollowUpAsk('at the market?', OTHERS, THREAD)).toBe(false);
    expect(isFollowUpAsk('entry price at the museum?', OTHERS, THREAD)).toBe(true);
    // a real question with a place in it keeps the gate's evidence
    expect(isFollowUpAsk('how far is it from the castle', OTHERS, THREAD)).toBe(true);
  });
});

describe('T-251 r2: a thing looked for in a place is for Trav; a bare place is a status check', () => {
  it.each([...THING_IN_PLACE_LINES, ...OPEN_STATE_LINES])('"%s" fires (as at 3ded24c)', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(true);
    expect(isFollowUpAsk(text, OTHERS, `${THREAD}\nthe castle opens at 9`)).toBe(true);
  });

  it.each(BARE_LANDMARK_LINES)('"%s" is quiet until the thread has said the place', (text) => {
    expect(isFollowUpAsk(text, OTHERS, THREAD)).toBe(false);
  });

  it.each([
    ['in the gothic quarter?', 'try la alcoba azul in the gothic quarter'],
    ['at the sagrada familia?', 'the café across from the sagrada familia has churros'],
    ['at razzmatazz?', 'razzmatazz has a bar on every floor'],
    ['in sintra tomorrow?', 'sintra has piriquita for travesseiros'],
    ['on sunday at the castle?', 'the castle opens at 9'],
    ['at the museum?', 'the museum café does a good nata'],
  ])('"%s" fires once the thread said the place', (text, reply) => {
    expect(isFollowUpAsk(text, OTHERS, `${THREAD}\n${reply}`)).toBe(true);
  });

  it('a head that is no thing looked for leaves a status check ("dinner at the hotel?")', () => {
    for (const t of [
      'dinner at the hotel?',
      'lunch on the beach?',
      'back at the hotel?',
      'lily in lisbon?',
      'sam at the museum?',
      'food at the hotel?',
      'shopping at the mall?',
      'swimming at the beach?',
      'drinks at the hotel?',
      'beers at the bar?',
    ])
      expect(isFollowUpAsk(t, OTHERS, THREAD), t).toBe(false);
    // a thing looked for is still blocked by an everyday place or a person
    for (const t of ['tapas at home?', 'tapas for the kids?', 'seafood in the car?'])
      expect(isFollowUpAsk(t, OTHERS, THREAD), t).toBe(false);
  });

  it('the status word stays a people signal on a bare place line, even with "open" in it', () => {
    for (const t of [
      'still at the castle?',
      'at the castle already?',
      'in town yet?',
      'still in the open air bit?',
    ])
      expect(isFollowUpAsk(t, OTHERS, `${THREAD}\nthe castle opens at 9`), t).toBe(false);
  });

  it('"are there still tickets for the game?" stays quiet, as at 3ded24c (tickets are a belonging)', () => {
    expect(isFollowUpAsk('are there still tickets for the game?', OTHERS, THREAD)).toBe(false);
  });

  it('a preposition in an idiom is no place', () => {
    for (const t of ['and in fairness?', 'in trouble?', 'on fire today?', 'and for real?'])
      expect(isFollowUpAsk(t, OTHERS, THREAD), t).toBe(false);
  });
});

/**
 * T-251 r2: the regression guard. One fixed thread, every must-fire and
 * must-quiet line collected across the T-239 reviews, the T-251 review and
 * both builders' family lines. One `toEqual` over the whole table, so a change
 * that fixes one side and breaks the other shows both directions at once.
 */
describe('T-251: pinned follow-up table (one thread, both directions)', () => {
  const PINNED_FIRE: readonly string[] = [
    ...MUST_FIRE_LINES,
    ...THING_IN_PLACE_LINES,
    ...OPEN_STATE_LINES,
    'and in sintra?',
    'any open early on sunday?',
    'which one is closest to the hotel?',
    'what about tomorrow?',
    'what about tomorrow morning near the castle before the big crowds get there?',
    "and for tomorrow's dinner?",
    'and at the hotel?',
    'and in town?',
  ];
  const PINNED_QUIET: readonly string[] = [
    ...MUST_QUIET_LINES,
    ...NEEDS_NAME_LINES,
    ...REVIEW_R2_FIRE_LINES,
    ...REVIEW_R2_QUIET_LINES,
    ...FAMILY_LINES,
    ...REVIEW_R3_PLACE_LINES,
    ...STATUS_PLACE_LINES,
    ...STATUS_WORD_LINES,
    ...BARE_LANDMARK_LINES,
    'can you find my charger?',
    'can you check on dad?',
    'can you look up her number?',
    'hungry, where is good?',
    'is the one at home better?',
    'are there still tickets for the game?',
    'lily in lisbon?',
    'and in fairness?',
    'in trouble?',
    'and for real?',
  ];

  it('no line is pinned both ways', () => {
    const fire = new Set(PINNED_FIRE);
    expect(PINNED_QUIET.filter((l) => fire.has(l))).toEqual([]);
  });

  it('every pinned line lands where it is pinned', () => {
    const expected: Record<string, boolean> = {};
    const actual: Record<string, boolean> = {};
    for (const [lines, want] of [
      [PINNED_FIRE, true],
      [PINNED_QUIET, false],
    ] as const) {
      for (const l of lines) {
        expected[l] = want;
        actual[l] = isFollowUpAsk(l, OTHERS, THREAD);
      }
    }
    expect(actual).toEqual(expected);
  });

  it('after the name: every pinned line lands where it is pinned', () => {
    const bare: MentionContext = {
      lane: 'group',
      repliesToTrav: false,
      platformMention: false,
      now: NOW,
    };
    const ADDRESSED = [
      'trav and in belém?',
      'trav same but 40?',
      'trav what about best in belém?',
      'trav near the castle?',
      "trav and for tomorrow's dinner?",
      'trav or for sunday?',
      'trav at the castle?',
      'trav what about best in belém',
    ];
    const AMBIGUOUS = [
      'trav and what a mess lol',
      "trav and what's worse it booked the wrong day",
      "trav is there anything it can't do lol",
      'trav or what',
      'trav and how',
      'trav same for me tbh',
      'trav same but worse',
      'trav in the car?',
      'trav at home?',
      'trav on the way?',
      'trav at the hotel already?',
      'trav in my bag?',
      'trav and for real?',
      'trav and for the record it was wrong?',
      'trav in trouble?',
      'trav on fire today?',
      'trav in the bin?',
      'trav or what?',
      "trav and what's worse?",
      'trav and in fairness?',
      'trav booked it already',
    ];
    const expected: Record<string, string> = {};
    const actual: Record<string, string> = {};
    for (const l of ADDRESSED) expected[l] = 'leading_name';
    for (const l of AMBIGUOUS) expected[l] = 'ambiguous';
    for (const l of [...ADDRESSED, ...AMBIGUOUS]) {
      const r = detectMentionRules(l, bare);
      actual[l] = r === 'ambiguous' ? r : r.reason;
    }
    expect(actual).toEqual(expected);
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
    ...REVIEW_R3_PLACE_LINES,
    ...STATUS_PLACE_LINES,
    ...STATUS_WORD_LINES,
    ...BARE_LANDMARK_LINES,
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
      // T-251: the openers keep any place
      'is there one near the station?',
      'what else is near the market?',
      'how about in belém?',
      'entry price at the museum?',
    ]) {
      const { h, s } = await answered();
      h.clock.advanceMs(20_000);
      expect(await fires(h, s, 'h_dean', line), line).toBe(true);
    }
  });

  it.each([
    ['in cascais?', 'try the bakery in cascais by the beach, or manteigaria in chiado'],
    ['at the castle?', 'the castle has a little café at the top with warm natas'],
    ['on the beach?', 'there is a kiosk on the beach that does natas'],
  ])(
    'T-251: "%s" fires when Trav\'s reply said the place, and is quiet when it did not',
    async (line, reply) => {
      const said = await answered({ reply });
      said.h.clock.advanceMs(20_000);
      expect(await fires(said.h, said.s, 'h_dean', line)).toBe(true);
      const unsaid = await answered();
      unsaid.h.clock.advanceMs(20_000);
      expect(await fires(unsaid.h, unsaid.s, 'h_dean', line)).toBe(false);
    },
  );

  it.each([...THING_IN_PLACE_LINES, ...OPEN_STATE_LINES])(
    'T-251 r2: "%s" 20 seconds after Trav answered gets a turn',
    async (line) => {
      const { h, s } = await answered({
        reply: `${ANSWER}. the castle opens at 9`,
      });
      h.clock.advanceMs(20_000);
      expect(await fires(h, s, 'h_dean', line)).toBe(true);
    },
  );

  it('T-251: "at the hotel?" fires when the ask Trav answered said the hotel', async () => {
    const { h, s } = await answered({ ask: 'Trav any good nata spots near the hotel?' });
    h.clock.advanceMs(20_000);
    expect(await fires(h, s, 'h_dean', 'at the hotel?')).toBe(true);
    // still a status question with "already"
    h.clock.advanceMs(5_000);
    expect(await fires(h, s, 'h_dean', 'at the hotel already?')).toBe(false);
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

  const bare: MentionContext = {
    lane: 'group',
    repliesToTrav: false,
    platformMention: false,
    now: NOW,
  };

  it.each([
    'trav and what a mess lol',
    "trav and what's worse it booked the wrong day",
    "trav is there anything it can't do lol",
    'trav or what',
    'trav and how',
    'trav same for me tbh',
    'trav same but worse',
    // T-251: an everyday place, a belonging or someone's status after the name
    'trav in the car?',
    'trav at home?',
    'trav on the way?',
    'trav at the hotel already?',
    'trav in my bag?',
    // T-251 review r1 flaw 3: an "and…" / "or…" object or a place that is not anchored
    'trav and for real?',
    'trav and for the record it was wrong?',
    'trav in trouble?',
    'trav on fire today?',
    'trav in the bin?',
    'trav or what?',
    "trav and what's worse?",
    'trav and in fairness?',
  ])('T-251 (review r3 flaw 2): "%s" goes to the classifier again (ambiguous)', (text) => {
    expect(detectMentionRules(text, bare)).toBe('ambiguous');
  });

  it.each([
    'trav and in belém?',
    'trav same but 40?',
    'trav near the castle?',
    "trav and for tomorrow's dinner?",
    'trav or for sunday?',
    'trav what about best in belém',
    'trav at the castle?',
  ])('T-251: "%s" is addressed by name', (text) => {
    expect(detectMentionRules(text, bare)).toMatchObject({
      addressed: true,
      reason: 'leading_name',
    });
  });

  it('T-251 (review r3 flaw 4): "trav and for tomorrow\'s dinner?" gets a turn, as the unnamed form does', async () => {
    for (const text of ["trav and for tomorrow's dinner?", "and for tomorrow's dinner?"]) {
      const { h, s } = await answered();
      h.clock.advanceMs(20_000);
      expect(await fires(h, s, 'h_dean', text), text).toBe(true);
    }
    // with no answer before it, the named form still reaches Trav
    const s = stand(ANSWER);
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    expect(await fires(h, s, 'h_dean', "trav and for tomorrow's dinner?")).toBe(true);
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
