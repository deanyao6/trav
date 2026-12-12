/**
 * T-226 (D-060): the family pot in words. On a `family` trip Trav is the
 * budget keeper, not a debt tracker: every money answer is the trip total,
 * today, the top categories, who has paid what (information, never a debt)
 * and the budget, and nothing here ever says who owes whom, "each", "N ways",
 * a transfer arrow, a payment app or a pay link.
 *
 * `potFor` reads the group ledger only (no private lane, SAFETY §2.3). A
 * minor's payment is credited to their guardian (VOICE §8: never named as a
 * payer); a minor with no guardian is left out of "who paid" (still in the
 * totals).
 */
import type { IsoDateTime, Member, MemberId, Money, Stores, Trip } from '@trav/core';
import { formatMoney, ledger, money, safety } from '@trav/core';

export type PotSummary = ledger.PotSummary;

/** How a category reads in a pot line ("food €180 · getting around €62"). */
export const POT_CATEGORY_LABEL: Readonly<Record<string, string>> = {
  tickets: 'tickets',
  flights: 'flights',
  lodging: 'stay',
  food: 'food',
  drinks: 'drinks',
  transport: 'getting around',
  groceries: 'groceries',
  activities: 'activities',
  other: 'other',
};

/** Categories named in one line before "+N more". */
const MAX_CATEGORIES = 3;
/** Payers named in one line before "+N more". */
const MAX_PAYERS = 3;

/**
 * The pot summary for `trip` from the group ledger at the instant `now`: the
 * totals are the same whatever `asOf` (T-226 r2), so the morning recap's "so
 * far" is what "@trav balances" says at that moment. `dayWindow` is the
 * recap's "yesterday" (06:00 → 06:00) for `onDay`.
 */
export function potFor(
  stores: Pick<Stores, 'group'>,
  trip: Trip,
  now: IsoDateTime,
  asOf: 'today' | 'yesterday' = 'today',
  dayWindow?: { readonly from: IsoDateTime; readonly to: IsoDateTime },
): PotSummary {
  const members = stores.group.members.listByGroup(trip.groupId);
  const folding = ledger.minorFolding(members, now);
  const s = ledger.potSummary({
    trip,
    expenses: stores.group.expenses.listByTrip(trip.tripId),
    now,
    asOf,
    ...(dayWindow !== undefined ? { dayWindow: { from: dayWindow.from, to: dayWindow.to } } : {}),
    memberOrder: members.map((m) => m.memberId),
    creditTo: (id) => (folding.guardianOf.has(id) ? (folding.guardianOf.get(id) ?? null) : id),
  });
  // Family mode (someone under 18, or forced): drinks are never named; they
  // read as "other" (SAFETY §2.6, the same rule as Wrapped's top category).
  const group = stores.group.groups.get(trip.groupId);
  if (group === undefined || !safety.isFamilyMode(group, members, now)) return s;
  return { ...s, byCategory: foldDrinks(s.byCategory) };
}

function foldDrinks(cats: PotSummary['byCategory']): PotSummary['byCategory'] {
  const drinks = cats.find((c) => c.category === 'drinks');
  if (drinks === undefined) return cats;
  const rest = cats.filter((c) => c.category !== 'drinks' && c.category !== 'other');
  const other = cats.find((c) => c.category === 'other');
  const merged = {
    category: 'other' as const,
    amount: money(
      drinks.amount.amountMinor + (other?.amount.amountMinor ?? 0),
      drinks.amount.currency,
    ),
  };
  return [...rest, merged].sort(
    (a, b) => b.amount.amountMinor - a.amount.amountMinor || (a.category < b.category ? -1 : 1),
  );
}

function nameIn(members: readonly Member[], id: MemberId): string | undefined {
  return members.find((m) => m.memberId === id)?.displayName;
}

/** "food €180 · getting around €62 · tickets €40 · +2 more", or undefined with nothing spent. */
export function potCategoriesLine(s: Pick<PotSummary, 'byCategory'>): string | undefined {
  if (s.byCategory.length === 0) return undefined;
  const shown = s.byCategory
    .slice(0, MAX_CATEGORIES)
    .map((c) => `${POT_CATEGORY_LABEL[c.category] ?? c.category} ${formatMoney(c.amount)}`);
  const rest = s.byCategory.length - MAX_CATEGORIES;
  return rest > 0 ? `${shown.join(' · ')} · +${String(rest)} more` : shown.join(' · ');
}

