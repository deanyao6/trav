/**
 * T-593 (QA run 7): group flights outside Barcelona, offline. The demo's own
 * form and two other phrasings reach `search_flights` (the multi-origin
 * optimizer on mock inventory); expenses, booked flights and "book option 1"
 * are never read as a search.
 */
import { describe, expect, it } from 'vitest';
import type { CompletionRequest } from '../client.js';
import {
  groupFlightsResponder,
  promptMembers,
  promptTripDates,
  readFlightAsk,
  whoFromQuestion,
} from './flights.js';

const LIS_MEMBERS = [
  { memberId: 'mem_lis_dean', name: 'Dean' },
  { memberId: 'mem_lis_dad', name: 'Dad' },
];
const LIS_TRIP = { start: '2026-04-15', end: '2026-04-20' };
const read = (text: string) => readFlightAsk(text, LIS_MEMBERS, LIS_TRIP, 'lisbon');

const SYSTEM = [
  'you are trav',
  '',
  'group: lisbon w dad (grp_lisbon) · currency EUR',
  'trip: Lisbon: Dean + Dad (trip_lisbon) · Lisbon · 2026-04-15 to 2026-04-20 · active · day 2 · tab in EUR',
  'now: thu apr 16, 9:00am (Europe/Lisbon)',
  'family mode: off · roast mode: off',
  '',
  'members (3):',
  '- Dean (mem_lis_dean) · lead',
  '- Dad (mem_lis_dad) · member',
  '- Sam (mem_lis_sam) · guest',
  '',
  'plans:',
].join('\n');

function request(text: string, tools = ['search_flights', 'propose_booking']): CompletionRequest {
  return {
    model: 'main',
    systemPromptId: 'group_chat_v1',
    system: SYSTEM,
    messages: [{ role: 'user', content: `Dean: ${text}` }],
    tools: tools.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
    maxTokens: 512,
  } as unknown as CompletionRequest;
}

