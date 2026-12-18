/**
 * Expense cards (card `expense_confirm`):
 *  - `renderExpenseLogged`: VOICE §4.4, group lane. A logged expense from chat
 *    text, a receipt photo, a promoted private item or a booking. The post is
 *    the confirmation; 👎 undoes. Shares come from `ledger.computeShares`
 *    (remainders go to the payer, silently).
 *  - `renderLooksShared`: VOICE §4.5, DM lane to the item's owner only, one
 *    item or a digest. `visibility: 'private'`; nothing becomes shared without
 *    the owner's 👍, and a minor never gets one (VOICE §6.1, §8).
 */
import type {
  Action,
  Expense,
  ExpenseConfirmCard,
  ExpenseSource,
  MemberId,
  Money,
  OutboundMessage,
  Participant,
  PendingPrivateItem,
} from '@trav/core';
import { TravError, formatClockTime, formatMoney, ledger, safety, sum } from '@trav/core';
import type { RenderContext } from './common.js';
import { referenceRateLine } from './fxRateLine.js';
import {
  GROUP,
  action,
  cardMessage,
  dayPhrase,
  dm,
  inMemberOrder,
  listNames,
  nameOf,
  whenShort,
} from './common.js';

// ---------- logged (group) ----------

export interface ExpenseLoggedRenderInput {
  readonly expense: Expense;
  /** Default: group member order; exclude-universe = active members. */
  readonly splitContext?: ledger.SplitContext;
  /** Low-confidence parse (injection detected or below threshold): ask them to check the total. */
  readonly lowConfidence?: boolean;
  /**
   * T-226 (D-060): the trip is one family pot. The line reads as a running
   * total ("logged: €84 dinner on Dean · €312 so far"), with no shares, no
   * "N ways" and no split chips on the card. `total` is the trip total after
   * this expense; `budget` the whole-trip budget, if any. `{}` = no total.
   */
  readonly familyPot?: { readonly total?: Money; readonly budget?: Money };
}

/**
 * " · €312 so far" / " · €312 of €1,500 so far" / over the budget
 * " · €2,095 so far, €595 over the €1,500 budget" (T-226), or '' without a total.
 */
export function potSoFar(pot: { readonly total?: Money; readonly budget?: Money }): string {
  if (pot.total === undefined) return '';
  if (pot.budget === undefined) return ` · ${formatMoney(pot.total)} so far`;
  const over = pot.total.amountMinor - pot.budget.amountMinor;
  return over > 0
    ? ` · ${formatMoney(pot.total)} so far, ${formatMoney({ amountMinor: over, currency: pot.total.currency })} over the ${formatMoney(pot.budget)} budget`
    : ` · ${formatMoney(pot.total)} of ${formatMoney(pot.budget)} so far`;
}

/**
 * The running-total line of a batch post on a family trip: "€312 on the family
 * tab so far" / "€312 of the €1,500 budget so far" / "€2,095 so far, €595 over
 * the €1,500 budget".
 */
export function potSoFarLine(pot: { readonly total: Money; readonly budget?: Money }): string {
  if (pot.budget === undefined) return `${formatMoney(pot.total)} on the family tab so far`;
  const over = pot.total.amountMinor - pot.budget.amountMinor;
  return over > 0
    ? potSoFar(pot).slice(' · '.length)
    : `${formatMoney(pot.total)} of the ${formatMoney(pot.budget)} budget so far`;
}

function defaultSplitContext(ctx: RenderContext): ledger.SplitContext {
  return {
    memberOrder: ctx.members.map((m) => m.memberId),
    participantsUniverse: ctx.members.filter((m) => m.active).map((m) => m.memberId),
  };
}

/**
 * Members of the universe left out of an `equal` split, from the split's own participant
 * list (not from the non-zero shares: a sub-cent-per-head amount gives some participants a
 * zero share, and they are still in the split).
 */
function excludedFromEqual(
  universe: readonly MemberId[],
  participants: readonly MemberId[],
): MemberId[] {
  return universe.filter((id) => !participants.includes(id));
}

