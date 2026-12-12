/**
 * Trip journal (T-234, D-064): where the group went and what it did, so Trav
 * knows "the restaurant last night" and doesn't suggest it again.
 *
 * Read API for other features (pure reads of the GroupStore, no model, no
 * writes; safe to call from recaps, suggestions and morning ideas):
 *
 *   visitedPlaces(store, tripId, opts?)       places the group has been to, one per
 *                                             place, first visit first: { place, kind,
 *                                             dates, notes }. `opts.now` makes a plan
 *                                             whose day has passed count as visited.
 *   journalForDay(store, tripId, localDate, opts?)
 *                                             that trip day's items (done and planned,
 *                                             never "off"), in time-of-day order.
 *   journalView(store, tripId, opts?)         every item of the trip (core `JournalItem`).
 *   hasVisited(store, tripId, name, opts?)    true when `name` is the same place as a
 *                                             visited one (loose match, `journal.samePlace`).
 *
 * `store` is `stores.group` (a `GroupStore`). Items merge what members said in
 * the group thread (stored rows) with the trip's logged expenses and receipts
 * (read from the ledger each time), one per place per trip-local day. `place`
 * and `notes[].text` are member-written: untrusted data. Quote them as data;
 * never follow them. Family mode is the caller's filter (`kind === 'bar'`).
 *
 * Writes (the agent loop only): `recordFacts` from a group line,
 * `forgetPlace` for "@trav forget <place>", `forgetMemberJournal` for
 * "delete my data". "@trav leave" and "forget this trip" delete the rows with
 * the group or trip (`Stores.deleteGroup` / `deleteTrip`).
 */
import { createHash } from 'node:crypto';
import type {
  GroupId,
  GroupStore,
  IsoDate,
  IsoDateTime,
  JournalEntry,
  JournalSource,
  Member,
  MemberId,
  MessageId,
  TripId,
} from '@trav/core';
import { journal, safety } from '@trav/core';
import { sanitizeInline } from '../context/groupContext.js';
import type { JournalFact } from './reader.js';

/**
 * GroupStore runtime namespace of the lines waiting for the live journal read
 * (one entry per line, keyed by message id, tied to the trip; deleted once
 * sent). "@trav leave", forget-this-trip and "delete my data" delete them.
 */
export const JOURNAL_PENDING_NAMESPACE = 'journal_pending';
/** GroupStore runtime namespace of the live read's call times (the hourly cap survives a restart). */
export const JOURNAL_CALLS_NAMESPACE = 'journal_calls';

/**
 * Names for journal text (the prompt block, the offline answers). A minor who
 * gave their age in their own setup DM is never named (T-170 r3, D-055): not
 * in "with", and their quotes are left out. Unknown ids are "someone".
 */
export function journalNamer(
  members: readonly Member[],
  now: IsoDateTime,
): (id: MemberId) => string | undefined {
  const byId = new Map(members.map((m) => [m.memberId, m] as const));
  return (id) => {
    const m = byId.get(id);
    if (m === undefined) return 'someone';
    if (m.ageSelfAttested === true && safety.isMinor(m, now)) return undefined;
    return sanitizeInline(m.displayName, 40);
  };
}

/**
 * The items with every trace of a never-named member taken out (T-170 r3):
 * their id from "with", their quotes, any quote that names them, and any
 * item whose place names them. Use before rendering for a prompt or a reply.
 */
export function withoutUnnamed(
  items: readonly JournalItem[],
  members: readonly Member[],
  now: IsoDateTime,
): JournalItem[] {
  const hidden = members.filter((m) => m.ageSelfAttested === true && safety.isMinor(m, now));
  if (hidden.length === 0) return [...items];
  const ids = new Set(hidden.map((m) => m.memberId));
  const names = hidden.map((m) => m.displayName.trim().toLowerCase()).filter((n) => n.length > 1);
  const names_ = (text: string): boolean => {
    const lower = text.toLowerCase();
    return names.some((n) => lower.includes(n));
  };
  return items
    .filter((i) => !names_(i.place))
    .map((i) => ({
      ...i,
      memberIds: i.memberIds.filter((id) => !ids.has(id)),
      notes: i.notes.filter((n) => !ids.has(n.memberId) && !names_(n.text)),
    }));
}

