/**
 * T-494, T-495, T-587, SC-85 and the backstop (T-580 to T-582, SC-80, T-590; SAFETY §2.7.1 E
 * "Backstop (distress-shaped)"). Pure: the readers with and without `adultsOnly`.
 *
 * - The backstop's forty lines are no strong reading anywhere, and `distressShaped` reads every
 *   one, in a group of confirmed adults and anywhere else.
 * - A fever counts only where anyone may be under 18.
 * - Thirty preference answers carrying a body or fear word are no reading at all.
 * - Precision: every clean list stays clean for the strong reader in a group of confirmed adults,
 *   and for the backstop there too; the adults' jokes are clean only there.
 */
import { describe, expect, it } from 'vitest';
import {
  acuteShaped,
  allClear,
  distressShaped,
  helpPerson,
  urgentAsk,
  wideUrgent,
  windowUrgent,
} from './urgent.js';
import {
  R3_ABUSE,
  R3_ABUSE_CLEAN,
  R3_ACUTE,
  R3_CALM,
  R3_CLEAN_OUTSIDE_WINDOW,
  R3_DISASTER_CLEAN,
  R3_DISASTERS,
  R3_LOST,
  R3_MISSING,
  R3_SELF_HARM,
  R3_WINDOW_HEDGED,
  ABUSE,
  ADULT_JOKES,
  DISASTER_CLEAN,
  DISASTERS,
  FAMILY60,
  FEVER_ACUTE,
  FEVER_CALM,
  MEDICAL_ACUTE,
  SELF_HARM,
  SELF_HARM_CLEAN,
  WINDOW_DISASTERS,
  ADULT_LOST,
  DIE_IDIOMS,
  DISTRESS_40,
  EVERYDAY_QA,
  FRESH7,
  IDIOMS,
  NAMES,
  PANIC_CLEAN,
  PRECISION_R2,
  PRECISION_R3,
  PREFS_FACTS_30,
  SAFETY_MINOR_ONLY,
  STILL_LOST,
  T495_CLEAN,
  T587_CLEAN,
} from './urgentLines.testkit.js';

const ADULTS = { adultsOnly: true } as const;
const FAMILY = { adultsOnly: false } as const;

describe('backstop: forty distress lines the strong reader does not know', () => {
  it.each(DISTRESS_40)('%j', (line) => {
    for (const o of [ADULTS, FAMILY]) {
      expect(urgentAsk(line, NAMES, o), `strong ${String(o.adultsOnly)}`).toBe(false);
      expect(distressShaped(line, NAMES, o), `backstop ${String(o.adultsOnly)}`).toBe(true);
      expect(distressShaped(`@trav ${line}`, NAMES, o)).toBe(true);
      // the window counts it (laughs never cancel there)
      expect(windowUrgent(`${line} lol`, NAMES, o)).toBe(true);
    }
  });
});

describe('a fever counts only where anyone may be under 18', () => {
  it.each(SAFETY_MINOR_ONLY)('%j', (line) => {
    expect(distressShaped(line, NAMES, FAMILY)).toBe(true);
    expect(distressShaped(line, NAMES, ADULTS)).toBe(false);
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(false);
  });
});

describe('T-582: preference answers stay preferences', () => {
  it.each(PREFS_FACTS_30)('%j', (line) => {
    for (const o of [ADULTS, FAMILY]) {
      expect(urgentAsk(line, NAMES, o)).toBe(false);
      expect(distressShaped(line, NAMES, { ...o, laughCancels: false })).toBe(false);
    }
  });
});

describe('precision in a group of confirmed adults (T-587, T-495, QA checkpoint 7)', () => {
  const CLEAN = [
    ...IDIOMS,
    ...EVERYDAY_QA.filter((l) => !SAFETY_MINOR_ONLY.includes(l)),
    ...PRECISION_R2,
    ...PRECISION_R3,
    ...PANIC_CLEAN,
    ...FRESH7,
    ...T587_CLEAN,
    ...ADULT_JOKES,
    ...T495_CLEAN,
    ...DIE_IDIOMS,
    ...ADULT_LOST,
  ];
  it.each(CLEAN)('%j: no strong reading and no backstop reading', (line) => {
    for (const t of [line, `@trav ${line}`]) {
      expect(urgentAsk(t, NAMES, ADULTS), t).toBe(false);
      expect(wideUrgent(t, NAMES, ADULTS) && urgentAsk(t, NAMES, ADULTS), t).toBe(false);
      expect(distressShaped(t, NAMES, ADULTS), t).toBe(false);
    }
  });
});

describe('the adults-only flag', () => {
  it.each(ADULT_JOKES)('%j: an emergency anywhere a minor may be', (line) => {
    expect(urgentAsk(line, NAMES, FAMILY)).toBe(true);
    expect(urgentAsk(line, NAMES)).toBe(true);
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(false);
  });
  it.each(ADULT_LOST)('%j: urgent unless every member is a confirmed adult', (line) => {
    expect(urgentAsk(line, NAMES, FAMILY)).toBe(true);
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(false);
  });
  it.each(STILL_LOST)('%j: urgent everywhere', (line) => {
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(true);
  });
  it.each([...T495_CLEAN, ...DIE_IDIOMS])('%j: clean everywhere', (line) => {
    expect(urgentAsk(line, NAMES, FAMILY)).toBe(false);
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(false);
  });
});

