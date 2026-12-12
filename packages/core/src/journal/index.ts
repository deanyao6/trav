/**
 * Trip journal, pure part (T-234, D-064). `buildJournal` merges the stored
 * rows (what members said in the group thread, plus "forget" tombstones) with
 * the trip's logged expenses into one list of `JournalItem`s, one per place
 * per trip-local day. Everything else here reads that list.
 *
 * Days are trip-local: an instant before 05:00 belongs to the evening before
 * (a dinner that ends at 1am is still "last night"). Place names match loosely
 * (`samePlace`): accents, case, "the" and punctuation are ignored, and one
 * name containing the other's distinctive words is the same place ("Ramiro"
 * and "Cervejaria Ramiro"; never "museum" and "tile museum").
 */
import type { IsoDate, IsoDateTime, MemberId, TimeZone } from '../primitives.js';
import { addDays, daysBetween, localDate, localHour } from '../clock.js';
import type { Expense } from '../domain/expense.js';
import type { Member } from '../domain/group.js';
import type {
  JournalEntry,
  JournalKind,
  JournalNote,
  JournalSource,
  JournalStatus,
  TimeOfDay,
} from '../domain/journal.js';

/** Hours before this belong to the previous evening. */
export const NIGHT_ENDS_BEFORE_HOUR = 5;

/** The trip-local day an instant belongs to (01:30 Wednesday ⇒ Tuesday). */
export function journalDayOf(iso: IsoDateTime, tz: TimeZone): IsoDate {
  const date = localDate(iso, tz);
  return localHour(iso, tz) < NIGHT_ENDS_BEFORE_HOUR ? addDays(date, -1) : date;
}

export function timeOfDayOf(iso: IsoDateTime, tz: TimeZone): TimeOfDay {
  const h = localHour(iso, tz);
  if (h < NIGHT_ENDS_BEFORE_HOUR) return 'late';
  if (h < 11) return 'morning';
  if (h < 15) return 'midday';
  if (h < 18) return 'afternoon';
  return 'evening';
}

const TOD_ORDER: Readonly<Record<TimeOfDay, number>> = {
  morning: 0,
  midday: 1,
  afternoon: 2,
  evening: 3,
  late: 4,
};

// ---------- place names ----------

/** Words that never identify a place on their own. */
const GENERIC = new Set([
  'the',
  'a',
  'an',
  'at',
  'in',
  'of',
  'de',
  'da',
  'do',
  'dos',
  'das',
  'del',
  'la',
  'el',
  'o',
  'and',
  'to',
  'for',
  'our',
  'my',
  'restaurant',
  'restaurante',
  'cafe',
  'bar',
  'pub',
  'market',
  'museum',
  'museu',
  'place',
  'spot',
  'dinner',
  'lunch',
  'breakfast',
  'brunch',
  'food',
  'drinks',
  'drink',
  'coffee',
  'coffees',
  'snacks',
  'groceries',
  'supermarket',
  'taxi',
  'uber',
  'lyft',
  'bolt',
  'cab',
  'ride',
  'rides',
  'tickets',
  'ticket',
  'tip',
  'parking',
  'gas',
  'fuel',
  'hotel',
  'airbnb',
  'shop',
  'store',
  'meal',
  'tapas',
  'wine',
  'beer',
  'beers',
  'cocktails',
  'water',
  'stuff',
  'things',
  'thing',
  'trip',
  'day',
  'night',
]);