/** Most common amount among `shares` (ties: the first seen). */
export function modeShare(shares: readonly Money[]): Money | undefined {
  const counts = new Map<number, number>();
  for (const s of shares) counts.set(s.amountMinor, (counts.get(s.amountMinor) ?? 0) + 1);
  let best: Money | undefined;
  let bestCount = 0;
  for (const s of shares) {
    const c = counts.get(s.amountMinor) ?? 0;
    if (c > bestCount) {
      best = s;
      bestCount = c;
    }
  }
  return best;
}

/** `Crowley €20 · Chase €12`, or `Arjun €21 · everyone else €32.60` when one amount covers most people. */
export function unequalShares(participants: readonly Participant[], payer: MemberId): string {
  const ordered = [
    ...participants.filter((p) => p.memberId !== payer),
    ...participants.filter((p) => p.memberId === payer),
  ];
  if (ordered.length > 3) {
    const common = modeShare(ordered.map((p) => p.share!));
    const sameCount = ordered.filter((p) => p.share!.amountMinor === common!.amountMinor).length;
    if (sameCount >= 2 && sameCount < ordered.length) {
      const others = ordered.filter((p) => p.share!.amountMinor !== common!.amountMinor);
      if (others.length <= 3) {
        return [
          ...others.map((p) => `${p.name} ${formatMoney(p.share!)}`),
          `everyone else ${formatMoney(common!)}`,
        ].join(' · ');
      }
    }
  }
  return ordered.map((p) => `${p.name} ${formatMoney(p.share!)}`).join(' · ');
}

/** The amount as paid, when it was in a currency other than the tab's (T-084). */
export function foreignOriginal(expense: Expense): Money | undefined {
  const o = expense.original;
  return o !== undefined && o.amount.currency !== expense.amount.currency ? o.amount : undefined;
}

/**
 * VOICE §3.4: what was paid, then the trip amount. `said` goes before the
 * description and `approx` right after it: "$40" + " museum" + " (≈€36.90)".
 * A trip-currency expense is just its amount and an empty `approx`.
 */
export function paidPhrase(expense: Expense): { readonly said: string; readonly approx: string } {
  const amount = formatMoney(expense.amount);
  const original = foreignOriginal(expense);
  return original === undefined
    ? { said: amount, approx: '' }
    : { said: formatMoney(original), approx: ` (≈${amount})` };
}

