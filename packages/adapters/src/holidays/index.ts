/**
 * T-262: public holidays behind `HolidaysAdapter` (interfaces/holidays.ts).
 * Live: Nager.Date (`nager.ts`, unverified v4 shape, off unless
 * `TRAV_HOLIDAYS=live`). Fallback: a bundled fixed-date table for TC, PT and
 * ES in 2026 and 2027 (`static.ts`). Parser: `parse.ts`.
 */
export {
  checkHolidaysBaseUrl,
  createNagerHolidays,
  HOLIDAYS_TIMEOUT_MS,
  MAX_HOLIDAYS_BODY_BYTES,
  NAGER_HOLIDAYS_URL,
} from './nager.js';
export type { HolidaysFetch, NagerHolidaysOptions } from './nager.js';
export {
  cleanHolidayName,
  isCalendarDate,
  MAX_NAME_CHARS,
  MAX_NATIONWIDE,
  MAX_RAW_NAME,
  MAX_ROWS,
  parseNagerHolidays,
} from './parse.js';
export { createStaticHolidays, STATIC_HOLIDAY_YEARS, staticHolidaysFor } from './static.js';
export {
  acceptedOn,
  fixedDateOf,
  fixedNameOffDate,
  isObservedDate,
  observedDay,
  OBSERVES_NEXT_WEEKDAY,
} from './fixed.js';
