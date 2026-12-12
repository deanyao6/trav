/**
 * Relay configuration from the environment, and the live-call guard (T-169).
 *
 * The relay is off unless `TRAV_CHANNEL=imessage_relay`. Even then every
 * call goes to the in-process mock relay unless `TRAV_RELAY_LIVE=1`, the
 * vendor's key (Sendblue: key id and secret) and `TRAV_RELAY_LINE` are all set. Only then is
 * `fetch` touched at all: `createLiveRelayTransport` is the single place in
 * the codebase that sends a request to a relay vendor, and it refuses any URL
 * outside that vendor's API origin.
 *
 * Values are never printed: `describeRelayConfig` names which variables are
 * set, never what they contain.
 */
import type { OutboundMessage } from '@trav/core';
import type { Attachment } from '../../interfaces/channel.js';
import type { Clock } from '../../interfaces/common.js';
import type { InboundMediaDiagnostic } from './attachments.js';
import { INBOUND_MEDIA_MAX_BYTES, createBlueBubblesInboundMedia } from './attachments.js';
import type { RelayChannel, RelayChannelOptions } from './core.js';
import { RELAY_PART_TRIES, RelayTimeoutError, createRelayChannel } from './core.js';
import { DEFAULT_RELAY_PORT } from './http.js';
import { parseContactNames } from './mention.js';
import type {
  RelayAuth,
  RelayForm,
  RelayHttpResponse,
  RelayTransport,
  RelayVendorId,
  RelayVendorSupport,
} from './types.js';
import { isRelayVendorId } from './types.js';
import {
  BLUEBUBBLES_MAX_SENDS_PER_DAY,
  BLUEBUBBLES_MOCK_SERVER_URL,
  blueBubblesServerOrigin,
  createBlueBubblesVendor,
  relayVendor,
} from './vendors/index.js';
import { isLoopbackHttpOrigin } from './vendors/shared.js';

export type RelayEnv = Readonly<Record<string, string | undefined>>;

export interface RelayEnvConfig {
  /** `TRAV_CHANNEL=imessage_relay`. */
  readonly enabled: boolean;
  readonly vendor: RelayVendorId;
  /** True only when enabled, `TRAV_RELAY_LIVE=1`, the key(s), the line and (BlueBubbles) the server URL are set. */
  readonly live: boolean;
  /** Why the mode is what it is (no values). */
  readonly reason: string;
  /** Trav's line address (`TRAV_RELAY_LINE`); a fictional number in mock mode. */
  readonly line: string;
  readonly port: number;
  /** BlueBubbles only, live only: the server origin from `TRAV_BLUEBUBBLES_URL`. */
  readonly serverUrl?: string;
  /** BlueBubbles only: `TRAV_BLUEBUBBLES_PRIVATE_API=1` (tapbacks and inline replies out). */
  readonly privateApi: boolean;
  /** `TRAV_RELAY_CONTACT_NAME`, comma-separated, "Trav" itself left out (mention.ts). */
  readonly contactNames: readonly string[];
}

/** The fictional line the mock relay uses (NANP 555-0100…0199 numbers are reserved for fiction). */
export const MOCK_RELAY_LINE = '+16175550100';
export const MOCK_RELAY_KEY = 'mock-relay-key';
export const MOCK_RELAY_SECRET = 'mock-relay-webhook-secret';

const nonEmpty = (v: string | undefined): boolean => v !== undefined && v.trim().length > 0;

/** Photon: the bearer key. Sendblue: key id and secret. BlueBubbles: the server password. */
export function relayKeysPresent(vendor: RelayVendorId, env: RelayEnv): boolean {
  if (!nonEmpty(env['TRAV_RELAY_API_KEY'])) return false;
  return vendor === 'sendblue' ? nonEmpty(env['TRAV_RELAY_API_SECRET']) : true;
}

/** Characters a webhook secret may use to travel in a URL unchanged (RFC 3986 unreserved). */
export const URL_SAFE_SECRET = /^[A-Za-z0-9._~-]+$/;