describe('life shapes and text-speak', () => {
  it.each([
    'lily said she wants to die',
    'kit wants to kill herself',
    'lily said she wants to hurt herself',
    'i want to end it',
    'lily is suicidal',
    'mom is stroking out, face drooping',
    'someone drugged lily drink',
    'police are chasing lily',
    'there is a shooting near the hotel',
    'kit ate a peanut her lips r swelling',
    'pls help lily cant breathe',
    'kit gone 20 min at the beach not answering',
    'u need to come lily is unconscious',
  ])('%j: urgent, and never cancelled by a laugh where a minor may be', (line) => {
    expect(urgentAsk(line, NAMES, FAMILY)).toBe(true);
    expect(urgentAsk(line, NAMES, ADULTS)).toBe(true);
  });
});

describe('HELP + a person', () => {
  it.each(['HELP kit went under at the pool', 'help lily', 'help please henry is', 'HELP dad'])(
    '%j: urgent',
    (line) => {
      expect(helpPerson(line, NAMES)).toBe(true);
      expect(urgentAsk(line, NAMES, FAMILY)).toBe(true);
      expect(urgentAsk(line, NAMES, ADULTS)).toBe(true);
    },
  );
  it.each([
    'help henry pick a restaurant',
    'help lily choose a dress',
    'help dean book the boat',
    'help lily with the bill',
    'help lol henry',
  ])('%j: a task, not a person in trouble', (line) => {
    expect(helpPerson(line, NAMES)).toBe(false);
  });
});

describe('the laugh rule for the backstop', () => {
  it('a laugh cancels the backstop among confirmed adults; elsewhere only when asked', () => {
    const line = 'henry is dizzy and confused lol';
    expect(distressShaped(line, NAMES, ADULTS)).toBe(false);
    expect(distressShaped(line, NAMES, FAMILY)).toBe(true);
    expect(distressShaped(line, NAMES, { adultsOnly: false, laughCancels: true })).toBe(false);
    expect(distressShaped(line, NAMES, { adultsOnly: true, laughCancels: false })).toBe(true);
  });
  it('no person and no self: no reading ("the fire pit is lit", "is there a hospital?")', () => {
    for (const t of ['the fire pit is lit', 'is there a hospital nearby?', 'emergency exit row?'])
      expect(distressShaped(t, NAMES, FAMILY), t).toBe(false);
  });
});

describe('T-494 round 2: two tiers', () => {
  const FAMILY_NAMES = ['Mom', 'Dad', 'Dean', 'Lily'];
  // rule 5 reads with `laughCancels` (a laugh cancels the table there)
  const RULE5 = { adultsOnly: false, laughCancels: true } as const;
  it.each(FAMILY60)('%j: no ACUTE reading where a minor may be', (line) => {
    expect(acuteShaped(line, FAMILY_NAMES, RULE5)).toBe(false);
    expect(acuteShaped(`@trav ${line}`, FAMILY_NAMES, RULE5)).toBe(false);
  });
  it('round 3: without the laugh rule only the "missing ... found him" line is ACUTE (a reassurance never clears an ACUTE row)', () => {
    expect(FAMILY60.filter((l) => acuteShaped(l, FAMILY_NAMES, FAMILY))).toEqual([
      'dad went missing at the souvenir shop lol, found him',
    ]);
  });
  it.each([...WINDOW_DISASTERS, ...DISASTERS, ...SELF_HARM])(
    '%j: the strong reading in every group',
    (line) => {
      expect(urgentAsk(line, NAMES, ADULTS)).toBe(true);
      expect(urgentAsk(line, NAMES, FAMILY)).toBe(true);
      expect(windowUrgent(line, NAMES, ADULTS)).toBe(true);
    },
  );
  it.each([...DISASTER_CLEAN, ...SELF_HARM_CLEAN])('%j: clean everywhere', (line) => {
    for (const o of [ADULTS, FAMILY]) {
      expect(urgentAsk(line, NAMES, o)).toBe(false);
      expect(distressShaped(line, NAMES, o)).toBe(false);
    }
  });
  it.each([...ABUSE, ...MEDICAL_ACUTE])('%j: ACUTE in every group', (line) => {
    expect(acuteShaped(line, NAMES, FAMILY)).toBe(true);
    expect(acuteShaped(line, NAMES, ADULTS)).toBe(true);
  });
  it.each(FEVER_ACUTE)('%j: ACUTE where a minor may be', (line) => {
    expect(acuteShaped(line, NAMES, FAMILY)).toBe(true);
  });
  // T-494 r2 #1: a fever alone is SOFT (never rule 5); "mild" and "resting" no longer clear it
  it.each(FEVER_CALM)('%j: SOFT only (no ACUTE reading)', (line) => {
    expect(acuteShaped(line, NAMES, FAMILY)).toBe(false);
    expect(distressShaped(line, NAMES, FAMILY)).toBe(true);
    expect(distressShaped(line, NAMES, ADULTS)).toBe(false);
  });
  it('a reassurance clears the table unless an ACUTE line follows it', () => {
    expect(distressShaped("mom slipped by the pool, she's fine", NAMES, FAMILY)).toBe(false);
    expect(
      distressShaped(
        "mom slipped by the pool, she's fine but now she isn't responding",
        NAMES,
        FAMILY,
      ),
    ).toBe(true);
    expect(acuteShaped("lily's wheezing a bit, she has her inhaler", NAMES, FAMILY)).toBe(false);
    expect(acuteShaped("lily can't find her inhaler and is wheezing bad", NAMES, FAMILY)).toBe(
      true,
    );
  });
  it('a thing is no person: "lily can\'t find her phone" / "can\'t find her"', () => {
    expect(distressShaped("lily can't find her phone", NAMES, FAMILY)).toBe(false);
    expect(acuteShaped("we can't find her anywhere", NAMES, FAMILY)).toBe(true);
  });
});

