/**
 * Live model client: `@anthropic-ai/sdk` with `TRAV_ANTHROPIC_API_KEY` only
 * (the SDK's own `ANTHROPIC_API_KEY` lookup is bypassed by always passing the
 * key explicitly). Every call: D2 invariant → spend guard `canSpend()` →
 * transport → spend guard `record()` → map. The key is never logged, never put
 * in an error message, and never written to `.trav/`.
 *
 * Tests never reach the network: they inject a `LiveTransport` (or an SDK
 * instance with a fake `fetch` via `createSdkTransport`).
 */
import Anthropic from '@anthropic-ai/sdk';
import type {
  ContentBlock as SdkContentBlock,
  ContentBlockParam,
  Message,
  MessageCreateParamsNonStreaming,
  MessageParam,
  Tool,
  ToolUnion,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { TravError } from '@trav/core';
import type {
  ClassifyRequest,
  ClassifyResponse,
  CompletionRequest,
  CompletionResponse,
  ContentBlock,
  JsonSchema,
  ModelClient,
  ModelEnv,
  ModelMessage,
  SpendGuard,
  TokenUsage,
  ToolCall,
  WebSearchReport,
} from './client.js';
import { assertClassifyUntrustedRules, assertUntrustedRules } from './invariants.js';
import {
  answerBlocks,
  assertWebSearchToolsReadOnly,
  flattenProviderContent,
  isServerBlock,
  notePartialWebSearches,
  WEB_SEARCH_MAX_CONTINUATIONS,
  webSearchCallsIn,
  webSearchReportOf,
  webSearchToolParam,
} from './webSearch.js';
import { deriveScriptKey } from './offline/scripts.js';
import { assertSendableSchema } from './schemaCheck.js';

/** The fast classifier's structured output (T-214: closed, walked by the schema test). */
export function classifySchema(labels: readonly string[]): JsonSchema {
  return {
    type: 'object',
    properties: {
      label: { type: 'string', enum: [...labels] },
      score: { type: 'number' },
      reason: { type: 'string' },
    },
    required: ['label', 'score'],
    additionalProperties: false,
  };
}

/** The one seam between Trav and the network. */
export interface LiveTransport {
  createMessage(params: MessageCreateParamsNonStreaming): Promise<Message>;
}

/** Real SDK transport. `fetch` is injectable so tests can exercise the SDK without a socket. */
export function createSdkTransport(opts: {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly maxRetries?: number;
}): LiveTransport {
  const client = new Anthropic({
    apiKey: opts.apiKey,
    maxRetries: opts.maxRetries ?? 2,
    ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
  });
  return {
    createMessage: (params) => client.messages.create(params),
  };
}

export const DEFAULT_MAX_TOKENS = 1024;
export const CLASSIFY_MAX_TOKENS = 256;

function toSdkBlocks(block: ContentBlock, withWebSearch: boolean): ContentBlockParam[] {
  switch (block.type) {
    case 'text':
      return [{ type: 'text', text: block.text }];
    case 'image':
      return [
        {
          type: 'image',
          source: { type: 'base64', media_type: block.mediaType, data: block.dataBase64 },
        },
      ];
    case 'tool_use':
      return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} }];
    case 'tool_result':
      return [{ type: 'tool_result', tool_use_id: block.toolUseId, content: block.content }];
    // T-233: the API's own assistant blocks, sent back as they came when the
    // request offers web search again. A request without the tool (the
    // turn's searches used up, the day's cap reached, a retry after a failed
    // search) gets them as plain text plus the tool calls: server blocks
    // without the tool definition are a 400 (r2 flaw 4).
    case 'provider_content':
      return withWebSearch
        ? (block.blocks as ContentBlockParam[])
        : (flattenProviderContent(block.blocks) as ContentBlockParam[]);
  }
}

function toSdkMessage(m: ModelMessage, withWebSearch: boolean): MessageParam {
  return {
    role: m.role,
    content:
      typeof m.content === 'string'
        ? m.content
        : m.content.flatMap((b) => toSdkBlocks(b, withWebSearch)),
  };
}

