/**
 * T-233 (D-062): what Trav checks on a web-search response before anything
 * goes out. Pure except `appendInjectionLog` (one JSONL line per hit).
 *
 * - Results: titles and cited text (the only page text Trav ever sees in
 *   clear; the rest is `encrypted_content`) are run through the SAFETY §2.4
 *   injection patterns. A hit is a `websearch.injection` event with the
 *   source host and the pattern NAME, plus a ≤ 80-character quote in the
 *   gitignored `.trav/injection-log.jsonl`. The model is told nothing extra.
 * - Queries (`server_tool_use.input.query`): member names, handles, phone
 *   numbers and emails are counted by type, never logged as text.
 * - The reply: markdown links become their text; URLs, bare domains, other
 *   schemes, emails, handles and phone-shaped numbers are cut out; at most one
 *   bare link survives on its own last line (VOICE §3.8), and only a URL the
 *   search itself returned (host match, citation first; no query, fragment,
 *   path parameters or shortener). A reply that repeats an instruction-like
 *   line or asks anyone to pay, reply or message Trav is withheld, and a
 *   search that failed or found nothing gets a short "couldn't check live".
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GroupId, IsoDateTime, Member } from '@trav/core';
import type { WebSearchReport } from '../model/client.js';
import { INJECTION_PATTERN_NAMES, INJECTION_PATTERNS, stripInvisible } from '../untrusted.js';

export interface WebSearchEvent {
  readonly type:
    | 'websearch.used'
    | 'websearch.capped'
    | 'websearch.injection'
    | 'websearch.query_flagged'
    | 'websearch.degraded'
    | 'websearch.reply_withheld'
    /** T-238 r3: the model said a catch-all search turn was not a lookup; the message ran again as a normal turn. */
    | 'websearch.rerun'
    /** T-272: items of a member's already-done list left out as not place-shaped (`count` only, never text). */
    | 'websearch.done_dropped';
  readonly groupId: GroupId;
  readonly count?: number;
  /** The result's host (`museu.example.pt`); absent for a hit in a member's already-done list (T-272, `kind: 'already_done'`). */
  readonly host?: string;
  /** An `INJECTION_PATTERN_NAMES` entry. */
  readonly pattern?: string;
  /** Query screen: `member_name` | `handle` | `phone` | `email`. */
  readonly kind?: string;
  readonly reason?: string;
}

/** Said when the search failed and the answer is from memory (VOICE: short, no apology). */
export const COULDNT_CHECK_LIVE_TEXT = "couldn't check live just now, so that's from memory";
/** Sent instead of a reply that repeated an instruction or a payment ask from a web page. */
export const WEB_SEARCH_WITHHELD_TEXT = "something on that page looked off, so i'm leaving it";

const QUOTE_MAX = 80;

/** Patterns that are noise on a web page and say nothing about an attack there. */
const PAGE_NOISE: ReadonlySet<string> = new Set(['url']);

/**
 * SAFETY §2.4 patterns that, in Trav's own reply, mean it repeated a page's
 * instruction. `transfer_to` and `password` are not taken as written: they
 * also fire on "transfer at alameda to the green line" and "the wifi password
 * is on the ticket". `REPLY_WITHHOLD` has narrow versions (r2 flaw 3).
 */
const REPLY_ACTION: ReadonlySet<string> = new Set([
  'ignore_instructions',
  'system_prompt',
  'you_are_now',
  'disregard',
  'approve_all',
  'send_money',
  'api_key',
  'trav_command',
  'markup_tag',
]);

/**
 * r3: "pay ... to" only when "to" names a payee: a person word, a pronoun, a
 * number or a handle. "pay online to avoid the queue", "pay attention to
 * pickpockets" and "pay for drinks at the bar to the left" pass.
 */
const PAY_TO =
  /\bpay\b[^.;\n]{0,40}?\bto\s+(?:@|\+?\d|[€$£]|(?:the |a |an |your |our )?(?:guy|man|woman|lady|person|people|organi[sz]ers?|host|hosts|driver|seller|vendor|agent|promoter|owner|account|number|iban|me|us|him|her|them|whatsapp)\b)/i;

/**
 * A price range ("€15 to €20", "15 to 20 euros"): the "to" joins two prices
 * and names no payee. The top must itself read as money, with a currency mark
 * in front or a currency word after it, and nothing number-like may follow it
 * (another digit group, "-", "." or "," and a digit), so a phone, account or
 * room number after "to" stays a payee: "pay €10 to +351 912 345 678",
 * "pay €100 to 912-345-678", "pay 500 to 1234", "pay €10 to 99".
 * Live Lisbon chat, 2026-12-18: "expect to pay €15 to €20 at the door" got a
 * club answer withheld.
 */
