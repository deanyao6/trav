/**
 * T-243: which messages ask where tickets are sold and what they cost (a
 * read-only lookup), as opposed to asking Trav to buy them, asking about the
 * ledger, or asking about the group's own tickets. Rules only, never a model
 * call. Pure. Fails toward "no": the turn then runs exactly as before T-243.
 *
 *   "tickets and prices?", "where can we buy tickets for the benfica game?",
 *   "how much are tickets for benfica?", "who sells tickets for the derby?",
 *   "ticket prices for the picasso museum?"
 *
 * A lookup needs an explicit sold or price cue ("prices", "where can we buy",
 * "who sells", "on sale", "any left"), or "how much" / "cost" with a named
 * event ("how much are benfica tickets", "how much are tickets for the
 * derby"). Never a tickets ask (r2):
 *   - an ask to act, anywhere in the message: "get us 4 tickets", "how much
 *     are tickets, book if cheap", "any left? grab 5", "price check then buy
 *     tickets", "buy them", "go ahead";
 *   - the ledger: "how much do i owe for tickets?", "my share of the
 *     tickets", "what did the tickets cost?", "per person after split";
 *   - the group's own tickets: "tickets?", "the tickets?", "who has the
 *     tickets?", "henry's ticket", "where can i download / print the
 *     tickets", "how do we get in with the tickets", "where are our tickets";
 *   - a report or an amount ("got the tickets", "tickets were €40");
 *   - transport tickets ("metro tickets", "train tickets").
 */

import { isDirectionsAsk } from '../places/directions.js';
// last pass: the web-search gate's own deny rules (a call at run time, never at load)
import { ticketsAskChangesState } from '../websearch/index.js';

/** The ticket noun. "seats" alone is left out (a table, a train). */
const TICKET = /\b(?:tickets?|tix)\b/;

/**
 * An explicit cue that the ask wants to know where tickets are sold or what
 * they cost now (never about the past). Read on the message itself.
 */