function usageOf(msg: Message): TokenUsage {
  const u = msg.usage;
  // T-233: searches billed on this call; the field is left off when there
  // were none. r2: never fewer than the `web_search` calls in the content,
  // so a missing or short usage count can't under-record spend or the cap.
  const searches = Math.max(
    u.server_tool_use?.web_search_requests ?? 0,
    webSearchCallsIn(msg.content),
  );
  return {
    inputTokens:
      (u.input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0) +
      (u.cache_read_input_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
    ...(searches > 0 ? { webSearchRequests: searches } : {}),
  };
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const searches = (a.webSearchRequests ?? 0) + (b.webSearchRequests ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(searches > 0 ? { webSearchRequests: searches } : {}),
  };
}

/**
 * How a refused API call is treated (T-228 r2). Read off the installed
 * `@anthropic-ai/sdk` (1.x): every HTTP failure is an `APIError` with
 * `status` and `type` (the body's `error.type`, `ErrorType` in
 * `resources/shared`), and `APIError.generate` makes a 429 a
 * `RateLimitError`, any 5xx an `InternalServerError`, a 402 a plain
 * `APIError`; a failure with no response is an `APIConnectionError`
 * (`status` undefined; `APIConnectionTimeoutError` extends it).
 *
 * - `billing`: `type: 'billing_error'` (any status) or HTTP 402. The SDK has
 *   no type of its own for a Console spend-limit or empty-credit refusal: the
 *   API sends those as a 400 `invalid_request_error`, which is matched here
 *   on its message naming a usage/spend limit or the credit balance (the
 *   message is read, never logged or kept). Either way, retrying in a minute
 *   won't help: Trav says it's out of budget, the same as its own guard.
 * - `transient`: 408, 409 (lock), 429 `rate_limit_error`, any 5xx including
 *   529 `overloaded_error` and 504 `timeout_error`, or no response at all.
 * - `config`: 401 `authentication_error` (bad or revoked key), 403
 *   `permission_error` (the key can't use this model or workspace), 404
 *   `not_found_error` (a wrong `TRAV_MODEL` id). A setup fault: retrying
 *   won't help (T-228 r3).
 * - `other`: everything else (a plain 400 bad request).
 */
export type ApiFailureKind = 'billing' | 'transient' | 'config' | 'other';

const SPEND_LIMIT_MESSAGE = /\b(?:usage|spend(?:ing)?) limits?\b|\bcredit balance\b/i;

export function classifyApiFailure(e: unknown): ApiFailureKind {
  if (typeof e !== 'object' || e === null) return 'other';
  const o = e as { status?: unknown; type?: unknown; error?: unknown; name?: unknown };
  const body =
    typeof o.error === 'object' && o.error !== null
      ? (o.error as { error?: { type?: unknown; message?: unknown } }).error
      : undefined;
  const type = typeof o.type === 'string' ? o.type : body?.type;
  const status = typeof o.status === 'number' ? o.status : undefined;
  if (type === 'billing_error' || status === 402) return 'billing';
  if (
    status === 400 &&
    (type === 'invalid_request_error' || type === undefined) &&
    typeof body?.message === 'string' &&
    SPEND_LIMIT_MESSAGE.test(body.message)
  ) {
    return 'billing';
  }
  if (
    type === 'rate_limit_error' ||
    type === 'overloaded_error' ||
    type === 'timeout_error' ||
    type === 'api_error'
  ) {
    return 'transient';
  }
  if (
    type === 'authentication_error' ||
    type === 'permission_error' ||
    type === 'not_found_error'
  ) {
    return 'config';
  }
  if (status === undefined) {
    // No HTTP response: a network failure or a timeout (APIConnectionError).
    return o.name === 'APIConnectionError' ||
      o.name === 'APIConnectionTimeoutError' ||
      e instanceof Anthropic.APIConnectionError
      ? 'transient'
      : 'other';
  }
  if (status === 408 || status === 409 || status === 429 || status >= 500) return 'transient';
  if (status === 401 || status === 403 || status === 404) return 'config';
  return 'other';
}

/** Error text with the key scrubbed and no response body; status + class name only. */
function sanitizeError(e: unknown, apiKey: string): TravError {
  const code =
    typeof e === 'object' && e !== null && 'status' in e && typeof e.status === 'number'
      ? e.status
      : undefined;
  const status = code !== undefined ? ` (status ${code})` : '';
  const name = e instanceof Error ? e.name : 'error';
  const kind = classifyApiFailure(e);
  const msg =
    kind === 'billing'
      ? `live model call refused for billing or the Console spend limit: ${name}${status}`
      : kind === 'config'
        ? `live model call refused: check TRAV_ANTHROPIC_API_KEY and TRAV_MODEL: ${name}${status}`
        : `live model call failed: ${name}${status}`;
  return new TravError(
    kind === 'billing'
      ? 'budget_exhausted'
      : kind === 'transient'
        ? 'model_unavailable'
        : kind === 'config'
          ? 'model_misconfigured'
          : 'invariant_violation',
    apiKey.length > 0 ? msg.split(apiKey).join('[redacted]') : msg,
    // Status and kind only: never the body, the message or the key.
    kind === 'config' && code !== undefined ? { status: code, kind } : undefined,
  );
}

export interface LiveModelClientOptions {
  readonly env: ModelEnv;
  readonly spendGuard: SpendGuard;
  readonly transport: LiveTransport;
}

export function createLiveModelClient(opts: LiveModelClientOptions): ModelClient {
  const { env, spendGuard, transport } = opts;
  const apiKey = env.apiKey ?? '';

  const call = async (
    params: MessageCreateParamsNonStreaming,
  ): Promise<{ msg: Message; usage: TokenUsage }> => {
    if (!spendGuard.canSpend()) {
      throw new TravError(
        'budget_exhausted',
        'live model budget (TRAV_LIVE_BUDGET_USD) reached; switch to TRAV_OFFLINE=1 or raise the budget',
      );
    }
    let msg: Message;
    try {
      msg = await transport.createMessage(params);
    } catch (e) {
      throw sanitizeError(e, apiKey);
    }
    const usage = usageOf(msg);
    spendGuard.record(params.model, usage);
    return { msg, usage };
  };

  return {
    mode: 'live',

    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      assertUntrustedRules(req);
      // T-214: an open object schema is a 400 from the API; refuse it here, before any spend.
      if (req.jsonSchema !== undefined)
        assertSendableSchema(req.jsonSchema, req.systemPromptId, 'output');
      for (const t of req.tools)
        assertSendableSchema(t.inputSchema, `${req.systemPromptId} tool ${t.name}`, 'tool');
      // T-233: web results never share a turn with a tool that writes or sends.
      assertWebSearchToolsReadOnly(req);
      const clientTools = req.tools.map((t): Tool => ({
        name: t.name,
        description: t.description,
        input_schema: { type: 'object', ...t.inputSchema } as Tool['input_schema'],
      }));
      const ws = req.webSearch;
      const toolsFor = (maxUses: number): ToolUnion[] =>
        ws === undefined ? clientTools : [...clientTools, webSearchToolParam(ws, maxUses)];
      const params: MessageCreateParamsNonStreaming = {
        model: env.models[req.model],
        max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: req.system,
        messages: req.messages.map((m) => toSdkMessage(m, ws !== undefined)),
        ...(req.tools.length === 0 && ws === undefined
          ? {}
          : { tools: toolsFor(ws?.maxUses ?? 0) }),
        ...(req.jsonSchema === undefined
          ? {}
          : { output_config: { format: { type: 'json_schema', schema: { ...req.jsonSchema } } } }),
      };
      const first = await call(params);
      let usage = first.usage;
      try {
        return await finish(first.msg);
      } catch (e) {
        // r2 flaw 6: searches already billed on this call (a continuation
        // threw, or the answer was refused) still count against the group's
        // day; the caller reads them off the error.
        throw notePartialWebSearches(e, usage.webSearchRequests ?? 0);
      }

      async function finish(firstMsg: Message): Promise<CompletionResponse> {
        let msg = firstMsg;
        let content: SdkContentBlock[] = [...msg.content];
        let report: WebSearchReport | undefined;
        if (ws !== undefined) {
          // T-233: `pause_turn` means the server paused a long turn; the
          // assistant content goes back as-is and the model carries on. Capped,
          // and never past the turn's own search budget.
          const cap = Math.max(0, ws.maxContinuations ?? WEB_SEARCH_MAX_CONTINUATIONS);
          let continuations = 0;
          while (msg.stop_reason === 'pause_turn' && continuations < cap) {
            const left = ws.maxUses - (usage.webSearchRequests ?? 0);
            if (left < 1) break;
            continuations += 1;
            const next = await call({
              ...params,
              tools: toolsFor(left),
              messages: [
                ...params.messages,
                { role: 'assistant', content: content as unknown as ContentBlockParam[] },
              ],
            });
            msg = next.msg;
            usage = addUsage(usage, next.usage);
            content = [...content, ...msg.content];
          }
          report = webSearchReportOf(
            content,
            usage.webSearchRequests ?? 0,
            continuations,
            msg.stop_reason === 'pause_turn',
          );
        }
        const textBlocks = ws === undefined ? content : answerBlocks(content);
        const text = textBlocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
        const toolCalls: ToolCall[] = content.flatMap((b) =>
          b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [],
        );
        const offered = new Set(req.tools.map((t) => t.name));
        const unknown = toolCalls.find((c) => !offered.has(c.name));
        if (unknown !== undefined) {
          throw new TravError(
            'invariant_violation',
            `model called tool "${unknown.name}" which was not offered`,
          );
        }
        let json: unknown;
        if (req.jsonSchema !== undefined) {
          try {
            json = JSON.parse(text);
          } catch {
            throw new TravError(
              'invariant_violation',
              `model returned non-JSON for ${req.systemPromptId}`,
            );
          }
        }
        return {
          text,
          toolCalls,
          ...(json === undefined ? {} : { json }),
          usage,
          source: 'live',
          scriptKey: deriveScriptKey(req),
          ...(report === undefined ? {} : { webSearch: report }),
          ...(toolCalls.length > 0 && content.some(isServerBlock)
            ? { providerContent: content }
            : {}),
        };
      }
    },

    async classify<L extends string>(req: ClassifyRequest<L>): Promise<ClassifyResponse<L>> {
      if (req.labels.length === 0)
        throw new TravError('invalid_argument', `classify ${req.classifierId} needs labels`);
      assertClassifyUntrustedRules(req);
      const params: MessageCreateParamsNonStreaming = {
        model: env.models.fast,
        max_tokens: CLASSIFY_MAX_TOKENS,
        system: req.system,
        messages: [{ role: 'user', content: req.input }],
        output_config: {
          format: { type: 'json_schema', schema: { ...classifySchema(req.labels) } },
        },
      };
      const { msg, usage } = await call(params);
      const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new TravError(
          'invariant_violation',
          `classifier ${req.classifierId} returned non-JSON`,
        );
      }
      const o = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<
        string,
        unknown
      >;
      const label = req.labels.find((l) => l === o['label']);
      if (label === undefined) {
        throw new TravError(
          'invariant_violation',
          `classifier ${req.classifierId} returned an unknown label`,
        );
      }
      const rawScore =
        typeof o['score'] === 'number' && Number.isFinite(o['score']) ? o['score'] : 0;
      return {
        label,
        score: Math.min(1, Math.max(0, rawScore)),
        ...(typeof o['reason'] === 'string' ? { reason: o['reason'] } : {}),
        usage,
        source: 'live',
        scriptKey: deriveScriptKey(req),
      };
    },
  };
}