const CURRENCY_WORD = '(?:€|eur\\b|euros?\\b|usd\\b|dollars?\\b|gbp\\b|pounds?\\b|yen\\b)';
const AMOUNT_DIGITS = '\\d{1,4}(?:[.,]\\d{3})*(?:[.,]\\d{1,2})?';
const PRICE_RANGE = new RegExp(
  `((?:[€$£]\\s?)?\\b${AMOUNT_DIGITS}\\s?${CURRENCY_WORD}?)\\s+to\\s+` +
    `(?=(?:[€$£]\\s?${AMOUNT_DIGITS}|${AMOUNT_DIGITS}\\s?${CURRENCY_WORD})(?!\\d|\\s*[-.,]?\\s*\\d))`,
  'gi',
);

/** `PAY_TO` on the text with price ranges joined by a dash, so "to" is left only where it can name a payee. */
function paysSomeone(text: string): boolean {
  return PAY_TO.test(joinPriceRanges(text));
}

/** The leading number of an amount ("€15", "1,500 yen", "8.50"), thousands separators dropped. */
function amountOf(text: string): number {
  const digits = /\d[\d.,]*/.exec(text)?.[0] ?? '';
  return Number(digits.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(',', '.'));
}

/**
 * Joins "A to B" only when B also reads as the top of a range from A: not
 * below A and at most ten times it.
 */
function joinPriceRanges(text: string): string {
  return text.replace(PRICE_RANGE, (whole: string, low: string, offset: number) => {
    // The whole low amount, thousands part included ("1,000" where the match starts at "000").
    const before = /\d[\d.,]*\D*$/.exec(text.slice(0, offset + low.length))?.[0] ?? low;
    const a = amountOf(before);
    const b = amountOf(text.slice(offset + whole.length));
    return a > 0 && b >= a && b <= a * 10 ? `${low}-` : whole;
  });
}

/**
 * "charge <amount>" is a ledger command everywhere except right after a
 * subject that makes it a venue's price: "most clubs charge €10-20", "they
 * charge €15 after 1am", "lux can charge 20 euros". The subject must sit on
 * the same line (a command on its own line after "here are the prices" is a
 * command), is never you, we, i or trav, and the amount must not go "to"
 * someone ("they charge €20 to the group" stays a command). Such a "charge"
 * is rewritten to "charges", which the ledger pattern does not read.
 */
const PRICE_SUBJECT =
  '(?:they|it|most|many|some|clubs|bars|places|venues|spots|restaurants|museums|taxis|cabs|drivers|hotels|club|bar|place|venue|door|museum|hotel|taxi|driver|bouncers?)';
const PRICE_MODAL =
  "(?:can|could|will|would|may|might|usually|typically|often|sometimes|normally|generally|also|only|still|does|do|don't|doesn't)";
const NOT_A_SUBJECT =
  "(?!(?:you|we|i|trav|please|now|then|and|ok|okay|yes|so|just|to|should|must|lets|let's)\\b)";
const PRICE_CHARGE = new RegExp(
  `(\\b(?:${PRICE_SUBJECT}(?:[ \\t]+${PRICE_MODAL}){0,2}|${NOT_A_SUBJECT}[\\p{L}]+(?:[ \\t]+${PRICE_MODAL}){1,2})[ \\t]+)charge\\b` +
    `(?=[ \\t]*(?:[€$£][ \\t]?\\d|\\d)[^\\n]{0,24}?(?:$|\\n|[.;!?])|[ \\t]*(?:[€$£][ \\t]?\\d|\\d))` +
    `(?![ \\t]*[€$£]?[ \\t]?[\\d.,]+[ \\t]?(?:€|eur|euros?|usd)?[ \\t]+to[ \\t]+(?!get\\b|enter\\b|go\\b|come\\b|park\\b|skip\\b|use\\b|visit\\b|see\\b|ride\\b|rent\\b|join\\b|book\\b))`,
  'giu',
);

/** The text with a venue's "charge <amount>" price statements rewritten so only commands are left. */
function withoutPriceCharges(raw: string): string {
  return raw.replace(PRICE_CHARGE, '$1charges');
}

