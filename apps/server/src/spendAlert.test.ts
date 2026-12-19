/**
 * T-244 on the real server loop (SQLite stores, the mock relay, offline),
 * two chats on one Mac: Lisbon (Dean, the operator and lead; Dad) and TCI
 * (Mom, the lead; Lily, 14; Dean again, same address). The operator's
 * "spend" DM is answered from `.trav/spend.json`; nobody else ever sees a
 * number; at 80% of TRAV_LIVE_BUDGET_USD the operator gets one DM, once,
 * whichever chat's turn crossed the line, also across a restart and an old
 * server's rewrite of spend.json; the log has the level and a count only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MockRelay, SignedWebhook } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const DEAN = '+12135550121';
const DAD = '+12135550122';
const MOM = '+12135550123';
const LILY = '+12135550124';

const LISBON: ProvisionedGroup = {
  groupId: 'grp_lisbon',
  name: 'Lisbon',
  chatId: 'chat_lisbon',
  currency: 'EUR',
  members: [
    {
      memberId: 'mem_dean',
      name: 'Dean',
      address: DEAN,
      birthDate: '1996-01-01',
      role: 'lead',
      operator: true,
    },
    { memberId: 'mem_dad', name: 'Dad', address: DAD, birthDate: '1964-05-05' },
  ],
  trip: {
    tripId: 'trip_lisbon',
    name: 'Lisbon',
    city: 'Lisbon',
    countryCode: 'PT',
    timeZone: 'Europe/Lisbon',
    startDate: '2026-12-13',
    endDate: '2026-12-17',
  },
};

const TCI: ProvisionedGroup = {
  groupId: 'grp_tci',
  name: 'TCI',
  chatId: 'chat_tci',
  currency: 'USD',
  members: [
    { memberId: 'mem_mom', name: 'Mom', address: MOM, birthDate: '1970-02-02', role: 'lead' },
    { memberId: 'mem_lily', name: 'Lily', address: LILY, birthDate: '2012-03-03' },
    {
      memberId: 'mem_dean_tci',
      name: 'Dean',
      address: DEAN,
      birthDate: '1996-01-01',
      operator: true,
    },
  ],
  trip: {
    tripId: 'trip_tci',
    name: 'TCI',
    city: 'Providenciales',
    countryCode: 'TC',
    timeZone: 'America/Grand_Turk',
    startDate: '2026-12-13',
    endDate: '2026-12-20',
  },
};

/** The same two chats with nobody flagged: the first adult lead in file order is the fallback. */
const unflag = (g: ProvisionedGroup): ProvisionedGroup => ({
  ...g,
  members: g.members.map(({ operator: _o, ...m }) => m),
});

interface World {
  readonly dir: string;
  readonly clock: SimulatedClock;
  readonly logs: string[];
  mock?: MockRelay;
}

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(estimatedUsd: number): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'state'), { recursive: true });
  writeFileSync(
    join(dir, 'state', 'spend.json'),
    JSON.stringify({
      calls: 40,
      inputTokens: 1,
      outputTokens: 1,
      estimatedUsd,
      byModel: {},
      updatedAt: '2026-12-14T09:00:00.000Z',
      byHour: {
        '2026-12-13T12': { calls: 20, estimatedUsd: estimatedUsd - 1.25 },
        '2026-12-14T09': { calls: 20, estimatedUsd: 1.25 },
      },
    }),
  );
  return { dir, clock: createSimulatedClock('2026-12-14T10:00:00+00:00'), logs: [] };
}

function boot(
  w: World,
  life: string,
  groups: readonly ProvisionedGroup[] = [LISBON, TCI],
): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    },
    env: {
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: join(w.dir, 'state'),
      TRAV_WEATHER: 'none',
      TRAV_LIVE_BUDGET_USD: '45',
    },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: (l) => w.logs.push(l) }),
    mockRelay: (chats) => {
      w.mock ??= createMockRelay({
        vendor: 'photon',
        clock: w.clock,
        chats,
        media: createMemoryMediaHost(),
      });
      return w.mock;
    },
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
    groups,
  });
  servers.push(server);
  return server;
}

const inGroup = (mock: MockRelay, from: string, text: string, chatId = 'chat_lisbon') =>
  mock.memberMessage({ chat: { kind: 'group', chatId }, from, text });
const inDm = (mock: MockRelay, from: string, text: string) =>
  mock.memberMessage({ chat: { kind: 'dm', address: from }, from, text });

async function deliver(s: TravServer, hook: Promise<SignedWebhook>): Promise<void> {
  await (
    await s.relay.handleWebhook(await hook)
  ).delivered;
  await s.idle();
  await s.paced.tick();
}

function sends(w: World, to: 'group' | string): string[] {
  return (w.mock?.sends() ?? [])
    .filter((s) =>
      to === 'group' ? s.chat.kind === 'group' : s.chat.kind === 'dm' && s.chat.address === to,
    )
    .map((s) => s.text);
}

/** Everything sent anywhere but `address`'s DM. */
function sendsNotTo(w: World, address: string): string[] {
  return (w.mock?.sends() ?? [])
    .filter((s) => !(s.chat.kind === 'dm' && s.chat.address === address))
    .map((s) => s.text);
}

