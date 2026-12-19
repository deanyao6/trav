/**
 * T-304 (D-088): the profile's chat lines (VOICE §4.20). The only fixed lines
 * this feature adds: the "what do you know about us?" answer and the acks to
 * a correction. Built from the view only (closed enums and roster names), so
 * no member-written text is ever repeated.
 *
 * Never shown: the caution flag, ages, anything nightlife where ages are
 * restricted (the view already left it out), and a self-attested minor's name.
 */
import type { StatedGroupKind } from '@trav/core';
import type { ProfileView } from './profile.js';
import { isEmptySummary } from './profile.js';
import {
  BUDGET_LABEL,
  INTEREST_LABEL,
  KIND_LABEL,
  OCCASION_LABEL,
  PACE_LABEL,
  relationshipPhrase,
} from './render.js';

export const PROFILE_NOTHING_YET_TEXT =
  'nothing yet. i pick it up as you chat, or just tell me ("@trav we\'re college friends here for a birthday")';
/**
 * T-337: the same where anyone may be under 18 (family mode, ages not
 * confirmed): an example that fits a family and says nothing about friends,
 * nights out or an occasion.
 */
export const PROFILE_NOTHING_YET_FAMILY_TEXT =
  'nothing yet. i pick it up as you chat, or just tell me ("@trav we love the beach and slow mornings")';

export const PROFILE_CLEARED_TEXT = "done, i've cleared what i'd picked up about the group";

/** Last line of the answer: how to fix it. */
export const PROFILE_FIX_HINT_TEXT = 'to drop any of it, "@trav forget that …"';

function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)!}`;
}

/**
 * T-337: what the setup already says, for the answer only. `familyOf`: the
 * group is in family mode (a minor on the roster, or the groups file's
 * `"familyMode": true`), with this many people in the chat; used as the kind
 * when nothing was learned. `restricted`: anyone may be under 18 (family mode
 * or ages not confirmed), so the nothing-yet example is a family one.
 * Never an age, a birth date or a name.
 */
export interface ProfileSummaryOptions {
  readonly familyOf?: number;
  /**
   * Lane round 2: family mode that the setup does not call a family (a
   * groups-file "familyMode": true on friends): "you're an all-ages group of N".
   */
  readonly allAgesOf?: number;
  readonly restricted?: boolean;
}

function kindPhrase(v: ProfileView, o: ProfileSummaryOptions): string | undefined {
  const k = v.kind;
  const occasion = v.occasion === undefined ? '' : `, here for ${OCCASION_LABEL[v.occasion.value]}`;
  if (k.kind === 'unknown' && o.familyOf !== undefined)
    return `you're a family${o.familyOf >= 2 ? ` of ${String(o.familyOf)}` : ''}${occasion}`;
  if (k.kind === 'unknown' && o.allAgesOf !== undefined)
    return `you're an all-ages group${o.allAgesOf >= 2 ? ` of ${String(o.allAgesOf)}` : ''}${occasion}`;
  if (k.kind === 'unknown')
    return v.occasion === undefined ? undefined : `here for ${OCCASION_LABEL[v.occasion.value]}`;
  const label = KIND_LABEL[k.kind];
  return k.source === 'stated' ? `you're ${label}${occasion}` : `sounds like ${label}${occasion}`;
}

/** VOICE §3.1: an ordinary reply is at most 4 lines and under 280 characters. */
export const PROFILE_SUMMARY_MAX_CHARS = 279;

/**
 * "@trav what do you know about us?": a short plain list, an ordinary reply
 * (at most 4 lines, under 280 characters). Longer lists are trimmed, never
 * spilled into a second message.
 *
 *   you're friends, here for a birthday
 *   Henry is Dean's brother
 *   into the beach, food and hiking · early starts · mid-range budget
 *   to drop any of it, "@trav forget that …"
 */
