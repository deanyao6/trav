/**
 * T-230: where a member's trip preferences live (D-0xx in docs/DECISIONS.md).
 *
 * - The preferences themselves (their own words plus the structured read) and
 *   the open "what do you like on a trip?" question are the member's: their
 *   own `PrivateStore` partition, namespace `trip_prefs`, scoped to the group.
 *   "forget my prefs" deletes the first; "delete my data", "forget me" and
 *   "@trav leave" delete the partition with everything else.
 * - Whether Trav may still send the one unprompted question is a fact about
 *   Trav's own action, not about the member: a `GroupStore.runtime` row per
 *   member (`ask:<memberId>`: queued → asked), ids and times only. It
 *   outlives a "delete my data" on purpose, so a deletion and a restart never
 *   re-ask. Only provisioning (the server's groups file) queues it; seeded
 *   demo groups never get it.
 */
import type { GroupId, IsoDateTime, Member, MemberId, Stores } from '@trav/core';
import { mergeRead, nameSet, readPrefsRules } from './read.js';
import type { BudgetFeel, Pace, PrefsRead } from './read.js';

export const PREFS_NS = 'trip_prefs';
const PREFS_KEY = 'prefs';
const ASK_KEY = 'ask';
const askKeyOf = (memberId: MemberId): string => `ask:${memberId}`;

/** How many of the member's own answers are kept (newest last), and how long each. */
export const WORDS_KEPT = 3;
export const WORDS_MAX_CHARS = 280;

export interface StoredPrefs {
  readonly v: 1;
  readonly read: PrefsRead;
  /** The member's own words, newest last. Shown back only to them. */
  readonly words: readonly string[];
  /** Items the member said in the group thread: public, may be credited to them there. */
  readonly groupSaid: readonly string[];
  /**
   * The pace and budget feel as said in the group thread, while the stored
   * one still matches (T-230 r4). Any other stored pace or budget came by DM
   * (or a seed) and is private, like a private item.
   */
  readonly saidPace?: Pace;
  readonly saidBudget?: BudgetFeel;
  readonly source: 'dm' | 'group' | 'seed';
  readonly updatedAt: IsoDateTime;
}

export interface OpenAsk {
  /** `open`: asked, no answer yet; `followed_up`: one "say it however you like" sent. */
  readonly status: 'open' | 'followed_up';
  readonly askedAt: IsoDateTime;
  /** Asked at the end of newcomer setup: T-166's payment-apps ask follows the answer. */
  readonly thenApps?: boolean;
}

/**
 * The unprompted question's state for one member (GroupStore). `unreachable`:
 * the DM failed `ASK_MAX_ATTEMPTS` times and is never tried again; the member
 * can still say their tastes in the group (T-230 r2).
 */
export type AskEntryState = 'queued' | 'asked' | 'seeded' | 'unreachable';

/** Tries at the one prefs DM before Trav stops and says so once in the group. */
export const ASK_MAX_ATTEMPTS = 2;

function isPace(v: unknown): v is Pace {
  return v === 'slow' || v === 'mixed' || v === 'packed';
}
function isBudget(v: unknown): v is BudgetFeel {
  return v === 'tight' || v === 'mid' || v === 'splurge';
}
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function asStored(v: unknown): StoredPrefs | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const r = o['read'];
  if (o['v'] !== 1 || typeof r !== 'object' || r === null) return undefined;
  const rr = r as Record<string, unknown>;
  const read: { -readonly [K in keyof PrefsRead]: PrefsRead[K] } = {
    likes: strings(rr['likes']),
    dislikes: strings(rr['dislikes']),
    dietary: strings(rr['dietary']),
  };
  if (isPace(rr['pace'])) read.pace = rr['pace'];
  if (isBudget(rr['budget'])) read.budget = rr['budget'];
  const source = o['source'];
  const saidPace = o['saidPace'];
  const saidBudget = o['saidBudget'];
  return {
    v: 1,
    read,
    words: strings(o['words']),
    groupSaid: strings(o['groupSaid']),
    ...(isPace(saidPace) && saidPace === read.pace ? { saidPace } : {}),
    ...(isBudget(saidBudget) && saidBudget === read.budget ? { saidBudget } : {}),
    source: source === 'group' || source === 'seed' ? source : 'dm',
    updatedAt: typeof o['updatedAt'] === 'string' ? o['updatedAt'] : '',
  };
}

export function getPrefs(
  stores: Stores,
  memberId: MemberId,
  groupId: GroupId,
): StoredPrefs | undefined {
  const e = stores.private.getRuntimeState(memberId, PREFS_NS, groupId, PREFS_KEY);
  return e === undefined ? undefined : asStored(e.value);
}

