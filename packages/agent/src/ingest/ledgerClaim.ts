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
import { commandText } from '../settings/parse.js';
import { isDeleteOfLogged, parseCorrection, softDeleteOf } from './correction.js';

/** What the ask wanted done to the tab, if it asked for a change. */
export type LedgerChangeAsk = 'clear' | 'paid' | 'delete' | 'fix' | 'add';

/** Nothing changed; the generic how-to (names nothing). */
export const TAB_UNCHANGED_TEXT =
  'i didn\'t change the tab. to take one off, say "@trav delete" and its name, or reply undo on its logged line';
/** "mark chase as paid", "chase paid me back": payments clear on the settle card. */
export const TAB_UNCHANGED_PAID_TEXT =
  "i didn't change the tab. a payment clears on the settle card: whoever paid taps Sent, whoever got it taps Got it";
/** "clear the tab": one at a time, or square up. */
export const TAB_UNCHANGED_CLEAR_TEXT =
  'i didn\'t change the tab. to take one off, say "@trav delete" and its name. to square up, say "@trav settle up"';

/** Nothing changed; how to take `what` (a logged expense's label) off. */
export function tabUnchangedDeleteText(what: string, lane: 'group' | 'dm'): string {
  return `i didn't change the tab. to take the ${what} off, say "@trav delete the ${what}"${lane === 'dm' ? ' in the group' : ''}`;
}

/** Nothing changed; how to fix or take off `what` (a logged expense's label). */
export function tabUnchangedFixText(what: string, lane: 'group' | 'dm'): string {
  return `i didn't change the tab. to fix the ${what}, say "@trav the ${what} was" and the right amount${lane === 'dm' ? ' in the group' : ''}. to take it off, "@trav delete the ${what}"`;
}

// ---------- reading the reply ----------

/** What a reply says it did to the tab (past tense, or "done"). */
const CLAIM = new RegExp(
  [
    String.raw`\b(?:all\s+)?done\b`,
    String.raw`\b(?:took|taken|knocked|knocking|taking)\b(?:\s+[\w'’€$£.,-]+){0,5}?\s+off\b`,
    String.raw`\b(?:it|that|they|those|this|the\s+[\w'’ -]{1,40}?)(?:'s|’s|\s+is|\s+are|'re|’re)\s+(?:now\s+)?off\b`,
    String.raw`\boff\s+the\s+(?:tab|bill|list|ledger)\b`,
    String.raw`\b(?:removed|deleted|scrapped|nixed|wiped|cleared|zeroed|reset|fixed|changed|updated|edited|corrected|adjusted|amended|marked|settled|squared|cancell?ed|undone|noted|recorded)\b`,
    String.raw`\bgot\s+rid\s+of\b`,
    String.raw`\b(?:all|now)\s+(?:square|even|settled|clear)\b`,
    String.raw`\b(?:square|even|settled)\s+now\b`,
  ].join('|'),
  'iu',
);

/** Spans that deny a change ("i haven't changed the tab", "nothing changed"): not a claim. */
const DENIAL = new RegExp(
  [
    String.raw`\b(?:haven'?t|have\s+not|hasn'?t|has\s+not|didn'?t|did\s+not|can'?t|cannot|can\s+not|couldn'?t|could\s+not|won'?t|will\s+not|wouldn'?t|not|never|isn'?t|aren'?t|wasn'?t|weren'?t)\b(?:\s+(?:yet|been|be|able\s+to|actually|really|just|i|it|that|anything|the\s+tab))*\s+[\w']+`,
    String.raw`\bnothing(?:'s|\s+has|\s+else|\s+was|\s+is)?(?:\s+been)?\s+(?:changed|removed|deleted|marked|cleared|settled|off|done|updated|fixed)\b`,
    String.raw`\bno\s+changes?\b`,
  ].join('|'),
  'giu',
);

/** Ledger words: the reply is about the tab. */
const LEDGER_NOUN =
  /\b(?:tab|tabs|ledger|expenses?|balances?|owes?|owed|owing|paid|payments?|settle(?:d|s|ment|\s+up)?|splits?|bill|iou|kitty|pot|squared?|reimburs\w*|refund\w*)\b/iu;

const norm = (s: string): string => s.replace(/[‘’]/gu, "'").toLowerCase();

/** The reply claims to have done something, once its denials are left out. */
export function claimsDone(reply: string): boolean {
  return CLAIM.test(norm(reply).replace(DENIAL, ' '));
}

/**
 * Trav's own doing, said of itself: "done", "took it off", "it's off the tab", "i've removed",
 * or a line that opens with the verb ("deleted the taxi", "updated the tab"). Not a report of
 * what someone else did ("chase settled up yesterday"): with no tab-change ask, only this counts.
 */
const SELF_CLAIM = new RegExp(
  [
    String.raw`\b(?:all\s+)?done\b`,
    String.raw`\b(?:took|taken|knocked)\b(?:\s+[\w'€$£.,-]+){0,5}?\s+off\b`,
    String.raw`\b(?:it|that|they|those|this)(?:'s|\s+is|\s+are|'re)\s+(?:now\s+)?off\s+the\s+(?:tab|bill|list|ledger)\b`,
    String.raw`\bi(?:'ve|\s+have)?\s+(?:just\s+)?(?:removed|deleted|scrapped|nixed|wiped|cleared|zeroed|reset|fixed|changed|updated|edited|corrected|adjusted|marked|settled|squared|cancell?ed|undone|noted|recorded|got\s+rid\s+of)\b`,
    String.raw`(?:^|[.!\n]\s*)(?:removed|deleted|scrapped|nixed|wiped|cleared|zeroed|reset|fixed|changed|updated|edited|corrected|adjusted|marked|settled|squared|cancell?ed|undone|noted|recorded|got\s+rid\s+of)\b`,
  ].join('|'),
  'iu',
);

