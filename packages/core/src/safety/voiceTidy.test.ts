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
  ['listo!', 'listo'],
  ['done! 🎉', 'done 🎉'],
  ['what?! no way', 'what? no way'],
  ['wow!!! ok', 'wow. ok'],
  ['nice!\nsee you at 9!', 'nice\nsee you at 9'],
  ['🎉 done ✅', '🎉 done'], // one allowed emoji: the first stays
  ['beach day 🏖️ ☀️', 'beach day ☀️'],
  ['ok！ dinner at 9', 'ok. dinner at 9'],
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
    const raw = 'Kit drank the most! 🙌 here is your wrapped: $5,000';
    const words = (s: string): string[] => s.split(/[^\p{L}\p{N}$,]+/u).filter(Boolean);
    expect(words(tidyModelVoice(raw))).toEqual(words(raw));
  });
});
