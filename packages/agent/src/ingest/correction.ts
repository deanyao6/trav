/**
 * T-226 r3 (D-060): corrections, refunds and deletes on a family pot, read by
 * rules before any model call, so a fix never lands as a second expense.
 *
 *  - A correction ("@trav actually the taxi was €40", "it was €40", "the taxi
 *    should be €40", "make that €40", "change the taxi to €40", or a reply to
 *    a "logged:" line with a bare amount) edits the matching expense in place
 *    (`expenses.replace`, `ledger.entry_edited` with before/after, the same
 *    edit path as T-067's posted card charges), confirmed in one line:
 *    "fixed: taxi €45 → €40 · €40 of €1,500 so far". "@trav undo" on the
 *    logged line still removes it.
 *  - A refund ("@trav got a €20 refund for the dinner", "got €20 back on the
 *    taxi", "the museum refunded €10") takes the amount off that expense (the
 *    ledger has no negative entries; the expense is edited down, so totals,
 *    categories and who paid still sum). A refund of the whole amount removes
 *    it; more than the amount is asked about.
 *  - A delete ("@trav delete the taxi", "remove the taxi") removes it the same
 *    way 👎 does (`status: 'undone'`, `ledger.entry_deleted`).
 *
 * Which expense: the one the message replies to, else the most recent logged
 * expense whose description names the thing, else (no thing named) the
 * newest expense if it was logged inside the reply window. Nothing clear: one
 * question, nothing changes.
 * Only the family pot uses this today: a friends trip keeps its existing
 * flows (an edit there would move shares, which wants its own review).
 */
import type { Expense, IsoDateTime, Member, MemberId, Money, Stores, Trip } from '@trav/core';
import { formatMoney, ledger, money, parseDecimal, parseIso, safety } from '@trav/core';
import { familyPotFor } from '../balances/pot.js';
import { sanitizeInline } from '../context/groupContext.js';
import { potSoFar } from '../render/expenseConfirm.js';
import { commandText } from '../settings/parse.js';

export type CorrectionIntent =
  | {
      readonly kind: 'amount';
      readonly amount: string;
      readonly currency?: string;
      readonly subject?: string;
    }
  | {
      readonly kind: 'refund';
      readonly amount: string;
      readonly currency?: string;
      readonly subject?: string;
    }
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
const AMT = String.raw`([€$£])?\s?(\d{1,6}(?:[.,]\d{1,2})?)\s?(€|eur|euros?|usd|dollars|gbp|pounds)?`;
/** The thing: a few words, no amounts. */
const SUBJ = String.raw`((?:[a-z][a-z'&-]*)(?:\s+[a-z][a-z'&-]*){0,4})`;
const THE = String.raw`(?:(?:the|our|my|that|this)\s+)?`;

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
  return { amount: num.replace(',', '.'), ...(currency !== undefined ? { currency } : {}) };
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
]);

function subjectOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim().replace(/\s+/g, ' ');
  if (s.length === 0 || NOT_A_THING.has(s)) return undefined;
  return s;
}

interface Rule {
  readonly re: RegExp;
  readonly kind: 'amount' | 'refund';
  /** Index of the subject group, if any. */
  readonly subj?: number;
  /** Index of the first amount group (symbol). */
  readonly amt: number;
  /** Only as a reply to a logged expense line. */
  readonly replyOnly?: boolean;
}

