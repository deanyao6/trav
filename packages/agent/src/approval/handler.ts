/**
 * ApprovalHandler (T-030; ARCHITECTURE Flow 2 steps 2–4; SAFETY §2.1, §2.5;
 * VOICE §6). Every approval input (👍/👎 tapback, Approve/Decline/Not-me
 * button, "yes"/"nah"/"not me") reaches `handle` as one `ApprovalEvent`, and
 * this module is the ONLY caller of `BookingExecutor.execute`.
 *
 * `handle(event)`, in order:
 *  1. the proposal must be pending (else `approval.invalid_attempt{not_pending}`,
 *     silence); the sender is resolved from the channel `senderId` only
 *     (guests, minors, non-members ⇒ `approval.invalid_attempt{cause}`, silence)
 *  2. approve: the activity roster is the source of truth for quantity and
 *     payers, so a roster that no longer matches the proposal, or a
 *     `checkProposalConsistency` problem (`empty_roster`, …), invalidates the
 *     grant (`approval.invalidated{payers_changed}`), supersedes the proposal
 *     and re-prices it for the current party; nothing executes. Otherwise
 *     `approval.applyApproval` decides: `ignored` ⇒ `approval.invalid_attempt`
 *     (a 👍 from someone outside `decision.requiredApprovers` is ignored
 *     silently; a second 👍 is `already_granted`); `accepted` ⇒
 *     `approval.granted{complete}`; `each_payer` waits for every approver;
 *     a complete grant ⇒ `executor.execute` exactly once (in-flight set +
 *     proposal status), then the receipt card (group) and ticket DMs are
 *     rendered FROM the audit log and stores (`render/receipt.ts`). A charge
 *     that failed after the provider purchase (`failed{resumable}`) leaves the
 *     card live with its complete grant: the next required approver's Approve
 *     re-runs `execute` (same key ⇒ same order). An executor that throws after
 *     `booking.completed` is retried once (the duplicate path fills in the
 *     expense and tickets); still stuck ⇒ "the booking stands", and the next @
 *     (`resumeIncomplete`) finishes it
 *  3. decline: a required approver, the requester or a lead ⇒ `rejectGrant`,
 *     `approval.rejected`, hold released, one line; anyone else ⇒ ignored
 *  4. not me: a charged member is marked out on the roster (no reason text),
 *     the grant is invalidated, the proposal superseded (`proposal.superseded`)
 *     and re-proposed for the rest (VOICE §6.2); the old card's 👍/👎 are dead,
 *     and a "not me" on it follows `supersededBy` to the live card
 *  5. expiry: an approval that arrives after `grant.expiresAt` (or a `refused:
 *     expired` from the executor) expires the proposal here, posts the one
 *     VOICE §6.4 line and cancels the `proposal_expiry` job, so the line is
 *     posted exactly once either way
 *
 * `rosterChanged(notice)`: the newest pending proposal for the activity whose
 * party no longer matches the roster is invalidated, superseded and re-priced
 * (a proposal whose purchase is in flight is left to the executor's own
 * re-check); a member who joins after a confirmed booking is offered a
 * separate add-on ticket (`rosterMode: 'add_on'`), never a re-buy for the others.
 *
 * Nothing here executes except a complete grant from a 👍 on a pending card
 * (`approve`) or the loop's `autoApproved` hand-off for the requester's own
 * ask. A re-quote after "not me", a roster change or a price change, and a
 * late joiner's add-on, always come back as a card that needs a 👍
 * (`ProposeContext.requireConfirmation`); should one ever come back
 * `auto_approved` anyway, it is refused and nothing is bought (D-019 §3).
 *
 * Every message leaves through the loop's send path (voice lint, screen,
 * lanes); this module only builds `Outbound`s. At most one group message per
 * turn (VOICE §3.7), plus the ticket DMs.
 */
import type {
  Activity,
  ApprovalGrant,
  ApprovalSignature,
  AuditEventInput,
  AuditEventId,
  Booking,
  BookingProposal,
  Clock,
  Expense,
  GrantId,
  GrantInvalidationCause,
  Group,
  IdGenerator,
  IsoDateTime,
  Member,
  MemberId,
  MessageId,
  Outbound,
  OutboundMessage,
  PolicyDecision,
  ProposalId,
  Scheduler,
  Stores,
  Trip,
  TripId,
} from '@trav/core';
import { approval, formatMoney, isReaction, money, safety, TravError } from '@trav/core';
import type { BookingExecutor, ExecuteResult } from '../booking/executor.js';
import {
  bookedAttendees,
  expiryJobId,
  nightOf,
  PROPOSAL_ACTIONS,
  proposalExpiresAt,
  proposalMessage,
  bookingHeadline,
  shortEventName,
  type ProposalService,
  type ProposeResult,
} from '../booking/proposals.js';
import { sanitizeInline } from '../context/groupContext.js';
import { renderBookingProposal } from '../render/bookingProposal.js';
import { possessive, type RenderContext } from '../render/common.js';
import { renderReceipt } from '../render/receipt.js';
import { renderTicket } from '../render/ticket.js';
import {
  bookingParty,
  renderAttendanceLine,
  rosterDiverged,
  rosterLabel,
  rosterOf,
  setAttendance,
} from '../roster/index.js';
import { payerRuleFor } from '../booking/payers.js';
import { holdTicket, type DmHold } from '../booking/heldTickets.js';
import {
  followSupersededBy,
  type ApprovalEvent,
  type ApprovalHandler,
  type RosterChangeNotice,
} from './events.js';
import { BOOKINGS_OFF_CARD_TEXT, TURN_FAILED_AFTER_PURCHASE_TEXT } from './text.js';

export interface ApprovalHandlerDeps {
  readonly stores: Stores;
  readonly executor: BookingExecutor;
  readonly proposals: ProposalService;
  readonly scheduler: Scheduler;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /**
   * T-188 r1 #1: members Trav can't DM right now (opted out). Their ticket DM
   * is held (`booking/heldTickets.ts`), not sent, and the receipt says so.
   */
  readonly dmHold?: DmHold;
}

/** VOICE §6.4: the one line at expiry. The scheduled job (`loop.ts`) posts the same text. */
export function proposalExpiredText(description: string, kind?: BookingProposal['kind']): string {
  return `${bookingHeadline({ description, kind })} proposal expired, no charge. @ me if you still want it`;
}

