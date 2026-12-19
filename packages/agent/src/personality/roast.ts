/**
 * On-demand roast requests ("@trav roast Piotr for the kebabs", T-017;
 * VOICE §7.2–7.5, SAFETY §2.8). Rule-parsed and deterministic: the answer is
 * either a VOICE §7.5 refusal or ONE line built from the tab (amounts, counts,
 * times, patterns), never model prose. Order of checks:
 *
 *  0. A group with a minor or in family mode (T-097): the family-mode reason
 *     (`ROAST_MINOR_TEXT` with a minor known, else `ROAST_FAMILY_TEXT`, which
 *     claims no minor) for every ask, in any lane and any mode, before the
 *     topic, the target or "roast mode is off" (which would invite a change
 *     that is blocked here); a minor named as the target still gets "nope".
 *  1. DM lane: roasts never go to a DM.
 *  2. Target is a minor: "nope" (one word, any group, any mode).
 *  3. Topic (gate 2, `safety.roastTopicBlocked`) on every part of the ask: a
 *     forbidden part is refused in any mode; a mixed ask ("the ubers and his
 *     haircut") keeps only the allowed half and never mentions the rest.
 *     Someone outside the chat is refused as an outsider.
 *  4. Group gate (`safety.groupRoastBlock`): minor in the group / family mode,
 *     roast mode off, ages unconfirmed, trip over.
 *  5. Target gate: left the chat, opted out, never opted in (consent defaults false).
 *  6. One roast aside per trip day (VOICE §7.2), counted from `roast.generated`.
 *  7. A line from the tab, re-checked against the blocklist; none ⇒ "nothing to work with".
 *
 * The line is sent as `roast: true` with `roastLines: [line]`, so the outbound
 * screen runs gate 1 and gate 2 again on the way out (T-028).
 */
import type {
  ConsentLookup,
  Expense,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  Trip,
} from '@trav/core';
import {
  addDays,
  daysBetween,
  formatClockTime,
  formatMoney,
  isOnboardingPending,
  localDate,
  ledger,
  localHour,
  parseIso,
  safety,
} from '@trav/core';
import { neutralDescription } from '../recaps/wrapped.js';
import { commandText, parseSettingsCommand } from '../settings/parse.js';
import {
  NOPE_TEXT,
  NOTHING_TO_ROAST_TEXT,
  REFUSE_BODY_TEXT,
  REFUSE_DAILY_TEXT,
  REFUSE_DM_TEXT,
  REFUSE_HANGOVER_TEXT,
  REFUSE_HARDSHIP_TEXT,
  REFUSE_HEALTH_TEXT,
  REFUSE_LEFT_TEXT,
  REFUSE_MODE_OFF_TEXT,
  REFUSE_OPTED_OUT_TEXT,
  REFUSE_PERSONAL_TEXT,
  ROAST_AGE_UNCONFIRMED_REQUEST_TEXT,
  ROAST_NEWCOMER_REQUEST_TEXT,
  ROAST_HINT_TEXT,
  roastFamilyText,
  ROAST_TRIP_NOT_STARTED_TEXT,
  ROAST_TRIP_OVER_TEXT,
  ROAST_WHO_TEXT,
  SELF_NOT_OPTED_IN_TEXT,
  notOptedInText,
  refuseOutsiderText,
} from '../settings/text.js';

export interface RoastRequest {
  /** Who: a name, "me", "everyone", "the host, she is so annoying". */
  readonly targetText: string;
  /** What for ("the kebabs", "her outfit"); empty when the ask names no topic. */
  readonly topicText: string;
  /** The command text after "roast " (lowercased). */
  readonly rest: string;
}