/** Lowercase, accents and punctuation stripped, "the" dropped, spaces collapsed. */
export function placeKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[''`]s\b/g, 's')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/\s+/g, ' ');
}

function tokens(key: string): string[] {
  return key.split(' ').filter((t) => t.length > 0);
}

/** True when the name has at least one word that identifies a place. */
export function isDistinctive(name: string): boolean {
  return tokens(placeKey(name)).some((t) => !GENERIC.has(t) && !/^\d+$/.test(t));
}

/** Same place: equal keys, or one's distinctive words all appear in the other. */
export function samePlace(a: string, b: string): boolean {
  const ka = placeKey(a);
  const kb = placeKey(b);
  if (ka.length === 0 || kb.length === 0) return false;
  if (ka === kb) return true;
  const ta = tokens(ka);
  const tb = new Set(tokens(kb));
  const da = ta.filter((t) => !GENERIC.has(t));
  const db = [...tb].filter((t) => !GENERIC.has(t));
  if (da.length === 0 || db.length === 0) return false;
  const sa = new Set(ta);
  const inB = da.every((t) => tb.has(t));
  const inA = db.every((t) => sa.has(t));
  return inB || inA;
}

// ---------- expenses ----------

const MEAL_PREFIX =
  /^\s*(breakfast|brunch|lunch|dinner|supper|coffees?|drinks?|cocktails|beers?|wine|snacks?|tickets?|entry|admission)\s+(?:at|@|in|from)\s+(.+)$/i;

const MEAL_TOD: Readonly<Record<string, TimeOfDay>> = {
  breakfast: 'morning',
  brunch: 'morning',
  lunch: 'midday',
  dinner: 'evening',
  supper: 'evening',
  drinks: 'evening',
  drink: 'evening',
  cocktails: 'evening',
};

const CAFE_WORDS =
  /\b(?:cafe|café|coffee|pastel(?:aria|eria)?|pastéis|pasteis|bakery|padaria|confeitaria|gelato|ice cream)\b/i;
const SIGHT_WORDS =
  /\b(?:museu|museum|castle|castelo|tower|torre|palace|palácio|palacio|monastery|mosteiro|cathedral|sé|church|igreja|miradouro|viewpoint|garden|jardim|gallery|monument|basilica|aquarium|oceanário|oceanario)\b/i;
const BAR_WORDS = /\b(?:bar|pub|club|cocktails?|wine bar|tavern|brewery|rooftop)\b/i;
const STAY_WORDS = /\b(?:hotel|airbnb|hostel|guesthouse|apartment)\b/i;
const TRANSIT_WORDS = /\b(?:train|tram|ferry|metro|bus|funicular|elevador|cp)\b/i;
const RIDE_WORDS = /\b(?:uber|lyft|bolt|taxi|cab|free ?now|cabify)\b/i;

/** A kind for a place name with no other hint. */
export function kindFromName(name: string, fallback: JournalKind = 'other'): JournalKind {
  if (CAFE_WORDS.test(name)) return 'cafe';
  if (SIGHT_WORDS.test(name)) return 'sight';
  if (STAY_WORDS.test(name)) return 'stay';
  if (BAR_WORDS.test(name)) return 'bar';
  if (TRANSIT_WORDS.test(name)) return 'transit';
  return fallback;
}

export interface ExpensePlace {
  /** Undefined when the expense names no place ("dinner", "uber"). */
  readonly place: string | undefined;
  readonly kind: JournalKind;
  readonly timeOfDay: TimeOfDay;
  readonly localDate: IsoDate;
  /** The meal or occasion word, when the description had one ("dinner"). */
  readonly occasion?: string;
}

/**
 * Where an expense happened, from its merchant name or description. Undefined
 * for what is not a visit at all: flights, groceries, rides, a bare fee.
 */
const BARE_PLACE_CATEGORIES: ReadonlySet<string> = new Set([
  'food',
  'drinks',
  'activities',
  'tickets',
]);
const TICKET_SUFFIX = /\s+(?:tickets?|entry|entries|passes|pass|admission)$/i;

export function expensePlace(e: Expense, tz: TimeZone): ExpensePlace | undefined {
  if (e.status !== 'logged') return undefined;
  if (e.category === 'flights' || e.category === 'groceries') return undefined;
  const raw = (e.merchantDisplay ?? e.description).replace(/\s+/g, ' ').trim();
  if (raw.length === 0) return undefined;
  if (e.category === 'transport' && RIDE_WORDS.test(raw)) return undefined;
  const m = MEAL_PREFIX.exec(e.merchantDisplay === undefined ? raw : e.description);
  const occasion = m?.[1]?.toLowerCase();
  // A bare description ("cava", "eSIMs", "late-night kebabs", "welcome
  // dinner") is not a place. Without a merchant or "<meal> at <place>", only
  // a going-out category with a proper noun names one ("Razzmatazz tickets"
  // is Razzmatazz).
  const bare = e.merchantDisplay === undefined && m === null;
  const named = bare
    ? BARE_PLACE_CATEGORIES.has(e.category) && /(?:^|\s)\p{Lu}/u.test(raw)
      ? raw.replace(TICKET_SUFFIX, '')
      : ''
    : (e.merchantDisplay ?? m![2]!);
  const place = cleanPlace(named);
  let tod = timeOfDayOf(e.occurredAt, tz);
  const mealTod = occasion !== undefined ? MEAL_TOD[occasion] : undefined;
  if (mealTod !== undefined && tod !== 'late') tod = mealTod;
  const byCategory: JournalKind =
    e.category === 'food'
      ? 'meal'
      : e.category === 'drinks'
        ? 'bar'
        : e.category === 'lodging'
          ? 'stay'
          : e.category === 'transport'
            ? 'transit'
            : e.category === 'activities' || e.category === 'tickets'
              ? 'activity'
              : 'other';
  let kind = kindFromName(place ?? raw, byCategory);
  if (byCategory === 'meal' && kind === 'bar') kind = 'meal';
  if (occasion !== undefined && /coffee/.test(occasion)) kind = 'cafe';
  return {
    place: place !== undefined && isDistinctive(place) ? place : undefined,
    kind,
    timeOfDay: tod,
    localDate: journalDayOf(e.occurredAt, tz),
    ...(occasion !== undefined ? { occasion } : {}),
  };
}

/** Trims a place name: no trailing punctuation, at most 48 characters. */
export function cleanPlace(name: string): string | undefined {
  const flat = name
    .replace(/[\p{Cc}\p{Cf}<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’(]+|[\s"'“”‘’).,!?;:]+$/g, '')
    .trim();
  if (flat.length === 0) return undefined;
  return flat.length > 48 ? flat.slice(0, 48).trim() : flat;
}

/** Who shared an expense: its split's participants (members still on the group for `exclude`). */
export function expenseMembers(e: Expense, members: readonly Member[]): MemberId[] {
  const s = e.split;
  switch (s.method) {
    case 'equal':
    case 'itemized':
      return [...s.participants];
    case 'exclude':
      return members
        .filter((m) => m.role !== 'guest' && m.active && !s.excluded.includes(m.memberId))
        .map((m) => m.memberId);
    case 'weighted':
      return s.weights.map((w) => w.memberId);
    case 'exact':
      return s.amounts.map((a) => a.memberId);
  }
}

// ---------- the merged view ----------

export interface JournalItem {
  readonly place: string;
  readonly kind: JournalKind;
  readonly localDate: IsoDate;
  readonly timeOfDay: TimeOfDay | null;
  readonly status: JournalStatus;
  readonly memberIds: readonly MemberId[];
  readonly sources: readonly JournalSource[];
  readonly notes: readonly JournalNote[];
  readonly expenseIds: readonly string[];
  /** Stored rows merged into this item (empty when it comes from expenses only). */
  readonly entryIds: readonly string[];
}

export interface BuildJournalInput {
  readonly entries: readonly JournalEntry[];
  readonly expenses: readonly Expense[];
  readonly members: readonly Member[];
  readonly timeZone: TimeZone;
  /** Kept for callers; a plan's status never depends on the clock (a past plan stays "planned"). */
  readonly now?: IsoDateTime;
  /** The trip's destination: an expense named after it is not a place they went. */
  readonly destination?: Destination;
}

// ---------- what is never a journal place ----------

export interface Destination {
  readonly city?: string;
  /** ISO 3166 alpha-2 ("PT"); its English name is excluded too. */
  readonly countryCode?: string;
}

/** Airports, stations and the like: getting somewhere is not going somewhere. */
const TRANSIT_HUB =
  /\b(?:airport|aeroporto|aeropuerto|aéroport|terminal|station|estação|estacion|estación|gare|metro|subway|underground|bus stop|train|ferry|check-?in|baggage|car rental|rent a car|gate\s*[a-z]?\d+[a-z]?|departure gate|boarding gate|departures|arrivals|pick-?\s?up(?: point| spot| zone)?|drop-?\s?off|taxi rank|uber|lyft|bolt|cab)\b/i;
/** Where they sleep is not somewhere they went (round 3). */
const LODGING =
  /\b(?:hotel|hostel|airbnb|apartment|guesthouse|guest house|b&b|bnb|our (?:place|flat|villa|room)|the (?:flat|villa|room)|accommodation|lodging)\b/i;
/** Supermarkets and corner shops: errands, not places (round 3). */
const GROCERY =
  /\b(?:supermarket|supermercado|minimercado|mini mercado|mini-mercado|grocery|groceries|pingo doce|continente|lidl|aldi|carrefour|mercadona|intermarch[eé]|auchan|spar|tesco|sainsbury'?s|minipreço|minipreco|el corte ingl[eé]s supermercado|7-?eleven|convenience store)\b/i;

/**
 * Local and other common spellings of trip cities ("Lisboa" is Lisbon).
 * Keys and values are `placeKey`s (accents folded).
 */
const CITY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  lisbon: ['lisboa', 'lisbonne', 'lissabon'],
  porto: ['oporto'],
  barcelona: ['barna', 'bcn', 'barcelone'],
  madrid: ['madri'],
  seville: ['sevilla', 'seville'],
  rome: ['roma'],
  florence: ['firenze'],
  venice: ['venezia'],
  milan: ['milano'],
  naples: ['napoli'],
  munich: ['munchen', 'muenchen'],
  cologne: ['koln', 'koeln'],
  vienna: ['wien'],
  prague: ['praha'],
  copenhagen: ['kobenhavn'],
  athens: ['athina'],
  brussels: ['bruxelles', 'brussel'],
  geneva: ['geneve', 'genf'],
  'mexico city': ['cdmx', 'ciudad de mexico'],
  'new york': ['nyc', 'new york city'],
};

/** The country's name in English and the main languages its places are written in. */
const COUNTRY_LANGS = ['en', 'pt', 'es', 'fr', 'it', 'de', 'nl'];
/** Medical places are never recorded (SAFETY §2: health is a sensitive trait). */
const MEDICAL =
  /\b(?:hospital|hospitais|clinic|clínica|clinica|pharmacy|farmácia|farmacia|chemist|doctor|doctors|dentist|urgent care|emergency|a&e|medical|health cent(?:re|er)|centro de saúde|vet)\b/i;

function countryNames(code: string): string[] {
  const out: string[] = [];
  for (const lang of COUNTRY_LANGS) {
    try {
      const n = new Intl.DisplayNames([lang], { type: 'region' }).of(code.toUpperCase());
      if (n !== undefined && n !== code.toUpperCase()) out.push(n);
    } catch {
      // an unknown code or locale: that name is simply not excluded
    }
  }
  return out;
}

function cityNames(city: string): string[] {
  const key = placeKey(city);
  const out = [key];
  for (const [main, aliases] of Object.entries(CITY_ALIASES)) {
    if (main === key || aliases.includes(key)) out.push(main, ...aliases);
  }
  return out;
}

/**
 * True when `place` must never be a journal entry: the trip's own city or
 * country under any common spelling ("we're in Lisbon!", "Lisboa" are not
 * visits), a transit hub, gate or ride pickup, the lodging, a supermarket,
 * or anything medical.
 */
export function excludedPlace(place: string, dest: Destination = {}): boolean {
  if (TRANSIT_HUB.test(place) || MEDICAL.test(place)) return true;
  if (LODGING.test(place) || GROCERY.test(place)) return true;
  const key = placeKey(place);
  if (key.length === 0) return true;
  const names = [
    ...(dest.city !== undefined && dest.city.trim().length > 0 ? cityNames(dest.city) : []),
    ...(dest.countryCode !== undefined ? countryNames(dest.countryCode).map(placeKey) : []),
  ];
  return names.some((n) => n === key);
}

/**
 * Round 3: an expense confirms a plan only when it names the plan's whole
 * place: every distinctive word of the plan is in the expense's place
 * ("Cervejaria Ramiro" confirms "Ramiro"), never one shared word ("Out Market
 * Bar" does not confirm "Time Out Market").
 */
export function confirmsPlan(planPlace: string, expensePlace: string): boolean {
  const kp = placeKey(planPlace);
  const ke = placeKey(expensePlace);
  if (kp.length === 0 || ke.length === 0) return false;
  if (kp === ke) return true;
  const want = tokens(kp).filter((t) => !GENERIC.has(t));
  const have = new Set(tokens(ke));
  return want.length > 0 && want.every((t) => have.has(t));
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function union<T>(a: readonly T[], b: readonly T[]): T[] {
  return [...new Set([...a, ...b])];
}

function mergeNotes(a: readonly JournalNote[], b: readonly JournalNote[]): JournalNote[] {
  const out = [...a];
  for (const n of b) {
    if (!out.some((x) => x.memberId === n.memberId && x.text === n.text)) out.push(n);
  }
  return out.slice(-MAX_NOTES);
}

export const MAX_NOTES = 4;

/**
 * One item per place per day: stored rows (minus tombstones), then each logged
 * expense merged into the item it matches (linked id, else same day and same
 * place, else a placeless meal into that day's meal at the same time of day),
 * else its own item. Placeless expenses that match nothing are left out.
 */
export function buildJournal(input: BuildJournalInput): JournalItem[] {
  const tz = input.timeZone;
  const hidden = new Set<string>();
  const items: Mutable<JournalItem>[] = [];
  for (const e of input.entries) {
    if (e.status === 'forgotten') {
      for (const id of e.expenseIds) hidden.add(id);
      continue;
    }
    const same = items.find((i) => i.localDate === e.localDate && samePlace(i.place, e.place));
    if (same !== undefined) {
      absorbEntry(same, e);
      continue;
    }
    items.push({
      place: e.place,
      kind: e.kind,
      localDate: e.localDate,
      timeOfDay: e.timeOfDay,
      status: e.status,
      memberIds: [...e.memberIds],
      sources: [...e.sources],
      notes: [...e.notes],
      expenseIds: [...e.expenseIds],
      entryIds: [e.entryId],
    });
  }
  const sorted = [...input.expenses].sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  );
  for (const e of sorted) {
    if (hidden.has(e.expenseId)) continue;
    const at = expensePlace(e, tz);
    if (at === undefined) continue;
    // The destination itself, an airport, a pharmacy: not a place they went.
    if (at.place !== undefined && excludedPlace(at.place, input.destination)) continue;
    const source: JournalSource =
      e.source === 'receipt_photo' || e.source === 'email_receipt' ? 'receipt' : 'expense';
    const who = expenseMembers(e, input.members);
    const live = items.filter((i) => i.status !== 'off');
    // A placeless "dinner" only joins a meal they said they had: next to a
    // mere plan it proves nothing about where they went.
    const said = live.filter((i) => i.status === 'done');
    const target =
      live.find((i) => i.expenseIds.includes(e.expenseId)) ??
      (at.place !== undefined
        ? live.find(
            (i) =>
              i.localDate === at.localDate &&
              (i.status === 'planned'
                ? confirmsPlan(i.place, at.place!)
                : samePlace(i.place, at.place!)),
          )
        : (said.find(
            (i) =>
              i.localDate === at.localDate &&
              (i.kind === at.kind || (at.kind === 'meal' && i.kind === 'cafe')) &&
              i.timeOfDay === at.timeOfDay,
          ) ??
          // A placeless "dinner" with exactly one meal said that evening.
          singleOrUndefined(
            said.filter(
              (i) =>
                i.localDate === at.localDate &&
                i.kind === at.kind &&
                (i.timeOfDay === null || i.timeOfDay === at.timeOfDay),
            ),
          )));
    if (target !== undefined) {
      target.expenseIds = union(target.expenseIds, [e.expenseId]);
      target.sources = union(target.sources, [source]);
      target.memberIds = union(target.memberIds, who);
      if (target.status === 'planned') target.status = 'done';
      if (target.kind === 'other') target.kind = at.kind;
      if (target.timeOfDay === null) target.timeOfDay = at.timeOfDay;
      continue;
    }
    if (at.place === undefined) continue;
    items.push({
      place: at.place,
      kind: at.kind,
      localDate: at.localDate,
      timeOfDay: at.timeOfDay,
      status: 'done',
      memberIds: who,
      sources: [source],
      notes: [],
      expenseIds: [e.expenseId],
      entryIds: [],
    });
  }
  // A plan never turns into a visit by itself (a wrong memory is worse than a
  // missing one): only a matching expense or a later "we went" does that. A
  // plan whose day has passed stays "planned"; readers call it not confirmed
  // (`isUnconfirmedPlan`) and never count it as visited.
  return items.sort(
    (a, b) =>
      a.localDate.localeCompare(b.localDate) ||
      (a.timeOfDay === null ? 2.5 : TOD_ORDER[a.timeOfDay]) -
        (b.timeOfDay === null ? 2.5 : TOD_ORDER[b.timeOfDay]),
  );
}

function singleOrUndefined<T>(xs: readonly T[]): T | undefined {
  return xs.length === 1 ? xs[0] : undefined;
}

function absorbEntry(target: Mutable<JournalItem>, e: JournalEntry): void {
  target.memberIds = union(target.memberIds, e.memberIds);
  target.sources = union(target.sources, e.sources);
  target.notes = mergeNotes(target.notes, e.notes);
  target.expenseIds = union(target.expenseIds, e.expenseIds);
  target.entryIds = union(target.entryIds, [e.entryId]);
  if (target.status !== 'done' && e.status === 'done') target.status = 'done';
  if (target.kind === 'other') target.kind = e.kind;
  if (target.timeOfDay === null) target.timeOfDay = e.timeOfDay;
}

// ---------- reading the view ----------

export interface VisitedPlace {
  readonly place: string;
  readonly kind: JournalKind;
  /** Every trip day it was visited on, oldest first. */
  readonly dates: readonly IsoDate[];
  readonly notes: readonly JournalNote[];
}

/** Places the group has been to (done items), one per place, in first-visit order. */
export function visited(items: readonly JournalItem[]): VisitedPlace[] {
  const out: Mutable<VisitedPlace>[] = [];
  for (const i of items) {
    if (i.status !== 'done') continue;
    const same = out.find((v) => samePlace(v.place, i.place));
    if (same !== undefined) {
      same.dates = union(same.dates, [i.localDate]);
      same.notes = mergeNotes(same.notes, i.notes);
      continue;
    }
    out.push({ place: i.place, kind: i.kind, dates: [i.localDate], notes: [...i.notes] });
  }
  return out;
}

/** Items of one trip day (planned and done; never "off"). */
export function forDay(items: readonly JournalItem[], date: IsoDate): JournalItem[] {
  return items.filter((i) => i.localDate === date && i.status !== 'off');
}

/** Items naming `query` (any day, any status but "off"). */
export function findPlace(items: readonly JournalItem[], query: string): JournalItem[] {
  return items.filter((i) => i.status !== 'off' && samePlace(i.place, query));
}

// ---------- days ----------

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_RE =
  /\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?\b/i;

/** 0 = Sunday. */
export function weekdayOf(date: IsoDate): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function weekdayName(date: IsoDate): string {
  return WEEKDAYS[weekdayOf(date)]!;
}

function weekdayIndex(word: string): number | undefined {
  const w = word.toLowerCase().slice(0, 3);
  const i = WEEKDAYS.findIndex((d) => d.startsWith(w));
  return i < 0 ? undefined : i;
}

export interface ResolvedDay {
  readonly date: IsoDate;
  /** How to say it back: "last night", "yesterday", "today", "tuesday", "day 2". */
  readonly label: string;
  readonly evening: boolean;
}

/**
 * A day named in a message, relative to `now` in the trip's zone. `direction`
 * picks the past (a question about what happened, a visit) or the future (a
 * plan) for a bare weekday. Undefined when the text names no day.
 */
export function resolveDay(
  text: string,
  opts: {
    readonly now: IsoDateTime;
    readonly timeZone: TimeZone;
    readonly tripStart?: IsoDate;
    readonly direction: 'past' | 'future';
  },
): ResolvedDay | undefined {
  const t = text.toLowerCase();
  const today = journalDayOf(opts.now, opts.timeZone);
  if (/\b(?:the )?day before yesterday\b/.test(t))
    return { date: addDays(today, -2), label: 'the day before yesterday', evening: false };
  if (/\blast night\b/.test(t))
    return { date: addDays(today, -1), label: 'last night', evening: true };
  if (/\byesterday\b/.test(t))
    return { date: addDays(today, -1), label: 'yesterday', evening: false };
  if (/\btomorrow night\b/.test(t))
    return { date: addDays(today, 1), label: 'tomorrow night', evening: true };
  if (/\btomorrow\b/.test(t)) return { date: addDays(today, 1), label: 'tomorrow', evening: false };
  if (/\btonight\b/.test(t)) return { date: today, label: 'tonight', evening: true };
  if (/\b(?:today|this (?:morning|afternoon|evening))\b/.test(t))
    return { date: today, label: 'today', evening: /\bthis evening\b/.test(t) };
  const dayN = /\bday (\d{1,2})\b/.exec(t);
  if (dayN !== null && opts.tripStart !== undefined) {
    const n = Number(dayN[1]);
    if (n >= 1) return { date: addDays(opts.tripStart, n - 1), label: `day ${n}`, evening: false };
  }
  const wd = WEEKDAY_RE.exec(t);
  if (wd !== null) {
    const idx = weekdayIndex(wd[1]!);
    if (idx !== undefined) {
      const todayIdx = weekdayOf(today);
      const back = (todayIdx - idx + 7) % 7;
      const fwd = (idx - todayIdx + 7) % 7;
      const date = opts.direction === 'past' ? addDays(today, -back) : addDays(today, fwd);
      return { date, label: WEEKDAYS[idx]!, evening: /\bnight\b/.test(t) };
    }
  }
  return undefined;
}

// ---------- the prompt block ----------

export interface JournalBlockOptions {
  readonly now: IsoDateTime;
  readonly timeZone: TimeZone;
  /**
   * A member's name for the block. `undefined` ⇒ never named: left out of
   * "with" and their quotes dropped (T-170 r3: a self-attested minor).
   */
  readonly name: (id: MemberId) => string | undefined;
  /** Days before today shown in full (default 2: yesterday and the day before). */
  readonly detailDays?: number;
  /** Total characters across lines (default 1400). Oldest summary lines go first. */
  readonly maxChars?: number;
  /** Family mode: bar items are left out (SAFETY §2.7). */
  readonly familyMode?: boolean;
}

function dayWord(date: IsoDate, today: IsoDate): string {
  const d = daysBetween(today, date);
  if (d === 0) return 'today';
  if (d === -1) return 'yesterday';
  if (d === 1) return 'tomorrow';
  return `${weekdayName(date).slice(0, 3)} ${date}`;
}

/** A plan whose day has passed with no expense or "we went": it may not have happened. */
export function isUnconfirmedPlan(i: JournalItem, today: IsoDate): boolean {
  return i.status === 'planned' && i.localDate < today;
}

const UNCONFIRMED = 'planned, not confirmed';

function itemLine(
  i: JournalItem,
  name: (id: MemberId) => string | undefined,
  today: IsoDate,
): string {
  const parts = [`${i.timeOfDay ?? 'sometime'} ${i.place} (${i.kind})`];
  if (i.status === 'planned') parts.push(isUnconfirmedPlan(i, today) ? UNCONFIRMED : 'planned');
  // A member `name` won't name (undefined) is left out of "with", and their quotes too.
  const withNames = i.memberIds.flatMap((id) => name(id) ?? []);
  if (withNames.length > 0) parts.push(`with ${withNames.join(', ')}`);
  for (const n of i.notes) {
    const who = name(n.memberId);
    if (who !== undefined) parts.push(`${who} said "${n.text}"`);
  }
  return parts.join(', ');
}

/**
 * Compact lines for the model: recent days item by item, older days as one
 * line of place names, capped. Member words are quoted as data.
 */
export function renderJournalBlock(
  items: readonly JournalItem[],
  opts: JournalBlockOptions,
): string[] {
  const today = journalDayOf(opts.now, opts.timeZone);
  const detail = opts.detailDays ?? 2;
  const shown = items.filter(
    (i) => i.status !== 'off' && !(opts.familyMode === true && i.kind === 'bar'),
  );
  const dates = [...new Set(shown.map((i) => i.localDate))].sort();
  const lines: string[] = [];
  for (const date of dates) {
    const of = shown.filter((i) => i.localDate === date);
    const age = daysBetween(date, today);
    if (age <= detail) {
      lines.push(
        `${dayWord(date, today)}: ${of.map((i) => itemLine(i, opts.name, today)).join(' · ')}`,
      );
    } else {
      const names = of.map((i) =>
        isUnconfirmedPlan(i, today) ? `${i.place} (${UNCONFIRMED})` : i.place,
      );
      lines.push(`${dayWord(date, today)}: ${names.join(', ')}`);
    }
  }
  const max = opts.maxChars ?? 1400;
  let total = lines.reduce((n, l) => n + l.length, 0);
  while (total > max && lines.length > 1) total -= lines.shift()!.length;
  if (total > max && lines.length === 1) lines[0] = `${lines[0]!.slice(0, max - 1)}…`;
  return lines;
}

/**
 * Every place visited on the whole trip, names only (" · " between), within
 * `maxChars` (oldest kept first; "+N more" when cut). It rides next to the
 * day lines so a day-1 place is not suggested again after the detailed days
 * are trimmed. Unconfirmed plans are not in it. Family mode drops bars.
 */
export function visitedNamesLine(
  items: readonly JournalItem[],
  opts: { readonly maxChars?: number; readonly familyMode?: boolean } = {},
): string {
  const max = opts.maxChars ?? 600;
  const names = visited(items.filter((i) => !(opts.familyMode === true && i.kind === 'bar'))).map(
    (v) => v.place,
  );
  const kept: string[] = [];
  let len = 0;
  for (const n of names) {
    const add = (kept.length > 0 ? 3 : 0) + n.length;
    if (len + add > max - 12) break;
    kept.push(n);
    len += add;
  }
  const rest = names.length - kept.length;
  return rest > 0 ? `${kept.join(' · ')} · +${String(rest)} more` : kept.join(' · ');
}
