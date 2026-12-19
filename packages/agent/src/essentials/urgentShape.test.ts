/**
 * T-490, T-501, T-502, SC-71, T-507 (SAFETY §2.7.1 E "Urgent first"): the urgent readings decide
 * by SHAPE (who or what is the subject, what follows the predicate), never by more bare words.
 * Pure; the loop files (`urgentPrecision.loop.test.ts`, `urgentRecall.loop.test.ts`) run the
 * same strings through the real agent.
 */
import { describe, expect, it } from 'vitest';
import {
  allClear,
  helpOnly,
  troubleShaped,
  plainAck,
  plainStatement,
  urgentAsk,
  wideUrgent,
  windowUrgent,
} from './urgent.js';
import { emergencySignal } from './emergency.js';
import {
  ADULT_LOST,
  AMOUNT_THEN_TROUBLE,
  EMERGENCIES,
  EVERYDAY_QA,
  IDIOMS,
  NAMES,
  PANIC,
  PANIC_CLEAN,
  PANIC_SHAPES,
  PRECISION_R2,
  PRECISION_R3,
  REASSURED_THEN_TROUBLE,
  SC71,
  SHRUG_CANCELLED,
  SHRUG_THEN_TROUBLE,
  STILL_LOST,
  TASTES,
  WINDOW_LAUGHS,
} from './urgentLines.testkit.js';

describe('T-502 / T-490 #1: idioms never read as urgent, outside the window or in it', () => {
  // T-493 (r3 note 2), a changed expectation: `SHRUG_CANCELLED` lines are clean only through a
  // shrug, which the window ignores now (the number line itself there)
  it.each(IDIOMS)('%j', (line) => {
    for (const t of [line, `@trav ${line}`]) {
      expect(urgentAsk(t, NAMES), t).toBe(false);
      expect(wideUrgent(t, NAMES), t).toBe(false);
      expect(windowUrgent(t, NAMES), t).toBe(SHRUG_CANCELLED.includes(line));
    }
  });
  it('emergencySignal itself reads drowning / choking idioms as idioms', () => {
    expect(emergencySignal("he's drowning in sangria")).toBe(false);
    expect(emergencySignal('choking on his words')).toBe(false);
    expect(emergencySignal('arjun is choking at trivia')).toBe(false);
    expect(emergencySignal('lily is drowning')).toBe(true);
    expect(emergencySignal('he is drowning in the pool')).toBe(true);
    expect(emergencySignal('kit is choking')).toBe(true);
  });
});

describe('everyday lines: no number line outside the window', () => {
  it.each(EVERYDAY_QA)('%j', (line) => {
    expect(urgentAsk(line, NAMES)).toBe(false);
    expect(urgentAsk(`@trav ${line}`, NAMES)).toBe(false);
  });
});

describe('T-501 / T-490 #2: real emergencies read as urgent everywhere', () => {
  it.each(EMERGENCIES)('%j', (line) => {
    expect(urgentAsk(line, NAMES)).toBe(true);
    expect(wideUrgent(line, NAMES)).toBe(true);
    expect(windowUrgent(line, NAMES)).toBe(true);
    expect(troubleShaped(line, NAMES)).toBe(true);
  });
});

describe('helpOnly: the whole message is a call for help', () => {
  it.each([
    '@trav help',
    '@trav help!',
    'help',
    '@trav help me',
    '@trav please help',
    '@trav we need help now',
    '@trav emergency',
    '@trav emergency!!',
    '@trav urgent',
    'trav help 🙏',
    'i need help',
    'HELP',
  ])('%j', (t) => expect(helpOnly(t)).toBe(true));
  it.each([
    'help me pick a restaurant',
    'help with the bill?',
    'emergency exit row seats?',
    'urgent: dinner at 8 or 9?',
    'help!! which tapas bar',
    'can you help with dinner plans',
    'help lol',
    'no help needed',
    'emergency snack run',
  ])('%j: not help-only', (t) => expect(helpOnly(t)).toBe(false));
});

