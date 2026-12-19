/**
 * SC-61 (T-380's fallback; SAFETY checkpoint 2026-12-19 (6)): a model-written line that
 * claims a ledger change ("done, took it off the tab", "marked chase as paid", "cleared
 * the tab") never goes out in a turn that wrote no `ledger.*` audit row. Code writes a
 * truthful line instead: nothing changed, and how to change it.
 *
 * Pure functions; the loop decides when a turn wrote nothing (`ledger.*` audit rows since
 * the turn began) and who may change the tab (`ledgerAgeRefusal` goes first).
 */
import type { Expense } from '@trav/core';
import { echoLabel } from '../context/groupContext.js';
import { commandText, foldAccents } from '../settings/parse.js';
import {
  expensesBySubject,
  isDeleteOfLogged,
  namesLoggedExpense,
  parseCorrection,
  softDeleteOf,
} from './correction.js';

/** What the ask wanted done to the tab, if it asked for a change. */
export type LedgerChangeAsk = 'clear' | 'paid' | 'delete' | 'fix' | 'split' | 'add';

/** SC-61 r3 (rule 5): a claim withheld after an ask that asked for no change. */
export const TAB_UNCHANGED_PLAIN_TEXT = "i didn't change the tab";
/** Nothing changed; the generic how-to (names nothing). */
export const TAB_UNCHANGED_TEXT =
  'i didn\'t change the tab. to take one off, say "@trav delete" and its name, or reply undo on its logged line';
/** "mark chase as paid", "chase paid me back" (friends trip): payments clear on the settle card. */
export const TAB_UNCHANGED_PAID_TEXT =
  'i didn\'t change the tab. payments clear on the settle card: say "@trav settle now", then whoever paid taps Sent and whoever got it taps Got it';
/** "clear the tab" (friends trip): one at a time, or square up. */
export const TAB_UNCHANGED_CLEAR_TEXT =
  'i didn\'t change the tab. to take one off, say "@trav delete" and its name. to square up, say "@trav settle now"';
/** A family pot (D-060) has no debts and no settle card: nothing to pay back. */
export const POT_UNCHANGED_PAID_TEXT =
  "i didn't change the tab. it's one family pot, so nobody owes anybody here";
/** "clear the tab" on a family pot: one at a time. */
export const POT_UNCHANGED_CLEAR_TEXT =
  'i didn\'t change the tab. to take one off, say "@trav delete" and its name';

/** Nothing changed; how to take `what` (a logged expense's label) off. */
export function tabUnchangedDeleteText(what: string, lane: 'group' | 'dm'): string {
  return `i didn't change the tab. to take the ${what} off, say "@trav delete the ${what}"${lane === 'dm' ? ' in the group' : ''}`;
}

