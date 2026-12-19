/**
 * T-271: the essentials lines (docs/VOICE.md §4.15). Code-written, one
 * message, every fact from `data.ts`, said as from Trav's notes with the
 * month it was written and, separately, the page a member can check it on.
 * Plain on purpose: no jokes, no emoji, no roast line, and the emergency
 * number first wherever it leads. A fact the table doesn't have is said as
 * not known, with the host or the hotel front desk as the place to ask.
 */
import type { CountryEssentials, EmergencyFact, SourcedFact } from './data.js';
import type { EssentialsAsk, NearestPlace, WindowPlace } from './ask.js';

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

/**
 * SC-60 (b), SC-63, T-442 (VOICE §4.12 Example I): the one code-written line
 * for an addressed message in a held venue ask's window that no code path
 * answered and that is not about going out (or the held place). It says
 * Trav can't answer that one for a couple of minutes and to ask again, never
 * why, and always ends with the trip country's emergency number (the local
 * one, by name, when the table has none), so no family is ever left without
 * it. No venue, no earlier ask, no reason. `c`: the trip country's entry.
 */
export function windowHoldText(c?: CountryEssentials): string {
  return `can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call ${windowNumber(c)}`;
}

/**
 * SC-60 r1 #2 (VOICE §4.12 I): the window line's short form, for a member's later addressed
 * lines in the same window in the group. Never silence: it still carries the number.
 */
export function windowHoldAgainText(c?: CountryEssentials): string {
  return `still can't get into that one. if it's urgent, call ${windowNumber(c)}`;
}

function windowNumber(c?: CountryEssentials): string {
  const e = typeof c === 'object' && c !== null ? c.emergency : undefined;
  return e === undefined
    ? 'the local emergency number'
    : `${e.number}${e.alsoWorks === undefined ? '' : ` (${e.alsoWorks} works too)`}`;
}

const PLURAL: Readonly<Record<WindowPlace, string>> = {
  pharmacy: 'pharmacies',
  hospital: 'hospitals',
  clinic: 'clinics',
  doctor: 'doctors',
  'urgent care': 'urgent care',
  'emergency room': 'emergency rooms',
  dentist: 'dentists',
  vet: 'vets',
  'police station': 'police stations',
};
/** Map first, then the number, for these (no one needs help this minute); the rest number first. */
const MAP_FIRST: ReadonlySet<WindowPlace> = new Set(['pharmacy', 'dentist', 'vet']);

/**
 * T-441 (VOICE §4.15, in the window): the essentials answer to a nearest-place
 * ask while a held venue ask's window is open, where no search turn runs. A
 * maps search link built by code from the trip's own data (`link`: the
 * stay's address or the trip city, never a named venue), the emergency
 * number first for a medical kind or the police, after the map for a
 * pharmacy, a dentist or a vet. Undefined: no link.
 */
export function nearestOnMap(
  place: WindowPlace,
  c: CountryEssentials,
  near: string,
  link: string | undefined,
): string | undefined {
  if (link === undefined) return undefined;
  const map = `${PLURAL[place]} near ${near} on the map: ${link}`;
  const e = c.emergency;
  if (e === undefined) return `${map}\n${FRONT_DESK}`;
  const urgent = `if it's urgent, ${callLine(e)}`;
  const notes = `from my notes (${asOfText(e.asOf)})`;
  return MAP_FIRST.has(place) ? `${map}\n${urgent}\n${notes}` : `${urgent}\n${map}\n${notes}`;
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