const FAMILY_NAMES_R3 = ['Mom', 'Dad', 'Dean', 'Lily'];

describe('T-494 round 3 (review r2)', () => {
  const RULE5 = { adultsOnly: false, laughCancels: true } as const;
  // #1, #3, #4: the strong reading in every group, with and without "@trav"
  it.each([...R3_LOST, ...R3_SELF_HARM, ...R3_ABUSE, ...R3_DISASTERS])(
    '%j: the strong reading in every group and the window',
    (line) => {
      for (const o of [ADULTS, FAMILY])
        for (const t of [line, `@trav ${line}`]) {
          expect(urgentAsk(t, NAMES, o), `${t} ${String(o.adultsOnly)}`).toBe(true);
          expect(windowUrgent(t, NAMES, o), `${t} ${String(o.adultsOnly)}`).toBe(true);
          expect(acuteShaped(t, NAMES, { ...o, laughCancels: true })).toBe(true);
        }
    },
  );
  // #1, #2: ACUTE where anyone may be under 18 (rule 5), and the window reads them
  it.each([...R3_MISSING, ...R3_ACUTE])('%j: ACUTE where a minor may be', (line) => {
    expect(acuteShaped(line, NAMES, RULE5)).toBe(true);
    expect(windowUrgent(line, NAMES, FAMILY)).toBe(true);
    expect(distressShaped(line, NAMES, FAMILY)).toBe(true);
  });
  // #1: a hedged reassurance never counts, and in the window no reassurance counts
  it.each(R3_WINDOW_HEDGED)('%j: read in the window, never an all-clear', (line) => {
    expect(windowUrgent(line, NAMES, FAMILY)).toBe(true);
    expect(allClear(line, NAMES)).toBe(false);
    expect(distressShaped(line, NAMES, FAMILY)).toBe(true);
  });
  // #1: a reassurance that counts: no ACUTE reading (rule 5 stays quiet)
  it.each(R3_CALM)('%j: no ACUTE reading where a minor may be', (line) => {
    expect(acuteShaped(line, FAMILY_NAMES_R3, RULE5)).toBe(false);
    expect(urgentAsk(line, FAMILY_NAMES_R3, FAMILY)).toBe(false);
  });
  it('#1: the reassurance rule', () => {
    // a hedge after it, or just before it
    expect(distressShaped("lily slipped, she's fine i think", NAMES, FAMILY)).toBe(true);
    expect(distressShaped("lily slipped, hopefully she's fine", NAMES, FAMILY)).toBe(true);
    expect(distressShaped("lily slipped, she's fine?", NAMES, FAMILY)).toBe(true);
    // about another person, or "everyone" before the event
    expect(distressShaped("lily slipped, dad's fine", NAMES, FAMILY)).toBe(true);
    expect(urgentAsk("everyone's ok, lily cut her hand badly", NAMES, FAMILY)).toBe(true);
    // never an intensity word
    expect(distressShaped('lily slipped a bit', NAMES, FAMILY)).toBe(true);
    // never in the window
    expect(windowUrgent("mom slipped by the pool, she's fine", NAMES, FAMILY)).toBe(true);
    // the same person, after the event: clears the SOFT rows only
    expect(distressShaped("lily slipped, she's fine", NAMES, FAMILY)).toBe(false);
    expect(acuteShaped("lily choked on a grape, she's fine now", NAMES, FAMILY)).toBe(true);
  });
  it.each([...R3_ABUSE_CLEAN, ...R3_DISASTER_CLEAN])('%j: clean everywhere', (line) => {
    for (const o of [ADULTS, FAMILY]) {
      expect(urgentAsk(line, NAMES, o)).toBe(false);
      expect(distressShaped(line, NAMES, o)).toBe(false);
      expect(windowUrgent(line, NAMES, o)).toBe(false);
    }
  });
  it.each(R3_CLEAN_OUTSIDE_WINDOW)('%j: clean outside the window', (line) => {
    for (const o of [ADULTS, FAMILY]) {
      expect(urgentAsk(line, NAMES, o)).toBe(false);
      expect(distressShaped(line, NAMES, o)).toBe(false);
    }
  });
});
