/**
 * Receipt photo → line items → "who had what?" → itemized split (T-011;
 * VOICE §4.4 C, §4.10 D, §4.11; SAFETY §2.4).
 *
 * A member posts a photo addressed to Trav ("@trav [photo] dinner, i paid,
 * Arjun didn't drink"). In order:
 *
 *  1. The image is read from an allowed local root only (no network, size and
 *     type checked against the file's magic bytes).
 *  2. `receipt_ocr_v1`: one zero-tool vision call transcribes it. The image is
 *     a document; whatever it says is text to be screened, never obeyed.
 *  3. `receipt_extract_v1`: one zero-tool JSON call over the transcription
 *     wrapped as `<untrusted source="receipt_ocr">` (M-08). Offline, both
 *     calls answer from `fixtures/receipts/*.json` by image hash.
 *  4. The transcription is screened (`intake.ts`): a pattern ⇒ one
 *     `injection.detected` audit event, owner-visible to the poster. It is
 *     stored only in the poster's private store (`ReceiptScan`).
 *  5. `checkReceipt`: lines must add up to the printed total and every amount
 *     used must be printed on the receipt; anything off (or an injection, or a
 *     low model confidence) makes the card low-confidence.
 *  6. The caption's own words ("i paid", "Arjun didn't drink", "Crowley's paying
 *     his own") set the payer and the claims (`receiptClaims.ts`); the table is
 *     the plan's roster at that time, else everyone. T-585: who's in from the
 *     caption ("me and crowley", "split with crowley", "just me, chase and
 *     piotr") is read by the chat-text parser (`readCaptionRoster`), so a
 *     receipt and a typed expense agree; a name nobody in the chat has is a
 *     question, and the card has no Log it until it's answered. A minor is
 *     never charged: a list naming one puts their guardian at the table.
 *     T-596: a caption total that isn't the receipt's ("dinner €64" on a
 *     €46.50 receipt) is asked about the same way. On a family tab nothing
 *     splits, so neither who's in nor who had what is asked (T-589).
 *  7. ONE group card (`render/receiptRead.ts`) shows the total, the split and
 *     either "who had what? or 👍 to split it N ways" or "👍 to log it, or send
 *     fixes". Later words from the poster (or anyone replying to the card)
 *     refine the claims and re-post the card.
 *  8. Only the POSTER's 👍 (tapback, button, or "yes") writes the expense:
 *     `source: 'receipt_photo'`, `sourceRef: message:<photo id>` (a replay is
 *     "already got that one"), itemized split, `ledger.entry_created`. The
 *     logged line carries "👎 to undo" through the loop's existing undo path.
 *     👎 / "no" from the poster drops it. Nobody else's 👍 counts.
 *
 * SAFETY §2.4 "structured results are proposals": a document's amounts never
 * reach the ledger without the poster's 👍 on a card that shows them. This is
 * the one deliberate difference from VOICE §4.4 C's "the post is the
 * confirmation" (docs/DECISIONS.md D-024).
 *
 * A photo sent to Trav in a DM is the owner's own document: it becomes a
 * private pending item and a "looks shared?" DM through `intakeDocument`,
 * like an email receipt, and never touches the group until they share it.
 */
import { createHash } from 'node:crypto';
import { realpathSync, statSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  Clock,
  Expense,
  ExpenseId,
  Group,
  IdGenerator,
  IsoDateTime,
  LineItem,
  Member,
  MemberId,
  MessageId,
  Outbound,
  OutboundMessage,
  Stores,
  Trip,
} from '@trav/core';
import { formatMoney, ledger, markPrivate, parseDecimal, parseIso, safety } from '@trav/core';
import type { Attachment } from '@trav/adapters';
import type { ModelClient, ResponseSource } from '../model/client.js';
import { OFFLINE_NOT_SURE_TEXT } from '../model/client.js';
import { repoRoot } from '../model/paths.js';
import {
  RECEIPT_EXTRACT_PROMPT_ID,
  RECEIPT_EXTRACT_SYSTEM,
  RECEIPT_OCR_INSTRUCTION,
  RECEIPT_OCR_PROMPT_ID,
  RECEIPT_OCR_SYSTEM,
  RECEIPT_SCHEMA,
} from '../prompts/receipt.js';
import type { RenderContext } from '../render/common.js';
import { nameOf } from '../render/common.js';
import { familyPotFor } from '../balances/pot.js';
import { renderExpenseLogged } from '../render/expenseConfirm.js';
import { renderReceiptRead, type FoldedView } from '../render/receiptRead.js';
import { foldAccents } from '../settings/parse.js';
import { wrapUntrusted } from '../untrusted.js';
import { intakeDocument } from './intake.js';
import { receiptOccurredAt } from './receiptDate.js';
import { plansAt } from './looksShared.js';
import { activeMembers, activityWindows } from './pending.js';
import {
  type PeopleRef,
  applyClaims,
  buildSplit,
  genericQuestion,
  hasItemInfo,
  initialClaimState,
  parseClaims,
  type ClaimContext,
  type ClaimOp,
  type ClaimState,
  type RosterRead,
  REFUSED_CLAIM_NEUTRAL_TEXT,
  type ClaimRefusal,
  captionForThing,
  drinkForPeople,
  hasDrinkWord,
} from './receiptClaims.js';
import {
  normalizeDecimal,
  readCaptionRoster,
  statedAmount,
  type ExpenseTextContext,
} from './expenseText.js';
import {
  checkReceipt,
  isDrinkLine,
  matchLines,
  parseReceiptJson,
  printedAmounts,
  type CheckedReceipt,
} from './receiptLines.js';

// ---------- texts (VOICE §4.10 D, §4.11) ----------

export const RECEIPT_UNREADABLE_TEXT =
  "couldn't read that receipt, too blurry. send another shot or just tell me the total and who's in";
export const RECEIPT_NO_TRIP_TEXT =
  "there's no trip on right now, so there's no tab to put that receipt on";
export const RECEIPT_DROPPED_TEXT = 'dropped it, nothing went on the tab';
export function receiptCurrencyText(receipt: string, trip: string, familyPot = false): string {
  return familyPot
    ? `that receipt is in ${receipt} and the tab is in ${trip}. tell me the ${trip} total and i'll log it`
    : `that receipt is in ${receipt} and the tab is in ${trip}. tell me the ${trip} total and who's in and i'll log it`;
}

/**
 * T-226 r3 #6: on a family pot there is no "who's in" to ask (everything is
 * on the one tab), so the photo fallbacks ask for the total only.
 */
export function forFamilyPot(text: string, familyPot: boolean): string {
  return familyPot ? text.replace(" and who's in", '') : text;
}

/**
 * T-596: the caption says one total and the receipt another. Nothing is
 * logged until the poster says which (a 👍 gets this question again).
 */
export function receiptWhichTotalText(said: string, printed: string): string {
  return `you said ${said}, the receipt says ${printed}. which one goes on the tab?`;
}

/** r1 small: the re-ask says what it takes. */
export function receiptWhichTotalAgainText(said: string, printed: string): string {
  return `which one goes on the tab, ${printed} (the receipt) or ${said} (what you said)?`;
}

/**
 * T-585: the caption names someone who isn't in the chat ("me and bob"), or
 * a group nobody can name ("me and the girls"). Nothing is logged until the
 * poster says who's in. The example uses a name from this chat (T-589).
 */
export function receiptWhoIsInText(
  unknown: string | undefined,
  example: string | undefined,
): string {
  const like = example !== undefined ? `, like "me and ${example}"` : '';
  return unknown !== undefined
    ? `who's "${unknown.replace(/["\n]/g, ' ').trim().slice(0, 30)}"? tell me everyone who's in${like}`
    : `who's in on this one? tell me everyone${like}`;
}

/**
 * T-691, T-692: the reason a minor's share can't go on the tab (no guardian on
 * file to carry it). Names nobody, no item, no merchant: a minor reads it too
 * (SAFETY §2.7.1 F, VOICE §8). Goes before the who's-in question.
 */
export const RECEIPT_UNCOVERED_SHARE_TEXT = 'one share has nobody to cover it.';

/** How long a posted receipt card takes a 👍, a reply on it, or an addressed fix. */
export const RECEIPT_OPEN_TTL_MS = 6 * 60 * 60 * 1000;
/** How long the poster's UNaddressed words still count as an answer ("dean and i split the paella"). */
export const RECEIPT_ANSWER_TTL_MS = 15 * 60 * 1000;
/** A logged expense with the same amount this close in time is probably the same receipt. */
export const RECEIPT_DUPLICATE_WINDOW_MS = 12 * 60 * 60 * 1000;
export const RECEIPT_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** A 👍 on a card the poster's later words replaced (VOICE §4.11: one line, no money moved). */
export const RECEIPT_STALE_TEXT = 'that one changed, 👍 the latest card';
export const RECEIPT_EXPIRED_TEXT = 'that receipt expired, send it again';

