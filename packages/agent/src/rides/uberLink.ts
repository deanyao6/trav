/**
 * T-274: the Uber universal link, built by code only (research
 * `action-links.md` §1, "partly confirmed"; device check in QUESTIONS).
 *
 * `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=…&dropoff[longitude]=…&dropoff[nickname]=…`
 *
 * - Pickup is always `my_location`: the phone's own location. Nothing about
 *   where the group is staying, or anyone's home, ever goes in the URL.
 * - The dropoff is a bundled gazetteer place (`cityFares.ts`): its
 *   coordinates and its code-written name. Nothing a member typed and
 *   nothing from a web page or the model reaches the URL; the nickname still
 *   goes through `sanitizePlaceText` and `encodeURIComponent`.
 * - No `client_id`, no price, no product: the member opens the app and books
 *   it themselves. Trav never books or pays for a ride.
 * - The built URL is parsed back and must be exactly this shape on the
 *   allow-listed host, or no link is sent.
 */
import { sanitizePlaceText } from '../places/maps.js';

export const UBER_LINK_BASE = 'https://m.uber.com/ul/';
/** The only host a ride link may point at. */
export const UBER_LINK_HOST = 'm.uber.com';
/** A built ride link longer than this is not sent. */
export const UBER_LINK_MAX = 220;

const KEYS = [
  'action',
  'pickup',
  'dropoff[latitude]',
  'dropoff[longitude]',
  'dropoff[nickname]',
] as const;

function coord(n: number, limit: number): string | undefined {
  if (!Number.isFinite(n) || Math.abs(n) > limit) return undefined;
  return n.toFixed(4);
}

/** The Uber link to a dropoff point, or undefined when anything is off. */
export function uberRideLink(dropoff: {
  readonly lat: number;
  readonly lon: number;
  readonly nickname: string;
}): string | undefined {
  const lat = coord(dropoff.lat, 90);
  const lon = coord(dropoff.lon, 180);
  const nick = sanitizePlaceText(dropoff.nickname);
  if (lat === undefined || lon === undefined || nick.length === 0) return undefined;
  const q = (k: string, v: string) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
  const url = `${UBER_LINK_BASE}?${[
    q('action', 'setPickup'),
    q('pickup', 'my_location'),
    q('dropoff[latitude]', lat),
    q('dropoff[longitude]', lon),
    q('dropoff[nickname]', nick),
  ].join('&')}`;
  if (url.length > UBER_LINK_MAX) return undefined;
  // Belt and braces: the only shape that ever goes out.
  try {
    const u = new URL(url);
    const keys = [...u.searchParams.keys()];
    if (
      u.protocol !== 'https:' ||
      u.hostname !== UBER_LINK_HOST ||
      u.pathname !== '/ul/' ||
      u.hash !== '' ||
      u.username !== '' ||
      u.password !== '' ||
      u.port !== '' ||
      keys.length !== KEYS.length ||
      keys.some((k, i) => k !== KEYS[i]) ||
      u.searchParams.get('action') !== 'setPickup' ||
      u.searchParams.get('pickup') !== 'my_location' ||
      u.searchParams.get('dropoff[latitude]') !== lat ||
      u.searchParams.get('dropoff[longitude]') !== lon ||
      u.searchParams.get('dropoff[nickname]') !== nick
    )
      return undefined;
  } catch {
    return undefined;
  }
  return url;
}