export function renderExpenseLogged(
  input: ExpenseLoggedRenderInput,
  ctx: RenderContext,
): OutboundMessage & { readonly card: ExpenseConfirmCard } {
  const { expense } = input;
  const splitCtx = input.splitContext ?? defaultSplitContext(ctx);
  const shares = ledger.computeShares(expense, splitCtx);
  const cur = expense.amount.currency;
  const participantIds = inMemberOrder(
    ctx,
    shares.filter((s) => s.amount.amountMinor !== 0).map((s) => s.memberId),
  );
  const participants: Participant[] = participantIds.map((id) => ({
    memberId: id,
    name: nameOf(ctx, id),
    share: shares.find((s) => s.memberId === id)!.amount,
  }));
  const shareTotal = sum(
    participants.map((p) => p.share!),
    cur,
  );
  if (shareTotal.amountMinor !== expense.amount.amountMinor) {
    throw new TravError('invariant_violation', 'renderExpenseLogged: shares do not sum to amount', {
      expenseId: expense.expenseId,
    });
  }
  // Who is left out: named by the split (`exclude`), or the universe minus an `equal` subset.
  const excludedIds = inMemberOrder(
    ctx,
    expense.split.method === 'exclude'
      ? expense.split.excluded
      : expense.split.method === 'equal'
        ? excludedFromEqual(splitCtx.participantsUniverse, expense.split.participants)
        : [],
  );
  const excluded: Participant[] = excludedIds.map((id) => ({
    memberId: id,
    name: nameOf(ctx, id),
  }));

  if (expense.paidBy.length === 0) {
    throw new TravError('invalid_argument', 'renderExpenseLogged: expense has no payer');
  }
  const payer = expense.paidBy[0]!.memberId;
  const payerText =
    expense.paidBy.length === 1
      ? nameOf(ctx, payer)
      : listNames(
          ctx,
          expense.paidBy.map((p) => p.memberId),
        );
  const amount = formatMoney(expense.amount);
  // VOICE §3.4: another currency shows what was paid, then the trip amount ("$36 eSIMs (≈€32.94)").
  const original = foreignOriginal(expense);
  const { said, approx } = paidPhrase(expense);
  const merchant = expense.merchantDisplay;
  const fromPhoto = expense.source === 'receipt_photo';
  const head = fromPhoto
    ? `read it: ${merchant ?? expense.description}, ${said}${approx} on ${payerText}`
    : `logged: ${said} ${expense.description}${approx} on ${payerText}`;

  const lines: string[] = [];
  const pot = input.familyPot;
  if (expense.status === 'undone') {
    lines.push(`undone: ${said} ${expense.description}${approx} on ${payerText}, it's off the tab`);
  } else if (pot !== undefined) {
    // T-226: one pot. Amount, what, who paid, the trip so far; never a share.
    lines.push(`logged: ${said} ${expense.description}${approx} on ${payerText}${potSoFar(pot)}`);
    // T-261: a live ECB conversion says which rate and day, never "your bank's".
    const rateLine = referenceRateLine(expense, { familyPot: true });
    if (rateLine !== undefined) lines.push(rateLine);
    if (input.lowConfidence === true)
      lines.push('double-check the total, i had a hard time reading it');
    lines.push('👎 to undo');
  } else {
    const isEqual = expense.split.method === 'equal' || expense.split.method === 'exclude';
    const nonPayer = participants.filter((p) => p.memberId !== payer);
    const each = modeShare((nonPayer.length > 0 ? nonPayer : participants).map((p) => p.share!));
    const nearlyEqual =
      each !== undefined &&
      participants.every(
        (p) => Math.abs(p.share!.amountMinor - each.amountMinor) <= participants.length,
      );
    if (participants.length === 1) {
      lines.push(`${head}, all on ${nameOf(ctx, participants[0]!.memberId)}`);
    } else if (isEqual && nearlyEqual) {
      // VOICE §4.4 A "(not Henry)"; when more are out than in, name who's in instead.
      const notPart =
        excluded.length === 0
          ? ''
          : excluded.length <= participants.length
            ? ` (not ${excluded.map((p) => p.name).join(', ')})`
            : ` (${participants.map((p) => p.name).join(', ')})`;
      lines.push(
        `${head}, ${String(participants.length)} ways${notPart} → ${formatMoney(each)} each`,
      );
    } else {
      lines.push(fromPhoto ? head : `${head} · ${unequalShares(participants, payer)}`);
      if (fromPhoto) lines.push(unequalShares(participants, payer));
    }
    const rateLine = referenceRateLine(expense); // T-261
    if (rateLine !== undefined) lines.push(rateLine);
    if (input.lowConfidence === true)
      lines.push('double-check the total, i had a hard time reading it');
    if (fromPhoto) lines.push('👎 to undo, or send fixes ("the fries were mine")');
    else if (isEqual) lines.push('👎 to undo or tell me what to change');
    else lines.push('👎 to undo');
  }

  const allowed = [...new Set([payer, expense.createdBy])];
  const lineItems =
    expense.split.method === 'itemized' && pot === undefined
      ? expense.split.lineItems.map((li) => ({
          label: li.label,
          amount: li.amount,
          participants: li.claimedBy.length > 0 ? li.claimedBy : participantIds,
        }))
      : undefined;
  return cardMessage<ExpenseConfirmCard>(
    ctx,
    GROUP,
    lines,
    {
      type: 'expense_confirm',
      title: `${expense.description}, ${original === undefined ? amount : `${said} ≈ ${amount}`}`,
      expenseId: expense.expenseId,
      status: expense.status === 'undone' ? 'undone' : 'logged',
      source: expense.source,
      visibility: 'group',
      ...(merchant !== undefined ? { merchant } : {}),
      description: expense.description,
      occurredAt: expense.occurredAt,
      amount: expense.amount,
      ...(original !== undefined ? { original } : {}),
      paidBy: payer,
      // A family pot's card carries no split chips (no per-person shares, T-226).
      split:
        pot !== undefined
          ? { method: expense.split.method, participants: [] }
          : {
              method: expense.split.method,
              participants,
              ...(excluded.length > 0 ? { excluded } : {}),
            },
      ...(lineItems !== undefined ? { lineItems } : {}),
      ...(input.lowConfidence === true ? { lowConfidence: true } : {}),
    },
    expense.status === 'undone' ? {} : { actions: [action('undo', { allowedMemberIds: allowed })] },
  );
}

