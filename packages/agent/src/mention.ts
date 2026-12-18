/**
 * Mention detection (VOICE §2). Deterministic rules first; the fast classifier
 * only for ambiguous cases; when still unsure, silence.
 *
 * Rules, in order:
 *  - DM lane, a quote-reply to Trav, or a platform mention flag ⇒ addressed.
 *  - a message that is nothing but thanks + "trav" (+ punctuation/emoji), or
 *    that ends that way ("Venmo'd. Thanks trav"), ⇒ addressed with reason
 *    `thanks`; the loop answers with a ❤️ tapback, never text. "thanks trav,
 *    can you also …" is a request, not thanks: the prefix is dropped and the
 *    rest is classified like any other "trav …" opener.
 *  - `@trav` as a whole token anywhere ⇒ addressed (`@travis`, `x@trav-y` do not count).
 *  - "trav," / "hey trav" / "trav can you" at the start ⇒ addressed. A greeting
 *    followed by a statement ("yo trav is so slow lol", "ok trav booked it
 *    already") is `ambiguous` and goes to the classifier.
 *  - "trav" mid-sentence in the third person ("trav booked it already", "ask trav") ⇒ not addressed.
 *  - T-239 (D-069): an ask from the member whose explicit ask Trav's latest
 *    group reply answered, inside `FOLLOW_UP_WINDOW_MS` of that reply, with
 *    nobody else posting in between (the loop decides that and sets
 *    `followUp`) ⇒ addressed (`follow_up`), when `isFollowUpAsk` finds
 *    positive evidence it is for Trav (a follow-up opener, a fragment that
 *    continues the thread, or the search gate's evidence) and no person in
 *    it. After the explicit rules and the third-person rule (it never
 *    overrides them), before the reply window (the stronger of the two
 *    follow-up signals; the turn then runs as if the name had been typed).
 *  - a short message inside the 2-minute window after a Trav question ⇒ addressed (`reply_window`).
 *  - a message that starts with "trav" but fits none of the above ("trav booked
 *    the flights home already right?") is `ambiguous` and goes to `classify('mention_v1')`.
 */
import type { IsoDateTime } from '@trav/core';
import { parseIso } from '@trav/core';
import type { ModelClient } from './model/client.js';
import { MENTION_CLASSIFIER_PROMPT } from './prompts/index.js';
import { isFollowUpAsk, opensFollowUp } from './followUp.js';
import { stripInvisible } from './untrusted.js';

export interface MentionContext {
  readonly lane: 'group' | 'dm';
  /** The message quote-replies one of Trav's messages. */
  readonly repliesToTrav: boolean;
  /** Platform-level mention flag, if the channel provides one. */
  readonly platformMention: boolean;
  /** When Trav last asked a question in this lane (2-minute reply window). */
  readonly lastTravQuestionAt?: IsoDateTime;
  /**
   * T-239 (D-069): set by the loop only when Trav's latest group reply was
   * answering this sender, nobody else has posted in the group since, and this
   * message is plain words (no quote-reply, nothing forwarded or pasted, no
   * attachment). `answeredAt`: when that reply went out; `otherNames`: the
   * other members' display names (a line naming one of them is theirs).
   */
  readonly followUp?: {
    readonly answeredAt: IsoDateTime;
    readonly otherNames: readonly string[];
    /** r2: Trav's reply and the ask it answered, for a bare fragment that continues them. */
    readonly thread?: string;
  };
  readonly now: IsoDateTime;
}

export type MentionReason =
  | 'at_mention'
  | 'leading_name'
  | 'reply_to_trav'
  | 'dm_lane'
  | 'reply_window'
  | 'follow_up'
  | 'classifier'
  | 'third_person'
  | 'thanks'
  | 'none';

export interface MentionResult {
  readonly addressed: boolean;
  readonly confidence: number;
  readonly reason: MentionReason;
}

