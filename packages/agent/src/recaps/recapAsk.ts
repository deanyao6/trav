/**
 * T-599: "@trav wrapped?" and "@trav recap?" are answered by code, never by the
 * model. VOICE §4.8: the Wrapped comes the day after the trip ends, or on
 * "@trav wrapped" once it has. So:
 *
 *   - a Wrapped (or trip recap) ask once the Wrapped's time has come: the real
 *     Wrapped (`runWrapped`: the scheduled job's own composer and send path);
 *   - before that: a fixed "not yet" line saying when it comes;
 *   - a recap ask during the trip: the line saying when the next morning
 *     message (which carries the recap) comes;
 *   - no trip: one line saying there is nothing to wrap or recap.
 *
 * Rules only (whole addressed messages, like the morning controls), so it
 * works the same offline. `presentsAsRecap` is the backstop for a model reply
 * that calls itself a Wrapped or a recap anyway: the loop swaps it for the
 * same code line.
 */
import type { Group, IsoDateTime, Stores, Trip } from '@trav/core';
import { formatDate, formatTime, parseIso } from '@trav/core';
import { commandText } from '../settings/parse.js';
import { morningJobsFor } from './morningIdeas.js';
import { wrappedJobFor } from './wrapped.js';

export type RecapAskKind = 'wrapped' | 'recap';

const WRAPPED_NOUN = String.raw`(?:(?:the |our |my |your |a |this )?(?:trip )?wrapped|(?:the |our |a )?trip (?:recap|summary))`;
const RECAP_NOUN = String.raw`(?:(?:the |our |a |a quick |today'?s |yesterday'?s |last night'?s |the morning |the daily |morning |daily )?recap(?: (?:of |for )?(?:last night|yesterday|today|the day))?)`;
const VERB = String.raw`(?:send|post|show|share|drop|give|do|make|run|bring|get)(?: (?:us|me|everyone|the group))?`;
const ASKED = String.raw`(?:(?:can|could|may) (?:we|i|you) (?:get|have|see|do)|i want|we want|i'?d like|we'?d like)`;
const WHERE = String.raw`(?:where'?s|where is|when'?s|when is|when do we get|when will we get|what about|how about|any|is there an?)`;
const AFTER = String.raw`(?: (?:now|already|yet|today|time|ready|out|done|coming|soon|please|pls))*`;
const RECAP_TRIP = /^recap (?:(?:of|for) )?(?:the|our|this) trip$/u;

function askRe(noun: string): RegExp {
  return new RegExp(
    String.raw`^(?:${VERB} |${ASKED} |${WHERE} |is )?${noun}${AFTER}$|^${VERB} ${noun} (?:already|now)$`,
    'u',
  );
}
const WRAPPED_ASK = askRe(WRAPPED_NOUN);
const RECAP_ASK = askRe(RECAP_NOUN);

/** The recap or Wrapped ask a whole message is ("@trav wrapped?", "send the recap"), or undefined. */
export function parseRecapAsk(text: string): RecapAskKind | undefined {
  const t = commandText(text);
  if (t.length === 0 || t.length > 60) return undefined;
  if (WRAPPED_ASK.test(t) || RECAP_TRIP.test(t)) return 'wrapped';
  if (RECAP_ASK.test(t)) return 'recap';
  return undefined;
}

/** After "here's your wrapped" / "recap": an ordinary noun means it is something else ("the wrapped burrito spot"). */
const NOT_A_NOUN = String.raw`(?!\s+(?!(?:for|of|from|is|are|so)\b)[\p{L}\p{N}])`;
const HERES = String.raw`\b(?:here(?:'s| is| are)|this is|presenting)\s+`;
const HERE_WRAPPED = new RegExp(
  String.raw`${HERES}(?:your|the|our|ur|y'?all'?s)\s+(?:trip\s+)?wrapped\b${NOT_A_NOUN}`,
  'u',
);
const HERE_RECAP = new RegExp(
  String.raw`${HERES}(?:your|the|our|ur|today's|yesterday's|last night's)\s+(?:daily\s+|morning\s+|quick\s+|trip\s+)?recap\b${NOT_A_NOUN}`,
  'u',
);
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * A model reply that presents itself as a Wrapped or a recap: "here's your
 * (trip) wrapped" / "here's the recap" (not followed by an ordinary noun), or
 * a heading on the FIRST line whose word before "wrapped" / "recap" is the
 * trip's city or name, "trip" or "your" ("turks and caicos wrapped 🎉", "trip
 * recap:", "your wrapped:"). Ordinary lines pass: "quick recap: dinner at 8",
 * "so to recap: …", "the burritos come wrapped - …", "everything is wrapped: …".
 */
export function presentsAsRecap(
  text: string,
  tripNames: readonly string[] = [],
): RecapAskKind | undefined {
  const t = text.toLowerCase().replace(/[‘’]/gu, "'");
  const first = (t.split('\n')[0] ?? '').trim();
  const names = [
    'trip',
    'the trip',
    'your',
    'your trip',
    ...tripNames.map((n) => n.toLowerCase().trim()).filter((n) => n.length > 0),
  ]
    .map(escapeRe)
    .join('|');
  const heading = new RegExp(
    String.raw`^(?:${names})\s+(wrapped|recap|summary)\s*(?::|🎉|—|-\s|$)`,
    'u',
  ).exec(first);
  if (HERE_WRAPPED.test(t)) return 'wrapped';
  if (heading !== null) {
    // the trip's own name, or "trip", before "recap" is the whole trip: the Wrapped
    const yours = /^your\s/u.test(first) && !/^your trip\s/u.test(first);
    return heading[1] === 'recap' && yours ? 'recap' : 'wrapped';
  }
  if (HERE_RECAP.test(t)) return 'recap';
  return undefined;
}

