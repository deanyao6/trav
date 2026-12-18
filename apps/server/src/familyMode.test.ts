/**
 * T-277 r2/r3 (review flaw 1): family mode from the groups file. `familyMode:
 * true` forces it on; `allAdults: true` states that members without a birth
 * date are adults (never over a known under-18 birth date); `pnpm
 * server:doctor` prints each group's state and FAILS on a live line when an
 * unknown age leaves a possible minor unprotected.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSimulatorChannel } from '@trav/adapters';
import type { ClassifyRequest, ClassifyResponse, ModelClient } from '@trav/agent';
import { createModelClient, createTravRuntime, readModelEnv } from '@trav/agent';
import type { IsoDateTime, Member, Stores } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, safety } from '@trav/core';
import { createMemoryStores, createSqliteStores } from '@trav/core/storage';
import { familyModeCheck } from './doctor.js';
import type { ProvisionedGroup } from './provision.js';
import {
  emptyProvisionReport,
  familyModeAfterStart,
  parseGroupsFile,
  provisionGroups,
} from './provision.js';

const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const ROOT = join(import.meta.dirname, '..', '..', '..');
const read = (name: string): { groups: Record<string, unknown>[] } =>
  JSON.parse(readFileSync(join(ROOT, 'deploy', name), 'utf8')) as {
    groups: Record<string, unknown>[];
  };

/** The TCI example with the minor's birth date removed (the reviewer's repro). */
function tciWithoutKidBirthDate(extra: Record<string, unknown> = {}): {
  groups: Record<string, unknown>[];
} {
  const json = read('groups.tci.example.json');
  const g = { ...json.groups[0]!, ...extra };
  delete (g as Record<string, unknown>)['familyMode'];
  if (extra['familyMode'] !== undefined) g['familyMode'] = extra['familyMode'];
  const members = (g['members'] as Record<string, unknown>[]).map((m) => {
    const born = m['birthDate'];
    if (typeof born === 'string' && born > '2008-06-22') {
      const { birthDate: _b, ...rest } = m;
      return rest;
    }
    return m;
  });
  return { groups: [{ ...g, members }] };
}

/** The Lisbon example with its REPLACE_ values filled in (a friends trip, both adults). */
function lisbon(): { groups: Record<string, unknown>[] } {
  const json = read('groups.lisbon.example.json');
  const g = json.groups[0]!;
  const filled = {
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
      { memberId: 'mem_dad', name: 'Dad', addresses: ['+15550000002'], birthDate: '1965-05-05' },
    ],
    trip: { ...(g['trip'] as Record<string, unknown>), endDate: '2026-12-20' },
  };
  return { groups: [filled] };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t277-'));
  dirs.push(dir);
  return dir;
}
function fileOf(json: unknown): string {
  const p = join(tempDir(), 'groups.json');
  writeFileSync(p, JSON.stringify(json));
  return p;
}
/** A temp `.trav/trav.sqlite` path (never the repo's own `.trav/`). */
const dbPath = (): string => join(tempDir(), '.trav', 'trav.sqlite');
/** The doctor's check; with no database yet unless `sqlitePath` is given. */
const check = (json: unknown, live: boolean, sqlitePath: string = dbPath()) =>
  familyModeCheck(
    { groupsFile: fileOf(json), sqlitePath } as Parameters<typeof familyModeCheck>[0],
    live,
    NOW,
  )!;
const FILE_ONLY = 'from the groups file (no database yet): ';
const FROM_DB = 'from the database with this groups file applied: ';

function provisioned(groups: readonly ProvisionedGroup[]) {
  const clock = createSimulatedClock(NOW);
  const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('t277fm') });
  provisionGroups(stores, groups, NOW);
  return (groupId: string) => {
    const group = stores.group.groups.get(groupId)!;
    const members = stores.group.members.listByGroup(groupId);
    return {
      group,
      familyMode: safety.isFamilyMode(group, members, NOW),
      unconfirmed: safety.groupAgeUnconfirmed(group, members, NOW),
      settingsRows: stores.group.audit
        .listByGroup(groupId)
        .filter((e) => e.type === 'settings.changed')
        .map((e) => e.payload),
    };
  };
}

