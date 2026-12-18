/**
 * T-262: a tolerant reader for the Nager.Date public holidays response.
 *
 * UNVERIFIED SHAPE. Written against Nager.Date's documented v3 shape
 * (`GET /api/v3/PublicHolidays/{year}/{cc}`: a JSON array of
 * `{ date, localName, name, countryCode, fixed, global, counties, launchYear,
 * types }`). research/action-links.md says the API now lives at
 * `https://nagerholidays.com/api/v4/Holidays/{CC}/{Year}`; nobody has read a
 * v4 response yet, so this also accepts the array under a `holidays`, `items`
 * or `data` key and a `nationwide` boolean in place of `global`. Anything it
 * cannot read is dropped, never guessed: until Dean runs the curl command in
 * docs/QUESTIONS.md, a v4 shape that differs simply yields no holidays (the
 * static table then answers, see `agent/src/holidays/source.ts`).
 *
 * The response is web content, so untrusted data:
 * - a date must be exactly `YYYY-MM-DD`, a real calendar day, in the asked year;
 * - a name must be a string of at most `MAX_RAW_NAME` characters; it keeps only
 *   letters, digits, spaces, apostrophes and hyphens, at most `MAX_NAME_CHARS`;
 * - `nationwide` is true only when the provider says so as a boolean and lists
 *   no regions; a `types` list without "Public" (a bank, school, optional or
 *   observance day) is not a public holiday and is dropped;
 * - a `countryCode` other than the asked one drops the row;
 * - at most `MAX_ROWS` rows are read.
 * Nothing else from the payload is kept.
 */
import type { PublicHoliday } from '../interfaces/holidays.js';

export const MAX_NAME_CHARS = 60;
/** A raw name longer than this is not a holiday name: dropped before cleaning. */
export const MAX_RAW_NAME = 200;
export const MAX_ROWS = 100;
/** r2 #6: no country has this many nationwide public holidays in a year; more is a broken list. */
export const MAX_NATIONWIDE = 30;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A real calendar day `YYYY-MM-DD` (2026-02-30 is not). */
export function isCalendarDate(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (m === null) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/**
 * A holiday name made safe for a chat line: NFC, curly apostrophes made
 * straight, everything that is not a letter, digit, space, apostrophe or
 * hyphen removed (so no punctuation, markup, link, emoji, control or
 * invisible character survives), spaces collapsed, cut at a word boundary to
 * `MAX_NAME_CHARS`. Empty when nothing is left. Not a string, or a string over
 * `MAX_RAW_NAME`: empty.
 */
export function cleanHolidayName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > MAX_RAW_NAME) return '';
  const kept = raw
    .normalize('NFC')
    .replace(/[‘’ʼ`´]/gu, "'")
    .replace(/[^\p{L}\p{N} '-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[\s'-]+|[\s'-]+$/gu, '');
  if ([...kept].length <= MAX_NAME_CHARS) return kept;
  const cut = [...kept].slice(0, MAX_NAME_CHARS).join('');
  const sp = cut.lastIndexOf(' ');
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[\s'-]+$/gu, '');
}

function rowsOf(raw: unknown): readonly unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw))
    for (const k of ['holidays', 'items', 'data']) {
      const v = raw[k];
      if (Array.isArray(v)) return v;
    }
  return [];
}

function nationwideOf(row: Record<string, unknown>): boolean {
  const counties = row['counties'] ?? row['subdivisions'] ?? row['regions'];
  if (Array.isArray(counties) && counties.length > 0) return false;
  const g = row['global'] ?? row['nationwide'];
  return g === true;
}

function isPublic(row: Record<string, unknown>): boolean {
  const types = row['types'] ?? row['type'];
  if (types === undefined || types === null) return true;
  const list = Array.isArray(types) ? types : [types];
  return list.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'public');
}

/**
 * The public holidays in a Nager.Date-shaped body for `countryCode` in `year`,
 * date order. Empty (unreadable, so the caller falls back and never says "no
 * holiday" from it) when (r2 #1, #6):
 * - the list has more than `MAX_ROWS` rows (it would be cut, so never complete);
 * - no kept row says `global` / `nationwide` as a boolean (an unknown shape:
 *   every row would read as regional);
 * - no row is nationwide, or more than `MAX_NATIONWIDE` are.
 */
export function parseNagerHolidays(
  raw: unknown,
  countryCode: string,
  year: number,
): PublicHoliday[] {
  const cc = countryCode.trim().toUpperCase();
  const out: PublicHoliday[] = [];
  const seen = new Set<string>();
  const rows = rowsOf(raw);
  if (rows.length > MAX_ROWS) return [];
  let explicit = false;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const date = row['date'];
    if (!isCalendarDate(date) || !date.startsWith(`${String(year)}-`)) continue;
    const rowCc = row['countryCode'];
    if (rowCc !== undefined && (typeof rowCc !== 'string' || rowCc.trim().toUpperCase() !== cc))
      continue;
    if (!isPublic(row)) continue;
    const name = cleanHolidayName(row['name']);
    const localName = cleanHolidayName(row['localName']);
    if (name.length === 0 && localName.length === 0) continue;
    const key = `${date}|${name}|${localName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const g = row['global'] ?? row['nationwide'];
    if (typeof g === 'boolean') explicit = true;
    out.push({ date, localName, name, nationwide: nationwideOf(row) });
  }
  const nationwide = out.filter((h) => h.nationwide).length;
  if (!explicit || nationwide === 0 || nationwide > MAX_NATIONWIDE) return [];
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
