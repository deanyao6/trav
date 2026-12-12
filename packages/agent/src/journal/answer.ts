/**
 * T-234 (D-064): journal questions and "@trav forget <place>", by rules.
 *
 * - "where did we eat last night", "what did we do tuesday", "where did we go
 *   yesterday", "have we been to Time Out Market", "where have we been so far":
 *   answered from the journal in `TRAV_OFFLINE=1`; in live mode the model
 *   answers from the `trip_journal` block in its context instead.
 * - "@trav forget Time Out Market": both modes, one line back.
 *
 * Text rules (VOICE §3): lowercase sentences, place names as members wrote
 * them, " · " between items, no exclamation marks. Member notes are quoted as
 * their words. Family mode leaves bar items out (SAFETY §2.7).
 */
import type { IsoDate, IsoDateTime, MemberId, TimeOfDay, TimeZone } from '@trav/core';
import { daysBetween, journal } from '@trav/core';
import type { JournalItem } from './index.js';

export type JournalAsk =
  | { readonly kind: 'day'; readonly filter: 'eat' | 'drinks' | 'all'; readonly text: string }
  | { readonly kind: 'been'; readonly query: string }
  | { readonly kind: 'so_far' };

const strip = (t: string): string =>
  t
    .replace(/^\s*@trav\b[\s,:]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A question about the journal, or undefined. */
export function parseJournalAsk(raw: string): JournalAsk | undefined {
  const t = strip(raw)
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .trim();
  if (t.length === 0 || t.length > 160) return undefined;
  if (/^(?:where|what) have we (?:been|done|visited|seen)(?: so far)?(?: on this trip)?$/.test(t))
    return { kind: 'so_far' };
  if (
    /^what(?:'s| is| are)? (?:the )?(?:places|spots) we(?:'ve| have)? (?:been|gone)(?: to)?(?: so far)?$/.test(
      t,
    )
  )
    return { kind: 'so_far' };
  const been =
    /^(?:have|did|had) we (?:already )?(?:been|gone|go|went|done|do|visited|visit|eaten|eat|tried|try|seen|see)\s+(?:to\s+|at\s+)?(?:the\s+)?(.+?)(?:\s+(?:yet|already|before|on this trip))?$/.exec(
      t,
    );
  if (been !== null) {
    const q = been[1]!.trim();
    // "did we go out last night" / "did we do anything tuesday" are day questions.
    if (!/^(?:out|anything|something|there)\b/.test(q) && journal.isDistinctive(q))
      return { kind: 'been', query: q };
  }
  if (
    /\bwhere (?:did|have) we (?:eat|eaten|have (?:dinner|lunch|breakfast|brunch)|go for (?:dinner|lunch|breakfast|brunch|food))\b/.test(
      t,
    ) ||
    /\bwhat did we (?:eat|have for (?:dinner|lunch|breakfast|brunch))\b/.test(t) ||
    /\bwhere was (?:dinner|lunch|breakfast|brunch)\b/.test(t) ||
    /\bwhat was (?:the|that) (?:restaurant|place we ate|dinner place|lunch place|spot we ate)\b/.test(
      t,
    )
  )
    return { kind: 'day', filter: 'eat', text: t };
  if (/\bwhere did we (?:go for drinks|drink|have drinks|get drinks)\b/.test(t))
    return { kind: 'day', filter: 'drinks', text: t };
  if (
    /\bwhat (?:did|have) we (?:do|done|get up to)\b/.test(t) ||
    /\bwhere (?:did we go|were we)\b/.test(t) ||
    /\bwhat was (?:the|that) place\b/.test(t)
  )
    return { kind: 'day', filter: 'all', text: t };
  return undefined;
}

/** "@trav forget <place>" ⇒ the place words, else undefined ("forget me", "forget it" are not this). */
export function parseForgetPlace(raw: string): string | undefined {
  const t = strip(raw);
  const m =
    /^(?:(?:pls|please|can you|could you)\s+)?forget\s+(?:about\s+)?(?:the\s+)?(.+?)\s*[.!]*$/i.exec(
      t,
    );
  if (m === null) return undefined;
  const q = m[1]!.trim();
  if (
    /^(?:me|my\b|mine|us|this trip|the trip|everything|all\b|it|that|this|what i said|him|her|them)/i.test(
      q,
    )
  )
    return undefined;
  if (q.length === 0 || q.length > 60 || !journal.isDistinctive(q)) return undefined;
  return q;
}

export interface AnswerContext {
  readonly now: IsoDateTime;
  readonly timeZone: TimeZone;
  readonly tripStart?: IsoDate;
  /** undefined: never named (their quotes are left out). */
  readonly name: (id: MemberId) => string | undefined;
  readonly familyMode: boolean;
}

function occasion(i: JournalItem): string | undefined {
  if (i.kind === 'cafe') return 'coffee';
  if (i.kind === 'bar') return 'drinks';
  if (i.kind !== 'meal') return undefined;
  const byTod: Partial<Record<TimeOfDay, string>> = {
    morning: 'breakfast',
    midday: 'lunch',
    evening: 'dinner',
    late: 'dinner',
  };
  return i.timeOfDay === null ? undefined : byTod[i.timeOfDay];
}

function notesText(i: JournalItem, name: (id: MemberId) => string | undefined): string {
  // The first quote by someone Trav may name (never a self-attested minor's, T-170 r3).
  for (const n of i.notes) {
    const who = name(n.memberId);
    if (who !== undefined) return ` (${who} said "${n.text}")`;
  }
  return '';
}

function itemText(i: JournalItem, ctx: AnswerContext): string {
  const occ = occasion(i);
  const head = occ !== undefined ? `${occ} at ${i.place}` : i.place;
  return `${head}${i.status === 'planned' ? ' (planned)' : ''}${notesText(i, ctx.name)}`;
}

/** How to name a past day: "yesterday", "last night", "tue", "today". */
function whenText(date: IsoDate, today: IsoDate, evening: boolean): string {
  const d = daysBetween(date, today);
  if (d === 0) return evening ? 'tonight' : 'today';
  if (d === 1) return evening ? 'last night' : 'yesterday';
  if (d === -1) return 'tomorrow';
  return `on ${journal.weekdayName(date).slice(0, 3)}`;
}

const MAX_ITEMS = 6;

/** One line (two at most) answering the ask from the journal. */
export function answerJournalAsk(
  ask: JournalAsk,
  items: readonly JournalItem[],
  ctx: AnswerContext,
): string {
  const shown = items.filter((i) => !(ctx.familyMode && i.kind === 'bar') && i.status !== 'off');
  const today = journal.journalDayOf(ctx.now, ctx.timeZone);
  if (ask.kind === 'so_far') {
    const v = journal.visited(shown);
    if (v.length === 0)
      return "i don't have anywhere down yet. tell me where you go and i'll keep track";
    const names = v.map((p) => p.place);
    const more = names.length > MAX_ITEMS ? ` · +${String(names.length - MAX_ITEMS)} more` : '';
    return `so far: ${names.slice(0, MAX_ITEMS).join(' · ')}${more}`;
  }
  if (ask.kind === 'been') {
    const hits = journal.findPlace(shown, ask.query);
    const done = hits.filter((i) => i.status === 'done');
    const last = done.at(-1);
    if (last !== undefined) {
      const evening = last.timeOfDay === 'evening' || last.timeOfDay === 'late';
      const occ = occasion(last);
      return `yes, ${last.place} ${whenText(last.localDate, today, evening)}${occ !== undefined ? ` for ${occ}` : ''}${notesText(last, ctx.name)}`;
    }
    const plan = hits.find((i) => i.status === 'planned');
    if (plan !== undefined)
      return `not yet. ${plan.place} is down for ${whenText(plan.localDate, today, false).replace(/^on /, '')}`;
    return 'not that i have down';
  }
  const day = journal.resolveDay(ask.text, {
    now: ctx.now,
    timeZone: ctx.timeZone,
    ...(ctx.tripStart !== undefined ? { tripStart: ctx.tripStart } : {}),
    direction: 'past',
  });
  const wanted = (i: JournalItem): boolean =>
    ask.filter === 'all' ||
    (ask.filter === 'eat' && (i.kind === 'meal' || i.kind === 'cafe')) ||
    (ask.filter === 'drinks' && i.kind === 'bar');
  let date: IsoDate;
  let label: string;
  if (day !== undefined) {
    date = day.date;
    label = day.label;
  } else {
    // No day said: the latest day that has something of that kind, up to today.
    const dates = [
      ...new Set(shown.filter((i) => wanted(i) && i.localDate <= today).map((i) => i.localDate)),
    ].sort();
    date = dates.at(-1) ?? today;
    label = whenText(date, today, false).replace(/^on /, '');
  }
  let of: JournalItem[] = journal.forDay(shown, date).filter(wanted);
  // "last night" / "tonight" said: the evening only (a lunch is not last night's).
  if (day?.evening === true) {
    of = of.filter(
      (i) => i.timeOfDay === 'evening' || i.timeOfDay === 'late' || i.timeOfDay === null,
    );
  }
  if (of.length === 0) return `i don't have anything down for ${label}`;
  const parts = of.slice(0, MAX_ITEMS).map((i) => itemText(i, ctx));
  return `${label}: ${parts.join(' · ')}`;
}

export function forgetText(
  query: string,
  out: { readonly places: readonly string[]; readonly onTab: boolean },
): string {
  if (out.places.length === 0) return `i don't have "${query}" down for this trip`;
  const names = out.places.join(' and ');
  return out.onTab ? `done, forgot ${names}. the money stays on the tab` : `done, forgot ${names}`;
}
