/**
 * Composition root: `createTravRuntime(options)` wires stores, clock, ids,
 * model client, tools, providers, executor, scheduler, memory, proposals and
 * the single send path (`outbound/send.ts`) into one `TravAgent` for the CLI,
 * the simulator and the evals.
 *
 * Defaults are the offline demo: in-memory stores seeded with the Barcelona
 * group (ids and handles follow `fixtures/_gen/trips.mjs` and the simulator's
 * groups), mock tickets/flights/lodging/payments, the offline model client,
 * an in-memory scheduler. Everything is overridable. Nothing here talks to a
 * network.
 *
 * The simulator calls `createTravRuntime({ channel, clock, offline })`, reads
 * back `{ agent }` and feeds `agent.handleInbound` itself, so the runtime does
 * not subscribe to the channel unless `subscribe: true` is passed.
 */
import type {
  Activity,
  Attendance,
  Clock,
  Group,
  IdGenerator,
  IsoDateTime,
  Member,
  MemberId,
  Outbound,
  PaymentProfile,
  ScheduledJob,
  Scheduler,
  Stores,
  Trip,
} from '@trav/core';
import {
  createSimulatedClock,
  createStoredScheduler,
  createUlidIdGenerator,
  DEFAULT_GROUP_SETTINGS,
  defaultSpendingPolicy,
  parseIso,
  TravError,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import type {
  AlbumAdapter,
  ChannelAdapter,
  FxRatesAdapter,
  VenuesAdapter,
  TransactionsAdapter,
  WeatherAdapter,
} from '@trav/adapters';
import {
  createMockBookingPayments,
  createMockFlights,
  createMockFxRates,
  createMockLodging,
  createMockVenues,
  createMockTickets,
  createMockTransactions,
  loadAllTicketInventories,
} from '@trav/adapters';
import type { ApprovalHandler } from './approval/events.js';
import { normalizeApprovalEvent } from './approval/events.js';
import { createApprovalHandler } from './approval/handler.js';
import {
  createBookingExecutor,
  type BookingExecutor,
  type ProviderRegistry,
} from './booking/executor.js';
import {
  BOOKING_TOOL_NAMES,
  createRefusingExecutor,
  createRefusingProposals,
  parseBookingsEnv,
  refuseProviderBookings,
  withBookingsOff,
  type BookingsMode,
} from './booking/disabled.js';
import { createFlightPlanStore } from './booking/flights.js';
import { DM_CHAT_PROMPT_BOOKINGS_OFF, GROUP_CHAT_PROMPT_BOOKINGS_OFF } from './prompts/index.js';
import { createProposalService, type ProposalService } from './booking/proposals.js';
import {
  createTravAgent,
  type AgentDeps,
  type TravAgent,
  type TurnResult,
  type TurnSender,
} from './loop.js';
import {
  createGroupMemory,
  createMemberMemory,
  type GroupMemory,
  type MemberMemory,
} from './memory/index.js';
import { join } from 'node:path';
import {
  createFileSpendGuard,
  createModelClient,
  DEFAULT_MODEL_PRICING,
  readModelEnv,
  type ModelClient,
} from './model/client.js';
import type { SpendAlertEvent, SpendPeople, SpendReader } from './spend/index.js';
import { sendTurn as sendTurnViaSendPath, type SendDeps } from './outbound/send.js';
import { RECAP_STALE_MS } from './recaps/morningAfter.js';
import type { MorningIdeasDeps, MorningLost } from './recaps/morningIdeas.js';
import { catchUpMorningJobs, lostMornings, morningJobsFor } from './recaps/morningIdeas.js';
import { wrappedJobFor } from './recaps/wrapped.js';
import { createV0ToolRegistry } from './tools/index.js';
import type { ToolRegistry } from './tools/registry.js';
import { readWebSearchConfig, WEB_SEARCH_OFF } from './websearch/index.js';
import { familySalvageFromEnv } from './places/salvage.js'; // T-364 round 3
import type { WeatherEvent } from './weather/source.js';
import type { HolidayEvent, HolidaysConfig } from './holidays/index.js'; // T-262
import type { WebSearchConfig, WebSearchEvent } from './websearch/index.js';
import type { JournalErrorEvent } from './journal/service.js';

export interface TravRuntimeOptions {
  readonly channel: ChannelAdapter;
  /** Default: a simulated clock at the Barcelona "Razzmatazz moment" (sat 14 mar 2026, 9:40pm). */
  readonly clock?: Clock;
  readonly startAt?: IsoDateTime;
  /** Set by the simulator; the model client reads `TRAV_OFFLINE` itself, this forces offline when true. */
  readonly offline?: boolean;
  readonly ids?: IdGenerator;
  /** Default: in-memory stores seeded with `seed` (Barcelona). */
  readonly stores?: Stores;
  /** `'barcelona'` (default when `stores` is not given) or `'none'`. */
  readonly seed?: 'barcelona' | 'none';
  readonly model?: ModelClient;
  /** Environment for the model client; default `process.env`. Never logged. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly providers?: Partial<ProviderRegistry>;
  /** Shared album for Wrapped's photos (T-016/T-029). Default: none (no photos). */
  readonly album?: AlbumAdapter;
  /**
   * Linked cards (T-067). Default: the Plaid-shaped mock on this runtime's
   * clock (only charges that already happened), synced at the VOICE §2 digest
   * slots for every owner with `cardImport` on. `false` ⇒ no provider and no
   * scheduled card imports (callers that drive imports themselves).
   */
  readonly transactions?: TransactionsAdapter | false;
  /**
   * Reference FX rates for chat expenses in another currency (T-084). Default:
   * the mock table (`fixtures/fx/rates.json`) on this runtime's clock; never a
   * live API. `false` ⇒ none (Trav asks for the trip-currency amount).
   */
  readonly fx?: FxRatesAdapter | false;
  /**
   * Restaurants, bars and things to do for suggestions (T-167). Default: the
   * mock catalog (`fixtures/places/`). Read-only. `false` = none.
   */
  readonly places?: VenuesAdapter | false;
  /** Structured flights and stays per group for the spending tier (T-167); default none. */
  readonly travelFacts?: AgentDeps['travelFacts'];
  /** T-183 (D-047): default `model_first` with a live client, `parser_first` offline. */
  readonly interpretation?: AgentDeps['interpretation'];
  /** T-170 (D-055): newcomer setup over DM; default on for iMessage relay lines only. */
  readonly onboarding?: AgentDeps['onboarding'];
  /** T-188 r1 #1: members Trav can't DM right now (the server's STOP list); their tickets are held. */
  readonly dmHold?: AgentDeps['dmHold'];
  readonly scheduler?: Scheduler;
  /** Default: `outbound/send.ts` (screen → voice lint → lane → audit). */
  readonly sendTurn?: TurnSender;
  /** `strict` throws on a voice violation (default under Vitest); `log` reports and sends. */
  readonly voice?: SendDeps['voice'];
  readonly onLintViolation?: SendDeps['onLintViolation'];
  /**
   * The booking executor (THE purchase call site). Default:
   * `createBookingExecutor` over `providers` (T-009). Tests inject a
   * recording fake; the approval handler is its only caller.
   */
  readonly executor?: BookingExecutor;
  /** Default: `createApprovalHandler` over the stores, executor, proposals and scheduler (T-030). */
  readonly approvalHandler?: ApprovalHandler;
  readonly maxToolRounds?: number;
  /**
   * T-227 (D-058): `off` = Trav never books, holds, prices or shows provider
   * inventory: the executor, proposals, approval handler and providers are
   * the refusing ones (`booking/disabled.ts`, whatever `executor` /
   * `approvalHandler` was passed), the booking and search tools are not
   * registered, the mock places catalog is not used, and the prompts say so.
   * Default: `TRAV_BOOKINGS` from `env`, else `on` (simulator, demo, tests,
   * evals). `apps/server` decides it from the relay line (off when live).
   */
  readonly bookings?: BookingsMode;
  /**
   * T-364 round 3 (SAFETY §2.7.1 E): the family sentence salvage. Default:
   * `TRAV_FAMILY_SALVAGE` from `env`, on only for the exact value `on`
   * (`familySalvageFromEnv`), else off. Experimental; not for a chat with a minor.
   */
  readonly familySalvage?: 'on' | 'off';
  /**
   * T-235 (D-066): `off` = no mock data source behind the expense intake: no
   * Plaid-shaped card transactions (no provider, no scheduled imports,
   * whatever `transactions` says), no album (whatever `album` says), and card
   * import, email import and photos are never offered or turned on. Default
   * `on` (simulator, demo, tests, evals). `apps/server` sets `off` on a live
   * relay line.
   */
  readonly imports?: 'on' | 'off';
  /**
   * T-233 (D-062): live web search on suggestion and current-info asks.
   * Default: `TRAV_WEB_SEARCH` and friends from `env` (`readWebSearchConfig`;
   * enabled only with the switch `on` and a live key), and always off under
   * Vitest unless a test passes a config here. Off whenever the model client
   * is offline, whatever this says.
   */
  readonly webSearch?: WebSearchConfig | 'off';
  /** T-233: web search events (hosts, pattern names, counts) for the runtime log. */
  readonly onWebSearchEvent?: (event: WebSearchEvent) => void;
  /** T-234 r2: trip journal failures (ids and an error code) for the runtime log. */
  readonly onJournalError?: (event: JournalErrorEvent) => void;
  /**
   * T-232 (D-063): seams for the morning ideas section: SEAM(T-234) the trip
   * journal. Web search on the ideas call follows `webSearch` above (T-233).
   */
  readonly morningIdeas?: MorningIdeasDeps;
  /**
   * T-232 r2 #5: a morning that did not go out (a throw after its claim, a
   * stale skip, or one claimed in an earlier run and never sent, reported at
   * boot). Ids, date and a reason code only; the server logs it at error level.
   */
  readonly onMorningLost?: (e: MorningLost) => void;
  /**
   * T-260: the weather provider. Absent (the default everywhere: simulator,
   * demo, evals, tests) ⇒ weather off and every turn exactly as before.
   * apps/server wires it from `TRAV_WEATHER` (fixture off a live line, the
   * Open-Meteo adapter only with `live`).
   */
  readonly weather?: WeatherAdapter;
  /**
   * T-262: public holidays (a `HolidaysAdapter`, and whether the static table
   * answers while a fetch has failed). Absent (the default everywhere) ⇒ off
   * and every message exactly as before. apps/server wires it from `TRAV_HOLIDAYS`.
   */
  readonly holidays?: HolidaysConfig;
  /** T-262: holiday fetch events (counts and codes) for the runtime log. */
  readonly onHolidayEvent?: (e: HolidayEvent) => void;
  /** T-260: weather fetch events (counts and codes) for the runtime log. */
  readonly onWeatherEvent?: (e: WeatherEvent) => void;
  /** T-277: the family meaning check's time cap (tests; default 3 s, never an off switch). */
  readonly familyCheckTimeoutMs?: number;
  /** T-253: `'off'` turns off the rule-made ride lines (default on). */
  readonly rides?: 'off';
  /** T-276: `'off'` reads an answer to Trav's own place question on its own, as before T-276 (default on). */
  readonly placeAnswers?: 'off';
  /**
   * T-244: what the operator's "spend" DM reads. Default: the spend guard on
   * `<stateDir>/spend.json`, the same one the live model client records
   * through. Tests pass a fake.
   */
  readonly spend?: SpendReader;
  /**
   * T-244: who runs Trav, from the groups file (`"operator": true` members and
   * leads, file order). Absent (the simulator): adult leads, stores order.
   */
  readonly spendPeople?: SpendPeople;
  /** T-244: one DM to the operator(s) at 80% and 100% of `TRAV_LIVE_BUDGET_USD`. Default off; apps/server turns it on. */
  readonly spendAlerts?: boolean;
  /** T-244: budget DM events for the runtime log (the level and a count only). */
  readonly onSpendAlert?: (e: SpendAlertEvent) => void;
  /** T-274: `'off'` turns off the Lisbon and Barcelona ride answers and Uber links. */
  readonly rideLinks?: 'off';
  /** T-274: a held ride answer, for the runtime log (rule names only). */
  readonly onRideEvent?: AgentDeps['onRideEvent'];
  /** Called after every turn the channel subscription or `drain()` triggers. */
  readonly onTurn?: (result: TurnResult) => void;
  /** Subscribe `agent.handleInbound` to `channel.onEvent` (default false: the caller feeds events). */
  readonly subscribe?: boolean;
}

export interface TravRuntime {
  readonly agent: TravAgent;
  readonly stores: Stores;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly model: ModelClient;
  readonly channel: ChannelAdapter;
  readonly providers: ProviderRegistry;
  readonly executor: BookingExecutor;
  readonly approvalHandler: ApprovalHandler;
  readonly scheduler: Scheduler;
  readonly tools: ToolRegistry;
  readonly groupMemory: GroupMemory;
  readonly memberMemory: MemberMemory;
  readonly proposals: ProposalService;
  /** T-227: whether this runtime books at all. */
  readonly bookings: BookingsMode;
  /** T-235: whether any mock card, email or album source is wired. */
  readonly imports: 'on' | 'off';
  /**
   * T-235: where reference FX rates come from (`fixture`: the mock table;
   * `none`: Trav asks). T-261: `live` when the adapter passed in is a live one
   * (`info.mode === 'live'`: ECB reference rates, `TRAV_FX=live`).
   */
  readonly fx: 'fixture' | 'none' | 'live';
  /** The linked-card provider scheduled imports sync from (undefined when turned off). */
  readonly transactions?: TransactionsAdapter;
  /** Turns produced by the channel subscription and `drain()`, in order. */
  readonly turns: readonly TurnResult[];
  /**
   * Run every due scheduled job (`scheduler.drain(clock.now())`) through the
   * agent. `groupId` limits it to that group's jobs (D-035: the simulator
   * keeps one clock per chat, so one chat's clock step never runs another
   * trip's jobs); every other job stays queued.
   */
  drain(options?: { readonly groupId?: string }): Promise<readonly TurnResult[]>;
  /**
   * T-094: schedule the recap jobs (Morning After + daily settle-up, Wrapped)
   * still ahead for the given groups' planning or active trips. For groups a
   * caller wrote into the stores after the runtime was built (the simulator's
   * Lisbon and Turks and Caicos fixtures). A job already queued is left as is,
   * and a job whose time has passed (it ran, or was skipped) is never added, so
   * calling this again, or for an already-scheduled group, never double-posts.
   * Returns the jobIds added.
   */
  scheduleTripJobs(groupIds: readonly string[]): readonly string[];
  /**
   * VOICE §8: post the family-mode notice once, as its own message, when the
   * group is in family mode and has not been told yet (`announceFamilyMode`
   * in `settings/flow.ts`). Call after seeding a group or changing its roster.
   */
  announceFamilyMode(groupId: string): Promise<readonly Outbound[]>;
  /** Unsubscribe from the channel and close the stores. */
  close(): void;
}

export const BARCELONA_NOW: IsoDateTime = '2026-03-14T21:40:00+01:00';

export function createTravRuntime(options: TravRuntimeOptions): TravRuntime {
  const clock = options.clock ?? createSimulatedClock(options.startAt ?? BARCELONA_NOW);
  const ids = options.ids ?? createUlidIdGenerator(clock);
  const stores = options.stores ?? createMemoryStores({ clock, ids });
  const seed = options.seed ?? (options.stores === undefined ? 'barcelona' : 'none');
  const seeded = seed === 'barcelona' && stores.group.groups.get(BARCELONA.groupId) === undefined;
  if (seeded) seedBarcelona(stores);
  const rawEnv = options.env ?? process.env;
  const env = readModelEnv({
    ...rawEnv,
    ...(options.offline === true ? { TRAV_OFFLINE: '1' } : {}),
  });
  const bookings: BookingsMode =
    options.bookings ?? parseBookingsEnv(rawEnv['TRAV_BOOKINGS']) ?? 'on';
  const off = bookings === 'off';
  // T-244: one spend guard for the live client and the operator's "spend" answer (same file, same budget).
  const spendGuard = createFileSpendGuard({
    filePath: join(env.stateDir, 'spend.json'),
    budgetUsd: env.liveBudgetUsd,
    pricing: DEFAULT_MODEL_PRICING,
    clock,
    ...(env.webSearchUsdPerSearch !== undefined
      ? { webSearchUsdPerSearch: env.webSearchUsdPerSearch }
      : {}),
  });
  const model = options.model ?? createModelClient({ env, clock, spendGuard });
  // T-233: off in tests unless injected, and off whenever the client is offline.
  const webSearchConfig: WebSearchConfig =
    options.webSearch === 'off'
      ? WEB_SEARCH_OFF
      : (options.webSearch ??
        (process.env['VITEST'] !== undefined ? WEB_SEARCH_OFF : readWebSearchConfig(rawEnv, env)));
  const webSearch = webSearchConfig.enabled && model.mode === 'live' ? webSearchConfig : undefined;
  const mockProviders: ProviderRegistry = {
    tickets:
      options.providers?.tickets ??
      // Every bundled trip's inventory (T-093): search filters by the trip's
      // city, so each group finds its own trip's events.
      createMockTickets({ clock, ids, inventory: loadAllTicketInventories() }),
    flights: options.providers?.flights ?? createMockFlights({ clock }),
    lodging: options.providers?.lodging ?? createMockLodging({ clock }),
    payments: options.providers?.payments ?? createMockBookingPayments({ clock }),
  };
  // T-227: with bookings off no search, quote, hold, order or charge reaches a provider.
  const providers = off ? refuseProviderBookings(mockProviders) : mockProviders;
  // T-185 (D-054): the queue is in the stores (`GroupStore.runtime`), so a
  // pending proposal's expiry and a held notice still run after a restart.
  const scheduler = options.scheduler ?? createStoredScheduler(stores.group.runtime);
  // T-235 (D-066): with imports off no card provider (and so no scheduled import) and no album.
  const importsOff = options.imports === 'off';
  const transactions =
    importsOff || options.transactions === false
      ? undefined
      : (options.transactions ?? createMockTransactions({ clock }));
  const album = importsOff ? undefined : options.album;
  const fx = options.fx === false ? undefined : (options.fx ?? createMockFxRates({ clock }));
  // T-227: the places catalog is fixture data; with bookings off it is never shown as real options.
  const places =
    off || options.places === false ? undefined : (options.places ?? createMockVenues());
  // Every planned or active trip's Morning Afters (T-015, 10am each morning
  // after a trip night) and end-of-trip Wrapped (T-016/T-142, 10am the day
  // after) still ahead, whoever seeded the stores (the demo seed, the evals,
  // a fixture loader). One pass per trip and jobs are idempotent by jobId, so
  // the seeded demo trip is scheduled exactly once.
  for (const job of recapJobsFor(stores, clock.now())) scheduler.schedule(job);
  // T-232 (D-063): boot catch-up for groups with morning ideas on. A morning
  // missed by less than RECAP_STALE_MS (the server was down at its time) and
  // not yet handled is due now; an older one is skipped; the per-day claim
  // (`claimMorning`) makes a second send impossible either way.
  for (const g of stores.group.groups.list()) {
    for (const trip of stores.group.trips.listByGroup(g.groupId)) {
      if (trip.status !== 'planning' && trip.status !== 'active') continue;
      for (const job of catchUpMorningJobs(stores, g, trip, clock.now(), RECAP_STALE_MS))
        scheduler.schedule(job);
    }
  }
  // T-232 r2 #5: a morning claimed in an earlier run that never went out
  // (the process died mid-send) is reported once, never re-sent.
  for (const lost of lostMornings(stores))
    options.onMorningLost?.({ ...lost, reason: 'unsent_at_restart' });
  const groupMemory = createGroupMemory({ repo: stores.group.groupMemory, ids });
  const memberMemory = createMemberMemory({ store: stores.private, ids });
  // The latest group flight options per group (T-074): what "book option N" picks from.
  const flightPlans = createFlightPlanStore();
  const realProposals = createProposalService({
    stores,
    tickets: providers.tickets,
    lodging: providers.lodging,
    flights: providers.flights,
    flightPlans,
    clock,
    ids,
  });
  // T-227 (D-058): with bookings off nothing is proposed, picked or re-quoted.
  const proposals = off ? createRefusingProposals(realProposals, { stores }) : realProposals;
  const tools = createV0ToolRegistry(
    {
      proposals,
      tickets: providers.tickets,
      flights: providers.flights,
      flightPlans,
      lodging: providers.lodging,
      groupMemory,
      memberMemory,
    },
    off ? { without: BOOKING_TOOL_NAMES } : {},
  );
  // T-227: with bookings off the executor refuses, whatever was passed in;
  // the real one is never constructed.
  const executor = off
    ? createRefusingExecutor({ stores })
    : (options.executor ?? createLazyExecutor({ stores, providers, clock, ids }));
  const baseApprovalHandler =
    options.approvalHandler ??
    createApprovalHandler({
      stores,
      executor,
      proposals,
      scheduler,
      clock,
      ids,
      ...(options.dmHold !== undefined ? { dmHold: options.dmHold } : {}),
    });
  const approvalHandler = off
    ? withBookingsOff(baseApprovalHandler, { stores, clock, ids, scheduler, proposals })
    : baseApprovalHandler;
  const sendTurn =
    options.sendTurn ??
    createSendPathSender(options.channel, stores, clock, {
      ids,
      ...(options.voice !== undefined ? { voice: options.voice } : {}),
      ...(options.onLintViolation !== undefined
        ? { onLintViolation: options.onLintViolation }
        : {}),
    });

  const deps: AgentDeps = {
    stores,
    model,
    tools,
    channel: options.channel,
    providers,
    executor,
    clock,
    ids,
    scheduler,
    groupMemory,
    memberMemory,
    proposals,
    sendTurn,
    approval: { normalize: normalizeApprovalEvent, handler: approvalHandler },
    ...(off
      ? {
          bookings: 'off' as const,
          prompts: { group: GROUP_CHAT_PROMPT_BOOKINGS_OFF, dm: DM_CHAT_PROMPT_BOOKINGS_OFF },
        }
      : {}),
    ...(album !== undefined ? { album } : {}),
    ...(importsOff ? { imports: 'off' as const } : {}),
    ...(options.maxToolRounds !== undefined ? { maxToolRounds: options.maxToolRounds } : {}),
    ...(transactions !== undefined ? { transactions } : {}),
    ...(fx !== undefined ? { fx } : {}),
    ...(places !== undefined ? { places } : {}),
    ...(options.travelFacts !== undefined ? { travelFacts: options.travelFacts } : {}),
    ...(options.interpretation !== undefined ? { interpretation: options.interpretation } : {}),
    ...(options.onboarding !== undefined ? { onboarding: options.onboarding } : {}),
    ...(options.dmHold !== undefined ? { dmHold: options.dmHold } : {}),
    ...(webSearch !== undefined ? { webSearch } : {}),
    ...(options.onWebSearchEvent !== undefined
      ? { onWebSearchEvent: options.onWebSearchEvent }
      : {}),
    ...(options.onJournalError !== undefined ? { onJournalError: options.onJournalError } : {}),
    // T-232: SEAM(T-234) journal for the morning ideas.
    ...(options.morningIdeas !== undefined ? { morningIdeas: options.morningIdeas } : {}),
    ...(options.onMorningLost !== undefined ? { onMorningLost: options.onMorningLost } : {}),
    // T-260: weather, only when given.
    ...(options.weather !== undefined ? { weather: options.weather } : {}),
    // T-262: holidays, only when given.
    ...(options.holidays !== undefined ? { holidays: options.holidays } : {}),
    ...(options.onHolidayEvent !== undefined ? { onHolidayEvent: options.onHolidayEvent } : {}),
    ...(options.onWeatherEvent !== undefined ? { onWeatherEvent: options.onWeatherEvent } : {}),
    ...(options.familyCheckTimeoutMs !== undefined
      ? { familyCheckTimeoutMs: options.familyCheckTimeoutMs }
      : {}),
    ...(options.rides !== undefined ? { rides: options.rides } : {}), // T-253
    ...(options.placeAnswers !== undefined ? { placeAnswers: options.placeAnswers } : {}), // T-276
    // T-244
    spend: options.spend ?? spendGuard,
    ...(options.spendPeople !== undefined ? { spendPeople: options.spendPeople } : {}),
    ...(options.spendAlerts === true ? { spendAlerts: true } : {}),
    ...(options.onSpendAlert !== undefined ? { onSpendAlert: options.onSpendAlert } : {}),
    ...(options.rideLinks !== undefined ? { rideLinks: options.rideLinks } : {}), // T-274
    ...(options.onRideEvent !== undefined ? { onRideEvent: options.onRideEvent } : {}), // T-274
    // T-364 round 3: off unless exactly on
    familySalvage: options.familySalvage ?? familySalvageFromEnv(rawEnv['TRAV_FAMILY_SALVAGE']),
  };
  const agent = createTravAgent(deps);

  const turns: TurnResult[] = [];
  let unsubscribe: (() => void) | undefined;
  if (options.subscribe === true) {
    unsubscribe = options.channel.onEvent(async (event) => {
      const result = await agent.handleInbound(event);
      turns.push(result);
      options.onTurn?.(result);
    });
  }

  return {
    agent,
    stores,
    clock,
    ids,
    model,
    channel: options.channel,
    providers,
    executor,
    approvalHandler,
    scheduler,
    tools,
    groupMemory,
    memberMemory,
    proposals,
    bookings,
    imports: importsOff ? 'off' : 'on',
    fx: fx === undefined ? 'none' : fx.info.mode === 'live' ? 'live' : 'fixture',
    ...(transactions !== undefined ? { transactions } : {}),
    turns,
    async drain(drainOptions) {
      const out: TurnResult[] = [];
      for (const job of dueJobs(scheduler, clock.now(), drainOptions?.groupId)) {
        const result = await agent.runScheduled(job);
        turns.push(result);
        options.onTurn?.(result);
        out.push(result);
      }
      return out;
    },
    scheduleTripJobs(groupIds) {
      const queued = new Set(scheduler.list().map((j) => j.jobId));
      const added: string[] = [];
      for (const job of recapJobsFor(stores, clock.now(), groupIds)) {
        if (queued.has(job.jobId)) continue;
        scheduler.schedule(job);
        added.push(job.jobId);
      }
      return added;
    },
    announceFamilyMode(groupId) {
      // T-213 r2: through the agent's wrapped send path, never the bare sender.
      return agent.announceFamilyMode(groupId);
    },
    close() {
      unsubscribe?.();
      stores.close();
    },
  };
}

// ---------- recap scheduling ----------

/**
 * The jobs due at `now`, removed from the queue, in drain order. With a
 * `groupId`, only that group's (D-035); every other job stays queued.
 */
export function dueJobs(scheduler: Scheduler, now: IsoDateTime, groupId?: string): ScheduledJob[] {
  if (groupId === undefined) return scheduler.drain(now);
  const t = parseIso(now);
  // `list()` is in drain order (runAt, then scheduling order).
  const due = scheduler.list().filter((j) => j.groupId === groupId && parseIso(j.runAt) <= t);
  for (const j of due) scheduler.cancel(j.jobId);
  return due;
}

/**
 * The recap jobs still ahead of `now` for every planning or active trip in the
 * stores: each Morning After, then the trip's Wrapped. Pure over the stores;
 * one entry per jobId. `groupIds` limits it to those groups (default: all).
 */
export function recapJobsFor(
  stores: Stores,
  now: IsoDateTime,
  groupIds?: readonly string[],
): ScheduledJob[] {
  const t = parseIso(now);
  const only = groupIds === undefined ? undefined : new Set(groupIds);
  const out = new Map<string, ScheduledJob>();
  for (const g of stores.group.groups.list()) {
    if (only !== undefined && !only.has(g.groupId)) continue;
    for (const trip of stores.group.trips.listByGroup(g.groupId)) {
      if (trip.status !== 'planning' && trip.status !== 'active') continue;
      // T-232: at the group's morning time, plus the first day's ideas when on.
      for (const job of [...morningJobsFor(g, trip), wrappedJobFor(trip)])
        if (parseIso(job.runAt) > t) out.set(job.jobId, job);
    }
  }
  return [...out.values()];
}

// ---------- executor ----------

/**
 * The real executor behind one delegating `execute` (the A1b arch check
 * allows exactly this one delegation outside the approval handler). Built on
 * first use so a runtime that never books never constructs it.
 */
function createLazyExecutor(deps: Parameters<typeof createBookingExecutor>[0]): BookingExecutor {
  let real: BookingExecutor | undefined;
  return {
    async execute(proposalId, grantId) {
      if (real === undefined) real = createBookingExecutor(deps);
      return real.execute(proposalId, grantId);
    },
  };
}

// ---------- the send path ----------

/** Adapts the loop's `TurnSender` to `outbound/send.ts` (`sendTurn`), the one production path (D-009). */
export function createSendPathSender(
  channel: ChannelAdapter,
  stores: Stores,
  clock: Clock,
  extra: Pick<SendDeps, 'ids' | 'voice' | 'onLintViolation'> = {},
): TurnSender {
  return (outbounds, ctx) =>
    sendTurnViaSendPath(
      outbounds,
      {
        channel,
        group: ctx.group,
        members: ctx.members,
        trip: ctx.trip,
        consent: (memberId) => stores.private.getConsent(memberId, ctx.group.groupId),
        audit: stores.group.audit,
        clock,
        handleFor: ctx.handleFor,
        ...extra,
      },
      ctx.optionsFor,
    );
}

// ---------- the Barcelona seed (ids and handles follow fixtures/_gen/trips.mjs) ----------

export interface BarcelonaSeed {
  readonly groupId: string;
  readonly tripId: string;
  readonly conversationId: string;
  readonly razzmatazzActivityId: string;
  readonly members: readonly {
    readonly memberId: MemberId;
    readonly name: string;
    readonly handle: string;
  }[];
}

export const BARCELONA: BarcelonaSeed = {
  groupId: 'grp_barcelona',
  tripId: 'trip_barcelona',
  conversationId: 'conv_barcelona',
  razzmatazzActivityId: 'act_bcn_razzmatazz',
  members: [
    { memberId: 'mem_dean', name: 'Dean', handle: 'h_dean' },
    { memberId: 'mem_henry', name: 'Henry', handle: 'h_henry' },
    { memberId: 'mem_chase', name: 'Chase', handle: 'h_chase' },
    { memberId: 'mem_piotr', name: 'Piotr', handle: 'h_piotr' },
    { memberId: 'mem_arjun', name: 'Arjun', handle: 'h_arjun' },
    { memberId: 'mem_crowley', name: 'Crowley', handle: 'h_crowley' },
  ],
};

/** Six adults, Dean leads, €60/person cap, trip 12–17 mar 2026, Razzmatazz planned for saturday night with everyone in. */
export function seedBarcelona(
  stores: Stores,
  opts: { readonly paymentProfiles?: boolean } = {},
): BarcelonaSeed {
  const created = '2026-02-03T20:00:00-05:00';
  const b = BARCELONA;
  if (stores.group.groups.get(b.groupId) !== undefined) {
    throw new TravError('duplicate', 'barcelona group already seeded');
  }
  const group: Group = {
    groupId: b.groupId,
    name: 'barcelona 🇪🇸',
    conversationId: b.conversationId,
    channelKind: 'simulator',
    currency: 'EUR',
    settings: { ...DEFAULT_GROUP_SETTINGS, allAdultsConfirmed: true },
    spendingPolicy: { ...defaultSpendingPolicy(b.groupId, 'EUR'), perPersonAutoCapMinor: 6000 },
    createdAt: created,
  };
  stores.group.groups.create(group);
  const birthDates: Record<string, string> = {
    mem_dean: '2004-05-02',
    mem_henry: '2003-11-19',
    mem_chase: '2005-01-27',
    mem_piotr: '2005-08-14',
    mem_arjun: '2004-09-03',
    mem_crowley: '2005-12-30',
  };
  for (const m of b.members) {
    const member: Member = {
      memberId: m.memberId,
      groupId: b.groupId,
      displayName: m.name,
      role: m.memberId === 'mem_dean' ? 'lead' : 'member',
      active: true,
      senderId: m.handle,
      birthDate: birthDates[m.memberId] ?? '2004-01-01',
      ageBand: 'adult',
      joinedAt: created,
    };
    stores.group.members.upsert(member);
  }
  const trip: Trip = {
    tripId: b.tripId,
    groupId: b.groupId,
    name: 'Barcelona spring break',
    city: 'Barcelona',
    countryCode: 'ES',
    timeZone: 'Europe/Madrid',
    startDate: '2026-03-12',
    endDate: '2026-03-17',
    currency: 'EUR',
    status: 'active',
    familyTab: false,
    createdBy: 'mem_dean',
    createdAt: created,
  };
  stores.group.trips.create(trip);
  const razz: Activity = {
    activityId: b.razzmatazzActivityId,
    tripId: b.tripId,
    groupId: b.groupId,
    kind: 'nightlife',
    name: 'Razzmatazz',
    venue: 'Razzmatazz',
    address: 'Carrer dels Almogàvers 122',
    startsAt: '2026-03-15T00:00:00+01:00',
    endsAt: '2026-03-15T06:00:00+01:00',
    contentTags: ['nightlife', 'club', '18+', 'alcohol', 'late_night'],
    ageRestriction: 18,
    createdAt: '2026-03-10T12:30:00-04:00',
  };
  stores.group.trips.upsertActivity(razz);
  for (const m of b.members) {
    const row: Attendance = {
      activityId: razz.activityId,
      memberId: m.memberId,
      status: 'in',
      updatedAt: '2026-03-10T12:30:00-04:00',
      sourceMessageId: 'msg_bcn_razz_plan',
      setBy: 'mem_crowley',
    };
    stores.group.trips.setAttendance(row);
  }
  if (opts.paymentProfiles !== false) {
    // T-166: everyone answered Trav's one sign-up ask in DM in february.
    for (const p of BARCELONA_PAYMENT_PROFILES) {
      stores.private.putPaymentProfile(p.memberId, {
        ...p,
        askedAt: created,
        askedFor: 'sign_up',
        answeredAt: created,
        updatedAt: created,
      });
    }
  }
  return b;
}

/**
 * T-166: the Barcelona group's payment profiles (each in its owner's private
 * store), made up for the demo. Mixed on purpose: Dean and Chase share venmo,
 * Henry is zelle-only (the copy path), Piotr has paypal and cash only (nothing
 * in common with Dean), Arjun prefers apple cash.
 */
export const BARCELONA_PAYMENT_PROFILES: readonly Pick<
  PaymentProfile,
  'memberId' | 'apps' | 'favourite' | 'handles'
>[] = [
  {
    memberId: 'mem_dean',
    apps: ['venmo', 'zelle'],
    favourite: 'venmo',
    handles: { venmo: 'dean-trav', zelle: 'dean@example.com' },
  },
  {
    memberId: 'mem_henry',
    apps: ['zelle'],
    favourite: 'zelle',
    handles: { zelle: 'henry@example.com' },
  },
  {
    memberId: 'mem_chase',
    apps: ['venmo', 'cashapp'],
    favourite: 'venmo',
    handles: { venmo: 'chase-w', cashapp: 'chasew' },
  },
  {
    memberId: 'mem_piotr',
    apps: ['paypal', 'cash'],
    favourite: 'paypal',
    handles: { paypal: 'piotrk' },
  },
  {
    memberId: 'mem_arjun',
    apps: ['venmo', 'apple_cash'],
    favourite: 'apple_cash',
    handles: { venmo: 'arjun-m' },
  },
  {
    memberId: 'mem_crowley',
    apps: ['cashapp', 'venmo'],
    favourite: 'cashapp',
    handles: { cashapp: 'crowleyc', venmo: 'crowley-c' },
  },
];
