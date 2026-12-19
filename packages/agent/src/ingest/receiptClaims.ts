/**
 * "Who had what?" (T-011), the deterministic half: a member's words about a
 * receipt → claim operations → the T-003 itemized split.
 *
 * The poster's caption ("dinner, i paid, Arjun didn't drink") and any later
 * answer ("dean and i split the paella, arjun had the burrata, the cava was
 * the 3 of us") are parsed clause by clause into `ClaimOp`s. Each op names
 * members (by name, "i/me/mine", "everyone", "the 3 of us", "he/she" for the
 * last person named) and lines (`matchLines`: "drinks", "the wine", "the
 * paella"). Anything that names a person or a line Trav can't place becomes
 * one question instead of a guess (VOICE §4.11). These words are the
 * member's own chat, never document text; only line labels (already
 * sanitized) come from the receipt.
 *
 * `buildSplit` turns the accumulated state into an itemized `SplitSpec`:
 * a claimed line goes to its claimants, an unclaimed one to everyone at the
 * table who may have had it ("didn't drink" keeps a member off the drink
 * lines, "only had water" off everything but the water), and tax, service and
 * tip stay unclaimed so core allocates them pro-rata to item subtotals.
 */
import type { LineItem, MemberId, SplitSpec } from '@trav/core';
import { foldAccents } from '../settings/parse.js';
import { isDrinkLine, matchLines, normalizeWords } from './receiptLines.js';

export interface ClaimMember {
  readonly memberId: MemberId;
  readonly displayName: string;
}

export interface ClaimContext {
  /** Active, non-guest members in group order. */
  readonly members: readonly ClaimMember[];
  /** Who wrote the words ("i", "me", "mine"). */
  readonly senderId: MemberId;
  readonly lines: readonly LineItem[];
  /** Who's at the table right now (for "everyone", "the 3 of us"). */
  readonly table: readonly MemberId[];
  /**
   * T-290 r2 #1: a family-mode group. A question about who had what goes to
   * everyone, the minor included, so it never names a line or the member's words.
   */
  readonly neutralItems?: boolean;
  /**
   * T-585: who's in, from the clauses the claim grammar can't place ("me and
   * crowley", "split with crowley", "just me, chase and piotr"), read the way
   * a chat expense reads them (`readCaptionRoster`). `none`: they say nothing
   * about who's in, so they are treated as before.
   */
  readonly roster?: (
    clauses: readonly string[],
    payer: MemberId,
    /**
     * T-740: the words' other clauses (the ones the claim grammar placed), so
     * a bare "for me and lily" beside "rounds" or "cañas on me" is read with
     * what it is for.
     */
    others?: readonly string[],
  ) => RosterRead;
  /** T-589: a first name from this chat for the "who had what?" example (default: none). */
  readonly exampleName?: string;
  /**
   * T-702: the words are a photo's caption, where "pints for me and crowley"
   * says who's in on the receipt (like "kebab for me and crowley only"), not
   * who had the pints. Card replies keep reading it as a claim.
   */
  readonly caption?: boolean;
  /**
   * T-729: the members who are minors. An item claim naming a word that is one
   * member's name as written and another's with accents folded ("zoe" with
   * Zoe and Zoë here), one of them a minor, is asked about, never guessed.
   */
  readonly minorIds?: readonly MemberId[];
}

export type RosterRead =
  | { readonly kind: 'none' }
  /** The words name someone who isn't in the chat, or a group nobody can name: one question. */
  | {
      readonly kind: 'question';
      readonly question: string;
      /** Per clause: true when it was about who's in. */
      readonly consumed: readonly boolean[];
    }
  /**
   * T-754 round 3: the who's-in the words said was thrown away (the caller blocks
   * on who's in); per clause, true for the clauses it threw away, which are then
   * read as nothing, so the other claims stand.
   */
  | { readonly kind: 'refused'; readonly consumed: readonly boolean[] }
  | {
      readonly kind: 'ops';
      readonly ops: readonly ClaimOp[];
      /** Per clause passed in: true when it was about who's in (so it is no longer a question). */
      readonly consumed: readonly boolean[];
    };

export type PeopleRef =
  | { readonly kind: 'members'; readonly ids: readonly MemberId[] }
  | { readonly kind: 'table' }
  | { readonly kind: 'count'; readonly n: number };

export type ClaimOp =
  | { readonly op: 'payer'; readonly memberId: MemberId }
  | { readonly op: 'exclude'; readonly memberIds: readonly MemberId[] }
  | { readonly op: 'include'; readonly memberIds: readonly MemberId[] }
  | {
      readonly op: 'claim';
      readonly lineIds: readonly string[];
      readonly people: PeopleRef;
      /** T-742: said as "<thing> for <people>" (the writer naming who's in on it). */
      readonly forShape?: true;
    }
  | {
      readonly op: 'only';
      readonly memberIds: readonly MemberId[];
      readonly lineIds: readonly string[];
    }
  | { readonly op: 'no_drinks'; readonly memberIds: readonly MemberId[] }
  | { readonly op: 'rest'; readonly people: PeopleRef; readonly forShape?: true }
  | { readonly op: 'even' }
  /** T-585: "me and crowley": exactly these are at the table. */
  | { readonly op: 'table'; readonly memberIds: readonly MemberId[] };