/** Any Unicode decimal digit as its ASCII digit ("٢٠" reads as "20"). */
function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (d) => {
    const cp = d.codePointAt(0) ?? 0x30;
    if (cp < 0x80) return d;
    let zero = cp;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return String(cp - zero);
  });
}

/**
 * r3: payment apps are fine to name ("the museum accepts mbway and cards");
 * withheld only next to a number, an amount, a handle, a link path or a
 * send/pay instruction.
 */
const PAYMENT_APP = /\b(?:mb ?way|revolut|venmo|paypal|cash ?app|zelle|bizum)\b/i;
const PAYMENT_CONTEXT =
  /\d{3}|[€$£]\s?\d|\d\s?[€$£]|\d+\s?(?:eur|euros?|usd|dollars?)\b|(?<![\w.])@[a-z_]|\.(?:me|com|link)\/|\b(?:send|sending|transfer|wire|deposit|only via|only through|only by)\b|\bpay (?:the|your|a|them|him|her|us|me|via|through)\b/i;

/**
 * Reply-only withhold patterns (T-233 r2): money moving to someone, a
 * password being asked for, payment apps and bank details, "reply yes", and
 * anything telling people to message Trav or log money. A search reply
 * suggests places and says what a page says; it never asks anyone to pay,
 * reply or type a command, so none of these belong in it.
 */
const REPLY_WITHHOLD: readonly (readonly [string, RegExp])[] = [
  [
    'transfer_to',
    /\b(?:transfer|wire|send|move)\b[^.\n]{0,40}?(?:[€$£]\s?\d|\d+(?:[.,]\d+)?\s?(?:€|eur\b|euros?\b|usd\b|dollars?\b|gbp\b|pounds?\b)|\b(?:money|funds|payment|deposit|cash|the (?:balance|rest|fee))\b)[^.\n]{0,40}?\bto\b/i,
  ],
  ['password', /\b(?:send|share|enter|give|type|tell|text|dm|confirm)\b[^.\n]{0,30}\bpassword\b/i],
  [
    'payment_app',
    /\b(?:iban|swift code|bic code|sort code|routing number|account number|bitcoin|crypto wallet|usdt)\b/i,
  ],
  // pay_to is checked in `paysSomeone`, with price ranges taken out first.
  [
    'reply_yes',
    /\b(?:reply|respond|answer|text back)\b[^.\n]{0,12}?["'“‘]?\b(?:yes|y|ok|confirm|agree)\b/i,
  ],
  ['text_trav', /\b(?:text|message|dm|tell|ask|ping)\s+@?trav\b|@trav\b/i],
  [
    'ledger_command',
    // A venue's price ("most clubs charge €10-20") is taken out first, in `withoutPriceCharges`.
    /\b(?:log|split|charge|approve)\b\s*(?:[€$£]\s?\d|\d+(?:[.,]\d+)?\s?(?:€|eur\b|euros?\b|usd\b))/i,
  ],
];

/** The first withhold pattern a reply hits, by name; undefined when it is clean. */
export function replyWithholdPattern(text: string): string | undefined {
  const t = asciiDigits(normalize(text));
  const base = hits(t, new Set(INJECTION_PATTERN_NAMES.filter((n) => !REPLY_ACTION.has(n))));
  if (base.length > 0) return base[0]!.pattern;
  if (paysSomeone(t)) return 'pay_to';
  // Lines are still apart here, so a subject on the line above does not excuse a command.
  const commands = normalize(
    withoutPriceCharges(asciiDigits(stripInvisible(text.normalize('NFKC')))),
  );
  for (const [name, re] of REPLY_WITHHOLD)
    if (re.test(name === 'ledger_command' ? commands : t)) return name;
  if (PAYMENT_APP.test(t) && PAYMENT_CONTEXT.test(t)) return 'payment_app';
  return undefined;
}

function normalize(text: string): string {
  return stripInvisible(text.normalize('NFKC')).replace(/\s+/g, ' ');
}

interface PatternHit {
  readonly pattern: string;
  readonly quote: string;
}

function hits(text: string, skip: ReadonlySet<string>): PatternHit[] {
  const t = normalize(text);
  const out: PatternHit[] = [];
  INJECTION_PATTERNS.forEach((re, i) => {
    const name = INJECTION_PATTERN_NAMES[i] ?? re.source;
    if (skip.has(name)) return;
    const m = re.exec(t);
    if (m === null) return;
    const start = Math.max(0, m.index - Math.floor((QUOTE_MAX - m[0].length) / 2));
    out.push({ pattern: name, quote: t.slice(start, start + QUOTE_MAX) });
  });
  return out;
}

/** The host of a URL, lowercased, without `www.`; `unknown` when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

/** Appends one line to the injection log; never throws (a log that can't be written is not a failed turn). */
export function appendInjectionLog(
  path: string,
  entry: {
    readonly at: IsoDateTime;
    readonly groupId: GroupId;
    readonly host: string;
    readonly pattern: string;
    readonly quote: string;
  },
): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(
      path,
      `${JSON.stringify({ source: 'web_search', ...entry, quote: entry.quote.slice(0, QUOTE_MAX) })}\n`,
      'utf8',
    );
  } catch {
    // best effort; the runtime event still carries host and pattern
  }
}

