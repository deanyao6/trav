/**
 * T-230: trip preferences as an onboarding step, and their use.
 *
 * - The question. A newcomer gets it as the last setup DM (after name and
 *   age, adults only); the payment-apps ask follows their answer. A member
 *   provisioned from the server's groups file gets it once, unprompted, when
 *   the group first says "@trav ..." (or at their own first message): at most
 *   one unprompted DM per member for this feature, recorded only on delivery,
 *   never to someone who opted out (`dmHold`). One follow-up when an answer
 *   reads as nothing; a non-answer after that, or silence, is left alone.
 * - The answer and edits. Their own words plus a structured read, in their
 *   private partition (`store.ts`). Offline: the deterministic reader. Live:
 *   the fast model through the one spend-guarded client, zero tools, the text
 *   wrapped as untrusted, a strict schema, and the injection screen first.
 * - `@trav prefs` shows them (always in DM), "prefs: ..." redoes them,
 *   "actually i hate museums" edits them, "forget my prefs" clears them.
 *   "what does everyone like" gets the blend in the group, naming nobody.
 * - Use: the blend of the people going goes into the model's context for any
 *   turn (`blendForModel`), and offline a suggestion ask with no catalog gets
 *   a deterministic line built from it.
 */
import type {
  AuditEventInput,
  Group,
  IdGenerator,
  IsoDateTime,
  Member,
  OutboundMessage,
  Stores,
  Trip,
} from '@trav/core';
import { addMinutes, parseIso, safety } from '@trav/core';
import type { ModelClient, ResponseSource } from '../model/client.js';
import {
  detectInjection,
  stripInvisible,
  UNTRUSTED_SYSTEM_SENTENCE,
  wrapUntrusted,
} from '../untrusted.js';
import { rosterMembers } from '../roster/index.js';
import { parseBalanceAsk } from '../balances/ask.js';
import { parseMorningCommand } from '../recaps/morningCommand.js';
import { parseSpendAsk } from '../spend/ask.js';
import {
  commandText,
  findMember,
  isOwnAgeClaim, // T-505
  parseSettingsCommand,
} from '../settings/parse.js';
import {
  distressShaped,
  lossReport,
  namesPerson,
  troubleShaped,
  urgentAsk,
  windowUrgent,
} from '../essentials/urgent.js'; // T-440, SC-71, T-582, SC-80
import { blendIsEmpty, blendPrefs, publicPart, soleSource } from './blend.js';
import type { Blend } from './blend.js';
import {
  isEmptyRead,
  isTasteItem,
  nameSet,
  noPreference,
  PREFS_PROMPT_ID,
  PREFS_SCHEMA,
  prefsFromModelJson,
  prefsSystemPrompt,
  readPrefsRules,
  REQUEST_START,
} from './read.js';
import type { PrefsRead } from './read.js';
import {
  askEntry,
  clearPrefs,
  closeAsk,
  closeContinuation,
  continuationUntil,
  CONTINUE_MS,
  getOpenAsk,
  getPrefs,
  markUnreachableNotice,
  openContinuation,
  putOpenAsk,
  recordAskFailure,
  savePrefs,
  setAskEntry,
  unreachableNoticeSent,
} from './store.js';
import * as T from './text.js';

/** An answer binds to the open question for this long; after that it is left alone. */
export const ANSWER_WINDOW_MS = 72 * 60 * 60_000;

// ---------- reading commands ----------

const TRAV = String.raw`(?:@trav\b|(?:hey |hi |yo )?trav\s*[,:])?\s*`;

export type PrefsCommand =
  | { readonly kind: 'show' }
  | { readonly kind: 'forget' }
  | { readonly kind: 'set'; readonly body: string }
  | { readonly kind: 'edit'; readonly body: string; readonly explicit: boolean }
  | { readonly kind: 'group_blend' };

function norm(text: string): string {
  return stripInvisible(text).replace(/[’‘]/gu, "'").replace(/\s+/gu, ' ').trim();
}

const SHOW = new RegExp(
  String.raw`^${TRAV}(?:(?:show|see|check|what are|what're|whats|what's|what is)\s+)?(?:my\s+)?(?:trip\s+)?(?:prefs|preferences)[\s?.!]*$`,
  'iu',
);
const FORGET = new RegExp(
  String.raw`^${TRAV}(?:please\s+)?(?:forget|clear|delete|reset|wipe|remove|drop)\s+(?:all\s+)?(?:of\s+)?my\s+(?:trip\s+)?(?:prefs|preferences)[\s.!]*$`,
  'iu',
);
const SET = new RegExp(
  String.raw`^${TRAV}(?:my\s+)?(?:trip\s+)?(?:prefs|preferences)\s*(?::|-|=|are)\s*(.+)$`,
  'iu',
);
const ACTUALLY = new RegExp(String.raw`^${TRAV}actually[,:]?\s+(.+)$`, 'iu');
const I_FEEL = new RegExp(
  String.raw`^${TRAV}((?:i|we)\s+(?:really\s+|also\s+|totally\s+)?(?:hate|love|like|enjoy|adore|can't stand|cant stand|don't like|dont like|do not like|dislike|am not into|'m not into|m not into|am into|'m into|m into|am not a fan of|'m not a fan of)\s+.+)$`,
  'iu',
);
const GROUP_BLEND = new RegExp(
  String.raw`^${TRAV}(?:so\s+)?(?:what\s+(?:does|do)\s+(?:everyone|everybody|we|we all|the group|y'?all|you guys|both of us|the two of us|all of us)\s+(?:like|want|enjoy|prefer|love|get into|(?:all\s+)?into)|what(?:'s|s| is| are)\s+(?:everyone|everybody|we|we all|the group|y'?all)\s+into|(?:group|everyone'?s|everybody'?s|our)\s+(?:prefs|preferences|tastes))\b[^]*$`,
  'iu',
);

