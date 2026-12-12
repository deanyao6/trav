// T-226 r4 #1: the family-pot debt backstop cuts whole segments, never fuses amounts.
import { describe, expect, it } from 'vitest';
import { FAMILY_POT_DEBT_FALLBACK, screenFamilyPotDebt } from './familyPotScreen.js';
import { familyPotPersona } from '../context/groupContext.js';
import { GROUP_CHAT_PROMPT } from '../prompts/index.js';

const NAMES = ['Dean', 'Dad'];
const screen = (t: string): string => screenFamilyPotDebt(t, NAMES).text;

describe('screenFamilyPotDebt (T-226 r4 #1)', () => {
  it('never splits inside an amount, never fuses two amounts', () => {
    // one sentence with a dangling clause: the whole sentence goes
    expect(screen('dinner was €46.20, so Dad owes you €23.10')).toBe(FAMILY_POT_DEBT_FALLBACK);
    expect(screen('lunch €12.50 · Dad owes you €6.25 · total €94.70')).toBe(
      'lunch €12.50 · total €94.70',
    );
    expect(screen('dinner was €46.20. Dad owes you €23.10. tapas tomorrow?')).toBe(
      'dinner was €46.20. tapas tomorrow?',
    );
    expect(screen('€84.50 so far\nDad owes you €42.25\n€15.10 today')).toBe(
      '€84.50 so far\n€15.10 today',
    );
  });

  it('never outputs a number the input did not have', () => {
    for (const t of [
      'dinner was €46.20, so Dad owes you €23.10',
      'lunch €12.50 · Dad owes you €6.25 · total €94.70',
      'a 3.5 km walk. Dean → Dad €20. 2.5 hours',
      'total €1,234.56! Dad owes €617.28? ok.',
    ]) {
      const out = screen(t);
      const had = new Set(t.match(/\d[\d,]*(?:\.\d+)?/g) ?? []);
      for (const n of out.match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
        expect(had.has(n), `${t} → ${out}`).toBe(true);
    }
  });

  it('keeps harmless uses of "owe"', () => {
    for (const t of [
      'you owe it to yourself to try the pastéis',
      'the view owes a lot to the light',
      "you don't owe anything. it's all on the family tab",
    ]) {
      expect(screenFamilyPotDebt(t, NAMES)).toEqual({ text: t, dropped: 0 });
    }
  });

  it('catches arrows, "each", owes plus a person or an amount', () => {
    expect(screen('nice night. Dean → Dad €20')).toBe('nice night.');
    expect(screen('dinner €94 · €47 each')).toBe('dinner €94');
    expect(screen('so Dad owes Dean, basically. fado at 9')).toBe('fado at 9');
    expect(screen('he owes €20. fado at 9')).toBe('fado at 9');
    expect(screen('Dad owes you €20')).toBe(FAMILY_POT_DEBT_FALLBACK);
    expect(screen("dinner was €94. that's €47 each. fado at 9")).toBe('dinner was €94. fado at 9');
    expect(screen('dinner €94, €47 a head')).toBe(FAMILY_POT_DEBT_FALLBACK);
    expect(screen('fado at 9. €25 each for the two of you')).toBe('fado at 9.');
  });

  it('r5 #3: "nobody owes anything" clears only its own sentence', () => {
    expect(
      screen("nobody owes anything here, it's one pot. Dad owes you €20 for the fado though."),
    ).toBe("nobody owes anything here, it's one pot.");
    expect(screen("you don't owe me anything. Dean → Dad €40 would even it out.")).toBe(
      "you don't owe me anything.",
    );
    // one sentence with both: the debt part still drops it
    expect(screen("you don't owe anything, but Dad owes you €20")).toBe(FAMILY_POT_DEBT_FALLBACK);
  });

  it('r5 #4: the reviewer leaks are cut; "owes Dad nothing" stays', () => {
    for (const t of [
      'Dad should send Dean €40',
      'Dean should pay Dad €20.',
      'Dad, you could pay Dean €20 back later.',
      "it's €48 a person",
      'half each would be €48.25',
      '€20 owed to Dad.',
      'owed: Dad €12 to Dean',
      'Dad owes 20.',
    ]) {
      expect(screen(`fado at 9. ${t}`), t).toBe('fado at 9.');
      expect(screen(t), t).toBe(FAMILY_POT_DEBT_FALLBACK);
    }
    expect(screen('dinner €94.50. €47.25 each.')).toBe('dinner €94.50.');
    const ok = "Dean owes Dad nothing, it's all one pot.";
    expect(screenFamilyPotDebt(ok, NAMES)).toEqual({ text: ok, dropped: 0 });
    // every output number was in the input
    for (const t of ['lunch €12.50 · Dad should pay Dean €6.25 · total €94.70']) {
      expect(screen(t)).toBe('lunch €12.50 · total €94.70');
    }
  });

  it('a price quote "each" is not a share', () => {
    for (const t of [
      'jet ski rental, 1 hour is $85 each, riders 16 and up',
      'tickets are €18 each',
      'tours from €12 per person',
      'kayak, $40 each. snorkel tour, $55 each',
    ]) {
      expect(screenFamilyPotDebt(t, NAMES)).toEqual({ text: t, dropped: 0 });
    }
  });

  it('the family-pot voice has no debt format and no per-head example', () => {
    const p = familyPotPersona(GROUP_CHAT_PROMPT.persona);
    expect(GROUP_CHAT_PROMPT.persona).toContain('Chase → Dean €20');
    expect(p).not.toContain('→');
    expect(p).not.toMatch(/\beach\b/);
  });
});
