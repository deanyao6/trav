/**
 * T-262: is an addressed line exactly "is tomorrow / today a (public / bank)
 * holiday (here)?" Rules only, never the model; narrow by construction like
 * T-260's weather templates (`weather/ask.ts`). The whole line (after the
 * address, before a closing "?") must be one of these:
 *
 *   is (it) today / tomorrow a (public / bank / national) holiday (here / in <city>)
 *   is it a (public / bank / national) holiday today / tomorrow (here / in <city>)
 *   is today / tomorrow a holiday here
 *
 * Anything else (a comma, a second clause, another day, a place, a person,
 * "is the museum open on the holiday", "what holidays are there") is not
 * this ask, and the turn is the one it would have been with holidays off.
 */
import { normalizeAsk } from '../weather/ask.js';
import { deniedForSearch } from '../websearch/index.js';

export interface HolidayAsk {
  /** 0 today, 1 tomorrow (trip days, starting 06:00). */
  readonly days: 0 | 1;
}

const MAX_CHARS = 80;
const WHEN = '(?<when>today|tomorrow|tmrw|tmr)';
const KIND = '(?:(?:public|bank|national)\\s+)?holiday';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function where(city: string): string {
  const c = city.trim().toLowerCase();
  const inCity = c.length > 0 ? `|in\\s+${escapeRe(c).replace(/\s+/gu, '\\s+')}` : '';
  return `(?:\\s+(?:here${inCity}))?`;
}

export function holidayAskOf(text: string, city = ''): HolidayAsk | undefined {
  const t = normalizeAsk(text);
  if (t.length === 0 || t.length > MAX_CHARS || t.includes('\n')) return undefined;
  const body = t.replace(/\s*\?+$/u, '').trim();
  if (/[^\p{L}\s']/u.test(body)) return undefined;
  const w = where(city);
  const forms = [
    `is\\s+(?:it\\s+)?${WHEN}\\s+an?\\s+${KIND}${w}`,
    `is\\s+it\\s+an?\\s+${KIND}\\s+${WHEN}${w}`,
    `is\\s+it\\s+an?\\s+${KIND}${w}\\s+${WHEN}`,
  ];
  for (const f of forms) {
    const m = new RegExp(`^${f}$`, 'u').exec(body);
    const when = m?.groups?.['when'];
    if (when === undefined) continue;
    return { days: when === 'today' ? 0 : 1 };
  }
  return undefined;
}

/** The ask, read through the T-238 search gate's deny rules first (as T-260's weather asks). */
export function holidayAskFor(text: string, city = ''): HolidayAsk | undefined {
  if (deniedForSearch(text)) return undefined;
  return holidayAskOf(text, city);
}
