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
import type { Group, IsoDateTime, Trip } from '@trav/core';
import { formatTime, parseIso } from '@trav/core';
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
const RECAP_TRIP = /^recap (?:the|our|this) trip$/u;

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

/**
 * A model reply that presents itself as a Wrapped or a recap ("here is your
 * wrapped: …", "trip recap:", "turks and caicos wrapped 🎉").
 */
export function presentsAsRecap(text: string): RecapAskKind | undefined {
  const t = text.toLowerCase().replace(/[‘’]/gu, "'");
  const wrapped =
    /\b(?:here(?:'s| is| are)|this is|presenting)\s+(?:your|the|our|ur|y'?all'?s)\s+(?:trip\s+)?wrapped\b/u.test(
      t,
    ) ||
    /(?:^|\n)\s*(?:[\p{L}' ]{0,40}\s)?(?:wrapped|trip recap|trip summary)\s*(?::|🎉|—|-\s)/mu.test(
      t,
    ) ||
    /\byour\s+(?:trip\s+)?wrapped\s*:/u.test(t);
  if (wrapped) return 'wrapped';
  const recap =
    /\b(?:here(?:'s| is| are)|this is)\s+(?:your|the|our|ur|today's|yesterday's|last night's)\s+(?:daily\s+|morning\s+|quick\s+)?recap\b/u.test(
      t,
    ) || /(?:^|\n)\s*(?:[\p{L}' ]{0,30}\s)?recap\s*(?::|🎉|—|-\s)/mu.test(t);
  return recap ? 'recap' : undefined;
}

export const NO_TRIP_WRAPPED_TEXT = "no trip set up yet, so there's nothing to wrap";
export const NO_TRIP_RECAP_TEXT = "no trip set up yet, so there's nothing to recap";
/** The Wrapped is ready but this lane does not post it (a DM, or the model's own reply). */
export const WRAPPED_READY_TEXT =
  'the wrapped is ready. "@trav wrapped" in the group chat posts it';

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
  if (!input.mayRun)
    return { kind: 'line', text: WRAPPED_READY_TEXT, note: `recap_ask:${kind}:ready` };
  return { kind: 'run_wrapped', note: `recap_ask:${kind}:wrapped` };
}
