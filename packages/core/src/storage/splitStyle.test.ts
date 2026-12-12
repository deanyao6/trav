// T-226: the split style and trip budget live in the trip's JSON document, so
// a SQLite file written before T-226 opens unchanged and the setting survives
// a restart.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSimulatedClock } from '../clock.js';
import { createDeterministicIdGenerator } from '../ids.js';
import { money } from '../money.js';
import { isFamilyPot, splitStyleOf, withSplitStyle } from '../ledger/style.js';
import { createSqliteStores } from './sqlite/index.js';
import { makeGroup, makeTrip } from './repository.suite.js';

describe('T-226 split style in SQLite', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const path = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-style-'));
    dirs.push(dir);
    return join(dir, '.trav', 'test.sqlite');
  };
  const open = (p: string) =>
    createSqliteStores({
      clock: createSimulatedClock('2026-12-14T10:00:00Z'),
      ids: createDeterministicIdGenerator('s'),
      sqlitePath: p,
    });

  it('a pre-T-226 trip row (no splitStyle) reads as before; a chosen style and budget persist through a restart', () => {
    const p = path();
    const first = open(p);
    first.group.groups.create(makeGroup());
    // Written the way every trip was before T-226: no splitStyle field at all.
    first.group.trips.create(makeTrip('trip_old'));
    first.group.trips.create(makeTrip('trip_tab', { familyTab: true }));
    first.close();

    const second = open(p);
    const old = second.group.trips.get('trip_old')!;
    expect('splitStyle' in old).toBe(false);
    expect(splitStyleOf(old)).toBe('friends');
    expect(isFamilyPot(second.group.trips.get('trip_tab'))).toBe(true);
    second.group.trips.update({
      ...withSplitStyle(old, 'family'),
      budget: { total: money(150000, 'EUR') },
    });
    second.close();

    const third = open(p);
    try {
      const t = third.group.trips.get('trip_old')!;
      expect(t.splitStyle).toBe('family');
      expect(t.familyTab).toBe(true);
      expect(isFamilyPot(t)).toBe(true);
      expect(t.budget).toEqual({ total: money(150000, 'EUR') });
    } finally {
      third.close();
    }
  });
});