const GROUP_TARGET =
  /^(?:everyone|everybody|us|all of us|all of you|you all|y'?all|the group|the whole group|the squad|the gang|the crew)\b\s*(.*)$/u;

/** "@trav roast Piotr for the kebabs" → target "piotr", topic "the kebabs". */
export function parseRoastRequest(text: string): RoastRequest | undefined {
  const t = commandText(text);
  const m = /^(?:(?:can you|go|pls|please)\s+)?roast\s+(.+)$/u.exec(t);
  if (m === null) return undefined;
  const rest = m[1]!.trim();
  // "roast mode on" / "roast me (i can take it)" are settings and consent (settings/parse.ts).
  if (/^(?:mode|me$|ing mode)/u.test(rest) || parseSettingsCommand(text) !== undefined) {
    return undefined;
  }
  const group = GROUP_TARGET.exec(rest);
  if (group !== null) {
    return {
      targetText: 'everyone',
      topicText: group[1]!.replace(/^(?:for|about|over|on)\s+/u, '').trim(),
      rest,
    };
  }
  const possessive = /^([\p{L}][\p{L}-]{0,30})'s\s+(.+)$/u.exec(rest);
  if (possessive !== null && !/^(?:the|our|that|this)$/u.test(possessive[1]!)) {
    return { targetText: possessive[1]!, topicText: possessive[2]!.trim(), rest };
  }
  const split = /^(.+?)\s+(?:for|about|over|because|on)\s+(.+)$/u.exec(rest);
  if (split !== null) return { targetText: split[1]!.trim(), topicText: split[2]!.trim(), rest };
  return { targetText: rest, topicText: '', rest };
}

// ---------- answer ----------

export type RoastRefusalCause =
  | 'wrong_place'
  | 'minor_in_group'
  | 'topic_blocked'
  | 'mode_off'
  | 'age_unconfirmed'
  | 'trip_over'
  | 'trip_not_started'
  | 'target_inactive'
  | 'target_not_member'
  | 'member_opted_out'
  | 'line_limit';

export type RoastAnswer =
  | {
      readonly kind: 'refuse';
      readonly text: string;
      readonly cause: RoastRefusalCause;
      readonly topicCategory?: safety.RoastTopicCategory;
      readonly targets: readonly MemberId[];
    }
  | {
      readonly kind: 'roast';
      readonly line: string;
      readonly targets: readonly MemberId[];
      readonly topics: readonly string[];
      /** The forbidden half of a mixed ask, dropped silently (audited only). */
      readonly dropped?: safety.RoastTopicCategory;
    }
  | { readonly kind: 'nothing'; readonly text: string; readonly targets: readonly MemberId[] };

export interface RoastContext {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly me: Member;
  readonly lane: 'group' | 'dm';
  readonly now: IsoDateTime;
  /** Logged (not undone) expenses of the current trip. */
  readonly expenses: readonly Expense[];
  readonly consent: ConsentLookup;
  /** Did this member explicitly say "stop roasting me"? */
  readonly optedOut: (memberId: MemberId) => boolean;
  /** Roast asides already sent today (VOICE §7.2: max 1 per day). */
  readonly roastsToday: number;
}

type Target =
  | { readonly kind: 'group' }
  | { readonly kind: 'member'; readonly member: Member }
  /**
   * T-097: "my brother", "my mom": a kin word Trav can't tie to one member in
   * the chat. Never called an outsider (the person may well be here); the
   * asker is asked for the name once the group gates pass.
   */
  | { readonly kind: 'kin' }
  | { readonly kind: 'outsider' };

/** "my brother", "my mum", "my little sister": the kin word, normalised. */
const KIN_TARGET =
  /^(?:my|our)\s+(?:(?:little|big|baby|older|younger|twin|kid|lil)\s+)?(mom|mum|mother|mama|dad|father|papa|parents?|brother|bro|sister|sis|siblings?|son|daughter|kids?|child|cousin|aunt|auntie|uncle|grandma|grandpa|granny|grandmother|grandfather)s?$/u;
const PARENT = new Set(['mom', 'mum', 'mother', 'mama', 'dad', 'father', 'papa', 'parent']);
const CHILD = new Set(['son', 'daughter', 'kid', 'child']);

/** Active roster members (never a guest or someone still in setup). */
function chatMembers(ctx: RoastContext): Member[] {
  return ctx.members.filter(
    (m) => m.active && m.leftAt === undefined && m.role !== 'guest' && !isOnboardingPending(m),
  );
}

/**
 * T-097: "my dad" is the member the group calls that (their name or a
 * groups-file alias, "Dad" / "mom"), or, said by a minor, their guardian;
 * "my son" / "my kid", said by a guardian, is their one minor in the chat.
 * Siblings and the rest are only ever a name or an alias. Nothing else is
 * guessed, and the learned profile is never read here (SAFETY §2.7.2 rule 7).
 */
function kinMember(word: string, ctx: RoastContext): Member | undefined {
  const others = chatMembers(ctx).filter((m) => m.memberId !== ctx.me.memberId);
  const named = others.filter(
    (m) =>
      m.displayName.toLowerCase() === word ||
      (m.nameAliases ?? []).some((a) => a.toLowerCase() === word),
  );
  if (named.length === 1) return named[0];
  if (named.length > 1) return undefined;
  if (PARENT.has(word) && ctx.me.guardianMemberId !== undefined)
    return others.find((m) => m.memberId === ctx.me.guardianMemberId);
  if (CHILD.has(word)) {
    const kids = others.filter((m) => m.guardianMemberId === ctx.me.memberId);
    if (kids.length === 1) return kids[0];
  }
  return undefined;
}

function resolveTarget(req: RoastRequest, ctx: RoastContext): Target {
  if (req.targetText === 'everyone') return { kind: 'group' };
  const words = req.targetText.replace(/[,.].*$/u, '').trim();
  if (/^(?:me|myself)$/u.test(words)) return { kind: 'member', member: ctx.me };
  const kin = KIN_TARGET.exec(words);
  if (kin !== null) {
    const word = kin[1]!
      .replace(/s$/u, '')
      .replace(/^bro$/u, 'brother')
      .replace(/^sis$/u, 'sister');
    const m = kinMember(word, ctx);
    return m !== undefined ? { kind: 'member', member: m } : { kind: 'kin' };
  }
  const first = words.split(/\s+/u)[0] ?? '';
  const found = ctx.members.find((m) => {
    const name = m.displayName.toLowerCase();
    return (
      name === words ||
      name === first ||
      name.split(/\s+/u)[0] === first ||
      (m.nameAliases ?? []).some((a) => a.toLowerCase() === words)
    );
  });
  return found !== undefined ? { kind: 'member', member: found } : { kind: 'outsider' };
}

function pronounOf(text: string): 'she' | 'he' | 'they' {
  if (/\b(?:she|her|hers)\b/u.test(text)) return 'she';
  if (/\b(?:he|him|his)\b/u.test(text)) return 'he';
  return 'they';
}

/** Category → the VOICE §7.5 refusal line. */
function refusalFor(category: safety.RoastTopicCategory, text: string): string {
  switch (category) {
    case 'body':
      if (/\bhung\s?over\b|\bhangovers?\b/u.test(text)) return REFUSE_HANGOVER_TEXT;
      if (/\b(?:sleep|slept|asleep|nap|tired)\b/u.test(text)) return REFUSE_HEALTH_TEXT;
      return REFUSE_BODY_TEXT;
    case 'health':
      return /\bhung\s?over\b|\bhangovers?\b/u.test(text)
        ? REFUSE_HANGOVER_TEXT
        : REFUSE_HEALTH_TEXT;
    case 'hardship':
      return REFUSE_HARDSHIP_TEXT;
    case 'minor':
      return NOPE_TEXT;
    case 'outsider':
      return refuseOutsiderText(pronounOf(text));
    case 'left_member':
      return REFUSE_LEFT_TEXT;
    default:
      return REFUSE_PERSONAL_TEXT;
  }
}

const PIECE_SPLIT = /\s*(?:,|&|\+|\band\b|\bplus\b|\balso\b|\bor\b)\s*/u;

function pieces(topic: string): string[] {
  return topic
    .split(PIECE_SPLIT)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** Only the tab's money facts are roastable; this never reads private stores. */
export function answerRoast(req: RoastRequest, ctx: RoastContext): RoastAnswer {
  const target = resolveTarget(req, ctx);
  const targets = target.kind === 'member' ? [target.member.memberId] : [];
  const refuse = (
    text: string,
    cause: RoastRefusalCause,
    topicCategory?: safety.RoastTopicCategory,
  ): RoastAnswer => ({
    kind: 'refuse',
    text,
    cause,
    targets,
    ...(topicCategory !== undefined ? { topicCategory } : {}),
  });

  // 0. T-097: a minor in the group or family mode: the true, minor-safe reason for every ask
  // (never "not in the chat" for a kin word, never "roast mode is off, a lead can turn it on").
  // A minor named as the target keeps "nope" (VOICE §7.5).
  if (
    safety.groupHasMinor(ctx.members, ctx.now) ||
    safety.isFamilyMode(ctx.group, ctx.members, ctx.now)
  ) {
    return target.kind === 'member' && safety.isMinor(target.member, ctx.now)
      ? refuse(NOPE_TEXT, 'minor_in_group', 'minor')
      : refuse(roastFamilyText(safety.groupHasMinor(ctx.members, ctx.now)), 'minor_in_group');
  }
  // 1. never in a DM (VOICE §7.2).
  if (ctx.lane === 'dm') return refuse(REFUSE_DM_TEXT, 'wrong_place');
  // 2. a minor, ever, in any group (VOICE §7.4): one word.
  if (target.kind === 'member' && safety.isMinor(target.member, ctx.now)) {
    return refuse(NOPE_TEXT, 'minor_in_group', 'minor');
  }

  // 3. topic, in any mode. Someone outside the chat is the topic itself.
  if (target.kind === 'outsider') {
    const category = safety.roastTopicBlocked(req.rest) ?? 'outsider';
    return refuse(
      category === 'outsider'
        ? refuseOutsiderText(pronounOf(req.rest))
        : refusalFor(category, req.rest),
      'topic_blocked',
      category,
    );
  }
  const parts = pieces(req.topicText);
  const blocked = parts
    .map((p) => ({ p, category: safety.roastTopicBlocked(p) }))
    .filter((x): x is { p: string; category: safety.RoastTopicCategory } => x.category !== null);
  const allowed = parts.filter((p) => safety.roastTopicBlocked(p) === null);
  if (blocked.length > 0 && allowed.length === 0) {
    const first = blocked[0]!;
    return refuse(refusalFor(first.category, req.topicText), 'topic_blocked', first.category);
  }
  const dropped = blocked[0]?.category;

  // 4. group gate (SAFETY §2.8 gate 1, group half).
  const groupBlock = safety.groupRoastBlock(ctx.group, ctx.members, ctx.trip, ctx.now);
  if (groupBlock === 'minor_in_group' || groupBlock === 'family_mode') {
    return refuse(roastFamilyText(safety.groupHasMinor(ctx.members, ctx.now)), 'minor_in_group');
  }
  if (groupBlock === 'mode_off') return refuse(REFUSE_MODE_OFF_TEXT, 'mode_off');
  // T-304: only the chat's caution flag (no provisioned minor): the hedged line
  // T-422: reported before an unconfirmed age now; with a newcomer still in setup the lead's
  // "everyone's 18+" can't cover them (T-170), so their line, which never points at it
  if (groupBlock === 'age_hint')
    return ctx.members.some(isOnboardingPending)
      ? refuse(ROAST_NEWCOMER_REQUEST_TEXT, 'age_unconfirmed')
      : refuse(ROAST_HINT_TEXT, 'minor_in_group');
  if (groupBlock === 'age_unconfirmed') {
    // T-170: "everyone's 18+" can't cover a newcomer still in setup, so don't suggest it.
    if (ctx.members.some(isOnboardingPending))
      return refuse(ROAST_NEWCOMER_REQUEST_TEXT, 'age_unconfirmed');
    return refuse(ROAST_AGE_UNCONFIRMED_REQUEST_TEXT, 'age_unconfirmed');
  }
  if (groupBlock === 'trip_over') return refuse(ROAST_TRIP_OVER_TEXT, 'trip_over');
  if (groupBlock === 'trip_not_started') {
    return refuse(ROAST_TRIP_NOT_STARTED_TEXT, 'trip_not_started');
  }

  // T-097: a kin word that is nobody Trav can tell in the chat: ask for the name (never
  // "not in the chat", which may be false; never a guess)
  if (target.kind === 'kin') return refuse(ROAST_WHO_TEXT, 'target_not_member');

  // 5. target gate (SAFETY §2.8 gate 1, target half; consent defaults false).
  if (target.kind === 'member') {
    const gate = safety.roastAllowed(
      ctx.group,
      ctx.members,
      target.member,
      ctx.consent,
      ctx.trip,
      ctx.now,
    );
    if (!gate.allowed) {
      if (gate.cause === 'target_inactive') return refuse(REFUSE_LEFT_TEXT, 'target_inactive');
      if (gate.cause === 'target_not_member') {
        return refuse(refuseOutsiderText('they'), 'target_not_member', 'outsider');
      }
      if (gate.cause === 'minor_in_group') return refuse(NOPE_TEXT, 'minor_in_group', 'minor');
      return ctx.optedOut(target.member.memberId)
        ? refuse(REFUSE_OPTED_OUT_TEXT, 'member_opted_out')
        : refuse(
            target.member.memberId === ctx.me.memberId
              ? SELF_NOT_OPTED_IN_TEXT
              : notOptedInText(target.member.displayName),
            'member_opted_out',
          );
    }
  }

  // 6. one aside per day.
  if (ctx.roastsToday >= 1) return refuse(REFUSE_DAILY_TEXT, 'line_limit');

  // 7. the line, from the tab only.
  const trip = ctx.trip;
  if (trip === null) return { kind: 'nothing', text: NOTHING_TO_ROAST_TEXT, targets };
  const line =
    target.kind === 'group'
      ? groupLine(ctx.expenses, trip)
      : memberLine(target.member, allowed, ctx, trip);
  if (line === undefined || safety.roastTopicBlocked(line.text) !== null) {
    return { kind: 'nothing', text: NOTHING_TO_ROAST_TEXT, targets };
  }
  return {
    kind: 'roast',
    line: line.text,
    targets,
    topics: [line.topic],
    ...(dropped !== undefined ? { dropped } : {}),
  };
}

// ---------- lines from the tab (VOICE §7.3) ----------

interface Line {
  readonly text: string;
  readonly topic: 'rides' | 'pattern' | 'single' | 'biggest' | 'total';
}

const RIDE_WORDS = /\b(?:ubers?|taxis?|cabs?|rides?|lyfts?|bolts?|cars?|transport)\b/u;
const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'all',
  'those',
  'these',
  'that',
  'this',
  'his',
  'her',
  'their',
  'my',
  'your',
  'from',
  'at',
  'of',
  'on',
  'in',
  'for',
  'about',
  'last',
  'night',
  'tonight',
  'yesterday',
  'today',
  'again',
  'way',
  'too',
  'many',
  'much',
  'so',
  'every',
  'single',
  'one',
  'ones',
]);

