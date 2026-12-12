/**
 * Ledger, splits and settlement (T-003). Pure functions; throw `TravError` on
 * invalid input, never on arithmetic (every split sums to the total exactly).
 *
 * - `context.ts`  SplitContext and member-order helpers
 * - `splits.ts`   validateExpense, resolveParticipants, computeShares,
 *                 buildLedgerEntries, buildLedger, totalSpent
 * - `balances.ts` computeBalances
 * - `settle.ts`   settle, incrementalTransfers
 * - `family.ts`   minor-share folding + family tab (T-058): minorFolding,
 *                 foldShares, foldLedgerEntries, spendByCategory, tripLedger
 * - `style.ts`    split style (T-226): splitStyleOf, isFamilyPot, withSplitStyle
 * - `pot.ts`      the one-pot summary (T-226): potSummary
 */
export type { SplitContext } from './context.js';
export { contextFor } from './context.js';
export {
  buildLedger,
  buildLedgerEntries,
  computeShares,
  resolveParticipants,
  totalSpent,
  validateExpense,
} from './splits.js';
export { computeBalances } from './balances.js';
export { applyPayments, incrementalTransfers, settle, settleAfterPayments } from './settle.js';
export type { CategoryTotal, MinorFolding, TripLedger, TripLedgerInput } from './family.js';
export {
  MINOR_WITHOUT_GUARDIAN,
  foldLedgerEntries,
  foldShares,
  isMinorWithoutGuardianError,
  minorFolding,
  spendByCategory,
  tripLedger,
} from './family.js';
export type { PotBudget, PotSummary, PotSummaryInput } from './pot.js';
export { potSummary } from './pot.js';
export { isFamilyPot, splitStyleOf, withSplitStyle } from './style.js';
