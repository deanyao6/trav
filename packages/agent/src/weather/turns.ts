/**
 * T-280: what `loop.ts`'s weather ask turn calls, so its hook stays a few
 * marked lines.
 *
 * - `weatherAskAnswer`: the reply to a weather ask, built by `weatherReply`
 *   and screened as the send path will screen it. A reply the forecast has no
 *   template for, or one the outbound screen would drop or change, is never
 *   sent: the ask falls to the normal turn instead (never a dropped reply,
 *   never a line the screen did not pass as it is).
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
import { weatherReply } from './say.js';
import type { WeatherEvent } from './source.js';

/** Why a weather ask went to the normal turn. */
export type WeatherFallthroughReason =
  /** No line for what was asked (a missing value, a day past the forecast, too long, "tonight" in the small hours). */
  | 'no_template'
  /** The outbound screen would drop the reply or change its words. */
  | 'screened'
  /** The send path delivered nothing. */
  | 'not_sent';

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
