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
 */

export type FxSource = 'fixture' | 'none';
export type ImportSource = 'mock' | 'none';

export interface ServerSources {
  readonly fx: FxSource;
  /** Card transactions, email receipts and the shared album, together. */
  readonly imports: ImportSource;
}

export const FX_FIXTURE_ON_LIVE_REFUSED =
  'TRAV_FX=fixture is refused on a live relay line: the fixture rates are made up, so a converted amount there would be fake. unset it or set TRAV_FX=none';

/** `TRAV_FX`: `fixture`, `none`, or unset. Anything else is refused. */
export function parseFxEnv(raw: string | undefined): FxSource | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'fixture' || v === 'none') return v;
  throw new Error('TRAV_FX must be fixture or none');
}

export function resolveServerSources(
  env: Readonly<Record<string, string | undefined>>,
  line: { readonly live: boolean },
): ServerSources {
  const fx = parseFxEnv(env['TRAV_FX']);
  if (!line.live) return { fx: fx ?? 'fixture', imports: 'mock' };
  if (fx === 'fixture') throw new Error(FX_FIXTURE_ON_LIVE_REFUSED);
  return { fx: 'none', imports: 'none' };
}
