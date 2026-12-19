/**
 * T-494 r1 #2 (SAFETY §2.7.1 E): in the window the options line answers only a message with a
 * venue, place or plan word, or a question that points back at the held place. Pure.
 */
import { describe, expect, it } from 'vitest';
import { windowVenueWord } from './windowAsk.js';

describe('windowVenueWord', () => {
  it.each([
    'there was an explosion',
    'we are stuck on the boat and its taking water',
    'theres a man in our room',
    'tsunami siren going off',
    'the lights went out everywhere',
    'there is water coming through the ceiling',
    'something smells weird in here',
  ])('%j: no venue word (the window line, never the options line)', (t) => {
    expect(windowVenueWord(t)).toBe(false);
    expect(windowVenueWord(`@trav ${t}`)).toBe(false);
  });
  it.each([
    'is it cash only?',
    'how do we get there?',
    'who pays for it',
    'can we all go?',
    'what time do we leave?',
    'is it open late',
    'directions please',
    'what should we do tomorrow?',
    'do they take cards there?',
  ])('%j: about the held place or going out (the options line stays)', (t) => {
    expect(windowVenueWord(t)).toBe(true);
  });
});
