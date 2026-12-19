/**
 * T-244 r2: the groups file's `"operator": true` (an adult only, ids-only
 * errors), who runs Trav for the spend answer and the budget DMs
 * (`spendPeopleOf`), the doctor's PASS / WARN, and the example files.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IsoDateTime } from '@trav/core';
import { operatorCheck, spendAlertsCheck } from './doctor.js';
import { parseGroupsFile, spendPeopleOf } from './provision.js';

const NOW: IsoDateTime = '2026-12-14T10:00:00Z';
const ROOT = join(import.meta.dirname, '..', '..', '..');

type Json = Record<string, unknown>;

function file(groups: readonly Json[]): Json {
  return { groups };
}

function group(id: string, chatId: string, members: readonly Json[], extra: Json = {}): Json {
  return { groupId: id, name: id, chatId, currency: 'EUR', members, ...extra };
}

const dean: Json = {
  memberId: 'mem_dean',
  name: 'Dean',
  address: '+15550000001',
  birthDate: '1996-01-01',
  role: 'lead',
};
const dad: Json = {
  memberId: 'mem_dad',
  name: 'Dad',
  address: '+15550000002',
  birthDate: '1964-05-05',
};
const mom: Json = {
  memberId: 'mem_mom',
  name: 'Mom',
  address: '+15550000003',
  birthDate: '1970-02-02',
  role: 'lead',
};
const kit: Json = {
  memberId: 'mem_kit',
  name: 'Kit',
  address: '+15550000004',
  birthDate: '2012-01-20',
};

function refusal(json: Json): string {
  try {
    parseGroupsFile(json, NOW);
  } catch (e) {
    expect((e as Error).name).toBe('ProvisionError');
    return (e as Error).message;
  }
  throw new Error('expected the file to be refused');
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function check(json: Json) {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t244-op-'));
  dirs.push(dir);
  const groupsFile = join(dir, 'groups.json');
  writeFileSync(groupsFile, JSON.stringify(json));
  return operatorCheck({ groupsFile } as Parameters<typeof operatorCheck>[0], NOW);
}

describe('T-244 r2: "operator": true in the groups file', () => {
  it('an adult may be flagged; the flag is kept only when true', () => {
    const [g] = parseGroupsFile(
      file([
        group('grp_a', 'chat_a', [
          { ...dean, operator: true },
          { ...dad, operator: false },
        ]),
      ]),
      NOW,
    );
    expect(g!.members[0]!.operator).toBe(true);
    expect('operator' in g!.members[1]!).toBe(false);
  });

  it('a minor flagged operator refuses the file, with ids only', () => {
    const msg = refusal(file([group('grp_a', 'chat_a', [dean, { ...kit, operator: true }])]));
    expect(msg).toBe(
      'groups[0].members[1].operator (grp_a mem_kit) is under 18: an operator must be an adult, so remove the flag',
    );
    expect(msg).not.toMatch(/Kit|\+1555|2012/);
  });

  it('no birthDate: refused unless the group says allAdults', () => {
    const { birthDate: _b, ...noDate } = dean;
    expect(refusal(file([group('grp_a', 'chat_a', [{ ...noDate, operator: true }, dad])]))).toBe(
      'groups[0].members[0].operator (grp_a mem_dean) needs an adult: add their birthDate, or set "allAdults": true on the group',
    );
    const [g] = parseGroupsFile(
      file([group('grp_a', 'chat_a', [{ ...noDate, operator: true }, dad], { allAdults: true })]),
      NOW,
    );
    expect(g!.members[0]!.operator).toBe(true);
  });

  it('turning 18 tomorrow is still a minor today', () => {
    expect(
      refusal(
        file([
          group('grp_a', 'chat_a', [dean, { ...dad, birthDate: '2008-12-15', operator: true }]),
        ]),
      ),
    ).toMatch(/is under 18/);
  });

  it('only a boolean', () => {
    expect(refusal(file([group('grp_a', 'chat_a', [{ ...dean, operator: 'yes' }])]))).toBe(
      'groups[0].members[0].operator must be true or false',
    );
  });

  it('spendPeopleOf: operators and leads in file order (the first member leads by default)', () => {
    const groups = parseGroupsFile(
      file([
        group('grp_a', 'chat_a', [
          { ...dean, operator: true },
          { ...dad, role: 'member' },
        ]),
        group('grp_b', 'chat_b', [
          mom,
          kit,
          { ...dean, memberId: 'mem_dean_b', role: 'member', operator: true },
        ]),
        group('grp_c', 'chat_c', [{ ...dad, memberId: 'mem_dad_c', address: '+15550000009' }]),
      ]),
      NOW,
    );
    expect(spendPeopleOf(groups)).toEqual({
      operators: ['mem_dean', 'mem_dean_b'],
      leads: ['mem_dean', 'mem_mom', 'mem_dad_c'],
      allAdultsGroups: [], // T-307: no group says allAdults
    });
  });

  it('T-307: spendPeopleOf lists the groups the file marks allAdults', () => {
    const { birthDate: _b, ...noDate } = dean;
    const groups = parseGroupsFile(
      file([
        group('grp_a', 'chat_a', [noDate, dad], { allAdults: true }),
        group('grp_b', 'chat_b', [mom, kit]),
      ]),
      NOW,
    );
    expect(spendPeopleOf(groups).allAdultsGroups).toEqual(['grp_a']);
  });
});

describe('T-244 r2: the doctor names who gets the numbers', () => {
  it('PASS with the operator ids', () => {
    const c = check(file([group('grp_a', 'chat_a', [{ ...dean, operator: true }, dad])]));
    expect(c).toEqual({
      name: 'operator',
      status: 'pass',
      note: 'mem_dean gets "spend" numbers and the budget DMs',
    });
  });

  it('nobody flagged: WARN, naming the first adult lead (ids only)', () => {
    const c = check(
      file([
        group('grp_b', 'chat_b', [{ ...kit, role: 'lead' }, mom]),
        group('grp_a', 'chat_a', [dean, dad]),
      ]),
    );
    expect(c?.status).toBe('warn');
    expect(c?.note).toBe(
      'no operator set: budget alerts go to mem_mom, and every adult lead (mem_mom, mem_dean) can DM "spend". Add "operator": true to the adult who runs this Mac',
    );
    expect(c?.note).not.toMatch(/Mom|Dean|\+1555|19\d\d/);
  });

  it('T-307: a lead with no birthDate counts only in an allAdults group', () => {
    const { birthDate: _b, ...noDate } = dean;
    const unknown = check(file([group('grp_a', 'chat_a', [noDate, dad])]));
    expect(unknown?.status).toBe('warn');
    expect(unknown?.note).toBe(
      'no operator set and no lead with a confirmed age: nobody gets "spend" numbers or the budget DMs. Add "operator": true to the adult who runs this Mac',
    );
    const adults = check(file([group('grp_a', 'chat_a', [noDate, dad], { allAdults: true })]));
    expect(adults?.note).toBe(
      'no operator set: budget alerts go to mem_dean, and every adult lead (mem_dean) can DM "spend". Add "operator": true to the adult who runs this Mac',
    );
    const minorLead = check(file([group('grp_a', 'chat_a', [{ ...kit, role: 'lead' }, dad])]));
    expect(minorLead?.note).toMatch(/^no operator set and no lead with a confirmed age/);
  });

  it('an unreadable file: no line (the groups check says why)', () => {
    expect(check({ groups: 'nope' })).toBeUndefined();
  });

  it('the example files each flag one adult', () => {
    for (const name of ['groups.lisbon.example.json', 'groups.tci.example.json']) {
      const json = JSON.parse(readFileSync(join(ROOT, 'deploy', name), 'utf8')) as {
        groups: { members: { operator?: boolean; role?: string; birthDate?: string }[] }[];
      };
      const flagged = json.groups.flatMap((g) => g.members.filter((m) => m.operator === true));
      expect(flagged, name).toHaveLength(1);
      expect(flagged[0]!.role, name).toBe('lead');
    }
  });
});

describe('T-244 r3: the doctor and a damaged spend-alerts.json', () => {
  it('WARN when it exists and cannot be parsed; nothing when absent or fine', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-alerts-'));
    dirs.push(dir);
    const env = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir };
    expect(spendAlertsCheck(env)).toBeUndefined();
    writeFileSync(
      join(dir, 'spend-alerts.json'),
      JSON.stringify({
        claims: [{ level: 80, budgetUsd: 45, totalUsd: 36.1, at: '2026-12-14T10:00:00.000Z' }],
      }),
    );
    expect(spendAlertsCheck(env)).toBeUndefined();
    writeFileSync(join(dir, 'spend-alerts.json'), '{oops');
    expect(spendAlertsCheck(env)).toEqual({
      name: 'spend alerts',
      status: 'warn',
      note: ".trav/spend-alerts.json can't be read, so no budget DM goes out at 80% or 100%: stop Trav, delete the file, start Trav",
    });
  });
});
