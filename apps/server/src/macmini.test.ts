/**
 * T-228: Mac mini operations.
 *
 * - `.env` loading (`env.ts`): Node's `process.loadEnvFile`, never over a
 *   shell variable, never with `--demo`; tests use temp files only.
 * - `pnpm server:doctor` (`doctor.ts`): every check, against the fake
 *   BlueBubbles server (`createMockRelay`) through the real live-transport
 *   rules, with a fetch that never opens a socket. Nothing it prints holds a
 *   value from the env or the groups file.
 * - The deploy files: the Lisbon groups example, the LaunchAgent template, the
 *   start script, the gitignore rules.
 * - An exhausted live budget through the whole server: one honest line, then
 *   silence; the server stays up and the model transport is never called.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MockRelay, RelayEnv, RelayHttpResponse } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import type { LiveTransport } from '@trav/agent';
import {
  BARCELONA,
  BARCELONA_NOW,
  BUDGET_OUT_TEXT,
  MODEL_MISCONFIGURED_TEXT,
  createModelClient,
  readModelEnv,
} from '@trav/agent';
import { createDeterministicIdGenerator, createSimulatedClock, safety } from '@trav/core';
import { resolveServerBookings } from './bookings.js';
import { resolveServerConfig } from './config.js';
import type { DoctorCheck, FetchLike } from './doctor.js';
import {
  BLUEBUBBLES_GROUP_GUID,
  birthDatesCheck,
  chatsFailed,
  doctorFailed,
  formatChats,
  formatChecks,
  groupsCheck,
  listChats,
  maskHandle,
  runDoctor,
} from './doctor.js';
import {
  anchorConfigPaths,
  argvWantsDemo,
  fromRepoRoot,
  loadServerEnv,
  repoEnvPath,
} from './env.js';
import { createLogger } from './log.js';
import {
  addressesOf,
  barcelonaAddresses,
  parseGroupsFile,
  provisionGroups,
  readGroupsFile,
} from './provision.js';
import { createMemoryStores, createSqliteStores } from '@trav/core/storage';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'trav-t228-'));
  dirs.push(d);
  return d;
}

// ------------------------------------------------------------------ .env

describe('T-228: the server loads <repo>/.env itself', () => {
  const A = 'TRAV_T228_PROBE_SHELL';
  const B = 'TRAV_T228_PROBE_FILE';

  it('loads a file with process.loadEnvFile and never overrides a shell variable', () => {
    const dir = tempDir();
    const file = join(dir, '.env');
    writeFileSync(file, `${A}=from-file\n${B}=from-file\n`);
    process.env[A] = 'from-shell';
    delete process.env[B];
    try {
      expect(loadServerEnv({ path: file, argv: ['node', 'main.ts'] })).toBe('loaded');
      expect(process.env[A]).toBe('from-shell');
      expect(process.env[B]).toBe('from-file');
    } finally {
      delete process.env[A];
      delete process.env[B];
    }
  });

  it('an absent file is fine; --demo never reads one; an unreadable file names neither path nor value', () => {
    const dir = tempDir();
    let calls = 0;
    const load = (): void => {
      calls += 1;
    };
    expect(loadServerEnv({ path: join(dir, 'nope.env'), load })).toBe('absent');
    const file = join(dir, '.env');
    writeFileSync(file, 'X=1\n');
    expect(loadServerEnv({ path: file, argv: ['--demo=barcelona'], load })).toBe('skipped');
    expect(loadServerEnv({ path: file, argv: ['--demo'], load })).toBe('skipped');
    expect(calls).toBe(0);
    const broken = (): void => {
      throw new Error(`EACCES: permission denied, open '${file}'`);
    };
    expect(() => loadServerEnv({ path: file, load: broken })).toThrow(
      /^the \.env file could not be read$/,
    );
  });

  it('--demo detection agrees with resolveServerConfig', () => {
    for (const argv of [[], ['--demo'], ['--demo=barcelona'], ['x', '--demo=barcelona']]) {
      expect(argvWantsDemo(argv)).toBe(resolveServerConfig({}, argv).demo !== undefined);
    }
  });

  it('relative TRAV_SERVER_DB / TRAV_SERVER_GROUPS are read from the repo root, whatever the cwd', () => {
    expect(repoEnvPath('/r')).toBe(join('/r', '.env'));
    expect(fromRepoRoot('/r', 'deploy/groups.lisbon.json')).toBe('/r/deploy/groups.lisbon.json');
    expect(fromRepoRoot('/r', '/abs/g.json')).toBe('/abs/g.json');
    const c = anchorConfigPaths(
      resolveServerConfig({
        TRAV_SERVER_DB: '.trav/trav.sqlite',
        TRAV_SERVER_GROUPS: 'deploy/groups.lisbon.json',
      }),
      '/r',
    );
    expect(c.sqlitePath).toBe('/r/.trav/trav.sqlite');
    expect(c.groupsFile).toBe('/r/deploy/groups.lisbon.json');
    expect(anchorConfigPaths(resolveServerConfig({}), '/r').sqlitePath).toBeUndefined();
  });
});

// ------------------------------------------------------------------ doctor

const BB_URL = 'http://127.0.0.1:1234';
const BB_PASSWORD = 'bb-test-password-9f2c';
const WEBHOOK_SECRET = 'c0ffee'.repeat(11);
const LINE = 'trav.line.t228@example.com';
const MODEL_KEY = 'sk-test-not-a-real-key-7d1e';
const CHAT = 'iMessage;+;chat800100200300';
const DEAN = '+15555550142';
const DAD = 'dad.t228@example.com';

function groupsJson(over: Record<string, unknown> = {}, member0: Record<string, unknown> = {}) {
  return {
    groups: [
      {
        groupId: 'grp_lisbon',
        name: 'lisbon',
        chatId: CHAT,
        currency: 'EUR',
        members: [
          {
            memberId: 'mem_dean',
            name: 'Dean',
            address: DEAN,
            role: 'lead',
            birthDate: '1990-04-02',
            ...member0,
          },
          { memberId: 'mem_dad', name: 'Dad', address: DAD, birthDate: '1960-08-09' },
        ],
        trip: {
          tripId: 'trip_lisbon',
          name: 'lisbon',
          city: 'Lisbon',
          countryCode: 'PT',
          timeZone: 'Europe/Lisbon',
          startDate: '2026-12-13',
          endDate: '2026-12-20',
        },
        ...over,
      },
    ],
  };
}

interface Mini {
  readonly dir: string;
  readonly env: Record<string, string | undefined>;
  readonly mock: MockRelay;
  readonly paths: string[];
  fetch: FetchLike;
}

/** A fetch that serializes like the network and lands on the fake BlueBubbles server. No socket. */
function fetchVia(mock: MockRelay, paths: string[]): FetchLike {
  return async (url, init) => {
    paths.push(new URL(url).pathname);
    const res: RelayHttpResponse = await mock.transport({
      method: init.method as 'GET' | 'POST',
      url,
      headers: init.headers,
      ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
    });
    const text = res.body === undefined ? '' : JSON.stringify(res.body);
    return {
      status: res.status,
      headers: {
        forEach: (cb: (value: string, key: string) => void) => {
          for (const [k, v] of Object.entries(res.headers ?? {})) cb(v, k);
        },
      },
      text: () => Promise.resolve(text),
    };
  };
}

