/**
 * T-243: which messages ask where tickets are sold and what they cost (a
 * read-only lookup), as opposed to asking Trav to buy them. Rules only, never
 * a model call. Pure.
 *
 *   "tickets and prices?", "where can we buy tickets for the benfica game?",
 *   "how much are tickets for benfica?", "who sells tickets for the derby?",
 *   "ticket prices for the picasso museum?"
 *
 * Never a tickets ask: an ask to act ("get us 4 tickets", "@trav get the 5 of
 * us Razzmatazz tickets, Henry's sick", "can you book tickets", "let's grab
 * tickets"), a headcount next to a buy verb ("where can we get 6 tickets"), a
 * report or a price to log ("got the tickets", "tickets were €40"), the
 * group's own tickets ("where are our tickets", "send me my QR"), and
 * transport tickets ("metro tickets", "train tickets"): those keep the turn
 * they had before T-243 (the bookings-off line, the booking flow, the expense
 * reader, the normal search gate).
 */

/** The ticket noun. "seats" alone is left out (a table, a train). */
const TICKET = /\b(?:tickets?|tix)\b/;

/**
 * What the ask wants to know: where they are sold, who sells them, how much
 * they are, whether there are any.
 */
const INFO_CUE: readonly RegExp[] = [
  /\bwhere (?:can|could|do|does|should|would|to|is|are)\b(?: (?:we|i|you|u|people|one|they|the|best))? ?(?:get|buy|find|grab|book|score|purchase|sell|sells|sold|selling|best)?\b/,
  /\bwho(?:'s| is| are|s)? (?:sells?|selling|has|have|sold)\b/,
  /\bhow much\b/,
  /\bprices?\b|\bpricing\b|\bcosts?\b|\bhow expensive\b|\bcheapest\b|\bface value\b/,
  /\b(?:are|r|is) there (?:any |still )?(?:tickets?|tix)\b|\b(?:tickets?|tix) (?:left|still|on sale)\b|\bsold out\b|\bon sale\b/,
  /\bhow (?:do|can|would|should) (?:we|i|you|u|people) (?:get|buy|book|find)\b/,
];

/** The whole ask is a short noun phrase with a question mark ("tickets and prices?", "tickets for the derby?"). */
const NOUN_FRAGMENT =
  /^(?:and |so |ok |also )?(?:the )?(?:tickets?|tix|ticket prices?|ticket info)(?: (?:and|&|\+) (?:prices?|costs?|price info))?(?: (?:for|to) [^?.!\n]{1,60})?\?+$/;

/** Verbs that ask Trav to act on inventory. */
const BUY_VERB = '(?:get|grab|snag|buy|purchase|order|score|secure|sort(?: out)?|book|reserve|hold|nab|pick up)';

/** An ask to act, not a lookup. Any one of these and the message is not a tickets ask. */
const ACT: readonly RegExp[] = [
  // opens with the verb: "get us tickets", "pls book tickets", "can you grab 5"
  new RegExp(
    `^(?:(?:hey|ok|okay|yo|so|pls|please|plz|just|go ahead and|can you|could you|can u|would you|will you)[\\s,]+)*${BUY_VERB}\\b`,
  ),
  // "can you get us tickets", "could trav book them", "would you grab some"
  new RegExp(
    `\\b(?:can|could|would|will) (?:you|u|trav) (?:please |pls |just )?${BUY_VERB}\\b`,
  ),
  // "get us 4", "buy me one", "book the 6 of us", "grab everyone tickets"
  new RegExp(
    `\\b${BUY_VERB} (?:us|me|them|him|her|everyone|everybody|all of us|the \\w+ of us|\\w+ of us|for us|for me|for everyone)\\b`,
  ),
  // intent: "let's get tickets", "i want to book", "we should buy them"
  new RegExp(
    `\\b(?:let'?s|lets|i want to|we want to|i wanna|we wanna|wanna|i'?d like to|we'?d like to|i'?ll|we'?ll|gonna|we should|should we|i need to|we need to) (?:just )?${BUY_VERB}\\b`,
  ),
  // a headcount: "6 tickets", "tickets for the 5 of us", "for all of us"
  /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|a couple of|a pair of) (?:tickets?|tix|seats?)\b|\b(?:the \w+ of us|all of us|for us|for everyone|for the group|for everybody)\b/,
  // "book it", "book option 2", "reserve that"
  /\b(?:book|reserve|buy|grab|get) (?:it|that|this|them|those|one|option \w+)\b/,
];

