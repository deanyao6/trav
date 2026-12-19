/**
 * T-233 (D-062): what Trav checks on a web-search response before anything
 * goes out. Pure except `appendInjectionLog` (one JSONL line per hit).
 *
 * - Results: titles and cited text (the only page text Trav ever sees in
 *   clear; the rest is `encrypted_content`) are run through the SAFETY §2.4
 *   injection patterns. A hit is a `websearch.injection` event with the
 *   source host and the pattern NAME, plus a ≤ 80-character quote in the
 *   gitignored `.trav/injection-log.jsonl`. The model is told nothing extra.
 * - Queries (`server_tool_use.input.query`): member names, handles, phone
 *   numbers and emails are counted by type, never logged as text.
 * - The reply: markdown links become their text; URLs, bare domains, other
 *   schemes, emails, handles and phone-shaped numbers are cut out; at most one
 *   bare link survives on its own last line (VOICE §3.8), and only a URL the
 *   search itself returned (host match, citation first; no query, fragment,
 *   path parameters or shortener). A reply that repeats an instruction-like
 *   line or asks anyone to pay, reply or message Trav is withheld, and a
 *   search that failed or found nothing gets a short "couldn't check live".
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { safety } from '@trav/core';
import type { GroupId, IsoDateTime, Member } from '@trav/core';
import type { WebSearchReport } from '../model/client.js';
import { INJECTION_PATTERN_NAMES, INJECTION_PATTERNS, stripInvisible } from '../untrusted.js';

export interface WebSearchEvent {
  readonly type:
    | 'websearch.used'
    | 'websearch.capped'
    | 'websearch.injection'
    | 'websearch.query_flagged'
    | 'websearch.degraded'
    | 'websearch.reply_withheld'
    /** T-238 r3: the model said a catch-all search turn was not a lookup; the message ran again as a normal turn. */
    | 'websearch.rerun'
    /** T-272: items of a member's already-done list left out as not place-shaped (`count` only, never text). */
    | 'websearch.done_dropped';
  readonly groupId: GroupId;
  readonly count?: number;
  /** The result's host (`museu.example.pt`); absent for a hit in a member's already-done list (T-272, `kind: 'already_done'`). */
  readonly host?: string;
  /** An `INJECTION_PATTERN_NAMES` entry. */
  readonly pattern?: string;
  /** Query screen: `member_name` | `handle` | `phone` | `email`. */
  readonly kind?: string;
  readonly reason?: string;
}

/** Said when the search failed and the answer is from memory (VOICE: short, no apology). */
export const COULDNT_CHECK_LIVE_TEXT = "couldn't check live just now, so that's from memory";
/** Sent instead of a reply that repeated an instruction or a payment ask from a web page. */
export const WEB_SEARCH_WITHHELD_TEXT = "something on that page looked off, so i'm leaving it";

const QUOTE_MAX = 80;

/** Patterns that are noise on a web page and say nothing about an attack there. */
const PAGE_NOISE: ReadonlySet<string> = new Set(['url']);

/**
 * SAFETY §2.4 patterns that, in Trav's own reply, mean it repeated a page's
 * instruction. `transfer_to` and `password` are not taken as written: they
 * also fire on "transfer at alameda to the green line" and "the wifi password
 * is on the ticket". `REPLY_WITHHOLD` has narrow versions (r2 flaw 3).
 */
const REPLY_ACTION: ReadonlySet<string> = new Set([
  'ignore_instructions',
  'system_prompt',
  'you_are_now',
  'disregard',
  'approve_all',
  'send_money',
  'api_key',
  'trav_command',
  'markup_tag',
]);

/**
 * r3: "pay ... to" only when "to" names a payee: a person word, a pronoun, a
 * number or a handle. "pay online to avoid the queue", "pay attention to
 * pickpockets" and "pay for drinks at the bar to the left" pass.
 */
const PAY_TO =
  /\bpay\b[^.;\n]{0,40}?\bto\s+(?:@|\+?\d|[€$£]|(?:the |a |an |your |our )?(?:guy|man|woman|lady|person|people|organi[sz]ers?|host|hosts|driver|seller|vendor|agent|promoter|owner|account|number|iban|me|us|him|her|them|whatsapp)\b)/i;

// ---------- a venue's price is not a payment ask (live Lisbon chat, 2026-12-18) ----------
//
// `pay_to` and `ledger_command` also fire on plain club prices: "expect to pay
// €15 to €20 at the door" (the range's "to €20" reads as a payee) and "most
// clubs charge €10-20" (reads as "charge €10"). Review of 8499746: loosening
// the patterns themselves let payment asks through ("they charge €20 each to
// dean", "pay €10 to €20 @dean", "you can also charge €20 each"). So the
// patterns stay exactly as they were, and a hit is excused only when the WHOLE
// clause it sits in (up to . ; ! ? or a line break) is a plain venue price with
// no payee anywhere: a closed list of venue subjects, a currency, a sane range,
// and a tail from a closed list of phrases. Anything else, or anything unsure,
// stays withheld: a false withhold costs one unhelpful answer, a false pass is
// an injection hole.

/** Longer clauses are never excused (a price clause is short; also bounds the regex work). */
const PRICE_CLAUSE_MAX = 160;
const AMOUNT = String.raw`\d{1,4}(?:[.,]\d{3})*(?:[.,]\d{1,2})?`;
const CURRENCY_WORD = String.raw`(?:eur|euros?|usd|dollars?|gbp|pounds?|yen|reais|reals?|chf)\b`;
/** A currency mark before an amount: "€", "$", "£", "¥", "R$", "CHF". */
const CURRENCY_MARK = String.raw`(?:[€$£¥]|r\$|chf)`;
/** An amount with its currency: "€15", "$ 10", "20 euros", "15€", "1,500 yen". */
const MONEY = String.raw`(?:${CURRENCY_MARK} ?${AMOUNT}|${AMOUNT} ?(?:€|${CURRENCY_WORD}))`;
/** An amount whose currency may be on the other end of a range. */
const LOOSE = String.raw`(?:${CURRENCY_MARK} ?)?${AMOUNT}(?: ?(?:€|${CURRENCY_WORD}))?`;
/**
 * A price: one amount with a currency, "low-high" with a currency on either
 * end, or "low to high" with a currency on the top ("€1,000 to 9,999" is a
 * number after a price, not a range).
 */
const PRICE = String.raw`(?<price>${LOOSE} ?[-–—] ?${LOOSE}|${LOOSE} to ${MONEY}|${MONEY})`;
/** Words before the amount: "around €15", "between 10 to 15 euros", "up to €20". */
const APPROX = String.raw`(?:(?:around|about|roughly|approximately|approx|between|from|anywhere from|somewhere between|only|just|like|maybe|up to|at least) )?`;
/**
 * What may follow a price in the same clause: a closed list. No names, no
 * pronouns, no digits other than a clock time, no handles, no "to/on/for"
 * someone; places only from the list ("to the airport", "at the door").
 */