function mini(): Mini {
  const dir = tempDir();
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const groups = join(dir, 'groups.lisbon.json');
  writeFileSync(groups, JSON.stringify(groupsJson()));
  // The doctor reads the raw file for values cut at a `#` (r2 #3); values are in the env below.
  writeFileSync(join(dir, '.env'), '# Trav\nTRAV_RELAY_API_KEY="see env"\nTRAV_OFFLINE=\n');
  const mock = createMockRelay({
    vendor: 'bluebubbles',
    clock: createSimulatedClock(BARCELONA_NOW),
    serverUrl: BB_URL,
    privateApi: false,
    apiKey: BB_PASSWORD,
    line: LINE,
    chats: [{ chatId: CHAT, participants: [DEAN, DAD] }],
  });
  const paths: string[] = [];
  return {
    dir,
    mock,
    paths,
    fetch: fetchVia(mock, paths),
    env: {
      TRAV_RELAY_VENDOR: 'bluebubbles',
      TRAV_RELAY_LIVE: '1',
      TRAV_RELAY_API_KEY: BB_PASSWORD,
      TRAV_RELAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
      TRAV_RELAY_LINE: LINE,
      TRAV_BLUEBUBBLES_URL: BB_URL,
      TRAV_SERVER_GROUPS: groups,
      TRAV_SERVER_DB: join(dir, '.trav', 'trav.sqlite'),
      TRAV_RELAY_PORT: '0',
      TRAV_ANTHROPIC_API_KEY: MODEL_KEY,
      TRAV_STATE_DIR: stateDir,
      TRAV_LIVE_BUDGET_USD: '100',
      TRAV_BOOKINGS: 'off',
    },
  };
}

async function doctor(m: Mini, env: RelayEnv = m.env): Promise<readonly DoctorCheck[]> {
  return runDoctor({
    env,
    repoRoot: m.dir,
    envFile: 'loaded',
    nodeVersion: '25.9.0',
    fetch: m.fetch,
  });
}

const byName = (checks: readonly DoctorCheck[], name: string): DoctorCheck => {
  const c = checks.find((x) => x.name === name);
  if (c === undefined) throw new Error(`no check named ${name}`);
  return c;
};

/** Every value in the env and the groups file that must never be printed. */
const SECRETS = [BB_PASSWORD, WEBHOOK_SECRET, LINE, MODEL_KEY, DEAN, DAD, '1990-04-02', '5555'];

function expectNoValues(text: string, extra: readonly string[] = []): void {
  for (const v of [...SECRETS, ...extra]) expect(text, v).not.toContain(v);
}

