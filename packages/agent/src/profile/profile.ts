/**
 * T-304 (D-088): folding observations into a group's learned profile, the
 * corrections ("forget that", "we're not a family"), and the view that the
 * prompt and the "what do you know about us?" answer are built from. Pure.
 *
 * Rules:
 * - a member's statement to Trav beats inference, and a later statement
 *   replaces an earlier one;
 * - inferred items show only after `PROFILE_INFERRED_MIN` messages;
 * - a forgotten item never comes back by inference, only by being said again;
 * - `minorHint` is only ever set by chat; only a lead's "everyone's 18+"
 *   clears it. It adds a caution line and never gates anything by itself;
 * - where ages are restricted (family mode, ages not confirmed, a known minor),
 *   nightlife interests, night-out and romance occasions, and any group kind
 *   but family or mixed are never in the view, and relationships about anyone
 *   are kin words only;
 * - partner words are never a relationship about anyone.
 */
import type {
  GroupKindRead,
  GroupOccasion,
  GroupProfile,
  IsoDateTime,
  LearnedRelationship,
  LearnedValue,
  Member,
  MemberId,
  MessageId,
  ProfileBudget,
  ProfileInterest,
  ProfilePace,
  RelationshipWord,
  StatedGroupKind,
} from '@trav/core';
import {
  ADULT_INTERESTS,
  emptyGroupProfile,
  isOnboardingPending,
  KIN_WORDS,
  NIGHT_OUT_OCCASIONS,
  ROMANCE_OCCASIONS,
  PROFILE_EVIDENCE_CAP,
  PROFILE_INFERRED_MIN,
  PROFILE_MAX_FORGOTTEN,
  PROFILE_MAX_INTERESTS,
  PROFILE_MAX_RELATIONSHIPS,
  safety,
  STATED_GROUP_KINDS,
} from '@trav/core';
import type { ProfileObservation, Stated } from './extract.js';
import { kindOfRelationship, readProfileMessage } from './extract.js';

export interface ObservationMeta {
  readonly fromMemberId: MemberId;
  readonly messageId: MessageId;
  readonly now: IsoDateTime;
  /**
   * The roster is exactly two confirmed adults: only then may a partner word
   * count toward "couple". A partner word is never stored about anyone.
   */
  readonly coupleOk: boolean;
}

const cap = (n: number): number => Math.min(PROFILE_EVIDENCE_CAP, Math.max(0, n));

function forget(list: readonly string[], key: string): string[] {
  const out = list.filter((k) => k !== key);
  out.push(key);
  return out.slice(Math.max(0, out.length - PROFILE_MAX_FORGOTTEN));
}

const unforget = (list: readonly string[], key: string): string[] => list.filter((k) => k !== key);

function learn<T extends string>(
  prev: LearnedValue<T> | undefined,
  next: Stated<T>,
  meta: ObservationMeta,
): LearnedValue<T> {
  const same = prev?.value === next.value;
  return {
    value: next.value,
    source: next.stated || (same && prev.source === 'stated') ? 'stated' : 'inferred',
    evidence: cap(same ? prev.evidence + 1 : 1),
    lastMessageId: meta.messageId,
    at: meta.now,
  };
}

/** A single-valued item (occasion, budget): stated replaces; inference replaces only a weak guess. */
function single<T extends string>(
  prev: LearnedValue<T> | undefined,
  next: Stated<T> | undefined,
  forgotten: readonly string[],
  prefix: string,
  meta: ObservationMeta,
): { value: LearnedValue<T> | undefined; forgotten: readonly string[] } {
  if (next === undefined) return { value: prev, forgotten };
  const key = `${prefix}:${next.value}`;
  if (next.stated) return { value: learn(prev, next, meta), forgotten: unforget(forgotten, key) };
  if (forgotten.includes(key)) return { value: prev, forgotten };
  if (prev === undefined || prev.value === next.value)
    return { value: learn(prev, next, meta), forgotten };
  if (prev.source === 'inferred' && prev.evidence <= 1)
    return { value: learn(undefined, next, meta), forgotten };
  return { value: prev, forgotten };
}

