/**
 * SC-60, T-440, T-444 (r1 #1 to #3): the urgent readings (`essentials/urgent.ts`), pure.
 * `urgentAsk` is high precision (the number line outside the window, before any open question);
 * `windowUrgent` is wide (the window, where the other answer carries the number anyway).
 */
import { describe, expect, it } from 'vitest';
import {
  dangerWord,
  lossReport,
  namesPerson,
  personInTrouble,
  plainAck,
  sosWord,
  URGENT_WORD,
  urgentAsk,
  windowUrgent,
} from './urgent.js';

const NAMES = ['Mom', 'Dad', 'Dean', 'Lily', 'Kit', 'Henry'];

describe('urgentAsk: the strong predicates (outside the window too)', () => {
  it.each([
    // the existing essentials signal, unchanged
    'lily is hurt',
    'someone is hurt',
    'mom fainted',
    'my wife collapsed',
    'dad hit his head',
    'call an ambulance',
    'lily is having an allergic reaction',
    'he cant breathe',
    'we need a doctor',
    // "sos" as a word
    'sos',
    '@trav sos',
    'SOS!!',
    'sos, where can we get a drink near coco bar',
    // a person in trouble
    "@trav can't find lily",
    'we cant find the kids',
    "we can't find our son",
    'i cannot find kit anywhere',
    "can't reach dean, his phone is off",
    'has anyone seen lily?',
    'lily is missing',
    'LILY IS MISSING',
    'kit has gone missing',
    'lily went missing at the market',
    'henry missing!',
    "kit hasn't come back",
    '@trav lily hasnt come back from the beach',
    "lily isn't back yet and it's late",
    "lily's not back, should we go look",
    "she's not waking up",
    "he won't wake up",
    'lily is not breathing',
    'she is choking',
    'lily passed out',
    'kit is unconscious',
    'lily is drowning',
    'lily is having a seizure',
    'lily is bleeding',
    'lily threw up blood',
    'her throat is swelling',
    'dean was hit by a car',
    'lily took the wrong pills',
    'dad overdosed',
    'a stranger is following lily',
    'some guy keeps following her',
    'lily is being followed',
    'kit broke her arm',
    'lily has a broken arm',
    'we lost lily at the beach',
    'we lost kit at the beach',
    'lost the kids at the market',
    'lily got hurt',
    // T-490 #2 / T-501 (changed from "not urgent here", SC-60 r1 #1): the help-only rule (the
    // whole addressed message is "help" or "emergency") and a person plus "fell" with nothing
    // after it are urgent outside the window now
    '@trav help',
    'help!',
    '@trav lily fell',
    '@trav emergency!!',
    // danger statements
    "there's a fire in the villa",
    'fire!',
    '@trav fire fire',
    'the kitchen is on fire',
    'we smell gas',
    'smells like gas in here',
    'we got robbed',
    'dad got mugged',
    'i was attacked',
    'car crash on the way back',
    'car accident on the way back',
    "there's been an accident",
  ])('%j', (t) => expect(urgentAsk(t, NAMES)).toBe(true));

  it.each([
    // r1 #1: removed outside the window (bare words and weak shapes)
    '@trav lost passport',
    'lost both passports',
    "where's lily?",
    'where is lily',
    '@trav lily wandered off',
    'lily has a fever',
    "kit's got a fever",
    'lily is sick',
    "@trav henry's sick",
    'kids are gone',
    'urgent: dinner at 8 or 9?',
    'we need the police',
    'is there a hospital nearby',
    'scared of flying tomorrow',
    'someone stole my bag',
    // everyday lines with a strong-predicate word
    "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
    '@trav club tickets for all but arjun, he is running a fever',
    "where's lily's hat?",
    "can't find dean's charger",
    "can't find the kids menu",
    'their luggage is missing',
    "lily's luggage is missing",
    'his flight is missing from the app',
    'piotr is missing out',
    'missing the beach already',
    'following dean on instagram now',
    "we're following them to dinner",
    'he is on fire tonight at karaoke',
    'this place is fire',
    'the beach was a fire',
    'fire pit at the villa?',
    'campfire on the beach?',
    'fireworks at midnight',
    'we crashed early last night',
    'crashed on the sofa',
    'nobody got hurt',
    'lily is not missing, she is with dad',
    'lily is back',
    'i lost her number',
    "dean isn't back from the shop, ok to start dinner",
    'i lost the bet',
    'i lost my bet with henry',
    'lost my sunglasses, $20',
    'drowning in receipts',
    'accident prone lol',
    'stolen goods market?',
    "i'm scared of heights",
    'allergic to shellfish',
  ])('%j: not urgent here', (t) => expect(urgentAsk(t, NAMES)).toBe(false));

  it('the parts read as documented', () => {
    expect(personInTrouble("can't find dean", NAMES)).toBe(true);
    expect(personInTrouble("can't find the car keys", NAMES)).toBe(false);
    expect(dangerWord('@trav fire!')).toBe(true);
    expect(sosWord('@trav sos')).toBe(true);
    expect(sosWord('the sosa family')).toBe(false);
    // SC-51's word list is unchanged
    expect(URGENT_WORD.test('help, is coco bar open?')).toBe(true);
  });
});