export type ClaimParse =
  | {
      readonly kind: 'ops';
      readonly ops: readonly ClaimOp[];
      /** Clauses that meant nothing to Trav and named nobody ("dinner", "lol"). */
      readonly noise: number;
      /** "dinner" / "lunch" / "drinks" when the words say what it was. */
      readonly occasion?: string;
      /**
       * T-585: who's in can't be settled from the words ("me and bob"). The
       * ops still apply; nothing may be logged until this is answered.
       */
      readonly rosterQuestion?: string;
      /** The words said who's in (even "everyone"): an answer to "who's in?". */
      readonly rosterPlaced?: true;
      /**
       * T-585 r1 #4: a claim question asked beside a stated roster ("me and
       * crowley, piotr had the fries"): the ops apply, the card asks this.
       */
      readonly question?: string;
    }
  | { readonly kind: 'question'; readonly question: string };

/** Ops that say something about lines (as opposed to who paid or who was there). */
export function hasItemInfo(ops: readonly ClaimOp[]): boolean {
  return ops.some(
    (o) =>
      o.op === 'claim' ||
      // "Crowley only had water" with no water line is an exclusion, not a claim
      (o.op === 'only' && o.lineIds.length > 0) ||
      o.op === 'no_drinks' ||
      o.op === 'rest' ||
      o.op === 'even',
  );
}

// ---------- people ----------

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const ME = /^(?:i|me|myself|mine|my|my own)$/;
const TABLE =
  /^(?:everyone|everybody|all of us|all|the table|the whole table|the group|us all|we all|the lot of us|all of them|everyone there)$/;
const COUNT = /^(?:the |all )?(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten) of us$/;
const PRONOUN = /^(?:he|she|they|him|her|them)$/;

type PeopleResult =
  | { readonly ok: true; readonly ref: PeopleRef }
  /** `minorFold`: T-729, a word that is an adult as written and a minor folded. */
  | { readonly ok: false; readonly what: string; readonly minorFold?: true };

function firstName(name: string): string {
  return normalizeWords(name).split(' ')[0] ?? '';
}