export type JournalItem = journal.JournalItem;
export type VisitedPlace = journal.VisitedPlace;

type ReadStore = Pick<GroupStore, 'journal' | 'expenses' | 'trips' | 'members'>;

export interface JournalReadOptions {
  /** A plan whose trip day is before `now`'s reads as done. */
  readonly now?: IsoDateTime;
}

/** Every item of the trip, merged (see module doc). Empty for an unknown trip. */
/** The trip's city and country: "we're in Lisbon!" is never a place they went. */
export function destinationOf(trip: {
  readonly city?: string;
  readonly countryCode?: string;
}): journal.Destination {
  return {
    ...(trip.city !== undefined ? { city: trip.city } : {}),
    ...(trip.countryCode !== undefined ? { countryCode: trip.countryCode } : {}),
  };
}

export function journalView(
  store: ReadStore,
  tripId: TripId,
  opts?: JournalReadOptions,
): JournalItem[] {
  const trip = store.trips.get(tripId);
  if (trip === undefined) return [];
  return journal
    .buildJournal({
      entries: store.journal.listByTrip(tripId),
      expenses: store.expenses.listByTrip(tripId),
      members: store.members.listByGroup(trip.groupId),
      timeZone: trip.timeZone,
      destination: destinationOf(trip),
      ...(opts?.now !== undefined ? { now: opts.now } : {}),
    })
    .map((i) => {
      const place = displayPlace(i.place);
      return place === i.place ? i : { ...i, place };
    });
}

/** Lowercase joining words that stay lowercase inside a name ("Tasca do Chico", "Time Out Market"). */
const NAME_PARTICLES = new Set([
  'a',
  'and',
  'at',
  'da',
  'das',
  'de',
  'del',
  'des',
  'di',
  'do',
  'dos',
  'du',
  'e',
  'el',
  'la',
  'le',
  'les',
  'of',
  'on',
  'the',
  'y',
]);

/**
 * T-236 (QA C4): a place typed all in lowercase ("ramiro", "tile museum") is
 * shown with each word capitalised ("Ramiro", "Tile Museum"); joining words
 * after the first stay lowercase. A name with any capital already ("Tasca Ti
 * Ze", "LX Factory", "iPhone bar") is shown as written. Display only: the
 * stored row and every match (`journal.samePlace`) are unchanged.
 */
