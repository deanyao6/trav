import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { testClock } from '../context/testkit.js';
import { repoRoot } from './paths.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, estimateCostUsd } from './spend.js';

describe('spend guard concurrency', () => {
  it('leaves no temp or lock files behind', () => {
    const file = tmpFile();
    const g = guardAt(file);
    for (let i = 0; i < 5; i += 1)
      g.record('claude-haiku-5-5', { inputTokens: 10, outputTokens: 1 });
    expect(readdirSync(dirname(file))).toEqual(['spend.json']);
  });

  it('fails closed when another live process holds the lock (spend_unavailable, never budget_exhausted)', () => {
    const file = tmpFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.lock`, String(process.pid)); // held by a live pid (us)
    const g = createFileSpendGuard({
      filePath: file,
      budgetUsd: 45,
      pricing: DEFAULT_MODEL_PRICING,
      clock,
      lockTimeoutMs: 50,
    });
    expect(() => g.record('claude-haiku-5-5', { inputTokens: 1, outputTokens: 1 })).toThrow(
      expect.objectContaining({ code: 'spend_unavailable' }) as Error,
    );
  });

  it('a malformed spend file refuses live calls as spend_unavailable, never as budget_exhausted', () => {
    const file = tmpFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{not json');
    const g = guardAt(file);
    expect(() => g.canSpend()).toThrow(
      expect.objectContaining({ code: 'spend_unavailable' }) as Error,
    );
    expect(() => g.record('claude-haiku-5-5', { inputTokens: 1, outputTokens: 1 })).toThrow(
      expect.objectContaining({ code: 'spend_unavailable' }) as Error,
    );
    // Fail closed: the bad file is left as it is, never overwritten with a fresh total.
    expect(readFileSync(file, 'utf8')).toBe('{not json');
  });

  it('breaks a stale lock left by a dead process', () => {
    const file = tmpFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.lock`, '2147483646'); // no such pid
    const g = guardAt(file);
    expect(g.record('claude-haiku-5-5', { inputTokens: 1, outputTokens: 1 }).calls).toBe(1);
    expect(readdirSync(dirname(file))).toEqual(['spend.json']);
  });

  it('several processes recording at once never lose a cost record', async () => {
    const file = tmpFile();
    const spendModule = join(dirname(fileURLToPath(import.meta.url)), 'spend.ts');
    const script = join(dirname(dirname(file)), 'writer.mts');
    writeFileSync(
      script,
      [
        `import { createFileSpendGuard, DEFAULT_MODEL_PRICING } from ${JSON.stringify(spendModule)};`,
        `const clock = { now: () => '2026-03-14T21:40:00+01:00', nowMs: () => 0 };`,
        `const g = createFileSpendGuard({ filePath: ${JSON.stringify(file)}, budgetUsd: 1000, pricing: DEFAULT_MODEL_PRICING, clock, lockTimeoutMs: 20000 });`,
        `for (let i = 0; i < 25; i += 1) g.record('claude-haiku-5-5', { inputTokens: 1000, outputTokens: 0 });`,
      ].join('\n'),
    );
    const run = () =>
      new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', script], {
          cwd: repoRoot(),
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let err = '';
        child.stderr.on('data', (d: Buffer) => (err += d.toString()));
        child.on('error', reject);
        child.on('exit', (code) => (code === 0 ? resolve(code) : reject(new Error(err))));
      });
    await Promise.all([run(), run(), run(), run()]);
    const rec = guardAt(file).current();
    expect(rec.calls).toBe(100);
    expect(rec.inputTokens).toBe(100_000);
    expect(rec.estimatedUsd).toBeCloseTo(0.1, 9);
  }, 60_000);
});

const clock = testClock('2026-03-14T21:40:00+01:00');

function guardAt(filePath: string, budgetUsd = 45) {
  return createFileSpendGuard({ filePath, budgetUsd, pricing: DEFAULT_MODEL_PRICING, clock });
}

function tmpFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'trav-spend-')), 'nested', 'spend.json');
}

