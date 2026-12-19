/**
 * The Trav server (T-188, D-056): one long-running process that is Trav on a
 * relay line. It owns
 *
 * - the HTTP endpoint: `POST /relay/webhook` (the vendor's signed delivery,
 *   through `RelayChannel.handleWebhook`), `GET /healthz`, and in the dev demo
 *   only, `POST /dev/say` (a member's line, signed by the mock relay);
 * - the runtime: `createTravRuntime` over SQLite stores (`node:sqlite`, T-185),
 *   the relay channel (`createRelayFromEnv`: the in-process fake relay unless
 *   every TRAV_RELAY_LIVE gate is set) behind T-071 pacing;
 * - the scheduler on the real clock: every `tickMs` it drains due jobs
 *   (Morning After, daily settle-up, digests, card imports, expiries, Wrapped)
 *   through `agent.runScheduled`, and lets the pacing queue drain;
 * - the server-level commands (`commands.ts`): STOP / START and
 *   "@trav delete my data", answered before the agent sees the message;
 * - structured logs (`log.ts`): ids, counts and kinds only.
 *
 * Every inbound event and every scheduled job runs in one serial queue, so a
 * job never interleaves with a turn (the agent's caches are single-writer,
 * D-054 §7).
 *
 * What survives a restart (the SQLite file): groups, members, trips, the
 * ledger, bookings, audit, the agent's runtime state and dedupe keys, the
 * scheduler queue (T-185), the relay's dedupe keys (`seenKeys('relay')`), the
 * vendor id → Trav id map and chat rosters (`relayState.ts`), and the opt-out
 * list. Pacing counters are in memory (a restart resets the day's count).
 */
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type {
  ChannelAdapter,
  ChannelTimers,
  DownloadFetchLike,
  FxFetch,
  InboundEvent,
  InboundMessage,
  MockRelay,
  PacedChannel,
  RelayChannel,
  RelayEnv,
  RelayEnvConfig,
  WeatherAdapter,
  HolidaysAdapter,
} from '@trav/adapters';
import {
  createInboundMediaFromEnv,
  createMockWeather,
  createOpenMeteoWeather,
  createMemoryMediaHost,
  createMockRelay,
  createRelayFromEnv,
  createRelayWebhookHandler,
  createSerialQueue,
  normalizeRelayAddress,
  readBody,
  resolveRelayConfig,
  systemChannelTimers,
  withOutboundPacing,
} from '@trav/adapters';
import type { ModelClient, ProviderRegistry, TravRuntime, TurnResult } from '@trav/agent';
import {
  createTravRuntime,
  defaultAttachmentsDir,
  familyNoticeAt,
  familySalvageFromEnv,
  familyNoticeJob,
  sendTurn,
} from '@trav/agent';
import type {
  Clock,
  Group,
  IdGenerator,
  IsoDateTime,
  Member,
  OutboundMessage,
  Stores,
} from '@trav/core';
import { createUlidIdGenerator, ledger } from '@trav/core';
import { createSqliteStores } from '@trav/core/storage';
import {
  ALREADY_DELETED_TEXT,
  DELETED_FAMILY_TEXT,
  DELETED_TEXT,
  NOTHING_TO_DELETE_TEXT,
  START_TEXT,
  STOP_DM_TEXT,
  STOP_GROUP_TEXT,
  createOptOutList,
  parseCommand,
  senderOf,
  type OptOutList,
  type ServerCommand,
} from './commands.js';
import type { ServerConfig } from './config.js';
import { LOOPBACK } from './config.js';
import { resolveServerBookings } from './bookings.js';
import { resolveServerSources, serverFxOption, type ServerSources } from './sources.js';
import {
  holidaysConfigFor,
  logHolidayEvent,
  resolveHolidaysSource,
  type HolidaysSourceKind,
} from './holidays.js'; // T-262, T-289
import { monotonicMs } from './clock.js';
import type { Logger } from './log.js';
import { errorKind } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import {
  emptyProvisionReport,
  familyModeStatusOf,
  provisionGroups,
  seedBarcelonaOnRelay,
  spendPeopleOf,
} from './provision.js';
import type { RelayState } from './relayState.js';
import { createAliasDirectory } from './aliases.js';
import { createRelayState, looksLikeAddress } from './relayState.js';
import { createRelayDmChatStore } from './relayDmChats.js';

/**
 * T-283: the group's local time zone for quiet hours: its current (or
 * planned) trip's, else its latest trip's, else this machine's own zone (the
 * Mac mini sits where its owner lives).
 */
