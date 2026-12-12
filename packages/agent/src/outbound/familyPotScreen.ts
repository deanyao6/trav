/**
 * T-226 r3/r4: one family pot never hears who owes whom (D-060). Every
 * rule-made line already holds to that (the Lisbon run checks each one); this
 * is the backstop for free text the live model writes ("Dad owes you €20",
 * "Dean → Dad €20", "€47 each"): the whole sentence goes, the rest of the
 * message stays, and a message that was only that becomes one line pointing
 * at the totals. Plain text only: a card's text is rendered by code and must
 * equal its fallback.
 *
 * Segments end at `.`, `!` or `?` followed by whitespace or the end of the
 * line (never inside "€46.20"), at " · " and at line breaks. A segment is
 * kept or dropped whole, so no clause is left dangling, and the result never
 * holds a number the input didn't (checked; on any doubt, the fallback line).
 */

/** A money amount: "€20", "$9.50", "20 euros", "20€". */
const AMOUNT = String.raw`(?:[€$£]\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:€|eur\b|euros?\b|usd\b|dollars?\b|gbp\b|pounds?\b))`;
const PRONOUN = String.raw`(?:you|me|him|her|them|us)\b`;
const OWE = String.raw`\b(?:owes?|owed|owing)\b`;
const PER = String.raw`(?:each|a head|per head|per person|a person|apiece)\b`;

/**
 * Debt framing, given the members' names. "owe" counts only with money or a
 * person after it ("Dad owes you", "owes €20", "owes Dean"), so "you owe it to
 * yourself to try the pastéis" and "the view owes a lot to the light" stay.
 */
function debtPatterns(names: readonly string[]): RegExp[] {
  const escaped = names
    .map((n) => n.trim())
    .filter((n) => n.length > 0)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const person = escaped.length > 0 ? `(?:${PRONOUN}|(?:${escaped.join('|')})\\b)` : PRONOUN;
  return [
    new RegExp(`${OWE}\\s+${person}`, 'iu'),
    // "owes €20", "Dad owes 20", "owes him like 20"
    new RegExp(`${OWE}\\s+(?:\\w+\\s+){0,3}?(?:[€$£]\\s?)?\\d`, 'iu'),
    // "€20 owed to Dad", "owed: Dad €12 to Dean"
    new RegExp(`${OWE}\\s+to\\s+${person}`, 'iu'),
    /\b(?:owes?|owed|owing)\s*:/iu,
    /\biou\b/iu,
    /\b(?:pay|pays|paid|paying) (?:\w+ )?back\b/iu,
    /\byour share\b/iu,
    // "Dad should send Dean €40", "Dean should pay Dad €20", "pay Dean €20 back later"
    new RegExp(
      `\\b(?:send|sends|pay|pays|give|gives|transfer|transfers|venmo|zelle|repay|repays)\\s+${person}\\s+(?:\\w+\\s+)?${AMOUNT}`,
      'iu',
    ),
    // "Dean → Dad €20", "Dean -> Dad: €20"
    new RegExp(`[\\p{L}'-]+\\s*(?:→|->)\\s*[\\p{L}'-]+\\s*:?\\s*${AMOUNT}`, 'iu'),
    // "€47 each", "that's €12 a head", "it's €48 a person". A price quote
    // ("tickets are $45 each", "from €9 per person") is not a share.
    new RegExp(
      `(?:^\\s*|[·\\n]\\s*|[.!?]\\s+|\\b(?:that'?s|that is|which is|it'?s|it is|so|so it'?s|comes? to|came to|works? out (?:to|at)|making it|split|would be|that'?d be)\\s+|=\\s*)${AMOUNT}\\s*${PER}`,
      'iu',
    ),
    // "dinner €94, €47 each": a total then a share ("kayak, $40 each" is a price)
    new RegExp(`${AMOUNT}[^.!?]*?[,;:(]\\s*${AMOUNT}\\s*${PER}`, 'iu'),
    new RegExp(
      `${AMOUNT}\\s*${PER}\\s+(?:for|between|from)\\s+(?:the\\s+)?(?:\\w+\\s+)?(?:of\\s+)?(?:you|us|both)\\b`,
      'iu',
    ),
    // "half each would be €48.25", "each is €47"
    new RegExp(
      `\\b(?:half each|half|each|apiece|per person|a head|a person)\\s+(?:would be|is|comes? to|works? out (?:to|at)|=)\\s*${AMOUNT}`,
      'iu',
    ),
    /\bhalf each\b/iu,
    /\b(?:you|we) (?:each|both) (?:pay|paid|put in|chip in)\b/iu,
  ];
}

