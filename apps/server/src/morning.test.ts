/**
 * T-232 (D-063): the morning message on the real server loop (SQLite stores,
 * the stored scheduler, `tick()` on the clock), for a provisioned Lisbon
 * group: the first trip day's ideas-only good morning goes out once at
 * 10:00 Lisbon time; a restart never sends it again; a server that was down
 * at 10:00 and comes back within the catch-up window still sends it, once;
 * one that comes back later skips it.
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
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const LISBON: ProvisionedGroup = {
  groupId: 'grp_lisbon',
  name: 'Lisbon',
  chatId: 'chat_lisbon',
  currency: 'EUR',
  members: [
    {
      memberId: 'mem_dean',
      name: 'Dean',
      address: '+12135550121',
      birthDate: '1996-01-01',
      role: 'lead',
    },
    {
      memberId: 'mem_dad',
      name: 'Dad',
      address: '+12135550122',
      birthDate: '1964-05-05',
      preferences: 'history, seafood and scenic views',
    },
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
  mock?: MockRelay;
}

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(startAt: string): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t232-'));
  dirs.push(dir);
  return { dir, clock: createSimulatedClock(startAt) };
}

function boot(w: World, life: string): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    },
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: join(w.dir, 'state') },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: () => undefined }),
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

function mornings(w: World): string[] {
  return (w.mock?.sends() ?? [])
    .filter((s) => s.chat.kind === 'group' && s.kind === 'message')
    .map((s) => s.text ?? '')
    .filter((t) => t.startsWith('morning, day'));
}

async function stop(s: TravServer): Promise<void> {
  servers.splice(servers.indexOf(s), 1);
  await s.close();
}

describe('T-232: the morning message on the server clock', () => {
  it('first trip day at 10:00 Lisbon: one ideas-only good morning; a restart never repeats it', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    expect(mornings(w)).toEqual([]);
    w.clock.set('2026-12-13T10:00:00+00:00');
    await a.tick();
    await a.paced.tick();
    expect(mornings(w)).toHaveLength(1);
    expect(mornings(w)[0]!.split('\n')[0]).toBe('morning, day 1 in Lisbon ☀️ ideas for today:');
    await stop(a);

    w.clock.set('2026-12-13T10:20:00+00:00');
    const b = boot(w, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(w)).toHaveLength(1);
  });

  it('down at 10:00, back at 11:15: the missed morning still goes out, once', async () => {
    const w = world('2026-12-13T09:00:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    await stop(a);
    w.clock.set('2026-12-13T11:15:00+00:00');
    const b = boot(w, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(w)).toHaveLength(1);
    await stop(b);
    const c = boot(w, 'c');
    await c.tick();
    await c.paced.tick();
    expect(mornings(w)).toHaveLength(1);
  });

  it('first boot at 10:40 (never queued) catches up; first boot at 13:00 skips the stale morning', async () => {
    const w = world('2026-12-13T10:40:00+00:00');
    const a = boot(w, 'a');
    await a.tick();
    await a.paced.tick();
    expect(mornings(w)).toHaveLength(1);

    const late = world('2026-12-13T13:00:00+00:00');
    const b = boot(late, 'b');
    await b.tick();
    await b.paced.tick();
    expect(mornings(late)).toEqual([]);
  });
});
