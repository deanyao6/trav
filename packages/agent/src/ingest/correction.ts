/**
 * T-226 r3/r4 (D-060): corrections, refunds and deletes on a family pot, read
 * by rules before any model call, so a fix never lands as a second expense.
 * The guiding rule: when in doubt, ask and change nothing.
 *
 *  - A correction ("@trav actually the taxi was €40", "dinner was 46 actually",
 *    "sorry, dinner was 46", "the taxi should be €40", "change the taxi to
 *    €40", "make the taxi €40", or a reply to a "logged:" line with "it was
 *    €40", "make it €40" or a bare amount) edits the matching expense in place
 *    (`expenses.replace`, `ledger.entry_edited` with before/after and what it
 *    takes to put it back). Trav answers "fixed: taxi €45 → €40 · €40 of
 *    €1,500 so far".
 *  - "<thing> was N" with no correction word, when an expense of that name
 *    was logged the same trip day: one question, "change the €64 dinner to
 *    €46, or a new one?". With no such expense it is a new expense as before.
 *  - A refund ("got a €20 refund for the dinner", "got €20 back on the taxi")
 *    takes the amount off that expense; the whole amount removes it; more is
 *    asked about.
 *  - A delete ("@trav delete the taxi") removes the one expense of exactly
 *    that name. A delete naming no expense is not ours (the privacy, leave and
 *    album commands keep "delete my data", "remove me", "delete the album").
 *  - Every edit, refund and delete is undoable: 👎 or "undo" on Trav's
 *    "fixed:" / "refund:" / "undone:" line, or a bare "@trav undo" while it is
 *    the group's latest ledger change, puts the expense back as it was. The
 *    binding lives in the audit log, so it survives a restart.
 *
 * Which expense: the one the message replies to, else the one whose name
 * matches exactly (after folding), else the one whose name contains the
 * words. Two or more of the same rank, or nothing named and no reply: one
 * question listing them ("which taxi? taxi €40 on Dean, 6pm · taxi €40 on
 * Dad, 9:10am"), and the reply picks one. Only the family pot uses this
 * today: a friends trip keeps its existing flows.
 */
import type {
  AuditEvent,
  Expense,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  Money,
  Stores,
  Trip,
} from '@trav/core';
import {
  convertSplit,
  currencyExponent,
  formatClockTime,
  formatDate,
  formatMoney,
  ledger,
  localDate,
  money,
  parseDecimal,
  parseIso,
  safety,
} from '@trav/core';
import { LIVE_FX_SOURCES } from '@trav/adapters';
import { familyPotFor } from '../balances/pot.js';
import { echoLabel, sanitizeInline } from '../context/groupContext.js';
import { potSoFar } from '../render/expenseConfirm.js';
import { commandText, foldAccents } from '../settings/parse.js';
import { normalizeDecimal } from './expenseText.js';
import { looseYes } from '../approval/whitelist.js';
import { noAdultTabRefusal } from './noAdult.js';
import { parseForgetPlace } from '../journal/answer.js'; // SC-61

interface AmountFields {
  readonly amount: string;
  readonly currency?: string;
  readonly subject?: string;
  /**
   * T-336: the amount it replaces, when the message says so ("26 not 24",
   * "the wine was $50 not $45"): it picks the expense and is checked against it.
   */
  readonly not?: string;
}

export type CorrectionIntent =
  | ({ readonly kind: 'amount' } & AmountFields)
  | ({ readonly kind: 'refund' } & AmountFields)
  /** "<thing> was N" with no correction word: a correction only if that thing was logged today. */
  | ({ readonly kind: 'maybe'; readonly subject: string } & AmountFields)
  | { readonly kind: 'delete'; readonly subject: string }
  /** A correction whose amount or thing couldn't be read: asked, never logged. */
  | { readonly kind: 'unclear' };

const SYMBOL: Readonly<Record<string, string>> = { '€': 'EUR', $: 'USD', '£': 'GBP' };
const WORD: Readonly<Record<string, string>> = {
  eur: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  usd: 'USD',
  dollars: 'USD',
  gbp: 'GBP',
  pounds: 'GBP',
};

/** "€40", "40€", "40 euros", "$12.50", "40". Groups: symbol, number, word. */
const AMT = String.raw`([€$£])?\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,6}(?:[.,]\d{1,2})?)\s?(€|eur|euros?|usd|dollars|gbp|pounds)?`;
/** The thing: a few words, no amounts. */
const SUBJ = String.raw`((?:[a-z][a-z'&-]*)(?:\s+[a-z][a-z'&-]*){0,4})`;
const THE = String.raw`(?:(?:the|our|my|that|this)\s+)?`;
const WAS = String.raw`(was|were|is|are|cost|costs|came to|should be|should have been)`;
/** The replaced amount ("not €24"): captured (T-336), read with `notOf`. */
const NOT_AMT = String.raw`[€$£]?\s?\d[\d.,]*\s?(?:€|eur|euros?|usd|dollars|gbp|pounds)?`;
const NOT_TAIL = String.raw`(?:,?\s+(?:not|instead of)\s+(${NOT_AMT}))?`;

/** "€24" / "24 euros" from a `NOT_TAIL` capture: the decimal only (the currency is the trip's). */
function notOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const m = new RegExp(String.raw`^${AMT}$`).exec(raw.trim());
  return m === null ? undefined : amountOf(m, 1)?.amount;
}

function amountOf(
  m: RegExpExecArray,
  at: number,
): { amount: string; currency?: string } | undefined {
  const sym = m[at];
  const num = m[at + 1];
  const word = m[at + 2];
  if (num === undefined) return undefined;
  const currency =
    sym !== undefined ? SYMBOL[sym] : word !== undefined ? WORD[word.toLowerCase()] : undefined;
  const amount = normalizeDecimal(num);
  if (amount === undefined) return undefined;
  return { amount, ...(currency !== undefined ? { currency } : {}) };
}

const NOT_A_THING = new Set([
  'it',
  'that',
  'this',
  'budget',
  'the budget',
  'trip budget',
  'cap',
  'per-person cap',
  'daily cap',
  'trip cap',
  'weather',
  'walk',
  'it all',
  'all',
]);

/**
 * What "delete …" / "remove …" never means here: the privacy, leave, card,
 * email, preferences and album commands own these (T-226 r4 #5).
 */
const NOT_AN_EXPENSE_TO_DELETE =
  /^(?:me|myself|us|everything|all|it|that|this|my (?:data|info|information|stuff|details|card|cards|email|emails|inbox|prefs|preferences|account|number|photos?|pics?|pictures?)|(?:the |our |my )?(?:album|photos?|pics?|pictures?|trip|this trip|group|chat|budget|cap))$/;

function subjectOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim().replace(/\s+/g, ' ');
  if (s.length === 0 || NOT_A_THING.has(s)) return undefined;
  return s;
}

/**
 * T-261: "…, my bank charged that" / "that's what my card charged" after an
 * amount marks it as a correction of a converted expense (the bank's number
 * wins over the reference rate).
 */
const BANK = String.raw`(?:(?:that'?s|thats)\s+what\s+)?(?:my|the|our)\s+(?:bank|card)\s+(?:charged|took|said)(?:\s+(?:me|us))?(?:\s+(?:that|this|it))?`;

/** Correction words at either end: "actually", "sorry", "oops", "i mean", "my bad", "correction". */
const MARK = String.raw`(?:actually|sorry|oops|whoops|i mean|my bad|correction|wait|no)`;
const LEAD = new RegExp(String.raw`^(?:${MARK}\b[,:.!]*\s*)+`);
const TRAIL = new RegExp(
  String.raw`(?:[,.]?\s*\b(?:actually|sorry|oops|whoops|i mean|my bad|${BANK})\b[.!]*)+$`,
);

/** Strip correction words from both ends; `marked` if there were any. */
function unmark(t: string): { core: string; marked: boolean } {
  const a = t.replace(LEAD, '');
  const b = a.replace(TRAIL, '').trim();
  return { core: b, marked: b !== t };
}

/**
 * The correction a message asks for, or undefined. `replyToLogged`: the
 * message quote-replies a "logged:" line (a bare amount then counts).
 */
export function parseCorrection(
  text: string,
  opts: { readonly replyToLogged?: boolean } = {},
): CorrectionIntent | undefined {
  const t = commandText(text, { dropEmoji: true });
  if (t.length === 0 || t.length > 120) return undefined;
  const { core, marked } = unmark(t);
  if (core.length === 0) return undefined;
  const with_ = (
    kind: 'amount' | 'refund',
    a: { amount: string; currency?: string },
    subject?: string,
    not?: string,
  ): CorrectionIntent => ({
    kind,
    ...a,
    ...(subject !== undefined ? { subject } : {}),
    ...(not !== undefined ? { not } : {}),
  });

  // "<thing> was/were/should be N" (a named thing); "…, not M" marks it a correction (T-336)
  // SC-82: "the taxi was actually 30 not 40": "actually" before the amount marks it too
  let m = new RegExp(
    String.raw`^${THE}${SUBJ}\s+${WAS}\s+(actually\s+|really\s+)?${AMT}${NOT_TAIL}$`,
  ).exec(core);
  if (m !== null) {
    const subject = subjectOf(m[1]);
    const a = amountOf(m, 4);
    const not = notOf(m[7]);
    if (subject !== undefined && a !== undefined) {
      if (marked || m[3] !== undefined || not !== undefined || /^should/.test(m[2]!))
        return with_('amount', a, subject, not);
      return { kind: 'maybe', ...a, subject };
    }
    if (m[1] !== undefined && subject === undefined && !/^(?:it|that|this)$/.test(m[1].trim()))
      return undefined;
  }
  // "it was €40", "it's €40", "that should be €40": the expense just logged, else asked
  m = new RegExp(
    String.raw`^(?:it|that|this)(?:'s|\s+(?:was|is|should be|should have been|came to))\s+(?:actually\s+)?${AMT}${NOT_TAIL}$`,
  ).exec(core);
  if (m !== null) {
    const a = amountOf(m, 1);
    if (a !== undefined) return with_('amount', a, undefined, notOf(m[4]));
  }
  // T-336: "26 not 24", "no, €26 not €24", "€26 instead of €24"
  m = new RegExp(String.raw`^${AMT}\s*,?\s*(?:not|instead of)\s+(${NOT_AMT})$`).exec(core);
  if (m !== null) {
    const a = amountOf(m, 1);
    const not = notOf(m[4]);
    if (a !== undefined && not !== undefined) return with_('amount', a, undefined, not);
  }
  // "make that €40" / "make it €40"
  m = new RegExp(String.raw`^make (?:that|it)\s+${AMT}$`).exec(core);
  if (m !== null) {
    const a = amountOf(m, 1);
    if (a !== undefined) return with_('amount', a);
  }
  // "make the taxi €40"
  m = new RegExp(String.raw`^make\s+(?:the|our|my)\s+${SUBJ}\s+${AMT}$`).exec(core);
  if (m !== null) {
    const subject = subjectOf(m[1]);
    const a = amountOf(m, 2);
    if (subject !== undefined && a !== undefined) return with_('amount', a, subject);
  }
  // "change the taxi to €40" / "change it to €40"
  m = new RegExp(String.raw`^change\s+${THE}${SUBJ}\s+to\s+${AMT}$`).exec(core);
  if (m !== null) {
    const a = amountOf(m, 2);
    if (a !== undefined) {
      const subject = subjectOf(m[1]);
      if (subject !== undefined) return with_('amount', a, subject);
      if (/^(?:it|that|this)$/.test(m[1]!.trim())) return with_('amount', a);
    }
  }
  // a bare amount ("€40", "was €40") as a reply to a logged line
  if (opts.replyToLogged === true) {
    m = new RegExp(String.raw`^(?:(?:it\s+)?was\s+)?${AMT}$`).exec(core);
    if (m !== null) {
      const a = amountOf(m, 1);
      if (a !== undefined) return with_('amount', a);
    }
  }
  // refunds
  m = new RegExp(
    String.raw`^(?:i |we )?(?:got|get|have|had)\s+(?:a |an )?${AMT}\s+(?:refund|refunded|back)(?:\s+(?:for|on|from)\s+${THE}${SUBJ})?$`,
  ).exec(core);
  if (m === null)
    m = new RegExp(
      String.raw`^(?:a\s+)?${AMT}\s+refund(?:ed)?\s+(?:for|on|from)\s+${THE}${SUBJ}$`,
    ).exec(core);
  if (m !== null) {
    const a = amountOf(m, 1);
    const named = m[4];
    const subject = subjectOf(named);
    if (a !== undefined && (named === undefined || subject !== undefined))
      return with_('refund', a, subject);
  }
  m = new RegExp(String.raw`^${THE}${SUBJ}\s+(?:was\s+)?refunded\s+(?:us\s+|me\s+)?${AMT}$`).exec(
    core,
  );
  if (m !== null) {
    const subject = subjectOf(m[1]);
    const a = amountOf(m, 2);
    if (subject !== undefined && a !== undefined) return with_('refund', a, subject);
  }
  // deletes ("delete the beers"; T-369 / T-380: "take the beers off the tab")
  const off = new RegExp(
    String.raw`^take\s+${THE}${SUBJ}\s+off(?:\s+(?:the|our)\s+(?:tab|bill))?$`,
  ).exec(core);
  if (off !== null) {
    const subject = subjectOf(off[1]);
    return subject === undefined ? undefined : { kind: 'delete', subject };
  }
  const d = /^(?:delete|remove)\s+(.+?)(?:\s+expense)?$/.exec(core);
  if (d !== null) {
    const raw = d[1]!.trim();
    if (NOT_AN_EXPENSE_TO_DELETE.test(raw)) return undefined;
    const s = new RegExp(String.raw`^${THE}${SUBJ}$`).exec(raw);
    const subject = s === null ? undefined : subjectOf(s[1]);
    if (subject !== undefined) return { kind: 'delete', subject };
    return undefined;
  }
  // "actually ... was/were €40" that nothing above could pin down
  if (marked && /\d/.test(core) && new RegExp(String.raw`\b${WAS}\b`).test(core))
    return { kind: 'unclear' };
  return undefined;
}