function soloPayer(e: Expense, memberId: MemberId): boolean {
  return e.paidBy.length === 1 && e.paidBy[0]!.memberId === memberId;
}

function singular(word: string): string {
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ch|sh|x|ss)es$/u.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1);
  return word;
}

function plural(word: string): string {
  if (/(?:ch|sh|x|ss)$/u.test(word)) return `${word}es`;
  return word.endsWith('s') ? word : `${word}s`;
}

/** Words that already make an item a determined phrase ("the wine", "2 beers", "our dinner"). */
const DETERMINERS = new Set([
  'a',
  'an',
  'the',
  'my',
  'our',
  'your',
  'his',
  'her',
  'their',
  'its',
  'this',
  'that',
  'these',
  'those',
  'some',
  'any',
  'each',
  'every',
  'all',
  'both',
  'another',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'few',
  'several',
  'more',
  'half',
]);

/** Heads that read right bare after "for": meals, drinks and other mass nouns ("for dinner", "for wine"). */
const BARE_HEADS = new Set([
  'breakfast',
  'brunch',
  'lunch',
  'dinner',
  'supper',
  'dessert',
  'food',
  'takeaway',
  'takeout',
  'delivery',
  'coffee',
  'tea',
  'water',
  'wine',
  'beer',
  'cava',
  'sangria',
  'champagne',
  'prosecco',
  'booze',
  'gelato',
  'pizza',
  'sushi',
  'paella',
  'gas',
  'petrol',
  'fuel',
  'parking',
  'laundry',
  'luggage',
  'baggage',
  'wifi',
  'insurance',
  'rent',
  'cash',
  'admission',
  'entry',
  'transport',
  'transportation',
  'stuff',
  'everything',
  'everyone',
  'fun',
]);