describe('T-228: pnpm server:doctor', () => {
  it('a ready mini: every check passes, BlueBubbles answers the ping, nothing is sent, no value is printed', async () => {
    const m = mini();
    const checks = await doctor(m);
    const failed = checks.filter((c) => c.status === 'fail');
    expect(failed).toEqual([]);
    expect(doctorFailed(checks)).toBe(false);
    for (const name of [
      'node',
      '.env',
      'server config',
      'TRAV_RELAY_LIVE',
      'TRAV_RELAY_API_KEY',
      'TRAV_RELAY_LINE',
      'TRAV_RELAY_WEBHOOK_SECRET',
      'TRAV_BLUEBUBBLES_URL',
      'TRAV_BLUEBUBBLES_PRIVATE_API',
      '.env values',
      'bookings',
      'relay mode',
      'database',
      'groups file',
      'birth dates',
      'bluebubbles',
      'TRAV_ANTHROPIC_API_KEY',
      'TRAV_OFFLINE',
      'spend',
      'port',
    ]) {
      expect(byName(checks, name).status, name).toBe('pass');
    }
    expect(byName(checks, 'relay mode').note).toMatch(/^live bluebubbles/);
    expect(byName(checks, 'groups file').note).toBe(
      '1 group(s), 2 member(s): grp_lisbon 2 member(s), EUR, Europe/Lisbon',
    );
    expect(byName(checks, 'spend').note).toBe(
      '$0.00 of $100.00 TRAV_LIVE_BUDGET_USD used on this machine (no spend file yet); keep the budget at or below what the Console limit has left',
    );
    // One read-only ping, through the live transport, and no send of any kind.
    expect(m.paths).toEqual(['/api/v1/ping']);
    expect(m.mock.sends()).toEqual([]);
    const out = formatChecks(checks);
    expect(out).toMatch(/all required checks passed/);
    expectNoValues(out, [CHAT, BB_URL, m.dir]);
  });

  it('names what is missing on a fresh clone and fails', async () => {
    const m = mini();
    const checks = await runDoctor({
      env: { TRAV_OFFLINE: '1', TRAV_RELAY_PORT: '0', TRAV_STATE_DIR: join(m.dir, 'state') },
      repoRoot: m.dir,
      envFile: 'absent',
      nodeVersion: '20.11.1',
      fetch: m.fetch,
    });
    expect(doctorFailed(checks)).toBe(true);
    for (const name of [
      'node',
      '.env',
      'TRAV_RELAY_LIVE',
      'TRAV_RELAY_API_KEY',
      'TRAV_RELAY_LINE',
      'TRAV_RELAY_WEBHOOK_SECRET',
      'relay mode',
      'groups file',
      'TRAV_ANTHROPIC_API_KEY',
      'TRAV_OFFLINE',
    ]) {
      expect(byName(checks, name).status, name).toBe('fail');
    }
    expect(byName(checks, 'bluebubbles').status).toBe('skip');
    // Unset TRAV_BOOKINGS: the server's own reader says off for a live line.
    expect(byName(checks, 'bookings').status).toBe('pass');
    expect(m.paths).toEqual([]);
    expect(formatChecks(checks)).toMatch(/fix the FAIL lines/);
  });

  it('bookings: asks the server reader (resolveServerBookings) for a live line; on or junk is a FAIL', async () => {
    const m = mini();
    for (const [raw, status] of [
      [undefined, 'pass'],
      ['', 'pass'],
      ['off', 'pass'],
      ['OFF', 'pass'],
      ['on', 'fail'],
      ['maybe', 'fail'],
    ] as const) {
      const c = byName(await doctor(m, { ...m.env, TRAV_BOOKINGS: raw }), 'bookings');
      expect(c.status, String(raw)).toBe(status);
      if (raw === 'on') expect(c.note).toMatch(/refused on a live relay line/);
      if (raw === 'maybe') expect(c.note).toBe('TRAV_BOOKINGS must be on or off');
    }
    // The doctor's verdict is the server's: whatever the doctor passes, the server boots with off.
    expect(resolveServerBookings('off', { live: true })).toBe('off');
    expect(() => resolveServerBookings('on', { live: true })).toThrow();
  });

  it('web search (T-233): off by default, on with its caps, a bad setting is a FAIL', async () => {
    const m = mini();
    const off = byName(await doctor(m), 'web search');
    expect(off.status).toBe('pass');
    expect(off.note).toMatch(/^off/);
    const on = byName(
      await doctor(m, { ...m.env, TRAV_WEB_SEARCH: 'on', TRAV_WEB_SEARCH_MAX_PER_DAY: '25' }),
      'web search',
    );
    expect(on).toMatchObject({
      status: 'pass',
      note: 'on: up to 3 searches a turn, 25 per group per day',
    });
    const offline = byName(
      await doctor(m, { ...m.env, TRAV_WEB_SEARCH: 'on', TRAV_OFFLINE: '1' }),
      'web search',
    );
    expect(offline.status).toBe('warn');
    for (const [key, value] of [
      ['TRAV_WEB_SEARCH', 'maybe'],
      ['TRAV_WEB_SEARCH_MAX_PER_DAY', '-77'],
      ['TRAV_WEB_SEARCH_USD_PER_SEARCH', 'free'],
    ] as const) {
      const checks = await doctor(m, { ...m.env, [key]: value });
      const c = byName(checks, 'web search');
      expect(c.status, key).toBe('fail');
      expect(c.note, key).toMatch(new RegExp(`^${key}`));
      expect(c.note).not.toContain(value);
    }
    // a bad price never throws out of the doctor; spend names it too
    const bad = await doctor(m, { ...m.env, TRAV_WEB_SEARCH_USD_PER_SEARCH: 'free' });
    expect(byName(bad, 'spend').status).toBe('fail');
  });

  it('.env values: an unquoted # cuts a value; named, never printed; a key is a FAIL', async () => {
    const m = mini();
    writeFileSync(
      join(m.dir, '.env'),
      [
        '# a comment line is fine',
        'TRAV_RELAY_API_KEY=abc#def123',
        'TRAV_RELAY_WEBHOOK_SECRET="quoted#is-fine"',
        "TRAV_RELAY_LINE='single#quoted'",
        // r3 #9: a comment after whitespace is meant; a # glued to the value is not.
        'TRAV_SERVER_GROUPS=deploy/groups.lisbon.json # a trailing comment',
        'TRAV_SERVER_DB=.trav/trav#2.sqlite',
        'TRAV_RELAY_VENDOR=#bluebubbles',
        'export TRAV_ANTHROPIC_API_KEY=sk#zz',
        '',
      ].join('\n'),
    );
    const checks = await doctor(m);
    expect(byName(checks, 'TRAV_RELAY_API_KEY').status).toBe('fail');
    expect(byName(checks, 'TRAV_RELAY_API_KEY').note).toMatch(/double quotes/);
    expect(
      checks.filter((c) => c.name === 'TRAV_ANTHROPIC_API_KEY').map((c) => c.status),
    ).toContain('fail');
    expect(checks.some((c) => c.name === 'TRAV_SERVER_GROUPS' && c.status !== 'pass')).toBe(false);
    expect(byName(checks, 'TRAV_SERVER_DB').status).toBe('warn');
    expect(byName(checks, 'TRAV_RELAY_VENDOR').status).toBe('warn');
    expect(checks.some((c) => c.name === 'TRAV_RELAY_LINE' && c.status !== 'pass')).toBe(false);
    expect(checks.some((c) => c.name === '.env values')).toBe(false);
    const out = formatChecks(checks);
    for (const v of ['abc', 'def123', 'quoted#is-fine', 'sk#zz', 'deploy/groups']) {
      expect(out).not.toContain(v);
    }
    // What Node really does with such a line (the reason for the check).
    const probe = join(m.dir, 'probe.env');
    writeFileSync(
      probe,
      'TRAV_T228_HASH_PROBE=abc#def\nTRAV_T228_HASH_PROBE_Q="abc#def"\nTRAV_T228_HASH_PROBE_C=abc # note\n',
    );
    try {
      process.loadEnvFile(probe);
      expect(process.env['TRAV_T228_HASH_PROBE']).toBe('abc');
      expect(process.env['TRAV_T228_HASH_PROBE_Q']).toBe('abc#def');
      // r3 #9: a spaced comment loads the value as written before it.
      expect(process.env['TRAV_T228_HASH_PROBE_C']).toBe('abc');
    } finally {
      delete process.env['TRAV_T228_HASH_PROBE'];
      delete process.env['TRAV_T228_HASH_PROBE_Q'];
      delete process.env['TRAV_T228_HASH_PROBE_C'];
    }
  });

  it('T-231 r3 #5: a member stored under a handle the file no longer lists is a WARN (ids only)', async () => {
    const m = mini();
    // No database yet: no line at all.
    expect((await doctor(m)).some((c) => c.name === 'stored handles')).toBe(false);
    const clock = createSimulatedClock(BARCELONA_NOW);
    const ids = createDeterministicIdGenerator('d');
    mkdirSync(join(m.dir, '.trav'), { recursive: true });
    const stores = createSqliteStores({
      clock,
      ids,
      sqlitePath: join(m.dir, '.trav', 'trav.sqlite'),
    });
    provisionGroups(stores, parseGroupsFile(groupsJson()), clock.now());
    stores.close();
    expect(byName(await doctor(m), 'stored handles').status).toBe('pass');
    // Dean's first handle is replaced in the file by another one.
    writeFileSync(
      m.env['TRAV_SERVER_GROUPS']!,
      JSON.stringify(groupsJson({}, { address: 'dean.ipad@example.com' })),
    );
    const out = byName(await doctor(m), 'stored handles');
    expect(out.status).toBe('warn');
    expect(out.note).toMatch(/^mem_dean: stored under a handle the groups file no longer lists/);
    expect(out.note).toContain('add it back to their "addresses"');
    expect(formatChecks(await doctor(m))).not.toContain(DEAN);
  });

  it('the database check creates no directory', async () => {
    const m = mini();
    const db = join(m.dir, 'fresh', '.trav', 'trav.sqlite');
    const c = byName(await doctor(m, { ...m.env, TRAV_SERVER_DB: db }), 'database');
    expect(c.status).toBe('pass');
    expect(c.note).toMatch(/created on first start/);
    expect(existsSync(join(m.dir, 'fresh'))).toBe(false);
  });

  it('the BlueBubbles ping: a wrong password, a server that is down, a non-loopback http URL', async () => {
    const m = mini();
    const wrong = await doctor(m, { ...m.env, TRAV_RELAY_API_KEY: 'not-the-password' });
    expect(byName(wrong, 'bluebubbles')).toMatchObject({ status: 'fail' });
    expect(byName(wrong, 'bluebubbles').note).toMatch(/refused TRAV_RELAY_API_KEY/);

    m.fetch = () => Promise.reject(new Error(`connect ECONNREFUSED ${BB_URL}`));
    const down = await doctor(m);
    expect(byName(down, 'bluebubbles').note).toMatch(/not reachable at TRAV_BLUEBUBBLES_URL/);
    expectNoValues(formatChecks(down), [BB_URL]);

    // Plain http off loopback never leaves the process (the transport rules refuse it).
    let called = 0;
    m.fetch = () => {
      called += 1;
      return Promise.reject(new Error('must not be called'));
    };
    const remote = await doctor(m, { ...m.env, TRAV_BLUEBUBBLES_URL: 'http://10.0.0.5:1234' });
    expect(byName(remote, 'TRAV_BLUEBUBBLES_URL').status).toBe('fail');
    expect(byName(remote, 'relay mode').status).toBe('fail');
    expect(byName(remote, 'bluebubbles').status).toBe('fail');
    expect(called).toBe(0);
    expect(formatChecks(remote)).not.toContain('10.0.0.5');
  });

  it('the webhook secret must be URL-safe (and a short one is a warning)', async () => {
    const m = mini();
    const plus = await doctor(m, { ...m.env, TRAV_RELAY_WEBHOOK_SECRET: 'abc+def/ghi=' });
    expect(byName(plus, 'TRAV_RELAY_WEBHOOK_SECRET').status).toBe('fail');
    expect(byName(plus, 'relay mode').status).toBe('fail');
    expect(byName(plus, 'relay mode').note).toMatch(/URL-safe/);
    expect(formatChecks(plus)).not.toContain('abc+def');
    const short = await doctor(m, { ...m.env, TRAV_RELAY_WEBHOOK_SECRET: 'shortsecret' });
    expect(byName(short, 'TRAV_RELAY_WEBHOOK_SECRET').status).toBe('warn');
    expect(doctorFailed(short)).toBe(false);
  });

  it('T-232: birth dates: pass when every member has one, WARN naming the member path when not (T-277 r2: the family-mode line fails on a live line)', async () => {
    const m = mini();
    expect(byName(await doctor(m), 'birth dates')).toEqual({
      name: 'birth dates',
      status: 'pass',
      note: 'every member has a birthDate',
    });
    const json = groupsJson() as { groups: { members: Record<string, unknown>[] }[] };
    delete json.groups[0]!.members[1]!['birthDate'];
    const p = join(m.dir, 'g-nobirth.json');
    writeFileSync(p, JSON.stringify(json));
    const checks = await doctor(m, { ...m.env, TRAV_SERVER_GROUPS: p });
    const c = byName(checks, 'birth dates');
    expect(c.status).toBe('warn');
    expect(c.note).toMatch(
      /^groups\[0\]\.members\[1\] has no birthDate: age unknown, so ideas stay family-safe/u,
    );
    expect(byName(checks, 'groups file').status).toBe('pass');
    // T-277 r2 (review flaw 1): the birth-dates line stays a WARN, but on a
    // live line the family-mode line FAILS: an under-18 member without a
    // birth date would get no all-ages screen. `allAdults: true` clears it.
    expect(byName(checks, 'family mode').status).toBe('fail');
    expect(byName(checks, 'family mode').note).toMatch(/NOT protected/u);
    expect(doctorFailed(checks)).toBe(true);
    expectNoValues(formatChecks(checks));
    const stated = groupsJson() as { groups: Record<string, unknown>[] };
    delete (stated.groups[0]!['members'] as Record<string, unknown>[])[1]!['birthDate'];
    stated.groups[0]!['allAdults'] = true;
    const ps = join(m.dir, 'g-adults.json');
    writeFileSync(ps, JSON.stringify(stated));
    const ok = await doctor(m, { ...m.env, TRAV_SERVER_GROUPS: ps });
    expect(byName(ok, 'family mode').status).toBe('pass');
    expect(doctorFailed(ok)).toBe(false);
    // An unreadable file: the groups check fails, no birth-dates line
    const none = await doctor(m, { ...m.env, TRAV_SERVER_GROUPS: join(m.dir, 'nope.json') });
    expect(none.some((x) => x.name === 'birth dates')).toBe(false);
  });

  it('the groups file: the field name on error, never its value; a chat id that is no BlueBubbles group; Trav as a member', async () => {
    const m = mini();
    const write = (json: unknown): string => {
      const p = join(m.dir, `g-${String(Math.random()).slice(2)}.json`);
      writeFileSync(p, JSON.stringify(json));
      return p;
    };
    const badAddress = await doctor(m, {
      ...m.env,
      TRAV_SERVER_GROUPS: write(groupsJson({}, { address: 'dean at home 5551234' })),
    });
    expect(byName(badAddress, 'groups file')).toEqual({
      name: 'groups file',
      status: 'fail',
      note: 'groups[0].members[0].address must be a +international number (+ and the country code), an email, or a number exactly as pnpm server:doctor --chats reports it',
    });
    expect(formatChecks(badAddress)).not.toContain('5551234');

    const notGuid = await doctor(m, {
      ...m.env,
      TRAV_SERVER_GROUPS: write(groupsJson({ chatId: 'lisbon with dad' })),
    });
    expect(byName(notGuid, 'groups file').note).toMatch(
      /^groups\[0\]\.chatId is not a BlueBubbles group GUID/,
    );
    expect(formatChecks(notGuid)).not.toContain('lisbon with dad');

    const self = await doctor(m, {
      ...m.env,
      TRAV_SERVER_GROUPS: write(groupsJson({}, { address: LINE })),
    });
    expect(byName(self, 'groups file').note).toBe(
      "groups[0].members[0].address is Trav's own line",
    );
    // r3 #10: the field that holds it, when it is one of several handles.
    const selfAlias = await doctor(m, {
      ...m.env,
      TRAV_SERVER_GROUPS: write(groupsJson({}, { addresses: ['+15555550101', LINE] })),
    });
    expect(byName(selfAlias, 'groups file').note).toBe(
      "groups[0].members[0].addresses[1] is Trav's own line",
    );

    const missing = await doctor(m, {
      ...m.env,
      TRAV_SERVER_GROUPS: join(m.dir, 'nope.json'),
    });
    expect(byName(missing, 'groups file').note).toBe('the groups file is missing or not JSON');

    const relative = await doctor(m, { ...m.env, TRAV_SERVER_GROUPS: 'groups.lisbon.json' });
    expect(byName(relative, 'groups file').status).toBe('pass');
  });

  it('the database path must sit under .trav/ and be writable', async () => {
    const m = mini();
    const outside = await doctor(m, { ...m.env, TRAV_SERVER_DB: join(m.dir, 'trav.sqlite') });
    expect(byName(outside, 'database').note).toBe(
      'TRAV_SERVER_DB must sit under a .trav/ directory',
    );
    const def = await doctor(m, { ...m.env, TRAV_SERVER_DB: undefined });
    expect(byName(def, 'database').note).toMatch(/^TRAV_SERVER_DB \(default\)/);
  });

  it('the model: key present, offline flag off; spend against the budget', async () => {
    const m = mini();
    const offline = await doctor(m, { ...m.env, TRAV_OFFLINE: '1' });
    expect(byName(offline, 'TRAV_OFFLINE').status).toBe('fail');
    const spend = (estimatedUsd: unknown): void => {
      writeFileSync(
        join(m.dir, 'state', 'spend.json'),
        JSON.stringify({ calls: 1, inputTokens: 1, outputTokens: 1, estimatedUsd, byModel: {} }),
      );
    };
    spend(17.25);
    const some = await doctor(m, { ...m.env, TRAV_LIVE_BUDGET_USD: '45' });
    expect(byName(some, 'spend')).toEqual({
      name: 'spend',
      status: 'pass',
      note: '$17.25 of $45.00 TRAV_LIVE_BUDGET_USD used on this machine; keep the budget at or below what the Console limit has left',
    });
    spend(40);
    expect(byName(await doctor(m, { ...m.env, TRAV_LIVE_BUDGET_USD: '45' }), 'spend').status).toBe(
      'warn',
    );
    spend(45);
    const out = byName(await doctor(m, { ...m.env, TRAV_LIVE_BUDGET_USD: '45' }), 'spend');
    expect(out.status).toBe('fail');
    expect(out.note).toMatch(/raise TRAV_LIVE_BUDGET_USD/);
    writeFileSync(join(m.dir, 'state', 'spend.json'), '{not json');
    expect(byName(await doctor(m), 'spend').note).toMatch(/malformed/);
  });

  it('T-228 r3: each model variable against the known ids; an unknown id is a WARN, unset is the default', async () => {
    const m = mini();
    const base = await doctor(m);
    for (const name of ['TRAV_MODEL', 'TRAV_FAST_MODEL', 'TRAV_GRADER_MODEL']) {
      expect(byName(base, name).status, name).toBe('pass');
    }
    expect(byName(base, 'TRAV_MODEL').note).toBe('unset, so claude-sonnet-5-5');
    const set = await doctor(m, {
      ...m.env,
      TRAV_MODEL: 'claude-fable-5-2',
      TRAV_FAST_MODEL: 'claude-haiku-5-4',
      TRAV_GRADER_MODEL: 'not a model; rm -rf',
    });
    expect(byName(set, 'TRAV_MODEL')).toEqual({
      name: 'TRAV_MODEL',
      status: 'pass',
      note: 'claude-fable-5-2',
    });
    expect(byName(set, 'TRAV_FAST_MODEL').status).toBe('warn');
    expect(byName(set, 'TRAV_FAST_MODEL').note).toMatch(
      /^"claude-haiku-5-4" is not a known model id \(claude-sonnet-5-5, claude-haiku-5-5, claude-opus-5-5, claude-fable-5-2\)\. A wrong id fails every live call with a 404$/,
    );
    // An odd value is not echoed.
    expect(byName(set, 'TRAV_GRADER_MODEL').note).toMatch(/^the value is not a known model id/);
    expect(doctorFailed(set)).toBe(doctorFailed(base));
  });

  it('the port: free passes, another program fails, a running Trav is a warning', async () => {
    const m = mini();
    const sockets = new Set<Socket>();
    const other: Server = createNetServer((s) => {
      sockets.add(s);
    });
    const otherPort = await new Promise<number>((resolve) =>
      other.listen(0, '127.0.0.1', () => {
        const a = other.address();
        resolve(typeof a === 'object' && a !== null ? a.port : 0);
      }),
    );
    closers.push(
      () =>
        new Promise((r) => {
          other.close(() => r());
          for (const s of sockets) s.destroy();
        }),
    );
    const busy = await doctor(m, { ...m.env, TRAV_RELAY_PORT: String(otherPort) });
    expect(byName(busy, 'port').status).toBe('fail');

    const trav = createHttpServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, mode: 'live', uptimeS: 5 }));
    });
    const travPort = await new Promise<number>((resolve) =>
      trav.listen(0, '127.0.0.1', () => {
        const a = trav.address();
        resolve(typeof a === 'object' && a !== null ? a.port : 0);
      }),
    );
    closers.push(
      () =>
        new Promise((r) => {
          trav.close(() => r());
          trav.closeAllConnections();
        }),
    );
    const running = await doctor(m, { ...m.env, TRAV_RELAY_PORT: String(travPort) });
    expect(byName(running, 'port').status).toBe('warn');
    expect(byName(running, 'port').note).toMatch(/running Trav/);
  });

  it('--chats: group GUIDs with participant counts, masked handles, DMs hidden, checked against the groups file', async () => {
    const m = mini();
    const list = await listChats({
      env: m.env,
      repoRoot: m.dir,
      envFile: 'loaded',
      fetch: m.fetch,
    });
    expect(list).toEqual({
      ok: true,
      chats: [{ kind: 'group', guid: CHAT, participants: 2, handles: ['***0142', 'da***28@…'] }],
      issues: [],
    });
    expect(chatsFailed(list)).toBe(false);
    expect(formatChats(list)).toContain('every provisioned chat matches');
    expect(m.paths).toEqual(['/api/v1/chat/query']);
    expect(m.mock.sends()).toEqual([]);
    const out = formatChats(list);
    expect(out).toContain(CHAT);
    expect(out).toContain('2 participant(s)');
    expectNoValues(out);

    // A DM row's GUID carries the address: never printed.
    const dm: FetchLike = () =>
      Promise.resolve({
        status: 200,
        headers: { forEach: () => undefined },
        text: () =>
          Promise.resolve(
            JSON.stringify({
              status: 200,
              data: [
                { guid: `iMessage;-;${DEAN}`, participants: [{ address: DEAN }] },
                { guid: CHAT, participants: [{ address: DEAN }, { address: DAD }] },
              ],
            }),
          ),
      });
    const both = await listChats({ env: m.env, repoRoot: m.dir, envFile: 'loaded', fetch: dm });
    const shown = formatChats(both);
    expect(shown).toContain('1 one-to-one chat(s) not shown');
    expectNoValues(shown);

    const wrong = await listChats({
      env: { ...m.env, TRAV_RELAY_API_KEY: 'nope' },
      repoRoot: m.dir,
      envFile: 'loaded',
      fetch: m.fetch,
    });
    expect(wrong).toMatchObject({ ok: false });
    const notBb = await listChats({
      env: { ...m.env, TRAV_RELAY_VENDOR: 'photon' },
      repoRoot: m.dir,
      envFile: 'loaded',
      fetch: m.fetch,
    });
    expect(notBb).toEqual({ ok: false, note: 'TRAV_RELAY_VENDOR is not bluebubbles' });
  });

  it('maskHandle: two members are told apart, never read off', () => {
    expect(maskHandle('+15555550142')).toBe('***0142');
    expect(maskHandle('+1 (555) 555-0199')).toBe('***0199');
    expect(maskHandle('dad.lisbon@example.com')).toBe('da***on@…');
    expect(maskHandle('dean.yao@example.com')).toBe('de***ao@…');
    // A short local part is never shown whole.
    expect(maskHandle('dad@example.com')).toBe('d***@…');
    expect(maskHandle('ab')).toBe('***');
    // Two family members with the same domain and number prefix still differ.
    expect(maskHandle('+15555550142')).not.toBe(maskHandle('+15555550199'));
    expect(BLUEBUBBLES_GROUP_GUID.test('iMessage;+;chat1')).toBe(true);
    expect(BLUEBUBBLES_GROUP_GUID.test('iMessage;-;+15555550142')).toBe(false);
  });
});

