/**
 * T-244 (D-0xx (T-244), VOICE §4.19): what Trav costs to run, for the trip
 * lead only.
 *
 * - "@trav spend" (and close forms, `ask.ts`) in a lead's own DM gets one
 *   code-written message: today, this trip (or since the count began), the
 *   budget left against `TRAV_LIVE_BUDGET_USD`, and this chat's web searches
 *   today against the daily cap. No model call, no search.
 * - The same ask in the group gets one line with no numbers; from anyone
 *   else, in their DM, one line saying it's for the lead.
 * - When the estimate first crosses 80% of the budget (and again at 100%,
 *   when live calls are refused) the lead gets one DM. The claim is kept in
 *   the spend file itself, so a restart or a second process never resends
 *   and a fresh spend file (or a new budget) starts over.
 *
 * Every number comes from the spend guard's record (`SpendReader.current()`,
 * the same `createFileSpendGuard` the model client records through) and the
 * group's web search counter. A lead is an active member with role `lead` or
 * `guardian` (the roles that set caps and roast mode, `identity.isLead`) who
 * is not a minor.
 *
 * Pure apart from the reader: the loop hooks (`loop.ts`, marked T-244) send
 * the lines through the ordinary send path.
 */
import type { IsoDateTime, Member, Trip } from '@trav/core';
import { localDate, safety } from '@trav/core';
import type { SpendAlertLevel, SpendRecord } from '../model/client.js';
import type { SpendAskKind } from './ask.js';
import { parseSpendAsk } from './ask.js';
import type { SearchFigures } from './say.js';
import {
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_LEAD_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertText,
  spendAnswerText,
  spendFigures,
} from './say.js';

export type { SpendAskKind } from './ask.js';
export { parseSpendAsk } from './ask.js';
export type { SearchFigures, SpendFigures, SpendWindowInput } from './say.js';
export {
  SPEND_IN_GROUP_TEXT,
  SPEND_NOT_LEAD_TEXT,
  SPEND_UNAVAILABLE_TEXT,
  spendAlertText,
  spendAnswerText,
  spendFigures,
  spentSince,
  usdText,
} from './say.js';

/** The spend guard as this feature sees it (`createFileSpendGuard` is one). */
export interface SpendReader {
  readonly budgetUsd: number;
  /** Throws (`spend_unavailable`) when the file is damaged or locked. */
  current(): SpendRecord;
  /** True only for the call that claimed `level` for this file and budget. */
  claimAlert(level: SpendAlertLevel): boolean;
}

/** For the runtime log: ids and the level only, never an amount. */
export interface SpendAlertEvent {
  readonly type: 'spend.alert_sent' | 'spend.alert_no_lane' | 'spend.alert_not_sent';
  readonly groupId: string;
  readonly level: SpendAlertLevel;
}

/** A lead for spend: active, role `lead` or `guardian`, and not a minor. */
export function isSpendLead(m: Member, now: IsoDateTime): boolean {
  return (
    m.active &&
    m.leftAt === undefined &&
    (m.role === 'lead' || m.role === 'guardian') &&
    !safety.isMinor(m, now)
  );
}

/** Who gets the budget DM: the first `lead`, else the first `guardian` (one person, never more). */
export function alertLeadOf(members: readonly Member[], now: IsoDateTime): Member | undefined {
  const leads = members.filter((m) => isSpendLead(m, now));
  return leads.find((m) => m.role === 'lead') ?? leads[0];
}

/** The level the estimate has reached, if any (a zero budget never alerts). */
export function spendAlertLevel(totalUsd: number, budgetUsd: number): SpendAlertLevel | undefined {
  if (!(budgetUsd > 0)) return undefined;
  if (totalUsd >= budgetUsd) return 100;
  if (totalUsd >= budgetUsd * 0.8) return 80;
  return undefined;
}

export interface SpendTurnInput {
  readonly text: string;
  readonly lane: 'group' | 'dm';
  /** The ask was named (`at_mention`, `leading_name`) or in a DM (`dm_lane`). */
  readonly named: boolean;
  readonly me: Member;
  readonly trip: Trip | null;
  readonly now: IsoDateTime;
  readonly reader: SpendReader | undefined;
  readonly searches: SearchFigures;
  readonly offline: boolean;
}

export interface SpendTurn {
  readonly text: string;
  /** `spend:answer`, `spend:group`, `spend:not_lead`, `spend:unavailable`. */
  readonly note: string;
}

/**
 * The line for a spend ask, or undefined when this isn't one (the turn then
 * runs as it always did). A bare "budget left?" counts only in a lead's DM
 * and only when the trip has no budget of its own.
 */
export function spendTurn(input: SpendTurnInput): SpendTurn | undefined {
  if (!input.named) return undefined;
  const kind: SpendAskKind | undefined = parseSpendAsk(input.text);
  if (kind === undefined) return undefined;
  const lead = isSpendLead(input.me, input.now);
  if (kind === 'budget_left' && (input.lane !== 'dm' || !lead || input.trip?.budget !== undefined))
    return undefined;
  if (input.lane === 'group') return { text: SPEND_IN_GROUP_TEXT, note: 'spend:group' };
  if (!lead) return { text: SPEND_NOT_LEAD_TEXT, note: 'spend:not_lead' };
  if (input.reader === undefined)
    return { text: SPEND_UNAVAILABLE_TEXT, note: 'spend:unavailable' };
  let record: SpendRecord;
  try {
    record = input.reader.current();
  } catch {
    return { text: SPEND_UNAVAILABLE_TEXT, note: 'spend:unavailable' };
  }
  const tz = input.trip?.timeZone;
  const figures = spendFigures(record, input.reader.budgetUsd, {
    now: input.now,
    today: localDate(input.now, tz ?? 'UTC'),
    ...(tz !== undefined ? { timeZone: tz } : {}),
    ...(input.trip !== null ? { tripStart: input.trip.startDate } : {}),
  });
  return {
    text: spendAnswerText(figures, input.searches, { offline: input.offline }),
    note: 'spend:answer',
  };
}

/**
 * After a turn: the budget DM that is due now, claimed in the spend file, or
 * undefined. `hasLane(lead)` is false when the lead can't be DMed (no lead,
 * opted out): then nothing is claimed and the caller logs a warning.
 */
export function dueSpendAlert(input: {
  readonly reader: SpendReader;
  readonly members: readonly Member[];
  readonly now: IsoDateTime;
  readonly hasLane: (m: Member) => boolean;
}):
  | {
      readonly kind: 'send';
      readonly lead: Member;
      readonly level: SpendAlertLevel;
      readonly text: string;
    }
  | { readonly kind: 'no_lane'; readonly level: SpendAlertLevel }
  | undefined {
  let record: SpendRecord;
  try {
    record = input.reader.current();
  } catch {
    return undefined; // the spend guard's own fault path logs it
  }
  const level = spendAlertLevel(record.estimatedUsd, input.reader.budgetUsd);
  if (level === undefined) return undefined;
  const already = (record.alerts ?? []).some(
    (a) => a.level === level && a.budgetUsd === input.reader.budgetUsd,
  );
  if (already) return undefined;
  const lead = alertLeadOf(input.members, input.now);
  if (lead === undefined || !input.hasLane(lead)) return { kind: 'no_lane', level };
  let claimed: boolean;
  try {
    claimed = input.reader.claimAlert(level);
  } catch {
    return undefined;
  }
  if (!claimed) return undefined;
  return {
    kind: 'send',
    lead,
    level,
    text: spendAlertText(level, record.estimatedUsd, input.reader.budgetUsd),
  };
}