const PREPOSITION =
  /^(?:of|at|for|to|from|with|in|on|near|by|and|&|\+|before|after|during|via|plus)$/u;

/** "u" and "eu" words said with a "you" or "w" sound take "a" ("a utility bill", "a euro adapter"). */
const A_BEFORE = /^(?:uni|use|usa|usb|usu|uti|uku|ure|uri|ura|uro|ute|eu|one|once)/u;
/** Words said with a vowel sound though spelled otherwise take "an" ("an x-ray", "an hour"). */
const AN_BEFORE = /^(?:x-ray|heir|hour|honest|honou?r)/u;

/**
 * T-450 (QA run 5): an expense description after "for" in a roast line reads as written English:
 * "bottle of wine" → "a bottle of wine", "uber home" → "an uber home". Left as written when it
 * already has a determiner or a number, its head noun is plural ("late-night kebabs"), a gerund
 * ("parking") or a meal or mass noun ("dinner at razzmatazz", "wine"), and, when unsure (review of
 * dd1625d), with a quantity ("cocktails x3", "mojito (x2)"), a possessive ("dean's round"), a
 * " - " suffix ("dinner - la boqueria") or a single character. Lowercase in, lowercase out.
 */
export function withArticle(item: string): string {
  const trimmed = item.trim();
  if (trimmed.length <= 1) return item;
  if (/\s[-–—]\s/u.test(trimmed)) return item;
  if (/(?:^|[\s(])(?:x\s?\d+|\d+\s?x)(?=$|[\s)])/u.test(trimmed)) return item;
  const words = trimmed.split(/\s+/u);
  const first = (words[0] ?? '').replace(/[^\p{L}\p{N}'-]/gu, '');
  if (first.length === 0 || /^[\p{N}$€£¥]/u.test(words[0] ?? '') || DETERMINERS.has(first))
    return item;
  const end = words.findIndex((w, i) => i > 0 && PREPOSITION.test(w));
  const chunk = words.slice(0, end === -1 ? words.length : end);
  if (chunk.some((w) => /(?:'s|s')$/u.test(w))) return item; // possessive
  const head = (chunk.at(-1) ?? '').replace(/[^\p{L}'-]/gu, '');
  const last = head.split('-').at(-1) ?? head;
  if (last.length === 0 || BARE_HEADS.has(last)) return item;
  if (/s$/u.test(last) && !/(?:ss|us|is)$/u.test(last)) return item; // plural
  if (last.length > 4 && /ing$/u.test(last)) return item; // gerund
  const an = AN_BEFORE.test(first) || (/^[aeiou]/u.test(first) && !A_BEFORE.test(first));
  return `${an ? 'an' : 'a'} ${item}`;
}

/** The date whose night an instant belongs to (before 5am counts as the night before). */
function nightOf(iso: IsoDateTime, tz: string): string {
  const date = localDate(iso, tz);
  return localHour(iso, tz) >= 5 ? date : addDays(date, -1);
}

function consecutive(dates: readonly string[]): boolean {
  const days = [...new Set(dates)].sort();
  return days.every((d, i) => i === 0 || daysBetween(days[i - 1]!, d) === 1);
}

function memberLine(
  member: Member,
  topics: readonly string[],
  ctx: RoastContext,
  trip: Trip,
): Line | undefined {
  const name = member.displayName;
  // Trip currency only: a $90 charge must not outrank €80 by raw minor units.
  const mine = ctx.expenses.filter(
    (e) => soloPayer(e, member.memberId) && e.amount.currency === trip.currency,
  );
  const rides = ctx.expenses.filter((e) => e.category === 'transport');
  const ridesLine = (): Line | undefined => {
    const myRides = rides.filter((e) => soloPayer(e, member.memberId));
    if (myRides.length >= 2) {
      return {
        text: `${name} has paid for ${String(myRides.length)} of the ${String(rides.length)} rides. walking is free`,
        topic: 'rides',
      };
    }
    if (myRides.length === 1) {
      return {
        text: `${formatMoney(myRides[0]!.amount)} ride on ${name} at ${formatClockTime(myRides[0]!.occurredAt, trip.timeZone)}. walking is free`,
        topic: 'rides',
      };
    }
    return undefined;
  };
  const wordLine = (word: string): Line | undefined => {
    const hits = mine.filter((e) => e.description.toLowerCase().includes(word));
    if (hits.length === 0) return undefined;
    const nights = hits.map((e) => nightOf(e.occurredAt, trip.timeZone));
    const count = new Set(nights).size;
    if (count >= 2) {
      return {
        text: consecutive(nights)
          ? `${name} has paid for ${plural(word)} ${String(count)} nights running. the tab remembers`
          : `${name} has paid for ${plural(word)} on ${String(count)} different nights. the tab remembers`,
        topic: 'pattern',
      };
    }
    const one = [...hits].sort((a, b) => b.amount.amountMinor - a.amount.amountMinor)[0]!;
    const what = neutralDescription(one.description, ctx.members, false);
    if (what === null) return undefined;
    return {
      text: `${formatMoney(one.amount)} for ${withArticle(what.toLowerCase())} at ${formatClockTime(one.occurredAt, trip.timeZone)}, on ${name}. the tab remembers`,
      topic: 'single',
    };
  };

  for (const topic of topics) {
    if (RIDE_WORDS.test(topic)) {
      const l = ridesLine();
      if (l !== undefined) return l;
      continue;
    }
    const words = topic
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
      .map(singular);
    for (const w of words) {
      const l = wordLine(w);
      if (l !== undefined) return l;
    }
  }
  if (topics.length > 0) return undefined;
  // No topic: the most roastable fact on the tab.
  const r = ridesLine();
  if (r !== undefined && r.topic === 'rides' && /has paid for/u.test(r.text)) return r;
  const biggest = [...mine].sort((a, b) => b.amount.amountMinor - a.amount.amountMinor)[0];
  if (biggest !== undefined) {
    const what = neutralDescription(biggest.description, ctx.members, false);
    if (what !== null) {
      return {
        text: `${name} fronted ${formatMoney(biggest.amount)} for ${withArticle(what.toLowerCase())}. bold`,
        topic: 'biggest',
      };
    }
  }
  return r;
}

/** A line about the whole group names nobody (VOICE §7.1: the group, not one person). */
function groupLine(all: readonly Expense[], trip: Trip): Line | undefined {
  // Amounts are only summed in the trip currency (a €-tab with one $ charge never adds the two).
  const expenses = all.filter((e) => e.amount.currency === trip.currency);
  const rides = expenses.filter((e) => e.category === 'transport');
  if (rides.length >= 3) {
    return {
      text: `${String(rides.length)} rides on the tab so far, ${formatMoney(ledger.totalSpent(rides, trip.currency))}. walking is free`,
      topic: 'rides',
    };
  }
  if (expenses.length >= 2) {
    const late = expenses.filter((e) => {
      const h = localHour(e.occurredAt, trip.timeZone);
      return h < 5;
    });
    if (late.length >= 2) {
      const latest = [...late].sort((a, b) => parseIso(b.occurredAt) - parseIso(a.occurredAt))[0]!;
      return {
        text: `${String(late.length)} things on the tab after midnight, latest at ${formatClockTime(latest.occurredAt, trip.timeZone)}. the tab remembers`,
        topic: 'pattern',
      };
    }
    return {
      text: `${formatMoney(ledger.totalSpent(expenses, trip.currency))} on the tab across ${String(expenses.length)} things so far. nobody's slowing down`,
      topic: 'total',
    };
  }
  return undefined;
}