/** "Dean's paid €300, Dad €112": who put money in, as information. Undefined with no payer. */
export function potPaidLine(
  s: Pick<PotSummary, 'paidBy'>,
  members: readonly Member[],
): string | undefined {
  const named = s.paidBy
    .map((p) => ({ name: nameIn(members, p.memberId), amount: p.amount }))
    .filter((p): p is { name: string; amount: Money } => p.name !== undefined);
  if (named.length === 0) return undefined;
  const shown = named.slice(0, MAX_PAYERS);
  const parts = shown.map((p, i) =>
    i === 0 ? `${p.name}'s paid ${formatMoney(p.amount)}` : `${p.name} ${formatMoney(p.amount)}`,
  );
  const rest = named.length - shown.length;
  return rest > 0 ? `${parts.join(', ')}, +${String(rest)} more` : parts.join(', ');
}

/**
 * "€1,088 of the €1,500 budget left, about €272 a day for 4 days" /
 * "€60 over the €1,500 budget" / "right on the €1,500 budget". Undefined with no budget.
 */
export function potBudgetLine(
  s: Pick<PotSummary, 'budget' | 'daysLeft'> & Partial<Pick<PotSummary, 'tripDays'>>,
): string | undefined {
  const b = s.budget;
  if (b === undefined) return undefined;
  const of = formatMoney(b.total);
  if (b.remaining.amountMinor < 0) {
    return `${formatMoney(money(-b.remaining.amountMinor, b.remaining.currency))} over the ${of} budget`;
  }
  if (b.remaining.amountMinor === 0) return `right on the ${of} budget`;
  const left = `${formatMoney(b.remaining)} of the ${of} budget left`;
  if (b.perDayLeft === undefined || s.daysLeft <= 0) return left;
  // A one-day trip has no "last" day and no pace to speak of (T-226 r3 #4).
  if (s.tripDays === 1) return `${left} for the day`;
  // T-236 (QA C2): the last day has no pace, only what's left ("€792.50 of the
  // €1,000 budget left for today", never "about €792 a day for the last day").
  if (s.daysLeft === 1) return `${left} for today`;
  return `${left}, about ${formatMoney(b.perDayLeft)} a day for ${String(s.daysLeft)} days`;
}

/**
 * The answer to "@trav balances" / "how much have we spent" / "what do i owe"
 * on a family trip (≤ 4 lines, VOICE §3.1). `settle` opens the first line
 * with "one family pot, nothing to settle" ("@trav settle up").
 */
export function potSummaryText(
  s: PotSummary,
  members: readonly Member[],
  opts: { readonly settle?: boolean } = {},
): string {
  const lines: string[] = [];
  if (s.total.amountMinor === 0) {
    lines.push(
      opts.settle === true
        ? "one family pot, nothing to settle. nothing's on it yet"
        : 'nothing on the family tab yet',
    );
  } else {
    // Today's total during the trip ("nothing today" rather than "€0 today");
    // before or after the trip there is no "today" to speak of.
    const during = s.onTrip;
    const today =
      s.onDay.amountMinor > 0
        ? ` · ${formatMoney(s.onDay)} today`
        : during
          ? ' · nothing today'
          : '';
    lines.push(
      opts.settle === true
        ? `one family pot, nothing to settle. ${formatMoney(s.total)} so far${today}`
        : `${formatMoney(s.total)} on the family tab so far${today}`,
    );
    const cats = potCategoriesLine(s);
    if (cats !== undefined) lines.push(cats);
    const paid = potPaidLine(s, members);
    if (paid !== undefined) lines.push(paid);
  }
  const budget = potBudgetLine(s);
  if (budget !== undefined) lines.push(budget);
  return lines.join('\n');
}

/**
 * What a family-trip "logged:" line needs for its running total
 * (`renderExpenseLogged`'s `familyPot`): " · €312 so far", or
 * " · €312 of €1,500 so far" with a budget.
 */
export function familyPotFor(
  stores: Pick<Stores, 'group'>,
  trip: Trip,
  now: IsoDateTime,
): { readonly total: Money; readonly budget?: Money } {
  const s = potFor(stores, trip, now);
  return s.budget === undefined ? { total: s.total } : { total: s.total, budget: s.budget.total };
}
