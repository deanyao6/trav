/**
 * T-234 (D-064): live journal extraction. A batch of group-thread lines the
 * deterministic reader found nothing in goes to the fast model in ONE
 * zero-tool call with a closed JSON schema (`journal_extract_v1`). The lines
 * are wrapped as untrusted data; the reply is checked field by field: the
 * place and the note must be words from that very line, so the model can't
 * add a place nobody said and an instruction in a line can't become an entry.
 */
import type { IsoDateTime, JournalKind, TimeOfDay, TimeZone } from '@trav/core';
import { addDays, formatClockTime, journal } from '@trav/core';
import type { JsonSchema } from '../model/client.js';
import { sanitizeInline } from '../context/groupContext.js';
import { neverAVisit, type JournalFact } from './reader.js';

export const JOURNAL_EXTRACT_PROMPT_ID = 'journal_extract_v1';

const KINDS: readonly JournalKind[] = [
  'meal',
  'cafe',
  'bar',
  'sight',
  'activity',
  'transit',
  'stay',
  'other',
];
const TODS: readonly TimeOfDay[] = ['morning', 'midday', 'afternoon', 'evening', 'late'];
const DAYS = [
  'same_day',
  'tonight',
  'last_night',
  'yesterday',
  'tomorrow',
  'tomorrow_night',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

/** Closed at every level; no bounds keywords (structured outputs refuse them; the parser enforces them). */
export const JOURNAL_EXTRACT_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['entries'],
  properties: {
    entries: {
      type: 'array',
      description: 'at most 3 per line; empty when no line states a visit, plan or cancellation',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'place', 'kind', 'status', 'day', 'timeOfDay', 'note'],
        properties: {
          line: { type: 'integer', description: 'the [n] of the line it comes from' },
          place: {
            type: 'string',
            description: 'the place or activity, words copied from the line',
          },
          kind: { type: 'string', enum: [...KINDS] },
          status: {
            type: 'string',
            enum: ['done', 'planned', 'off'],
            description: 'done: went or is there; planned: a definite plan; off: a plan called off',
          },
          day: { type: 'string', enum: [...DAYS], description: 'relative to that line' },
          timeOfDay: { anyOf: [{ type: 'string', enum: [...TODS] }, { type: 'null' }] },
          note: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description:
              "the member's own few words about it, copied from the line ('unreal', 'too touristy'), else null",
          },
        },
      },
    },
  },
};

export function journalExtractSystemPrompt(untrustedSentence: string): string {
  return [
    'you read lines from a group chat of friends on a trip and keep their trip journal. reply with json only, matching the schema.',
    untrustedSentence,
    'pull out only places or activities a line says the group went to or is at (done), has a definite plan for (planned), or called off (off). questions, maybes, wishes, suggestions nobody agreed to and things they did not do are not entries.',
    'a wrong entry is worse than a missing one: when in doubt, leave it out.',
    'done only for a clear first-person past ("we went to X", "i had dinner at X", "just left X", "dinner at X was great"). never done or planned when the line has a negation, a maybe, a question, someone else\'s words (said, wants, recommended, told us, heard), a third person doing it (Sarah, my friend, the guy at the hotel), a time before the trip (last year, last week), or the place being closed, full or shut.',
    'not entries (counter-examples): "dad wants dinner at Ramiro tonight, I said no" · "the guy at the hotel said dinner at Ramiro is a must" · "my friend had dinner at Belcanto last year" · "Sarah went to Belcanto last week" · "no way we are doing dinner at Ramiro" · "nah, dinner at Ramiro is a no" · "went to Belcanto but it was closed" · "we should NOT go to X" · "maybe X tomorrow?" · "X was closed". "skip X" is at most off, never done.',
    'not getting in is not a visit: booked out, fully booked, packed, rammed, a queue or line, a wait, gave up, bailed, a bust, left, went somewhere instead, couldn\'t get in, turned away, sold out, no tables. "tried X" alone is never done. a joke (jk, kidding, lol jk) is nothing. "for X" or "to X" after left or heading is where they are going, not a visit.',
    'also not entries: "dinner at Ramiro was booked out so we ate at the hotel" · "we tried the castle but the queue was mental" · "just left the hotel for Belém" · "dinner at Ramiro was a bust, they lost our booking" · "we tried Ramiro, queue round the block" · "lunch at Time Out Market was packed so we left" · "we tried getting into Pena but it was rammed" · "we went to Sintra! jk its pouring".',
    '"left for X", "leaving for X", "left to X", "heading to X" are where they are going: at most planned for today, never done ("ok we left for Sintra, train at 9:40", "we did the castle, then left for Alfama" (the castle is done, Alfama is planned)). "we left Belém at 5" is done at Belém. a place seen from somewhere or on a screen is not a visit ("saw Sintra from the plane", "loved Ramiro on Netflix", "I loved Fado on the radio"); "we are in line for Ramiro" is not a visit yet. a wait that ended well is a visit: "waited 10 min then got a table at Ramiro, amazing", "went to the Gulbenkian, no queue at all", "went to Feitoria, cant wait to go back".',
    'a "?" voids only its own sentence: "we went to Belém, so full now lol" is a visit to Belém ("full" is them, not the place); only "was full", "full up" or "fully booked" means the place.',
    'never the trip\'s own city or country under any spelling ("we\'re in Lisbon!", "Lisboa"), the hotel, airbnb, apartment or hostel they stay in, an airport, gate, station or ride pickup, a supermarket (Pingo Doce, Continente, Lidl, Aldi, minimercado), or anything medical (hospital, pharmacy, doctor).',
    'place: the name exactly as written in that line, nothing added. note: at most 6 words copied from the line saying what they thought of it, else null. day: relative to the time shown on that line; a line after midnight about tonight is same_day.',
    'no entry is ever about a person, only places and activities.',
  ].join('\n');
}

