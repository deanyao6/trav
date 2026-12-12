/**
 * T-227 (D-057): the server's bookings switch. Off by default on a live relay
 * line, `on` there refused at startup (every provider is a mock), on by
 * default everywhere else (the dev demo is unchanged). `/healthz` and the
 * server object say which.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { BARCELONA, BARCELONA_NOW, BOOKINGS_OFF_TEXT } from '@trav/agent';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { BOOKINGS_ON_LIVE_REFUSED, resolveServerBookings } from './bookings.js';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import { barcelonaAddresses } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

/** Every live gate set (photon): the relay config reads live. Nothing is sent by these tests. */
const LIVE = {
  TRAV_RELAY_LIVE: '1',
  TRAV_RELAY_VENDOR: 'photon',
  TRAV_RELAY_API_KEY: 'test-key-not-real',
  TRAV_RELAY_LINE: '+15550000000',
} as const;

const servers: TravServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

function boot(env: Record<string, string>, demo = false): TravServer {
  const clock = createSimulatedClock(BARCELONA_NOW);
  const ids = createDeterministicIdGenerator('srv');
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      ...(demo ? { demo: 'barcelona' as const } : {}),
    },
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

describe('resolveServerBookings', () => {
  it('off a live line: on unless the env says off', () => {
    expect(resolveServerBookings(undefined, { live: false })).toBe('on');
    expect(resolveServerBookings('off', { live: false })).toBe('off');
    expect(resolveServerBookings('on', { live: false })).toBe('on');
  });

  it('on a live line: off by default; on is refused while the providers are mocks', () => {
    expect(resolveServerBookings(undefined, { live: true })).toBe('off');
    expect(resolveServerBookings('off', { live: true })).toBe('off');
    expect(() => resolveServerBookings('on', { live: true })).toThrow(BOOKINGS_ON_LIVE_REFUSED);
    expect(() => resolveServerBookings('on', { live: true, mockProviders: true })).toThrow(
      /every booking provider is still a mock/,
    );
    expect(resolveServerBookings('on', { live: true, mockProviders: false })).toBe('on');
  });

  it('anything but on or off is refused, with the variable named', () => {
    expect(() => resolveServerBookings('yes', { live: false })).toThrow(
      /^TRAV_BOOKINGS must be on or off$/,
    );
  });
});

describe('createTravServer', () => {
  it('a live line boots with bookings off, and /healthz says so', () => {
    const server = boot(LIVE);
    expect(server.relayConfig.live).toBe(true);
    expect(server.bookings).toBe('off');
    expect(server.runtime.bookings).toBe('off');
    expect(server.health().bookings).toBe('off');
  });

  it('a live line with TRAV_BOOKINGS=on refuses to start', () => {
    expect(() => boot({ ...LIVE, TRAV_BOOKINGS: 'on' })).toThrow(BOOKINGS_ON_LIVE_REFUSED);
  });

  it('the fake relay (and the dev demo) keeps bookings on', () => {
    expect(boot({}).health().bookings).toBe('on');
    // The demo is never live, whatever the env says.
    expect(boot({ ...LIVE, TRAV_BOOKINGS: 'on' }, true).health().bookings).toBe('on');
  });

  it('the demo with TRAV_BOOKINGS=off: the Razzmatazz ask over the relay gets the honest line, nothing bought', async () => {
    const server = boot({ TRAV_BOOKINGS: 'off' }, true);
    expect(server.health().bookings).toBe('off');
    const signed = await server.mock.memberMessage({
      chat: { kind: 'group', chatId: BARCELONA.conversationId },
      from: barcelonaAddresses().get('mem_dean')!,
      text: "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
      vendorMessageId: 'v1',
    });
    const outcome = await server.relay.handleWebhook(signed);
    await outcome.delivered;
    await server.idle();
    await server.paced.tick();
    const sends = server.mock.sends();
    expect(sends.map((s) => s.text)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(sends.every((s) => s.media.length === 0)).toBe(true);
    const types = server.stores.group.audit.listByGroup(BARCELONA.groupId).map((e) => e.type);
    expect(types).not.toContain('proposal.created');
    expect(types).not.toContain('booking.completed');
  });
});
