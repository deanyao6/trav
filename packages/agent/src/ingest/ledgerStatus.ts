/**
 * SC-61 r3 (rule 2): "did you take the taxi off?", "is the taxi off the tab?", "has the taxi
 * been removed?", "did you fix the taxi?". Where an expense stands is read from the ledger and
 * answered by code before the model: the model never says whether Trav changed the tab.
 *
 * Payments and the whole tab ("did chase settle up?", "is the tab clear?") are balance asks
 * (`balances/ask.ts`); this file is about one expense by its name.
 *
 * Pure. The loop routes a minor, or anyone the age rules keep off the ledger, to the balance
 * answer they already get (`balanceTurn`), never to these lines.
 */
import type { Expense, Member } from '@trav/core';
import { formatMoney } from '@trav/core';
import { echoLabel, sanitizeInline } from '../context/groupContext.js';
import { commandText } from '../settings/parse.js';
import { expensesBySubject } from './correction.js';
import { asksLoggedAmount, asksPayerAmount, isPluralLabel } from './ledgerClaim.js';

export interface ExpenseStatusAsk {
  /** `off`: is it still on the tab; `fix`: what it is on the tab now. */
  readonly mode: 'off' | 'fix';
  /** The thing named, article dropped; undefined for "it" / "that". */
  readonly subject: string | undefined;
}

/** "the tab", "off the ledger", "from our list". */
const TAB = String.raw`(?:(?:off |out )?(?:of |from |on |in )?(?:the |our |my )?(?:tab|ledger|bill|list|expenses))`;
const WHEN = String.raw`(?: (?:yet|already|then|now|earlier|still|today|properly))?`;
const AMOUNT = String.raw`(?: to [€$£]?\s?\d[\d.,]*\s?(?:€|eur|euros?|usd|dollars|bucks)?)?`;
const YOU = String.raw`(?:you|u|trav|anyone|someone|somebody|we)`;
const ADV = String.raw`(?:(?:already|actually|ever|really|definitely) )?`;