/** A prefs command in a member's message, or undefined. */
export function parsePrefsCommand(text: string): PrefsCommand | undefined {
  const t = norm(text);
  if (t.length === 0 || t.length > 600) return undefined;
  if (FORGET.test(t)) return { kind: 'forget' };
  if (SHOW.test(t)) return { kind: 'show' };
  const set = SET.exec(t);
  if (set !== null) return { kind: 'set', body: set[1]!.trim() };
  if (GROUP_BLEND.test(t)) return { kind: 'group_blend' };
  const actually = ACTUALLY.exec(t);
  if (actually !== null) return { kind: 'edit', body: actually[1]!.trim(), explicit: true };
  const feel = I_FEEL.exec(t);
  if (feel !== null) return { kind: 'edit', body: feel[1]!.trim(), explicit: false };
  return undefined;
}

const SKIP =
  /^(?:skip|pass|no thanks|no thank you|nah|nope|no|not now|later|maybe later|nothing|none|nothing really|idk|i don't know|i dont know|dunno|not sure|anything|whatever|anything works|whatever works|easy|easygoing|i'm easy|im easy|no preference|no preferences|n\/a)$/u;
const QUESTION_START =
  /^(?:what|when|where|who|why|how|which|can|could|would|will|is|are|do|does|did|should|shall|any|has|have)\b/u;
const PAYMENT_WORDS = /\b(?:venmo|zelle|paypal|cash ?app|apple cash|revolut|wise|splitwise)\b/u;

function plain(text: string): string {
  return norm(text)
    .toLowerCase()
    .replace(/^@trav\b[\s,:]*/u, '')
    .replace(/[.!\s]+$/u, '')
    .trim();
}

/** "skip" and friends: the answer is "nothing to add". */
export function isSkip(text: string): boolean {
  return SKIP.test(plain(text));
}

/** What `isOwnCommand` needs about the chat: who is in it (a named consent must name one of them). */
export interface OwnCommandContext {
  readonly members: readonly Member[];
}

/**
 * T-322: a whole-message command of its own: a consent or settings change
 * ("photos off", "card import on", "roast me", "settings", "budget 1500"), a
 * morning-message control ("no morning ideas") or a balance ask ("balances").
 * The open question never swallows it (it was saved as a taste, or got the
 * follow-up, and the command never ran).
 *
 * The rule (r1 #5): it counts only when the command path really acts on it
 * for this sender now. Anything that would fall through to a model turn or
 * get an unreadable / not-understood line stays a possible answer:
 * - "chill" (roast mode off), a typical taste; the settings flow also lets a
 *   bare "chill" fall through with roast mode off;
 * - "no budget" (`amount: null`): a budget feel, and as a command it clears
 *   the whole group's trip budget;
 * - the bare "budget", an unreadable budget ("budget friendly stuff"), an
 *   unreadable setting ("set_unreadable");
 * - the split style ("family style" can be a dining taste);
 * - quiet mode ("quieter") and an unreadable morning time ("mornings at the
 *   beach", "mornings for yoga");
 * - a named consent for nobody in the chat ("lily's photos on" with no Lily:
 *   the settings flow passes it on). With no `ctx`, a named one never counts.
 */
export function isOwnCommand(text: string, ctx?: OwnCommandContext): boolean {
  const s = parseSettingsCommand(text);
  if (s !== undefined) {
    switch (s.kind) {
      case 'split_style':
      case 'budget_unreadable':
      case 'set_unreadable':
        return false;
      case 'budget':
        return s.amount !== undefined && s.amount !== null;
      case 'roast_mode':
        return commandText(text) !== 'chill';
      case 'consent':
        return (
          s.subject.kind === 'self' ||
          (ctx !== undefined && findMember(ctx.members, s.subject.name) !== undefined)
        );
      default:
        return true;
    }
  }
  const morning = parseMorningCommand(text);
  if (morning !== undefined) return morning.kind === 'ideas' || morning.kind === 'time';
  return parseBalanceAsk(text) !== undefined;
}

/**
 * Not an answer to the prefs question: a question, a payment-apps answer, an empty line, a command.
 * T-367 (QA Q45): a spend ask ("spend", "spend check", "your budget": T-244's forms) is about
 * running Trav, never a trip taste, whoever sends it. The operator's never reaches here (T-322);
 * anyone else's gets what they get with no question open (the not-for-you line for "spend"), and
 * the question stays open.
 */
