/**
 * T-262: `TRAV_HOLIDAYS` on the server, the doctor's line, and the morning
 * holiday line on the real server loop (SQLite, the stored scheduler, the
 * mock relay). No network: nothing here builds a live fetch.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { resolveServerConfig } from './config.js';
import { runDoctor } from './doctor.js';
import {
  HOLIDAYS_ENV_INVALID,
  holidaysCheck,
  holidaysConfigFor,
  logHolidayEvent,
  parseHolidaysEnv,
  resolveHolidaysSource,
} from './holidays.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

describe('TRAV_HOLIDAYS', () => {
  it('unset or none: off on every line', () => {
    expect(resolveHolidaysSource({})).toEqual({ kind: 'none' });
    expect(resolveHolidaysSource({ TRAV_HOLIDAYS: ' NONE ' })).toEqual({ kind: 'none' });
    expect(holidaysConfigFor({ kind: 'none' })).toBeUndefined();
  });

  it('static: the built-in table, no fallback needed; live: Nager.Date with the table as fallback', () => {
    expect(resolveHolidaysSource({ TRAV_HOLIDAYS: 'static' })).toEqual({ kind: 'static' });
    const st = holidaysConfigFor({ kind: 'static' });
    expect(st?.adapter.info.provider).toBe('static-holidays');
    expect(st?.fallback).toBe(false);
    expect(resolveHolidaysSource({ TRAV_HOLIDAYS: 'live' })).toEqual({
      kind: 'live',
      baseUrl: 'https://nagerholidays.com/api/v4',
    });
    const lv = holidaysConfigFor({ kind: 'live', baseUrl: 'https://nagerholidays.com/api/v4' });
    expect(lv?.adapter.info.provider).toBe('nager-date');
    expect(lv?.fallback).toBe(true);
  });

  it('TRAV_HOLIDAYS_URL: https only; anything else refused at startup', () => {
    expect(
      resolveHolidaysSource({ TRAV_HOLIDAYS: 'live', TRAV_HOLIDAYS_URL: 'https://h.example/v4/' }),
    ).toEqual({ kind: 'live', baseUrl: 'https://h.example/v4' });
    for (const bad of ['http://h.example', 'https://u:p@h.example', 'https://h.example/?k=1'])
      expect(() =>
        resolveHolidaysSource({ TRAV_HOLIDAYS: 'live', TRAV_HOLIDAYS_URL: bad }),
      ).toThrow(/^TRAV_HOLIDAYS_URL must be a plain https URL$/u);
  });

  it('TRAV_OFFLINE=1 means no network call: live becomes static', () => {
    expect(resolveHolidaysSource({ TRAV_HOLIDAYS: 'live', TRAV_OFFLINE: '1' })).toEqual({
      kind: 'static',
    });
  });

  it('anything else is refused, naming the variable, never the value', () => {
    expect(parseHolidaysEnv(undefined)).toBeUndefined();
    expect(() => parseHolidaysEnv('on')).toThrow(HOLIDAYS_ENV_INVALID);
  });
});

describe('pnpm server:doctor', () => {
  it('the holidays line', async () => {
    expect(holidaysCheck({})).toMatchObject({ name: 'holidays', status: 'pass' });
    expect(holidaysCheck({ TRAV_HOLIDAYS: 'static' })).toMatchObject({
      status: 'pass',
      note: 'static (built-in fixed-date list: TC, PT, ES for 2026 and 2027; no network)',
    });
    const live = holidaysCheck({ TRAV_HOLIDAYS: 'live' });
    expect(live.status).toBe('warn');
    expect(live.note).toMatch(/unverified: run the curl command in docs\/QUESTIONS\.md first/u);
    expect(holidaysCheck({ TRAV_HOLIDAYS: 'live', TRAV_OFFLINE: '1' })).toMatchObject({
      status: 'warn',
      note: 'static in practice: TRAV_HOLIDAYS=live but TRAV_OFFLINE is set (the built-in list only)',
    });
    expect(holidaysCheck({ TRAV_HOLIDAYS: 'sometimes' })).toEqual({
      name: 'holidays',
      status: 'fail',
      note: HOLIDAYS_ENV_INVALID,
    });
    expect(
      holidaysCheck({ TRAV_HOLIDAYS: 'live', TRAV_HOLIDAYS_URL: 'http://x.example' }).status,
    ).toBe('fail');
    const dir = mkdtempSync(join(tmpdir(), 'trav-t262-doc-'));
    dirs.push(dir);
    const all = await runDoctor({
      env: { TRAV_OFFLINE: '1', TRAV_RELAY_PORT: '0', TRAV_HOLIDAYS: 'static' },
      repoRoot: dir,
      envFile: 'absent',
      nodeVersion: '25.9.0',
      fetch: () => Promise.reject(new Error('no network in tests')),
    });
    expect(all.filter((c) => c.name === 'holidays')).toEqual([
      {
        name: 'holidays',
        status: 'pass',
        note: 'static (built-in fixed-date list: TC, PT, ES for 2026 and 2027; no network)',
      },
    ]);
  });
});

// ---------- on the server loop ----------

const TCI: ProvisionedGroup = {
  groupId: 'grp_tci',
  name: 'Turks and Caicos',
  chatId: 'chat_tci',
  currency: 'USD',
  members: [
    {
      memberId: 'mem_dean',
      name: 'Dean',
      address: '+12135550121',
      birthDate: '1996-01-01',
      role: 'lead',
    },
    { memberId: 'mem_dad', name: 'Dad', address: '+12135550122', birthDate: '1964-05-05' },
  ],
  trip: {
    tripId: 'trip_tci',
    name: 'Turks and Caicos',
    city: 'Providenciales',
    countryCode: 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: '2026-12-24',
    endDate: '2026-12-30',
  },
};

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function boot(
  dir: string,
  clock: SimulatedClock,
  env: Readonly<Record<string, string>>,
  box: { mock?: MockRelay },
  logLines: string[],
): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(dir, '.trav', 'trav.sqlite'),
    },
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(dir, 'state'), TRAV_WEATHER: 'none', ...env },
    clock,
    ids: createDeterministicIdGenerator('h'),
    log: createLogger({ clock, write: (l) => logLines.push(l) }),
    mockRelay: (chats) => {
      box.mock ??= createMockRelay({
        vendor: 'photon',
        clock,
        chats,
        media: createMemoryMediaHost(),
      });
      return box.mock;
    },
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
    groups: [TCI],
  });
  servers.push(server);
  return server;
}

async function firstMorning(env: Readonly<Record<string, string>>) {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t262-'));
  dirs.push(dir);
  const clock = createSimulatedClock('2026-12-24T12:00:00+00:00');
  const box: { mock?: MockRelay } = {};
  const logLines: string[] = [];
  const s = boot(dir, clock, env, box, logLines);
  clock.set('2026-12-24T15:00:00+00:00'); // 10:00 in Providenciales
  await s.tick();
  await s.paced.tick();
  const mornings = (box.mock?.sends() ?? [])
    .filter((x) => x.chat.kind === 'group' && x.kind === 'message')
    .map((x) => x.text ?? '')
    .filter((t) => t.startsWith('morning, day'));
  return { server: s, mornings, logLines };
}

describe('the morning line on the server', () => {
  it('TRAV_HOLIDAYS=static: Christmas Eve morning carries the heads-up; /healthz says static', async () => {
    const on = await firstMorning({ TRAV_HOLIDAYS: 'static' });
    expect(on.mornings).toHaveLength(1);
    expect(on.mornings[0]!.split('\n').at(-1)).toBe(
      "heads up: tomorrow's Christmas Day, a public holiday here, so lots of places close. stock up or book today",
    );
    expect(on.server.health().holidays).toBe('static');
    expect(on.server.holidays).toBe('static');
    // ids and codes only in the log
    const fetched = on.logLines.filter((l) => l.includes('holidays.fetched'));
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toMatch(/"note":"TC 2026","count":3/u);
    expect(fetched[0]).not.toMatch(/droppedFields/u);
  });

  it('unset: the same morning, byte-identical to before, no holiday line', async () => {
    const off = await firstMorning({});
    const none = await firstMorning({ TRAV_HOLIDAYS: 'none' });
    expect(off.mornings).toHaveLength(1);
    expect(off.mornings[0]).not.toMatch(/holiday/u);
    expect(none.mornings).toEqual(off.mornings);
    expect(off.server.health().holidays).toBe('none');
  });
});

describe('T-289: the holiday log lines', () => {
  it('holidays.demoted keeps its reason code; failed is a warning; fetched has its count', () => {
    const lines: string[] = [];
    const log = createLogger({
      clock: createSimulatedClock('2026-12-20T12:00:00+00:00'),
      write: (l) => lines.push(l),
    });
    logHolidayEvent(log, {
      type: 'holidays.demoted',
      countryCode: 'ES',
      year: 2021,
      count: 1,
      reason: 'fixed_name_off_date',
    });
    logHolidayEvent(log, {
      type: 'holidays.failed',
      countryCode: 'TC',
      year: 2026,
      reason: 'empty',
    });
    logHolidayEvent(log, { type: 'holidays.fetched', countryCode: 'TC', year: 2026, count: 3 });
    const recs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(recs[0]).toMatchObject({
      level: 'info',
      event: 'holidays.demoted',
      note: 'ES 2021',
      count: 1,
      reason: 'fixed_name_off_date',
    });
    expect(recs[1]).toMatchObject({ level: 'warn', event: 'holidays.failed', reason: 'empty' });
    expect(recs[2]).toMatchObject({ level: 'info', event: 'holidays.fetched', count: 3 });
    expect(recs[2]).not.toHaveProperty('reason');
    for (const l of lines) expect(l).not.toMatch(/droppedFields/u);
  });
});
