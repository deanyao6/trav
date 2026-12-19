/**
 * QA holistic check 2026-12-18 (second checkpoint): `pnpm server:doctor`'s
 * checks (runDoctor, the same function doctorMain.ts calls) against the
 * example groups files, read in place and never written:
 *  - deploy/groups.tci.example.json as shipped;
 *  - deploy/groups.lisbon.example.json as shipped (REPLACE_ placeholders);
 *  - the scratch Lisbon copy with the placeholders filled ($QA_LISBON_GROUPS);
 *  - a friends variant of the TCI file (no birth dates, allAdults) for Q8.
 *
 * Not the CLI itself: doctorMain.ts loads the repo's .env and pings the
 * BlueBubbles URL in it. Here the env file is 'absent', repoRoot is a temp
 * dir, and BlueBubbles is the in-repo fake on 127.0.0.1. No server is started
 * (nothing binds 5181; the fake BlueBubbles binds a random 127.0.0.1 port).
 *
 * Run: QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint2/doctor2.ts
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockRelay } from '../../packages/adapters/src/index.ts';
import { startFakeBlueBubblesServer } from '../../packages/adapters/src/testing.ts';
import { createSimulatedClock } from '../../packages/core/src/index.ts';
import { doctorFailed, formatChecks, runDoctor } from '../../apps/server/src/doctor.ts';

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`qa: refused ${url.host}`);
  return realFetch(input, init);
}) as typeof fetch;

const PASSWORD = 'bb-qa-pw-not-real-1218';
const NOW = '2026-12-18T15:00:00Z';
const repo = process.cwd();
const tciPath = join(repo, 'deploy', 'groups.tci.example.json');
const lisPath = join(repo, 'deploy', 'groups.lisbon.example.json');

const scratch = mkdtempSync(join(tmpdir(), 'trav-qa2-doctor-'));
const friends = JSON.parse(readFileSync(tciPath, 'utf8'));
const g = friends.groups[0];
g.groupId = 'grp_friends_example';
delete g.familyMode;
g.allAdults = true;
for (const m of g.members) delete m.birthDate;
const friendsPath = join(scratch, 'friends.json');
writeFileSync(friendsPath, JSON.stringify(friends, null, 2));

const cases: [string, string][] = [
  ['TCI example as shipped', tciPath],
  ['Lisbon example as shipped (placeholders)', lisPath],
  ['Lisbon scratch copy, placeholders filled, Dean operator', process.env['QA_LISBON_GROUPS'] ?? ''],
  ['friends variant: no birth dates, allAdults (Q8)', friendsPath],
];

const out: string[] = [];
for (const [label, path] of cases) {
  if (path === '') continue;
  const dir = mkdtempSync(join(tmpdir(), 'trav-qa2-doc-'));
  const fakeRoot = join(dir, 'repo');
  mkdirSync(join(fakeRoot, '.trav'), { recursive: true });
  const clock = createSimulatedClock(NOW);
  const mirror = createMockRelay({
    vendor: 'bluebubbles',
    clock,
    line: 'trav.qa.line@example.com',
    apiKey: PASSWORD,
    webhookSecret: 'c4'.repeat(32),
    privateApi: false,
    chats: [],
  });
  const bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
  const env: Record<string, string> = {
    TRAV_OFFLINE: '1',
    TRAV_STATE_DIR: join(dir, 'state'),
    TRAV_SERVER_DB: join(fakeRoot, '.trav', 'trav.sqlite'),
    TRAV_SERVER_GROUPS: path,
    TRAV_RELAY_PORT: '0',
    TRAV_RELAY_VENDOR: 'bluebubbles',
    TRAV_RELAY_LIVE: '1',
    TRAV_RELAY_API_KEY: PASSWORD,
    TRAV_RELAY_WEBHOOK_SECRET: 'c4'.repeat(32),
    TRAV_RELAY_LINE: 'trav.qa.line@example.com',
    TRAV_BLUEBUBBLES_URL: bb.origin,
    TRAV_BOOKINGS: 'off',
    TRAV_HOLIDAYS: 'static',
  };
  const t0 = performance.now();
  const checks = await runDoctor({ env, repoRoot: fakeRoot, envFile: 'absent', clock });
  out.push('', `=============== ${label}`);
  out.push(`--- doctor → exit ${doctorFailed(checks) ? 1 : 0} (${String(Math.round(performance.now() - t0))} ms)`);
  out.push(
    formatChecks(checks)
      .replaceAll(bb.origin, '<fake-bb>')
      .replaceAll(dir, '<tmp>')
      .replaceAll(scratch, '<scratch>')
      .replaceAll(repo, '<repo>'),
  );
  await bb.close();
  rmSync(dir, { recursive: true, force: true });
}
rmSync(scratch, { recursive: true, force: true });
console.log(out.join('\n'));
process.exit(0);
