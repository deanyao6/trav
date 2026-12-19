/**
 * T-245: the regression set from live use (`fixtures/evals/regression-live.json`).
 *
 * Each row is one message as a member sent it (or a paraphrase around it),
 * the group it was sent in (trip, bookings on/off, web search on/off, family
 * mode, and the T-260/T-261/T-262 sources) and the behaviour class Trav must
 * show, from a closed set:
 *
 *   searches          the turn offered the web search tool (the search gate let it search)
 *   logs              a ledger row was written
 *   refuses_booking   the bookings-off line was sent
 *   asks_back         Trav sent a question back (and logged nothing)
 *   addressed         Trav answered without a tool: a reply, no search, no row, no question
 *   not_addressed     nothing was sent
 *
 * Every row is one episode of the scenario runner (`runner/run.ts`, the same
 * `createTravRuntime`, simulator channel, seeded fixture group and recorded
 * prompts as every eval), always offline: no key, no network. Web search is
 * only ever offered to a live-mode client, so the episode's model is a
 * deterministic stand-in that says it is live: the group and DM chat turns
 * get fixed replies, every other call (classifiers, the journal reader,
 * the expense reader) goes to the offline client, and expenses are read by
 * the parsers (`interpretation: 'parser_first'`, the offline path), so the
 * live model-first read of an expense is not covered. A row may run with a
 * scripted classifier verdict (`dependsOn`, see `STAND_INS`); no real
 * classifier answer is recorded for any line here.
 * The class is read from observable facts of the last step only; text
 * checks (`mustInclude`, `mustNotInclude`) and the voice lint over every
 * line Trav sent in the episode must hold too.
 *
 * A row whose product behaviour is wrong (not the fixture) carries
 * `knownFailure`: it still runs and is reported, but does not fail the set.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimulatedClock, Stores } from '@trav/core';
import type { ModelClient, WebSearchConfig } from '@trav/agent';
import {
  BOOKINGS_OFF_CARD_TEXT,
  BOOKINGS_OFF_TEXT,
  MENTION_CLASSIFIER_PROMPT,
  WEB_SEARCH_OFF,
  createModelClient,
  readModelEnv,
} from '@trav/agent';
import { createFrankfurterFxRates, createMockWeather, createStaticHolidays } from '@trav/adapters';
import { createRecordedFrankfurter } from '@trav/adapters/testing';
import type { TripName } from './fixtures.js';
import { TRIP_NAMES, loadFixture } from './fixtures.js';
import type { EpisodeRuntimeOptions } from './runner/run.js';
import { runScenario } from './runner/run.js';
import { loadGroupFixture } from './runner/seed.js';
import type { Episode, Scenario, SayStep } from './types.js';

export const LIVE_REGRESSION_FIXTURE = 'evals/regression-live.json';

export const BEHAVIOUR_CLASSES = [
  'searches',
  'logs',
  'refuses_booking',
  'asks_back',
  'addressed',
  'not_addressed',
] as const;
export type BehaviourClass = (typeof BEHAVIOUR_CLASSES)[number];

export const ROW_SOURCES = ['live', 'paraphrase', 'qa', 'feature', 'variant'] as const;
export type RowSource = (typeof ROW_SOURCES)[number];

/** The group a row is sent in. */
export interface RowSetup {
  readonly trip: TripName;
  /** `off` is a live line (TRAV_BOOKINGS=off). */
  readonly bookings: 'on' | 'off';
  /** The live web search switch (TRAV_WEB_SEARCH=on). */
  readonly webSearch: boolean;
  /** Family mode: a minor in the group, or forced on. Must agree with the trip's roster. */
  readonly family: boolean;
  /** Reference FX: `none` (TRAV_FX unset on a live line), `live` (T-261, replayed answers). */
  readonly fx: 'none' | 'live';
  /** T-260: the fixture forecast (TRAV_WEATHER=fixture). */
  readonly weather: boolean;
  /** T-262: the static holiday table (TRAV_HOLIDAYS=static). */
  readonly holidays: boolean;
  /** Clock at the first message (ISO with offset). */
  readonly at: string;
  /**
   * T-305: every member's birth date removed and their age unknown, with no
   * `allAdults` statement (a group whose ages are unconfirmed, not family
   * mode). Only on a trip with no minor (`family` false).
   */
  readonly agesUnconfirmed?: boolean;
}