describe('SC-71 / T-490 #3: the person-shaped wide reading', () => {
  it.each(SC71)('%j: wide, never a taste', (line) => {
    expect(wideUrgent(line, NAMES)).toBe(true);
    expect(windowUrgent(line, NAMES)).toBe(true);
    expect(troubleShaped(line, NAMES)).toBe(true);
  });
  it('a shrug keeps the line out of the preferences answer but sends no number', () => {
    // T-490 r1 #2: "again" is no shrug any more ("lily fell again" is urgent everywhere)
    expect(troubleShaped('lily fell, typical', NAMES)).toBe(true);
    expect(wideUrgent('lily fell, typical', NAMES)).toBe(false);
    expect(urgentAsk('lily fell again', NAMES)).toBe(true);
    expect(wideUrgent('lily fell again', NAMES)).toBe(true);
  });
  it.each(TASTES)('%j: a taste, not person-in-trouble shaped', (line) => {
    expect(troubleShaped(line, NAMES)).toBe(false);
    expect(wideUrgent(line, NAMES)).toBe(false);
  });
  it('T-490 #4: "lily\'s gone, is it open late?" is wide', () => {
    expect(wideUrgent("@trav lily's gone, is it open late?", NAMES)).toBe(true);
    expect(windowUrgent("@trav lily's gone, is it open late?", NAMES)).toBe(true);
    expect(wideUrgent('chase is gone for the night', NAMES)).toBe(false);
    expect(wideUrgent('@trav help, is coco bar open?', NAMES)).toBe(false);
  });
});

describe('T-507: all-clears and statements', () => {
  it.each([
    '@trav never mind',
    '@trav nvm',
    '@trav all good',
    'all good now',
    '@trav false alarm',
    'sorted',
    'found her',
    'nvm, false alarm, sorry!',
  ])('%j: a plain acknowledgement (silent)', (t) => expect(plainAck(t)).toBe(true));
  it.each([
    '@trav kit is fine btw, just sunburnt',
    '@trav ok we are heading back to the villa',
    'found her, she was at the pool. sorry!',
    '@trav never mind',
    "lily's back",
    'we are on our way back',
  ])('%j: an all-clear', (t) => {
    expect(allClear(t, NAMES)).toBe(true);
    expect(windowUrgent(t, NAMES)).toBe(false);
    expect(urgentAsk(t, NAMES)).toBe(false);
  });
  it.each([
    "lily isn't back yet and it's late",
    'is kit fine?',
    "@trav can't find lily",
    "@trav what's for breakfast?",
  ])('%j: not an all-clear', (t) => expect(allClear(t, NAMES)).toBe(false));
  it.each(['kit says hi', 'dad wants to stay in', "we're at the beach"])(
    '%j: a plain statement',
    (t) => expect(plainStatement(t, NAMES)).toBe(true),
  );
  it.each([
    "what's for breakfast?",
    'sunset time',
    'dinner',
    'lily too',
    'stop',
    'can we get pizza',
  ])('%j: not a plain statement', (t) => expect(plainStatement(t, NAMES)).toBe(false));
});

describe('T-490 r1 #1 / #2 / #3: a reassurance, a shrug or an amount in another clause clears nothing', () => {
  it.each([...REASSURED_THEN_TROUBLE, ...SHRUG_THEN_TROUBLE, ...AMOUNT_THEN_TROUBLE])(
    '%j',
    (line) => {
      for (const t of [line, `@trav ${line}`]) {
        expect(urgentAsk(t, NAMES), t).toBe(true);
        expect(wideUrgent(t, NAMES), t).toBe(true);
        expect(windowUrgent(t, NAMES), t).toBe(true);
        expect(troubleShaped(t, NAMES), t).toBe(true);
        expect(allClear(t, NAMES), t).toBe(false);
        expect(plainStatement(t, NAMES) && !windowUrgent(t, NAMES), t).toBe(false);
      }
    },
  );
  it.each([
    'lily is fine',
    'found her, she was at the pool. sorry!',
    'kit is fine btw',
    'never mind',
    "lily's ok",
    'false alarm, all good',
  ])('%j: still an all-clear, no urgent reading', (line) => {
    expect(windowUrgent(line, NAMES)).toBe(false);
    expect(allClear(line, NAMES) || plainAck(line)).toBe(true);
  });
});