describe('T-277 r2 the groups file', () => {
  it('familyMode and allAdults are booleans; old files load unchanged', () => {
    const base = lisbon();
    expect(() => parseGroupsFile(base)).not.toThrow();
    for (const [k, v] of [
      ['familyMode', 'yes'],
      ['allAdults', 1],
    ] as const) {
      const bad = { groups: [{ ...base.groups[0]!, [k]: v }] };
      expect(() => parseGroupsFile(bad)).toThrow(
        new RegExp(`groups\\[0\\]\\.${k} must be true or false`),
      );
    }
    const parsed = parseGroupsFile(base)[0]!;
    expect(parsed.familyMode).toBeUndefined();
    expect(parsed.allAdults).toBeUndefined();
  });

  it('the TCI example sets familyMode: true next to the birth date', () => {
    const g = parseGroupsFile(read('groups.tci.example.json'))[0]!;
    expect(g.familyMode).toBe(true);
    expect(g.members.some((m) => m.birthDate !== undefined && m.birthDate > '2008-06-22')).toBe(
      true,
    );
    const fresh = createMemoryStores({
      clock: createSimulatedClock(NOW),
      ids: createDeterministicIdGenerator('t277st'),
    });
    expect(familyModeAfterStart(fresh, [g], NOW).states[0]!.note).toBe(
      'grp_tci_example family mode ON (1 member under 18)',
    );
    expect(check(read('groups.tci.example.json'), true).note).toBe(
      `${FILE_ONLY}grp_tci_example family mode ON (1 member under 18)`,
    );
  });
});

describe('T-277 r2 the reviewer’s repro: the minor’s birth date removed', () => {
  it('with familyMode: true, family mode is on (both layers run)', () => {
    const groups = parseGroupsFile(tciWithoutKidBirthDate({ familyMode: true }));
    const state = provisioned(groups)('grp_tci_example');
    expect(state.group.settings.familyModeForced).toBe(true);
    expect(state.familyMode).toBe(true);
    expect(state.settingsRows).toEqual([
      { setting: 'familyModeForced', before: false, after: true, source: 'groups_file' },
    ]);
    expect(check(tciWithoutKidBirthDate({ familyMode: true }), true).status).toBe('pass');
  });

  it('without it: family mode is off and the doctor FAILS on a live line (WARN off one), ids and counts only', () => {
    const groups = parseGroupsFile(tciWithoutKidBirthDate());
    expect(provisioned(groups)('grp_tci_example').familyMode).toBe(false);
    const live = check(tciWithoutKidBirthDate(), true);
    expect(live.status).toBe('fail');
    expect(live.note).toMatch(
      /^from the groups file \(no database yet\): grp_tci_example family mode OFF, 1 member with no birth date: an under-18 member without a birth date is NOT protected\. /u,
    );
    expect(live.note).not.toMatch(/Kit|Pat|555|example\.com|19\d\d-|20\d\d-/u);
    expect(check(tciWithoutKidBirthDate(), false).status).toBe('warn');
  });

  it('allAdults: true silences the fail, and the group stays a normal adults group', () => {
    const json = tciWithoutKidBirthDate({ allAdults: true });
    const c = check(json, true);
    expect(c.status).toBe('pass');
    expect(c.note).toBe(
      `${FILE_ONLY}grp_tci_example family mode OFF (1 member with no birth date, stated adults)`,
    );
    const state = provisioned(parseGroupsFile(json))('grp_tci_example');
    expect(state.group.settings.allAdultsConfirmed).toBe(true);
    expect(state.familyMode).toBe(false);
    expect(state.unconfirmed).toBe(false);
    expect(state.settingsRows).toEqual([
      { setting: 'allAdultsConfirmed', before: false, after: true, source: 'groups_file' },
    ]);
  });

  it('a known under-18 birth date plus allAdults: true is still family mode', () => {
    const json = read('groups.tci.example.json');
    const g: Record<string, unknown> = { ...json.groups[0]!, allAdults: true };
    delete g['familyMode'];
    const groups = parseGroupsFile({ groups: [g] });
    expect(check({ groups: [g] }, true).status).toBe('pass');
    const state = provisioned(groups)('grp_tci_example');
    expect(state.familyMode).toBe(true);
    expect(state.group.settings.allAdultsConfirmed).toBe(false);
    expect(state.settingsRows).toEqual([]);
  });

  it('applied once: a second start changes nothing and writes no second row', () => {
    const groups = parseGroupsFile(tciWithoutKidBirthDate({ familyMode: true }));
    const clock = createSimulatedClock(NOW);
    const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('t277again') });
    provisionGroups(stores, groups, NOW);
    provisionGroups(stores, groups, NOW);
    expect(
      stores.group.audit
        .listByGroup('grp_tci_example')
        .filter((e) => e.type === 'settings.changed'),
    ).toHaveLength(1);
  });
});