/**
 * BlueBubbles' extra live gates (nothing echoed back): a usable server
 * origin, and a webhook secret that survives being a URL query value as
 * typed (a `+`, `&`, `#` or `%` would arrive changed and every delivery fail).
 */
function blueBubblesServer(env: RelayEnv): { origin?: string; problem?: string } {
  const raw = env['TRAV_BLUEBUBBLES_URL'];
  if (!nonEmpty(raw)) return { problem: 'TRAV_BLUEBUBBLES_URL is not set' };
  const secret = env['TRAV_RELAY_WEBHOOK_SECRET']?.trim() ?? '';
  if (secret.length > 0 && !URL_SAFE_SECRET.test(secret)) {
    return {
      problem:
        'TRAV_RELAY_WEBHOOK_SECRET must be URL-safe for bluebubbles (letters, digits, - . _ ~; e.g. openssl rand -hex 32)',
    };
  }
  try {
    return { origin: blueBubblesServerOrigin(raw!) };
  } catch (e) {
    return { problem: e instanceof Error ? e.message : 'TRAV_BLUEBUBBLES_URL is invalid' };
  }
}

export function resolveRelayConfig(env: RelayEnv): RelayEnvConfig {
  const enabled = env['TRAV_CHANNEL'] === 'imessage_relay';
  const rawVendor = (env['TRAV_RELAY_VENDOR'] ?? '').trim().toLowerCase();
  if (rawVendor !== '' && !isRelayVendorId(rawVendor)) {
    throw new Error(
      `TRAV_RELAY_VENDOR must be photon, sendblue or bluebubbles, got "${rawVendor.slice(0, 20)}"`,
    );
  }
  const vendor: RelayVendorId = rawVendor === '' ? 'photon' : (rawVendor as RelayVendorId);
  const wantsLive = env['TRAV_RELAY_LIVE'] === '1';
  const keys = relayKeysPresent(vendor, env);
  // The line's own address is a live gate too: without it Trav can't tell its
  // own echoes from members, and must never send as the fictional mock line.
  const lineSet = nonEmpty(env['TRAV_RELAY_LINE']);
  // A self-hosted line also needs to know where its server is.
  const server = vendor === 'bluebubbles' ? blueBubblesServer(env) : {};
  const serverOk = server.problem === undefined;
  const live = enabled && wantsLive && keys && lineSet && serverOk;
  const reason = !enabled
    ? 'relay off (TRAV_CHANNEL is not imessage_relay)'
    : live
      ? `live ${vendor} (TRAV_RELAY_LIVE=1, key and line set${vendor === 'bluebubbles' ? ', server URL set' : ''})`
      : wantsLive
        ? !keys
          ? `mock relay: TRAV_RELAY_LIVE=1 but the ${vendor} key is not set`
          : !lineSet
            ? 'mock relay: TRAV_RELAY_LIVE=1 but TRAV_RELAY_LINE is not set'
            : `mock relay: TRAV_RELAY_LIVE=1 but ${server.problem ?? 'the server URL is invalid'}`
        : keys
          ? 'mock relay: key set but TRAV_RELAY_LIVE is not 1'
          : 'mock relay (no key, TRAV_RELAY_LIVE unset)';
  const portRaw = env['TRAV_RELAY_PORT'];
  const port =
    portRaw !== undefined && /^\d{2,5}$/.test(portRaw) ? Number(portRaw) : DEFAULT_RELAY_PORT;
  const line = live ? env['TRAV_RELAY_LINE']!.trim() : MOCK_RELAY_LINE;
  return {
    enabled,
    vendor,
    live,
    reason,
    line,
    port,
    ...(live && server.origin !== undefined ? { serverUrl: server.origin } : {}),
    privateApi: vendor === 'bluebubbles' && env['TRAV_BLUEBUBBLES_PRIVATE_API'] === '1',
    contactNames: parseContactNames(env['TRAV_RELAY_CONTACT_NAME']),
  };
}

