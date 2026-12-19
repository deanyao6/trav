/**
 * T-227 (D-058): the bookings switch. `TRAV_BOOKINGS=off` (the default on a
 * live relay line) means Trav never books, holds, prices or shows inventory,
 * because every provider behind it is still a mock with fixture inventory.
 * On a real line Trav must never pretend.
 *
 * The loop routes booking-shaped input to one honest line, but the guarantee
 * is structural, here, in what `createTravRuntime` wires when the switch is off:
 *
 *  - `createRefusingExecutor`: the executor the approval handler gets. It
 *    never constructs the real `BookingExecutor` and never touches a
 *    provider; every `execute` writes `booking.refused_disabled` and returns
 *    `{ kind: 'refused', reason: 'bookings_disabled' }`.
 *  - `createRefusingProposals`: `propose`, `repropose` and
 *    `pickTicketOption` hold nothing and return the honest line
 *    (`unavailable` / `bookings_disabled`), audited. Reads and hold releases
 *    of cards from before the switch went off pass through.
 *  - `withBookingsOff`: the approval handler. A 👍, "yes", "not me" or an
 *    auto-approval on any card is refused (the card is closed, its hold
 *    released, audited); a decline still drops the card (it never spends).
 *    Roster changes never re-price, and the stuck-purchase resume never runs.
 *  - `refuseProviderBookings`: every provider's search, quote, hold, order
 *    and charge call answers `not_configured` without reaching the provider.
 *  - `BOOKING_TOOL_NAMES`: the tools the registry leaves out.
 *
 * Pure apart from the stores and scheduler it is handed. No network.
 */
import type {
  AuditEventInput,
  BookingProposal,
  Clock,
  GrantId,
  IdGenerator,
  OutboundMessage,
  ProposalId,
  Scheduler,
  Stores,
} from '@trav/core';
import { approval, TravError } from '@trav/core';
import type { AdapterError } from '@trav/adapters';
import type { ApprovalHandler } from '../approval/events.js';
import { BOOKINGS_OFF_CARD_TEXT, BOOKINGS_OFF_TEXT } from '../approval/text.js';
import type { BookingExecutor, ProviderRegistry } from './executor.js';
import { isDirectionsAsk } from '../places/directions.js';
import { rideAskOf } from '../rides/ask.js';
import type { ProposalService, ProposeResult } from './proposals.js';

export type BookingsMode = 'on' | 'off';

/** The chat tools a runtime with bookings off never registers: booking, card and inventory-search tools. */
export const BOOKING_TOOL_NAMES: ReadonlySet<string> = new Set([
  'propose_booking',
  'get_pending_proposals',
  'cancel_proposal',
  'search_events',
  'search_flights',
  'search_lodging',
]);

/** `TRAV_BOOKINGS`: `on`, `off`, or unset (undefined). Anything else is refused. */
export function parseBookingsEnv(raw: string | undefined): BookingsMode | undefined {
  if (raw === undefined || raw.trim().length === 0) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'on' || v === 'off') return v;
  throw new TravError('invalid_argument', 'TRAV_BOOKINGS must be on or off');
}

type Stage = 'propose' | 'pick' | 'repropose' | 'approval' | 'auto_approved' | 'execute';

const TRAV = { kind: 'trav', id: 'trav' } as const;

function refusedRow(
  stores: Stores,
  row: {
    readonly groupId: string;
    readonly tripId: string | null;
    readonly stage: Stage;
    readonly proposal?: BookingProposal;
    readonly extra?: Record<string, unknown>;
  },
): void {
  const input: AuditEventInput = {
    groupId: row.groupId,
    tripId: row.tripId,
    type: 'booking.refused_disabled',
    actor: TRAV,
    visibility: 'group',
    ...(row.proposal !== undefined
      ? { proposalId: row.proposal.proposalId, idempotencyKey: row.proposal.idempotencyKey }
      : {}),
    payload: { stage: row.stage, ...row.extra },
  };
  stores.group.audit.append(input);
}

// ---------- the executor ----------

/**
 * The executor of a runtime with bookings off: refuses every purchase, writes
 * `booking.refused_disabled`, never calls a provider. The approval handler
 * renders the refusal as `BOOKINGS_OFF_CARD_TEXT` and closes the card.
 */
export function createRefusingExecutor(deps: { readonly stores: Stores }): BookingExecutor {
  return {
    // A definition, never a call (A1b: the approval handler stays the only caller).
    async execute(proposalId: ProposalId, grantId: GrantId) {
      const proposal = deps.stores.group.bookings.getProposal(proposalId);
      if (proposal === undefined) {
        throw new TravError('grant_invalid', `proposal ${proposalId} not found`);
      }
      refusedRow(deps.stores, {
        groupId: proposal.groupId,
        tripId: proposal.tripId,
        stage: 'execute',
        proposal,
        extra: { grantId },
      });
      return { kind: 'refused', reason: 'bookings_disabled' } as const;
    },
  };
}