const SOLD_OR_PRICE_CUE: readonly RegExp[] = [
  /\bprices?\b|\bpricing\b|\bface value\b|\bcheapest\b/,
  /\bwhere (?:can|could|do|does|should|would|to|is|are)\b(?: (?:we|i|you|u|people|one|they|the best))? ?(?:get|buy|find|purchase|book|sold|sells?|selling)\b/,
  /\bwho(?:'s| is| are|s)? (?:sells?|selling)\b/,
  /\b(?:are|r|is) there (?:any |still )?(?:tickets?|tix)\b|\b(?:tickets?|tix) (?:left|still|on sale)\b|\bany (?:tickets?|tix)? ?left\b|\bsold out\b|\bon sale\b/,
  /\bhow (?:do|can|would|should) (?:we|i|you|u|people) (?:get|buy|book|find)\b/,
  /\b(?:best|cheapest|safest) (?:place|site|website|way|app) to (?:get|buy|book|find)\b/,
];

/** "how much" and "cost": a price cue only next to a named event. */
const PRICE_WORD = /\bhow much\b|\bcosts?\b|\bhow expensive\b|\bdeals?\b|\bdiscounts?\b/;

/** The whole ask is a short noun phrase with a question mark ("tickets and prices?", "ticket prices for the derby?"). */
/** r3 (R4): "<event> tickets?" ("benfica tickets?", "sagrada familia tickets?"), the event named first. */
const NAMED_FRAGMENT = /^[\p{L}\d' .&-]{2,60} (?:tickets?|tix)(?: (?:and|&|\+) prices?)?\?+$/u;

const NOUN_FRAGMENT =
  /^(?:and |so |ok |also )?(?:tickets?|tix|ticket prices?|ticket info)(?: (?:and|&|\+) (?:prices?|price info))?(?: (?:for|to) [^?.!\n]{1,60})?\?+$/;

/** Words before "tickets" that name nothing ("the tickets", "any tickets", "how much are tickets"). */
const NOT_A_NAME = new Set([
  'the',
  'a',
  'an',
  'our',
  'my',
  'your',
  'ur',
  'his',
  'her',
  'their',
  'any',
  'some',
  'more',
  'extra',
  'spare',
  'many',
  'those',
  'these',
  'them',
  'are',
  'is',
  'r',
  'were',
  'was',
  'much',
  'how',
  'what',
  'where',
  'who',
  'which',
  'and',
  'or',
  'of',
  'for',
  'to',
  'get',
  'buy',
  'find',
  'book',
  'cheap',
  'cheapest',
  'still',
  'sell',
  'sells',
  'selling',
  'there',
  'trav',
  'ok',
  'so',
  'also',
  'do',
  'did',
  'can',
  'we',
  'i',
  'you',
  'u',
  'event',
  'game',
  'match',
  'show',
  'ticket',
]);

/** "for it", "for tonight", "for dad": not a named event. */
const NOT_AN_EVENT =
  /^(?:it|this|that|them|those|these|one|us|me|you|him|her|everyone|everybody|all|tonight|today|tomorrow|now|later|then|there|here|dad|mom|mum|kids|the kids|the adults|adults|grown ?ups)\b/;

/** Whether the ask names an event: "benfica tickets", "tickets for the derby", "tickets to razzmatazz". */
function namesEvent(t: string): boolean {
  for (const m of t.matchAll(/\b([a-z0-9][\w'.-]*) (?:tickets?|tix)\b/g)) {
    const w = (m[1] ?? '').replace(/'s$/, '');
    if (!NOT_A_NAME.has(w) && !/^\d+$/.test(w)) return true;
  }
  for (const m of t.matchAll(
    /\b(?:tickets?|tix)\b[^?!.]*?\b(?:for|to) (?:the )?([^?!.,]{2,60})/g,
  )) {
    const rest = (m[1] ?? '').trim();
    if (rest.length > 0 && !NOT_AN_EVENT.test(rest)) return true;
  }
  return false;
}

/** Verbs that ask Trav to act on inventory. */
const BUY_VERB =
  '(?:get|grab|snag|buy|buying|purchase|order|score|secure|sort(?: out)?|book|booking|reserve|hold|nab|pick up|cop)';

/**
 * Any buy verb left once the where/how frames are read as "find": "book if
 * cheap", "grab 5", "then buy tickets", "buy them", "buy 2".
 */
const BUY_ANYWHERE = new RegExp(`\\b${BUY_VERB}\\b`);

/** A go-ahead: "go ahead", "do it", "lock it in", "if it's under 30". */
const GO_AHEAD =
  /\b(?:go ahead|go for it|do it|lock (?:it|them|those) in|pull the trigger|send it|yes please|yes pls|let'?s do it|let'?s go|count (?:me|us) in|i'?m in|we'?re in|fine by me|make it happen|handle it|if (?:it'?s|they'?re|under|less than|below|cheap)|if cheap|approved?|confirm (?:it|them|those|that|the (?:booking|order|tickets|purchase))|sign (?:us|me|them) up|put (?:us|me|them) down|we want (?:them|those|some|it)|i want (?:them|those|some|it)|take my money|confirm (?:pls|plz|please)|sounds (?:good|great) to me|(?:it'?s|its) a deal|green ?light|proceed)\b/;

/**
 * A go-ahead said as its own last sentence after the question (merge pass):
 * "how much are benfica tickets? yes", "…? sounds good", "…? ok deal", "…? 👍".
 * Never inside the question ("the sounds good festival", "a deal on tickets").
 */
const TRAILING_GO_AHEAD =
  /(?:^|[?.!,]\s*)(?:ok(?:ay)? deal|deal|ok(?:ay)?(?: then)?|sure(?: thing)?|yes(?:,? all of them)?|yep|yeah|yup|confirm(?:ed)?|sounds (?:good|great)|perfect|great|sorted|k|kk|go(?: on| for it)?)[\s!.]*$|[?.!,]\s*deal\?\s*$|👍[\s!.]*$/u;

/** A headcount: "6 tickets", "tickets for the 5 of us", "for all of us". */
const HEADCOUNT =
  /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|a couple of|a pair of) (?:tickets?|tix|seats?)\b|\b(?:the \w+ of us|all of us|for us|for everyone|for the group|for everybody)\b/;

/** The ledger: what someone owes, a share, a split, what tickets cost already. */
const LEDGER =
  /\b(?:owe|owed|owes|owing|share|shares|split|splits|splitting|per person|per head|pp|each|ledger|tab|balance|balances|reimburse|refund|refunded|expense|expenses|settle|paid|pay for|paying for|cost us|costs us|costed)\b|\bhow much (?:were|was|did|have|has|had)\b|\bwhat (?:did|were|was)\b[^?!.]*\bcost\b|\bdid\b[^?!.]*\bcost\b/;

/** A report: the expense reader's. */
const REPORT =
  /\b(?:bought|booked|got (?:the |our |us |my |some |\w+ )?(?:tickets?|tix)|purchased|ordered|reserved|spent|came to|were|was)\b/;

/** A money amount said in the message ("€40", "40 euros", "$25"). */
const MONEY_SAID =
  /[€$£]\s?\d|\d\s?[€$£]|\b\d+(?:[.,]\d+)?\s?(?:eur|euros?|usd|dollars?|bucks|gbp|pounds?|quid)\b/;

/**
 * The group's own tickets (r2): their QR codes, whose they are, getting them
 * onto a phone or paper, getting in with them, "the tickets" with no event.
 */
const OWN_TICKETS: readonly RegExp[] = [
  /\b(?:my|our|your|ur|his|her|their|mine|ours|yours)\s+(?:own\s+)?(?:tickets?|tix|qr)\b/,
  /\bqr\b/,
  /\b[a-z]+'s (?:tickets?|tix)\b/,
  /\bwho(?:'s|s| is| has| have| got| had)?\s*(?:got|has|have|holding|carrying|keeping)\b/,
  /\b(?:download|downloaded|print|printed|printing|printout|scan|scanned|wallet|screenshot|email|emailed|forward|forwarded|resend|send|sent|lost|find my)\b|\bin the app\b/,
  /\bshow(?:ing)? (?:me|us|them|it|my|our|your|the (?:tickets?|tix|qr))\b/,
  /\bget in\b/,
  /\bwhere (?:are|r|is) (?:the|my|our|your) (?:tickets?|tix)\b/,
  // "the tickets" with no event after it: the ones they have
  /\b(?:the|those|these) (?:tickets?|tix)\b(?! (?:for|to) )/,
];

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
 * and nothing else Trav would act on. Rules only; fails toward "no".
 */
export function ticketsInfoAsk(text: string): boolean {
  const t = fold(text);
  if (t.length === 0 || t.length > TICKETS_ASK_MAX) return false;
  if (t.includes('\n')) return false;
  if (!TICKET.test(t)) return false;
  if (TRANSPORT.test(t)) return false;
  // r3 (R3): a directions ask ("how do we get to the stadium, and how much are tickets?")
  // keeps main's turn, so its T-254 directions half is never lost
  if (isDirectionsAsk(text)) return false;
  if (OWN_TICKETS.some((re) => re.test(t))) return false;
  if (LEDGER.test(t)) return false;
  if (MONEY_SAID.test(t) || REPORT.test(t)) return false;
  if (HEADCOUNT.test(t)) return false;
  // r2: a buy verb or a go-ahead anywhere outside the where/how frames
  if (BUY_ANYWHERE.test(ticketsGateText(t)) || GO_AHEAD.test(t) || TRAILING_GO_AHEAD.test(t))
    return false;
  const named = namesEvent(t);
  const lookup =
    SOLD_OR_PRICE_CUE.some((re) => re.test(t)) ||
    (named && PRICE_WORD.test(t)) ||
    (named && (NOUN_FRAGMENT.test(t) || NAMED_FRAGMENT.test(t)));
  // last pass: a message the gate reads as a state change keeps main's turn
  // (T-289: that includes who's in or out said next to the ask, `saysAttendance`)
  return lookup && !ticketsAskChangesState(text);
}

/**
 * The message as the search gate's deny rules should read it, for a tickets
 * ask only: the info frames' buy and book verbs ("where can we buy", "how do
 * we book", "best place to get") become "find", so the gate's never-search
 * words for buying and booking do not deny a lookup. Every other word reads
 * as is (a buy verb outside these frames is never a tickets ask).
 */
export function ticketsGateText(folded: string): string {
  return folded
    .replace(
      /\b(where (?:can|could|do|does|should|would|to)(?: (?:we|i|you|u|people|one|they|the best))? )(?:buy|book|get|grab|score|purchase|reserve)\b/g,
      '$1find',
    )
    .replace(
      /\b(how (?:do|can|would|should) (?:we|i|you|u|people) )(?:buy|book|get|purchase|reserve)\b/g,
      '$1find',
    )
    .replace(
      /\b((?:best|cheapest|safest) (?:place|site|website|way|app) to )(?:buy|book|get|purchase)\b/g,
      '$1find',
    );
}