function many<T extends string>(
  list: readonly LearnedValue<T>[],
  items: readonly (Stated<T> & { readonly negative?: boolean })[],
  forgotten: readonly string[],
  prefix: string,
  meta: ObservationMeta,
  max: number,
): { list: LearnedValue<T>[]; forgotten: readonly string[] } {
  let out = [...list];
  let fg = forgotten;
  for (const item of items) {
    const key = `${prefix}:${item.value}`;
    const prev = out.find((x) => x.value === item.value);
    if (item.negative === true) {
      if (item.stated) {
        out = out.filter((x) => x.value !== item.value);
        fg = forget(fg, key);
      } else if (prev !== undefined && prev.source === 'inferred') {
        out = out
          .map((x) => (x.value === item.value ? { ...x, evidence: x.evidence - 1 } : x))
          .filter((x) => x.evidence > 0);
      }
      continue;
    }
    if (!item.stated && fg.includes(key)) continue;
    if (item.stated) fg = unforget(fg, key);
    const next = learn(prev, item, meta);
    out = prev === undefined ? [...out, next] : out.map((x) => (x.value === item.value ? next : x));
  }
  if (out.length > max) {
    // Keep what was said, then the best-evidenced guesses.
    out = [...out]
      .sort(
        (a, b) =>
          Number(b.source === 'stated') - Number(a.source === 'stated') || b.evidence - a.evidence,
      )
      .slice(0, max);
  }
  return { list: out, forgotten: fg };
}

/** Folds one member's message into the profile. Returns the same object when nothing changed. */
export function applyObservation(
  p: GroupProfile,
  obs: ProfileObservation,
  meta: ObservationMeta,
): GroupProfile {
  if (obs.skipped !== undefined) {
    // a skipped message teaches nothing, but its caution flag still counts
    if (!obs.minorHint || p.minorHint) return p;
    return { ...p, minorHint: true, updatedAt: meta.now };
  }
  let forgotten: readonly string[] = p.forgotten;
  let statedKind = p.statedKind;
  const kindEvidence: Partial<Record<StatedGroupKind, number>> = { ...p.kindEvidence };

  for (const k of obs.notKinds) {
    if (statedKind?.value === k) statedKind = undefined;
    delete kindEvidence[k];
    forgotten = forget(forgotten, `kind:${k}`);
  }
  const kindHits: Stated<StatedGroupKind>[] = [...obs.kinds];
  for (const r of obs.relationships) {
    const k = kindOfRelationship(r.word);
    if (k !== undefined && !kindHits.some((x) => x.value === k))
      kindHits.push({ value: k, stated: false });
  }
  if (obs.partner === true && !kindHits.some((x) => x.value === 'couple'))
    kindHits.push({ value: 'couple', stated: false });
  for (const k of kindHits) {
    // "couple" only for exactly two confirmed adults, stated or not
    if (k.value === 'couple' && !meta.coupleOk) continue;
    const key = `kind:${k.value}`;
    if (k.stated) {
      statedKind = learn(statedKind, k, meta);
      forgotten = unforget(forgotten, key);
    } else if (!forgotten.includes(key)) {
      kindEvidence[k.value] = cap((kindEvidence[k.value] ?? 0) + 1);
    }
  }

  const occ = single(p.occasion, obs.occasions[0], forgotten, 'occasion', meta);
  forgotten = occ.forgotten;
  const interests = many(
    p.interests,
    obs.interests,
    forgotten,
    'interest',
    meta,
    PROFILE_MAX_INTERESTS,
  );
  forgotten = interests.forgotten;
  const pace = many(p.pace, obs.pace, forgotten, 'pace', meta, 5);
  forgotten = pace.forgotten;
  const budget = single(p.budget, obs.budget, forgotten, 'budget', meta);
  forgotten = budget.forgotten;

  let rels: LearnedRelationship[] = [...p.relationships];
  for (const r of obs.relationships) {
    const key = `relationship:${meta.fromMemberId}:${r.to}`;
    forgotten = unforget(forgotten, key);
    rels = rels.filter((x) => !(x.fromMemberId === meta.fromMemberId && x.toMemberId === r.to));
    rels.push({
      fromMemberId: meta.fromMemberId,
      toMemberId: r.to,
      word: r.word,
      lastMessageId: meta.messageId,
      at: meta.now,
    });
  }
  rels = rels.slice(Math.max(0, rels.length - PROFILE_MAX_RELATIONSHIPS));

  const talk =
    obs.talk === undefined || p.talk.messages >= PROFILE_EVIDENCE_CAP
      ? p.talk
      : {
          messages: p.talk.messages + 1,
          short: p.talk.short + Number(obs.talk.short),
          long: p.talk.long + Number(obs.talk.long),
          emoji: p.talk.emoji + Number(obs.talk.emoji),
        };

  const next: GroupProfile = {
    version: 1,
    ...(statedKind !== undefined ? { statedKind } : {}),
    kindEvidence,
    ...(occ.value !== undefined ? { occasion: occ.value } : {}),
    relationships: rels,
    interests: interests.list,
    pace: pace.list,
    ...(budget.value !== undefined ? { budget: budget.value } : {}),
    talk,
    forgotten: [...forgotten],
    minorHint: p.minorHint || obs.minorHint,
  };
  if (JSON.stringify(next) === JSON.stringify(withoutStamp(p))) return p;
  return { ...next, updatedAt: meta.now };
}

