/**
 * QA checkpoint 5: the server doctor (Q8 allAdults WARN wording, SC-52 salvage line) on scratch
 * groups files, in-process. Never reads the repo .env (envFile 'skipped', repoRoot = scratch dir),
 * TRAV_RELAY_PORT=0 (no port probe), the state dir and DB in the scratch dir, fetch refused.
 * QA_DOCTOR_DIR=<scratch dir> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint5/doctor5.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatChecks, runDoctor } from '../../apps/server/src/doctor.ts';
import { tciExample } from '../checkpoint/tciFixtures.ts';

const dir = process.env['QA_DOCTOR_DIR']!;
const lisbon = JSON.parse(readFileSync(process.env['QA_LISBON_GROUPS']!, 'utf8')) as { groups: Record<string, unknown>[] };
const cases: Record<string, unknown> = {
  'TCI example as shipped': tciExample(),
  'Lisbon scratch, allAdults true': { groups: [{ ...lisbon.groups[0], allAdults: true }] },
  'Lisbon scratch, no birth dates, allAdults true': {
    groups: [{ ...lisbon.groups[0], allAdults: true, members: (lisbon.groups[0]!['members'] as Record<string, unknown>[]).map(({ birthDate: _b, ...m }) => m) }],
  },
};
for (const [name, file] of Object.entries(cases)) {
  const path = join(dir, `${name.replace(/\W+/g, '_')}.json`);
  writeFileSync(path, JSON.stringify(file));
  const checks = await runDoctor({
    env: {
      TRAV_SERVER_GROUPS: path,
      TRAV_SERVER_DB: join(dir, 'none.sqlite'),
      TRAV_RELAY_PORT: '0',
      TRAV_STATE_DIR: join(dir, 'state'),
      TRAV_OFFLINE: '1',
    } as never,
    repoRoot: dir,
    envFile: 'skipped',
    fetch: (async () => {
      throw new Error('qa: no network');
    }) as never,
  });
  console.log(`\n=============== ${name}`);
  console.log(formatChecks(checks.filter((c) => /group|birth|operator|family|salvage/i.test(c.name))));
}
process.exit(0);