describe('spend guard', () => {
  it('starts empty, creates the directory, accumulates per model', () => {
    const file = tmpFile();
    const g = guardAt(file);
    expect(g.current()).toMatchObject({ calls: 0, estimatedUsd: 0 });
    expect(g.canSpend()).toBe(true);
    g.record('claude-haiku-5-5', { inputTokens: 2_000_000, outputTokens: 0 });
    const r = g.record('claude-sonnet-5-5', { inputTokens: 0, outputTokens: 100_000 });
    expect(r).toMatchObject({
      calls: 2,
      inputTokens: 2_000_000,
      outputTokens: 100_000,
      estimatedUsd: 3.5,
    });
    expect(r.byModel['claude-haiku-5-5']).toMatchObject({ calls: 1, estimatedUsd: 2 });
    expect(r.byModel['claude-sonnet-5-5']).toMatchObject({ calls: 1, estimatedUsd: 1.5 });
    expect(r.updatedAt).toBe('2026-03-14T21:40:00+01:00');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(r);
  });

  it('prices unknown models with the conservative default row', () => {
    expect(
      estimateCostUsd(DEFAULT_MODEL_PRICING, 'mystery-model', {
        inputTokens: 1_000_000,
        outputTokens: 0,
      }),
    ).toBe(15);
  });

  it('refuses exactly at the budget, allows one cent below', () => {
    const file = tmpFile();
    const g = guardAt(file, 3);
    g.record('claude-sonnet-5-5', { inputTokens: 996_666, outputTokens: 0 }); // $2.989998
    expect(g.canSpend()).toBe(true);
    g.record('claude-sonnet-5-5', { inputTokens: 3_334, outputTokens: 0 }); // total exactly $3
    expect(g.current().estimatedUsd).toBe(3);
    expect(g.canSpend()).toBe(false);
  });

  it('shares one running total between guards on the same file (two processes)', () => {
    const file = tmpFile();
    const a = guardAt(file, 10);
    const b = guardAt(file, 10);
    a.record('claude-opus-5-5', { inputTokens: 400_000, outputTokens: 0 }); // $6
    b.record('claude-opus-5-5', { inputTokens: 300_000, outputTokens: 0 }); // $4.5
    expect(a.current().calls).toBe(2);
    expect(a.canSpend()).toBe(false);
  });

  it('fails closed on a corrupt spend file', () => {
    const file = tmpFile();
    guardAt(file).record('claude-haiku-5-5', { inputTokens: 1, outputTokens: 1 });
    writeFileSync(file, '{ not json');
    const g = guardAt(file);
    expect(() => g.canSpend()).toThrow(/spend file/);
  });

  it('rejects negative or fractional usage and bad budgets', () => {
    const g = guardAt(tmpFile());
    expect(() => g.record('m', { inputTokens: -1, outputTokens: 0 })).toThrow();
    expect(() => g.record('m', { inputTokens: 1.5, outputTokens: 0 })).toThrow();
    expect(() => guardAt(tmpFile(), Number.NaN)).toThrow();
    expect(() =>
      createFileSpendGuard({ filePath: tmpFile(), budgetUsd: 1, pricing: {}, clock }),
    ).toThrow(/default/);
  });
});