describe('T-277 r2 friends groups are unchanged', () => {
  it('the Lisbon example (every member has a birth date, all adults): family mode OFF, PASS on a live line', () => {
    const c = check(lisbon(), true);
    expect(c.status).toBe('pass');
    expect(c.note).toBe(`${FILE_ONLY}grp_lisbon family mode OFF (every member is 18 or over)`);
    const state = provisioned(parseGroupsFile(lisbon()))('grp_lisbon');
    expect(state.familyMode).toBe(false);
    expect(state.group.settings.familyModeForced).toBe(false);
    expect(state.group.settings.allAdultsConfirmed).toBe(false);
  });

  it('a friends trip with no birth dates: FAIL on a live line until allAdults: true, then an adults group', () => {
    const json = lisbon();
    const g = json.groups[0]!;
    const members = (g['members'] as Record<string, unknown>[]).map(({ birthDate: _b, ...m }) => m);
    const bare = { groups: [{ ...g, members }] };
    expect(check(bare, true).status).toBe('fail');
    const adults = { groups: [{ ...g, members, allAdults: true }] };
    expect(check(adults, true).status).toBe('pass');
    const state = provisioned(parseGroupsFile(adults))('grp_lisbon');
    expect(state.familyMode).toBe(false);
    expect(state.unconfirmed).toBe(false);
  });
});

// ---------- T-277 r3: the store, not only the file ----------

const TCI = 'grp_tci_example';
const MINOR = 'mem_tci_minor';
const LEAD_ADDR = '+15555550101';
const REPRO = 'frozen bevvies at the swim-up for mom and dad, kids club for lily';

/** Two starts over one store: the first file, then the second. */
function twoStarts(first: unknown, second: unknown, stores?: Stores) {
  const clock = createSimulatedClock(NOW);
  const s = stores ?? createMemoryStores({ clock, ids: createDeterministicIdGenerator('t277r3') });
  provisionGroups(s, parseGroupsFile(first), NOW);
  const report = emptyProvisionReport();
  provisionGroups(s, parseGroupsFile(second), NOW, report);
  return { stores: s, report };
}

const memberOf = (stores: Stores, id: string): Member => stores.group.members.get(id)!;
const settingsRows = (stores: Stores) =>
  stores.group.audit
    .listByGroup(TCI)
    .filter((e) => e.type === 'settings.changed')
    .map((e): Record<string, unknown> => ({ actor: e.actor, ...e.payload }));