// ---------- the proposal service ----------

const OFF: Extract<ProposeResult, { kind: 'unavailable' }> = {
  kind: 'unavailable',
  reason: 'bookings_disabled',
  text: BOOKINGS_OFF_TEXT,
};

/**
 * Proposals with bookings off: nothing new is ever proposed, re-quoted or
 * picked (no hold, no card, no auto-buy); the answer is the honest line.
 * Reads of options cards and hold releases of older cards pass through.
 */
export function createRefusingProposals(
  real: ProposalService,
  deps: { readonly stores: Stores },
): ProposalService {
  return {
    async propose(input, ctx) {
      refusedRow(deps.stores, {
        groupId: ctx.groupId,
        tripId: ctx.tripId,
        stage: 'propose',
        extra: { kind: input.kind },
      });
      return OFF;
    },
    async repropose(previous) {
      refusedRow(deps.stores, {
        groupId: previous.groupId,
        tripId: previous.tripId,
        stage: 'repropose',
        proposal: previous,
      });
      return OFF;
    },
    async pickTicketOption(_planId, _index, pick) {
      const tripId = real.ticketChoice(_planId)?.tripId ?? null;
      refusedRow(deps.stores, { groupId: pick.groupId, tripId, stage: 'pick' });
      return OFF;
    },
    releaseHold: (proposal) => real.releaseHold(proposal),
    ticketChoice: (planId) => real.ticketChoice(planId),
    latestTicketChoice: (groupId) => real.latestTicketChoice(groupId),
  };
}

// ---------- the approval handler ----------

/**
 * The approval handler with bookings off. A decline still drops a card (it
 * never spends). Anything that would buy (👍, "yes", Approve, an
 * auto-approval) or re-price ("not me", a roster change) closes the card
 * instead: grant expired, hold released, expiry job cancelled, one
 * `booking.refused_disabled` row and one honest line. The card is no longer
 * pending, so a second 👍 on it finds nothing. The stuck-purchase resume
 * never runs (it would re-send receipts and ticket DMs).
 */
export function withBookingsOff(
  inner: ApprovalHandler,
  deps: {
    readonly stores: Stores;
    readonly clock: Clock;
    readonly ids: IdGenerator;
    readonly scheduler: Scheduler;
    readonly proposals: ProposalService;
  },
): ApprovalHandler {
  const { stores } = deps;

  function cardMessageIdOf(proposalId: ProposalId): string | undefined {
    const id = stores.group.audit
      .listByProposal(proposalId)
      .filter((e) => e.type === 'approval.requested')
      .at(-1)?.payload['cardMessageId'];
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  }

  async function close(
    proposalId: ProposalId | undefined,
    stage: Stage,
    extra: Record<string, unknown>,
    text: string,
  ): Promise<readonly OutboundMessage[]> {
    const proposal =
      proposalId === undefined ? undefined : stores.group.bookings.getProposal(proposalId);
    if (proposal === undefined) return [];
    refusedRow(stores, {
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      stage,
      proposal,
      extra,
    });
    if (proposal.status === 'pending') {
      const grant = stores.group.bookings.getGrantForProposal(proposal.proposalId);
      if (grant !== undefined && grant.status === 'pending') {
        stores.group.bookings.saveGrant(approval.expireGrant(grant, deps.clock.now()));
      }
      stores.group.bookings.updateProposal({ ...proposal, status: 'expired' });
      deps.scheduler.cancel(`proposal_expiry:${proposal.proposalId}`);
      await deps.proposals.releaseHold(proposal);
    }
    const replyTo = cardMessageIdOf(proposal.proposalId);
    return [
      {
        id: deps.ids.next('msg'),
        groupId: proposal.groupId,
        to: { kind: 'group' },
        text,
        ...(replyTo !== undefined ? { replyTo } : {}),
      },
    ];
  }

  return {
    async handle(event) {
      if (event.kind === 'decline') return inner.handle(event);
      return close(
        event.proposalId,
        'approval',
        { via: event.via, intent: event.kind, messageId: event.messageId },
        BOOKINGS_OFF_CARD_TEXT,
      );
    },
    async autoApproved(proposalId, sourceMessageId) {
      return close(proposalId, 'auto_approved', { messageId: sourceMessageId }, BOOKINGS_OFF_TEXT);
    },
    async rosterChanged() {
      return [];
    },
    async resumeIncomplete() {
      return [];
    },
  };
}

