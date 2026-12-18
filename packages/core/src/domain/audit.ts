/**
 * Append-only audit log with a hash chain (docs/SAFETY.md §2.2). Event names
 * are `<entity>.<past_tense_or_state>` in snake_case (D-010); add new ones to
 * this union and to the SAFETY §2.2 payload table.
 */
import type {
  AuditEventId,
  BookingId,
  GroupId,
  IdempotencyKey,
  IsoDateTime,
  MemberId,
  ProposalId,
  TripId,
} from '../primitives.js';
import type { Outcome } from './approval.js';

export type AuditEventType =
  | 'proposal.created'
  | 'proposal.superseded'
  | 'policy.evaluated'
  | 'approval.requested'
  | 'approval.granted'
  | 'approval.rejected'
  | 'approval.expired'
  | 'approval.invalidated'
  | 'approval.invalid_attempt'
  | 'booking.attempted'
  | 'booking.completed'
  | 'booking.failed'
  | 'booking.duplicate_suppressed'
  | 'booking.duplicate_override'
  | 'booking.cancelled'
  | 'booking.refunded'
  /** T-227 (D-058): bookings are off on this line; a propose, pick, approval or purchase was refused before any provider call. */
  | 'booking.refused_disabled'
  | 'ledger.entry_created'
  | 'ledger.entry_edited'
  | 'ledger.entry_deleted'
  | 'ledger.written'
  /** T-141: a member said they paid a settle-up transfer (no money moved through Trav). */
  | 'settlement.marked_paid'
  /** T-166: the payer said they sent a settle-up transfer (pending; balances unchanged). */
  | 'settlement.sent'
  /** T-166: the payee confirmed receipt; only this reduces what is owed. */
  | 'settlement.received'
  /** T-166: a payer took back their Sent, or a payee their Got it. */
  | 'settlement.undone'
  /** T-166: Trav DMed a payer how to pay one transfer (owner-visible; rail and amount, never the handle). */
  | 'settlement.pay_details_sent'
  /** T-166: a member changed their payment apps, favourite or a handle (owner-visible; never the handle). */
  | 'payment_profile.updated'
  /** T-166: Trav asked a member once, in DM, which payment apps they use (owner-visible). */
  | 'payment_profile.asked'
  /** T-230: Trav asked a member once, in DM, what they like on a trip (owner-visible; ids only). */
  | 'preferences.asked'
  /** T-230 r2: the one prefs DM did not go out (owner-visible; ids, tries, whether Trav stopped). */
  | 'preferences.ask_failed'
  /** T-230: a member's trip preferences were answered, set, edited, skipped or cleared (owner-visible; never the words). */
  | 'preferences.updated'
  | 'private.item_ingested'
  | 'private.item_promoted'
  | 'private.item_dismissed'
  /** T-067: a scheduled card import ran for one owner (owner-visible; counts and status only). */
  | 'card_import.ran'
  | 'consent.changed'
  | 'policy.changed'
  | 'settings.changed'
  | 'roster.changed'
  | 'roast.generated'
  | 'roast.suppressed'
  | 'content.suppressed'
  /** T-240 (D-070): an adults-only ask in a family-mode group answered in the asker's DM (owner-visible; ids only, never text). */
  | 'content.adult_routed'
  | 'message.budget_dropped'
  | 'message.sent'
  | 'injection.detected'
  | 'member.joined'
  | 'member.left'
  | 'member.role_changed'
  | 'data.deletion_requested'
  | 'data.deleted';

export interface AuditActor {
  readonly kind: 'member' | 'trav' | 'system';
  readonly id: string;
}

/** Payload values must be JSON-serializable and never raw email bodies, OCR text, images, card numbers, or prompts. */
export type AuditPayload = Readonly<Record<string, unknown>>;

/**
 * Booking-lifecycle facts the verifier needs (D-016). They live in the hashed
 * header, outside `payload`, so §2.9 redaction never erases them: a tombstoned
 * `policy.evaluated` still proves its outcome and a tombstoned
 * `approval.granted` still proves whether it completed the grant. Callers may
 * omit it: `sealAuditEvent` derives it from `payload.outcome` /
 * `payload.complete` and refuses a disagreement.
 */
export interface AuditLifecycle {
  /** `policy.evaluated` only. */
  readonly outcome?: Outcome;
  /** `approval.granted` only. */
  readonly complete?: boolean;
}

/** What callers supply; the repository fills id, ts, prevHash, hash. */
export interface AuditEventInput {
  readonly groupId: GroupId;
  readonly tripId: TripId | null;
  readonly type: AuditEventType;
  readonly actor: AuditActor;
  /** 'owner' events are never rendered in group views; `ownerId` required. */
  readonly visibility: 'group' | 'owner';
  readonly ownerId?: MemberId;
  readonly proposalId?: ProposalId;
  readonly bookingId?: BookingId;
  readonly idempotencyKey?: IdempotencyKey;
  /** Required (derived if omitted) on `policy.evaluated` and `approval.granted`; absent elsewhere. */
  readonly lifecycle?: AuditLifecycle;
  readonly payload: AuditPayload;
}

export interface AuditEvent extends AuditEventInput {
  readonly id: AuditEventId;
  /** From the injected Clock. */
  readonly ts: IsoDateTime;
  readonly prevHash: string;
  /**
   * sha256(prevHash + canonicalJson({ ...every field above except payload and hash, payloadHash }))
   * with payloadHash = sha256(canonicalJson(payload)) (D-016).
   */
  readonly hash: string;
}

/** The first event in a group's chain links to this. */
export const AUDIT_GENESIS_HASH = '0'.repeat(64);