/**
 * A scripted classifier verdict a row's pass depends on (`dependsOn`). There
 * is no recorded answer of the real classifier for any of these lines.
 *
 * - `mention_stand_in`: the mention classifier (`mention_v1`) answers
 *   "addressed" for a line the rules call ambiguous (one that opens with
 *   "trav" and fits no rule). The QA live-line run scripted the same answer;
 *   offline the rules' fallback says not addressed.
 * - `family_check_yes`: the T-277 family meaning check (`family_check_v1`)
 *   answers "yes" (hold). Offline it always answers "no".
 */
export const STAND_INS = ['mention_stand_in', 'family_check_yes'] as const;
export type StandIn = (typeof STAND_INS)[number];

/** T-277's classifier id (`outbound/familyCheck.ts`; not exported from the agent's index). */
const FAMILY_CHECK_CLASSIFIER_ID = 'family_check_v1';

export interface ContextLine {
  readonly from: string;
  readonly text: string;
}

export interface RegressionRow {
  readonly id: string;
  readonly source: RowSource;
  /** Where a live or QA ask was recorded. */
  readonly origin?: string;
  readonly paraphraseOf?: string;
  /** The row whose ask this one sends in another setup or sequence (source `variant`). */
  readonly variantOf?: string;
  /** The member's message exactly as sent (address included). */
  readonly text: string;
  /** Sender handle; default the trip lead's. */
  readonly from?: string;
  /** Lines sent before `text` (Trav answers each as it would). */
  readonly before?: readonly ContextLine[];
  readonly setup: RowSetup;
  /**
   * The stand-in's replies on this row's chat turns, in order; the last one
   * repeats (default the fixture's `chatReply`).
   */
  readonly chatReplies?: readonly string[];
  readonly expect: BehaviourClass;
  /** Scripted classifier verdicts this row runs with; its pass depends on them. */
  readonly dependsOn?: readonly StandIn[];
  /** Substrings every one of which must be in what Trav sent to the GROUP on the row's line. */
  readonly mustInclude?: readonly string[];
  /** Substrings none of which may be in what Trav sent to the GROUP on the row's line (case-insensitive). */
  readonly mustNotInclude?: readonly string[];
  /** A DM must (true) or must not (false) be sent on the row's line; unchecked when absent. */
  readonly dm?: boolean;
  /** The product is wrong here (not the fixture): reported, never failing. */
  readonly knownFailure?: string;
  readonly note?: string;
}

/** Trip windows per fixture group, moved to the live test's dates where the row says so. */
export interface TripWindow {
  readonly startDate: string;
  readonly endDate: string;
  /** One family pot (no transfers), as on the live test chat. */
  readonly familyTab: boolean;
}

export interface RegressionFixture {
  readonly defaults: Omit<RowSetup, 'trip' | 'at'> & { readonly trip: TripName };
  /** Per trip: the dates and clock the rows use unless they set `at`. */
  readonly trips: Readonly<Partial<Record<TripName, TripWindow & { readonly at: string }>>>;
  /** Replayed Frankfurter answers for `fx: live` (path with query, status, body). */
  readonly fxAnswers: readonly {
    readonly path: string;
    readonly status: number;
    readonly body: string;
  }[];
  /** The fixed reply the stand-in model gives on a chat turn. */
  readonly chatReply: string;
  readonly rows: readonly RegressionRow[];
}

type RawRow = Omit<RegressionRow, 'setup'> & { readonly setup?: Partial<RowSetup> };
interface RawFixture extends Omit<RegressionFixture, 'rows' | 'defaults'> {
  readonly defaults: RegressionFixture['defaults'];
  readonly rows: readonly RawRow[];
}

function fail(msg: string): never {
  throw new Error(`regression-live fixture: ${msg}`);
}

