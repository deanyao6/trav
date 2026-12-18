/**
 * T-245: the regression set from live use. The fixture's shape, the seven
 * live asks carried exactly as recorded, the classifier of observable facts,
 * and the whole set through the real agent loop (offline, no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFixture } from './fixtures.js';
import { liveSetSelected, parseArgs, runAll } from './cli.js';
import { exitCodeOf } from './reports.js';
import type { RegressionFixture, RowFacts } from './liveRegression.js';
import {
  BEHAVIOUR_CLASSES,
  LIVE_REGRESSION_FIXTURE,
  classOf,
  liveRegressionReport,
  loadRegressionFixture,
  parseRegressionFixture,
  runLiveRegression,
} from './liveRegression.js';

const FIXTURE = loadRegressionFixture();
const ROWS = FIXTURE.rows;
const raw = (): Record<string, unknown> & { rows: Record<string, unknown>[] } =>
  structuredClone(loadFixture(LIVE_REGRESSION_FIXTURE));

/** The rows whose product behaviour is known to be wrong today (each a backlog task). */
const KNOWN = ['sunset-answer'];

/** The live asks of 2026-12-18 as the T-238 and T-239 fixtures recorded them (without the address). */
function recordedLiveAsks(): string[] {
  const asks = loadFixture<{ cases: { source: string; text: string }[] }>(
    'websearch/dogfood-asks.json',
  ).cases.filter((c) => c.source === 'live');
  const followUps = loadFixture<{ cases: { source: string; text: string }[] }>(
    'websearch/dogfood-follow-ups.json',
  ).cases.filter((c) => c.source === 'live');
  return [...asks, ...followUps].map((c) => c.text);
}

const unaddressed = (t: string): string => t.replace(/^(?:@trav|trav|hey trav,)\s+/iu, '');

