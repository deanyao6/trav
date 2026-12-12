/**
 * T-227 (D-058): whether the server's runtime books at all. Every booking
 * provider (tickets, flights, lodging, payments) is still a mock with fixture
 * inventory, so on a live relay line (a real phone number, real people) Trav
 * must never pretend to book: bookings are off by default there, and
 * `TRAV_BOOKINGS=on` is refused at startup. Off a live line (the fake relay,
 * `pnpm server:demo`) the default stays on, so the demo is unchanged.
 */
import { parseBookingsEnv, type BookingsMode } from '@trav/agent';

/** True until a real (non-mock) booking provider exists behind an adapter. */
export const BOOKING_PROVIDERS_ARE_MOCKS = true;

export const BOOKINGS_ON_LIVE_REFUSED =
  'TRAV_BOOKINGS=on is refused on a live relay line: every booking provider is still a mock, so a booking there would be fake. unset it or set TRAV_BOOKINGS=off';

export function resolveServerBookings(
  raw: string | undefined,
  line: { readonly live: boolean; readonly mockProviders?: boolean },
): BookingsMode {
  let wanted: BookingsMode | undefined;
  try {
    wanted = parseBookingsEnv(raw);
  } catch {
    throw new Error('TRAV_BOOKINGS must be on or off');
  }
  if (!line.live) return wanted ?? 'on';
  if (wanted === 'on' && (line.mockProviders ?? BOOKING_PROVIDERS_ARE_MOCKS)) {
    throw new Error(BOOKINGS_ON_LIVE_REFUSED);
  }
  return wanted ?? 'off';
}
