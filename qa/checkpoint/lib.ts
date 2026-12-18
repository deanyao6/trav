/**
 * QA checkpoint driver library (2026-12-18, second run, HEAD 32c3a57).
 * A copy of qa/live-line/lib.ts with three changes:
 *  - attachments go to the temp dir, never the repo's .trav/;
 *  - `serverExtra` passes the T-260/T-261/T-262 seams (weather, holidays,
 *    fxFetch) to createTravServer;
 *  - `familyCheck` scripts the fast model's family_check_v1 answer by regex
 *    (default: the offline stand-in, which says "no").
 *
 * Original header:
 * QA driver library (2026-12-18, live-line journeys after T-237 to T-251).
 *
 * Runs the real `apps/server` (createTravServer, SQLite on disk, listen() on
 * 127.0.0.1, webhooks POSTed over HTTP with the ?token= secret) on a live
 * BlueBubbles relay (TRAV_RELAY_LIVE=1, Private API off) against the in-repo
 * fake BlueBubbles server on 127.0.0.1. Nothing leaves 127.0.0.1: `fetch` is
 * wrapped and refuses any other host.
 *
 * The model is a scripted stand-in with mode 'live', so the server takes the
 * paths the Mac mini takes (model-first reads, web search offered when
 * TRAV_WEB_SEARCH=on). Chat and interpreter replies go through the real live
 * client (`createModelClient` with an injected transport), so web search
 * results, citations and tool calls are parsed exactly as on the real line.
 * Classifiers and any unscripted prompt go to the offline client.
 *
 * Run with: node --import tsx qa/live-line/run.ts   (no vitest: under vitest
 * the runtime forces web search off).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { MockRelay } from '../../packages/adapters/src/index.ts';
import { createMockRelay } from '../../packages/adapters/src/index.ts';
import type { FakeBlueBubblesServer } from '../../packages/adapters/src/testing.ts';
import { startFakeBlueBubblesServer } from '../../packages/adapters/src/testing.ts';
import type {
  ClassifyRequest,
  CompletionRequest,
  CompletionResponse,
  ModelClient,
} from '../../packages/agent/src/index.ts';
import { createModelClient, lastUserText, readModelEnv } from '../../packages/agent/src/index.ts';
import type { SimulatedClock } from '../../packages/core/src/index.ts';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
} from '../../packages/core/src/index.ts';
import { resolveServerConfig } from '../../apps/server/src/config.ts';
import { createLogger } from '../../apps/server/src/log.ts';
import { parseGroupsFile } from '../../apps/server/src/provision.ts';
import type { TravServer } from '../../apps/server/src/server.ts';
import { createTravServer } from '../../apps/server/src/server.ts';

// ---------- network guard: 127.0.0.1 only ----------
const realFetch = globalThis.fetch;
export const blockedRequests: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  );
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    blockedRequests.push(url.host);
    throw new Error(`qa: refused a request to ${url.host}`);
  }
  return realFetch(input, init);
}) as typeof fetch;

export const PASSWORD = 'bb-qa-pw-not-real-1218';
export const SECRET = 'c4'.repeat(32);
export const LINE = 'trav.qa.line@example.com';
export const FAKE_KEY = 'qa-fake-key-never-sent-0000';

// ---------- scripted model ----------

export interface SearchHit {
  readonly url: string;
  readonly title: string;
  readonly citedText?: string;
}

export interface ChatScript {
  /** Matched against the member's own words (the last user text of the chat request). */
  readonly when: RegExp;
  /** What the model writes. */
  readonly text: string;
  /** Search results the model "found" (used only when the request offered web search). */
  readonly search?: { readonly query: string; readonly hits: readonly SearchHit[] };
  /** When search is NOT offered, the model answers this instead (default: `text`). */
  readonly textNoSearch?: string;
  /** Use once, then fall through to later entries. */
  readonly once?: boolean;
  /** Extra tool calls the model makes (e.g. `needs_normal_turn`). */
  readonly toolCalls?: readonly { name: string; input: unknown }[];
}