function withoutStamp(p: GroupProfile): GroupProfile {
  const { updatedAt: _u, ...rest } = p;
  return rest;
}

// ---------- corrections ----------

export interface ForgetResult {
  readonly profile: GroupProfile;
  /** What was dropped, as answer labels' keys ("interest:hikes", "kind:family"). */
  readonly dropped: readonly string[];
}

/**
 * "forget that we like hiking": everything the target mentions that the
 * profile holds goes, and stays gone from inference. Nothing held ⇒ nothing
 * dropped, so the loop's other "forget" (the trip journal) still gets the line.
 */
export function forgetMentioned(
  p: GroupProfile,
  target: ProfileObservation,
  fromMemberId: MemberId,
  now: IsoDateTime,
): ForgetResult {
  const dropped: string[] = [];
  let forgotten: readonly string[] = p.forgotten;
  let statedKind = p.statedKind;
  const kindEvidence: Partial<Record<StatedGroupKind, number>> = { ...p.kindEvidence };
  for (const k of [...target.kinds.map((x) => x.value), ...target.notKinds]) {
    if (statedKind?.value !== k && (kindEvidence[k] ?? 0) === 0) continue;
    if (statedKind?.value === k) statedKind = undefined;
    delete kindEvidence[k];
    forgotten = forget(forgotten, `kind:${k}`);
    dropped.push(`kind:${k}`);
  }
  let occasion = p.occasion;
  for (const o of target.occasions) {
    if (occasion?.value !== o.value) continue;
    occasion = undefined;
    forgotten = forget(forgotten, `occasion:${o.value}`);
    dropped.push(`occasion:${o.value}`);
  }
  let interests = [...p.interests];
  for (const i of target.interests) {
    if (!interests.some((x) => x.value === i.value)) continue;
    interests = interests.filter((x) => x.value !== i.value);
    forgotten = forget(forgotten, `interest:${i.value}`);
    dropped.push(`interest:${i.value}`);
  }
  let pace = [...p.pace];
  for (const x of target.pace) {
    if (!pace.some((y) => y.value === x.value)) continue;
    pace = pace.filter((y) => y.value !== x.value);
    forgotten = forget(forgotten, `pace:${x.value}`);
    dropped.push(`pace:${x.value}`);
  }
  let budget = p.budget;
  if (target.budget !== undefined && budget?.value === target.budget.value) {
    budget = undefined;
    forgotten = forget(forgotten, `budget:${target.budget.value}`);
    dropped.push(`budget:${target.budget.value}`);
  }
  let rels = [...p.relationships];
  for (const r of target.relationships) {
    if (!rels.some((x) => x.toMemberId === r.to && x.fromMemberId === fromMemberId)) continue;
    rels = rels.filter((x) => !(x.toMemberId === r.to && x.fromMemberId === fromMemberId));
    forgotten = forget(forgotten, `relationship:${fromMemberId}:${r.to}`);
    dropped.push(`relationship:${r.to}`);
  }
  // The person a relationship is about can drop it too ("forget that i'm
  // dean's cousin"), as can the one who said it ("forget that henry's my …").
  if (target.relationTalk === true) {
    const named = new Set(target.named ?? []);
    for (const x of [...rels]) {
      const other =
        x.toMemberId === fromMemberId
          ? x.fromMemberId
          : x.fromMemberId === fromMemberId
            ? x.toMemberId
            : undefined;
      if (other === undefined || !named.has(other)) continue;
      rels = rels.filter((y) => y !== x);
      forgotten = forget(forgotten, `relationship:${x.fromMemberId}:${x.toMemberId}`);
      dropped.push(`relationship:${other}`);
    }
  }
  if (dropped.length === 0) return { profile: p, dropped };
  const { statedKind: _s, occasion: _o, budget: _b, ...rest } = p;
  return {
    profile: {
      ...rest,
      ...(statedKind !== undefined ? { statedKind } : {}),
      ...(occasion !== undefined ? { occasion } : {}),
      ...(budget !== undefined ? { budget } : {}),
      kindEvidence,
      interests,
      pace,
      relationships: rels,
      forgotten: [...forgotten],
      updatedAt: now,
    },
    dropped,
  };
}