/** `claimsDone`, of Trav's own doing (`SELF_CLAIM`). */
export function claimsOwnDoing(reply: string): boolean {
  return SELF_CLAIM.test(norm(reply).replace(DENIAL, ' ').trim());
}

/** The reply talks about the tab. */
export function mentionsLedger(reply: string): boolean {
  return LEDGER_NOUN.test(norm(reply));
}

// ---------- reading the ask ----------

const CLEAR_ASK =
  /\b(?:clear|wipe|reset|zero|empty|scrap|delete|erase)\s+(?:out\s+)?(?:the|our|my|this|that)\s+(?:whole\s+|entire\s+)?(?:tab|ledger|balances?|bill|expenses|debts?)\b|\bstart\s+(?:the\s+)?tab\s+(?:over|again|fresh)\b|\bclean\s+slate\b/u;
const PAID_ASK =
  /\bmark(?:ed)?\s+(?:[\w'-]+\s+){1,4}?(?:as\s+)?(?:paid|settled|squared?|even|done|clear)\b|\bpaid\s+(?:(?:me|us|him|her|them|you|[\w'-]+)\s+)?back\b|\bpaid\s+(?:up|off|in\s+full)\b|\b(?:has|have|already|just)\s+paid\b|\b(?:we'?re|we\s+are|they'?re|he'?s|she'?s|[\w'-]+\s+(?:is|are))\s+(?:all\s+)?(?:square|even|settled|paid\s+up|good\s+now)\b|\bsent\s+(?:me|you|him|her|them|[\w'-]+)\s+(?:the\s+)?(?:money|cash|€|\$|£)/u;
const DELETE_ASK =
  /\b(?:delete|remove|scrap|nix|wipe|ditch|bin|axe|erase|undo|get\s+rid\s+of)\b|\btake\s+(?:[\w'-]+\s+){1,5}?off\b|\bcancel\b|\b(?:shouldn'?t|should\s+not|isn'?t\s+supposed\s+to|doesn'?t\s+belong)\b/u;
const ADD_ASK =
  /(?:[€$£]\s?\d|\d\s?(?:€|eur|euros?|usd|dollars?|bucks|gbp|pounds?)\b)|\b(?:i|we|he|she|they|[\w'-]+)\s+(?:paid|spent|covered|bought|got)\b[^?]*\d/u;

/**
 * What the ask wanted done to the tab: `clear` ("clear the tab"), `paid` ("mark chase as
 * paid up", "chase paid me back"), `delete`, `fix` (an amount fix or refund the correction
 * reader knows), `add` (an expense with an amount), or undefined (not a ledger change).
 */
export function ledgerChangeAsk(
  ask: string,
  logged: readonly Expense[],
): LedgerChangeAsk | undefined {
  const t = norm(commandText(ask));
  if (t.length === 0) return undefined;
  if (CLEAR_ASK.test(t)) return 'clear';
  if (PAID_ASK.test(t)) return 'paid';
  const parsed = parseCorrection(ask) ?? softDeleteOf(ask, logged);
  if (parsed?.kind === 'delete' || DELETE_ASK.test(t)) return 'delete';
  if (parsed !== undefined) return 'fix';
  if (ADD_ASK.test(t)) return 'add';
  return undefined;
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
}

/**
 * Whether the reply claims a ledger change (the caller has checked nothing was written):
 * it says it did something and it is about the tab, or the ask was a tab change. After a
 * non-ledger tool changed something ("done, added to the plan"), only a tab-change ask
 * makes a "done" a ledger claim.
 */
export function claimsLedgerChange(input: LedgerClaimInput): LedgerChangeAsk | 'other' | undefined {
  if (!claimsDone(input.reply)) return undefined;
  const asked = ledgerChangeAsk(input.ask, input.logged);
  if (input.otherToolChanged) {
    // "@trav remove henry from dinner tonight" + set_attendance: "done" is the attendance.
    // Only an ask that is plainly about the tab makes it a ledger claim.
    const plain =
      asked === 'clear' ||
      asked === 'paid' ||
      (asked === 'delete' && isDeleteOfLogged(input.ask, input.logged)) ||
      (asked === 'fix' && parseCorrection(input.ask)?.kind !== 'delete');
    return plain ? asked : undefined;
  }
  if (asked !== undefined) return asked;
  return mentionsLedger(input.reply) && claimsOwnDoing(input.reply) ? 'other' : undefined;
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
): TabUnchangedLine {
  if (kind === 'paid') return { text: TAB_UNCHANGED_PAID_TEXT };
  if (kind === 'clear') return { text: TAB_UNCHANGED_CLEAR_TEXT };
  const e = namedLogged(ask, logged);
  if (e === undefined) return { text: TAB_UNCHANGED_TEXT };
  const what = echoLabel(e.description);
  return {
    text: kind === 'delete' ? tabUnchangedDeleteText(what, lane) : tabUnchangedFixText(what, lane),
    echoes: [what, e.description],
    neutral: TAB_UNCHANGED_TEXT,
  };
}
