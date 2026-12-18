/**
 * T-253: the fare arithmetic and Trav's ride lines. Every number in a line
 * is a table figure or computed from one here (integer minor units only);
 * nothing else can reach the chat. VOICE §4.15.
 */
import { formatMoney, money } from '@trav/core';
import type { IsoDate, Money } from '@trav/core';
import type { FareRoute, FareTable } from './fares.js';
import { namesPlace, type RideAsk } from './ask.js';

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
  /** No destination named: Trav gives the commonest leg as an example. */
  | { readonly kind: 'example'; readonly route: FareRoute }
  | { readonly kind: 'unknown'; readonly costsMore: boolean };

export function legOf(ask: Pick<RideAsk, 'to' | 'from'>, table: FareTable): Leg {
  if (ask.from !== undefined && !namesPlace(ask.from, table.origin.aliases))
    return { kind: 'unknown', costsMore: false };
  const example = table.routes[0]!;
  if (ask.to === undefined) return { kind: 'example', route: example };
  const route = table.routes.find((r) => namesPlace(ask.to!, r.aliases));
  if (route !== undefined) return { kind: 'route', route };
  return { kind: 'unknown', costsMore: table.costsMore.some((p) => namesPlace(ask.to!, [p])) };
}

export const CONFIRM_TAIL = 'confirm the total with the driver before you get in';

function appsLine(table: FareTable): string {
  return `no Uber or Lyft on ${table.area}. it's taxis, no meters, priced per person`;
}

function actionLine(table: FareTable): string {
  return `i can't book rides, nothing's on its way. no Uber or Lyft on ${table.area}, call a taxi`;
}

function aroundLine(table: FareTable): string {
  return `no Uber or Lyft on ${table.area}. it's taxis (no meters, they charge per person, call ahead) or a rental car, and you drive on the left`;
}

/** The figure line and whether a "confirm with the driver" tail follows it. */
function fareLines(leg: Leg, riders: RiderCount, table: FareTable): string[] {
  if (leg.kind === 'unknown')
    return [
      `i don't have a fare for that leg${leg.costsMore ? ', and the remote beaches cost more' : ''}. ask the driver or your hotel for the total before you get in`,
    ];
  const r = leg.route;
  const place = r.name;
  const listed = formatMoney(money(r.listedMinor, table.currency));
  const total = typicalFare(r, riders.paying, table);
  if (total === undefined)
    return [
      `airport to ${place} is listed at ${listed} for two (as of ${table.asOfLabel}). i don't have a one-rider fare, so ${CONFIRM_TAIL}`,
    ];
  const n = riders.paying;
  // never "$14 each" after another amount: that reads as a share and the
  // family-pot screen (T-226) rightly cuts it, so "per extra rider"
  const notes = [
    ...(n === table.partyListed
      ? []
      : [`${listed} for two`, `${formatMoney(extraRiderFare(r, table))} per extra rider`]),
    ...(riders.kids ? ['kids 2 and up count'] : []),
    ...(riders.free > 0 ? ['under 2s free'] : []),
  ];
  const breakdown = notes.length === 0 ? '' : ` (${notes.join(', ')})`;
  return [
    `airport to ${place} for the ${String(n)} of you: typically ${formatMoney(total)}${breakdown}`,
    `as of ${table.asOfLabel}. ${CONFIRM_TAIL}`,
  ];
}

/** Trav's reply to a ride ask on a trip with a fare table. */
export function rideReply(ask: RideAsk, riders: RiderCount, table: FareTable): string {
  if (ask.kind === 'get_around') return aroundLine(table);
  const lead = ask.kind === 'ride_action' ? actionLine(table) : appsLine(table);
  return [lead, ...fareLines(legOf(ask, table), riders, table)].join('\n');
}

/**
 * A fare ask on a trip with no table: says so and gives no figure
 * (backlog T-253). `city` is the trip's own city (config, not chat text).
 */
export function noTableReply(city: string): string {
  const where = city.trim().length > 0 ? city.trim() : 'here';
  return `i don't have taxi fares for ${where}, so no figure from me. the driver or your hotel can tell you the total before you get in`;
}