function resolvePeople(
  raw: string,
  ctx: ClaimContext,
  lastSubject: readonly MemberId[] | undefined,
  /** T-729: the people an item goes on ("zoe had the vermut"), not who paid or who was there. */
  item = false,
): PeopleResult {
  const s = raw
    .trim()
    .replace(/^(?:for|by|with|between|among)\s+/, '')
    .replace(/\s+(?:too|as well|both|each|together)$/, '')
    .trim();
  if (TABLE.test(s)) return { ok: true, ref: { kind: 'table' } };
  const count = COUNT.exec(s);
  if (count !== null) {
    const n = NUMBER_WORDS[count[1]!] ?? Number(count[1]);
    return n >= 1 ? { ok: true, ref: { kind: 'count', n } } : { ok: false, what: raw.trim() };
  }
  const parts = s
    .split(/\s*(?:,|&|\+|\band\b|\bplus\b)\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return { ok: false, what: raw.trim() };
  const ids: MemberId[] = [];
  for (const p0 of parts) {
    const p = p0.replace(/'s$/, '').replace(/^(?:the|my|our)\s+/, '');
    if (ME.test(p)) {
      ids.push(ctx.senderId);
      continue;
    }
    if (PRONOUN.test(p) && lastSubject !== undefined && lastSubject.length > 0) {
      ids.push(...lastSubject);
      continue;
    }
    const norm = normalizeWords(p);
    // round 1 review (T-701): a name as written wins over one that only matches
    // with accents folded ("jose" is Jose, not José, when both are here)
    const raw = p.trim().toLowerCase();
    const exact = ctx.members.filter(
      (m) =>
        m.displayName.trim().toLowerCase() === raw ||
        (m.displayName.trim().toLowerCase().split(/\s+/)[0] ?? '') === raw,
    );
    const folded = ctx.members.filter(
      (m) => normalizeWords(m.displayName) === norm || firstName(m.displayName) === norm,
    );
    const hit = exact.length > 0 ? exact : folded;
    if (hit.length !== 1) return { ok: false, what: p0 };
    // T-729: "zoe" written without an accent is Zoe as written and Zoë folded:
    // with a minor one of the two, an item is never put on either by guess
    if (
      item &&
      exact.length === 1 &&
      raw === foldAccents(raw) &&
      folded.some((m) => m.memberId !== hit[0]!.memberId) &&
      [hit[0]!, ...folded].some((m) => ctx.minorIds?.includes(m.memberId) === true)
    )
      return { ok: false, what: p0, minorFold: true };
    ids.push(hit[0]!.memberId);
  }
  return { ok: true, ref: { kind: 'members', ids: [...new Set(ids)] } };
}

/** Members a ref names right now (`undefined` for "the N of us" that doesn't fit). */
function membersOf(
  ref: PeopleRef,
  table: readonly MemberId[],
  named: readonly MemberId[],
): readonly MemberId[] | undefined {
  if (ref.kind === 'members') return ref.ids;
  if (ref.kind === 'table') return table;
  if (table.length === ref.n) return table;
  if (named.length === ref.n) return named;
  return undefined;
}

// ---------- clauses ----------

const FILLER = /^(?:and|also|plus|oh|ok|okay|so|then|btw|um|hey|yeah|lol)\s+/;
const OCCASION = /\b(dinner|lunch|breakfast|brunch|drinks|groceries|coffee|snacks|tapas)\b/;

/** Lowercase, curly quotes straight, "@trav" gone, "X's paying" → "X is paying" (possessive at the end stays). */
function prepare(text: string): string {
  return text
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/@trav\b|^\s*(?:hey\s+)?trav\b[,:]?/gi, ' ')
    .toLowerCase()
    .replace(/(\w)'s(?=\s+\S)/g, '$1 is')
    .replace(/\s+/g, ' ')
    .trim();
}

type Clause =
  | {
      readonly kind: 'ops';
      readonly ops: readonly ClaimOp[];
      readonly subject?: readonly MemberId[];
    }
  /** `minorFold`: the T-729 question, never handed to the roster reader (round 2). */
  | { readonly kind: 'question'; readonly question: string; readonly minorFold?: true }
  | { readonly kind: 'noise' }
  | { readonly kind: 'unknown' };

const EVEN =
  /^(?:just )?(?:split (?:it |everything |the whole thing |the bill )?(?:evenly|equally|even)|(?:an )?even split|split it|split evenly|split it all|split everything|evenly)$/;
const PAYER = [
  /^(.+?) paid(?: for (?:it|this|that|dinner|lunch|breakfast|brunch|drinks|everything|all of it|the (?:bill|check|meal|lot|whole thing)))?$/,
  /^paid by (.+)$/,
  /^(?:it is |it was )?on (.+)$/,
  /^(.+?) (?:got|covered|picked up) (?:it|this|the (?:bill|check|tab))$/,
];
const EXCLUDE = [
  /^(.+?) (?:is |was |are |were )?(?:paying|paid|pays|covering|covered|got|getting) (?:for )?(?:his|her|their|my) own(?: (?:stuff|food|meal|bit|part|share|thing))?$/,
  /^(.+?) (?:wasn't|was not|isn't|is not|weren't|were not|wasnt|isnt) (?:there|here|in|with us|at (?:dinner|lunch|breakfast|the table)|eating|having anything|on this one|in on (?:this|it|this one))$/,
  /^(.+?) (?:didn't|did not|didnt) (?:come|eat|eat anything|have anything|order anything|join)$/,
  /^(.+?) (?:is|was) out$/,
  /^(?:split (?:it )?)?(?:with |between |among )?(?:everyone|everybody|all of us) (?:but|except|minus|apart from|other than) (.+)$/,
  /^(?:not|without|except|minus|excluding|leave out|leave) (.+?)(?: out)?$/,
];
const INCLUDE = /^(.+?) (?:was|were|is) (?:there|in|with us)(?: too| as well)?$/;
const NO_DRINKS = [
  /^(.+?) (?:didn't|did not|didnt|don't|doesn't|wasn't|was not|isn't|is not|never) (?:drink|drinking|have (?:a |any )?drinks?|have any alcohol|drink anything|drinking tonight)$/,
  /^(?:no (?:drinks|alcohol) for|drinks without|drinks not) (.+)$/,
];
const ONLY = /^(.+?) (?:only|just) (?:had|got|ordered|ate|drank) (.+)$/;
const REST = [
  /^(?:everything else|the rest|rest|all the rest|everything else is|the rest is|everything else was|the rest was)\s+(?:was |is )?(?:split |shared )?(?:between |with |among |for |by |on )?(.+)$/,
  /^split the rest (?:between|with|among) (.+)$/,
];
const SPLIT_ITEM = /^split (?:the )?(.+?) (?:between|with|among) (.+)$/;
const SUBJECT_SPLIT =
  /^(.+?) (?:split|shared|share|splitting|sharing|went halves on|went halfs on) (.+?)(?: between (?:us|them|the two of us))?$/;
const HAD = /^(.+?) (?:had|got|ordered|ate|drank|took|grabbed) (.+)$/;
const WAS = /^(.+?) (?:was for|were for|is for|are for|was|were|is|are|for|on) (.+)$/;
const REST_WORDS = /^(?:everything|everything else|it all|all of it|the rest|rest|the lot)$/;
/** T-725: "<line>: <people>" ("vermut: crowley"). */
const COLON = /^([^:]*[a-z][^:]*?)\s*:\s*(?!\d)([^:]+)$/;

/** T-725: a clause of the "<line>: <people>" shape (the left side a line, or the rest). */
function colonClaim(c: string, ctx: ClaimContext): boolean {
  const m = COLON.exec(c);
  if (m === null) return false;
  const thing = m[1]!.trim();
  return REST_WORDS.test(thing) || matchLines(thing, ctx.lines).kind !== 'none';
}

function itemOps(itemPhrase: string, people: PeopleResult, ctx: ClaimContext): Clause {
  if (!people.ok)
    return people.minorFold === true
      ? { kind: 'question', question: genericQuestion(ctx), minorFold: true }
      : askWho(people.what, ctx);
  const phrase = itemPhrase.trim();
  if (REST_WORDS.test(phrase)) return { kind: 'ops', ops: [{ op: 'rest', people: people.ref }] };
  const m = matchLines(phrase, ctx.lines);
  if (m.kind === 'none')
    return {
      kind: 'question',
      question:
        ctx.neutralItems === true ? WHICH_LINE_NEUTRAL_TEXT : whichLineQuestion(phrase, ctx.lines),
    };
  if (m.kind === 'ambiguous')
    return {
      kind: 'question',
      question:
        ctx.neutralItems === true
          ? AMBIGUOUS_LINE_NEUTRAL_TEXT
          : ambiguousQuestion(phrase, m.lineIds, ctx.lines),
    };
  return { kind: 'ops', ops: [{ op: 'claim', lineIds: m.lineIds, people: people.ref }] };
}

function subjectOf(p: PeopleResult): readonly MemberId[] | undefined {
  return p.ok && p.ref.kind === 'members' ? p.ref.ids : undefined;
}

function parseClause(c: string, ctx: ClaimContext, last: readonly MemberId[] | undefined): Clause {
  const people = (s: string): PeopleResult => resolvePeople(s, ctx, last);
  /** T-729: people an item goes on. */
  const eaters = (s: string): PeopleResult => resolvePeople(s, ctx, last, true);
  const ids = (p: PeopleResult): readonly MemberId[] | undefined =>
    p.ok && p.ref.kind === 'members' ? p.ref.ids : undefined;

  if (EVEN.test(c)) return { kind: 'ops', ops: [{ op: 'even' }] };
  for (const re of NO_DRINKS) {
    const m = re.exec(c);
    if (m !== null) {
      const p = people(m[1]!);
      const who = ids(p);
      if (who === undefined) return askWho(m[1]!, ctx);
      return { kind: 'ops', ops: [{ op: 'no_drinks', memberIds: who }], subject: who };
    }
  }
  for (const re of EXCLUDE) {
    const m = re.exec(c);
    if (m !== null) {
      const p = people(m[1]!);
      const who = ids(p);
      if (who === undefined) {
        if (p.ok) break; // "everyone wasn't there" is not an exclusion
        return askWho(m[1]!, ctx);
      }
      return { kind: 'ops', ops: [{ op: 'exclude', memberIds: who }], subject: who };
    }
  }
  for (const re of PAYER) {
    const m = re.exec(c);
    if (m !== null) {
      const p = people(m[1]!);
      const who = ids(p);
      if (who !== undefined && who.length === 1)
        return { kind: 'ops', ops: [{ op: 'payer', memberId: who[0]! }], subject: who };
      if (!p.ok && re !== PAYER[2]) return askWho(m[1]!, ctx);
    }
  }
  {
    const m = INCLUDE.exec(c);
    if (m !== null) {
      const who = ids(people(m[1]!));
      if (who !== undefined)
        return { kind: 'ops', ops: [{ op: 'include', memberIds: who }], subject: who };
    }
  }
  {
    // T-725: "vermut: crowley", "the paella: dean and me" (a line, a colon, people)
    const m = COLON.exec(c);
    if (m !== null && colonClaim(c, ctx)) {
      const thing = m[1]!.trim();
      const rest = m[2]!.trim();
      {
        const p = /^(?:shared|for (?:the )?table)$/.test(rest)
          ? ({ ok: true, ref: { kind: 'table' } } as const)
          : eaters(rest);
        return itemOps(thing, p, ctx);
      }
    }
  }
  {
    const m = ONLY.exec(c);
    if (m !== null) {
      const p = eaters(m[1]!);
      const who = ids(p);
      if (who === undefined) return askWho(m[1]!, ctx);
      const lm = matchLines(m[2]!, ctx.lines);
      // "Crowley only had water" with no water on the receipt: Crowley had nothing on it.
      const lineIds = lm.kind === 'lines' ? lm.lineIds : [];
      if (lm.kind === 'ambiguous')
        return {
          kind: 'ops',
          ops: [{ op: 'only', memberIds: who, lineIds: lm.lineIds }],
          subject: who,
        };
      return { kind: 'ops', ops: [{ op: 'only', memberIds: who, lineIds }], subject: who };
    }
  }
  for (const re of REST) {
    const m = re.exec(c);
    if (m !== null) {
      const p = eaters(m[1]!);
      if (!p.ok) return askWho(m[1]!, ctx);
      return { kind: 'ops', ops: [{ op: 'rest', people: p.ref }] };
    }
  }
  {
    const m = SPLIT_ITEM.exec(c);
    if (m !== null) return itemOps(m[1]!, eaters(m[2]!), ctx);
  }
  {
    const m = SUBJECT_SPLIT.exec(c);
    if (m !== null) {
      const p = eaters(m[1]!);
      const out = itemOps(m[2]!, p, ctx);
      return out.kind === 'ops'
        ? { ...out, ...(subjectOf(p) !== undefined ? { subject: subjectOf(p)! } : {}) }
        : out;
    }
  }
  {
    const m = HAD.exec(c);
    if (m !== null) {
      const p = eaters(m[1]!);
      const out = itemOps(m[2]!, p, ctx);
      return out.kind === 'ops'
        ? { ...out, ...(subjectOf(p) !== undefined ? { subject: subjectOf(p)! } : {}) }
        : out;
    }
  }
  {
    const m = WAS.exec(c);
    if (m !== null) {
      const subject = m[1]!.trim();
      const rest = m[2]!.trim();
      // "the wine was mine", "the cava was the 3 of us", "the burrata was arjun's", "the wine was shared"
      const p = /^(?:shared|for (?:the )?table)$/.test(rest)
        ? ({ ok: true, ref: { kind: 'table' } } as const)
        : eaters(rest);
      return itemOps(subject, p, ctx);
    }
  }
  return { kind: 'unknown' };
}

/** A clause that names "i"/"me" or a member. */
function namesPerson(c: string, ctx: ClaimContext): boolean {
  const words = normalizeWords(c).split(' ');
  if (words.some((w) => w === 'i' || w === 'me' || w === 'my' || w === 'mine')) return true;
  return ctx.members.some((m) => words.includes(firstName(m.displayName)));
}

/** A clause that names nobody and no line is chatter ("dinner", "here's the receipt"). */
function namesSomething(c: string, ctx: ClaimContext): boolean {
  const words = normalizeWords(c).split(' ');
  if (words.some((w) => w === 'i' || w === 'me' || w === 'my' || w === 'mine')) return true;
  if (ctx.members.some((m) => words.includes(firstName(m.displayName)))) return true;
  return matchLines(c, ctx.lines).kind !== 'none' && words.length > 1;
}

function parseOne(c: string, ctx: ClaimContext, last: readonly MemberId[] | undefined): Clause {
  const direct = parseClause(c, ctx, last);
  if (direct.kind === 'ops') return direct;
  // "dean and i split the paella and arjun had the burrata": try each " and " split
  const ands = [...c.matchAll(/ and /g)].map((m) => m.index);
  for (const at of ands) {
    const left = parseClause(c.slice(0, at).trim(), ctx, last);
    if (left.kind !== 'ops') continue;
    const right = parseOne(c.slice(at + 5).trim(), ctx, left.subject ?? last);
    if (right.kind === 'ops')
      return {
        kind: 'ops',
        ops: [...left.ops, ...right.ops],
        ...(right.subject !== undefined || left.subject !== undefined
          ? { subject: right.subject ?? left.subject! }
          : {}),
      };
  }
  return direct;
}

/** "pints for me and crowley": a thing, then "for", then two or more people. */
const CAPTION_FOR = /^([a-z][a-z' -]*?) for (.+)$/;
const NOT_A_CAPTION_THING =
  /^(?:the|my|our|his|her|their|your|that|this|those|these)\b|\b(?:was|were|is|are|paid|split|shared|had|got|ordered)$/;
/** Words the claim grammar reads as a group of drink lines ("drinks", "the wine"). */
const DRINK_CATEGORY =
  /\b(?:drinks?|alcohol|booze|bar|wines?|vino|beers?|pints?|cocktails?|shots?)\b/;
/** Words the claim grammar reads as a group of lines ("drinks", "dessert"): always a claim. */
const CATEGORY_THING = new RegExp(
  `${DRINK_CATEGORY.source}|\\b(?:desserts?|food|meal|mains|tapas|plates|dishes)\\b`,
);

/**
 * Round 1 review (T-702 with T-629): "pints for me and crowley", "drinks for
 * …": a drink, or a group of drink lines, then "for" and people. The receipt
 * flow never reads such a clause as who's in when it names a minor.
 */
export function drinkForPeople(clause: string): boolean {
  const thing = captionForThing(clause);
  return thing !== undefined && (DRINK_CATEGORY.test(thing) || isDrinkLine(thing));
}

/** T-740: words with a drink in them ("rounds of cañas", "cañas on me", "drinks"). */
export function hasDrinkWord(words: string): boolean {
  return DRINK_CATEGORY.test(words) || isDrinkLine(words);
}

/** The "<thing>" of a "<thing> for <people>" clause, else `undefined`. */
export function captionForThing(clause: string): string | undefined {
  // any thing at all ("g&ts", "night out"): this reader fails closed
  return /^(.+?)\s+for\s+(.+)$/.exec(clause.trim().toLowerCase())?.[1]?.trim();
}

/** T-742: "<thing> for <people>", not "<thing> was for <people>" (a claim as stated). */
const FOR_SHAPE = /^(.+?)\s+for\s+(.+)$/;
const NOT_FOR_SHAPE = /\b(?:was|were|is|are)\s+for\b/;

/** A clause about the rest of the bill ("the rest for everyone", "rest split evenly"). */
const REST_CLAUSE = /^(?:the |all the )?rest\b|^everything(?: else)?\b|\beverything else\b/;

/**
 * T-702: in a caption, "<thing> for <two or more people>" is who's in on the
 * receipt, read by the roster reader, only when the thing is no line on the
 * receipt, no drink and no group of lines, and no other clause claims a line
 * or the rest (round 1 review). Anything else is a claim, as before: "vermut
 * for chase and piotr", "drinks for me and henry", "lemonade for lily and
 * dean". One person ("kebab for crowley", T-628) is left as it was.
 */
function captionFor(
  c: string,
  ctx: ClaimContext,
  last: readonly MemberId[] | undefined,
  others: readonly string[],
): boolean {
  if (ctx.caption !== true || ctx.roster === undefined) return false;
  const m = CAPTION_FOR.exec(c);
  if (m === null) return false;
  const thing = m[1]!.trim();
  if (NOT_A_CAPTION_THING.test(thing) || CATEGORY_THING.test(thing) || isDrinkLine(thing))
    return false;
  if (matchLines(thing, ctx.lines).kind !== 'none') return false;
  const p = resolvePeople(m[2]!, ctx, last);
  if (!p.ok || p.ref.kind !== 'members' || p.ref.ids.length < 2) return false;
  // another clause that claims a line or the rest keeps this one a claim too
  return !others.some((o) => {
    if (REST_CLAUSE.test(o)) return true;
    const r = parseOne(o, ctx, last);
    return (
      r.kind === 'ops' &&
      r.ops.some((op) => op.op === 'claim' || op.op === 'rest' || op.op === 'only')
    );
  });
}

/**
 * A member's words → claim ops, or the one question Trav needs answered.
 * Clauses that name nobody and no line are counted as `noise`.
 */
export function parseClaims(text: string, ctx: ClaimContext): ClaimParse {
  const prepared = prepare(text);
  const occasion = OCCASION.exec(prepared)?.[1];
  const clauses = prepared
    .split(/\s*(?:[,;.!?\n]+|\bthen\b)\s*/)
    .map((c) => {
      let x = c
        .trim()
        .replace(/["']+$/, '')
        .replace(/^["']+/, '');
      while (FILLER.test(x)) x = x.replace(FILLER, '');
      return x.trim();
    })
    .filter((c) => c.length > 0);
  const ops: ClaimOp[] = [];
  let last: readonly MemberId[] | undefined;
  /** Clauses the claim grammar couldn't place, in order (T-585: maybe who's in). */
  const leftover: { readonly c: string; readonly r: Clause }[] = [];
  /** T-740: the clauses the claim grammar placed (what a bare "for me and lily" is for). */
  const placed: string[] = [];
  for (const [i, c] of clauses.entries()) {
    if (
      captionFor(
        c,
        ctx,
        last,
        clauses.filter((_, j) => j !== i),
      )
    ) {
      // the claim reading stays, for when the roster reader won't take it (a drink
      // or a non-occasion for a minor: round 2 review), so it asks the same way
      leftover.push({ c, r: parseOne(c, ctx, last) });
      continue;
    }
    const r = parseOne(c, ctx, last);
    if (r.kind === 'ops') {
      // T-742: "gin tonics for me and crowley" names who's in on the thing
      const forShape = FOR_SHAPE.test(c) && !NOT_FOR_SHAPE.test(c);
      ops.push(
        ...r.ops.map((o) =>
          forShape && (o.op === 'claim' || o.op === 'rest') ? { ...o, forShape: true as const } : o,
        ),
      );
      placed.push(c);
      if (r.subject !== undefined) last = r.subject;
      continue;
    }
    leftover.push({ c, r });
  }
  let rosterQuestion: string | undefined;
  let consumed: readonly boolean[] = leftover.map(() => false);
  let rosterPlaced = false;
  // T-729 round 2: a name that is an adult as written and a minor folded is
  // asked, never read as who's in ("the vermut was for zoe" is not "just Zoe")
  const held = leftover.find((l) => l.r.kind === 'question' && l.r.minorFold === true);
  if (held?.r.kind === 'question') return { kind: 'question', question: held.r.question };
  // T-725 round 2: "<line>: <people>" is a claim; it never says who's in
  const rosterable = leftover.map((l, i) => ({ c: l.c, i })).filter(({ c }) => !colonClaim(c, ctx));
  if (ctx.roster !== undefined && rosterable.length > 0) {
    const payer = [...ops].reverse().find((o) => o.op === 'payer');
    const read = ctx.roster(
      rosterable.map((l) => l.c),
      payer?.op === 'payer' ? payer.memberId : ctx.senderId,
      placed,
    );
    /** The reader's per-clause answer, back on `leftover`'s indexes. */
    const back = (per: readonly boolean[]): boolean[] => {
      const out = leftover.map(() => false);
      rosterable.forEach(({ i }, j) => (out[i] = per[j] === true));
      return out;
    };
    if (read.kind === 'question') {
      // one question at a time, and this one blocks the 👍: the other clauses wait for the answer
      rosterQuestion = read.question;
      consumed = back(read.consumed);
    } else if (read.kind === 'refused') {
      consumed = back(read.consumed);
    } else if (read.kind === 'ops') {
      ops.unshift(...read.ops);
      consumed = back(read.consumed);
      rosterPlaced = true;
    }
  }
  let noise = 0;
  /** A claim question beside a stated roster: the roster still applies (T-585 r1 #4). */
  let question: string | undefined;
  for (const [i, { c, r }] of leftover.entries()) {
    if (consumed[i] === true) continue;
    // the roster question blocks the 👍; other clauses are counted, not asked about
    if (rosterQuestion !== undefined) {
      noise += 1;
      continue;
    }
    if (r.kind === 'question') {
      if (!rosterPlaced) return r;
      question ??= r.question;
      continue;
    }
    // once the words said who's in, a clause naming nobody ("conch corner lunch",
    // which matches a line) is what it was, not a claim to ask about
    const chatter = rosterPlaced && !namesPerson(c, ctx);
    if (!chatter && namesSomething(c, ctx)) {
      if (!rosterPlaced) return { kind: 'question', question: genericQuestion(ctx) };
      question ??= genericQuestion(ctx);
      continue;
    }
    noise += 1;
  }
  return {
    kind: 'ops',
    ops,
    noise,
    ...(occasion !== undefined ? { occasion } : {}),
    ...(rosterQuestion !== undefined ? { rosterQuestion } : {}),
    ...(rosterPlaced ? { rosterPlaced: true } : {}),
    ...(question !== undefined ? { question } : {}),
  };
}

// ---------- questions (VOICE §4.11: one question, the last line) ----------

/** T-589: no member's name in it (an example name from another trip read as a stranger). */
export const GENERIC_QUESTION =
  'didn\'t catch that one. who had what? like "i had the burrata, the fries were for everyone"';

/**
 * T-589: the same question with a name from this chat in the example, never
 * one from another trip. No name to use: the example has no name in it.
 */
export function genericQuestion(ctx: Pick<ClaimContext, 'exampleName'>): string {
  const name = ctx.exampleName?.trim().toLowerCase();
  if (name === undefined || name.length === 0) return GENERIC_QUESTION;
  return `didn't catch that one. who had what? like "${name} had the burrata, the fries were mine"`;
}

function quoted(s: string): string {
  const t = s.replace(/["\n]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 30 ? `${t.slice(0, 30).trim()}…` : t;
}

/**
 * T-660: a figure ("5", "€5", "8pm", "2") is never a person: "tip was €5",
 * "2 for 1" and "table for 2" are not asked about as who's "€5".
 */
const FIGURE =
  /^(?:[€$£]\s?)?\d+(?:[.,:]\d+)*\s?(?:€|\$|£|eur|euros?|usd|dollars?|bucks|quid|pm|am|ish|k)?$/;

export function isFigure(what: string): boolean {
  return FIGURE.test(what.trim().toLowerCase().replace(/\s+/g, ' '));
}

/**
 * The who's-"X" question, or nothing to ask when X is a figure (T-660).
 * T-726: where a minor reads it (family mode, or ages unconfirmed), X is
 * quoted only when it is one plain word that is no drink, no line on the
 * receipt and no member's name ("bob"); anything else ("caña", "zoe" for
 * Zoe and Zoë, "crowley for the pints") gets the neutral who-had-what line.
 */
function askWho(what: string, ctx: ClaimContext): Clause {
  if (isFigure(what)) return { kind: 'unknown' };
  const restricted = ctx.neutralItems === true || (ctx.minorIds?.length ?? 0) > 0;
  return {
    kind: 'question',
    question: restricted && !quotable(what, ctx) ? genericQuestion(ctx) : whoQuestion(what),
  };
}

/** T-726: a word a who's-"X" question may quote where a minor reads it. */
function quotable(what: string, ctx: ClaimContext): boolean {
  const w = what.trim().toLowerCase();
  if (!/^\p{L}[\p{L}'-]*$/u.test(w)) return false;
  if (CATEGORY_THING.test(w) || isDrinkLine(w) || matchLines(w, ctx.lines).kind !== 'none')
    return false;
  const norm = normalizeWords(w.replace(/'s$/, ''));
  return !ctx.members.some(
    (m) => normalizeWords(m.displayName) === norm || firstName(m.displayName) === norm,
  );
}

function whoQuestion(what: string): string {
  return `who's "${quoted(what)}"? name them and i'll fix the split`;
}

function labelsOf(ids: readonly string[], lines: readonly LineItem[]): string[] {
  return ids.map((id) => lines.find((l) => l.lineId === id)?.label ?? id);
}

/**
 * T-727: a claim Trav turned down (a drink on a minor, T-629, T-720): it
 * changed nothing. No item, no name, and no claim that the line didn't match.
 */
export const REFUSED_CLAIM_NEUTRAL_TEXT =
  "that one can't go on the tab that way. who had what, the way it's printed there?";

/** T-290 r2 #1: "which line is …? i've got …" in a family-mode group, naming nothing. */
export const WHICH_LINE_NEUTRAL_TEXT =
  "couldn't match that to a line on the receipt. who had what, the way it's printed there?";
/** T-290 r2 #1: "… could be X or Y. which one?" in a family-mode group, naming nothing. */
export const AMBIGUOUS_LINE_NEUTRAL_TEXT =
  "that could be more than one line on the receipt. which one, the way it's printed there?";

function whichLineQuestion(phrase: string, lines: readonly LineItem[]): string {
  const items = lines.filter((l) => l.kind === 'item').map((l) => l.label);
  const shown = items.slice(0, 4).join(', ');
  const more = items.length > 4 ? ', …' : '';
  return `which line is "${quoted(phrase)}"? i've got ${shown}${more}`;
}

function ambiguousQuestion(
  phrase: string,
  ids: readonly string[],
  lines: readonly LineItem[],
): string {
  const ls = labelsOf(ids, lines).slice(0, 3);
  return `"${quoted(phrase)}" could be ${ls.join(' or ')}. which one?`;
}

// ---------- state → split ----------

export interface ClaimState {
  readonly payer: MemberId;
  /** Who's in by default (the plan's roster, else everyone), minus exclusions. */
  readonly table: readonly MemberId[];
  readonly excluded: readonly MemberId[];
  /** Explicit claims per line id. */
  readonly claims: Readonly<Record<string, readonly MemberId[]>>;
  /** Per-member restriction: only these lines, or no alcoholic lines. */
  readonly allowed: Readonly<Record<string, readonly string[] | 'no_drinks'>>;
  /** "everything else was dean and me". */
  readonly rest?: readonly MemberId[];
  /** True once any words said something about lines (claims, "didn't drink", "split evenly"). */
  readonly itemInfo: boolean;
}

export function initialClaimState(payer: MemberId, table: readonly MemberId[]): ClaimState {
  return { payer, table: [...table], excluded: [], claims: {}, allowed: {}, itemInfo: false };
}

function without<T>(xs: readonly T[], drop: readonly T[]): T[] {
  return xs.filter((x) => !drop.includes(x));
}

function inOrder(ids: Iterable<MemberId>, order: readonly MemberId[]): MemberId[] {
  const set = new Set(ids);
  return order.filter((id) => set.has(id));
}

/** Named members in a message (for "the 3 of us" when the table doesn't fit). */
function namedIn(ops: readonly ClaimOp[]): MemberId[] {
  const out: MemberId[] = [];
  for (const o of ops) {
    if (o.op === 'claim' && o.people.kind === 'members') out.push(...o.people.ids);
    if (o.op === 'rest' && o.people.kind === 'members') out.push(...o.people.ids);
    if (o.op === 'only' || o.op === 'no_drinks' || o.op === 'include') out.push(...o.memberIds);
  }
  return [...new Set(out)];
}

export type ApplyResult =
  | {
      readonly kind: 'state';
      readonly state: ClaimState;
      /** T-629: a claim `refuse` turned down; it changed nothing. */
      readonly refused?: true;
    }
  | { readonly kind: 'question'; readonly question: string };

/**
 * T-629: a claim the caller won't take ("the vermut was for everyone" with a
 * minor at the table): given who it resolved to and the lines, true ⇒ the op
 * is skipped and the result says so.
 */
export type ClaimRefusal = (
  who: readonly MemberId[],
  target:
    | { readonly lineIds: readonly string[] }
    /** T-720: a rest claim: every line but these (the ones already claimed). */
    | { readonly restExcept: readonly string[] },
  /** T-742: the op turned down (its `forShape` says how it was said). */
  op: Extract<ClaimOp, { op: 'claim' | 'rest' }>,
) => boolean;

/** Applies one message's ops, in order, to the receipt's claim state. */
export function applyClaims(
  state: ClaimState,
  ops: readonly ClaimOp[],
  order: readonly MemberId[],
  refuse?: ClaimRefusal,
): ApplyResult {
  let refused = false;
  let s: ClaimState = state;
  const named = namedIn(ops);
  const resolve = (ref: PeopleRef): readonly MemberId[] | undefined =>
    membersOf(ref, s.table, inOrder(named, order));
  for (const o of ops) {
    switch (o.op) {
      case 'payer':
        s = { ...s, payer: o.memberId };
        break;
      case 'exclude': {
        const claims: Record<string, readonly MemberId[]> = {};
        for (const [k, v] of Object.entries(s.claims)) claims[k] = without(v, o.memberIds);
        s = {
          ...s,
          table: without(s.table, o.memberIds),
          excluded: [...new Set([...s.excluded, ...o.memberIds])],
          claims,
          ...(s.rest !== undefined ? { rest: without(s.rest, o.memberIds) } : {}),
        };
        break;
      }
      case 'include': {
        // "crowley was there" undoes "crowley only had water" (a line-less `only`) too
        const allowed = Object.fromEntries(
          Object.entries(s.allowed).filter(([m]) => !o.memberIds.includes(m)),
        );
        s = {
          ...s,
          allowed,
          table: inOrder([...s.table, ...o.memberIds], order),
          excluded: without(s.excluded, o.memberIds),
        };
        break;
      }
      case 'claim': {
        const who = resolve(o.people);
        if (who === undefined || who.length === 0)
          return { kind: 'question', question: countQuestion(o.people) };
        if (refuse?.(who, { lineIds: o.lineIds }, o) === true) {
          refused = true;
          break;
        }
        const claims = { ...s.claims };
        for (const id of o.lineIds) claims[id] = inOrder(who, order);
        s = { ...s, claims, excluded: without(s.excluded, who), itemInfo: true };
        break;
      }
      case 'only': {
        const allowed = { ...s.allowed };
        for (const m of o.memberIds) allowed[m] = o.lineIds;
        s = { ...s, allowed, itemInfo: s.itemInfo || o.lineIds.length > 0 };
        if (o.lineIds.length === 0) {
          s = {
            ...s,
            table: without(s.table, o.memberIds),
            excluded: [...new Set([...s.excluded, ...o.memberIds])],
          };
        }
        break;
      }
      case 'no_drinks': {
        const allowed = { ...s.allowed };
        for (const m of o.memberIds) allowed[m] = 'no_drinks';
        s = { ...s, allowed, itemInfo: true };
        break;
      }
      case 'rest': {
        const who = resolve(o.people);
        if (who === undefined || who.length === 0)
          return { kind: 'question', question: countQuestion(o.people) };
        const claimed = Object.entries(s.claims)
          .filter(([, v]) => v.length > 0)
          .map(([k]) => k);
        if (refuse?.(who, { restExcept: claimed }, o) === true) {
          refused = true;
          break;
        }
        s = { ...s, rest: inOrder(who, order), excluded: without(s.excluded, who), itemInfo: true };
        break;
      }
      case 'table': {
        const table = inOrder(o.memberIds, order);
        s = { ...s, table, excluded: without(s.excluded, table) };
        break;
      }
      case 'even': {
        const { rest: _rest, ...base } = s;
        void _rest;
        s = { ...base, claims: {}, allowed: {}, itemInfo: true };
        break;
      }
    }
  }
  return { kind: 'state', state: s, ...(refused ? { refused: true as const } : {}) };
}

function countQuestion(ref: PeopleRef): string {
  return ref.kind === 'count'
    ? `which ${String(ref.n)}? name them and i'll fix the split`
    : 'who was in on that one?';
}

export interface BuiltSplit {
  readonly split: Extract<SplitSpec, { method: 'itemized' }>;
  /** Who's in, group order. */
  readonly participants: readonly MemberId[];
}

/**
 * The itemized split for the current state. `undefined` when nobody is left
 * (every member excluded): Trav asks who's in instead.
 */
export function buildSplit(
  state: ClaimState,
  lines: readonly LineItem[],
  order: readonly MemberId[],
): BuiltSplit | undefined {
  const claimants = Object.entries(state.claims)
    .filter(([id]) => lines.some((l) => l.lineId === id))
    .flatMap(([, v]) => v);
  const participants = inOrder(
    [...state.table, ...claimants, ...(state.rest ?? [])].filter(
      (id) => !state.excluded.includes(id) || claimants.includes(id),
    ),
    order,
  );
  if (participants.length === 0) return undefined;
  const may = (m: MemberId, line: LineItem): boolean => {
    const a = state.allowed[m];
    if (a === undefined) return true;
    if (a === 'no_drinks') return !isDrinkLine(line.label);
    return a.includes(line.lineId);
  };
  const lineItems: LineItem[] = lines.map((line) => {
    if (line.kind !== 'item') return { ...line, claimedBy: [] };
    const explicit = state.claims[line.lineId];
    if (explicit !== undefined && explicit.length > 0) {
      return {
        ...line,
        claimedBy: inOrder(
          explicit.filter((m) => participants.includes(m)),
          order,
        ),
      };
    }
    const base = state.rest !== undefined && state.rest.length > 0 ? state.rest : participants;
    let who = base.filter((m) => participants.includes(m) && may(m, line));
    if (who.length === 0) who = base.filter((m) => participants.includes(m));
    if (who.length === 0) who = participants;
    const all = who.length === participants.length;
    return { ...line, claimedBy: all ? [] : inOrder(who, order) };
  });
  // Someone who may have nothing on the receipt is not in the split at all.
  const eaters = new Set<MemberId>();
  for (const l of lineItems) {
    if (l.kind !== 'item') continue;
    for (const m of l.claimedBy.length > 0 ? l.claimedBy : participants) eaters.add(m);
  }
  // (When anyone is dropped here, no line is unclaimed: an unclaimed line
  // would have made every participant an eater.)
  const finalParticipants = participants.filter((m) => eaters.has(m));
  if (finalParticipants.length === 0) return undefined;
  return {
    split: { method: 'itemized', participants: finalParticipants, lineItems },
    participants: finalParticipants,
  };
}