/** VOICE §2: a reply within this window of a Trav question counts as addressed. */
export const REPLY_WINDOW_MS = 2 * 60 * 1000;
/** Longest message (in words) that still "plausibly answers" a question inside the window. */
export const REPLY_WINDOW_MAX_WORDS = 12;
/**
 * T-239: how long after Trav's own reply its asker can follow up without the
 * name. The same 2 minutes as the reply window, on purpose: one window for
 * "a direct follow-up to its own last message" (VOICE §2).
 */
export const FOLLOW_UP_WINDOW_MS = REPLY_WINDOW_MS;
/** Classifier scores below this are treated as "unsure" ⇒ silence. */
export const CLASSIFIER_MIN_SCORE = 0.6;

const AT_TRAV = /(^|[^\w@])@trav(?![\w-])/i;
const LEADING_PUNCT = String.raw`^[\s"'(\[]*`;
const GREETING = String.raw`(?:he+y+|hi+|yo+|ok(?:ay)?|hello|oi|psst)`;
/** "hey trav" at the start; what follows the name decides (see `looksLikeRequest`). */
const LEADING_GREETING_TRAV = new RegExp(`${LEADING_PUNCT}${GREETING}\\s*[,!]*\\s*trav\\b`, 'i');
const LEADING_TRAV_PUNCT = new RegExp(`${LEADING_PUNCT}trav\\s*[,:!;.]`, 'i');
/** "trav," / "trav:" / "trav!" address Trav outright; "trav." only does when a request follows. */
const LEADING_TRAV_VOCATIVE = new RegExp(`${LEADING_PUNCT}trav\\s*[,:!;]`, 'i');
/** Second-person, imperative and question openers that make "trav <rest>" a request. */
const REQUEST_WORDS = String.raw`(?:can|could|would|pls|plz|please|what|who|how|when|where|which|why|log|add|book|get|grab|split|settle|put|show|find|remember|forget|leave|roast|stop|cancel|drop|do|make|send|tell|give|check|help|u|you|we|also|now|next|one|two|quick|any|is it|are we|did we|do we|whats|whos|hows|wheres|whens)\b`;
/** "trav can you", "trav pls", "trav log it": a second-person or imperative verb right after the name. */
const LEADING_TRAV_IMPERATIVE = new RegExp(`${LEADING_PUNCT}trav\\s+${REQUEST_WORDS}`, 'i');
const LEADING_TRAV = new RegExp(`${LEADING_PUNCT}trav\\b`, 'i');
const REQUEST_START = new RegExp(`^${REQUEST_WORDS}`, 'i');
const THANKS = String.raw`(?:thanks|thank you|thx|thanx|ty|cheers|merci|gracias|danke)`;
/** Trailing noise after "thanks trav": punctuation, spaces, any emoji (with or without a variation selector). */
const TRAILING_THANKS_NOISE = String.raw`(?:[\s!.,]|\p{Extended_Pictographic}|️)*`;
/** The whole message is thanks + trav (+ noise): "thanks trav!!", "thank you trav 🙏". */
const THANKS_ONLY = new RegExp(
  `${LEADING_PUNCT}${THANKS}\\s*[,!]*\\s*trav${TRAILING_THANKS_NOISE}$`,
  'iu',
);
/** The message ends with thanks + trav: "Venmo'd. Thanks trav", "ok thanks trav ❤️". */
const THANKS_TRAILING = new RegExp(`\\b${THANKS}\\s*[,!]*\\s*trav${TRAILING_THANKS_NOISE}$`, 'iu');
/** "thanks trav, <more>" / "ok thanks trav. <more>": the thanks (with an optional greeting in front) is a prefix on something else. */
const THANKS_PREFIX = new RegExp(
  `${LEADING_PUNCT}(?:${GREETING}\\s*[,!]*\\s*)?${THANKS}\\s*[,!.]*\\s*(?=trav\\b)`,
  'iu',
);
const TRAV_WORD = /\btrav\b/i;
const AFTER_NAME = /^trav\b\s*[,:!;.]*\s*/i;