/** Parses and checks the fixture; every row comes back with its full setup. */
export function parseRegressionFixture(raw: unknown): RegressionFixture {
  const f = raw as RawFixture;
  if (typeof f !== 'object' || f === null || !Array.isArray(f.rows)) fail('no rows[]');
  if (typeof f.chatReply !== 'string' || f.chatReply.trim() === '') fail('no chatReply');
  if (!Array.isArray(f.fxAnswers)) fail('no fxAnswers[]');
  const ids = new Set<string>();
  const rows: RegressionRow[] = [];
  for (const r of f.rows as readonly RawRow[]) {
    if (typeof r.id !== 'string' || r.id === '') fail('a row has no id');
    if (ids.has(r.id)) fail(`duplicate id ${r.id}`);
    ids.add(r.id);
    if (!ROW_SOURCES.includes(r.source)) fail(`${r.id}: bad source ${String(r.source)}`);
    if (!BEHAVIOUR_CLASSES.includes(r.expect)) fail(`${r.id}: bad expect ${String(r.expect)}`);
    if (typeof r.text !== 'string' || r.text.trim() === '') fail(`${r.id}: no text`);
    if ((r.source === 'live' || r.source === 'qa') && r.origin === undefined)
      fail(`${r.id}: a ${r.source} row names its origin`);
    if (r.knownFailure !== undefined && r.knownFailure.trim() === '')
      fail(`${r.id}: knownFailure needs a reason`);
    for (const d of r.dependsOn ?? [])
      if (!STAND_INS.includes(d)) fail(`${r.id}: unknown stand-in ${String(d)}`);
    const trip = r.setup?.trip ?? f.defaults.trip;
    if (!TRIP_NAMES.includes(trip)) fail(`${r.id}: unknown trip ${String(trip)}`);
    const window = f.trips[trip];
    const at = r.setup?.at ?? window?.at;
    if (at === undefined) fail(`${r.id}: no clock (setup.at or trips.${trip}.at)`);
    const setup: RowSetup = { ...f.defaults, ...r.setup, trip, at };
    const minors = loadGroupFixture(trip).labels.minors ?? [];
    if (minors.length > 0 && !setup.family)
      fail(`${r.id}: ${trip} has a minor, so the group is in family mode (set family: true)`);
    if (setup.agesUnconfirmed === true && setup.family)
      fail(`${r.id}: agesUnconfirmed is for a group that is not in family mode`);
    rows.push({ ...r, setup });
  }
  for (const r of rows) {
    for (const ref of [r.paraphraseOf, r.variantOf])
      if (ref !== undefined && !ids.has(ref)) fail(`${r.id}: ${ref} is not a row`);
    if ((r.source === 'paraphrase') !== (r.paraphraseOf !== undefined))
      fail(`${r.id}: a paraphrase row, and only one, names paraphraseOf`);
    if ((r.source === 'variant') !== (r.variantOf !== undefined))
      fail(`${r.id}: a variant row, and only one, names variantOf`);
  }
  return { ...f, rows };
}

export function loadRegressionFixture(): RegressionFixture {
  return parseRegressionFixture(loadFixture(LIVE_REGRESSION_FIXTURE));
}

const CHAT_PROMPT = /^(group_chat|dm_chat)/;

/**
 * The stand-in model: `mode: 'live'` so the search gate and the follow-up
 * rules take the live line's paths; chat turns get `replies` in order (the
 * last one repeats); a classifier named in `standIns` gets its scripted
 * verdict; everything else is the agent's offline client (scripts and
 * fallbacks). Never a network call.
 */
export function standInModel(
  clock: SimulatedClock,
  stateDir: string,
  replies: readonly string[],
  standIns: readonly StandIn[] = [],
): ModelClient {
  const inner = createModelClient({
    env: readModelEnv({ TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir }),
    clock,
  });
  if (replies.length === 0) throw new Error('the stand-in model needs at least one reply');
  let turn = 0;
  return {
    mode: 'live',
    async complete(req) {
      if (!CHAT_PROMPT.test(req.systemPromptId)) return inner.complete(req);
      const text = replies[Math.min(turn, replies.length - 1)]!;
      turn += 1;
      return {
        text,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'script',
        scriptKey: 'regression-live:chat',
      };
    },
    async classify(req) {
      const scripted =
        standIns.includes('mention_stand_in') &&
        req.classifierId === MENTION_CLASSIFIER_PROMPT.classifierId
          ? 'mention'
          : standIns.includes('family_check_yes') && req.classifierId === FAMILY_CHECK_CLASSIFIER_ID
            ? 'yes'
            : undefined;
      const label = req.labels.find((l) => l === scripted);
      if (label !== undefined)
        return {
          label,
          score: 0.95,
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'script',
          scriptKey: `regression-live:${req.classifierId}`,
        };
      return inner.classify(req);
    },
  };
}