export function isNotAnAnswer(text: string, ctx?: OwnCommandContext): boolean {
  const t = plain(text);
  if (t.length === 0) return true;
  if (isOwnCommand(text, ctx)) return true;
  if (parseSpendAsk(text) !== undefined) return true;
  if (t.endsWith('?') || QUESTION_START.test(t)) return true;
  // An ask or a payment is the rest of the turn's, never swallowed as a taste.
  if (REQUEST_START.test(t) || MONEY.test(t)) return true;
  return PAYMENT_WORDS.test(t);
}

/**
 * T-440 (r1 #3), SC-71, T-490 item 3: an urgent line is never a preferences answer or addition:
 * the everywhere reading (`urgentAsk`), the person-shaped wide reading (`troubleShaped`: "lily
 * fell", "lily has a fever", "lily wandered off", "i don't feel safe", "lily has been gone for an
 * hour"; the loop sends the number line first for these in a DM), in the window the wide window
 * reading too (`windowUrgent`), or a loss report on its own ("lost passport": no number line, the
 * turn goes on and the question stays open). A taste or a skip said with an everyday word ("i'm
 * scared of heights, no hikes", "allergic to shellfish", "i get seasick", "lost my wallet so skip
 * me") is not person-in-trouble shaped and reads as before.
 */
function urgentForPrefs(input: {
  readonly text: string;
  readonly members: readonly Member[];
  readonly windowOpen?: boolean;
  readonly group?: Group;
  readonly now?: IsoDateTime;
}): boolean {
  const names = input.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
  const adultsOnly = adultsOnlyFor(input);
  return (
    urgentAsk(input.text, names, { adultsOnly }) ||
    troubleShaped(input.text, names, { adultsOnly }) ||
    // T-582 (B3): the backstop reading, laughs never cancel it here ("sos jk")
    distressShaped(input.text, names, { adultsOnly, laughCancels: false }) ||
    (input.windowOpen === true && windowUrgent(input.text, names, { adultsOnly })) ||
    lossReport(input.text)
  );
}

/**
 * T-495: every member is a confirmed adult: not family mode and no unconfirmed age (the
 * stored "everyone's 18+" counts outside family mode). Unknown group: false (conservative).
 */
function adultsOnlyFor(input: {
  readonly members: readonly Member[];
  readonly group?: Group;
  readonly now?: IsoDateTime;
}): boolean {
  if (input.group === undefined || input.now === undefined) return false;
  return (
    !safety.isFamilyMode(input.group, input.members, input.now) &&
    !safety.groupAgeUnconfirmed(input.group, input.members, input.now)
  );
}

/**
 * SC-80: a line that names a person (a member, a family or child word, she / he / someone / a
 * man / police) or a danger word, or that the window's wide reading reads, is never answered
 * with the preferences follow-up prompt when nothing in it reads as a taste: the turn goes on
 * and the question stays open ("hurricane warning, where do we go", "sos jk").
 */
const NO_FOLLOW_UP_WORD =
  /\b(?:someone|somebody|a\s+(?:man|woman|guy|stranger)|police|cops|fire|smoke|shooting|shooter|gun|knife|hurricane|storm|tsunami|earthquake|flood|flooding|die|dying|dead|drugged|spiked|shock|shocked|sos|help|emergency|ambulance|hospital|danger|unsafe|scared|missing)\b/u;
function noFollowUp(input: PrefsTurnInput): boolean {
  const names = input.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
  const t = input.text.toLowerCase();
  return (
    NO_FOLLOW_UP_WORD.test(t) ||
    namesPerson(input.text, names) ||
    /\b(?:she|he|they|her|him|someone)\b/u.test(t) ||
    windowUrgent(input.text, names, { adultsOnly: adultsOnlyFor(input) })
  );
}

