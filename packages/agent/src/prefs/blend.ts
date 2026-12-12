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
  /**
   * The items above that someone going said in the group thread: public,
   * listable even when the private part is withheld (T-230 r3).
   */
  readonly said: {
    readonly likes: readonly string[];
    readonly dislikes: readonly string[];
    readonly dietary: readonly string[];
  };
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
  const inGroup = new Set(withPrefs.flatMap((x) => x.prefs.groupSaid));
  return {
    going: inputs.length,
    readers: Math.max(opts.readers ?? inputs.length, inputs.length),
    contributors: withPrefs.length,
    privateContributors,
    likes,
    dislikes,
    dietary,
    said: {
      likes: likes.filter((x) => inGroup.has(x)),
      dislikes: dislikes.filter((x) => inGroup.has(x)),
      dietary: dietary.filter((x) => inGroup.has(x)),
    },
    ...(pace !== undefined ? { pace } : {}),
    ...(budget !== undefined ? { budget } : {}),
  };
}

/** Most private contributors for which a listed blend is withheld from other readers. */
export const WITHHELD_MAX_PRIVATE = 2;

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
 * Listing the blend would let a reader recover someone's private answers:
 * someone else reads the reply and the private part comes from one or two
 * members. With one, it is theirs; with two, either one subtracts their own
 * and reads the other's (Dean and his dad, T-230 r3). Based on readers, not
 * on who is going: someone out tonight still reads the group. Such a blend
 * only shapes picks; its private part is never listed (items said in the
 * group still may be, `said`).
 */
export function soleSource(b: Blend): boolean {
  return (
    b.readers > 1 && b.privateContributors >= 1 && b.privateContributors <= WITHHELD_MAX_PRIVATE
  );
}

/** Only what was said in the group thread: listable to anyone. */
export function publicPart(b: Blend): Blend {
  const { pace: _pace, budget: _budget, ...rest } = b;
  return {
    ...rest,
    privateContributors: 0,
    likes: b.said.likes,
    dislikes: b.said.dislikes,
    dietary: b.said.dietary,
  };
}

/** Group-safe JSON for the model's context (`withExtra`): short phrases, no names, no ids. */
export function blendForModel(b: Blend): Readonly<Record<string, unknown>> {
  if (soleSource(b)) {
    // Private answers someone could recover: a lean to fit picks to, never a list to repeat.
    const lean = [
      ...b.likes.filter((x) => !b.said.likes.includes(x)).slice(0, 5),
      ...b.dislikes
        .filter((x) => !b.said.dislikes.includes(x))
        .slice(0, 3)
        .map((d) => `not ${d}`),
      ...(b.pace !== undefined ? [`${b.pace} pace`] : []),
      ...b.dietary.filter((x) => !b.said.dietary.includes(x)).slice(0, 3),
    ].join('; ');
    const said = b.said.likes.length + b.said.dislikes.length + b.said.dietary.length > 0;
    return {
      note: 'private tastes told to trav in DMs: let them shape your picks quietly. never list them back, quote them or hint that anyone said them, never say or guess whose they are',
      quiet_lean: lean,
      ...(said
        ? {
            said_in_group: {
              note: 'said in the group chat by the people going; fine to mention',
              likes: b.said.likes,
              hard_nos: b.said.dislikes,
              ...(b.said.dietary.length > 0 ? { dietary: b.said.dietary } : {}),
            },
          }
        : {}),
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
