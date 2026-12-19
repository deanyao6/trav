/**
 * T-593: the offline group-flights ask, by rule. A live model maps "we're 2,
 * flying JFK BOS into LIS wed apr 15, home mon apr 20 to JFK BOS" to a
 * `search_flights` group call; offline (`TRAV_OFFLINE=1`) only the Barcelona
 * demo's line was scripted, so every other trip got "i'm not sure what you
 * mean". This reads the same few forms and calls the same read-only tool:
 *
 *  - "flying JFK BOS into LIS wed apr 15, home mon apr 20 to JFK BOS"
 *  - "flights for dean from BOS and dad from JFK into lisbon apr 15, back apr 20"
 *  - "find us flights from boston and new york to lisbon, apr 15 to 20"
 *
 * Who flies from where: the names said, else one airport for everyone, else
 * as many airports as there are people on the trip, matched in the order the
 * prompt lists the members. Anything else is one question, never a guess.
 * `search_flights` only reads inventory and posts an options card: nothing is
 * held or bought (booking is "book option N" → propose_booking → ApprovalPolicy).
 */
import type { CompletionRequest, CompletionResponse, FallbackResponder } from '../client.js';
import { splitSender } from '../../booking/request.js';
import { deriveScriptKey } from './scripts.js';

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0 } as const;

/** Cities said by name, to the airport the mock airline flies (bundled inventories and their origins). */
export const CITY_AIRPORTS: Readonly<Record<string, string>> = {
  lisbon: 'LIS',
  lisboa: 'LIS',
  barcelona: 'BCN',
  boston: 'BOS',
  'new york': 'JFK',
  nyc: 'JFK',
  chicago: 'ORD',
  'san francisco': 'SFO',
  sf: 'SFO',
  'los angeles': 'LAX',
  la: 'LAX',
  miami: 'MIA',
  seattle: 'SEA',
  atlanta: 'ATL',
  washington: 'IAD',
  dc: 'IAD',
};

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;

/** Words that are three letters but never an airport in these lines. */
const NOT_AIRPORTS: ReadonlySet<string> = new Set([
  'THE',
  'AND',
  'FOR',
  'WED',
  'MON',
  'TUE',
  'THU',
  'FRI',
  'SAT',
  'SUN',
  'APR',
  'MAR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
  'JAN',
  'FEB',
  'ALL',
  'TWO',
  'SIX',
  'TEN',
]);

export interface PromptMember {
  readonly memberId: string;
  readonly name: string;
}

/** Members on the trip from the prompt's list (guests and anyone who left are not flying). */
export function promptMembers(system: string): PromptMember[] {
  const lines = system.split('\n');
  const start = lines.findIndex((l) => /^members \(\d+\):$/.test(l.trim()));
  if (start < 0) return [];
  const out: PromptMember[] = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.startsWith('- ')) break;
    const m = /^- (.+?) \(([^()\s]+)\)((?: · [^·]+)*)$/.exec(l);
    if (m === null) continue;
    const tags = (m[3] ?? '').split(' · ').map((t) => t.trim());
    if (tags.includes('guest') || tags.includes('left the group')) continue;
    out.push({ name: m[1]!, memberId: m[2]! });
  }
  return out;
}

/** The trip's dates from the prompt ("· 2026-04-15 to 2026-04-20 ·"). */
export function promptTripDates(system: string): { start: string; end: string } | undefined {
  const m = /^trip: .*· (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2}) ·/m.exec(system);
  return m === null ? undefined : { start: m[1]!, end: m[2]! };
}

/** The trip city from the prompt ("trip: … (trip_x) · Lisbon · …"). */
function promptTripCity(system: string): string | undefined {
  return /^trip: .*?\([^()]+\) · ([^·]+?) · \d{4}-/m.exec(system)?.[1]?.trim().toLowerCase();
}

