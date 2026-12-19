/**
 * T-271 r2 (flaw 4): an addressed line that sounds like someone needs help
 * now ("lily got stung, where's the hospital", "someone is hurt", "call
 * 911"). It never takes the turn: in a country with an emergency entry the
 * plain number line goes out first and the turn then runs as it would have.
 *
 * Narrow on purpose (a wrong hit costs one extra line, a miss costs nothing
 * the member didn't already have): whole words, person-shaped phrasing for
 * "hurt" and "stung", nothing on a line with an amount (an expense: "paid
 * $40 at the clinic", "i paid 80 for the epipen") or a laugh ("lol", "haha",
 * "😂", "💀", "laughing"), and a signal right after a negation ("nobody got
 * hurt", "he never fainted") doesn't count.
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
  // T-502: never "drowning in sangria / work" (only water drowns), "choking on his words",
  // "choking at trivia", "choked up"
  /\bheart\s+attack\b|\bseizure\b/u,
  /\bchoking\b(?!\s+(?:on\s+(?:his|her|their|my|your|our)\s+words|up|(?:at|in|on|during)\s+(?:the\s+|a\s+)?(?:trivia|(?:pub\s+)?quiz|karaoke|cards|chess|poker|darts|fifa|padel|tennis|golf|penalties|the\s+final|the\s+match|games?|video\s+games?|bowling|beer\s*pong)\b))/u,
  // T-490 r2: a list of things one drowns in figuratively, never "rough water"
  /\bdrowning\b(?!\s+in\s+(?:[\p{L}']+\s+){0,2}?(?:work|debt|debts|paperwork|e-?mails?|receipts|homework|laundry|admin|drinks|sangria|beers?|wine|cocktails|sauce|cheese|sorrows?|compliments|messages|notifications|tabs)\b)/u,
  /\bambulance\b/u,
  /\bcall\s+(?:911|112|999)\b/u,
  // follow-up: what a family would type
  /\bfainted\b|\bpassed\s+out\b|\bcollapsed\b/u,
  /\bfell\b[^.?!]{0,40}\b(?:can't|cant|cannot|can not)\s+(?:walk|move|get\s+up|stand(?:\s+up)?)\b/u,
  /\b(?:trouble|difficulty|hard\s+time)\s+breathing\b/u,
  /\bneeds?\s+(?:a|an)\s+(?:doctor|medic|paramedic)\b/u,
  /\bhit\s+(?:his|her|my|their|your|our)\s+head\b/u,
  /\bcut\s+(?:his|her|my|their|your)\s+(?:hand|finger|thumb|foot|leg|arm|head|face|knee|toe|lip|chin|wrist)\b/u,
];

/** A negation just before a signal ("nobody got hurt", "it wasn't an ambulance"): not a signal. */
const NEGATED = /\b(?:nobody|no one|noone|not|never|wasn't|wasnt|isn't|isnt)(?:\s+\S+)?\s*$/u;

/** An amount or a laugh: an expense line or a joke, never an emergency here. */
const NOT_THIS =
  /[$€£]\s?\d|\d\s?(?:usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:lol|lmao|lmfao|haha\w*|jk|rofl)\b|😂|🤣|💀|\b(?:feelings|ego|pride|wallet|bank account|laughing|receipts|fee|fees)\b|\bon\s+(?:his|her|their|my|your|our)\s+words\b|\b(?:paid|spent)\s+(?:about\s+|like\s+|around\s+)?\d/u;

function fold(text: string): string {
  return text.replace(/[‘’ʼ]/gu, "'").toLowerCase().replace(/\s+/gu, ' ');
}

/** Whether one member line reads as someone needing help now. */
export function emergencySignal(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > 400) return false;
  if (NOT_THIS.test(t)) return false;
  for (const re of SIGNALS)
    for (const m of t.matchAll(new RegExp(re.source, 'gu')))
      if (!NEGATED.test(t.slice(0, m.index))) return true;
  return false;
}