const RULES: readonly Rule[] = [
  // "actually the taxi was €40" / "actually the taxi was €40 not €45"
  {
    re: new RegExp(
      String.raw`^(?:(?:no|oops|sorry|wait),?\s+)?actually,?\s+${THE}${SUBJ}\s+(?:was|were|is|are|cost|costs|came to|should be|should have been)\s+${AMT}(?:,?\s+not\s+.*)?$`,
    ),
    kind: 'amount',
    subj: 1,
    amt: 2,
  },
  // "the taxi should be €40" / "the taxi should have been €40"
  {
    re: new RegExp(
      String.raw`^${THE}${SUBJ}\s+should (?:be|have been)\s+${AMT}(?:,?\s+not\s+.*)?$`,
    ),
    kind: 'amount',
    subj: 1,
    amt: 2,
  },
  // "it was €40", "actually it was €40", "that should be €40", "no, it was €40"
  {
    re: new RegExp(
      String.raw`^(?:(?:no|oops|sorry|wait),?\s+)?(?:actually,?\s+)?(?:it|that)\s+(?:was|is|should be|should have been|came to)\s+(?:actually\s+)?${AMT}(?:,?\s+not\s+.*)?$`,
    ),
    kind: 'amount',
    amt: 1,
  },
  // "make that €40" / "make it €40" / "make the taxi €40"
  {
    re: new RegExp(String.raw`^make (?:that|it)\s+${AMT}$`),
    kind: 'amount',
    amt: 1,
  },
  {
    re: new RegExp(String.raw`^make\s+(?:the|our|my)\s+${SUBJ}\s+${AMT}$`),
    kind: 'amount',
    subj: 1,
    amt: 2,
  },
  // "change the taxi to €40" / "change it to €40"
  {
    re: new RegExp(String.raw`^change\s+${THE}${SUBJ}\s+to\s+${AMT}$`),
    kind: 'amount',
    subj: 1,
    amt: 2,
  },
  // a bare amount ("€40", "was €40") as a reply to a logged line
  {
    re: new RegExp(String.raw`^(?:(?:it\s+)?was\s+)?${AMT}$`),
    kind: 'amount',
    amt: 1,
    replyOnly: true,
  },
  // "got a €20 refund for the dinner" / "we got €20 back on the taxi"
  {
    re: new RegExp(
      String.raw`^(?:i |we )?(?:got|get|have|had)\s+(?:a |an )?${AMT}\s+(?:refund|refunded|back)(?:\s+(?:for|on|from)\s+${THE}${SUBJ})?$`,
    ),
    kind: 'refund',
    amt: 1,
    subj: 4,
  },
  // "the museum refunded €10" / "the museum refunded us €10" / "the taxi was refunded €5"
  {
    re: new RegExp(String.raw`^${THE}${SUBJ}\s+(?:was\s+)?refunded\s+(?:us\s+|me\s+)?${AMT}$`),
    kind: 'refund',
    subj: 1,
    amt: 2,
  },
  // "€20 refund for the dinner"
  {
    re: new RegExp(String.raw`^(?:a\s+)?${AMT}\s+refund(?:ed)?\s+(?:for|on|from)\s+${THE}${SUBJ}$`),
    kind: 'refund',
    amt: 1,
    subj: 4,
  },
];

const DELETE = new RegExp(String.raw`^(?:delete|remove)\s+${THE}${SUBJ}(?:\s+expense)?$`);

/**
 * The correction a message asks for, or undefined. `replyToLogged`: the
 * message quote-replies a "logged:" line (a bare amount then counts).
 */
export function parseCorrection(
  text: string,
  opts: { readonly replyToLogged?: boolean } = {},
): CorrectionIntent | undefined {
  const t = commandText(text);
  if (t.length === 0 || t.length > 120) return undefined;
  for (const rule of RULES) {
    if (rule.replyOnly === true && opts.replyToLogged !== true) continue;
    const m = rule.re.exec(t);
    if (m === null) continue;
    const a = amountOf(m, rule.amt);
    if (a === undefined) continue;
    const named = rule.subj !== undefined ? m[rule.subj] : undefined;
    const subject = subjectOf(named);
    // "the budget should be €2000" names something that isn't an expense: not ours.
    // ("actually it was €40" falls to the next rule, the one for "it").
    if (named !== undefined && subject === undefined) continue;
    return { kind: rule.kind, ...a, ...(subject !== undefined ? { subject } : {}) };
  }
  const d = DELETE.exec(t);
  const subject = d === null ? undefined : subjectOf(d[1]);
  if (subject !== undefined) return { kind: 'delete', subject };
  // "actually ... was/were €40" that no rule above could pin down: still a
  // correction, never a new expense. One question.
  if (UNCLEAR.test(t) && /\d/.test(t)) return { kind: 'unclear' };
  return undefined;
}

