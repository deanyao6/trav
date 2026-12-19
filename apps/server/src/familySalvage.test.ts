/**
 * SC-52: `TRAV_FAMILY_SALVAGE` (T-364's experimental sentence salvage) is reported. The doctor
 * says off (PASS) or ON: ON FAILs for any configured group in family mode, with a known minor
 * or with ages nobody confirmed, and WARNs otherwise; the server object and its startup line
 * name it. The loop itself never salvages where a minor is known (agent
 * `places/salvage.loop.test.ts`, SC-52 block).
 *
 * Only the tracked example groups files (`deploy/*.example.json`), copied into a temp dir and
 * edited there; never `.env`, `.trav/` or a real groups file.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BARCELONA_NOW } from '@trav/agent';
import type { IsoDateTime } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { resolveServerConfig } from './config.js';
import type { DoctorCheck } from './doctor.js';
import { familySalvageCheck, runDoctor } from './doctor.js';
import { createLogger, LOG_FIELDS } from './log.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const ROOT = join(import.meta.dirname, '..', '..', '..');
type GroupsJson = { groups: Record<string, unknown>[] };
const read = (name: string): GroupsJson =>
  JSON.parse(readFileSync(join(ROOT, 'deploy', name), 'utf8')) as GroupsJson;

const dirs: string[] = [];
const servers: TravServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trav-sc52-'));
  dirs.push(dir);
  return dir;
}
function fileOf(json: unknown): string {
  const p = join(tempDir(), 'groups.json');
  writeFileSync(p, JSON.stringify(json));
  return p;
}

/** The TCI example as shipped: family mode, a minor with her birth date. */
const tci = (): GroupsJson => read('groups.tci.example.json');
/** The TCI example edited: no `familyMode`, and the minor with no birth date (ages unconfirmed). */
function tciUnconfirmed(): GroupsJson {
  const g = { ...tci().groups[0]! };
  delete g['familyMode'];
  g['members'] = (g['members'] as Record<string, unknown>[]).map((m) => {
    if (typeof m['birthDate'] === 'string' && m['birthDate'] > '2008-06-22') {
      const { birthDate: _b, ...rest } = m;
      return rest;
    }
    return m;
  });
  return { groups: [g] };
}
/** The TCI example edited: `familyMode: true` and nobody under 18 known (forced family). */
function tciForced(): GroupsJson {
  const g = { ...tciUnconfirmed().groups[0]!, familyMode: true };
  return { groups: [g] };
}
/** The Lisbon example filled in: two adults with birth dates. */
function lisbonAdults(): GroupsJson {
  const g = read('groups.lisbon.example.json').groups[0]!;
  return {
    groups: [
      {
        ...g,
        chatId: 'iMessage;+;chat123',
        members: [
          {
            memberId: 'mem_dean',
            name: 'Dean',
            addresses: ['+15550000001'],
            birthDate: '1999-01-01',
            role: 'lead',
          },
          {
            memberId: 'mem_dad',
            name: 'Dad',
            addresses: ['+15550000002'],
            birthDate: '1965-05-05',
          },
        ],
        trip: { ...(g['trip'] as Record<string, unknown>), endDate: '2026-12-20' },
      },
    ],
  };
}

const configOf = (json: unknown) =>
  ({
    groupsFile: fileOf(json),
    sqlitePath: join(tempDir(), '.trav', 'trav.sqlite'),
  }) as Parameters<typeof familySalvageCheck>[1];
const ON = { TRAV_FAMILY_SALVAGE: 'on' };