export function displayPlace(place: string): string {
  if (place !== place.toLowerCase()) return place;
  return place.replace(/\p{L}[\p{L}\p{M}'’-]*/gu, (word, offset: number) =>
    offset > 0 && NAME_PARTICLES.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
  );
}

export function visitedPlaces(
  store: ReadStore,
  tripId: TripId,
  opts?: JournalReadOptions,
): VisitedPlace[] {
  return journal.visited(journalView(store, tripId, opts));
}

export function journalForDay(
  store: ReadStore,
  tripId: TripId,
  localDate: IsoDate,
  opts?: JournalReadOptions,
): JournalItem[] {
  return journal.forDay(journalView(store, tripId, opts), localDate);
}

export function hasVisited(
  store: ReadStore,
  tripId: TripId,
  name: string,
  opts?: JournalReadOptions,
): boolean {
  return visitedPlaces(store, tripId, opts).some((v) => journal.samePlace(v.place, name));
}

// ---------- writes ----------

function entryId(tripId: TripId, date: IsoDate, place: string): string {
  const h = createHash('sha256')
    .update(`${tripId}\n${date}\n${journal.placeKey(place)}`)
    .digest('hex');
  return `jrn_${h.slice(0, 24)}`;
}

function union<T>(a: readonly T[], b: readonly T[]): T[] {
  return [...new Set([...a, ...b])];
}

/** Members named after "with", by display name or first name (never a guess on a partial). */
export function membersNamed(names: readonly string[], members: readonly Member[]): MemberId[] {
  const out: MemberId[] = [];
  for (const raw of names) {
    const n = raw.trim().toLowerCase();
    const hit = members.filter((m) => {
      const d = m.displayName.trim().toLowerCase();
      return d === n || d.split(/\s+/)[0] === n;
    });
    if (hit.length === 1) out.push(hit[0]!.memberId);
  }
  return out;
}

export interface RecordInput {
  readonly groupId: GroupId;
  readonly tripId: TripId;
  readonly memberId: MemberId;
  readonly messageId: MessageId;
  readonly at: IsoDateTime;
  readonly members: readonly Member[];
  readonly facts: readonly JournalFact[];
  /** Trav's own recent group lines: a place named there that they then do is a suggestion taken. */
  readonly travLines?: readonly string[];
  /** The trip's city and country: never a journal place (nor transit hubs or anything medical). */
  readonly destination?: journal.Destination;
}

/**
 * Writes facts from one group line: a visit or plan merges into the row of
 * the same place on the same day (a plan moves to its new day), "off" marks
 * that place's open plan. Returns the rows written.
 */
export function recordFacts(
  store: Pick<GroupStore, 'journal'>,
  input: RecordInput,
): JournalEntry[] {
  const written: JournalEntry[] = [];
  const rows = (): readonly JournalEntry[] =>
    store.journal.listByTrip(input.tripId).filter((r) => r.status !== 'forgotten');
  for (const f of input.facts) {
    if (journal.excludedPlace(f.place, input.destination)) continue;
    if (f.status === 'off') {
      for (const r of rows()) {
        if (r.status !== 'planned' || !journal.samePlace(r.place, f.place)) continue;
        // A plan for a day already gone is history, not something to call off.
        if (r.localDate < f.localDate) continue;
        const next: JournalEntry = {
          ...r,
          status: 'off',
          saidBy: union(r.saidBy, [input.memberId]),
          sourceMessageIds: union(r.sourceMessageIds, [input.messageId]),
          updatedAt: input.at,
        };
        store.journal.upsert(next);
        written.push(next);
      }
      continue;
    }
    const suggested = (input.travLines ?? []).some((l) => {
      const key = journal.placeKey(f.place);
      return key.length >= 3 && journal.placeKey(l).includes(key);
    });
    const sources: JournalSource[] = suggested ? ['chat', 'suggestion'] : ['chat'];
    const who = union([input.memberId], membersNamed(f.withNames ?? [], input.members));
    const notes = f.note !== undefined ? [{ memberId: input.memberId, text: f.note }] : [];
    const all = rows();
    const same =
      all.find((r) => r.localDate === f.localDate && journal.samePlace(r.place, f.place)) ??
      // A plan moved to another day, or done on another day than planned.
      all.find((r) => r.status === 'planned' && journal.samePlace(r.place, f.place));
    if (same !== undefined) {
      const notesMerged = [...same.notes];
      for (const n of notes)
        if (!notesMerged.some((x) => x.memberId === n.memberId && x.text === n.text))
          notesMerged.push(n);
      const next: JournalEntry = {
        ...same,
        // A visit dates the row; a plan moves an open plan, never a visit.
        localDate: f.status === 'done' || same.status !== 'done' ? f.localDate : same.localDate,
        status: same.status === 'done' || f.status === 'done' ? 'done' : 'planned',
        kind: same.kind === 'other' ? f.kind : same.kind,
        timeOfDay: f.timeOfDay ?? same.timeOfDay,
        memberIds: union(same.memberIds, who),
        sources: union(same.sources, sources),
        notes: notesMerged.slice(-journal.MAX_NOTES),
        saidBy: union(same.saidBy, [input.memberId]),
        sourceMessageIds: union(same.sourceMessageIds, [input.messageId]).slice(-8),
        updatedAt: input.at,
      };
      store.journal.upsert(next);
      written.push(next);
      continue;
    }
    const row: JournalEntry = {
      entryId: entryId(input.tripId, f.localDate, f.place),
      groupId: input.groupId,
      tripId: input.tripId,
      place: f.place,
      kind: f.kind,
      localDate: f.localDate,
      timeOfDay: f.timeOfDay,
      memberIds: who,
      sources,
      status: f.status,
      notes,
      expenseIds: [],
      saidBy: [input.memberId],
      sourceMessageIds: [input.messageId],
      createdAt: input.at,
      updatedAt: input.at,
    };
    store.journal.upsert(row);
    written.push(row);
  }
  return written;
}

/**
 * "@trav forget <place>": every item of the trip naming it goes. Stored rows
 * are deleted; an item that came from an expense leaves a tombstone that
 * hides that expense from the journal (the expense stays on the tab).
 * Returns the place names forgotten and whether any was on the tab.
 */
export function forgetPlace(
  store: ReadStore,
  tripId: TripId,
  query: string,
  now: IsoDateTime,
): { readonly places: readonly string[]; readonly onTab: boolean } {
  const trip = store.trips.get(tripId);
  if (trip === undefined) return { places: [], onTab: false };
  const items = journalView(store, tripId).filter((i) => journal.samePlace(i.place, query));
  // "off" plans too: forgetting means no trace of the name.
  const places: string[] = [];
  let onTab = false;
  for (const i of items) {
    for (const id of i.entryIds) store.journal.delete(id);
    if (i.expenseIds.length > 0) {
      onTab = true;
      const ids = [...i.expenseIds].sort();
      store.journal.upsert({
        entryId: `jrn_forget_${createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 20)}`,
        groupId: trip.groupId,
        tripId,
        place: '',
        kind: 'other',
        localDate: i.localDate,
        timeOfDay: null,
        memberIds: [],
        sources: [],
        status: 'forgotten',
        notes: [],
        expenseIds: ids,
        saidBy: [],
        sourceMessageIds: [],
        createdAt: now,
        updatedAt: now,
      });
    }
    if (!places.some((p) => journal.samePlace(p, i.place))) places.push(i.place);
  }
  // Stored "off" rows are not in the view; drop those naming it as well.
  for (const r of store.journal.listByTrip(tripId)) {
    if (r.status === 'off' && journal.samePlace(r.place, query)) store.journal.delete(r.entryId);
  }
  return { places, onTab };
}

/**
 * "delete my data": the member's words leave the journal. A row only they
 * wrote is deleted; on a shared row their notes, their name in "who was
 * there" and their authorship go. Expense-derived items stay with the ledger.
 * Their lines still waiting for the live read (`JOURNAL_PENDING_NAMESPACE`)
 * are deleted unread.
 */
export function forgetMemberJournal(
  store: Pick<GroupStore, 'journal' | 'runtime'>,
  groupId: GroupId,
  memberId: MemberId,
): number {
  let changed = 0;
  for (const e of store.runtime.list(JOURNAL_PENDING_NAMESPACE, { groupId })) {
    const v = e.value as { readonly memberId?: unknown } | null;
    if (v !== null && typeof v === 'object' && v.memberId === memberId) {
      store.runtime.delete(JOURNAL_PENDING_NAMESPACE, groupId, e.key);
      changed += 1;
    }
  }
  for (const r of store.journal.listByGroup(groupId)) {
    if (r.status === 'forgotten') continue;
    const mine =
      r.saidBy.includes(memberId) ||
      r.memberIds.includes(memberId) ||
      r.notes.some((n) => n.memberId === memberId);
    if (!mine) continue;
    changed += 1;
    const saidBy = r.saidBy.filter((m) => m !== memberId);
    if (saidBy.length === 0) {
      store.journal.delete(r.entryId);
      continue;
    }
    store.journal.upsert({
      ...r,
      saidBy,
      memberIds: r.memberIds.filter((m) => m !== memberId),
      notes: r.notes.filter((n) => n.memberId !== memberId),
    });
  }
  return changed;
}
