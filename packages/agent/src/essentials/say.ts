/**
 * T-271: the essentials lines (docs/VOICE.md §4.15). Code-written, one
 * message, every fact from `data.ts` with its source and "as of" month.
 * Plain on purpose: no jokes, no emoji, no roast line, and the emergency
 * number first wherever it appears. A fact the table doesn't have is said as
 * not known, with the hotel front desk as the place to ask.
 */
import type { CountryEssentials, SourcedFact } from './data.js';
import type { EssentialsAsk, NearestPlace } from './ask.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "2026-12" → "dec 2026". */
export function asOfText(asOf: string): string {
  const m = /^(\d{4})-(\d{2})$/u.exec(asOf);
  const month = m === null ? undefined : MONTHS[Number(m[2]) - 1];
  return m === null || month === undefined ? asOf : `${month} ${m[1]}`;
}

function sourceLine(f: SourcedFact, what?: string): string {
  return `source${what === undefined ? '' : ` for ${what}`}: ${f.source}, as of ${asOfText(f.asOf)}`;
}

const FRONT_DESK = 'the hotel front desk will know';

function unknown(what: string, c: CountryEssentials): string {
  return `don't have ${what} for ${c.name} in my notes. ${FRONT_DESK}`;
}

function callLine(c: CountryEssentials): string | undefined {
  const e = c.emergency;
  if (e === undefined) return undefined;
  const also = e.alsoWorks === undefined ? '' : ` (${e.alsoWorks} works too)`;
  return `call ${e.number}${also} for ${e.covers}`;
}

function nearestLine(place: NearestPlace, c: CountryEssentials): string {
  const e = c.emergency;
  const lookup = `can't look up the nearest ${place} from here. ${FRONT_DESK}`;
  if (e === undefined) return lookup;
  const urgent = `if it's urgent, ${callLine(c)!}`;
  // a hospital, a clinic, a doctor: the number goes first
  return place === 'pharmacy'
    ? `${lookup}\n${urgent}\n${sourceLine(e, e.number)}`
    : `${urgent}\n${lookup}\n${sourceLine(e, e.number)}`;
}

/** The one message that answers `ask` for the trip's country. */
export function essentialsLine(ask: EssentialsAsk, c: CountryEssentials): string {
  switch (ask.topic) {
    case 'emergency': {
      const e = c.emergency;
      if (e === undefined) return unknown('the emergency number', c);
      return `emergency in ${c.name}: ${callLine(c)!}\n${sourceLine(e)}`;
    }
    case 'tipping': {
      const t = c.tipping;
      if (t === undefined) return unknown('the tipping custom', c);
      return `tipping in ${c.name}: ${t.custom}\n${sourceLine(t)}`;
    }
    case 'plugs': {
      const p = c.plugs;
      if (p === undefined) return unknown('the plug type', c);
      const types = p.types.join(' and ');
      return `plugs in ${c.name}: type ${types} (${p.looks}), ${p.volts}V. chargers marked 100-240V work fine\n${sourceLine(p)}`;
    }
    case 'nearest':
      return nearestLine(ask.place ?? 'pharmacy', c);
  }
}