const SHAPES: readonly {
  readonly re: RegExp;
  readonly mode: 'off' | 'fix';
  readonly off?: true;
}[] = [
  // did you take the taxi off (the tab) / did you remove the taxi (from the tab)
  {
    re: new RegExp(
      String.raw`^(?:did|have|has) ${YOU} ${ADV}(?<verb>take|took|taken|knock|knocked) (?<s>.+?) (?:off|out)(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'off',
    off: true,
  },
  {
    re: new RegExp(
      String.raw`^(?:did|have|has) ${YOU} ${ADV}(?:remove|removed|delete|deleted|scrap|scrapped|drop|dropped|clear|cleared|wipe|wiped|nix|nixed|ditch|ditched|get rid of|got rid of|gotten rid of) (?<s>.+?)(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'off',
  },
  // is the taxi off (the tab) / is the taxi gone / was the taxi removed
  {
    re: new RegExp(
      String.raw`^(?:is|are|was|were) (?<s>.+?) (?:still )?(?:off|gone|deleted|removed|taken off|scrapped|cleared|dropped|out)(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'off',
  },
  // has the taxi been removed / have the cocktails been taken off
  {
    re: new RegExp(
      String.raw`^(?:has|have) (?<s>.+?) (?:been |gone |come )?(?:taken off|removed|deleted|scrapped|cleared|dropped|wiped|off)(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'off',
  },
  // is the taxi (still) on the tab
  {
    re: new RegExp(
      String.raw`^(?:is|are) (?<s>.+?) (?:still )?(?<tab>(?:on|in) (?:the |our |my )?(?:tab|ledger|bill|list))${WHEN}$`,
    ),
    mode: 'off',
  },
  // T-586: is the taxi still on there (a logged name only: "is the boat still on there?" is not)
  {
    re: new RegExp(String.raw`^(?:is|are) (?<s>.+?) still (?:on|in) there${WHEN}$`),
    mode: 'off',
  },
  // did you fix the taxi (to €25) / has the taxi been updated
  {
    re: new RegExp(
      String.raw`^(?:did|have|has) ${YOU} ${ADV}(?:fix|fixed|change|changed|update|updated|correct|corrected|edit|edited|adjust|adjusted)(?: out)? (?<s>.+?)${AMOUNT}(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'fix',
  },
  {
    re: new RegExp(
      String.raw`^(?:has|have|was|were|is|are) (?<s>.+?) (?:been )?(?:fixed|changed|updated|corrected|edited|adjusted)${AMOUNT}(?<tab> ${TAB})?${WHEN}$`,
    ),
    mode: 'fix',
  },
];

const ARTICLE = /^(?:the|our|my|that|this|those|these|your)\s+/u;
const PRONOUN = /^(?:it|that|this|them|they|those|these|one|that one|this one|the one)$/u;
/** Review r3 (C): "that one off yet?" quoting a line (only with `replyBound`). */
const BOUND_SHAPE = new RegExp(
  String.raw`^(?<s>it|that|that one|this one|they|those) (?:off|gone|removed|deleted)(?<tab> ${TAB})?(?: yet| already| now)?$`,
);
/** Never an expense's name here: people, the trip, the plan, a card or a booking. */
const NOT_AN_EXPENSE =
  /^(?:me|myself|us|you|him|her|everyone|everybody|anyone|anything|everything|all|it all|the trip|trip|plan|the plan|card|booking|proposal|the card|budget|cap)$/u;

/**
 * The ask's shape, when it asks where one expense stands. `all` is the trip's expenses
 * (logged and undone); `memberNames` the group's display names, lowercase (a person is
 * never an expense). A shape that names neither the tab nor an expense on record ("is the
 * beach day off?", "did you delete the photo?") is not one, and stays the model's.
 */
export function parseExpenseStatusAsk(
  ask: string,
  all: readonly Expense[],
  memberNames: readonly string[] = [],
  /**
   * Review r3 (C): the ask quotes a line (the post-model hook only; step 5c never routes a
   * quote-reply): "it" / "they" then mean what is quoted, so a pronoun shape counts.
   */
  replyBound = false,
): ExpenseStatusAsk | undefined {
  const t = commandText(ask, { dropEmoji: true })
    .replace(/[‘’]/gu, "'")
    .replace(/^(?:(?:hey|so|ok|okay|wait|quick question|quick check|just checking)[,:]?\s+)+/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (t.length === 0 || t.length > 100) return undefined;
  if (replyBound && BOUND_SHAPE.test(t)) return { mode: 'off', subject: undefined };
  for (const shape of SHAPES) {
    const m = shape.re.exec(t);
    if (m?.groups === undefined) continue;
    const raw = (m.groups.s ?? '').trim();
    const tab = m.groups.tab !== undefined;
    if (raw.length === 0 || raw.split(' ').length > 6) return undefined;
    const bare = raw.replace(ARTICLE, '').trim();
    if (PRONOUN.test(raw) || PRONOUN.test(bare)) {
      // "did you take it off" is about the tab; "did you delete it" may be anything
      return tab || shape.off === true || replyBound
        ? { mode: shape.mode, subject: undefined }
        : undefined;
    }
    if (NOT_AN_EXPENSE.test(bare) || NOT_AN_EXPENSE.test(raw)) return undefined;
    if (memberNames.some((n) => n.length > 0 && (bare === n || bare.split(' ')[0] === n)))
      return undefined;
    if (!/^[a-z0-9][a-z0-9 '&-]*$/u.test(bare)) return undefined;
    const named = expensesBySubject(all, bare).length > 0;
    if (!tab && !named) return undefined;
    return { mode: shape.mode, subject: bare };
  }
  return undefined;
}

const ON_TAB = String.raw`(?: (?:to|on|onto|in|into) (?:the |our |my )?(?:tab|ledger|bill|list))?`;
/** T-735: "did the 2 cocktails get logged?", "did you log the taxi?", "is the taxi logged?". */
const LOGGED_SHAPES: readonly RegExp[] = [
  new RegExp(
    String.raw`^(?:did|has|have) (?<s>.+?) (?:get|got|gotten|been|actually get) (?:logged|added|recorded|put down|put on)${ON_TAB}${WHEN}$`,
  ),
  new RegExp(
    String.raw`^(?:did|have|has) ${YOU} ${ADV}(?:log|logged|add|added|record|recorded|put|put down|note|noted) (?<s>.+?)(?: down)?${ON_TAB}${WHEN}$`,
  ),
  new RegExp(
    String.raw`^(?:is|are|was|were) (?<s>.+?) (?:already |actually )?(?:logged|added|recorded|noted)${ON_TAB}${WHEN}$`,
  ),
];

/**
 * T-735: a question whether one logged expense, named, got logged ("@trav did the 2 cocktails get
 * logged?", "did you add the taxi to the tab?", "is the ice cream logged?"). Only a name on the tab
 * now counts (`logged`: the trip's logged expenses); a pronoun, a person or a name not on the tab
 * is not one. The loop reads it for a minor or an age-refused asker only (their own balance
 * line): an adult's stays the model's, as before. Pure.
 */
export function asksLoggedStatus(
  ask: string,
  logged: readonly Expense[],
  memberNames: readonly string[] = [],
): boolean {
  const t = commandText(ask, { dropEmoji: true })
    .toLowerCase()
    .replace(/[‘’]/gu, "'")
    .replace(/^(?:(?:hey|so|ok|okay|wait|quick question|quick check|just checking)[,:]?\s+)+/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (t.length === 0 || t.length > 100) return false;
  const onTab = logged.filter((e) => e.status === 'logged');
  for (const re of LOGGED_SHAPES) {
    const raw = re.exec(t)?.groups?.s?.trim();
    if (raw === undefined || raw.length === 0 || raw.split(' ').length > 6) continue;
    const bare = raw.replace(ARTICLE, '').trim();
    if (PRONOUN.test(raw) || PRONOUN.test(bare)) continue;
    if (NOT_AN_EXPENSE.test(bare) || NOT_AN_EXPENSE.test(raw)) continue;
    if (memberNames.some((n) => n.length > 0 && (bare === n || bare.split(' ')[0] === n))) continue;
    if (!/^[a-z0-9][a-z0-9 '&-]*$/u.test(bare)) continue;
    // "the 2 cocktails" names "cocktails" logged from "2 cocktails €24"
    const uncounted = bare.replace(/^\d+\s+/u, '');
    if (expensesBySubject(onTab, bare).length > 0) return true;
    if (
      uncounted !== bare &&
      uncounted.length > 0 &&
      expensesBySubject(onTab, uncounted).length > 0
    )
      return true;
  }
  return false;
}

/** T-719: the display names of the logged expenses' payers (`asksPayerAmount`). */
export function loggedPayerNames(logged: readonly Expense[], members: readonly Member[]): string[] {
  return logged.flatMap((e) =>
    e.paidBy.flatMap((p) => {
      const who = members.find((m) => m.memberId === p.memberId);
      return who === undefined ? [] : [who.displayName];
    }),
  );
}

/**
 * T-735: a ledger question about a logged expense, as read for a minor or an age-refused asker
 * before anything else answers it: `status` (where it stands, `parseExpenseStatusAsk`, or whether
 * it got logged, `asksLoggedStatus`): their own balance line; `amount` (a figure put on it,
 * `asksLoggedAmount`, or on what its payer paid, `asksPayerAmount`): the age line. `all`: the
 * trip's expenses, logged and undone. Pure; the caller decides who is kept off.
 */
export function keptOffLedgerQuestion(
  ask: string,
  all: readonly Expense[],
  members: readonly Member[],
): 'status' | 'amount' | undefined {
  const logged = all.filter((e) => e.status === 'logged');
  const names = members.map((m) => m.displayName.toLowerCase());
  if (parseExpenseStatusAsk(ask, all, names) !== undefined) return 'status';
  if (asksLoggedStatus(ask, logged, names)) return 'status';
  if (
    asksLoggedAmount(ask, logged) ||
    asksPayerAmount(
      ask,
      loggedPayerNames(logged, members),
      logged,
      members.map((m) => m.displayName),
    )
  )
    return 'amount';
  return undefined;
}

/**
 * T-491: the ask's clauses, for an ask that is a status ask in one of several ("did you take
 * the taxi off? also any good clubs tonight?", "any good clubs tonight? did you take it off?").
 * Cut at a sentence end (? ! ; a newline, or a full stop before a space) and before a comma'd
 * "also / and / plus / btw / oh and". Each clause is read alone by `parseExpenseStatusAsk`
 * (its own `commandText` drops the "@trav" and a leading "also" / "and").
 */
export function askClauses(ask: string): string[] {
  return ask
    .split(/(?<=[?!])|\.(?=\s)|[;\n]|,\s*(?=(?:also|and|plus|btw|oh\s+and)\b)/u)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

const CLAUSE_TAB = /\b(?:tab|ledger|bill|list|expenses)\b/u;
// round 2: the delete verbs too ("did you delete the taxi? also…"); never a logged name alone
const CLAUSE_TAKE =
  /\b(?:take|took|taken|knock|knocked|remov\w*|delet\w*|scrap\w*|wipe[sd]?|nix\w*|ditch\w*|drop\w*|clear\w*|rid)\b/u;

/**
 * T-491: the ask as a whole, else the first of its clauses (`askClauses`) that is a status
 * ask. Same arguments as `parseExpenseStatusAsk`; `clause` says the hit was one clause of
 * several (the post-model claim hook replaces the whole reply then). Round 1: such a clause
 * counts only with a tab word or a take / knock-off verb in it, or as "it" in a quote-reply.
 */
export function parseExpenseStatusClause(
  ask: string,
  all: readonly Expense[],
  memberNames: readonly string[] = [],
  replyBound = false,
): (ExpenseStatusAsk & { readonly clause: boolean }) | undefined {
  const whole = parseExpenseStatusAsk(ask, all, memberNames, replyBound);
  if (whole !== undefined) return { ...whole, clause: false };
  const parts = askClauses(ask);
  if (parts.length < 2) return undefined;
  for (const part of parts) {
    const hit = parseExpenseStatusAsk(part, all, memberNames, replyBound);
    if (hit === undefined) continue;
    // round 1: one clause of several is a status ask only with the tab or a take-off verb in it
    // ("is breakfast off today?", "did you change dinner?" are about the plan); "it" in a
    // quote-reply ("is it gone?") still means the quoted line
    const t = part.toLowerCase();
    if (CLAUSE_TAB.test(t) || CLAUSE_TAKE.test(t) || (replyBound && hit.subject === undefined))
      return { ...hit, clause: true };
  }
  return undefined;
}

/** "say its name…": a status ask about "it" with nothing to tell which. Names nothing. */
export const TAB_STATUS_WHICH_TEXT =
  'say its name, like "@trav is the taxi still on the tab", or "@trav what\'s the tab" to see all of it';
/** The neutral form of a line that names an expense (a screen holds the name). */
export const TAB_STATUS_NEUTRAL_TEXT = '"@trav what\'s the tab" shows all of it as it is now';

/** "still on the tab: taxi €20 on Chase" (`off`) / "on the tab now: …" (`fix`). */
export function stillOnTabText(
  mode: 'off' | 'fix',
  items: readonly { readonly what: string; readonly amount: string; readonly payer: string }[],
): string {
  const shown = items.slice(0, 3).map((i) => `${i.what} ${i.amount} on ${i.payer}`);
  const more = items.length > 3 ? ` · and ${items.length - 3} more` : '';
  return `${mode === 'off' ? 'still on the tab' : 'on the tab now'}: ${shown.join(' · ')}${more}`;
}

/** Nothing of that name is logged now, and one was: "no taxi on the tab now". */
export function notOnTabText(what: string): string {
  return `no ${what} on the tab now`;
}

/** Nothing of that name was ever logged this trip. */
export function notFoundOnTabText(what: string): string {
  return `i can't find the ${what} on the tab. "@trav what's the tab" shows all of it`;
}

export interface ExpenseStatusLine {
  readonly text: string;
  /** The expense words the line echoes (a ledger record, T-290). */
  readonly echoes?: readonly string[];
  /** The line without them, if a screen holds the name. */
  readonly neutral?: string;
}

/**
 * Review r3 (B): the status line for the expenses a quoted logged line carries ("it" on the
 * taxi's line): still on the tab, or no longer on it.
 */
export function quotedExpenseStatusLine(
  mode: 'off' | 'fix',
  quoted: readonly Expense[],
  members: readonly Member[],
): ExpenseStatusLine {
  const live = quoted.filter((e) => e.status === 'logged');
  if (live.length === 0) {
    const what = echoLabel(quoted[0]?.description ?? 'that one');
    return { text: notOnTabText(what), echoes: [what], neutral: TAB_STATUS_NEUTRAL_TEXT };
  }
  return {
    text: stillOnTabText(
      mode,
      live.map((e) => ({
        what: echoLabel(e.description),
        amount: formatMoney(e.amount),
        payer: sanitizeInline(
          members.find((m) => m.memberId === e.paidBy[0]?.memberId)?.displayName ?? 'someone',
          40,
        ),
      })),
    ),
    echoes: [...new Set(live.flatMap((e) => [echoLabel(e.description), e.description]))],
    neutral: TAB_STATUS_NEUTRAL_TEXT,
  };
}

/** T-510: how long after a ledger change "did you take it off?" means that change. */
export const RECENT_CHANGE_STATUS_MS = 5 * 60 * 1000;

/** T-510: "yes, the taxi €30 is off the tab". */
export function offTabText(what: string, amount: string): string {
  // round 1 (V8): "the cocktails €24 are off the tab"
  return `yes, the ${what} ${amount} ${isPluralLabel(what) ? 'are' : 'is'} off the tab`;
}

/**
 * T-510: "it" in a status ask right after a change (`RECENT_CHANGE_STATUS_MS`) is the expense
 * that change was about, read from the ledger now: off the tab ("yes, the taxi €30 is off the
 * tab"; a fix ask: "no taxi on the tab now"), or where it stands on it.
 */
export function recentChangeStatusLine(
  mode: 'off' | 'fix',
  changed: Expense,
  members: readonly Member[],
): ExpenseStatusLine {
  if (changed.status !== 'logged' && mode === 'off') {
    const what = echoLabel(changed.description);
    return {
      text: offTabText(what, formatMoney(changed.amount)),
      echoes: [...new Set([what, changed.description])],
      neutral: TAB_STATUS_NEUTRAL_TEXT,
    };
  }
  return quotedExpenseStatusLine(mode, [changed], members);
}

/** The code answer to an `ExpenseStatusAsk`, from the trip's expenses. */
export function expenseStatusLine(
  ask: ExpenseStatusAsk,
  all: readonly Expense[],
  members: readonly Member[],
): ExpenseStatusLine {
  if (ask.subject === undefined) return { text: TAB_STATUS_WHICH_TEXT };
  const logged = all.filter((e) => e.status === 'logged');
  const hits = expensesBySubject(logged, ask.subject);
  if (hits.length > 0) {
    const items = hits.map((e) => ({
      what: echoLabel(e.description),
      amount: formatMoney(e.amount),
      payer: sanitizeInline(
        members.find((m) => m.memberId === e.paidBy[0]?.memberId)?.displayName ?? 'someone',
        40,
      ),
    }));
    return {
      text: stillOnTabText(ask.mode, items),
      echoes: [...new Set(hits.flatMap((e) => [echoLabel(e.description), e.description]))],
      neutral: TAB_STATUS_NEUTRAL_TEXT,
    };
  }
  const undone = expensesBySubject(
    all.filter((e) => e.status !== 'logged'),
    ask.subject,
  );
  const what = echoLabel(undone[0]?.description ?? ask.subject);
  return {
    text: undone.length > 0 ? notOnTabText(what) : notFoundOnTabText(what),
    echoes: [what],
    neutral: TAB_STATUS_NEUTRAL_TEXT,
  };
}

/**
 * T-586: "did that work?", "did it go through?", "is that done?": a check on the change just made,
 * answered from that change (`changeCheckLine`) while it is recent, never "i didn't change the
 * tab" (the turn changed nothing, the one before did).
 */
const CHECK_ASK =
  /^(?:(?:so|and|ok|okay|hey|wait)[,\s]+)*(?:(?:did|has|have)\s+(?:that|it|this)\s+(?:work(?:ed)?|go(?:ne)?\s+through|stick|stuck|take|happen|land)|(?:is|was)\s+(?:that|it)\s+(?:done|through|in|sorted)|(?:did|have)\s+(?:you|u)\s+(?:do|done)\s+(?:it|that)|(?:it|that)\s+worked)(?:\s+(?:ok|okay|then|now|properly|yet))?$/u;

export function isChangeCheckAsk(ask: string): boolean {
  const t = commandText(ask, { dropEmoji: true }).replace(/\s+/gu, ' ').trim();
  return CHECK_ASK.test(t);
}

/** T-586: the latest ledger change, as the check line reads it. */
export interface RecentChange {
  /** The audit row's type (`ledger.entry_created` / `_deleted` / `_edited`). */
  readonly type: string;
  /** When the change was written (the audit row's ts). */
  readonly at?: string;
  /** An edit that put a deleted expense back (`before.status` was `undone`). */
  readonly putBack: boolean;
  /** An undo of an earlier change (`revertOf`): a fix put back reads "back to". */
  readonly revert?: boolean;
  /** The expense as it is now. */
  readonly expense: Expense;
}

/**
 * T-586: "yes, the taxi $14 is back on the tab" (an undo of a delete), "yes, the taxi $14 is off
 * the tab" (a delete), "yes, the taxi is $40 on the tab now" (a fix or its undo), "yes, the taxi
 * $14 is on the tab" (a new log). If the expense moved on since (deleted after its fix, put back
 * after its delete), where it stands now.
 */
export function changeCheckLine(
  change: RecentChange,
  members: readonly Member[],
): ExpenseStatusLine {
  const e = change.expense;
  const what = echoLabel(e.description);
  const amount = formatMoney(e.amount);
  const be = isPluralLabel(what) ? 'are' : 'is';
  const live = e.status === 'logged';
  const echoes = [...new Set([what, e.description])];
  const line = (text: string): ExpenseStatusLine => ({
    text,
    echoes,
    neutral: TAB_STATUS_NEUTRAL_TEXT,
  });
  if (change.type === 'ledger.entry_deleted' && !live) return line(offTabText(what, amount));
  if (change.type === 'ledger.entry_edited' && change.putBack && live)
    return line(`yes, the ${what} ${amount} ${be} back on the tab`);
  if (change.type === 'ledger.entry_edited' && live)
    return line(
      change.revert === true
        ? `yes, the ${what} ${be} back to ${amount} on the tab`
        : `yes, the ${what} ${be} ${amount} on the tab now`,
    );
  if (change.type === 'ledger.entry_created' && live)
    return line(`yes, the ${what} ${amount} ${be} on the tab`);
  return quotedExpenseStatusLine('off', [e], members);
}