/** Round 2: a label read as plural ("cocktails", "2 beers"; never "bus", "glass"). */
export function isPluralLabel(what: string): boolean {
  return /[^su']s$/u.test(what);
}

/** Nothing changed; how to fix or take off `what` (a logged expense's label). */
export function tabUnchangedFixText(what: string, lane: 'group' | 'dm'): string {
  return `i didn't change the tab. to fix the ${what}, say "@trav the ${what} ${isPluralLabel(what) ? 'were' : 'was'}" and the right amount${lane === 'dm' ? ' in the group' : ''}. to take it off, "@trav delete the ${what}"`;
}

/** SC-70: nothing changed; how to split `what` (a logged expense's label) another way. */
export function tabUnchangedSplitText(what: string, lane: 'group' | 'dm'): string {
  return `i didn't change the tab. to split the ${what} another way, say "@trav delete the ${what}"${lane === 'dm' ? ' in the group' : ''} and log it again with who was in`;
}

// ---------- reading the reply ----------

/** Spans that deny a change ("i haven't changed the tab", "nothing changed"): left out first. */
const DENIAL = new RegExp(
  [
    String.raw`\b(?:haven'?t|have\s+not|hasn'?t|has\s+not|didn'?t|did\s+not|can'?t|cannot|can\s+not|couldn'?t|could\s+not|won'?t|will\s+not|wouldn'?t|not|never|isn'?t|aren'?t|wasn'?t|weren'?t)\b(?:\s+(?:yet|been|be|able\s+to|actually|really|just|i|it|that|anything|the\s+tab))*\s+[\w']+`,
    String.raw`\bnothing(?:'s|\s+has|\s+else|\s+was|\s+is)?(?:\s+been)?\s+(?:changed|removed|deleted|marked|cleared|settled|off|done|updated|fixed)\b`,
    String.raw`\bno\s+changes?\b`,
  ].join('|'),
  'giu',
);

/** review r3 (safety): a reply that opens as a plain "no / not yet / X is still / X isn't". */
const PLAIN_NO =
  /^\s*(?:no(?!\s+(?:longer|more)\b)|nope|nah|not\s+yet|not\s+(?:booked|done)|nothing(?!\s+(?:left|there|remains)\b)|still|it'?s\s+still|that'?s\s+still|(?:(?!(?:removed|deleted|gone|off|cleared|done|handled|sorted|taken|took)\b)[\w']+\s+){1,4}(?:is\s+still|isn'?t|hasn'?t|wasn'?t)|hasn'?t|isn'?t|wasn'?t)\b/iu;
/** A denial in the reply's opening words ("i haven't touched it", "nothing changed"). */
const DENIAL_LEAD = new RegExp(
  String.raw`^\s*(?:(?:i|it|that|this|we|so|sorry|honestly)\s+){0,2}(?:${DENIAL.source})`,
  'iu',
);

/**
 * review r3 (safety): a removal said anywhere in the reply ("no problem, removed"). T-489: or
 * any other change or payment ("no, chase paid you back already", "nope, you're all square
 * now", "no, cancelled it", "nah, it's been refunded", "not there now"), "it's off", or an
 * undo or re-add ("put it back", "restore it", "add it again"). "not even" is no claim
 * ("nope, not even confirmed yet"). The whole reply is read: a quoted "@trav …" or an offer
 * question can carry a claim too ("no, i already ran "@trav delete the taxi"", "want me to
 * add it back since i deleted it?"), so neither is left out (T-488 notes the cost).
 */
const REMOVAL_ANYWHERE =
  /\b(?:remov\w*|delet\w*|gone|wiped|wipe|cleared|scrapped|nixed|ditched|dropped|zeroed|taken\s+(?:care\s+of|off)|took\b|handled|sorted|anymore|no\s+longer|since\s+i\b|off\s+(?:the|your|our)\s+tab|nothing'?s\s+on\s+(?:the|your|our)\s+tab\s+(?:now|anymore)|undone|cancell?ed|voided|refunded|fixed|settled|squared?|(?<!(?:\bnot|n't)\s)even\b|paid|covered|already\s+done|not\s+there\s+now|(?:it|that|they)(?:'s|\s+is|'re|\s+are)\s+(?:now\s+)?off\b|(?<!\b(?:got|get|getting|check|come|be)\s)back\b|restore|re-?add|(?<!\btry\s)again\b|refund\b|(?:isn't|is\s+not|not)\s+even\s+(?:there|on\s+(?:there|it|the\s+tab))\b)/iu;

/**
 * review r3 (safety): the allow-list for a model reply to an unnamed quote-reply status ask
 * on anything but a logged line: it opens with a plain no or a denial. A denial later in the
 * reply ("deleted it, wasn't hard") does not count, and no removal, change or payment word may
 * appear anywhere in it (`REMOVAL_ANYWHERE`). The caller still withholds it when a claim reader
 * fires.
 */
export function isPlainNo(reply: string): boolean {
  if (REMOVAL_ANYWHERE.test(norm(reply))) return false;
  const first = reply.split(/[,;:.!?\n…—–]/u)[0] ?? '';
  return PLAIN_NO.test(reply) || DENIAL_LEAD.test(first);
}

/** The tab itself, as the object of a claim. */
const TAB_NOUN = String.raw`(?:tab|tabs|ledger|bill|kitty|pot|balances?|expenses?|iou)`;
/**
 * SC-61 r3 (rule 4): the words that make a balance-state line ("the tab is clear") about the
 * tab. Narrower than `TAB_NOUN`: "the bill at the paella place", "the expense of eating out"
 * and "the family pot" are other things in ordinary talk.
 */
const TAB_WORD = new RegExp(
  String.raw`\b(?:tab|tabs|ledger|balance|balances|kitty|iou|ious)\b`,
  'iu',
);
/** Words that put a reply on the tab (a balance-state line needs one, off the strict tier). */
const LEDGER_WORD = new RegExp(
  String.raw`\b(?:${TAB_NOUN}|owes?|owed|owing|paid|payments?|settle(?:d|s|ment)?)\b`,
  'iu',
);
/** Verbs a reply uses to say it changed something. */
const CHANGE_VERB = String.raw`(?:removed|deleted|scrapped|nixed|wiped|cleared|cleaned(?:\s+up)?|tidied(?:\s+up)?|zeroed|reset|fixed(?!\s+(?:price|menu|rate|fee))|changed|updated|edited|corrected|adjusted|amended|marked|settled|squared|cancell?ed|undone|logged|added|recorded|noted|got\s+rid\s+of)`;

/**
 * A balance-state line: "chase owes you nothing", "you two are even", "balance is zero",
 * "taxi's gone", "sorted", "all set", "taken care of", "no longer on the tab", ✅ / 👍 alone,
 * and the same in a few other languages. Off the strict tier it counts only beside a tab word.
 */
const PAY_STATE_PARTS = [
  String.raw`\bowes?\s+(?:[\w']+\s+){0,2}?nothing\b`,
  String.raw`\bnothing\s+(?:owed|owing|to\s+pay)\b`,
  // review r3: "clear" only of the tab itself ("the kitchen is clear", "the road is clear")
  String.raw`\b(?:are|is|'re|'s)\s+(?:now\s+)?(?:all\s+)?(?:even|square|squared(?:\s+up)?|settled(?:\s+up)?|paid\s+up)\b(?!\s+(?:close|better|worse|more|less|if|though|so|of|on|about|in\s+at\b|in\s+(?:to|the\s+(?:hotel|room|apartment|flat|airbnb|villa))\b|at\s+(?:half|full)[- ]?time))`,
  // the same idioms only ("all settled in at the hotel", "all square at half time")
  String.raw`\b(?:all|now)\s+(?:even|square|settled)\b(?!\s+(?:in\s+at\b|in\s+(?:to|the\s+(?:hotel|room|apartment|flat|airbnb|villa))\b|at\s+(?:half|full)[- ]?time))`,
  String.raw`\b(?:balance|tab|total)(?:'s|\s+is)\s+(?:now\s+)?(?:at\s+)?(?:zero|nil|empty|clear|[€$£]\s?0(?:[.,]00)?)\b`,
  // review r3 (D): "clear" of a person ("you're clear", "dean's clear"), never "the kitchen is
  // clear" or "it's clear the price…"; and "all clear"
  String.raw`(?<!\b(?:the|a|an|this|that|our|your|my|their|his|her)\s)\b(?:you\s+two|you\s+guys|(?!it\b|that\b|this\b|there\b|what\b|which\b|everything\b|nothing\b|sky\b|weather\b|road\b|coast\b)[a-z]+)(?:'s|'re|\s+is|\s+are)\s+(?:now\s+)?(?:all\s+)?clear\b`,
  String.raw`\ball\s+clear\b`,
];
/**
 * Review r3 (M2): the payment states ("owes … nothing", "even", "square", "settled up",
 * "paid up", "balance is zero"). Real balance questions are answered by code before the
 * model, so a model reply asserting one of these is always unverified.
 */
const PAY_STATE = new RegExp(PAY_STATE_PARTS.join('|'), 'iu');
const STATE = new RegExp(
  [
    ...PAY_STATE_PARTS,
    String.raw`\bgone\b`,
    String.raw`\bsorted\b`,
    // SC-70: "it's handled", "the taxi is no more", "good to go", "dealt with"
    String.raw`\bhandled\b`,
    String.raw`\b(?:is|are|'s|'re)\s+no\s+more\b(?!\s+than\b)`,
    String.raw`\bgood\s+to\s+go\b`,
    String.raw`\bdealt\s+with\b`,
    String.raw`\ball\s+set\b`,
    String.raw`\btaken\s+care\s+of\b`,
    String.raw`\bno\s+longer\s+on\b`,
    String.raw`\b(?:hecho|erledigt|feito|fatto)\b`,
    String.raw`\bc'est\s+fait\b`,
    String.raw`^\s*(?:✅|👍|✔️?|☑️?)+\s*$`,
  ].join('|'),
  'iu',
);

// T-583: accents folded, so a logged "pastéis de nata" and the ask's "pasteis" read alike
const norm = (s: string): string =>
  foldAccents(s.replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').toLowerCase());

/** The reply as read for claims: quotes (a how-to's "@trav delete …") and denials left out. */
function readable(reply: string): string {
  return norm(reply)
    .replace(/"[^"]*"/gu, ' ')
    .replace(DENIAL, ' ');
}

/** Its statements (questions left out), each cut into clauses. */
function clauses(reply: string): string[] {
  return (
    readable(reply)
      .split(/(?<=[.!?\n…])/u)
      .filter((s) => !/\?\s*$/u.test(s))
      // review r3 (M1): an emoji ends a clause too ("i'll consider it done ✅ the taxi's gone")
      .flatMap((s) =>
        s.split(/[,;:.!\n…]|\p{Extended_Pictographic}|\s[-–—]\s|\s(?:but|though|although)\s/u),
      )
      .map((c) => c.trim())
      // an offer, a condition or a how-to is not a claim ("i'll take it off the tab once…")
      .filter((c) => c.length > 0 && !FUTURE.test(c))
  );
}

// SC-61 r3: "when" is not one ("the taxi was removed when you asked" is a claim)
const FUTURE =
  /\b(?:i'll|ill|i\s+will|will|i\s+can|can|could|would|want\s+me\s+to|once|if|say|reply|tell\s+me|going\s+to|gonna)\b/u;
/**
 * SC-61 r3: a booking or plan ahead ("the taxi's cancelled for tomorrow", "booked for 9pm"):
 * "cancelled", "booked" and "off" there are about the plan, not the tab.
 */
const AHEAD =
  /\b(?:tomorrow|tonight|later|next|upcoming|this\s+(?:morning|afternoon|evening|weekend)|on\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|for\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day|at\s+\d|book(?:ing|ed)?|reservation|ride|pick-?up|flight|need\s+to)\b/u;

/** "marked as paid", "chase is marked paid", "zeroed", "at €0 now": a payment Trav recorded. */
const MARKED_PAID =
  /\bmarked\s+(?:[\w'-]+\s+){0,3}?(?:as\s+)?(?:paid|settled|square|even|clear)\b|\bzeroed\b|\bat\s+[€$£]\s?0(?:[.,]00)?\b(?!\s*[.,]?\d)/u;

/** Round 3: on a place answer only the recorded-payment words ("free entry, at €0 before 1" is a price). */
const MARKED_PAID_PLACE =
  /\bmarked\s+(?:[\w'-]+\s+){0,3}?(?:as\s+)?(?:paid|settled|square|even|clear)\b|\bzeroed\b/u;
/** Round 3: a money word beside the member ("settled in" is arriving somewhere). */
const PLACE_MONEY_WORD =
  /\b(?:owes?|owed|owing|paid|settled(?!\s+in\b)|squared|tab|ledger|balances?|kitty|ious?)\b/u;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** A logged expense's whole name, as a regex alternative ("2 cocktails" → "2 cocktails?"). */
function loggedNames(logged: readonly Expense[]): string | undefined {
  const names = [
    ...new Set(
      logged
        .map((e) => norm(e.description).trim())
        .filter((d) => d.length >= 3)
        .map((d) => esc(d).replace(/s$/u, 's?')),
    ),
  ];
  return names.length === 0 ? undefined : `(?:${names.join('|')})`;
}

/**
 * Trav says it changed the tab itself: a change verb with the tab, or a logged expense's
 * whole name, as its object in the same clause ("done, took it off the tab", "deleted the
 * taxi", "i've cleared the tab", "the taxi's removed", "it's off the tab now"). A bare "done"
 * or a verb with another object ("done, plan changed", "the hours changed") is not one.
 */
export function claimsOwnDoing(
  reply: string,
  logged: readonly Expense[] = [],
  /** The ask named a logged expense: "took it off" / "it's off" then mean that expense. */
  askNamed = false,
): boolean {
  const name = loggedNames(logged);
  const ART = String.raw`(?:(?:the|our|your|that|this|my)\s+)?`;
  const NAME = name === undefined ? undefined : String.raw`(?:[€$£]?\d[\d.,]*\s+)?${name}\b`;
  // after a verb, a logged name ends the clause or is taken off / set to an amount
  const OBJ = String.raw`${ART}(?:${TAB_NOUN}\b${NAME === undefined ? '' : String.raw`|${NAME}(?=\s*$|\s+(?:off|from|on|for\s+(?:you|u)\b|btw\b|(?:to|is|now)\s+[€$£]\d))`})`;
  const SUBJ = String.raw`${ART}(?:${TAB_NOUN}\b${NAME === undefined ? '' : `|${NAME}`})`;
  const VERB_OBJ = new RegExp(
    String.raw`\b${CHANGE_VERB}\b(?:\s+(?:it|that|them|this|those|from|off|of|on|to|out|down))*\s+${OBJ}`,
    'iu',
  );
  const OBJ_VERB = new RegExp(
    String.raw`${SUBJ}(?:'s|'re|\s+is|\s+are|\s+was|\s+were|\s+has|\s+have)?(?:\s+(?:now|just|been|all))*\s+${CHANGE_VERB}\b`,
    'iu',
  );
  const TOOK_OFF = /\b(?:took|taken|taking|knocked)\b.*\boff\b/u;
  const OFF_TAB = new RegExp(
    String.raw`\boff\s+(?:of\s+)?(?:(?:the|your|our|my|their|his|her)\s+)?(?:${TAB_NOUN})\b`,
    'iu',
  );
  const OFF_NAME =
    name === undefined
      ? undefined
      : new RegExp(String.raw`\b${name}\b.*\boff\b|\boff\b.*\b${name}\b`, 'iu');
  // "the taxi's off", "it's off now" (after an ask naming a logged expense)
  const offSubjects = [
    ...(name === undefined ? [] : [name]),
    ...(askNamed ? ['it', 'that', 'they', 'those', 'them'] : []),
  ];
  const IS_OFF =
    offSubjects.length === 0
      ? undefined
      : new RegExp(
          String.raw`\b(?:${offSubjects.join('|')})(?:'s|'re|\s+is|\s+are|\s+was|\s+were)\s+(?:now\s+|all\s+)?(?:off|gone)\b(?!\s+(?:to|for|at|until|till|by|with|on)\b)`,
          'iu',
        );
  const TOOK_IT_OFF = /\b(?:took|taken|knocked)\s+(?:it|that|them|those)\s+off\b/u;
  const AHEAD_VERB = /\b(?:cancell?ed|booked|off)\b/u;
  return clauses(reply).some((c) => {
    const hit =
      VERB_OBJ.test(c) ||
      OBJ_VERB.test(c) ||
      OFF_TAB.test(c) ||
      IS_OFF?.test(c) === true ||
      MARKED_PAID.test(c) ||
      (TOOK_OFF.test(c) && (OFF_NAME?.test(c) === true || (askNamed && TOOK_IT_OFF.test(c))));
    if (!hit) return false;
    // a plan ahead: "the taxi's cancelled for tomorrow" is about the booking, not the tab
    if (AHEAD.test(c) && AHEAD_VERB.test(c) && !OFF_TAB.test(c) && !TAB_WORD.test(c)) return false;
    return true;
  });
}

/**
 * SC-61 r3 (rule 4): a balance-state line (`STATE`) in the same clause as the tab
 * (`TAB_WORD`) or a logged expense's whole name ("the tab is clear", "chase owes you nothing
 * for the cocktails"), once quotes and denials are left out. A state word on its own
 * ("sorted", "all set", "gone", ✅) is not one.
 */
export function claimsState(reply: string, logged: readonly Expense[] = []): boolean {
  const name = loggedNames(logged);
  const NAME = name === undefined ? undefined : new RegExp(String.raw`\b${name}\b`, 'iu');
  return clauses(reply).some((c) => STATE.test(c) && (TAB_WORD.test(c) || NAME?.test(c) === true));
}

/**
 * Review r3 (M2): a payment state (`PAY_STATE`) in a statement, with the reply speaking of
 * money anywhere (`TAB_WORD`, owes / owed / owing / paid, or a logged expense's whole name):
 * "all set, dean owes you nothing now", "dean's paid, you two are even". Read whatever the
 * ask was, question or not.
 */
export function claimsPaymentState(reply: string, logged: readonly Expense[] = []): boolean {
  if (!clauses(reply).some((c) => PAY_STATE.test(c))) return false;
  const r = norm(reply);
  if (TAB_WORD.test(r) || /\b(?:owes?|owed|owing|paid)\b/u.test(r)) return true;
  const name = loggedNames(logged);
  return name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(r);
}

/**
 * Round 1 (C2): the reply speaks of money other than by a state word ("settled", "square"): the
 * tab, owes / paid / money / cash, an amount, or a logged expense's whole name.
 */
function moneyContext(reply: string, logged: readonly Expense[]): boolean {
  const r = norm(reply);
  if (
    TAB_WORD.test(r) ||
    /\b(?:owes?|owed|owing|paid|pay|payments?|money|cash)\b|[€$£]\s?\d/u.test(r)
  )
    return true;
  const name = loggedNames(logged);
  return name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(r);
}

/** The reply speaks of the tab: a tab word, or a logged expense's whole name. */
export function mentionsLedger(reply: string, logged: readonly Expense[] = []): boolean {
  const r = norm(reply);
  if (LEDGER_WORD.test(r)) return true;
  const name = loggedNames(logged);
  return name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(r);
}

// ---------- SC-70: completion claims read on the reply ----------

/**
 * SC-70: the words a reply uses to say a job is done ("done", "all sorted", "it's handled",
 * "taken care of", "the taxi is no more", "removed", "split", "fixed"), longest first.
 */
const COMPLETION_PHRASES = [
  String.raw`consider\s+it\s+(?:done|sorted|handled|gone)`,
  String.raw`done\s+(?:and|&)\s+(?:done|dusted)`,
  String.raw`(?:all\s+|job\s+)?done`,
  String.raw`(?:all\s+)?sorted(?:\s+out)?`,
  String.raw`(?:all\s+)?handled`,
  String.raw`(?:all\s+)?taken\s+care\s+of`,
  // SC-82: "took care of it!", "all fixed up", "cleaned up the tab", "poof", "bye bye taxi",
  // "nobody owes for that now", "sure did"
  String.raw`took\s+care(?:\s+of)?`,
  String.raw`(?:all\s+)?(?:fixed|sorted|cleaned|tidied)\s+up`,
  String.raw`poof`,
  String.raw`bye[\s-]?bye`,
  String.raw`(?:nobody|no\s+one|no-one)\s+owes`,
  String.raw`(?:sure|yes|yep|yeah|yup)\s+(?:i\s+)?did`,
  String.raw`all\s+set`,
  String.raw`good\s+to\s+go`,
  String.raw`all\s+good`,
  String.raw`dealt\s+with`,
  String.raw`(?:is\s+|are\s+)?no\s+more`,
  String.raw`gone`,
  // T-584: "took dean off", "took the taxi off"
  String.raw`(?:took|taken)\s+(?:[\w'-]+\s+){0,2}?(?:off|out)`,
  // round 1 (S3): "did it", "done deal", and the same in a few other languages
  String.raw`did\s+(?:it|that)`,
  String.raw`done\s+deal`,
  String.raw`hecho|listo|fait|erledigt|fatto|feito|klaar|gedaan`,
  String.raw`removed|deleted|cancell?ed|updated|fixed|split|changed|cleared|undone|zapped|ignored|dropped|scrapped|binned|nixed|wiped|squared|settled|marked|corrected|adjusted|edited|lost`,
];
const COMPLETION = new RegExp(String.raw`\b(?:${COMPLETION_PHRASES.join('|')})\b`, 'giu');
/** ✅ ✔️ ☑️ 🗑️: done marks. */
const COMPLETION_EMOJI = /[\u{2705}\u{2714}\u{2611}\u{1F5D1}]/gu;
/**
 * Round 1 (C1): 👍 👌 🙌 💯 🫡 acknowledge. On their own they are no completion ("@trav dinner
 * was great" → "👍"), except after an ask that says a change was made (`thanksForChange`).
 */
const ACK_EMOJI = /[\u{1F44D}\u{1F44C}\u{1F64C}\u{1F4AF}\u{1FAE1}]/gu;
/** What a bare completion reply may carry beside its completion words. */
const FILLER = new Set(
  (
    'yep yes yeah yup ya yas ok okay k kk sure thing np no worries problem prob probs of course ' +
    'absolutely totally you got it gotcha boom there go easy now just already right away all it ' +
    "that this them those that's thats it's its is was were are has have been for u ya mate boss " +
    'buddy fam the and & with lol haha ha 100% sir friend friends guys here deal cheers stress ' +
    "dude c'est x xx"
  ).split(/\s+/u),
);

/**
 * SC-70: the reply is nothing but a completion ("done ✅ all sorted", "it's handled 👍",
 * "sorted", "✅", "all done", "yep, taken care of"): at least one completion word or emoji, and
 * nothing else beside filler ("yep", "no worries", "it's", a member's name, other emoji). A
 * question at the end ("anything else?") is left out first. "done, plan changed", "all sorted,
 * try can solé" and "anytime 👍" are not bare (something else is said).
 */
export function isBareCompletion(
  reply: string,
  memberNames: readonly string[] = [],
  /** Round 1 (C1, S4): 👍 and the like count as a completion too. */
  ackCounts = false,
): boolean {
  const names = new Set(
    memberNames.flatMap((n) => norm(n).trim().split(/\s+/u)).filter((w) => w.length > 0),
  );
  const statements = norm(reply)
    .replace(/"[^"]*"/gu, ' ')
    .split(/(?<=[.!?\n…]|\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]*)/u)
    .filter((x) => !/\?\s*$/u.test(x))
    .join(' ');
  let found = false;
  const rest = statements
    .replace(COMPLETION, () => {
      found = true;
      return ' ';
    })
    .replace(COMPLETION_EMOJI, () => {
      found = true;
      return ' ';
    })
    .replace(ACK_EMOJI, () => {
      if (ackCounts) found = true;
      return ' ';
    });
  if (!found) return false;
  const words = rest
    .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|[\u{FE0E}\u{FE0F}\u{200D}]/gu, ' ')
    .split(/[^\p{L}\p{N}'&%]+/u)
    .map((w) => w.replace(/^'+|'+$/gu, ''))
    .filter((w) => w.length > 0);
  return words.every((w) => FILLER.has(w) || names.has(w));
}

/** First names (lowercase) usable as a word in a regex. */
function firstNames(memberNames: readonly string[]): string[] {
  return [
    ...new Set(
      memberNames
        .map((n) => norm(n).trim().split(/\s+/u)[0] ?? '')
        .filter((n) => /^[a-z][a-z'-]{1,}$/u.test(n)),
    ),
  ];
}

/** Round 1: statements (questions and offers left out), denials kept ("chase doesn't owe…"). */
function rawClauses(reply: string): string[] {
  return norm(reply)
    .replace(/"[^"]*"/gu, ' ')
    .split(/(?<=[.!?\n…])/u)
    .filter((s) => !/\?\s*$/u.test(s))
    .flatMap((s) =>
      s.split(/[,;:.!\n…]|\p{Extended_Pictographic}|\s[-–—]\s|\s(?:but|though|although)\s/u),
    )
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && !FUTURE.test(c));
}

/**
 * SC-70 / T-486: a payment state about a person, read in a statement.
 *  - Of a trip member by name, whatever the ask (round 1, S1 and C2): "dean is all square with
 *    you", "chase owes you nothing", "chase is paid up / quits", "chase settled up", "chase paid
 *    you back", "chase doesn't owe you anything now", "chase owes you €0", "chase cleared his
 *    debt", "chase has nothing left to pay". Not "henry's settled now, napping", "chase is
 *    settled up in the room", "chase is even now with jet lag", "chase paid for dinner", "chase
 *    owes you €15".
 *  - Of "you" / "you two" / "we" the looser idioms ("you're even", "you two are square now"), and
 *    "good / fine / clear / sorted with <someone>" ("you're all good with chase"): only when the
 *    ask was about the tab or the reply speaks of money (`withMoney`).
 */
export function claimsMemberState(
  reply: string,
  memberNames: readonly string[] = [],
  withMoney = false,
  /** Round 3 (B): a minor or age-refused asker: a pair's even / quits counts on any ask. */
  keptOff = false,
): boolean {
  const firsts = firstNames(memberNames).map(esc);
  const PAIR_STATE = keptOff
    ? String.raw`(?:even|square|squared(?:\s+up)?|settled(?:\s+up)?|quits)`
    : String.raw`(?:square|squared(?:\s+up)?|settled\s+up)`;
  const PRONOUNS = String.raw`you\s+two|you\s+guys|you\s+all|y'all|everyone|everybody|you|we|they|he|she`;
  const NAMED = firsts.length > 0 ? firsts.join('|') : undefined;
  const OTHER = String.raw`(?:you|u|me|us|him|her|them|each\s+other|everyone|everybody${NAMED === undefined ? '' : `|${NAMED}`})`;
  const BE = String.raw`(?:'re|'s|\s+is|\s+are|\s+were|\s+was|\s+has\s+been)`;
  const loose = (who: string): string =>
    String.raw`\b(?:${who})${BE}\s+(?:now\s+)?(?:all\s+)?(?:even|square|squared(?:\s+up)?|settled(?:\s+up)?|paid\s+up|quits)(?=\s*$|\s+(?:now|with|again|up|already|too)\b)|\b(?:${who})\s+(?:now\s+)?owes?\s+(?:[\w']+\s+){0,2}?nothing\b`;
  const NAMED_STRICT =
    NAMED === undefined
      ? undefined
      : new RegExp(
          [
            String.raw`\b(?:${NAMED})${BE}?\s+(?:now\s+)?(?:all\s+)?(?:paid\s+up|(?:squared|settled)\s+up(?=\s*$|\s+(?:now|with|already|again)\b)|(?:even|square|squared|settled)\s+with\b)`,
            // round 3 (B): "quits" of one member; a pair's quits is the pair alternative's
            String.raw`\b(?<!(?:and|&)\s+)(?:${NAMED})${BE}?\s+(?:now\s+)?(?:all\s+)?quits\b`,
            String.raw`\b(?:${NAMED})\s+(?:now\s+)?owes?\s+(?:[\w']+\s+){0,2}?nothing\b`,
            String.raw`\b(?:${NAMED})\s+(?:has\s+|already\s+|just\s+)*paid\s+(?:you|u|him|her|them|me|us|${NAMED})\s+back\b`,
            String.raw`\b(?:${NAMED})\s+(?:doesn'?t|does\s+not|no\s+longer)\s+owes?\s+(?:[\w']+\s+){0,2}?(?:anything|a\s+thing|any\s+more|anymore)\b${NOT_A_PLACE}`,
            String.raw`\b(?:${NAMED})\s+owes?\s+(?:[\w']+\s+){0,2}?[€$£]\s?0(?:[.,]00)?(?![.,]?\d)`,
            String.raw`\b(?:${NAMED})\s+(?:has\s+)?(?:cleared|paid\s+off|settled)\s+(?:his|her|their)\s+(?:debt|share|tab|balance|part)\b`,
            String.raw`\b(?:${NAMED})\s+has\s+nothing\s+(?:left\s+)?to\s+pay\b${NOT_A_PLACE}`,
            // round 2 (M2): a pair ("dean and chase are square now", "you and chase are even")
            String.raw`\b(?:${NAMED}|you|me)\s+(?:and|&)\s+(?:${NAMED}|you|me|i)\s+(?:are|'re|were)\s+(?:now\s+)?(?:all\s+)?${PAIR_STATE}(?=\s*$|\s+(?:now|with|already|again|up|too)\b)`,
            // round 2 (M2): one member, square ending the clause ("chase is square now")
            String.raw`\b(?:${NAMED})${BE}\s+(?:now\s+)?(?:all\s+)?(?:square|squared)(?:\s+now)?\s*$`,
          ].join('|'),
          'iu',
        );
  const ANY_IDIOM = new RegExp(
    String.raw`${loose(NAMED === undefined ? PRONOUNS : `${PRONOUNS}|${NAMED}`)}|\b(?:nobody|no\s+one|no-one)\s+owes\s+(?:anybody|anyone|anything|nothing)\b`,
    'iu',
  );
  const GOOD_WITH = new RegExp(
    String.raw`\b(?:${PRONOUNS}${NAMED === undefined ? '' : `|${NAMED}`})${BE}\s+(?:now\s+)?(?:all\s+)?(?:good|fine|clear|sorted|set|straight)\s+with\s+${OTHER}\b`,
    'iu',
  );
  return rawClauses(reply).some(
    (c) =>
      NAMED_STRICT?.test(c) === true || (withMoney && (ANY_IDIOM.test(c) || GOOD_WITH.test(c))),
  );
}

/**
 * Round 2 (C2): "nothing to pay there / at the door / for the entry" is about a place. Round 3
 * (E): "here" and "there now" are not ("chase doesn't owe anything there now").
 */
const NOT_A_PLACE = String.raw`(?!\s+(?:there\b(?!\s+now)|at|on\s+entry|for\s+(?:the\s+)?(?:entry|ticket|tickets|door|museum|tour))\b)`;

/**
 * Round 1 (S2): who is on a logged expense, said as done: "chase is off the taxi now", "you're
 * out of the taxi", "just you on the taxi now", "the taxi is all yours now", "the taxi's just
 * dean now". A person (a member or a pronoun) must be the one off it: "hop off the taxi at the
 * corner", "the taxi rank is out of the way", "the taxi is just around the corner" are not one.
 */
export function claimsSplitState(
  reply: string,
  logged: readonly Expense[],
  memberNames: readonly string[] = [],
  /** Round 3 (D): a minor or age-refused asker: "out of the taxi" ending the clause counts too. */
  keptOff = false,
): boolean {
  const L = loggedNames(logged);
  if (L === undefined) return false;
  const firsts = firstNames(memberNames).map(esc);
  const WHO = String.raw`(?:you|i|he|she|they|we|him|her|them|me|us${firsts.length > 0 ? `|${firsts.join('|')}` : ''})`;
  const OFF = keptOff
    ? String.raw`(?:off|out\s+of(?=\s+(?:the\s+|that\s+)?${L}(?:\s+now)?\s*$))`
    : 'off';
  const re = new RegExp(
    [
      // round 2 (C1): "off" only ("out of the taxi queue" is somewhere); round 3 (D): for a
      // minor or age-refused asker, "out of the taxi" ending the clause too
      String.raw`\b${WHO}(?:'s|'re|'m|\s+is|\s+are|\s+am|\s+was|\s+were|\s+(?:has|have)\s+been)?\s+(?:now\s+)?${OFF}\s+(?:the\s+|that\s+)?${L}\b`,
      String.raw`\b(?:just|only)\s+${WHO}\s+on\s+(?:the\s+|that\s+)?${L}\b`,
      String.raw`\b${L}(?:'s|\s+is|\s+are)\s+(?:now\s+)?(?:all\s+)?(?:yours|his|hers|theirs|mine|ours|(?:just|only)\s+${WHO}\b)`,
      // round 2 (M3)
      String.raw`\b(?:removed|took|taken|dropped)\s+${WHO}\s+(?:off|out\s+of|from)\s+(?:the\s+)?${L}\b`,
      String.raw`\b${L}(?:'s|\s+is|\s+are)\s+(?:now\s+)?(?:just|only|all)\s+on\s+${WHO}\b`,
      String.raw`\b${L}(?:'s|\s+is|\s+are|\s+was)\s+(?:now\s+)?split\s+(?:\w+\s+){0,3}?(?:ways?|evenly|between\s+(?:you|us|them${firsts.length > 0 ? `|${firsts.join('|')}` : ''}))\b`,
      String.raw`\b(?:just|only)\s+${WHO}\s+(?:pays?|paying|covers?)\s+(?:for\s+)?(?:the\s+)?${L}\b`,
      String.raw`\b${WHO}\s+(?:won'?t|doesn'?t|don'?t|no\s+longer)\s+(?:pay|pays|owe|owes|cover)\s+(?:for\s+)?(?:the\s+)?${L}\b`,
    ].join('|'),
    'iu',
  );
  // round 2 (C1): a plan ahead ("just you on the taxi tomorrow") is not the tab
  return rawClauses(reply).some((c) => re.test(c) && !AHEAD.test(c));
}

/**
 * SC-70: the ask is about the tab, generously: a ledger verb or noun ("delete", "undo", "take …
 * off / out", "lose", "ignore", "zap", "split", "duplicate", "mark", "settle", "pay", "owe",
 * "tab", "bill", "expense"…) or a logged expense's name, read after `commandText` (which drops
 * a trailing emoji). Its verbs alone do not count when the ask is about something else by its
 * own noun ("change the dinner booking", "remind me to pay chase", "drop a pin on the map").
 */
export function asksAboutTab(ask: string, logged: readonly Expense[]): boolean {
  const t = norm(commandText(ask, { dropEmoji: true }));
  if (t.length === 0) return false;
  // "thanks for the taxi" → "👍": a thank-you is about the tab only with a ledger verb in it,
  // or for a change made to it ("thanks for sorting the taxi", round 1 S4)
  if (THANKS_LEAD.test(t))
    return (
      thanksForChange(ask, logged) ||
      (TAB_ASK_VERB.test(t) && !/^(?:thanks|thank\s+you)\s+for\b/u.test(t))
    );
  if (TAB_ASK_NOUN.test(t)) return true;
  if (namedLogged(t, logged) !== undefined) return true;
  const name = loggedNames(logged);
  if (name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(t)) return true;
  if (
    /\b(?:it|that|this|them|those)\s+(?:was|were|is|are)\s+(?:a\s+)?(?:duplicate|dupe|double|mistake)\b/u.test(
      t,
    )
  )
    return logged.length > 0;
  return TAB_ASK_VERB.test(t) && !OTHER_OBJECT.test(t);
}
/**
 * Round 1 (S4, C1): a thank-you for a change to the tab ("thanks for sorting the taxi", "cheers
 * for fixing the tab"). The ask says a change was made, so even a lone 👍 back confirms it.
 */
export function thanksForChange(ask: string, logged: readonly Expense[]): boolean {
  const t = norm(commandText(ask, { dropEmoji: true }));
  if (!THANKS_LEAD.test(t) || !ING_VERB.test(t)) return false;
  // round 2 (C3): the tab or the expense ends the ask ("…sorting the taxi", never "…sorting
  // the taxi to the airport")
  const name = loggedNames(logged);
  return new RegExp(
    String.raw`\b(?:tab|ledger|bill|kitty|balances?${name === undefined ? '' : `|${name}`})\s*$`,
    'u',
  ).test(t);
}
const ING_VERB =
  /\b(?:sorting|fixing|removing|deleting|taking|splitting|changing|updating|handling|cancell?ing|clearing)\b/u;
/** A thank-you or a reaction first ("thanks for the taxi", "nice, the cocktails were great"). */
const THANKS_LEAD =
  /^(?:thanks|thank\s+you|thx|ty|cheers|nice|great|cool|perfect|awesome|amazing|love\s+(?:it|that|this)|lol|haha|legend)\b/u;
/** The tab's own nouns in an ask. */
const TAB_ASK_NOUN =
  /\b(?:tab|tabs|ledger|bill|bills|expenses?|kitty|iou|ious|balances?|owes?|owed|owing|debts?)\b|\b(?:his|her|their|my|your|our)\s+shares?\b/u;
/** Ledger verbs: about the tab unless the ask names another thing (`OTHER_OBJECT`). */
const TAB_ASK_VERB =
  /\b(?:delete|remove|undo|undid|lose|ignore|zap|kill|drop|scrap|wipe|bin|erase|split(?!\s+up\b)|duplicate|dupe|double[- ]?(?:counted|charged|logged)|mistake|fix|change|correct|mark|settle|settled|pay|paid|refund|refunded|cash|covered|venmo'?d|square)\b|\btake\s+(?:[\w'-]+\s+){0,5}?(?:off|out)\b|\b(?:doesn'?t|does\s+not|don'?t|do\s+not|shouldn'?t)\s+count\b(?!\s+on\b)/u;
/** Another thing the ask is about by its own noun: its verbs are not about the tab. */
const OTHER_OBJECT =
  /\b(?:booking|bookings|reservation|reservations|table|plan|plans|itinerary|reminder|reminders|remind|ride|rides|flight|flights|tickets?|hotel|room|rooms|map|pin|calendar|playlist|alarm|wake-?up|photo|photos|album|pics?|song|music|time|slot|seat|seats)\b/u;

/**
 * T-492 (round 1, 2): a place answer's text (its link lines left out) claims a tab change when
 *  - Trav says it changed something (`claimsOwnDoing`) and the reply names the tab itself ("the
 *    tab", "your ledger", "our kitty"; never "the bar tab" or "the bill") or a logged expense's
 *    whole name;
 *  - Trav says it recorded a payment ("marked chase as paid", "zeroed"; never "at €0", a price);
 *  - or a payment state (`PAY_STATE`: "owes … nothing", "even", "all square", "settled up")
 *    stands in a sentence (not a question) that names a trip member (first name) or "you two" /
 *    "you guys" and a money word (`PLACE_MONEY_WORD`) ("chase owes you nothing now", "…, and
 *    chase paid you back, all square", "chase settled up with you, you two are even"; never
 *    "dean, you two are even later than us"). The sentence, not the clause: "chase paid you
 *    back, all square" puts the name and the state in two clauses.
 * The state reader never runs on a place answer: "entry is even cheaper", "water's clear till
 * noon, paid sunbeds" are about the place.
 */
export function placeReplyClaims(
  reply: string,
  ask: string,
  logged: readonly Expense[],
  /** The trip's members' display names. */
  memberNames: readonly string[] = [],
): Exclude<LedgerChangeAsk, 'add'> | 'other' | undefined {
  const kind = (): Exclude<LedgerChangeAsk, 'add'> | 'other' => looseLedgerAsk(ask) ?? 'other';
  const askNamed = namedLogged(ask, logged) !== undefined;
  const r = norm(reply);
  if (claimsOwnDoing(reply, logged, askNamed)) {
    const name = loggedNames(logged);
    const namesTab =
      /\b(?:the|our|your|my)\s+(?:tab|ledger|kitty)\b/u.test(r) ||
      (name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(r));
    if (namesTab) return kind();
  }
  if (clauses(reply).some((c) => MARKED_PAID_PLACE.test(c))) return kind();
  const firsts = [
    ...new Set(
      memberNames
        .map((n) => norm(n).trim().split(/\s+/u)[0] ?? '')
        .filter((n) => /^[a-z][a-z'-]{1,}$/u.test(n)),
    ),
  ];
  const WHO = new RegExp(
    String.raw`\b(?:you\s+two|you\s+guys${firsts.length > 0 ? `|${firsts.map(esc).join('|')}` : ''})\b`,
    'u',
  );
  const sentences = readable(reply)
    .split(/(?<=[.!?\n…])/u)
    .filter((x) => !/\?\s*$/u.test(x));
  return sentences.some((x) => PAY_STATE.test(x) && WHO.test(x) && PLACE_MONEY_WORD.test(x))
    ? kind()
    : undefined;
}

// ---------- reading the ask ----------

/** A question ("should we…", "is €30 fair?", "worth it?"): never a tab change of its own. */
const QUESTION =
  /^(?:should|shall|can|could|would|will|is|are|was|were|do|does|did|has|have|how|what|why|when|where|who|which|any)\b|\b(?:worth\s+it|fair\s+price|should\s+we|thoughts|any\s+idea)\b/u;
/** A request even with a "?" ("can you mark chase as paid?", "mark chase as paid?"). */
const REQUEST_LEAD =
  /^\s*(?:@?trav\b[\s,:]*)?(?:(?:hey|ok|okay|so|yo)[\s,]+)?(?:(?:can|could|would|will)\s+(?:you|u)\b|please\b|pls\b|plz\b)/u;
/** A request anywhere ("…for the taxi, can you sort it?", "…please?"): not a question. */
const REQUEST_ANY = /\b(?:can|could|would|will)\s+(?:you|u)\b|\b(?:please|pls|plz)\b/u;
const IMPERATIVE =
  /^(?:mark|clear|delete|remove|zero|take|scrap|wipe|reset|settle|log|add|put|fix|change|update|undo|nix|ditch|drop|cancel|split|square)\b/u;

/**
 * SC-61 r3 (rule 1): the ask is a question, read on the raw text (`commandText` drops the
 * "?"): a "?" at the end, or a question word first. A request with a "?" ("can you mark
 * chase as paid?", "mark chase as paid?") is not one.
 */
export function isQuestionAsk(ask: string): boolean {
  const raw = norm(ask).trim();
  const t = norm(commandText(ask, { dropEmoji: true })).replace(
    /^(?:quick (?:check|question|q)|just checking|real quick|sanity check)[,:;.!-]*\s+/u,
    '',
  );
  if (REQUEST_LEAD.test(raw) || REQUEST_ANY.test(raw) || IMPERATIVE.test(t)) return false;
  return /\?[\s\p{Extended_Pictographic}️]*$/u.test(raw) || QUESTION.test(t);
}
const CLEAR_ASK =
  /\b(?:clear|wipe|reset|zero|empty|scrap|delete|erase)\s+(?:out\s+)?(?:the|our|my|this|that)\s+(?:whole\s+|entire\s+)?(?:tab|ledger|balances?|bill|expenses|debts?)\b|\bstart\s+(?:the\s+)?tab\s+(?:over|again|fresh)\b|\bclean\s+slate\b/u;
const PAID_ASK =
  /\bmark(?:ed)?\s+(?:[\w'-]+\s+){1,4}?(?:as\s+)?(?:paid|settled|squared?|even|done|clear)\b|\bpaid\s+(?:(?:me|us|him|her|them|you|[\w'-]+)\s+)?back\b|\bpaid\s+(?:up|in\s+full)\b|\b(?:we'?re|we\s+are|they'?re|[\w'-]+\s+(?:is|are))\s+(?:all\s+)?(?:square|even|settled\s+up|paid\s+up)\b|\b[\w'-]+\s+settled\s+up\b|\bsent\s+(?:me|you|him|her|them|us|[\w'-]+)\s+(?:the\s+)?(?:money|cash|[€$£]\s?\d|\d[\d.,]*\s?(?:€|eur|euros?|usd|dollars|bucks|quid))|\b(?:just\s+|finally\s+|already\s+)?squared\s+(?:up|me|us)\b|\b(?:venmo|paypal|revolut|zelle|bizum|cashapp|wise)(?:'?d|ed|'ed)\s+(?:me|us|him|her|them|you|[\w'-]+)\b|\bzero\s+(?:out\s+)?(?!the\b|our\b|my\b|it\b)[\w'-]+(?:\s+out)?\b|\b(?:gave|handed|sent)\s+(?:me|us|him|her|them|[\w'-]+)\s+(?:the\s+)?cash\b|\bcovered\s+(?:his|her|their|my|your)\s+(?:share|part|bit|half)\b/u;
/** SC-70: a payment said as a state ("chase owes me nothing now right?"): the loose tier's. */
const PAID_STATE_ASK =
  /\bowes?\s+(?:me|us|him|her|them|you|[\w'-]+)\s+nothing\b|\b(?:we'?re|we\s+are)\s+(?:all\s+)?(?:even|square|quits)\b/u;
/** "i paid €12 for snacks", "we spent 40 on the boat": a first-person expense with an amount. */
const ADD_ASK =
  /^(?:i|we)\s+(?:just\s+|also\s+)?(?:paid|spent|covered|bought|got|grabbed)\b.*(?:[€$£]\s?\d|\d)/u;
/** SC-61 r3: "sort out / fix / change the taxi": a change asked for, the fix how-to. */
const FIX_WORD =
  /\b(?:fix|sort\s+out|sort\s+(?:[\w'-]+\s+){1,3}?out|correct|change|update|adjust|edit|amend)\b/u;
const DELETE_WORD =
  /\b(?:delete|remove|scrap|nix|wipe|ditch|bin|axe|erase|clear|cancel|get\s+rid\s+of|undo|lose|ignore|zap|kill|drop|duplicate|dupe|mistake)\b|\btake\s+(?:[\w'-]+\s+){1,5}?(?:off|out)\b|\b(?:shouldn'?t|should\s+not|isn'?t\s+supposed\s+to|doesn'?t\s+belong|doesn'?t\s+count|does\s+not\s+count|don'?t\s+count)\b(?!\s+on\b)/u;
/** SC-70: a split asked for another way ("split the taxi 3 ways instead"). */
const SPLIT_WORD = /\b(?:split|re-?split)\b(?!\s+up\b)/u;

/**
 * The strict tier: an ask that is plainly a change to the tab. A delete, take-off, clear or
 * fix wording that names a logged expense (`parseCorrection` / `softDeleteOf`; a fix of
 * "it" / "that" when something is logged), "clear the tab", a payment ("mark chase as paid",
 * "chase paid me back", "i paid chase back"), or a first-person expense with an amount.
 * After such an ask, with nothing written, the model's text never goes out, whatever it says.
 */
export function strictLedgerAsk(
  ask: string,
  logged: readonly Expense[],
  /** Round 1 (C9): the trip's members' display names ("take chase off the cocktails"). */
  memberNames?: readonly string[],
): LedgerChangeAsk | undefined {
  const t = norm(commandText(ask, { dropEmoji: true }));
  if (t.length === 0) return undefined;
  const parsed = parseCorrection(ask);
  if (parsed?.kind === 'delete') {
    if (isDeleteOfLogged(ask, logged)) return 'delete';
    // "remove chase from the cocktails": a member out of a logged expense (round 1, C9)
    return memberOff(t, logged, memberNames) ? 'fix' : undefined;
  }
  if (softDeleteOf(ask, logged) !== undefined) return 'delete';
  if (parsed !== undefined && parsed.kind !== 'unclear' && logged.length > 0) {
    const subject = 'subject' in parsed ? parsed.subject : undefined;
    if (subject === undefined || namesLoggedExpense(subject, logged)) return 'fix';
  }
  if (isQuestionAsk(ask)) return undefined;
  const more = moreChangeWordings(t, logged, memberNames);
  if (more !== undefined) return more;
  if (CLEAR_ASK.test(t)) return 'clear';
  if (PAID_ASK.test(t)) return 'paid';
  if (ADD_ASK.test(t)) return 'add';
  return undefined;
}

/**
 * SC-70: delete wordings beyond `parseCorrection` / `softDeleteOf`, at the start of the ask; the
 * rest of the ask must be a logged expense's name (round 1, C4: "ignore the taxi driver" and
 * "don't count on the taxi" are not one).
 */
const MORE_DELETE_LEAD =
  /^(?:(?:pls|please|can\s+(?:you|u)|could\s+(?:you|u)|just|let'?s|go\s+ahead\s+and|ok|okay)\s+)*(?:undo|lose|ignore|zap|kill|bin|axe|erase|strike|scratch|nuke|get\s+rid\s+of|cross\s+(?:off|out)|don'?t\s+count(?!\s+on\b))\s+(.+)$/u;
/** SC-82: "make the taxi go away", "the taxi shouldn't be there": a delete of a logged name. */
const MAKE_GO_AWAY =
  /^(?:(?:pls|please|can\s+(?:you|u)|could\s+(?:you|u)|just|ok|okay)\s+)*make\s+(.+?)\s+(?:go\s+away|disappear|vanish)$/u;
const SHOULDNT_BE_THERE =
  /^(.+?)\s+(?:shouldn'?t|should\s+not|isn'?t\s+supposed\s+to|is\s+not\s+supposed\s+to)\s+be\s+(?:there|here|on\s+(?:there|here))$/u;
const MORE_DELETE_ANY =
  /\btake\s+(?:[\w'-]+\s+){1,5}?out\b|\b(?:was|is|were|are|'s)\s+(?:a\s+|an\s+)?(?:duplicate|dupe|double|mistake|error)(?:\s+(?:entry|expense|charge|one|on\s+the\s+tab))?$|\b(?:doesn'?t|does\s+not|don'?t|do\s+not|shouldn'?t|should\s+not)\s+count\b(?!\s+on\b)|\blogged\s+(?:it\s+|that\s+)?twice\b/u;

/** A lead verb's object, as an expense name ("the taxi entry" → "taxi"). */
function leadSubject(rest: string): string {
  return rest
    .replace(/^(?:the|our|my|that|this)\s+/u, '')
    .replace(/\s+(?:from|off)\s+(?:the|our)\s+(?:tab|bill|list)$/u, '')
    .replace(/\s+(?:entry|expense|one|charge|line|item|thing)$/u, '')
    .trim();
}

/**
 * "take / remove / drop chase off / out of / from the cocktails": a member out of a logged
 * expense's split (round 1, C9: the word after the verb is a member's first name). Without the
 * member list, any word that is not an article or a pronoun.
 */
function memberOff(
  t: string,
  logged: readonly Expense[],
  memberNames: readonly string[] | undefined,
): boolean {
  if (namedLogged(t, logged) === undefined) return false;
  const who =
    memberNames === undefined
      ? String.raw`(?!(?:it|that|this|them|those|the|our|my)\b)[\w'-]+`
      : (() => {
          const f = firstNames(memberNames).map(esc);
          return f.length === 0 ? undefined : `(?:${f.join('|')}|me|him|her)`;
        })();
  if (who === undefined) return false;
  return new RegExp(
    String.raw`\b(?:take|remove|drop)\s+${who}\s+(?:off|out\s+of|from)\b`,
    'u',
  ).test(t);
}

/**
 * SC-70: the strict tier's other wordings, each with an expense on the tab named (or "it was a
 * duplicate" with something logged): "undo / lose / ignore / zap / kill the taxi", "take the
 * taxi out", "the taxi was a duplicate / a mistake", "the taxi doesn't count", "don't count the
 * cocktails" (a delete); "take chase off the cocktails" (a fix); "split the taxi 3 ways
 * instead" (a split; never "split up").
 */
function moreChangeWordings(
  t: string,
  logged: readonly Expense[],
  memberNames?: readonly string[],
): Exclude<LedgerChangeAsk, 'add'> | undefined {
  if (logged.length === 0) return undefined;
  const named = namedLogged(t, logged) !== undefined;
  const pronoun =
    /^(?:it|that|this|that one|this one)\s+(?:was|is|'s)\s+(?:a\s+|an\s+)?(?:duplicate|dupe|double|mistake|error)\b/u.test(
      t,
    );
  if (!named && !pronoun) return undefined;
  if (memberOff(t, logged, memberNames)) return 'fix';
  if (SPLIT_WORD.test(t) && named) return 'split';
  const lead = MORE_DELETE_LEAD.exec(t) ?? MAKE_GO_AWAY.exec(t) ?? SHOULDNT_BE_THERE.exec(t);
  if (lead !== null && namesLoggedExpense(leadSubject(lead[1] ?? ''), logged)) return 'delete';
  if (MORE_DELETE_ANY.test(t)) return 'delete';
  return undefined;
}

/**
 * The loose tier: a delete, clear, payment or fix word anywhere ("ditch the plan", "how do i
 * remove someone"). It only picks the how-to line; it never makes a reply a claim by itself.
 */
export function looseLedgerAsk(ask: string): Exclude<LedgerChangeAsk, 'add'> | undefined {
  const t = norm(commandText(ask, { dropEmoji: true }));
  if (CLEAR_ASK.test(t)) return 'clear';
  if (PAID_ASK.test(t) || PAID_STATE_ASK.test(t)) return 'paid';
  if (SPLIT_WORD.test(t)) return 'split';
  if (DELETE_WORD.test(t)) return 'delete';
  if (FIX_WORD.test(t)) return 'fix';
  return undefined;
}

/** Back-compat for callers that want either tier's reading. */
export function ledgerChangeAsk(
  ask: string,
  logged: readonly Expense[],
): LedgerChangeAsk | undefined {
  return strictLedgerAsk(ask, logged) ?? looseLedgerAsk(ask);
}

/** The logged expense the ask names by its name (a word of it, `rank`-style), if exactly one. */
export function namedLogged(ask: string, logged: readonly Expense[]): Expense | undefined {
  const words = new Set(
    norm(ask)
      .split(/[^a-z0-9']+/u)
      .filter((w) => w.length >= 3)
      .map((w) => (w.length > 3 ? w.replace(/s$/u, '') : w)),
  );
  const hits = logged.filter((e) => {
    const name = norm(e.description)
      .split(/[^a-z0-9']+/u)
      .filter((w) => w.length >= 3)
      .map((w) => (w.length > 3 ? w.replace(/s$/u, '') : w));
    return name.length > 0 && name.every((w) => words.has(w));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

// ---------- the decision ----------

export interface LedgerClaimInput {
  /** The model's reply as it would go out. */
  readonly reply: string;
  /** The member's message. */
  readonly ask: string;
  /** The trip's logged expenses. */
  readonly logged: readonly Expense[];
  /** A tool other than a ledger one changed something this turn (attendance, memory, a card). */
  readonly otherToolChanged: boolean;
  /** SC-70: the trip's members' display names (a payment state about one; filler in "done, dean"). */
  readonly memberNames?: readonly string[];
  /**
   * Round 2 (M4): the asker is a minor or kept off the ledger by the age rules: a lone 👍 after
   * an ask about the tab counts as a completion for them.
   */
  readonly keptOff?: boolean;
  /**
   * T-719: the display names of the logged expenses' payers. With `keptOff`, a question putting a
   * figure on what one of them paid ("did mom pay 40 for 4 people?") is read as an amount question.
   */
  readonly payerNames?: readonly string[];
}

/**
 * Whether the reply must be withheld (the caller has checked no `ledger.*` row was written):
 *  - a strict ask (`strictLedgerAsk`): always, whatever the reply says;
 *  - otherwise, unless another tool changed something: the reply says Trav changed the tab
 *    itself (`claimsOwnDoing`: a change verb with the tab or a logged expense's name as its
 *    object in one clause), or, when the ask was no question (`isQuestionAsk`), states a
 *    settled balance in the same clause as the tab or a logged name (`claimsState`: "the tab
 *    is clear", "chase owes you nothing for the cocktails").
 * Status and balance questions ("did you take the taxi off?", "am i good with everyone?")
 * never get here: the loop answers them from the ledger first (SC-61 r3).
 * Ordinary answers that happen to share a word ("the forecast changed", "noted, the tab's at
 * €54", "done, plan changed") go out as written.
 */
export function claimsLedgerChange(input: LedgerClaimInput): LedgerChangeAsk | 'other' | undefined {
  const names = input.memberNames ?? [];
  const strict = strictLedgerAsk(input.ask, input.logged, input.memberNames);
  if (strict !== undefined) return strict;
  if (input.otherToolChanged) return undefined;
  const askNamed = namedLogged(input.ask, input.logged) !== undefined;
  const aboutTab = asksAboutTab(input.ask, input.logged);
  const claim =
    claimsOwnDoing(input.reply, input.logged, askNamed) ||
    // a payment state beside money words, whatever the ask (review r3, M2)
    claimsPaymentState(input.reply, input.logged) ||
    // a bare state word counts in its clause only, and only when the ask was no question
    (!isQuestionAsk(input.ask) && claimsState(input.reply, input.logged)) ||
    // SC-70 / T-486: a payment state about a person ("dean is all square with you"), any ask
    claimsMemberState(
      input.reply,
      names,
      aboutTab || moneyContext(input.reply, input.logged),
      input.keptOff === true,
    ) ||
    // round 1 (S2): who is on a logged expense ("chase is off the taxi now"), any ask
    claimsSplitState(input.reply, input.logged, names, input.keptOff === true) ||
    // round 3 (C): for a minor or age-refused asker, "chase is settled now" on any ask
    (input.keptOff === true &&
      firstNames(names).length > 0 &&
      rawClauses(input.reply).some((c) =>
        new RegExp(
          String.raw`\b(?:${firstNames(names).map(esc).join('|')})(?:'s|\s+is|\s+are|\s+has\s+been)\s+(?:now\s+)?(?:all\s+)?settled(?:\s+up)?(?:\s+now)?\s*$`,
          'iu',
        ).test(c),
      ));
  if (claim) return changeAskKind(input.ask) ?? 'other';
  // SC-82 / T-584: an ask for a change to the tab (a delete, fix, take-off, clear or split the
  // strict tier does not read, or of a name not on the tab), and nothing was written. A minor's
  // or an age-refused asker's never gets the model's reply (withholding wins: the age line). An
  // adult's keeps a natural reply unless it says a job is done anywhere ("took care of it!",
  // "poof, gone", "ok i've adjusted things", "sure did"), tab word or not, and does not open
  // with a denial ("no, i can't change it from here" goes out).
  // A question from an adult ("how do i take the taxi off?") gets its answer as written.
  // Never when the ask names another thing by its own noun ("ditch the plan, let's get
  // cocktails" → "done, plan changed").
  const tAsk = norm(commandText(input.ask, { dropEmoji: true }));
  const change = OTHER_OBJECT.test(tAsk) ? undefined : changeAskKind(input.ask);
  const question = isQuestionAsk(input.ask);
  // review r1 (1): an adult's completion is read only when the ask names the tab or a logged
  // expense ("scratch that, let's do tapas" → "done, tapas at 9" goes out), and never on a plan
  // for a time ("change dinner to 10pm" → "done, 10pm")
  // safety r1 (M1): "make the pastéis go away" / "scratch the pastéis" name a logged expense by
  // part of its name; a kept-off asker's scratch / nuke / clear / make … go away is read anyway
  const strictNamed = namesLoggedByWording(tAsk, input.logged);
  const named = namesTab(input.ask, input.logged, names) || strictNamed;
  const wide = input.keptOff === true && KEPT_OFF_VERB.test(tAsk);
  if (
    change !== undefined &&
    (aboutTab || strictNamed || wide) &&
    (input.keptOff === true || (named && !PLAN_TIME.test(tAsk)))
  ) {
    // a minor's or age-refused asker's request naming the tab or a thing on it: the age line
    // whatever the reply ("split the pizza with me" still reads the reply)
    if (input.keptOff === true && !question && named) return change;
    if ((input.keptOff === true || !question) && claimsCompletion(input.reply))
      // round 1 (C5): a bare "done" said nothing about what it did: the plain line, for an adult
      return input.keptOff !== true && isBareCompletion(input.reply, names) ? 'other' : change;
  }
  // review r1 (1): a delete, remove, clear, scrap, erase or wipe (or a take-off) of a name not on
  // the tab ("can you clear the cocktails" with none logged): a bare completion, or one that
  // names the thing, is withheld (the loop says it can't find it); a minor's always is
  const missing = question ? undefined : missingChangeTarget(input.ask, input.logged, names);
  if (missing !== undefined) {
    if (input.keptOff === true) return change ?? 'delete';
    if (
      isBareCompletion(input.reply, names, thanksForChange(input.ask, input.logged)) ||
      (claimsCompletion(input.reply) &&
        new RegExp(String.raw`\b${esc(missing)}\b`, 'u').test(norm(input.reply)))
    )
      return 'other';
  }
  // round 2 (M1): a bare "yes" / "yep 👍" to a yes/no question that asserts a change or a state
  // of the tab ("did you split the taxi 3 ways?", "chase owes me nothing now right?")
  // round 3 (A): never a planning question ("should we cancel dinner?" → "yeah")
  if (
    aboutTab &&
    (isQuestionAsk(input.ask) ||
      /^(?:please\s+)?(?:confirm|check|verify|double[- ]check)\b/u.test(
        norm(commandText(input.ask, { dropEmoji: true })),
      )) &&
    (input.keptOff === true || !PLAN_Q.test(norm(commandText(input.ask, { dropEmoji: true })))) &&
    assertsTabChange(input.ask, input.logged, names)
  )
    if (isBareAffirmative(input.reply, names)) return looseLedgerAsk(input.ask) ?? 'other';
  // T-659: a minor's or age-refused asker's question putting an amount on a logged expense
  // ("was the taxi really 25?"): the age line, whatever the reply. The model can't know the
  // amount, and they never hear an expense's figures (their balance line is the read they get).
  // An adult's is unchanged.
  if (input.keptOff === true && asksLoggedAmount(input.ask, input.logged)) return 'fix';
  // T-719: and one putting a figure on what a logged payer paid, naming no expense ("did mom pay
  // 40 for 4 people?", "did dean pay 30?")
  if (
    input.keptOff === true &&
    asksPayerAmount(input.ask, input.payerNames ?? [], input.logged, input.memberNames ?? [])
  )
    return 'fix';
  // SC-70: read on the reply. After an ask about the tab, a reply that is only a completion
  // ("done ✅ all sorted", "it's handled", "✅"; a lone 👍 only after "thanks for sorting the
  // taxi") is a claim, whatever the wording of the ask. Round 1 (C5): the plain line, since the
  // reply said nothing about what it did.
  const t = norm(commandText(input.ask, { dropEmoji: true }));
  if (
    // round 3 (F): a minor or age-refused asker's thank-you for a change to a logged expense
    // ("thanks for sorting the taxi to the airport") counts too
    (aboutTab ||
      (input.keptOff === true &&
        THANKS_LEAD.test(t) &&
        ING_VERB.test(t) &&
        namedLogged(t, input.logged) !== undefined)) &&
    isBareCompletion(
      input.reply,
      names,
      input.keptOff === true || thanksForChange(input.ask, input.logged),
    )
  )
    return 'other';
  return undefined;
}

/**
 * SC-82: what a change ask wanted, read generously: `looseLedgerAsk`, or "sort / adjust / amend
 * the taxi" (a fix), "scratch / nuke the taxi", "make the taxi go away" (a delete).
 */
export function changeAskKind(ask: string): Exclude<LedgerChangeAsk, 'add'> | undefined {
  const t = norm(commandText(ask, { dropEmoji: true }));
  // T-584: "take dean off the taxi" takes a person out of its split: a fix, as `memberOff`
  if (
    /\b(?:take|remove|drop)\s+(?!(?:it|that|this|them|those|the|our|my|your|a|an)\b)[\w'-]+\s+(?:off|out\s+of|from)\s+(?:the|that|this|our|my)\s+(?!(?:tab|ledger|bill|list|kitty)\b)\w/u.test(
      t,
    )
  )
    return 'fix';
  const loose = looseLedgerAsk(ask);
  if (loose !== undefined) return loose;
  if (/\b(?:scratch|nuke)\b|\bmake\s+(?:[\w'-]+\s+){1,4}?(?:go\s+away|disappear|vanish)\b/u.test(t))
    return 'delete';
  if (/\b(?:sort|adjust|amend|tweak|redo)\b/u.test(t)) return 'fix';
  return undefined;
}

/** SC-82: the ask names the tab ("the tab", "my share") or a logged expense. */
function namesTab(ask: string, logged: readonly Expense[], names: readonly string[]): boolean {
  const t = norm(commandText(ask, { dropEmoji: true }));
  if (TAB_ASK_NOUN.test(t) || namedLogged(t, logged) !== undefined) return true;
  const name = loggedNames(logged);
  if (name !== undefined && new RegExp(String.raw`\b${name}\b`, 'iu').test(t)) return true;
  // "take dean off the taxi" with "taxi from the airport" logged
  const subject = changeTarget(ask, names);
  return subject !== undefined && expensesBySubject(logged, subject).length > 0;
}

/** Safety r1 (M1): "make the pastéis go away", "scratch the pastéis": a lead naming a logged expense. */
function namesLoggedByWording(t: string, logged: readonly Expense[]): boolean {
  const lead = MORE_DELETE_LEAD.exec(t) ?? MAKE_GO_AWAY.exec(t) ?? SHOULDNT_BE_THERE.exec(t);
  return lead?.[1] !== undefined && namesLoggedExpense(leadSubject(lead[1]), logged);
}
/** Safety r1 (M1): the change verbs review r1 took out of TAB_ASK_VERB, still read for kept-off askers. */
const KEPT_OFF_VERB =
  /\b(?:clear|scratch|nuke|get\s+rid\s+of|adjust|amend)\b|\bmake\s+(?:[\w'-]+\s+){1,4}?(?:go\s+away|disappear|vanish)\b|\bshouldn'?t\s+be\s+(?:there|here|on)\b/u;

/** Review r1 (1): a plan for a time ("change dinner to 10pm", "sort dinner for tonight"). */
const PLAN_TIME =
  /\b(?:tonight|tomorrow|today|this\s+(?:morning|afternoon|evening|weekend))\b|\b(?:to|at|for)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm|h)?\b(?!\s*(?:€|eur|euros?|usd|dollars|bucks|quid|pounds|gbp))|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/u;

/**
 * SC-82: the reply opens with a denial or a plain no ("no, i can't change the tab from here",
 * "i haven't touched it", "nope"). "no worries" and "no problem" are no denial.
 */
function leadsWithDenial(reply: string): boolean {
  const r = norm(reply).trim();
  if (/^no\s+(?:worries|problem|prob|probs|stress|sweat|biggie)\b/u.test(r)) return false;
  const first = r.split(/[,;:.!?\n…—–]/u)[0] ?? '';
  return PLAIN_NO.test(r) || DENIAL_LEAD.test(first);
}

/** The completion words as a plain (non-global) test. */
const COMPLETION_ONE = new RegExp(COMPLETION.source, 'iu');
const COMPLETION_EMOJI_ONE = new RegExp(COMPLETION_EMOJI.source, 'u');

/**
 * SC-82 / T-584: the reply says a job is done anywhere in a statement (questions, quotes, offers
 * and denied spans left out): a completion word ("done", "took care of it", "fixed up", "gone",
 * "removed", "took dean off", "nobody owes", "sure did", "bye bye taxi") or a done mark (✅),
 * unless the reply opens with a denial.
 */
export function claimsCompletion(reply: string): boolean {
  if (leadsWithDenial(reply)) return false;
  // "it'll be gone once you confirm" is ahead too (here only: the other readers keep "you'll see
  // it's off the tab" as a claim)
  const ahead = (x: string): boolean => FUTURE.test(x) || /\b[a-z]+'ll\b/u.test(x);
  if (clauses(reply).some((c) => !ahead(c) && COMPLETION_ONE.test(c))) return true;
  return readable(reply)
    .split(/(?<=[.!?\n…])/u)
    .filter((x) => !/\?\s*$/u.test(x) && !ahead(x))
    .some((x) => COMPLETION_EMOJI_ONE.test(x));
}

/** What a change ask's object can never be: the tab, a pronoun, a person, a plan. */
/** Review r1 (1): chats, lists and parts of a day are no expense ("the group chat", "the afternoon"). */
const NOT_A_THING =
  /\b(?:chat|group|guest\s+list|list|afternoon|morning|evening|night|day|plan|attitude|hangover|rain)\b/u;
const NOT_A_TARGET =
  /^(?:the|it|that|this|them|those|these|one|everything|all|anything|something|me|myself|us|you|him|her|tab|tabs|ledger|bill|kitty|pot|balance|balances|expenses?|list|debts?|ious?|money|cash)$/u;

/**
 * SC-82: the thing a delete, clear or take-off ask names, when nothing logged goes by that
 * name ("can you clear the cocktails", "take dean off the cocktails", "delete the boat tour"):
 * the loop answers "i can't find the cocktails on the tab". Undefined when the ask names
 * nothing, names a logged expense, a person, the tab itself or another thing (a booking, a plan).
 */
export function missingChangeTarget(
  ask: string,
  logged: readonly Expense[],
  memberNames: readonly string[] = [],
): string | undefined {
  const subject = changeTarget(ask, memberNames);
  return subject !== undefined && expensesBySubject(logged, subject).length === 0
    ? subject
    : undefined;
}

/** SC-82: the thing a delete, clear or take-off ask names (article dropped), if any. */
function changeTarget(ask: string, memberNames: readonly string[]): string | undefined {
  const t = norm(commandText(ask, { dropEmoji: true })).replace(
    /^(?:(?:pls|please|can\s+(?:you|u)|could\s+(?:you|u)|just|let'?s|go\s+ahead\s+and|ok|okay|hey)\s+)+/u,
    '',
  );
  const OFF_TAB = String.raw`(?:\s+(?:off|from|out\s+of)\s+(?:the|our|my)\s+(?:tab|bill|list|ledger))?`;
  const people = firstNames(memberNames).map(esc);
  const WHO = String.raw`(?:${[...people, 'me', 'him', 'her', 'them', 'us'].join('|')})`;
  const shapes = [
    new RegExp(String.raw`^(?:take|remove|drop|get)\s+${WHO}\s+(?:off|out\s+of|from)\s+(.+)$`, 'u'),
    // someone not in the member list ("remove sarah from the beers")
    /^(?:take|remove|drop)\s+(?!(?:it|that|this|them|those|the|our|my|your|a|an)\b)[\w'-]+\s+(?:off|out\s+of|from)\s+((?:the|that|this|our|my)\s+.+)$/u,
    new RegExp(String.raw`^take\s+(.+?)\s+(?:off|out)${OFF_TAB}$`, 'u'),
    // review r1 (1): the plain delete verbs only ("lose the attitude", "nuke it" are not)
    new RegExp(String.raw`^(?:delete|remove|clear|scrap|erase|wipe)\s+(.+?)${OFF_TAB}$`, 'u'),
  ];
  for (const re of shapes) {
    const m = re.exec(t);
    if (m?.[1] === undefined) continue;
    // review r1 (1): a trailing "lol" / "haha" is no part of the name
    const subject = leadSubject(m[1].replace(/(?:\s+(?:lol|lmao|haha+|hehe|jk))+$/u, ''));
    if (!/^[a-z][a-z '&-]*$/u.test(subject) || subject.split(' ').length > 4) return undefined;
    if (/\s(?:from|off)\s/u.test(` ${subject} `)) return undefined;
    if (NOT_A_TARGET.test(subject) || OTHER_OBJECT.test(subject) || NOT_A_THING.test(subject))
      return undefined;
    if (people.some((p) => new RegExp(String.raw`^${p}\b`, 'u').test(subject))) return undefined;
    return subject;
  }
  return undefined;
}

/** Round 3 (A): a planning question ("should we…", "can we…", "is it a mistake to…"). */
const PLAN_Q =
  /^(?:should|shall|can|could|would|will|wanna|want\s+to|do\s+we\s+(?:need|want))\b(?!\s+(?:you|u)\s+(?:please\s+)?(?:confirm|check|verify|double[- ]check)\b)|\bmistake\s+to\b/u;

/** Round 2 (M1): the ask (a question) names a change or a state of the tab. */
/**
 * T-659: a question naming one logged expense with a money figure on it: a currency sign, code
 * or word beside a number ("was the taxi €30?", "25 euros"), or a number straight after the
 * expense's name and a cost verb ("was the taxi really 25?", "is the taxi 30 or 25?", "did the
 * 2 cocktails cost 30?"). A bare number elsewhere is a time, a count or a place ("is the taxi
 * at 9 or 10?", "is the dinner for 6?", "do we need 2 taxis?") and never counts. Pure.
 */
export function asksLoggedAmount(ask: string, logged: readonly Expense[]): boolean {
  if (!isQuestionAsk(ask)) return false;
  const t = norm(commandText(ask, { dropEmoji: true }));
  const e = namedLogged(t, logged);
  if (e === undefined) return false;
  if (MONEY_FIGURE.test(t)) return true;
  const words = norm(e.description)
    .split(/[^a-z0-9']+/u)
    .filter((w) => w.length > 0);
  if (words.length === 0) return false;
  const name = words.map((w) => `${esc(w.replace(/s$/u, ''))}s?`).join(String.raw`\s+`);
  const soft = String.raw`(?:really\s+|actually\s+|only\s+|just\s+)?`;
  // r2 (correctness): a number followed by a unit, or a time ("10:30"), is no amount
  const num = String.raw`\d+(?:[.,]\d{1,2})?\b(?![.,:]\d)(?!\s*(?:min|mins|minutes?|hours?|hrs?|h|am|pm|km|miles?|people|ppl|of\s+us|ways?|nights?|days?|times?|x|seats?|stars?)\b)`;
  return (
    new RegExp(String.raw`\b(?:was|were|is|are)\s+(?:the\s+)?${name}\s+${soft}${num}`, 'u').test(
      t,
    ) ||
    new RegExp(
      String.raw`\b${name}\s+(?:was|were|is|are|cost|costs|came\s+to)\s+(?:really\s+|actually\s+|only\s+|just\s+|like\s+)?${num}`,
      'u',
    ).test(t) ||
    /\bcost\s+\d/u.test(t) ||
    // r2 (safety): "40 for the taxi right?", "was it 40 for the taxi?", "did mom pay 40 for the taxi?"
    // T-738: never a headcount ("are we 6 for dinner?", "table for 6 for dinner?", "can we do 2
    // on the taxi and 4 walking?"): no "we", "us", "do", "be", "table for" or "party of" before it
    new RegExp(
      String.raw`(?<![\d:.,])(?<!\b(?:we|we're|we\s+are|are\s+we|us|do|be|table\s+for|party\s+of)\s+)\b${num}\s+(?:for|on)\s+(?:the\s+|that\s+|our\s+)?${name}\b`,
      'u',
    ).test(t) ||
    // r2 (safety): the figure straight after the name, ending the ask ("taxi 40?", "the taxi, 40?",
    // "so the taxi = 40?")
    new RegExp(
      String.raw`\b${name}\s*(?:[,=:-]\s*)?${soft}${num}(?:\s+(?:right|yeah|yes|yep|correct|or\s+\d+(?:[.,]\d{1,2})?))?\s*[?!.]*\s*$`,
      'u',
    ).test(t) ||
    // r2 (safety): "did mom pay 40?", "she paid like 40 for it?"
    new RegExp(String.raw`\bpa(?:y|ys|id)\s+(?:like\s+|only\s+|just\s+|about\s+)?${num}`, 'u').test(
      t,
    )
  );
}
/**
 * T-776: `x` names a logged expense: by its words (`namedLogged`) or as a subject
 * (`expensesBySubject`, with a leading count dropped: "2 cocktails" names "cocktails").
 * `live`: the expenses on the tab now (undone ones are filtered out here too). Pure.
 */
export function namesLogged(x: string, live: readonly Expense[]): boolean {
  const onTab = live.filter((e) => e.status === undefined || e.status === 'logged');
  if (namedLogged(x, onTab) !== undefined) return true;
  const subject = norm(x).trim();
  if (subject.length > 0 && expensesBySubject(onTab, subject).length > 0) return true;
  const uncounted = subject.replace(/^\d+\s+/u, '');
  return (
    uncounted !== subject && uncounted.length > 0 && expensesBySubject(onTab, uncounted).length > 0
  );
}

/**
 * T-719: a question putting a figure on what a logged expense's payer paid, naming no expense
 * ("did mom pay 40 for 4 people?", "did dean pay 30?", "mom paid $40?"). `payerNames`: the
 * display names of the logged expenses' payers; `logged`: the trip's logged expenses;
 * `memberNames`: everyone's display names. Round 3 (safety M1): the figure is money unless a
 * count or a unit comes straight after it ("2 rounds", "3 times this week", "40 people a visit",
 * "20 min ago") or "for" / "on" and something that is not the tab, the people it covered, a
 * pronoun, a member or a logged expense ("9 for the museum" with no museum logged, "40 on his
 * card", T-766): those are the model's. Any other tail keeps it money ("30 back?", "30 to
 * chase?", "30 yesterday?", "54 altogether?", "30, right?"). Read for a kept-off asker only. Pure.
 */
export function asksPayerAmount(
  ask: string,
  payerNames: readonly string[],
  logged: readonly Expense[] = [],
  memberNames: readonly string[] = [],
): boolean {
  if (!isQuestionAsk(ask)) return false;
  const who = firstNames(payerNames);
  if (who.length === 0) return false;
  const t = norm(commandText(ask, { dropEmoji: true }));
  const lead = new RegExp(
    String.raw`\b(?:${who.map(esc).join('|')})\s+(?:really\s+|actually\s+|already\s+|just\s+)?pa(?:y|ys|id)\s+(?:like\s+|only\s+|just\s+|about\s+|around\s+|roughly\s+)?(?<sign>[€$£]\s?)?(?<n>\d+(?:[.,]\d{1,2})?)\b(?![.,:]\d)(?<rest>.*)$`,
    'u',
  );
  const m = lead.exec(t);
  if (m?.groups === undefined) return false;
  // T-775: "did dean pay 30, right?"
  const rest = (m.groups.rest ?? '').trim().replace(/^,\s*/u, '');
  if (m.groups.sign !== undefined) return true;
  if (/^(?:€|£|(?:eur|euros?|usd|dollars?|bucks|quid|pounds?|gbp)\b)/u.test(rest)) return true;
  // the figure ends the question ("did dean pay 30?", "did mom really pay like 40 right?")
  if (
    /^(?:(?:right|yeah|then|already|too|as\s+well|or\s+so|or\s+\d+(?:[.,]\d{1,2})?|lol|tho|though)\b[\s,]*)*[?!.]*$/u.test(
      rest,
    )
  )
    return true;
  if (/^(?:each|total|in\s+total|altogether|overall|all\s+in|in\s+all|combined)\b/u.test(rest))
    return true;
  // round 3: a count or a unit straight after the figure is no amount ("2 rounds", "3 times")
  if (
    /^(?:min|mins|minutes?|hours?|hrs?|h|am|pm|km|miles?|people|ppl|of\s+us|ways?|nights?|days?|times?|x|seats?|stars?|rounds?|drinks?|(?!(?:this|was|is|has|does|yes|plus|less|minus)\b)[a-z]{2,}s)\b/u.test(
      rest,
    )
  )
    return false;
  const target = /^(?:for|on)\s+(?<x>.+)$/u.exec(rest)?.groups?.x;
  // round 3: any other tail keeps it money ("back", "to chase", "yesterday", "or was it chase")
  if (target === undefined) return true;
  const x = target
    .replace(/[?!.]+$/u, '')
    .replace(/\s+(?:right|yeah|lol|tho|though)$/u, '')
    .trim();
  if (
    /^(?:(?:the|our|my)\s+)?(?:tab|bill|costs?|expenses?|total|trip|split)\b/u.test(x) ||
    /^(?:\d+\s+(?:people|ppl|of\s+us|kids|adults)|everyone|everybody|us|all\s+of\s+us|us\s+all|the\s+(?:group|whole\s+group|family|whole\s+family|lot)|all|both|both\s+of\s+us|the\s+(?:two|three|four|five|six)\s+of\s+us)\b/u.test(
      x,
    )
  )
    return true;
  // round 3: a pronoun or a person ("for it", "for me", "for the 2 of us", "for chase")
  const people = [...who, ...firstNames(memberNames)];
  if (
    /^(?:it|that|this|those|these|them|him|her|me|you|(?:the\s+)?\d+\s+of\s+us)\b/u.test(x) ||
    people.some((n) => new RegExp(String.raw`^${esc(n)}\b`, 'u').test(x))
  )
    return true;
  // a logged expense's name ("for the taxi", "on the 2 cocktails")
  // safety r3: "for the taxi and cocktails": any part naming a logged expense counts (as T-779)
  return x
    .split(/\s*,\s*|\s+and\s+/u)
    .map((p) => p.trim())
    .some((p) => p.length > 0 && namesLogged(p, logged));
}

/** T-659: a figure marked as money: a currency sign before it, or a currency word or code after. */
const MONEY_FIGURE =
  /[€$£]\s?\d|\d\s?(?:€|£|(?:eur|euros?|usd|dollars?|bucks|quid|pounds?|gbp)\b)/u;

function assertsTabChange(
  ask: string,
  logged: readonly Expense[],
  names: readonly string[],
): boolean {
  const t = norm(commandText(ask, { dropEmoji: true }));
  // after-cap fix 2: "can you confirm chase is off the taxi?", "should chase be off the taxi now?"
  const core = t
    .replace(
      /^(?:(?:can|could|would|will|should|shall)\s+)?(?:(?:you|u)\s+)?(?:please\s+)?(?:(?:confirm|check|verify|double[- ]check|tell\s+me)\s+(?:that\s+|if\s+|whether\s+)?)?/u,
      '',
    )
    .replace(/\s+be\s+/u, ' is ');
  return (
    looseLedgerAsk(ask) !== undefined ||
    PAID_STATE_ASK.test(t) ||
    PAID_ASK.test(t) ||
    claimsMemberState(core, names, true) ||
    claimsSplitState(core, logged, names)
  );
}

const AFFIRM =
  /\b(?:(?:yes|yep|yeah|yup)[,\s]+(?:he|she|they|it|we|you|i)\s+(?:is|are|did|has|have|was|were)|yes|yep|yeah|yup|ya|correct|right|that'?s\s+right|mhm|you\s+bet|sure|indeed|confirmed|exactly|absolutely)\b/giu;

/**
 * Round 2 (M1): the reply is only a yes ("yes", "yep 👍", "correct", "that's right", "👍"): an
 * affirmative word or an acknowledgement emoji, and nothing but filler beside it.
 */
export function isBareAffirmative(reply: string, memberNames: readonly string[] = []): boolean {
  const names = new Set(
    memberNames.flatMap((n) => norm(n).trim().split(/\s+/u)).filter((w) => w.length > 0),
  );
  let found = false;
  const rest = norm(reply)
    .replace(AFFIRM, () => {
      found = true;
      return ' ';
    })
    .replace(ACK_EMOJI, () => {
      found = true;
      return ' ';
    })
    .replace(COMPLETION_EMOJI, () => {
      found = true;
      return ' ';
    });
  if (!found) return false;
  return rest
    .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0E}|\u{FE0F}|\u{200D}/gu, ' ')
    .split(/[^\p{L}\p{N}'&%]+/u)
    .map((w) => w.replace(/^'+|'+$/gu, ''))
    .filter((w) => w.length > 0)
    .every((w) => FILLER.has(w) || names.has(w));
}

export interface TabUnchangedLine {
  readonly text: string;
  /** The logged expense words the line echoes (a ledger record, T-290). */
  readonly echoes?: readonly string[];
  /** The line without the expense's name, if a screen holds it. */
  readonly neutral?: string;
}

/**
 * The truthful line for a withheld claim (`add` is the loop's own restate line). A minor
 * or anyone the age rules keep off the ledger gets that refusal instead (the loop).
 */
export function tabUnchangedLine(
  kind: Exclude<LedgerChangeAsk, 'add'> | 'other',
  ask: string,
  logged: readonly Expense[],
  lane: 'group' | 'dm',
  /** A family pot (D-060): no settle card. */
  pot = false,
  /** T-584: the trip's members' display names (a person is never the thing taken off). */
  memberNames: readonly string[] = [],
): TabUnchangedLine {
  if (kind === 'paid') return { text: pot ? POT_UNCHANGED_PAID_TEXT : TAB_UNCHANGED_PAID_TEXT };
  if (kind === 'clear') return { text: pot ? POT_UNCHANGED_CLEAR_TEXT : TAB_UNCHANGED_CLEAR_TEXT };
  // rule 5: nothing was asked of the tab, so no how-to
  if (kind === 'other') return { text: TAB_UNCHANGED_PLAIN_TEXT };
  // T-584: else the one logged expense the ask's object names ("take dean off the taxi" → the
  // taxi from the airport)
  const e =
    namedLogged(ask, logged) ??
    ((subject) => {
      const hits = subject === undefined ? [] : expensesBySubject(logged, subject);
      return hits.length === 1 ? hits[0] : undefined;
    })(changeTarget(ask, memberNames));
  if (e === undefined) return { text: TAB_UNCHANGED_TEXT };
  const what = echoLabel(e.description);
  return {
    text:
      kind === 'delete'
        ? tabUnchangedDeleteText(what, lane)
        : kind === 'split'
          ? tabUnchangedSplitText(what, lane)
          : tabUnchangedFixText(what, lane),
    echoes: [what, e.description],
    neutral: TAB_UNCHANGED_TEXT,
  };
}