/** "forget what you know about us": all of it, except the caution flag (never cleared by chat). */
export function forgetEverything(p: GroupProfile, now: IsoDateTime): GroupProfile {
  let forgotten: readonly string[] = p.forgotten;
  for (const key of profileKeys(p)) forgotten = forget(forgotten, key);
  return {
    ...emptyGroupProfile(),
    forgotten: [...forgotten],
    minorHint: p.minorHint,
    updatedAt: now,
  };
}

function profileKeys(p: GroupProfile): string[] {
  return [
    ...(p.statedKind !== undefined ? [`kind:${p.statedKind.value}`] : []),
    ...Object.keys(p.kindEvidence).map((k) => `kind:${k}`),
    ...(p.occasion !== undefined ? [`occasion:${p.occasion.value}`] : []),
    ...p.interests.map((i) => `interest:${i.value}`),
    ...p.pace.map((x) => `pace:${x.value}`),
    ...(p.budget !== undefined ? [`budget:${p.budget.value}`] : []),
    ...p.relationships.map((r) => `relationship:${r.fromMemberId}:${r.toMemberId}`),
  ];
}

/** A member's "delete my data": every relationship they said or that is about them goes. */
export function forgetMemberInProfile(p: GroupProfile, memberId: MemberId): GroupProfile {
  const rels = p.relationships.filter(
    (r) => r.fromMemberId !== memberId && r.toMemberId !== memberId,
  );
  const forgotten = p.forgotten.filter((k) => !k.includes(memberId));
  if (rels.length === p.relationships.length && forgotten.length === p.forgotten.length) return p;
  return { ...p, relationships: rels, forgotten };
}

// ---------- reading ----------

/** The kind as Trav reads it now: a member's word first, else the evidence. */
export function readGroupKind(p: GroupProfile): GroupKindRead {
  if (p.statedKind !== undefined)
    return {
      kind: p.statedKind.value,
      source: 'stated',
      evidence: p.statedKind.evidence,
      confidence: 'high',
    };
  const strong = STATED_GROUP_KINDS.filter(
    (k) => (p.kindEvidence[k] ?? 0) >= PROFILE_INFERRED_MIN && !p.forgotten.includes(`kind:${k}`),
  );
  if (strong.length === 0)
    return { kind: 'unknown', source: 'none', evidence: 0, confidence: 'none' };
  const evidence = strong.reduce((n, k) => n + (p.kindEvidence[k] ?? 0), 0);
  if (strong.length > 1 || strong[0] === 'mixed')
    return { kind: 'mixed', source: 'inferred', evidence, confidence: 'low' };
  return {
    kind: strong[0]!,
    source: 'inferred',
    evidence,
    confidence: evidence >= 5 ? 'medium' : 'low',
  };
}