/** VOICE §4.10: two lines, no emoji, says money did not move and what happens next. */
export function bookingFailedText(
  description: string,
  retriable: boolean,
  kind?: BookingProposal['kind'],
): string {
  const head = `couldn't book ${bookingHeadline({ description, kind })}. no charge went through`;
  if (retriable) return `${head}\n@ me again in a few and i'll retry`;
  return kind === 'flight'
    ? `${head}\n@ me and i'll search flights again`
    : `${head}\n@ me if you want to try another night or another place`;
}

/**
 * VOICE §4.10 for a charge that failed after the provider purchase: the card
 * was not charged and nothing is booked, and the card stays live (the grant
 * is kept), so approving it again retries under the same key. A policy
 * auto-approved ask has no card: the requester's "yes" retries it.
 */
export function chargeFailedText(
  description: string,
  hasCard = true,
  kind?: BookingProposal['kind'],
): string {
  const head = `couldn't charge the card for ${bookingHeadline({ description, kind })}. no charge went through, nothing's booked yet`;
  return hasCard
    ? `${head}\ntap Approve again in a few and i'll retry`
    : `${head}\nsay yes in a few and i'll retry`;
}

/**
 * VOICE §4.10 for a group flight set where some orders landed and the rest
 * did not (T-074): whose order failed (and whether that is certainly no
 * charge), who was never sent because Trav stopped there, what's next. Names
 * are already lists ("Chase", "Piotr, Arjun").
 */
export function partialFlightsText(input: {
  readonly failed: string;
  readonly failedCount: number;
  readonly notSent: string;
  readonly notSentCount: number;
  readonly errorCode: string;
}): string {
  // A definite refusal books and charges nothing; an outage or timeout may
  // have landed at the airline, so Trav never promises "no charge" for it.
  const unsure = input.errorCode === 'provider_unavailable';
  const flight =
    input.failedCount === 1 ? `${possessive(input.failed)} flight` : `flights for ${input.failed}`;
  const lines = [
    unsure
      ? `${flight} didn't confirm, so check with the airline before rebooking`
      : `${flight} didn't go through, so ${input.failedCount === 1 ? "it's" : "they're"} not booked and not charged`,
  ];
  if (input.notSentCount > 0) {
    lines.push(
      input.notSentCount === 1
        ? `i stopped there: ${input.notSent} wasn't booked, nothing charged for them`
        : `i stopped there: ${input.notSent} weren't booked, nothing charged for them`,
    );
  }
  lines.push("@ me and i'll look again");
  return lines.join('\n');
}

/** Each traveler paid their own fare: no ledger expense belongs to the booking (D-040). */
function perPerson(booking: Pick<Booking, 'paidBy'>): boolean {
  return booking.paidBy.kind === 'per_person_cards';
}

export const EXECUTOR_REFUSED_TEXT =
  "couldn't complete that one. no charge went through\n@ me again and i'll re-quote";

type InvalidCause =
  | 'not_member'
  | 'guest'
  | 'minor'
  | 'not_required_approver'
  | 'not_attendee'
  | 'claimed_for_other'
  | 'expired'
  | 'already_granted'
  | 'not_pending';

/** Everything `handle` needs about one pending proposal, loaded once per event. */
interface Loaded {
  readonly proposal: BookingProposal;
  readonly group: Group;
  readonly trip: Trip;
  readonly members: readonly Member[];
  readonly activity: Activity | null;
  readonly decision: PolicyDecision;
  readonly grant: ApprovalGrant;
  readonly now: IsoDateTime;
}

/** How often the "booking stands, receipt pending" line may repeat for one stuck booking. */
const STUCK_LINE_EVERY_MS = 30 * 60 * 1000;

/** Consistency problems that mean "who is on this changed" (SAFETY §2.1 invalidation rule). */
const ROSTER_PROBLEMS: readonly string[] = [
  'empty_roster',
  'quantity_not_roster',
  'attendee_marked_out',
  'payers_not_attendees',
];

