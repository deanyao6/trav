/**
 * T-244 test helpers: a spend record with an hourly breakdown (Barcelona
 * time, sat 14 mar 2026) and a fake `SpendReader` that keeps its claims
 * (as the guard keeps them in `spend-alerts.json`).
 */
import type { SpendAlertLevel, SpendRecord } from '../model/client.js';
import type { SpendReader } from './index.js';

export const SPEND_NOW = '2026-03-14T21:40:00+01:00';

export function record(over: Partial<SpendRecord> = {}): SpendRecord {
  return {
    calls: 10,
    inputTokens: 1000,
    outputTokens: 100,
    estimatedUsd: 8.1,
    byModel: {},
    updatedAt: '2026-03-14T20:39:00.000Z',
    byHour: {
      '2026-03-01T10': { calls: 4, estimatedUsd: 5 },
      '2026-03-12T10': { calls: 3, estimatedUsd: 1.68 },
      // 23:xx Madrid on the 13th: this trip, not today
      '2026-03-13T22': { calls: 2, estimatedUsd: 1 },
      '2026-03-14T20': { calls: 1, estimatedUsd: 0.42 },
    },
    ...over,
  };
}

export interface FakeReader extends SpendReader {
  rec: SpendRecord;
  readonly claims: SpendAlertLevel[];
  fail: boolean;
  /** A damaged `spend-alerts.json`. */
  unreadable: boolean;
}

export function fakeReader(rec: SpendRecord = record(), budgetUsd = 45): FakeReader {
  const reader: FakeReader = {
    rec,
    claims: [],
    fail: false,
    unreadable: false,
    budgetUsd,
    current() {
      if (reader.fail) throw new Error('spend file locked');
      return reader.rec;
    },
    alertClaims() {
      if (reader.unreadable) return 'unreadable';
      return [...reader.claims];
    },
    claimAlert(level) {
      if (reader.unreadable || reader.claims.includes(level)) return false;
      reader.claims.push(level);
      return true;
    },
  };
  return reader;
}