// ------------------------------------------------------------------ deploy files

describe('T-228 r2: scripts/trav-start.sh really starts and stops', () => {
  it('under env -i (launchd has no shell env): --demo on port 0 starts, answers /healthz, exits 0 on SIGTERM', async (ctx) => {
    const script = join(REPO, 'scripts', 'trav-start.sh');
    let child: ChildProcess;
    try {
      child = spawn(
        '/usr/bin/env',
        [
          '-i',
          `TMPDIR=${tmpdir()}`,
          'TRAV_RELAY_PORT=0',
          'TRAV_SERVER_TICK_MS=60000',
          '/bin/bash',
          script,
          '--demo=barcelona',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch {
      ctx.skip();
      return;
    }
    let out = '';
    let err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    const exited = new Promise<{ code: number | null; signal: string | null; spawnError?: string }>(
      (resolve) => {
        child.once('error', (e: NodeJS.ErrnoException) =>
          resolve({ code: null, signal: null, spawnError: e.code ?? 'error' }),
        );
        child.once('exit', (code, signal) => resolve({ code, signal }));
      },
    );
    closers.push(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    });
    const started = await Promise.race([
      new Promise<Record<string, unknown> | undefined>((resolve) => {
        const look = (): void => {
          for (const l of out.split('\n')) {
            if (!l.includes('"server.started"')) continue;
            child.stdout!.off('data', look);
            resolve(JSON.parse(l) as Record<string, unknown>);
            return;
          }
        };
        child.stdout!.on('data', look);
      }),
      exited.then(() => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 25_000)),
    ]);
    const early = await Promise.race([exited, Promise.resolve(undefined)]);
    if (started === undefined && early?.spawnError !== undefined) {
      // Spawning is not permitted here (a locked-down sandbox): nothing to test.
      ctx.skip();
      return;
    }
    expect(started, `stdout: ${out}\nstderr: ${err}`).toBeDefined();
    expect(started).toMatchObject({ event: 'server.started', mode: 'mock', env: 'demo' });
    expect(started!['host']).toBe('127.0.0.1');
    const port = Number(started!['port']);
    expect(port).toBeGreaterThan(0);
    const health = (await (await fetch(`http://127.0.0.1:${String(port)}/healthz`)).json()) as {
      mode?: string;
      bookings?: string;
    };
    expect(health).toMatchObject({ mode: 'mock' });
    child.kill('SIGTERM');
    const done = await exited;
    expect(done, `stderr: ${err}`).toEqual({ code: 0, signal: null });
    expect(out).toContain('"server.stopping"');
    expect(out).toContain('"server.closed"');
  }, 40_000);
});

describe('T-228: deploy files', () => {
  it('the Lisbon groups example: Dean (lead) and Dad, Lisbon PT, Europe/Lisbon, EUR, from 2026-12-13; placeholders fail by field name', () => {
    const path = join(REPO, 'deploy', 'groups.lisbon.example.json');
    const raw = readFileSync(path, 'utf8');
    expect(() => readGroupsFile(path)).toThrow(
      /^groups\[0\]\.members\[0\]\.addresses\[0\] must be a \+international number \(\+ and the country code\), an email, or a number exactly as pnpm server:doctor --chats reports it$/,
    );
    const filled = raw
      .replace('REPLACE_WITH_CHAT_GUID_FROM_pnpm_server:doctor_--chats', CHAT)
      .replace('REPLACE_WITH_DEANS_PHONE_+15551234567', DEAN)
      .replace('REPLACE_WITH_DEANS_APPLE_ID_EMAIL', 'dean.t228@example.com')
      .replace('REPLACE_WITH_DADS_PHONE_+15551234567', '+1 555 555 0199')
      .replace('REPLACE_WITH_DADS_APPLE_ID_EMAIL', DAD)
      .replace('REPLACE_WITH_DEANS_BIRTH_DATE_YYYY-MM-DD_needed_for_adult_ideas', '1990-04-02')
      .replace('REPLACE_WITH_DADS_BIRTH_DATE_YYYY-MM-DD_needed_for_adult_ideas', '1960-08-09')
      .replaceAll('REPLACE_YYYY-MM-DD', '2026-12-20')
      // the "_readme" note mentions the word itself; it is not a value
      .replace(/"_readme": "[^"]*"/u, '"_readme": ""');
    expect(filled).not.toContain('REPLACE');
    // T-232: the file says both birth dates are needed for adult ideas
    expect(raw).toMatch(/Both birthDate values are needed/u);
    expect(raw.match(/BIRTH_DATE_YYYY-MM-DD_needed_for_adult_ideas/gu)).toHaveLength(2);
    const [g] = parseGroupsFile(JSON.parse(filled));
    expect(g).toMatchObject({ chatId: CHAT, currency: 'EUR' });
    expect(g!.members.map((m) => [m.name, m.role])).toEqual([
      ['Dean', 'lead'],
      ['Dad', 'member'],
    ]);
    // T-231: each person's phone first (their id), then their Apple ID email.
    expect(g!.members.map((m) => m.addresses)).toEqual([
      [DEAN, 'dean.t228@example.com'],
      ['+15555550199', DAD],
    ]);
    // Someone with no email deletes that entry; the phone alone is fine.
    const phoneOnly = JSON.parse(filled) as {
      groups: { members: { addresses: string[] }[] }[];
    };
    phoneOnly.groups[0]!.members[1]!.addresses = ['+15555550199'];
    expect(parseGroupsFile(phoneOnly)[0]!.members[1]!.addresses).toEqual(['+15555550199']);
    expect(g!.trip).toMatchObject({
      city: 'Lisbon',
      countryCode: 'PT',
      timeZone: 'Europe/Lisbon',
      startDate: '2026-12-13',
      // T-226: Dean and his dad are one pot (totals and budget, never who owes whom)
      splitStyle: 'family',
    });
  });

  it('T-240: the Turks and Caicos example: USD, family split, America/Grand_Turk, one minor with a birth date, fake contacts; runs next to Lisbon on one server', () => {
    const path = join(REPO, 'deploy', 'groups.tci.example.json');
    const raw = readFileSync(path, 'utf8');
    const groups = readGroupsFile(path);
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g).toMatchObject({ currency: 'USD' });
    expect(g.trip).toMatchObject({
      city: 'Providenciales',
      countryCode: 'TC',
      timeZone: 'America/Grand_Turk',
      splitStyle: 'family',
    });
    // obviously fake: 555 numbers and example.com emails only
    expect(g.members.flatMap((m) => addressesOf(m))).toHaveLength(6);
    for (const m of g.members)
      for (const a of addressesOf(m)) expect(a).toMatch(/^\+1555555\d{4}$|@example\.com$/u);
    expect(raw).not.toMatch(/REPLACE/u);
    // every member has a birth date, and exactly one is under 18 on the first day
    expect(g.members.every((m) => m.birthDate !== undefined)).toBe(true);
    const at = `${g.trip!.startDate}T12:00:00-05:00`;
    const ageOn = (d: string) => {
      const [y, mo, da] = d.split('-').map(Number) as [number, number, number];
      const [ty, tm, td] = g.trip!.startDate.split('-').map(Number) as [number, number, number];
      return ty - y - (tm < mo || (tm === mo && td < da) ? 1 : 0);
    };
    expect(g.members.filter((m) => ageOn(m.birthDate!) < 18)).toHaveLength(1);
    // provisioned next to the Lisbon example (filled), the server has two groups and
    // the family one is in family mode from its birth dates alone
    const lisbon = readFileSync(join(REPO, 'deploy', 'groups.lisbon.example.json'), 'utf8')
      .replace('REPLACE_WITH_CHAT_GUID_FROM_pnpm_server:doctor_--chats', CHAT)
      .replace('REPLACE_WITH_DEANS_PHONE_+15551234567', DEAN)
      .replace('REPLACE_WITH_DEANS_APPLE_ID_EMAIL', 'dean.t240@example.com')
      .replace('REPLACE_WITH_DADS_PHONE_+15551234567', '+1 555 555 0199')
      .replace('REPLACE_WITH_DADS_APPLE_ID_EMAIL', DAD)
      .replace('REPLACE_WITH_DEANS_BIRTH_DATE_YYYY-MM-DD_needed_for_adult_ideas', '1990-04-02')
      .replace('REPLACE_WITH_DADS_BIRTH_DATE_YYYY-MM-DD_needed_for_adult_ideas', '1960-08-09')
      .replaceAll('REPLACE_YYYY-MM-DD', '2026-12-20');
    const both = {
      groups: [
        ...(JSON.parse(lisbon) as { groups: unknown[] }).groups,
        ...(JSON.parse(raw) as { groups: unknown[] }).groups,
      ],
    };
    const parsed = parseGroupsFile(both);
    expect(parsed.map((x) => x.groupId)).toEqual(['grp_lisbon', g.groupId]);
    const clock = createSimulatedClock(at);
    const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('t240tci') });
    expect(provisionGroups(stores, parsed, clock.now())).toHaveLength(2);
    const tciGroup = stores.group.groups.get(g.groupId)!;
    const tciMembers = stores.group.members.listByGroup(g.groupId);
    expect(safety.isFamilyMode(tciGroup, tciMembers, clock.now())).toBe(true);
    expect(
      tciMembers.filter((m) => safety.isMinor(m, clock.now())).map((m) => m.displayName),
    ).toEqual(['Kit']);
    // pnpm server:doctor: one entry per group, ids and counts only
    const dir = mkdtempSync(join(tmpdir(), 'trav-t240-'));
    const file = join(dir, 'groups.json');
    writeFileSync(file, JSON.stringify(both));
    const check = groupsCheck(
      { groupsFile: file } as Parameters<typeof groupsCheck>[0],
      {},
      'bluebubbles',
      clock.now(),
    );
    expect(check.status).toBe('pass');
    expect(check.note).toMatch(
      /^2 group\(s\), 6 member\(s\): grp_lisbon 2 member\(s\), EUR, Europe\/Lisbon; grp_tci_example 4 member\(s\), USD, America\/Grand_Turk, 1 under 18 \(all-ages chat\)$/u,
    );
    expect(check.note).not.toMatch(/Kit|Pat|555|example\.com|2012/u);
    expect(
      birthDatesCheck({ groupsFile: file } as Parameters<typeof birthDatesCheck>[0])?.status,
    ).toBe('pass');
    rmSync(dir, { recursive: true, force: true });
    const lisbonGroup = stores.group.groups.get('grp_lisbon')!;
    expect(
      safety.isFamilyMode(lisbonGroup, stores.group.members.listByGroup('grp_lisbon'), clock.now()),
    ).toBe(false);
  });

  it('real groups files, an edited LaunchAgent and .trav/ are gitignored; the examples are not', () => {
    const lines = readFileSync(join(REPO, '.gitignore'), 'utf8').split('\n');
    for (const l of ['.env', '.trav/', 'deploy/groups.*.json', '!deploy/groups.*.example.json']) {
      expect(lines).toContain(l);
    }
    expect(lines).toContain('deploy/*.plist');
  });

  it('the LaunchAgent template: a user agent in the GUI session, kept alive, logs in .trav/logs, no secrets', () => {
    const plist = readFileSync(join(REPO, 'deploy', 'com.trav.server.plist.example'), 'utf8');
    expect(plist).toContain('<string>com.trav.server</string>');
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>\d+<\/integer>/);
    expect(plist).toMatch(/<key>LimitLoadToSessionType<\/key>\s*<string>Aqua<\/string>/);
    expect(plist).toContain('/Users/REPLACE_ME/trav/scripts/trav-start.sh');
    expect(plist).toContain('/Users/REPLACE_ME/trav/.trav/logs/server.out.log');
    expect(plist).toContain('/Users/REPLACE_ME/trav/.trav/logs/server.err.log');
    expect(plist).not.toMatch(/TRAV_|EnvironmentVariables|UserName/);
  });

  it('the start script: repo cwd, launchd PATH, .trav/logs, execs node on the server; no secrets', () => {
    const sh = readFileSync(join(REPO, 'scripts', 'trav-start.sh'), 'utf8');
    expect(sh).toMatch(/^#!\/bin\/bash\n/);
    expect(sh).toContain('set -euo pipefail');
    expect(sh).toContain('cd "$REPO"');
    expect(sh).toContain('export PATH="/opt/homebrew/bin:/usr/local/bin:');
    expect(sh).toContain('mkdir -p .trav/logs');
    expect(sh).toMatch(/\nexec node --import tsx apps\/server\/src\/main\.ts "\$@"\n$/);
    expect(sh).not.toMatch(/TRAV_[A-Z_]+=|API_KEY|SECRET|source .*\.env|\. .*\.env/);
  });
});