/** A runtime over `stores` whose chat model writes REPRO and whose meaning check says yes. */
function runtimeOver(stores: Stores) {
  const clock = createSimulatedClock(NOW);
  const stateDir = tempDir();
  const inner = createModelClient({
    env: readModelEnv({ TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir }),
    clock,
  });
  const checks: ClassifyRequest<string>[] = [];
  const model: ModelClient = {
    mode: 'live',
    async complete(req) {
      const base = {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live' as const,
        scriptKey: 'x',
      };
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.jsonSchema !== undefined || !/^(?:group|dm)_chat/u.test(req.systemPromptId))
        return inner.complete(req);
      return { ...base, text: REPRO, toolCalls: [] };
    },
    classify<L extends string>(req: ClassifyRequest<L>): Promise<ClassifyResponse<L>> {
      if (req.classifierId !== 'family_check_v1') return inner.classify(req);
      checks.push(req);
      return Promise.resolve({
        label: 'yes' as L,
        score: 0.9,
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live',
        scriptKey: 'r3',
      });
    },
  };
  const group = stores.group.groups.get(TCI)!;
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: group.conversationId,
        participants: stores.group.members.listByGroup(TCI).map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids: createDeterministicIdGenerator('t277r3rt'),
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir },
    voice: 'strict',
    model,
    bookings: 'off',
    familyCheckTimeoutMs: 50,
  });
  return {
    checks,
    say: async (text: string) =>
      runtime.agent.handleInbound(await channel.injectMessage({ from: LEAD_ADDR, text })),
    groupOut: () =>
      channel
        .transcript()
        .filter((e) => e.direction === 'outbound' && e.lane === 'group')
        .map((e) => ('text' in e ? String(e.text) : '')),
  };
}

describe('T-277 r3 a birth date added to the file reaches the store', () => {
  it('second start: the stored minor gets the date, under18, an audit row (ids only), family mode on, and the repro is held through the loop', async () => {
    const { stores, report } = twoStarts(tciWithoutKidBirthDate(), {
      groups: [{ ...read('groups.tci.example.json').groups[0]!, familyMode: undefined }],
    });
    const kid = memberOf(stores, MINOR);
    expect(kid.ageBand).toBe('under18');
    expect(kid.birthDate).toBe('2012-01-20');
    const group = stores.group.groups.get(TCI)!;
    expect(group.settings.familyModeForced).toBe(false);
    expect(safety.isFamilyMode(group, stores.group.members.listByGroup(TCI), NOW)).toBe(true);
    expect(report.familyModeOn).toEqual([TCI]);
    expect(settingsRows(stores)).toEqual([
      {
        actor: { kind: 'trav', id: 'trav' },
        setting: 'memberAge',
        memberId: MINOR,
        before: 'unknown',
        after: 'under18',
        source: 'groups_file',
      },
    ]);
    expect(JSON.stringify(settingsRows(stores))).not.toMatch(/2012|Kit|555/u);

    const rt = runtimeOver(stores);
    await rt.say('@trav what should we all do this evening?');
    expect(rt.checks).toHaveLength(1);
    expect(rt.groupOut().join('\n')).not.toMatch(/bevvies|swim-up/iu);
    const held = stores.group.audit
      .listByGroup(TCI)
      .filter(
        (e) => e.type === 'content.suppressed' && e.payload['cause'] === 'minor_meaning_check',
      );
    expect(held).toHaveLength(1);
  });

  it('a third start with the same file changes nothing', () => {
    const full = {
      groups: [{ ...read('groups.tci.example.json').groups[0]!, familyMode: undefined }],
    };
    const { stores } = twoStarts(tciWithoutKidBirthDate(), full);
    const report = emptyProvisionReport();
    provisionGroups(stores, parseGroupsFile(full), NOW, report);
    expect(report).toEqual(emptyProvisionReport());
    expect(settingsRows(stores)).toHaveLength(1);
  });

  it('the doctor reads the store: before the second start it already says what that start runs; with no date anywhere it fails', () => {
    const path = dbPath();
    const clock = createSimulatedClock(NOW);
    const db = createSqliteStores({
      clock,
      ids: createDeterministicIdGenerator('t277db'),
      sqlitePath: path,
    });
    provisionGroups(db, parseGroupsFile(tciWithoutKidBirthDate()), NOW);
    db.close();
    const full = {
      groups: [{ ...read('groups.tci.example.json').groups[0]!, familyMode: undefined }],
    };
    const next = check(full, true, path);
    expect(next.status).toBe('pass');
    expect(next.note).toBe(`${FROM_DB}grp_tci_example family mode ON (1 member under 18)`);
    const stale = check(tciWithoutKidBirthDate(), true, path);
    expect(stale.status).toBe('fail');
    expect(
      stale.note.startsWith(
        `${FROM_DB}grp_tci_example family mode OFF, 1 member with no birth date`,
      ),
    ).toBe(true);
    // The doctor never wrote: the stored minor is still of unknown age.
    const again = createSqliteStores({
      clock,
      ids: createDeterministicIdGenerator('t277db2'),
      sqlitePath: path,
    });
    expect(again.group.members.get(MINOR)!.ageBand).toBe('unknown');
    again.close();
  });
});

