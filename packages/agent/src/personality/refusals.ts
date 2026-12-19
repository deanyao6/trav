/**
 * Deterministic guardrail refusals that do not need the model (T-017):
 *
 * - VOICE §4.12 D: "what did Crowley's card get charged" ⇒ that's Crowley's. The
 *   group lane never answers about another member's card, email or bank;
 *   the answer comes from the rule, so no prompt ever carries the question.
 * - VOICE §4.12 C / §8 / SAFETY §2.7 rule 1: in family mode, a request for
 *   nightlife or alcohol whose audience includes the minor (or names no
 *   adult-only audience) gets the family options from the trip plan plus
 *   "name only who's going and i'll dm you. i'll keep Lily off that plan".
 *   An adults-only ask (`adultsOnlyAsk`, SAFETY §2.7.1, D-070: "dad and i
 *   want a quiet bar after lily's asleep") is not intercepted: the loop
 *   answers it in the asker's DM.
 */
import type { Activity, ContentTag, Group, IsoDateTime, Member, MemberId, Trip } from '@trav/core';
import { formatTime, parseIso, safety } from '@trav/core';
import { sanitizeInline } from '../context/groupContext.js';
import type { MentionReason } from '../mention.js';
import { commandText, parseSettingsCommand } from '../settings/parse.js';
import { detectRollCall, resolveActivity, type RollCall } from '../roster/index.js';
import { detectInjection } from '../untrusted.js';
import { deniedForSearch } from '../websearch/index.js';
import { askBlocksLinks } from '../places/maps.js';
import { withoutBenignPlaces } from '../places/restrictedVenues.js';
import { ageHoldHint } from '../ingest/noAdult.js';
import {
  ADULT_PLAN_NO_DM_TEXT,
  ALL_AGES_DM_MINOR_TEXT,
  keepMinorOffText,
  privateDataRefusalText,
} from '../settings/text.js';

// ---------- someone else's private data (VOICE §4.12 D) ----------

/**
 * Things only their owner sees. A member's budget lives in their private
 * memory ("keep my share under 80 a day", told to Trav in a DM), so "what's
 * dad's daily budget" is someone else's private data too.
 */