// ---------- providers ----------

/** Provider calls that search inventory, quote, hold, order or charge. */
const REFUSED_CALLS: Readonly<Record<keyof ProviderRegistry, ReadonlySet<string>>> = {
  tickets: new Set(['searchEvents', 'getOffers', 'hold', 'purchase']),
  flights: new Set(['search', 'getOffer', 'createOrder']),
  lodging: new Set(['search', 'recheckRate', 'book', 'messageProperty']),
  payments: new Set(['charge', 'refund']),
};

export const BOOKINGS_OFF_ERROR: AdapterError = {
  code: 'not_configured',
  message: 'bookings are off on this line (TRAV_BOOKINGS=off)',
  retryable: false,
};

function refuseCalls<T extends object>(adapter: T, refused: ReadonlySet<string>): T {
  return new Proxy(adapter, {
    get(target, key, receiver) {
      if (typeof key === 'string' && refused.has(key)) {
        return async () => ({ ok: false, error: BOOKINGS_OFF_ERROR });
      }
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

/**
 * The providers with bookings off: search, quote, hold, order and charge
 * answer `not_configured` without reaching the provider; reads of what was
 * bought before (an order, a ticket) pass through.
 */
export function refuseProviderBookings(providers: ProviderRegistry): ProviderRegistry {
  return {
    tickets: refuseCalls(providers.tickets, REFUSED_CALLS.tickets),
    flights: refuseCalls(providers.flights, REFUSED_CALLS.flights),
    lodging: refuseCalls(providers.lodging, REFUSED_CALLS.lodging),
    payments: refuseCalls(providers.payments, REFUSED_CALLS.payments),
  };
}

// ---------- reading the chat ----------

/** Money said in the message (an amount with a currency mark or word). */
const MONEY = /[€$£]\s?\d|\d\s?(?:[€$£]|euros?\b|eur\b|usd\b|dollars?\b|bucks\b|quid\b|pounds?\b)/i;
/** A payment already made: the expense path's, never a booking ask. */
const PAID = /\b(?:paid|spent|covered|fronted|split|cost|came to|was|were)\b/i;
/**
 * T-227 r2 #2: a bare number said as a price, not a headcount: "dinner was
 * 84", "120 for the rental car", "23 each", "50 total". "the 5 of us", "6
 * tickets" and "a table for 6" are headcounts and never match.
 */
const BARE_AMOUNTS: readonly RegExp[] = [
  /\b(?:was|were|paid|cost|costs|came to|spent|total(?: was| is)?|it's|its)\s+\d+(?:[.,]\d{1,2})?\b(?!\s*(?:of us|people|ppl|tickets?|tix|seats?|nights?|am|pm|:))/i,
  /\b\d+(?:[.,]\d{1,2})?\s+(?:each|total|in total|all in|apiece|a head|per person|pp|for (?:the|a|an|our|my|his|her|their|dinner|lunch|breakfast|brunch|drinks|coffee|groceries|gas|petrol|parking|tickets|taxi|uber|cab|train|bus|car|museum|tour)\b)/i,
];
/** "put it on the tab", "add that", "log it": the ask is the tab's, never a booking. */
const TAB_CUE =
  /\b(?:on|to) the tab\b|\b(?:log|add|put|stick|throw)\s+(?:it|that|this|them)\b|\bsplit (?:it|that|this)\b/i;
/** An ask to buy that opens the message ("get us 5 tickets, €20 each"): a price in it is the asker's guess. */
const ASK_OPENS =
  /^(?:(?:hey|ok|okay|yo|pls|please|can you|could you|can u|would you|will you)[\s,]+)*(?:get|grab|snag|buy|purchase|order|score|secure|sort|find|hold)\b/i;
/** Verbs that ask Trav to act on inventory. Present tense only: "booked" / "got" are reports. */
const ACT =
  /\b(?:book|reserve|buy|purchase|order|get|grab|snag|score|secure|sort|hold|find|search|look up|look for|check|price|compare)\b/i;
const THING =
  /\b(?:tickets?|tix|seats?|tables?|reservations?|rezzy|flights?|planes?|fares?|rooms?|hotels?|hostels?|airbnbs?|stays?|place to stay|somewhere to stay|apartments?|villas?|cabanas?|tours?|passes|guest ?list|bottle service|cars?|rental car|transfers?)\b/i;
/** "book it", "reserve that", "book option 2", "@trav book": book and reserve need no object. */
const BOOK_ALONE = /\b(?:book|reserve)\b/i;
/** T-227 r2 #5: "snag us 5", "grab me one", "get the 6 of us in": a buy for people, no noun needed. */
const BUY_FOR_US =
  /\b(?:get|grab|snag|buy|score|secure|sort)\s+(?:us|me|the \d+ of us|all of us|everyone)\s+(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|some)\b/i;

/**
 * T-323 r2: inside a way-there clause, an ask to buy: "book" / "reserve", a
 * buy for people ("get us 4"), or an act verb right before the thing ("find
 * us a table", "get a rental car"). The words between the verb and the thing
 * are never a preposition or a possessive, so "get to the car rental" and
 * "get to the airport for our flight" are not buys.
 */
const IN_CLAUSE_BUY = new RegExp(
  `\\b(?:book|reserve|buy|purchase|order|get|grab|snag|score|secure|sort|hold|find|search for|look for|price|compare|arrange|make)\\s+(?:(?!(?:to|from|there|into|at|for|our|my|your|their|his|her|we|in|on|near|by|with|the way)\\b)[\\w']+\\s+){0,3}${THING.source}`,
  'i',
);

/**
 * T-323 r3: a clause that only says what they already hold: "we have tickets",
 * "we already have our tickets", "we've got a table at 9", "our seats are in
 * section 4". Never a negated or still-to-do one ("we have no tickets", "we
 * have tickets to get", "our tickets are not bought yet"), and never one with
 * an act verb in it ("we have tickets get henry one too").
 */
const HELD_START =
  /^(?:(?:we|i)(?:'ve| have| already have|'ve already got|'ve got| already got| got| have got)\b|(?:our|my)\b.*\b(?:are|is)\b)/i;
const HELD_DOUBT =
  /\b(?:no|not|none|yet|still|need|needs|want|wants|missing)\b|n't\b|\bto (?:get|buy|book|grab|find|order|pay)\b/i;
const ACT_WORD =
  /\b(?:book|reserve|buy|purchase|order|get|grab|snag|score|secure|sort|hold|find|search|look|price|compare|arrange|make|sign|put|lock|cop|pay|hook|set|add|need|want|send|call)\b/i;

function isHeldClause(c: string): boolean {
  if (!HELD_START.test(c) || HELD_DOUBT.test(c)) return false;
  const rest = c.replace(HELD_START, ' ');
  return !ACT_WORD.test(rest);
}

/** A clause that adds nothing ("thanks", "pls", "lol"). */
const EMPTY_CLAUSE = /^(?:thanks|thank you|thx|ty|pls|please|lol|haha|ok|okay|guys|y'all|all)?$/i;

/**
 * T-323 r3: where a line splits into clauses: sentence punctuation and commas,
 * a whitespace-bounded joiner (and, n, &, +, then, plus, also, but), and just
 * before a run-on held clause ("… stadium we have tickets").
 */
const CLAUSE_SPLIT =
  /[?.!;,\n]+|\s+(?:and|n|&|\+|then|plus|also|but)\s+|\s+(?=(?:we|i) (?:have|'ve|already have|already got)\b)/iu;

/** An act verb with a person as its object ("get us", "sign me", "put everyone"): an ask to do something for them. */
const ACT_FOR_PEOPLE =
  /\b(?:book|reserve|buy|purchase|order|get|grab|snag|score|secure|sort|hold|find|sign|put|lock|cop|pay|hook|set|add|line|send)\s+(?:us|me|everyone|everybody|all of us|the (?:\w+ )?of us)\b/i;

/**
 * T-323 r3: every bookable thing in a way-there clause is the destination or
 * something of theirs: right after "to / from / at" (with an optional "the")
 * or after "our / my". Anything else ("get us on the 7am flight", "a table for
 * 8") is read as something to buy.
 */
function thingsAreDestinations(c: string): boolean {
  const re = new RegExp(THING.source, 'gi');
  for (let m = re.exec(c); m !== null; m = re.exec(c)) {
    const before = c.slice(0, m.index).trim().toLowerCase().split(/\s+/u).slice(-2);
    const last = before[before.length - 1] ?? '';
    const prev = before[before.length - 2] ?? '';
    const dest =
      /^(?:to|from|at|our|my)$/u.test(last) || (last === 'the' && /^(?:to|from|at)$/u.test(prev));
    if (!dest) return false;
  }
  return true;
}

/**
 * T-323: a question about the way somewhere, how far or how long
 * (`isDirectionsAsk`, T-254), or a whole-line ride question that is not an
 * ask to act (`rideAskOf`, T-253: a fare, the way there, getting around, an
 * app or taxi question).
 */
function isWayThereClause(c: string): boolean {
  if (isDirectionsAsk(c)) return true;
  const ride = rideAskOf(c);
  return ride !== undefined && ride.kind !== 'ride_action';
}

/**
 * T-323 r3 (QA Q21): the line is nothing but a way-there question. Split
 * into clauses (`CLAUSE_SPLIT`); then at least one clause is a way-there
 * question whose bookable things are all destinations or theirs and which asks
 * nothing for anyone, and every other clause says what they already hold or
 * nothing. Anything else, or any doubt, and the line is decided exactly as
 * before T-323 (readers included).
 */
function onlyWayThere(t: string): boolean {
  const clauses = t
    .split(CLAUSE_SPLIT)
    .map((c) => (c ?? '').trim())
    .filter((c) => !EMPTY_CLAUSE.test(c));
  let wayThere = false;
  for (const c of clauses) {
    if (BOOK_ALONE.test(c) || BUY_FOR_US.test(c) || IN_CLAUSE_BUY.test(c)) return false;
    if (ACT_FOR_PEOPLE.test(c)) return false;
    if (isWayThereClause(c) && thingsAreDestinations(c)) wayThere = true;
    else if (!isHeldClause(c)) return false;
  }
  return wayThere;
}

/** What else recognises a booking ask (the deterministic readers the loop already has). */
export interface BookingAskReaders {
  /** `parseBookingRequest` over the venue index ("razzmatazz for the 5 of us"). */
  readonly venueAsk?: (text: string) => boolean;
  /** `parseTicketForMe` ("can i get one too"). */
  readonly ticketForMe?: (text: string) => boolean;
}

/**
 * The message states a price ("€120 for the rental car", "dinner was 84",
 * "got the train tickets, 23 each"), and no present-tense "book" / "reserve"
 * asks Trav to act on it. Such a message is the expense reader's, bookings
 * on or off (T-227 r2 #2).
 */
export function statesPrice(text: string): boolean {
  const t = text.replace(/@trav\b/gi, ' ').trim();
  if (t.length === 0) return false;
  if (MONEY.test(t) && PAID.test(t)) return true;
  if (BOOK_ALONE.test(t)) return false;
  if (TAB_CUE.test(t)) return true;
  const amount = MONEY.test(t) || BARE_AMOUNTS.some((re) => re.test(t));
  return amount && !ASK_OPENS.test(t);
}

/**
 * A message asking Trav to book, hold, buy or look up bookable inventory
 * ("get us tickets to X", "book a table", "find flights from NYC", "book
 * option 2", "can i get one too", "razzmatazz for the 5 of us"). Never a
 * report of a booking already made or a price to log ("we booked a table
 * for €80", "i paid €40 for the tickets", "€120 for the rental car, get it
 * on the tab"): that is an expense.
 */
export function isBookingAsk(text: string, readers: BookingAskReaders = {}): boolean {
  const t = text.replace(/@trav\b/gi, ' ').trim();
  if (t.length === 0) return false;
  if (statesPrice(t)) return false;
  const asBefore =
    BOOK_ALONE.test(t) ||
    (ACT.test(t) && THING.test(t)) ||
    BUY_FOR_US.test(t) ||
    readers.ticketForMe?.(text) === true ||
    readers.venueAsk?.(text) === true;
  // T-323 (QA Q21): a line that is only a way-there, distance or ride question ("how do
  // we get to chalk sound from the hotel?", "how do we get to the airport for our flight",
  // "how do we get to the stadium, we have tickets") asks for no booking: the stay, car or
  // held ticket in it is where they are going or what they have, not inventory. Anything
  // else in the line keeps the decision it had before (readers included).
  return asBefore && !onlyWayThere(t);
}

/**
 * Asks for ideas ("what should we do tonight", "where should we eat", "any
 * good bars"), beyond what `parseSuggestAsk` reads as a catalog ask: with
 * bookings off there is no catalog, so the clubs and party asks it leaves to
 * the booking flow are ideas asks too.
 */
const IDEAS =
  /\b(?:what (?:should|can|could|do) we do|what to do|things to do|something to do|stuff to do|anything (?:fun|good) to do|where (?:should|can|could|do) we (?:go|eat|drink|head)|where to (?:go|eat|drink)|ideas?|recs?|recommend\w*|suggest\w*|suggestions?|any (?:good|decent|nice|cheap|fun|cool) (?:spots?|places?|bars?|restaurants?|clubs?|food))\b/i;

export function isIdeasAsk(text: string): boolean {
  const t = text.replace(/@trav\b/gi, ' ').trim();
  return t.length > 0 && t.length <= 200 && IDEAS.test(t) && !(MONEY.test(t) && PAID.test(t));
}