/** "Hi Trav": neither an answer nor a non-answer, so it never uses up the follow-up (T-230 r3). */
const GREETING =
  /^(?:hi|hey|hello|hiya|heya|yo|howdy|sup|what's up|whats up|good (?:morning|afternoon|evening)|morning|evening|👋)(?:\s+(?:trav|there|again|all|everyone|dean|dad))?(?:[\s!.,:;()]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0F}|\u{200D})*$/u;

export function isGreeting(text: string): boolean {
  return GREETING.test(plain(text));
}

const MONEY =
  /[€$£]\s?\d|\d\s?(?:[€$£]|euros?\b|eur\b|dollars?\b|bucks\b|usd\b)|\b(?:paid|spent|owe|owes)\b/u;

/** A request or a number anywhere in a line (a taste said in the group must be only that). */
const ASKS_FOR_SOMETHING =
  /\d|\?|\b(?:book|find|get|grab|plan|reserve|split|log|paid|pay|remind|suggest|recommend|cancel|order|can you|could you|would you|please|pls)\b/iu;

/**
 * A want for something now ("need coffee", "want a beer", "could use a nap"),
 * not "want to see the castle" (a trip taste said as a wish).
 */
const WANT_NOW =
  /^(?:and |also |oh |so )*(?:i |we )?(?:really |just |so |kinda |badly )?(?:need|needs|want|wants|wanna|could use|could do with|craving|dying for|gotta have|gonna get)\b(?!\s+to\b)(?!\s+(?:see|do|go|try|visit|check out|explore|hike|walk)\b)/u;

// ---------- the flow ----------

export interface PrefsFlowDeps {
  readonly stores: Stores;
  readonly ids: IdGenerator;
  readonly model: ModelClient;
}

export interface PrefsAskDraft {
  readonly memberId: Member['memberId'];
  readonly message: OutboundMessage;
  /** Record the ask; run only once the DM was delivered. */
  commit(): void;
  /**
   * The DM did not go out (and was not queued): count the try. `gaveUp`
   * after `ASK_MAX_ATTEMPTS`: never tried again (T-230 r2).
   */
  failed(): { readonly attempts: number; readonly gaveUp: boolean };
}

/** The one group line after a prefs DM was given up on; `commit()` once it went out. */
export interface PrefsNoticeDraft {
  readonly message: OutboundMessage;
  commit(): void;
}

export interface PrefsTurnInput {
  readonly group: Group;
  readonly trip: Trip | null;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly lane: 'group' | 'dm';
  readonly text: string;
  readonly now: IsoDateTime;
  readonly forwarded: boolean;
  readonly messageId: string;
  /** Addressed to Trav (a group line must be, for the blend ask). */
  readonly addressed: boolean;
  /** Who is going right now (attendance-aware), for "what does everyone like". */
  readonly going: () => readonly Member[];
  /**
   * T-504: the member got the emergency number line in the last 30 minutes. `next`: this is
   * their first DM since (read by the rules only, and an answer only when it is plainly tastes);
   * `recent`: a later one. Either way a line that reads as nothing gets no follow-up prompt and
   * no implicit skip: the turn goes on and the question stays open.
   */
  readonly afterUrgent?: 'next' | 'recent';
  /** SC-71: a held venue ask's window is open: the wide window reading is never an answer. */
  readonly windowOpen?: boolean;
}

export interface PrefsTurnOutcome {
  /** Messages to send, in order. A `to: member` message is the asker's DM. */
  readonly drafts: readonly OutboundMessage[];
  readonly note: string;
  /** The answer closed newcomer setup: T-166's apps ask should ride on `drafts[0]`. */
  readonly thenApps?: { readonly savedRead: PrefsRead | undefined };
  /** A 👍 on the asker's group message (the answer itself went to their DM). */
  readonly thumbsUp?: boolean;
  readonly modelSources: readonly ResponseSource[];
}

/**
 * Adults only: an under-18's preferences are kept only from the group thread
 * (SAFETY §2.7 rule 5). An unknown age counts only with the group's
 * attestation, never in family mode (SC-53, `safety.adultsAttested`).
 */
export function canBeAsked(
  group: Group,
  all: readonly Member[],
  m: Member,
  now: IsoDateTime,
): boolean {
  return (
    m.active &&
    m.leftAt === undefined &&
    m.role !== 'guest' &&
    m.onboarding === undefined &&
    !safety.isMinor(m, now) &&
    // SC-53: the stored attestation never counts in family mode
    (!safety.isAgeUnknown(m, now) || safety.adultsAttested(group, all, now))
  );
}

export function createPrefsFlow(deps: PrefsFlowDeps) {
  const { stores, ids, model } = deps;

  const dm = (member: Member, text: string): OutboundMessage => ({
    id: ids.next('msg'),
    groupId: member.groupId,
    to: { kind: 'member', memberId: member.memberId },
    text,
  });

  function audit(
    group: Group,
    trip: Trip | null,
    input: Omit<AuditEventInput, 'groupId' | 'tripId'>,
  ) {
    stores.group.audit.append({ groupId: group.groupId, tripId: trip?.tripId ?? null, ...input });
  }

  /** Reads an answer or edit: the injection screen, then the fast model (live) or the rules. */
  async function read(
    input: PrefsTurnInput,
    body: string,
    /** T-504: the deterministic rules only, never the model. */
    rulesOnly = false,
  ): Promise<{ readonly read: PrefsRead; readonly sources: ResponseSource[] }> {
    const names = namesOf(input);
    const rules = readPrefsRules(body, { names });
    const matches = detectInjection(body);
    if (matches.length > 0) {
      // Owner-only: these are the member's own words (SAFETY §2.4 detection, §2.3 privacy).
      audit(input.group, input.trip, {
        type: 'injection.detected',
        actor: { kind: 'system', id: 'trav' },
        visibility: 'owner',
        ownerId: input.me.memberId,
        payload: {
          source: 'member_prefs',
          itemId: input.messageId,
          matchedPattern: matches[0]!.pattern,
          patterns: matches.map((m) => m.pattern),
          excerpt: matches[0]!.excerpt.slice(0, 200),
        },
      });
      return { read: rules, sources: [] };
    }
    if (model.mode !== 'live' || rulesOnly) return { read: rules, sources: [] };
    try {
      const res = await model.complete({
        model: 'fast',
        systemPromptId: PREFS_PROMPT_ID,
        system: prefsSystemPrompt(UNTRUSTED_SYSTEM_SENTENCE),
        messages: [
          {
            role: 'user',
            content: wrapUntrusted(body, 'member_prefs', `prefs_${input.me.memberId}`),
          },
        ],
        tools: [],
        jsonSchema: PREFS_SCHEMA,
        maxTokens: 400,
      });
      // A valid live read is the read, empty included: "i don't really care,
      // just want to spend time with you" is not an answer, and the rules'
      // guess must not overrule the model saying so (T-230 r2).
      const fromModel = res.source === 'live' ? prefsFromModelJson(res.json, { names }) : undefined;
      return { read: fromModel ?? rules, sources: [res.source] };
    } catch {
      // Budget exhausted or the API down: the rules still read it.
      return { read: rules, sources: [] };
    }
  }

  function savedAudit(input: PrefsTurnInput, change: string): void {
    audit(input.group, input.trip, {
      type: 'preferences.updated',
      actor: { kind: 'member', id: input.me.memberId },
      visibility: 'owner',
      ownerId: input.me.memberId,
      payload: { memberId: input.me.memberId, change, lane: input.lane },
    });
  }

  const reply = (
    input: PrefsTurnInput,
    text: string,
    note: string,
    sources: readonly ResponseSource[] = [],
  ): PrefsTurnOutcome => ({ drafts: [dm(input.me, text)], note, modelSources: sources });

  /**
   * The open question's answer (DM). Undefined: not an answer, the turn goes
   * on. `how`: a plain reply; an "i love the beach" line (an implicit edit:
   * plainly meant as tastes, so a long or numbered one still counts); or
   * "prefs: ..." (explicit: never a question or a request).
   */
  async function answer(
    input: PrefsTurnInput,
    how: 'reply' | 'edit' | 'set' = 'reply',
  ): Promise<PrefsTurnOutcome | undefined> {
    const { me } = input;
    const open = getOpenAsk(stores, me);
    if (open === undefined) return undefined;
    if (parseIso(input.now) - parseIso(open.askedAt) > ANSWER_WINDOW_MS) {
      closeAsk(stores, me);
      return undefined;
    }
    const thenApps = open.thenApps === true;
    // T-440: an urgent line ("lily is hurt", "sos", "lost passport", SC-51's words) is never an
    // answer: the turn's (its number line goes first), and the question stays open
    if (urgentForPrefs(input)) return undefined;
    // "Hi Trav" before the answer: the turn's, and the follow-up stays unspent.
    if (how === 'reply' && isGreeting(input.text)) return undefined;
    // "skip", "ok thanks", an emoji, or "i'm easy, whatever you guys want": a skip.
    // T-504: soon after an urgent line only a plain "skip" skips ("ok thanks" is about that)
    const none = isSkip(input.text)
      ? 'skip'
      : input.afterUrgent !== undefined
        ? undefined
        : noPreference(input.text, namesOf(input));
    if (none !== undefined) {
      closeAsk(stores, me);
      savedAudit(input, 'skipped');
      return thenApps
        ? {
            drafts: [dm(me, T.skippedThenAppsText())],
            note: 'prefs:skipped',
            thenApps: { savedRead: undefined },
            modelSources: [],
          }
        : reply(input, none === 'easy' ? T.EASY_TEXT : T.SKIPPED_TEXT, 'prefs:skipped');
    }
    if (how !== 'set' && isNotAnAnswer(input.text, input)) return undefined;
    const body = plain(input.text);
    // T-504: the first DM after an urgent line ("found her, she was at the pool. sorry!", "false
    // alarm") is never taken as an answer by a reading of the moment: only the deterministic
    // rules read it, and only a plain taste answer ("slow mornings, seafood, no museums") counts.
    // Anything else is the turn's; the question stays open for its normal schedule.
    const firstAfterUrgent = how === 'reply' && input.afterUrgent === 'next';
    const { read: r, sources } = await read(input, body, firstAfterUrgent);
    if (firstAfterUrgent && !plainlyTaste(r)) return undefined;
    if (isEmptyRead(r)) {
      // Something else said in passing ("landing at 9, see you at the hotel"):
      // the turn's, and the question stays open.
      if (how === 'reply' && (/\d/u.test(body) || body.split(' ').length > 8)) return undefined;
      // T-504: within 30 minutes of an urgent line, no follow-up prompt (the turn's)
      if (input.afterUrgent !== undefined) return undefined;
      // SC-80: a person or a danger word: the turn's, and the question stays open
      if (how === 'reply' && noFollowUp(input)) return undefined;
      if (open.status === 'open') {
        putOpenAsk(stores, me, { ...open, status: 'followed_up' });
        return reply(input, T.PREFS_FOLLOW_UP_TEXT, 'prefs:follow_up', sources);
      }
      // One follow-up at most: a second non-answer is left alone.
      closeAsk(stores, me);
      return undefined;
    }
    const saved = savePrefs(stores, me, {
      read: r,
      words: norm(input.text),
      lane: 'dm',
      replace: true,
      now: input.now,
    });
    closeAsk(stores, me);
    savedAudit(input, 'answered');
    // An answer sent as several texts: the next few minutes' taste lines add to it.
    openContinuation(stores, me, addMinutes(input.now, CONTINUE_MS / 60_000));
    return thenApps
      ? {
          drafts: [dm(me, T.savedThenAppsText())],
          note: 'prefs:answered',
          thenApps: { savedRead: saved.read },
          modelSources: sources,
        }
      : reply(input, T.savedText(saved.read, true), 'prefs:answered', sources);
  }

  /**
   * A DM line in the minutes after an answer ("and seafood", "no museums"):
   * added to what was saved, with a few-word ack. Anything that is not
   * plainly a taste (a greeting, a question, a request, a payment, nothing
   * read) is the turn's. Undefined: not a continuation.
   */
  async function more(
    input: PrefsTurnInput,
    cmd: PrefsCommand | undefined,
  ): Promise<PrefsTurnOutcome | undefined> {
    const { me } = input;
    const until = continuationUntil(stores, me);
    if (until === undefined) return undefined;
    if (parseIso(input.now) > parseIso(until)) {
      closeContinuation(stores, me);
      return undefined;
    }
    if (cmd !== undefined && !(cmd.kind === 'edit' && !cmd.explicit)) return undefined;
    if (urgentForPrefs(input)) return undefined; // T-440
    if (getPrefs(stores, me.memberId, me.groupId) === undefined) return undefined;
    const text = cmd?.kind === 'edit' ? cmd.body : input.text;
    if (isGreeting(text) || isSkip(text) || noPreference(text, namesOf(input)) !== undefined)
      return undefined;
    if (isNotAnAnswer(text, input) || ASKS_FOR_SOMETHING.test(text)) return undefined;
    // "need coffee", "want a beer": a want right now, not a trip taste (T-230 r4).
    if (WANT_NOW.test(plain(text))) return undefined;
    const { read: r, sources } = await read(input, plain(text));
    // "I like the hotel": only plain trip tastes join an answer this way.
    if (!plainlyTaste(r)) return undefined;
    savePrefs(stores, me, {
      read: r,
      words: norm(input.text),
      lane: 'dm',
      replace: false,
      now: input.now,
    });
    openContinuation(stores, me, addMinutes(input.now, CONTINUE_MS / 60_000));
    savedAudit(input, 'edited');
    return reply(input, T.addedText(r), 'prefs:added', sources);
  }

  /** Trav asked and is waiting, or could not reach them by DM: a taste said now is the answer. */
  function awaitingAnswer(me: Member): boolean {
    if (getOpenAsk(stores, me) !== undefined) return true;
    return askEntry(stores, me.groupId, me.memberId) === 'unreachable';
  }

  /**
   * Going members' blend (the caller decides who is going). `lane` sets who
   * reads the reply: the whole roster in the group (someone out tonight still
   * reads it), the asker alone in a DM. Default: the group, the stricter one.
   */
  function blendOf(
    group: Group,
    going: readonly Member[],
    now: IsoDateTime,
    lane: 'group' | 'dm' = 'group',
  ): Blend {
    const all = stores.group.members.listByGroup(group.groupId);
    // A DM reader is one person, but the blend holds the OTHER members'
    // private answers too, so a DM gets the same withholding as the group
    // (orchestrator, T-230 r4 follow-up). `lane` is kept for callers.
    void lane;
    const readers = Math.max(rosterMembers(all).length, going.length);
    const minorGoing =
      safety.isFamilyMode(group, all, now) ||
      going.some(
        (m) =>
          safety.isMinor(m, now) ||
          (safety.isAgeUnknown(m, now) && !group.settings.allAdultsConfirmed),
      );
    return blendPrefs(
      going.map((m) => ({
        memberId: m.memberId,
        prefs: getPrefs(stores, m.memberId, group.groupId),
      })),
      { minorGoing, readers },
    );
  }

  async function command(
    input: PrefsTurnInput,
    cmd: PrefsCommand,
  ): Promise<PrefsTurnOutcome | undefined> {
    const { me, group } = input;
    const inGroup = input.lane === 'group';
    // In the group only an addressed line is a command.
    if (inGroup && !input.addressed) return undefined;
    const minor = safety.isMinor(me, input.now);
    const toDm = (
      text: string,
      note: string,
      sources: readonly ResponseSource[] = [],
    ): PrefsTurnOutcome => ({
      drafts: [dm(me, text)],
      note,
      modelSources: sources,
      ...(inGroup ? { thumbsUp: true } : {}),
    });
    switch (cmd.kind) {
      case 'show': {
        const p = getPrefs(stores, me.memberId, group.groupId);
        return toDm(
          p === undefined || isEmptyRead(p.read) ? T.NOTHING_YET_TEXT : T.showText(p.read),
          'prefs:show',
        );
      }
      case 'forget': {
        const had = clearPrefs(stores, me.memberId, group.groupId);
        closeAsk(stores, me);
        closeContinuation(stores, me);
        if (had) savedAudit(input, 'cleared');
        return toDm(
          had ? T.FORGOT_TEXT : T.NOTHING_TO_FORGET_TEXT,
          had ? 'prefs:forgot' : 'prefs:nothing_to_forget',
        );
      }
      case 'group_blend': {
        if (!inGroup) return undefined;
        const b = blendOf(group, input.going(), input.now, 'group');
        // Private answers from one or two people would be recoverable: withheld;
        // what was said in the group may still be listed (T-230 r3).
        const pub = publicPart(b);
        const text =
          b.contributors === 0 || blendIsEmpty(b)
            ? T.NOBODY_YET_TEXT
            : soleSource(b)
              ? blendIsEmpty(pub)
                ? T.ONLY_ONE_TEXT
                : T.saidHereThenPrivateText(pub)
              : T.groupBlendText(b);
        return {
          drafts: [{ id: ids.next('msg'), groupId: group.groupId, to: { kind: 'group' }, text }],
          note: 'prefs:group_blend',
          modelSources: [],
        };
      }
      case 'set':
      case 'edit': {
        // T-505: a minor's "actually i'm 19" is an age claim, not a taste: the settings
        // flow's code line answers it
        if (minor && cmd.kind === 'edit' && isOwnAgeClaim(input.text)) return undefined;
        // SAFETY §2.7 rule 5: an under-18's preferences only from the group thread.
        if (minor && !inGroup) return reply(input, T.MINOR_SAY_IN_GROUP_TEXT, 'prefs:minor_dm');
        // A taste said to Trav in the group by someone Trav asked (or could not
        // reach by DM) is their answer, said publicly (T-230 r2). Any other
        // "i love X" in the group is the turn's.
        const groupAnswer = cmd.kind === 'edit' && inGroup && awaitingAnswer(me);
        if (cmd.kind === 'edit' && inGroup && !groupAnswer) return undefined;
        // "@trav i love seafood, book us a table at 8" is a request with a taste in it: the turn's.
        if (groupAnswer && (isNotAnAnswer(cmd.body, input) || ASKS_FOR_SOMETHING.test(cmd.body)))
          return undefined;
        const { read: r, sources } = await read(input, cmd.body);
        if (cmd.kind === 'edit' && (!cmd.explicit || groupAnswer) && !plainlyTaste(r))
          return undefined;
        if (isEmptyRead(r)) {
          if (cmd.kind === 'edit') return undefined;
          return inGroup
            ? {
                drafts: [
                  {
                    id: ids.next('msg'),
                    groupId: group.groupId,
                    to: { kind: 'group' },
                    text: T.DIDNT_CATCH_TEXT,
                  },
                ],
                note: 'prefs:didnt_catch',
                modelSources: sources,
              }
            : reply(input, T.DIDNT_CATCH_TEXT, 'prefs:didnt_catch', sources);
        }
        const saved = savePrefs(stores, me, {
          read: r,
          words: cmd.body,
          lane: inGroup ? 'group' : 'dm',
          replace: cmd.kind === 'set',
          now: input.now,
        });
        closeAsk(stores, me);
        if (inGroup && askEntry(stores, group.groupId, me.memberId) === 'queued')
          // Told Trav in the group before the DM went out: never asked.
          setAskEntry(stores, group.groupId, me.memberId, 'seeded', input.now);
        savedAudit(input, groupAnswer ? 'answered' : cmd.kind === 'set' ? 'set' : 'edited');
        // Said in the group: the ack may stay there (it repeats only what they just said).
        if (inGroup)
          return {
            drafts: [
              {
                id: ids.next('msg'),
                groupId: group.groupId,
                to: { kind: 'group' },
                text: T.savedText(r, false),
              },
            ],
            note: groupAnswer ? 'prefs:answered' : `prefs:${cmd.kind}`,
            modelSources: sources,
          };
        return reply(input, T.savedText(saved.read, false), `prefs:${cmd.kind}`, sources);
      }
    }
  }

  return {
    /** Cheap pre-check: this message could be a prefs command or the open question's answer. */
    mayHandle(me: Member, lane: 'group' | 'dm', text: string): boolean {
      if (parsePrefsCommand(text) !== undefined) return true;
      return (
        lane === 'dm' &&
        (getOpenAsk(stores, me) !== undefined || continuationUntil(stores, me) !== undefined)
      );
    },

    /** The command or answer in this message, or undefined (the turn goes on as before). */
    async turn(input: PrefsTurnInput): Promise<PrefsTurnOutcome | undefined> {
      if (input.forwarded) return undefined;
      const cmd = parsePrefsCommand(input.text);
      // With the question open, "i love the beach and good food" or
      // "prefs: ..." in the DM is the answer, so the answer's follow-on (a
      // newcomer's apps question, the first-time hint) still comes (T-230 r2).
      if (
        input.lane === 'dm' &&
        (cmd?.kind === 'edit' || cmd?.kind === 'set') &&
        getOpenAsk(stores, input.me) !== undefined &&
        !safety.isMinor(input.me, input.now)
      ) {
        const out = await answer(input, cmd.kind);
        if (out !== undefined) return out;
      }
      // The minutes after an answer: "and seafood", "no museums" add to it (T-230 r3).
      if (input.lane === 'dm' && getOpenAsk(stores, input.me) === undefined) {
        const out = await more(input, cmd);
        if (out !== undefined) return out;
      }
      if (cmd !== undefined) {
        const out = await command(input, cmd);
        if (out !== undefined) return out;
      }
      if (input.lane !== 'dm') return undefined;
      return answer(input);
    },

    /**
     * Newcomer setup's last DM (an adult): done plus the question. Records the
     * open question (the apps ask follows the answer) on `commit()`.
     */
    newcomerAsk(
      group: Group,
      member: Member,
      now: IsoDateTime,
    ): Omit<PrefsAskDraft, 'failed'> | undefined {
      const all = stores.group.members.listByGroup(group.groupId);
      if (!canBeAsked(group, all, member, now)) return undefined;
      const message = dm(member, T.newcomerPrefsAskText(member.displayName));
      return {
        memberId: member.memberId,
        message,
        commit() {
          setAskEntry(stores, group.groupId, member.memberId, 'asked', now);
          putOpenAsk(stores, member, { status: 'open', askedAt: now, thenApps: true });
          stores.group.audit.append({
            groupId: group.groupId,
            tripId: stores.group.trips.current(group.groupId, now)?.tripId ?? null,
            type: 'preferences.asked',
            actor: { kind: 'trav', id: 'trav' },
            visibility: 'owner',
            ownerId: member.memberId,
            payload: { memberId: member.memberId, askedFor: 'sign_up' },
          });
        },
      };
    },

    /**
     * The unprompted question to members queued by provisioning, after a
     * member's turn: everyone queued when the line was addressed to Trav (the
     * group's first "@trav hi"), else the speaker only. Never twice (`asked`
     * is written on delivery), never to someone held (`dmHold`).
     */
    dueAsks(input: {
      readonly group: Group;
      readonly trip: Trip | null;
      readonly members: readonly Member[];
      readonly speaker: Member;
      readonly addressed: boolean;
      readonly now: IsoDateTime;
      readonly held: (m: Member) => boolean;
    }): PrefsAskDraft[] {
      const who = input.addressed ? input.members : [input.speaker];
      const out: PrefsAskDraft[] = [];
      const all = stores.group.members.listByGroup(input.group.groupId);
      for (const m of who) {
        if (askEntry(stores, input.group.groupId, m.memberId) !== 'queued') continue;
        if (!canBeAsked(input.group, all, m, input.now) || input.held(m)) continue;
        if (getPrefs(stores, m.memberId, input.group.groupId) !== undefined) {
          // Told Trav already (a "prefs: ..." before the question): never asked.
          setAskEntry(stores, input.group.groupId, m.memberId, 'seeded', input.now);
          continue;
        }
        const message = dm(m, T.prefsAskText(input.group.name));
        out.push({
          memberId: m.memberId,
          message,
          failed() {
            const res = recordAskFailure(stores, input.group.groupId, m.memberId, input.now);
            // Ids only: who, how many tries, whether Trav stopped (owner-visible).
            stores.group.audit.append({
              groupId: input.group.groupId,
              tripId: input.trip?.tripId ?? null,
              type: 'preferences.ask_failed',
              actor: { kind: 'trav', id: 'trav' },
              visibility: 'owner',
              ownerId: m.memberId,
              payload: { memberId: m.memberId, attempts: res.attempts, gaveUp: res.gaveUp },
            });
            return res;
          },
          commit() {
            if (askEntry(stores, input.group.groupId, m.memberId) !== 'queued') return;
            setAskEntry(stores, input.group.groupId, m.memberId, 'asked', input.now);
            putOpenAsk(stores, m, { status: 'open', askedAt: input.now });
            stores.group.audit.append({
              groupId: input.group.groupId,
              tripId: input.trip?.tripId ?? null,
              type: 'preferences.asked',
              actor: { kind: 'trav', id: 'trav' },
              visibility: 'owner',
              ownerId: m.memberId,
              payload: { memberId: m.memberId, askedFor: 'provisioned' },
            });
          },
        });
      }
      return out;
    },

    /**
     * The one group line after a prefs DM was given up on: names nobody, says
     * how to tell Trav in the group. At most once per group, ever.
     */
    unreachableNotice(group: Group, now: IsoDateTime): PrefsNoticeDraft | undefined {
      if (unreachableNoticeSent(stores, group.groupId)) return undefined;
      return {
        message: {
          id: ids.next('msg'),
          groupId: group.groupId,
          to: { kind: 'group' },
          text: T.DM_UNREACHABLE_TEXT,
        },
        commit: () => markUnreachableNotice(stores, group.groupId, now),
      };
    },

    blendOf,
  };
}

/** First names in the group (and "trav"): never read as a taste. */
function namesOf(input: { readonly members: readonly Member[] }): ReadonlySet<string> {
  return nameSet(input.members.map((m) => m.displayName));
}

/** A bare "i love X" edit counts only when every item is plainly a trip taste. */
function plainlyTaste(r: PrefsRead): boolean {
  if (isEmptyRead(r)) return false;
  return [...r.likes, ...r.dislikes].every(isTasteItem);
}

export type PrefsFlow = ReturnType<typeof createPrefsFlow>;