export const NO_TRIP_WRAPPED_TEXT = "no trip set up yet, so there's nothing to wrap";
export const NO_TRIP_RECAP_TEXT = "no trip set up yet, so there's nothing to recap";
/** The Wrapped is ready but this turn does not post it: a DM ask. */
export const WRAPPED_READY_TEXT =
  'the wrapped is ready. "@trav wrapped" in the group chat posts it';
/** The same, in the group lane (the model's own reply posed as one). */
export const WRAPPED_READY_GROUP_TEXT = 'the wrapped is ready. "@trav wrapped" posts it';
/** A Wrapped that already went out (by its scheduled job or an ask): never posted twice. */
export function wrappedPostedText(date: string): string {
  return `the wrapped went out ${date}, it's up in the chat`;
}
/** The Wrapped asked the tab question first (`needs_guardian`); its DMs went once. */
export const WRAPPED_WAITING_TEXT =
  'the wrapped is waiting on one answer about the tab, the question is up in the chat';

/** Runtime-state namespace of the per-trip Wrapped mark, shared by the scheduled job and asks. */
export const WRAPPED_POSTED_NS = 'wrapped_posted';

export interface WrappedMark {
  /** `posted`: the Wrapped went out; `asked`: its tab question (and guardian DMs) went. */
  readonly state: 'posted' | 'asked';
  readonly at: IsoDateTime;
}

type TripKey = Pick<Trip, 'groupId' | 'tripId'>;

export function wrappedMark(stores: Stores, trip: TripKey): WrappedMark | undefined {
  const v = stores.group.runtime.get(WRAPPED_POSTED_NS, trip.groupId, trip.tripId)?.value;
  if (typeof v !== 'object' || v === null) return undefined;
  const { state, at } = v as Record<string, unknown>;
  return (state === 'posted' || state === 'asked') && typeof at === 'string'
    ? { state, at: at as IsoDateTime }
    : undefined;
}

export function markWrapped(stores: Stores, trip: TripKey, mark: WrappedMark): void {
  stores.group.runtime.put({
    namespace: WRAPPED_POSTED_NS,
    groupId: trip.groupId,
    tripId: trip.tripId,
    key: trip.tripId,
    value: { state: mark.state, at: mark.at },
  });
}

export function wrappedNotYetText(when: string): string {
  return `not yet. the wrapped comes the morning after the trip ends, ${when}`;
}

export function recapWhenText(when: string): string {
  return `the recap comes with the morning message, ${when}`;
}

export type RecapAnswer =
  | { readonly kind: 'line'; readonly text: string; readonly note: string }
  | { readonly kind: 'run_wrapped'; readonly note: string };

export interface RecapAskInput {
  readonly group: Pick<Group, 'settings'>;
  readonly trip: Trip | null;
  readonly now: IsoDateTime;
  /** The real Wrapped may be posted from here (the group lane, an ask). */
  readonly mayRun: boolean;
  /** The lane the answer goes to (the ready line names the group chat only from a DM). */
  readonly lane?: 'group' | 'dm';
  /** The trip's Wrapped mark, when it has gone out already. */
  readonly posted?: WrappedMark;
}

/** What answers a recap or Wrapped ask. Pure. */
export function recapAnswer(kind: RecapAskKind, input: RecapAskInput): RecapAnswer {
  const { trip, now } = input;
  if (trip === null)
    return {
      kind: 'line',
      text: kind === 'wrapped' ? NO_TRIP_WRAPPED_TEXT : NO_TRIP_RECAP_TEXT,
      note: `recap_ask:${kind}:no_trip`,
    };
  const t = parseIso(now);
  if (kind === 'recap') {
    const next = morningJobsFor(input.group, trip)
      .filter((j) => parseIso(j.runAt) > t)
      .sort((a, b) => parseIso(a.runAt) - parseIso(b.runAt))[0];
    if (next !== undefined)
      return {
        kind: 'line',
        text: recapWhenText(formatTime(next.runAt, trip.timeZone, now)),
        note: 'recap_ask:recap:next_morning',
      };
  }
  const job = wrappedJobFor(trip);
  if (parseIso(job.runAt) > t)
    return {
      kind: 'line',
      text: wrappedNotYetText(formatTime(job.runAt, trip.timeZone, now)),
      note: `recap_ask:${kind}:wrapped_not_yet`,
    };
  if (input.posted?.state === 'posted')
    return {
      kind: 'line',
      text: wrappedPostedText(formatDate(input.posted.at, trip.timeZone)),
      note: `recap_ask:${kind}:already_posted`,
    };
  if (!input.mayRun)
    return {
      kind: 'line',
      text: input.lane === 'group' ? WRAPPED_READY_GROUP_TEXT : WRAPPED_READY_TEXT,
      note: `recap_ask:${kind}:ready`,
    };
  return { kind: 'run_wrapped', note: `recap_ask:${kind}:wrapped` };
}