describe('T-593: reading a group flights ask', () => {
  it('the prompt: members on the trip (no guests) and the trip dates', () => {
    expect(promptMembers(SYSTEM)).toEqual(LIS_MEMBERS);
    expect(promptTripDates(SYSTEM)).toEqual(LIS_TRIP);
  });

  it("QA L2: the demo's own form, each origin in member order, home where they said", () => {
    expect(
      read(
        "we're 2, flying JFK BOS into LIS wed apr 15, home mon apr 20 to JFK BOS. find flights that land around the same time",
      ),
    ).toEqual({
      kind: 'search',
      input: {
        destination: 'LIS',
        date: '2026-04-15',
        returnDate: '2026-04-20',
        travelers: [
          { member: 'mem_lis_dean', origin: 'JFK' },
          { member: 'mem_lis_dad', origin: 'BOS' },
        ],
      },
    });
    // flying home somewhere else: returnTo
    expect(
      read("we're 2, flying JFK BOS into LIS apr 15, home apr 20 to BOS BOS. find flights"),
    ).toMatchObject({
      input: {
        travelers: [
          { member: 'mem_lis_dean', origin: 'JFK', returnTo: 'BOS' },
          { member: 'mem_lis_dad', origin: 'BOS' },
        ],
      },
    });
  });

  it('QA L2: names with their airports, and cities said by name', () => {
    const want = {
      kind: 'search',
      input: {
        destination: 'LIS',
        date: '2026-04-15',
        returnDate: '2026-04-20',
        travelers: [
          { member: 'mem_lis_dean', origin: 'BOS' },
          { member: 'mem_lis_dad', origin: 'JFK' },
        ],
      },
    };
    expect(
      read('flights for dean from BOS and dad from JFK into lisbon apr 15, back apr 20'),
    ).toEqual(want);
    expect(read('flights for dean from bos and dad from new york to lisbon apr 15 to 20')).toEqual(
      want,
    );
    expect(read('find us flights from boston and new york to lisbon, apr 15 to 20')).toMatchObject({
      input: {
        travelers: [
          { member: 'mem_lis_dean', origin: 'BOS' },
          { member: 'mem_lis_dad', origin: 'JFK' },
        ],
      },
    });
    // QA L: no date home said: the trip's last day
    expect(read('find flights to lisbon from new york and from boston for apr 15')).toMatchObject({
      input: { date: '2026-04-15', returnDate: '2026-04-20' },
    });
    // one airport: everyone flies from it
    expect(read('find us flights from boston to lisbon apr 15')).toMatchObject({
      input: {
        travelers: [
          { member: 'mem_lis_dean', origin: 'BOS' },
          { member: 'mem_lis_dad', origin: 'BOS' },
        ],
      },
    });
  });

  it("who flies from where unclear: one question in the group's own names, never a guess", () => {
    const q =
      'who flies from where, and the dates? like "dean from BOS, dad from JFK, apr 15 to 20"';
    expect(whoFromQuestion(LIS_MEMBERS, LIS_TRIP)).toBe(q);
    for (const t of [
      'find us flights',
      "we're 3, flying JFK BOS ORD into LIS apr 15. find flights",
      'find flights from JFK BOS ORD to lisbon apr 15',
      'find flights for dean from narnia to lisbon apr 15',
    ])
      expect(read(t), t).toEqual({ kind: 'ask', text: q });
    expect(whoFromQuestion([LIS_MEMBERS[0]!], { start: '2026-04-28', end: '2026-05-02' })).toBe(
      'who flies from where, and the dates? like "dean from BOS, apr 28 to may 2"',
    );
  });

  it('never a search: money lines, booked flights, picking an option, chat about flying', () => {
    for (const t of [
      'i paid €600 for flights for dad, split with dean',
      'flights for dad were $640',
      'book option 1',
      'can you book the flights',
      'our flight is delayed',
      'when are we flying home to JFK?',
      'what time does dad land?',
      'dinner at the tasca, split',
      // review r1: a mention of flying or a flight is not an ask to search
      'dad is flying from boston to lisbon on apr 15, can you pick him up',
      "i'm flying from JFK into LIS apr 15, landing at 9am",
      'find me a pharmacy, dad is flying from boston to lisbon apr 15',
      'what are our options for dinner tonight? flights tomorrow are early',
      'thanks for sorting flights for everyone',
      'any options near the airport? our flight is at 7',
      'can you find a restaurant near belém, our flight leaves apr 20',
    ])
      expect(read(t), t).toBeUndefined();
  });
});

describe('T-593: the offline responder', () => {
  it('calls search_flights (read-only) for a fresh ask on a line that offers it', () => {
    const r = groupFlightsResponder.complete?.(
      request(
        "@trav we're 2, flying JFK BOS into LIS wed apr 15, home mon apr 20 to JFK BOS. find flights that land around the same time",
      ),
    );
    expect(r?.text).toBe('');
    expect(r?.toolCalls).toHaveLength(1);
    expect(r?.toolCalls[0]).toMatchObject({
      name: 'search_flights',
      input: { destination: 'LIS', date: '2026-04-15', returnDate: '2026-04-20' },
    });
  });

  it("a line without search_flights (bookings off) is not this responder's", () => {
    expect(
      groupFlightsResponder.complete?.(
        request('@trav find us flights from boston and new york to lisbon, apr 15 to 20', [
          'propose_booking',
        ]),
      ),
    ).toBeUndefined();
  });

  it('review r1: a line that mentions flying is left to the turn it was (no card, no question)', () => {
    for (const t of [
      '@trav dad is flying from boston to lisbon on apr 15, can you pick him up',
      "@trav i'm flying from JFK into LIS apr 15, landing at 9am",
      '@trav find me a pharmacy, dad is flying from boston to lisbon apr 15',
      '@trav what are our options for dinner tonight? flights tomorrow are early',
      '@trav thanks for sorting flights for everyone',
      '@trav any options near the airport? our flight is at 7',
      '@trav can you find a restaurant near belém, our flight leaves apr 20',
    ])
      expect(groupFlightsResponder.complete?.(request(t)), t).toBeUndefined();
  });

  it('the question goes back as text, with no tool call', () => {
    const r = groupFlightsResponder.complete?.(request('@trav find us flights'));
    expect(r?.toolCalls).toEqual([]);
    expect(r?.text).toMatch(/^who flies from where/);
  });
});