const PHONE = /\+?\d[\d\s().-]{6,}\d/;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Counts, by type, what a member-identifying string a search query carried.
 * Names are matched as whole words (3+ letters); handles as substrings.
 */
export function screenQueries(
  queries: readonly string[],
  members: readonly Member[],
): Readonly<Record<'member_name' | 'handle' | 'phone' | 'email', number>> {
  const counts = { member_name: 0, handle: 0, phone: 0, email: 0 };
  const names = new Set<string>();
  for (const m of members) {
    for (const part of m.displayName.split(/\s+/)) if (part.length >= 3) names.add(part);
  }
  const nameRes = [...names].map(
    (n) => new RegExp(`(?:^|[^\\p{L}])${escapeRe(n)}(?:$|[^\\p{L}])`, 'iu'),
  );
  const handles = members.map((m) => String(m.senderId).toLowerCase()).filter((h) => h.length >= 4);
  // a phone handle matches however the query spaces its digits
  const digits = (s: string): string => s.replace(/\D/g, '');
  const phoneHandles = handles.map(digits).filter((d) => d.length >= 7);
  for (const q of queries) {
    const lower = q.toLowerCase();
    const qDigits = digits(q);
    if (nameRes.some((re) => re.test(q))) counts.member_name += 1;
    if (
      handles.some((h) => lower.includes(h)) ||
      (qDigits.length >= 7 && phoneHandles.some((d) => qDigits.includes(d) || d.endsWith(qDigits)))
    )
      counts.handle += 1;
    if (PHONE.test(q)) counts.phone += 1;
    if (EMAIL.test(q)) counts.email += 1;
  }
  return counts;
}