describe('SC-52: the doctor line for TRAV_FAMILY_SALVAGE', () => {
  it.each([undefined, '', 'off', '1', 'true', 'ON', ' on'])(
    '%j is off: PASS, whatever the groups',
    (v) => {
      const env = v === undefined ? {} : { TRAV_FAMILY_SALVAGE: v };
      for (const json of [tci(), tciUnconfirmed(), lisbonAdults()]) {
        const c = familySalvageCheck(env, configOf(json), NOW);
        expect(c).toEqual({
          name: 'family salvage',
          status: 'pass',
          note: 'off: the experimental sentence salvage is not used',
        });
      }
    },
  );

  it.each([
    ['the TCI example as shipped (family mode, a minor with a birth date)', tci],
    ['the TCI example with ages unconfirmed (no familyMode, no birth date)', tciUnconfirmed],
    ['the TCI example forced to family mode with no known minor', tciForced],
  ] as const)('on, %s: FAIL, experimental and not for a chat with a minor', (_n, json) => {
    const c = familySalvageCheck(ON, configOf(json()), NOW);
    expect(c.status).toBe('fail');
    expect(c.note).toContain('TRAV_FAMILY_SALVAGE is ON');
    expect(c.note).toContain('experimental');
    expect(c.note).toContain('not for a chat with a minor');
    expect(c.note).toContain('grp_tci_example');
    // names and ids only: no member name, handle or birth date
    expect(c.note).not.toMatch(/Pat|Kit|\+1555|@|2012/u);
  });

  it('on, an all-adult group (birth dates): WARN, still experimental', () => {
    const c = familySalvageCheck(ON, configOf(lisbonAdults()), NOW);
    expect(c.status).toBe('warn');
    expect(c.note).toContain('experimental');
    expect(c.note).toContain('not for a chat with a minor');
  });

  it('on, two groups and one is the family: FAIL naming only that one', () => {
    const both = { groups: [...lisbonAdults().groups, ...tci().groups] };
    const c = familySalvageCheck(ON, configOf(both), NOW);
    expect(c.status).toBe('fail');
    expect(c.note).toContain('grp_tci_example');
    expect(c.note).not.toContain('grp_lisbon');
  });

  it('on, no groups file: WARN; on, a groups file that cannot be read: FAIL', () => {
    expect(familySalvageCheck(ON, undefined, NOW).status).toBe('warn');
    const bad = { groupsFile: join(tempDir(), 'missing.json') } as Parameters<
      typeof familySalvageCheck
    >[1];
    expect(familySalvageCheck(ON, bad, NOW).status).toBe('fail');
  });

  it('runDoctor reports it once, from its own inputs (a temp groups file, no .env)', async () => {
    const run = async (env: Record<string, string>): Promise<readonly DoctorCheck[]> => {
      const dir = tempDir();
      return runDoctor({
        env: {
          TRAV_SERVER_GROUPS: fileOf(tci()),
          TRAV_SERVER_DB: join(dir, '.trav', 'trav.sqlite'),
          TRAV_RELAY_PORT: '0',
          TRAV_OFFLINE: '1',
          TRAV_STATE_DIR: join(dir, 'state'),
          ...env,
        },
        repoRoot: dir,
        envFile: 'absent',
        nodeVersion: '25.9.0',
        clock: createSimulatedClock(NOW),
        fetch: () => Promise.reject(new Error('no network in tests')),
      });
    };
    const off = (await run({})).filter((c) => c.name === 'family salvage');
    expect(off.map((c) => c.status)).toEqual(['pass']);
    const on = (await run(ON)).filter((c) => c.name === 'family salvage');
    expect(on.map((c) => c.status)).toEqual(['fail']);
  });
});

describe('SC-52: the server says which', () => {
  function boot(env: Record<string, string>): TravServer {
    const clock = createSimulatedClock(BARCELONA_NOW);
    const ids = createDeterministicIdGenerator('sc52');
    const server = createTravServer({
      config: resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      env: { TRAV_OFFLINE: '1', ...env },
      clock,
      ids,
      stores: createMemoryStores({ clock, ids }),
      log: createLogger({ clock, write: () => undefined }),
      timers: false,
      sleep: async () => undefined,
      voice: 'strict',
    });
    servers.push(server);
    return server;
  }

  it('off unless exactly "on"; the startup line may carry it (a log field)', () => {
    expect(boot({}).familySalvage).toBe('off');
    expect(boot({ TRAV_FAMILY_SALVAGE: 'ON' }).familySalvage).toBe('off');
    expect(boot(ON).familySalvage).toBe('on');
    expect(LOG_FIELDS.has('familySalvage')).toBe(true);
  });
});
