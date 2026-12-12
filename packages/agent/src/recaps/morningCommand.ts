/**
 * T-232 (D-063): the morning message's chat controls. Rules only (no model),
 * whole addressed messages only, so they work the same offline.
 *
 *   "@trav no morning ideas" / "@trav morning ideas off"   any member: ideas off
 *   "@trav morning ideas on"                               any member: ideas on
 *   "@trav mornings at 8" / "@trav morning message at 8:30" a lead: the time
 *   "@trav quieter" / "@trav quiet mode on|off"           any member: quiet mode
 *
 * T-236 (QA S2): quiet mode keeps the morning recap and drops the ideas
 * (`ideasWanted`). One line back, no question: it only ever removes a
 * message, so there is nothing to confirm.
 *
 * The recap itself is untouched by the ideas toggle; quiet mode, an opted-out
 * or departed group stay quiet as before. A time change reschedules the
 * morning jobs still ahead (same job ids, so nothing doubles); a morning
 * whose new time has already passed today keeps its old time.
 */
import type { Group, IsoDateTime, Member, Scheduler, Stores, Trip } from '@trav/core';
import { formatTime, parseIso } from '@trav/core';
import { commandText } from '../settings/parse.js';
import type { MorningAt } from './morningIdeas.js';
import {
  formatMorningTime,
  MORNING_EARLIEST_HOUR,
  MORNING_LATEST_HOUR,
  morningAtOf,
  morningHandled,
  morningIdeasOn,
  morningJobsFor,
  parseMorningTime,
  sayMorningTime,
} from './morningIdeas.js';

export type MorningCommand =
  | { readonly kind: 'ideas'; readonly on: boolean }
  | { readonly kind: 'time'; readonly at: MorningAt }
  | { readonly kind: 'time_unreadable' }
  | { readonly kind: 'quiet'; readonly on: boolean };

const IDEAS = String.raw`(?:morning ideas|ideas in the morning|the morning ideas|daily ideas|ideas for the day)`;
const IDEAS_OFF = new RegExp(
  String.raw`^(?:(?:no|no more|stop|stop the|skip(?: the)?|turn off(?: the)?|disable(?: the)?)\s+${IDEAS}|${IDEAS}\s+off)$`,
  'u',
);
const IDEAS_ON = new RegExp(
  String.raw`^(?:(?:turn on(?: the)?|enable(?: the)?)\s+${IDEAS}|${IDEAS}\s+(?:back\s+)?on)$`,
  'u',
);
const TIME = new RegExp(
  String.raw`^(?:(?:set|move|change|make)\s+)?(?:the\s+)?(?:mornings?|morning (?:message|recap|ideas))\s+(?:at|to|for)\s+(.+)$|^send (?:the )?morning(?: message)? at\s+(.+)$`,
  'u',
);

const QUIET_ON = new RegExp(
  String.raw`^(?:(?:be )?(?:a (?:bit|little) )?quieter|(?:be )?(?:a (?:bit|little) )?less chatty|quiet mode(?: on)?|(?:turn|switch) on quiet mode|(?:turn|switch) quiet mode on)$`,
  'u',
);
const QUIET_OFF = new RegExp(
  String.raw`^(?:quiet mode off|(?:turn|switch) off quiet mode|(?:turn|switch) quiet mode off|no more quiet mode)$`,
  'u',
);

function readTime(raw: string): MorningAt | undefined {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s+(?:please|instead))?$/u.exec(
    raw.trim(),
  );
  if (m === null) return undefined;
  let hour = Number(m[1]);
  const minute = m[2] === undefined ? 0 : Number(m[2]);
  const ampm = m[3]?.replace(/\./gu, '');
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  return parseMorningTime(`${String(hour)}:${String(minute).padStart(2, '0')}`);
}

/** The morning command a whole message is, or undefined. */
export function parseMorningCommand(text: string): MorningCommand | undefined {
  const t = commandText(text);
  if (t.length === 0 || t.length > 60) return undefined;
  if (IDEAS_OFF.test(t)) return { kind: 'ideas', on: false };
  if (IDEAS_ON.test(t)) return { kind: 'ideas', on: true };
  if (QUIET_ON.test(t)) return { kind: 'quiet', on: true };
  if (QUIET_OFF.test(t)) return { kind: 'quiet', on: false };
  const m = TIME.exec(t);
  if (m !== null) {
    const at = readTime(m[1] ?? m[2] ?? '');
    return at === undefined ? { kind: 'time_unreadable' } : { kind: 'time', at };
  }
  return undefined;
}

export const MORNING_TIME_LEAD_TEXT = 'a lead sets the morning time';
export const MORNING_TIME_RANGE_TEXT = `pick a time between ${sayMorningTime({ hour: MORNING_EARLIEST_HOUR, minute: 0 })} and ${sayMorningTime({ hour: MORNING_LATEST_HOUR, minute: 0 })}, like "mornings at 8"`;
export const IDEAS_OFF_TEXT =
  "got it, no more ideas in the morning message. the recap still comes when there's one";
export const IDEAS_ALREADY_OFF_TEXT = 'morning ideas are already off';
export const IDEAS_ALREADY_ON_TEXT = 'morning ideas are already on';
/** T-236 (S2): "@trav quieter" and "@trav quiet mode off". */
export const QUIET_ON_TEXT = 'quiet mode on. mornings are just the recap now, no ideas';
export const QUIET_OFF_TEXT = 'quiet mode off';
export const QUIET_OFF_IDEAS_TEXT = 'quiet mode off. ideas are back in the morning message';
export const QUIET_ALREADY_ON_TEXT = 'quiet mode is already on';
export const QUIET_ALREADY_OFF_TEXT = 'quiet mode is already off';

