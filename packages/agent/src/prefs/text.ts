/**
 * T-230: what Trav says about trip preferences (VOICE §1: lowercase, short,
 * no exclamation marks, no emoji here). The question and everything about a
 * member's own preferences go to their DM; the group only ever hears a blend
 * that names nobody.
 */
import { PROFILE_ASK_LINES } from '../settle/profiles.js';
import type { Blend } from './blend.js';
import type { BudgetFeel, Pace, PrefsRead } from './read.js';

const EXAMPLE = '"slow mornings, seafood, no long hikes"';

/**
 * The question's body, shared by the provisioned and newcomer versions. The
 * privacy line promises only what holds with two people: a mix, and Trav
 * never says whose is whose (subtraction is D-059's accepted residual).
 */
const ASK_BODY = [
  `pace, food, must-dos, hard no's. a few words is plenty, like ${EXAMPLE}`,
  "i use it in a mix with everyone's, and don't say whose is whose. or just say skip",
];

/** The group's name as words only (no emoji or symbols), at most 30 characters. */
function plainGroupName(groupName: string): string {
  return [
    ...groupName
      .replace(/[^\p{L}\p{N}\s'&.-]/gu, '')
      .replace(/\s+/gu, ' ')
      .trim(),
  ]
    .slice(0, 30)
    .join('')
    .trim();
}

/**
 * The one unprompted DM to a member provisioned from the groups file. It is
 * often the first text from this number, so it opens with who and where from.
 */
export function prefsAskText(groupName: string): string {
  const name = plainGroupName(groupName);
  const from = name.length > 0 ? `the "${name}" chat` : 'your group chat';
  return [`hey, Trav here from ${from}. what do you like on a trip?`, ...ASK_BODY].join('\n');
}

/** Newcomer setup's last line: done, then the same question (one DM). */
export function newcomerPrefsAskText(name: string): string {
  return [
    `you're set, ${name}. one more so my ideas fit you: what do you like on a trip?`,
    ...ASK_BODY,
  ].join('\n');
}

export const PREFS_FOLLOW_UP_TEXT = `say it however you like, like "slow mornings, seafood, no museums". or skip`;

const PACE_LABEL: Readonly<Record<Pace, string>> = {
  slow: 'slow',
  mixed: 'a mix',
  packed: 'packed days',
};
const PACE_SUMMARY: Readonly<Record<Pace, string>> = {
  slow: 'slow pace',
  mixed: 'mixed pace',
  packed: 'packed days',
};
const BUDGET_LABEL: Readonly<Record<BudgetFeel, string>> = {
  tight: 'keep it cheap',
  mid: 'mid-range',
  splurge: 'happy to splurge',
};

const list = (xs: readonly string[], n: number): string => xs.slice(0, n).join(', ');

/** One line, e.g. "history, scenic views · no clubs · slow pace · vegetarian". */
export function readSummary(r: PrefsRead): string {
  const parts: string[] = [];
  if (r.likes.length > 0) parts.push(list(r.likes, 5));
  if (r.dislikes.length > 0) parts.push(`no ${list(r.dislikes, 3)}`);
  if (r.pace !== undefined) parts.push(PACE_SUMMARY[r.pace]);
  if (r.budget !== undefined) parts.push(BUDGET_LABEL[r.budget]);
  if (r.dietary.length > 0) parts.push(list(r.dietary, 3));
  return parts.join(' · ');
}

export function savedText(r: PrefsRead, firstTime: boolean): string {
  return firstTime
    ? `got it: ${readSummary(r)}. i'll plan around that. "@trav prefs" any time to see or change it`
    : `got it: ${readSummary(r)}`;
}

/** The answer saved, then T-166's one payment-apps ask (newcomer setup). */
export function savedThenAppsText(): string {
  return [`got it, thanks. ${PROFILE_ASK_LINES[0]!}`, ...PROFILE_ASK_LINES.slice(1)].join('\n');
}

/** T-277 r2: the group ack when the meaning check held the member's own words (none of them repeated). */
export const SAVED_NEUTRAL_TEXT = 'got it, saved';

export const SKIPPED_TEXT = `no problem. "@trav prefs" any time if you change your mind`;

/** "i don't really care, just want to spend time with you": a warm skip. */
export const EASY_TEXT = `fair enough, i'll keep plans easy. "@trav prefs" any time if something comes to mind`;

export function skippedThenAppsText(): string {
  return [`no problem. ${PROFILE_ASK_LINES[0]!}`, ...PROFILE_ASK_LINES.slice(1)].join('\n');
}

export const NOTHING_YET_TEXT = `nothing yet. tell me like "prefs: slow mornings, seafood, no museums"`;

export function showText(r: PrefsRead): string {
  const lines = ["here's what i have for you:"];
  if (r.likes.length > 0) lines.push(`likes: ${list(r.likes, 8)}`);
  if (r.dislikes.length > 0) lines.push(`hard no's: ${list(r.dislikes, 6)}`);
  const extra: string[] = [];
  if (r.pace !== undefined) extra.push(`pace: ${PACE_LABEL[r.pace]}`);
  if (r.budget !== undefined) extra.push(`budget: ${BUDGET_LABEL[r.budget]}`);
  if (r.dietary.length > 0) extra.push(`food: ${list(r.dietary, 3)}`);
  if (extra.length > 0) lines.push(extra.join(' · '));
  lines.push('"prefs: ..." to redo it, "forget my prefs" to clear it');
  return lines.join('\n');
}

export const FORGOT_TEXT = "done, your prefs are gone. i won't plan around them anymore";
export const NOTHING_TO_FORGET_TEXT = "i didn't have any prefs for you, so nothing to clear";
export const DIDNT_CATCH_TEXT = `didn't catch a taste in that. try "prefs: slow mornings, seafood, no museums"`;
/** SAFETY §2.7 rule 5: an under-18's preferences are kept only when said in the group. */
export const MINOR_SAY_IN_GROUP_TEXT = "say that one in the group chat and i'll keep it";

// ---------- the group blend ----------

export const NOBODY_YET_TEXT = `nobody's told me yet. say "prefs: slow mornings, seafood, no museums" in a DM with me`;
/**
 * The private part is withheld (one or two people told Trav in DMs, someone
 * else reads the group, T-230 r3). True whoever said what in the group.
 */
export const ONLY_ONE_TEXT = `what i got in DMs stays private, so i'll use it for ideas without listing it`;

/** Withheld, but some tastes were said in here: those may be listed. */
export function saidHereThenPrivateText(b: Blend): string {
  return `said in here: ${blendParts(b).join('. ')}. the rest came by DM, so i'll use it without listing it`;
}

/** A taste added in the few minutes after an answer (several texts): a few words. */
export function addedText(r: PrefsRead): string {
  return `added: ${readSummary(r)}`;
}

/**
 * After the prefs DM failed twice for someone (T-230 r2): once per group,
 * naming nobody, with the way to say it in the group instead.
 */
export const DM_UNREACHABLE_TEXT = `couldn't reach everyone by DM. tell me what you like on a trip here instead: "@trav prefs: slow mornings, seafood, no long hikes"`;

function blendParts(b: Blend): string[] {
  const parts: string[] = [];
  if (b.likes.length > 0) parts.push(`into ${list(b.likes, 6)}`);
  if (b.dislikes.length > 0) parts.push(`hard no's: ${list(b.dislikes, 4)}`);
  if (b.pace !== undefined)
    parts.push(`pace: ${b.pace === 'mixed' ? 'a mix' : `mostly ${PACE_LABEL[b.pace]}`}`);
  if (b.dietary.length > 0) parts.push(`food needs: ${list(b.dietary, 3)}`);
  return parts;
}

/** "what does everyone like": the blend, naming nobody. */
export function groupBlendText(b: Blend): string {
  return `going by what you've told me, all together: ${blendParts(b).join('. ')}`;
}

function whoFor(n: number): string {
  return n <= 1 ? 'you' : n === 2 ? 'the two of you' : `the ${String(n)} of you`;
}

/** Offline stand-in for the model's suggestion answer: the blend, as a lean. */
export function offlineSuggestText(b: Blend): string {
  const parts: string[] = [];
  if (b.likes.length > 0) parts.push(`lean into ${list(b.likes, 3)}`);
  if (b.dislikes.length > 0) parts.push(`skip ${list(b.dislikes, 2)}`);
  if (b.pace === 'slow') parts.push('at an easy pace');
  if (b.pace === 'packed') parts.push('and pack it in');
  if (b.dietary.length > 0) parts.push(`food that works for ${list(b.dietary, 2)}`);
  return `for ${whoFor(b.going)}: ${parts.join(', ')}`;
}
