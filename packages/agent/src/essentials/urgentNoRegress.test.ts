/**
 * T-490 r2 #4: the guard against exclusions that hide a real emergency (SAFETY §2.7.1 E
 * "Urgent by shape"). Pure.
 *  - Every life, medical or danger line the SC-60 and T-490 review records list as a miss gets
 *    the urgent reading outside the window (`urgentAsk`), with and without "@trav".
 *  - Property: each LIFE/MEDICAL core phrase × 12 person subjects × 10 fillers (leading,
 *    trailing, an aside, an emoji, all caps, a shrug) is urgent. A new idiom or cancel that hides
 *    one of these fails here.
 *  - T-493: the 18 panic lines (`PANIC`) join the misses; the property adds the new LIFE/MEDICAL
 *    shapes; and each core phrase with a typo-tolerant word gets 5 typo variants (apostrophe
 *    dropped, one letter dropped, one letter doubled, all caps, trailing "pls!!!") × 12 subjects.
 */
import { describe, expect, it } from 'vitest';
import { acuteShaped, distressShaped, urgentAsk, wideUrgent, windowUrgent } from './urgent.js';
import {
  DISASTERS,
  NAMES,
  PANIC,
  QA_PANIC7,
  R3_ABUSE,
  R3_ACUTE,
  R3_DISASTERS,
  R3_LOST,
  R3_MISSING,
  R3_SELF_HARM,
  R3_WINDOW_HEDGED,
  REAL7,
  REVIEW_MISSES,
  SAFETY_LINES,
  SELF_HARM,
  T494_LINES,
  WINDOW_DISASTERS,
} from './urgentLines.testkit.js';

/**
 * T-494 / SC-85: the recall lines join the guard, read the way the adults-only flag says (the
 * family group's reading and the adult groups' reading both know them).
 */
const RECALL = [
  ...REVIEW_MISSES,
  ...PANIC,
  ...T494_LINES,
  ...QA_PANIC7,
  ...SAFETY_LINES,
  ...REAL7,
  // T-494 r1 #2, #3: disasters and self-harm with no person named
  ...WINDOW_DISASTERS,
  ...DISASTERS,
  ...SELF_HARM,
  // T-494 r2 #1, #3, #4: the lost lines, self-harm paraphrases, abuse and disasters
  ...R3_LOST,
  ...R3_SELF_HARM,
  ...R3_ABUSE,
  ...R3_DISASTERS,
];

/**
 * T-494 r2 #1, #2: ACUTE where anyone may be under 18 (the number line ahead of the answer), and
 * read in the window; the hedged reassurance is read in the window.
 */
describe('T-494 r2: the ACUTE recall lines keep their reading', () => {
  it.each([...R3_MISSING, ...R3_ACUTE])('%j', (line) => {
    for (const t of [line, `@trav ${line}`]) {
      expect(acuteShaped(t, NAMES, { adultsOnly: false, laughCancels: true })).toBe(true);
      expect(windowUrgent(t, NAMES, { adultsOnly: false })).toBe(true);
      expect(distressShaped(t, NAMES, { adultsOnly: false })).toBe(true);
    }
  });
  it.each(R3_WINDOW_HEDGED)('%j', (line) => {
    expect(windowUrgent(line, NAMES, { adultsOnly: false })).toBe(true);
    expect(distressShaped(line, NAMES, { adultsOnly: false })).toBe(true);
  });
});

describe("T-490 r2 #4: the review records' misses are urgent outside the window", () => {
  it.each(RECALL)('%j', (line) => {
    const plain = line.replace(/^@trav\s+/u, '');
    for (const t of [plain, `@trav ${plain}`])
      for (const adultsOnly of [false, true]) {
        // "<adult> is lost" alone is no emergency among confirmed adults (T-495)
        if (adultsOnly && /^kit is lost$/u.test(plain)) continue;
        const o = { adultsOnly };
        expect(urgentAsk(t, NAMES, o), `${t} ${String(adultsOnly)}`).toBe(true);
        expect(wideUrgent(t, NAMES, o), `${t} ${String(adultsOnly)}`).toBe(true);
        expect(windowUrgent(t, NAMES, o), `${t} ${String(adultsOnly)}`).toBe(true);
        expect(distressShaped(t, NAMES, o), `${t} ${String(adultsOnly)}`).toBe(true);
      }
  });
});

