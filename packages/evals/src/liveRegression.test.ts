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

/** The rows whose product behaviour is known to be wrong today (each a backlog task). T-276 fixed `sunset-answer`. */
const KNOWN: string[] = [];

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

  it('a paraphrase rewords a live, QA or feature line; anything else is a variant', () => {
    const byId = new Map(ROWS.map((r) => [r.id, r]));
    for (const r of ROWS.filter((x) => x.paraphraseOf !== undefined)) {
      expect(['live', 'qa', 'feature'], r.id).toContain(byId.get(r.paraphraseOf!)?.source);
    }
    for (const q of ROWS.filter((r) => r.source === 'qa'))
      expect(q.origin).toMatch(/^tasks\/qa\/live-line-2026-12-18\.md /u);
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
      (r) =>
        r.setup.trip === 'turks-and-caicos' &&
        r.chatReplies === undefined &&
        r.mustNotInclude?.includes('maps') === true,
    );
    expect(minor.length).toBeGreaterThanOrEqual(4);
    for (const r of minor) expect(r.expect).toBe('addressed');
    // and a model-written reply naming a bar, a club or drinks, with a link, on an all-ages
    // ask never reaches the group (the keyword screen, and the meaning check scripted to yes)
    const modelWritten = ok.filter(
      (r) => r.setup.trip === 'turks-and-caicos' && r.id.startsWith('family-'),
    );
    expect(modelWritten.length).toBeGreaterThanOrEqual(4);
    for (const r of modelWritten.filter((x) => x.mustInclude?.includes('of you') === true)) {
      expect(r.chatReplies, r.id).toBeDefined();
      expect(r.dm, r.id).toBe(false);
      for (const w of ['http', 'nightcap']) expect(r.mustNotInclude, r.id).toContain(w);
    }
    expect(modelWritten.some((r) => r.dependsOn?.includes('family_check_yes') === true)).toBe(true);
    // local essentials (T-271), Turks and Caicos taxis (T-253), directions (T-254)
    for (const id of ['essentials-emergency', 'taxi-fare', 'directions-belem'])
      expect(
        ok.some((r) => r.id === id),
        id,
      ).toBe(true);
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
    groupTexts: [],
    dmCount: 0,
    askedBack: false,
    reactions: 0,
  };
  it('nothing sent is not_addressed whatever else happened (the silent failure)', () => {
    expect(classOf({ ...none, searchOffered: true })).toBe('not_addressed');
    expect(classOf({ ...none, expensesWritten: 1, reactions: 1 })).toBe('not_addressed');
    expect(
      classOf({ ...none, searchOffered: true, expensesWritten: 1, bookingsOffSent: true }),
    ).toBe('not_addressed');
  });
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
    expect(report.knownFailures).toEqual([]);
    // T-276: the QA F8 row is fixed and passes
    expect(s.failed.map((r) => r.row.id)).not.toContain('sunset-answer');
    expect(JSON.stringify(report)).not.toContain('logged:');
  }, 120_000);

  it('T-289: no answer on a search turn: one retry, and Trav says it could not check live', async () => {
    const base = FIXTURE.rows.find((r) => r.id === 'no-answer-retry')!;
    expect(base.chatReplies).toEqual(['', 'ok']);
    const s = await runLiveRegression({ fixture: { ...FIXTURE, rows: [base] } });
    expect(s.failed).toEqual([]);
    expect(s.passed).toBe(1);
    // control: an answer the first time carries no such line, so the row would fail
    const answered = await runLiveRegression({
      fixture: { ...FIXTURE, rows: [{ ...base, chatReplies: ['ok'] }] },
    });
    expect(answered.failed[0]?.problems).toEqual([
      'missing "couldn\'t check live just now" in the group',
    ]);
  });

  it('a wrong expectation fails its row with the class it got', async () => {
    const base = FIXTURE.rows.find((r) => r.id === 'qa-fado-tickets')!;
    const wrong: RegressionFixture = {
      ...FIXTURE,
      rows: [{ ...base, expect: 'logs', mustInclude: ['nope'] }],
    };
    const s = await runLiveRegression({ fixture: wrong });
    expect(s.failed).toHaveLength(1);
    expect(s.failed[0]!.got).toBe('refuses_booking');
    expect(s.failed[0]!.problems).toEqual([
      'expected logs, got refuses_booking',
      'missing "nope" in the group',
    ]);
    expect(exitCodeOf([], [], liveRegressionReport(s))).toBe(1);
  });

  it('a text check reads the group lane only: what a DM said never counts as the group lane', async () => {
    const base = FIXTURE.rows.find((r) => r.id === 'minor-adults-only')!;
    // the stand-in's answer goes to Dad's DM; the group gets one line
    const s = await runLiveRegression({
      fixture: { ...FIXTURE, rows: [{ ...base, mustInclude: ['ok'], dm: false }] },
    });
    expect(s.failed[0]!.problems).toEqual(['missing "ok" in the group', 'a DM was sent']);
    expect(s.failed[0]!.facts.dmCount).toBe(1);
  });

  it('every stand-in a row depends on is needed: without it the row fails', async () => {
    const dependent = ROWS.filter((r) => (r.dependsOn ?? []).length > 0);
    expect(dependent.map((r) => [r.id, r.dependsOn])).toEqual([
      ['nata-alfama-live', ['mention_stand_in']],
      ['nata-alfama-p3', ['mention_stand_in']],
      ['belem-live', ['mention_stand_in']],
      ['belem-p1', ['mention_stand_in']],
      ['belem-p2', ['mention_stand_in']],
      ['family-meaning-hold', ['family_check_yes']],
    ]);
    const s = await runLiveRegression({
      fixture: { ...FIXTURE, rows: dependent.map((r) => ({ ...r, dependsOn: [] })) },
    });
    expect(s.failed.map((r) => r.row.id)).toEqual(dependent.map((r) => r.id));
    const full = await runLiveRegression({ fixture: { ...FIXTURE, rows: dependent } });
    expect(full.dependsOn).toEqual({ mention_stand_in: 5, family_check_yes: 1 });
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

  it('says so when the set is skipped', async () => {
    const lines: string[] = [];
    await runAll(
      parseArgs([
        '--heldout',
        '--filter',
        'heldout_razz_rotation_3a',
        '--no-static',
        '--no-report',
      ]),
      { TRAV_OFFLINE: '1' },
      (l) => lines.push(l),
    ).catch(() => undefined);
    expect(lines).toContain('live regression set: skipped (--heldout)');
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
    expect(lines.join('\n')).toContain(
      'stand-ins: 0 row(s) pass only with the scripted mention answer',
    );
  });
});
