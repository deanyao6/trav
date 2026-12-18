/**
 * T-244 (VOICE §4.19): the lines about what Trav costs to run. Every number
 * comes from the spend guard's own record (`.trav/spend.json` via
 * `createFileSpendGuard().current()`) and the chats' web search counters;
 * nothing here reads a file or calls a model. The sums are machine-wide (all
 * chats this Mac serves), and the lines say so.
 *
 * Rounding (r2 #5): spent is rounded up to the cent, left is rounded down,
 * and a percentage is rounded down, so Trav never shows more room than there
 * is or a level it has not reached.
 */
import type { IsoDate, IsoDateTime, TimeZone } from '@trav/core';
import { formatMoney, money, parseIso, zonedWallTimeToMs } from '@trav/core';
import type { SpendAlertLevel, SpendRecord } from '../model/client.js';
import { spendHourStartMs } from '../model/spend.js';

const HOUR_MS = 60 * 60 * 1000;

/** In the group: no numbers, only who can ask. */
export const SPEND_IN_GROUP_TEXT =
  'what i cost to run is for whoever set me up. they can DM me "spend"';

/** In the DM of anyone who doesn't get the numbers (a minor never does). */
export const SPEND_NOT_FOR_YOU_TEXT =
  'what i cost to run goes to whoever set me up, so i keep it with them';

/** The spend file can't be read right now (damaged or locked). */
export const SPEND_UNAVAILABLE_TEXT =
  "can't read my spend count right now, so no numbers. @ me again in a minute";

/** USD as whole micro-dollars, so float noise never moves a cent. */
function micros(usd: number): number {
  return Math.round(Math.max(0, usd) * 1e6);
}

/** Spent: rounded up to the cent (`$3.10`, `$45`, `$0`; any fraction of a cent is `$0.01`). */
export function spentUsdText(usd: number): string {
  return formatMoney(money(Math.ceil(micros(usd) / 10_000), 'USD'));
}

/** Left or a budget: rounded down to the cent. */
export function leftUsdText(usd: number): string {
  return formatMoney(money(Math.floor(micros(usd) / 10_000), 'USD'));
}

/** Whole percent used, rounded down. */
export function usedPercent(totalUsd: number, budgetUsd: number): number {
  const b = micros(budgetUsd);
  return b === 0 ? 0 : Math.floor((micros(totalUsd) * 100) / b);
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
  /** Web search is on (`TRAV_WEB_SEARCH=on` and live). */
  readonly enabled: boolean;
  /** Searches today (each chat's trip day), summed over every chat on this machine. */
  readonly usedToday: number;
  readonly maxPerDay: number;
}

/**
 * The operator's answer (VOICE §4.19): one message, at most 4 lines.
 *
 *   what i've cost to run, estimated from this machine's count:
 *   today $0.42 · since this trip began $3.10, all chats on this machine · $36.90 of $45 left
 *   web searches today: 3, all chats (up to 40 a chat)
 */
export function spendAnswerText(
  f: SpendFigures,
  s: SearchFigures,
  opts: { readonly offline: boolean },
): string {
  const parts: string[] = [];
  if (f.todayUsd !== undefined) parts.push(`today ${spentUsdText(f.todayUsd)}`);
  parts.push(
    f.tripUsd !== undefined
      ? `since this trip began ${spentUsdText(f.tripUsd)}, all chats on this machine`
      : `since the count began ${spentUsdText(f.totalUsd)}, all chats on this machine`,
  );
  const over = f.totalUsd >= f.budgetUsd;
  parts.push(`${leftUsdText(f.budgetUsd - f.totalUsd)} of ${leftUsdText(f.budgetUsd)} left`);
  const lines = ["what i've cost to run, estimated from this machine's count:", parts.join(' · ')];
  lines.push(
    s.enabled
      ? `web searches today: ${String(s.usedToday)}, all chats (up to ${String(s.maxPerDay)} a chat)`
      : 'web search is off',
  );
  if (over) lines.push("budget's used up, so i'm on fixed replies until it's raised");
  else if (opts.offline) lines.push('running offline right now, so nothing new is being spent');
  return lines.join('\n');
}

/** The one DM to the operator when the estimate crosses 80% or 100% of the budget. */
export function spendAlertText(
  level: SpendAlertLevel,
  totalUsd: number,
  budgetUsd: number,
): string {
  const used = `${spentUsdText(totalUsd)} of ${leftUsdText(budgetUsd)}`;
  if (level === 100)
    return `heads up: my model budget on this machine is used up (${used}, estimated)\ni'm on fixed replies until it's raised. DM me "spend" any time`;
  const pct = Math.min(99, Math.max(80, usedPercent(totalUsd, budgetUsd)));
  return `heads up: i've used ${String(pct)}% of my model budget on this machine (${used}, estimated)\npast ${leftUsdText(budgetUsd)} i switch to fixed replies. DM me "spend" any time`;
}
