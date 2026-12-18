/**
 * T-261: live reference exchange rates from the Frankfurter API
 * (https://frankfurter.dev, no key, free including commercial use). A real
 * implementation of `FxRatesAdapter`, used only when the server runs with
 * `TRAV_FX=live` (D-0xx (T-261)); tests never reach the network (they pass a
 * `fetch` that replays recorded answers from `fixtures/fx/frankfurter/`).
 *
 * What is confirmed (research/action-links.md §7, read from Frankfurter's own
 * docs on 2026-12-18): the API is at `https://api.frankfurter.dev/v2`, with
 * `/v2/rate/{from}/{to}` (e.g. `/v2/rate/eur/usd`) and `/v2/rates?date=`;
 * v1 is deprecated but kept; v2 draws on many official sources, ECB being
 * one provider.
 *
 * What is NOT confirmed, so the request and the parser are built to fail
 * safe (any surprise is "no rate", and Trav asks for the trip-currency amount):
 *
 * - `?date=YYYY-MM-DD` on `/rate/{from}/{to}` (confirmed only on `/rates`).
 *   If the service ignores it and answers with the latest rate, that rate's
 *   date is after a past asked date and is refused (never a wrong day).
 * - `providers=ECB` to pin the source to the ECB. An answer that names a
 *   provider other than the ECB is refused. Only an answer that names the
 *   ECB is recorded as `ecb-reference` (Trav's line then says "ECB
 *   reference rate"); one that names none is `frankfurter-reference` and the
 *   line says "the reference rate", with no ECB claim (T-261 r2 #3).
 * - Every rate must also pass the plausibility bands (`bands.ts`, r2 #1);
 *   redirects are refused and the body is read through a capped stream (r2 #4).
 * - The v2 answer shape. Accepted, all strictly typed: a rate object
 *   `{date, base, quote, rate}`; a list of such objects (the one for the
 *   pair is used); and the v1 shape `{amount: 1, base, date, rates: {USD: n}}`.
 *   Field names `from`/`to` are read as `base`/`quote`. Currency codes may be
 *   either case.
 * - Business days: a weekend or holiday is expected to answer with the
 *   previous business day's rate and that day as `date` (as v1 did, and as
 *   the ledger rules want). Publish times are unconfirmed ("throughout the
 *   day"), so today's ask may get yesterday's rate; its own date is shown.
 *
 * Strict about what it uses, tolerant of everything else: extra fields are
 * ignored; the fields used must be exactly right. A body that is not JSON,
 * too large, or full of instruction-like text is "no rate": never a crash,
 * never a guessed rate. Only the date and the number are kept, so no string
 * from the network ever reaches a message or a log.
 */
import { addDays, daysBetween, localDate } from '@trav/core';
import type { Clock, CurrencyCode, IsoDate, TimeZone } from '@trav/core';
import type { AdapterError, AdapterInfo, Result } from '../interfaces/common.js';
import type { FxRate, FxRatesAdapter } from '../interfaces/context.js';
import { checkPlausible, isCovered } from './bands.js';

/**
 * Recorded on a converted expense (`Expense.original.source`); the "logged:"
 * line keys off them. `ecb-reference` only when the answer itself names the
 * ECB as its provider (then the line says "ECB"); `frankfurter-reference`
 * when it names none (the line says "the reference rate", no ECB claim).
 */
