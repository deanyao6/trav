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
  AMOUNT_THEN_TROUBLE,
  EMERGENCIES,
  EVERYDAY_QA,
  IDIOMS,
  NAMES,
  PRECISION_R2,
  PRECISION_R3,
  REASSURED_THEN_TROUBLE,
  SC71,
  SHRUG_THEN_TROUBLE,
  TASTES,
} from './urgentLines.testkit.js';

describe('T-502 / T-490 #1: idioms never read as urgent, outside the window or in it', () => {
  it.each(IDIOMS)('%j', (line) => {
    for (const t of [line, `@trav ${line}`]) {
      expect(urgentAsk(t, NAMES), t).toBe(false);
      expect(wideUrgent(t, NAMES), t).toBe(false);
      expect(windowUrgent(t, NAMES), t).toBe(false);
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