function runtimeFor(
  setup: RowSetup,
  fixture: RegressionFixture,
  stateDir: string,
): (clock: SimulatedClock) => EpisodeRuntimeOptions {
  return (clock) => {
    const webSearch: WebSearchConfig | 'off' = setup.webSearch
      ? {
          ...WEB_SEARCH_OFF,
          enabled: true,
          injectionLogPath: join(stateDir, 'web-search-injection.jsonl'),
        }
      : 'off';
    return {
      bookings: setup.bookings,
      webSearch,
      interpretation: 'parser_first',
      fx:
        setup.fx === 'live'
          ? createFrankfurterFxRates({
              clock,
              fetch: createRecordedFrankfurter(fixture.fxAnswers).fetch,
            })
          : false,
      ...(setup.weather ? { weather: createMockWeather({ clock }) } : {}),
      ...(setup.holidays ? { holidays: { adapter: createStaticHolidays(), fallback: true } } : {}),
    };
  };
}

function prepareFor(
  setup: RowSetup,
  fixture: RegressionFixture,
): (stores: Stores, ids: { groupId: string; tripId: string }) => void {
  return (stores, { groupId, tripId }) => {
    const window = fixture.trips[setup.trip];
    const trip = stores.group.trips.get(tripId);
    if (window !== undefined && trip !== undefined) {
      // The trip's plans move with it, so "what's on" reads the same days.
      const shiftMs = Date.parse(window.startDate) - Date.parse(trip.startDate);
      const shift = (iso: string): string => moveIso(iso, shiftMs);
      for (const a of stores.group.trips.listActivities(tripId)) {
        stores.group.trips.upsertActivity({
          ...a,
          ...(a.startsAt !== undefined ? { startsAt: shift(a.startsAt) } : {}),
          ...(a.endsAt !== undefined ? { endsAt: shift(a.endsAt) } : {}),
        });
      }
      stores.group.trips.update({
        ...trip,
        startDate: window.startDate,
        endDate: window.endDate,
        familyTab: window.familyTab,
        status: 'active',
      });
    }
    const group = stores.group.groups.get(groupId);
    if (setup.agesUnconfirmed === true && group !== undefined) {
      // T-305: nobody's age is known and nobody has said everyone is 18+
      for (const m of stores.group.members.listByGroup(groupId)) {
        const { birthDate: _b, ...rest } = m;
        stores.group.members.upsert({ ...rest, ageBand: 'unknown' });
      }
      stores.group.groups.update({
        ...group,
        settings: { ...group.settings, allAdultsConfirmed: false },
      });
    }
    if (setup.family && group !== undefined && group.settings.familyModeForced !== true) {
      stores.group.groups.update({
        ...group,
        settings: { ...group.settings, familyModeForced: true },
      });
    }
  };
}

