/**
 * T-227 (D-057): the bookings switch. `TRAV_BOOKINGS=off` (the default on a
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
/** Verbs that ask Trav to act on inventory. Present tense only: "booked" / "got" are reports. */
const ACT =
  /\b(?:book|reserve|buy|purchase|order|get|grab|snag|score|secure|hold|find|search|look up|look for|check|price|compare)\b/i;
const THING =
  /\b(?:tickets?|tix|seats?|tables?|reservations?|rezzy|flights?|planes?|fares?|rooms?|hotels?|hostels?|airbnbs?|stays?|place to stay|somewhere to stay|apartments?|villas?|cabanas?|tours?|passes|guest ?list|bottle service|cars?|rental car|transfers?)\b/i;
/** "book it", "reserve that", "book option 2", "@trav book": book and reserve need no object. */
const BOOK_ALONE = /\b(?:book|reserve)\b/i;

/**
 * A message asking Trav to book, hold, buy or look up bookable inventory
 * ("get us tickets to X", "book a table", "find flights from NYC", "book
 * option 2"). Never a report of a booking already made ("we booked a table
 * for €80", "i paid €40 for the tickets"): that is an expense.
 */
export function isBookingAsk(text: string): boolean {
  const t = text.replace(/@trav\b/gi, ' ').trim();
  if (t.length === 0) return false;
  if (MONEY.test(t) && PAID.test(t)) return false;
  return BOOK_ALONE.test(t) || (ACT.test(t) && THING.test(t));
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