describe('the fixture', () => {
  it('carries the seven live asks exactly as recorded, each with at least three paraphrases', () => {
    const recorded = recordedLiveAsks();
    expect(recorded).toHaveLength(7);
    const live = ROWS.filter((r) => r.source === 'live');
    expect(live.map((r) => unaddressed(r.text))).toEqual(recorded);
    for (const l of live) {
      expect(l.origin).toMatch(/^fixtures\/websearch\/dogfood-(asks|follow-ups)\.json#/u);
      const paras = ROWS.filter((r) => r.paraphraseOf === l.id);
      expect(paras.length, l.id).toBeGreaterThanOrEqual(3);
      for (const p of paras) expect(unaddressed(p.text), p.id).not.toBe(unaddressed(l.text));
    }
  });

  it('every QA line has at least three paraphrases too', () => {
    const qa = ROWS.filter((r) => r.source === 'qa' && r.knownFailure === undefined);
    expect(qa.length).toBeGreaterThanOrEqual(4);
    for (const q of qa) {
      expect(q.origin).toMatch(/^tasks\/qa\/live-line-2026-12-18\.md /u);
      expect(ROWS.filter((r) => r.paraphraseOf === q.id).length, q.id).toBeGreaterThanOrEqual(3);
    }
  });

  it('covers every behaviour class and the features merged since', () => {
    for (const c of BEHAVIOUR_CLASSES)
      expect(
        ROWS.some((r) => r.expect === c),
        c,
      ).toBe(true);
    const ok = ROWS.filter((r) => r.knownFailure === undefined);
    expect(ok.filter((r) => r.setup.weather).length).toBeGreaterThanOrEqual(4);
    expect(ok.filter((r) => r.setup.holidays).length).toBeGreaterThanOrEqual(4);
    expect(ok.filter((r) => r.setup.fx === 'live').length).toBeGreaterThanOrEqual(4);
    // a group with a minor: nightlife asks get the family answer and no link
    const minor = ok.filter(
      (r) => r.setup.trip === 'turks-and-caicos' && r.mustNotInclude?.includes('http') === true,
    );
    expect(minor.length).toBeGreaterThanOrEqual(4);
    for (const r of minor) expect(r.expect).toBe('addressed');
    // bookings on and off, web search on and off
    expect(ROWS.some((r) => r.setup.bookings === 'on')).toBe(true);
    expect(ROWS.some((r) => r.setup.bookings === 'off')).toBe(true);
    expect(ROWS.some((r) => !r.setup.webSearch)).toBe(true);
  });

  it('the known failures are exactly the listed ones, each with a reason naming a task', () => {
    const known = ROWS.filter((r) => r.knownFailure !== undefined);
    expect(known.map((r) => r.id)).toEqual(KNOWN);
    for (const r of known) expect(r.knownFailure).toMatch(/T-\d{3}/u);
  });

  it('is checked: duplicates, classes outside the set, missing origins, a minor without family mode', () => {
    const dup = raw();
    dup.rows.push({ ...dup.rows[0] });
    expect(() => parseRegressionFixture(dup)).toThrow(/duplicate id/u);
    const badClass = raw();
    badClass.rows[0] = { ...badClass.rows[0], expect: 'books' };
    expect(() => parseRegressionFixture(badClass)).toThrow(/bad expect/u);
    const noOrigin = raw();
    const { origin: _o, ...rest } = noOrigin.rows[0]!;
    noOrigin.rows[0] = rest;
    expect(() => parseRegressionFixture(noOrigin)).toThrow(/names its origin/u);
    const minor = raw();
    minor.rows[0] = { ...minor.rows[0], setup: { trip: 'turks-and-caicos', family: false } };
    expect(() => parseRegressionFixture(minor)).toThrow(/family mode/u);
    const orphan = raw();
    orphan.rows[1] = { ...orphan.rows[1], paraphraseOf: 'nope' };
    expect(() => parseRegressionFixture(orphan)).toThrow(/nope is not a row/u);
    const unnamed = raw();
    const { paraphraseOf: _p, ...bare } = unnamed.rows[1]!;
    unnamed.rows[1] = bare;
    expect(() => parseRegressionFixture(unnamed)).toThrow(/names paraphraseOf/u);
    const emptyReason = raw();
    emptyReason.rows[0] = { ...emptyReason.rows[0], knownFailure: ' ' };
    expect(() => parseRegressionFixture(emptyReason)).toThrow(/needs a reason/u);
  });
});

describe('classOf: observable facts to a behaviour class', () => {
  const none: RowFacts = {
    searchOffered: false,
    expensesWritten: 0,
    bookingsOffSent: false,
    texts: [],
    askedBack: false,
    reactions: 0,
  };
  it('reads each class', () => {
    expect(classOf(none)).toBe('not_addressed');
    expect(classOf({ ...none, reactions: 1 })).toBe('not_addressed');
    expect(classOf({ ...none, texts: ['ok'] })).toBe('addressed');
    expect(classOf({ ...none, texts: ['which one?'], askedBack: true })).toBe('asks_back');
    expect(classOf({ ...none, texts: ['ok'], searchOffered: true })).toBe('searches');
    expect(classOf({ ...none, texts: ['logged: €40'], expensesWritten: 1 })).toBe('logs');
    expect(classOf({ ...none, texts: ['x'], bookingsOffSent: true })).toBe('refuses_booking');
  });
  it('a refusal outranks a row, a row outranks a search, a search outranks a question', () => {
    const all = {
      ...none,
      texts: ['x?'],
      askedBack: true,
      searchOffered: true,
      expensesWritten: 1,
      bookingsOffSent: true,
    };
    expect(classOf(all)).toBe('refuses_booking');
    expect(classOf({ ...all, bookingsOffSent: false })).toBe('logs');
    expect(classOf({ ...all, bookingsOffSent: false, expensesWritten: 0 })).toBe('searches');
  });
});

describe('the whole set through the agent loop (offline, no network)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', () => {
      throw new Error('network access attempted by the live regression set');
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('every row shows its expected class; the known failures still fail and are reported', async () => {
    const s = await runLiveRegression({ fixture: FIXTURE });
    expect(s.ran).toBe(ROWS.length);
    expect(
      s.failed.map((r) => `${r.row.id}: ${r.problems.join('; ')}`),
      'failing rows',
    ).toEqual([]);
    expect(s.knownFailures.map((r) => r.row.id)).toEqual(KNOWN);
    expect(s.fixedKnownFailures).toEqual([]);
    expect(s.passed).toBe(ROWS.length - KNOWN.length);
    // the report carries ids and classes, never what Trav sent
    const report = liveRegressionReport(s);
    expect(report.knownFailures[0]).toMatchObject({ id: 'sunset-answer', expect: 'searches' });
    expect(JSON.stringify(report)).not.toContain('logged:');
  }, 120_000);

  it('a wrong expectation fails its row with the class it got', async () => {
    const base = FIXTURE.rows.find((r) => r.id === 'qa-fado-tickets')!;
    const wrong: RegressionFixture = {
      ...FIXTURE,
      rows: [{ ...base, expect: 'logs', mustInclude: ['nope'] }],
    };
    const s = await runLiveRegression({ fixture: wrong });
    expect(s.failed).toHaveLength(1);
    expect(s.failed[0]!.got).toBe('refuses_booking');
    expect(s.failed[0]!.problems).toEqual(['expected logs, got refuses_booking', 'missing "nope"']);
    expect(exitCodeOf([], [], liveRegressionReport(s))).toBe(1);
  });
});

describe('pnpm eval runs the set', () => {
  it('with every split but heldout, not with a scratch scenarios dir, another tag or --no-live-set', () => {
    const sel = (argv: string[]) => liveSetSelected(parseArgs(argv));
    expect(sel([])).toBe(true);
    expect(sel(['--regression'])).toBe(true);
    expect(sel(['--split', 'dev'])).toBe(true);
    expect(sel(['--tag', 'regression'])).toBe(true);
    expect(sel(['--heldout'])).toBe(false);
    expect(sel(['--no-live-set'])).toBe(false);
    expect(sel(['--scenarios', '/tmp/x'])).toBe(false);
    expect(sel(['--tag', 'safety'])).toBe(false);
  });

  it('offline with no key: a filter that matches only rows runs them and reports the set', async () => {
    const lines: string[] = [];
    const r = await runAll(
      parseArgs(['--filter', 'qa-fado', '--no-static', '--no-report']),
      { TRAV_OFFLINE: '1' },
      (l) => lines.push(l),
    );
    expect(r.exitCode).toBe(0);
    expect(r.outcomes).toHaveLength(0);
    expect(lines.join('\n')).toMatch(/live regression set .*: 4\/4 as expected/u);
    expect(lines.at(-1)).toMatch(/live set 4\/4 \(known failures 0\)/u);
  });
});