/** Saying nobody owes anything is the point of the pot ("you don't owe anything"): kept. */
const NO_DEBT =
  /\b(?:(?:don'?t|doesn'?t|do not|does not|nobody|no one|never)\s+owes?(?:\s+(?:\w+\s+)?(?:anything|anyone|anybody|a thing))?|owes?\s+(?:\w+\s+)?(?:nothing|anything|nobody|no one))\b/giu;

export const FAMILY_POT_DEBT_FALLBACK =
  'it\'s all one family pot here, nobody keeps score. "@trav balances" has the totals';

export interface FamilyPotScreen {
  readonly text: string;
  /** Segments taken out. */
  readonly dropped: number;
}

interface Segment {
  readonly body: string;
  /** What separated it from the next one (" · ", or the sentence's trailing spaces). */
  readonly sep: string;
}

/** One line into segments; joining every `body + sep` gives the line back. */
export function segments(line: string): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  let start = 0;
  while (i < line.length) {
    if (line.startsWith(' · ', i)) {
      out.push({ body: line.slice(start, i), sep: ' · ' });
      i += 3;
      start = i;
      continue;
    }
    const ch = line[i]!;
    if (ch === '.' || ch === '!' || ch === '?') {
      let j = i + 1;
      while (j < line.length && /[.!?]/.test(line[j]!)) j += 1;
      if (j === line.length || /\s/.test(line[j]!)) {
        let k = j;
        while (k < line.length && /\s/.test(line[k]!)) k += 1;
        out.push({ body: line.slice(start, j), sep: line.slice(j, k) });
        i = k;
        start = k;
        continue;
      }
      i = j;
      continue;
    }
    i += 1;
  }
  if (start < line.length) out.push({ body: line.slice(start), sep: '' });
  return out;
}

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;

function numbersOf(s: string): Set<string> {
  return new Set(s.match(NUMBER) ?? []);
}

export function screenFamilyPotDebt(
  text: string,
  memberNames: readonly string[] = [],
): FamilyPotScreen {
  const patterns = debtPatterns(memberNames);
  // r5 #3: "nobody owes anything" clears only its own words, per segment; the
  // whole-text check only skips when no pattern matches anywhere.
  const isDebt = (s: string): boolean => {
    const rest = s.replace(NO_DEBT, ' ');
    return patterns.some((p) => p.test(rest));
  };
  if (!patterns.some((p) => p.test(text))) return { text, dropped: 0 };
  let dropped = 0;
  const lines = text.split('\n').map((line) => {
    const kept = segments(line).filter((s) => {
      if (!isDebt(s.body)) return true;
      dropped += 1;
      return false;
    });
    return kept
      .map((s, i) => (i === kept.length - 1 ? s.body : s.body + s.sep))
      .join('')
      .trim();
  });
  if (dropped === 0) return { text, dropped: 0 };
  const out = lines.filter((l) => l.length > 0).join('\n');
  // Never a number the input didn't have (no fused "€46.10").
  const had = numbersOf(text);
  const fine = [...numbersOf(out)].every((n) => had.has(n));
  return { text: out.length > 0 && fine ? out : FAMILY_POT_DEBT_FALLBACK, dropped };
}
