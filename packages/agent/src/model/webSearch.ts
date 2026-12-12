/**
 * T-233 (D-062): the server-side web search tool, model-layer half. The shapes
 * here are the ones `@anthropic-ai/sdk@1.1.0` declares in
 * `resources/messages/messages.d.ts`: `WebSearchTool20250305` (type
 * `web_search_20250305`, name `web_search`, `max_uses`, `allowed_domains` /
 * `blocked_domains`, `user_location` of type `approximate`), the response's
 * `server_tool_use` and `web_search_tool_result` blocks (results carry
 * `url`, `title`, `page_age` and an `encrypted_content` Trav never sees in
 * clear), `web_search_result_location` citations on text, the
 * `web_search_tool_result_error` codes, `usage.server_tool_use.web_search_requests`
 * and the `pause_turn` stop reason.
 *
 * Safety (SAFETY §2.4, CLAUDE.md §2): search results are untrusted web
 * content, so a request that offers web search may carry only the read-only
 * client tools in `WEB_SEARCH_READ_ONLY_TOOLS`. The live client refuses
 * anything else (`assertWebSearchToolsReadOnly`), before any spend.
 */
import type {
  ContentBlock as SdkContentBlock,
  ToolUnion,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { TravError } from '@trav/core';
import type {
  CompletionRequest,
  WebSearchReport,
  WebSearchToolOptions,
  WebSearchToolType,
} from './client.js';

/**
 * The plain web search version. The two 2026 versions the SDK also declares
 * add dynamic filtering and code-execution options Trav does not use; the
 * 2025 one is the shape most models accept. `TRAV_WEB_SEARCH_TOOL` overrides
 * (`websearch/index.ts`).
 */
export const DEFAULT_WEB_SEARCH_TOOL_TYPE: WebSearchToolType = 'web_search_20250305';
export const WEB_SEARCH_TOOL_TYPES: readonly WebSearchToolType[] = [
  'web_search_20250305',
  'web_search_20260209',
  'web_search_20260318',
];

/** Hard cap on `pause_turn` continuations inside one `complete` call. */
export const WEB_SEARCH_MAX_CONTINUATIONS = 2;

/**
 * Client tools a web-search request may also offer: reads with no side
 * effect and no private data. Not `get_balances` (in the group it posts the
 * settle card and can DM payers), not `get_my_pending_items` (private), and
 * nothing that writes the ledger, attendance, memory or settings, proposes a
 * booking or sends a DM.
 */
export const WEB_SEARCH_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'get_roster',
  'get_group_memory',
  'get_settings',
]);

/** Throws `invariant_violation` when a web-search request carries a client tool outside the read-only set. */
export function assertWebSearchToolsReadOnly(req: CompletionRequest): void {
  if (req.webSearch === undefined) return;
  const bad = req.tools.find((t) => !WEB_SEARCH_READ_ONLY_TOOLS.has(t.name));
  if (bad !== undefined) {
    throw new TravError(
      'invariant_violation',
      `request ${req.systemPromptId} offers web search next to "${bad.name}"; only read-only tools may share a turn with web results`,
    );
  }
  if (!Number.isInteger(req.webSearch.maxUses) || req.webSearch.maxUses < 1) {
    throw new TravError('invalid_argument', 'web search max_uses must be a positive integer');
  }
}

/** The tool entry for `tools`. */
export function webSearchToolParam(opts: WebSearchToolOptions, maxUses: number): ToolUnion {
  const loc = opts.userLocation;
  const location =
    loc === undefined
      ? undefined
      : {
          type: 'approximate' as const,
          ...(loc.city !== undefined ? { city: loc.city } : {}),
          ...(loc.country !== undefined ? { country: loc.country } : {}),
          ...(loc.timezone !== undefined ? { timezone: loc.timezone } : {}),
        };
  const blocked = opts.blockedDomains ?? [];
  return {
    type: opts.toolType ?? DEFAULT_WEB_SEARCH_TOOL_TYPE,
    name: 'web_search',
    max_uses: maxUses,
    ...(location !== undefined ? { user_location: location } : {}),
    ...(blocked.length > 0 ? { blocked_domains: [...blocked] } : {}),
  } as ToolUnion;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** True for the blocks only the server writes (search calls and their results). */
export function isServerBlock(b: SdkContentBlock): boolean {
  return b.type === 'server_tool_use' || b.type === 'web_search_tool_result';
}

/**
 * The answer: text after the last server block (the model's "let me check"
 * before a search is not the answer). No server block ⇒ all text.
 */
export function answerBlocks(content: readonly SdkContentBlock[]): SdkContentBlock[] {
  let last = -1;
  content.forEach((b, i) => {
    if (isServerBlock(b)) last = i;
  });
  return content.slice(last + 1).filter((b) => b.type === 'text');
}

/** What the server did, from the blocks of every call of one `complete`. */
export function webSearchReportOf(
  content: readonly SdkContentBlock[],
  requests: number,
  continuations: number,
  pausedOut: boolean,
): WebSearchReport {
  const queries: string[] = [];
  const results: { url: string; title: string; pageAge: string | null }[] = [];
  const errors: string[] = [];
  const citations: { url: string; title: string | null; citedText: string }[] = [];
  for (const b of content) {
    if (b.type === 'server_tool_use') {
      if (b.name !== 'web_search') {
        throw new TravError(
          'invariant_violation',
          `model used server tool "${b.name}" which was not offered`,
        );
      }
      const input = b.input;
      if (isRecord(input) && typeof input['query'] === 'string') queries.push(input['query']);
    } else if (b.type === 'web_search_tool_result') {
      const c: unknown = b.content;
      if (Array.isArray(c)) {
        for (const r of c as unknown[]) {
          if (isRecord(r) && typeof r['url'] === 'string') {
            results.push({
              url: r['url'],
              title: typeof r['title'] === 'string' ? r['title'] : '',
              pageAge: typeof r['page_age'] === 'string' ? r['page_age'] : null,
            });
          }
        }
      } else if (isRecord(c) && typeof c['error_code'] === 'string') {
        errors.push(c['error_code']);
      }
    } else if (b.type === 'text') {
      for (const cit of b.citations ?? []) {
        if (cit.type !== 'web_search_result_location') continue;
        citations.push({ url: cit.url, title: cit.title, citedText: cit.cited_text });
      }
    }
  }
  return { requests, queries, results, citations, errors, continuations, pausedOut };
}