export interface MorningCommandContext {
  readonly stores: Stores;
  readonly scheduler: Scheduler;
  readonly group: Group;
  readonly trip: Trip | null;
  readonly me: Member;
  readonly now: IsoDateTime;
  readonly messageId: string;
}

export interface MorningCommandOutcome {
  readonly text: string;
  readonly note: string;
}

/** Queues the morning jobs still ahead for the group's live trips; returns the earliest runAt. */
export function rescheduleMornings(
  stores: Stores,
  scheduler: Scheduler,
  group: Group,
  now: IsoDateTime,
): { readonly next?: { readonly runAt: IsoDateTime; readonly timeZone: string } } {
  const t = parseIso(now);
  let next: { runAt: IsoDateTime; timeZone: string } | undefined;
  for (const trip of stores.group.trips.listByGroup(group.groupId)) {
    if (trip.status !== 'planning' && trip.status !== 'active') continue;
    for (const job of morningJobsFor(group, trip)) {
      const date = typeof job.payload['date'] === 'string' ? job.payload['date'] : '';
      if (parseIso(job.runAt) <= t || morningHandled(stores, group.groupId, date)) continue;
      scheduler.schedule(job);
      if (next === undefined || parseIso(job.runAt) < parseIso(next.runAt))
        next = { runAt: job.runAt, timeZone: trip.timeZone };
    }
  }
  return next === undefined ? {} : { next };
}

function nextLine(
  next: { readonly runAt: IsoDateTime; readonly timeZone: string } | undefined,
  now: IsoDateTime,
): string {
  return next === undefined
    ? 'they start with the next trip morning'
    : `next one ${formatTime(next.runAt, next.timeZone, now)}`;
}

/** Applies a morning command: the setting, its audit row and the reschedule. */
export function runMorningCommand(
  ctx: MorningCommandContext,
  cmd: MorningCommand,
): MorningCommandOutcome {
  const { stores, me, now } = ctx;
  const group = stores.group.groups.get(ctx.group.groupId) ?? ctx.group;
  const write = (
    setting: 'morningIdeas' | 'morningTime' | 'quietMode',
    before: unknown,
    after: boolean | string,
  ): Group => {
    const updated: Group = { ...group, settings: { ...group.settings, [setting]: after } };
    stores.group.groups.update(updated);
    stores.group.audit.append({
      groupId: group.groupId,
      tripId: ctx.trip?.tripId ?? null,
      type: 'settings.changed',
      actor: { kind: 'member', id: me.memberId },
      visibility: 'group',
      payload: {
        memberId: me.memberId,
        setting,
        before: before === undefined ? null : (before as boolean | string),
        after,
        messageId: ctx.messageId,
      },
    });
    return updated;
  };

  switch (cmd.kind) {
    case 'ideas': {
      const was = morningIdeasOn(group);
      if (was === cmd.on)
        return {
          text: cmd.on ? IDEAS_ALREADY_ON_TEXT : IDEAS_ALREADY_OFF_TEXT,
          note: 'morning:ideas_unchanged',
        };
      const updated = write('morningIdeas', group.settings.morningIdeas, cmd.on);
      if (!cmd.on) return { text: IDEAS_OFF_TEXT, note: 'morning:ideas_off' };
      const { next } = rescheduleMornings(stores, ctx.scheduler, updated, now);
      return { text: `morning ideas are on ☀️ ${nextLine(next, now)}`, note: 'morning:ideas_on' };
    }
    case 'quiet': {
      if (group.settings.quietMode === cmd.on)
        return {
          text: cmd.on ? QUIET_ALREADY_ON_TEXT : QUIET_ALREADY_OFF_TEXT,
          note: 'morning:quiet_unchanged',
        };
      write('quietMode', group.settings.quietMode, cmd.on);
      if (cmd.on) return { text: QUIET_ON_TEXT, note: 'morning:quiet_on' };
      return {
        text: morningIdeasOn(group) ? QUIET_OFF_IDEAS_TEXT : QUIET_OFF_TEXT,
        note: 'morning:quiet_off',
      };
    }
    case 'time_unreadable':
      return {
        text: me.role === 'lead' ? MORNING_TIME_RANGE_TEXT : MORNING_TIME_LEAD_TEXT,
        note: me.role === 'lead' ? 'morning:time_unreadable' : 'morning:time_not_lead',
      };
    case 'time': {
      if (me.role !== 'lead')
        return { text: MORNING_TIME_LEAD_TEXT, note: 'morning:time_not_lead' };
      const said = sayMorningTime(cmd.at);
      const current = morningAtOf(group);
      if (current.hour === cmd.at.hour && current.minute === cmd.at.minute)
        return { text: `mornings are already at ${said}`, note: 'morning:time_unchanged' };
      const updated = write('morningTime', group.settings.morningTime, formatMorningTime(cmd.at));
      const { next } = rescheduleMornings(stores, ctx.scheduler, updated, now);
      return {
        text: `mornings at ${said} from now on. ${nextLine(next, now)}`,
        note: 'morning:time_set',
      };
    }
  }
}