// ---------- texts ----------

export const CORRECTION_WHICH_TEXT =
  'which one? say it like "@trav the taxi was €40", or reply to its logged line';
/** T-591: the "which one?" line with its example in the trip's currency ("$40" in a USD trip). */
export function correctionWhichText(tripCurrency: string): string {
  let example: string;
  try {
    example = formatMoney(parseDecimal('40', tripCurrency));
  } catch {
    example = formatMoney(money(4000, 'EUR'));
  }
  return `which one? say it like "@trav the taxi was ${example}", or reply to its logged line`;
}
export function correctionCurrencyText(tripCurrency: string): string {
  return `the tab's in ${tripCurrency}, so give me the new amount in ${tripCurrency}`;
}
/** T-336 safety #2c: a non-payer's fix below one whole unit. */
export function underUnitText(payer: string, unit: Money): string {
  return `only ${payer} can take that under ${formatMoney(unit)}`;
}
export function refundTooBigText(what: string, amount: Money): string {
  return `${what} was only ${formatMoney(amount)}. how much came back?`;
}
export const CORRECTION_BOOKING_TEXT =
  "that one came from a booking, so its price follows the receipt. i can't change it here";
export const CORRECTION_SPLIT_TEXT =
  "that one was paid by more than one person, so i can't change it in one go. 👎 it and log it again";
export const CORRECTION_NEW_FALLBACK_TEXT =
  'say it like "@trav I paid €46 for dinner" and i\'ll log it as a new one';
export const CORRECTION_CHANGED_SINCE_TEXT = 'that one changed again since, so i left it as it is';

// ---------- picking the expense ----------

const STOP = new Set(['the', 'a', 'an', 'at', 'for', 'our', 'my', 'of', 'to', 'in', 'on']);

function words(s: string): string[] {
  // T-583: accents folded on both sides ("pastéis de nata" and "pasteis")
  return foldAccents(s.toLowerCase())
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length > 0 && !STOP.has(w))
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
}

/** 2: the name is exactly the thing (after folding); 1: it contains every word; 0: no. */
function rank(e: Expense, subject: string): 0 | 1 | 2 {
  const want = words(subject);
  if (want.length === 0) return 0;
  const names = [e.description, e.merchantDisplay ?? ''].map(words);
  if (names.some((n) => n.length > 0 && n.join(' ') === want.join(' '))) return 2;
  const have = new Set(names.flat());
  return want.every((w) => have.has(w)) ? 1 : 0;
}

type Picked =
  | { readonly kind: 'one'; readonly expense: Expense; readonly rank: 0 | 1 | 2 }
  | { readonly kind: 'many'; readonly expenses: readonly Expense[] }
  | { readonly kind: 'none' };

function loggedOf(stores: Stores, trip: Trip): Expense[] {
  return stores.group.expenses.listByTrip(trip.tripId).filter((e) => e.status === 'logged');
}

function pickBySubject(logged: readonly Expense[], subject: string): Picked {
  const picked = pickByWords(logged, subject);
  // T-583: "remove piotr's pastéis": a leading possessive names whose it is, not the thing
  const owned = /^[a-z][a-z-]*'s\s+(.+)$/u.exec(subject.trim());
  return picked.kind === 'none' && owned?.[1] !== undefined
    ? pickByWords(logged, owned[1])
    : picked;
}

function pickByWords(logged: readonly Expense[], subject: string): Picked {
  const ranked = logged.map((e) => ({ e, r: rank(e, subject) }));
  for (const r of [2, 1] as const) {
    const at = ranked.filter((x) => x.r === r).map((x) => x.e);
    if (at.length === 1) return { kind: 'one', expense: at[0]!, rank: r };
    if (at.length > 1) return { kind: 'many', expenses: newestFirst(at) };
  }
  return { kind: 'none' };
}

/**
 * T-394: the message is a ledger delete ("delete / remove / take the beers off
 * the tab") naming an expense on the tab. The settings flow's all-ages screen
 * lets it through to this flow (which refuses a minor with `MINOR_LEDGER_TEXT`
 * and asks an adult first) instead of reading "take the beers" as a drink ask.
 */
export function isDeleteOfLogged(text: string, logged: readonly Expense[]): boolean {
  const intent = parseCorrection(text) ?? softDeleteOf(text, logged);
  if (intent?.kind !== 'delete' || intent.subject === undefined) return false;
  return pickBySubject(logged, intent.subject).kind !== 'none';
}

/**
 * SC-61: other ways to say "delete the taxi": "scrap / nix / wipe / ditch / get rid of the
 * taxi", "forget the taxi", "cancel the taxi expense", "the cocktails shouldn't be on there".
 * Unlike `parseCorrection`'s "delete / remove / take … off", these words mean other things too
 * ("forget it", "scrap the plan", "cancel the booking"), so they are a delete only when they
 * name an expense on the tab (`pickBySubject`). "cancel" needs "expense" or "off the tab"
 * after it (a card is cancelled by its own words); "forget <a place>" stays the journal's
 * (`parseForgetPlace`), which says the money stays on the tab.
 */
