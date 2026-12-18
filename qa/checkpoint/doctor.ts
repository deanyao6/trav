/**
 * QA checkpoint (2026-12-18): `pnpm server:doctor` and the server start against
 * variants of deploy/groups.tci.example.json, on temp state only.
 *
 * Never reads the repo's .env or .trav/: runDoctor gets a temp repoRoot and
 * envFile 'absent'; the start mirrors apps/server/src/main.ts (readGroupsFile,
 * createTravServer, listen on 127.0.0.1 port 0, the server.started line), with
 * the in-repo fake BlueBubbles server on 127.0.0.1. Nothing else is contacted.
 *
 * Run: node --import tsx qa/checkpoint/doctor.ts
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockRelay } from '../../packages/adapters/src/index.ts';
import { startFakeBlueBubblesServer } from '../../packages/adapters/src/testing.ts';
import { createSimulatedClock } from '../../packages/core/src/index.ts';
import { resolveServerConfig, describeServerConfig } from '../../apps/server/src/config.ts';
import { formatChecks, doctorFailed, runDoctor } from '../../apps/server/src/doctor.ts';
import { createLogger, errorKind, startFailureWhy } from '../../apps/server/src/log.ts';
import { readGroupsFile } from '../../apps/server/src/provision.ts';
import { createTravServer } from '../../apps/server/src/server.ts';
import { tciExample } from './tciFixtures.ts';

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`qa: refused ${url.host}`);
  return realFetch(input, init);
}) as typeof fetch;

const PASSWORD = 'bb-qa-pw-not-real-1218';
const SECRET = 'c4'.repeat(32);
const LINE = 'trav.qa.line@example.com';
const NOW = '2026-12-18T15:00:00Z';

type File = ReturnType<typeof tciExample>;

function variants(): [string, File][] {
  const a = tciExample();
  const b = tciExample();
  delete b.groups[0]!.familyMode;
  delete b.groups[0]!.members.find((m) => m.name === 'Kit')!.birthDate;
  const c = tciExample();
  c.groups[0]!.members.find((m) => m.name === 'Kit')!.birthDate = '2012-20-01';
  const friends = (allAdults: boolean): File => {
    const f = tciExample();
    const g = f.groups[0]!;
    g.groupId = 'grp_friends_example';
    delete g.familyMode;
    if (allAdults) g.allAdults = true;
    for (const m of g.members) delete m.birthDate;
    return f;
  };
  const c2 = tciExample();
  delete c2.groups[0]!.familyMode;
  c2.groups[0]!.members.find((m) => m.name === 'Kit')!.birthDate = '2012-20-01';
  return [
    ['(a) TCI example as shipped (familyMode true, Kit 2012-01-20)', a],
    ['(b) Kit birth date removed, no familyMode', b],
    ['(c) Kit birth date mistyped "2012-20-01" (familyMode true, as shipped)', c],
    ['(c2) mistyped "2012-20-01" and no familyMode', c2],
    ['(d) friends file, no birth dates, allAdults: true', friends(true)],
    ['(d2) friends file, no birth dates, no allAdults', friends(false)],
  ];
}

const out: string[] = [];
for (const [label, file] of variants()) {
  const dir = mkdtempSync(join(tmpdir(), 'trav-qa-doctor-'));
  const fakeRoot = join(dir, 'repo');
  mkdirSync(join(fakeRoot, '.trav'), { recursive: true });
  const groupsPath = join(dir, 'groups.json');
  writeFileSync(groupsPath, JSON.stringify(file, null, 2));
  const clock = createSimulatedClock(NOW);
  const mirror = createMockRelay({
    vendor: 'bluebubbles',
    clock,
    line: LINE,
    apiKey: PASSWORD,
    webhookSecret: SECRET,
    privateApi: false,
    chats: [
      {
        chatId: file.groups[0]!.chatId,
        participants: file.groups[0]!.members.map((m) => m.addresses[0]!),
      },
    ],
  });
  const bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
  const env: Record<string, string> = {
    TRAV_OFFLINE: '1',
    TRAV_STATE_DIR: join(dir, 'state'),
    TRAV_SERVER_DB: join(fakeRoot, '.trav', 'trav.sqlite'),
    TRAV_SERVER_GROUPS: groupsPath,
    TRAV_RELAY_PORT: '0',
    TRAV_RELAY_VENDOR: 'bluebubbles',
    TRAV_RELAY_LIVE: '1',
    TRAV_RELAY_API_KEY: PASSWORD,
    TRAV_RELAY_WEBHOOK_SECRET: SECRET,
    TRAV_RELAY_LINE: LINE,
    TRAV_BLUEBUBBLES_URL: bb.origin,
    TRAV_BOOKINGS: 'off',
    TRAV_HOLIDAYS: 'static',
  };
  out.push('', `=============== ${label}`);
  const doctor = async (when: string): Promise<void> => {
    const checks = await runDoctor({ env, repoRoot: fakeRoot, envFile: 'absent', clock });
    out.push(`--- pnpm server:doctor (${when}) → exit ${doctorFailed(checks) ? 1 : 0}`);
    out.push(formatChecks(checks).replaceAll(bb.origin, '<fake-bb>').replaceAll(dir, '<tmp>'));
  };
  await doctor('before the first start');
  out.push('--- pnpm server (start)');
  const logs: string[] = [];
  try {
    const config = { ...resolveServerConfig(env, []), sqlitePath: env['TRAV_SERVER_DB']! };
    const log = createLogger({ clock, write: (l) => logs.push(l) });
    const groups = readGroupsFile(groupsPath, clock.now());
    const server = createTravServer({ config, env, clock, log, groups, timers: false, voice: 'log' });
    const bound = await server.listen();
    log.info('server.started', {
      ...describeServerConfig(config),
      env: 'shell',
      port: '<port>',
      mode: server.relayConfig.live ? 'live' : 'mock',
      bookings: server.bookings,
      fx: server.sources.fx,
      imports: server.sources.imports,
      weather: server.sources.weather,
      holidays: server.holidays,
    });
    void bound;
    await server.idle();
    await server.tick();
    const sent = mirror.sends();
    for (const l of logs) out.push(l.replaceAll(dir, '<tmp>'));
    out.push(`(messages sent at start: ${String(sent.length)})`);
    for (const s of sent) out.push(`  trav → ${s.chat.kind}: ${s.text ?? ''}`);
    await server.close();
  } catch (e) {
    for (const l of logs) out.push(l.replaceAll(dir, '<tmp>'));
    out.push(
      JSON.stringify({
        level: 'error',
        event: 'server.failed',
        kind: errorKind(e),
        code: (e as NodeJS.ErrnoException | undefined)?.code ?? null,
        why: startFailureWhy(e),
      }),
    );
    out.push(`(raw error message, not printed by main.ts: ${e instanceof Error ? e.message : String(e)})`);
  }
  await doctor('after the start');
  await bb.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(out.join('\n'));
process.exit(0);