describe('T-277 r3 allAdults over a stale store', () => {
  it('the birth date is applied first, so allAdultsConfirmed stays off and roast mode on is refused', async () => {
    const withAdults = {
      groups: [
        { ...read('groups.tci.example.json').groups[0]!, familyMode: undefined, allAdults: true },
      ],
    };
    const { stores } = twoStarts(tciWithoutKidBirthDate(), withAdults);
    const group = stores.group.groups.get(TCI)!;
    expect(group.settings.allAdultsConfirmed).toBe(false);
    expect(settingsRows(stores).map((r) => r['setting'])).toEqual(['memberAge']);
    const rt = runtimeOver(stores);
    const turn = await rt.say('@trav roast mode on');
    expect(turn.note).toBe('settings:roast_on:minor');
    expect(stores.group.groups.get(TCI)!.settings.roastMode).toBe(false);
  });
});

describe('T-277 r3 the file never makes a stored minor an adult', () => {
  it('file says 18 or over, store says under 18: kept, no row, reported; the doctor WARNs with ids only', () => {
    const adultDate = (json: { groups: Record<string, unknown>[] }) => ({
      groups: [
        {
          ...json.groups[0]!,
          members: (json.groups[0]!['members'] as Record<string, unknown>[]).map((m) =>
            m['memberId'] === MINOR ? { ...m, birthDate: '1990-01-20' } : m,
          ),
        },
      ],
    });
    const first = read('groups.tci.example.json');
    const { stores, report } = twoStarts(first, adultDate(first));
    const kid = memberOf(stores, MINOR);
    expect(kid.ageBand).toBe('under18');
    expect(kid.birthDate).toBe('2012-01-20');
    expect(report.ageMismatches).toEqual([{ groupId: TCI, memberId: MINOR }]);
    expect(settingsRows(stores).filter((r) => r['setting'] === 'memberAge')).toEqual([]);

    const path = dbPath();
    const clock = createSimulatedClock(NOW);
    const db = createSqliteStores({
      clock,
      ids: createDeterministicIdGenerator('t277mm'),
      sqlitePath: path,
    });
    provisionGroups(db, parseGroupsFile(first), NOW);
    db.close();
    const c = check(adultDate(first), true, path);
    expect(c.status).toBe('warn');
    expect(c.note).toContain(
      `${TCI} ${MINOR}: stored as under 18, the groups file's birthDate says 18 or over; kept under 18`,
    );
    expect(c.note).toContain('family mode ON (1 member under 18)');
    expect(c.note).not.toMatch(/1990|2012|Kit|555/u);
  });
});

describe('T-277 r3 a member who joined in chat', () => {
  it('is counted by the doctor: an unknown age not in the file fails a live line', () => {
    const path = dbPath();
    const clock = createSimulatedClock(NOW);
    const db = createSqliteStores({
      clock,
      ids: createDeterministicIdGenerator('t277nj'),
      sqlitePath: path,
    });
    provisionGroups(db, parseGroupsFile(lisbon()), NOW);
    db.group.members.upsert({
      memberId: 'mem_joined',
      groupId: 'grp_lisbon',
      displayName: 'Sam',
      role: 'member',
      active: true,
      senderId: '+15550000009',
      ageBand: 'unknown',
      joinedAt: NOW,
    });
    db.close();
    expect(check(lisbon(), true).note).toContain('every member is 18 or over'); // no database
    const c = check(lisbon(), true, path);
    expect(c.status).toBe('fail');
    expect(
      c.note.startsWith(`${FROM_DB}grp_lisbon family mode OFF, 1 member with no birth date`),
    ).toBe(true);
    expect(c.note).not.toContain('every member is 18 or over');
    expect(c.note).not.toMatch(/Sam|555/u);
  });
});