/** One safe status line for logs: mode and which variables are set, never their values. */
export function describeRelayConfig(config: RelayEnvConfig, env: RelayEnv): string {
  const set = (name: string): string => `${name}=${nonEmpty(env[name]) ? 'set' : 'unset'}`;
  return [
    `relay ${config.vendor}: ${config.reason}`,
    set('TRAV_RELAY_API_KEY'),
    ...(config.vendor === 'sendblue' ? [set('TRAV_RELAY_API_SECRET')] : []),
    ...(config.vendor === 'bluebubbles' ? [set('TRAV_BLUEBUBBLES_URL')] : []),
    set('TRAV_RELAY_WEBHOOK_SECRET'),
    set('TRAV_RELAY_LINE'),
  ].join(' · ');
}

type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | FormData;
    signal?: AbortSignal;
    /** Always `manual`: a 3xx comes back as a failed reply, never followed off the origin. */
    redirect?: 'manual';
  },
) => Promise<{
  status: number;
  headers: { forEach(cb: (value: string, key: string) => void): void };
  text(): Promise<string>;
}>;

export interface LiveTransportOptions {
  /** The vendor API origin, e.g. `https://api.photon.codes`. Every request must stay on it. */
  readonly origin: string;
  readonly fetch: FetchLike;
  /** Per-request timeout for a JSON request. Default 10 s. */
  readonly timeoutMs?: number;
  /** Per-request timeout for a multipart upload. Default: `timeoutMs`. */
  readonly formTimeoutMs?: number;
  /**
   * Also accept an `http:` origin on 127.0.0.1 / localhost (a self-hosted
   * BlueBubbles server on the same Mac). Default false: https only.
   */
  readonly allowLoopbackHttp?: boolean;
}

/** A `RelayForm` (plain data from a vendor module) → the multipart body fetch sends. */
function formDataOf(form: RelayForm): FormData {
  const data = new FormData();
  for (const [k, v] of Object.entries(form.fields)) data.append(k, v);
  for (const f of form.files) {
    data.append(
      f.field,
      new Blob([Buffer.from(f.base64, 'base64')], { type: f.mimeType }),
      f.fileName,
    );
  }
  return data;
}

/**
 * The only code that sends a request to a relay vendor. Built only by
 * `createRelayFromEnv` when live is enabled (or by a test with a fake fetch,
 * or against a fake vendor server on 127.0.0.1).
 */