export function groupTimeZone(stores: Stores, groupId: string, now: IsoDateTime): string {
  return (
    stores.group.trips.current(groupId, now)?.timeZone ??
    stores.group.trips.listByGroup(groupId).at(-1)?.timeZone ??
    new Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}

/** Relay dedupe keys kept (the core's own in-memory default). */
export const RELAY_SEEN_CAP = 10_000;
export const DEV_SAY_PATH = '/dev/say';
export const HEALTH_PATH = '/healthz';
/** How long `close()` keeps ticking the pacing queue before it gives up (r1 #6). */
export const CLOSE_DRAIN_MS = 5_000;
const CLOSE_DRAIN_STEP_MS = 100;
/** Relay diagnostics whose detail can hold vendor-supplied text: logged by type only. */
export const VENDOR_TEXT_DIAGNOSTICS: ReadonlySet<string> = new Set(['send_failed', 'send_retry']);

export interface TravServerOptions {
  readonly config: ServerConfig;
  /** The environment (relay gates, model key). Never logged. */
  readonly env: RelayEnv;
  readonly clock: Clock;
  readonly log: Logger;
  /** Default: SQLite at `config.sqlitePath` (`.trav/trav.sqlite`). */
  readonly stores?: Stores;
  readonly ids?: IdGenerator;
  /** Groups to provision at boot (the groups file). */
  readonly groups?: readonly ProvisionedGroup[];
  /** Test seams: the mock providers stand in for systems that outlive the process. */
  readonly providers?: Partial<ProviderRegistry>;
  readonly model?: ModelClient;
  /** Test seam: the fake relay (default: a fresh one over the known chats). */
  readonly mockRelay?: (chats: ReturnType<RelayState['chats']>) => MockRelay;
  /** Pacing timers. Default: real (unref'd) timers; `false` = only `tick()` drains. */
  readonly timers?: ChannelTimers | false;
  /** Relay send backoff and inbound download retry waits. Default: real timers. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** `strict` in tests; default `log` (a voice slip is logged, not a dropped reply). */
  readonly voice?: 'strict' | 'log';
  /** How long `close()` drains the pacing queue (default `CLOSE_DRAIN_MS`). */
  readonly closeDrainMs?: number;
  /** T-229 test seams: where a live BlueBubbles line saves photos, and its download `fetch`. */
  readonly attachmentsDir?: string;
  readonly downloadFetch?: DownloadFetchLike;
  /** T-260 test seam: the weather provider, instead of the one `TRAV_WEATHER` picks. */
  readonly weather?: WeatherAdapter;
  /** T-262 test seam: the holidays provider (with the static fallback), instead of `TRAV_HOLIDAYS`'s. */
  readonly holidays?: HolidaysAdapter;
  /** T-261 test seam: the live FX adapter's `fetch` (recorded Frankfurter answers in tests). */
  readonly fxFetch?: FxFetch;
}

export interface ServerHealth {
  readonly ok: boolean;
  readonly mode: 'live' | 'mock';
  readonly vendor: string;
  readonly model: 'live' | 'offline';
  /** T-227: whether Trav books on this line (off by default when live). */
  readonly bookings: 'on' | 'off';
  /** T-235: reference FX rates (`none` on a live line: Trav asks for the trip-currency amount). */
  readonly fx: ServerSources['fx'];
  /** T-235: mock card, email and album sources (`none` on a live line). */
  readonly imports: ServerSources['imports'];
  /** T-260: where weather comes from (`none` by default on a live line). */
  readonly weather: ServerSources['weather'];
  /** T-262: where public holidays come from (`none` unless TRAV_HOLIDAYS is set). */
  readonly holidays: HolidaysSourceKind;
  readonly groups: number;
  readonly jobs: number;
  readonly queued: number;
  readonly uptimeS: number;
}

export interface TravServer {
  readonly config: ServerConfig;
  readonly relayConfig: RelayEnvConfig;
  /** T-227 (D-058): `off` on a live line unless the env says otherwise (and `on` there is refused). */
  readonly bookings: 'on' | 'off';
  /** SC-52: `TRAV_FAMILY_SALVAGE` as the server runs it (experimental; never where a minor is known). */
  readonly familySalvage: 'on' | 'off';
  /** T-235 (D-066): the FX and import sources (no mock on a live line). */
  readonly sources: ServerSources;
  /** T-262: `TRAV_HOLIDAYS` as the server runs it. */
  readonly holidays: HolidaysSourceKind;
  readonly runtime: TravRuntime;
  readonly stores: Stores;
  readonly relay: RelayChannel;
  readonly paced: PacedChannel;
  /** The fake relay (the transport whenever the line is not live). */
  readonly mock: MockRelay;
  readonly optOuts: OptOutList;
  readonly http: Server;
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /** Binds `config.host:config.port` (127.0.0.1 in dev) and starts the scheduler. */
  listen(): Promise<{ readonly host: string; readonly port: number }>;
  /** One scheduler pass: due jobs, then the pacing queue. */
  tick(): Promise<readonly TurnResult[]>;
  /** Resolves when every queued turn and job so far has finished. */
  idle(): Promise<void>;
  health(): ServerHealth;
  /** Stops the scheduler and the listener, then closes the stores. */
  close(): Promise<void>;
}

/** The relay environment the server runs with. A dev demo is never live. */
export function serverRelayEnv(env: RelayEnv, demo: boolean): RelayEnv {
  const out: Record<string, string | undefined> = { ...env, TRAV_CHANNEL: 'imessage_relay' };
  if (demo) delete out['TRAV_RELAY_LIVE'];
  return out;
}

function isLoopbackName(name: string): boolean {
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]';
}