function normalize(text: string): string {
  return stripInvisible(text).replace(/\s+/g, ' ').trim();
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length;
}

function hit(reason: MentionReason, confidence: number): MentionResult {
  return { addressed: true, confidence, reason };
}

function miss(reason: MentionReason, confidence: number): MentionResult {
  return { addressed: false, confidence, reason };
}

/** True inside the 2-minute window after Trav's last question in this lane. */
export function inReplyWindow(ctx: MentionContext): boolean {
  if (ctx.lastTravQuestionAt === undefined) return false;
  const delta = parseIso(ctx.now) - parseIso(ctx.lastTravQuestionAt);
  return delta >= 0 && delta <= REPLY_WINDOW_MS;
}

/** T-239: inside `FOLLOW_UP_WINDOW_MS` of the reply the sender is following up on. */
export function inFollowUpWindow(ctx: MentionContext): boolean {
  if (ctx.followUp === undefined) return false;
  const delta = parseIso(ctx.now) - parseIso(ctx.followUp.answeredAt);
  return delta >= 0 && delta <= FOLLOW_UP_WINDOW_MS;
}

/**
 * After "hey trav", these make Trav the subject of a statement ("yo trav is so
 * slow lol", "ok trav booked it already", "hi trav fans", "yo trav's broken")
 * rather than the person being asked; unless the line ends in a question mark
 * or the verb is aimed at "you" ("hey trav did you get them").
 */