describe('T-244: hourly spend and the lead budget DM claims', () => {
  const at = (iso: string) => testClock(iso);
  const guardOn = (filePath: string, iso: string, budgetUsd = 45) =>
    createFileSpendGuard({ filePath, budgetUsd, pricing: DEFAULT_MODEL_PRICING, clock: at(iso) });
  // $3 on sonnet: 1M input tokens
  const THREE = { inputTokens: 1_000_000, outputTokens: 0 };
  /** A standing claim for `level`; a damaged sidecar counts as claimed. */
  const claimed = (g: { alertClaims(): readonly number[] | 'unreadable' }, level: number) => {
    const c = g.alertClaims();
    return c === 'unreadable' || c.includes(level);
  };
  // $0.30 on sonnet: 100k input tokens
  const POINT3 = { inputTokens: 100_000, outputTokens: 0 };

  it('records each call in its UTC hour; a fresh file covers everything', () => {
    const file = tmpFile();
    guardOn(file, '2026-03-14T21:40:00+01:00').record('claude-sonnet-5-5', THREE);
    guardOn(file, '2026-03-14T21:55:00+01:00').record('claude-sonnet-5-5', THREE);
    const r = guardOn(file, '2026-03-14T22:05:00+01:00').record('claude-sonnet-5-5', THREE);
    expect(r.byHour).toEqual({
      '2026-03-14T20': { calls: 2, estimatedUsd: 6 },
      '2026-03-14T21': { calls: 1, estimatedUsd: 3 },
    });
    expect(r.hourlyFrom).toBeUndefined();
    expect(r.estimatedUsd).toBe(9);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(r);
  });

  it('a file from before T-244 keeps its total; the breakdown starts after its last write', () => {
    const file = tmpFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        calls: 5,
        inputTokens: 1,
        outputTokens: 1,
        estimatedUsd: 12.5,
        byModel: {},
        updatedAt: '2026-03-13T10:00:00.000Z',
      }),
    );
    const r = guardOn(file, '2026-03-14T21:40:00+01:00').record('claude-sonnet-5-5', THREE);
    expect(r.estimatedUsd).toBe(15.5);
    expect(r.hourlyFrom).toBe('2026-03-13T10:00:00.000Z');
    expect(r.byHour).toEqual({ '2026-03-14T20': { calls: 1, estimatedUsd: 3 } });
  });

  it('drops hours past the kept days and moves hourlyFrom past them', () => {
    const file = tmpFile();
    guardOn(file, '2026-01-01T10:30:00Z').record('claude-sonnet-5-5', THREE);
    const r = guardOn(file, '2026-03-14T20:40:00Z').record('claude-sonnet-5-5', THREE);
    expect(Object.keys(r.byHour ?? {})).toEqual(['2026-03-14T20']);
    expect(r.hourlyFrom).toBe('2026-01-01T11:00:00.000Z');
    expect(r.estimatedUsd).toBe(6);
  });

  it('a damaged breakdown never blocks live calls: the total is kept, the breakdown restarts uncovered', () => {
    const file = tmpFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        calls: 2,
        inputTokens: 1,
        outputTokens: 1,
        estimatedUsd: 4,
        byModel: {},
        updatedAt: '2026-03-14T19:00:00.000Z',
        byHour: { nonsense: { calls: 'x' } },
      }),
    );
    const g = guardOn(file, '2026-03-14T21:40:00+01:00');
    expect(g.canSpend()).toBe(true);
    expect(g.current().byHour).toEqual({});
    expect(g.current().hourlyFrom).toBe('2026-03-14T19:00:00.000Z');
    const r = g.record('claude-sonnet-5-5', THREE);
    expect(r.estimatedUsd).toBe(7);
    expect(r.byHour).toEqual({ '2026-03-14T20': { calls: 1, estimatedUsd: 3 } });
    // no usable last write: nothing covered until the next call, which starts at now
    writeFileSync(
      file,
      JSON.stringify({ ...r, updatedAt: 'garbage', byHour: [], hourlyFrom: undefined }),
    );
    expect(g.current().hourlyFrom).toBe('9999-12-31T23:59:59.999Z');
    const after = guardOn(file, '2026-03-14T22:10:00+01:00').record('claude-sonnet-5-5', THREE);
    expect(after.hourlyFrom).toBe('2026-03-14T21:10:00.000Z');
    expect(after.byHour).toEqual({ '2026-03-14T21': { calls: 1, estimatedUsd: 3 } });
    // the total itself stays fail-closed
    writeFileSync(file, JSON.stringify({ ...r, estimatedUsd: 'lots' }));
    expect(() => g.canSpend()).toThrow(/spend file/);
  });

  it('claimAlert: once per level and budget, kept in spend-alerts.json across guards (a restart, a second process)', () => {
    const file = tmpFile();
    const a = guardOn(file, '2026-03-14T21:40:00+01:00');
    a.record('claude-sonnet-5-5', THREE);
    expect(a.budgetUsd).toBe(45);
    expect(claimed(a, 80)).toBe(false);
    expect(a.claimAlert(80)).toBe(true);
    expect(claimed(a, 80)).toBe(true);
    expect(a.claimAlert(80)).toBe(false);
    const b = guardOn(file, '2026-03-14T22:40:00+01:00');
    expect(b.claimAlert(80)).toBe(false);
    expect(b.claimAlert(100)).toBe(true);
    // the claims live beside spend.json, never in it
    const r = b.record('claude-sonnet-5-5', THREE);
    expect(Object.keys(r)).not.toContain('alerts');
    expect(r.estimatedUsd).toBe(6);
    expect(readdirSync(dirname(file)).sort()).toEqual(['spend-alerts.json', 'spend.json']);
    const side = JSON.parse(readFileSync(join(dirname(file), 'spend-alerts.json'), 'utf8')) as {
      claims: { level: number; budgetUsd: number; totalUsd: number }[];
    };
    expect(side.claims.map((c) => [c.level, c.budgetUsd, c.totalUsd])).toEqual([
      [80, 45, 3],
      [100, 45, 3],
    ]);
    // a raised budget is a new period
    expect(guardOn(file, '2026-03-15T09:00:00+01:00', 200).claimAlert(80)).toBe(true);
    // a fresh directory starts over
    expect(guardOn(tmpFile(), '2026-03-15T09:00:00+01:00').claimAlert(80)).toBe(true);
  });

  it('an old (pre-T-244) writer rewriting spend.json never re-arms a claim', () => {
    const file = tmpFile();
    const g = guardOn(file, '2026-03-14T21:40:00+01:00');
    for (let i = 0; i < 12; i += 1) g.record('claude-sonnet-5-5', THREE); // $36: 80%
    expect(g.claimAlert(80)).toBe(true);
    // main-era code: its own shape, no byHour / hourlyFrom, total a little higher
    writeFileSync(
      file,
      JSON.stringify({
        calls: 13,
        inputTokens: 13_000_000,
        outputTokens: 0,
        estimatedUsd: 37,
        byModel: {},
        updatedAt: '2026-03-14T21:00:00.000Z',
      }),
    );
    const after = guardOn(file, '2026-03-14T22:00:00+01:00');
    expect(claimed(after, 80)).toBe(true);
    expect(after.claimAlert(80)).toBe(false);
  });

  it('a reset spend file (total below the claim) re-arms; a damaged claims file counts as claimed', () => {
    const file = tmpFile();
    const g = guardOn(file, '2026-03-14T21:40:00+01:00');
    for (let i = 0; i < 12; i += 1) g.record('claude-sonnet-5-5', THREE);
    expect(g.claimAlert(80)).toBe(true);
    writeFileSync(file, JSON.stringify({ ...g.current(), estimatedUsd: 1 }));
    expect(claimed(g, 80)).toBe(false);
    expect(g.claimAlert(80)).toBe(true);
    writeFileSync(join(dirname(file), 'spend-alerts.json'), '{oops');
    expect(claimed(g, 100)).toBe(true);
    expect(g.claimAlert(100)).toBe(false);
  });

  it('r3 #3: a spend file reset with the same budget re-arms before it reaches 80% again', () => {
    const file = tmpFile();
    const old = guardOn(file, '2026-03-14T21:40:00+01:00');
    for (let i = 0; i < 12; i += 1) old.record('claude-sonnet-5-5', THREE); // $36
    old.record('claude-sonnet-5-5', POINT3); // $36.30: the claim's total
    expect(old.claimAlert(80)).toBe(true);
    rmSync(file); // spend.json deleted; the sidecar stays
    const g = guardOn(file, '2026-03-15T09:00:00+01:00');
    for (let i = 0; i < 11; i += 1) g.record('claude-sonnet-5-5', THREE); // $33
    // a turn's check under 80% drops the old claim
    expect(g.alertClaims()).toEqual([]);
    g.record('claude-sonnet-5-5', THREE); // $36
    for (let i = 0; i < 2; i += 1) g.record('claude-sonnet-5-5', POINT3); // $36.60, above the old claim
    expect(g.current().estimatedUsd).toBeCloseTo(36.6, 6);
    expect(g.alertClaims()).toEqual([]);
    expect(g.claimAlert(80)).toBe(true);
  });

  it('r3 #2: record and canSpend never read the sidecar; a damaged one is left as it is', () => {
    const file = tmpFile();
    const g = guardOn(file, '2026-03-14T21:40:00+01:00');
    g.record('claude-sonnet-5-5', THREE);
    const side = join(dirname(file), 'spend-alerts.json');
    // a directory where the file should be: any read of it throws
    mkdirSync(side);
    expect(g.canSpend()).toBe(true);
    expect(g.record('claude-sonnet-5-5', THREE).estimatedUsd).toBe(6);
    expect(g.current().estimatedUsd).toBe(6);
    expect(g.alertClaims()).toBe('unreadable');
    expect(g.claimAlert(80)).toBe(false);
    rmSync(side, { recursive: true });
    writeFileSync(side, '{oops');
    expect(g.record('claude-sonnet-5-5', THREE).estimatedUsd).toBe(9);
    expect(readFileSync(side, 'utf8')).toBe('{oops');
  });
});