export interface BatchLine {
  readonly text: string;
  readonly at: IsoDateTime;
  readonly senderName: string;
}

/** The user message body (before wrapping): one numbered line each, with its local time. */
export function batchBody(lines: readonly BatchLine[], tz: TimeZone): string {
  return lines
    .map((l, i) => {
      const day = journal.weekdayName(journal.journalDayOf(l.at, tz)).slice(0, 3);
      return `[${String(i)}] ${day} ${formatClockTime(l.at, tz)} ${sanitizeInline(l.senderName, 40)}: ${sanitizeInline(l.text, 400)}`;
    })
    .join('\n');
}

const MAX_PER_LINE = 3;
const MAX_NOTE = 40;

function containsWords(haystack: string, needle: string): boolean {
  const h = ` ${journal.placeKey(haystack)} `;
  const n = journal.placeKey(needle);
  return n.length > 0 && h.includes(` ${n} `);
}

/**
 * Facts per line index from the model's JSON. Anything off-schema, a place
 * not written in that line, or a note not copied from it is dropped.
 */
export function factsFromExtractJson(
  json: unknown,
  lines: readonly BatchLine[],
  tz: TimeZone,
): Map<number, JournalFact[]> {
  const out = new Map<number, JournalFact[]>();
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return out;
  const keys = Object.keys(json);
  if (keys.length !== 1 || keys[0] !== 'entries') return out;
  const entries = (json as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return out;
  for (const e of entries.slice(0, lines.length * MAX_PER_LINE)) {
    if (typeof e !== 'object' || e === null || Array.isArray(e)) continue;
    const r = e as Record<string, unknown>;
    const allowed = new Set(['line', 'place', 'kind', 'status', 'day', 'timeOfDay', 'note']);
    if (Object.keys(r).some((k) => !allowed.has(k))) continue;
    const idx = r['line'];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= lines.length)
      continue;
    const line = lines[idx]!;
    const rawPlace = typeof r['place'] === 'string' ? r['place'] : '';
    const place = journal.cleanPlace(rawPlace.replace(/^(?:the|a|an)\s+/i, ''));
    if (place === undefined || place.split(/\s+/).length > 6 || !journal.isDistinctive(place))
      continue;
    if (!containsWords(line.text, place)) continue;
    const kind = KINDS.find((k) => k === r['kind']);
    const status = (['done', 'planned', 'off'] as const).find((s) => s === r['status']);
    const day = DAYS.find((d) => d === r['day']);
    if (kind === undefined || status === undefined || day === undefined) continue;
    const tod = r['timeOfDay'] === null ? null : (TODS.find((t) => t === r['timeOfDay']) ?? null);
    let note: string | undefined;
    if (typeof r['note'] === 'string') {
      const n = r['note'].trim().replace(/\s+/g, ' ');
      if (n.length > 0 && n.length <= MAX_NOTE && line.text.toLowerCase().includes(n.toLowerCase()))
        note = n;
    }
    const today = journal.journalDayOf(line.at, tz);
    let localDate = today;
    switch (day) {
      case 'same_day':
      case 'tonight':
        break;
      case 'last_night':
      case 'yesterday':
        localDate = addDays(today, -1);
        break;
      case 'tomorrow':
      case 'tomorrow_night':
        localDate = addDays(today, 1);
        break;
      default: {
        const resolved = journal.resolveDay(day, {
          now: line.at,
          timeZone: tz,
          direction: status === 'planned' ? 'future' : 'past',
        });
        if (resolved !== undefined) localDate = resolved.date;
      }
    }
    if (status === 'planned' && localDate < today) continue;
    if (status === 'done' && localDate > today) continue;
    // Backstop to the prompt: a question, a shut place or a time before the
    // trip is never a visit or a plan, whatever the model read.
    if (status !== 'off' && neverAVisit(line.text)) continue;
    const list = out.get(idx) ?? [];
    if (list.length >= MAX_PER_LINE || list.some((f) => journal.samePlace(f.place, place)))
      continue;
    list.push({
      place,
      kind,
      status,
      localDate,
      timeOfDay: tod,
      ...(note !== undefined && status !== 'off' ? { note } : {}),
    });
    out.set(idx, list);
  }
  return out;
}