export function createApprovalHandler(deps: ApprovalHandlerDeps): ApprovalHandler {
  const { stores, executor, proposals, scheduler, clock, ids } = deps;
  const group = stores.group;
  /** Proposals whose executor call is running: a second 👍 in the same window is `not_pending`. */
  const inFlight = new Set<ProposalId>();

  // ---------- helpers ----------

  function audit(input: AuditEventInput): AuditEventId {
    return group.audit.append(input).id;
  }

  function text(groupId: string, body: string): OutboundMessage {
    return { id: ids.next('msg'), groupId, to: { kind: 'group' }, text: body };
  }

  /** The group message that carried the proposal card (`approval.requested.cardMessageId`), if one was posted. */
  function cardMessageIdOf(proposalId: ProposalId): MessageId | undefined {
    const requested = group.audit
      .listByProposal(proposalId)
      .filter((e) => e.type === 'approval.requested')
      .at(-1);
    const id = requested?.payload['cardMessageId'];
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  }

  /**
   * A line that ends a card (failed, refused, expired, dropped) quote-replies
   * it, so a channel that threads replies (the simulator) can show the card
   * as resolved instead of leaving live buttons on it (T-019-b review).
   */
  function terminalLine(proposal: BookingProposal, body: string): OutboundMessage {
    const replyTo = cardMessageIdOf(proposal.proposalId);
    return { ...text(proposal.groupId, body), ...(replyTo !== undefined ? { replyTo } : {}) };
  }

  function nameOf(members: readonly Member[], id: MemberId): string {
    return sanitizeInline(members.find((m) => m.memberId === id)?.displayName ?? id, 40);
  }

  function names(members: readonly Member[], ids_: readonly MemberId[]): string {
    const order = members.map((m) => m.memberId);
    const wanted = new Set(ids_);
    return order
      .filter((id) => wanted.has(id))
      .map((id) => nameOf(members, id))
      .join(', ');
  }

  function load(proposalId: ProposalId, now: IsoDateTime): Loaded | undefined {
    const proposal = group.bookings.getProposal(proposalId);
    if (proposal === undefined) return undefined;
    const grp = group.groups.get(proposal.groupId);
    const trip = group.trips.get(proposal.tripId);
    if (grp === undefined || trip === undefined) return undefined;
    const decision = group.bookings.getDecision(proposalId)?.decision;
    const grant = group.bookings.getGrantForProposal(proposalId);
    if (decision === undefined || grant === undefined) {
      throw new TravError(
        'invariant_violation',
        `proposal ${proposalId} has no decision or grant`,
        {
          proposalId,
        },
      );
    }
    return {
      proposal,
      group: grp,
      trip,
      members: group.members.listByGroup(proposal.groupId),
      activity:
        proposal.activityId === undefined
          ? null
          : (group.trips.getActivity(proposal.activityId) ?? null),
      decision,
      grant,
      now,
    };
  }

  function invalidAttempt(
    proposal: BookingProposal,
    event: ApprovalEvent,
    cause: InvalidCause,
    sender: Member | undefined,
    extra: Record<string, unknown> = {},
  ): void {
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'approval.invalid_attempt',
      actor:
        sender === undefined
          ? { kind: 'trav', id: 'trav' }
          : { kind: 'member', id: sender.memberId },
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: {
        senderId: event.senderId,
        cause,
        messageId: event.messageId,
        via: event.via,
        intent: event.kind,
        ...extra,
      },
    });
  }

  function signature(event: ApprovalEvent, member: Member): ApprovalSignature {
    return {
      memberId: member.memberId,
      senderId: event.senderId,
      via: event.via,
      messageId: event.messageId,
      at: event.at,
    };
  }

  /** VOICE §6.4: the job runs at the shorter of the grant TTL and the provider hold. */
  function scheduleExpiry(
    proposal: BookingProposal,
    decision: PolicyDecision,
    groupId: string,
  ): IsoDateTime | undefined {
    const expiresAt = proposalExpiresAt(decision, proposal);
    if (expiresAt === undefined) return undefined;
    scheduler.schedule({
      jobId: expiryJobId(proposal.proposalId),
      groupId,
      tripId: proposal.tripId,
      kind: 'proposal_expiry',
      runAt: expiresAt,
      payload: { proposalId: proposal.proposalId },
    });
    return expiresAt;
  }

  function setStatus(proposalId: ProposalId, status: BookingProposal['status']): void {
    const current = group.bookings.getProposal(proposalId);
    if (current === undefined || current.status === status) return;
    group.bookings.updateProposal({ ...current, status });
  }

  // ---------- the roster is the source of truth (SAFETY §2.5) ----------

  interface Divergence {
    readonly cause: GrantInvalidationCause;
    readonly attendees: readonly MemberId[];
    readonly problems: readonly string[];
  }

  /**
   * Quantity, attendees and payers must still equal the roster's `in` members
   * (minus anyone already holding a ticket). Runs `checkProposalConsistency`
   * on that party too, so an empty roster blocks the purchase here even if
   * the roster rows changed without a notice (e.g. via the `set_attendance`
   * tool).
   */
  function divergence(ctx: Loaded): Divergence | undefined {
    const { proposal, trip, activity, members, now } = ctx;
    if (activity === null) return undefined;
    const roster = rosterOf(group.trips, activity.activityId, members, now);
    const booked = bookedAttendees(group, trip, activity.activityId);
    const rule = payerRuleFor(proposal, trip, members, now);
    const party = bookingParty(roster, booked, rule);
    const check = approval.checkProposalConsistency(
      proposal,
      trip,
      activity,
      { ...roster, inMemberIds: party.attendees },
      members,
      now,
    );
    if (!check.ok) {
      const rosterish = check.problems.some((p) => ROSTER_PROBLEMS.includes(p));
      const cause: GrantInvalidationCause =
        !rosterish && check.problems.includes('attendee_not_member')
          ? 'member_inactive'
          : 'payers_changed';
      return { cause, attendees: party.attendees, problems: check.problems };
    }
    if (rosterDiverged(roster, proposal, booked, rule)) {
      return { cause: 'payers_changed', attendees: party.attendees, problems: [] };
    }
    return undefined;
  }

  // ---------- supersede + re-propose (not me, roster change, re-price) ----------

  async function supersede(
    ctx: Loaded,
    cause: GrantInvalidationCause,
    attendees: readonly MemberId[],
    by: { readonly memberId?: MemberId; readonly messageId: MessageId; readonly why: string },
    problems: readonly string[] = [],
  ): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    const actor =
      by.memberId === undefined
        ? ({ kind: 'trav', id: 'trav' } as const)
        : ({ kind: 'member', id: by.memberId } as const);
    const fresh = group.bookings.getGrantForProposal(proposal.proposalId) ?? ctx.grant;
    if (fresh.status === 'pending' || fresh.status === 'complete') {
      const invalidated = approval.invalidateGrant(fresh, cause);
      group.bookings.saveGrant(invalidated);
      const input = approval.invalidatedAuditInput(invalidated, proposal, actor);
      audit({
        ...input,
        payload: {
          ...input.payload,
          messageId: by.messageId,
          ...(problems.length > 0 ? { problems } : {}),
        },
      });
    }
    group.bookings.updateProposal({ ...proposal, status: 'superseded' });
    scheduler.cancel(expiryJobId(proposal.proposalId));
    await proposals.releaseHold(proposal);

    const res = await proposals.repropose(proposal, attendees, by.messageId);
    const next =
      res.kind === 'proposal' || res.kind === 'auto_approved' ? res.proposal.proposalId : null;
    if (next !== null) {
      group.bookings.updateProposal({ ...proposal, status: 'superseded', supersededBy: next });
    }
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'proposal.superseded',
      actor,
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: { cause, why: by.why, supersededBy: next, messageId: by.messageId },
    });
    return renderProposeResult(res, proposal.groupId, ctx.now);
  }

  /**
   * The outbound for a `ProposeResult` the handler itself asked for (a
   * re-quote or an add-on): the card, a clarifying question, or the refusal
   * line. Never a purchase: an `auto_approved` result here means the
   * proposal service ignored `requireConfirmation`, and it is refused.
   */
  async function renderProposeResult(
    res: ProposeResult,
    groupId: string,
    now: IsoDateTime,
  ): Promise<readonly Outbound[]> {
    switch (res.kind) {
      case 'proposal':
        scheduleExpiry(res.proposal, res.decision, groupId);
        return [proposalMessage(res, groupId)];
      case 'auto_approved': {
        const ctx = load(res.proposal.proposalId, now);
        if (ctx === undefined) return [text(groupId, EXECUTOR_REFUSED_TEXT)];
        return refuseUnasked(ctx, res.proposal.sourceMessageId);
      }
      case 'clarify':
        return [text(groupId, res.question)];
      case 'ticket_options': {
        // Never for a re-quote (`requireConfirmation` skips options); posted as is.
        const msg = text(groupId, res.text);
        return [{ ...msg, card: res.card }];
      }
      case 'denied':
      case 'duplicate':
      case 'pending_exists':
      case 'unavailable':
        return [text(groupId, res.text)];
    }
  }

  /**
   * D-019 §3 / SAFETY §2.1: only the requester's own ask may auto-execute,
   * and only through `autoApproved`. A synthetic complete grant on a card
   * nobody asked for is invalidated (the handler's rule, recorded as a policy
   * change), the proposal failed, the hold released, and one truthful line
   * goes out. `executor.execute` is never reached.
   */
  async function refuseUnasked(ctx: Loaded, messageId: MessageId): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    const grant = group.bookings.getGrantForProposal(proposal.proposalId) ?? ctx.grant;
    if (grant.status === 'pending' || grant.status === 'complete') {
      const invalidated = approval.invalidateGrant(grant, 'policy_changed');
      group.bookings.saveGrant(invalidated);
      const input = approval.invalidatedAuditInput(invalidated, proposal, {
        kind: 'trav',
        id: 'trav',
      });
      audit({
        ...input,
        payload: { ...input.payload, why: 'auto_approved_without_ask', messageId },
      });
    }
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'booking.failed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: {
        errorCode: 'auto_approved_without_ask',
        retriable: true,
        stage: 'propose',
        moneyMoved: false,
        messageId,
      },
    });
    setStatus(proposal.proposalId, 'failed');
    scheduler.cancel(expiryJobId(proposal.proposalId));
    await proposals.releaseHold(proposal);
    return [terminalLine(proposal, EXECUTOR_REFUSED_TEXT)];
  }

  // ---------- expiry (VOICE §6.4: exactly one line) ----------

  async function expire(ctx: Loaded, grant: ApprovalGrant): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    group.bookings.saveGrant(grant.status === 'expired' ? grant : { ...grant, status: 'expired' });
    group.bookings.updateProposal({ ...proposal, status: 'expired' });
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'approval.expired',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: { expiresAt: grant.expiresAt },
    });
    scheduler.cancel(expiryJobId(proposal.proposalId));
    await proposals.releaseHold(proposal);
    return [terminalLine(proposal, proposalExpiredText(proposal.description, proposal.kind))];
  }

  // ---------- THE executor call ----------

  /** The one `executor.execute` call site in this module (A1b): a fresh purchase or a retry of a landed one. */
  function runExecutor(proposalId: ProposalId, grantId: GrantId): Promise<ExecuteResult> {
    return executor.execute(proposalId, grantId);
  }

  /**
   * Exactly one `executor.execute` per complete grant. If the executor
   * throws, the audit log decides what to say: a `booking.completed` for this
   * proposal written since the call started means money moved, so the
   * proposal is marked completed, the grant consumed, and the line is the
   * loop's "the charge went through" text, never "no charge went through".
   */
  async function execute(ctx: Loaded, messageId: MessageId): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    const grant = group.bookings.getGrantForProposal(proposal.proposalId) ?? ctx.grant;
    inFlight.add(proposal.proposalId);
    const auditBefore = new Set(
      group.audit.listByProposal(proposal.proposalId).map((event) => event.id),
    );
    let result: ExecuteResult;
    try {
      result = await runExecutor(proposal.proposalId, grant.grantId);
    } catch (e) {
      const code = e instanceof TravError ? e.code : 'failed';
      const bought = group.audit
        .listByProposal(proposal.proposalId)
        .some((event) => !auditBefore.has(event.id) && event.type === 'booking.completed');
      audit({
        groupId: proposal.groupId,
        tripId: proposal.tripId,
        type: 'booking.failed',
        actor: { kind: 'trav', id: 'trav' },
        visibility: 'group',
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        payload: {
          errorCode: code,
          retriable: !bought,
          stage: 'execute',
          moneyMoved: bought,
          messageId,
        },
      });
      scheduler.cancel(expiryJobId(proposal.proposalId));
      if (!bought) {
        setStatus(proposal.proposalId, 'failed');
        inFlight.delete(proposal.proposalId);
        return [
          terminalLine(proposal, bookingFailedText(proposal.description, true, proposal.kind)),
        ];
      }
      // The purchase stands: the proposal is done and its grant is spent,
      // whatever the executor managed to write after the charge. One retry
      // right away (the executor's duplicate path fills in a missing expense
      // or missing tickets); if that lands, the receipt and DMs go out as if
      // nothing happened, else the line says the booking stands and the next
      // @ finishes it (`resumeIncomplete`).
      setStatus(proposal.proposalId, 'completed');
      const latest = group.bookings.getGrantForProposal(proposal.proposalId);
      if (latest !== undefined && latest.status === 'complete' && latest.complete) {
        group.bookings.saveGrant(approval.consumeGrant(latest));
      }
      try {
        const resumed = await resume(proposal.proposalId, ctx.now);
        return resumed ?? [terminalLine(proposal, TURN_FAILED_AFTER_PURCHASE_TEXT)];
      } finally {
        inFlight.delete(proposal.proposalId);
      }
    }
    try {
      return await afterExecute(ctx, result, messageId);
    } finally {
      inFlight.delete(proposal.proposalId);
    }
  }

  async function afterExecute(
    ctx: Loaded,
    result: ExecuteResult,
    messageId: MessageId,
  ): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    switch (result.kind) {
      case 'completed': {
        scheduler.cancel(expiryJobId(proposal.proposalId));
        const current = group.bookings.getProposal(proposal.proposalId);
        if (
          current !== undefined &&
          (current.status === 'pending' || current.status === 'approved')
        ) {
          group.bookings.updateProposal({ ...current, status: 'completed' });
        }
        const done = renderCompleted(ctx, result.booking, result.expense);
        if (result.partial === undefined) return done;
        // One group message per booking turn (VOICE §3.7): who isn't booked
        // goes under the receipt, in the same bubble.
        const { failed, notSent, errorCode } = result.partial;
        const note = partialFlightsText({
          failed: names(ctx.members, failed),
          failedCount: failed.length,
          notSent: names(ctx.members, notSent),
          notSentCount: notSent.length,
          errorCode,
        });
        let noted = false;
        return done.map((o) => {
          if (noted || isReaction(o) || o.to.kind !== 'group') return o;
          noted = true;
          const text = `${o.text}\n${note}`;
          // The card's fallback is the bubble's text (VOICE §5).
          return {
            ...o,
            text,
            ...(o.card !== undefined ? { card: { ...o.card, fallbackText: text } } : {}),
          };
        });
      }
      case 'duplicate': {
        // The key already bought this (a retry after a crash, or a second tap
        // that raced the first): nothing to post twice, unless the executor
        // just filled in what the first run never finished, in which case
        // the receipt and DMs never went out.
        scheduler.cancel(expiryJobId(proposal.proposalId));
        setStatus(proposal.proposalId, 'completed');
        if (result.repaired && (result.expense !== undefined || perPerson(result.booking))) {
          return renderCompleted(ctx, result.booking, result.expense ?? null);
        }
        return [];
      }
      case 'refused': {
        if (result.reason === 'expired') {
          return expire(ctx, group.bookings.getGrantForProposal(proposal.proposalId) ?? ctx.grant);
        }
        if (result.reason === 'price_changed' || result.reason === 'payers_changed') {
          if (result.reproposalId !== undefined) {
            // The executor already re-quoted (new proposal, decision and grant
            // in the store): post that card, from the stored records.
            setStatus(proposal.proposalId, 'superseded');
            scheduler.cancel(expiryJobId(proposal.proposalId));
            const next = load(result.reproposalId, ctx.now);
            if (next === undefined) return [text(proposal.groupId, EXECUTOR_REFUSED_TEXT)];
            return renderStoredProposal(next);
          }
          const party = currentParty(ctx);
          return supersede(ctx, result.reason, party, { messageId, why: result.reason });
        }
        setStatus(proposal.proposalId, 'failed');
        scheduler.cancel(expiryJobId(proposal.proposalId));
        // T-227: bookings are off on this line; the card is done, nothing was bought.
        if (result.reason === 'bookings_disabled') {
          await proposals.releaseHold(proposal);
          return [terminalLine(proposal, BOOKINGS_OFF_CARD_TEXT)];
        }
        return [terminalLine(proposal, EXECUTOR_REFUSED_TEXT)];
      }
      case 'failed': {
        if (result.resumable === true) {
          // The charge failed after the provider purchase: the executor put
          // the proposal back to `pending` with its grant intact, so the card
          // stays live (no quote-reply, the expiry job keeps running) and the
          // next Approve re-runs the same purchase.
          const auto = ctx.decision.outcome === 'auto_approve';
          // An auto-approved ask never had a card or an expiry job: give it
          // one now, so an unretried one still ends with the one VOICE §6.4 line.
          if (auto) scheduleExpiry(proposal, ctx.decision, proposal.groupId);
          return [
            text(proposal.groupId, chargeFailedText(proposal.description, !auto, proposal.kind)),
          ];
        }
        setStatus(proposal.proposalId, 'failed');
        scheduler.cancel(expiryJobId(proposal.proposalId));
        return [
          terminalLine(
            proposal,
            bookingFailedText(proposal.description, result.retriable, proposal.kind),
          ),
        ];
      }
    }
  }

  /**
   * A booking whose money moved but whose ledger expense or tickets never
   * landed (the executor threw after `booking.completed`). v0 has no
   * per-ticket refunds, so every attendee of a confirmed ticket booking must
   * hold a ref.
   */
  function bookingIncomplete(booking: Booking): boolean {
    if (booking.status !== 'confirmed') return false;
    const expense = group.expenses.getBySourceRef({ kind: 'booking', id: booking.bookingId });
    // Each on their own card: there is no expense to write (D-040).
    if (expense === undefined && !perPerson(booking)) return true;
    if (booking.kind !== 'ticket') return false;
    return booking.attendees.some((id) => !booking.tickets.some((t) => t.holderMemberId === id));
  }

  /**
   * Re-runs `execute` for a proposal whose purchase already landed: the
   * executor's duplicate path fills in a missing expense or missing tickets
   * (never a second purchase: same key, consumed grant), and the receipt and
   * ticket DMs are rendered from the records. `undefined` when it still
   * cannot finish (the caller says the booking stands).
   */
  async function resume(
    proposalId: ProposalId,
    now: IsoDateTime,
  ): Promise<readonly Outbound[] | undefined> {
    const ctx = load(proposalId, now);
    if (ctx === undefined) return undefined;
    const grant = group.bookings.getGrantForProposal(proposalId) ?? ctx.grant;
    let result: ExecuteResult;
    try {
      result = await runExecutor(proposalId, grant.grantId);
    } catch {
      return undefined;
    }
    if (result.kind !== 'duplicate') return undefined;
    if (result.expense === undefined && !perPerson(result.booking)) return undefined;
    if (bookingIncomplete(result.booking)) return undefined;
    return renderCompleted(ctx, result.booking, result.expense ?? null);
  }

  /** Who the roster says is on it right now (minus ticket holders); the proposal's own list when there is no activity. */
  function currentParty(ctx: Loaded): readonly MemberId[] {
    if (ctx.activity === null) return ctx.proposal.attendees;
    const roster = rosterOf(group.trips, ctx.activity.activityId, ctx.members, ctx.now);
    return bookingParty(roster, bookedAttendees(group, ctx.trip, ctx.activity.activityId))
      .attendees;
  }

  /**
   * A proposal that is already in the store (an executor re-quote) rendered
   * from its records (`render/bookingProposal.ts`), with the proposal actions
   * and its expiry job. A re-quote that came back auto-approved is refused
   * (nobody asked for it, VOICE §6.2: a re-proposal needs its own 👍).
   */
  async function renderStoredProposal(next: Loaded): Promise<readonly Outbound[]> {
    if (next.decision.outcome === 'auto_approve') {
      return refuseUnasked(next, next.proposal.sourceMessageId);
    }
    const p = next.proposal;
    const rctx: RenderContext = {
      groupId: next.group.groupId,
      members: next.members,
      timeZone: next.trip.timeZone,
      now: next.now,
      ids,
    };
    const msg = renderBookingProposal(
      {
        proposal: p,
        decision: next.decision,
        item: {
          name: p.description,
          headline: bookingHeadline(p),
          ...(next.activity?.venue !== undefined ? { venue: next.activity.venue } : {}),
          ...(next.activity?.startsAt !== undefined ? { startsAt: next.activity.startsAt } : {}),
          ...(next.activity?.endsAt !== undefined ? { endsAt: next.activity.endsAt } : {}),
        },
      },
      rctx,
    );
    const expiresAt = scheduleExpiry(p, next.decision, p.groupId);
    return [
      {
        ...msg,
        actions: msg.actions ?? PROPOSAL_ACTIONS,
        ...(msg.expiresAt === undefined && expiresAt !== undefined ? { expiresAt } : {}),
      },
    ];
  }

  /**
   * Receipt card (group) + one ticket DM per artifact in the holders' private
   * stores, all FROM the audit log and stores. If the log cannot prove the
   * receipt (an executor bug), one truthful line goes out instead: money did
   * move, so the turn-boundary "no charge went through" would be wrong.
   */
  function renderCompleted(
    ctx: Loaded,
    booking: Extract<ExecuteResult, { kind: 'completed' }>['booking'],
    expense: Expense | null,
  ): readonly Outbound[] {
    const rctx: RenderContext = {
      groupId: ctx.group.groupId,
      members: ctx.members,
      timeZone: ctx.trip.timeZone,
      now: ctx.now,
      ids,
    };
    // "flights to BCN" keeps its airport code (VOICE: IATA codes stay upper case).
    const headline = bookingHeadline(booking);
    try {
      const dms: OutboundMessage[] = [];
      const tickets: { memberId: MemberId; ticketCardId: string }[] = [];
      const held: { holderMemberId: MemberId; deliveredToMemberId: MemberId }[] = [];
      for (const ref of booking.tickets) {
        for (const artifact of stores.private.listTickets(ref.holderMemberId, booking.bookingId)) {
          if (artifact.ticketId !== ref.ticketId) continue;
          if (deps.dmHold?.(artifact.deliveredToMemberId) === true) {
            // T-188 r1 #1: saved for later, never silently refused at the wire.
            held.push({
              holderMemberId: ref.holderMemberId,
              deliveredToMemberId: artifact.deliveredToMemberId,
            });
            holdTicket(stores, {
              groupId: ctx.group.groupId,
              tripId: ctx.trip.tripId,
              bookingId: booking.bookingId,
              ticketId: artifact.ticketId,
              holderMemberId: ref.holderMemberId,
              recipientMemberId: artifact.deliveredToMemberId,
            });
            continue;
          }
          const dm = renderTicket({ artifact, headline }, rctx);
          dms.push(dm);
          tickets.push({ memberId: ref.holderMemberId, ticketCardId: dm.card.cardId });
        }
      }
      const receipt = renderReceipt(
        {
          booking,
          expense: booking.paidBy.kind === 'per_person_cards' ? null : expense,
          auditEvents: group.audit.listByGroup(ctx.group.groupId),
          headline,
          tickets,
          ...(held.length > 0 ? { heldTickets: held } : {}),
        },
        rctx,
      );
      return [receipt, ...dms];
    } catch {
      return [
        text(
          ctx.group.groupId,
          `booked ✅ ${headline}, ${formatMoney(money(booking.totalMinor, booking.currency))}${booking.kind === 'ticket' ? '. tickets are on the way' : ''}`,
        ),
      ];
    }
  }

  // ---------- the three actions ----------

  async function approve(
    ctx: Loaded,
    event: ApprovalEvent,
    sender: Member,
  ): Promise<readonly Outbound[]> {
    const { proposal, decision, members, now } = ctx;
    // 1. only a required approver's 👍 counts for anything, including the
    //    roster check below: anyone else's is silent (VOICE §6.2, D-019 §1)
    //    and must not re-propose on their behalf.
    //    The one exception: the requester's own "yes" on their policy
    //    auto-approved ask whose charge failed (no approvers, grant complete).
    const autoRetry =
      decision.outcome === 'auto_approve' &&
      proposal.requestedBy === sender.memberId &&
      ctx.grant.status === 'complete' &&
      ctx.grant.complete;
    // T-104: a member the booking is not about (excluded, out tonight, and not
    // the card owner or a minor attendee's guardian) never approves it. The
    // policy already keeps them out of `any_one` approvers; this also covers a
    // decision stored before that rule. A non-party still approves when the
    // policy needs them: a non-attending payer under `each_payer`, or the
    // pool stand-in when no party can approve.
    const me = sender.memberId;
    const parties = approval.bookingParties(
      proposal,
      new Map(approval.toMemberViews(members, now).map((v) => [v.memberId, v] as const)),
    );
    const party = parties.has(me);
    const partyCanApprove = decision.requiredApprovers.some((id) => parties.has(id));
    const required = decision.requiredApprovers.includes(me);
    if (
      !autoRetry &&
      !party &&
      (!required || (decision.approvalMode === 'any_one' && partyCanApprove))
    ) {
      // VOICE §6.2: ignored silently; the card stays live for the attendees.
      invalidAttempt(proposal, event, 'not_attendee', sender);
      return [];
    }
    if (!required && !autoRetry) {
      invalidAttempt(proposal, event, 'not_required_approver', sender);
      return [];
    }
    // 2. the roster is the source of truth: a changed party re-prices and needs a fresh 👍.
    const drift = divergence(ctx);
    if (drift !== undefined) {
      return supersede(
        ctx,
        drift.cause,
        drift.attendees,
        { memberId: sender.memberId, messageId: event.messageId, why: 'roster_changed' },
        drift.problems,
      );
    }
    // 3. a grant that is already complete on a pending card: the last purchase
    //    attempt stopped at the charge (the executor put the proposal back to
    //    `pending` and kept the grant). A required approver's Approve retries
    //    it under the same key and grant; the executor re-checks everything.
    if (ctx.grant.status === 'complete' && ctx.grant.complete) {
      return execute(ctx, event.messageId);
    }
    // 4. the signature (identity = channel sender; the policy's approver set decides).
    const applied = approval.applyApproval(
      ctx.grant,
      decision,
      signature(event, sender),
      members,
      now,
    );
    if (applied.kind === 'ignored') {
      if (applied.cause === 'expired') {
        invalidAttempt(proposal, event, 'expired', sender);
        return expire(ctx, applied.grant);
      }
      invalidAttempt(proposal, event, applied.cause, sender);
      return [];
    }
    group.bookings.saveGrant(applied.grant);
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'approval.granted',
      actor: { kind: 'member', id: sender.memberId },
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      lifecycle: { complete: applied.grant.complete },
      payload: {
        memberId: sender.memberId,
        via: event.via,
        messageId: event.messageId,
        complete: applied.grant.complete,
        approvalMode: decision.approvalMode,
      },
    });
    if (!applied.grant.complete) {
      const granted = new Set(applied.grant.grantedBy.map((g) => g.memberId));
      const waiting = decision.requiredApprovers.filter((id) => !granted.has(id));
      return [
        text(
          proposal.groupId,
          `${nameOf(members, sender.memberId)} okayed it. still need 👍 from ${names(members, waiting)}`,
        ),
      ];
    }
    return execute({ ...ctx, grant: applied.grant }, event.messageId);
  }

  async function decline(
    ctx: Loaded,
    event: ApprovalEvent,
    sender: Member,
  ): Promise<readonly Outbound[]> {
    const { proposal, decision } = ctx;
    const me = sender.memberId;
    const allowed =
      decision.requiredApprovers.includes(me) ||
      proposal.requestedBy === me ||
      sender.role === 'lead' ||
      sender.role === 'guardian';
    if (!allowed) {
      invalidAttempt(proposal, event, 'not_required_approver', sender);
      return [];
    }
    undoOwnJoin(ctx, me, event.messageId);
    return reject(
      ctx,
      signature(event, sender),
      addOnDropLine(ctx) ?? `dropped ${bookingHeadline(proposal)}. no charge`,
    );
  }

  /**
   * An add-on's drop line says the tickets already bought still stand (T-137):
   * "dropped razzmatazz" alone reads like the whole night is off. Undefined
   * when nothing on the activity is booked.
   */
  function addOnDropLine(ctx: Loaded): string | undefined {
    if (ctx.activity === null) return undefined;
    const booked = bookedAttendees(group, ctx.trip, ctx.activity.activityId).size;
    if (booked === 0) return undefined;
    const what = shortEventName(ctx.proposal.description);
    const n = ctx.proposal.attendees.length;
    const tickets = n === 1 ? `${what} ticket` : `${String(n)} ${what} tickets`;
    return `dropped the extra ${tickets}. no charge, the ${String(booked)} already booked still stand`;
  }

  /**
   * A late joiner dropping their own add-on (T-137: "can i get one too", then
   * "actually nah, staying in. cancel that", or their 👎 on it): the "in" that
   * very ask wrote is taken back, so the roster no longer counts someone with
   * no ticket. Only when the decliner asked for it, is its one attendee, holds
   * no ticket for the activity, and their row still comes from that ask.
   * Someone else's decline leaves the row alone. Ids and statuses only.
   */
  function undoOwnJoin(ctx: Loaded, me: MemberId, messageId: MessageId): void {
    const { proposal, activity, members, now, trip } = ctx;
    if (activity === null || proposal.requestedBy !== me) return;
    if (proposal.attendees.length !== 1 || proposal.attendees[0] !== me) return;
    const booked = bookedAttendees(group, trip, activity.activityId);
    if (booked.size === 0 || booked.has(me)) return;
    const row = group.trips.listAttendance(activity.activityId).find((r) => r.memberId === me);
    if (row?.status !== 'in' || row.sourceMessageId !== proposal.sourceMessageId) return;
    setAttendance(
      group,
      {
        activityId: activity.activityId,
        memberId: me,
        status: 'out',
        setBy: me,
        sourceMessageId: messageId,
      },
      members,
      now,
      activity,
    );
  }

  async function reject(
    ctx: Loaded,
    sig: ApprovalSignature,
    line: string,
  ): Promise<readonly Outbound[]> {
    const { proposal } = ctx;
    group.bookings.saveGrant(approval.rejectGrant(ctx.grant, sig));
    group.bookings.updateProposal({ ...proposal, status: 'rejected' });
    audit({
      groupId: proposal.groupId,
      tripId: proposal.tripId,
      type: 'approval.rejected',
      actor: { kind: 'member', id: sig.memberId },
      visibility: 'group',
      proposalId: proposal.proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: { memberId: sig.memberId, messageId: sig.messageId, via: sig.via },
    });
    scheduler.cancel(expiryJobId(proposal.proposalId));
    await proposals.releaseHold(proposal);
    return [terminalLine(proposal, line)];
  }

  async function notMe(
    ctx: Loaded,
    event: ApprovalEvent,
    sender: Member,
  ): Promise<readonly Outbound[]> {
    const { proposal, activity, members, now } = ctx;
    const me = sender.memberId;
    const charged =
      proposal.attendees.includes(me) || proposal.payers.some((p) => p.memberId === me);
    // The roster row first (ids and statuses only; whatever they said about why is not kept).
    const write =
      activity === null
        ? undefined
        : setAttendance(
            group,
            {
              activityId: activity.activityId,
              memberId: me,
              status: 'out',
              setBy: me,
              sourceMessageId: event.messageId,
            },
            members,
            now,
            activity,
          );
    if (!charged) {
      if (write?.changed === true && activity !== null) {
        return [
          text(
            proposal.groupId,
            renderAttendanceLine(
              activity,
              write.roster,
              members,
              me,
              'out',
              rosterLabel(group, activity, members, now),
            ),
          ),
        ];
      }
      return [
        text(
          proposal.groupId,
          `you're not on that one, ${nameOf(members, me)}. it's ${names(members, proposal.attendees)}`,
        ),
      ];
    }
    const rest = proposal.attendees.filter((id) => id !== me);
    if (rest.length === 0) {
      return reject(
        ctx,
        signature(event, sender),
        addOnDropLine(ctx) ??
          `dropped ${bookingHeadline(proposal)}, nobody's left on it. no charge`,
      );
    }
    return supersede(ctx, 'payers_changed', rest, {
      memberId: me,
      messageId: event.messageId,
      why: 'not_me',
    });
  }

  // ---------- public ----------

  async function handle(event: ApprovalEvent): Promise<readonly Outbound[]> {
    if (event.proposalId === undefined) return [];
    const now = clock.now();
    // A "not me" on a superseded card lands on the card that replaced it; a
    // 👍 or 👎 on it stays dead (the count and price changed).
    const proposalId =
      event.kind === 'not_me'
        ? followSupersededBy((id) => group.bookings.getProposal(id), event.proposalId)
        : event.proposalId;
    const ctx = load(proposalId, now);
    if (ctx === undefined) return [];
    const { proposal, members } = ctx;
    const sender = members.find(
      (m) => m.senderId === event.senderId && m.active && m.leftAt === undefined,
    );
    if (proposal.status !== 'pending' || inFlight.has(proposal.proposalId)) {
      invalidAttempt(proposal, event, 'not_pending', sender);
      return [];
    }
    if (sender === undefined) {
      invalidAttempt(proposal, event, 'not_member', undefined);
      return [];
    }
    if (sender.role === 'guest') {
      invalidAttempt(proposal, event, 'guest', sender);
      return [];
    }
    if (safety.isMinor(sender, now)) {
      invalidAttempt(proposal, event, 'minor', sender);
      return [];
    }
    switch (event.kind) {
      case 'approve':
        return approve(ctx, event, sender);
      case 'decline':
        return decline(ctx, event, sender);
      case 'not_me':
        return notMe(ctx, event, sender);
      default:
        return [];
    }
  }

  async function rosterChanged(notice: RosterChangeNotice): Promise<readonly Outbound[]> {
    const now = clock.now();
    const activity = group.trips.getActivity(notice.activityId);
    const grp = group.groups.get(notice.groupId);
    if (activity === undefined || grp === undefined || activity.groupId !== notice.groupId) {
      return [];
    }
    const trip = group.trips.get(activity.tripId);
    if (trip === undefined) return [];
    const members = group.members.listByGroup(notice.groupId);
    const roster = rosterOf(group.trips, activity.activityId, members, now);
    const booked = bookedAttendees(group, trip, activity.activityId);
    const party = bookingParty(roster, booked);

    // 1. the newest pending proposal for this activity whose party changed. One
    //    whose purchase is running right now is left alone: its grant is being
    //    spent, and the executor's own roster re-check decides that purchase.
    const pending = group.bookings
      .listPendingProposals(notice.groupId)
      .filter((p) => p.activityId === activity.activityId)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
    const stale = pending.find(
      (p) =>
        !inFlight.has(p.proposalId) &&
        rosterDiverged(roster, p, booked, payerRuleFor(p, trip, members, now)),
    );
    if (stale !== undefined) {
      const ctx = load(stale.proposalId, now);
      if (ctx !== undefined) {
        return supersede(ctx, 'payers_changed', party.attendees, {
          memberId: notice.by,
          messageId: notice.messageId,
          why: 'roster_changed',
        });
      }
    }

    // 2. a late joiner after the booking: a separate ticket, never a re-buy.
    if (booked.size === 0) return [];
    const covered = new Set(pending.flatMap((p) => p.attendees));
    const joiners = notice.changes
      .filter((c) => c.status === 'in' && !booked.has(c.memberId) && !covered.has(c.memberId))
      .map((c) => c.memberId)
      .filter((id) => party.attendees.includes(id));
    if (joiners.length === 0) return [];
    const res = await proposals.propose(
      {
        kind: 'ticket',
        activityId: activity.activityId,
        attendeeMemberIds: joiners,
        rosterMode: 'add_on',
        query: shortEventName(activity.name),
        ...(activity.startsAt !== undefined
          ? { date: nightOf(activity.startsAt, trip.timeZone) }
          : {}),
      },
      {
        groupId: notice.groupId,
        tripId: trip.tripId,
        requestedBy: notice.by,
        sourceMessageId: notice.messageId,
        // "i'm in" is attendance, not an approval: the add-on card needs its own 👍.
        requireConfirmation: true,
      },
    );
    return renderProposeResult(res, notice.groupId, now);
  }

  /**
   * Flow 2 step 1 for a policy `auto_approve` (synthetic complete grant): the
   * loop hands the proposal here so this module stays the single caller of
   * the executor (SAFETY §2.1). Guarded like a 👍: pending, not in flight,
   * really auto-approved with a complete grant; otherwise nothing happens.
   */
  async function autoApproved(
    proposalId: ProposalId,
    sourceMessageId: MessageId,
  ): Promise<readonly Outbound[]> {
    const now = clock.now();
    const ctx = load(proposalId, now);
    if (ctx === undefined) return [];
    if (ctx.proposal.status !== 'pending' || inFlight.has(proposalId)) return [];
    if (ctx.decision.outcome !== 'auto_approve' || !ctx.grant.complete) return [];
    return execute(ctx, sourceMessageId);
  }

  /**
   * The next @ after a purchase whose receipt or tickets never landed
   * (`TURN_FAILED_AFTER_PURCHASE_TEXT` promises it): the first such booking
   * on the trip is finished and its receipt and ticket DMs go out; if it
   * still cannot finish, the same truthful line again. Nothing to finish ⇒
   * `[]` and the turn goes on as usual. Never buys: the executor's duplicate
   * path only fills in the expense and tickets of an existing Booking row.
   */
  const stuckLineAt = new Map<string, number>();
  async function resumeIncomplete(tripId: TripId): Promise<readonly Outbound[]> {
    const now = clock.now();
    const stuck = group.bookings
      .listByTrip(tripId)
      .find((b) => !inFlight.has(b.proposalId) && bookingIncomplete(b));
    if (stuck === undefined) return [];
    const proposal = group.bookings.getProposal(stuck.proposalId);
    if (proposal === undefined) return [];
    inFlight.add(proposal.proposalId);
    try {
      const resumed = await resume(proposal.proposalId, now);
      if (resumed !== undefined) return resumed;
      // Still stuck: say so at most once per booking every 30 minutes, not on
      // every @ (T-009 r2 review #1).
      const last = stuckLineAt.get(proposal.proposalId);
      if (last !== undefined && Date.parse(now) - last < STUCK_LINE_EVERY_MS) return [];
      stuckLineAt.set(proposal.proposalId, Date.parse(now));
      return [text(proposal.groupId, TURN_FAILED_AFTER_PURCHASE_TEXT)];
    } finally {
      inFlight.delete(proposal.proposalId);
    }
  }

  return { handle, rosterChanged, autoApproved, resumeIncomplete };
}
