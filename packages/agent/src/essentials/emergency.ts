/**
 * T-271 r2 (flaw 4): an addressed line that sounds like someone needs help
 * now ("lily got stung, where's the hospital", "someone is hurt", "call
 * 911"). It never takes the turn: in a country with an emergency entry the
 * plain number line goes out first and the turn then runs as it would have.
 *
 * Narrow on purpose (a wrong hit costs one extra line, a miss costs nothing
 * the member didn't already have): whole words, person-shaped phrasing for
 * "hurt" and "stung", nothing on a line with an amount (an expense: "paid
 * $40 at the clinic") or a laugh ("lol", "haha", "😂", "💀").
 */

const SIGNALS: readonly RegExp[] = [
  // "someone is hurt", "lily got hurt", "he's injured", "i'm hurt" (never "that bill hurt")
  /\b(?:is|are|was|were|got|gets|been|has been|have been|'s|'re|i'm|im)\s+(?:badly\s+|really\s+|seriously\s+|very\s+)?(?:hurt|injured)\b/u,
  /\bhurt\s+(?:himself|herself|myself|themselves|themself|ourselves)\b/u,
  /\b(?:an\s+)?injury\b/u,
  // "got stung", "stung by a jellyfish" (never "that price stung")
  /\b(?:got|gets|been|was|were|just|is|'s)\s+stung\b|\bstung\s+by\b/u,
  /\bbleeding\b(?!\s+(?:money|cash|us|me|them|dry))/u,
  /\b(?:can't|cant|cannot|can not|not|isn't|isnt)\s+breath(?:e|ing)\b/u,
  /\bunconscious\b|\bnot\s+responding\b|\bunresponsive\b/u,
  /\ballergic\s+reaction\b|\banaphyla\w*\b|\bepi\s*pen\b/u,
  /\bheart\s+attack\b|\bseizure\b|\bchoking\b|\bdrowning\b/u,
  /\bambulance\b/u,
  /\bcall\s+(?:911|112|999)\b/u,
];

/** An amount or a laugh: an expense line or a joke, never an emergency here. */
const NOT_THIS =
  /[$€£]\s?\d|\d\s?(?:usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:lol|lmao|lmfao|haha\w*|jk|rofl)\b|😂|🤣|💀|\b(?:feelings|ego|pride|wallet|bank account)\b/u;

function fold(text: string): string {
  return text.replace(/[‘’ʼ]/gu, "'").toLowerCase().replace(/\s+/gu, ' ');
}

/** Whether one member line reads as someone needing help now. */
export function emergencySignal(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > 400) return false;
  if (NOT_THIS.test(t)) return false;
  return SIGNALS.some((re) => re.test(t));
}
