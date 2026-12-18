/**
 * T-262: the bundled FALLBACK holidays table, and a `HolidaysAdapter` over it.
 *
 * This is a fallback, not a source of truth. It holds only fixed-date
 * national public holidays Trav is confident of, for the three reference
 * trip countries (TC Turks and Caicos, PT Portugal, ES Spain) in 2026 and
 * 2027. It has no movable feasts (Easter, Good Friday, Carnival), no
 * regional holidays, and no observed or moved days (a holiday on a weekend
 * that a country observes on the Monday is listed on its own date only).
 * So it is never "complete": Trav can say "tomorrow's Christmas Day" from
 * it, never "tomorrow's not a holiday" (`complete: false`).
 *
 * Used when `TRAV_HOLIDAYS=static`, and by `live` whenever a fetch fails.
 * No network, no fixture file (it is code, so it can never be swapped for
 * made-up data).
 */
import type { HolidaysAdapter, PublicHoliday } from '../interfaces/holidays.js';

type Row = readonly [monthDay: string, name: string, localName: string];

const TC: readonly Row[] = [
  ['01-01', "New Year's Day", "New Year's Day"],
  ['12-25', 'Christmas Day', 'Christmas Day'],
  ['12-26', 'Boxing Day', 'Boxing Day'],
];

const PT: readonly Row[] = [
  ['01-01', "New Year's Day", 'Ano Novo'],
  ['04-25', 'Freedom Day', 'Dia da Liberdade'],
  ['05-01', 'Labour Day', 'Dia do Trabalhador'],
  ['06-10', 'Portugal Day', 'Dia de Portugal'],
  ['08-15', 'Assumption Day', 'Assunção de Nossa Senhora'],
  ['10-05', 'Republic Day', 'Implantação da República'],
  ['11-01', "All Saints' Day", 'Dia de Todos-os-Santos'],
  ['12-01', 'Restoration of Independence', 'Restauração da Independência'],
  ['12-08', 'Immaculate Conception', 'Imaculada Conceição'],
  ['12-25', 'Christmas Day', 'Natal'],
];

const ES: readonly Row[] = [
  ['01-01', "New Year's Day", 'Año Nuevo'],
  ['01-06', 'Epiphany', 'Día de Reyes'],
  ['05-01', 'Labour Day', 'Fiesta del Trabajo'],
  ['08-15', 'Assumption Day', 'Asunción de la Virgen'],
  ['10-12', 'National Day of Spain', 'Fiesta Nacional de España'],
  ['11-01', "All Saints' Day", 'Día de Todos los Santos'],
  ['12-06', 'Constitution Day', 'Día de la Constitución'],
  ['12-08', 'Immaculate Conception', 'Inmaculada Concepción'],
  ['12-25', 'Christmas Day', 'Navidad'],
];

const COUNTRIES: Readonly<Record<string, readonly Row[]>> = { TC, PT, ES };

/** The years the table covers. Outside them it has nothing. */
export const STATIC_HOLIDAY_YEARS: readonly number[] = [2026, 2027];

/** The fallback table's holidays for a country and year, or undefined when it doesn't cover them. */
export function staticHolidaysFor(
  countryCode: string,
  year: number,
): readonly PublicHoliday[] | undefined {
  const rows = COUNTRIES[countryCode.trim().toUpperCase()];
  if (rows === undefined || !STATIC_HOLIDAY_YEARS.includes(year)) return undefined;
  return rows.map(([md, name, localName]) => ({
    date: `${String(year)}-${md}`,
    name,
    localName,
    nationwide: true,
  }));
}

/** `TRAV_HOLIDAYS=static`: the fallback table as an adapter. */
export function createStaticHolidays(): HolidaysAdapter {
  return {
    info: { provider: 'static-holidays', mode: 'mock' },
    sourceLabel: "Trav's built-in holiday list",
    complete: false,
    holidaysFor(countryCode, year) {
      const list = staticHolidaysFor(countryCode, year);
      return Promise.resolve(
        list === undefined
          ? {
              ok: false,
              error: { code: 'not_found', message: 'not in the static table', retryable: false },
            }
          : { ok: true, value: list },
      );
    },
  };
}