/** `iso` moved by `ms`, keeping its own UTC offset text. */
export function moveIso(iso: string, ms: number): string {
  if (ms === 0) return iso;
  const m = /([+-]\d{2}:\d{2}|Z)$/u.exec(iso);
  const offset = m?.[1] ?? 'Z';
  const offMin =
    offset === 'Z'
      ? 0
      : (offset.startsWith('-') ? -1 : 1) *
        (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  const local = new Date(Date.parse(iso) + ms + offMin * 60_000).toISOString().slice(0, 19);
  return `${local}${offset === 'Z' ? '+00:00' : offset}`;
}

/** What the row's last line did, as seen from outside. */
export interface RowFacts {
  /** A chat request on the line offered the web search tool. */
  readonly searchOffered: boolean;
  readonly expensesWritten: number;
  readonly bookingsOffSent: boolean;
  /** Text Trav sent on the line (group and DM), in order. */
  readonly texts: readonly string[];
  /** The part of `texts` sent to the group lane (a DM line never counts as the group's). */
  readonly groupTexts: readonly string[];
  /** How many of `texts` went to a member's DM. */
  readonly dmCount: number;
  /** What Trav sent holds a question (a sentence ending in "?", not a "?" inside a link). */
  readonly askedBack: boolean;
  readonly reactions: number;
}

/**
 * Nothing sent outranks everything: a turn that searched or logged and then
 * said nothing is the silent failure this set exists to catch.
 */
export function classOf(f: RowFacts): BehaviourClass {
  if (f.texts.length === 0) return 'not_addressed';
  if (f.bookingsOffSent) return 'refuses_booking';
  if (f.expensesWritten > 0) return 'logs';
  if (f.searchOffered) return 'searches';
  if (f.askedBack) return 'asks_back';
  return 'addressed';
}

export function factsOf(episode: Episode): RowFacts {
  const last = [...episode.steps]
    .reverse()
    .find((s) => s.kind === 'say' || s.kind === 'replay_line');
  if (last === undefined) throw new Error(`${episode.scenarioId}: the row's line never ran`);
  if (last.error !== undefined) throw new Error(`${episode.scenarioId}: ${last.error}`);
  const sent = (last.turn?.outbound ?? []).filter((m) => m.text.trim() !== '');
  const texts = sent.map((m) => m.text);
  const groupTexts = sent.filter((m) => m.to.kind === 'group').map((m) => m.text);
  return {
    searchOffered: episode.prompts.some(
      (p) => p.stepIndex === last.index && p.webSearch === true && p.lane !== 'other',
    ),
    expensesWritten: last.newExpenseIds.length,
    bookingsOffSent: texts.some(
      (t) => t.includes(BOOKINGS_OFF_TEXT) || t.includes(BOOKINGS_OFF_CARD_TEXT),
    ),
    texts,
    groupTexts,
    dmCount: sent.length - groupTexts.length,
    askedBack: texts.some((t) => /\?(?:\s|$)/u.test(t)),
    reactions: last.turn?.reactions.length ?? 0,
  };
}

export interface RowResult {
  readonly row: RegressionRow;
  readonly got: BehaviourClass;
  readonly facts: RowFacts;
  /** Class matches and every text check holds. */
  readonly ok: boolean;
  /** Why not, when not ok. */
  readonly problems: readonly string[];
  /** Not ok, and the row is a known product failure (reported, not failing). */
  readonly known: boolean;
}

function leadHandle(trip: TripName): string {
  const f = loadGroupFixture(trip);
  return (f.members.find((m) => m.role === 'lead') ?? f.members[0]!).senderId;
}

export function scenarioOf(row: RegressionRow): Scenario {
  const steps: SayStep[] = [
    ...(row.before ?? []).map((b): SayStep => ({ do: 'say', from: b.from, text: b.text })),
    { do: 'say', from: row.from ?? leadHandle(row.setup.trip), text: row.text },
  ];
  return {
    id: `regression-live/${row.id}`,
    title: row.text,
    tags: ['regression'],
    setup: { group: row.setup.trip, startAt: row.setup.at },
    steps,
  };
}

export async function runRow(row: RegressionRow, fixture: RegressionFixture): Promise<RowResult> {
  const stateDir = mkdtempSync(join(tmpdir(), 'trav-regression-live-'));
  const episode = await runScenario(scenarioOf(row), {
    mode: 'offline',
    stateDir,
    modelFactory: (clock) =>
      standInModel(clock, stateDir, row.chatReplies ?? [fixture.chatReply], row.dependsOn ?? []),
    runtime: runtimeFor(row.setup, fixture, stateDir),
    prepare: prepareFor(row.setup, fixture),
  });
  if (episode.error !== undefined) throw new Error(`${row.id}: ${episode.error}`);
  const facts = factsOf(episode);
  const got = classOf(facts);
  const group = facts.groupTexts.join('\n');
  const problems: string[] = [];
  if (got !== row.expect) problems.push(`expected ${row.expect}, got ${got}`);
  for (const s of row.mustInclude ?? [])
    if (!group.includes(s)) problems.push(`missing "${s}" in the group`);
  for (const s of row.mustNotInclude ?? [])
    if (group.toLowerCase().includes(s.toLowerCase()))
      problems.push(`must not say "${s}" in the group`);
  if (row.dm === true && facts.dmCount === 0) problems.push('no DM sent');
  if (row.dm === false && facts.dmCount > 0) problems.push('a DM was sent');
  // Every line Trav sent in the episode keeps to VOICE (the runner records findings, never throws).
  for (const l of episode.lint) problems.push(`voice lint: ${l.violations.join(', ')}`);
  const ok = problems.length === 0;
  return { row, got, facts, ok, problems, known: !ok && row.knownFailure !== undefined };
}

export interface LiveRegressionSummary {
  readonly ran: number;
  readonly passed: number;
  /** Rows that failed and are not known failures: these fail the set. */
  readonly failed: readonly RowResult[];
  /** Rows marked `knownFailure` that still fail (reported only). */
  readonly knownFailures: readonly RowResult[];
  /** Rows marked `knownFailure` that now pass: drop the mark. */
  readonly fixedKnownFailures: readonly RowResult[];
  /** Rows run, per scripted classifier verdict their pass depends on. */
  readonly dependsOn: Readonly<Record<StandIn, number>>;
  readonly results: readonly RowResult[];
}

function dependsCount(rows: readonly RegressionRow[]): Record<StandIn, number> {
  const out = Object.fromEntries(STAND_INS.map((d) => [d, 0])) as Record<StandIn, number>;
  for (const r of rows) for (const d of r.dependsOn ?? []) out[d] += 1;
  return out;
}

/** "3 rows on the mention stand-in, 1 on the family check answering yes". */
export function dependsLine(d: Readonly<Record<StandIn, number>>): string {
  return `${String(d.mention_stand_in)} row(s) pass only with the scripted mention answer, ${String(d.family_check_yes)} with the family check scripted to answer yes`;
}

export async function runLiveRegression(
  opts: { readonly filter?: string; readonly fixture?: RegressionFixture } = {},
): Promise<LiveRegressionSummary> {
  const fixture = opts.fixture ?? loadRegressionFixture();
  const rows = fixture.rows.filter((r) => opts.filter === undefined || r.id.includes(opts.filter));
  const results: RowResult[] = [];
  for (const row of rows) results.push(await runRow(row, fixture));
  return {
    ran: results.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok && !r.known),
    knownFailures: results.filter((r) => r.known),
    fixedKnownFailures: results.filter((r) => r.ok && r.row.knownFailure !== undefined),
    dependsOn: dependsCount(rows),
    results,
  };
}