export function putPrefs(
  stores: Stores,
  memberId: MemberId,
  groupId: GroupId,
  prefs: StoredPrefs,
): void {
  stores.private.putRuntimeState(memberId, {
    namespace: PREFS_NS,
    groupId,
    key: PREFS_KEY,
    value: prefs,
  });
}

export function clearPrefs(stores: Stores, memberId: MemberId, groupId: GroupId): boolean {
  return stores.private.deleteRuntimeState(memberId, PREFS_NS, groupId, PREFS_KEY);
}

/** Saves a read: `replace` starts over, otherwise it is folded into what is there. */
export function savePrefs(
  stores: Stores,
  member: Member,
  input: {
    readonly read: PrefsRead;
    readonly words: string;
    readonly lane: 'dm' | 'group' | 'seed';
    readonly replace: boolean;
    readonly now: IsoDateTime;
  },
): StoredPrefs {
  const before = getPrefs(stores, member.memberId, member.groupId);
  const base = input.replace || before === undefined ? undefined : before;
  const read = base === undefined ? input.read : mergeRead(base.read, input.read);
  const said = [...input.read.likes, ...input.read.dislikes, ...input.read.dietary];
  const keptSaid = (base?.groupSaid ?? []).filter(
    (s) => read.likes.includes(s) || read.dislikes.includes(s) || read.dietary.includes(s),
  );
  // Said in the group now, or said there before and not changed since (T-230 r4).
  const inGroup = input.lane === 'group';
  const saidPace =
    inGroup && input.read.pace !== undefined
      ? input.read.pace
      : base?.saidPace !== undefined && base.saidPace === read.pace
        ? base.saidPace
        : undefined;
  const saidBudget =
    inGroup && input.read.budget !== undefined
      ? input.read.budget
      : base?.saidBudget !== undefined && base.saidBudget === read.budget
        ? base.saidBudget
        : undefined;
  const words = [...(base?.words ?? []), input.words.trim().slice(0, WORDS_MAX_CHARS)]
    .filter((w) => w.length > 0)
    .slice(-WORDS_KEPT);
  const prefs: StoredPrefs = {
    v: 1,
    read,
    words,
    groupSaid: inGroup ? [...new Set([...keptSaid, ...said])] : keptSaid,
    ...(saidPace !== undefined ? { saidPace } : {}),
    ...(saidBudget !== undefined ? { saidBudget } : {}),
    source: input.lane,
    updatedAt: input.now,
  };
  putPrefs(stores, member.memberId, member.groupId, prefs);
  return prefs;
}

// ---------- the open question (private) ----------

export function getOpenAsk(stores: Stores, member: Member): OpenAsk | undefined {
  const e = stores.private.getRuntimeState(member.memberId, PREFS_NS, member.groupId, ASK_KEY);
  if (e === undefined || typeof e.value !== 'object' || e.value === null) return undefined;
  const o = e.value as Record<string, unknown>;
  if ((o['status'] !== 'open' && o['status'] !== 'followed_up') || typeof o['askedAt'] !== 'string')
    return undefined;
  return {
    status: o['status'],
    askedAt: o['askedAt'],
    ...(o['thenApps'] === true ? { thenApps: true } : {}),
  };
}

export function putOpenAsk(stores: Stores, member: Member, ask: OpenAsk): void {
  stores.private.putRuntimeState(member.memberId, {
    namespace: PREFS_NS,
    groupId: member.groupId,
    key: ASK_KEY,
    value: ask,
  });
}

export function closeAsk(stores: Stores, member: Member): void {
  stores.private.deleteRuntimeState(member.memberId, PREFS_NS, member.groupId, ASK_KEY);
}

// ---------- the few minutes after an answer (private) ----------

const MORE_KEY = 'more';

/**
 * After a saved answer, more DM lines of tastes are added for this long
 * (an answer sent as several texts, T-230 r3). Each addition extends it.
 */
export const CONTINUE_MS = 10 * 60_000;

/** Until when a taste line in the DM is added to the answer, or undefined. */
export function continuationUntil(stores: Stores, member: Member): IsoDateTime | undefined {
  const e = stores.private.getRuntimeState(member.memberId, PREFS_NS, member.groupId, MORE_KEY);
  const until = (e?.value as { until?: unknown } | undefined)?.until;
  return typeof until === 'string' ? until : undefined;
}

export function openContinuation(stores: Stores, member: Member, until: IsoDateTime): void {
  stores.private.putRuntimeState(member.memberId, {
    namespace: PREFS_NS,
    groupId: member.groupId,
    key: MORE_KEY,
    value: { until },
  });
}