export function softDeleteOf(
  text: string,
  logged: readonly Expense[],
): Extract<CorrectionIntent, { kind: 'delete' }> | undefined {
  const t = commandText(text, { dropEmoji: true });
  if (t.length === 0 || t.length > 120) return undefined;
  const core = t
    .replace(LEAD, '')
    .replace(/^(?:(?:pls|please|can you|could you|just|let'?s)\s+)+/, '')
    .replace(/[.!]+$/, '')
    .trim();
  const OFF = String.raw`(?:\s+(?:off|from)\s+(?:the|our)\s+(?:tab|bill|list))?`;
  let raw: string | undefined;
  let m = new RegExp(
    String.raw`^(?:scrap|nix|wipe|clear|ditch|bin|axe|drop|get rid of|forget(?: about)?)\s+(.+?)(?:\s+expense)?${OFF}$`,
  ).exec(core);
  if (m !== null) {
    if (/^forget\b/.test(core) && parseForgetPlace(core) !== undefined) return undefined;
    raw = m[1];
  } else {
    m = new RegExp(
      String.raw`^cancel\s+(.+?)(?:\s+expense|\s+(?:off|from)\s+(?:the|our)\s+(?:tab|bill))$`,
    ).exec(core);
    if (m === null)
      m =
        /^(.+?)\s+(?:shouldn'?t|should not|isn'?t supposed to|is not supposed to|aren'?t supposed to|are not supposed to|doesn'?t belong|does not belong|don'?t belong|do not belong)\s+(?:be\s+)?(?:on|in)\s+(?:there|here|the tab|our tab|the bill|the list)$/.exec(
          core,
        );
    raw = m?.[1];
  }
  if (raw === undefined) return undefined;
  const r = raw.trim();
  if (NOT_AN_EXPENSE_TO_DELETE.test(r)) return undefined;
  const s = new RegExp(String.raw`^${THE}${SUBJ}$`).exec(r);
  const subject = s === null ? undefined : subjectOf(s[1]);
  if (subject === undefined || pickBySubject(logged, subject).kind === 'none') return undefined;
  return { kind: 'delete', subject };
}

/** SC-61: the subject names an expense on the tab (`pickBySubject`). */
export function namesLoggedExpense(subject: string, logged: readonly Expense[]): boolean {
  return pickBySubject(logged, subject).kind !== 'none';
}

/**
 * SC-61 r3: the expenses `subject` names (`pickBySubject`'s best rank), newest first;
 * empty when it names none. For a status question ("is the taxi still on the tab?").
 */
export function expensesBySubject(list: readonly Expense[], subject: string): Expense[] {
  const picked = pickBySubject(list, subject);
  if (picked.kind === 'one') return [picked.expense];
  if (picked.kind === 'many') return [...picked.expenses];
  return [];
}

function newestFirst(list: readonly Expense[]): Expense[] {
  return [...list].sort(
    (a, b) =>
      parseIso(b.occurredAt) - parseIso(a.occurredAt) ||
      parseIso(b.createdAt) - parseIso(a.createdAt),
  );
}

function label(e: Expense): string {
  return echoLabel(e.description);
}

function payerName(members: readonly Member[], id: MemberId | undefined): string {
  return sanitizeInline(members.find((m) => m.memberId === id)?.displayName ?? 'someone', 40);
}

/** "€40 on Dean, 6pm": with the name in front, enough to tell two of the same apart. */
function neutralDescribe(e: Expense, members: readonly Member[], tz: string): string {
  return `${formatMoney(e.amount)} on ${payerName(members, e.paidBy[0]?.memberId)}, ${formatClockTime(e.occurredAt, tz)}`;
}

/** The trip day of an instant: a day runs 06:00 → 06:00 local (D-060 r3). */
function tripDay(iso: IsoDateTime, tz: string): string {
  return localDate(new Date(parseIso(iso) - 6 * 3_600_000).toISOString(), tz);
}

// ---------- the flow (pending questions) ----------

/** How long a "which one?" or "change or new?" question stays answerable. */
export const CORRECTION_QUESTION_TTL_MS = 15 * 60 * 1000;
/** An unaddressed, unquoted answer counts only right after the question (r5 #1). */
export const CORRECTION_NEXT_MESSAGE_MS = 2 * 60 * 1000;
/** The same message twice from the same person inside this is a double-send (r5 #2). */
export const DOUBLE_SEND_MS = 60 * 1000;

/** What a "new one" answer logs: the original message, through the expense flow. */
interface LogLater {
  readonly text: string;
  readonly messageId: string;
  readonly at: IsoDateTime;
}

interface Asked {
  readonly askedAt: IsoDateTime;
  /** Trav's question line: a quote-reply to it is always an answer. */
  readonly questionId: string;
  /** The group's message count when it was asked (see `note`). */
  readonly askSeq: number;
  /**
   * SC-30 r1 #1: when Trav last said this question's line (the ask, or the
   * merged-burst line that asks for the answer again). The asker's very next
   * message after it is read as their answer, within `CORRECTION_NEXT_MESSAGE_MS`.
   */
  readonly nextAt?: IsoDateTime;
}

type Pending = Asked &
  (
    | {
        readonly kind: 'which';
        readonly intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>;
        readonly expenseIds: readonly string[];
        /** T-336 r2 #2: each expense as it was when asked (`versionOf`). */
        readonly versions: Readonly<Record<string, string>>;
        /** Set when "a new one" is also an answer ("change one of these, or a new one?"). */
        readonly orNew?: LogLater;
        /** Already asked again once after an answer that fit two. */
        readonly again?: boolean;
      }
    | {
        readonly kind: 'change_or_new';
        readonly intent: Extract<CorrectionIntent, { kind: 'maybe' }>;
        readonly expenseId: string;
        /** T-336 r2 #2: the expense as it was when asked (`versionOf`). */
        readonly version: string;
        readonly orNew: LogLater;
      }
    | {
        /** "another one?" / "log that twice?": yes logs, no does nothing. */
        readonly kind: 'another';
        readonly orNew: LogLater;
        /** T-343 (r1): "log a new … one?" (no change offered): "a new one" logs too. */
        readonly newOnly?: true;
      }
  );

export interface CorrectionContext {
  readonly stores: Stores;
  readonly trip: Trip;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly now: IsoDateTime;
  readonly messageId: string;
  /** The id of the line Trav is about to send: the audit binds undo to it. */
  readonly replyId: string;
}

export interface CorrectionInput extends CorrectionContext {
  readonly intent: CorrectionIntent;
  /**
   * The expense the message quote-replies; `''` for a reply to anything else
   * (which names no expense); absent when it is no reply.
   */
  readonly repliedExpenseId?: string;
  /** The original message text, kept for "a new one" on a change-or-new question. */
  readonly text?: string;
  /**
   * T-336 r1: said to Trav by name ("@trav", "trav, …") or as a reply to
   * Trav's line; a fix that names nothing needs it (never the reply window).
   */
  readonly named?: boolean;
  /** T-336 r1: no message (a member's or Trav's) since the group's latest ledger change's line. */
  readonly quiet?: boolean;
}

/** How the possible answer reached Trav (r5 #1). */
export interface AnswerVia {
  /** "@trav yes", "trav, the first one". */
  readonly addressed: boolean;
  /** The message it quote-replies, if any. */
  readonly replyToMessageId?: string;
  /**
   * SC-31: the relay merged this line with another (a debounce burst, T-217).
   * Joined words are not an answer anybody typed: an answer-shaped burst
   * changes nothing and the question stays open (as settings, approvals,
   * undo and budget refuse merged bursts).
   */
  readonly merged?: boolean;
}

/** SC-30 r1 #5: the asker said no to Trav's fix question. Names nothing; nothing changed. */
export const CORRECTION_DECLINED_TEXT = 'ok, left it as is';
/** T-449: the asker called off a delete question about several expenses. Names nothing. */
export const DELETE_KEPT_TEXT = 'ok, nothing comes off';
/**
 * T-449: the asker called off a delete question about one expense: "ok, nothing comes off.
 * still on the tab: dinner". SC-61 r3: number-free, so no plural is guessed from the name
 * ("gas", "lens", "taxis", "drinks (round 2)").
 */
export function keptOnText(what: string): string {
  return `ok, nothing comes off. still on the tab: ${what}`;
}

/**
 * SC-30 r1 #2: the asker's bare yes or no that could not count as their answer
 * (someone else wrote in between, or it came late). Once per question.
 */
export const CORRECTION_ANSWER_HINT_TEXT =
  'not changed yet. reply on my question, or say "@trav yes" or "@trav no"';

/** T-446: a yes/no quoting an earlier, replaced fix question; names nothing. */
export const REPLACED_QUESTION_TEXT =
  'that question\'s closed. reply on my latest one, or say "@trav yes" or "@trav no"';
/** T-446: the same, naming what the open question is about ("…is about the taxi"). */
export function replacedQuestionText(labels: readonly string[]): {
  readonly text: string;
  readonly echoes?: readonly string[];
  readonly neutral?: string;
} {
  const one = labels.length === 1 ? labels[0] : undefined;
  if (one === undefined) return { text: REPLACED_QUESTION_TEXT };
  return {
    text: `that question's closed. the open one is about the ${one}: reply on it, or say "@trav yes" or "@trav no"`,
    echoes: [one],
    neutral: REPLACED_QUESTION_TEXT,
  };
}

/** SC-31: a merged burst that reads as an answer to Trav's fix question. Names nothing. */
export const CORRECTION_MERGED_TEXT =
  'nothing changed on the tab yet. send your answer as its own message';

export type CorrectionOutcome =
  | {
      readonly kind: 'say';
      readonly text: string;
      readonly note: string;
      /**
       * T-290: the expense words the line echoes (a code-written ledger record,
       * screened like the "logged:" line; `OutboundMessage.ledgerRecord`).
       */
      readonly echoes?: readonly string[];
      /** T-290 r2 #4: the line without the expense's name, if the screen holds it. */
      readonly neutral?: string;
    }
  /** "new": log the original message as a new expense (the loop's expense flow). */
  | {
      readonly kind: 'log_new';
      readonly text: string;
      readonly messageId: string;
      readonly at: IsoDateTime;
      readonly note: string;
    };

const say = (text: string, note: string): CorrectionOutcome => ({ kind: 'say', text, note });

/** T-290: a line that names `about`'s expenses: a ledger record (see `CorrectionOutcome`). */
const sayRecord = (
  text: string,
  note: string,
  about: readonly Expense[],
  neutral?: string,
): CorrectionOutcome => ({
  kind: 'say',
  text,
  note,
  // what the line shows, and the whole description (#3: the risk check reads all of it)
  echoes: [...new Set(about.flatMap((e) => [label(e), e.description]))],
  ...(neutral !== undefined ? { neutral } : {}),
});

export const CORRECTION_STILL_TWO_TEXT = "still can't tell which, so i left them as they are";
export const CORRECTION_NOTHING_ADDED_TEXT = 'ok, nothing added';
export const DOUBLE_SEND_TEXT = 'log that twice?';

const CHANGE =
  /^(?:change(?: it)?|yes|yep|yeah|yup|y|edit(?: it)?|fix it|the same(?: one)?|same(?: one)?|that one)$/;
/** "no" is not here: to "change it, or a new one?" it could mean either (r5 #1). */
const NEW = /^(?:new|a new one|new one|another(?: one)?|a separate one|separate|add it)$/;
const YES = /^(?:yes|yep|yeah|yup|y|sure|ok|okay|log it|add it|another(?: one)?|twice)$/;
const NO = /^(?:no|nope|nah|n|don't|dont|no thanks|just the one|once)$/;
/**
 * T-449: a fix or delete question called off ("never mind", "keep it"). Only where "no" is
 * an answer (never on "change it, or a new one?"). "undo" is not here: the undo step runs
 * before this flow (T-480).
 */
const CANCEL =
  /^(?:(?:no,?\s+)?(?:never ?mind|nvm|cancel(?: that| it)?|keep it|leave it(?: on)?|forget it|don'?t(?: delete| remove)?(?: it)?|scratch that))$/;
const ORDINAL: Readonly<Record<string, number>> = {
  '1': 0,
  first: 0,
  'the first': 0,
  'the first one': 0,
  'first one': 0,
  '2': 1,
  second: 1,
  'the second': 1,
  'the second one': 1,
  'second one': 1,
  '3': 2,
  third: 2,
  'the third': 2,
  'the third one': 2,
  'third one': 2,
};

/** T-336 r2 #1: an open correction question, as the loop sees it. */
export interface OpenQuestion {
  readonly questionId: string;
  /** The expenses it is about, by name ("cocktails"). */
  readonly labels: readonly string[];
}

/**
 * T-336 r2 #2: an expense's state for a waiting question: its status, amount
 * and the id of its last ledger event. A "yes" applies only if it is unchanged.
 */
export function versionOf(stores: Stores, e: Expense): string {
  const last = stores.group.audit
    .listByGroup(e.groupId, {
      types: ['ledger.entry_created', 'ledger.entry_edited', 'ledger.entry_deleted'],
    })
    .filter((a) => a.payload['expenseId'] === e.expenseId)
    .at(-1);
  return `${e.status}|${e.amount.amountMinor}|${last?.id ?? ''}`;
}

function versionsOf(stores: Stores, list: readonly Expense[]): Record<string, string> {
  return Object.fromEntries(list.map((e) => [e.expenseId, versionOf(stores, e)]));
}

/** The outcomes that changed the tab (a question about that expense no longer stands). */
const CHANGED_NOTES: ReadonlySet<string> = new Set([
  'correction:amount',
  'correction:refund',
  'correction:deleted',
  'correction:refunded',
]);

export interface CorrectionFlow {
  /**
   * Every group message passes here first, from anyone (r5 #1): an
   * unaddressed answer counts only as the asker's very next message.
   * T-360: a line that is only a yes or a no (`yesNo`) from `memberId` does
   * not take that away from anyone else's question: only its own asker
   * answers it, so another member's "yes" in between is not a line in
   * between for it.
   */
  note(groupId: string, memberId?: MemberId, yesNo?: boolean): void;
  /** An open question to this member in this group. */
  awaiting(groupId: string, memberId: MemberId, now: IsoDateTime): boolean;
  /** T-449: this member's open delete question ("…? "yes" and i'll take off that one"): its line. */
  openDelete(groupId: string, memberId: MemberId, now: IsoDateTime): string | undefined;
  /**
   * T-336 r2 #1: this member's open question, if any: Trav's line (a quote-reply
   * to it answers it) and the expense words a member may name it by.
   */
  openQuestion(
    stores: Stores,
    groupId: string,
    memberId: MemberId,
    now: IsoDateTime,
  ): OpenQuestion | undefined;
  /**
   * T-360: Trav's open questions in the group to members other than this one
   * (their question line ids, by asker). Another member's "yes" never answers them.
   */
  othersOpen(groupId: string, memberId: MemberId, now: IsoDateTime): ReadonlyMap<string, MemberId>;
  /**
   * SC-50: whose fix question Trav's line `messageId` was, open or not (in
   * memory): a quote-reply on an earlier question never answers a newer one.
   */
  questionAsker(messageId: string): MemberId | undefined;
  /** T-336 r2 #2: a new fix or undo from this member drops their older question. */
  clear(groupId: string, memberId: MemberId): void;
  /** T-336 r2 #2: the expense changed (an edit, delete or undo): no question about it stands. */
  forgetExpense(expenseId: string): void;
  /**
   * The answer to an open question, or undefined (not an answer: the turn
   * carries on and the question stays open until it expires).
   */
  answer(ctx: CorrectionContext, text: string, via: AnswerVia): CorrectionOutcome | undefined;
  /** A fresh correction. Undefined: not for this flow. */
  apply(input: CorrectionInput): CorrectionOutcome | undefined;
  /**
   * The same expense message again from the same person within a minute,
   * after the first one logged: "log that twice?" (r5 #2). Undefined otherwise.
   */
  doubleSend(ctx: CorrectionContext, text: string): CorrectionOutcome | undefined;
}

/** "taxi €40 on Dean, 6pm", with the weekday when the list spans trip days. */
function describeAll(
  list: readonly Expense[],
  members: readonly Member[],
  tz: string,
  /** T-290 r2 #4: without the expense names ("€40 on Dean, 6pm"). */
  neutral = false,
): string[] {
  const days = new Set(list.map((e) => tripDay(e.occurredAt, tz)));
  return list.map((e) => {
    const name = neutral ? '' : `${label(e)} `;
    return days.size > 1
      ? `${name}${formatMoney(e.amount)} on ${payerName(members, e.paidBy[0]?.memberId)}, ${formatDate(e.occurredAt, tz).split(' ')[0]!} ${formatClockTime(e.occurredAt, tz)}`
      : `${name}${neutralDescribe(e, members, tz)}`;
  });
}

/**
 * T-380: the one-expense confirm ("you mean the beers €8 on Chase, 9pm? "yes"
 * and i'll take off that one"). `neutral` drops the expense's name (T-290 r2 #4).
 * A ledger record: sent with the expense's words as its echoes.
 */
export function confirmOneText(
  e: Expense,
  members: readonly Member[],
  tz: string,
  verb: 'take off' | 'change',
  neutral = false,
): string {
  return `you mean the ${describeAll([e], members, tz, neutral)[0]!}? "yes" and i'll ${verb} that one`;
}

/**
 * A delete's result line ("undone: €8 beers on Chase, it's off the tab").
 * `twin`: another expense of that name, so the time is said; `sofar`: the
 * family pot's " · €99 of €1,500 so far" ('' on a friends trip). A ledger record.
 */
export function undoneText(
  e: Expense,
  members: readonly Member[],
  tz: string,
  o: { readonly twin: boolean; readonly sofar: string },
): string {
  return `undone: ${formatMoney(e.amount)} ${label(e)} on ${payerName(members, e.paidBy[0]?.memberId)}${o.twin ? `, ${formatClockTime(e.occurredAt, tz)}` : ''}, it's off the tab${o.sofar}`;
}

function sameText(a: string): string {
  return commandText(a).replace(/\s+/g, ' ').trim();
}

export function createCorrectionFlow(): CorrectionFlow {
  const pending = new Map<string, Pending>();
  const seqs = new Map<string, number>();
  const lastSaid = new Map<string, { text: string; messageId: string; at: IsoDateTime }>();
  const key = (g: string, m: MemberId): string => `${g}|${m}`;
  const seqOf = (g: string): number => seqs.get(g) ?? 0;
  const open = (g: string, m: MemberId, now: IsoDateTime): Pending | undefined => {
    const p = pending.get(key(g, m));
    if (p === undefined) return undefined;
    if (parseIso(now) - parseIso(p.askedAt) > CORRECTION_QUESTION_TTL_MS) {
      pending.delete(key(g, m));
      return undefined;
    }
    return p;
  };
  const askers = new Map<string, MemberId>();
  const asked = (ctx: CorrectionContext): Asked => {
    askers.set(ctx.replyId, ctx.me.memberId);
    return { askedAt: ctx.now, questionId: ctx.replyId, askSeq: seqOf(ctx.trip.groupId) };
  };
  const later = (ctx: CorrectionContext, text: string): LogLater => ({
    text,
    messageId: ctx.messageId,
    at: ctx.now,
  });

  function ask(
    ctx: CorrectionContext,
    intent: Extract<Pending, { kind: 'which' }>['intent'],
    list: readonly Expense[],
    extra: { orNew?: LogLater; again?: boolean } = {},
  ): CorrectionOutcome {
    // T-343: a question about changing a logged expense is never asked of a
    // member who may not change the ledger by age: refused instead
    const ageNo = ageRefusalOf(ctx);
    if (ageNo !== undefined) return say(ageNo.text, `correction:${ageNo.cause}`);
    const shown = list.slice(0, 6);
    // T-336 r2 #3: one expense that the change would only be refused for: said now, never asked.
    if (shown.length === 1 && extra.orNew === undefined) {
      const no = correctionRefusal(ctx, intent, shown[0]!);
      if (no !== undefined) return no;
    }
    pending.set(key(ctx.trip.groupId, ctx.me.memberId), {
      kind: 'which',
      intent,
      expenseIds: shown.map((e) => e.expenseId),
      versions: versionsOf(ctx.stores, shown),
      ...asked(ctx),
      ...(extra.orNew !== undefined ? { orNew: extra.orNew } : {}),
      ...(extra.again === true ? { again: true } : {}),
    });
    const items = describeAll(shown, ctx.members, ctx.trip.timeZone);
    const bare = describeAll(shown, ctx.members, ctx.trip.timeZone, true);
    if (shown.length === 1 && extra.orNew === undefined) {
      // One near match (a word inside a longer name), or any delete (T-380): confirm it, never act on a guess.
      const verb = intent.kind === 'delete' ? 'take off' : 'change';
      const tz = ctx.trip.timeZone;
      return sayRecord(
        confirmOneText(shown[0]!, ctx.members, tz, verb),
        'correction:confirm_one',
        shown,
        confirmOneText(shown[0]!, ctx.members, tz, verb, true),
      );
    }
    const what = label(shown[0]!);
    const same = shown.every((e) => label(e) === what);
    const head =
      extra.orNew !== undefined
        ? 'change one of these, or a new one?'
        : same
          ? `which ${what}?`
          : 'which one?';
    const listed = (xs: readonly string[], h: string): string =>
      shown.length <= 3
        ? `${h} ${xs.join(' · ')}`
        : `${h}\n${xs.map((s, i) => `${String(i + 1)}. ${s}`).join('\n')}`;
    return sayRecord(
      listed(items, head),
      extra.orNew !== undefined ? 'correction:pick_or_new' : 'correction:which_list',
      shown,
      listed(bare, extra.orNew !== undefined ? head : 'which one?'),
    );
  }

  /** T-336 r1: one expense, the new amount spelled out; "yes" changes it. */
  function confirmAmount(
    ctx: CorrectionContext,
    intent: Extract<CorrectionIntent, { kind: 'amount' }>,
    e: Expense,
    to: Money,
  ): CorrectionOutcome {
    const ageNo = ageRefusalOf(ctx); // T-343: never offered to change, see `ask`
    if (ageNo !== undefined) return say(ageNo.text, `correction:${ageNo.cause}`);
    pending.set(key(ctx.trip.groupId, ctx.me.memberId), {
      kind: 'which',
      intent,
      expenseIds: [e.expenseId],
      versions: versionsOf(ctx.stores, [e]),
      ...asked(ctx),
    });
    const payer = payerName(ctx.members, e.paidBy[0]?.memberId);
    return sayRecord(
      `change the ${formatMoney(e.amount)} ${label(e)} on ${payer} to ${formatMoney(to)}? "yes" and i'll do it`,
      'correction:confirm_amount',
      [e],
      `change that ${formatMoney(e.amount)} on ${payer} to ${formatMoney(to)}? "yes" and i'll do it`,
    );
  }

  function run(
    ctx: CorrectionContext,
    intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>,
    target: Expense,
  ): CorrectionOutcome {
    const out = applyTo(ctx, intent, target);
    if (CHANGED_NOTES.has(out.note)) forget(target.expenseId);
    return out;
  }

  /** T-336 r2 #2: drop every open question about this expense (anyone's). */
  function forget(expenseId: string): void {
    for (const [k, p] of pending) {
      const ids =
        p.kind === 'which' ? p.expenseIds : p.kind === 'change_or_new' ? [p.expenseId] : [];
      if (ids.includes(expenseId)) pending.delete(k);
    }
  }

  /**
   * T-336 r2 #2: the expense a waiting "yes" was about changed since it was
   * asked: never applied to what it holds now. An amount fix is asked again
   * with today's amount; anything else is said and left.
   */
  function changedSince(
    ctx: CorrectionContext,
    intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>,
    e: Expense | undefined,
  ): CorrectionOutcome {
    if (e !== undefined && intent.kind === 'amount') {
      const no = correctionRefusal(ctx, intent, e);
      if (no !== undefined) return no;
      try {
        return confirmAmount(ctx, intent, e, parseDecimal(intent.amount, ctx.trip.currency));
      } catch {
        // fall through to the plain line
      }
    }
    return say(CORRECTION_CHANGED_SINCE_TEXT, 'correction:changed_since');
  }

  const logNew = (l: LogLater): CorrectionOutcome => ({
    kind: 'log_new',
    text: l.text,
    messageId: l.messageId,
    at: l.at,
    note: 'correction:log_new',
  });

  /** Which candidates an answer points at (r4 #2, r5 #6). */
  function matches(ctx: CorrectionContext, candidates: readonly Expense[], t: string): Expense[] {
    const tz = ctx.trip.timeZone;
    const today = tripDay(ctx.now, tz);
    const yesterday = tripDay(new Date(parseIso(ctx.now) - 86_400_000).toISOString(), tz);
    const clock = (s: string): string => s.toLowerCase().replace(/[\s:.']/g, '');
    const bare = (s: string): string => clock(s).replace(/(?:am|pm)$/, '');
    const tt = t
      .replace(/^(?:the |on |it's |its )/, '')
      .replace(/(?:'s| one)+$/, '')
      .trim();
    const payerOf = (e: Expense): MemberId | undefined => e.paidBy[0]?.memberId;
    return candidates.filter((e) => {
      const payer = payerName(ctx.members, payerOf(e)).toLowerCase();
      const time = clock(formatClockTime(e.occurredAt, tz));
      if (tt === 'mine' || tt === 'my') return payerOf(e) === ctx.me.memberId;
      if (tt === 'yours' || tt === 'your' || tt === 'theirs' || tt === 'not mine')
        return payerOf(e) !== ctx.me.memberId;
      if (tt === 'today' || tt === "today's") return tripDay(e.occurredAt, tz) === today;
      if (tt === 'yesterday' || tt === "yesterday's")
        return tripDay(e.occurredAt, tz) === yesterday;
      if (/^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/.test(tt)) {
        const said = clock(tt);
        return /(?:am|pm)$/.test(said) ? said === time : bare(said) === bare(time);
      }
      return tt === payer || (tt.length >= 3 && label(e) !== tt && words(label(e)).includes(tt));
    });
  }

  return {
    note(groupId, memberId, yesNo) {
      seqs.set(groupId, seqOf(groupId) + 1);
      if (yesNo !== true) return;
      for (const [k, p] of pending) {
        const [g, m] = k.split('|');
        if (g === groupId && m !== memberId) pending.set(k, { ...p, askSeq: p.askSeq + 1 });
      }
    },

    awaiting(groupId, memberId, now) {
      return open(groupId, memberId, now) !== undefined;
    },

    openDelete(groupId, memberId, now) {
      const p = open(groupId, memberId, now);
      return p?.kind === 'which' && p.intent.kind === 'delete' ? p.questionId : undefined;
    },

    openQuestion(stores, groupId, memberId, now) {
      const p = open(groupId, memberId, now);
      if (p === undefined) return undefined;
      const ids =
        p.kind === 'which' ? p.expenseIds : p.kind === 'change_or_new' ? [p.expenseId] : [];
      const labels = ids
        .map((id) => stores.group.expenses.get(id))
        .filter((e): e is Expense => e !== undefined)
        .map(label);
      return { questionId: p.questionId, labels };
    },

    othersOpen(groupId, memberId, now) {
      const out = new Map<string, MemberId>();
      for (const k of [...pending.keys()]) {
        const [g, m] = k.split('|');
        if (g !== groupId || m === memberId) continue;
        const p = open(groupId, m as MemberId, now);
        if (p !== undefined) out.set(p.questionId, m as MemberId);
      }
      return out;
    },

    questionAsker(messageId) {
      return askers.get(messageId);
    },

    clear(groupId, memberId) {
      pending.delete(key(groupId, memberId));
    },

    forgetExpense(expenseId) {
      forget(expenseId);
    },

    answer(ctx, text, via) {
      const g = ctx.trip.groupId;
      const p = open(g, ctx.me.memberId, ctx.now);
      if (p === undefined) return undefined;
      // r5 #1: a quote-reply to the question, a message to Trav, or the asker's
      // very next message in the chat (nobody else in between) within 2 minutes.
      const quoted = via.replyToMessageId !== undefined && via.replyToMessageId === p.questionId;
      const next =
        via.replyToMessageId === undefined &&
        seqOf(g) === p.askSeq + 1 &&
        parseIso(ctx.now) - parseIso(p.nextAt ?? p.askedAt) <= CORRECTION_NEXT_MESSAGE_MS;
      if (!quoted && !via.addressed && !next) return undefined;
      const said = commandText(text)
        .replace(/[.!?]+$/, '')
        .trim();
      // SC-37: "yes ok", "yess", "send it": the asker's yes, through the same checks
      const t = looseYes(said) ? 'yes' : said;
      if (t.length === 0 || t.length > 40) return undefined;
      const done = (): void => {
        pending.delete(key(g, ctx.me.memberId));
      };
      const logged = loggedOf(ctx.stores, ctx.trip);
      // SC-31: a merged burst never answers; the question stays open (no done()).
      if (via.merged === true) {
        const ids =
          p.kind === 'which' ? p.expenseIds : p.kind === 'change_or_new' ? [p.expenseId] : [];
        const about = logged.filter((e) => ids.includes(e.expenseId));
        const answerShaped =
          YES.test(t) ||
          NO.test(t) ||
          CHANGE.test(t) ||
          NEW.test(t) ||
          ORDINAL[t] !== undefined ||
          matches(ctx, about, t).length > 0;
        if (!answerShaped) return undefined;
        // SC-30 r1 #1: this line asks for the answer again, so the asker's very
        // next message counts as their answer as it did right after the ask
        // (the same checks apply; nothing is widened: still only their own
        // next line, within the same short window, of the same open question).
        pending.set(key(g, ctx.me.memberId), { ...p, askSeq: seqOf(g), nextAt: ctx.now });
        return say(CORRECTION_MERGED_TEXT, 'correction:merged');
      }
      // T-343: a question asked before this member's age stopped counting
      // (someone new joined, the group flag changed): "a new one" still logs
      // a new expense; an answer that would change one is refused, and the
      // question is dropped.
      const ageNo = ageRefusalOf(ctx);
      if (ageNo !== undefined && p.kind !== 'another') {
        if (p.orNew !== undefined && NEW.test(t)) {
          done();
          return logNew(p.orNew);
        }
        const ids = p.kind === 'which' ? p.expenseIds : [p.expenseId];
        const about = logged.filter((e) => ids.includes(e.expenseId));
        if (CHANGE.test(t) || ORDINAL[t] !== undefined || matches(ctx, about, t).length > 0) {
          done();
          return say(ageNo.text, `correction:${ageNo.cause}`);
        }
        return undefined;
      }
      if (p.kind === 'another') {
        if (YES.test(t) || (p.newOnly === true && NEW.test(t))) {
          done();
          return logNew(p.orNew);
        }
        if (NO.test(t)) {
          done();
          return say(CORRECTION_NOTHING_ADDED_TEXT, 'correction:not_added');
        }
        return undefined;
      }
      if (p.kind === 'change_or_new') {
        if (CHANGE.test(t)) {
          done();
          const target = logged.find((e) => e.expenseId === p.expenseId);
          if (target === undefined) return say(CORRECTION_CHANGED_SINCE_TEXT, 'correction:gone');
          if (!mayCorrect(ctx, target)) return undefined; // T-261 r3
          // T-336 r2 #2: changed since it was asked: never applied to what it holds now
          if (versionOf(ctx.stores, target) !== p.version)
            return changedSince(ctx, amountIntent(p.intent), target);

          return run(ctx, amountIntent(p.intent), target);
        }
        if (NEW.test(t)) {
          done();
          return logNew(p.orNew);
        }
        return undefined;
      }
      if (p.orNew !== undefined && NEW.test(t)) {
        done();
        return logNew(p.orNew);
      }
      // SC-30 r1 #5: the asker's own "no" closes the question; nothing changes.
      // Not when "a new one" is also an answer: there "no" could mean either.
      // T-449: "never mind", "keep it", "cancel" too; a delete question says what stays on.
      if (p.orNew === undefined && (NO.test(t) || CANCEL.test(t))) {
        done();
        if (p.intent.kind === 'delete') {
          const about = p.expenseIds
            .map((id) => logged.find((e) => e.expenseId === id))
            .filter((e): e is Expense => e !== undefined);
          const one = about.length === 1 ? about[0] : undefined;
          return one === undefined
            ? say(DELETE_KEPT_TEXT, 'correction:kept')
            : sayRecord(keptOnText(label(one)), 'correction:kept', [one], DELETE_KEPT_TEXT);
        }
        return say(CORRECTION_DECLINED_TEXT, 'correction:declined');
      }
      const candidates = p.expenseIds
        .map((id) => logged.find((e) => e.expenseId === id))
        .filter((e): e is Expense => e !== undefined && mayCorrect(ctx, e));
      const choose = (e: Expense): CorrectionOutcome => {
        done();
        // T-336 r2 #2: changed since it was asked: never applied to what it holds now
        if (versionOf(ctx.stores, e) !== p.versions[e.expenseId])
          return changedSince(ctx, p.intent, e);
        return run(ctx, p.intent, e);
      };
      if (p.expenseIds.length === 1 && p.orNew === undefined && CHANGE.test(t)) {
        const only = candidates[0];
        if (only !== undefined) return choose(only);
        // taken off (or no longer theirs) since it was asked: said, nothing changes
        done();
        return say(CORRECTION_CHANGED_SINCE_TEXT, 'correction:changed_since');
      }
      const ord = ORDINAL[t];
      if (ord !== undefined) {
        const e =
          p.expenseIds[ord] === undefined
            ? undefined
            : candidates.find((c) => c.expenseId === p.expenseIds[ord]);
        return e === undefined ? undefined : choose(e);
      }
      const hits = matches(ctx, candidates, t);
      if (hits.length === 1) return choose(hits[0]!);
      if (hits.length > 1) {
        // Still two: ask again once with just those, then drop it (r5 #6).
        if (p.again === true) {
          done();
          return say(CORRECTION_STILL_TWO_TEXT, 'correction:still_two');
        }
        return ask(ctx, p.intent, hits, {
          ...(p.orNew !== undefined ? { orNew: p.orNew } : {}),
          again: true,
        });
      }
      return undefined;
    },

    doubleSend(ctx, text) {
      const k = key(ctx.trip.groupId, ctx.me.memberId);
      const prev = lastSaid.get(k);
      const said = sameText(text);
      lastSaid.set(k, { text: said, messageId: ctx.messageId, at: ctx.now });
      if (prev === undefined || prev.text !== said || said.length === 0) return undefined;
      if (parseIso(ctx.now) - parseIso(prev.at) > DOUBLE_SEND_MS) return undefined;
      if (!ledger.isFamilyPot(ctx.trip) || safety.isMinor(ctx.me, ctx.now)) return undefined;
      const fromIt = loggedOf(ctx.stores, ctx.trip).some(
        (e) =>
          e.sourceRef.kind === 'message' &&
          (e.sourceRef.id === prev.messageId || e.sourceRef.id.startsWith(`${prev.messageId}#`)),
      );
      if (!fromIt) return undefined;
      pending.set(k, { kind: 'another', orNew: later(ctx, text), ...asked(ctx) });
      return say(DOUBLE_SEND_TEXT, 'correction:double_send');
    },

    apply(input) {
      const { stores, trip, me, now, intent } = input;
      // T-336 r2 #2: a new fix from this member replaces their older question
      pending.delete(key(trip.groupId, me.memberId));
      // T-261: on a friends trip only an amount fix comes here (T-336: of any
      // expense the asker logged or paid; an unmarked "<thing> was N" only of
      // one converted at a reference rate); refunds and deletes keep the
      // friends flows (👎 / undo on the logged line).
      const fxOnly = !ledger.isFamilyPot(trip);
      // T-380: a delete of a logged expense takes this path too (asked first, below).
      if (
        fxOnly &&
        intent.kind !== 'amount' &&
        intent.kind !== 'maybe' &&
        intent.kind !== 'unclear' &&
        intent.kind !== 'delete'
      )
        return undefined;
      if (safety.isMinor(me, now)) return undefined;
      // T-343 (r1): a member who may not change the ledger by age (never a
      // minor here: the loop refuses those first) reads exactly as an adult
      // until the reader would target an existing expense: `ask`,
      // `confirmAmount` and `run` (via `applyCore`) refuse then, and the
      // maybe-path below asks only "a new one?". A line that names nothing
      // logged falls through (undefined) to the expense reader, as for anyone.
      const ageNo = ageRefusalOf(input);
      const all = loggedOf(stores, trip);
      // T-261 r3: on a friends trip only the asker's own expenses (they logged
      // or paid it, as for undo) are candidates.
      const logged = all.filter((e) => mayCorrect(input, e));
      if (intent.kind === 'unclear')
        return fxOnly && logged.length === 0
          ? undefined
          : say(correctionWhichText(trip.currency), 'correction:unclear');
      // T-336: on a friends trip, a fix of someone else's expense is never read
      // as a new one: it says who can change it.
      const anyoneMayByAge = (e: Expense): boolean =>
        [...e.paidBy.map((p) => p.memberId), e.createdBy].some((id) => {
          const who = input.members.find((m) => m.memberId === id);
          return who !== undefined && ageRefusalOf({ ...input, me: who }) === undefined;
        });
      const theirs = (list: readonly Expense[]): CorrectionOutcome | undefined => {
        const e = list.find((x) => !mayChangeExpense(x, me.memberId, now));
        if (!fxOnly || (intent.kind !== 'amount' && intent.kind !== 'delete') || e === undefined)
          return undefined;
        // a booking's price follows its receipt, whoever asks
        if (e.sourceRef.kind === 'booking')
          return say(CORRECTION_BOOKING_TEXT, 'correction:booking');
        // T-392: when the age rule (D-092) refuses the asker and everyone who
        // could change it (its payer, its logger), the age reason comes first,
        // never "only Dean can change that one" when Dean can't either.
        if (ageNo !== undefined && !anyoneMayByAge(e))
          return say(ageNo.text, `correction:${ageNo.cause}`);
        return say(notYoursText(e, input.members), 'correction:not_yours');
      };
      if (
        fxOnly &&
        logged.length === 0 &&
        intent.kind !== 'amount' &&
        intent.kind !== 'maybe' &&
        intent.kind !== 'delete'
      )
        return undefined;

      if (intent.kind === 'maybe') {
        // Only when that thing was logged this trip day: else a new expense, as before.
        const today = tripDay(now, trip.timeZone);
        const sameDay = (list: readonly Expense[]): Expense[] =>
          newestFirst(
            list.filter(
              (e) =>
                rank(e, intent.subject) === 2 && tripDay(e.occurredAt, trip.timeZone) === today,
            ),
          );
        const own = sameDay(logged);
        // SC-38: on a friends trip, one of that name today that the asker may not
        // change (someone else's) is never changed and never silently logged
        // twice: only "a new one?", as for a member the age rules keep off the tab.
        const othersOnly = fxOnly && own.length === 0;
        const same = othersOnly ? sameDay(all) : own;
        if (same.length === 0) return undefined;
        if (intent.currency !== undefined && intent.currency !== trip.currency) return undefined;
        let to: Money;
        try {
          to = parseDecimal(intent.amount, trip.currency);
        } catch {
          return undefined;
        }
        // T-719: a question from a member the age rules keep off the ledger ("taxi came to 40?")
        // is the age line, before the duplicate check (which names the logged one's payer and
        // amount): nothing is asked, kept or logged. Their statement is unchanged.
        if (
          ageNo !== undefined &&
          /\?[\s\p{Extended_Pictographic}\u{FE0F}]*$/u.test(input.text ?? '')
        )
          return say(ageNo.text, `correction:${ageNo.cause}`);
        const orNew = later(input, input.text ?? '');
        const e = same[0]!;
        // T-343 (r1): never the change half for a member who may not change the
        // ledger by age: only "a new one?" (so nothing is logged twice silently);
        // yes or "a new one" logs it, as the adult's "a new one" does.
        if (
          (ageNo !== undefined || othersOnly) &&
          (same.length > 1 || to.amountMinor !== e.amount.amountMinor)
        ) {
          pending.set(key(trip.groupId, me.memberId), {
            kind: 'another',
            orNew,
            newOnly: true,
            ...asked(input),
          });
          const payer = payerName(input.members, e.paidBy[0]?.memberId);
          const at = formatClockTime(e.occurredAt, trip.timeZone);
          return sayRecord(
            `already have a ${formatMoney(e.amount)} ${label(e)} on ${payer} from ${at}. log a new ${formatMoney(to)} one?`,
            'correction:new_only',
            [e],
            `already have that one, ${formatMoney(e.amount)} on ${payer} from ${at}. log a new ${formatMoney(to)} one?`,
          );
        }
        // Two or more of that name today: which one, or a new one (r5 #2).
        if (same.length > 1) return ask(input, amountIntent(intent), same, { orNew });
        if (to.amountMinor === e.amount.amountMinor) {
          // The same thing at the same price today: a second one, or a repeat? (r5 #2)
          pending.set(key(trip.groupId, me.memberId), {
            kind: 'another',
            orNew,
            ...asked(input),
          });
          return sayRecord(
            `already have a ${formatMoney(e.amount)} ${label(e)} on ${payerName(input.members, e.paidBy[0]?.memberId)} from ${formatClockTime(e.occurredAt, trip.timeZone)}. another one?`,
            'correction:another',
            [e],
            `already have that one, ${formatMoney(e.amount)} on ${payerName(input.members, e.paidBy[0]?.memberId)} from ${formatClockTime(e.occurredAt, trip.timeZone)}. another one?`,
          );
        }
        pending.set(key(trip.groupId, me.memberId), {
          kind: 'change_or_new',
          intent,
          expenseId: e.expenseId,
          version: versionOf(stores, e),
          orNew,
          ...asked(input),
        });
        return sayRecord(
          `change the ${formatMoney(e.amount)} ${label(e)} to ${formatMoney(to)}, or a new one?`,
          'correction:change_or_new',
          [e],
          `change that ${formatMoney(e.amount)} to ${formatMoney(to)}, or a new one?`,
        );
      }

      // T-336: on a friends trip with nothing of the asker's to fix, only
      // someone else's expense named or replied to is answered here.
      const friendsNone = fxOnly && logged.length === 0;
      const not = intent.kind === 'amount' ? intent.not : undefined;
      /**
       * T-336 r1 (correctness #2, #3): edit only when the fix is unmistakable.
       * "…, not €24" must match the expense; an amount with no currency mark
       * and no "not N" ("make it 8", "it's 8"), a new amount 10× or a tenth of
       * the old one, or an unnamed fix after the chat moved on: confirmed first
       * ("change the €24 cocktails on Dean to €8?"), never edited.
       */
      const go = (e: Expense, settled = true): CorrectionOutcome => {
        if (intent.kind !== 'amount') return run(input, intent, e);
        // T-336 r2 #3: anything it would refuse (€0, another currency, under
        // one unit for a non-payer, a booking, "already €N") is said now,
        // never offered as "change … to …?" first
        const no = correctionRefusal(input, intent, e);
        if (no !== undefined) return no;
        if (not !== undefined && !wasAmount(e, not, trip)) return ask(input, intent, [e]);
        const to = parseDecimal(intent.amount, trip.currency);
        const was = e.amount.amountMinor;
        const bare = intent.currency === undefined && not === undefined;
        const wild = to.amountMinor >= was * 10 || to.amountMinor * 10 <= was;
        if (bare || wild || !settled) return confirmAmount(input, intent, e, to);
        return run(input, intent, e);
      };
      const checked = (e: Expense): CorrectionOutcome => go(e);

      // A reply names its expense.
      if (input.repliedExpenseId !== undefined && input.repliedExpenseId !== '') {
        const e = logged.find((x) => x.expenseId === input.repliedExpenseId);
        if (e !== undefined) return checked(e);
        if (fxOnly) {
          const replied = all.find((x) => x.expenseId === input.repliedExpenseId);
          return replied === undefined ? undefined : theirs([replied]); // T-261: else not ours
        }
      }
      const subject = 'subject' in intent ? intent.subject : undefined;
      if (subject === undefined) {
        // T-336: nothing named and no logged line replied to. Right after the
        // asker's own expense was logged or changed (the group's latest ledger
        // change, in the audit log), "actually it was €26" / "no, 26 not 24"
        // is about that one. Anything less sure is asked (r4 #7), never guessed.
        const near = justChanged(stores, trip, now).filter(
          (e) => not === undefined || wasAmount(e, not, trip),
        );
        // r1 (correctness #1): only when said to Trav by name or as a reply to
        // Trav, never from the reply window or a follow-up.
        if (input.named !== true)
          return fxOnly ? undefined : say(correctionWhichText(trip.currency), 'correction:which');
        const mine = near.filter((e) => mayCorrect(input, e));
        if (near.length === 1 && mine.length === 1) {
          const e = mine[0]!;
          // r1 (correctness #2): and only while nobody (Trav included) has
          // written since that change's line; else confirmed first.
          return mayChangeExpense(e, me.memberId, now)
            ? go(e, input.quiet === true)
            : ask(input, intent, [e]);
        }
        if (mine.length > 1) return ask(input, intent, newestFirst(mine));
        const other = theirs(near);
        if (other !== undefined) return other;
        if (not !== undefined) {
          const was = newestFirst(logged.filter((e) => wasAmount(e, not, trip)));
          if (was.length > 0) return ask(input, intent, was);
        }
        if (friendsNone) return undefined;
        return say(correctionWhichText(trip.currency), 'correction:which');
      }
      const picked = pickBySubject(logged, subject);
      if (friendsNone || (fxOnly && picked.kind === 'none')) {
        // T-261: naming no expense of the asker's on a friends trip: someone
        // else's is said (T-336); an unmarked line or nothing named at all
        // keeps the friends flows, a marked one is asked about.
        const other: Picked =
          intent.kind === 'amount' || intent.kind === 'delete'
            ? pickBySubject(all, subject)
            : { kind: 'none' };
        if (other.kind === 'one') return theirs([other.expense]);
        if (other.kind === 'many') return theirs(other.expenses);
        // r1 (correctness #4): no expense of that name at all: the friends
        // flows read it ("wait, dinner was €80" asks who's in), as before.
        return undefined;
      }
      if (intent.kind === 'delete') {
        // A delete naming no expense is someone else's command (r4 #5).
        if (picked.kind === 'none') return undefined;
        // T-380: a delete is always confirmed first ("yes" takes it off), on a
        // friends trip and (r2 #3) in a family pot too, where an exact name used
        // to delete at once. `ask` keeps the age checks (D-092) and only the
        // asker's own "yes" answers it.
        return ask(input, intent, picked.kind === 'one' ? [picked.expense] : picked.expenses);
      }
      if (picked.kind === 'none')
        return say(correctionWhichText(trip.currency), 'correction:which');
      if (picked.kind === 'many') {
        // T-336: "the wine was $50 not $45" picks the $45 one of two wines.
        const was = not === undefined ? [] : picked.expenses.filter((e) => wasAmount(e, not, trip));
        if (was.length === 1) return go(was[0]!);
        return ask(input, intent, was.length > 1 ? was : picked.expenses);
      }
      return checked(picked.expense);
    },
  };
}

function amountIntent(
  i: Extract<CorrectionIntent, { kind: 'maybe' }>,
): Extract<CorrectionIntent, { kind: 'amount' }> {
  return {
    kind: 'amount',
    amount: i.amount,
    ...(i.currency !== undefined ? { currency: i.currency } : {}),
    subject: i.subject,
  };
}

// ---------- applying it ----------

/**
 * T-261: converted at a live reference rate (another currency, rate on
 * record from the live adapter). Fixture-rate conversions keep the friends
 * flows exactly as before.
 */
/**
 * Who may change or undo an expense on a friends trip: whoever logged it or
 * paid it (T-010 r1 #12). The loop's undo uses the same predicate.
 */
export function mayChangeExpense(e: Expense, memberId: MemberId, now: IsoDateTime): boolean {
  if (isPayer(e, memberId)) return true;
  // T-336 safety #2b: whoever logged someone else's expense may change it only
  // for a while after logging it; after that, only the payer.
  return e.createdBy === memberId && parseIso(now) - parseIso(e.createdAt) <= LOGGER_EDIT_WINDOW_MS;
}

/** T-336 safety #2b: how long a logger who is not the payer may still change it. */
export const LOGGER_EDIT_WINDOW_MS = 15 * 60 * 1000;

export function isPayer(e: Expense, memberId: MemberId): boolean {
  return e.paidBy.some((p) => p.memberId === memberId);
}

/** T-336 safety #3: a minor never changes the ledger by a fix or an undo. */
export const MINOR_LEDGER_TEXT = 'an adult on the trip can change that';

/**
 * T-343: the same refusal for a member whose age isn't confirmed, in a group
 * that is age-restricted (family mode, or ages unconfirmed). It never says
 * there is a minor and never tells an adult they are not one.
 */
export const AGE_UNCONFIRMED_LEDGER_TEXT = 'a confirmed adult on the trip can change that';

/** T-343: why this member may not change an existing ledger entry by age (`safety.mayChangeLedger`). */
export interface LedgerAgeRefusal {
  readonly text: string;
  /** `minor` (T-336) or `age` (T-343). */
  readonly cause: 'minor' | 'age';
  /** T-370: nobody in the group may change the ledger by age (the text says why and the fix). */
  readonly noAdult?: true;
}

/**
 * T-343: undefined when `me` may change or undo an existing ledger entry by
 * age; else the line and its cause. A group that is not found fails closed.
 */
export function ledgerAgeRefusal(
  group: Group | undefined,
  members: readonly Member[],
  me: Member,
  now: IsoDateTime,
): LedgerAgeRefusal | undefined {
  if (safety.isMinor(me, now)) return { text: MINOR_LEDGER_TEXT, cause: 'minor' };
  if (group !== undefined && safety.mayChangeLedger(group, members, me, now)) return undefined;
  // T-370: nobody in the group may: say why and what fixes it (`ingest/noAdult.ts`)
  const nobody = group === undefined ? undefined : noAdultTabRefusal(group, members, me, now);
  if (nobody !== undefined) return { text: nobody, cause: 'age', noAdult: true };
  return { text: AGE_UNCONFIRMED_LEDGER_TEXT, cause: 'age' };
}

/** T-343: `ledgerAgeRefusal` for a correction context (the group read from the store). */
function ageRefusalOf(
  ctx: Pick<CorrectionContext, 'stores' | 'trip' | 'members' | 'me' | 'now'>,
): LedgerAgeRefusal | undefined {
  const group = ctx.stores.group.groups.get(ctx.trip.groupId);
  return ledgerAgeRefusal(group, ctx.members, ctx.me, ctx.now);
}

/**
 * T-261 r3: what this correction reader may touch. A family pot: any logged
 * expense, as before. A friends trip: only an expense the asker logged or
 * paid (`mayChangeExpense`). SC-38 / T-326: that holds for an unmarked "the
 * taxi was 25" (`maybe`) too, which before read only an expense converted at
 * a live rate; the maybe path still asks first ("change the €20 taxi to €25,
 * or a new one?") and only about one of that name logged this trip day.
 */
function mayCorrect(ctx: Pick<CorrectionContext, 'trip' | 'me' | 'now'>, e: Expense): boolean {
  if (ledger.isFamilyPot(ctx.trip)) return true;
  return mayChangeExpense(e, ctx.me.memberId, ctx.now);
}

/** T-336: the expense was `not` ("26 not 24"), in the trip currency or as paid. */
function wasAmount(e: Expense, not: string, trip: Trip): boolean {
  let m: Money;
  try {
    m = parseDecimal(not, trip.currency);
  } catch {
    return false;
  }
  if (e.amount.amountMinor === m.amountMinor) return true;
  const o = e.original?.amount;
  if (o === undefined) return false;
  try {
    return parseDecimal(not, o.currency).amountMinor === o.amountMinor;
  } catch {
    return false;
  }
}

/** T-336: who may change `e` on a friends trip, by name: the payer (safety #2b). */
export function notYoursText(e: Expense, members: readonly Member[]): string {
  const ids = [...new Set(e.paidBy.map((p) => p.memberId))];
  const names = ids
    .map((id) => members.find((m) => m.memberId === id)?.displayName)
    .filter((n): n is string => n !== undefined)
    .map((n) => sanitizeInline(n, 40));
  const who = names.length === 0 ? 'whoever paid' : names.join(' or ');
  return `only ${who} can change that one`;
}

/**
 * T-261 r3: whether `memberId` may put back the correction `event`. Never a
 * minor (T-336 safety #3), nor (T-343) a member whose age isn't confirmed in
 * an age-restricted group (`safety.mayChangeLedger`). A family pot: any
 * adult, as before. A friends trip: the payer always; whoever logged it only
 * in its first 15 minutes.
 */
export function mayRevertCorrection(
  stores: Stores,
  trip: Trip,
  memberId: MemberId,
  event: AuditEvent,
  now: IsoDateTime,
): boolean {
  const who = stores.group.members.get(memberId);
  if (who === undefined || safety.isMinor(who, now)) return false;
  // T-343: nor anyone whose age isn't confirmed in an age-restricted group
  const members = stores.group.members.listByGroup(trip.groupId);
  if (ageRefusalOf({ stores, trip, members, me: who, now }) !== undefined) return false;
  if (ledger.isFamilyPot(trip)) return true;
  const id = event.payload['expenseId'];
  const e = typeof id === 'string' ? stores.group.expenses.get(id) : undefined;
  return e !== undefined && mayChangeExpense(e, memberId, now);
}

export function isLiveConverted(e: Expense): boolean {
  return (
    e.status === 'logged' &&
    e.original !== undefined &&
    e.original.amount.currency !== e.amount.currency &&
    e.original.source !== undefined &&
    LIVE_FX_SOURCES.includes(e.original.source)
  );
}

/** " · €312 so far" on a family pot; nothing on a friends trip (T-261). */
function soFar(stores: Stores, trip: Trip, now: IsoDateTime): string {
  return ledger.isFamilyPot(trip) ? potSoFar(familyPotFor(stores, trip, now)) : '';
}

interface Restore {
  readonly status: Expense['status'];
  readonly amount: Money;
  readonly paidBy: Expense['paidBy'];
  readonly split: Expense['split'];
  readonly original?: Expense['original'];
}

function restoreOf(e: Expense): Restore {
  return {
    status: e.status,
    amount: e.amount,
    paidBy: e.paidBy,
    split: e.split,
    ...(e.original !== undefined ? { original: e.original } : {}),
  };
}

function splitCtx(members: readonly Member[]): ledger.SplitContext {
  const order = members.map((m) => m.memberId);
  const universe = members.filter((m) => m.active).map((m) => m.memberId);
  return { memberOrder: order, participantsUniverse: universe };
}

/** Is there another logged expense with the same name (so the line must say which)? */
function hasTwin(stores: Stores, trip: Trip, e: Expense): boolean {
  return loggedOf(stores, trip).some((x) => x.expenseId !== e.expenseId && label(x) === label(e));
}

function applyTo(
  ctx: CorrectionContext,
  intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>,
  target: Expense,
): CorrectionOutcome {
  return applyCore(ctx, intent, target, false)!;
}

/**
 * T-336 r2 #3: what `applyTo` would refuse or answer without changing
 * anything (a booking, a zero, another currency, under one unit for a
 * non-payer, "already €N", a split it can't rescale), so Trav never asks
 * "change … to €0?" and then refuses. Undefined: it would change the tab.
 */
export function correctionRefusal(
  ctx: CorrectionContext,
  intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>,
  target: Expense,
): CorrectionOutcome | undefined {
  return applyCore(ctx, intent, target, true);
}

function applyCore(
  ctx: CorrectionContext,
  intent: Exclude<CorrectionIntent, { kind: 'unclear' } | { kind: 'maybe' }>,
  target: Expense,
  dry: boolean,
): CorrectionOutcome | undefined {
  const { stores, trip, members, me, now } = ctx;
  // T-343: never changed by someone who may not by age (the callers refuse first; a backstop)
  const ageNo = ageRefusalOf(ctx);
  if (ageNo !== undefined) return say(ageNo.text, `correction:${ageNo.cause}`);
  const sctx = splitCtx(members);
  // A booking's expense follows its receipt (refunds go through the booking).
  if (target.sourceRef.kind === 'booking')
    return say(CORRECTION_BOOKING_TEXT, 'correction:booking');
  const twin = hasTwin(stores, trip, target);
  const payer = payerName(members, target.paidBy[0]?.memberId);
  const which = twin ? ` (${payer}'s, ${formatClockTime(target.occurredAt, trip.timeZone)})` : '';
  // T-336 safety #2a: every line says whose money it was (the twin form already does).
  const on = twin ? '' : ` on ${payer}`;
  // T-336 safety #2c: below one whole unit of the currency only the payer may take it.
  const unit = money(10 ** currencyExponent(trip.currency), trip.currency);
  const tooLow = (minor: number): CorrectionOutcome | undefined =>
    minor < unit.amountMinor && !isPayer(target, me.memberId)
      ? say(underUnitText(payer, unit), 'correction:under_unit')
      : undefined;

  const remove = (cause: 'deleted' | 'refunded'): CorrectionOutcome => {
    const undone: Expense = { ...target, status: 'undone' };
    stores.group.expenses.replace(undone, ledger.buildLedgerEntries(undone, sctx));
    stores.group.audit.append({
      groupId: trip.groupId,
      tripId: trip.tripId,
      type: 'ledger.entry_deleted',
      actor: { kind: 'member', id: me.memberId },
      visibility: 'group',
      payload: {
        expenseId: target.expenseId,
        memberId: me.memberId,
        before: { status: 'logged', amountMinor: target.amount.amountMinor },
        after: { status: 'undone' },
        messageId: ctx.messageId,
        via: 'text',
        cause,
        correction: true,
        replyMessageId: ctx.replyId,
        restore: restoreOf(target),
      },
    });
    // T-380: the pot total only on a family pot; a friends trip has none (T-261)
    const sofar = ledger.isFamilyPot(trip) ? potSoFar(familyPotFor(stores, trip, now)) : '';
    return sayRecord(
      cause === 'refunded'
        ? `refund: ${label(target)}${which} ${formatMoney(target.amount)}${on} back in full, it's off the tab${sofar}`
        : undoneText(target, members, trip.timeZone, { twin, sofar }),
      `correction:${cause}`,
      [target],
    );
  };

  if (intent.kind === 'delete') return dry ? undefined : remove('deleted');
  if (intent.currency !== undefined && intent.currency !== trip.currency)
    return say(correctionCurrencyText(trip.currency), 'correction:currency');
  let given: Money;
  try {
    given = parseDecimal(intent.amount, trip.currency);
  } catch {
    return say(correctionWhichText(trip.currency), 'correction:amount');
  }
  if (given.amountMinor <= 0) return say(correctionWhichText(trip.currency), 'correction:amount');
  if (target.amount.currency !== trip.currency)
    return say(correctionWhichText(trip.currency), 'correction:fx');
  if (target.paidBy.length !== 1) return say(CORRECTION_SPLIT_TEXT, 'correction:payers');

  let after: Money;
  if (intent.kind === 'refund') {
    const left = target.amount.amountMinor - given.amountMinor;
    if (left < 0)
      return sayRecord(
        refundTooBigText(label(target), target.amount),
        'correction:refund_big',
        [target],
        refundTooBigText('that one', target.amount),
      );
    const low = tooLow(left);
    if (low !== undefined) return low;
    if (left === 0) return dry ? undefined : remove('refunded');
    after = money(left, trip.currency);
  } else {
    after = given;
    const low = tooLow(after.amountMinor);
    if (low !== undefined) return low;
    if (after.amountMinor === target.amount.amountMinor)
      return sayRecord(
        `${label(target)} is already ${formatMoney(after)}`,
        'correction:same',
        [target],
        `that one's already ${formatMoney(after)}`,
      );
  }
  // A split that carries amounts (exact shares, line items) no longer sums at
  // the new total: on one pot the split is only a record, so it becomes an
  // equal split among the same people (lossless for "who paid"; undo restores it).
  // T-261: on a friends trip the split is who owes what, so amounts are
  // scaled to the new total instead (`convertSplit`, sums exactly).
  let split: Expense['split'];
  if (!ledger.isFamilyPot(trip)) {
    try {
      split = convertSplit(target.split, after);
    } catch {
      return say(CORRECTION_SPLIT_TEXT, 'correction:split');
    }
  } else
    split =
      target.split.method === 'exact'
        ? { method: 'equal', participants: target.split.amounts.map((a) => a.memberId) }
        : target.split.method === 'itemized'
          ? { method: 'equal', participants: target.split.participants }
          : target.split;
  if (dry) return undefined;
  const { original: _original, ...rest } = target;
  const updated: Expense = {
    ...rest,
    amount: after,
    paidBy: [{ memberId: target.paidBy[0]!.memberId, amount: after }],
    split,
  };
  stores.group.expenses.replace(updated, ledger.buildLedgerEntries(updated, sctx));
  stores.group.audit.append({
    groupId: trip.groupId,
    tripId: trip.tripId,
    type: 'ledger.entry_edited',
    actor: { kind: 'member', id: me.memberId },
    visibility: 'group',
    payload: {
      expenseId: target.expenseId,
      memberId: me.memberId,
      before: { amountMinor: target.amount.amountMinor, currency: target.amount.currency },
      after: { amountMinor: after.amountMinor, currency: after.currency },
      cause: intent.kind === 'refund' ? 'refund' : 'correction',
      messageId: ctx.messageId,
      correction: true,
      replyMessageId: ctx.replyId,
      restore: restoreOf(target),
    },
  });
  const head = intent.kind === 'refund' ? 'refund' : 'fixed';
  return sayRecord(
    `${head}: ${label(target)}${which} ${formatMoney(target.amount)} → ${formatMoney(after)}${on}${soFar(stores, trip, now)}`,
    `correction:${intent.kind}`,
    [target],
  );
}

// ---------- undo of a correction (r4 #4) ----------

const LEDGER_CHANGES = [
  'ledger.entry_created',
  'ledger.entry_edited',
  'ledger.entry_deleted',
] as const;

function isCorrection(e: AuditEvent): boolean {
  return e.payload['correction'] === true && typeof e.payload['replyMessageId'] === 'string';
}

/** A correction, refund or delete from this flow (undoable by "undo", r4 #4). */
export function isCorrectionEvent(e: AuditEvent): boolean {
  return isCorrection(e);
}

/** T-336: Trav's "fixed:" / "refund:" / "undone:" line for a correction event. */
export function correctionLineOf(e: AuditEvent): string | undefined {
  const id = e.payload['replyMessageId'];
  return typeof id === 'string' ? id : undefined;
}

function reverted(events: readonly AuditEvent[], id: string): boolean {
  return events.some((e) => e.payload['revertOf'] === id);
}

/**
 * T-336: the group's latest ledger change (group-visible, from the audit log,
 * the source of truth for what Trav last changed), if any.
 */
export function latestLedgerChange(stores: Stores, groupId: string): AuditEvent | undefined {
  return stores.group.audit
    .listByGroup(groupId, { types: [...LEDGER_CHANGES] })
    .filter((e) => e.visibility === 'group')
    .at(-1);
}

/**
 * T-336: the expenses of the group's latest ledger change, while it is still
 * fresh (`CORRECTION_QUESTION_TTL_MS`): the one edited or put back, or every
 * expense one message logged (created at the same instant by the same
 * member). Empty after a delete, an undo, or nothing recent.
 */
export function justChanged(stores: Stores, trip: Trip, now: IsoDateTime): Expense[] {
  const events = stores.group.audit
    .listByGroup(trip.groupId, { types: [...LEDGER_CHANGES] })
    .filter((e) => e.visibility === 'group');
  const last = events.at(-1);
  if (last === undefined || last.type === 'ledger.entry_deleted') return [];
  if (parseIso(now) - parseIso(last.ts) > CORRECTION_QUESTION_TTL_MS) return [];
  const batch =
    last.type === 'ledger.entry_created'
      ? events.filter(
          (e) =>
            e.type === 'ledger.entry_created' &&
            e.ts === last.ts &&
            e.actor.kind === last.actor.kind &&
            e.actor.id === last.actor.id,
        )
      : [last];
  const ids = [...new Set(batch.map((e) => e.payload['expenseId']))];
  return ids
    .map((id) => (typeof id === 'string' ? stores.group.expenses.get(id) : undefined))
    .filter(
      (e): e is Expense => e !== undefined && e.status === 'logged' && e.tripId === trip.tripId,
    );
}

/** The correction Trav's line `replyMessageId` reported, if it is still undoable. */
export function correctionByLine(
  stores: Stores,
  groupId: string,
  replyMessageId: string,
): AuditEvent | undefined {
  const events = stores.group.audit.listByGroup(groupId, { types: [...LEDGER_CHANGES] });
  const hit = events.find((e) => isCorrection(e) && e.payload['replyMessageId'] === replyMessageId);
  return hit === undefined || reverted(events, hit.id) ? undefined : hit;
}

/** The group's latest ledger change, if it is a correction not yet undone. */
export function latestCorrection(stores: Stores, groupId: string): AuditEvent | undefined {
  const events = stores.group.audit.listByGroup(groupId, { types: [...LEDGER_CHANGES] });
  const last = events.at(-1);
  return last !== undefined && isCorrection(last) && !reverted(events, last.id) ? last : undefined;
}

export const NOTHING_MORE_TO_UNDO_TEXT =
  'nothing more to undo. reply undo on a logged line to take that one off';

/** T-261 r3: the group's latest ledger change, when it put a correction back. */
export function latestRevert(stores: Stores, groupId: string): AuditEvent | undefined {
  const last = stores.group.audit.listByGroup(groupId, { types: [...LEDGER_CHANGES] }).at(-1);
  return last !== undefined && typeof last.payload['revertOf'] === 'string' ? last : undefined;
}

/** The group's latest ledger change put a correction back (r5 #5). */
export function latestIsRevert(stores: Stores, groupId: string): boolean {
  const last = stores.group.audit.listByGroup(groupId, { types: [...LEDGER_CHANGES] }).at(-1);
  return last !== undefined && typeof last.payload['revertOf'] === 'string';
}

/**
 * Puts the expense back as it was before `event` (audited, `cause: 'undo'`).
 * Only when it is still exactly what the correction left; otherwise nothing
 * changes and Trav says so.
 */
export function revertCorrection(
  ctx: Omit<CorrectionContext, 'replyId'>,
  event: AuditEvent,
): CorrectionOutcome {
  const { stores, trip, members, me, now } = ctx;
  // T-343: a backstop; every caller checks `mayRevertCorrection` first
  const ageNo = ageRefusalOf(ctx);
  if (ageNo !== undefined) return say(ageNo.text, `undo:${ageNo.cause}`);
  const expenseId = event.payload['expenseId'];
  const restore = event.payload['restore'] as Restore | undefined;
  const current = typeof expenseId === 'string' ? stores.group.expenses.get(expenseId) : undefined;
  if (current === undefined || restore === undefined || current.tripId !== trip.tripId)
    return say(CORRECTION_CHANGED_SINCE_TEXT, 'correction:undo_gone');
  const after = event.payload['after'] as { amountMinor?: number; status?: string } | undefined;
  const wasDelete = event.type === 'ledger.entry_deleted';
  const unchanged = wasDelete
    ? current.status === 'undone'
    : current.status === 'logged' && current.amount.amountMinor === after?.amountMinor;
  if (!unchanged) return say(CORRECTION_CHANGED_SINCE_TEXT, 'correction:undo_changed');
  const { original: _o, ...rest } = current;
  const back: Expense = {
    ...rest,
    status: restore.status,
    amount: restore.amount,
    paidBy: restore.paidBy,
    split: restore.split,
    ...(restore.original !== undefined ? { original: restore.original } : {}),
  };
  stores.group.expenses.replace(back, ledger.buildLedgerEntries(back, splitCtx(members)));
  stores.group.audit.append({
    groupId: trip.groupId,
    tripId: trip.tripId,
    type: 'ledger.entry_edited',
    actor: { kind: 'member', id: me.memberId },
    visibility: 'group',
    payload: {
      expenseId: current.expenseId,
      memberId: me.memberId,
      before: wasDelete
        ? { status: 'undone' }
        : { amountMinor: current.amount.amountMinor, currency: current.amount.currency },
      after: wasDelete
        ? { status: 'logged', amountMinor: back.amount.amountMinor }
        : { amountMinor: back.amount.amountMinor, currency: back.amount.currency },
      cause: 'undo',
      revertOf: event.id,
      messageId: ctx.messageId,
    },
  });
  const pot = soFar(stores, trip, now);
  return sayRecord(
    wasDelete
      ? `put back: ${formatMoney(back.amount)} ${label(back)} on ${payerName(members, back.paidBy[0]?.memberId)}${pot}`
      : `put back: ${label(back)} ${formatMoney(back.amount)} on ${payerName(members, back.paidBy[0]?.memberId)}${pot}`,
    'correction:undo',
    [back],
  );
}
