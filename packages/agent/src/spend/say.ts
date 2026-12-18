/**
 * T-244 (VOICE §4.19): the lines about what Trav costs to run. Every number
 * comes from the spend guard's own record (`.trav/spend.json` via
 * `createFileSpendGuard().current()`) and the group's web search counter;
 * nothing here reads a file or calls a model.
 */
import type { IsoDate, IsoDateTime, TimeZone } from '@trav/core';
import { formatMoney, money, parseIso, zonedWallTimeToMs } from '@trav/core';
import type { SpendAlertLevel, SpendRecord } from '../model/client.js';
import { spendHourStartMs } from '../model/spend.js';

const HOUR_MS = 60 * 60 * 1000;

/** In the group: no numbers, only where to ask. */
export const SPEND_IN_GROUP_TEXT =
  'what i cost to run is for the trip lead. they can DM me "spend"';

/** In the DM of anyone who isn't a lead (a minor never is). */
export const SPEND_NOT_LEAD_TEXT =
  'what i cost to run is for the trip lead, so i keep it with them';

/** The spend file can't be read right now (damaged or locked). */
export const SPEND_UNAVAILABLE_TEXT =
  "can't read my spend count right now, so no numbers. @ me again in a minute";

/** USD estimate → `$3.10`, `$45`, `$0`, or `under $0.01` for a nonzero fraction of a cent. */
export function usdText(usd: number): string {
  const cents = Math.round(Math.max(0, usd) * 100);
  if (cents === 0 && usd > 0) return `under ${formatMoney(money(1, 'USD'))}`;
  return formatMoney(money(cents, 'USD'));
}

/** Sum of the hours that start at or after `fromMs`; undefined when the record can't cover it. */
export function spentSince(record: SpendRecord, fromMs: number): number | undefined {
  if (record.calls === 0) return 0;
  if (record.byHour === undefined) return undefined;
  if (record.hourlyFrom !== undefined && Date.parse(record.hourlyFrom) > fromMs) return undefined;
  // A window that starts mid-hour (a half-hour zone) takes that whole hour.
  const floor = Math.floor(fromMs / HOUR_MS) * HOUR_MS;
  let total = 0;
  for (const [k, h] of Object.entries(record.byHour))
    if (spendHourStartMs(k) >= floor) total += h.estimatedUsd;
  return total;
}

export interface SpendFigures {
  /** Today in the trip's time zone (UTC with no trip); undefined when the file can't say. */
  readonly todayUsd: number | undefined;
  /** Since the trip's first day; undefined when there's no trip or the file can't say. */
  readonly tripUsd: number | undefined;
  /** Everything the file has counted. */
  readonly totalUsd: number;
  readonly budgetUsd: number;
}

export interface SpendWindowInput {
  readonly now: IsoDateTime;
  readonly timeZone?: TimeZone;
  readonly tripStart?: IsoDate;
  /** `localDate(now, timeZone)`, given by the caller. */
  readonly today: IsoDate;
}

/** The numbers the answer shows, all from `record`. */
export function spendFigures(
  record: SpendRecord,
  budgetUsd: number,
  w: SpendWindowInput,
): SpendFigures {
  const tz = w.timeZone ?? 'UTC';
  const todayStart = zonedWallTimeToMs(w.today, 0, 0, tz);
  const nowMs = parseIso(w.now);
  const tripStart =
    w.tripStart === undefined ? undefined : zonedWallTimeToMs(w.tripStart, 0, 0, tz);
  return {
    todayUsd: spentSince(record, Math.min(todayStart, nowMs)),
    tripUsd:
      tripStart === undefined || tripStart > nowMs ? undefined : spentSince(record, tripStart),
    totalUsd: record.estimatedUsd,
    budgetUsd,
  };
}

export interface SearchFigures {
  /** Web search is on for this line (`TRAV_WEB_SEARCH=on` and live). */
  readonly enabled: boolean;
  /** This group's searches today (trip day), from its runtime counter. */
  readonly usedToday: number;
  readonly maxPerDay: number;
}

/**
 * The lead's answer (VOICE §4.19): one message, at most 4 lines.
 *
 *   what i've cost to run, estimated from this machine's count:
 *   today $0.42 · this trip $3.10 · $41.90 of $45 left
 *   web searches today: 3 of 40 for this chat
 */
export function spendAnswerText(
  f: SpendFigures,
  s: SearchFigures,
  opts: { readonly offline: boolean },
): string {
  const parts: string[] = [];
  if (f.todayUsd !== undefined) parts.push(`today ${usdText(f.todayUsd)}`);
  parts.push(
    f.tripUsd !== undefined
      ? `this trip ${usdText(f.tripUsd)}`
      : `since the count began ${usdText(f.totalUsd)}`,
  );
  const left = Math.max(0, f.budgetUsd - f.totalUsd);
  const over = f.totalUsd >= f.budgetUsd;
  parts.push(`${usdText(left)} of ${usdText(f.budgetUsd)} left`);
  const lines = ["what i've cost to run, estimated from this machine's count:", parts.join(' · ')];
  lines.push(
    s.enabled
      ? `web searches today: ${String(s.usedToday)} of ${String(s.maxPerDay)} for this chat`
      : 'web search is off',
  );
  if (over) lines.push("budget's used up, so i'm on fixed replies until it's raised");
  else if (opts.offline) lines.push('running offline right now, so nothing new is being spent');
  return lines.join('\n');
}

/** The one DM to the lead when the estimate crosses 80% or 100% of the budget. */
export function spendAlertText(
  level: SpendAlertLevel,
  totalUsd: number,
  budgetUsd: number,
): string {
  const used = `${usdText(totalUsd)} of ${usdText(budgetUsd)}`;
  if (level === 100)
    return `heads up: my model budget on this machine is used up (${used}, estimated)\ni'm on fixed replies until it's raised. DM me "spend" any time`;
  const pct = Math.min(99, Math.max(80, Math.floor((totalUsd / budgetUsd) * 100)));
  return `heads up: i've used ${String(pct)}% of my model budget on this machine (${used}, estimated)\npast ${usdText(budgetUsd)} i switch to fixed replies. DM me "spend" any time`;
}