/** `Host` header → lower-cased name without the port. */
export function hostName(host: string | undefined): string | undefined {
  if (host === undefined) return undefined;
  return host.replace(/:\d+$/, '').toLowerCase();
}

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

/** `application/json`, with or without parameters (`; charset=utf-8`). */
export function isJsonContentType(value: string | undefined): boolean {
  return value !== undefined && /^application\/json\s*(?:;|$)/i.test(value.trim());
}

/** Known paths by name for logs (anything else is `other`, so a probe's path is never echoed). */
function pathLabel(pathname: string, webhookPath: string): string {
  if (pathname === webhookPath) return 'webhook';
  if (pathname === HEALTH_PATH) return 'health';
  if (pathname === DEV_SAY_PATH) return 'dev_say';
  return 'other';
}

export function createTravServer(options: TravServerOptions): TravServer {
  const { config, clock, log } = options;
  const closeDrainMs = Math.max(0, options.closeDrainMs ?? CLOSE_DRAIN_MS);
  const demo = config.demo !== undefined;
  const bootMs = clock.nowMs();
  // T-227 (D-058): off by default on a live line; `on` there is refused (the
  // providers are mocks), before anything is opened or provisioned.
  const liveLine = resolveRelayConfig(serverRelayEnv(options.env, demo)).live;
  const bookings = resolveServerBookings(options.env['TRAV_BOOKINGS'], { live: liveLine });
  // SC-52: the experimental family sentence salvage (T-364), off unless exactly `on`. The loop
  // never salvages in a group with a known minor whatever this says; the doctor FAILs `on` for
  // any family or age-unconfirmed group, and the startup line names it.
  const familySalvage = familySalvageFromEnv(options.env['TRAV_FAMILY_SALVAGE']);
  // T-235 (D-066): no fixture FX and no mock card, email or album source on a live line.
  const sources = resolveServerSources(options.env, { live: liveLine });
  // T-260: the weather provider for `sources.weather` (a test may pass its own).
  const weatherAdapter =
    options.weather ??
    (sources.weather === 'live'
      ? createOpenMeteoWeather()
      : sources.weather === 'fixture'
        ? createMockWeather({ clock })
        : undefined);
  // T-262: TRAV_HOLIDAYS (none unless set; a test may pass its own provider).
  const holidaySource = resolveHolidaysSource(options.env);
  const holidays = holidaysConfigFor(holidaySource, options.holidays);
  const ids = options.ids ?? createUlidIdGenerator(clock);
  const stores =
    options.stores ??
    createSqliteStores({
      clock,
      ids,
      ...(config.sqlitePath !== undefined ? { sqlitePath: config.sqlitePath } : {}),
    });

  // ---- groups the server knows (before the runtime, so it schedules their recaps)
  if (config.demo === 'barcelona') seedBarcelonaOnRelay(stores);
  const ageReport = emptyProvisionReport();
  const created = provisionGroups(stores, options.groups ?? [], clock.now(), ageReport);
  if (created.length > 0) log.info('groups.provisioned', { count: created.length });
  // T-277 r2/r3: each group's family mode as it will run (from the store,
  // after provisioning), in plain words, ids and counts only.
  for (const spec of options.groups ?? []) {
    const group = stores.group.groups.get(spec.groupId);
    if (group === undefined) continue;
    const state = familyModeStatusOf(
      group,
      stores.group.members.listByGroup(spec.groupId),
      clock.now(),
    );
    if (state.unprotected)
      log.warn('group.family_mode', { groupId: spec.groupId, note: state.note });
    else log.info('group.family_mode', { groupId: spec.groupId, note: state.note });
  }
  for (const x of ageReport.ageMismatches) {
    // r3: the file's birth date says adult, the store says under 18: kept under 18.
    log.warn('group.age_mismatch', { groupId: x.groupId, detail: x.memberId });
  }
  for (const x of ageReport.ageRepaired) {
    // T-283: a stored adult whose stored birth date can't be read is an unknown age again.
    log.warn('group.age_unreadable', { groupId: x.groupId, detail: x.memberId });
  }
  // T-231: every listed handle of a provisioned member is that member.
  const aliases = createAliasDirectory(stores, options.groups ?? []);
  // (A setup that never finished, under a handle that is now someone's alias,
  // is removed once the runtime exists, with its `member.left` audit row.)
  if (aliases.unlistedSenderIds.length > 0) {
    // r3 #5: ids only. Their DMs go to a listed handle; see docs/MACMINI.md.
    log.warn('aliases.unlisted_sender', {
      count: aliases.unlistedSenderIds.length,
      detail: aliases.unlistedSenderIds.join(','),
    });
  }

  // ---- the line
  const relayState = createRelayState(stores, undefined, (memberId) =>
    aliases.preferredAddress(memberId),
  );
  const optOuts = createOptOutList(stores);
  // r3 #6: a STOP sent from a handle before it was listed is keyed by that
  // handle; the member is now one address (their senderId), so it moves there.
  let carried = 0;
  for (const spec of options.groups ?? []) {
    for (const pm of spec.members) {
      const member = stores.group.members.get(pm.memberId);
      if (member === undefined) continue;
      for (const a of aliases.aliasesOf(member.memberId)) {
        if (a === member.senderId || !optOuts.has(a)) continue;
        if (!optOuts.has(member.senderId)) optOuts.add(member.senderId, clock.now());
        optOuts.remove(a);
        carried += 1;
      }
    }
  }
  if (carried > 0) log.info('optout.carried', { count: carried });
  const relayEnv = serverRelayEnv(options.env, demo);
  const mock =
    options.mockRelay?.(relayState.chats()) ??
    createMockRelay({
      vendor: resolveRelayConfig(relayEnv).vendor,
      clock,
      chats: relayState.chats(),
      media: createMemoryMediaHost(),
    });
  const fromEnv = createRelayFromEnv({
    env: relayEnv,
    clock,
    mockTransport: mock.transport,
    chats: relayState.chats(),
    resolveContact: (handle, memberId) => relayState.resolveContact(handle, memberId),
    seen: stores.group.runtime.seenKeys('relay', RELAY_SEEN_CAP),
    // T-229 r2: each member's DM thread as the line last reported it (`any;-;…`).
    dmChats: createRelayDmChatStore(stores),
    // Outbound images: a live BlueBubbles line uploads the bytes and never
    // touches this host (T-229); the fake relay and the paid lines publish here.
    media: mock.media,
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    // T-229: a live BlueBubbles line downloads a member's photo into
    // .trav/attachments/ for the receipt reader. The fake relay maps a member
    // upload back to its file; a paid live line hands the agent the vendor
    // URL, which the receipt reader never opens.
    resolveInboundMedia:
      createInboundMediaFromEnv({
        env: relayEnv,
        dir: options.attachmentsDir ?? defaultAttachmentsDir(),
        now: () => clock.nowMs(),
        ...(options.downloadFetch !== undefined ? { fetch: options.downloadFetch } : {}),
        ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
        onDiagnostic: (d) => log.info('relay.diagnostic', { type: d.type, detail: d.detail }),
      }) ?? (async (a) => mock.uploadedOriginal(a.uri) ?? a),
    // A send failure's detail is the vendor's own error text (live: not ours to
    // vouch for), so only its type is logged.
    onDiagnostic: (d) =>
      log.info('relay.diagnostic', {
        type: d.type,
        ...(VENDOR_TEXT_DIAGNOSTICS.has(d.type) ? {} : { detail: d.detail }),
      }),
  });
  if (fromEnv === undefined) throw new Error('the relay channel did not start');
  const relay = fromEnv.channel;
  const relayConfig = fromEnv.config;
  if (relayConfig.vendor !== mock.vendor && !relayConfig.live) {
    throw new Error('the fake relay and TRAV_RELAY_VENDOR disagree');
  }

  /** Confirmations that go out to a number that just opted out (sent once, then nothing). */
  const optOutExempt = new Set<string>();
  const guarded = guardChannel(relay, relayState, optOuts, optOutExempt, (why) =>
    log.info('send.refused', { reason: why }),
  );
  const timers = options.timers === false ? undefined : (options.timers ?? systemChannelTimers());
  const paced = withOutboundPacing(guarded, {
    clock,
    maxAttempts: fromEnv.pacing.maxAttempts,
    wireSendsOf: fromEnv.pacing.wireSendsOf,
    ...(fromEnv.pacing.maxSendsPerDay !== undefined
      ? { maxSendsPerDay: fromEnv.pacing.maxSendsPerDay }
      : {}),
    ...(timers !== undefined ? { timers } : {}),
    onFailure: (f) => log.warn('send.lost', { reason: f.reason }),
  });

  // ---- the runtime
  const runtime = createTravRuntime({
    channel: paced,
    clock,
    ids,
    stores,
    seed: 'none',
    // T-170 (D-055): an unknown number in a provisioned chat gets one setup
    // DM at its own address (`resolveContact` admits a pending row), then is a member.
    onboarding: true,
    bookings,
    familySalvage, // SC-52
    // T-261: `live` is Frankfurter (ECB reference rates) behind the rate cache.
    ...serverFxOption(sources.fx, {
      clock,
      stores,
      env: options.env,
      ...(options.fxFetch !== undefined ? { fetch: options.fxFetch } : {}),
    }),
    ...(sources.imports === 'none' ? { imports: 'off' as const } : {}),
    // T-260: weather only from TRAV_WEATHER (live: Open-Meteo; fixture: made-up days).
    ...(weatherAdapter !== undefined
      ? {
          weather: weatherAdapter,
          onWeatherEvent: (e: {
            type: string;
            groupId: string;
            count?: number;
            reason?: string;
          }) =>
            e.type === 'weather.failed'
              ? log.warn(e.type, { groupId: e.groupId, reason: e.reason })
              : log.info(e.type, { groupId: e.groupId, count: e.count, reason: e.reason }), // T-280
        }
      : {}),
    // T-262: public holidays only from TRAV_HOLIDAYS (static table or Nager.Date).
    ...(holidays !== undefined
      ? {
          holidays,
          // T-289: the demoted line keeps its reason code
          onHolidayEvent: (e: {
            type: string;
            countryCode: string;
            year: number;
            count?: number;
            reason?: string;
          }) => logHolidayEvent(log, e),
        }
      : {}),
    env: options.env,
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
    voice: options.voice ?? 'log',
    onLintViolation: (_o, violations) => log.warn('voice.violation', { count: violations.length }),
    // T-233 (D-062): web search events. Hosts, pattern names, kinds and
    // counts only; a page's text and a query never reach the log.
    // T-232 r2 #5: a lost morning is an error line (ids, date and a code only).
    onMorningLost: (e) =>
      log.error('morning.lost', { groupId: e.groupId, date: e.date, reason: e.reason }),
    onWebSearchEvent: (e) => {
      const fields = {
        groupId: e.groupId,
        count: e.count,
        host: e.host,
        kind: e.kind,
        reason: e.pattern ?? e.reason,
      };
      if (e.type === 'websearch.injection' || e.type === 'websearch.query_flagged')
        log.warn(e.type, fields);
      else log.info(e.type, fields);
    },
    // T-234 r2: the trip journal failed on a line; the turn went on silently.
    // Ids, the stage and an error code only, never the line.
    onJournalError: (e) => {
      log.error(e.type, { groupId: e.groupId, kind: e.stage, reason: e.code });
    },
    // T-244: one DM to each operator (groups file `"operator": true`; nobody
    // flagged: the first confirmed-adult lead, T-307) at 80% and 100% of TRAV_LIVE_BUDGET_USD.
    // The log line has the level and a count only, never an amount or an id.
    spendAlerts: true,
    // T-307 r1 #4: always passed. With no groups file (the Barcelona demo):
    // confirmed-adult leads in stores order, and no group counts as all
    // adults (a chat-set "everyone's 18+" never unlocks the numbers).
    spendPeople:
      (options.groups ?? []).length > 0
        ? spendPeopleOf(options.groups!)
        : { operators: [], allAdultsGroups: [] },
    onSpendAlert: (e) =>
      e.type === 'spend.alert_sent'
        ? log.info(e.type, { kind: `level_${String(e.level)}`, count: e.count })
        : log.warn(e.type, { kind: `level_${String(e.level)}`, count: e.count }),
    // r1 #1: an opted-out member has no DM lane for the agent. Their DMs drop
    // with the send path's honest count line, and their tickets are held
    // (the receipt says so) until START. The guard below stays as a backstop.
    dmHold: (memberId) => {
      const m = stores.group.members.get(memberId);
      return m !== undefined && optOuts.has(m.senderId);
    },
  });

  // T-231: a setup that never finished, under a handle that is now someone's
  // listed alias, is removed (r3 #10: through the runtime, so it is audited
  // `member.left` like any other removal and its setup DM job is cancelled).
  let merged = 0;
  for (const orphan of aliases.orphanedNewcomers) {
    if (runtime.agent.removePendingNewcomer(orphan.memberId, 'alias_listed')) merged += 1;
  }
  if (merged > 0 || aliases.conflicts > 0) {
    log.warn('aliases.merged', { count: merged, ignored: aliases.conflicts });
  }

  const queue = createSerialQueue();
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(step: () => Promise<T>): Promise<T> => {
    const run = queue(step);
    tail = run.catch(() => undefined);
    return run;
  };

  // T-277 r3: a stored group the groups file just put in family mode (a birth
  // date added, or "familyMode": true) gets the family-mode notice, as after
  // a roster change (VOICE §8; idempotent, audited). T-283: not in quiet
  // hours (21:00 to the group's morning time, trip time): then it is a stored
  // job at the morning time, so a restart in between keeps it. The
  // protections are on already either way.
  for (const groupId of ageReport.familyModeOn) {
    const group = stores.group.groups.get(groupId);
    if (group === undefined) continue;
    const later = familyNoticeAt(group, groupTimeZone(stores, groupId, clock.now()), clock.now());
    if (later !== undefined) {
      runtime.scheduler.schedule(familyNoticeJob(groupId, later));
      log.info('group.family_notice_deferred', { groupId, detail: later.slice(0, 16) });
      continue;
    }
    void enqueue(() => runtime.announceFamilyMode(groupId)).catch(() =>
      log.warn('group.family_notice_failed', { groupId }),
    );
  }

  // ---- inbound
  // T-170 r3 #6: the agent's own resolver (DMs by `onboarding/route.ts`), so
  // STOP, START and "delete my data" answer in the group the agent would.
  function groupFor(event: InboundEvent): Group | undefined {
    const groupId = runtime.agent.resolveGroupId(relayState.remap(event));
    return groupId === undefined ? undefined : stores.group.groups.get(groupId);
  }

  async function saveRoster(conversationId: string): Promise<void> {
    const listed = await relay.listParticipants(conversationId);
    if (!listed.ok) return;
    relayState.saveRoster(
      conversationId,
      listed.value.filter((p) => !p.isTrav && looksLikeAddress(p.handle)).map((p) => p.handle),
    );
  }

  async function reply(
    event: InboundMessage,
    group: Group,
    member: Member | undefined,
    text: string,
    exempt = false,
  ): Promise<void> {
    const dm = event.lane === 'dm';
    if (dm && member === undefined) return; // a guest has no DM lane; nothing to send
    const message: OutboundMessage = {
      id: ids.next('msg'),
      groupId: group.groupId,
      to: dm ? { kind: 'member', memberId: member!.memberId } : { kind: 'group' },
      text,
      ...(dm ? {} : { replyTo: event.messageId }),
      proactive: false,
    };
    if (exempt) optOutExempt.add(message.id);
    const members = stores.group.members.listByGroup(group.groupId);
    await sendTurn([message], {
      channel: paced,
      group,
      members,
      trip: stores.group.trips.current(group.groupId, clock.now()) ?? null,
      consent: (memberId) => stores.private.getConsent(memberId, group.groupId),
      audit: stores.group.audit,
      clock,
      ids,
      handleFor: (memberId) => members.find((m) => m.memberId === memberId)?.senderId,
      voice: options.voice ?? 'log',
    });
  }

  /** Every member row an address is, in every group. */
  function memberRowsOf(address: string): Member[] {
    return stores.group.groups
      .list()
      .map((g) => stores.group.members.getBySenderId(g.groupId, address))
      .filter((m): m is Member => m !== undefined);
  }

  async function runCommand(
    command: ServerCommand,
    event: InboundMessage,
    group: Group | undefined,
  ): Promise<void> {
    const sender = event.sender;
    const member =
      group === undefined ? undefined : stores.group.members.getBySenderId(group.groupId, sender);
    log.info('command', { kind: command.kind, lane: event.lane, groupId: group?.groupId ?? null });
    if (command.kind === 'stop') {
      optOuts.add(sender, clock.now());
      if (group !== undefined) {
        await reply(
          event,
          group,
          member,
          event.lane === 'dm' ? STOP_DM_TEXT : STOP_GROUP_TEXT,
          true,
        );
      }
      return;
    }
    if (command.kind === 'start') {
      optOuts.remove(sender);
      if (group !== undefined) await reply(event, group, member, START_TEXT);
      // r1 #1: the tickets held while opted out, now.
      for (const m of memberRowsOf(sender)) {
        for (const r of await runtime.agent.deliverHeld(m.memberId)) {
          log.info('turn', { note: r.note, groupId: m.groupId, outbound: r.outbound.length });
        }
      }
      return;
    }
    // delete_my_data: every member row this address is, in every group.
    const rows = memberRowsOf(sender);
    let deleted = 0;
    for (const m of rows) {
      const counts = stores.private.deletePartition(m.memberId);
      runtime.agent.forgetRuntimeState({ memberId: m.memberId });
      aliases.forget(m.memberId);
      const n = Object.values(counts).reduce((a, b) => a + b, 0);
      deleted += n;
      // r1 #3: a repeat request deletes nothing, so nothing is audited.
      if (n === 0) continue;
      stores.group.audit.append({
        groupId: m.groupId,
        tripId: null,
        type: 'data.deleted',
        actor: { kind: 'member', id: m.memberId },
        visibility: 'owner',
        ownerId: m.memberId,
        payload: { scope: 'member', request: 'delete_my_data', tables: counts },
      });
    }
    // `tables`: rows deleted across the partitions (a count, never their contents).
    log.info('data.deleted', { count: rows.length, tables: deleted });
    if (group !== undefined) {
      await reply(
        event,
        group,
        member,
        rows.length === 0
          ? NOTHING_TO_DELETE_TEXT
          : deleted > 0
            ? deletedTextFor(group.groupId)
            : ALREADY_DELETED_TEXT,
      );
    }
    // T-170 r3 #5: a newcomer still in setup goes entirely (row and queued
    // setup DM), after the reply so it still reaches them. Next time they
    // speak in the group they're new again, as after leaving the chat.
    for (const m of rows) runtime.agent.removePendingNewcomer(m.memberId);
  }

  // T-226 r5 #8: one family pot has no "share" (the outbound screen would cut it).
  function deletedTextFor(groupId: string): string {
    const trip = stores.group.trips.current(groupId, clock.now());
    return trip !== undefined && trip !== null && ledger.isFamilyPot(trip)
      ? DELETED_FAMILY_TEXT
      : DELETED_TEXT;
  }

  async function processInbound(raw: InboundEvent): Promise<void> {
    const chat = raw.lane === 'group' ? groupFor(raw) : undefined;
    if (raw.lane === 'group' && chat === undefined) {
      // A chat nobody provisioned: no answer at all.
      log.info('inbound.ignored', { reason: 'unknown_chat', type: raw.type });
      return;
    }
    if (raw.lane === 'group') await saveRoster(raw.conversationId);
    // T-231: an alias is its member, before any command, opt-out check or turn.
    const canon = await aliases.canonicalize(raw, chat?.groupId, async () => {
      const listed = await relay.listParticipants(raw.conversationId);
      return listed.ok
        ? listed.value.filter((p) => !p.isTrav).map((p) => normalizeRelayAddress(p.handle))
        : undefined;
    });
    if (canon.event === undefined) {
      if (canon.dropped === 'roster_unavailable') {
        // r3 #7: the chat's roster couldn't be read, so a member with several
        // handles is kept rather than marked left on a guess.
        log.warn('member_left.unverified', { groupId: chat?.groupId ?? null });
      } else {
        log.info('inbound.ignored', { reason: canon.dropped ?? 'alias', type: raw.type });
      }
      return;
    }
    const event = canon.event;
    const group = chat ?? groupFor(event);
    const sender = senderOf(event);
    const optedOut = optOuts.has(sender);
    if (event.type === 'message') {
      const command = parseCommand(event, optedOut);
      if (command !== undefined) {
        await runCommand(command, event, group);
        return;
      }
    }
    if (optedOut && event.type !== 'member_joined' && event.type !== 'member_left') {
      log.info('inbound.ignored', { reason: 'opted_out', type: event.type });
      return;
    }
    const started = monotonicMs();
    const result = await runtime.agent.handleInbound(relayState.remap(event));
    log.info('turn', {
      type: event.type,
      lane: event.lane,
      groupId: group?.groupId ?? null,
      note: result.note,
      outbound: result.outbound.length,
      ms: Math.round(monotonicMs() - started),
    });
    logFault(result);
  }

  /**
   * T-228 r2: a spend-file fault (lock timeout, malformed `.trav/spend.json`)
   * is not "out of budget": the turn says "try again", and the fault is an
   * error line here, so `grep '"level":"error"'` finds it.
   */
  function logFault(result: TurnResult): void {
    if (result.note === 'error:spend_unavailable') {
      log.error('spend.unavailable', { note: result.note });
    }
    // T-228 r3: a refused key or model id (401, 403, 404). Status and kind
    // only: the key, the model id and the API's message are never logged.
    const config = /^error:model_misconfigured(?::(\d{3}))?$/.exec(result.note);
    if (config !== null) {
      log.error('model.misconfigured', {
        kind: 'config',
        status: config[1] !== undefined ? Number(config[1]) : null,
      });
    }
  }

  relay.onEvent((event) =>
    enqueue(async () => {
      try {
        await processInbound(event);
      } catch (e) {
        log.error('turn.failed', { type: event.type, kind: errorKind(e) });
      }
    }),
  );

  // ---- the scheduler on the clock
  async function tick(): Promise<readonly TurnResult[]> {
    const results = await enqueue(async () => {
      try {
        return await runtime.drain();
      } catch (e) {
        log.error('scheduler.failed', { kind: errorKind(e) });
        return [];
      }
    });
    for (const r of results) {
      log.info('job', { note: r.note, outbound: r.outbound.length });
      logFault(r);
    }
    await paced.tick();
    return results;
  }

  // ---- HTTP
  const webhook = createRelayWebhookHandler({
    target: relay,
    path: config.webhookPath,
    // The Host check is ours (below): loopback plus the configured public hosts.
    loopbackHostOnly: false,
    onError: (why) => log.error('webhook.failed', { kind: why }),
  });
  const allowedHosts = new Set(config.publicHosts);

  function health(): ServerHealth {
    let groups: number;
    try {
      groups = stores.group.groups.list().length;
    } catch {
      groups = -1;
    }
    return {
      ok: groups >= 0,
      mode: relayConfig.live ? 'live' : 'mock',
      vendor: relayConfig.vendor,
      model: runtime.model.mode,
      bookings: runtime.bookings,
      fx: runtime.fx,
      weather: sources.weather,
      holidays: holidaySource.kind, // T-262
      imports: runtime.imports === 'off' ? 'none' : 'mock',
      groups: Math.max(0, groups),
      jobs: groups >= 0 ? runtime.scheduler.list().length : 0,
      queued: paced.queue().length,
      uptimeS: Math.max(0, Math.floor((clock.nowMs() - bootMs) / 1000)),
    };
  }

  async function devSay(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req, 16_384);
    let body: { from?: unknown; text?: unknown; dm?: unknown };
    try {
      body = raw === 'too_large' ? {} : (JSON.parse(raw) as typeof body);
    } catch {
      body = {};
    }
    const member = typeof body.from === 'string' ? stores.group.members.get(body.from) : undefined;
    const group = member === undefined ? undefined : stores.group.groups.get(member.groupId);
    if (member === undefined || group === undefined || typeof body.text !== 'string') {
      json(res, 400, { error: 'from (a member id) and text are required' });
      return;
    }
    const before = mock.sends().length;
    const signed = await mock.memberMessage({
      chat:
        body.dm === true
          ? { kind: 'dm', address: member.senderId }
          : { kind: 'group', chatId: group.conversationId },
      from: member.senderId,
      text: body.text.slice(0, 2000),
      // The fake relay numbers its ids from 1 each boot; a stored dedupe key
      // from the last boot must not swallow a new line.
      vendorMessageId: ids.next('msg'),
    });
    const outcome = await relay.handleWebhook(signed);
    await outcome.delivered;
    await tail;
    await paced.tick();
    json(res, outcome.status, {
      sent: mock
        .sends()
        .slice(before)
        .map((s) => ({ chat: s.chat.kind, kind: s.kind, text: s.text, images: s.media.length })),
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = monotonicMs();
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    const label = pathLabel(url.pathname, config.webhookPath);
    try {
      const name = hostName(req.headers.host);
      const loopback = name !== undefined && isLoopbackName(name);
      if (!loopback && (name === undefined || !allowedHosts.has(name))) {
        json(res, 403, { error: 'unknown host' });
      } else if (url.pathname === HEALTH_PATH && req.method === 'GET') {
        const h = health();
        json(res, h.ok ? 200 : 503, h);
      } else if (req.headers.origin !== undefined) {
        // r1 #4: browsers send Origin; a vendor's server-to-server webhook and
        // curl don't. So a page in any browser tab can never drive Trav.
        json(res, 403, { error: 'browser requests are refused' });
      } else if (url.pathname === DEV_SAY_PATH) {
        // The dev demo only, loopback only: never on a deployment or behind a tunnel.
        if (!demo || !loopback) json(res, 404, { error: 'not found' });
        else if (req.method !== 'POST') json(res, 405, { error: 'POST only' });
        else if (!isJsonContentType(req.headers['content-type'])) {
          // No CORS "simple request" (text/plain, form) gets this far.
          json(res, 415, { error: 'content-type must be application/json' });
        } else await devSay(req, res);
      } else {
        await webhook(req, res);
      }
    } catch (e) {
      log.error('http.failed', { kind: errorKind(e) });
      json(res, 500, { error: 'internal' });
    }
    log.info('http', {
      kind: req.method ?? 'none',
      note: label,
      status: res.statusCode,
      ms: Math.round(monotonicMs() - started),
    });
  }

  const http = createServer((req, res) => {
    void handle(req, res);
  });
  let interval: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  return {
    config,
    relayConfig,
    bookings,
    familySalvage,
    sources,
    holidays: holidaySource.kind, // T-262
    runtime,
    stores,
    relay,
    paced,
    mock,
    optOuts,
    http,
    handle,
    tick,
    idle: async () => {
      await tail;
    },
    health,
    async listen() {
      if (config.host !== LOOPBACK && !config.deploy) {
        throw new Error(`dev binds ${LOOPBACK} only`);
      }
      const port = await new Promise<number>((resolve, reject) => {
        http.once('error', reject);
        http.listen(config.port, config.host, () => {
          const addr = http.address();
          resolve(typeof addr === 'object' && addr !== null ? addr.port : config.port);
        });
      });
      // Catch up on whatever came due while the server was down (a stale recap is skipped by the agent).
      void tick();
      interval = setInterval(() => {
        void tick();
      }, config.tickMs);
      interval.unref?.();
      return { host: config.host, port };
    },
    async close() {
      if (closed) return;
      closed = true;
      if (interval !== undefined) clearInterval(interval);
      if (http.listening) {
        await new Promise<void>((resolve) => {
          http.close(() => resolve());
          http.closeAllConnections?.();
        });
      }
      await tail;
      // r1 #6: give the pacing queue a bounded chance to go out (queued QR
      // DMs, a recap). Whatever is still queued after the bound is lost; it
      // isn't stored (D-056), and the count is logged.
      const deadline = monotonicMs() + closeDrainMs;
      for (;;) {
        try {
          await paced.tick();
        } catch (e) {
          log.error('close.drain_failed', { kind: errorKind(e) });
          break;
        }
        if (paced.queue().length === 0 || monotonicMs() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, CLOSE_DRAIN_STEP_MS));
      }
      const left = paced.queue().length;
      if (left > 0) log.warn('send.lost_on_close', { count: left });
      log.info('server.closed', { count: left });
      runtime.close();
    },
  };
}