/**
 * VOICE §3.7, §4.13 (T-165): once the owner shares it, the group gets the one
 * ledger notice line (who, what, how much, the split) and nothing else.
 */
export const SHARED_GROUP_NOTICE_LINE = 'the group sees one line about it, nothing else';

/**
 * The owner's 👍 on a "looks shared?" DM (T-013): the VOICE §4.4 logged line
 * for the new tab entry, sent to the OWNER's DM, plus what the group will see
 * (the T-165 notice, sent by `notices/expenseNotices.ts` after this). The card is the ordinary `logged`
 * expense card (group-safe data: the promoted expense), so 👎 / Undo on it
 * undoes the tab entry through the same path as a chat-logged expense.
 */
export function renderSharedToTab(
  input: ExpenseLoggedRenderInput & { readonly ownerMemberId: MemberId },
  ctx: RenderContext,
): OutboundMessage & { readonly card: ExpenseConfirmCard } {
  const base = renderExpenseLogged(input, ctx);
  const lines = base.text.split('\n');
  lines.splice(Math.max(1, lines.length - 1), 0, SHARED_GROUP_NOTICE_LINE);
  const text = lines.join('\n');
  return { ...base, to: dm(input.ownerMemberId), text, card: { ...base.card, fallbackText: text } };
}

// ---------- looks shared? (private DM) ----------

export interface LooksSharedItem {
  /** The pending private item (owner's PrivateStore). Rendered only into the owner's DM. */
  readonly item: PendingPrivateItem;
  /** Optional recognizer line: "that the ride back from razzmatazz?" / "groceries for the airbnb?". */
  readonly guess?: string;
  /** Email extra: "Eixample → Poblenou, 4 riders". */
  readonly detail?: string;
  /** Who it would be split with, if not `item.suggestedParticipants`. */
  readonly splitWith?: readonly MemberId[];
  /** "the 5 who went" instead of listing names. */
  readonly splitWithLabel?: string;
}

/**
 * T-135, VOICE §4.11: the question a ride card ends on when the receipt's
 * rider count and the roster can't say who rode (`item.ridersToName`).
 */
export function ridersQuestion(riders: number): string {
  const ask =
    riders >= 3
      ? `who were the other ${String(riders - 1)}?`
      : riders === 2
        ? 'who was the other rider?'
        : "who's splitting it with you?";
  return `${ask} send me their ${riders === 2 ? 'name' : 'names'}, or 👎 to keep it just yours`;
}

const SOURCE: Readonly<Record<PendingPrivateItem['source'], ExpenseSource>> = {
  card: 'card_transaction',
  email: 'email_receipt',
  receipt: 'receipt_photo',
};

/** Max items listed in a digest before "+N more in the card" (VOICE §3.3, DM 6-line cap). */
const MAX_DIGEST_LINES = 4;

function itemCard(
  entry: LooksSharedItem,
  ctx: RenderContext,
  text: string,
  familyPot = false,
): ExpenseConfirmCard {
  const { item } = entry;
  // A card that asks who rode proposes no split (no guess, T-135); a family
  // pot's card shows no split chips at all (T-226 r2).
  const ids =
    familyPot || item.ridersToName !== undefined
      ? []
      : (entry.splitWith ?? item.suggestedParticipants ?? []);
  const participants = inMemberOrder(ctx, ids).map((id): Participant => ({
    memberId: id,
    name: nameOf(ctx, id),
  }));
  return {
    cardId: ctx.ids.next('card'),
    type: 'expense_confirm',
    title: `${item.merchantDisplay}, ${formatMoney(item.amount)}`,
    fallbackText: text,
    expenseId: item.id,
    status: 'pending',
    source: SOURCE[item.source],
    visibility: 'private',
    merchant: item.merchantDisplay,
    description: item.merchantDisplay,
    occurredAt: item.occurredAt,
    amount: item.amount,
    paidBy: item.ownerMemberId,
    split: { method: 'equal', participants },
    ...(item.lineItems !== undefined
      ? {
          lineItems: item.lineItems.map((li) => ({
            label: li.label,
            amount: li.amount,
            participants: li.claimedBy,
          })),
        }
      : {}),
    ...(item.classifier !== undefined ? { classifier: { ...item.classifier } } : {}),
    ...(item.lowConfidence ? { lowConfidence: true } : {}),
  };
}

