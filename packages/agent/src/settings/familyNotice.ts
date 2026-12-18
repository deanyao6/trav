/**
 * T-283 (T-277 r3 #3): when the family-mode notice may be posted.
 *
 * The notice a server start owes a group (the groups file just put it in
 * family mode) is proactive: nobody asked for it. Trav's other proactive
 * group messages go out at fixed local trip times, the first of the day at
 * the group's morning time (`morningAtOf`, 10:00 unless set, 06:00 to 12:00).
 * So the notice keeps the same quiet hours: from 21:00 local until the
 * group's morning time it is deferred to that morning time, through the
 * stored scheduler (`FAMILY_NOTICE_JOB`), so a restart in between keeps it.
 * It is still sent at most once (`announceFamilyMode` is audited and
 * idempotent). The protections themselves never wait: family mode is on from
 * the moment the store says so.
 */
import type { Group, IsoDateTime, ScheduledJob, TimeZone } from '@trav/core';
import {
  addDays,
  formatIso,
  localDate,
  parseIso,
  zoneOffsetMinutes,
  zonedWallTimeToMs,
} from '@trav/core';
import { morningAtOf } from '../recaps/morningIdeas.js';

export const FAMILY_NOTICE_JOB = 'family_notice' as const;

/** Quiet from this local hour (21:00) until the group's morning time. */
export const FAMILY_NOTICE_QUIET_FROM_HOUR = 21;

const at = (ms: number, tz: TimeZone): IsoDateTime => formatIso(ms, zoneOffsetMinutes(ms, tz));

/**
 * When the notice may go out, in the group's local time zone `tz`:
 * `undefined` means now (between the morning time and 21:00), otherwise the
 * next morning time (today's when it is still before it, else tomorrow's).
 * Pure.
 */
export function familyNoticeAt(
  group: Pick<Group, 'settings'>,
  tz: TimeZone,
  now: IsoDateTime,
): IsoDateTime | undefined {
  const morning = morningAtOf(group);
  const today = localDate(now, tz);
  const nowMs = parseIso(now);
  const open = zonedWallTimeToMs(today, morning.hour, morning.minute, tz);
  const quiet = zonedWallTimeToMs(today, FAMILY_NOTICE_QUIET_FROM_HOUR, 0, tz);
  if (nowMs >= open && nowMs < quiet) return undefined;
  if (nowMs < open) return at(open, tz);
  return at(zonedWallTimeToMs(addDays(today, 1), morning.hour, morning.minute, tz), tz);
}

/** The deferred notice: one job per group (scheduling it again replaces it). */
export function familyNoticeJob(groupId: string, runAt: IsoDateTime): ScheduledJob {
  return {
    jobId: `${FAMILY_NOTICE_JOB}:${groupId}`,
    groupId,
    tripId: null,
    kind: FAMILY_NOTICE_JOB,
    runAt,
    payload: {},
  };
}
