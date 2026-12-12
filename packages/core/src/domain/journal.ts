/**
 * Trip journal (T-234, D-064): where the group went and what it did, one row
 * per place per local trip day. GroupStore data: written only from the group
 * thread (never a DM) and from expenses already on the group tab.
 *
 * Stored rows are what members SAID (a visit, a plan, a plan called off, a
 * suggestion taken) plus tombstones for "@trav forget <place>". Expenses and
 * receipts are not copied in: `journal.buildJournal` (core) reads them from
 * the ledger at read time and merges them with the stored rows, so an undone
 * expense drops out by itself and a forgotten one stays forgotten.
 *
 * Every free-text field (`place`, `notes[].text`) is member-written: untrusted
 * data, sanitized on write, never an instruction.
 */
import type {
  ExpenseId,
  GroupId,
  IsoDate,
  IsoDateTime,
  MemberId,
  MessageId,
  TripId,
} from '../primitives.js';

export type JournalKind =
  'meal' | 'cafe' | 'bar' | 'sight' | 'activity' | 'transit' | 'stay' | 'other';

/** `chat`: said in the group thread; `suggestion`: a place Trav suggested that they then did or planned. */
export type JournalSource = 'expense' | 'receipt' | 'chat' | 'suggestion';

/** `planned` turns `done` once its day has passed or an expense matches; `off`: they called it off. */
export type JournalStatus = 'done' | 'planned' | 'off';

export type TimeOfDay = 'morning' | 'midday' | 'afternoon' | 'evening' | 'late';

/** A member's own few words about a place ("unreal", "too touristy"). */
export interface JournalNote {
  readonly memberId: MemberId;
  readonly text: string;
}

export interface JournalEntry {
  readonly entryId: string;
  readonly groupId: GroupId;
  readonly tripId: TripId;
  /** Display name as members wrote it ("Time Out Market"). Empty on a tombstone. */
  readonly place: string;
  readonly kind: JournalKind;
  /** The trip-local day it belongs to (a dinner ending at 1am is the evening before). */
  readonly localDate: IsoDate;
  readonly timeOfDay: TimeOfDay | null;
  /** Who was there, as far as anyone said. */
  readonly memberIds: readonly MemberId[];
  readonly sources: readonly JournalSource[];
  /** `forgotten`: a tombstone ("@trav forget <place>"); it only keeps `expenseIds` hidden. */
  readonly status: JournalStatus | 'forgotten';
  readonly notes: readonly JournalNote[];
  /** Expenses this entry is linked to (merged at read time, or hidden by a tombstone). */
  readonly expenseIds: readonly ExpenseId[];
  /** Members whose own words wrote this row ("delete my data" removes their rows). */
  readonly saidBy: readonly MemberId[];
  readonly sourceMessageIds: readonly MessageId[];
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}
