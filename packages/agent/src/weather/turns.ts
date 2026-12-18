/**
 * T-280: what `loop.ts`'s weather ask turn calls, so its hook stays a few
 * marked lines.
 *
 * - `weatherAskAnswer`: the reply to a weather ask, built by `weatherReply`
 *   and screened as the send path will screen it. A reply the forecast has no
 *   template for, or one the outbound screen would drop or change, is never
 *   sent: the ask falls to the normal turn instead (never a dropped reply,
 *   never a line the screen did not pass as it is).
 * - `heldBack`: whether the send path held a draft back, read from the
 *   audit log (`content.suppressed` / `roast.suppressed` naming the draft
 *   id), so `send()` itself is unchanged.
 * - `demoUnlabelled`: made-up (fixture) weather that would steer the morning
 *   ideas while its labelled clause is not in the message.
 * - `weatherFallthrough`: the note in the runtime log when that happens
 *   (a reason code only, never the ask or the reply).
 */
import { isReaction, safety } from '@trav/core';
import type {
  Group,
  GroupId,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Stores,
  Trip,
} from '@trav/core';
import type { DayWeather } from '@trav/adapters';
import type { WeatherAsk } from './ask.js';
import { tripDayOf } from './index.js';
import { morningWeatherClause, weatherReply } from './say.js';
import type { WeatherEvent, WeatherSource } from './source.js';

/** Why a weather ask went to the normal turn. */
export type WeatherFallthroughReason =
  /** No line for what was asked (a missing value, a day past the forecast, too long, "tonight" in the small hours). */
  | 'no_template'
  /** The outbound screen would drop the reply or change its words. */
  | 'screened'
  /**
   * The send path held the reply back (a screen or lane suppression audited
   * for this draft). A channel failure is never this: the line may have
   * reached the chat ("timeout (may have been sent)"), so the weather turn
   * stands and nothing more is said.
   */
  | 'held_back';

export type WeatherAskAnswer =
  | { readonly kind: 'reply'; readonly text: string }
  | { readonly kind: 'fallthrough'; readonly reason: WeatherFallthroughReason };

export function weatherAskAnswer(
  ask: WeatherAsk,
  days: readonly DayWeather[],
  ctx: {
    readonly group: Group;
    readonly members: readonly Member[];
    readonly trip: Trip;
    readonly stores: Stores;
    readonly now: IsoDateTime;
    readonly sourceLabel: string;
  },
): WeatherAskAnswer {
  const { group, trip, now } = ctx;
  let text: string | undefined;
  try {
    text = weatherReply(ask, days, tripDayOf(now, trip.timeZone), {
      city: trip.city,
      countryCode: trip.countryCode,
      sourceLabel: ctx.sourceLabel,
    });
  } catch {
    text = undefined;
  }
  if (text === undefined) return { kind: 'fallthrough', reason: 'no_template' };
  return passesScreen(text, ctx)
    ? { kind: 'reply', text }
    : { kind: 'fallthrough', reason: 'screened' };

  function passesScreen(line: string, c: typeof ctx): boolean {
    const probe: OutboundMessage = {
      id: 'msg_weather_probe',
      groupId: group.groupId,
      to: { kind: 'group' },
      text: line,
    };
    try {
      const screened = safety.screenOutbound(probe, {
        group,
        members: c.members,
        trip,
        consent: (memberId: MemberId) => c.stores.private.getConsent(memberId, group.groupId),
        now,
      });
      return (
        screened.outbound !== null &&
        !isReaction(screened.outbound) &&
        screened.outbound.text === probe.text
      );
    } catch {
      return false;
    }
  }
}

/** Logs why a weather ask went to the normal turn, and returns undefined (the turn goes on). */
export function weatherFallthrough(
  onEvent: ((e: WeatherEvent) => void) | undefined,
  groupId: GroupId,
  reason: WeatherFallthroughReason,
): undefined {
  try {
    onEvent?.({ type: 'weather.unanswered', groupId, reason });
  } catch {
    // the log never costs the turn
  }
  return undefined;
}

/** The audit rows the send path writes when it holds a draft back (never for a channel failure). */
const HELD_BACK_EVENTS: ReadonlySet<string> = new Set(['content.suppressed', 'roast.suppressed']);

/** True when the audit log says the send path held back the draft `draftId`. */
export function heldBack(
  events: readonly { readonly type: string; readonly payload: Readonly<Record<string, unknown>> }[],
  draftId: string,
): boolean {
  return events.some(
    (e) => HELD_BACK_EVENTS.has(e.type) && e.payload['messageDraftId'] === draftId,
  );
}

/**
 * T-280: made-up weather that steers the morning ideas (the day has a
 * clause) while the message does not carry it with its label. The caller
 * then makes the ideas again without the weather.
 */
export function demoUnlabelled(
  source: Pick<WeatherSource, 'demo' | 'sourceLabel'> | undefined,
  day: DayWeather | undefined,
  ctx: { readonly city: string; readonly countryCode: string },
  text: string,
): boolean {
  if (source?.demo !== true || morningWeatherClause(day, ctx) === undefined) return false;
  return !text.includes(`(via ${source.sourceLabel})`);
}