export interface InterpretScript {
  readonly when: RegExp;
  /** Tool name and input exactly as the model would send. */
  readonly call: { readonly name: string; readonly input: unknown };
}

export interface ModelLogEntry {
  readonly promptId: string;
  readonly searchOffered: boolean;
  readonly tools: readonly string[];
  readonly user: string;
  readonly scripted: string;
}

let msgSeq = 0;
function message(content: unknown[], stop: 'end_turn' | 'tool_use', searches = 0): unknown {
  msgSeq += 1;
  return {
    id: `msg_qa_${String(msgSeq)}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 400,
      output_tokens: 80,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 },
    },
  };
}

export interface ScriptedModel extends ModelClient {
  chat: ChatScript[];
  interpret: InterpretScript[];
  /** Prompt ids answered by a fixed text (morning ideas, OCR, ...). */
  fixed: Map<string, (req: CompletionRequest) => string | undefined>;
  log: ModelLogEntry[];
  /** Milliseconds the chat call takes (wall clock), to test restarts mid-turn. */
  chatDelayMs: number;
  /** family_check_v1 answers by regex on the checked text ('yes' holds). */
  familyCheck: { when: RegExp; label: string }[];
}

export function scriptedModel(clock: SimulatedClock, stateDir: string): ScriptedModel {
  let next: unknown;
  const live = createModelClient({
    env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: FAKE_KEY, TRAV_STATE_DIR: stateDir }),
    clock,
    transport: {
      async createMessage() {
        if (next === undefined) throw new Error('qa: no scripted message');
        const m = next;
        next = undefined;
        return m as never;
      },
    },
  });
  const offline = createModelClient({
    env: readModelEnv({ TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir }),
    clock,
  });
  const self: ScriptedModel = {
    mode: 'live',
    chat: [],
    interpret: [],
    fixed: new Map(),
    log: [],
    chatDelayMs: 0,
    familyCheck: [],
    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      const user = lastUserText(req);
      const searchOffered = req.webSearch !== undefined;
      const tools = req.tools.map((t) => t.name);
      const fixed = self.fixed.get(req.systemPromptId)?.(req);
      if (fixed !== undefined) {
        self.log.push({
          promptId: req.systemPromptId,
          searchOffered,
          tools,
          user,
          scripted: 'fixed',
        });
        next = message([{ type: 'text', text: fixed }], 'end_turn');
        return live.complete(req);
      }
      if (req.systemPromptId === 'interpret_v1') {
        const words = user.replace(/^[^:]{1,40}: /, '');
        const hit = self.interpret.find((s) => s.when.test(words));
        const call = hit?.call ?? { name: 'pass_to_chat', input: { about: 'other' } };
        self.log.push({
          promptId: req.systemPromptId,
          searchOffered,
          tools,
          user: words,
          scripted: call.name,
        });
        next = message(
          [
            {
              type: 'tool_use',
              id: `toolu_qa_${String(msgSeq + 1)}`,
              name: call.name,
              input: call.input,
            },
          ],
          'tool_use',
        );
        return live.complete(req);
      }
      if (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') {
        const i = self.chat.findIndex((s) => s.when.test(user));
        const hit = i >= 0 ? self.chat[i] : undefined;
        if (hit?.once === true) self.chat.splice(i, 1);
        if (self.chatDelayMs > 0) await new Promise((r) => setTimeout(r, self.chatDelayMs));
        const content: unknown[] = [];
        let searches = 0;
        if (hit === undefined) {
          content.push({ type: 'text', text: '(qa: unscripted chat turn)' });
        } else if (searchOffered && hit.search !== undefined) {
          searches = 1;
          content.push(
            {
              type: 'server_tool_use',
              id: 'srvtoolu_qa_1',
              name: 'web_search',
              input: { query: hit.search.query },
            },
            {
              type: 'web_search_tool_result',
              tool_use_id: 'srvtoolu_qa_1',
              content: hit.search.hits.map((h) => ({
                type: 'web_search_result',
                url: h.url,
                title: h.title,
                encrypted_content: 'UWFFbmNyeXB0ZWRQYWdl',
                page_age: '2026-12-01',
              })),
            },
            {
              type: 'text',
              text: hit.text,
              citations: hit.search.hits
                .filter((h) => h.citedText !== undefined)
                .map((h) => ({
                  type: 'web_search_result_location',
                  url: h.url,
                  title: h.title,
                  encrypted_index: 'UWFJbmRleA==',
                  cited_text: h.citedText,
                })),
            },
          );
        } else {
          content.push({ type: 'text', text: hit.textNoSearch ?? hit.text });
        }
        for (const t of hit?.toolCalls ?? []) {
          content.push({
            type: 'tool_use',
            id: `toolu_qa_t${String(msgSeq + 1)}`,
            name: t.name,
            input: t.input,
          });
        }
        self.log.push({
          promptId: req.systemPromptId,
          searchOffered,
          tools,
          user: user.slice(-160),
          scripted: hit === undefined ? 'UNSCRIPTED' : hit.when.source,
        });
        // a tool result continuation (the loop answering our tool call): just end the turn
        if (
          req.messages.at(-1)?.role === 'user' &&
          typeof req.messages.at(-1)?.content !== 'string'
        ) {
          const blocks = req.messages.at(-1)!.content as readonly { type: string }[];
          if (blocks.some((b) => b.type === 'tool_result')) {
            next = message([{ type: 'text', text: '' }], 'end_turn');
            return live.complete(req);
          }
        }
        next = message(
          content,
          (hit?.toolCalls?.length ?? 0) > 0 ? 'tool_use' : 'end_turn',
          searches,
        );
        return live.complete(req);
      }
      self.log.push({
        promptId: req.systemPromptId,
        searchOffered,
        tools,
        user: user.slice(0, 80),
        scripted: 'offline',
      });
      return offline.complete(req);
    },
    async classify<L extends string>(req: ClassifyRequest<L>) {
      // Stand-in for the live fast model on the mention classifier: a line that
      // opens with the name ("Trav hi", "trav any games?") is for Trav unless it
      // reads as a statement about Trav. Everything else: the offline rules.
      if (
        req.classifierId === 'mention_v1' &&
        /^\W*trav\b(?!\s+(?:is|was|has|did|said|booked|lol|already)\b)/i.test(req.input.trim())
      ) {
        self.log.push({
          promptId: 'mention_v1',
          searchOffered: false,
          tools: [],
          user: req.input.slice(0, 80),
          scripted: 'classify:mention(stand-in)',
        });
        return {
          label: 'mention' as L,
          score: 0.9,
          usage: { inputTokens: 50, outputTokens: 5 },
          source: 'live' as const,
          scriptKey: 'qa',
        };
      }
      if (req.classifierId === 'family_check_v1') {
        const hit = self.familyCheck.find((f) => f.when.test(req.input));
        if (hit !== undefined) {
          self.log.push({
            promptId: 'family_check_v1',
            searchOffered: false,
            tools: [],
            user: req.input.slice(0, 120),
            scripted: `classify:${hit.label}(scripted)`,
          });
          return {
            label: hit.label as L,
            score: 0.9,
            usage: { inputTokens: 450, outputTokens: 25 },
            source: 'live' as const,
            scriptKey: 'qa',
          };
        }
      }
      const r = await offline.classify(req);
      self.log.push({
        promptId: req.classifierId,
        searchOffered: false,
        tools: [],
        user: req.input.slice(0, 80),
        scripted: `classify:${r.label}`,
      });
      return r;
    },
  };
  return self;
}

// ---------- the world: fake BlueBubbles + server ----------

export interface Person {
  readonly name: string;
  readonly address: string;
}

export interface WorldOptions {
  readonly label: string;
  readonly groupsFile: unknown;
  readonly chatId: string;
  readonly people: readonly Person[];
  readonly start: string;
  readonly env?: Record<string, string>;
  /** Offline model instead of the scripted live stand-in. */
  readonly offline?: boolean;
  /** Extra createTravServer options (weather, holidays, fxFetch seams). */
  readonly serverExtra?: Record<string, unknown>;
}

export interface World {
  readonly clock: SimulatedClock;
  readonly mirror: MockRelay;
  readonly bb: FakeBlueBubblesServer;
  readonly model: ScriptedModel;
  readonly transcript: string[];
  readonly logs: string[];
  server: TravServer;
  port: number;
  /** A member line in the group (or `dm: true`). Returns what Trav sent because of it. */
  say(
    who: string,
    text: string,
    opts?: {
      dm?: boolean;
      image?: Uint8Array;
      replyToVendorId?: string;
      vendorId?: string;
      quiet?: boolean;
    },
  ): Promise<SentLine[]>;
  /** Post a member line and return once the webhook is acked (no waiting for Trav). */
  post(who: string, text: string, opts?: { dm?: boolean; vendorId?: string }): Promise<string>;
  /** Wait until Trav is idle and print what went out since the last print. */
  collect(label?: string): Promise<SentLine[]>;
  /** Post an already-built webhook again. */
  redeliver(vendorId: string): Promise<SentLine[]>;
  tapback(
    who: string,
    targetVendorId: string,
    tapback: 'like' | 'dislike' | 'love',
  ): Promise<SentLine[]>;
  at(iso: string): Promise<SentLine[]>;
  note(line: string): void;
  restart(): Promise<void>;
  sentSince(n: number): SentLine[];
  close(): Promise<void>;
}

export interface SentLine {
  readonly to: string;
  readonly text: string;
  readonly vendorMessageId: string;
  readonly kind: 'message' | 'reaction';
  readonly ms: number;
}

export function tinyPng(seed: number): Uint8Array {
  const w = 32;
  const h = 32;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x * 7 + seed) & 0xff;
      raw[o + 1] = (y * 5 + seed * 3) & 0xff;
      raw[o + 2] = 200;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function world(opts: WorldOptions): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), `trav-qa-${opts.label}-`));
  const attachments = join(dir, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const clock = createSimulatedClock(opts.start);
  const groups = parseGroupsFile(opts.groupsFile);
  const mirror = createMockRelay({
    vendor: 'bluebubbles',
    clock,
    line: LINE,
    apiKey: PASSWORD,
    webhookSecret: SECRET,
    privateApi: false,
    chats: [{ chatId: opts.chatId, participants: opts.people.map((p) => p.address) }],
  });
  const bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
  const model = scriptedModel(clock, stateDir);
  const transcript: string[] = [];
  const logs: string[] = [];
  const env: Record<string, string> = {
    TRAV_STATE_DIR: stateDir,
    TRAV_RELAY_VENDOR: 'bluebubbles',
    TRAV_RELAY_LIVE: '1',
    TRAV_RELAY_API_KEY: PASSWORD,
    TRAV_RELAY_WEBHOOK_SECRET: SECRET,
    TRAV_RELAY_LINE: LINE,
    TRAV_BLUEBUBBLES_URL: bb.origin,
    TRAV_BLUEBUBBLES_PRIVATE_API: '',
    TRAV_BOOKINGS: 'off',
    TRAV_FX: '',
    TRAV_WEB_SEARCH: 'on',
    ...(opts.offline === true ? { TRAV_OFFLINE: '1' } : { TRAV_ANTHROPIC_API_KEY: FAKE_KEY }),
    ...opts.env,
  };
  let boot = 0;
  const make = async (): Promise<{ server: TravServer; port: number }> => {
    boot += 1;
    transcript.push(`=== server boot #${String(boot)} ===`);
    const server = createTravServer({
      config: {
        ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
        sqlitePath: join(dir, '.trav', 'trav.sqlite'),
      },
      env,
      clock,
      ids: createDeterministicIdGenerator(`qa${opts.label}${String(boot)}`),
      log: createLogger({ clock, write: (line) => logs.push(line) }),
      groups,
      ...(opts.offline === true ? {} : { model }),
      attachmentsDir: attachments,
      ...(opts.serverExtra ?? {}),
      timers: false,
      sleep: async () => undefined,
      voice: 'log',
    });
    const { port } = await server.listen();
    return { server, port };
  };
  let { server, port } = await make();
  const nameOf = (address: string): string =>
    opts.people.find((p) => p.address === address)?.name ?? address;
  const hooks = new Map<string, { rawBody: string; query?: string }>();
  let seq = 0;
  let cursor = 0;
  let tCursor = performance.now();

  const post = async (hook: { rawBody: string; query?: string }): Promise<number> => {
    const res = await realFetch(
      `http://127.0.0.1:${String(port)}/relay/webhook${hook.query ?? ''}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: hook.rawBody,
      },
    );
    return res.status;
  };
  const settle = async (): Promise<void> => {
    let stable = 0;
    let last = mirror.sends().length;
    for (let i = 0; i < 400 && stable < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      await w.server.idle();
      await w.server.tick();
      const n = mirror.sends().length;
      stable = n === last ? stable + 1 : 0;
      last = n;
    }
  };
  const render = (s: SentLine): string => {
    const head = s.kind === 'reaction' ? `  trav ${s.to} [tapback]: ` : `  trav ${s.to}: `;
    return head + s.text.replaceAll('\n', '\n        ');
  };
  const toSent = (from: number, t0: number): SentLine[] =>
    mirror
      .sends()
      .slice(from)
      .map((s) => ({
        to: s.chat.kind === 'group' ? '→ group' : `→ DM ${nameOf(s.chat.address)}`,
        text:
          s.kind === 'reaction'
            ? `${s.tapback ?? ''}${s.remove === true ? ' (removed)' : ''} on ${s.targetVendorId ?? ''}`
            : s.text,
        vendorMessageId: s.vendorMessageId,
        kind: s.kind,
        ms: Math.round(performance.now() - t0),
      }));

  const w: World = {
    clock,
    mirror,
    bb,
    model,
    transcript,
    logs,
    server,
    port,
    async say(who, text, o = {}) {
      const person = opts.people.find((p) => p.name === who);
      if (person === undefined) throw new Error(`qa: who is ${who}?`);
      seq += 1;
      const vendorId =
        o.vendorId ?? `QA-${opts.label.toUpperCase()}-${String(seq).padStart(3, '0')}`;
      if (o.image !== undefined) {
        bb.attachment(`at_0_${vendorId}`, { bytes: o.image, contentType: 'image/png' });
      }
      const hook = await mirror.memberMessage({
        chat:
          o.dm === true
            ? { kind: 'dm', address: person.address }
            : { kind: 'group', chatId: opts.chatId },
        from: person.address,
        text,
        vendorMessageId: vendorId,
        ...(o.replyToVendorId !== undefined ? { replyToVendorId: o.replyToVendorId } : {}),
        ...(o.image !== undefined
          ? {
              attachments: [
                {
                  kind: 'image',
                  mimeType: 'image/png',
                  uri: `IMG_${vendorId}.PNG`,
                  fileName: `IMG_${vendorId}.PNG`,
                },
              ],
            }
          : {}),
      });
      hooks.set(vendorId, hook);
      const lane = o.dm === true ? ' (DM)' : '';
      const reply = o.replyToVendorId !== undefined ? ` (quote-reply to ${o.replyToVendorId})` : '';
      const img = o.image !== undefined ? ' [image]' : '';
      if (o.quiet !== true) transcript.push(`${who}${lane}${reply} [${vendorId}]: ${text}${img}`);
      const before = cursor;
      const t0 = performance.now();
      const status = await post(hook);
      if (status !== 200) transcript.push(`  (webhook HTTP ${String(status)})`);
      await settle();
      const out = toSent(before, t0);
      cursor = mirror.sends().length;
      for (const s of out) transcript.push(render(s));
      if (out.length === 0 && o.quiet !== true) transcript.push('  (no reply)');
      return out;
    },
    async post(who, text, o = {}) {
      const person = opts.people.find((p) => p.name === who);
      if (person === undefined) throw new Error(`qa: who is ${who}?`);
      seq += 1;
      const vendorId =
        o.vendorId ?? `QA-${opts.label.toUpperCase()}-${String(seq).padStart(3, '0')}`;
      const hook = await mirror.memberMessage({
        chat:
          o.dm === true
            ? { kind: 'dm', address: person.address }
            : { kind: 'group', chatId: opts.chatId },
        from: person.address,
        text,
        vendorMessageId: vendorId,
      });
      hooks.set(vendorId, hook);
      transcript.push(
        `${who}${o.dm === true ? ' (DM)' : ''} [${vendorId}]: ${text}   (posted; acked HTTP ${String(await post(hook))})`,
      );
      tCursor = performance.now();
      return vendorId;
    },
    async collect(label) {
      await settle();
      const out = toSent(cursor, tCursor);
      cursor = mirror.sends().length;
      if (label !== undefined) transcript.push(`(${label})`);
      for (const s of out) transcript.push(render(s));
      if (out.length === 0) transcript.push('  (nothing sent)');
      return out;
    },
    async redeliver(vendorId) {
      const hook = hooks.get(vendorId);
      if (hook === undefined) throw new Error('qa: no such hook');
      transcript.push(`(BlueBubbles redelivers webhook ${vendorId})`);
      const before = cursor;
      const t0 = performance.now();
      const status = await post(hook);
      transcript.push(`  (webhook HTTP ${String(status)})`);
      await settle();
      const out = toSent(before, t0);
      cursor = mirror.sends().length;
      for (const s of out) transcript.push(render(s));
      if (out.length === 0) transcript.push('  (no reply)');
      return out;
    },
    async tapback(who, target, tapback) {
      const person = opts.people.find((p) => p.name === who)!;
      const hook = mirror.memberTapback({
        chat: { kind: 'group', chatId: opts.chatId },
        from: person.address,
        targetVendorId: target,
        tapback,
      });
      transcript.push(`${who}: [tapback ${tapback} on ${target}]`);
      const before = cursor;
      const t0 = performance.now();
      await post(hook);
      await settle();
      const out = toSent(before, t0);
      cursor = mirror.sends().length;
      for (const s of out) transcript.push(render(s));
      if (out.length === 0) transcript.push('  (no reply)');
      return out;
    },
    async at(iso) {
      clock.set(iso);
      transcript.push(`-- ${iso} --`);
      const before = cursor;
      const t0 = performance.now();
      await settle();
      const out = toSent(before, t0);
      cursor = mirror.sends().length;
      for (const s of out) transcript.push(render(s));
      return out;
    },
    note(line) {
      transcript.push(`## ${line}`);
    },
    async restart() {
      transcript.push('=== server stop (graceful close) ===');
      await w.server.close();
      const m = await make();
      w.server = m.server;
      w.port = m.port;
      port = m.port;
      server = m.server;
    },
    sentSince(n) {
      return toSent(n, performance.now());
    },
    async close() {
      await w.server.close();
      await bb.close();
      rmSync(attachments, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return w;
}

export function save(path: string, w: World, extra: string[] = []): void {
  writeFileSync(path, [...w.transcript, '', ...extra].join('\n') + '\n');
}