describe('T-244 on the server', () => {
  it("the operator's DM gets the numbers from .trav/spend.json; the lead, Dad and the groups never see one", async () => {
    const w = world(10);
    const s = boot(w, 'a');
    await deliver(s, inDm(w.mock!, DEAN, 'spend'));
    expect(sends(w, DEAN)).toContain(
      `what i've cost to run, estimated from this machine's count:
today $1.25 · since this trip began $10, all chats on this machine · $35 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    );
    await deliver(s, inGroup(w.mock!, DAD, '@trav spend'));
    await deliver(s, inDm(w.mock!, MOM, 'spend'));
    await deliver(s, inDm(w.mock!, DAD, 'how much have you spent?'));
    await deliver(s, inGroup(w.mock!, LILY, '@trav spend', 'chat_tci'));
    for (const t of sendsNotTo(w, DEAN)) expect(t).not.toMatch(/\$\d/);
    expect(sends(w, 'group')).toContain(
      'what i cost to run is for whoever set me up. they can DM me "spend"',
    );
    expect(sends(w, MOM)).toContain(
      'what i cost to run goes to whoever set me up, so i keep it with them',
    );
    for (const l of w.logs) expect(l).not.toMatch(/\$\d|estimatedUsd/);
  });

  it('at 82%: a minor\'s "@trav hi" in TCI sends one DM to the operator (in Lisbon), nobody else; never again', async () => {
    const w = world(37);
    const a = boot(w, 'a');
    await deliver(a, inGroup(w.mock!, LILY, '@trav hi', 'chat_tci'));
    const alerts = (): string[] =>
      sends(w, DEAN).filter((t) => t.startsWith("heads up: i've used 82%"));
    expect(alerts()).toEqual([
      `heads up: i've used 82% of my model budget on this machine ($37 of $45, estimated)
past $45 i switch to fixed replies. DM me "spend" any time`,
    ]);
    for (const t of sendsNotTo(w, DEAN)) {
      expect(t).not.toMatch(/\$\d/);
      expect(t).not.toMatch(/^heads up/);
    }
    await deliver(a, inGroup(w.mock!, LILY, '@trav hi again', 'chat_tci'));
    await deliver(a, inGroup(w.mock!, DAD, '@trav hi'));
    expect(alerts()).toHaveLength(1);
    expect((w.mock?.sends() ?? []).filter((s) => s.text.startsWith('heads up'))).toHaveLength(1);
    await a.close();
    servers.splice(servers.indexOf(a), 1);

    const b = boot(w, 'b');
    await deliver(b, inGroup(w.mock!, DEAN, '@trav hello'));
    expect(alerts()).toHaveLength(1);
    const sent = w.logs.filter((l) => l.includes('spend.alert_sent'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('"kind":"level_80"');
    expect(sent[0]).toContain('"count":1');
    expect(sent[0]).not.toMatch(/groupId|mem_/);
    for (const l of w.logs) expect(l).not.toMatch(/\$\d|estimatedUsd/);
  });

  it('an old server rewriting spend.json after the claim never causes a second DM', async () => {
    const w = world(37);
    const a = boot(w, 'a');
    await deliver(a, inGroup(w.mock!, DAD, '@trav hi'));
    const heads = (): string[] =>
      (w.mock?.sends() ?? []).filter((s) => s.text.startsWith('heads up')).map((s) => s.text);
    expect(heads()).toHaveLength(1);
    // main-era code: its own shape (no byHour, hourlyFrom or claims), a little more spent
    writeFileSync(
      join(w.dir, 'state', 'spend.json'),
      JSON.stringify({
        calls: 41,
        inputTokens: 2,
        outputTokens: 2,
        estimatedUsd: 37.5,
        byModel: {},
        updatedAt: '2026-12-14T09:30:00.000Z',
      }),
    );
    await deliver(a, inGroup(w.mock!, DAD, '@trav hi again'));
    expect(heads()).toHaveLength(1);
    await a.close();
    servers.splice(servers.indexOf(a), 1);
    const b = boot(w, 'b');
    await deliver(b, inGroup(w.mock!, MOM, '@trav hello', 'chat_tci'));
    expect(heads()).toHaveLength(1);
  });

  it('nobody flagged: the first adult lead in groups-file order gets the one DM', async () => {
    const w = world(37);
    const s = boot(w, 'a', [unflag(TCI), unflag(LISBON)]);
    await deliver(s, inGroup(w.mock!, DAD, '@trav hi'));
    const heads = (w.mock?.sends() ?? []).filter((x) => x.text.startsWith('heads up'));
    expect(heads.map((x) => (x.chat.kind === 'dm' ? x.chat.address : 'group'))).toEqual([MOM]);
  });
});

describe('T-307 r1 #4: a server with no groups file never reads the chat-set "everyone\'s 18+" for spend', () => {
  it('stored groups, no file: an unknown-age lead who said "everyone\'s 18+" gets the not-for-you line', async () => {
    const w = world(10);
    // first start with a file: Dean (the lead) has no birth date, nobody is flagged
    const { birthDate: _b, ...deanNoDate } = LISBON.members[0]!;
    const lisbon: ProvisionedGroup = unflag({
      ...LISBON,
      members: [{ ...deanNoDate, operator: false }, LISBON.members[1]!],
    });
    const a = boot(w, 'a', [lisbon]);
    await a.close();
    servers.splice(servers.indexOf(a), 1);
    // restart with no groups file: the stored chat is still served
    const b = boot(w, 'b', []);
    await deliver(b, inGroup(w.mock!, DEAN, "@trav everyone's 18+"));
    expect(b.stores.group.groups.get('grp_lisbon')?.settings.allAdultsConfirmed).toBe(true);
    // the trip-preferences DM opened on the first start: answered, so "spend" is read as one (T-340)
    await deliver(b, inDm(w.mock!, DEAN, 'skip'));
    await deliver(b, inDm(w.mock!, DEAN, 'spend'));
    expect(sends(w, DEAN)).toContain(
      'what i cost to run goes to whoever set me up, so i keep it with them',
    );
    for (const t of w.mock?.sends() ?? []) expect(t.text).not.toMatch(/\$\d/);
  });
});