/**
 * The relay channel with the server's two duties at the wire:
 * - an opted-out number gets nothing (DMs refused; its STOP confirmation is
 *   the one exception, once);
 * - each send's vendor ids are stored, so a 👍 on a card from before a
 *   restart still finds the card (`relayState.remap`).
 */
function guardChannel(
  relay: RelayChannel,
  state: RelayState,
  optOuts: OptOutList,
  exempt: Set<string>,
  onRefused: (why: string) => void,
): ChannelAdapter {
  return {
    info: relay.info,
    capabilities: relay.capabilities,
    onEvent: (handler) => relay.onEvent(handler),
    react: (conversationId, reaction, remove) => relay.react(conversationId, reaction, remove),
    listParticipants: (conversationId) => relay.listParticipants(conversationId),
    async sendGroup(conversationId, message, sendOptions) {
      const result = await relay.sendGroup(conversationId, message, sendOptions);
      if (result.ok) state.rememberSend(message.id, relay.vendorIdsOf(message.id));
      return result;
    },
    async sendDirect(to, message, sendOptions) {
      if (optOuts.has(to) && !exempt.delete(message.id)) {
        onRefused('opted_out');
        return {
          ok: false,
          error: { code: 'invalid_request', message: 'recipient opted out', retryable: false },
        };
      }
      const result = await relay.sendDirect(to, message, sendOptions);
      if (result.ok) state.rememberSend(message.id, relay.vendorIdsOf(message.id));
      return result;
    },
  };
}