/** Codes taken in lower case too ("dean from bos"): the airports the cities above name, and a few more. */
const KNOWN_CODES: ReadonlySet<string> = new Set([
  ...Object.values(CITY_AIRPORTS),
  'EWR',
  'LGA',
  'DFW',
  'IAH',
  'DEN',
  'PHL',
  'OPO',
]);

/** One place said: an IATA code typed in capitals, a known code in any case, or a city we know. */
function airportOf(word: string): string | undefined {
  const w = word.trim();
  if (/^[A-Z]{3}$/.test(w) && !NOT_AIRPORTS.has(w)) return w;
  if (/^[a-z]{3}$/i.test(w) && KNOWN_CODES.has(w.toUpperCase())) return w.toUpperCase();
  return CITY_AIRPORTS[w.toLowerCase()];
}

/** "JFK BOS", "boston and new york", "BOS, JFK": every place in order, or undefined if any word isn't one. */
function airportList(phrase: string): string[] | undefined {
  const parts = phrase
    .replace(/\band\b|&|,|\//gi, ' | ')
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const out: string[] = [];
  for (const p of parts) {
    const whole = airportOf(p);
    if (whole !== undefined) {
      out.push(whole);
      continue;
    }
    // "JFK BOS": several codes in one part
    const codes = p.split(/\s+/).map(airportOf);
    if (codes.length === 0 || codes.some((c) => c === undefined)) return undefined;
    out.push(...(codes as string[]));
  }
  return out.length === 0 ? undefined : out;
}

/** Month-day mentions in order ("apr 15", "wed apr 15", "apr 15 to 20" ⇒ two). */
function datesOf(text: string, year: string): string[] {
  const out: string[] = [];
  const re =
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:\s*(?:to|-|–|through|till|until)\s*(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))?/gi;
  for (const m of text.matchAll(re)) {
    const month = MONTHS.indexOf(m[1]!.toLowerCase().slice(0, 3) as (typeof MONTHS)[number]) + 1;
    const iso = (d: string): string | undefined => {
      const day = Number(d);
      if (day < 1 || day > 31) return undefined;
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    };
    const a = iso(m[2]!);
    if (a !== undefined) out.push(a);
    if (m[3] !== undefined) {
      const b = iso(m[3]);
      if (b !== undefined) out.push(b);
    }
  }
  return out;
}

/** "apr 15 to 20" (or "apr 28 to may 2") from the trip's own dates, for the example. */
function tripSpan(trip: { readonly start: string; readonly end: string }): string {
  const md = (iso: string): [string, number] => [
    MONTHS[Number(iso.slice(5, 7)) - 1] ?? 'jan',
    Number(iso.slice(8, 10)),
  ];
  const [m1, d1] = md(trip.start);
  const [m2, d2] = md(trip.end);
  return `${m1} ${String(d1)} to ${m1 === m2 ? '' : `${m2} `}${String(d2)}`;
}

/** The one question when the people, airports or dates can't be read: an example in the group's own names. */
export function whoFromQuestion(
  members: readonly PromptMember[],
  trip: { readonly start: string; readonly end: string },
): string {
  const [a, b] = members.map((m) => m.name.toLowerCase());
  const who =
    a === undefined ? 'BOS' : b === undefined ? `${a} from BOS` : `${a} from BOS, ${b} from JFK`;
  return `who flies from where, and the dates? like "${who}, ${tripSpan(trip)}"`;
}

export interface GroupFlightsCall {
  readonly destination: string;
  readonly date: string;
  readonly returnDate?: string;
  readonly travelers: readonly { member: string; origin: string; returnTo?: string }[];
}

export type FlightAskReading =
  | { readonly kind: 'search'; readonly input: GroupFlightsCall }
  /** A flights ask whose people, airports or dates can't be read: one question. */
  | { readonly kind: 'ask'; readonly text: string };

const DESTINATION_RE = /\b(?:into|to)\s+([a-z]{3}|lisbon|lisboa|barcelona)\b/gi;