export const ECB_REFERENCE_SOURCE = 'ecb-reference';
export const REFERENCE_SOURCE = 'frankfurter-reference';
/** Every source the live adapter records. */
export const LIVE_FX_SOURCES: readonly string[] = [ECB_REFERENCE_SOURCE, REFERENCE_SOURCE];
/** The confirmed v2 base URL. `TRAV_FX_URL` overrides it (https only), so a path change is config. */
export const FRANKFURTER_BASE_URL = 'https://api.frankfurter.dev/v2';
/** The provider asked for, and the only one accepted when an answer names one. */
export const FRANKFURTER_PROVIDER = 'ECB';
export const FRANKFURTER_TIMEOUT_MS = 5_000;
/** A rate answer is a few hundred bytes; anything much bigger is not one. */
export const FRANKFURTER_MAX_BODY_BYTES = 16_384;
/** Same window as the fixture table: nothing within 7 days of the asked date ⇒ no rate. */
export const FX_MAX_STALE_DAYS = 7;
/** Daily reference rates are fixed in Frankfurt, so "today" is Frankfurt's date. */
export const FX_REFERENCE_TIME_ZONE: TimeZone = 'Europe/Berlin';

/** The `fetch` subset the adapter uses (Node's built-in `fetch` fits). */
export type FxFetch = (
  url: string,
  init: {
    readonly method: 'GET';
    readonly signal: AbortSignal;
    readonly headers: Record<string, string>;
    /** A redirect is refused, never followed (a moved service is a `TRAV_FX_URL` fix). */
    readonly redirect: 'error';
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  /** Read through this when present, so a long body is cut at the cap. */
  readonly body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}>;

/** Thrown by `readCapped` when the body passes the cap or is not UTF-8 text. */
export class NotARateBody extends Error {}

/**
 * The body as text, read through the stream and cut off (the stream is
 * cancelled) as soon as it passes `cap` bytes, so a hostile server can't keep
 * Trav reading until the timeout. Falls back to `text()` (then length-checked)
 * when there is no stream.
 */
export async function readCapped(
  res: { readonly body?: ReadableStream<Uint8Array> | null; text(): Promise<string> },
  cap: number,
): Promise<string> {
  const stream = res.body;
  if (stream === undefined || stream === null || typeof stream.getReader !== 'function') {
    const t = await res.text();
    if (typeof t !== 'string' || Buffer.byteLength(t, 'utf8') > cap) throw new NotARateBody();
    return t;
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      throw new NotARateBody();
    }
    chunks.push(value);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new NotARateBody();
  }
}

export interface FrankfurterOptions {
  readonly clock: Clock;
  /** Default: Node's global `fetch`. Tests always pass a recorded-response fake. */
  readonly fetch?: FxFetch;
  /** Default `FRANKFURTER_BASE_URL`. Must pass `checkFxBaseUrl` (https, no query, no credentials). */
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly maxStaleDays?: number;
}

const CURRENCY_RE = /^[A-Z]{3}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const RATE_RE = /^\d{1,12}(?:\.\d{1,12})?$/;

export function isIsoDate(d: unknown): d is IsoDate {
  if (typeof d !== 'string' || !DATE_RE.test(d)) return false;
  try {
    return addDays(d, 0) === d;
  } catch {
    return false;
  }
}

/** A positive plain decimal string for a JSON number or string, else undefined (no exponent, no sign). */
export function rateString(v: unknown): string | undefined {
  let s: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v <= 0) return undefined;
    s = String(v);
  } else if (typeof v === 'string') {
    s = v.trim();
  } else {
    return undefined;
  }
  if (!RATE_RE.test(s) || !/[1-9]/.test(s)) return undefined;
  return s;
}

export const FX_URL_INVALID =
  'TRAV_FX_URL must be an https URL with no query, fragment or credentials (e.g. https://api.frankfurter.dev/v2)';

/**
 * The base URL, normalised (no trailing slash), or a thrown `FX_URL_INVALID`.
 * https only: a rate is money, so it is never fetched over plain http.
 */
export function checkFxBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(FX_URL_INVALID);
  }
  if (u.protocol !== 'https:') throw new Error(FX_URL_INVALID);
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') {
    throw new Error(FX_URL_INVALID);
  }
  return `${u.origin}${u.pathname.replace(/\/+$/u, '')}`;
}

