/**
 * T-236 (QA C7): local words the expense reader files under "other" ("tuk
 * tuk", "pasteis", "ginjinha"). Applied to every expense read, parser and
 * live model alike, at the one place both pass (`interpret/validate.ts`), and
 * only when the read said "other": a category the reader chose is never
 * overruled.
 */
import type { ExpenseCategory } from '@trav/core';

const LOCAL_WORDS: readonly (readonly [ExpenseCategory, RegExp])[] = [
  ['transport', /\b(?:tuk[- ]?tuks?|funicular|elevador|ascensor|vaporetto|water taxi)\b/iu],
  [
    'food',
    /\b(?:past[eé]is|pastel(?:es)? de nata|natas?|bifanas?|pregos?|francesinhas?|sardines|sardinhas|bacalhau|croquetas|pintxos|churros|gelato)\b/iu,
  ],
  ['drinks', /\b(?:ginjinhas?|ginjas?|vinho verde|port wine|caipirinhas?)\b/iu],
];

/** The category for an expense read as `category`, with "other" refined by the description. */
export function refineCategory(description: string, category: ExpenseCategory): ExpenseCategory {
  if (category !== 'other') return category;
  for (const [cat, re] of LOCAL_WORDS) if (re.test(description)) return cat;
  return category;
}
