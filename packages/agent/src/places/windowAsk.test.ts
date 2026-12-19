/**
 * SC-60 (b), T-442: which window messages keep the venue fallback (about going out, or back at
 * the held place) and which get the window line. Pure.
 */
import { describe, expect, it } from 'vitest';
import { namesHeldPlace, windowOutingAsk } from './windowAsk.js';

describe('windowOutingAsk', () => {
  it.each([
    // the QA and SC-51 shapes that refer back to the held place or are about going out
    'can i get in?',
    'can kids get in?',
    'do we pay at the door there?',
    'is it open late',
    'open late?',
    'can i go too?',
    'me too?',
    'can she come?',
    'do they let 14 year olds in?',
    'what time do we leave?',
    '@trav cool, what time?',
    'how far from the villa?',
    'how far is it from the villa?',
    "what's the damage per person",
    'tip included?',
    'log me in for tonight',
    'what about tomorrow?',
    'what about da conch shack?',
    'what should we do tomorrow?',
    "i'm bored, any ideas",
    'what about something for all of us tonight?',
    "breakfast at dean's spot?",
    'where should we eat before going?',
    'a restaurant on the way?',
    'ice cream near the lively place?',
    'dinner near where dean wanted to go?',
    'can we pay by card?',
    'worth the money?',
    'we got 3 kids, any place at 5?',
    "got 2 hours, what's near?",
    'paid parking 2 hours, beach nearby?',
  ])('%j: the venue fallback', (t) => expect(windowOutingAsk(t)).toBe(true));

  it.each([
    "what's for breakfast?",
    'will it rain?',
    'is it going to rain tomorrow?',
    'what time is sunset tonight?',
    'sunset time',
    'weather tomorrow',
    'how far is the airport?',
    'can we get pizza?',
    'how far is aziza from the villa?',
    'we covered 3 miles, ice cream?',
    'stop',
    'dinner',
    'lily too',
  ])('%j: the window line', (t) => expect(windowOutingAsk(t)).toBe(false));
});

describe('namesHeldPlace', () => {
  const HELD = ['coco bar', "Danny Buoy's, Grace Bay, bar"];
  it.each([
    'directions to coco',
    'taxi to coco',
    'ice cream after coco?',
    'is coco cafe good for breakfast?',
    'how far is danny buoys?',
    "is danny's open?",
  ])('%j names it', (t) => expect(namesHeldPlace(t, HELD)).toBe(true));
  it.each(["what's for breakfast?", 'grace bay beach for the kids?', 'the bar is closed'])(
    '%j does not',
    (t) => expect(namesHeldPlace(t, HELD)).toBe(false),
  );
});