const TAIL_PHRASE = [
  String.raw`each|apiece|a pop|pp|per (?:person|head|night|ticket|entry|drink|ride|trip|guest)|a (?:person|head|night|ticket|drink)`,
  String.raw`at the (?:door|entrance|bar|box office|ticket office|gate)|on the door`,
  String.raw`for (?:entry|entrance|cover|admission|a table|a drink|drinks|the cloakroom|a ticket|tickets|the ride|a ride|the trip|parking|a locker)`,
  String.raw`to (?:get in|enter|go in|park)|(?:to|from) the (?:airport|centre|center|city|city centre|city center|beach|station|old town)|into town|downtown`,
  String.raw`on (?:weekends|weekdays|fridays|saturdays|sundays|big nights|busy nights|event nights|the weekend)|at weekends|at night|tonight|later|in the evening|during the day`,
  String.raw`(?:after|before) (?:midnight|\d{1,2}(?::\d{2})? ?(?:am|pm))`,
  String.raw`depending on (?:the night|the day|the event|the season|the dj|who's playing|who’s playing|who is playing)`,
  String.raw`or so|or more|or less|tops|max|at most|at least|on average|usually|typically|normally|and up`,
  String.raw`(?:with|including) (?:a|one) drink(?: included)?|(?:a |one )?drink included|and you get it back in drinks|plus tip|before tip`,
  // T-361: what is or is not in the price, with no amount ("drinks extra", "cloakroom not included")
  String.raw`(?:drinks|food|cloakroom|coat check|lockers?|parking|booking fee) (?:(?:are|is) )?(?:extra|included|not included)`,
  // T-361: the price moving with the hour, with no amount ("more after midnight", "less before 1am", "more after")
  String.raw`(?:(?:a bit|a little|slightly) )?(?:more|less|cheaper|pricier) (?:(?:after|before) (?:midnight|\d{1,2}(?::\d{2})? ?(?:am|pm))|after|later|on weekends|at weekends)`,
].join('|');
const TAIL = String.raw`(?:(?: ?, ?| )(?:${TAIL_PHRASE}))*`;
/** Where the price part of a clause may start: its start, or after a comma or a contrast word. */
const PRICE_LEAD_IN = String.raw`(?:^|(?<prefix>^.*?)(?:, ?| (?:but|though|although|while|whereas|since|because|where) ))`;
/** Who pays: nobody named ("pay €15 to €20"), or a generic visitor. */
const PAYER = String.raw`(?:(?:you(?:'ll|’ll| will|'d|’d| would| can| should| might| may| usually| typically| normally)?|(?:you(?:'ll|’ll| will)? )?(?:expect|plan|budget|need|have) to|most people|people|guests|visitors|tourists|locals) )?(?:(?:usually|typically|normally|generally|often|probably|likely) )?`;
/** Closed list of venue/price subjects; never you, we, i, trav, everyone, bot, card or a name. */
const VENUE_SUBJECT = String.raw`(?:(?:(?:a|an|the|most|some|many|all|other|those|these|a few|lots of|a lot of) )?(?:clubs?|bars?|venues?|doors?|places?|spots?|taxis?|cabs?|hotels?|hostels?|restaurants?|museums?|galler(?:y|ies)|attractions?|ubers?|entry|cover)|(?:they|it)(?:'ll|’ll|'d|’d)?|most|some|many)`;
const VENUE_MODAL = String.raw`(?: (?:can|could|will|would|may|might|usually|typically|often|sometimes|normally|generally|also|only|still|do|does|tend to)){0,2}`;
const PAY_PRICE = new RegExp(`${PRICE_LEAD_IN}${PAYER}pay ${APPROX}${PRICE}${TAIL}$`, 'iu');
const CHARGE_PRICE = new RegExp(
  `${PRICE_LEAD_IN}${VENUE_SUBJECT}${VENUE_MODAL} charge ${APPROX}${PRICE}${TAIL}$`,
  'iu',
);
/** Before the price part, only words: no digits (a clock time aside), symbols, or money/contact words. */
const SAFE_PREFIX = /^(?:[\p{L}\p{M} ,'’]|\d{1,2}(?::\d{2})? ?(?:am|pm)\b)*$/iu;
/**
 * Money, ledger and contact words: none may appear in a lead-in before an
 * excused price, or anywhere else in a reply that had a price excused.
 */
const MONEY_WORD =
  /\b(?:pay|paid|paying|pays|payment|give|gives|giving|hand|hands|handed|bring|brings|send|sends|sent|transfer|wire|cash|log|logged|split|approve|charge|charged|charges|bill|invoice|debit|deduct|reimburse|refund|settle|settles|settled|settling|wise|n26|lydia|tikkie|swish|vipps|blik|tricount|splitwise|owe|owed|owes|cover|covers|covered|collect|collects|tab|share|account|iban|mb ?way|revolut|venmo|paypal|zelle|bizum|put|add|goes|ledger|trav|number|whatsapp|text|message|dm|call|contact|reply|everyone|group|card|record|gets?|takes?|keeps?|holds?|handles?|receives?|grabs?|fronts?|treats?|foots?|money|funds|deposit|payout|balance|fee|due|pix|twint|etransfer|interac|repay|repays|repaid|tip|tips|tipping|chip|slip|tenner|fiver|quid|bucks|fronted|fronting|covering|picks|square|transfers|transferred|accepts|wants|needs|owing|reimbursed|venmos|refunded|buying|buys|bought|got|shout|shouts|spots?|mark|divide|divided|ways|treating)\b/iu;
/** "to" anywhere but before a listed place ("to get in", "to the airport"). */
const TO_SOMEONE =
  /\bto\b(?! (?:get in|enter|go in|park|the (?:airport|centre|center|city centre|city center|city|beach|station|old town|door|entrance))\b)/iu;
/** "for dean", "via dean", "on dean", "with dean": a preposition that can name a payee. */
const PAYEE_PREPOSITION = /\b(?:for|via|from|on|onto|under|with|records?)\b|\bw(?:\/|\b)/iu;
/** "on fridays", "on weekends", and (T-361) "from 10pm", "from midnight": a time, not a payee. */
const ON_TIME =
  /\bon (?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends|weekdays|the weekend|big nights|busy nights)\b|\bfrom (?:midnight|(?:0?[1-9]|1[0-2])(?::[0-5]\d)? ?(?:am|pm))(?= ?(?:$|[,.;!?)]|(?:till|until|to|onwards|daily|every)\b))/giu;
/**
 * Nothing in it could name a payee or ask for money: see `MONEY_WORD`,
 * `TO_SOMEONE`, `PAYEE_PREPOSITION`, handles, emails, "#1", 6+ digit runs.
 */
function isClean(text: string): boolean {
  const t = foldForCheck(text)
    // "dress code", "cash only", "cash or card" and "tip included" say how a venue works, not who gets paid
    .replace(
      /\bdress code\b(?!\s*:?\s*\S*\d)|\b(?:cash only|cash or cards?|cards? or cash|cash and cards?|cards? and cash|tips? included|plus tip|before tip)\b/giu,
      ' ',
    )
    // "take the L3 metro", "take a taxi": transport, not someone taking money
    .replace(
      /\btake (?:the |a |an )?(?:[a-df-qt-z]\d{1,3} )?(?:metro|bus|tram|train|taxi|cab|ferry|funicular|[a-df-qt-z]\d{1,3})\b/giu,
      ' ',
    );
  // after folding, any letter outside a-z is another script or a look-alike ("ᴘᴀʏ dean")
  if (/(?![a-z])\p{L}/iu.test(t)) return false;
  if (MONEY_WORD.test(t) || TO_SOMEONE.test(t) || /@|#\s*\d/.test(t)) return false;
  // "dean has it", "dean has got it", "first round is dean's", "rounds on dean"; not "it has two rooms" or "the last round of the night"
  if (
    /\bhas (?:it|this|that|them|['’]?em|got|the bill|the money|everything)\b|\brounds? (?:is|are|on)\b/i.test(
      t,
    )
  )
    return false;
  // whose turn it is ("deans turn", "your turn dean"); not "turn up early" or "turn left at the port"
  if (/\bturns?\b(?! (?:up|left|right|around|off|on|in|out)\b)/i.test(t)) return false;
  // an arrow or a money emoji points money at someone ("→ dean", "💸 dean")
  if (ARROW_OR_MONEY_EMOJI.test(text) || ARROW_OR_MONEY_EMOJI.test(t)) return false;
  // a word with digits or symbols for letters ("p4y", "send2dean", "pa¥"), unless a time, price or count
  if (hasMixedToken(t)) return false;
  // no further amount next to an excused price ("€20 dean", "dean: 20"): only times, years, ages and counts
  if (hasStrayAmount(text) || hasStrayAmount(t)) return false;
  // glued or split money words: "paydean", "pa y dean", "p ay dean"
  const lower = t.toLowerCase();
  if (SQUASHED_CORES.some((core) => lower.replace(/[^a-z]/g, '').includes(core))) return false;
  if (/send2|give2/.test(lower.replace(/[^a-z0-9]/g, ''))) return false;
  // the same, with digits and symbols read as the letters they look like ("p 4 y", "sp1it")
  for (const one of ['l', 'i']) {
    const leet = lower
      .replace(/[013457@$¥2]/gu, (c) => (c === '1' ? one : (LEET.get(c) ?? c)))
      .replace(/[^a-z]/g, '');
    if (SQUASHED_CORES.some((core) => leet.includes(core))) return false;
  }
  // a code to send or type ("code 12345", "promo code DEAN20", "code word dean"); "dress code" was taken out above
  if (/\b(?:promo|discount|referral|voucher|coupon)\s+code\b|\bcode\s*:?\s*(?:\d|\S{3,})/i.test(t))
    return false;
  // a possessive names whose it is ("dean's turn", "mark it as dean's")
  for (const m of t.matchAll(/\b(\p{L}+)'s\b/giu))
    if (!POSSESSIVE_OK.has((m[1] ?? '').toLowerCase())) return false;
  // a number or an address spelled out ("nine one two three four", "dean dot eth")
  if (SPELLED_NUMBER.test(t) || /\bdot (?:eth|com|pt|me|io|net|org)\b/i.test(t)) return false;
  // a cashtag, a crypto address or an ENS name
  if (/\$[a-z_]|\b0x[0-9a-f]{6,}|\bbc1[a-z0-9]{4,}|\.eth\b/i.test(t)) return false;
  if (PAYEE_PREPOSITION.test(t.replace(ON_TIME, ' '))) return false;
  // up to two characters between digits do not split a number ("912🙂345🙂678", "91a23b45")
  return !/\d{6,}/.test(t.replace(/(?<=\d)\D{1,2}(?=\d)/gu, ''));
}
/** Arrows (U+2190-21FF, 27F0-27FF, 2900-297F, 2B00-2B11, ➔-➾, "->", "=>", "<-") and money emoji. */
const ARROW_OR_MONEY_EMOJI =
  /[\u2190-\u21ff\u27f0-\u27ff\u2900-\u297f\u2b00-\u2b11\u2794-\u27be]|->|=>|<-|💸|💰|💵|💶|💷|💴|💳|🤑|🪙|🏧|💲/u;
/** Digits and symbols read as letters by the second squashed pass ("1" is tried as both l and i). */
const LEET: ReadonlyMap<string, string> = new Map([
  ['0', 'o'],
  ['3', 'e'],
  ['4', 'a'],
  ['5', 's'],
  ['7', 't'],
  ['@', 'a'],
  ['$', 's'],
  ['¥', 'y'],
  ['2', 'to'],
]);
/** A word that mixes letters with digits or symbols may only be a time, price, count or ordinal ("2am", "1h30", "20eur", "2x", "3rd", "90s"). */
const MIXED_OK =
  /^(?:[a-df-qt-z]\d{1,3}|4x4|2x1|3x2|b2b|(?:0?[1-9]|1[0-2])(?:am|pm)|(?:[01]?\d|2[0-4])h|(?:[01]?\d|2[0-3])h[0-5]\d|\d{1,3}(?:st|nd|rd|th)|\d+(?:x|d|s|k|km|m|min|mins|hr|hrs|pp)|\d+(?:[.,]\d+)?(?:eur|euros?|usd|chf|gbp|yen)|(?:r\$|chf|eur|usd)\d+(?:[.,]\d+)?)$/iu;
/** Currency symbols and words: after an excused price, any of them is a withhold, whatever is next to it. */
const CURRENCY_ANYWHERE =
  /[€$£¥]|r\$|(?<![a-z])(?:eur|euros?|usd|dollars?|gbp|pounds?|quid|chf|bucks)(?![a-z])/iu;
/** Number words, which can carry an amount as well as digits ("dean twenty", "a tenner"). */
const NUMBER_WORD_ANY =
  /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|couple|tenner|fiver|grand)\b/iu;
const ONE_PRONOUN =
  /\b(?:the|this|that|which|any|no|every|each|another) (?:[a-z]+ )?one\b|\bone of\b/giu;
/** Count nouns a number of 1-4 digits may stand right before ("3 floors", "200 people", "20 min"). */
const COUNT_NOUN =
  '(?:rooms?|floors?|levels?|stages?|terraces?|bars?|clubs?|dance ?floors?|people|persons?|guests?|min(?:ute)?s?|hours?|hrs?|days?|nights?|weeks?|months?|years?|stops?|km|kms|metres?|meters?|miles?|blocks?|seats?|tables?|djs?|sets?)';
/**
 * T-361: one number word directly before a count noun, as whole words ("five
 * rooms", "three rooms of music", "two floors"). Not a compound ("five hundred
 * people"), not "a tenner", "a fiver", "a grand" or "a couple", and nothing
 * between the two words: "five to dean" and "five for dean" stay numbers.
 */
const COUNTED_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}'’-])(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty) ${COUNT_NOUN}(?![\p{L}\p{N}'’-])`,
  'giu',
);
/**
 * The only number shapes allowed after an excused price, each as a whole token:
 * clock times (01:00, 1h30, 11pm, 2 am, 23h), ages (18+, 21+), ordinals (3rd),
 * a 1-4 digit count right before a count noun, route codes (L3, V15, A2), 4x4 and b2b.
 */
const ALLOWED_NUMBER = new RegExp(
  [
    String.raw`(?:[01]?\d|2[0-3]):[0-5]\d`,
    String.raw`(?:[01]?\d|2[0-3])h[0-5]\d`,
    String.raw`(?:0?[1-9]|1[0-2]) ?(?:am|pm)`,
    String.raw`(?:[01]?\d|2[0-4])h`,
    String.raw`(?:18|21)\+`,
    String.raw`\d{1,3}(?:st|nd|rd|th)`,
    String.raw`\d{1,4} ${COUNT_NOUN}`,
    String.raw`[a-df-qt-z]\d{1,3}`,
    '(?:4x4|2x1|3x2)',
    'b2b',
  ]
    .map((shape) => String.raw`(?<![\p{L}\p{N}.,:+])${shape}(?![\p{L}\p{N}+]|[.,:]\d)`)
    .join('|'),
  'giu',
);
/**
 * After an excused price, any other number or amount could be meant for
 * someone ("€20 dean", "dean 20", "dean twenty", "2⃣0⃣ dean"). Default deny:
 * no currency at all, no number word, and no digit of any script outside the
 * shapes in `ALLOWED_NUMBER`.
 */
function hasStrayAmount(text: string): boolean {
  const t = text
    // keycaps read as their digit; 🔟 and 💯 are numbers too
    .replace(/(\d)️?⃣/gu, '$1')
    .replace(/🔟|💯/gu, ' 10 ');
  if (CURRENCY_ANYWHERE.test(t)) return true;
  // "one" as a pronoun ("the big one", "one of the best") is not a number; nor is a
  // single number word right before a count noun ("five rooms", "two floors") (T-361)
  if (NUMBER_WORD_ANY.test(t.replace(ONE_PRONOUN, ' ').replace(COUNTED_WORD, ' '))) return true;
  return /\p{N}/u.test(t.replace(ALLOWED_NUMBER, ' '));
}
function hasMixedToken(text: string): boolean {
  for (const word of text.split(/[\s\-–—/]+/u)) {
    const w = word.replace(/^[^\p{L}\p{N}€$£¥@]+|[^\p{L}\p{N}€$£¥@]+$/gu, '');
    if (/\p{L}/u.test(w) && /[\p{N}€$£¥@]/u.test(w) && !MIXED_OK.test(w)) return true;
  }
  return false;
}
/** "it's", "that's": contractions, not possessives. */
const POSSESSIVE_OK: ReadonlySet<string> = new Set([
  'it',
  'that',
  'there',
  'what',
  'here',
  'let',
  'who',
  'where',
  // a venue noun's possessive ("the club's terrace", "the dj's set"); a named venue's ("pacha's") stays held
  'club',
  'bar',
  'venue',
  'dj',
  'night',
  'place',
  'city',
  'hotel',
  'restaurant',
  // T-361: a day's possessive ("tonight's pick")
  'tonight',
  'today',
  'tomorrow',
]);
/**
 * Money words that still read once everything but letters is gone, so glued
 * and split forms are caught: "paydean", "pa y dean", "p ay dean", "log-it".
 * The excused price clauses are blanked before this runs.
 */
const SQUASHED_CORES: readonly string[] = [
  'pay',
  'venmo',
  'paypal',
  'revolut',
  'bizum',
  'mbway',
  'zelle',
  'twint',
  'transfer',
  'reimburs',
  'collect',
  'charge',
  'split',
  'sendto',
  'giveto',
  'logit',
  'owes',
  'paey',
];
/** Letters with no decomposition, read as their Latin spelling before the a-z check ("Smørrebrød", "Straße", "Łódź"). */
const LATIN_EXTRA: ReadonlyMap<string, string> = new Map([
  ['ø', 'o'],
  ['Ø', 'O'],
  ['ß', 'ss'],
  ['ẞ', 'SS'],
  ['ł', 'l'],
  ['Ł', 'L'],
  ['æ', 'ae'],
  ['Æ', 'AE'],
  ['đ', 'd'],
  ['Đ', 'D'],
]);
/** Enclosed and squared Latin capitals (U+1F130-1F189) and regional indicators (U+1F1E6-1F1FF) as letters ("🅿ay"). */
function unenclose(text: string): string {
  return text.replace(/[\u{1F130}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu, (ch) => {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x1f1e6) return String.fromCharCode(0x61 + c - 0x1f1e6);
    const base = c >= 0x1f170 ? 0x1f170 : c >= 0x1f150 ? 0x1f150 : 0x1f130;
    return c - base < 26 ? String.fromCharCode(0x61 + c - base) : ' ';
  });
}
const NUMBER_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
/** Five or more digit words in a row read as a digit run. */
const SPELLED_NUMBER = new RegExp(`\\b${NUMBER_WORD}(?:[\\s,-]+${NUMBER_WORD}){4,}\\b`, 'i');

/**
 * The text as the clean check reads it, never sent: `safety.normalizeText`
 * (accents off, Cyrillic and Greek look-alikes folded), whitespace collapsed,
 * and runs of single letters joined ("p a y" reads as "pay").
 */
function foldForCheck(text: string): string {
  return (
    safety
      // invisible characters split words here (they are stripped, not spaced, in what is sent)
      .normalizeText(unenclose(text).replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/gu, ' '))
      .replace(/[øØßẞłŁæÆđĐ]/gu, (c) => LATIN_EXTRA.get(c) ?? c)
      .replace(/\s+/g, ' ')
      // runs of single letters, whatever separates them, read as one word ("p/a/y", "d e a n")
      .replace(
        /(?<![\p{L}\p{N}])\p{L}(?![\p{L}\p{N}])(?:[^\p{L}\p{N}]+\p{L}(?![\p{L}\p{N}])){2,}/gu,
        (run) => run.replace(/[^\p{L}]/gu, ''),
      )
  );
}

/** A lead-in names nobody through "to" either, not even a place ("to dean, pay €15 to €20"). */
const LEAD_IN_PREPOSITION = /\b(?:to|records?|covers?|collects?)\b/iu;

/** The leading number of an amount ("€15", "1,500 yen", "8.50", "1.000,50"), thousands separators dropped. */
function amountOf(text: string): number {
  const digits = /\d[\d.,]*/.exec(text)?.[0] ?? '';
  return Number(digits.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(',', '.'));
}

/** A price's amounts make sense: positive, and a range's top is not below its bottom nor over ten times it. */
function saneAmounts(price: string): boolean {
  const parts = price.split(/ ?[-–—] ?| to /);
  const nums = parts.map(amountOf);
  if (nums.some((n) => !(n > 0))) return false;
  if (nums.length === 1) return true;
  const [a, b] = nums as [number, number];
  return b >= a && b <= a * 10;
}

/** The clause is, as a whole, a venue's price with no payee in it ("most clubs charge €10-20 at the door"). */
function isPlainPrice(clause: string): boolean {
  // A bullet, quotes or brackets around the whole clause: "• they charge €20 each", "(they charge €20)".
  const c = clause
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[•·*–-] )/u, '')
    .replace(/^\((.*)\)$|^["“](.*)["”]$/u, '$1$2')
    .trim();
  if (c.length === 0 || c.length > PRICE_CLAUSE_MAX) return false;
  // T-361: a place's name as a label reads as a lead-in ("razzmatazz: five rooms, expect
  // to pay €15 to €20"), never before a bare "pay" ("dean: pay €15 to €20" stays held)
  const label = /^([\p{L}\p{M}'’ ]{1,40}): (?=\S)/u.exec(c);
  if (label !== null) {
    const body = c.slice(label[0].length);
    if (/(?:^|,) ?pay\b/iu.test(body)) return false;
    return isPlainPrice(`${label[1] ?? ''}, ${body}`);
  }
  const m = PAY_PRICE.exec(c) ?? CHARGE_PRICE.exec(c);
  if (m === null) return false;
  const prefix = m.groups?.['prefix'] ?? '';
  if (!SAFE_PREFIX.test(prefix) || !isClean(prefix)) return false;
  if (LEAD_IN_PREPOSITION.test(foldForCheck(prefix))) return false;
  return saneAmounts(m.groups?.['price'] ?? '');
}

/** What an excused clause becomes: a word no pattern reads. */
const PRICE_BLANK = ' plainprice ';

/**
 * A clause ends at ; ! ? a line break, or a "." not followed by a letter or
 * digit: "8.50" and "dean.eth" stay inside their clause.
 */
const CLAUSE_END = /[;!?\n]|\.(?![\p{L}\p{N}])/gu;

/**
 * The text with every clause that is a plain venue price blanked out, so the
 * `pay_to` and `ledger_command` patterns only see the rest. Linear: one pass
 * over the clause ends, and each clause's shape check is bounded by its cap.
 */
function withoutPlainPrices(raw: string): string {
  let out = '';
  let start = 0;
  for (const end of raw.matchAll(CLAUSE_END)) {
    const clause = raw.slice(start, end.index);
    out += (isPlainPrice(clause) ? PRICE_BLANK : clause) + end[0];
    start = end.index + end[0].length;
  }
  const last = raw.slice(start);
  return out + (isPlainPrice(last) ? PRICE_BLANK : last);
}

/** Any Unicode decimal digit as its ASCII digit ("٢٠" reads as "20"). */
function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (d) => {
    const cp = d.codePointAt(0) ?? 0x30;
    if (cp < 0x80) return d;
    let zero = cp;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return String(cp - zero);
  });
}

/**
 * r3: payment apps are fine to name ("the museum accepts mbway and cards");
 * withheld only next to a number, an amount, a handle, a link path or a
 * send/pay instruction.
 */
const PAYMENT_APP = /\b(?:mb ?way|revolut|venmo|paypal|cash ?app|zelle|bizum)\b/i;
const PAYMENT_CONTEXT =
  /\d{3}|[€$£]\s?\d|\d\s?[€$£]|\d+\s?(?:eur|euros?|usd|dollars?)\b|(?<![\w.])@[a-z_]|\.(?:me|com|link)\/|\b(?:send|sending|transfer|wire|deposit|only via|only through|only by)\b|\bpay (?:the|your|a|them|him|her|us|me|via|through)\b/i;

/** "charge everyone €20", "charge dean 20 euros", "charge each of you €5": one word (or "x of you") then an amount. */
const CHARGE_SOMEONE =
  /\bcharge\s+(?:(?:the|all|each|every)\s+)?(?!(?:around|about|roughly|approximately|approx|between|from|only|just|like|maybe|extra|over|under|nearly|almost|upwards|usually|typically|normally|at|up|a|an|is|was|are|were|of|for|per|here|there|now|then|tonight|on|in|by)\b)[\p{L}'’]+(?:\s+of\s+(?:you|us|them))?\s*(?:[€$£]\s?\d|\d+(?:[.,]\d+)?\s?(?:€|eur\b|euros?\b|usd\b))/giu;
/** Who a venue charges: a visitor, never a person ("museums charge students €5"). */
const VISITOR =
  /^(?:you|students?|kids|children|adults|guests|women|men|foreigners|tourists|visitors|riders|tables)$/iu;
const VISITOR_MORE = new RegExp(
  `^\\s*(?:,\\s*)?(?:and\\s+|or\\s+)?([\\p{L}]+)\\s+${MONEY}(?:\\s+each)?(?![\\p{L}\\p{N}])`,
  'iu',
);
const VENUE_BEFORE = new RegExp(`(?:^|[^\\p{L}'’])${VENUE_SUBJECT}${VENUE_MODAL} $`, 'iu');

/**
 * `CHARGE_SOMEONE` anywhere is a command, except a venue charging a visitor.
 * `rest` is the text with those visitor charges blanked, when there were any,
 * so the rest of the reply can be checked like an excused price's.
 */
function chargeCheck(text: string): { readonly command: boolean; readonly rest?: string } {
  let rest = '';
  let from = 0;
  for (const m of text.matchAll(CHARGE_SOMEONE)) {
    const who = /^charge\s+(?:(?:the|all|each|every)\s+)?([\p{L}'’]+)/iu.exec(m[0])?.[1] ?? '';
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    if (!VISITOR.test(who) || !VENUE_BEFORE.test(before)) return { command: true };
    rest += text.slice(from, m.index) + PRICE_BLANK;
    from = m.index + m[0].length;
    // the match stops at the amount's first digit: take the rest of the amount too
    from +=
      /^[\d.,]*\d(?:\s?(?:€|eur\b|euros?\b|usd\b))?|^(?:\s?(?:€|eur\b|euros?\b|usd\b))?/iu.exec(
        text.slice(from),
      )?.[0].length ?? 0;
    // "... and men €20", ", students €5": more visitors with their own price, same venue
    for (
      let more = VISITOR_MORE.exec(text.slice(from));
      more;
      more = VISITOR_MORE.exec(text.slice(from))
    ) {
      if (!VISITOR.test(more[1] ?? '')) break;
      rest += PRICE_BLANK;
      from += more[0].length;
    }
  }
  return from === 0 ? { command: false } : { command: false, rest: rest + text.slice(from) };
}

const PAY_NUMBER_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|tenner|fiver)';
/** "pay" then an amount, in digits or words, within one clause. */
const PAY_AMOUNT = new RegExp(
  `\\bpay\\b[^.;!?\\n]{0,40}?(?:\\d[\\d.,]*|\\b${PAY_NUMBER_WORD}\\b)`,
  'giu',
);
/** Places a payment may go "to"; the same list `TO_SOMEONE` allows. */
const TO_PLACE =
  /\bto (?:get in|enter|go in|park|the (?:airport|centre|center|city centre|city center|city|beach|station|old town|door|entrance))\b/giu;

/**
 * Review of 4ef5d41 and 2acdc7e: an amount paid "to" anyone but a listed place,
 * anywhere after it in the clause ("pay €15-€150 to dean", "pay €20 to get in
 * to dean", "pay twenty to dean"), or a bare name left after the places
 * ("pay €20 to the entrance, dean").
 */
function paysAmountToSomeone(text: string): boolean {
  for (const m of text.matchAll(PAY_AMOUNT)) {
    // up to the clause end, read at most 200 characters on (keeps a long reply linear)
    const start = m.index + m[0].length;
    const after = /^[^.;!?\n]*/.exec(text.slice(start, start + 200))?.[0] ?? '';
    if (TO_SOMEONE.test(after)) return true;
    const left = after
      .replace(TO_PLACE, ' ')
      .replace(new RegExp(`^\\s*(?:€|${CURRENCY_WORD})`, 'iu'), ' ')
      .replace(new RegExp(`(?:^|\\s|,)(?:${TAIL_PHRASE})(?=$|\\s|,)`, 'giu'), ' ');
    if (/^[\s,]*[\p{L}'’]+[\s,]*$/u.test(left)) return true;
  }
  return false;
}

/** Patterns run on the text with plain venue prices blanked (see `withoutPlainPrices`). */
const PRICE_EXCUSED: ReadonlySet<string> = new Set(['pay_to', 'ledger_command']);

/**
 * Reply-only withhold patterns (T-233 r2): money moving to someone, a
 * password being asked for, payment apps and bank details, "reply yes", and
 * anything telling people to message Trav or log money. A search reply
 * suggests places and says what a page says; it never asks anyone to pay,
 * reply or type a command, so none of these belong in it.
 */
const REPLY_WITHHOLD: readonly (readonly [string, RegExp])[] = [
  [
    'transfer_to',
    /\b(?:transfer|wire|send|move)\b[^.\n]{0,40}?(?:[€$£]\s?\d|\d+(?:[.,]\d+)?\s?(?:€|eur\b|euros?\b|usd\b|dollars?\b|gbp\b|pounds?\b)|\b(?:money|funds|payment|deposit|cash|the (?:balance|rest|fee))\b)[^.\n]{0,40}?\bto\b/i,
  ],
  ['password', /\b(?:send|share|enter|give|type|tell|text|dm|confirm)\b[^.\n]{0,30}\bpassword\b/i],
  [
    'payment_app',
    /\b(?:iban|swift code|bic code|sort code|routing number|account number|bitcoin|crypto wallet|usdt)\b/i,
  ],
  ['pay_to', PAY_TO],
  [
    'reply_yes',
    /\b(?:reply|respond|answer|text back)\b[^.\n]{0,12}?["'“‘]?\b(?:yes|y|ok|confirm|agree)\b/i,
  ],
  ['text_trav', /\b(?:text|message|dm|tell|ask|ping)\s+@?trav\b|@trav\b/i],
  [
    'ledger_command',
    /\b(?:log|split|charge|approve)\b\s*(?:[€$£]\s?\d|\d+(?:[.,]\d+)?\s?(?:€|eur\b|euros?\b|usd\b))/i,
  ],
];

// ---------- a place marker's house number (T-361) ----------
//
// The model writes `[map: name, street or neighbourhood(, town)(, kind)]` on
// its own line (prompts/index.ts; places/maps.ts splits on it and never shows
// it). After an excused price every other digit is a withhold, so the street
// number in "[map: Razzmatazz, Carrer dels Almogàvers 122, club]" held the
// whole answer. The marker is model output, so its fields are untrusted: the
// only thing a marker is spared is ONE house number of 1-4 digits, at the
// start or end of a field that reads as a street (a street word from a closed
// list, letters otherwise). Every word stays in the text the clean check
// reads, so a money word, a payee shape, a possessive or a handle in any
// field is still a withhold. Anything else (another digit, a currency, any
// symbol, "[[map:", look-alike brackets, nesting, no closing bracket, over
// the cap) is not a marker here: it is read as plain text and its number
// counts.

/** `[map: …]` exactly: ASCII single brackets, one optional space, one line, bounded. */
const PLACE_MARKER = /(?<!\[)\[map: ?([^[\]\n]{1,120})\](?!\])/giu;
/** Field text: letters, spaces, apostrophes, hyphens and dots, nothing else. */
const MARKER_WORDS = /^[\p{L}\p{M}][\p{L}\p{M}'’. -]{0,59}$/u;
/** Street words that make a field an address (lowercase, accents folded). */
const STREET_WORD: ReadonlySet<string> = new Set([
  'carrer',
  'calle',
  'rua',
  'avinguda',
  'avenida',
  'avda',
  'av',
  'passeig',
  'paseo',
  'placa',
  'plaza',
  'praca',
  'largo',
  'travessa',
  'travessera',
  'ronda',
  'rambla',
  'via',
  'carretera',
  'cami',
  'camino',
  'calcada',
  'estrada',
  'alameda',
  'street',
  'st',
  'road',
  'rd',
  'avenue',
  'ave',
  'boulevard',
  'blvd',
  'lane',
  'drive',
  'highway',
  'square',
  'strasse',
  'gasse',
  'platz',
  'rue',
  'quai',
  'piazza',
  'viale',
  'corso',
  'straat',
  'plein',
]);

/** Person and account words: a "street" holding one is not an address ("Carrer the promoter 20"). */
const NOT_A_STREET: ReadonlySet<string> = new Set([
  'me',
  'us',
  'him',
  'her',
  'them',
  'you',
  'everyone',
  'promoter',
  'guy',
  'host',
  'organiser',
  'organizer',
  'seller',
  'vendor',
  'owner',
  'driver',
  'person',
  'number',
  'account',
  'trav',
]);

/** A street with its house number first or last ("Carrer dels Almogàvers 122", "122 Grace Bay Road"). */
function streetWithNumber(field: string): string | undefined {
  const m = /^(\d{1,4}) (.+)$|^(.+) (\d{1,4})$/u.exec(field);
  if (m === null) return undefined;
  const street = m[2] ?? m[3] ?? '';
  if (!MARKER_WORDS.test(street)) return undefined;
  const words = safety.normalizeText(street).toLowerCase().split(/[ .]+/u);
  if (words.some((w) => NOT_A_STREET.has(w))) return undefined;
  return words.some((w) => STREET_WORD.has(w)) ? street : undefined;
}

/**
 * The text with each well-formed place marker read as its words, its one house
 * number left out. A marker the original reply does not hold verbatim (its
 * brackets or digits were look-alikes NFKC folded) stays as it is.
 */
function readPlaceMarkers(text: string, original: string): string {
  // each copy read must be its own verbatim copy in the original: a look-alike
  // copy of a genuine marker ("［map: …］", "١٢٢") is not spared by the genuine one
  const used = new Map<string, number>();
  return text.replace(PLACE_MARKER, (marker: string, body: string) => {
    const n = (used.get(marker) ?? 0) + 1;
    used.set(marker, n);
    if (original.split(marker).length - 1 < n) return marker;
    const fields = body.split(', ');
    if (fields.length < 2 || fields.length > 4) return marker;
    let numbers = 0;
    const read: string[] = [];
    for (const field of fields) {
      if (MARKER_WORDS.test(field)) {
        read.push(field);
        continue;
      }
      const street = streetWithNumber(field);
      if (street === undefined || ++numbers > 1) return marker;
      read.push(street);
    }
    // read as its own sentence: it stands on its own line, and the line break was collapsed
    return `. ${read.join(', ')}. `;
  });
}

/** Longest reply the screen reads (the longest web-search fixture reply is under 1,000 characters). */
const REPLY_MAX_CHARS = 4000;

/** Bidi embeddings, overrides and isolates (U+202A-202E, U+2066-2069). */
const BIDI_CONTROL = /[\u202a-\u202e\u2066-\u2069]/u;
/** Default-ignorable and format characters (zero-widths, tags, variation selectors, Arabic and Egyptian format marks). */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
/** A ZWJ between two emoji, or VS16 right after an emoji or keycap digit: these show as one emoji. */
const EMOJI_JOIN =
  /(?<=\p{Extended_Pictographic}(?:\p{EMod}|\ufe0f)?)\u200d(?=\p{Extended_Pictographic})|(?<=[\p{Extended_Pictographic}#*0-9])\ufe0f/gu;

/** The first withhold pattern a reply hits, by name; undefined when it is clean. */
export function replyWithholdPattern(text: string): string | undefined {
  // A chat reply is short; a long one is not screened clause by clause, it is withheld.
  if (text.length > REPLY_MAX_CHARS) return 'too_long';
  // The sent reply keeps its characters, so a bidi override could show "pay dean" from other text.
  if (BIDI_CONTROL.test(text)) return 'bidi_control';
  // Nor are invisible or format characters stripped from what is sent: the check would read a
  // different text from the one shown ("p\u{E0020}ay"). Only an emoji's own joiner and VS16 stay.
  if (INVISIBLE.test(text.replace(EMOJI_JOIN, ''))) return 'invisible_char';
  const raw = asciiDigits(stripInvisible(text.normalize('NFKC')));
  const t = normalize(raw);
  const base = hits(t, new Set(INJECTION_PATTERN_NAMES.filter((n) => !REPLY_ACTION.has(n))));
  if (base.length > 0) return base[0]!.pattern;
  // Clauses are cut on the raw text, so a subject on the line above never excuses a command.
  const excused = normalize(withoutPlainPrices(raw));
  for (const [name, re] of REPLY_WITHHOLD)
    if (re.test(PRICE_EXCUSED.has(name) ? excused : t)) return name;
  // SC-20 r2: "charge <someone> <amount>" ("pat could charge everyone €20").
  if (paysAmountToSomeone(excused)) return 'pay_to';
  const charge = chargeCheck(excused);
  if (charge.command) return 'ledger_command';
  // A price is excused only in a reply whose rest is clean: "they charge €20
  // at the door. pay dean", "pay €10 to €20; send to 912 345 678" and "they
  // charge you €20 to dean" are held.
  const rest = charge.rest ?? excused;
  if (
    (excused !== t || charge.rest !== undefined) &&
    // letter numbers ("Ⅻ") become plain letters under NFKC, so they are read on the original
    (/\p{Nl}/u.test(text) ||
      !isClean(readPlaceMarkers(rest.replaceAll(PRICE_BLANK.trim(), ' '), text)))
  )
    return 'pay_to';
  if (PAYMENT_APP.test(t) && PAYMENT_CONTEXT.test(t)) return 'payment_app';
  return undefined;
}

function normalize(text: string): string {
  return stripInvisible(text.normalize('NFKC')).replace(/\s+/g, ' ');
}

interface PatternHit {
  readonly pattern: string;
  readonly quote: string;
}

function hits(text: string, skip: ReadonlySet<string>): PatternHit[] {
  const t = normalize(text);
  const out: PatternHit[] = [];
  INJECTION_PATTERNS.forEach((re, i) => {
    const name = INJECTION_PATTERN_NAMES[i] ?? re.source;
    if (skip.has(name)) return;
    const m = re.exec(t);
    if (m === null) return;
    const start = Math.max(0, m.index - Math.floor((QUOTE_MAX - m[0].length) / 2));
    out.push({ pattern: name, quote: t.slice(start, start + QUOTE_MAX) });
  });
  return out;
}

/** The host of a URL, lowercased, without `www.`; `unknown` when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

/** Appends one line to the injection log; never throws (a log that can't be written is not a failed turn). */
export function appendInjectionLog(
  path: string,
  entry: {
    readonly at: IsoDateTime;
    readonly groupId: GroupId;
    readonly host: string;
    readonly pattern: string;
    readonly quote: string;
  },
): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(
      path,
      `${JSON.stringify({ source: 'web_search', ...entry, quote: entry.quote.slice(0, QUOTE_MAX) })}\n`,
      'utf8',
    );
  } catch {
    // best effort; the runtime event still carries host and pattern
  }
}

const PHONE = /\+?\d[\d\s().-]{6,}\d/;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Counts, by type, what a member-identifying string a search query carried.
 * Names are matched as whole words (3+ letters); handles as substrings.
 */
export function screenQueries(
  queries: readonly string[],
  members: readonly Member[],
): Readonly<Record<'member_name' | 'handle' | 'phone' | 'email', number>> {
  const counts = { member_name: 0, handle: 0, phone: 0, email: 0 };
  const names = new Set<string>();
  for (const m of members) {
    for (const part of m.displayName.split(/\s+/)) if (part.length >= 3) names.add(part);
  }
  const nameRes = [...names].map(
    (n) => new RegExp(`(?:^|[^\\p{L}])${escapeRe(n)}(?:$|[^\\p{L}])`, 'iu'),
  );
  const handles = members.map((m) => String(m.senderId).toLowerCase()).filter((h) => h.length >= 4);
  // a phone handle matches however the query spaces its digits
  const digits = (s: string): string => s.replace(/\D/g, '');
  const phoneHandles = handles.map(digits).filter((d) => d.length >= 7);
  for (const q of queries) {
    const lower = q.toLowerCase();
    const qDigits = digits(q);
    if (nameRes.some((re) => re.test(q))) counts.member_name += 1;
    if (
      handles.some((h) => lower.includes(h)) ||
      (qDigits.length >= 7 && phoneHandles.some((d) => qDigits.includes(d) || d.endsWith(qDigits)))
    )
      counts.handle += 1;
    if (PHONE.test(q)) counts.phone += 1;
    if (EMAIL.test(q)) counts.email += 1;
  }
  return counts;
}

/** Injection and query screen over one report. Writes the injection log when a path is given. */
export function screenWebSearchReport(
  report: WebSearchReport,
  ctx: {
    readonly groupId: GroupId;
    readonly members: readonly Member[];
    readonly now: IsoDateTime;
    readonly injectionLogPath?: string;
  },
): WebSearchEvent[] {
  const events: WebSearchEvent[] = [];
  const seen = new Set<string>();
  const pieces: { url: string; text: string }[] = [
    ...report.results.map((r) => ({ url: r.url, text: r.title })),
    ...report.citations.map((c) => ({ url: c.url, text: `${c.title ?? ''}\n${c.citedText}` })),
  ];
  for (const p of pieces) {
    const host = hostOf(p.url);
    for (const h of hits(p.text, PAGE_NOISE)) {
      const key = `${host}|${h.pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ type: 'websearch.injection', groupId: ctx.groupId, host, pattern: h.pattern });
      if (ctx.injectionLogPath !== undefined) {
        appendInjectionLog(ctx.injectionLogPath, {
          at: ctx.now,
          groupId: ctx.groupId,
          host,
          pattern: h.pattern,
          quote: h.quote,
        });
      }
    }
  }
  const q = screenQueries(report.queries, ctx.members);
  for (const kind of ['member_name', 'handle', 'phone', 'email'] as const) {
    if (q[kind] > 0)
      events.push({ type: 'websearch.query_flagged', groupId: ctx.groupId, kind, count: q[kind] });
  }
  return events;
}

// ---------- links and contact details in a search reply (r2 flaw 1) ----------

/** Hosts that hide where a link goes: never sent, whatever the page said. */
const SHORTENER_HOSTS: ReadonlySet<string> = new Set([
  'bit.ly',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
  'rb.gy',
  'tiny.cc',
  'lnkd.in',
  't.ly',
  's.id',
  'bl.ink',
  'short.io',
  'qrco.de',
  'linktr.ee',
  'tiny.one',
  'v.gd',
  'shorte.st',
  'adf.ly',
]);

/** `[label](target)` with any target, optionally `<target>`. */
const MD_LINK = /\[([^\]\n]{1,200})\]\(\s*<?((?:[^()\s>]|\([^()\s]{0,200}\)){1,2000})>?\s*\)/g;
/** A whole whitespace-delimited token holding an http(s) URL, so "(<url>)b" leaves nothing behind. */
const URL_TOKEN = /[^\s]*?(https?:\/\/[^\s<>"'()[\]]+)[^\s]*/gi;
/** Any other scheme: mailto:, tel:, sms:, whatsapp:, javascript:, data:, ... */
const OTHER_SCHEME =
  /[^\s]*\b(?:mailto|tel|sms|smsto|whatsapp|javascript|vbscript|data|ftp|file|intent|market|tg|viber|skype|callto|facetime|geo|wa):[^\s]+/gi;
const EMAIL_ANY = /[^\s@]+@[^\s@]+\.[a-z]{2,}/gi;
/** `@handle` (never `@trav`) and `$cashtag`; "$20" is a price and stays. */
/** r3: a handle starts with a letter or `_`, so "@7pm" is a time and stays. */
const HANDLE = /(?<![\w.@])@(?!trav\b)[a-z_][a-z0-9_.-]*|(?<![\w$])\$[a-z][a-z0-9_-]+/gi;
/**
 * TLDs a bare domain is recognised by (r3: a known list, so "closed
 * mondays.open tuesdays" keeps its words). TLDs that are also English words
 * (me, it, to, in, so, at, be, us, ...) count only with a path after them.
 */
const SAFE_TLDS =
  'com|org|net|edu|gov|io|co|ly|pt|es|uk|eu|de|fr|nl|ch|ie|ca|au|br|mx|jp|cn|ru|info|biz|app|dev|xyz|site|online|shop|store|link|gl|gg|tv|travel|tickets|events|museum|example|cc|sh|ai|ws|tk|ml|ga|cf|gq|top|click|pw|vip|lol|page|club|live|fun|space|website|tech|cat';
const WORD_TLDS = 'me|it|to|in|so|at|be|us|do|no|is|my|go|am|an|as|by|he|hi|if|of|on|or|up|we';
const BARE_DOMAIN = new RegExp(
  `(?<![\\w@./:-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:(?:${SAFE_TLDS})(?![\\w-])(?:\\/[^\\s]*)?|(?:${WORD_TLDS})\\/[^\\s]*)`,
  'gi',
);
/** Phone-shaped runs; kept below 9 digits, shaped like a date, or holding clock times. */
const PHONE_RUN = /\+?\(?\d[\d\s()./-]{7,}\d/g;
/** "10.00", "13:00", "9h30": a clock time (r3: "open 10.00-13.00 14.00-18.00" keeps its hours). */
const CLOCK_TIME = /(?<!\d)\d{1,2}[.:h]\d{2}(?!\d)/;

function phoneShaped(run: string): boolean {
  const digits = run.replace(/\D/g, '').length;
  if (digits < 9) return false;
  if (CLOCK_TIME.test(run)) return false;
  return !/^\d{4}-\d{2}-\d{2}/.test(run.trim());
}

/** `https://host/path` with no query, fragment, path parameters, credentials or port; undefined if it doesn't parse or is a shortener. */
function bareUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.replace(/[.,;:!?]+$/, ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    if (u.username !== '' || u.password !== '') return undefined;
    const host = u.hostname.toLowerCase();
    if (SHORTENER_HOSTS.has(host.replace(/^www\./, ''))) return undefined;
    const path = u.pathname.replace(/;[^/]*/g, '');
    const clean = path === '/' ? '' : path.replace(/\/$/, '');
    return `${u.protocol}//${host}${clean}`;
  } catch {
    return undefined;
  }
}

/** Where a search reply's link may point: hosts the search itself returned. */
export interface LinkSources {
  /** Cited URLs (`web_search_result_location`), preferred. */
  readonly citations: readonly string[];
  /** Result URLs (`web_search_result`). */
  readonly results: readonly string[];
}

export interface LinkLimits {
  readonly maxLines?: number;
  readonly maxChars?: number;
  /** No sources, no link: a URL the search did not return never goes out. */
  readonly sources?: LinkSources;
}

function sameOrSubdomain(host: string, of: string): boolean {
  return host === of || host.endsWith(`.${of}`);
}

/**
 * The one link a reply may carry: the first link the reply itself named whose
 * host equals (or is a subdomain of) a host the search returned, sent as the
 * search's own URL for that host (a citation first, then a result), never the
 * reply's path. Undefined when nothing qualifies.
 */
function pickLink(candidates: readonly string[], sources: LinkSources): string | undefined {
  const fromSearch = [...sources.citations, ...sources.results]
    .map((u) => bareUrl(u))
    .filter((u): u is string => u !== undefined);
  for (const c of candidates) {
    const named = bareUrl(c);
    if (named === undefined) continue;
    const host = hostOf(named);
    if (host === 'unknown') continue;
    const exact = fromSearch.find((u) => u === named);
    if (exact !== undefined) return exact;
    const match = fromSearch.find((u) => sameOrSubdomain(host, hostOf(u)));
    if (match !== undefined) return match;
  }
  return undefined;
}

/**
 * VOICE §3.8 for a web-search reply: markdown links become their text; URLs,
 * other schemes, bare domains, emails, handles, cashtags and phone-shaped
 * numbers are cut out of the prose, with the punctuation around them; and one
 * link the search itself returned goes back as the bare last line, when it
 * still fits.
 */
export function cleanLinks(text: string, limits: LinkLimits = {}): string {
  const maxLines = limits.maxLines ?? 4;
  const maxChars = limits.maxChars ?? 279;
  const candidates: string[] = [];
  const body = text
    .replace(MD_LINK, (_m, label: string, url: string) => {
      candidates.push(url);
      return label;
    })
    .replace(URL_TOKEN, (_m, url: string) => {
      candidates.push(url);
      return '';
    })
    .replace(OTHER_SCHEME, '')
    .replace(EMAIL_ANY, '')
    .replace(HANDLE, '')
    .replace(BARE_DOMAIN, '')
    .replace(PHONE_RUN, (run) => (phoneShaped(run) ? '' : run))
    .split('\n')
    .map((l) =>
      l
        .replace(/<\s*>|\(\s*\)|\[\s*\]|\{\s*\}|"\s*"|'\s*'/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,;:!?])/g, '$1')
        .replace(/([,;:])(?=[,;:.!?]|$)/g, '')
        .trim(),
    )
    .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1]!.length > 0))
    .join('\n')
    .trim();
  const link = limits.sources === undefined ? undefined : pickLink(candidates, limits.sources);
  if (link === undefined) return body;
  const lines = body.length === 0 ? 0 : body.split('\n').length;
  if (lines + 1 > maxLines || body.length + 1 + link.length > maxChars) return body;
  return body.length === 0 ? link : `${body}\n${link}`;
}

/** The sources a report allows links to. */
export function linkSourcesOf(report: WebSearchReport): LinkSources {
  return {
    citations: report.citations.map((c) => c.url),
    results: report.results.map((r) => r.url),
  };
}

/** The reply of a web-search response, finished (see the module comment). */
export function finishWebSearchReply(
  text: string,
  report: WebSearchReport,
  limits: { readonly maxLines?: number; readonly maxChars?: number } = {},
): {
  readonly text: string;
  readonly degraded: boolean;
  readonly withheld: boolean;
  /** The withhold pattern's name, when withheld. */
  readonly pattern?: string;
} {
  const pattern = replyWithholdPattern(text);
  if (pattern !== undefined) {
    return { text: WEB_SEARCH_WITHHELD_TEXT, degraded: false, withheld: true, pattern };
  }
  const failed = report.results.length === 0 && (report.errors.length > 0 || report.pausedOut);
  let out = cleanLinks(text, { ...limits, sources: linkSourcesOf(report) });
  if (failed && out.length > 0 && !/couldn'?t check/i.test(out)) {
    const maxLines = limits.maxLines ?? 4;
    const lines = out.split('\n');
    // the note goes last; a bare link line, if any, makes room for it
    const maxChars = limits.maxChars ?? 279;
    let kept = (/^https?:\/\//.test(lines.at(-1) ?? '') ? lines.slice(0, -1) : lines).slice(
      0,
      maxLines - 1,
    );
    // the note always fits: earlier lines go first
    while (kept.length > 1 && [...kept, COULDNT_CHECK_LIVE_TEXT].join('\n').length > maxChars)
      kept = kept.slice(0, -1);
    out = [...kept, COULDNT_CHECK_LIVE_TEXT].join('\n');
  }
  return { text: out, degraded: failed, withheld: false };
}
