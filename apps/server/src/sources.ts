/**
 * T-235 (D-066): nothing mock on a live line. Besides the booking providers
 * (T-227, `bookings.ts`), `createTravRuntime` wires other mock data sources
 * by default, and on a live relay line (real people) a member could take
 * their output as real:
 *
 * - FX: `createMockFxRates`, a fixture rate table. A converted "$40 (≈€36.90)"
 *   would be a made-up rate. Live default `none`: an amount in another
 *   currency is not logged; Trav asks once for it in the trip currency
 *   ("what was the museum in euros?") and logs the answer. `TRAV_FX=fixture`
 *   is refused on a live line.
 * - Card transactions (`createMockTransactions`, Plaid-shaped fixtures), the
 *   shared album and email receipts: `imports: 'off'` on a live line. No card
 *   provider (so no import job is ever scheduled), no album, and card import,
 *   email import and photos are never offered or turned on.
 *
 * Off a live line (the fake relay, `pnpm server:demo`) both stay as they
 * were, so the demo, the simulator and the tests are unchanged.
 *
 * T-261 (D-0xx (T-261)): `TRAV_FX=live` is real reference rates (the ECB asked for)
 * (Frankfurter, no key, read-only), cached per pair and date in the runtime
 * state table. Allowed on a live line and off one; unset stays `none` on a
 * live line and `fixture` off one. A rate that can't be had falls back to
 * the `none` ask for that expense.
 */
import type { FxFetch, FxRatesAdapter } from '@trav/adapters';
import {
  FRANKFURTER_BASE_URL,
  checkFxBaseUrl,
  createFrankfurterFxRates,
  fxRateCacheOver,
  withFxRateCache,
} from '@trav/adapters';
import type { Clock, Stores } from '@trav/core';

export type FxSource = 'fixture' | 'none' | 'live';
export type ImportSource = 'mock' | 'none';

export interface ServerSources {
  readonly fx: FxSource;
  /** Card transactions, email receipts and the shared album, together. */
  readonly imports: ImportSource;
}

export const FX_FIXTURE_ON_LIVE_REFUSED =
  'TRAV_FX=fixture is refused on a live relay line: the fixture rates are made up, so a converted amount there would be fake. unset it, or set TRAV_FX=none or TRAV_FX=live';

export const FX_ENV_INVALID = 'TRAV_FX must be live, fixture or none';

/** `TRAV_FX`: `live`, `fixture`, `none`, or unset. Anything else is refused. */
export function parseFxEnv(raw: string | undefined): FxSource | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'fixture' || v === 'none' || v === 'live') return v;
  throw new Error(FX_ENV_INVALID);
}

/**
 * T-261: `TRAV_FX_URL`, the Frankfurter base URL (default the confirmed
 * `https://api.frankfurter.dev/v2`), so a path change is a config fix.
 * https only, no query, fragment or credentials; anything else is refused
 * at startup (`FX_URL_INVALID`), whatever `TRAV_FX` says.
 */
export function resolveFxBaseUrl(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env['TRAV_FX_URL'];
  if (raw === undefined || raw.trim().length === 0) return FRANKFURTER_BASE_URL;
  return checkFxBaseUrl(raw);
}

export function resolveServerSources(
  env: Readonly<Record<string, string | undefined>>,
  line: { readonly live: boolean },
): ServerSources {
  const fx = parseFxEnv(env['TRAV_FX']);
  resolveFxBaseUrl(env);
  if (!line.live) return { fx: fx ?? 'fixture', imports: 'mock' };
  if (fx === 'fixture') throw new Error(FX_FIXTURE_ON_LIVE_REFUSED);
  return { fx: fx === 'live' ? 'live' : 'none', imports: 'none' };
}

/**
 * T-261: the runtime's `fx` option for a source. `none` ⇒ `false` (Trav
 * asks); `fixture` ⇒ nothing (the runtime's default mock table); `live` ⇒
 * Frankfurter behind the per-pair-and-date cache in the runtime state table.
 */
export function serverFxOption(
  fx: FxSource,
  deps: {
    readonly clock: Clock;
    readonly stores: Stores;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly fetch?: FxFetch;
  },
): { readonly fx?: FxRatesAdapter | false } {
  if (fx === 'none') return { fx: false };
  if (fx === 'fixture') return {};
  const live = createFrankfurterFxRates({
    clock: deps.clock,
    baseUrl: resolveFxBaseUrl(deps.env),
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
  });
  return {
    fx: withFxRateCache(live, {
      clock: deps.clock,
      store: fxRateCacheOver(deps.stores.group.runtime),
    }),
  };
}