const STATEMENT_AFTER_NAME =
  /^(?:'s|is|isn't|was|wasn't|has|hasn't|had|hadn't|did|didn't|does|doesn't|will|won't|would|wouldn't|can't|cant|couldn't|booked|said|says|told|got|went|made|thinks|knows|needs|fans|lol|lmao|haha|literally|already|really|kinda|sorta|probably|def|definitely)\b(?!\s+(?:you|u|we)\b)/i;

function isStatementAboutTrav(rest: string): boolean {
  const r = rest.trim();
  return STATEMENT_AFTER_NAME.test(r) && !/\?\s*$/.test(r);
}

/**
 * What follows a vocative "trav" reads as a request when it is nothing,
 * punctuation, a question, or a second-person/imperative opener. "is so slow
 * lol", "fans", "booked it already" do not qualify.
 */
function looksLikeRequest(rest: string): boolean {
  const r = rest.trim();
  if (r.length === 0) return true;
  if (/^[,:!;.?]/.test(r)) return true;
  if (/\?\s*$/.test(r)) return true;
  // "you're the best" / "u r a legend" are praise, not a request.
  if (/^(?:you|u)\s*(?:'re|re|r|are|were)\b/i.test(r)) return false;
  return REQUEST_START.test(r);
}

/** Pure rules: `@trav` anywhere; "trav," / "hey trav" / "trav can you" at the start; third-person mid-sentence is not a mention. */
export function detectMentionRules(text: string, ctx: MentionContext): MentionResult | 'ambiguous' {
  const t = normalize(text);
  if (ctx.lane === 'dm') return hit('dm_lane', 1);
  if (ctx.repliesToTrav) return hit('reply_to_trav', 0.95);
  if (ctx.platformMention) return hit('at_mention', 1);
  if (t.length === 0) return miss('none', 1);

  if (THANKS_ONLY.test(t) || THANKS_TRAILING.test(t)) return hit('thanks', 0.95);
  if (AT_TRAV.test(t)) return hit('at_mention', 1);

  // "thanks trav, can you also …" / "ok thanks trav, can you log the taxi":
  // gratitude in front of a request. Drop the prefix and judge the rest as a
  // "trav …" opener ("trav." and "trav!" count as the vocative too).
  const body = t.replace(THANKS_PREFIX, '');

  const greeting = LEADING_GREETING_TRAV.exec(body);
  if (greeting !== null) {
    // "hey trav …" is addressed unless it reads as a statement about Trav
    // ("yo trav is so slow lol"); those go to the classifier.
    return isStatementAboutTrav(body.slice(greeting[0].length))
      ? 'ambiguous'
      : hit('leading_name', 0.95);
  }
  if (LEADING_TRAV_PUNCT.test(body)) {
    const rest = body.replace(/^[\s"'([]*/, '').replace(AFTER_NAME, '');
    // "thanks trav, you're the best" is not a request; a plain "trav, …" is.
    // A full stop after the name ("trav. booked it already") is not a
    // vocative comma: what follows has to read as a request.
    const vocative = LEADING_TRAV_VOCATIVE.test(body);
    if ((body === t && vocative) || looksLikeRequest(rest)) return hit('leading_name', 0.95);
    return 'ambiguous';
  }
  if (LEADING_TRAV_IMPERATIVE.test(body)) return hit('leading_name', 0.9);

  // T-239 r3: "trav and in belém?" / "trav same but 40?": a follow-up opener
  // after the name asks Trav, so the named form never does worse than the unnamed one.
  // T-251: only when asked (a closing "?"), and an "and…" / "or…" object or a
  // place must be anchored; "trav and what a mess lol", "trav in trouble?" stay ambiguous.
  if (
    LEADING_TRAV.test(body) &&
    opensFollowUp(
      body.replace(/^[\s"'([]*/, '').replace(AFTER_NAME, ''),
      ctx.followUp?.thread ?? '',
    )
  )
    return hit('leading_name', 0.9);
  if (LEADING_TRAV.test(body)) {
    // Starts with "trav" but reads like a statement ("trav booked it already"):
    // the rules cannot tell, the classifier decides, silence if it is unsure.
    return 'ambiguous';
  }
  if (TRAV_WORD.test(t)) return miss('third_person', 0.85);

  // T-239: before the reply window. Both are "a direct follow-up to its own
  // last message" (VOICE §2), but this one is the stronger signal (the member
  // Trav was answering, an ask, nobody in between), and it runs the turn
  // exactly as a named message would; the reply window stays Trav's guess that
  // a short line from anyone answers its question.
  if (
    ctx.lane === 'group' &&
    ctx.followUp !== undefined &&
    inFollowUpWindow(ctx) &&
    isFollowUpAsk(t, ctx.followUp.otherNames, ctx.followUp.thread ?? '')
  ) {
    return hit('follow_up', 0.8);
  }
  if (inReplyWindow(ctx) && wordCount(t) <= REPLY_WINDOW_MAX_WORDS) {
    return hit('reply_window', 0.75);
  }
  return miss('none', 1);
}

/** Rules, then `model.classify({ classifierId: 'mention_v1' })` for ambiguous cases; unsure ⇒ `addressed: false`. */
export async function detectMention(
  text: string,
  ctx: MentionContext,
  model: ModelClient,
): Promise<MentionResult> {
  const ruled = detectMentionRules(text, ctx);
  if (ruled !== 'ambiguous') return ruled;
  let res;
  try {
    res = await model.classify({
      classifierId: MENTION_CLASSIFIER_PROMPT.classifierId,
      labels: MENTION_CLASSIFIER_PROMPT.labels,
      systemPromptId: MENTION_CLASSIFIER_PROMPT.systemPromptId,
      system: MENTION_CLASSIFIER_PROMPT.system,
      input: normalize(text),
    });
  } catch {
    // T-228: a classifier that can't answer (the live budget is used up, the
    // API is down) is "unsure", and unsure is silence: chatter that only might
    // be about Trav never draws an error line.
    return miss('third_person', 0);
  }
  const addressed = res.label === 'mention' && res.score >= CLASSIFIER_MIN_SCORE;
  return { addressed, confidence: res.score, reason: addressed ? 'classifier' : 'third_person' };
}