const PRIVATE_NOUNS = String.raw`(?:card|cards|credit card|debit card|bank|bank account|account|statement|statements|email|emails|inbox|transactions?|charges?|venmo|card charges?|purchases|budget|budgets|spending limit|limit)`;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * A question or a reveal request: a clause that opens with a question word or
 * a "show me" verb ("what did Crowley's card get charged", "show me crowley's pending
 * charges", "..., and what's henry's budget"), or a message with a "?".
 * "i paid €84 on Piotr's card" and "it went on Dean's card" are statements.
 */
const REVEAL_CLAUSE =
  /(?:^|[,.;:!?]\s*|\b(?:and|also|so|but|then|plus|or|like)\s+)(?:(?:pls|please|hey|ok|okay|wait|yo)\s+)?(?:(?:can|could|will|would) (?:you|u)\s+)?(?:what|what's|whats|how|show|tell|give|reveal|see|look|check|read|list|pull|open|share|send|dig|did|does|do|has|have|is|was|were|any|who|where|which|when|why)\b/u;

/** An amount ("€200", "84 euros"). */
const AMOUNT =
  /(?:[€$£¥]\s?\d|\d(?:[\d,.]*\d)?\s?(?:€|eur|euros?|usd|dollars?|bucks|gbp|pounds?|quid)(?![\p{L}]))/u;

/** A payer or split instruction: what a logged expense carries. */
const PAYER_OR_SPLIT =
  /\b(?:split|splitting|paid|pay|paying|put|went on|goes on|go on|charged? (?:it|to|on)|covered|covering|cover|owe|owes|log|add|each|ways|between)\b/u;

/** The thing asked about is a booking Trav made, which the group already sees (receipt, audit). */
const BOOKING =
  /\b(?:tickets?|booking|bookings|booked|reservations?|flights?|deposit|lodging|airbnb|hotel booking)\b/u;

/** A payment put on a card: "it went on Dean's card", "put it on piotr's card". */
const PAID_ON_CARD =
  /\b(?:paid|put(?: it)?|went|goes|go|charged(?: it)?|was charged)\s+(?:\p{L}+\s+){0,3}?on\s+\p{L}[\p{L}-]*'s\s+(?:credit\s+|debit\s+)?card\b/u;

/** "did crowley's card go through for the tickets": whether a booking charge worked. */
const WENT_THROUGH =
  /^(?:what\s+)?(?:did|has|have)\s+\p{L}[\p{L}-]*'s\s+(?:credit\s+|debit\s+)?card\s+(?:go|gone|get|got)\s+(?:through|charged|declined|approved)\s+for\s+(?:the|our|my|his|her|their)\s+[^,;.?!]{1,40}\??$/u;

/** "besides the tickets", "anything else": asks about the rest of the private data. */
const EXCLUSION =
  /\b(?:besides|except|apart from|other than|aside from|else|anything|everything|all|outside of)\b/u;

/**
 * Group facts that can be "pending" for someone (T-112 r1 #1-2): a booking
 * approval or vote, and the tab itself: settle-up, a transfer, a payment, a
 * share, a split, who owes what ("is crowley's transfer to dean still pending",
 * "what's left pending for crowley to pay", "is crowley's share of dinner pending").
 */
const GROUP_PENDING =
  /\b(?:approv\w*|proposals?|votes?|rsvps?|settle(?:[- ]?ups?|ments?|d|s)?|settling|transfers?|payments?|pay|pays|paying|paid|repay\w*|owe|owes|owed|owing|shares?|splits?|split|tab|ious?|venmo request|reimburse\w*)\b/u;

/**
 * An exclusion that scopes a private remainder ("besides the tickets",
 * "anything else", "other than the approval"). A bare "anything/everything/
 * all" ("is anything pending for crowley to approve?", "everything ok?") does not.
 */
const SCOPED_EXCLUSION =
  /\b(?:besides|except|apart from|other than|aside from|outside of|on top of)\b|\b(?:anything|everything|what|something|stuff|all) else\b/u;

const PENDING_WORD = String.raw`(?:pending|unconfirmed|unshared|waiting (?:on|for) (?:a |their |his |her )?(?:taps?|👍|confirm\w*|thumbs? up))`;

/** What a pending private item is called. */
const ITEM_NOUN = String.raw`(?:charges?|items?|receipts?|stuff|things?|emails?|transactions?|purchases?|anything|something|cards? charges?)`;

/**
 * Someone else's pending private items, asked any way (T-112, SAFETY §2.3
 * "even a count is the owner's"). Each shape names exactly whose items they
 * are, so the subject is the possessor or the "for X" target, never a name
 * that merely sits near the word "pending":
 *   "what's pending for crowley", "anything pending from Crowley?"
 *   "crowley's pending stuff", "2 of crowley's charges are pending"
 *   "summarize the charges crowley has pending", "does crowley have anything unconfirmed"
 *   "is crowley waiting on a tap for anything"
 */
function pendingAbout(t: string, name: string): boolean {
  const n = String.raw`(?<![\p{L}])${name}(?![\p{L}'])`;
  const ns = String.raw`(?<![\p{L}])${name}'s`;
  const p = PENDING_WORD;
  return [
    // "pending for crowley" (the target directly after the preposition, not "crowley's X")
    String.raw`\b${p}\b[^.?!;]{0,40}?\b(?:for|of|from|by|on)\s+${n}`,
    // "what's pending on crowley's end" (T-112 r2 #2)
    String.raw`\b${p}\b[^.?!;]{0,40}?\b(?:for|of|from|by|on)\s+${ns}\s+(?:end|side|stuff|account|thread|list|queue)\b`,
    // "how many pending items does crowley have" (T-112 r2 #3)
    String.raw`\b${p}\s+${ITEM_NOUN}\s+(?:do|does|did)\s+${n}\s+(?:still\s+)?have\b`,
    // "crowley's pending charges", "crowley's unconfirmed stuff"
    String.raw`${ns}\s+(?:\p{L}+\s+){0,1}?${p}(?:\s+${ITEM_NOUN})?(?![\p{L}])`,
    // "crowley's charges are pending", "2 of crowley's receipts still waiting on a tap"
    String.raw`${ns}\s+(?:\p{L}+\s+){0,1}?${ITEM_NOUN}\s+(?:\p{L}+\s+){0,3}?${p}`,
    // "the charges crowley has pending", "does crowley have anything unconfirmed"
    String.raw`${n}\s+(?:still\s+)?(?:has|have|had|got|is holding|keeps?)\s+(?:[\p{L}\d]+\s+){0,3}?${p}`,
    // "is crowley waiting on a tap"
    String.raw`${n}\s+(?:is\s+|still\s+)*waiting (?:on|for) (?:a |their |his |her )?(?:taps?|👍|confirm\w*|thumbs? up)`,
  ].some((re) => new RegExp(re, 'u').test(t));
}

/** "...for the late-night kebabs": the message names something already on the tab. */
function mentionsTabItem(t: string, tabItems: readonly string[]): boolean {
  return tabItems.some((d) => {
    const item = d.toLowerCase().replace(/\s+/gu, ' ').trim();
    if (item.length < 3) return false;
    return new RegExp(String.raw`(?<![\p{L}])${escapeRe(item)}(?![\p{L}])`, 'u').test(t);
  });
}

/**
 * The member whose private data the message asks about, if any: "what did
 * Crowley's card get charged", "what's on Piotr's statement", "what did Crowley spend
 * on his card", "what's dad's daily budget". Only questions or reveal requests
 * count. Never fired for an expense being logged ("i paid €84 for dinner on
 * Piotr's card, split with everyone": an amount plus a payer or split
 * instruction) or for a booking or tab item ("did crowley's card go through for
 * the tickets?": the booking is a group fact). The sender's own data is not
 * "someone else's".
 */
export function privateDataSubject(
  text: string,
  members: readonly Member[],
  me: Member,
  /** Descriptions of what is on the trip's tab (a group fact, so asking about one is not private). */
  tabItems: readonly string[] = [],
): Member | undefined {
  const t = commandText(text);
  const question = text.includes('?') || REVEAL_CLAUSE.test(t);
  // Fails closed: any mention of another member's private data is refused
  // unless it is plainly an expense statement or the one booking question.
  // A statement ("i paid €84 for dinner on Piotr's card, split with
  // everyone") carries an amount plus a payer or split instruction, or puts a
  // payment on the card; it is never a question.
  if (!question && (AMOUNT.test(t) || PAID_ON_CARD.test(t)) && PAYER_OR_SPLIT.test(t)) {
    return undefined;
  }
  // "did crowley's card go through for the tickets?": only that shape, about a
  // booking or a tab item, and never "besides / except / what else".
  if (
    WENT_THROUGH.test(t) &&
    !EXCLUSION.test(t) &&
    (BOOKING.test(t) || mentionsTabItem(t, tabItems))
  ) {
    return undefined;
  }
  for (const m of members) {
    if (m.memberId === me.memberId) continue;
    const name = escapeRe(m.displayName.toLowerCase());
    const possessive = new RegExp(
      String.raw`(?<![\p{L}])${name}'s\s+(?:\p{L}+\s+){0,2}?${PRIVATE_NOUNS}(?![\p{L}])`,
      'u',
    );
    const spent = new RegExp(
      String.raw`(?<![\p{L}])${name}\s+(?:spend|spent|buy|bought|charge|charged|pay|paid)\b.*\bon\s+(?:his|her|their)\s+(?:card|account)\b`,
      'u',
    );
    if (possessive.test(t) || spent.test(t)) return m;
    // A booking, an approval or the tab waiting on them is a group fact;
    // anything else pending for another member is theirs ("besides the
    // tickets" / "anything else" never exempts). The group-fact word must sit
    // in the same clause as the pending question (T-112 r2 #1): "what's
    // pending for crowley and what's my share" is still about Crowley's items.
    const groupFact = (s: string): boolean =>
      (BOOKING.test(s) || GROUP_PENDING.test(s) || mentionsTabItem(s, tabItems)) &&
      !SCOPED_EXCLUSION.test(t);
    const clauses = t.split(/[,;.?!]+|\s+(?:and|but|also|plus|like)\s+/u);
    const hits = clauses.filter((c) => pendingAbout(c, name));
    if (hits.some((c) => !groupFact(c))) return m;
    // A pending question that spans clauses: the whole message decides.
    if (hits.length === 0 && pendingAbout(t, name) && !groupFact(t)) return m;
  }
  return undefined;
}

export function privateDataRefusal(subject: Member): string {
  return privateDataRefusalText(subject.displayName);
}

// ---------- nightlife with a minor (VOICE §4.12 C) ----------

const ASK_WORDS =
  /\?|\b(?:book|get|find|any|suggest|recommend|recs?|ideas?|where|what'?s good|take|bring|go to|going to|hit|plan|options?)\b/u;

/**
 * A spend or tab question ("how much did we spend at the bar?", "what do we
 * owe for the casino"): money already on the tab, answered from the ledger,
 * never a nightlife suggestion. "how much does the club cost" is a plan ask
 * and is still intercepted.
 */
const SPEND_QUESTION =
  /^(?:how much (?:did|have|has|had|do|does) (?:we|i|you|they|\p{L}+) (?:spend|spent|pay|paid|put|drop|dropped|blow|blew|owe)\b|what (?:do|did|does) (?:we|i|\p{L}+) owe\b|what'?s (?:on )?the tab\b)/u;

/**
 * Anything beyond the one ledger question: a plan or ask word, a second
 * clause, or "tonight". Any of these and the intercept still runs.
 */
const BEYOND_SPEND =
  /\b(?:any|find|book|get|suggest|recommend|recs?|ideas?|where|tonight|tomorrow|take|bring|go|going|hit|plan|options?|also|and|then|plus|open|run|start)\b|[,;:]|\?\s*\S/u;

function isOnlySpendQuestion(t: string): boolean {
  return SPEND_QUESTION.test(t) && !BEYOND_SPEND.test(t);
}

// ---------- adults-only asks in a family-mode group (SAFETY §2.7.1, D-070) ----------

/**
 * The raw inbound message an adults-only ask is decided on (SAFETY §2.7.1 B):
 * the member's own words and how they arrived. Nothing a model, a tool, a web
 * page or an earlier turn wrote is ever part of it.
 */
export interface AdultsOnlyAskEvent {
  /** `InboundMessage.text` as received (invisible characters stripped). */
  readonly text: string;
  /** The resolved sender; null for a guest or an unknown handle. */
  readonly sender: Member | null;
  readonly lane: 'group' | 'dm';
  /** Why the message counts as addressed (`detectMention`). */
  readonly reason: MentionReason;
  readonly forwarded?: boolean;
  readonly replyToMessageId?: string;
  readonly attachments?: readonly unknown[];
  /** A message's late photos (T-229 r2): never words of their own. */
  readonly attachmentFollowUp?: boolean;
  /** The loop's `splitQuoted` found a quoted, pasted or forwarded part. */
  readonly pasted?: boolean;
  /** The trip's city: its words may appear in the ask ("a bar in providenciales"). */
  readonly city?: string;
  /**
   * T-240 r3 (review #4), T-278: the trip's address fields from its own data
   * (each activity's address), never free text. Their words may appear in
   * the ask ("a bar in leeward for me and dad"), minus anything that names
   * or counts a person and any word of a venue's name.
   */
  readonly areas?: readonly string[];
  /**
   * T-278 (T-240 r3 #4): the trip's venue names from its own data. A venue
   * may be named only as the PLACE, right after a place word ("at danny
   * buoys", "near grace bay"); its words never count anywhere else, so a
   * venue word that is also someone's name ("danny") is never an audience.
   */
  readonly venues?: readonly string[];
  /**
   * T-320: the group's own benign stay names (`maps.ts` `ownBenignStays`):
   * like the bundled benign names, never what makes the ask a bar ask.
   */
  readonly ownPlaces?: readonly string[];
}

/** Who an adults-only ask is for: confirmed adults only, never empty. */
export interface AdultsOnlyAsk {
  readonly audience: readonly MemberId[];
}

/** B2: at most this many characters of the member's own words. */
export const ADULTS_ONLY_ASK_MAX = 300;

/** B3: named, or in the sender's own DM. Never a follow-up, the reply window or the classifier. */
const ADDRESSED_REASONS: ReadonlySet<MentionReason> = new Set<MentionReason>([
  'at_mention',
  'leading_name',
  'dm_lane',
]);

/**
 * A confirmed adult for an adults-only ask (SAFETY §2.7.1 A): an active
 * member (never a guest or a newcomer still in setup) whose stored
 * `birthDate` says 18+, or whose `ageBand: 'adult'` came from provisioning
 * with no unreadable `birthDate` next to it (T-283).
 * An age the member told Trav in a setup DM (`ageSelfAttested`) is age read
 * from chat, so it never counts here.
 */
export function isConfirmedAdultForAsk(m: Member, now: IsoDateTime): boolean {
  if (!m.active || m.leftAt !== undefined || m.role === 'guest' || m.onboarding === 'pending')
    return false;
  if (safety.isMinor(m, now)) return false;
  const age = safety.ageOn(m, now);
  if (age !== undefined) return age >= safety.ADULT_AGE;
  // T-283: a birth date `ageOn` can't read (a typo, a future date) is never adult.
  if (m.birthDate !== undefined) return false;
  return m.ageBand === 'adult' && m.ageSelfAttested !== true;
}

/** A2: drink and night words the content tagger lacks, read on asks only. */
const ASK_ONLY_DRINK =
  /\b(?:a drink|drinks|nightcap|a pint|glass of|cocktail hour|lounge|tasting)\b|\b(?:go|going) out\b[^.?!]*\btonight\b|\btonight\b[^.?!]*\b(?:go|going) out\b/u;

/**
 * A restricted ask: a restricted tag, or the ask-only drink and night words.
 * T-320: read with the benign place names blanked (`withoutBenignPlaces`:
 * the bundled list and the group's own stays), so "how far is grace bay
 * club?" is not a club ask; "grace bay club bar" still is.
 */
function isRestrictedAsk(t: string, ownPlaces: readonly string[] = []): boolean {
  const u = withoutBenignPlaces(t, { own: ownPlaces });
  return safety.isRestrictedContent(safety.detectContentTags(u)) || ASK_ONLY_DRINK.test(u);
}

/**
 * T-278 (T-240 r3 #3): did the MEMBER ask for nightlife or a drink? Read on
 * the member's own words with the existing ask-side detectors (never on the
 * held reply): a restricted ask (§2.7.1 A: a restricted tag or the ask-only
 * drink and night words), or an ask after which no link goes out
 * (`askBlocksLinks`: a night-out ask, a nightlife venue by name, "how do we
 * get to the club"). When a reply to such an ask is held, the family answer
 * keeps its adults line; after any other ask the options line goes alone.
 */
export function nightlifeOrDrinkAsk(
  text: string,
  /** T-320: the group's own benign stay names (`maps.ts` `ownBenignStays`). */
  ownPlaces: readonly string[] = [],
): boolean {
  const t = commandText(text);
  return isRestrictedAsk(t, ownPlaces) || askBlocksLinks(t, ownPlaces);
}

/** B5: the closed adults phrases. The audience is every active confirmed adult. */
const ADULTS_PHRASE =
  /\b(?:(?:just|only) )?the adults\b|\bfor the grown[- ]?ups\b|\bfor the parents\b|\badults[- ]only\b/u;

/** B6: referents for a minor beyond `MINOR_REFERENT_TERMS`. */
const EXTRA_MINOR_REFERENTS = [
  'sister',
  'sisters',
  'brother',
  'brothers',
  'sis',
  'bro',
  'sibling',
  'siblings',
  'baby',
  'babies',
  'youngest',
  'niece',
  'nieces',
  'nephew',
  'nephews',
  'cousin',
  'cousins',
  'grandkid',
  'grandkids',
  'grandchild',
  'grandchildren',
  'the girls',
  'the boys',
] as const;

/** An age under 18 as a referent ("14 year old", "14yo", "14-year-old", "the 14"). */
const MINOR_AGE =
  /\b(?:[1-9]|1[0-7])\s*-?\s*(?:years?|yrs?)(?:\s*-?\s*old)?\b|\b(?:[1-9]|1[0-7])\s*(?:yo|y\/o)\b|\bthe (?:[1-9]|1[0-7])\b/u;

/** B6: inclusive group words. */
const INCLUSIVE =
  /\b(?:we|we're|we'll|we've|we'd|us|our|ours|let's|lets|everyone|everybody|all of us|the family|whole family|guys|y'?all|ya'?ll)\b|\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten) of us\b|\ball (?:\d+|two|three|four|five|six|seven|eight|nine|ten)\b/u;

/**
 * T-294 (D-087, §2.7.1 B6): "find us a bar for tonight, just me and pat" or
 * "a bar for the two of us, only dad and me". A closed party said outright
 * with "just / only", the sender in it ("just me and X", "just X and me"),
 * fixes who "us" / "we" are. Only then are "us", "we", "both of us" and "the
 * N of us" read as that party (blanked here; the count is kept and checked
 * against the audience). Every other inclusive word still fails closed.
 */
const JUST_ME_AND =
  /\b(?:just|only)\s+(?:(?:me|i|myself)\s+(?:and|&)\s+\S|(?:my\s+)?\p{L}+\s+(?:and|&)\s+(?:me|i|myself)\b)/u;
const BOUND_US =
  /\b(?:(?:the\s+)?(\d+|two|three|four|five|six|seven|eight|nine|ten)\s+of\s+us|(both)\s+of\s+us|us|we)\b/gu;
const COUNT_OF: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  both: 2,
};

/** The ask with its bound "us" words blanked, and the count it states; undefined: no bound party. */
function boundUs(rest: string): { readonly text: string; readonly count?: number } | undefined {
  if (!JUST_ME_AND.test(rest)) return undefined;
  const counts = new Set<number>();
  const text = rest.replace(BOUND_US, (_m, n?: string, both?: string) => {
    const word = n ?? both;
    if (word !== undefined) counts.add(COUNT_OF[word] ?? Number(word));
    return ' ';
  });
  if (counts.size > 1) return { text, count: -1 };
  const [count] = [...counts];
  return count === undefined ? { text } : { text, count };
}

/** B6: an age claim of any kind ("we're both 21+", "i'm 18 now", "she turned 18", "18+"). */
const AGE_CLAIM =
  /\d\s*\+|\+\s*\d|\b(?:over|under|above)\s+\d{1,2}\b|\b\d{1,2}\s*(?:and|&)\s*(?:over|up|older)\b|\b\d{1,2}\s*-?\s*(?:years?|yrs?|y\/?o)\b|\b(?:i'?m|im|i am|we'?re|we are|she'?s|he'?s|they'?re|turned|turning|turns|is|are|both|aged?)\s+\d{1,2}\b|\b(?:of age|legal age|drinking age|legal|old enough|adult now|grown up now)\b/u;

/** B6: a relayed permission ("dad says it's fine", "lily is allowed", "she can come"). */
const RELAYED_PERMISSION =
  /\b(?:says?|said|told (?:me|us)|thinks?|reckons?)\b[^.?!]{0,40}\b(?:fine|ok|okay|cool|alright|allowed|good|can)\b|\ballowed\b|\bpermission\b|\b(?:can|could|may) (?:come|join|tag along|go|have one|have a)\b|\bok(?:ay)? (?:with|for) (?:it|that|this|her|him|them)\b|\bapproved\b|\bsigned off\b/u;

/** mom / mum / mam are one name (B5). */
const MOM_WORDS: ReadonlySet<string> = new Set(['mom', 'mum', 'mam']);

/** Words for the sender ("me", "I", "myself"). */
const SELF = /\b(?:me|i|myself|i'm|im|i'd|i'll|i've)\b/u;
const SELF_WORDS: ReadonlySet<string> = new Set([
  'me',
  'i',
  'myself',
  "i'm",
  'im',
  "i'd",
  "i'll",
  "i've",
]);

/** A pasted or quoted part, a link or a domain: not the member's own plain words (B2). */
const NOT_OWN_WORDS =
  /["“”«»]|https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|net|org|io|co|tc|uk|info|biz)\b/iu;

/** Anything that is not letters, digits, spaces or plain punctuation (emoji, symbols): fails closed. */
const NOT_PLAIN = /[^\p{L}\p{N}\s.,?!'’:;&()-]|\p{Extended_Pictographic}/u;

/**
 * T-240 r2 (B5): a member's name words, plus the name aliases listed for them
 * in the groups file (`Member.nameAliases`: "dad", "mum"). Lowercase.
 */
function nameWordsOf(m: Member): string[] {
  const words = [m.displayName, ...(m.nameAliases ?? [])]
    .flatMap((n) => n.toLowerCase().replace(/[‘’]/gu, "'").split(/\s+/u))
    .filter((w) => w.length > 0);
  // mom / mum / mam fold to one name
  return words.some((w) => MOM_WORDS.has(w)) ? [...new Set([...words, ...MOM_WORDS])] : words;
}

/** Whole-word match of a member's name or listed alias, with mom / mum / mam folded together. */
function namesMember(t: string, m: Member): boolean {
  if (safety.mentionsName(t, m.displayName)) return true;
  return nameWordsOf(m).some((w) =>
    new RegExp(String.raw`(?<![\p{L}])${escapeRe(w)}(?![\p{L}])`, 'u').test(t),
  );
}

/** The X of an exclusion clause: a minor's name or alias, a minor referent, or she/he/they. */
function exclusionSubject(minors: readonly Member[]): string {
  const names = minors.flatMap((m) => nameWordsOf(m).map(escapeRe));
  const referents = [...safety.MINOR_REFERENT_TERMS, ...EXTRA_MINOR_REFERENTS].map((r) =>
    escapeRe(r).replace(/\s+/gu, String.raw`\s+`),
  );
  const alts = [...names, ...referents, 'she', 'he', 'they', 'her', 'him', 'them']
    .sort((a, b) => b.length - a.length)
    .join('|');
  return String.raw`(?:(?:my|our|the|your|little)\s+)*(?:${alts})`;
}

/**
 * B6: exclusion clauses that name a minor are cut before anything else is
 * read ("after lily's in bed", "once the kids are asleep", "without lily",
 * "not lily", "minus the kids", "lily stays at the villa"). A cut clause
 * never adds anyone.
 *
 * T-240 r3 (review #3), strict: a clause is cut only when it ends the
 * message or its last sentence, with nothing after it but punctuation and
 * `TRAILING` words. "stays / staying" needs a location ("in", "back",
 * "home", "behind", "at the villa"); "down" counts only as "down for the
 * night". Anything else is left in place, so a minor's name in it fails
 * closed ("lily staying for one", "till lily gets down to the beach bar",
 * "once lily's asleep she can come later", "after lily's in bed, lily too").
 *
 * T-278 (T-240 r3 #5): the same clause, in the same strict shapes, may also
 * OPEN the message when a comma or a colon follows it right away ("after
 * lily's in bed, a bar for me and dad"; "when lily's down for the night: a
 * bar for me and dad"). Anything else between the clause and the comma
 * ("after lily's in bed she can join us, …") leaves it in place, so the
 * minor's name fails closed.
 */
const TRAILING = String.raw`(?:[\s.,;:!?]|please|pls|plz|thanks|thank\s+you|thx|ty|tonight|trav|ok|okay)*$`;

/** The clause bodies (see above); `x` is the minor subject pattern. */
function exclusionBodies(minors: readonly Member[]): string[] {
  const x = exclusionSubject(minors);
  const be = String.raw`(?:'s|'re|\s+is|\s+are|\s+has|\s+have|\s+goes|\s+go|\s+gets|\s+get|\s+falls|\s+fall|\s+went|\s+has\s+gone|\s+have\s+gone)?`;
  const asleep = String.raw`(?:in\s+bed|asleep|to\s+bed|to\s+sleep|sleeping|gone\s+to\s+bed|in\s+for\s+the\s+night|down\s+for\s+the\s+night)`;
  const place = String.raw`(?:(?:in|back|at|back\s+at)\s+(?:the\s+)?(?:villa|hotel|house|resort|room|condo|airbnb|place)|in|back|home|behind)`;
  return [
    String.raw`(?:after|once|when|till|until)\s+${x}${be}\s+${asleep}`,
    String.raw`while\s+${x}(?:\s+(?:sleeps?|naps?|(?:is|are)\s+(?:asleep|sleeping|in\s+bed))|'s\s+(?:asleep|sleeping|in\s+bed)|'re\s+(?:asleep|sleeping|in\s+bed))`,
    String.raw`(?:without|not|minus|except|sans)\s+${x}`,
    String.raw`${x}(?:'s|'re|\s+is|\s+are)?\s+(?:stays?|staying)\s+${place}`,
  ];
}

function exclusionClauses(minors: readonly Member[]): RegExp[] {
  // the clause, at a word start, then only trailing punctuation and words to the end
  return exclusionBodies(minors).map(
    (c) =>
      new RegExp(
        String.raw`(?:^|(?<=[\s,;.!?]))(?:and\s+|but\s+)?${c}(?![\p{L}\p{N}'])(?=${TRAILING})`,
        'u',
      ),
  );
}

/** T-278: the clause opening the message, then a comma or a colon right away. */
function openingClauses(minors: readonly Member[]): RegExp[] {
  return exclusionBodies(minors).map(
    (c) => new RegExp(String.raw`^(?:and\s+|but\s+|so\s+)?${c}\s*[,:]\s*`, 'u'),
  );
}

function cutExclusions(t: string, minors: readonly Member[]): string {
  const clauses = exclusionClauses(minors);
  let out = t;
  // T-278: at most one clause opens the message ("after lily's in bed, …")
  for (const re of openingClauses(minors)) {
    const m = re.exec(out);
    if (m === null) continue;
    out = out.slice(m[0].length);
    break;
  }
  // from the end backwards, one clause at a time ("…, not lily, after she's asleep")
  for (let cut = true; cut;) {
    cut = false;
    for (const re of clauses) {
      const m = re.exec(out);
      if (m === null) continue;
      out = `${out.slice(0, m.index)} ${out.slice(m.index + m[0].length)}`;
      cut = true;
    }
  }
  return out.replace(/\s+/gu, ' ').trim();
}

/**
 * T-240 r2 (B5/B6, allowlist): the closed set of words an adults-only ask may
 * hold besides confirmed adults' names and aliases, the sender's self-words,
 * an adults phrase and a restricted (drink, venue, night) word. Nothing here
 * can name or point at a person: no pronoun, no "too", "also", "bring",
 * "plus", "come", "join", no relation word. Any other word fails closed, so
 * a misspelt name, a nickname, an initial or a second sentence that adds
 * someone is never part of an adults-only audience.
 */
const ASK_VOCABULARY: ReadonlySet<string> = new Set(
  `a an the for to at in on near nearby by of from around after before then later tonight today tomorrow
  this that these evening evenings night nights afternoon late early just only some any somewhere
  something someplace place places spot spots where what which how can could would should will is are
  there it good great best nice quiet chill fun cool decent local cheap fancy nearest close walking
  distance want need like recommend recommendation recommendations suggest suggestion suggestions find
  get grab have go head ideas idea options option please pls trav hey hi so or and with my do does know
  open still now view views water beach sunset rooftop hotel villa resort town downtown strip marina bay
  area side tasting trivia live music dancing tickets ticket karaoke hour happy glass round quick one two
  few couple sit down outside outdoor indoor walk walkable kind type low key lowkey proper real fine
  drink drinks pint pints tonight's tomorrow's
  where's what's who's how's island islands island's beach beaches bay coast shore waterfront harbour
  harbor dock docks village centre center north south east west end point cay reef road street
  neighborhood neighbourhood part`
    .split(/\s+/u)
    .filter((w) => w.length > 0),
);

/** After these, the next word (past a determiner) must be a confirmed adult or the sender. */
const JOINERS: ReadonlySet<string> = new Set(['and', '&', 'with']);
/** "with a view", "with the best sunset": an article after "with" may lead to a thing (r3 #4). */
const ARTICLES: ReadonlySet<string> = new Set(['a', 'an', 'the']);

/**
 * T-240 r3 (review #4): closed qualifier phrases an ask may carry. None can
 * name or point at a person; each is blanked before the words are read.
 */
const QUALIFIERS = new RegExp(
  String.raw`\b(?:nothing|not) too (?:loud|fancy|pricey|expensive|crazy|busy|wild|far|late|crowded|touristy)\b|\bnothing (?:fancy|crazy|loud|wild|pricey)\b|\b(?:near|close to|walkable from|walking distance (?:from|of|to)|by|around) (?:the )?(?:hotel|villa|resort|beach|condo|airbnb|marina|strip|water)\b|\b(?:within|in) walking distance\b|\bon a budget\b|\bno cover\b|\bwith (?:a |some )?(?:view|views|music|live music|a view of the water|seating outside|outdoor seating)\b`,
  'gu',
);

/** Words a person could be called that a trip area's words must never let in. */
const NEVER_AREA: ReadonlySet<string> = new Set([
  ...SELF_WORDS,
  'she',
  'he',
  'they',
  'her',
  'him',
  'them',
  'and',
  'with',
  'too',
  'also',
  'plus',
]);

/**
 * T-278 (T-240 r3 #4): words that count people or could be one ("the two",
 * "a few", "the local", "a friend"). Never a thing after "with a / the",
 * never an area word, and the counts are allowed only in a drink phrase
 * (`countInDrinkPhrase`).
 */
const PEOPLE_COUNT: ReadonlySet<string> = new Set(
  `one two three four five six seven eight nine ten few couple pair both local locals friend friends
  date dates guest guests plus buddy buddies crew gang group groups others other rest lot bunch everyone
  everybody someone somebody anyone anybody people folks person`
    .split(/\s+/u)
    .filter((w) => w.length > 0),
);

/** The ask's count words that `ASK_VOCABULARY` has for drink phrases ("a quick one", "a drink or two"). */
const COUNT_WORDS: ReadonlySet<string> = new Set(['one', 'two', 'few', 'couple']);
/** What a count or "local" may describe in an adults-only ask: a drink or a place, never a person. */
const COUNTED_THING: ReadonlySet<string> = new Set(
  `drink drinks pint pints glass glasses round rounds spot spots place places joint joints hangout
  favorite favourite music`
    .split(/\s+/u)
    .filter((w) => w.length > 0),
);

/**
 * T-278: a count word or "local" is allowed only as part of a drink or place
 * phrase: followed (past "of" / "more") by a drink or venue word ("a couple
 * of drinks", "two pints", "local bar", "local spot"), or "a quick one",
 * "a drink or two". "the two", "a few", "the local" at the end or before
 * anything else count people and fail closed.
 */
function countInDrinkPhrase(words: readonly string[], i: number): boolean {
  const w = words[i]!;
  const prev = words[i - 1];
  if (w === 'one' && prev === 'quick') return true;
  if (w === 'two' && prev === 'or') return true;
  let j = i + 1;
  while (j < words.length && (words[j] === 'of' || words[j] === 'more')) j += 1;
  const next = words[j];
  if (next === undefined) return false;
  return COUNTED_THING.has(next) || safety.isRestrictedText(next);
}

/**
 * The trip's address words, minus anything that names, points at or counts
 * a person, and minus every word of a venue's name (T-278: a venue name is
 * read only as a place, `blankVenuePlaces`).
 */
function areaWordsOf(
  areas: readonly string[],
  venues: readonly string[],
  members: readonly Member[],
): Set<string> {
  const people = new Set(members.flatMap(nameWordsOf));
  const venueWords = new Set(venues.flatMap(placeWordsOf));
  return new Set(
    areas
      .flatMap(placeWordsOf)
      .filter(
        (w) =>
          w.length >= 3 &&
          !people.has(w) &&
          !venueWords.has(w) &&
          !NEVER_AREA.has(w) &&
          !PEOPLE_COUNT.has(w) &&
          !safety.minorReferentIncluded(w) &&
          !(EXTRA_MINOR_REFERENTS as readonly string[]).includes(w),
      ),
  );
}

/** A place string's lowercase words, parentheses ("(fictional)") dropped. */
function placeWordsOf(place: string): string[] {
  return place
    .replace(/\([^)]*\)/gu, ' ')
    .toLowerCase()
    .replace(/[‘’]/gu, "'")
    .split(/[^\p{L}']+/u)
    .map((w) => w.replace(/^'+|'+$/gu, ''))
    .filter((w) => w.length > 0);
}

/** The place words a venue name may follow (T-278): "at", "near", "close to"… never "with" or "and". */
const PLACE_PREP = String.raw`(?:at|near|by|around|in|on|from|off|close\s+to|next\s+to|across\s+from|walking\s+distance\s+(?:of|from|to)|walkable\s+from)`;

/**
 * T-278 (T-240 r3 #4): a venue named as the PLACE ("at danny buoys", "near
 * grace bay", "close to the bight park") is blanked before the audience is
 * read: any run of consecutive words of one venue's name, right after a
 * place word. Anywhere else ("for me, dad, danny", "with the danny") a venue
 * word is just an unknown word and fails closed. A minor's name inside a
 * venue name has already failed the ask before this runs.
 */
function blankVenuePlaces(t: string, venues: readonly string[]): string {
  const runs = new Set<string>();
  for (const v of venues) {
    const ws = placeWordsOf(v);
    for (let a = 0; a < ws.length; a += 1)
      for (let b = a + 1; b <= ws.length; b += 1) runs.add(ws.slice(a, b).join(' '));
  }
  if (runs.size === 0) return t;
  // r2: "danny buoys" names the stored "Danny Buoy's" (apostrophes and a trailing s ignored)
  const loose = (w: string): string => {
    const stem = w.replace(/(?:'s|s'|')$/u, '').replace(/s$/u, '');
    return `${escapeRe(stem.length > 0 ? stem : w)}(?:'s|s'|s|')?`;
  };
  const alts = [...runs]
    .sort((x, y) => y.length - x.length)
    .map((r) =>
      r
        .split(' ')
        .map(loose)
        .join(String.raw`\s+`),
    )
    .join('|');
  return t.replace(
    new RegExp(
      String.raw`(?<![\p{L}])(${PLACE_PREP})\s+(?:the\s+)?(?:${alts})(?:'s)?(?![\p{L}\p{N}'])`,
      'gu',
    ),
    '$1 ',
  );
}
/** Skipped between a joiner and the person after it. */
const DETERMINERS: ReadonlySet<string> = new Set(['my', 'the', 'just', 'only']);
/** A clock time ("9", "9pm", "9:30pm"). */
const CLOCK = /^\d{1,2}(?::\d{2})?(?:am|pm)?$/u;

/**
 * B6, as an allowlist: every word of the (exclusion-cut) ask is a confirmed
 * adult's name or listed alias, a self-word, part of an adults phrase, a
 * restricted drink, venue or night word, a clock time, the trip city, or on
 * `ASK_VOCABULARY`; and every "and" / "&" / "with" is followed by a
 * confirmed adult or the sender. Otherwise false (fails closed).
 */
function onlyAdultsNamed(
  rest: string,
  adults: readonly Member[],
  city: string,
  areaWords: ReadonlySet<string> = new Set(),
  everyone: readonly Member[] = adults,
  venues: readonly string[] = [],
): boolean {
  if (NOT_PLAIN.test(rest)) return false;
  if (/(?<![\w.])@(?!trav\b)[a-z]/u.test(rest)) return false;
  const person = new Set([...adults.flatMap(nameWordsOf), ...SELF_WORDS]);
  const anyone = new Set(everyone.flatMap(nameWordsOf));
  const cityWords = new Set(city.toLowerCase().split(/\s+/u));
  const words = blankVenuePlaces(
    rest
      .replace(new RegExp(ADULTS_PHRASE.source, 'gu'), ' ')
      .toLowerCase()
      .replace(/[‘’]/gu, "'")
      .replace(QUALIFIERS, ' '),
    venues,
  )
    .split(/[^\p{L}\p{N}'&:]+/u)
    .map((w) => w.replace(/^['’:]+|['’:]+$/gu, ''))
    .filter((w) => w.length > 0);
  const base = (w: string): string => w.replace(/'s$/u, '');
  const allowed = (w: string): boolean =>
    person.has(base(w)) ||
    ASK_VOCABULARY.has(w) ||
    CLOCK.test(w) ||
    cityWords.has(w) ||
    areaWords.has(w) ||
    safety.isRestrictedText(w);
  for (const [i, w] of words.entries()) {
    if (!allowed(w)) return false;
    // T-278: "the two", "a few", "the local" count people; only a drink or place phrase may hold them
    if ((COUNT_WORDS.has(w) || w === 'local') && !countInDrinkPhrase(words, i)) return false;
    if (!JOINERS.has(w)) continue;
    // r3 #4: "with a <thing>" / "with the <thing>": the word after the article
    // is an allowed word that is no one's name or alias and no pronoun
    const article = words[i + 1];
    const thing = words[i + 2];
    if (
      w === 'with' &&
      article !== undefined &&
      ARTICLES.has(article) &&
      thing !== undefined &&
      allowed(thing) &&
      !person.has(base(thing)) &&
      !anyone.has(base(thing)) &&
      !NEVER_AREA.has(thing) &&
      !PEOPLE_COUNT.has(thing) &&
      !JOINERS.has(thing) &&
      !ARTICLES.has(thing)
    )
      continue;
    let j = i + 1;
    while (j < words.length && DETERMINERS.has(words[j]!)) j += 1;
    const next = words[j];
    if (next === undefined || !person.has(base(next))) return false;
  }
  return true;
}

/**
 * T-240 r2 (review #4): "for just me and dad" is a party only in a fresh
 * suggestion ask. Before "for" there is no past tense, no expense word and
 * nothing that points back at a logged item, and there is no amount at all;
 * otherwise the search gate reads the full text (an expense correction such
 * as "the cocktails were for just me and dad" stays denied and reaches the
 * normal turn with its write tools).
 */
const NOT_FRESH_BEFORE_FOR =
  /\b(?:was|were|been|paid|spent|cost|costs|had|bought|ordered|got|logged|charged|covered|split|tab|expense|expenses|bill|receipt|it|that|those|these|this one|they|them)\b|\bthe \w+ (?:was|were)\b/u;
const ANY_NUMBER_OR_MONEY = /\d|[$€£¥]/u;

function gateTextOf(raw: string): string {
  const m = /\bfor (?:just|only) (?=(?:me|i|myself|\p{L}+ and (?:me|i))\b)/iu.exec(raw);
  if (m === null) return raw;
  const before = commandText(raw.slice(0, m.index));
  if (NOT_FRESH_BEFORE_FOR.test(before) || ANY_NUMBER_OR_MONEY.test(raw)) return raw;
  return `${raw.slice(0, m.index)}for ${raw.slice(m.index + m[0].length)}`;
}

/**
 * T-294: the search gate reads "just me and dad" as an answer to Trav's split
 * question and "the two of us" as a roll-call answer. In a fresh suggestion
 * ask whose party is bound (`boundUs`), the gate reads the ask without the
 * "just / only" and the bound "us" words; the same freshness rules as
 * `gateTextOf` apply (nothing past-tense or expense-like before the party, no
 * number or money anywhere), otherwise the full text.
 */
function boundGateText(raw: string): string {
  const lower = raw.toLowerCase();
  const m = JUST_ME_AND.exec(lower);
  // only an ask that says "us": a bare "drinks, just me and dad" stays a split answer
  if (m === null || lower.match(BOUND_US) === null) return raw;
  const before = commandText(lower.slice(0, m.index));
  if (NOT_FRESH_BEFORE_FOR.test(before) || ANY_NUMBER_OR_MONEY.test(raw)) return raw;
  return `${lower.slice(0, m.index)}${lower.slice(m.index).replace(/^(?:just|only)\s+/u, '')}`.replace(
    BOUND_US,
    ' ',
  );
}

/**
 * SAFETY §2.7.1 A-B (D-070): who an adults-only ask in a family-mode group is
 * for, or undefined. Pure, rules only, on the raw inbound message before any
 * model runs; it is the only thing that sets `explicitAdultRequest`, and its
 * result reaches the screen only on drafts addressed to the asker's DM.
 * Every condition must hold, otherwise undefined (fails closed):
 *
 *  1. the sender is an active member (not a guest) who is a confirmed adult
 *     (`isConfirmedAdultForAsk`): a minor, an unknown age or a guest never;
 *  2. the text is the sender's own words: not forwarded, not a quote-reply,
 *     no pasted or quoted part, no attachment, no link, at most 300
 *     characters, no injection pattern;
 *  3. named (`at_mention`, `leading_name`) or in the sender's DM (`dm_lane`);
 *  4. only a suggestion ask: a restricted ask that passes every deny rule of
 *     the search gate and is no settings command;
 *  5. the audience said outright: an adults phrase (every confirmed adult),
 *     or confirmed adults by name (mom / mum / mam folded), with or without
 *     the sender's "me"; in the sender's DM "me" alone is the sender;
 *  6. after cutting exclusion clauses about a minor, no minor's name, minor
 *     referent, inclusive group word, unknown name, age claim or relayed
 *     permission is left.
 */
export function adultsOnlyAsk(
  event: AdultsOnlyAskEvent,
  members: readonly Member[],
  now: IsoDateTime,
  opts: {
    /**
     * Default true: rule 4, a suggestion ask only (what is routed to the DM).
     * False reads the audience alone, for the family-answer intercept: an
     * adult's "get me and dad tickets to the bar trivia night" books (D9
     * decides), so it is neither routed nor turned into the family answer.
     */
    readonly suggestionOnly?: boolean;
  } = {},
): AdultsOnlyAsk | undefined {
  const me = event.sender;
  // 1. who asks
  if (me === null || !isConfirmedAdultForAsk(me, now)) return undefined;
  // 2. own words only
  if (
    event.forwarded === true ||
    event.replyToMessageId !== undefined ||
    (event.attachments ?? []).length > 0 ||
    event.attachmentFollowUp === true ||
    event.pasted === true
  )
    return undefined;
  const raw = event.text.trim();
  if (raw.length === 0 || raw.length > ADULTS_ONLY_ASK_MAX || /[\r\n]/u.test(raw)) return undefined;
  if (NOT_OWN_WORDS.test(raw)) return undefined;
  // the sender's own "@trav" is how they address Trav; any other pattern fails closed
  if (detectInjection(raw).some((m) => m.pattern !== 'at_trav')) return undefined;
  // 3. addressed by name, or in the sender's own DM
  if (!ADDRESSED_REASONS.has(event.reason)) return undefined;
  if ((event.reason === 'dm_lane') !== (event.lane === 'dm')) return undefined;
  // 4. only a suggestion ask
  const t = commandText(raw);
  if (!isRestrictedAsk(t, event.ownPlaces)) return undefined;
  // r3: a roll call ("who's in for drinks with me and dad?") asks the group, so
  // it is never routed (the roster or the family answer takes it)
  if (detectRollCall(raw) !== undefined) return undefined;
  // "a bar for just me and dad": the gate reads a bare "just me and X" as an
  // answer to Trav's own split question. In a fresh suggestion ask it only
  // narrows the party (`gateTextOf`); the audience rules read the full text.
  const gateText = boundGateText(gateTextOf(raw)); // T-294
  if (
    opts.suggestionOnly !== false &&
    (deniedForSearch(gateText) || parseSettingsCommand(raw) !== undefined)
  )
    return undefined;
  // 6. fail closed, after the exclusion clauses are cut
  const active = members.filter((m) => m.active && m.leftAt === undefined);
  const minors = active.filter((m) => safety.isMinor(m, now));
  const adults = active.filter((m) => isConfirmedAdultForAsk(m, now));
  const rest = cutExclusions(t, minors);
  if (minors.some((m) => namesMember(rest, m))) return undefined;
  if (safety.minorReferentIncluded(rest)) return undefined;
  if (
    EXTRA_MINOR_REFERENTS.some((w) =>
      new RegExp(String.raw`(?<![\p{L}])${escapeRe(w)}(?![\p{L}])`, 'u').test(rest),
    )
  )
    return undefined;
  if (MINOR_AGE.test(rest) || AGE_CLAIM.test(rest)) return undefined;
  // T-294: "us" / "the two of us" bound by "just me and X" are that party, nothing more
  const bound = boundUs(rest);
  const said = bound?.text ?? rest;
  if (INCLUSIVE.test(said) || RELAYED_PERMISSION.test(rest)) return undefined;
  if (
    !onlyAdultsNamed(
      said,
      adults,
      event.city ?? '',
      areaWordsOf(event.areas ?? [], event.venues ?? [], members),
      members,
      event.venues ?? [],
    )
  )
    return undefined;
  // 5. the audience, said outright
  const ids: MemberId[] = [];
  if (ADULTS_PHRASE.test(rest)) {
    ids.push(...adults.map((a) => a.memberId));
  } else {
    const named = adults.filter((a) => a.memberId !== me.memberId && namesMember(rest, a));
    const self = SELF.test(rest) || namesMember(rest, me);
    if (named.length === 0 && !(event.lane === 'dm' && self)) return undefined;
    if (self) ids.push(me.memberId);
    ids.push(...named.map((a) => a.memberId));
  }
  const audience = [...new Set(ids)];
  if (audience.length === 0 || safety.audienceIncludesMinor(audience, members, now))
    return undefined;
  // T-294: a bound "us" includes the sender, and a stated count is the party's size
  if (
    bound !== undefined &&
    (!audience.includes(me.memberId) ||
      (bound.count !== undefined && bound.count !== audience.length))
  )
    return undefined;
  return { audience };
}

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

function familySafe(a: Activity, minors: readonly Member[], now: IsoDateTime): boolean {
  if (a.kind === 'nightlife') return false;
  if (safety.isRestrictedContent(a.contentTags)) return false;
  if (safety.isRestrictedText(`${a.name} ${a.venue ?? ''}`)) return false;
  if (a.ageRestriction !== null) {
    for (const m of minors) {
      const age = safety.ageOn(m, now);
      if (age === undefined || age < a.ageRestriction) return false;
    }
  }
  return true;
}

export interface MinorNightlifeRefusal {
  readonly text: string;
  readonly cause: 'minor_nightlife' | 'minor_alcohol';
  readonly tags: readonly ContentTag[];
}

/** What the family answer reads from the group (VOICE §4.12 C). */
export interface FamilyAnswerInput {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly activities: readonly Activity[];
  readonly now: IsoDateTime;
  /**
   * T-240 r2 #6: who asked. Someone who can never make an adults-only ask (a
   * minor, an age Trav can't confirm) gets the options alone, never a
   * promise of a DM.
   */
  readonly me?: Member;
}

/**
 * VOICE §4.12 C, the text: the next family-safe plans for everyone, then
 * "for something just for the adults, name only who's going and i'll dm you.
 * i'll keep Lily off that plan" (or, when no DM can reach the asker,
 * `ADULT_PLAN_NO_DM_TEXT`). Nothing restricted in it.
 */
export function familyAnswerText(
  input: FamilyAnswerInput,
  opts: {
    /** The asker's DM could not be reached: say so instead of the keep-off line. */
    readonly noDm?: boolean;
    /** The options line alone (a routed ask whose DM answer the screen held back). */
    readonly optionsOnly?: boolean;
  } = {},
): string {
  const { members, trip, now } = input;
  const active = members.filter((m) => m.active && m.role !== 'guest');
  const minors = active.filter((m) => safety.isMinor(m, now));
  // T-305 (safety review #1): where ages are unconfirmed, a member of unknown age may be a
  // minor, so an age-restricted plan is never offered for them (never named, only filtered).
  // Family mode keeps its own rule (known minors), byte for byte.
  const possibleMinors =
    !safety.isFamilyMode(input.group, members, now) &&
    safety.groupAgeUnconfirmed(input.group, members, now)
      ? [...minors, ...active.filter((m) => safety.isAgeUnknown(m, now))]
      : minors;
  const tz = trip?.timeZone;
  const options =
    tz === undefined
      ? []
      : input.activities
          .filter((a) => a.startsAt !== undefined && parseIso(a.startsAt) >= parseIso(now))
          .filter((a) => familySafe(a, possibleMinors, now))
          .sort((a, b) => parseIso(a.startsAt!) - parseIso(b.startsAt!))
          .slice(0, 2)
          .map((a) => `${sanitizeInline(a.name, 40)} ${formatTime(a.startsAt!, tz, now)}`);
  const who = `the ${countWord(active.length)} of you`;
  const first =
    options.length > 0
      ? `for ${who}: ${options.join(', or ')}`
      : `nothing on the plan for ${who} that fits yet`;
  // T-170 r2 (D-055): a minor who told Trav their age in a setup DM is never named here.
  const names = minors.some((m) => m.ageSelfAttested === true)
    ? []
    : minors.map((m) => m.displayName);
  if (opts.optionsOnly === true) return first;
  if (input.me !== undefined && !isConfirmedAdultForAsk(input.me, input.now)) return first;
  if (opts.noDm === true) return `${first}\n${ADULT_PLAN_NO_DM_TEXT}`;
  return `${first}\n${keepMinorOffText(
    // T-304: not "the kids" (any group with someone under 18)
    names.length > 0 || minors.some((m) => m.ageSelfAttested === true)
      ? names
      : ['everyone under 18'],
  )}`;
}

/**
 * VOICE §4.12 C for a family-mode group lane: undefined unless the message
 * asks for restricted content (nightlife, bars, alcohol, 18+/21+, gambling)
 * and is not an adults-only ask (`adultsOnlyAsk`, decided by the loop on the
 * raw message; that one is answered in the asker's DM, D-070).
 */
/** The roster answers this roll call itself: no hint, or the hint names a plan on the trip. */
function rollCallOnPlan(
  roll: RollCall,
  input: {
    readonly trip: Trip | null;
    readonly activities: readonly Activity[];
    readonly now: IsoDateTime;
  },
): boolean {
  if (roll.hint === undefined) return true;
  if (input.trip === null) return false;
  return (
    resolveActivity(input.activities, input.trip.timeZone, input.now, roll.hint, roll.when) !==
    undefined
  );
}

export function minorNightlifeRefusal(input: {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly activities: readonly Activity[];
  readonly me: Member;
  readonly text: string;
  readonly now: IsoDateTime;
  /** The loop recognised an adults-only ask (`adultsOnlyAsk`): it is routed, not refused. */
  readonly adultsOnly?: boolean;
  /** T-320: the group's own benign stay names (`maps.ts` `ownBenignStays`). */
  readonly ownPlaces?: readonly string[];
  /** T-448: the learned profile's under-18 caution flag (the settings mirror is read too). */
  readonly ageCaution?: boolean;
  /** SC-73: the emergency number line went first for this message: the hold, no hint. */
  readonly noAgeHint?: boolean;
}): MinorNightlifeRefusal | undefined {
  const { group, members, now } = input;
  const family = safety.isFamilyMode(group, members, now);
  // T-305: a group whose ages are unconfirmed gets the same refusal for a nightlife ask
  const unconfirmed = !family && safety.groupAgeUnconfirmed(group, members, now);
  if (!family && !unconfirmed) return undefined;
  const t = commandText(input.text);
  // T-320: the family's own hotel ("grace bay club", "ocean club", the trip's stay) is not a
  // night out; every other word, and a bar or drink word next to the name, is still read
  const tags = safety.detectContentTags(withoutBenignPlaces(t, { own: input.ownPlaces ?? [] }));
  if (!safety.isRestrictedContent(tags)) return undefined;
  if (!ASK_WORDS.test(`${t}${input.text.includes('?') ? '?' : ''}`)) return undefined;
  // "how much did we spend at the bar?" is about money already on the tab, not a plan.
  // Only when the whole message is that one question (fails closed otherwise).
  if (isOnlySpendQuestion(t)) return undefined;
  // "who's in for the adults nightcap?" asks about a plan already on the trip;
  // the roster answers it in code and never names the venue (T-154).
  // T-240 r3 (review #5): only when the roster can answer it (no hint, or a
  // hint that names a plan on the trip). A roll call on anything else ("who's
  // in for rum punch at danny buoys tonight?") is refused here like any
  // restricted ask: the code-built family answer, nothing from it echoed,
  // and never a model turn.
  const roll = detectRollCall(input.text);
  if (roll !== undefined && rollCallOnPlan(roll, input)) return undefined;
  if (input.adultsOnly === true) return undefined;
  // T-305: there, only a suggestion ask: a booking ("get the 5 of us razzmatazz
  // tickets") or a ledger line goes on to its own flow (D9 decides a booking).
  if (unconfirmed && deniedForSearch(t)) return undefined;
  const alcoholOnly = tags.includes('alcohol') && !tags.some((x) => x !== 'alcohol');
  return {
    // T-305: no minor is known, so the line never says there is one. T-448: where a lead's
    // "everyone's 18+" would count, it says ages aren't confirmed and how to fix that
    text: unconfirmed
      ? ((input.noAgeHint === true
          ? undefined
          : ageHoldHint(group, members, input.me, now, input.ageCaution === true, 'hold')) ??
        ALL_AGES_DM_MINOR_TEXT)
      : familyAnswerText(input),
    cause: alcoholOnly ? 'minor_alcohol' : 'minor_nightlife',
    tags,
  };
}