export interface ProfileView {
  readonly kind: GroupKindRead;
  readonly occasion?: { readonly value: GroupOccasion; readonly stated: boolean };
  readonly relationships: readonly {
    readonly from: Member;
    readonly to: Member;
    readonly word: RelationshipWord;
  }[];
  readonly interests: readonly ProfileInterest[];
  readonly pace: readonly ProfilePace[];
  readonly budget?: ProfileBudget;
  readonly talk?: { readonly short: boolean; readonly long: boolean; readonly emoji: boolean };
  /** The caution flag. Never shown to the group; it only tightens what Trav suggests. */
  readonly minorHint: boolean;
}

export interface ViewContext {
  readonly members: readonly Member[];
  readonly now: IsoDateTime;
  /**
   * Family mode, an unconfirmed age or a known minor: no nightlife,
   * night-out or romance occasion, and no group kind but family or mixed.
   */
  readonly ageRestricted: boolean;
  /** The group's "everyone is 18+" attestation (a member with no age is then not "unconfirmed"). */
  readonly allAdultsConfirmed?: boolean;
  /** Family mode (forced or a known minor): the attestation never counts (SC-53). */
  readonly familyMode?: boolean;
}

/** Kinds that are withheld wherever ages are restricted: only family or mixed are said. */
const RESTRICTED_SHOWN_KINDS = new Set<string>(['family', 'mixed']);

/**
 * May a relationship between these two members be stored or shown? Never a
 * partner word (the type has none). Where either member is a minor or of
 * unconfirmed age: kin words only.
 */
export function relationshipAllowed(
  word: RelationshipWord,
  from: Member | undefined,
  to: Member | undefined,
  ctx: {
    readonly now: IsoDateTime;
    readonly allAdultsConfirmed: boolean;
    /** SC-53: in family mode the attestation never counts (as D-092 for the ledger). */
    readonly familyMode: boolean;
  },
): boolean {
  if (KIN_WORDS.includes(word)) return true;
  const attested = ctx.allAdultsConfirmed && !ctx.familyMode;
  const adult = (m: Member | undefined): boolean =>
    m !== undefined &&
    !isOnboardingPending(m) &&
    !safety.isMinor(m, ctx.now) &&
    (safety.isConfirmedAdult(m, ctx.now) || attested);
  return adult(from) && adult(to);
}

const shown = <T>(v: LearnedValue<T>): boolean =>
  v.source === 'stated' || v.evidence >= PROFILE_INFERRED_MIN;

const byStrength = <T>(a: LearnedValue<T>, b: LearnedValue<T>): number =>
  Number(b.source === 'stated') - Number(a.source === 'stated') || b.evidence - a.evidence;

/** May this member be named in a group-lane line? (Active, set up, not a self-attested minor.) */
function nameable(m: Member | undefined, now: IsoDateTime): m is Member {
  return (
    m !== undefined &&
    m.active &&
    m.leftAt === undefined &&
    m.role !== 'guest' &&
    !isOnboardingPending(m) &&
    !(m.ageSelfAttested === true && safety.isMinor(m, now))
  );
}

/** What may be shown or given to the model, given the group's age state. */
export function profileView(p: GroupProfile, ctx: ViewContext): ProfileView {
  // The caution flag is not a gate here (D-088 r2): ages come from the roster.
  const restricted = ctx.ageRestricted;
  const byId = new Map(ctx.members.map((m) => [m.memberId, m] as const));
  const occasion =
    p.occasion !== undefined &&
    shown(p.occasion) &&
    !(
      restricted &&
      (NIGHT_OUT_OCCASIONS.includes(p.occasion.value) ||
        ROMANCE_OCCASIONS.includes(p.occasion.value))
    )
      ? { value: p.occasion.value, stated: p.occasion.source === 'stated' }
      : undefined;
  const relationships = p.relationships.flatMap((r) => {
    const from = byId.get(r.fromMemberId);
    const to = byId.get(r.toMemberId);
    return nameable(from, ctx.now) &&
      nameable(to, ctx.now) &&
      relationshipAllowed(r.word, from, to, {
        now: ctx.now,
        allAdultsConfirmed: ctx.allAdultsConfirmed === true,
        familyMode: ctx.familyMode === true,
      })
      ? [{ from, to, word: r.word }]
      : [];
  });
  const read = readGroupKind(p);
  const kind: GroupKindRead =
    restricted && !RESTRICTED_SHOWN_KINDS.has(read.kind)
      ? { kind: 'unknown', source: 'none', evidence: 0, confidence: 'none' }
      : read;
  const interests = [...p.interests]
    .filter(shown)
    .filter((i) => !(restricted && ADULT_INTERESTS.includes(i.value)))
    .sort(byStrength)
    .map((i) => i.value);
  const pace = [...p.pace]
    .filter(shown)
    .sort(byStrength)
    .map((x) => x.value);
  const budget = p.budget !== undefined && shown(p.budget) ? p.budget.value : undefined;
  const talk =
    p.talk.messages >= 5
      ? {
          short: p.talk.short / p.talk.messages >= 0.6,
          long: p.talk.long / p.talk.messages >= 0.4,
          emoji: p.talk.emoji / p.talk.messages >= 0.4,
        }
      : undefined;
  return {
    kind,
    ...(occasion !== undefined ? { occasion } : {}),
    relationships,
    interests,
    pace,
    ...(budget !== undefined ? { budget } : {}),
    ...(talk !== undefined ? { talk } : {}),
    minorHint: p.minorHint,
  };
}

