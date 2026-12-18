/**
 * T-244: "what has Trav cost to run" asks. Whole-message templates only, so
 * an expense ("i spend €40 on dinner", "we spent 30 on taxis") or a ledger
 * ask ("how much did we spend on food?", "spend so far", "how much budget is
 * left") never matches: those keep their own readers (`ingest/`,
 * `balances/ask.ts`, the trip budget in `settings/`).
 *
 * `explicit`: unmistakably about Trav itself ("spend", "how much have you
 * spent", "your budget"). `budget_left`: the bare "budget left?", which in a
 * trip with its own budget means that budget, so the caller takes it only
 * when the trip has none.
 */
export type SpendAskKind = 'explicit' | 'budget_left';

const EXPLICIT: readonly RegExp[] = [
  // "spend", "spend?", "@trav spend", "trav spend", "spend check", "spend report"
  /^spend(?: (?:check|report|update|stats|numbers))?$/,
  // "your spend", "trav's spend today", "your api budget", "model spend so far"
  /^(?:what(?:'s| is|s) )?(?:your|trav'?s|the model|the api|model|api|ai) (?:spend|spending|costs?|bill|budget)(?: (?:so far|today|this trip|left|used))?$/,
  // "how much have you spent", "how much did you spend today", "what have you cost us"
  /^(?:how much|what) (?:have|did|has) (?:you|trav) (?:spent|spend|cost|used)(?: (?:us|me))?(?: (?:so far|today|this trip|on this trip|in total|total|on the model|on the api))?$/,
  // "how much do you cost", "how much are you costing us"
  /^how much (?:do|does|are|is) (?:you|trav) cost(?:ing)?(?: (?:us|me))?(?: (?:so far|today|a day|per day))?$/,
  // "how much budget do you have left", "how much of your budget is left"
  /^how much (?:budget )?(?:do|does) (?:you|trav) have left$/,
  /^how much (?:of )?(?:your|trav'?s) budget(?: is|'s)? (?:left|used)$/,
];

const BUDGET_LEFT = /^(?:budget left|any budget left|budget remaining)$/;

/** Lowercase, curly quotes folded, "@trav" / "trav," / "hey trav" and trailing punctuation off. */
function normalize(text: string): string {
  let t = text.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:(?:hey|hi|yo|ok|okay|so) )?@?trav\b(?!')[\s,:;.!-]*/, '');
  for (let i = 0; i < 3; i += 1) {
    t = t
      .replace(/[\s?!.,;:]+$/, '')
      .replace(/\s+(?:@?trav|please|pls|plz)$/, '')
      .trim();
  }
  t = t.replace(/^(?:please |pls |plz )/, '');
  t = t.replace(/^(?:can|could) you (?:tell me |show me |check )/, '');
  return t.replace(/\s+/g, ' ').trim();
}

/** The ask's kind, or undefined for any other message. Pure. */
export function parseSpendAsk(text: string): SpendAskKind | undefined {
  const t = normalize(text);
  if (t.length === 0 || t.length > 60) return undefined;
  if (EXPLICIT.some((re) => re.test(t))) return 'explicit';
  if (BUDGET_LEFT.test(t)) return 'budget_left';
  return undefined;
}