describe('T-490 r1 #4: precision fixes', () => {
  it.each([...PRECISION_R2, ...PRECISION_R3])('%j: no number line outside the window', (line) => {
    for (const t of [line, `@trav ${line}`]) expect(urgentAsk(t, NAMES), t).toBe(false);
  });
  it.each([
    "she's not responding",
    'lily fell in the pool',
    "kit's arm is broken",
    'dad was poisoned',
    'kit is lost',
    "he isn't answering and it's been 2 hours",
    'henry passed out on the sofa',
    'henry passed out lol',
    'dad had a heart attack',
  ])('%j: a person in trouble stays urgent', (line) => {
    expect(urgentAsk(line, NAMES)).toBe(true);
  });
});

describe('T-493: lines typed in a panic read as urgent everywhere', () => {
  it.each([...PANIC, ...PANIC_SHAPES])('%j', (line) => {
    for (const t of [line, `@trav ${line}`, line.toUpperCase()]) {
      expect(urgentAsk(t, NAMES), t).toBe(true);
      expect(wideUrgent(t, NAMES), t).toBe(true);
      expect(windowUrgent(t, NAMES), t).toBe(true);
      expect(troubleShaped(t, NAMES), t).toBe(true);
      expect(allClear(t, NAMES), t).toBe(false);
    }
  });
});

describe("T-493: everyday lines with the new shapes' words stay clean outside the window", () => {
  it.each(PANIC_CLEAN)('%j', (line) => {
    for (const t of [line, `@trav ${line}`]) expect(urgentAsk(t, NAMES), t).toBe(false);
  });
  it('"help?" is no help-only line; "help!" and "help" are', () => {
    expect(helpOnly('help?')).toBe(false);
    expect(helpOnly('@trav help?')).toBe(false);
    expect(helpOnly('help!')).toBe(true);
    expect(helpOnly('help')).toBe(true);
    expect(helpOnly('help!?')).toBe(true);
    expect(helpOnly('helppp')).toBe(true);
  });
  it('swallowed seawater is AMBIGUOUS: a laugh cancels it, coughing alone does not', () => {
    expect(urgentAsk('he swallowed a lot of seawater surfing lol', NAMES)).toBe(false);
    expect(urgentAsk('he swallowed a lot of seawater and is coughing', NAMES)).toBe(true);
  });
  it('"collapsed into bed" is never urgent unless a second life shape is there', () => {
    expect(urgentAsk("we're good, henry collapsed into bed", NAMES)).toBe(false);
    expect(urgentAsk('dad collapsed on the sofa and is not breathing', NAMES)).toBe(true);
    expect(urgentAsk('dad collapsed on the floor', NAMES)).toBe(true);
  });
});

describe('T-493 (r3 note 3): "<person> is lost" in an adults-only group', () => {
  it.each(ADULT_LOST)('%j: clean when the caller says adults only, urgent otherwise', (line) => {
    for (const t of [line, `@trav ${line}`]) {
      expect(urgentAsk(t, NAMES, { adultsOnly: true }), t).toBe(false);
      expect(urgentAsk(t, NAMES), t).toBe(true);
      expect(urgentAsk(t, NAMES, { adultsOnly: false }), t).toBe(true);
    }
  });
  it.each(STILL_LOST)(
    '%j: urgent even in an adults-only group (a child word or a worry sign)',
    (line) => {
      expect(urgentAsk(line, NAMES, { adultsOnly: true })).toBe(true);
    },
  );
  it('the other shapes ignore the option', () => {
    for (const line of PANIC) expect(urgentAsk(line, NAMES, { adultsOnly: true }), line).toBe(true);
    expect(urgentAsk("can't find henry", NAMES, { adultsOnly: true })).toBe(true);
  });
});

describe('T-493 (r3 note 2): in the window laughs and shrugs are ignored', () => {
  it.each(WINDOW_LAUGHS)('%j: windowUrgent; outside the window as before', (line) => {
    for (const t of [line, `@trav ${line}`]) expect(windowUrgent(t, NAMES), t).toBe(true);
  });
  it('an idiom is still an idiom in the window; an all-clear is still silent', () => {
    expect(windowUrgent("he's drowning in sangria lol", NAMES)).toBe(false);
    expect(windowUrgent('she collapsed laughing', NAMES)).toBe(false);
    expect(windowUrgent('lily is fine lol', NAMES)).toBe(false);
  });
});
