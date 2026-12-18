/**
 * T-262 (D-072): `TRAV_HOLIDAYS` on the server, and its doctor line.
 *
 * - `none` (the default, unset, on every line): no holidays; every message
 *   exactly as before.
 * - `static`: the bundled fixed-date table (TC, PT, ES; 2026 and 2027), no
 *   network. Real dates, not made up, so it is allowed on a live line too.
 * - `live`: Nager.Date (`TRAV_HOLIDAYS_URL`, default
 *   `https://nagerholidays.com/api/v4`, https only), one fetch per country per
 *   year, the static table while a fetch fails. UNVERIFIED endpoint path and
 *   response shape: docs/QUESTIONS.md has the curl command to run first.
 *   `TRAV_OFFLINE=1` turns `live` into `static` (offline means no network
 *   call from Trav; the table needs none).
 *
 * Unlike `TRAV_WEATHER` (T-260), unset is `none` off a live line as well:
 * with holidays unset every message is byte-identical to before (the demo,
 * the simulator, the tests). `pnpm server:demo` can set `static` to show it.
 */
import type { HolidaysAdapter } from '@trav/adapters';
import { checkHolidaysBaseUrl, createNagerHolidays, createStaticHolidays } from '@trav/adapters';
import type { holidays as holidaysMod } from '@trav/agent';
import type { Logger } from './log.js';

export type HolidaysSourceKind = 'live' | 'static' | 'none';

export const HOLIDAYS_ENV_INVALID = 'TRAV_HOLIDAYS must be live, static or none';

/** `TRAV_HOLIDAYS`: `live`, `static`, `none`, or unset. Anything else is refused. */
export function parseHolidaysEnv(raw: string | undefined): HolidaysSourceKind | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'live' || v === 'static' || v === 'none') return v;
  throw new Error(HOLIDAYS_ENV_INVALID);
}

function offlineFlag(env: Readonly<Record<string, string | undefined>>): boolean {
  const f = (env['TRAV_OFFLINE'] ?? '').trim().toLowerCase();
  return f === '1' || f === 'true' || f === 'yes';
}

/** What the server runs with (throws on a bad value, naming the variable, never the value). */
export function resolveHolidaysSource(env: Readonly<Record<string, string | undefined>>): {
  readonly kind: HolidaysSourceKind;
  readonly baseUrl?: string;
} {
  const kind = parseHolidaysEnv(env['TRAV_HOLIDAYS']) ?? 'none';
  if (kind !== 'live') return { kind };
  const url = checkHolidaysBaseUrl(env['TRAV_HOLIDAYS_URL'] ?? 'https://nagerholidays.com/api/v4');
  if (!url.ok) throw new Error(url.error);
  if (offlineFlag(env)) return { kind: 'static' };
  return { kind, baseUrl: url.url };
}

/**
 * T-289: the server's log line for a holiday event: a failed fetch is a
 * warning with its reason; fetched and demoted rows are info lines that keep
 * their count and (for `holidays.demoted`) their reason code. Country, year,
 * counts and codes only, never provider text.
 */
export function logHolidayEvent(
  log: Pick<Logger, 'info' | 'warn'>,
  e: {
    readonly type: string;
    readonly countryCode: string;
    readonly year: number;
    readonly count?: number;
    readonly reason?: string;
  },
): void {
  const note = `${e.countryCode} ${String(e.year)}`;
  if (e.type === 'holidays.failed') log.warn(e.type, { note, reason: e.reason });
  else log.info(e.type, { note, count: e.count, reason: e.reason });
}

/** The runtime's `holidays` option for a source, or undefined (off). */
export function holidaysConfigFor(
  source: ReturnType<typeof resolveHolidaysSource>,
  adapter?: HolidaysAdapter,
): holidaysMod.HolidaysConfig | undefined {
  if (adapter !== undefined) return { adapter, fallback: true };
  if (source.kind === 'static') return { adapter: createStaticHolidays(), fallback: false };
  if (source.kind === 'live')
    return {
      adapter: createNagerHolidays(source.baseUrl !== undefined ? { baseUrl: source.baseUrl } : {}),
      fallback: true,
    };
  return undefined;
}

export interface HolidaysCheck {
  readonly name: string;
  readonly status: 'pass' | 'warn' | 'fail';
  readonly note: string;
}

/** `pnpm server:doctor`: the holidays line. */
export function holidaysCheck(env: Readonly<Record<string, string | undefined>>): HolidaysCheck {
  const name = 'holidays';
  try {
    const s = resolveHolidaysSource(env);
    if (s.kind === 'none')
      return {
        name,
        status: 'pass',
        note: 'none (TRAV_HOLIDAYS=static or live adds a public-holiday heads-up to the morning message)',
      };
    if (s.kind === 'static')
      return parseHolidaysEnv(env['TRAV_HOLIDAYS']) === 'live'
        ? {
            name,
            status: 'warn',
            note: 'static in practice: TRAV_HOLIDAYS=live but TRAV_OFFLINE is set (the built-in list only)',
          }
        : {
            name,
            status: 'pass',
            note: 'static (built-in fixed-date list: TC, PT, ES for 2026 and 2027; no network)',
          };
    return {
      name,
      status: 'warn',
      note: 'live (Nager.Date; the endpoint and its response shape are unverified: run the curl command in docs/QUESTIONS.md first. sends the country code and year only, one fetch per country per year; the built-in list when it fails)',
    };
  } catch (e) {
    return {
      name,
      status: 'fail',
      note: e instanceof Error && /^TRAV_HOLIDAYS/u.test(e.message) ? e.message : 'invalid',
    };
  }
}
