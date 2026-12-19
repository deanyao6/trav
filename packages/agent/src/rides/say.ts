/**
 * T-253: the fare arithmetic and Trav's ride lines. Every number in a line
 * is a table figure or computed from one here (integer minor units only);
 * nothing else can reach the chat. VOICE §4.16.
 */
import { formatMoney, money } from '@trav/core';
import type { IsoDate, Money } from '@trav/core';
import type { FareRoute, FareTable } from './fares.js';
import { MAX_RIDERS, namesPlace, type RideAsk } from './ask.js';

/** Who rides, as far as the fare is concerned. */
export interface RiderCount {
  /** Riders who pay: adults, and children `freeUnderAge` and up. */
  readonly paying: number;
  /** Children under `freeUnderAge` (ride free). */
  readonly free: number;
  /** A paying rider is a child (2 to 17): the "kids 2 and up" note. */
  readonly kids: boolean;
  /** The count came from the line ("for 5"), not the roster. */
  readonly stated: boolean;
}

/** Whole years from `birthDate` to `on` (both YYYY-MM-DD). */
export function ageOn(birthDate: IsoDate, on: IsoDate): number {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [y, m, d] = on.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/**
 * The riders from the people going: under `freeUnderAge` ride free, that
 * age and up pay the full fare, unknown ages pay (research: "Children under
 * 2 ride free; age 2 and up pay the full adult fare").
 */
export function countRiders(
  riders: readonly { readonly birthDate?: IsoDate }[],
  today: IsoDate,
  table: Pick<FareTable, 'freeUnderAge'>,
): RiderCount {
  let paying = 0;
  let free = 0;
  let kids = false;
  for (const r of riders) {
    const age = r.birthDate === undefined ? undefined : ageOn(r.birthDate, today);
    if (age !== undefined && age >= 0 && age < table.freeUnderAge) {
      free++;
      continue;
    }
    paying++;
    if (age !== undefined && age < 18) kids = true;
  }
  return { paying, free, kids, stated: false };
}

/** What each rider past the listed two pays: half the listed fare (rounded to the cent). */
export function extraRiderFare(route: FareRoute, table: FareTable): Money {
  const { num, den } = table.extraRiderFraction;
  return money(Math.round((route.listedMinor * num) / den), table.currency);
}

/**
 * The typical total for `paying` riders: the listed fare covers two, each
 * extra rider pays half of it. Undefined for one rider: the research gives
 * no one-rider figure.
 */
export function typicalFare(route: FareRoute, paying: number, table: FareTable): Money | undefined {
  if (!Number.isSafeInteger(paying) || paying < table.partyListed) return undefined;
  const extra = extraRiderFare(route, table).amountMinor;
  return money(route.listedMinor + (paying - table.partyListed) * extra, table.currency);
}

/** The leg a ride ask names, read against the table. */
export type Leg =
  | { readonly kind: 'route'; readonly route: FareRoute }
  /** No place named (a fare ask): Trav gives the commonest leg as an example. */
  | { readonly kind: 'example'; readonly route: FareRoute }
  /** A place the table knows, with no figure for this leg (the reverse leg, a remote beach). */
  | { readonly kind: 'no_figure'; readonly costsMore: boolean }
  /** No place named, and the ask is not a fare ask: no figure at all. */
  | { readonly kind: 'none' }
  /** A place the table does not know: not Trav's by rule (the normal turn). */
  | { readonly kind: 'unresolved' }
  /**
   * T-321: the destination is the stay ("the hotel", "our place"), from the
   * airport or no start, and no listed leg can be placed for it: one question.
   */
  | { readonly kind: 'stay_unknown' };

/** Where a lowercase place phrase sits in the table, if anywhere. */
function placeOf(
  phrase: string,
  table: FareTable,
): { route?: FareRoute; origin?: true; costsMore?: true } | undefined {
  const route = table.routes.find((r) => namesPlace(phrase, r.aliases));
  if (route !== undefined) return { route };
  if (namesPlace(phrase, table.origin.aliases)) return { origin: true };
  if (table.costsMore.some((p) => namesPlace(phrase, [p]))) return { costsMore: true };
  return undefined;
}

function foldWords(s: string): string {
  return ` ${s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim()} `;
}

/**
 * T-293: the listed leg where the group is staying, from the trip's own
 * lodging (names, venues, addresses): the one route whose name is in them.
 * None, or more than one (an address "between Grace Bay and Turtle Cove"):
 * undefined, so no row is guessed.
 */
export function stayRoute(stays: readonly string[], table: FareTable): FareRoute | undefined {
  const text = stays.map(foldWords).join(' | ');
  const hits = table.routes.filter((r) =>
    r.aliases.some((a) => {
      const bare = a.replace(/^(?:the|a|our)\s+/u, '');
      return text.includes(foldWords(bare));
    }),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * T-321: the trip's lodging is on a place the research says costs more
 * (Long Bay, Northwest Point), and names no listed leg at all.
 */
function stayCostsMore(stays: readonly string[], table: FareTable): boolean {
  const text = stays.map(foldWords).join(' | ');
  const anyRoute = table.routes.some((r) =>
    r.aliases.some((a) => text.includes(foldWords(a.replace(/^(?:the|a|our)\s+/u, '')))),
  );
  return !anyRoute && table.costsMore.some((p) => text.includes(foldWords(p)));
}

/**
 * T-293 r2: lodging words by kind of stay. "the hotel" is the group's own
 * stay only when the trip's lodging is that kind ("… Hotel", "… Resort");
 * on a villa trip it is some other hotel.
 */
const STAY_KINDS: readonly (readonly string[])[] = [
  ['villa', 'villas'],
  ['hotel', 'resort', 'inn', 'suites'],
  ['airbnb', 'vrbo', 'rental'],
  ['condo', 'apartment', 'apartments', 'apt', 'flat'],
  ['house', 'cottage', 'cabin', 'bungalow'],
  ['hostel'],
];

/** T-321: words for the stay that name no kind: "our place", "our stay" ("our" only). */
const GENERIC_STAY = ['place', 'stay', 'accommodation', 'digs'];

/** "where we're staying", "where we are staying". */
const WHERE_WE_STAY = /^where (?:we're|we are) staying$/u;

/**
 * T-321: a phrase that means where the group sleeps, whoever's it turns out
 * to be: "the/our/my" plus a lodging word ("the hotel", "our airbnb", "my
 * villa"), "our place", "our stay", "where we're staying". Never someone
 * else's ("grandma's house", "your place"), never "the place" or "my place"
 * (too loose), never a bare "home".
 */
export function isStayPhrase(phrase: string): boolean {
  const p = foldWords(phrase).trim();
  if (WHERE_WE_STAY.test(p)) return true;
  const m = /^(the|our|my) ([a-z]+)$/u.exec(p);
  if (m === null) return false;
  if (GENERIC_STAY.includes(m[2]!)) return m[1] === 'our';
  return STAY_KINDS.some((k) => k.includes(m[2]!));
}

/** The kinds of stay the lodging text names as whole words (none for "Grace Bay Club"). */
function kindsNamed(lodging: readonly string[]): (readonly string[])[] {
  return STAY_KINDS.filter((k) => lodging.some((l) => k.some((w) => l.includes(` ${w} `))));
}

/**
 * T-293 r2, T-321: a destination that is the group's OWN stay, narrowly:
 * - a stay phrase (`isStayPhrase`) with a lodging word of the kind the
 *   trip's lodging text names as a whole word ("the villa" when a lodging
 *   string says "villa"; "our hotel" when one says "hotel", "resort", "inn"
 *   or "suites");
 * - T-321 (QA Q19): any stay phrase when the lodging text names no kind at
 *   all ("the hotel" or "the airbnb" when the stay is "Grace Bay Club"), and
 *   "our place", "our stay", "where we're staying" whatever the kind;
 * - or the phrase is exactly one of the lodging's own strings (name, venue
 *   or address), a leading "the" aside ("the grace bay club").
 * Never anyone else's place ("grandma's house", "your place", "someone's
 * apartment"), never a lodging word the trip's stay is not ("the hostel" on
 * a villa trip), never a part of an address ("providenciales"), and nothing
 * at all when no lodging is known.
 */
export function isOwnStay(phrase: string, stays: readonly string[]): boolean {
  const p = foldWords(phrase).trim();
  const bareP = p.replace(/^the\s+/u, '');
  if (bareP.length === 0) return false;
  const lodging = stays.map(foldWords).filter((l) => l.trim().length > 0);
  if (lodging.length === 0) return false;
  if (lodging.some((l) => l.trim().replace(/^the\s+/u, '') === bareP)) return true;
  if (!isStayPhrase(p)) return false;
  const m = /^(?:the|our|my) ([a-z]+)$/u.exec(p);
  // "where we're staying", "our place": the stay, whatever its kind
  if (m === null || GENERIC_STAY.includes(m[1]!)) return true;
  const named = kindsNamed(lodging);
  if (named.length === 0) return true;
  return named.some((k) => k.includes(m[1]!));
}

/**
 * T-321: how Trav says the stay back ("your hotel", "your villa", "your
 * place"), from the member's own stay word (a fixed vocabulary, never free
 * text).
 */
export function yourStay(phrase: string): string {
  const m = /^(?:the|our|my) ([a-z]+)$/u.exec(foldWords(phrase).trim());
  const w = m?.[1];
  return w !== undefined && STAY_KINDS.some((k) => k.includes(w)) ? `your ${w}` : 'your place';
}

/**
 * T-321: one short question when the ask's stay can't be placed (no lodging
 * known, a lodging no listed area names, or a stay word the lodging is not):
 * never a guessed area or address.
 */
export function stayAreaQuestion(area: string, example: string): string {
  return `which part of ${area} are you staying in? ask me with it, like a taxi from the airport to ${example}`;
}

/**
 * The leg an ask names. r2 #1: a "to" or "from" the table does not know
 * ("the hospital", "miami", "bed", "pay") is `unresolved`: the ask is not
 * a ride ask Trav answers by rule. r2 #7: only a fare ask with no place gets
 * the example leg. T-293: a "to" that is the group's own stay (`isOwnStay`:
 * "the villa", the lodging's name) is the listed leg the trip's lodging is
 * on (`stayRoute`), when exactly one is.
 */
export function legOf(
  ask: Pick<RideAsk, 'to' | 'from' | 'kind'>,
  table: FareTable,
  /** T-293: the trip's lodging (names, venues, addresses); default none. */
  stays: readonly string[] = [],
): Leg {
  let to = ask.to === undefined ? undefined : placeOf(ask.to, table);
  if (to === undefined && ask.to !== undefined && stays.length > 0) {
    if (isOwnStay(ask.to, stays)) {
      const route = stayRoute(stays, table);
      if (route !== undefined) to = { route };
      // T-321: a stay on a remote beach the table names ("Long Bay Hills"): no figure, said so
      else if (stayCostsMore(stays, table)) to = { costsMore: true };
    }
  }
  const from = ask.from === undefined ? undefined : placeOf(ask.from, table);
  // T-321: "to the hotel" with no lodging known, or the group's own stay no listed leg
  // places, from the airport or no start: ask, never guess. A stay word the lodging is
  // not ("the hotel" on a villa trip) is someone else's: the turn it was.
  if (
    to === undefined &&
    ask.to !== undefined &&
    isStayPhrase(ask.to) &&
    (stays.length === 0 || isOwnStay(ask.to, stays)) &&
    (ask.from === undefined || from?.origin === true)
  )
    return { kind: 'stay_unknown' };
  if ((ask.to !== undefined && to === undefined) || (ask.from !== undefined && from === undefined))
    return { kind: 'unresolved' };
  const fromAirport = from === undefined || from.origin === true;
  if (to === undefined) {
    if (!fromAirport) return { kind: 'no_figure', costsMore: from.costsMore === true };
    return ask.kind === 'fare' ? { kind: 'example', route: table.routes[0]! } : { kind: 'none' };
  }
  if (to.route !== undefined && fromAirport) return { kind: 'route', route: to.route };
  return { kind: 'no_figure', costsMore: to.costsMore === true || from?.costsMore === true };
}

export const CONFIRM_TAIL = 'confirm the total with the driver before you get in';

function appsLine(table: FareTable): string {
  return `no Uber or Lyft on ${table.area}. it's taxis, no meters, priced per person`;
}

function actionLine(table: FareTable, withFigures: boolean): string {
  return withFigures
    ? "i can't book rides. no Uber or Lyft here, call a taxi"
    : `i can't book rides, nothing's booked or on its way. no Uber or Lyft on ${table.area}, call a taxi or ask your hotel`;
}

function aroundLine(table: FareTable): string {
  return `no Uber or Lyft on ${table.area}. it's taxis (no meters, they charge per person, call ahead) or a rental car, and you drive on the left`;
}

export interface ReplyOptions {
  /** r2 #6: in a DM the count is the group's: "for the 4 going", not "of you". */
  readonly lane?: 'group' | 'dm';
  /** T-293: the trip's lodging (names, venues, addresses), for "to the villa". */
  readonly stays?: readonly string[];
}

/** The figure lines for a leg (none for `none`). */
function fareLines(leg: Leg, riders: RiderCount, table: FareTable, o: ReplyOptions): string[] {
  if (leg.kind === 'none' || leg.kind === 'unresolved' || leg.kind === 'stay_unknown') return [];
  if (leg.kind === 'no_figure')
    return [
      `i don't have a fare for that leg${leg.costsMore ? ', and the remote beaches cost more' : ''}. ask the driver or your hotel for the total before you get in`,
    ];
  const r = leg.route;
  const place = r.name;
  const listed = formatMoney(money(r.listedMinor, table.currency));
  // "Provo fares": the table is one island's, so every figure says whose
  const asOf = `${table.area} fares as of ${table.asOfLabel}`;
  const extra = formatMoney(extraRiderFare(r, table));
  if (riders.paying > MAX_RIDERS)
    // a party past one van's worth: the rule, not a total
    return [
      `airport to ${place} is listed at ${listed} for two, ${extra} per extra rider (${asOf}). ${CONFIRM_TAIL}`,
    ];
  const total = typicalFare(r, riders.paying, table);
  if (total === undefined)
    return [
      `airport to ${place} is listed at ${listed} for two (${asOf}). i don't have a one-rider fare, so ${CONFIRM_TAIL}`,
    ];
  const n = riders.paying;
  // r2 #3: the headcount is everyone going; the fare is on the paying riders
  const heads = riders.paying + riders.free;
  const who = o.lane === 'dm' ? `the ${String(heads)} going` : `the ${String(heads)} of you`;
  // never "$14 each" after another amount: that reads as a share and the
  // family-pot screen (T-226) rightly cuts it, so "per extra rider"
  const notes = [
    ...(n === table.partyListed ? [] : [`${listed} for two`, `${extra} per extra rider`]),
    ...(riders.kids ? ['kids 2 and up pay'] : []),
    ...(riders.free > 0 ? ['under 2s free'] : []),
  ];
  const breakdown = notes.length === 0 ? '' : ` (${notes.join(', ')})`;
  return [
    `airport to ${place} for ${who}: typically ${formatMoney(total)}${breakdown}`,
    // never a capital at a sentence start that is not the trip's (VOICE lint)
    `as of ${table.asOfLabel}, ${table.area} fares. ${CONFIRM_TAIL}`,
  ];
}

/**
 * Trav's reply to a ride ask on a trip with a fare table, or undefined when
 * the ask names a place the table does not know (the normal turn).
 */
export function rideReply(
  ask: RideAsk,
  riders: RiderCount,
  table: FareTable,
  o: ReplyOptions = {},
): string | undefined {
  const leg = legOf(ask, table, o.stays);
  if (leg.kind === 'unresolved') return undefined;
  // T-321: the stay can't be placed: one question (after the can't-book line for an ask to act)
  // a way-there ask with no start stays the directions answer (T-293)
  if (leg.kind === 'stay_unknown' && !(ask.kind === 'get_there' && ask.from === undefined)) {
    const q = stayAreaQuestion(table.area, table.routes[0]!.aliases[0]!);
    return ask.kind === 'ride_action' ? `${actionLine(table, true)}\n${q}` : q;
  }
  // T-293 (QA Q4): a way-there ask is a directions ask (T-254) unless it names
  // the airport as the start of a listed leg: every figure is from the
  // airport, and with no start named nobody said they are there.
  if (ask.kind === 'get_there' && (leg.kind !== 'route' || ask.from === undefined))
    return undefined;
  if (ask.kind === 'get_around') return aroundLine(table);
  const figures = fareLines(leg, riders, table, o);
  if (ask.kind === 'ride_action')
    return [actionLine(table, figures.length > 0), ...figures].join('\n');
  // r2 #7: an app or taxi question with no place: the apps line alone
  if (figures.length === 0) return `${appsLine(table)}. call one or ask your hotel`;
  return [appsLine(table), ...figures].join('\n');
}

/**
 * A fare ask on a trip with no table: says so and gives no figure
 * (backlog T-253). `city` is the trip's own city (config, not chat text).
 * r2 #2: no word on meters (many places have them).
 */
export function noTableText(city: string): string {
  const where = city.trim().length > 0 ? city.trim() : 'here';
  return `i don't have taxi fares for ${where}, so no figure from me. the taxi rank or your hotel can give you a rough total`;
}