export interface FrankfurterAsk {
  readonly base: CurrencyCode;
  readonly quote: CurrencyCode;
  /** The date asked for (already clamped to today). */
  readonly on: IsoDate;
  readonly maxStaleDays?: number;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function own(o: Obj, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
}

/** A currency field in either case ("eur", "EUR"), or undefined. */
function code(v: unknown): CurrencyCode | undefined {
  return typeof v === 'string' && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined;
}

/** `base` (or `from`), whichever is present. */
function baseOf(o: Obj): unknown {
  return own(o, 'base') ?? own(o, 'from');
}
function quoteOf(o: Obj): unknown {
  return own(o, 'quote') ?? own(o, 'to');
}

/**
 * The provider fields: `bad` when one names anything but the ECB (or is
 * empty or not text), `ecb` when at least one names the ECB and none names
 * anything else, `unnamed` when the answer names no provider at all.
 */
function providerOf(o: Obj): 'ecb' | 'unnamed' | 'bad' {
  let named = false;
  for (const key of ['provider', 'providers', 'source', 'sources']) {
    const v = own(o, key);
    if (v === undefined) continue;
    const list = Array.isArray(v) ? v : [v];
    if (list.length === 0) return 'bad';
    for (const p of list) {
      if (typeof p !== 'string' || p.trim().toUpperCase() !== FRANKFURTER_PROVIDER) return 'bad';
    }
    named = true;
  }
  return named ? 'ecb' : 'unnamed';
}

export interface ParsedRate {
  readonly rate: string;
  readonly asOf: IsoDate;
  /** The answer itself names the ECB as its provider (only then does Trav say "ECB"). */
  readonly ecb: boolean;
}

function dateOk(date: unknown, ask: FrankfurterAsk): date is IsoDate {
  return (
    isIsoDate(date) &&
    date <= ask.on &&
    daysBetween(date, ask.on) <= (ask.maxStaleDays ?? FX_MAX_STALE_DAYS)
  );
}

/** One rate object `{date, base|from, quote|to, rate}` for exactly this pair. */
function fromRateObject(o: Obj, ask: FrankfurterAsk): ParsedRate | undefined {
  if (code(baseOf(o)) !== ask.base || code(quoteOf(o)) !== ask.quote) return undefined;
  const provider = providerOf(o);
  if (provider === 'bad') return undefined;
  const date = own(o, 'date');
  if (!dateOk(date, ask)) return undefined;
  const rate = rateString(own(o, 'rate'));
  return rate === undefined ? undefined : { rate, asOf: date, ecb: provider === 'ecb' };
}

/**
 * The one rate a Frankfurter body gives for `ask`, or undefined. Pure; never
 * throws. Shapes: a rate object, a list of them, or the v1 `rates` map.
 */
export function parseFrankfurterRate(raw: unknown, ask: FrankfurterAsk): ParsedRate | undefined {
  try {
    if (Array.isArray(raw)) {
      const hits = raw
        .filter(isObj)
        .filter((o) => code(baseOf(o)) === ask.base && code(quoteOf(o)) === ask.quote);
      // Exactly one row for the pair, or it is ambiguous: no rate.
      return hits.length === 1 ? fromRateObject(hits[0]!, ask) : undefined;
    }
    if (!isObj(raw)) return undefined;
    if (own(raw, 'rate') !== undefined) return fromRateObject(raw, ask);
    // v1 shape: {amount: 1, base, date, rates: {QUOTE: n}}
    const provider = providerOf(raw);
    if (code(baseOf(raw)) !== ask.base || provider === 'bad') return undefined;
    const amount = own(raw, 'amount');
    if (amount !== undefined && amount !== 1) return undefined;
    const date = own(raw, 'date');
    if (!dateOk(date, ask)) return undefined;
    const rates = own(raw, 'rates');
    if (!isObj(rates)) return undefined;
    const rate = rateString(own(rates, ask.quote));
    return rate === undefined ? undefined : { rate, asOf: date, ecb: provider === 'ecb' };
  } catch {
    return undefined;
  }
}

function failResult<T>(code: AdapterError['code'], message: string, retryable = false): Result<T> {
  return { ok: false, error: { code, message, retryable } };
}

/** The request URL for one pair and date (codes and date already validated). */
export function frankfurterUrl(
  baseUrl: string,
  base: CurrencyCode,
  quote: CurrencyCode,
  on: IsoDate,
): string {
  return `${baseUrl}/rate/${base.toLowerCase()}/${quote.toLowerCase()}?date=${on}&providers=${FRANKFURTER_PROVIDER}`;
}

export function createFrankfurterFxRates(options: FrankfurterOptions): FxRatesAdapter {
  const baseUrl = checkFxBaseUrl(options.baseUrl ?? FRANKFURTER_BASE_URL);
  const doFetch: FxFetch = options.fetch ?? (globalThis.fetch as unknown as FxFetch);
  const timeoutMs = options.timeoutMs ?? FRANKFURTER_TIMEOUT_MS;
  const info: AdapterInfo = { provider: 'frankfurter', mode: 'live' };

  async function getRate(
    base: CurrencyCode,
    quote: CurrencyCode,
    on?: IsoDate,
  ): Promise<Result<FxRate>> {
    if (!CURRENCY_RE.test(base) || !CURRENCY_RE.test(quote)) {
      return failResult('invalid_request', 'currency codes must be ISO 4217');
    }
    if (on !== undefined && !isIsoDate(on)) return failResult('invalid_request', 'bad date');
    const today = localDate(options.clock.now(), FX_REFERENCE_TIME_ZONE);
    const asked = on === undefined || on > today ? today : on;
    if (base === quote) {
      return {
        ok: true,
        value: { base, quote, rate: '1', asOf: asked, source: REFERENCE_SOURCE },
      };
    }
    // r2 #1: a currency outside the plausibility table is never converted (no request).
    if (!isCovered(base, quote)) {
      return failResult('not_found', `${base}/${quote} is not a covered pair`);
    }
    let body: string;
    try {
      const res = await doFetch(frankfurterUrl(baseUrl, base, quote, asked), {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' },
        redirect: 'error',
      });
      if (!res.ok) {
        return failResult(
          'not_found',
          `no ${base}/${quote} rate (status ${String(res.status)})`,
          res.status >= 500,
        );
      }
      try {
        body = await readCapped(res, FRANKFURTER_MAX_BODY_BYTES);
      } catch (e) {
        if (e instanceof NotARateBody) {
          // too big, or not UTF-8: not a rate answer (not a blip either)
          return failResult('provider_unavailable', 'the rates answer was not a rate');
        }
        throw e;
      }
    } catch {
      // network error, refused redirect, timeout: a blip (retryable)
      return failResult('provider_unavailable', 'the rates service did not answer', true);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return failResult('provider_unavailable', 'the rates answer was not JSON');
    }
    const got = parseFrankfurterRate(parsed, {
      base,
      quote,
      on: asked,
      ...(options.maxStaleDays !== undefined ? { maxStaleDays: options.maxStaleDays } : {}),
    });
    if (got === undefined) {
      return failResult('not_found', `no usable ${base}/${quote} rate for ${asked}`);
    }
    // r2 #1: a well-formed rate must still be believable for the pair, and
    // never the inverse of one (bands.ts). Anything else is no rate.
    const plausible = checkPlausible(base, quote, got.rate);
    if (plausible !== 'ok') {
      return failResult('not_found', `${base}/${quote} rate for ${asked} is ${plausible}`);
    }
    return {
      ok: true,
      value: {
        base,
        quote,
        rate: got.rate,
        asOf: got.asOf,
        source: got.ecb ? ECB_REFERENCE_SOURCE : REFERENCE_SOURCE,
      },
    };
  }

  return {
    info,
    async getRate(base, quote, on) {
      try {
        return await getRate(base, quote, on);
      } catch {
        return failResult('provider_unavailable', 'the rates lookup failed');
      }
    },
  };
}
