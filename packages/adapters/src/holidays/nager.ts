/**
 * The real `HolidaysAdapter` (T-262): the Nager.Date public holidays API.
 *
 * - `GET <base>/Holidays/{CC}/{Year}`, base `https://nagerholidays.com/api/v4`
 *   by default (research/action-links.md: the old date.nager.at now
 *   redirects there; free, no key, "no rate limits"; TC, PT and ES covered).
 *   `TRAV_HOLIDAYS_URL` (apps/server) can point it elsewhere, https only.
 * - UNVERIFIED: the v4 path and response shape have not been checked against
 *   a real response (no network in the build). docs/QUESTIONS.md has the
 *   curl command for Dean to run before turning `TRAV_HOLIDAYS=live` on; the
 *   parser (`parse.ts`) reads the documented v3 shape defensively.
 *
 * Only the country code and the year leave the machine. GET only, no
 * cookies or credentials, `redirect: 'error'` (a redirect is never followed
 * to another host), a 5 s timeout, and the body is read as a stream through
 * a byte cap (`readCapped`, T-260) and decoded as strict UTF-8. Never throws:
 * every failure is an error result. Off unless `TRAV_HOLIDAYS=live`; tests
 * pass a recorded-response `fetch` and never reach the network.
 */
import type { HolidaysAdapter, PublicHoliday } from '../interfaces/holidays.js';
import type { Result } from '../interfaces/common.js';
import { readCapped } from '../weather/openMeteo.js';
import type { WeatherFetch } from '../weather/openMeteo.js';
import { parseNagerHolidays } from './parse.js';

export const NAGER_HOLIDAYS_URL = 'https://nagerholidays.com/api/v4';
/** A year of holidays is a few KB; anything past this is not a holiday list. */
export const MAX_HOLIDAYS_BODY_BYTES = 64 * 1024;
export const HOLIDAYS_TIMEOUT_MS = 5_000;

/** Same shape as the weather adapter's `fetch` (GET, a signal, headers, no redirects). */
export type HolidaysFetch = WeatherFetch;

export interface NagerHolidaysOptions {
  /** Default `NAGER_HOLIDAYS_URL`. Must pass `checkHolidaysBaseUrl`. */
  readonly baseUrl?: string;
  /** Default: Node's global `fetch`. */
  readonly fetch?: HolidaysFetch;
  readonly timeoutMs?: number;
}

/**
 * The base URL, normalised (no trailing slash), or an error message: https
 * only, no user or password, no query or fragment, at most 200 characters.
 */
export function checkHolidaysBaseUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const bad = { ok: false as const, error: 'TRAV_HOLIDAYS_URL must be a plain https URL' };
  const s = raw.trim();
  if (s.length === 0 || s.length > 200) return bad;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return bad;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return bad;
  if (u.search !== '' || u.hash !== '' || s.includes('?') || s.includes('#')) return bad;
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/u, '')}` };
}

type Failure = Extract<Result<never>, { ok: false }>;

function failure(code: 'not_found' | 'invalid_request' | 'provider_unavailable', message: string) {
  return {
    ok: false,
    error: { code, message, retryable: code === 'provider_unavailable' },
  } satisfies Failure;
}

export function createNagerHolidays(options: NagerHolidaysOptions = {}): HolidaysAdapter {
  const base = checkHolidaysBaseUrl(options.baseUrl ?? NAGER_HOLIDAYS_URL);
  const doFetch: HolidaysFetch =
    options.fetch ?? ((url, init) => globalThis.fetch(url, { ...init, method: 'GET' }));
  const timeoutMs = options.timeoutMs ?? HOLIDAYS_TIMEOUT_MS;
  return {
    info: { provider: 'nager-date', mode: 'live' },
    sourceLabel: 'Nager.Date',
    complete: true,
    async holidaysFor(countryCode, year): Promise<Result<readonly PublicHoliday[]>> {
      try {
        if (!base.ok) return failure('invalid_request', base.error);
        const cc = countryCode.trim().toUpperCase();
        if (!/^[A-Z]{2}$/u.test(cc) || !Number.isInteger(year) || year < 2000 || year > 2100)
          return failure('invalid_request', 'bad country code or year');
        const url = `${base.url}/Holidays/${cc}/${String(year)}`;
        let res: Awaited<ReturnType<HolidaysFetch>>;
        try {
          res = await doFetch(url, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: { accept: 'application/json' },
            redirect: 'error',
          });
        } catch {
          return failure('provider_unavailable', 'holidays request failed');
        }
        if (res.status === 404 || res.status === 400)
          return failure('not_found', `holidays status ${String(res.status)}`);
        if (!res.ok)
          return failure('provider_unavailable', `holidays status ${String(res.status)}`);
        const text = await readCapped(res.body, MAX_HOLIDAYS_BODY_BYTES);
        if (text === undefined)
          return failure('provider_unavailable', 'holidays body too big or unreadable');
        let body: unknown;
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          return failure('provider_unavailable', 'holidays body is not json');
        }
        const list = parseNagerHolidays(body, cc, year);
        // An unreadable shape (or an empty year) is not a list Trav can lean on:
        // "no holiday" must never be said from it. Not transient (asked again a day later).
        if (list.length === 0) return failure('not_found', 'no holidays read');
        return { ok: true, value: list };
      } catch {
        return failure('provider_unavailable', 'holidays failed');
      }
    },
  };
}