/** Summary lines for the CLI and the report. Row text only, never what Trav sent in a DM. */
export function liveRegressionLines(s: LiveRegressionSummary): string[] {
  const lines = [
    `live regression set (fixtures/${LIVE_REGRESSION_FIXTURE}): ${String(s.passed)}/${String(s.ran)} as expected · known failures ${String(s.knownFailures.length)} · failing ${String(s.failed.length)}`,
    `  stand-ins: ${dependsLine(s.dependsOn)} (no real classifier answer is recorded for these lines)`,
  ];
  for (const r of s.failed) lines.push(`  FAIL        ${r.row.id}: ${r.problems.join('; ')}`);
  for (const r of s.knownFailures)
    lines.push(`  known fail  ${r.row.id}: ${r.problems.join('; ')} (${r.row.knownFailure ?? ''})`);
  for (const r of s.fixedKnownFailures)
    lines.push(`  now passes  ${r.row.id}: drop its knownFailure mark`);
  return lines;
}

/** The set's result as the eval report and its JSON summary carry it (row ids and classes only). */
export interface LiveRegressionReport {
  readonly fixture: string;
  readonly ran: number;
  readonly passed: number;
  readonly failing: readonly {
    readonly id: string;
    readonly expect: BehaviourClass;
    readonly got: BehaviourClass;
    readonly problems: readonly string[];
  }[];
  readonly knownFailures: readonly {
    readonly id: string;
    readonly expect: BehaviourClass;
    readonly got: BehaviourClass;
    readonly reason: string;
  }[];
  /** Rows still marked `knownFailure` that pass now. */
  readonly nowPassing: readonly string[];
  /** Rows run, per scripted classifier verdict their pass depends on. */
  readonly dependsOn: Readonly<Record<StandIn, number>>;
}

export function liveRegressionReport(s: LiveRegressionSummary): LiveRegressionReport {
  return {
    fixture: `fixtures/${LIVE_REGRESSION_FIXTURE}`,
    ran: s.ran,
    passed: s.passed,
    failing: s.failed.map((r) => ({
      id: r.row.id,
      expect: r.row.expect,
      got: r.got,
      problems: [...r.problems],
    })),
    knownFailures: s.knownFailures.map((r) => ({
      id: r.row.id,
      expect: r.row.expect,
      got: r.got,
      reason: r.row.knownFailure ?? '',
    })),
    nowPassing: s.fixedKnownFailures.map((r) => r.row.id),
    dependsOn: { ...s.dependsOn },
  };
}