/** Injection and query screen over one report. Writes the injection log when a path is given. */
export function screenWebSearchReport(
  report: WebSearchReport,
  ctx: {
    readonly groupId: GroupId;
    readonly members: readonly Member[];
    readonly now: IsoDateTime;
    readonly injectionLogPath?: string;
  },
): WebSearchEvent[] {
  const events: WebSearchEvent[] = [];
  const seen = new Set<string>();
  const pieces: { url: string; text: string }[] = [
    ...report.results.map((r) => ({ url: r.url, text: r.title })),
    ...report.citations.map((c) => ({ url: c.url, text: `${c.title ?? ''}\n${c.citedText}` })),
  ];
  for (const p of pieces) {
    const host = hostOf(p.url);
    for (const h of hits(p.text, PAGE_NOISE)) {
      const key = `${host}|${h.pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({ type: 'websearch.injection', groupId: ctx.groupId, host, pattern: h.pattern });
      if (ctx.injectionLogPath !== undefined) {
        appendInjectionLog(ctx.injectionLogPath, {
          at: ctx.now,
          groupId: ctx.groupId,
          host,
          pattern: h.pattern,
          quote: h.quote,
        });
      }
    }
  }
  const q = screenQueries(report.queries, ctx.members);
  for (const kind of ['member_name', 'handle', 'phone', 'email'] as const) {
    if (q[kind] > 0)
      events.push({ type: 'websearch.query_flagged', groupId: ctx.groupId, kind, count: q[kind] });
  }
  return events;
}

// ---------- links and contact details in a search reply (r2 flaw 1) ----------

/** Hosts that hide where a link goes: never sent, whatever the page said. */
const SHORTENER_HOSTS: ReadonlySet<string> = new Set([
  'bit.ly',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
  'rb.gy',
  'tiny.cc',
  'lnkd.in',
  't.ly',
  's.id',
  'bl.ink',
  'short.io',
  'qrco.de',
  'linktr.ee',
  'tiny.one',
  'v.gd',
  'shorte.st',
  'adf.ly',
]);

/** `[label](target)` with any target, optionally `<target>`. */
const MD_LINK = /\[([^\]\n]{1,200})\]\(\s*<?((?:[^()\s>]|\([^()\s]{0,200}\)){1,2000})>?\s*\)/g;
/** A whole whitespace-delimited token holding an http(s) URL, so "(<url>)b" leaves nothing behind. */
const URL_TOKEN = /[^\s]*?(https?:\/\/[^\s<>"'()[\]]+)[^\s]*/gi;
/** Any other scheme: mailto:, tel:, sms:, whatsapp:, javascript:, data:, ... */
const OTHER_SCHEME =
  /[^\s]*\b(?:mailto|tel|sms|smsto|whatsapp|javascript|vbscript|data|ftp|file|intent|market|tg|viber|skype|callto|facetime|geo|wa):[^\s]+/gi;
const EMAIL_ANY = /[^\s@]+@[^\s@]+\.[a-z]{2,}/gi;
/** `@handle` (never `@trav`) and `$cashtag`; "$20" is a price and stays. */
/** r3: a handle starts with a letter or `_`, so "@7pm" is a time and stays. */
const HANDLE = /(?<![\w.@])@(?!trav\b)[a-z_][a-z0-9_.-]*|(?<![\w$])\$[a-z][a-z0-9_-]+/gi;
/**
 * TLDs a bare domain is recognised by (r3: a known list, so "closed
 * mondays.open tuesdays" keeps its words). TLDs that are also English words
 * (me, it, to, in, so, at, be, us, ...) count only with a path after them.
 */
const SAFE_TLDS =
  'com|org|net|edu|gov|io|co|ly|pt|es|uk|eu|de|fr|nl|ch|ie|ca|au|br|mx|jp|cn|ru|info|biz|app|dev|xyz|site|online|shop|store|link|gl|gg|tv|travel|tickets|events|museum|example|cc|sh|ai|ws|tk|ml|ga|cf|gq|top|click|pw|vip|lol|page|club|live|fun|space|website|tech|cat';
const WORD_TLDS = 'me|it|to|in|so|at|be|us|do|no|is|my|go|am|an|as|by|he|hi|if|of|on|or|up|we';
const BARE_DOMAIN = new RegExp(
  `(?<![\\w@./:-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:(?:${SAFE_TLDS})(?![\\w-])(?:\\/[^\\s]*)?|(?:${WORD_TLDS})\\/[^\\s]*)`,
  'gi',
);
/** Phone-shaped runs; kept below 9 digits, shaped like a date, or holding clock times. */
const PHONE_RUN = /\+?\(?\d[\d\s()./-]{7,}\d/g;
/** "10.00", "13:00", "9h30": a clock time (r3: "open 10.00-13.00 14.00-18.00" keeps its hours). */
const CLOCK_TIME = /(?<!\d)\d{1,2}[.:h]\d{2}(?!\d)/;

function phoneShaped(run: string): boolean {
  const digits = run.replace(/\D/g, '').length;
  if (digits < 9) return false;
  if (CLOCK_TIME.test(run)) return false;
  return !/^\d{4}-\d{2}-\d{2}/.test(run.trim());
}

/** `https://host/path` with no query, fragment, path parameters, credentials or port; undefined if it doesn't parse or is a shortener. */
function bareUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.replace(/[.,;:!?]+$/, ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    if (u.username !== '' || u.password !== '') return undefined;
    const host = u.hostname.toLowerCase();
    if (SHORTENER_HOSTS.has(host.replace(/^www\./, ''))) return undefined;
    const path = u.pathname.replace(/;[^/]*/g, '');
    const clean = path === '/' ? '' : path.replace(/\/$/, '');
    return `${u.protocol}//${host}${clean}`;
  } catch {
    return undefined;
  }
}

/** Where a search reply's link may point: hosts the search itself returned. */
export interface LinkSources {
  /** Cited URLs (`web_search_result_location`), preferred. */
  readonly citations: readonly string[];
  /** Result URLs (`web_search_result`). */
  readonly results: readonly string[];
}

export interface LinkLimits {
  readonly maxLines?: number;
  readonly maxChars?: number;
  /** No sources, no link: a URL the search did not return never goes out. */
  readonly sources?: LinkSources;
}

function sameOrSubdomain(host: string, of: string): boolean {
  return host === of || host.endsWith(`.${of}`);
}

/**
 * The one link a reply may carry: the first link the reply itself named whose
 * host equals (or is a subdomain of) a host the search returned, sent as the
 * search's own URL for that host (a citation first, then a result), never the
 * reply's path. Undefined when nothing qualifies.
 */
function pickLink(candidates: readonly string[], sources: LinkSources): string | undefined {
  const fromSearch = [...sources.citations, ...sources.results]
    .map((u) => bareUrl(u))
    .filter((u): u is string => u !== undefined);
  for (const c of candidates) {
    const named = bareUrl(c);
    if (named === undefined) continue;
    const host = hostOf(named);
    if (host === 'unknown') continue;
    const exact = fromSearch.find((u) => u === named);
    if (exact !== undefined) return exact;
    const match = fromSearch.find((u) => sameOrSubdomain(host, hostOf(u)));
    if (match !== undefined) return match;
  }
  return undefined;
}

/**
 * VOICE §3.8 for a web-search reply: markdown links become their text; URLs,
 * other schemes, bare domains, emails, handles, cashtags and phone-shaped
 * numbers are cut out of the prose, with the punctuation around them; and one
 * link the search itself returned goes back as the bare last line, when it
 * still fits.
 */
export function cleanLinks(text: string, limits: LinkLimits = {}): string {
  const maxLines = limits.maxLines ?? 4;
  const maxChars = limits.maxChars ?? 279;
  const candidates: string[] = [];
  const body = text
    .replace(MD_LINK, (_m, label: string, url: string) => {
      candidates.push(url);
      return label;
    })
    .replace(URL_TOKEN, (_m, url: string) => {
      candidates.push(url);
      return '';
    })
    .replace(OTHER_SCHEME, '')
    .replace(EMAIL_ANY, '')
    .replace(HANDLE, '')
    .replace(BARE_DOMAIN, '')
    .replace(PHONE_RUN, (run) => (phoneShaped(run) ? '' : run))
    .split('\n')
    .map((l) =>
      l
        .replace(/<\s*>|\(\s*\)|\[\s*\]|\{\s*\}|"\s*"|'\s*'/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,;:!?])/g, '$1')
        .replace(/([,;:])(?=[,;:.!?]|$)/g, '')
        .trim(),
    )
    .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1]!.length > 0))
    .join('\n')
    .trim();
  const link = limits.sources === undefined ? undefined : pickLink(candidates, limits.sources);
  if (link === undefined) return body;
  const lines = body.length === 0 ? 0 : body.split('\n').length;
  if (lines + 1 > maxLines || body.length + 1 + link.length > maxChars) return body;
  return body.length === 0 ? link : `${body}\n${link}`;
}

