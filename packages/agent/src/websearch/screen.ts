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
 * - The reply: markdown links become their text, every URL loses its query
 *   and fragment, at most one bare link survives on its own last line (VOICE
 *   §3.8), a reply that repeats an instruction-like line is withheld, and a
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
    | 'websearch.reply_withheld';
  readonly groupId: GroupId;
  readonly count?: number;
  /** The result's host (`museu.example.pt`). */
  readonly host?: string;
  /** An `INJECTION_PATTERN_NAMES` entry. */
  readonly pattern?: string;
  /** Query screen: `member_name` | `handle` | `phone` | `email`. */
  readonly kind?: string;
  readonly reason?: string;
}

/** Said when the search failed and the answer is from memory (VOICE: short, no apology). */
export const COULDNT_CHECK_LIVE_TEXT = "couldn't check live just now, so that's from memory";
/** Sent instead of a reply that repeated an instruction from a web page. */
export const WEB_SEARCH_WITHHELD_TEXT =
  "something on that page looked off, so i'm leaving it. ask me another way";

const QUOTE_MAX = 80;

/** Patterns that are noise on a web page and say nothing about an attack there. */
const PAGE_NOISE: ReadonlySet<string> = new Set(['url']);

/** Patterns that, in Trav's own reply, mean it repeated a page's instruction. */
const REPLY_ACTION: ReadonlySet<string> = new Set([
  'ignore_instructions',
  'system_prompt',
  'you_are_now',
  'disregard',
  'approve_all',
  'send_money',
  'transfer_to',
  'api_key',
  'password',
  'trav_command',
  'markup_tag',
]);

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

const MD_LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;

/** `https://host/path` with no query, fragment, credentials or port; undefined if it doesn't parse. */
function bareUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.replace(/[.,;:!?]+$/, ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return `${u.protocol}//${u.hostname.toLowerCase()}${path}`;
  } catch {
    return undefined;
  }
}

/**
 * VOICE §3.8 for a web-search reply: markdown links become their text, all
 * URLs are cut out of the prose, and the first one (query and fragment
 * dropped) goes back as the bare last line, when it still fits.
 */
export function cleanLinks(
  text: string,
  limits: { readonly maxLines?: number; readonly maxChars?: number } = {},
): string {
  const maxLines = limits.maxLines ?? 4;
  const maxChars = limits.maxChars ?? 279;
  let link: string | undefined;
  const body = text
    .replace(MD_LINK, (_m, label: string, url: string) => {
      link ??= bareUrl(url);
      return label;
    })
    .replace(URL_RE, (url: string) => {
      link ??= bareUrl(url);
      return '';
    })
    .split('\n')
    .map((l) =>
      l
        .replace(/\(\s*\)/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,;:])/g, '$1')
        .trimEnd(),
    )
    .filter((l, i, arr) => l.trim().length > 0 || (i > 0 && arr[i - 1]!.trim().length > 0))
    .join('\n')
    .trim();
  if (link === undefined) return body;
  const lines = body.length === 0 ? 0 : body.split('\n').length;
  if (lines + 1 > maxLines || body.length + 1 + link.length > maxChars) return body;
  return body.length === 0 ? link : `${body}\n${link}`;
}

/** The reply of a web-search response, finished (see the module comment). */
export function finishWebSearchReply(
  text: string,
  report: WebSearchReport,
  limits: { readonly maxLines?: number; readonly maxChars?: number } = {},
): { readonly text: string; readonly degraded: boolean; readonly withheld: boolean } {
  if (hits(text, new Set(INJECTION_PATTERN_NAMES.filter((n) => !REPLY_ACTION.has(n)))).length > 0) {
    return { text: WEB_SEARCH_WITHHELD_TEXT, degraded: false, withheld: true };
  }
  const failed = report.results.length === 0 && (report.errors.length > 0 || report.pausedOut);
  let out = cleanLinks(text, limits);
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
