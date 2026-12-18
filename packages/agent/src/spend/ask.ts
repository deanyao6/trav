/**
 * T-244: "what has Trav cost to run" asks. Whole-message templates only, so
 * an expense ("i spend €40 on dinner", "we spent 30 on taxis"), a ledger ask
 * ("how much did we spend on food?", "spend so far", "how much budget is
 * left") or the trip budget ("budget left?") never matches.
 *
 * `plain`: unmistakably about running Trav: the bare word "spend" (no
 * question mark, nothing else), or a form that names Trav or the model ("your
 * api budget", "model spend so far", "what do you cost to run", "how much do
 * you cost"). Taken in the group and in anyone's DM.
 *
 * `operator_only`: "spend?", "spend check", "spend report", "spend update",
 * "how much did you spend", "what have you spent this trip", "your spend",
 * "your budget". In a trip chat these usually mean the group's own spending
 * or what Trav bought for it, so they are taken only in an operator's DM and
 * keep their old turn everywhere else (r2 #2, r3 #1).
 */
export type SpendAskKind = 'plain' | 'operator_only';

const PLAIN: readonly RegExp[] = [
  // "spend", "@trav spend", "trav spend" (no question mark: see `parseSpendAsk`)
  /^spend$/,
  // "your api budget", "trav's model spend", "the api bill so far"
  /^(?:what(?:'s| is|s) )?(?:your|trav'?s|the) (?:api|model|ai|anthropic|claude) (?:spend|spending|costs?|bill|budget|usage)(?: (?:so far|today|left|used))?$/,
  /^(?:api|model) (?:spend|costs?|bill|budget|usage)(?: (?:so far|today|left|used))?$/,
  // "what do you cost to run", "how much do you cost", "how much does trav cost to run"
  /^(?:how much|what) (?:do|does) (?:you|trav) cost(?: (?:to run|us|me|a day|per day))?(?: (?:so far|today|a day|per day))?$/,
];

const OPERATOR_ONLY: readonly RegExp[] = [
  // "spend?", "spend check", "spend report?", "spend update pls": ledger asks in a trip chat
  /^spend(?: (?:check|report|update|stats|numbers))?$/,
  // "how much have you spent", "how much did you spend this trip", "what have you cost us"
  /^(?:how much|what) (?:have|did|has) (?:you|trav) (?:spent|spend|cost|used)(?: (?:us|me))?(?: (?:so far|today|this trip|on this trip|in total|total|on the model|on the api))?$/,
  // "how much are you costing us"
  /^how much (?:are|is) (?:you|trav) costing(?: (?:us|me))?(?: (?:so far|today|a day|per day))?$/,
  // "your spend", "trav's budget left", "what's your spend today"
  /^(?:what(?:'s| is|s) )?(?:your|trav'?s) (?:spend|spending|costs?|bill|budget)(?: (?:so far|today|this trip|left|used))?$/,
  // "how much budget do you have left", "how much of your budget is left"
  /^how much (?:budget )?(?:do|does) (?:you|trav) have left$/,
  /^how much (?:of )?(?:your|trav'?s) budget(?: is|'s)? (?:left|used)$/,
];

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
  // r3 #1: "spend?" asks about spending, so only the bare word is `plain`.
  if (t === 'spend' && /[?？]/.test(text)) return 'operator_only';
  if (PLAIN.some((re) => re.test(t))) return 'plain';
  if (OPERATOR_ONLY.some((re) => re.test(t))) return 'operator_only';
  return undefined;
}