export function closeContinuation(stores: Stores, member: Member): void {
  stores.private.deleteRuntimeState(member.memberId, PREFS_NS, member.groupId, MORE_KEY);
}

// ---------- whether the one unprompted question may still go out (group) ----------

export function askEntry(
  stores: Stores,
  groupId: GroupId,
  memberId: MemberId,
): AskEntryState | undefined {
  const e = stores.group.runtime.get(PREFS_NS, groupId, askKeyOf(memberId));
  const s = (e?.value as { state?: unknown } | undefined)?.state;
  return s === 'queued' || s === 'asked' || s === 'seeded' || s === 'unreachable' ? s : undefined;
}

/** Failed tries at the prefs DM so far (0 when none). */
export function askAttempts(stores: Stores, groupId: GroupId, memberId: MemberId): number {
  const e = stores.group.runtime.get(PREFS_NS, groupId, askKeyOf(memberId));
  const n = (e?.value as { attempts?: unknown } | undefined)?.attempts;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

export function setAskEntry(
  stores: Stores,
  groupId: GroupId,
  memberId: MemberId,
  state: AskEntryState,
  now: IsoDateTime,
  attempts?: number,
): void {
  stores.group.runtime.put({
    namespace: PREFS_NS,
    groupId,
    key: askKeyOf(memberId),
    value: { state, at: now, ...(attempts !== undefined && attempts > 0 ? { attempts } : {}) },
  });
}

/**
 * One prefs DM did not go out. Counts the try; at `ASK_MAX_ATTEMPTS` the entry
 * becomes `unreachable` and is never tried again (no retry on every line).
 */
export function recordAskFailure(
  stores: Stores,
  groupId: GroupId,
  memberId: MemberId,
  now: IsoDateTime,
): { readonly attempts: number; readonly gaveUp: boolean } {
  const attempts = askAttempts(stores, groupId, memberId) + 1;
  const gaveUp = attempts >= ASK_MAX_ATTEMPTS;
  setAskEntry(stores, groupId, memberId, gaveUp ? 'unreachable' : 'queued', now, attempts);
  return { attempts, gaveUp };
}

const UNREACHABLE_NOTICE_KEY = 'notice:dm_unreachable';

/** The one group line about undelivered prefs DMs went out already (ever, per group). */
export function unreachableNoticeSent(stores: Stores, groupId: GroupId): boolean {
  return stores.group.runtime.get(PREFS_NS, groupId, UNREACHABLE_NOTICE_KEY) !== undefined;
}

export function markUnreachableNotice(stores: Stores, groupId: GroupId, now: IsoDateTime): void {
  stores.group.runtime.put({
    namespace: PREFS_NS,
    groupId,
    key: UNREACHABLE_NOTICE_KEY,
    value: { at: now },
  });
}

/**
 * Provisioning (T-230): a member listed in the server's groups file gets the
 * one question at their group's first "@trav hi" (or their own first line),
 * unless preferences were preset for them (`seed`, free text), which are
 * stored as theirs instead. Idempotent: a member already asked or seeded is
 * left alone, so a restart or an edited file never re-asks. A seed added to
 * the file later still applies while the question has not gone out (entry
 * `queued` or `unreachable`, T-230 r2).
 */
export function queuePrefsAsk(
  stores: Stores,
  input: {
    readonly groupId: GroupId;
    readonly memberId: MemberId;
    readonly now: IsoDateTime;
    readonly seed?: string;
  },
): AskEntryState | undefined {
  const entry = askEntry(stores, input.groupId, input.memberId);
  if (entry === 'asked' || entry === 'seeded') return undefined;
  const member = stores.group.members.get(input.memberId);
  if (member === undefined || member.groupId !== input.groupId) return undefined;
  const seed = input.seed?.trim();
  if (entry !== undefined && (seed === undefined || seed.length === 0)) return undefined;
  if (seed !== undefined && seed.length > 0) {
    if (getPrefs(stores, member.memberId, member.groupId) === undefined) {
      savePrefs(stores, member, {
        read: readPrefsRules(seed, {
          names: nameSet(stores.group.members.listByGroup(input.groupId).map((m) => m.displayName)),
        }),
        words: seed,
        lane: 'seed',
        replace: true,
        now: input.now,
      });
    }
    setAskEntry(stores, input.groupId, input.memberId, 'seeded', input.now);
    return 'seeded';
  }
  setAskEntry(stores, input.groupId, input.memberId, 'queued', input.now);
  return 'queued';
}
