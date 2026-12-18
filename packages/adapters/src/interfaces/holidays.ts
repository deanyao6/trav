/**
 * Public holidays (T-262). A country's public holidays for one year, read-only.
 *
 * Real: the Nager.Date public holidays API, now at nagerholidays.com/api/v4
 * (research/action-links.md: free, no key, covers TC, PT and ES). The
 * endpoint path and the response shape are UNVERIFIED until Dean checks one
 * real response (docs/QUESTIONS.md has the curl command); the parser is
 * written against the documented v3 shape and reads defensively
 * (`holidays/parse.ts`). Fallback: a small bundled table of fixed-date
 * holidays Trav is confident of (`holidays/static.ts`), for TC, PT and ES in
 * 2026 and 2027 only.
 *
 * Privacy: a request carries the country code and the year, nothing else.
 *
 * Holiday names come from the web and go into a chat message, so they are
 * untrusted data: the parser keeps only letters, digits, spaces, apostrophes
 * and hyphens, at most 60 characters. Dates are checked `YYYY-MM-DD` in the
 * asked year.
 */
import type { AdapterInfo, IsoDate, Result } from './common.js';

export interface PublicHoliday {
  readonly date: IsoDate;
  /** The name in the country's language ("Natal"), sanitized; may be empty. */
  readonly localName: string;
  /** The English name ("Christmas Day"), sanitized; may be empty. */
  readonly name: string;
  /** True only when the provider says it is observed nationwide (not a region's only). */
  readonly nationwide: boolean;
}

export interface HolidaysAdapter {
  readonly info: AdapterInfo;
  /** Who the answer may credit, in a few words ("Nager.Date"). */
  readonly sourceLabel: string;
  /**
   * True when the list is the country's full list (a live provider), so "no
   * holiday that day" can be said. False for the static fallback table, which
   * holds only fixed-date holidays (no Easter, no moved or observed days).
   */
  readonly complete: boolean;
  /**
   * The public holidays of `countryCode` (ISO 3166-1 alpha-2) in `year`, in
   * date order. Never throws: a network failure, a timeout, a bad status or
   * an unreadable body is an error result (`provider_unavailable` is
   * transient; `not_found` / `invalid_request` are not).
   */
  holidaysFor(countryCode: string, year: number): Promise<Result<readonly PublicHoliday[]>>;
}