function splitWithText(entry: LooksSharedItem, ctx: RenderContext): string {
  if (entry.splitWithLabel !== undefined) return entry.splitWithLabel;
  const ids = entry.splitWith ?? entry.item.suggestedParticipants ?? [];
  const others = ids.filter((id) => id !== entry.item.ownerMemberId);
  if (others.length === 0) return 'the group';
  return listNames(ctx, others);
}

function singleLines(entry: LooksSharedItem, ctx: RenderContext, familyPot = false): string[] {
  const { item } = entry;
  // T-226 r2: a family trip is one pot. No "split with Dad", no "who rode?":
  // the only question is whether it goes on the family tab.
  const ridersToName = familyPot ? undefined : item.ridersToName;
  const amount = formatMoney(item.amount);
  const lines: string[] = [];
  if (item.source === 'email') {
    const day = dayPhrase(item.occurredAt, ctx.timeZone, ctx.now);
    lines.push(
      `${item.merchantDisplay} receipt from ${day}: ${amount}${entry.detail !== undefined ? `, ${entry.detail}` : ''}`,
    );
    if (familyPot) {
      lines.push('on the family tab? 👍 yes · 👎 just me');
    } else if (ridersToName === undefined) {
      // T-135: a split worked out from the receipt's rider count can be corrected by names.
      const correct = item.receiptRiders !== undefined ? ' · or tell me who rode' : '';
      lines.push(`split with ${splitWithText(entry, ctx)}? 👍 yes · 👎 just me${correct}`);
    }
  } else {
    // VOICE §4.5 "at 2:14am"; an older charge keeps its day after the time ("at 2:14am on sun mar 15").
    const time = formatClockTime(item.occurredAt, ctx.timeZone);
    const full = whenShort(item.occurredAt, ctx.timeZone, ctx.now);
    const when =
      full === time
        ? time
        : full.endsWith(` ${time}`)
          ? `${time} on ${full.slice(0, -(time.length + 1))}`
          : full;
    lines.push(
      `saw ${amount} from ${item.merchantDisplay} at ${when}${entry.guess !== undefined ? `, ${entry.guess}` : ''}`,
    );
    if (familyPot) {
      lines.push('looks shared. 👍 to put it on the family tab, 👎 to keep it off');
    } else if (ridersToName === undefined) {
      const correct = item.receiptRiders !== undefined ? ', or tell me who rode' : '';
      lines.push(
        `looks shared. 👍 to split with ${splitWithText(entry, ctx)}, 👎 to keep it off the tab${correct}`,
      );
    }
  }
  if (ridersToName !== undefined) {
    // The question is the last line (VOICE §4.11).
    if (item.lowConfidence) lines.push('double-check the amount first');
    lines.push(ridersQuestion(ridersToName));
    return lines;
  }
  if (item.lowConfidence) lines.push('double-check the amount before you 👍');
  return lines;
}

function digestLine(entry: LooksSharedItem, index: number, ctx: RenderContext): string {
  const { item } = entry;
  const note =
    entry.guess ?? (item.classifier?.looksShared === true ? 'looks shared' : 'probably just you');
  return `${String(index)}. ${formatMoney(item.amount)} · ${item.merchantDisplay} · ${whenShort(
    item.occurredAt,
    ctx.timeZone,
    ctx.now,
  )} · ${note}`;
}