// ------------------------------------------------------------------ the budget runs out

describe('T-228: an exhausted live budget never crashes the server', () => {
  it('one honest line in the group, then silence; the server stays healthy; the model is never called', async () => {
    const dir = tempDir();
    const stateDir = join(dir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      join(stateDir, 'spend.json'),
      JSON.stringify({
        calls: 900,
        inputTokens: 1,
        outputTokens: 1,
        estimatedUsd: 45.01,
        byModel: {},
        updatedAt: '',
      }),
    );
    const clock = createSimulatedClock(BARCELONA_NOW);
    let modelCalls = 0;
    const transport: LiveTransport = {
      createMessage: () => {
        modelCalls += 1;
        return Promise.reject(new Error('must not be called'));
      },
    };
    const env = { TRAV_ANTHROPIC_API_KEY: MODEL_KEY, TRAV_STATE_DIR: stateDir };
    const model = createModelClient({ env: readModelEnv(env), clock, transport });
    expect(model.mode).toBe('live');
    const logs: string[] = [];
    let mock: MockRelay | undefined;
    const server: TravServer = createTravServer({
      config: {
        ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
        sqlitePath: join(dir, '.trav', 'trav.sqlite'),
        demo: 'barcelona',
      },
      env,
      clock,
      ids: createDeterministicIdGenerator('b'),
      log: createLogger({ clock, write: (l) => logs.push(l) }),
      model,
      mockRelay: (chats) => {
        mock = createMockRelay({ vendor: 'photon', clock, chats, media: createMemoryMediaHost() });
        return mock;
      },
      timers: false,
      sleep: async () => undefined,
      voice: 'strict',
    });
    closers.push(() => server.close());
    const dean = barcelonaAddresses().get('mem_dean')!;
    const chase = barcelonaAddresses().get('mem_chase')!;
    const say = async (from: string, text: string): Promise<void> => {
      const hook = await mock!.memberMessage({
        chat: { kind: 'group', chatId: BARCELONA.conversationId },
        from,
        text,
      });
      await (
        await server.relay.handleWebhook(hook)
      ).delivered;
      await server.idle();
      await server.paced.tick();
    };

    // T-244: the lead's one "used up" DM is the only other message (never in the group).
    const groupMessages = () =>
      mock!.sends().filter((s) => s.kind === 'message' && s.chat.kind === 'group');
    const leadDms = () =>
      mock!
        .sends()
        .filter((s) => s.kind === 'message' && s.chat.kind === 'dm' && s.chat.address === dean);
    await say(dean, '@trav hype us up for tonight');
    expect(groupMessages().map((s) => s.text)).toEqual([BUDGET_OUT_TEXT]);
    expect(leadDms().map((s) => s.text.split('\n')[0])).toEqual([
      'heads up: my model budget on this machine is used up ($45.01 of $45, estimated)',
    ]);

    await say(chase, '@trav hype us up again');
    await say(dean, 'trav booked it already');
    expect(groupMessages()).toHaveLength(1);
    expect(leadDms()).toHaveLength(1);
    expect(mock!.sends().filter((s) => s.kind === 'message')).toHaveLength(2);

    // The scheduler keeps ticking; the process is fine.
    await expect(server.tick()).resolves.toBeDefined();
    expect(server.health()).toMatchObject({ ok: true, model: 'live' });
    expect(modelCalls).toBe(0);
    const events = logs.map((l) => JSON.parse(l) as { event: string; note?: string });
    expect(events.some((e) => e.event === 'turn.failed')).toBe(false);
    expect(events.filter((e) => e.note === 'error:budget_exhausted').length).toBeGreaterThanOrEqual(
      2,
    );
    for (const l of logs) expect(l).not.toContain(MODEL_KEY);
  }, 30_000);

  it('r2: a malformed spend.json is a logged fault and "try again", never the budget-out line', async () => {
    const dir = tempDir();
    const stateDir = join(dir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'spend.json'), '{not json');
    const clock = createSimulatedClock(BARCELONA_NOW);
    let modelCalls = 0;
    const transport: LiveTransport = {
      createMessage: () => {
        modelCalls += 1;
        return Promise.reject(new Error('must not be called'));
      },
    };
    const env = { TRAV_ANTHROPIC_API_KEY: MODEL_KEY, TRAV_STATE_DIR: stateDir };
    const model = createModelClient({ env: readModelEnv(env), clock, transport });
    const logs: string[] = [];
    let mock: MockRelay | undefined;
    const server = createTravServer({
      config: {
        ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
        sqlitePath: join(dir, '.trav', 'trav.sqlite'),
        demo: 'barcelona',
      },
      env,
      clock,
      ids: createDeterministicIdGenerator('s'),
      log: createLogger({ clock, write: (l) => logs.push(l) }),
      model,
      mockRelay: (chats) => {
        mock = createMockRelay({ vendor: 'photon', clock, chats, media: createMemoryMediaHost() });
        return mock;
      },
      timers: false,
      sleep: async () => undefined,
      voice: 'strict',
    });
    closers.push(() => server.close());
    const dean = barcelonaAddresses().get('mem_dean')!;
    for (let i = 0; i < 2; i += 1) {
      const hook = await mock!.memberMessage({
        chat: { kind: 'group', chatId: BARCELONA.conversationId },
        from: dean,
        text: '@trav hype us up for tonight',
      });
      await (
        await server.relay.handleWebhook(hook)
      ).delivered;
      await server.idle();
      await server.paced.tick();
    }
    const texts = mock!
      .sends()
      .filter((s) => s.kind === 'message')
      .map((s) => s.text);
    // Every ask gets the retry line (a fault is not "the budget is gone").
    expect(texts).toHaveLength(2);
    for (const t of texts) {
      expect(t).not.toBe(BUDGET_OUT_TEXT);
      expect(t).toMatch(/in a minute/);
    }
    expect(modelCalls).toBe(0);
    const events = logs.map((l) => JSON.parse(l) as { event: string; level: string });
    expect(
      events.filter((e) => e.event === 'spend.unavailable' && e.level === 'error'),
    ).toHaveLength(2);
  }, 30_000);

  it('r3: a revoked key or a wrong model id (401, 404) is said once, logged at error level, status and kind only', async () => {
    for (const [status, name, type] of [
      [401, 'AuthenticationError', 'authentication_error'],
      [404, 'NotFoundError', 'not_found_error'],
    ] as const) {
      const dir = tempDir();
      const stateDir = join(dir, 'state');
      mkdirSync(stateDir, { recursive: true });
      const clock = createSimulatedClock(BARCELONA_NOW);
      let modelCalls = 0;
      const transport: LiveTransport = {
        createMessage: () => {
          modelCalls += 1;
          // The API's own message can name the key prefix or the model id: never logged.
          return Promise.reject(
            Object.assign(new Error(`invalid x-api-key ${MODEL_KEY} model claude-x`), {
              name,
              status,
              error: { type: 'error', error: { type, message: `bad ${MODEL_KEY}` } },
            }),
          );
        },
      };
      const env = { TRAV_ANTHROPIC_API_KEY: MODEL_KEY, TRAV_STATE_DIR: stateDir };
      const model = createModelClient({ env: readModelEnv(env), clock, transport });
      const logs: string[] = [];
      let mock: MockRelay | undefined;
      const server = createTravServer({
        config: {
          ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
          sqlitePath: join(dir, '.trav', 'trav.sqlite'),
          demo: 'barcelona',
        },
        env,
        clock,
        ids: createDeterministicIdGenerator('c'),
        log: createLogger({ clock, write: (l) => logs.push(l) }),
        model,
        mockRelay: (chats) => {
          mock = createMockRelay({
            vendor: 'photon',
            clock,
            chats,
            media: createMemoryMediaHost(),
          });
          return mock;
        },
        timers: false,
        sleep: async () => undefined,
        voice: 'strict',
      });
      closers.push(() => server.close());
      const dean = barcelonaAddresses().get('mem_dean')!;
      for (let i = 0; i < 3; i += 1) {
        const hook = await mock!.memberMessage({
          chat: { kind: 'group', chatId: BARCELONA.conversationId },
          from: dean,
          text: '@trav hype us up for tonight',
        });
        await (
          await server.relay.handleWebhook(hook)
        ).delivered;
        await server.idle();
        await server.paced.tick();
      }
      const texts = mock!
        .sends()
        .filter((s) => s.kind === 'message')
        .map((s) => s.text);
      expect(texts).toEqual([MODEL_MISCONFIGURED_TEXT]);
      expect(texts[0]).not.toMatch(/in a minute|retry|try again/);
      expect(modelCalls).toBeGreaterThan(0);
      const events = logs.map(
        (l) => JSON.parse(l) as { event: string; level: string; status?: unknown; kind?: unknown },
      );
      const errors = events.filter((e) => e.event === 'model.misconfigured');
      expect(errors).toHaveLength(3);
      for (const e of errors) {
        expect(e).toMatchObject({ level: 'error', kind: 'config', status });
      }
      for (const l of logs) {
        expect(l).not.toContain(MODEL_KEY);
        expect(l).not.toContain('claude-x');
      }
      expect(server.health()).toMatchObject({ ok: true, model: 'live' });
    }
  }, 30_000);
});
