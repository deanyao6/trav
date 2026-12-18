/**
 * T-271: the essentials lines (docs/VOICE.md §4.15). Code-written, one
 * message, every fact from `data.ts`, said as from Trav's notes with the
 * month it was written and, separately, the page a member can check it on.
 * Plain on purpose: no jokes, no emoji, no roast line, and the emergency
 * number first wherever it leads. A fact the table doesn't have is said as
 * not known, with the host or the hotel front desk as the place to ask.
 */
import type { CountryEssentials, EmergencyFact, SourcedFact } from './data.js';
import type { EssentialsAsk, NearestPlace } from './ask.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "2026-12" → "dec 2026". */
export function asOfText(asOf: string): string {
  const m = /^(\d{4})-(\d{2})$/u.exec(asOf);
  const month = m === null ? undefined : MONTHS[Number(m[2]) - 1];
  return m === null || month === undefined ? asOf : `${month} ${m[1]}`;
}

/** "from my notes (dec 2026). the IEC world plugs page lists it" (r2 flaw 1). */
function notesLine(f: SourcedFact): string {
  const notes = `from my notes (${asOfText(f.asOf)})`;
  return f.checkAt === undefined ? notes : `${notes}. ${f.checkAt} lists it`;
}

const FRONT_DESK = 'your host or the hotel front desk will know';

function unknown(what: string, c: CountryEssentials): string {
  return `don't have ${what} for ${c.name} in my notes. ${FRONT_DESK}`;
}

function callLine(e: EmergencyFact): string {
  const also = e.alsoWorks === undefined ? '' : ` (${e.alsoWorks} works too)`;
  return `call ${e.number}${also} for ${e.covers}`;
}

/**
 * The plain number line sent ahead of another turn (a hospital ask on a
 * search turn, a line that sounds like someone needs help now): undefined
 * when the table has no emergency number for the country.
 */
export function urgentLine(c: CountryEssentials): string | undefined {
  const e = c.emergency;
  if (e === undefined) return undefined;
  // T-301: the number is already in the line above; never "911 from my notes"
  return `if it's urgent, ${callLine(e)}\nfrom my notes (${asOfText(e.asOf)})`;
}

function nearestLine(place: NearestPlace, c: CountryEssentials): string {
  const e = c.emergency;
  const lookup = `can't look up the nearest ${place} from here. ${FRONT_DESK}`;
  if (e === undefined) return lookup;
  const urgent = `if it's urgent, ${callLine(e)}`;
  const notes = `from my notes (${asOfText(e.asOf)})`;
  // a hospital, a clinic, a doctor: the number goes first
  return place === 'pharmacy' ? `${lookup}\n${urgent}\n${notes}` : `${urgent}\n${lookup}\n${notes}`;
}

/** Plugs a US charger fits as is (the IEC's A and B). */
const US_PLUGS = new Set(['A', 'B']);

/** The one message that answers `ask` for the trip's country. */
export function essentialsLine(ask: EssentialsAsk, c: CountryEssentials): string {
  switch (ask.topic) {
    case 'emergency': {
      const e = c.emergency;
      if (e === undefined) return unknown('the emergency number', c);
      return `emergency in ${c.name}: ${callLine(e)}\n${notesLine(e)}`;
    }
    case 'tipping': {
      const t = c.tipping;
      if (t === undefined) return unknown('the tipping custom', c);
      return `tipping in ${c.name}: ${t.custom}\n${notesLine(t)}`;
    }
    case 'plugs': {
      const p = c.plugs;
      if (p === undefined) return unknown('the plug type', c);
      const types = p.types.join(' and ');
      // r2 flaw 7: never "no adapter needed" where a US plug doesn't fit
      const adapter = p.types.every((t) => US_PLUGS.has(t)) ? '' : ' with a plug adapter';
      return `plugs in ${c.name}: type ${types} (${p.looks}), ${p.volts}V. chargers marked 100-240V work fine${adapter}\n${notesLine(p)}`;
    }
    case 'nearest':
      return nearestLine(ask.place ?? 'pharmacy', c);
  }
}