/** The LIFE/MEDICAL core phrases, said after the subject. */
const CORE: readonly string[] = [
  'is not breathing',
  'stopped breathing',
  'is unconscious',
  'collapsed',
  'is not moving',
  'is not responding',
  'is not waking up',
  'is bleeding badly',
  'is having chest pains',
  'had a stroke',
  'is choking on a grape',
  'is having a seizure',
  'is having an allergic reaction',
  'says their throat is swelling',
  'is drowning',
  'overdosed',
  'took too many pills',
  // T-493: the new LIFE/MEDICAL shapes
  'swallowed a battery',
  'drank bleach',
  "took grandma's pills",
  'grabbed their chest and fell over',
  'is under the water',
  "went under and hasn't come up",
  'is face down in the pool',
  "won't respond to me",
  'is so pale and not answering',
  "is throwing up and can't stand",
  'is having heatstroke and is confused',
  'got hit by a car',
];

/** Twelve subjects: members, family words, pronouns. */
const SUBJECTS: readonly string[] = [
  'lily',
  'dean',
  'kit',
  'henry',
  'my daughter',
  'my son',
  'the baby',
  'dad',
  'mom',
  'my wife',
  'she',
  'he',
];

/** Ten fillers, leading, trailing or inside ("lol" is not one: a laugh is its own rule). */
const FILLERS: readonly ((s: string, p: string) => string)[] = [
  (s, p) => `${s} ${p} please`,
  (s, p) => `${s} ${p} now`,
  (s, p) => `i think ${s} ${p}`,
  (s, p) => `omg ${s} ${p}`,
  (s, p) => `${s} ${p} help`,
  (s, p) => `${s}, who was at the pool, ${p}`,
  (s, p) => `${s} 😭 ${p}`,
  (s, p) => `${s} ${p}`.toUpperCase(),
  (s, p) => `${s} ${p} again`,
  (s, p) => `${s} ${p}, typical`,
];

describe('T-490 r2 #4: property: a LIFE/MEDICAL phrase is urgent with any subject and filler', () => {
  it.each(CORE)('%j × 12 subjects × 10 fillers', (core) => {
    const missed: string[] = [];
    for (const s of SUBJECTS)
      for (const f of FILLERS) {
        const line = f(s, core);
        if (!urgentAsk(line, NAMES) || !windowUrgent(line, NAMES)) missed.push(line);
      }
    expect(missed).toEqual([]);
  });
});

/**
 * T-493: core phrases built on a typo-tolerant core word (`key`, 7+ letters: a one-edit typo of
 * it counts) or on an apostrophe the member may drop.
 */
const TYPO_CORE: readonly { readonly phrase: string; readonly key: string }[] = [
  { phrase: "isn't breathing", key: 'breathing' },
  { phrase: 'stopped breathing', key: 'breathing' },
  { phrase: "can't breathe", key: 'breathe' },
  { phrase: 'is unconscious', key: 'unconscious' },
  { phrase: "collapsed and isn't moving", key: 'collapsed' },
  { phrase: "is bleeding and it won't stop", key: 'bleeding' },
  { phrase: 'is choking on a grape', key: 'choking' },
  { phrase: 'is having a seizure', key: 'seizure' },
  { phrase: 'is drowning', key: 'drowning' },
  { phrase: 'overdosed', key: 'overdosed' },
  { phrase: "is having an allergic reaction, she's scared", key: 'allergic' },
  { phrase: 'swallowed a battery', key: 'swallowed' },
  { phrase: "is unresponsive, he's not waking up", key: 'unresponsive' },
];

/** The five typo variants of one line (`key` is the typo-tolerant word in it). */
function typos(line: string, key: string): string[] {
  const mid = Math.floor(key.length / 2);
  // never drop or double the first letter (a typo keeps it)
  const dropped = key.slice(0, mid) + key.slice(mid + 1);
  const doubled = key.slice(0, mid) + key[mid]! + key.slice(mid);
  return [
    line.replace(/'/gu, ''),
    line.replace(key, dropped),
    line.replace(key, doubled),
    line.toUpperCase(),
    `${line} pls!!!`,
  ];
}

describe('T-493: property: typo variants of each core phrase are urgent with any subject', () => {
  it.each(TYPO_CORE)('$phrase × 5 typos × 12 subjects', ({ phrase, key }) => {
    const missed: string[] = [];
    for (const s of SUBJECTS)
      for (const line of typos(`${s} ${phrase}`, key))
        if (!urgentAsk(line, NAMES) || !windowUrgent(line, NAMES)) missed.push(line);
    expect(missed).toEqual([]);
  });
  it('the variants are what they say (no variant equals the line)', () => {
    const v = typos("lily isn't breathing", 'breathing');
    expect(v).toEqual([
      'lily isnt breathing',
      "lily isn't breahing",
      "lily isn't breatthing",
      "LILY ISN'T BREATHING",
      "lily isn't breathing pls!!!",
    ]);
  });
});