/** Whether the line asks Trav to look for flights (the verb governs "flights"), never a mention. */
export function searchAsked(text: string, members: readonly PromptMember[]): boolean {
  const t = text.toLowerCase();
  if (
    /\b(?:find|search(?:\s+for)?|look(?:ing)?\s+(?:for|up)|(?:need|want)|get\s+(?:us|me))\s+(?:us\s+|me\s+)?(?:some\s+|group\s+)?flights?\b/.test(
      t,
    ) ||
    /\bflight\s+options\b/.test(t)
  )
    return true;
  // "flights for dean from BOS …", "flights for us into lisbon …": the line opens with it
  const names = members.map((m) => m.name.toLowerCase().replace(/[^a-z' -]/g, ''));
  const who = ['us', 'everyone', 'all of us', 'the group', 'the \\d{1,2} of us', ...names]
    .filter((n) => n.length > 0)
    .join('|');
  return new RegExp(
    `^(?:(?:can|could) you\\s+)?(?:please\\s+)?flights?\\s+for\\s+(?:${who})\\b`,
  ).test(t);
}

/**
 * The group flights ask in one member line, or undefined (not a flights search;
 * "book option 1" and anything about a flight already booked are not searches).
 */
export function readFlightAsk(
  text: string,
  members: readonly PromptMember[],
  trip: { readonly start: string; readonly end: string } | undefined,
  tripCity?: string,
): FlightAskReading | undefined {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!/\bflights?\b/i.test(t)) return undefined;
  // Only an ask to look for flights, with the verb on "flights" itself: "find flights",
  // "find us flights", "search for flights", "we need flights", "get us flights",
  // "flight options", or a line that opens with "flights for <us / everyone / a member>".
  // Never a line that only mentions flying or a flight ("dad is flying from boston to
  // lisbon, can you pick him up", "find me a pharmacy, our flight is at 7", "thanks for
  // sorting flights for everyone"): those stay the turn they were (review r1).
  if (!searchAsked(t, members)) return undefined;
  if (/\b(?:book|booked|cancel|change|option\s+\d|delayed|landed|boarding|gate)\b/i.test(t))
    return undefined;
  // an expense or a price ("i paid €600 for flights for dad") is the ledger's, never a search
  if (
    /[€$£]\s?\d|\d\s?(?:eur|euros?|usd|dollars?|bucks)\b|\b(?:paid|spent|cost|costs|owe|split)\b/i.test(
      t,
    )
  )
    return undefined;
  if (trip === undefined) return undefined;
  const question = whoFromQuestion(members, trip);
  const unread = (): FlightAskReading => ({ kind: 'ask', text: question });
  const year = trip.start.slice(0, 4);

  // where to: "into LIS", "to lisbon", else the trip's own city
  const destSaid = [...t.matchAll(DESTINATION_RE)]
    .map((m) => airportOf(m[1]!))
    .find((a) => a !== undefined);
  const destination = destSaid ?? (tripCity === undefined ? undefined : CITY_AIRPORTS[tripCity]);
  if (destination === undefined) return undefined;

  // when: the first date out, the next one home (else the trip's last day)
  const dates = datesOf(t, year);
  const date = dates[0];
  if (date === undefined) return unread();
  const back = dates.find((d) => d > date) ?? (trip.end > date ? trip.end : undefined);

  // who flies from where
  const byName = new Map(members.map((m) => [m.name.toLowerCase(), m] as const));
  const travelers: { member: string; origin: string; returnTo?: string }[] = [];
  const named = [...t.matchAll(/\b([A-Za-z][A-Za-z'-]{1,30})\s+from\s+([a-z]+(?:\s+[a-z]+)?)\b/gi)];
  for (const m of named) {
    const who = byName.get(m[1]!.toLowerCase());
    if (who === undefined) continue;
    const origin = airportOf(m[2]!) ?? airportOf(m[2]!.split(' ')[0]!);
    if (origin === undefined) return unread();
    if (travelers.some((x) => x.member === who.memberId)) return unread();
    travelers.push({ member: who.memberId, origin });
  }
  if (travelers.length === 0) {
    // "flying JFK BOS into …", "from boston and new york to …", "to lisbon from new york and
    // from boston for apr 15"
    const listed = (
      /\bflying\s+(?:out\s+of\s+|from\s+)?(.+?)\s+(?:into|to)\s+/i.exec(t)?.[1] ??
      /\bfrom\s+(.+?)(?:\s+(?:into|to|for|on)\s+|\s*[,.]|$)/i.exec(t)?.[1]
    )?.replace(/\bfrom\b/gi, ' ');
    const origins = listed === undefined ? undefined : airportList(listed);
    if (origins === undefined) return unread();
    const said = /\bwe(?:'re| are)\s+(\d{1,2})\b/i.exec(t)?.[1];
    if (said !== undefined && Number(said) !== members.length) return unread();
    // "home … to JFK BOS": where each flies home, in the same order
    const homeList = /\b(?:home|back)\b[^.]*?\bto\s+([^.]+?)(?:[.!?]|$)/i.exec(t)?.[1];
    const homes = homeList === undefined ? undefined : airportList(homeList);
    if (origins.length === 1) {
      for (const m of members) travelers.push({ member: m.memberId, origin: origins[0]! });
    } else if (origins.length === members.length) {
      members.forEach((m, i) => travelers.push({ member: m.memberId, origin: origins[i]! }));
    } else {
      return unread();
    }
    if (homes !== undefined) {
      if (homes.length === 1) for (const x of travelers) x.returnTo = homes[0]!;
      else if (homes.length === travelers.length)
        travelers.forEach((x, i) => (x.returnTo = homes[i]!));
      else return unread();
    }
  }
  if (travelers.length === 0 || travelers.some((x) => x.origin === destination)) return unread();
  for (const x of travelers) if (x.returnTo === destination) delete x.returnTo;
  return {
    kind: 'search',
    input: {
      destination,
      date,
      ...(back !== undefined ? { returnDate: back } : {}),
      travelers: travelers.map((x) => ({
        member: x.member,
        origin: x.origin,
        ...(x.returnTo !== undefined && x.returnTo !== x.origin ? { returnTo: x.returnTo } : {}),
      })),
    },
  };
}

function response(
  req: CompletionRequest,
  text: string,
  toolCalls: CompletionResponse['toolCalls'],
) {
  return {
    text,
    toolCalls,
    usage: ZERO_USAGE,
    source: 'fallback' as const,
    scriptKey: deriveScriptKey(req),
  };
}

/**
 * The offline responder: a fresh group-chat ask on a line that offers
 * `search_flights` (never on a bookings-off line, which doesn't register it).
 * The options card is the tool's terminal result; `tool_result_ack_v1` ends the round.
 */
export const groupFlightsResponder: FallbackResponder = {
  id: 'group_flights_v1',
  complete(req) {
    if (req.jsonSchema !== undefined || req.messages.length !== 1) return undefined;
    if (!req.tools.some((x) => x.name === 'search_flights')) return undefined;
    const first = req.messages[0];
    if (first?.role !== 'user' || typeof first.content !== 'string') return undefined;
    const { text } = splitSender(first.content);
    const reading = readFlightAsk(
      text,
      promptMembers(req.system),
      promptTripDates(req.system),
      promptTripCity(req.system),
    );
    if (reading === undefined) return undefined;
    if (reading.kind === 'ask') return response(req, reading.text, []);
    return response(req, '', [
      {
        id: `toolu_offline_flights_${deriveScriptKey(req).slice(0, 12)}`,
        name: 'search_flights',
        input: reading.input,
      },
    ]);
  },
};