export function renderLooksShared(
  input: {
    readonly ownerMemberId: MemberId;
    readonly items: readonly LooksSharedItem[];
    /**
     * T-226 r2: the trip is one family pot. The question is "on the family
     * tab?", never who it's split with or who rode.
     */
    readonly familyPot?: boolean;
  },
  ctx: RenderContext,
): OutboundMessage & { readonly card: ExpenseConfirmCard } {
  const fam = input.familyPot === true;
  const owner = ctx.members.find((m) => m.memberId === input.ownerMemberId);
  if (owner === undefined)
    throw new TravError('invalid_argument', 'renderLooksShared: unknown owner');
  if (safety.isMinor(owner, ctx.now)) {
    throw new TravError('invalid_argument', 'renderLooksShared: never prompt a minor (VOICE §6.1)');
  }
  if (input.items.length === 0)
    throw new TravError('invalid_argument', 'renderLooksShared: no items');
  for (const e of input.items) {
    if (e.item.ownerMemberId !== input.ownerMemberId) {
      throw new TravError('not_owner', 'renderLooksShared: item belongs to another member');
    }
  }
  const to = dm(input.ownerMemberId);
  const owners: Action['allowedMemberIds'] = [input.ownerMemberId];

  if (input.items.length === 1) {
    const entry = input.items[0]!;
    const lines = singleLines(entry, ctx, fam);
    const text = lines.join('\n');
    const { cardId: _cardId, fallbackText: _fb, ...card } = itemCard(entry, ctx, text, fam);
    // Asking who rode: the answer is typed names, so there is nothing to "Share" yet (T-135).
    const asking = !fam && entry.item.ridersToName !== undefined;
    return cardMessage<ExpenseConfirmCard>(ctx, to, lines, card, {
      actions: [
        ...(asking ? [] : [action('confirm', { allowedMemberIds: owners })]),
        action('keep_private', { allowedMemberIds: owners }),
      ],
    });
  }
  if (!fam && input.items.some((e) => e.item.ridersToName !== undefined)) {
    // A digest line can't carry the question; callers send those cards on their own.
    throw new TravError(
      'invalid_argument',
      'renderLooksShared: a who-rode card never goes in a digest',
    );
  }

  const items = input.items;
  const allCard = items.every((e) => e.item.source === 'card');
  const allEmail = items.every((e) => e.item.source === 'email');
  const noun = allCard ? 'charges' : allEmail ? 'receipts' : 'things';
  const lines = [
    `${String(items.length)} ${noun} that look shared, 👍 each one you want on the ${fam ? 'family tab' : 'tab'}:`,
  ];
  const showAll = items.length <= MAX_DIGEST_LINES;
  const shown = showAll ? items : items.slice(0, MAX_DIGEST_LINES - 1);
  shown.forEach((e, i) => lines.push(digestLine(e, i + 1, ctx)));
  if (!showAll) lines.push(`+${String(items.length - shown.length)} more in the card`);
  lines.push('anything you skip stays private');

  const digestItems = items.map((e) => itemCard(e, ctx, singleLines(e, ctx, fam).join('\n'), fam));
  const first = items[0]!.item;
  const sameCurrency = items.every((e) => e.item.amount.currency === first.amount.currency);
  const amount = sameCurrency
    ? sum(
        items.map((e) => e.item.amount),
        first.amount.currency,
      )
    : first.amount;
  return cardMessage<ExpenseConfirmCard>(
    ctx,
    to,
    lines,
    {
      type: 'expense_confirm',
      title: `${String(items.length)} ${noun} that look shared`,
      expenseId: first.id,
      status: 'pending',
      source: SOURCE[first.source],
      visibility: 'private',
      description: `${String(items.length)} ${noun}`,
      amount,
      paidBy: input.ownerMemberId,
      split: { method: 'equal', participants: [] },
      digestItems,
    },
    {
      actions: items.flatMap((e, i) => [
        action('confirm', {
          label: `Share ${String(i + 1)}`,
          allowedMemberIds: owners,
          value: e.item.id,
          textAliases: [],
        }),
        action('keep_private', {
          label: `Keep ${String(i + 1)} private`,
          allowedMemberIds: owners,
          value: e.item.id,
          textAliases: [],
        }),
      ]),
    },
  );
}