export function createLiveRelayTransport(options: LiveTransportOptions): RelayTransport {
  const origin = new URL(options.origin).origin;
  const httpOk = options.allowLoopbackHttp === true && isLoopbackHttpOrigin(origin);
  if (!origin.startsWith('https://') && !httpOk)
    throw new Error('live relay transport requires an https origin');
  const timeoutMs = options.timeoutMs ?? 10_000;
  const formTimeoutMs = options.formTimeoutMs ?? timeoutMs;
  return async (request) => {
    const url = new URL(request.url);
    if (url.origin !== origin) throw new Error(`refusing a relay request outside ${origin}`);
    if (request.form !== undefined && request.body !== undefined) {
      throw new Error('a relay request has either a JSON body or a form, not both');
    }
    const payload =
      request.form !== undefined
        ? formDataOf(request.form)
        : request.body !== undefined
          ? JSON.stringify(request.body)
          : undefined;
    const signal = AbortSignal.timeout(request.form !== undefined ? formTimeoutMs : timeoutMs);
    let res: Awaited<ReturnType<FetchLike>>;
    let text: string;
    try {
      res = await options.fetch(url.toString(), {
        method: request.method,
        // fetch sets the multipart content-type (with its boundary) itself.
        headers: { ...request.headers },
        ...(payload !== undefined ? { body: payload } : {}),
        signal,
        redirect: 'manual',
      });
      text = await res.text();
    } catch (e) {
      // A timeout is its own error: the request may have arrived, so the
      // core never retries it where that could send twice (T-229 r2).
      if (signal.aborted) throw new RelayTimeoutError();
      throw e;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    let body: unknown;
    try {
      body = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    const out: RelayHttpResponse = { status: res.status, headers, body };
    return out;
  };
}

/** BlueBubbles text and tapback sends: the server answers once the row appears in Messages. */
export const BLUEBUBBLES_TEXT_TIMEOUT_MS = 30_000;
/** BlueBubbles attachment uploads (a QR code): the file goes in before the row appears. */
export const BLUEBUBBLES_ATTACHMENT_TIMEOUT_MS = 60_000;

// ------------------------------------------------- live downloads (T-229)

export type LiveGetFailure =
  'outside_origin' | 'redirect' | 'http_status' | 'too_large' | 'timeout' | 'network';

/** A capped GET. Failures carry a reason label only: never the URL, a header or the body. */
export type LiveGetResult =
  | { readonly ok: true; readonly bytes: Buffer }
  | {
      readonly ok: false;
      readonly reason: LiveGetFailure;
      readonly status?: number;
      /** `too_large`: the first bytes, so the caller can still tell what the file was. */
      readonly head?: Buffer;
    };

/**
 * `timeoutMs`: this request's own limit, when shorter than the getter's
 * (T-229 r4: what is left of a download's budget).
 */
export type LiveGet = (
  url: string,
  opts?: { readonly timeoutMs?: number },
) => Promise<LiveGetResult>;

/** The part of `fetch` a download uses (a streamed body). */
export type DownloadFetchLike = (
  url: string,
  init: {
    method: 'GET';
    headers: Record<string, string>;
    signal: AbortSignal;
    redirect: 'manual';
  },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
}>;

export interface LiveGetOptions {
  /** Every URL must be on this origin. */
  readonly origin: string;
  /** Bytes past this abort the download (`too_large`). */
  readonly maxBytes: number;
  /** Default `globalThis.fetch`. */
  readonly fetch?: DownloadFetchLike;
  /** Whole download, headers and body. Default `LIVE_GET_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** Also accept an `http:` origin on loopback (BlueBubbles on the same Mac). Default false. */
  readonly allowLoopbackHttp?: boolean;
}

export const LIVE_GET_TIMEOUT_MS = 20_000;
/** Bytes kept for `head` on a `too_large` failure (enough for any magic number). */
const HEAD_BYTES = 64;

/**
 * The only code that downloads from a relay vendor (an inbound attachment on
 * a self-hosted server, or a read-only status call). The same rules as
 * `createLiveRelayTransport`: the one origin, `http` only on loopback, no
 * redirects followed, a timeout; plus a byte cap enforced while the body
 * streams in. It never throws: every failure is a reason label.
 */
export function createLiveGet(options: LiveGetOptions): LiveGet {
  const origin = new URL(options.origin).origin;
  const httpOk = options.allowLoopbackHttp === true && isLoopbackHttpOrigin(origin);
  if (!origin.startsWith('https://') && !httpOk) {
    throw new Error('live download requires an https origin');
  }
  const maxBytes = Math.max(1, Math.floor(options.maxBytes));
  const timeoutMs = options.timeoutMs ?? LIVE_GET_TIMEOUT_MS;
  const f = options.fetch ?? (globalThis.fetch as unknown as DownloadFetchLike);
  return async (raw, opts) => {
    const limitMs = Math.max(1, Math.min(timeoutMs, opts?.timeoutMs ?? timeoutMs));
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { ok: false, reason: 'outside_origin' };
    }
    if (url.origin !== origin || url.username !== '' || url.password !== '') {
      return { ok: false, reason: 'outside_origin' };
    }
    const controller = new AbortController();
    let timedOut = false;
    // Every await races this, so the timeout holds even if a body ignores the signal.
    let expire: (e: Error) => void = () => undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      expire = reject;
    });
    expired.catch(() => undefined);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      expire(new Error('timeout'));
    }, limitMs);
    timer.unref?.();
    const within = <T>(p: Promise<T>): Promise<T> => Promise.race([p, expired]);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const res = await within(
        f(url.toString(), {
          method: 'GET',
          headers: {},
          signal: controller.signal,
          redirect: 'manual',
        }),
      );
      if (res.status !== 200) {
        void res.body?.cancel().catch(() => undefined);
        const redirect = res.status === 0 || (res.status >= 300 && res.status < 400);
        return { ok: false, reason: redirect ? 'redirect' : 'http_status', status: res.status };
      }
      const declared = Number(res.headers.get('content-length') ?? Number.NaN);
      const declaredTooBig = Number.isFinite(declared) && declared > maxBytes;
      reader = res.body?.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      while (reader !== undefined) {
        const { done, value } = await within(reader.read());
        if (done) break;
        const chunk = Buffer.from(value);
        chunks.push(chunk);
        size += chunk.length;
        if (size > maxBytes || (declaredTooBig && size >= HEAD_BYTES)) {
          void reader.cancel().catch(() => undefined);
          controller.abort();
          const head = Buffer.concat(chunks).subarray(0, HEAD_BYTES);
          return { ok: false, reason: 'too_large', head };
        }
      }
      if (declaredTooBig) {
        return {
          ok: false,
          reason: 'too_large',
          head: Buffer.concat(chunks).subarray(0, HEAD_BYTES),
        };
      }
      return { ok: true, bytes: Buffer.concat(chunks, size) };
    } catch {
      // Not awaited: a body that ignores cancel must not hang the caller.
      void reader?.cancel().catch(() => undefined);
      controller.abort();
      return { ok: false, reason: timedOut ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface InboundMediaFromEnvOptions {
  readonly env: RelayEnv;
  /** The receipt reader's `.trav/attachments/`. */
  readonly dir: string;
  /** The server's clock (`clock.nowMs`): download names and pruning. */
  readonly now: () => number;
  /** Only read on a live BlueBubbles line. Default `globalThis.fetch`. */
  readonly fetch?: DownloadFetchLike;
  /** Wait between download retries. Default: a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onDiagnostic?: (d: InboundMediaDiagnostic) => void;
}

/**
 * `resolveInboundMedia` for a live BlueBubbles line (downloads into `dir`), or
 * undefined for every other line: the mock relay and the paid vendors keep
 * their own behaviour.
 */
export function createInboundMediaFromEnv(
  options: InboundMediaFromEnvOptions,
): ((attachment: Attachment) => Promise<Attachment | undefined>) | undefined {
  const config = resolveRelayConfig(options.env);
  if (!config.enabled || !config.live || config.vendor !== 'bluebubbles') return undefined;
  if (config.serverUrl === undefined) return undefined;
  const get = createLiveGet({
    origin: config.serverUrl,
    maxBytes: INBOUND_MEDIA_MAX_BYTES,
    allowLoopbackHttp: true,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
  });
  return createBlueBubblesInboundMedia({
    serverUrl: config.serverUrl,
    password: options.env['TRAV_RELAY_API_KEY']!.trim(),
    dir: options.dir,
    now: options.now,
    get,
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    ...(options.onDiagnostic !== undefined ? { onDiagnostic: options.onDiagnostic } : {}),
  });
}

export interface RelayFromEnvOptions extends Omit<
  RelayChannelOptions,
  'vendor' | 'transport' | 'auth' | 'webhookSecret' | 'line' | 'mode' | 'clock'
> {
  readonly env: RelayEnv;
  readonly clock: Clock;
  /** The mock relay's transport; used whenever live is not enabled. */
  readonly mockTransport: RelayTransport;
  /** Only read when live is enabled. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
}

export interface RelayFromEnv {
  readonly config: RelayEnvConfig;
  /** Unpaced: wrap it with `withOutboundPacing(channel, { clock, ...pacing })` (T-071). */
  readonly channel: RelayChannel;
  /** The vendor's pacing defaults (a self-hosted BlueBubbles line gets a lower daily cap). */
  readonly pacing: RelayPacingDefaults;
}

export interface RelayPacingDefaults {
  readonly maxSendsPerDay?: number;
  /**
   * Pacing tries per message, equal to the core's `RELAY_PART_TRIES`, so the
   * queue's last try on a split send ends degraded, never "never sent" (D-052 §7).
   */
  readonly maxAttempts: number;
  /** Wire messages per outbound message, so the cap counts what the line actually sends. */
  readonly wireSendsOf: (message: OutboundMessage) => number;
}

/**
 * How many vendor sends `createRelayChannel` makes for a message: the text
 * rides with the first images where the vendor allows it; otherwise (BlueBubbles)
 * it goes alone first and every image is its own send. An upper bound: an
 * image the core later skips still counts.
 */
export function relayWireSends(support: RelayVendorSupport, message: OutboundMessage): number {
  const images = (message.images ?? []).length;
  const per = Math.max(1, support.mediaPerMessage);
  const textAlone = !support.textWithMedia && message.text.length > 0 && images > 0 ? 1 : 0;
  return Math.max(1, textAlone + Math.ceil(images / per));
}

/** Per-vendor T-071 pacing: every line counts wire sends; a self-hosted BlueBubbles line gets a lower cap. */
export function relayPacingDefaults(vendor: RelayVendorId): RelayPacingDefaults {
  const support = relayVendor(vendor).support;
  const wireSendsOf = (message: OutboundMessage): number => relayWireSends(support, message);
  return vendor === 'bluebubbles'
    ? { maxSendsPerDay: BLUEBUBBLES_MAX_SENDS_PER_DAY, maxAttempts: RELAY_PART_TRIES, wireSendsOf }
    : { maxAttempts: RELAY_PART_TRIES, wireSendsOf };
}

/**
 * The relay channel the environment asks for, or undefined when the relay is
 * off. Mock unless `TRAV_RELAY_LIVE=1` and the key are both set.
 */
export function createRelayFromEnv(options: RelayFromEnvOptions): RelayFromEnv | undefined {
  const { env, mockTransport, fetch: injectedFetch, ...rest } = options;
  const config = resolveRelayConfig(env);
  if (!config.enabled) return undefined;
  // A live BlueBubbles line talks to its own server; the mock uses the fake one.
  const vendor =
    config.vendor === 'bluebubbles' && config.live && config.serverUrl !== undefined
      ? createBlueBubblesVendor({ serverUrl: config.serverUrl, privateApi: config.privateApi })
      : config.vendor === 'bluebubbles'
        ? createBlueBubblesVendor({
            serverUrl: BLUEBUBBLES_MOCK_SERVER_URL,
            privateApi: config.privateApi,
          })
        : relayVendor(config.vendor);
  let transport: RelayTransport;
  let auth: RelayAuth;
  let webhookSecret: string;
  if (config.live) {
    const f = injectedFetch ?? (globalThis.fetch as unknown as FetchLike);
    transport = createLiveRelayTransport({
      origin: vendor.baseUrl,
      fetch: f,
      // Only a self-hosted server may sit on plain http, and only on loopback.
      allowLoopbackHttp: config.vendor === 'bluebubbles',
      // An AppleScript send answers only once Messages shows the row, and an
      // upload once the file is in: longer waits, so a delivered message is
      // not reported failed (a timeout is final, never re-sent).
      ...(config.vendor === 'bluebubbles'
        ? {
            timeoutMs: BLUEBUBBLES_TEXT_TIMEOUT_MS,
            formTimeoutMs: BLUEBUBBLES_ATTACHMENT_TIMEOUT_MS,
          }
        : {}),
    });
    auth = {
      apiKey: env['TRAV_RELAY_API_KEY']!.trim(),
      ...(nonEmpty(env['TRAV_RELAY_API_SECRET'])
        ? { apiSecret: env['TRAV_RELAY_API_SECRET']!.trim() }
        : {}),
    };
    // Live with no webhook secret refuses every delivery (fail closed).
    webhookSecret = env['TRAV_RELAY_WEBHOOK_SECRET']?.trim() ?? '';
  } else {
    transport = mockTransport;
    auth = { apiKey: MOCK_RELAY_KEY, apiSecret: MOCK_RELAY_KEY };
    webhookSecret = MOCK_RELAY_SECRET;
  }
  const channel = createRelayChannel({
    ...rest,
    vendor,
    transport,
    auth,
    webhookSecret,
    line: config.line,
    mode: config.live ? 'live' : 'mock',
    ...(config.contactNames.length > 0 && rest.travNames === undefined
      ? { travNames: config.contactNames }
      : {}),
  });
  return { config, channel, pacing: relayPacingDefaults(config.vendor) };
}