export function profileSummaryText(v: ProfileView, o: ProfileSummaryOptions = {}): string {
  if (isEmptySummary(v) && o.familyOf === undefined && o.allAgesOf === undefined)
    return o.restricted === true ? PROFILE_NOTHING_YET_FAMILY_TEXT : PROFILE_NOTHING_YET_TEXT;
  const build = (rels: number, interests: number, pace: number): string => {
    const lines = [kindPhrase(v, o) ?? "here's what i've picked up"];
    if (v.relationships.length > 0 && rels > 0) {
      const shown = v.relationships.slice(0, rels).map(relationshipPhrase);
      const more = v.relationships.length - shown.length;
      lines.push(`${shown.join(' · ')}${more > 0 ? ` · +${String(more)} more` : ''}`);
    }
    const shape = [
      ...(v.interests.length > 0 && interests > 0
        ? [`into ${andList(v.interests.slice(0, interests).map((i) => INTEREST_LABEL[i]))}`]
        : []),
      ...v.pace.slice(0, pace).map((p) => PACE_LABEL[p]),
      ...(v.budget !== undefined
        ? [v.budget === 'splurge' ? BUDGET_LABEL.splurge : `${BUDGET_LABEL[v.budget]} budget`]
        : []),
    ];
    if (shape.length > 0) lines.push(shape.join(' · '));
    lines.push(PROFILE_FIX_HINT_TEXT);
    return lines.join('\n');
  };
  for (const [rels, interests, pace] of [
    [2, 4, 2],
    [1, 3, 2],
    [1, 2, 1],
    [0, 2, 1],
  ] as const) {
    const text = build(rels, interests, pace);
    if (text.length <= PROFILE_SUMMARY_MAX_CHARS) return text;
  }
  return build(0, 1, 0);
}

const KINDS = new Set<string>(['family', 'friends', 'couple', 'work', 'mixed']);

/** Kinds that may be said back where ages are restricted (the view's rule). */
const RESTRICTED_SAID = new Set<string>(['family', 'mixed']);

/**
 * The ack to "@trav we're not a family, just friends" / "@trav we're coworkers".
 * In family mode it says the all-ages plans stay: a chat line never changes that.
 * Where ages are restricted the ack is a neutral "got it" (plus that line).
 */
export function profileKindAckText(
  kind: StatedGroupKind | string | undefined,
  not?: StatedGroupKind | string,
  familyMode = false,
  ageRestricted = familyMode,
): string {
  const label = (k: string): string =>
    k === 'family' ? 'a family' : KIND_LABEL[k as StatedGroupKind];
  const sayable = (k: string | undefined): k is string => k !== undefined && KINDS.has(k);
  // where ages are restricted a kind correction gets a neutral ack
  const head = ageRestricted
    ? 'got it'
    : sayable(kind)
      ? `got it, ${label(kind)}`
      : sayable(not)
        ? `got it, not ${label(not)}`
        : 'got it';
  return familyMode ? `${head}. all-ages plans stay on, that's set for the group` : head;
}

/** The ack to "@trav forget that we like hiking". */
export function profileForgotText(labels: readonly string[]): string {
  const said = labels.filter((l) => l.length > 0);
  return said.length === 0 ? "got it, i'll forget that" : `got it, i'll forget ${andList(said)}`;
}

/** Labels for a forget ack, from dropped keys; restricted things are never named. */
export function droppedLabels(dropped: readonly string[], ageRestricted: boolean): string[] {
  const out: string[] = [];
  for (const key of dropped) {
    const [kind, value] = key.split(':') as [string, string | undefined];
    if (value === undefined) continue;
    if (kind === 'interest' && value in INTEREST_LABEL) {
      if (value === 'nightlife' && ageRestricted) continue;
      out.push(INTEREST_LABEL[value as keyof typeof INTEREST_LABEL]);
    } else if (kind === 'pace' && value in PACE_LABEL) {
      out.push(PACE_LABEL[value as keyof typeof PACE_LABEL]);
    } else if (kind === 'budget' && value in BUDGET_LABEL) {
      out.push(`the ${BUDGET_LABEL[value as keyof typeof BUDGET_LABEL]} budget`);
    } else if (kind === 'kind' && KINDS.has(value)) {
      if (ageRestricted && !RESTRICTED_SAID.has(value)) continue;
      out.push(
        value === 'family' ? 'the family part' : `the ${KIND_LABEL[value as StatedGroupKind]} part`,
      );
    }
  }
  return [...new Set(out)];
}