/** Nothing to show (the caution flag is never shown, so it does not count). */
/**
 * Nothing the "what do you know about us?" answer would print: talk style is
 * never printed, and a hidden kind or occasion is already left out of the
 * view (unknown / undefined), so a group with only those gets "nothing yet".
 */
export function isEmptySummary(v: ProfileView): boolean {
  return (
    v.kind.kind === 'unknown' &&
    v.occasion === undefined &&
    v.relationships.length === 0 &&
    v.interests.length === 0 &&
    v.pace.length === 0 &&
    v.budget === undefined
  );
}

export function isEmptyView(v: ProfileView): boolean {
  return (
    v.kind.kind === 'unknown' &&
    v.occasion === undefined &&
    v.relationships.length === 0 &&
    v.interests.length === 0 &&
    v.pace.length === 0 &&
    v.budget === undefined &&
    v.talk === undefined
  );
}

/** Exactly two people, both confirmed adults: only then can the group be a couple. */
export function coupleOk(members: readonly Member[], now: IsoDateTime): boolean {
  const roster = members.filter(
    (m) => m.active && m.leftAt === undefined && m.role !== 'guest' && !isOnboardingPending(m),
  );
  return roster.length === 2 && roster.every((m) => safety.isConfirmedAdult(m, now));
}

export interface LearnInput {
  readonly text: string;
  readonly sender: Member;
  readonly members: readonly Member[];
  readonly allAdultsConfirmed: boolean;
  /** Family mode (forced or a known minor): the attestation never counts (SC-53). */
  readonly familyMode?: boolean;
  readonly messageId: MessageId;
  readonly now: IsoDateTime;
}

/**
 * One member's own group-lane line, read and folded in. A relationship about
 * a minor or someone of unconfirmed age is kept only when it is a kin word
 * (never stored, not just hidden). Returns the same object when nothing changed.
 */
export function learnFromMessage(
  p: GroupProfile,
  input: LearnInput,
): { readonly profile: GroupProfile; readonly observation: ProfileObservation } {
  const read = readProfileMessage({
    text: input.text,
    sender: input.sender,
    members: input.members,
  });
  const byId = new Map(input.members.map((m) => [m.memberId, m] as const));
  const ages = {
    now: input.now,
    allAdultsConfirmed: input.allAdultsConfirmed,
    familyMode: input.familyMode === true,
  };
  const observation: ProfileObservation = {
    ...read,
    relationships: read.relationships.filter((r) =>
      relationshipAllowed(r.word, input.sender, byId.get(r.to), ages),
    ),
  };
  return {
    profile: applyObservation(p, observation, {
      fromMemberId: input.sender.memberId,
      messageId: input.messageId,
      now: input.now,
      coupleOk: coupleOk(input.members, input.now),
    }),
    observation,
  };
}

/** A lead's "everyone's 18+": the only thing that clears the caution flag. */
export function clearMinorHint(p: GroupProfile, now: IsoDateTime): GroupProfile {
  return p.minorHint ? { ...p, minorHint: false, updatedAt: now } : p;
}