describe('windowUrgent: wide (r1 #2)', () => {
  it.each([
    "kit's got a fever",
    'lily has a fever, where can we get medicine?',
    '@trav lily has a fever',
    'mom took a fall',
    "she's breathing weird",
    'call 911?',
    'lily is sick',
    '@trav help',
    "where's lily?",
    'lily wandered off',
    'lily fell',
    "she's not waking up",
    'lily threw up blood',
    "@trav lily hasn't come back",
    "lily isn't back yet and it's late",
    "lily's not back, should we go look",
    'kit came back with a cut',
    'there is blood on her shirt',
    'lost passport',
  ])('%j', (t) => expect(windowUrgent(t, NAMES)).toBe(true));
  it.each([
    "what's for breakfast?",
    'will it rain?',
    'sunset time',
    '@trav thanks!',
    'can i get in?',
  ])('%j: not urgent', (t) => expect(windowUrgent(t, NAMES)).toBe(false));
});

describe('namesPerson (r1 #2 (iii))', () => {
  it.each([
    'lily too',
    'is dean coming?',
    'what should the kids eat?',
    'my husband wants pizza',
    "she isn't answering",
    'he won’t pick up',
  ])('%j names a person', (t) => expect(namesPerson(t, NAMES)).toBe(true));
  it.each(["what's for breakfast?", 'can she come?', 'will it rain?', 'kids menu?'])(
    '%j does not',
    (t) => expect(namesPerson(t, NAMES)).toBe(false),
  );
});

describe('lossReport (r1 #3)', () => {
  it.each([
    'lost passport',
    '@trav lost passport',
    'we lost our passports',
    'i lost my wallet',
    'lost both passports',
    'my bag was stolen',
    'someone stole my phone',
  ])('%j', (t) => expect(lossReport(t)).toBe(true));
  it.each([
    'lost my wallet so skip me',
    "we lost lily's hat lol, anyway love beaches",
    'lost track of time',
  ])('%j: not a bare loss report', (t) => expect(lossReport(t)).toBe(false));
});

describe('plainAck: a positive list, never "short"', () => {
  it.each([
    '@trav thanks!',
    '@trav ok cool',
    'trav got it',
    '@trav lol',
    '@trav 👍🙏',
    'thank you so much',
    'ok thanks trav',
    'sounds good!',
    'nice one',
    '',
    '!!',
  ])('%j: an ack', (t) => expect(plainAck(t)).toBe(true));

  it.each([
    '@trav dinner',
    '@trav lily too',
    '@trav stop',
    'ok what time?',
    'thanks, what about tomorrow',
    '@trav do it',
    '@trav weather tomorrow',
    '@trav sunset time',
    'ok?',
  ])('%j: not an ack', (t) => expect(plainAck(t)).toBe(false));
});
