/**
 * Balance asks routed before the model (T-091, T-085, T-101): "@trav settle
 * now", "settle up", "who owes who", "what do i owe", "who's paid for what so
 * far", "how much have we spent so far". Like the T-017 settings intercepts
 * these are rules, never a scripted turn keyed on who sent them, so they work
 * for any member in any group, in the group thread and in a DM.
 *
 * The match is on the whole message (after "@trav" and filler), so a longer
 * ask that merely mentions money ("how much does the club cost", "who owes
 * who, and book dinner") still goes to the model.
 *
 * The personal answer (`myPositionText`) shows only the asker's own
 * transfers, from the group ledger only: nothing pending in anyone's private
 * lane is ever on it (SAFETY §2.3), and a minor is never a debtor or creditor
 * (VOICE §8).
 */
import type { Expense, Member, MemberId } from '@trav/core';
import { formatMoney, money } from '@trav/core';
import type { BalancesResult } from '../tools/ledger.js';
import { expensesBySubject } from '../ingest/correction.js'; // T-736

export type BalanceAskKind =
  /** The whole group squares up: the settle_up card in the group. */
  | 'settle'
  /** The asker's own position. */
  | 'mine'
  /** The running tab: total so far and who owes whom. */
  | 'tab';

const SETTLE: readonly RegExp[] = [
  // settle now / settle up / settle up now / let's settle up / can we square up today
  /^(?:(?:can|could|shall) (?:we|you) |let'?s |lets |time to |ok |okay )?(?:settle|square)(?: (?:us |everyone |everybody )?up)?(?: (?:now|today|tonight|the tab|everything))?$/,
  // who owes who / who owes whom / who owes what / who owes who what
  /^who owes (?:who|whom|what|who what|whom what|what to whom|what to who)(?: (?:now|so far|right now))?$/,
];

const MINE: readonly RegExp[] = [
  // how much do i owe / what do i owe (anyone) (so far)
  /^(?:how much|what) do i owe(?: (?:anyone|anybody|people|everyone|everybody|in total|total))?(?: (?:so far|right now|now|atm))?$/,
  /^do i owe (?:anyone|anybody|anything|money)(?: (?:so far|right now|now))?$/,
  // how much am i owed / who owes me
  /^(?:how much|what) am i owed(?: (?:so far|right now|now))?$/,
  /^(?:does )?(?:anyone|anybody) owe me(?: (?:anything|money))?$/,
  /^who owes me(?: (?:money|anything))?(?: (?:so far|right now|now))?$/,
  // what's my balance / where do i stand / am i square. Never "my share" or
  // "my total": with tickets on the table that is the ticket share, not the
  // ledger, so it stays the model's (it reads the proposal).
  /^what(?:'s| is) my (?:balance|position|tab)(?: (?:so far|right now|now|at))?$/,
  /^where do i stand(?: (?:money wise|moneywise|on money|on the tab))?$/,
  /^am i (?:square|even|all square|settled|settled up)$/,
  // SC-61 r3 (rule 3): "am i good with everyone", "do i owe chase anything", "is chase
  // square with me now", "does chase owe me anything", "did chase pay me back". The
  // asker's own position from the ledger, never the model's balance statement. "am i
  // good / ok / fine" may be about anything ("am i good with that", "am i ok with
  // heights"), so it needs the whole group after "with"; a name only with a money word.
  /^am i (?:good|ok|okay|fine|all good|all set|clear) (?:with|w) (?:everyone|everybody|the group|you guys|y'all)(?: (?:now|then|still|money wise|moneywise|on money|on the tab))?$/,
  /^am i (?:square|even|all square|settled|settled up) (?:with|w) (?:everyone|everybody|people|the group|you guys|y'all|all of you|[a-z][\w'-]*)(?: (?:now|then|still|money wise|moneywise|on money|on the tab))?$/,
  /^am i (?:square|even|all square|settled|settled up|clear|all good|good|ok|okay|all set) (?:money wise|moneywise|on money|on the tab)$/,
  /^am i (?:square|even|all square|settled|settled up) now$/,
  /^do i (?:still )?owe (?!for\b|on\b|in\b|at\b)[a-z][\w'-]*(?: (?:anything|any money|money))?(?: (?:still|now|so far|right now|atm))?$/,
  /^(?:is|are) (?!it\b|that\b|this\b|the\b|we\b|everyone\b|everybody\b)[a-z][\w'-]* (?:all )?(?:square|even|settled(?: up)?|paid up) with me(?: (?:now|yet|still))?$/,
  /^are (?!we\b)[a-z][\w'-]* and i (?:all )?(?:square|even|settled(?: up)?)(?: (?:now|yet|still))?$/,
  /^(?:does|do) (?!i\b|you\b|we\b)[a-z][\w'-]* (?:still )?owe me(?: (?:anything|money|any money))?(?: (?:now|still|so far|atm))?$/,
  /^(?:did|has|have) (?!i\b|you\b|we\b)[a-z][\w'-]* (?:already |actually |finally )?(?:pa(?:y|id) me(?: back)?|settled? up with me|squared? up with me)(?: (?:yet|already|now))?$/,
];

/**
 * SC-61 r3 (rule 2): "did chase settle up", "has everyone paid up", "did you mark chase as
 * paid", "is the tab clear", "did you clear the tab", "are we all square". Where things
 * stand, read from the ledger (the running tab), never the model's word that it changed.
 */
const TAB_STATUS: readonly RegExp[] = [
  /^(?:did|has|have) (?!i\b|you\b)[a-z][\w'-]* (?:already |actually |finally )?(?:settled?|squared?|pa(?:y|id)) up(?: (?:yet|already|now))?$/,
  /^(?:did|have) (?:you|u|trav) (?:already |actually )?mark(?:ed)? (?:[a-z][\w'-]* ){1,3}?(?:as )?(?:paid|paid up|settled|settled up|square|even|done|clear)(?: (?:yet|already|now))?$/,
  /^(?:is|are|has|have) (?!it\b|that\b|this\b|the\b)[a-z][\w'-]* (?:been )?marked (?:as )?(?:paid|paid up|settled|square|even|clear)(?: (?:yet|already|now))?$/,
  /^(?:is|has) (?:the |our )?(?:tab|ledger|balance|balances) (?:been )?(?:clear|cleared|empty|emptied|zero|zeroed|at zero|reset|wiped|settled|squared|paid off)(?: (?:out|up))?(?: (?:yet|already|now))?$/,
  /^(?:did|have) (?:you|u|trav) (?:already |actually )?(?:clear|cleared|reset|wipe|wiped|zero|zeroed|empty|emptied|settle|settled) (?:out )?(?:the |our )?(?:tab|ledger|balances?)(?: (?:out|yet|already|now))?$/,
  /^(?:are|is) (?:we|everyone|everybody|we all) (?:all )?(?:square|even|settled|settled up|squared up|paid up|clear)(?: (?:now|yet|then))?$/,
];

const TAB: readonly RegExp[] = [
  // who's paid for what (so far)
  /^who(?:'s| has| is)? paid (?:for )?what(?: (?:so far|right now|now))?$/,
  // how much have we spent (so far) / how much did we spend
  /^how much (?:have we|has everyone|has the group|did we) (?:spent|spend)(?: (?:so far|in total|total|on this trip|on the trip))?(?: (?:so far))?$/,
  /^how much(?: have| has)? (?:we|everyone|the group) spent(?: (?:so far|in total))?$/,
  // what's the tab / the running tab / balances
  /^what(?:'s| is) the (?:running )?(?:tab|balance|balances)(?: (?:so far|right now|now|at|looking like))?$/,
  /^(?:show (?:me |us )?)?(?:the )?(?:running tab|balances|tab so far)$/,
  // T-236 (QA S3): the ways people actually ask for the running total. "the
  // total" and "the damage" next to a proposal or a receipt card are that
  // booking's price: the loop's `aboutBooking` check keeps those for the model.
  // how much so far / how much in total
  /^how much (?:so far|in total|total|altogether)(?: (?:so far))?$/,
  // total so far / what's the total (so far) / the total
  /^(?:what(?:'s| is|s) )?(?:the |our )?total(?: (?:so far|spent|spend|right now|now))?$/,
  // what's the damage (so far)
  /^what(?:'s| is|s) the damage(?: (?:so far|now|right now))?$/,
  // spend so far / spending so far / our spend so far
  /^(?:the |our |total )?(?:spend|spending|spent) so far$/,
  // where are we at (money wise)
  /^where are we at(?: (?:money wise|moneywise|on money|on the tab|with (?:the )?(?:money|budget|tab|spending)))?$/,
  // how are we doing on budget / how're we doing with the money
  /^how(?:'re| are) we doing (?:on|with) (?:the |our )?(?:budget|money|spending)$/,
  // how much is left / how much budget is left / how much is left in the budget
  /^how much(?: money| budget)?(?: is|'s)? left(?: (?:in|of|on) (?:the |our )?budget)?$/,
  /^how much (?:of )?(?:the |our )?budget(?: is|'s)? left$/,
];

/**
 * The ask's kind, or undefined when the message is anything else. Pure: the
 * text is lowercased, "@trav"/"trav," and trailing punctuation are dropped.
 */
export function parseBalanceAsk(text: string): BalanceAskKind | undefined {
  const t = normalize(text);
  if (t.length === 0 || t.length > 80) return undefined;
  if (SETTLE.some((re) => re.test(t))) return 'settle';
  if (MINE.some((re) => re.test(t))) return 'mine';
  if (TAB.some((re) => re.test(t))) return 'tab';
  if (TAB_STATUS.some((re) => re.test(t))) return 'tab';
  return undefined;
}

/**
 * SC-61 r3 (rule 1): a payment statement asked as a question ("chase paid me back?", "we're
 * even?", "chase squared up?"). Without the "?" it is a change ask (the strict tier: the
 * model's text never goes out); with it, the answer is where things stand, from the ledger.
 * The whole message must be the shape: "we're all square on the plan?" is not one.
 */
const PAYMENT_QUESTION: readonly { readonly re: RegExp; readonly kind: BalanceAskKind }[] = [
  {
    re: /^(?!i\b|you\b|we\b)[a-z][\w'-]* (?:just |finally |already )?(?:paid|sent|payed) (?:me|us) back(?: (?:yet|already|now))?(?: for (?:the |our |my |that )?[a-z][\w' -]{0,30})?$/,
    kind: 'mine',
  },
  {
    re: /^(?!i\b|you\b|we\b)[a-z][\w'-]* (?:just |finally |already )?(?:settled|squared) up with me(?: (?:yet|already|now))?$/,
    kind: 'mine',
  },
  {
    re: /^(?!i\b|you\b|we\b)[a-z][\w'-]* (?:just |finally |already )?(?:venmo|paypal|revolut|zelle|bizum|cashapp)(?:'?d|ed|'ed) me(?: (?:yet|already|back))?(?: for (?:the |our |my |that )?[a-z][\w' -]{0,30})?$/,
    kind: 'mine',
  },
  {
    re: /^(?:i'?m|i am) (?:all )?(?:square|even|settled(?: up)?|clear)(?: with (?:everyone|everybody|[a-z][\w'-]*))?(?: now)?$/,
    kind: 'mine',
  },
  {
    re: /^(?!i\b|you\b|we\b)[a-z][\w'-]* (?:just |finally |already )?(?:settled|squared|paid) up(?: (?:yet|already|now))?$/,
    kind: 'tab',
  },
  {
    re: /^(?:we'?re|we are|everyone'?s|everyone is|everybody'?s|everybody is) (?:all )?(?:square|even|settled(?: up)?|squared up|paid up|clear)(?: now)?$/,
    kind: 'tab',
  },
];

/** SC-61 r3: `PAYMENT_QUESTION`'s kind when the raw message ends in "?", else undefined. */
export function parseBalanceQuestion(text: string): BalanceAskKind | undefined {
  if (!/\?[\s\p{Extended_Pictographic}️]*$/u.test(text)) return undefined;
  const t = normalize(text);
  if (t.length === 0 || t.length > 80) return undefined;
  return PAYMENT_QUESTION.find((q) => q.re.test(t))?.kind;
}

/**
 * T-362 (QA Q40): balance asks that may be a booking's price next to an open
 * proposal or a receipt card: every personal ask ("what do i owe", "what's my
 * balance": the ticket share, r2 #1) and the bare totals ("what's the total",
 * "what's the damage", "how much in total", T-236). Only the model reads those
 * from the proposal. Every other balance ask ("who owes what", "settle up",
 * "what's the tab", "how much have we spent", "who's paid for what") can only
 * mean the ledger, so it is answered whatever card is open.
 */
const MAYBE_BOOKING_PRICE: readonly RegExp[] = [
  /^how much (?:so far|in total|total|altogether)(?: (?:so far))?$/,
  /^(?:what(?:'s| is|s) )?(?:the |our )?total(?: (?:so far|spent|spend|right now|now))?$/,
  /^what(?:'s| is|s) the damage(?: (?:so far|now|right now))?$/,
];

/**
 * T-362: a balance ask that can only be about the group ledger, never a
 * booking's price. False for anything that is not a balance ask.
 */
export function ledgerOnlyBalanceAsk(text: string): boolean {
  const kind = parseBalanceAsk(text);
  if (kind === undefined || kind === 'mine') return false;
  const t = normalize(text);
  return !MAYBE_BOOKING_PRICE.some((re) => re.test(t));
}

/**
 * T-385 r2: "what's my share" / "how much is my cut". Only asked next to an
 * open proposal card (it is never a ledger ask on its own): the loop answers
 * it like "what do i owe" there, plus the card's share line.
 */
const SHARE_ASK: readonly RegExp[] = [
  /^what(?:'s| is) my (?:share|cut|part|bit)(?: (?:of it|of that|so far|now|then))?$/,
  /^how much is my (?:share|cut|part|bit)(?: (?:of it|of that))?$/,
  /^my (?:share|cut)$/,
];

/** T-385 r2: a share ask ("what's my share"), whatever the casing or address. */
export function isShareAsk(text: string): boolean {
  const t = normalize(text);
  return t.length > 0 && t.length <= 80 && SHARE_ASK.some((re) => re.test(t));
}

/** T-736: "how much is my share of the taxi", "what's my cut of dinner". */
const SHARE_OF_ASK =
  /^(?:what(?:'s| is)|how much is|how much's) my (?<noun>share|cut|part|bit)(?: (?:of|for|on) (?:(?:the|our|that|this|my) )?(?<x>[a-z0-9][\w' ,&-]{0,40}))?$/;
/** Round 2: what a share is "of" that can only mean the tab. */
const SHARE_OF_TAB = /^(?:tab|bill|costs?|expenses?|total|trip|split|money|damage)$/;
/** T-779: the whole of it, for a share or a cut only ("my part for tonight" is a role). */
const SHARE_OF_ALL = /^(?:everything|it all|all|tonight|today|the night|the day|night|day)$/;

/**
 * T-736: a share ask, with or without what it is a share of ("what's my share", "how much is my
 * share of the taxi"). Round 2: with an "of / for / on X" part, X must be the tab (`SHARE_OF_TAB`)
 * or name an expense on the tab (`logged`: the trip's expenses; "what's my share of the chores" is
 * not one). Round 3: a trailing "lol", "pls", "rn" or "again" is dropped first (T-777); X may
 * list several things ("the taxi and dinner"): one on the tab is enough (T-779); "everything",
 * "tonight" and the like count for a share or a cut, never for a part or a bit ("what's my part
 * for tonight" is a role); a name must be a logged expense's subject, with a trailing "bill" /
 * "tab" / "cost" / "total" dropped ("the dinner bill"), never one word of it ("the dinner
 * dishes", "dinner prep"). Read only for a minor or an age-refused asker.
 */
export function isOwnShareAsk(text: string, logged: readonly Expense[] = []): boolean {
  if (isShareAsk(text)) return true;
  const t = normalize(text);
  if (t.length === 0 || t.length > 80) return false;
  const m = SHARE_OF_ASK.exec(t);
  if (m === null) return false;
  const raw = m.groups?.['x'];
  if (raw === undefined) return true;
  let x = raw.trim();
  for (let i = 0; i < 3; i += 1)
    x = x.replace(/[\s,]+(?:lol|lmao|tho|though|pls|please|rn|again)$/u, '').trim();
  const role = m.groups?.['noun'] === 'part' || m.groups?.['noun'] === 'bit';
  const tab = (p: string): boolean => SHARE_OF_TAB.test(p) || (!role && SHARE_OF_ALL.test(p));
  const live = logged.filter((e) => e.status === undefined || e.status === 'logged');
  const named = (p: string): boolean =>
    expensesBySubject(live, p.replace(/^\d+\s+/u, '').replace(/\s+(?:bill|tab|costs?|total)$/u, ''))
      .length > 0;
  if (tab(x)) return true;
  return x
    .split(/\s*,\s*|\s+and\s+/u)
    .map((p) => p.replace(/^(?:the|our|that|this|my)\s+/u, '').trim())
    .filter((p) => p.length > 0)
    .some((p) => tab(p) || named(p));
}

/**
 * The ledger's running total, the same words the personal answer ends on.
 * T-385 r2: a bare total ask next to an open card gets this as text (the
 * running tab card can't carry the card's line, VOICE §3.7 one message).
 */
export function tabTotalText(b: BalancesResult): string {
  return `${formatMoney(money(b.totalSpentMinor, b.currency))} on the tab so far`;
}

/**
 * T-385 r2: the one line after the ledger answer when a proposal card is open:
 * what the card would add. `total` (a total ask, or a family pot): the card's
 * total; else the asker's share on it, or (not on the card) its total and that
 * it isn't on the tab. Never said to a minor (the loop's minor check).
 */
export function bookingShareLine(
  card: { readonly headline: string; readonly currency: string; readonly totalMinor: number },
  shareMinor: number | undefined,
  total: boolean,
): string {
  const fmt = (minor: number): string => formatMoney(money(minor, card.currency));
  if (total) return `plus ${fmt(card.totalMinor)} for ${card.headline} if it's booked`;
  return shareMinor === undefined
    ? `${card.headline} isn't on the tab yet, ${fmt(card.totalMinor)} total if it's booked`
    : `plus ${fmt(shareMinor)} for ${card.headline} if it's booked`;
}

function normalize(text: string): string {
  let t = text.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();
  // Leading address: "@trav", "trav,", "hey trav", "yo @trav:".
  t = t.replace(/^(?:(?:hey|hi|yo|ok|okay|so) )?@?trav\b[\s,:;.!-]*/, '');
  // Trailing address and politeness: "settle up trav", "who owes who pls".
  for (let i = 0; i < 3; i += 1) {
    t = t
      .replace(/[\s?!.,;:]+$/, '')
      .replace(/\s+(?:@?trav|please|pls|plz)$/, '')
      .trim();
  }
  // Leading politeness: "pls settle up", "can you tell me who owes who".
  t = t.replace(/^(?:please |pls |plz )/, '');
  // SC-61 r3: "quick check, do i owe chase anything" / "just checking: am i square"
  t = t.replace(
    /^(?:quick (?:check|question|q)|just checking|real quick|sanity check)[,:;.!-]* /,
    '',
  );
  t = t.replace(/^(?:can|could) you (?:tell me |show me |check )/, '');
  // T-385: "whats the tab", "wheres", "hows" typed without the apostrophe
  t = t.replace(/^(what|where|how|who)s\b/, "$1's");
  return t.replace(/\s+/g, ' ').trim();
}

/** What a personal answer needs about the asker. */
export interface MyPositionInput {
  readonly balances: BalancesResult;
  readonly me: Member;
  /** Every member of the group (names and guardians). */
  readonly members: readonly Member[];
  /** `safety.isMinor(me, now)`, decided by the caller. */
  readonly meIsMinor: boolean;
  /**
   * T-653: the age rules keep this asker (not a known minor) off the ledger
   * (`ledgerAgeRefusal` is set: an age not confirmed in an age-restricted
   * group). They hear only their own transfers: on a family pot the line a
   * minor hears (no pot total, no budget, no payer), on a split tab their own
   * transfers without the trip total. Decided by the caller.
   */
  readonly ageRefused?: boolean;
  /** A DM "who owes who": point at the group list (adults, split tab only). */
  readonly groupListHint?: boolean;
  /**
   * Where the answer goes. In a DM the guardian question is not asked (the
   * leads answer it in the group); the asker hears why there's no split yet.
   */
  readonly lane?: 'group' | 'dm';
}

/** A balance ask with no trip on: one line, never the generic fallback. */
export const NO_TRIP_BALANCE_TEXT = 'nothing on the tab yet, no trip set up';

function joinNames(names: readonly string[], joiner: 'or' | 'and'): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ${joiner} ${names.at(-1)!}`;
}

/**
 * A family pot, to someone who hears no pot numbers (a minor, VOICE §8; T-653:
 * anyone the age rules keep off the ledger). True for everyone on a pot (D-060).
 */
export const FAMILY_TAB_MINE_TEXT = "you don't owe anything. it's all on the family tab";

/** The last line of a DM "who owes who": the whole list belongs in the group. */
export const GROUP_LIST_HINT_TEXT = 'everyone\'s transfers go in the group: "@trav settle now"';

/**
 * The asker's own position, VOICE §3.4 money (debtor first, "you"), and the
 * trip total for context. Other members appear only as the other side of the
 * asker's own transfers.
 */
export function myPositionText(input: MyPositionInput): string {
  const { balances: b, me, members, meIsMinor } = input;
  const name = (id: MemberId): string => members.find((m) => m.memberId === id)?.displayName ?? id;
  const fmt = (minor: number): string => formatMoney(money(minor, b.currency));

  if (meIsMinor) {
    const guardian = me.guardianMemberId;
    if (b.mode === 'family_tab') return FAMILY_TAB_MINE_TEXT;
    // T-170 r2: an age told to Trav in a setup DM is never said in the group.
    if (me.ageSelfAttested === true && input.lane !== 'dm') return "you don't owe anyone";
    return guardian !== undefined && members.some((m) => m.memberId === guardian)
      ? `you don't owe anyone, under-18s never do. your share's on ${name(guardian)}'s tab`
      : "you don't owe anyone, under-18s never do";
  }
  // T-653: an age-refused asker never hears the pot (its total, budget and payers)
  if (input.ageRefused === true && b.mode === 'family_tab') return FAMILY_TAB_MINE_TEXT;
  // A minor with money and no guardian: the leads' question, never a guess (VOICE §8).
  // In a DM that is a personal line; the question itself stays in the group.
  if (b.needsGuardian !== undefined) {
    if (input.lane !== 'dm') return b.text;
    // T-170 r2: a self-attested minor's age stays private, so no name here either.
    const dm = b.needsGuardian.dm;
    if (dm !== undefined)
      return dm.to === me.memberId
        ? dm.text
        : `can't split yet, ${name(dm.to)} has one question to answer first`;
    if (
      b.needsGuardian.minors.some((id) => members.find((m) => m.memberId === id)?.ageSelfAttested)
    )
      return "can't split yet, one share still needs sorting";
    const minors = joinNames(b.needsGuardian.minors.map(name), 'and');
    const leads = joinNames(b.needsGuardian.askMemberIds.map(name), 'or');
    return leads.length === 0
      ? `can't split yet, someone has to say who's covering ${minors}`
      : `can't split yet, ${leads} has to say who's covering ${minors}`;
  }
  if (b.mode === 'family_tab') return b.text;

  const total = tabTotalText(b);
  const owe = b.transfers.filter((t) => t.from === me.memberId);
  const owed = b.transfers.filter((t) => t.to === me.memberId);
  const lines: string[] = [];
  if (owe.length === 1) {
    lines.push(`you owe ${name(owe[0]!.to)} ${fmt(owe[0]!.amountMinor)}`);
  } else if (owe.length > 1) {
    const sum = owe.reduce((s, t) => s + t.amountMinor, 0);
    lines.push(
      `you owe ${fmt(sum)}: ${owe.map((t) => `${name(t.to)} ${fmt(t.amountMinor)}`).join(' · ')}`,
    );
  }
  if (owed.length === 1) {
    lines.push(`${name(owed[0]!.from)} owes you ${fmt(owed[0]!.amountMinor)}`);
  } else if (owed.length > 1) {
    const sum = owed.reduce((s, t) => s + t.amountMinor, 0);
    lines.push(
      `you're owed ${fmt(sum)}: ${owed.map((t) => `${name(t.from)} ${fmt(t.amountMinor)}`).join(' · ')}`,
    );
  }
  if (lines.length === 0) lines.push("you're square, nothing to pay");
  // T-653: the trip total is everyone's spend, so never to an age-refused asker
  if (input.ageRefused !== true) lines.push(total);
  const mine = b.folded.filter((f) => f.guardian === me.memberId).map((f) => f.name);
  if (mine.length > 0) {
    lines.push(
      `${mine.length === 1 ? `${mine[0]!}'s share is` : `${mine.join(' and ')}'s shares are`} in yours`,
    );
  }
  if (input.groupListHint === true && b.transfers.length > 0) lines.push(GROUP_LIST_HINT_TEXT);
  return lines.join('\n');
}
