/**
 * T-244 on the real server loop (SQLite stores, the mock relay, offline):
 * the lead's "spend" DM is answered from `.trav/spend.json`; the group never
 * sees a number; at 80% of TRAV_LIVE_BUDGET_USD the lead gets one DM, once,
 * also across a restart; the log names the group and the level only.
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

const LISBON: ProvisionedGroup = {
  groupId: 'grp_lisbon',
  name: 'Lisbon',
  chatId: 'chat_lisbon',
  currency: 'EUR',
  members: [
    { memberId: 'mem_dean', name: 'Dean', address: DEAN, birthDate: '1996-01-01', role: 'lead' },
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

function boot(w: World, life: string): TravServer {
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
    groups: [LISBON],
  });
  servers.push(server);
  return server;
}

const inGroup = (mock: MockRelay, from: string, text: string) =>
  mock.memberMessage({ chat: { kind: 'group', chatId: 'chat_lisbon' }, from, text });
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

describe('T-244 on the server', () => {
  it("the lead's DM gets the numbers from .trav/spend.json; the group and Dad never see one", async () => {
    const w = world(10);
    const s = boot(w, 'a');
    await deliver(s, inDm(w.mock!, DEAN, 'spend'));
    expect(sends(w, DEAN)).toContain(
      `what i've cost to run, estimated from this machine's count:
today $1.25 · this trip $10 · $35 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    );
    await deliver(s, inGroup(w.mock!, DAD, '@trav spend'));
    await deliver(s, inDm(w.mock!, DAD, 'how much have you spent?'));
    for (const t of [...sends(w, 'group'), ...sends(w, DAD)]) expect(t).not.toMatch(/\$\d/);
    expect(sends(w, 'group')).toContain(
      'what i cost to run is for the trip lead. they can DM me "spend"',
    );
    for (const l of w.logs) expect(l).not.toMatch(/\$\d|estimatedUsd/);
  });

  it('at 80%: one DM to the lead, never the group; a restart never resends; the log has no amount', async () => {
    const w = world(37);
    const a = boot(w, 'a');
    await deliver(a, inGroup(w.mock!, DAD, '@trav hi'));
    const alerts = (): string[] =>
      sends(w, DEAN).filter((t) => t.startsWith("heads up: i've used 82%"));
    expect(alerts()).toHaveLength(1);
    for (const t of [...sends(w, 'group'), ...sends(w, DAD)]) expect(t).not.toMatch(/\$\d/);
    await deliver(a, inGroup(w.mock!, DAD, '@trav hi again'));
    expect(alerts()).toHaveLength(1);
    await a.close();
    servers.splice(servers.indexOf(a), 1);

    const b = boot(w, 'b');
    await deliver(b, inGroup(w.mock!, DEAN, '@trav hello'));
    expect(alerts()).toHaveLength(1);
    const sent = w.logs.filter((l) => l.includes('spend.alert_sent'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('"kind":"level_80"');
    for (const l of w.logs) expect(l).not.toMatch(/\$\d|estimatedUsd/);
  });
});
