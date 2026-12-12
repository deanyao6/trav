/**
 * T-230: the group's blended preferences, for the people going (pure).
 *
 * SAFETY §2.3 (private partition): what a member told Trav privately shapes
 * group plans only as part of a blend that names nobody. Items are ranked by
 * how many going members share them; a hard no from anyone drops the same item
 * from the likes; a budget feel joins the blend only with three or more people
 * going (SAFETY T20 / SC-8: with one or two, it points at a person). Anything
 * nightlife or alcohol leaves the likes when anyone going is under 18, or the
 * group is in family mode (SAFETY §2.7).
 */
import type { MemberId } from '@trav/core';
import { isNightlifeItem, LIST_MAX } from './read.js';
import type { BudgetFeel, Pace } from './read.js';
import type { StoredPrefs } from './store.js';

export interface BlendInput {
  readonly memberId: MemberId;
  readonly prefs: StoredPrefs | undefined;
}

export interface Blend {
  /** People going (with or without preferences). */
  readonly going: number;
  /**
   * People who will read what Trav says with it: the whole roster in the
   * group lane (someone out tonight still reads the group), 1 in a DM.
   */
  readonly readers: number;
  /** Going members with any preferences stored. */
  readonly contributors: number;
  /** Going members with at least one item they did not say in the group. */
  readonly privateContributors: number;
  readonly likes: readonly string[];
  readonly dislikes: readonly string[];
  readonly dietary: readonly string[];
  readonly pace?: Pace;
  readonly budget?: BudgetFeel;
}

export const BLEND_BUDGET_MIN_GOING = 3;

/**
 * Shared items first; then everyone's first pick before anyone's second
 * (round-robin in member order), so a blend of two leans on both people.
 */
function ranked(lists: readonly (readonly string[])[]): string[] {
  const count = new Map<string, { n: number; first: number }>();
  lists.forEach((l, member) => {
    l.forEach((item, pos) => {
      const at = pos * 1000 + member;
      const c = count.get(item);
      if (c === undefined) count.set(item, { n: 1, first: at });
      else {
        c.n += 1;
        c.first = Math.min(c.first, at);
      }
    });
  });
  return [...count.entries()]
    .sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first)
    .map(([k]) => k);
}

function majority<T extends string>(values: readonly T[], tie: T | undefined): T | undefined {
  if (values.length === 0) return undefined;
  const count = new Map<T, number>();
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  const sorted = [...count.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length > 1 && sorted[0]![1] === sorted[1]![1]) return tie;
  return sorted[0]![0];
}

export function blendPrefs(
  inputs: readonly BlendInput[],
  opts: {
    readonly minorGoing: boolean;
    /** Who reads the reply (default: the people going). */
    readonly readers?: number;
  },
): Blend {
  const withPrefs = inputs.filter(
    (x): x is { memberId: MemberId; prefs: StoredPrefs } => x.prefs !== undefined,
  );
  const privateContributors = withPrefs.filter((x) => {
    const r = x.prefs.read;
    return [...r.likes, ...r.dislikes, ...r.dietary].some((i) => !x.prefs.groupSaid.includes(i));
  }).length;
  const dislikes = ranked(withPrefs.map((x) => x.prefs.read.dislikes)).slice(0, LIST_MAX);
  const likes = ranked(withPrefs.map((x) => x.prefs.read.likes))
    .filter((l) => !dislikes.includes(l))
    .filter((l) => !opts.minorGoing || !isNightlifeItem(l))
    .slice(0, LIST_MAX);
  const dietary = ranked(withPrefs.map((x) => x.prefs.read.dietary)).slice(0, LIST_MAX);
  const paces = withPrefs.flatMap((x) =>
    x.prefs.read.pace === undefined ? [] : [x.prefs.read.pace],
  );
  const budgets = withPrefs.flatMap((x) =>
    x.prefs.read.budget === undefined ? [] : [x.prefs.read.budget],
  );
  const pace = majority<Pace>(paces, 'mixed');
  // The most budget-conscious feel wins (D-045 leans to the tightest), and only in a crowd.
  const order: readonly BudgetFeel[] = ['tight', 'mid', 'splurge'];
  const budget =
    inputs.length >= BLEND_BUDGET_MIN_GOING && budgets.length > 0
      ? order.find((b) => budgets.includes(b))
      : undefined;
  return {
    going: inputs.length,
    readers: Math.max(opts.readers ?? inputs.length, inputs.length),
    contributors: withPrefs.length,
    privateContributors,
    likes,
    dislikes,
    dietary,
    ...(pace !== undefined ? { pace } : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}

export function blendIsEmpty(b: Blend): boolean {
  return (
    b.likes.length === 0 &&
    b.dislikes.length === 0 &&
    b.dietary.length === 0 &&
    b.pace === undefined &&
    b.budget === undefined
  );
}

/**
 * The blend holds one member's private answers and someone else reads the
 * reply: listing it would quote them (alone, or by subtracting what was said
 * in the group). Based on readers, not on who is going: with Dean out
 * tonight and only Dad going, Dean still reads the group (T-230 r2). Such a
 * blend only shapes picks; it is never listed.
 */
export function soleSource(b: Blend): boolean {
  return b.readers > 1 && b.privateContributors === 1;
}

/** Group-safe JSON for the model's context (`withExtra`): short phrases, no names, no ids. */
export function blendForModel(b: Blend): Readonly<Record<string, unknown>> {
  if (soleSource(b)) {
    // One person's private answers: a lean to fit picks to, never a list to repeat.
    const lean = [
      ...b.likes.slice(0, 5),
      ...b.dislikes.slice(0, 3).map((d) => `not ${d}`),
      ...(b.pace !== undefined ? [`${b.pace} pace`] : []),
      ...b.dietary.slice(0, 3),
    ].join('; ');
    return {
      note: "one person's private tastes: let them shape your picks quietly. never list them back, quote them or hint that anyone said them, never say or guess whose they are",
      quiet_lean: lean,
    };
  }
  return {
    note: 'blended from what the people going told trav. use it to shape ideas; never say or guess who likes what',
    going: b.going,
    likes: b.likes,
    hard_nos: b.dislikes,
    ...(b.pace !== undefined ? { pace: b.pace } : {}),
    ...(b.budget !== undefined ? { budget: b.budget } : {}),
    ...(b.dietary.length > 0 ? { dietary: b.dietary } : {}),
  };
}