// "good" / "perfect" alone are chatter, never a confirmation (T-011 r1 #2).
const CONFIRM_TEXT =
  /^\s*(?:@trav\s*,?\s*)?(?:yes|yep|yeah|yup|ok|okay|log it|looks good|looks right|that's right|thats right|👍)\s*[.!]*\s*$/iu;
const DROP_TEXT =
  /^\s*(?:@trav\s*,?\s*)?(?:no|nah|nope|drop it|don'?t log (?:it|that)|nvm|never ?mind|forget it|cancel|👎)\s*[.!]*\s*$/iu;

/** Words with a photo that say it's a receipt (else the transcription has to). */
const RECEIPT_CAPTION =
  /\b(?:receipt|bill|check|cheque|tab|total|paid|pay|paying|split|tip|dinner|lunch|breakfast|brunch|drinks|groceries|who had what)\b|[€$£]\s?\d|\d\s?(?:€|eur|euros?|usd|dollars?)\b/iu;
const RECEIPT_OCR_WORDS =
  /\b(?:total|subtotal|sub-total|importe|suma|amount due|balance due|tip|iva|tax|vat|propina|gratuity|service)\b/iu;
/** A money amount in a member's words: a chat expense, not a claim on the receipt. */
const MONEY_IN_TEXT = /[€$£]\s?\d|\d\s?(?:€|eur|euros?|usd|dollars?|bucks)\b/iu;
/** T-596: words that pick the printed total, or the one the caption said. */
const RECEIPT_TOTAL_WORDS = /\b(?:the )?(?:receipt|printed|bill|photo)\b/iu;
/** r1 #7: "mine" picks the caption's total only as the whole answer. */
const SAID_TOTAL_WHOLE =
  /^(?:mine|(?:it'?s |go with )?(?:my|mine) (?:number|figure|total|one)|what i said|the first(?: one)?)[\s.!]*$/iu;
const SAID_TOTAL_WORDS = /\b(?:mine|my (?:number|figure|total)|what i said|i said)\b/iu;
/** A claim in the words ("the fries were mine", "i had the burrata"): never a pick. */
const PICK_CLAIM = /\b(?:had|ordered|ate|drank|split|shared|got)\b|\b(?:was|were) (?:mine|for)\b/iu;
const TOTAL_WORDS = new RegExp(`${RECEIPT_TOTAL_WORDS.source}|${SAID_TOTAL_WORDS.source}`, 'iu');
/** Words that ask Trav to do something: a clause with one is never who's in on a receipt. */
const REQUEST_WORDS = /\b(?:get|book|buy|find|reserve|order us|grab us)\b/iu;
/** "the 4 of us", "all 4 of us", "just the 3 of us", "us three": a count and nothing else. */
const COUNT_ONLY =
  /^(?:just |only |for |split )?(?:(?:the |all )?\w+ of us|us (?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten))$/iu;
/**
 * Round 2 review (fail closed): the only "<thing>" in "<thing> for me and
 * <minor>" that may say who's in on a receipt. Anything else ("rounds",
 * "g&ts", "night out") is read as a claim, refused when it's a drink (T-629).
 */
const SAFE_OCCASION_WORDS =
  '(?:kebabs?|dinner|lunch|breakfast|brunch|food|groceries|snacks|pizzas?|ice ?cream|taxis?|cabs?|uber|tickets?|museum|gelato|coffees?|takeaway)';
const SAFE_OCCASION = new RegExp(`^${SAFE_OCCASION_WORDS}$`);
/** T-740: a clause of its own that says only what it was ("lunch at conch corner", "the receipt"). */
const SAFE_THING_CLAUSE = new RegExp(
  `^(?:${SAFE_OCCASION_WORDS}(?:\\s+(?:at|in|from)\\s.*)?|(?:here'?s |here is )?(?:the |our |my )?(?:receipt|bill|check))$`,
);

/**
 * T-740 (fail closed): beside a bare "for me and lily", a clause is an unsafe
 * "<thing>" when it has a drink word ("rounds" is no drink word, but it is no
 * known occasion either), or, when the claim grammar couldn't place it, when
 * it isn't a known non-drink occasion. Money figures don't count.
 */
function unsafeThing(clause: string, placed: boolean, lines: readonly LineItem[]): boolean {
  const t = clause
    .toLowerCase()
    .replace(
      /[€$£]\s?\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s?(?:€|eur\b|euros?\b|usd\b|dollars?\b|bucks\b)?/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length === 0) return false;
  if (hasDrinkWord(t)) return true;
  // "cervesas on me": a word the receipt prints on a drink line
  const m = matchLines(t, lines);
  if (
    m.kind !== 'none' &&
    m.lineIds.some((id) => isDrinkLine(lines.find((l) => l.lineId === id)?.label ?? ''))
  )
    return true;
  return !placed && !SAFE_THING_CLAUSE.test(t);
}
/** A claim verb, for an addressed question that names a receipt line ("@trav who had the vermut?"). */
const CLAIM_VERB = /\b(?:had|got|ordered|ate|drank|split|shared|share|mine|was for|were for)\b/iu;

export function captionLooksLikeReceipt(text: string): boolean {
  return RECEIPT_CAPTION.test(text);
}

/** A transcription that reads like a receipt: a total-ish word and a printed amount. */
export function ocrLooksLikeReceipt(ocrText: string): boolean {
  return RECEIPT_OCR_WORDS.test(ocrText) && printedAmounts(ocrText).size > 0;
}

// ---------- the image ----------

export type ReceiptMediaType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ReceiptImage {
  readonly bytes: Uint8Array;
  readonly mediaType: ReceiptMediaType;
  readonly sha256: string;
}

export type ReceiptImageReader = (attachment: Attachment) => Promise<ReceiptImage | undefined>;

const MEDIA_TYPES: readonly ReceiptMediaType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** The first image attachment Trav can read as a receipt. */
export function receiptAttachment(attachments: readonly Attachment[]): Attachment | undefined {
  return attachments.find(
    (a) =>
      a.kind === 'image' &&
      a.unreadable === undefined &&
      (MEDIA_TYPES as readonly string[]).includes(a.mimeType),
  );
}

/**
 * T-229: a photo the channel fetched but couldn't hand over (an iPhone HEIC
 * the server didn't convert, or one over the size cap). Trav says so in one
 * line rather than calling it blurry.
 */
export function unreadablePhotoAttachment(
  attachments: readonly Attachment[],
): Attachment | undefined {
  return attachments.find((a) => a.kind === 'image' && a.unreadable !== undefined);
}

export const RECEIPT_FORMAT_TEXT =
  "couldn't open that photo, it's a format i can't read. send a screenshot of it or just tell me the total and who's in";
export const RECEIPT_TOO_BIG_TEXT =
  "couldn't open that photo, it's too big for me. send a screenshot of it or just tell me the total and who's in";
/** T-229 r2: the line never had the photo ready, even after retrying. */
export const RECEIPT_UNAVAILABLE_TEXT =
  "your photo didn't come through on my end. send it again or just tell me the total and who's in";

/**
 * The vision API's per-image limit applies to the base64 payload, which is
 * 4/3 of the bytes: a file that encodes past it gets the "too big" line
 * before any model call (T-229 r2), never an API rejection.
 */
export const VISION_MAX_IMAGE_BASE64_BYTES = 5 * 1024 * 1024;

/** Length of `bytes` once base64-encoded (padded). */
export function base64Length(bytes: number): number {
  return 4 * Math.ceil(bytes / 3);
}

const CANNOT_OPEN_TEXT = {
  unsupported_format: RECEIPT_FORMAT_TEXT,
  too_large: RECEIPT_TOO_BIG_TEXT,
  unavailable: RECEIPT_UNAVAILABLE_TEXT,
} as const;

/** `<repo>/.trav/attachments/`: where a live line saves members' photos for the reader. */
export function defaultAttachmentsDir(): string {
  return join(repoRoot(), '.trav', 'attachments');
}

function sniff(bytes: Uint8Array): ReceiptMediaType | undefined {
  const b = (i: number): number => bytes[i] ?? -1;
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (
    b(0) === 0x52 &&
    b(1) === 0x49 &&
    b(2) === 0x46 &&
    b(3) === 0x46 &&
    b(8) === 0x57 &&
    b(9) === 0x45
  )
    return 'image/webp';
  return undefined;
}

/**
 * Reads an attachment from disk, only inside `roots` (default: the repo's
 * `fixtures/` and `.trav/attachments/`). Remote URLs, paths that resolve
 * outside the roots (symlinks included), oversized files and anything that
 * isn't really a PNG/JPEG/WebP are refused (`undefined`).
 */
export function createLocalImageReader(
  opts: { readonly roots?: readonly string[]; readonly maxBytes?: number } = {},
): ReceiptImageReader {
  const base = repoRoot();
  const roots = (opts.roots ?? [join(base, 'fixtures'), defaultAttachmentsDir()]).map((r) => {
    try {
      return realpathSync(r);
    } catch {
      return resolve(r);
    }
  });
  const maxBytes = opts.maxBytes ?? RECEIPT_MAX_IMAGE_BYTES;
  return (attachment) => {
    try {
      const uri = attachment.uri;
      if (/^[a-z][a-z0-9+.-]*:/i.test(uri) && !uri.startsWith('file:'))
        return Promise.resolve(undefined);
      const raw = uri.startsWith('file:') ? fileURLToPath(uri) : uri;
      const abs = isAbsolute(raw) ? raw : resolve(base, raw);
      const real = realpathSync(abs);
      if (!roots.some((r) => real === r || real.startsWith(r + sep)))
        return Promise.resolve(undefined);
      const st = statSync(real);
      if (!st.isFile() || st.size === 0 || st.size > maxBytes) return Promise.resolve(undefined);
      const bytes = readFileSync(real);
      const mediaType = sniff(bytes);
      if (mediaType === undefined) return Promise.resolve(undefined);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      return Promise.resolve({ bytes, mediaType, sha256 });
    } catch {
      return Promise.resolve(undefined);
    }
  };
}

// ---------- the flow ----------

export interface ReceiptFlowDeps {
  readonly stores: Stores;
  readonly model: ModelClient;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  /** Default: `createLocalImageReader()`. */
  readonly readImage?: ReceiptImageReader;
}

interface Base {
  readonly group: Group;
  /** Every member of the group, in group order. */
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  /** The sender, identity-resolved from the channel (SAFETY §2.5). */
  readonly me: Member;
  readonly messageId: MessageId;
  readonly at: IsoDateTime;
}

export interface ReceiptPhotoInput extends Base {
  readonly lane: 'group' | 'dm';
  readonly attachment: Attachment;
  /** The sender's own words with the photo (quoted lines removed). */
  readonly text: string;
}

export interface ReceiptTextInput extends Base {
  readonly text: string;
  readonly replyToMessageId?: MessageId;
  /** Addressed to Trav (mention, reply to Trav, inside the reply window). */
  readonly addressed: boolean;
  /**
   * A booking proposal is waiting on approval in this group. A bare "yes" /
   * "no" that doesn't reply to the receipt card is then ambiguous, so it is
   * left to the approval flow; the receipt still takes a 👍 or a reply.
   */
  readonly otherPending?: boolean;
  /** Explicitly to Trav ("@trav", "trav, …", a reply to Trav), not just inside the reply window. */
  readonly mentioned?: boolean;
  /** The group thread's latest message before this one (a bare "ok" counts only right under the card). */
  readonly lastMessageId?: MessageId;
}

export interface ReceiptAnswerInput {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly me: Member | null;
  readonly cardMessageId: MessageId;
  readonly intent: 'confirm' | 'drop';
}

export interface ReceiptOutcome {
  readonly drafts: readonly Outbound[];
  readonly note: string;
  readonly modelSources: readonly ResponseSource[];
}

export interface ReceiptFlow {
  /**
   * A photo from a member (group: addressed to Trav; DM: always).
   * `undefined` ⇒ neither the words nor the photo look like a receipt: not for this flow.
   */
  photo(input: ReceiptPhotoInput): Promise<ReceiptOutcome | undefined>;
  /** Words about an open receipt (claims, fixes, "yes", "no"); `undefined` ⇒ not for this flow. */
  text(input: ReceiptTextInput): ReceiptOutcome | undefined;
  /** 👍/👎/button on a card this flow posted; `undefined` ⇒ not one of ours. */
  answer(input: ReceiptAnswerInput): ReceiptOutcome | undefined;
  /** True for a "read it" card this flow posted (current or superseded). */
  owns(messageId: MessageId): boolean;
  /** True when `text` may want this member's message (a reply on our card, or an open receipt). */
  wants(groupId: string, memberId: MemberId, replyToMessageId?: MessageId): boolean;
  reset(): void;
}

interface OpenReceipt {
  readonly scanId: string;
  readonly groupId: string;
  readonly tripId: string;
  readonly poster: MemberId;
  /**
   * Whose 👍 logs it: the poster, or, when the poster is a minor, their
   * guardian (else the group's adults). A minor never confirms money (VOICE §8).
   */
  readonly confirmers: readonly MemberId[];
  readonly photoMessageId: MessageId;
  readonly postedAt: IsoDateTime;
  readonly occurredAt: IsoDateTime;
  /** What the photo says; T-596: one total line at the caption's amount once the poster picks it. */
  checked: CheckedReceipt;
  readonly expenseId: ExpenseId;
  readonly description: string;
  readonly activityId?: string;
  /** The plan roster the table came from (the expense links to the plan only inside it). */
  readonly planRoster: readonly MemberId[];
  /** T-596: looked up again when the poster picks the caption's total. */
  duplicate?: {
    readonly amount: Expense['amount'];
    readonly description: string;
    readonly payer: string;
  };
  state: ClaimState;
  /**
   * Questions that block logging (a 👍 or Log it asks them again):
   * T-596 the caption's total differs from the receipt's (`total` is what was
   * said); T-585 who's in can't be settled from the caption (`who`).
   */
  blocked: {
    total?: Expense['amount'] | undefined;
    who?: string | undefined;
    again?: boolean;
    /**
     * T-685: a minor's caption said who's in or who had what while the total
     * was asked about: once a confirmer picks the total, who's in is asked.
     * Round 5: also a caption whose who's-in was thrown away (minor-safety bail-out).
     */
    minorCaption?: boolean | undefined;
  };
  /** r1 #1: the table is a list the words named (the card names them). */
  listed: boolean;
  /**
   * T-741: a minor's guardian may answer a who's-in block raised about that
   * minor (the block only: Log it stays the confirmers'). Never a minor.
   */
  whoAnswerers?: readonly MemberId[] | undefined;
  /**
   * T-741 round 2: who the poster named in the refused list ("rounds for me and
   * crowley" → Arjun, Crowley). A guardian's answer stays inside it.
   */
  refusedList?: readonly MemberId[] | undefined;
  cardMessageId: MessageId;
  lastActivityAt: IsoDateTime;
  status: 'open' | 'logged' | 'dropped';
}

export function createReceiptFlow(deps: ReceiptFlowDeps): ReceiptFlow {
  const { stores, model, ids, clock } = deps;
  const readImage = deps.readImage ?? createLocalImageReader();
  const receipts = new Map<string, OpenReceipt>();
  const byCard = new Map<MessageId, string>();
  const byImage = new Map<string, string>();

  const rctx = (group: Group, members: readonly Member[], trip: Trip | null): RenderContext => ({
    groupId: group.groupId,
    members,
    timeZone: trip?.timeZone ?? 'UTC',
    now: clock.now(),
    ids,
  });
  const order = (members: readonly Member[]): MemberId[] => members.map((m) => m.memberId);
  const splitContext = (members: readonly Member[]): ledger.SplitContext => ({
    memberOrder: order(members),
    participantsUniverse: activeMembers(members).map((m) => m.memberId),
  });
  const text = (
    b: { group: Group },
    to: OutboundMessage['to'],
    t: string,
    /** T-290: the expense words a ledger line echoes (`OutboundMessage.ledgerRecord`). */
    echoes: readonly string[] = [],
  ): OutboundMessage => ({
    id: ids.next('msg'),
    groupId: b.group.groupId,
    to,
    text: t,
    ...(echoes.length > 0 ? { ledgerRecord: { echoes } } : {}),
  });
  const ageMs = (iso: IsoDateTime): number => parseIso(clock.now()) - parseIso(iso);

  /** T-589: an adult in this chat other than the sender, for the examples in Trav's asks. */
  function exampleName(members: readonly Member[], sender: MemberId): string | undefined {
    const m = activeMembers(members).find(
      (x) => x.memberId !== sender && !safety.isMinor(x, clock.now()),
    );
    const first = m?.displayName.trim().split(/\s+/)[0]?.toLowerCase();
    return first !== undefined && first.length > 0 ? first : undefined;
  }

  /**
   * T-585: the caption's (or an answer's) "who's in", read by the chat
   * expense parser (`readCaptionRoster`) so a receipt and a typed expense
   * agree: "me and crowley" is the two of them, "everyone but henry" leaves
   * Henry out, "me and bob" (nobody called Bob here) is a question.
   * "everyone" keeps the table the receipt already has (the plan's roster).
   */
  function rosterReader(
    o: OpenReceipt,
    members: readonly Member[],
    sender: MemberId,
    neutral: boolean,
    group: Group,
    /**
     * round 5 ruling: told when a caption's who's-in is thrown away (the card
     * then blocks), with the members it was refused for (T-741).
     */
    onRefused?: (minors: readonly MemberId[], list: readonly MemberId[]) => void,
  ): (clauses: readonly string[], payer: MemberId, others?: readonly string[]) => RosterRead {
    const noDrinks = noDrinksFor(group, members);
    const people = activeMembers(members).map((m) => ({
      memberId: m.memberId,
      displayName: m.displayName,
    }));
    const ectx: ExpenseTextContext = {
      senderMemberId: sender,
      members: people,
      tripCurrency: null,
      familyTab: false,
      now: clock.now(),
    };
    const example = exampleName(members, sender);
    const names = new Set(
      people.flatMap((p) => {
        // T-701: accents folded on both sides ("jose" is José)
        const full = foldAccents(p.displayName.trim().toLowerCase());
        return [full, full.split(/\s+/)[0] ?? full];
      }),
    );
    /** "me", "chase and crowley": a clause that is nothing but people. */
    const onlyPeople = (c: string): boolean => {
      const words = c.split(/[\s&+]+/).filter((w) => w.length > 0);
      return (
        words.length > 0 &&
        words.every(
          (w) =>
            /^(?:and|i|me|myself|too|also|only|just)$/.test(w) ||
            names.has(foldAccents(w.replace(/'s$|s'$/, ''))),
        ) &&
        words.some((w) => !/^(?:and|too|also|only|just)$/.test(w))
      );
    };
    return (clauses, payer, others = []) => {
      // r1 #4: only the clauses about people are read together ("me and
      // crowley" beside "piotr had the fries" stays a list of two)
      const single = clauses.map((c) => readCaptionRoster(c, ectx, payer));
      const shaped = clauses.map((c, i) => {
        const one = single[i]!;
        // a request ("get the 5 of us tickets") is not about this receipt
        if (REQUEST_WORDS.test(c)) return false;
        const placed =
          one.spec !== undefined &&
          !(one.spec.kind === 'vague' && one.spec.phrase === 'names') &&
          (one.spec.kind !== 'count' || COUNT_ONLY.test(c.trim()));
        return placed || one.unknown !== undefined || onlyPeople(c);
      });
      if (!shaped.some(Boolean)) return { kind: 'none' };
      const read = readCaptionRoster(clauses.filter((_, i) => shaped[i]).join(', '), ectx, payer);
      // SC r1 #3: where a minor reads it (or ages are unconfirmed), the word is
      // never echoed, so the line always goes out
      const consumed = shaped;
      const vague: RosterRead = {
        kind: 'question',
        question: receiptWhoIsInText(undefined, example),
        consumed,
      };
      if (read.unknown !== undefined)
        return neutral
          ? vague
          : { kind: 'question', question: receiptWhoIsInText(read.unknown, example), consumed };
      const spec = read.spec;
      if (spec === undefined) return { kind: 'none' };
      // Round 1 and 2 reviews (T-629, fail closed): "<thing> for …" whose table
      // would hold a minor says who's in only for a known non-drink occasion
      // ("kebab", "dinner", "taxi"). "pints", "rounds", "g&ts", "bevvies",
      // "night out", "nightcaps for me, dean and crowley" are not read as who's
      // in at all: they go down the claim path (a drink there is refused)
      const unsafeFor = clauses.some((c, i) => {
        if (shaped[i] !== true) return false;
        const thing = captionForThing(c);
        // round 3 review: a second "for" ("dinner for me and crowley for the pints") fails closed
        return (
          thing !== undefined &&
          (drinkForPeople(c) || !SAFE_OCCASION.test(thing) || /\bfor\b.*\bfor\b/i.test(c))
        );
      });
      // round 4 review: only a list adds anyone to the table; "everyone" and
      // "everyone but dean" never do, so they read as before. Round 5 (safety):
      // an except form that removes more than one person and leaves a noDrinks
      // member at the table narrows it the way a list does, so it fails closed too
      const exceptNarrows =
        spec.kind === 'except' &&
        spec.ids.length > 1 &&
        o.planRoster.some((id) => !spec.ids.includes(id) && noDrinks(id));
      // T-740: a bare "for me and lily" in its own clause is for whatever the
      // other clauses are ("rounds $160, for me and lily", "cañas on me, for …")
      const bareFor =
        clauses.some((c, i) => shaped[i] === true && /^for\s/.test(c.trim())) &&
        [
          ...clauses.filter((_, i) => shaped[i] !== true).map((c) => ({ c, placed: false })),
          ...others.map((c) => ({ c, placed: true })),
        ].some(({ c, placed }) => unsafeThing(c, placed, o.checked.lines));
      if (
        (unsafeFor || bareFor) &&
        ((spec.kind === 'list' && spec.ids.some(noDrinks)) || exceptNarrows)
      ) {
        const list =
          spec.kind === 'list' ? spec.ids : o.planRoster.filter((id) => !spec.ids.includes(id));
        if (onRefused === undefined) return { kind: 'none' };
        onRefused(list.filter(noDrinks), list);
        // T-754 round 3: the thrown-away clauses say nothing; the other claims
        // stand for when who's in is answered
        return { kind: 'refused', consumed };
      }
      /** "everyone", "all of us", "the 6 of us": the table the receipt came with. */
      const everyone: RosterRead = {
        kind: 'ops',
        ops: [{ op: 'table', memberIds: o.planRoster }],
        consumed,
      };
      switch (spec.kind) {
        case 'vague':
          // "me and the girls", "some of us": a group nobody can name for them.
          // A stray name ("arjun maybe kinda the burrata thing") is a claim Trav
          // couldn't place, so it gets the who-had-what question as before.
          return spec.phrase === 'names' ? { kind: 'none' } : vague;
        case 'count':
          if (spec.n === o.planRoster.length) return everyone;
          return spec.n === o.state.table.length ? { kind: 'ops', ops: [], consumed } : vague;
        case 'everyone':
          return everyone;
        case 'except':
          return { kind: 'ops', ops: [{ op: 'exclude', memberIds: spec.ids }], consumed };
        case 'list': {
          // A minor named in the list stays in it: the ledger folds their share
          // to their guardian, and the card shows it that way, naming the
          // guardian (SC r1 #1). With no guardian to carry it: ask.
          for (const id of spec.ids) {
            const m = members.find((x) => x.memberId === id);
            if (m === undefined || !safety.isMinor(m, clock.now())) continue;
            const guardian = activeMembers(members).find(
              (x) => x.memberId === m.guardianMemberId && !safety.isMinor(x, clock.now()),
            );
            // T-691: with the reason, never the minor's name
            if (guardian === undefined)
              return {
                kind: 'question',
                question: `${RECEIPT_UNCOVERED_SHARE_TEXT} ${receiptWhoIsInText(undefined, example)}`,
                consumed,
              };
          }
          return spec.ids.length === 0
            ? vague
            : { kind: 'ops', ops: [{ op: 'table', memberIds: spec.ids }], consumed };
        }
      }
    };
  }

  function claimContext(
    o: OpenReceipt,
    group: Group,
    members: readonly Member[],
    sender: MemberId,
    trip: Trip | null,
    caption = false,
    onRosterRefused?: (minors: readonly MemberId[], list: readonly MemberId[]) => void,
  ): ClaimContext {
    const example = exampleName(members, sender);
    const minorIds = activeMembers(members)
      .filter((m) => safety.isMinor(m, clock.now()))
      .map((m) => m.memberId);
    return {
      ...(caption ? { caption: true } : {}),
      ...(minorIds.length > 0 ? { minorIds } : {}),
      members: activeMembers(members).map((m) => ({
        memberId: m.memberId,
        displayName: m.displayName,
      })),
      senderId: sender,
      lines: o.checked.lines,
      table: o.state.table,
      // T-290 r2 #1: who-had-what questions never name a line where a minor reads them
      // T-305: and where the group's ages are unconfirmed
      neutralItems:
        safety.isFamilyMode(group, members, clock.now()) ||
        safety.groupAgeUnconfirmed(group, members, clock.now()),
      // T-589: on a family tab nothing splits, so who's in is never read or asked
      ...(ledger.isFamilyPot(trip)
        ? {}
        : {
            roster: rosterReader(
              o,
              members,
              sender,
              safety.isFamilyMode(group, members, clock.now()) ||
                safety.groupAgeUnconfirmed(group, members, clock.now()),
              group,
              onRosterRefused,
            ),
          }),
      ...(example !== undefined ? { exampleName: example } : {}),
    };
  }

  function provisional(o: OpenReceipt, members: readonly Member[]): Expense | undefined {
    const built = buildSplit(o.state, o.checked.lines, order(members));
    if (built === undefined) return undefined;
    return {
      expenseId: o.expenseId,
      groupId: o.groupId,
      tripId: o.tripId,
      description: o.description,
      merchantDisplay: o.checked.merchant,
      category: o.checked.category,
      amount: o.checked.total,
      paidBy: [{ memberId: o.state.payer, amount: o.checked.total }],
      split: built.split,
      source: 'receipt_photo',
      sourceRef: { kind: 'message', id: o.photoMessageId },
      ...(o.activityId !== undefined && built.participants.every((p) => o.planRoster.includes(p))
        ? { activityId: o.activityId }
        : {}),
      occurredAt: o.occurredAt,
      createdAt: clock.now(),
      createdBy: o.poster,
      status: 'logged',
    };
  }

  /**
   * SC r1 #1, #2: the shares as the ledger will carry them when a minor has a
   * share: each minor's is on their guardian, named. `undefined` when no
   * minor has a share (or one has no guardian: T-623).
   */
  function foldedView(expense: Expense, members: readonly Member[]): FoldedView | undefined {
    const ctx = splitContext(members);
    const shares = ledger.computeShares(expense, ctx);
    const folding = ledger.minorFolding(members, clock.now());
    const minorShares = shares.filter(
      (s) => folding.guardianOf.has(s.memberId) && s.amount.amountMinor !== 0,
    );
    if (minorShares.length === 0) return undefined;
    // SC r2 #2: a guardian-less minor's share is caught in card() first; never fall
    // back to an unfolded count here
    const folded = ledger.foldShares(shares, folding, ctx.memberOrder);
    const carriedBy = new Map<MemberId, MemberId>();
    for (const s of minorShares) carriedBy.set(s.memberId, folding.guardianOf.get(s.memberId)!);
    return {
      shares: folded
        .filter((s) => s.amount.amountMinor !== 0)
        .map((s) => ({
          memberId: s.memberId,
          amount: s.amount,
          minors: minorShares
            .filter((m) => carriedBy.get(m.memberId) === s.memberId)
            .map((m) => m.memberId),
          own: (shares.find((x) => x.memberId === s.memberId)?.amount.amountMinor ?? 0) !== 0,
        })),
      carriedBy,
    };
  }

  /**
   * SC r2 #2: a minor with a share and no guardian on file: nobody can carry
   * it, so the card asks who's in (neutral) instead of a split.
   */
  function unguardedMinorShare(
    o: OpenReceipt,
    members: readonly Member[],
    trip: Trip | null,
  ): boolean {
    if (ledger.isFamilyPot(trip)) return false;
    const expense = provisional(o, members);
    if (expense === undefined) return false;
    const folding = ledger.minorFolding(members, clock.now());
    return ledger
      .computeShares(expense, splitContext(members))
      .some(
        (s) =>
          s.amount.amountMinor !== 0 &&
          folding.guardianOf.has(s.memberId) &&
          folding.guardianOf.get(s.memberId) === null,
      );
  }

  /** The neutral who's-in question: never a word from the chat, never a minor's name. */
  function neutralWhoIsIn(o: OpenReceipt, members: readonly Member[]): string {
    return receiptWhoIsInText(undefined, exampleName(members, o.confirmers[0] ?? o.poster));
  }

  /** T-691, T-692: the reason (a share nobody can carry), then the neutral who's-in question. */
  function uncoveredWhoIsIn(o: OpenReceipt, members: readonly Member[]): string {
    return `${RECEIPT_UNCOVERED_SHARE_TEXT} ${neutralWhoIsIn(o, members)}`;
  }

  /**
   * T-629: someone a drink line must never go on: a known minor, or, where
   * ages are restricted (family mode, or unconfirmed), anyone who is not a
   * confirmed adult (fail closed, as `mayChangeLedger`).
   */
  function noDrinksFor(group: Group, members: readonly Member[]): (id: MemberId) => boolean {
    const now = clock.now();
    const restricted =
      safety.isFamilyMode(group, members, now) || safety.groupAgeUnconfirmed(group, members, now);
    return (id) => {
      const m = members.find((x) => x.memberId === id);
      if (m === undefined) return restricted;
      if (safety.isMinor(m, now)) return true;
      return restricted && !safety.isConfirmedAdult(m, now);
    };
  }

  function hasDrinkLine(o: OpenReceipt, lineIds: readonly string[]): boolean {
    return lineIds.some((id) => {
      const l = o.checked.lines.find((x) => x.lineId === id);
      return l !== undefined && isDrinkLine(l.label);
    });
  }

  /**
   * T-629: a claim that puts a drink line on someone `noDrinksFor` names
   * ("the vermut was for everyone" with a minor at the table) changes nothing.
   */
  function drinkRefusal(o: OpenReceipt, group: Group, members: readonly Member[]): ClaimRefusal {
    const no = noDrinksFor(group, members);
    return (who, target) =>
      who.some(no) &&
      ('lineIds' in target
        ? hasDrinkLine(o, target.lineIds)
        : unclaimedDrink(o, target.restExcept));
  }

  /** T-720: a drink line not in `claimed` (what a rest claim would take). */
  function unclaimedDrink(o: OpenReceipt, claimed: readonly string[]): boolean {
    return o.checked.lines.some(
      (l) => l.kind === 'item' && !claimed.includes(l.lineId) && isDrinkLine(l.label),
    );
  }

  /** Posts (or re-posts) the card for the receipt's current state. */
  function card(
    o: OpenReceipt,
    b: { group: Group; members: readonly Member[]; trip: Trip | null },
    question?: string,
  ): Outbound {
    if (
      o.blocked.total === undefined &&
      o.blocked.who === undefined &&
      unguardedMinorShare(o, b.members, b.trip)
    )
      o.blocked.who = uncoveredWhoIsIn(o, b.members);
    const blocking =
      o.blocked.total !== undefined
        ? o.blocked.again === true
          ? receiptWhichTotalAgainText(formatMoney(o.blocked.total), formatMoney(o.checked.total))
          : receiptWhichTotalText(formatMoney(o.blocked.total), formatMoney(o.checked.total))
        : o.blocked.who;
    if (blocking !== undefined) {
      // T-585, T-596: what Trav read and the one question, no Log it until it's answered
      const payer = nameOf({ members: b.members }, o.state.payer);
      const neutral =
        safety.isFamilyMode(b.group, b.members, clock.now()) ||
        safety.groupAgeUnconfirmed(b.group, b.members, clock.now());
      const head = neutral
        ? `read it: ${formatMoney(o.checked.total)} on ${payer}`
        : `read it: ${o.checked.merchant}, ${formatMoney(o.checked.total)} on ${payer}`;
      const msg = text(
        b,
        { kind: 'group' },
        `${head}\n${blocking}`,
        neutral ? [] : [o.checked.merchant],
      );
      o.cardMessageId = msg.id;
      byCard.set(msg.id, o.scanId);
      return msg;
    }
    const expense = provisional(o, b.members);
    if (expense === undefined) {
      // T-290 r2 #1: in a family-mode group the question never names the merchant
      const payer = nameOf({ members: b.members }, o.state.payer);
      // T-305: and where the group's ages are unconfirmed
      return safety.isFamilyMode(b.group, b.members, clock.now()) ||
        safety.groupAgeUnconfirmed(b.group, b.members, clock.now())
        ? text(
            b,
            { kind: 'group' },
            `who's in on the ${formatMoney(o.checked.total)} ${payer} just paid?`,
          )
        : text(
            b,
            { kind: 'group' },
            `who's in on the ${formatMoney(o.checked.total)} at ${o.checked.merchant}?`,
            [o.checked.merchant],
          );
    }
    const msg = renderReceiptRead(
      {
        expense,
        splitContext: splitContext(b.members),
        excluded: o.state.excluded,
        lowConfidence: o.checked.lowConfidence,
        itemInfo: o.state.itemInfo || !o.checked.itemized,
        ...(question !== undefined ? { question } : {}),
        ...(o.duplicate !== undefined ? { duplicate: o.duplicate } : {}),
        poster: o.poster,
        confirmers: o.confirmers,
        ...(ledger.isFamilyPot(b.trip) ? { familyTab: true } : {}),
        ...(o.listed ? { namedTable: true } : {}),
        ...((): { folded?: FoldedView } => {
          const f = ledger.isFamilyPot(b.trip) ? undefined : foldedView(expense, b.members);
          return f !== undefined ? { folded: f } : {};
        })(),
      },
      rctx(b.group, b.members, b.trip),
    );
    o.cardMessageId = msg.id;
    byCard.set(msg.id, o.scanId);
    return msg;
  }

  /**
   * Who was at the table: the roster of the plan the receipt belongs to (the
   * latest one that had started by the receipt's time, else the next one
   * about to), with the poster in it; else everyone. A receipt printed at
   * 23:01 belongs to the 21:30 dinner, not to the 23:30 bar crawl.
   */
  function receiptTable(
    trip: Trip,
    members: readonly Member[],
    poster: MemberId,
    at: IsoDateTime,
  ): { readonly participants: readonly MemberId[]; readonly activityId?: string } {
    const t = parseIso(at);
    const plans = plansAt(activityWindows(stores.group.trips, trip, members), at).filter(
      (p) => p.inMemberIds.includes(poster) && p.inMemberIds.length >= 2,
    );
    const started = plans
      .filter((p) => parseIso(p.startsAt!) <= t)
      .sort((a, b) => parseIso(b.startsAt!) - parseIso(a.startsAt!));
    const upcoming = plans
      .filter((p) => parseIso(p.startsAt!) > t)
      .sort((a, b) => parseIso(a.startsAt!) - parseIso(b.startsAt!));
    const plan = started[0] ?? upcoming[0];
    if (plan === undefined) return { participants: activeMembers(members).map((m) => m.memberId) };
    return { participants: plan.inMemberIds, activityId: plan.activityId };
  }

  function findDuplicate(
    trip: Trip,
    checked: CheckedReceipt,
    occurredAt: IsoDateTime,
    members: readonly Member[],
  ): OpenReceipt['duplicate'] {
    const at = parseIso(occurredAt);
    const hit = stores.group.expenses
      .listByTrip(trip.tripId)
      .find(
        (e) =>
          e.status === 'logged' &&
          e.amount.currency === checked.total.currency &&
          e.amount.amountMinor === checked.total.amountMinor &&
          Math.abs(parseIso(e.occurredAt) - at) <= RECEIPT_DUPLICATE_WINDOW_MS,
      );
    if (hit === undefined) return undefined;
    const payer = hit.paidBy[0]?.memberId;
    return {
      amount: hit.amount,
      description: hit.description.toLowerCase(),
      payer:
        payer !== undefined && members.some((m) => m.memberId === payer)
          ? nameOf({ members }, payer)
          : 'someone',
    };
  }

  /** T-741: the adult guardians on file of these members (minors only), group order. */
  function guardiansOf(ids: readonly MemberId[], members: readonly Member[]): MemberId[] {
    const now = clock.now();
    const out = new Set<MemberId>();
    for (const id of ids) {
      const m = members.find((x) => x.memberId === id);
      if (m === undefined || !safety.isMinor(m, now)) continue;
      const g = activeMembers(members).find(
        (x) => x.memberId === m.guardianMemberId && !safety.isMinor(x, now),
      );
      if (g !== undefined) out.add(g.memberId);
    }
    return order(members).filter((id) => out.has(id));
  }

  function isMinorId(id: MemberId, members: readonly Member[]): boolean {
    const m = members.find((x) => x.memberId === id);
    return m !== undefined && safety.isMinor(m, clock.now());
  }

  /** Adults only: the poster, else the minor's guardian, else every adult in the group. */
  function confirmersFor(poster: Member, members: readonly Member[]): MemberId[] {
    const adults = activeMembers(members).filter((m) => !safety.isMinor(m, clock.now()));
    if (adults.some((m) => m.memberId === poster.memberId)) return [poster.memberId];
    const guardian = adults.find((m) => m.memberId === poster.guardianMemberId);
    return guardian !== undefined ? [guardian.memberId] : adults.map((m) => m.memberId);
  }

  /** Who paid is the confirmers' call, and never a minor (VOICE §8). */
  function payerOpsFrom(
    ops: readonly ClaimOp[],
    sender: MemberId,
    o: Pick<OpenReceipt, 'confirmers' | 'poster'>,
    members: readonly Member[],
  ): ClaimOp[] {
    const mayName = o.confirmers.includes(sender) || sender === o.poster;
    return ops.filter((op) => op.op !== 'payer' || (mayName && !isMinorId(op.memberId, members)));
  }

  /** Ops that change who is at the table (SC r1 #4: the confirmers' call only). */
  function isRosterOp(op: ClaimOp): boolean {
    return op.op === 'table' || op.op === 'exclude' || op.op === 'include';
  }

  /**
   * What a member's words may change: the payer and the table only for the
   * confirmers (SC r1 #4, r1 #1); an item claimed for a minor goes on their
   * guardian, never on the minor (SC r1 #2); with no guardian, it is dropped.
   */
  function allowedOps(
    ops: readonly ClaimOp[],
    sender: MemberId,
    o: OpenReceipt,
    members: readonly Member[],
    group: Group,
    mayAnswerWho = false,
  ): {
    readonly ops: ClaimOp[];
    readonly refusedRoster: boolean;
    /** T-629: a claim put a drink line on a minor (or a member of unconfirmed age): dropped. */
    readonly minorDrink: boolean;
    /** T-692: an item claimed for a minor nobody can carry (no guardian): dropped. */
    readonly uncovered: boolean;
    /**
     * T-742: the members a refused "<thing> for <people>" claim named that a
     * drink can't go on (its list was the writer saying who's in).
     */
    readonly refusedFor: readonly MemberId[];
    /** T-741 round 2: everyone those refused lists named. */
    readonly refusedForList: readonly MemberId[];
  } {
    // SC r2 #1: a minor's words never set who's in, who had what or who pays
    if (isMinorId(sender, members))
      return {
        ops: [],
        refusedRoster: false,
        minorDrink: false,
        uncovered: false,
        refusedFor: [],
        refusedForList: [],
      };
    // T-741: a guardian answering a who's-in block about their minor may say who's in
    const confirmer = o.confirmers.includes(sender) || mayAnswerWho;
    const refusedFor: MemberId[] = [];
    const refusedForList: MemberId[] = [];
    const noDrinks = noDrinksFor(group, members);
    let refusedRoster = false;
    let minorDrink = false;
    let uncovered = false;
    const guardianOf = (id: MemberId): MemberId | undefined => {
      const m = members.find((x) => x.memberId === id);
      if (m === undefined || !safety.isMinor(m, clock.now())) return id;
      const g = activeMembers(members).find(
        (x) => x.memberId === m.guardianMemberId && !safety.isMinor(x, clock.now()),
      );
      return g?.memberId;
    };
    const mapRef = (ref: PeopleRef): PeopleRef | undefined => {
      if (ref.kind !== 'members') return ref;
      const ids: MemberId[] = [];
      for (const id of ref.ids) {
        const g = guardianOf(id);
        if (g === undefined) return undefined;
        ids.push(g);
      }
      return { kind: 'members', ids: [...new Set(ids)] };
    };
    const out: ClaimOp[] = [];
    /** Lines claimed so far (the receipt's, then this message's), for a rest claim. */
    const claimed = Object.entries(o.state.claims)
      .filter(([, v]) => v.length > 0)
      .map(([k]) => k);
    for (const op of payerOpsFrom(ops, sender, o, members)) {
      if (isRosterOp(op) && !confirmer) {
        refusedRoster = true;
        continue;
      }
      // T-629: an adult's word that a minor had a drink changes nothing (checked
      // before the share moves to the guardian, where the minor no longer shows)
      if (
        op.op === 'claim' &&
        op.people.kind === 'members' &&
        op.people.ids.some(noDrinks) &&
        hasDrinkLine(o, op.lineIds)
      ) {
        minorDrink = true;
        if (op.forShape === true) {
          refusedFor.push(...op.people.ids.filter(noDrinks));
          refusedForList.push(...op.people.ids);
        }
        continue;
      }
      if (op.op === 'only' && op.memberIds.some(noDrinks) && hasDrinkLine(o, op.lineIds)) {
        minorDrink = true;
        continue;
      }
      // T-720: "crowley had the rest", "the rest was me and crowley": the rest
      // takes every line nobody claimed, drinks included (a table or count is
      // checked in `applyClaims` through `drinkRefusal`, once it is resolved)
      if (
        op.op === 'rest' &&
        op.people.kind === 'members' &&
        op.people.ids.some(noDrinks) &&
        unclaimedDrink(o, claimed)
      ) {
        minorDrink = true;
        if (op.forShape === true) {
          refusedFor.push(...op.people.ids.filter(noDrinks));
          refusedForList.push(...op.people.ids);
        }
        continue;
      }
      if (op.op === 'claim') claimed.push(...op.lineIds);
      if (op.op === 'claim' || op.op === 'rest') {
        const people = mapRef(op.people);
        if (people === undefined) {
          uncovered = true; // T-692: never dropped silently
          continue;
        }
        out.push({ ...op, people });
        continue;
      }
      out.push(op);
    }
    return {
      ops: out,
      refusedRoster,
      minorDrink,
      uncovered,
      refusedFor: [...new Set(refusedFor)],
      refusedForList: [...new Set(refusedForList)],
    };
  }

  /** "only Arjun can change who's in on this one" (a roster change from someone else). */
  function onlyConfirmerText(o: OpenReceipt, members: readonly Member[]): string {
    const who = o.confirmers.length === 1 ? o.confirmers[0]! : o.poster;
    return `only ${nameOf({ members }, who)} can change who's in on this one`;
  }

  /** r1 #1: the card names who's in once words set the table to a list. */
  function setsList(ops: readonly ClaimOp[], o: OpenReceipt): boolean {
    return ops.some(
      (op) =>
        op.op === 'table' &&
        !(
          op.memberIds.length === o.planRoster.length &&
          op.memberIds.every((id) => o.planRoster.includes(id))
        ),
    );
  }

  async function photo(input: ReceiptPhotoInput): Promise<ReceiptOutcome | undefined> {
    const sources: ResponseSource[] = [];
    const { group, members, trip, me } = input;
    // "@trav look at this view" is a photo, not a receipt: without receipt
    // words in the caption, only a transcription that reads like a receipt
    // starts this flow; anything else goes back to the normal loop (r1 #4).
    const receipty = captionLooksLikeReceipt(input.text);
    const back: OutboundMessage['to'] =
      input.lane === 'dm' ? { kind: 'member', memberId: me.memberId } : { kind: 'group' };
    const unreadable = (note: string): ReceiptOutcome => ({
      // VOICE §4.10 D: a DM to the poster, two lines max, no money moved.
      drafts: [
        text(
          input,
          { kind: 'member', memberId: me.memberId },
          forFamilyPot(RECEIPT_UNREADABLE_TEXT, ledger.isFamilyPot(trip)),
        ),
      ],
      note,
      modelSources: sources,
    });
    if (trip === null) {
      if (!receipty) return undefined;
      return {
        drafts: [text(input, back, RECEIPT_NO_TRIP_TEXT)],
        note: 'receipt:no_trip',
        modelSources: [],
      };
    }
    // Only a photo that is plainly for Trav (receipt words, or nothing but the
    // photo and "@trav") hears that it couldn't be opened; anything else goes
    // on to the normal loop.
    const bare = input.text.replace(/@?\btrav\b[\s,:!?.]*/giu, '').trim().length === 0;
    const cannotOpenTurn = (why: keyof typeof CANNOT_OPEN_TEXT): ReceiptOutcome | undefined =>
      !receipty && !bare
        ? undefined
        : {
            drafts: [
              text(
                input,
                { kind: 'member', memberId: me.memberId },
                forFamilyPot(CANNOT_OPEN_TEXT[why], ledger.isFamilyPot(trip)),
              ),
            ],
            note: `receipt:unreadable:${why}`,
            modelSources: [],
          };
    const cannotOpen = input.attachment.unreadable;
    if (cannotOpen !== undefined) return cannotOpenTurn(cannotOpen);
    const image = await readImage(input.attachment);
    if (image === undefined) return receipty ? unreadable('receipt:unreadable:image') : undefined;
    // Past the vision limit once encoded: the honest line, no model call.
    if (base64Length(image.bytes.length) > VISION_MAX_IMAGE_BASE64_BYTES) {
      return cannotOpenTurn('too_large');
    }

    // The same photo again: one receipt, one card.
    const imageKey = `${group.groupId}:${input.lane}:${me.memberId}:${image.sha256}`;
    const prior = receipts.get(byImage.get(imageKey) ?? '');
    // Still the same receipt only while its card is open or its expense is
    // still on the tab: after a 👎 undo, a drop or the card expiring, a
    // re-post is read again.
    const priorLive =
      prior !== undefined &&
      (prior.status === 'logged'
        ? stores.group.expenses.get(prior.expenseId)?.status === 'logged'
        : isOpen(prior));
    if (prior !== undefined && priorLive) {
      const t =
        prior.status === 'logged'
          ? `already got that one: ${formatMoney(prior.checked.total)} ${prior.description}`
          : `already got that one, it's waiting on a 👍 from ${nameOf(
              { members },
              prior.confirmers.length === 1 ? prior.confirmers[0]! : prior.poster,
            )}`;
      return {
        drafts: [text(input, back, t, prior.status === 'logged' ? [prior.description] : [])],
        note: 'receipt:duplicate_image',
        modelSources: [],
      };
    }

    // 1. vision: the photo → a transcription (zero tools)
    const ocr = await model.complete({
      model: 'main',
      systemPromptId: RECEIPT_OCR_PROMPT_ID,
      system: RECEIPT_OCR_SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              mediaType: image.mediaType,
              dataBase64: Buffer.from(image.bytes).toString('base64'),
            },
            { type: 'text', text: RECEIPT_OCR_INSTRUCTION },
          ],
        },
      ],
      tools: [],
      maxTokens: 1500,
    });
    sources.push(ocr.source);
    const ocrText = ocr.text.trim();
    const scanId = ids.next('priv');
    const intakeDeps = { stores, clock, ids, group, members, trip };
    if (ocrText.length === 0 || ocrText === 'UNREADABLE' || ocrText === OFFLINE_NOT_SURE_TEXT) {
      return receipty ? unreadable('receipt:unreadable:ocr') : undefined;
    }
    if (!receipty && !ocrLooksLikeReceipt(ocrText)) return undefined;

    // 2. extraction over the transcription, wrapped as untrusted (M-08, zero tools)
    const wrapped = wrapUntrusted(ocrText, 'receipt_ocr', scanId);
    const ext = await model.complete({
      model: 'main',
      systemPromptId: RECEIPT_EXTRACT_PROMPT_ID,
      system: RECEIPT_EXTRACT_SYSTEM,
      messages: [{ role: 'user', content: `[image sha256:${image.sha256}]\n${wrapped}` }],
      tools: [],
      jsonSchema: RECEIPT_SCHEMA,
      maxTokens: 2000,
    });
    sources.push(ext.source);
    const parsed = ext.json === undefined ? null : parseReceiptJson(ext.json);

    // 3. screen the transcription once (injection.detected, owner-visible) and keep it private
    const checkedOrNull =
      parsed === null ? null : checkReceipt(parsed, ocrText, { injection: false });
    const dmItem =
      input.lane === 'dm' && parsed !== null && checkedOrNull !== null
        ? {
            amountMinor: checkedOrNull.total.amountMinor,
            currency: checkedOrNull.total.currency,
            merchantDisplay: checkedOrNull.merchant,
            ...(checkedOrNull.occurredAt !== undefined
              ? { occurredAt: receiptOccurredAt(checkedOrNull.occurredAt, input.at, trip) }
              : {}),
            category: checkedOrNull.category,
            ...(checkedOrNull.itemized ? { lineItems: checkedOrNull.lines } : {}),
          }
        : undefined;
    const screened = intakeDocument(
      {
        groupId: group.groupId,
        ownerMemberId: me.memberId,
        source: 'receipt_ocr',
        itemId: scanId,
        text: ocrText,
        ...(dmItem !== undefined ? { extracted: dmItem } : {}),
      },
      intakeDeps,
    );
    const injection = screened.matches.length > 0;
    stores.private.putReceiptScan(
      me.memberId,
      markPrivate({
        id: scanId,
        ownerMemberId: me.memberId,
        groupId: group.groupId,
        tripId: trip.tripId,
        createdAt: clock.now(),
        imageRef: `sha256:${image.sha256}`,
        ocrText,
        parsed,
        ...(input.lane === 'group' ? { postedInGroupMessageId: input.messageId } : {}),
        injectionDetected: injection,
      }),
    );
    if (parsed === null || checkedOrNull === null) return unreadable('receipt:unreadable:parse');

    // A photo in the DM lane is the owner's own: the "looks shared?" DM, nothing in the group.
    if (input.lane === 'dm') {
      return { drafts: screened.drafts, note: 'receipt:private', modelSources: sources };
    }

    const checked = checkReceipt(parsed, ocrText, { injection });
    if (checked.total.currency !== trip.currency) {
      return {
        drafts: [
          text(
            input,
            back,
            receiptCurrencyText(checked.total.currency, trip.currency, ledger.isFamilyPot(trip)),
          ),
        ],
        note: 'receipt:currency',
        modelSources: sources,
      };
    }

    // 4. the table, the poster's own words, the card
    // T-236 (S1): the printed date only when it fits the trip and the send time.
    const occurredAt = receiptOccurredAt(checked.occurredAt, input.at, trip);
    const plan = receiptTable(trip, members, me.memberId, occurredAt);
    const confirmers = confirmersFor(me, members);
    // A minor's receipt is on their guardian (VOICE §8: never a payer or debtor).
    const defaultPayer = isMinorId(me.memberId, members) ? confirmers[0] : me.memberId;
    if (defaultPayer === undefined) return undefined; // no adult in the group at all
    const o: OpenReceipt = {
      scanId,
      groupId: group.groupId,
      tripId: trip.tripId,
      poster: me.memberId,
      confirmers,
      photoMessageId: input.messageId,
      postedAt: clock.now(),
      occurredAt,
      checked,
      expenseId: ids.next('exp'),
      description: checked.merchant,
      ...(plan.activityId !== undefined ? { activityId: plan.activityId } : {}),
      planRoster: plan.participants,
      state: initialClaimState(defaultPayer, plan.participants),
      blocked: {},
      listed: false,
      cardMessageId: '',
      lastActivityAt: clock.now(),
      status: 'open',
    };
    const dup = findDuplicate(trip, checked, occurredAt, members);
    const familyPot = ledger.isFamilyPot(trip);
    let question: string | undefined;
    // T-596: a total in the caption that isn't the receipt's is asked about, never picked
    const said = captionTotal(input.text, members, me.memberId, trip, checked);
    if (said !== undefined) o.blocked.total = said;
    let rosterRefused = false;
    /** T-741: the minors a thrown-away who's-in was about (their guardians may answer). */
    const refusedAbout: MemberId[] = [];
    /** T-741 round 2: everyone the refused lists named. */
    const refusedList: MemberId[] = [];
    /** T-742: a "<thing> for <people>" claim turned down, the people a list of names. */
    let forRefused = false;
    const parse = parseClaims(
      input.text,
      claimContext(o, input.group, members, me.memberId, trip, true, (minors, list) => {
        rosterRefused = true;
        refusedAbout.push(...minors);
        refusedList.push(...list);
      }),
    );
    let occasion: string | undefined;
    if (parse.kind === 'question') question = parse.question;
    else {
      occasion = parse.occasion;
      const { ops, minorDrink, uncovered, refusedFor, refusedForList } = allowedOps(
        parse.ops,
        me.memberId,
        o,
        members,
        group,
      );
      // "drinks for everyone" (a table or a count, refused in `applyClaims`) is the
      // table as it is: the default split is what was asked, so it never blocks
      const applied = applyClaims(o.state, ops, order(members), drinkRefusal(o, group, members));
      // T-742, T-754: a refused list blocks even beside other claims, which stay
      // applied for when who's in is answered
      if (refusedFor.length > 0) {
        forRefused = true;
        refusedAbout.push(...refusedFor);
        refusedList.push(...refusedForList);
      }
      if (applied.kind === 'question') question = applied.question;
      else {
        o.state = { ...applied.state, itemInfo: hasItemInfo(ops) || applied.state.itemInfo };
        o.listed = setsList(ops, o);
      }
      // r1 #4: a claim question beside the roster: the table holds, the card asks
      if (parse.question !== undefined) question ??= parse.question;
      // T-629: a drink put on a minor changed nothing; the neutral which-line question
      // T-727: the neutral refused-claim line, never "couldn't match" (it did match)
      if (minorDrink || (applied.kind === 'state' && applied.refused === true))
        question ??= REFUSED_CLAIM_NEUTRAL_TEXT;
      // T-585: the caption's "who's in" names someone Trav can't place (the
      // poster's call; a minor poster's words don't set the table)
      if (parse.rosterQuestion !== undefined && o.confirmers.includes(me.memberId))
        o.blocked.who = parse.rosterQuestion;
      // T-692: an item for a minor nobody can carry blocks on who's in, with the reason
      // (on a family tab nothing splits, so nothing is asked: T-589)
      if (
        uncovered &&
        !familyPot &&
        o.blocked.who === undefined &&
        o.confirmers.includes(me.memberId)
      )
        o.blocked.who = uncoveredWhoIsIn(o, members);
    }
    // Round 5 ruling: the caption said who's in and Trav threw it away (a list
    // naming a minor, or "everyone but me and henry" leaving one at the table,
    // after "<thing> for"): the default table would charge people the poster
    // left out, so nothing is loggable until a confirmer says who's in
    // (neutral, as T-685; with a total asked about, once it's picked)
    // T-742: the same when the caption named who's in on a drink with a minor in
    // the list ("gin tonics for me and crowley"): that claim is refused, and the
    // whole-table split it leaves is not what the poster asked for
    if ((rosterRefused || forRefused) && !familyPot) {
      question = undefined;
      if (o.blocked.total === undefined) o.blocked.who = neutralWhoIsIn(o, members);
      else o.blocked.minorCaption = true;
      // T-741: the guardian of a minor it was about may answer it too
      const answerers = guardiansOf(refusedAbout, members).filter(
        (id) => !o.confirmers.includes(id),
      );
      if (answerers.length > 0) {
        o.whoAnswerers = answerers;
        o.refusedList = order(members).filter((id) => refusedList.includes(id));
      }
    }
    // SC r2 #1 / review r2 B: a minor's caption that said who's in or who had
    // what sets nothing, and the default split isn't shown in its place: a
    // confirmer says who's in (neutral, none of the minor's words)
    if (isMinorId(me.memberId, members) && !familyPot) {
      const said =
        parse.kind === 'question' ||
        parse.rosterQuestion !== undefined ||
        parse.rosterPlaced === true ||
        parse.ops.length > 0;
      question = undefined;
      if (said && o.blocked.total === undefined) o.blocked.who = neutralWhoIsIn(o, members);
      // T-685: with a total asked about too, who's in is asked once it's picked
      if (said && o.blocked.total !== undefined) o.blocked.minorCaption = true;
    }
    // T-589: on a family tab nothing splits, so there is no who-had-what to ask
    if (familyPot) question = undefined;
    const description =
      occasion !== undefined && checked.merchant !== 'that receipt'
        ? `${occasion} at ${checked.merchant}`
        : checked.merchant;
    const open: OpenReceipt = {
      ...o,
      description,
      ...(dup !== undefined ? { duplicate: dup } : {}),
    };
    receipts.set(scanId, open);
    byImage.set(imageKey, scanId);
    const draft = card(open, input, question);
    return {
      drafts: [draft],
      note:
        open.blocked.total !== undefined
          ? 'receipt:which_total'
          : open.blocked.who !== undefined
            ? 'receipt:who_is_in'
            : question !== undefined
              ? 'receipt:clarify'
              : open.state.itemInfo || familyPot
                ? 'receipt:read'
                : 'receipt:who_had_what',
      modelSources: sources,
    };
  }

  /**
   * T-596: the one total the caption states ("dinner €64 at the tasca") when
   * it isn't what the receipt says, in the receipt's currency (a bare figure
   * is in the trip's). A figure in another currency is not compared.
   */
  function captionTotal(
    words: string,
    members: readonly Member[],
    sender: MemberId,
    trip: Trip,
    checked: CheckedReceipt,
  ): Expense['amount'] | undefined {
    const said = statedAmount(words, {
      senderMemberId: sender,
      members: activeMembers(members).map((m) => ({
        memberId: m.memberId,
        displayName: m.displayName,
      })),
      tripCurrency: trip.currency,
      familyTab: ledger.isFamilyPot(trip),
    });
    if (said === undefined) return undefined;
    const currency = said.currency ?? trip.currency;
    if (currency !== checked.total.currency) return undefined;
    let amount: Expense['amount'];
    try {
      amount = parseDecimal(said.decimal, currency);
    } catch {
      return undefined;
    }
    if (amount.amountMinor <= 0 || amount.amountMinor === checked.total.amountMinor)
      return undefined;
    // r1 #6: a figure that could be one line ("the €12 burrata") is a claim, not a
    // competing total: it must be at least the dearest line and over half the total
    const dearest = Math.max(0, ...checked.lines.map((l) => l.amount.amountMinor));
    if (amount.amountMinor < dearest || amount.amountMinor * 2 <= checked.total.amountMinor)
      return undefined;
    return amount;
  }

  /**
   * T-741 round 2 (T-753, SAFETY §2.7.1 F): a guardian's answer to the who's-in
   * block is a list only (no claims, no payer, no exclusions), and is taken only
   * when everyone in it is in the poster's refused list, the poster is in it,
   * everyone it drops from that list is a minor of this guardian, and every
   * minor it keeps has this guardian as their guardian.
   */
  function guardianAnswerOk(
    o: OpenReceipt,
    ops: readonly ClaimOp[],
    input: { readonly me: Member; readonly members: readonly Member[] },
  ): boolean {
    const list = o.refusedList;
    if (list === undefined || ops.length === 0) return false;
    if (!ops.every((op) => op.op === 'table')) return false;
    const last = ops.at(-1);
    if (last?.op !== 'table') return false;
    const table = last.memberIds;
    const own = (id: MemberId): boolean => {
      const m = input.members.find((x) => x.memberId === id);
      return (
        m !== undefined &&
        safety.isMinor(m, clock.now()) &&
        m.guardianMemberId === input.me.memberId
      );
    };
    if (!table.every((id) => list.includes(id))) return false;
    if (!table.includes(o.poster)) return false;
    if (!list.filter((id) => !table.includes(id)).every(own)) return false;
    return table.filter((id) => isMinorId(id, input.members)).every(own);
  }

  /** T-741: a guardian who may answer the open who's-in block about their minor (nothing else). */
  function answersWho(o: OpenReceipt, id: MemberId): boolean {
    return (
      o.blocked.total === undefined &&
      o.blocked.who !== undefined &&
      o.whoAnswerers?.includes(id) === true
    );
  }

  function isOpen(o: OpenReceipt): boolean {
    return o.status === 'open' && ageMs(o.postedAt) <= RECEIPT_OPEN_TTL_MS;
  }

  /** The open receipt a member's words are about, if any. */
  function target(input: ReceiptTextInput): OpenReceipt | undefined {
    if (input.replyToMessageId !== undefined) {
      const o = receipts.get(byCard.get(input.replyToMessageId) ?? '');
      if (o !== undefined && o.groupId === input.group.groupId && isOpen(o)) return o;
      return undefined;
    }
    let best: OpenReceipt | undefined;
    for (const o of receipts.values()) {
      if (o.groupId !== input.group.groupId || !isOpen(o)) continue;
      if (input.trip === null || o.tripId !== input.trip.tripId) continue;
      const mine =
        o.poster === input.me.memberId ||
        o.confirmers.includes(input.me.memberId) ||
        answersWho(o, input.me.memberId);
      const fresh = ageMs(o.lastActivityAt) <= RECEIPT_ANSWER_TTL_MS;
      // Unaddressed words count only from the poster, shortly after Trav asked;
      // someone else's addressed words go to a receipt only while it's fresh.
      if (!input.addressed && (!mine || !fresh)) continue;
      if (!mine && !fresh) continue;
      if (best === undefined || parseIso(o.lastActivityAt) > parseIso(best.lastActivityAt))
        best = o;
    }
    return best;
  }

  function confirm(
    o: OpenReceipt,
    b: { group: Group; members: readonly Member[]; trip: Trip | null },
    by: MemberId,
  ): ReceiptOutcome {
    // T-585, T-596: a 👍 while Trav's question is open asks it again, nothing logged
    // (SC r2 #2: and a minor's share nobody can carry is that question too)
    if (
      o.blocked.total !== undefined ||
      o.blocked.who !== undefined ||
      unguardedMinorShare(o, b.members, b.trip)
    ) {
      o.lastActivityAt = clock.now();
      return { drafts: [card(o, b)], note: 'receipt:clarify:blocked', modelSources: [] };
    }
    const draft = provisional(o, b.members);
    if (draft === undefined) {
      return { drafts: [card(o, b)], note: 'receipt:clarify:who', modelSources: [] };
    }
    const expense: Expense = { ...draft, createdBy: by };
    const repo = stores.group.expenses;
    const prior = repo.getBySourceRef(expense.sourceRef);
    o.status = 'logged';
    if (prior !== undefined) {
      return {
        drafts: [
          text(
            b,
            { kind: 'group' },
            `already got that one: ${formatMoney(prior.amount)} ${prior.description}`,
            [prior.description],
          ),
        ],
        note: 'receipt:already_logged',
        modelSources: [],
      };
    }
    const ctx = splitContext(b.members);
    const shares = ledger.computeShares(expense, ctx);
    repo.create(expense, ledger.buildLedgerEntries(expense, ctx));
    stores.group.audit.append({
      groupId: o.groupId,
      tripId: o.tripId,
      type: 'ledger.entry_created',
      actor: { kind: 'member', id: by },
      visibility: 'group',
      payload: {
        expenseId: expense.expenseId,
        splitMethod: expense.split.method,
        participants: shares.filter((s) => s.amount.amountMinor !== 0).map((s) => s.memberId),
        amounts: shares.map((s) => ({ memberId: s.memberId, amountMinor: s.amount.amountMinor })),
        sourceMessageId: o.photoMessageId,
        sourceRef: expense.sourceRef.id,
        source: 'receipt_photo',
        lowConfidence: o.checked.lowConfidence,
      },
    });
    // T-226: on a family pot the line ends on the trip so far, the split collapses to the total.
    const trip = stores.group.trips.get(o.tripId);
    const pot =
      trip !== undefined && ledger.isFamilyPot(trip)
        ? familyPotFor(stores, trip, clock.now())
        : undefined;
    const logged = renderExpenseLogged(
      { expense, splitContext: ctx, ...(pot !== undefined ? { familyPot: pot } : {}) },
      rctx(b.group, b.members, b.trip),
    );
    const payer = nameOf({ members: b.members }, o.state.payer);
    const t =
      pot !== undefined
        ? logged.text
        : `logged: ${formatMoney(expense.amount)} ${expense.description} on ${payer}\n👎 to undo`;
    return {
      drafts: [{ ...logged, text: t, card: { ...logged.card, fallbackText: t } }],
      note: 'receipt:logged',
      modelSources: [],
    };
  }

  function drop(o: OpenReceipt, b: { group: Group }): ReceiptOutcome {
    o.status = 'dropped';
    return {
      drafts: [text(b, { kind: 'group' }, RECEIPT_DROPPED_TEXT)],
      note: 'receipt:dropped',
      modelSources: [],
    };
  }

  function answer(input: ReceiptAnswerInput): ReceiptOutcome | undefined {
    const o = receipts.get(byCard.get(input.cardMessageId) ?? '');
    if (o === undefined || o.groupId !== input.group.groupId) return undefined;
    const quiet = (note: string): ReceiptOutcome => ({ drafts: [], note, modelSources: [] });
    // Only the poster (or, for a minor's receipt, their guardian) confirms what
    // Trav read off the photo (SAFETY §2.4, VOICE §8); anyone else: silence.
    if (input.me === null || !o.confirmers.includes(input.me.memberId))
      return quiet('receipt:not_poster');
    if (o.status !== 'open') return quiet(`receipt:${o.status}`);
    // The confirmer's 👍 on a card that no longer counts gets one line back (r1 #5).
    const say = (note: string, t: string): ReceiptOutcome => ({
      drafts: [text(input, { kind: 'group' }, t)],
      note,
      modelSources: [],
    });
    if (!isOpen(o)) return say('receipt:expired', RECEIPT_EXPIRED_TEXT);
    if (o.cardMessageId !== input.cardMessageId)
      return say('receipt:stale_card', RECEIPT_STALE_TEXT);
    return input.intent === 'confirm' ? confirm(o, input, input.me.memberId) : drop(o, input);
  }

  function textTurn(input: ReceiptTextInput): ReceiptOutcome | undefined {
    const o = target(input);
    if (o === undefined) return undefined;
    // SC r2 #1: a minor's words change nothing on a receipt; they go to the rest of the loop
    if (isMinorId(input.me.memberId, input.members)) return undefined;
    const canConfirm = o.confirmers.includes(input.me.memberId);
    const onCard = input.replyToMessageId !== undefined; // `target` checked it's this receipt's card
    const fresh = ageMs(o.lastActivityAt) <= RECEIPT_ANSWER_TTL_MS;
    const words = input.text.trim();
    const isConfirm = CONFIRM_TEXT.test(words);
    const isDrop = DROP_TEXT.test(words);
    const underCard = input.lastMessageId !== undefined && input.lastMessageId === o.cardMessageId;
    if (o.blocked.total !== undefined || o.blocked.who !== undefined) {
      // T-585, T-596: the open question is the confirmer's to answer, on the card,
      // addressed, or right under it. T-741: a who's-in block about a minor, their
      // guardian's too (the answer only: dropping or logging stays the confirmer's)
      const guardian = !canConfirm && answersWho(o, input.me.memberId);
      if (!canConfirm && !guardian) return undefined;
      if (guardian && (isDrop || isConfirm)) return undefined;
      if (!onCard && input.mentioned !== true && !underCard) return undefined;
      if (input.otherPending === true && !onCard && (isConfirm || isDrop)) return undefined;
      if (onCard && input.replyToMessageId !== o.cardMessageId)
        return {
          drafts: [text(input, { kind: 'group' }, RECEIPT_STALE_TEXT)],
          note: 'receipt:stale_card',
          modelSources: [],
        };
      if (isDrop) return drop(o, input);
      return blockedAnswer(o, input, words, onCard || isConfirm, guardian);
    }
    if (isConfirm || isDrop) {
      if (!canConfirm) return undefined;
      if (input.otherPending === true && !onCard) return undefined;
      // A "yes" under an older card never logs the newer split it didn't show (r2 #1).
      if (onCard && input.replyToMessageId !== o.cardMessageId)
        return {
          drafts: [text(input, { kind: 'group' }, RECEIPT_STALE_TEXT)],
          note: 'receipt:stale_card',
          modelSources: [],
        };
      // A bare "ok" means the card only when it says so: a reply to the card,
      // "@trav ok", or nothing else said in between (r1 #2).
      if (!onCard && input.mentioned !== true && !underCard) return undefined;
      return isConfirm ? confirm(o, input, input.me.memberId) : drop(o, input);
    }
    // Not a reply to the card: the words are about the receipt only when they
    // parse cleanly into claims. Anything else (a booking, a roll call, a
    // balance question, a new expense) belongs to the rest of the loop (r1 #1).
    const hasMoney = MONEY_IN_TEXT.test(words);
    if (!onCard && hasMoney) return undefined;
    // The poster's unaddressed chatter counts only right under the card (r2 #4).
    if (!onCard && input.mentioned !== true && !underCard) return undefined;
    const ctx = claimContext(o, input.group, input.members, input.me.memberId, input.trip);
    const parse = parseClaims(words, ctx);
    const asks = (q: string): ReceiptOutcome => {
      o.lastActivityAt = clock.now();
      return {
        // T-290: names the receipt's own lines (the card the group saw): a ledger
        // record. The member's own claim words are not; if they hold it, the
        // generic "who had what?" goes instead of silence.
        drafts: [
          {
            ...text(input, { kind: 'group' }, q),
            ledgerRecord: {
              echoes: [o.checked.merchant, ...o.checked.lines.map((l) => l.label)],
              neutral: genericQuestion(ctx),
            },
          },
        ],
        note: 'receipt:clarify',
        modelSources: [],
      };
    };
    if (parse.kind === 'question') {
      // "i paid €20 for the taxi too" under the card is a new expense, not a claim (r2 #3).
      if (hasMoney) return undefined;
      // Off the card, ask only about words that name a line with a claim verb.
      const aboutALine =
        input.addressed &&
        CLAIM_VERB.test(words) &&
        matchLines(words, o.checked.lines).kind !== 'none';
      return onCard || aboutALine ? asks(parse.question) : undefined;
    }
    // r1 #3: "@trav me and bob" after the card: who's in can't be placed; the
    // confirmer's words block the 👍 until answered, anyone else's change nothing
    if (parse.rosterQuestion !== undefined) {
      if (!onCard && (input.mentioned !== true || !canConfirm || parse.noise > 0)) return undefined;
      if (!canConfirm) return asks(onlyConfirmerText(o, input.members));
      o.blocked.who = parse.rosterQuestion;
      o.lastActivityAt = clock.now();
      return { drafts: [card(o, input)], note: 'receipt:who_is_in', modelSources: [] };
    }
    if (parse.ops.length === 0) return undefined;
    if (!onCard && parse.noise > 0) return undefined;
    // "Crowley is out" off the card is a roll call unless the receipt was just
    // discussed by its confirmer and no booking is waiting on the roster (r2 #2).
    const exclusionOnly = !hasItemInfo(parse.ops) && !parse.ops.some((op) => op.op === 'payer');
    if (!onCard && exclusionOnly && (!fresh || !canConfirm || input.otherPending === true))
      return undefined;
    const allowed = allowedOps(parse.ops, input.me.memberId, o, input.members, input.group);
    const { ops, refusedRoster, minorDrink } = allowed;
    // on a family tab nothing splits, so who covers a share is never asked (T-589)
    const uncovered = allowed.uncovered && !ledger.isFamilyPot(input.trip);
    /** T-692: the reason, then who answers it (the confirmer is asked who's in). */
    const uncoveredLine = (): string =>
      `${RECEIPT_UNCOVERED_SHARE_TEXT} ${onlyConfirmerText(o, input.members)}`;
    if (ops.length === 0) {
      if (uncovered) {
        if (!canConfirm) return asks(uncoveredLine());
        o.blocked.who = uncoveredWhoIsIn(o, input.members);
        o.lastActivityAt = clock.now();
        return { drafts: [card(o, input)], note: 'receipt:who_is_in', modelSources: [] };
      }
      // T-629: a drink put on a minor changes nothing: the neutral which-line question
      if (minorDrink) return asks(REFUSED_CLAIM_NEUTRAL_TEXT);
      // SC r1 #4: who's at the table is the confirmer's call; say so, change nothing
      return refusedRoster && (onCard || input.mentioned === true)
        ? asks(onlyConfirmerText(o, input.members))
        : undefined;
    }
    const applied = applyClaims(
      o.state,
      ops,
      order(input.members),
      drinkRefusal(o, input.group, input.members),
    );
    if (applied.kind === 'question') {
      if (!input.addressed && !onCard) return undefined;
      return asks(applied.question);
    }
    if (applied.refused === true && ops.length === 1) return asks(REFUSED_CLAIM_NEUTRAL_TEXT);
    o.state = applied.state;
    if (ops.some((op) => op.op === 'table')) o.listed = setsList(ops, o);
    o.lastActivityAt = clock.now();
    if (uncovered && canConfirm) o.blocked.who = uncoveredWhoIsIn(o, input.members);
    const refusedDrink = minorDrink || applied.refused === true;
    const next = card(
      o,
      input,
      parse.question ??
        (uncovered && !canConfirm
          ? uncoveredLine()
          : refusedDrink
            ? REFUSED_CLAIM_NEUTRAL_TEXT
            : undefined),
    );
    return {
      drafts: [next],
      note: o.blocked.who !== undefined ? 'receipt:who_is_in' : 'receipt:updated',
      modelSources: [],
    };
  }

  /** Which receipt total the poster's words pick (T-596): `undefined` ⇒ ask again. */
  function pickTotal(
    o: OpenReceipt,
    said: Expense['amount'],
    words: string,
  ): 'receipt' | 'said' | undefined {
    const printed = o.checked.total;
    const low = words
      .toLowerCase()
      .replace(/@trav\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // r1 #7: "the fries were mine", "i said 64 but the receipt is right": not an answer
    if (/\bbut\b/.test(low) || PICK_CLAIM.test(low)) return undefined;
    const figures = [...low.matchAll(/(?<![\w.,])(\d+(?:[.,]\d+)*)(?![\w]|[.,]\d)/g)]
      .map((m) => normalizeDecimal(m[1]!))
      .filter((d): d is string => d !== undefined)
      .map((d) => {
        try {
          return parseDecimal(d, printed.currency).amountMinor;
        } catch {
          return -1;
        }
      });
    const picks = new Set<'receipt' | 'said'>();
    for (const f of figures) {
      if (f === printed.amountMinor) picks.add('receipt');
      else if (f === said.amountMinor) picks.add('said');
      else return undefined; // a third figure: ask again
    }
    if (RECEIPT_TOTAL_WORDS.test(low)) picks.add('receipt');
    // "the receipt or mine?": both totals named, so it's not a pick
    if (SAID_TOTAL_WHOLE.test(low) || SAID_TOTAL_WORDS.test(low)) picks.add('said');
    return picks.size === 1 ? [...picks][0] : undefined;
  }

  /** The poster's words while a blocking question is open (T-585, T-596). */
  /**
   * `answering`: a reply on the card or a bare "yes": it's about this receipt
   * even when it doesn't answer, so the question goes again. Anything else
   * that doesn't answer ("@trav how are we doing on budget?") belongs to the
   * rest of the loop (`undefined`), and the question stays open.
   */
  function blockedAnswer(
    o: OpenReceipt,
    input: ReceiptTextInput,
    words: string,
    answering: boolean,
    /** T-741: the minor's guardian answering the who's-in block (who's in only). */
    guardian = false,
  ): ReceiptOutcome | undefined {
    const again = (note: string): ReceiptOutcome => {
      o.lastActivityAt = clock.now();
      return { drafts: [card(o, input)], note, modelSources: [] };
    };
    const said = o.blocked.total;
    if (said !== undefined) {
      const pick = pickTotal(o, said, words);
      if (pick === undefined) {
        const aboutIt = answering || /\d/.test(words) || TOTAL_WORDS.test(words);
        if (!aboutIt) return undefined;
        o.blocked.again = true; // the re-ask says what it takes
        return again('receipt:which_total');
      }
      o.blocked.total = undefined;
      if (pick === 'said') {
        // the caption's total: the printed lines no longer add up to it, so it splits by head
        o.checked = {
          ...o.checked,
          total: said,
          lines: [
            { lineId: 'l1', label: o.checked.merchant, amount: said, claimedBy: [], kind: 'item' },
          ],
          itemized: false,
        };
        o.state = { ...o.state, claims: {}, allowed: {} };
        const trip = stores.group.trips.get(o.tripId);
        const dup =
          trip === undefined
            ? undefined
            : findDuplicate(trip, o.checked, o.occurredAt, input.members);
        if (dup !== undefined) o.duplicate = dup;
        else delete o.duplicate;
      }
      // T-685: a minor's caption said who's in: a confirmer says it now, neutral
      if (o.blocked.minorCaption === true) {
        o.blocked.minorCaption = undefined;
        o.blocked.who ??= neutralWhoIsIn(o, input.members);
      }
      return again(o.blocked.who !== undefined ? 'receipt:who_is_in' : 'receipt:updated');
    }
    // who's in: the answer is read like the caption was
    const parse = parseClaims(
      words,
      claimContext(o, input.group, input.members, input.me.memberId, input.trip),
    );
    // T-741 round 2 (T-753): a guardian's words count only as a who's-in list
    // inside the poster's refused one; anything else does nothing, as their "yes".
    // A list that comes with a question beside it ("arjun, crowley is bleeding"
    // asks who's "bleeding") is not a clean answer either: it never changes the card
    if (
      guardian &&
      (parse.kind !== 'ops' ||
        parse.question !== undefined ||
        !guardianAnswerOk(o, parse.ops, input))
    )
      return undefined;
    /**
     * T-785: once an answer is acted on, the guardians' turn and the refused list
     * it was bounded by are over (a later block is the poster's to answer)
     */
    const answered = (): void => {
      o.whoAnswerers = undefined;
      o.refusedList = undefined;
    };
    if (parse.kind === 'question') {
      if (!answering) return undefined;
      o.lastActivityAt = clock.now();
      return {
        drafts: [text(input, { kind: 'group' }, parse.question)],
        note: 'receipt:clarify',
        modelSources: [],
      };
    }
    if (parse.rosterQuestion !== undefined) {
      o.blocked.who = parse.rosterQuestion;
      answered();
      return again('receipt:who_is_in');
    }
    const allowed = allowedOps(
      parse.ops,
      input.me.memberId,
      o,
      input.members,
      input.group,
      guardian,
    );
    const { ops, minorDrink } = allowed;
    const uncovered = allowed.uncovered && !ledger.isFamilyPot(input.trip);
    // r1 #5: "everyone", "all of us", "the 6 of us" answer it too
    const says = parse.rosterPlaced === true || ops.some(isRosterOp);
    if (!says) {
      if (!answering && !uncovered && !minorDrink) return undefined;
      // T-692: an item for a minor nobody can carry: the reason goes with the question
      if (uncovered) o.blocked.who = uncoveredWhoIsIn(o, input.members);
      answered();
      return again('receipt:who_is_in');
    }
    const applied = applyClaims(
      o.state,
      ops,
      order(input.members),
      drinkRefusal(o, input.group, input.members),
    );
    if (applied.kind === 'question') {
      o.lastActivityAt = clock.now();
      return {
        drafts: [text(input, { kind: 'group' }, applied.question)],
        note: 'receipt:clarify',
        modelSources: [],
      };
    }
    o.state = { ...applied.state, itemInfo: hasItemInfo(ops) || applied.state.itemInfo };
    if (ops.some((op) => op.op === 'table')) o.listed = setsList(ops, o);
    o.blocked.who = uncovered ? uncoveredWhoIsIn(o, input.members) : undefined;
    answered();
    o.lastActivityAt = clock.now();
    const refusedDrink = minorDrink || applied.refused === true;
    const next = card(
      o,
      input,
      parse.question ?? (refusedDrink ? REFUSED_CLAIM_NEUTRAL_TEXT : undefined),
    );
    return {
      drafts: [next],
      note: o.blocked.who !== undefined ? 'receipt:who_is_in' : 'receipt:updated',
      modelSources: [],
    };
  }

  return {
    photo,
    text: textTurn,
    answer,
    owns: (id) => byCard.has(id),
    wants: (groupId, memberId, replyTo) => {
      if (replyTo !== undefined) return byCard.has(replyTo);
      for (const o of receipts.values()) {
        if (
          o.groupId === groupId &&
          isOpen(o) &&
          (o.poster === memberId ||
            o.confirmers.includes(memberId) ||
            answersWho(o, memberId) ||
            ageMs(o.lastActivityAt) <= RECEIPT_ANSWER_TTL_MS)
        )
          return true;
      }
      return false;
    },
    reset: () => {
      receipts.clear();
      byCard.clear();
      byImage.clear();
    },
  };
}