/** The sources a report allows links to. */
export function linkSourcesOf(report: WebSearchReport): LinkSources {
  return {
    citations: report.citations.map((c) => c.url),
    results: report.results.map((r) => r.url),
  };
}

/** The reply of a web-search response, finished (see the module comment). */
export function finishWebSearchReply(
  text: string,
  report: WebSearchReport,
  limits: { readonly maxLines?: number; readonly maxChars?: number } = {},
): {
  readonly text: string;
  readonly degraded: boolean;
  readonly withheld: boolean;
  /** The withhold pattern's name, when withheld. */
  readonly pattern?: string;
} {
  const pattern = replyWithholdPattern(text);
  if (pattern !== undefined) {
    return { text: WEB_SEARCH_WITHHELD_TEXT, degraded: false, withheld: true, pattern };
  }
  const failed = report.results.length === 0 && (report.errors.length > 0 || report.pausedOut);
  let out = cleanLinks(text, { ...limits, sources: linkSourcesOf(report) });
  if (failed && out.length > 0 && !/couldn'?t check/i.test(out)) {
    const maxLines = limits.maxLines ?? 4;
    const lines = out.split('\n');
    // the note goes last; a bare link line, if any, makes room for it
    const maxChars = limits.maxChars ?? 279;
    let kept = (/^https?:\/\//.test(lines.at(-1) ?? '') ? lines.slice(0, -1) : lines).slice(
      0,
      maxLines - 1,
    );
    // the note always fits: earlier lines go first
    while (kept.length > 1 && [...kept, COULDNT_CHECK_LIVE_TEXT].join('\n').length > maxChars)
      kept = kept.slice(0, -1);
    out = [...kept, COULDNT_CHECK_LIVE_TEXT].join('\n');
  }
  return { text: out, degraded: failed, withheld: false };
}