const UNCLEAR =
  /^(?:(?:no|oops|sorry|wait),?\s+)?actually\b.*\b(?:was|were|is|are|cost|costs|came to|should be|should have been)\b/;

// ---------- texts ----------

export const CORRECTION_WHICH_TEXT =
  'which one? say it like "@trav the taxi was €40", or reply to its logged line';
export function correctionCurrencyText(tripCurrency: string): string {
  return `the tab's in ${tripCurrency}, so give me the new amount in ${tripCurrency}`;
}
export function refundTooBigText(what: string, amount: Money): string {
  return `${what} was only ${formatMoney(amount)}. how much came back?`;
}
export const CORRECTION_BOOKING_TEXT =
  "that one came from a booking, so its price follows the receipt. i can't change it here";
export const CORRECTION_SPLIT_TEXT =
  "that one was paid by more than one person, so i can't change it in one go. 👎 it and log it again";

// ---------- applying it ----------

export interface CorrectionInput {
  readonly stores: Stores;
  readonly trip: Trip;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly now: IsoDateTime;
  readonly messageId: string;
  readonly intent: CorrectionIntent;
  /** The expense the message quote-replies, if any. */
  readonly repliedExpenseId?: string;
  /**
   * With nothing named and no reply: the newest logged expense counts if it
   * was logged at most this long ago (the loop's reply window); else Trav asks.
   */
  readonly recentMs?: number;
}

export interface CorrectionOutcome {
  readonly text: string;
  readonly note: string;
}

function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .filter((w) => w.length > 0 && w !== 'the' && w !== 'a' && w !== 'at' && w !== 'for');
}

/** Does the expense's description name `subject` (every word of it)? */
function names(e: Expense, subject: string): boolean {
  const have = new Set([
    ...words(e.description),
    ...words(e.merchantDisplay ?? ''),
    // "taxis" / "taxi"
    ...words(e.description).map((w) => w.replace(/s$/, '')),
  ]);
  const want = words(subject);
  return want.length > 0 && want.every((w) => have.has(w) || have.has(w.replace(/s$/, '')));
}

function pick(input: CorrectionInput): Expense | 'which' {
  const { stores, trip, intent } = input;
  const logged = stores.group.expenses.listByTrip(trip.tripId).filter((e) => e.status === 'logged');
  const byId = (id: string | undefined): Expense | undefined =>
    id === undefined ? undefined : logged.find((e) => e.expenseId === id);
  const replied = byId(input.repliedExpenseId);
  if (replied !== undefined) return replied;
  const subject = 'subject' in intent ? intent.subject : undefined;
  // A reply to anything but one logged line ('' from the loop) names no expense.
  if (subject === undefined && input.repliedExpenseId !== undefined) return 'which';
  if (subject === undefined) {
    // The expense logged last, while it is still the thing being talked about.
    const last = newest(logged);
    return last !== undefined &&
      input.recentMs !== undefined &&
      parseIso(input.now) - parseIso(last.createdAt) <= input.recentMs
      ? last
      : 'which';
  }
  return newest(logged.filter((e) => names(e, subject))) ?? 'which';
}

/** The most recently logged (ties: the later row, the store keeps insertion order). */
function newest(list: readonly Expense[]): Expense | undefined {
  let best: Expense | undefined;
  for (const e of list) {
    if (best === undefined || parseIso(e.createdAt) >= parseIso(best.createdAt)) best = e;
  }
  return best;
}

function label(e: Expense): string {
  return sanitizeInline(e.description, 40).toLowerCase();
}

