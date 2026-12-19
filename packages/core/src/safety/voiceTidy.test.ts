/**
 * T-560, T-575: the model's prose is brought to VOICE §1 rules 3 and 4 before the send path
 * lints it (`tidyModelVoice`); what it gives back lints clean on those rules.
 */
import { describe, expect, it } from 'vitest';
import { lintVoice, tidyModelVoice } from './index.js';

const FIXED: [string, string][] = [
  ['🙌 anytime', 'anytime'],
  ['done deal 🤝', 'done deal'],
  ['not me! paella at 9', 'not me. paella at 9'],
  ['all tidy ✨', 'all tidy'],
  ['listo!', 'listo.'],
  ['done! 🎉', 'done. 🎉'],
  ['what?! no way', 'what? no way'],
  ['wow!!! ok', 'wow. ok'],
  ['nice!\nsee you at 9!', 'nice.\nsee you at 9.'],
  ['🎉 done ✅', '🎉 done'], // one allowed emoji: the first stays
  ['beach day 🏖️ ☀️', 'beach day ☀️'],
  ['ok！ dinner at 9', 'ok. dinner at 9'],
  // round 1 review
  ['ok ! see you', 'ok. see you'],
  ['yay!your 18', 'yay. your 18'], // never joins two words
  ["you're legal!! 🥳 enjoy", "you're legal. enjoy"],
  ['your 18!🎉', 'your 18.🎉'],
  // chosen: a band's "!" reads as a name's ("thanks Dean! see you"), so it becomes "."
  ['Wham! tribute night at 10', 'Wham. tribute night at 10'],
  ['Panic! at the Disco plays at 9', 'Panic. at the Disco plays at 9'],
];

const KEPT: string[] = [
  'P!nk tickets are €80',
  '[map: Wham! Bar, Gràcia]',
  'menu at x.com/#!/menu',
];

describe('tidyModelVoice (T-560, T-575)', () => {
  it.each(FIXED)('%j → %j', (raw, want) => {
    expect(tidyModelVoice(raw)).toBe(want);
    const rules = lintVoice(tidyModelVoice(raw), 'reply').violations.map((v) => v.rule);
    expect(rules).not.toContain('exclamation');
    expect(rules).not.toContain('emoji_set');
    expect(rules).not.toContain('emoji_count');
  });

  it('leaves clean text exactly as written', () => {
    for (const t of [
      'done ✅',
      'anytime',
      'dinner at 9 · Bar del Pla',
      '  spaced  out  ',
      '👍 to book',
    ]) {
      expect(tidyModelVoice(t)).toBe(t);
    }
  });

  it('keeps a "!" inside a link', () => {
    expect(tidyModelVoice('menu at https://x.com/#!/menu!')).toBe('menu at https://x.com/#!/menu!');
  });

  it.each(KEPT)('keeps the "!" that is part of a word, marker or link: %j', (t) => {
    expect(tidyModelVoice(t)).toBe(t);
  });

  it('a reply the tidy would empty comes back as written, never 👍 (round 2 safety M1)', () => {
    expect(tidyModelVoice('🙌')).toBe('🙌');
    expect(tidyModelVoice('🫡')).toBe('🫡');
    expect(tidyModelVoice('🙌✨')).toBe('🙌✨');
    expect(tidyModelVoice('!!')).toBe('!!');
  });

  it.each([
    ['🙅', '🙅'],
    ['🙅‍♀️', '🙅‍♀️'],
    ['🙅🏽‍♂️', '🙅🏽‍♂️'],
    ['❌', '❌'],
    ['🤷', '🤷'],
    ['🤷🏻‍♀️', '🤷🏻‍♀️'],
    ['⚠️', '⚠️'],
    ['🚫🌊', '🚫'],
    ['⛔ no', '⛔ no'],
    ['🛑 stop there', '🛑 stop there'],
    ['✋ wait', '✋ wait'],
    ['✖️', '✖️'],
    ["pool's open ❌", "pool's open ❌"],
    ['north beach 🚫 rip currents', 'north beach 🚫 rip currents'],
    ['north beach 🚫 rip currents 🌊🌊', 'north beach 🚫 rip currents'],
    ['nope! 🙅', 'nope. 🙅'],
  ])('keeps a no or a warning glyph: %j → %j', (input, out) => {
    expect(tidyModelVoice(input)).toBe(out);
    expect(tidyModelVoice(input)).not.toBe('👍');
  });

  it('keeps a quoted human phrase as written', () => {
    expect(tidyModelVoice('Dean said "vamos!" so dinner at 9')).toBe(
      'Dean said "vamos!" so dinner at 9',
    );
  });

  it('keeps tapback glyphs and the emoji the screens read (drinks, 18+)', () => {
    expect(tidyModelVoice('👍 to book, 👎 to skip')).toBe('👍 to book, 👎 to skip');
    expect(tidyModelVoice('cheers 🍻')).toBe('cheers 🍻');
    expect(tidyModelVoice('Kit 🍺 🙌')).toBe('Kit 🍺');
    expect(tidyModelVoice('🔞 only')).toBe('🔞 only');
  });

  it('never changes a word', () => {
    const raw = 'Kit drank the most! 🙌 here is your wrapped: $5,000 yay!your';
    const words = (s: string): string[] => s.split(/[^\p{L}\p{N}$,]+/u).filter(Boolean);
    expect(words(tidyModelVoice(raw))).toEqual(words(raw));
  });
});
