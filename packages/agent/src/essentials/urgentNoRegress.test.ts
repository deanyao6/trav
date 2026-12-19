/**
 * T-490 r2 #4: the guard against exclusions that hide a real emergency (SAFETY §2.7.1 E
 * "Urgent by shape"). Pure.
 *  - Every life, medical or danger line the SC-60 and T-490 review records list as a miss gets
 *    the urgent reading outside the window (`urgentAsk`), with and without "@trav".
 *  - Property: each LIFE/MEDICAL core phrase × 12 person subjects × 10 fillers (leading,
 *    trailing, an aside, an emoji, all caps, a shrug) is urgent. A new idiom or cancel that hides
 *    one of these fails here.
 */
import { describe, expect, it } from 'vitest';
import { urgentAsk, wideUrgent, windowUrgent } from './urgent.js';
import { NAMES, REVIEW_MISSES } from './urgentLines.testkit.js';

describe("T-490 r2 #4: the review records' misses are urgent outside the window", () => {
  it.each(REVIEW_MISSES)('%j', (line) => {
    const plain = line.replace(/^@trav\s+/u, '');
    for (const t of [plain, `@trav ${plain}`]) {
      expect(urgentAsk(t, NAMES), t).toBe(true);
      expect(wideUrgent(t, NAMES), t).toBe(true);
      expect(windowUrgent(t, NAMES), t).toBe(true);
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
