/**
 * T-226 r3: one family pot never hears who owes whom (D-060). Every rule-made
 * line already holds to that (the Lisbon run checks each one); this is the
 * backstop for free text the live model writes ("Dad owes you €20"): the
 * sentence goes, the rest of the message stays, and a message that was only
 * that becomes one line pointing at the totals. Plain text only: a card's
 * text is rendered by code and must equal its fallback.
 */

/** A sentence that frames the pot as a debt. */
const DEBT =
  /\b(?:owes?|owed|owing|iou|(?:pay|pays|paid) (?:you|him|her|them|me|us|\w+) back|your share)\b/i;

/** Saying nobody owes anything is the point of the pot ("you don't owe anything"): kept. */
const NO_DEBT =
  /\b(?:(?:don'?t|doesn'?t|do not|does not|nobody|no one|never)\s+owes?|owes?\s+(?:nothing|anything|nobody|no one))\b/i;

const isDebt = (s: string): boolean => DEBT.test(s) && !NO_DEBT.test(s);

export const FAMILY_POT_DEBT_FALLBACK =
  'it\'s all one family pot here, nobody keeps score. "@trav balances" has the totals';

/** Sentences of one line, each with its trailing punctuation and spacing. */
const SENTENCE = /[^.!?]+(?:[.!?]+|$)\s*/g;

export interface FamilyPotScreen {
  readonly text: string;
  /** Sentences taken out. */
  readonly dropped: number;
}

export function screenFamilyPotDebt(text: string): FamilyPotScreen {
  if (!DEBT.test(text)) return { text, dropped: 0 };
  let dropped = 0;
  const lines = text.split('\n').map((line) => {
    const parts = line.match(SENTENCE) ?? [line];
    const kept = parts.filter((s) => {
      if (!isDebt(s)) return true;
      dropped += 1;
      return false;
    });
    return kept.join('').trim();
  });
  const out = lines.filter((l) => l.length > 0).join('\n');
  return { text: out.length > 0 ? out : FAMILY_POT_DEBT_FALLBACK, dropped };
}