/** A report, or a price to log: the expense reader's. */
const REPORT =
  /\b(?:bought|booked|got (?:the |our |us |my |some |\w+ )?(?:tickets?|tix)|paid|purchased|ordered|reserved|spent|came to|cost us|were|was)\b/;

/** A money amount said in the message ("€40", "40 euros", "$25"). */
const MONEY_SAID =
  /[€$£]\s?\d|\d\s?[€$£]|\b\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|bucks|gbp|pounds?|quid)\b/;

/** The group's own tickets: their QR codes, where theirs are. */
const OWN_TICKETS =
  /\b(?:my|our|your|ur|his|her|their|mine|ours|yours)\s+(?:own\s+)?(?:tickets?|tix|qr)\b|\bqr\b|\bwhere (?:are|r|is) (?:the|my|our|your) (?:tickets?|tix)\b|\b(?:send|resend|forward|show) (?:me |us )?(?:the |my |our )?(?:tickets?|tix)\b/;

/** Transport and travel passes: not event tickets (the normal search gate keeps them). */
const TRANSPORT =
  /\b(?:metro|subway|underground|tube|tram|trams|train|trains|rail|bus|buses|coach|ferry|ferries|boat|plane|flight|flights|airport|airline|lift|funicular|cable car|transport|transit|travel ?card|day pass|parking|toll|taxi|uber)\b/;

/** `@trav`, the name said to Trav, case and curly quotes folded. */
function fold(text: string): string {
  return text
    .replace(/@trav\b/gi, ' ')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|hi|yo|ok|okay|so|and|also|oh)[\s,]+)?trav\b(?!')[\s,:;!.-]*/, '')
    .replace(/[\s,]+trav\s*([?!.]*)$/, '$1')
    .trim();
}

/** Longest tickets ask read (folded characters): a paste is never an ask. */
export const TICKETS_ASK_MAX = 200;

/**
 * Whether a member's message asks where tickets are sold or what they cost,
 * and nothing else Trav would act on. Rules only; fails toward "no" (the turn
 * then runs exactly as before T-243).
 */
export function ticketsInfoAsk(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > TICKETS_ASK_MAX) return false;
  if (t.includes('\n')) return false;
  if (!TICKET.test(t)) return false;
  if (TRANSPORT.test(t)) return false;
  if (OWN_TICKETS.test(t)) return false;
  if (MONEY_SAID.test(t) || REPORT.test(t)) return false;
  if (ACT.some((re) => re.test(t))) return false;
  if (NOUN_FRAGMENT.test(t)) return true;
  return INFO_CUE.some((re) => re.test(t));
}

/**
 * The message as the search gate's deny rules should read it, for a tickets
 * ask only: the info frames' buy and book verbs ("where can we buy", "how do
 * we book") become "find", so the gate's never-search words for buying and
 * booking do not deny a lookup. Every other deny rule reads the text as is.
 */
export function ticketsGateText(folded: string): string {
  return folded
    .replace(
      /\b(where (?:can|could|do|does|should|would|to)(?: (?:we|i|you|u|people|one|they))? )(?:buy|book|get|grab|score|purchase|reserve)\b/g,
      '$1find',
    )
    .replace(
      /\b(how (?:do|can|would|should) (?:we|i|you|u|people) )(?:buy|book|get|purchase|reserve)\b/g,
      '$1find',
    )
    .replace(/\b(?:buy|book|booking|purchase|reserve)\b(?= (?:tickets?|tix)\b)/g, 'find');
}
