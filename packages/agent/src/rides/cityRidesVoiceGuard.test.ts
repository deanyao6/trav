/**
 * T-274 r2 #1: a ride line that fails the send path's voice check is never
 * sent. The turn falls through to the one main would have given: no throw,
 * no "something went wrong", no `booking.failed` row (offline, voice strict).
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { RideEvent, TurnResult } from '../loop.js';
import { harness } from '../runtime.testkit.js';
import type * as CityRides from './cityRides.js';

vi.mock('./cityRides.js', async (importOriginal) => {
  const real = await importOriginal<typeof CityRides>();
  return {
    ...real,
    // every answer gets a first message far past §3.1 (279 chars)
    cityRideTurn: (...args: Parameters<typeof real.cityRideTurn>) => {
      const r = real.cityRideTurn(...args);
      return r === undefined
        ? r
        : { ...r, messages: [`${'taxi '.repeat(80)}`, ...r.messages.slice(1)] };
    },
  };
});

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((m): m is OutboundMessage => !isReaction(m)).map((m) => m.text);

describe('T-274 r2 #1: the voice guard', () => {
  it('a too-long ride line falls through to the turn with ride links off', async () => {
    const events: RideEvent[] = [];
    const on = harness({ runtime: { onRideEvent: (e) => events.push(e) } });
    const off = harness({ runtime: { rideLinks: 'off' } });
    for (const line of [
      '@trav how much is a taxi to sagrada familia?',
      '@trav get us an uber to sants',
    ]) {
      const y = await on.say('h_chase', line);
      const x = await off.say('h_chase', line);
      expect(y.note ?? '').not.toMatch(/^rides:links|^error/u);
      expect(texts(y)).toEqual(texts(x));
      expect(y.note).toBe(x.note);
      expect(texts(y).join('\n')).not.toContain('something went wrong');
    }
    // the trace: rule names only, once per held turn, no text and no member data
    expect(events).toEqual([
      { type: 'rides.voice_held', groupId: BARCELONA.groupId, rules: ['too_long'] },
      { type: 'rides.voice_held', groupId: BARCELONA.groupId, rules: ['too_long'] },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/taxi|chase|mem_|sagrada|sants/iu);
    // nothing about it in the audit log members can see, and no booking or error row
    expect(
      on.runtime.stores.group.audit
        .listByGroup(BARCELONA.groupId)
        .filter((e) => /rides|voice/u.test(e.type)),
    ).toEqual([]);
    expect(
      on.runtime.stores.group.audit
        .listByGroup(BARCELONA.groupId)
        .filter((e) => /failed|booking/u.test(e.type)),
    ).toEqual([]);
  });
});