/** Edit, refund or delete on a family pot. Undefined: not for this flow (the turn carries on). */
export function applyCorrection(input: CorrectionInput): CorrectionOutcome | undefined {
  const { stores, trip, members, me, now, intent } = input;
  if (!ledger.isFamilyPot(trip)) return undefined;
  if (safety.isMinor(me, now)) return undefined;
  if (intent.kind === 'unclear') return { text: CORRECTION_WHICH_TEXT, note: 'correction:unclear' };
  const target = pick(input);
  if (target === 'which') return { text: CORRECTION_WHICH_TEXT, note: 'correction:which' };
  const order = members.map((m) => m.memberId);
  const universe = members.filter((m) => m.active).map((m) => m.memberId);
  const ctx = { memberOrder: order, participantsUniverse: universe };
  const payerName = (id: MemberId | undefined): string =>
    sanitizeInline(members.find((m) => m.memberId === id)?.displayName ?? 'someone', 40);

  const remove = (cause: string): CorrectionOutcome => {
    const undone: Expense = { ...target, status: 'undone' };
    stores.group.expenses.replace(undone, ledger.buildLedgerEntries(undone, ctx));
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
        messageId: input.messageId,
        via: 'text',
        cause,
      },
    });
    const pot = familyPotFor(stores, trip, now);
    return {
      text:
        cause === 'refunded'
          ? `refund: ${label(target)} ${formatMoney(target.amount)} back in full, it's off the tab${potSoFar(pot)}`
          : `undone: ${formatMoney(target.amount)} ${label(target)} on ${payerName(target.paidBy[0]?.memberId)}, it's off the tab${potSoFar(pot)}`,
      note: `correction:${cause}`,
    };
  };

  // A booking's expense follows its receipt (refunds go through the booking).
  if (target.sourceRef.kind === 'booking')
    return { text: CORRECTION_BOOKING_TEXT, note: 'correction:booking' };
  if (intent.kind === 'delete') return remove('deleted');

  if (intent.currency !== undefined && intent.currency !== trip.currency) {
    return { text: correctionCurrencyText(trip.currency), note: 'correction:currency' };
  }
  let given: Money;
  try {
    given = parseDecimal(intent.amount, trip.currency);
  } catch {
    return undefined;
  }
  if (given.amountMinor <= 0) return undefined;
  if (target.amount.currency !== trip.currency) return undefined;
  if (target.paidBy.length !== 1) return { text: CORRECTION_SPLIT_TEXT, note: 'correction:payers' };

  let after: Money;
  if (intent.kind === 'refund') {
    const left = target.amount.amountMinor - given.amountMinor;
    if (left < 0)
      return {
        text: refundTooBigText(label(target), target.amount),
        note: 'correction:refund_big',
      };
    if (left === 0) return remove('refunded');
    after = money(left, trip.currency);
  } else {
    after = given;
    if (after.amountMinor === target.amount.amountMinor) {
      return {
        text: `${label(target)} is already ${formatMoney(after)}`,
        note: 'correction:same',
      };
    }
  }
  // A split that carries amounts (exact shares, line items) no longer sums at
  // the new total: on one pot the split is only a record, so it becomes an
  // equal split among the same people (lossless for "who paid").
  const split: Expense['split'] =
    target.split.method === 'exact'
      ? { method: 'equal', participants: target.split.amounts.map((a) => a.memberId) }
      : target.split.method === 'itemized'
        ? { method: 'equal', participants: target.split.participants }
        : target.split;
  const { original: _original, ...rest } = target;
  const updated: Expense = {
    ...rest,
    amount: after,
    paidBy: [{ memberId: target.paidBy[0]!.memberId, amount: after }],
    split,
  };
  stores.group.expenses.replace(updated, ledger.buildLedgerEntries(updated, ctx));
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
      messageId: input.messageId,
    },
  });
  const pot = familyPotFor(stores, trip, now);
  const head = intent.kind === 'refund' ? 'refund' : 'fixed';
  return {
    text: `${head}: ${label(target)} ${formatMoney(target.amount)} → ${formatMoney(after)}${potSoFar(pot)}`,
    note: `correction:${intent.kind}`,
  };
}
