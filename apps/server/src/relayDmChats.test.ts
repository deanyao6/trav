/** T-229 r2: each member's DM thread id, kept across restarts in the runtime store. */
import { describe, expect, it } from 'vitest';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { DM_CHAT_NAMESPACE, createRelayDmChatStore } from './relayDmChats.js';

const stores = () =>
  createMemoryStores({
    clock: createSimulatedClock('2026-03-14T21:40:00+01:00'),
    ids: createDeterministicIdGenerator('dm'),
  });

describe('relay DM thread ids (relayDmChats.ts)', () => {
  it('remembers the last thread per address, survives a restart, and keeps nothing else', () => {
    const s = stores();
    const a = createRelayDmChatStore(s);
    expect(a.get('+16175550101')).toBeUndefined();
    a.set('+16175550101', 'iMessage;-;+16175550101');
    a.set('+16175550101', 'any;-;+16175550101');
    a.set('dad@example.com', 'any;-;dad@example.com');
    // A restart: a new store over the same tables.
    const b = createRelayDmChatStore(s);
    expect(b.get('+16175550101')).toBe('any;-;+16175550101');
    expect(b.get('dad@example.com')).toBe('any;-;dad@example.com');
    const rows = s.group.runtime.list(DM_CHAT_NAMESPACE, { groupId: null });
    expect(rows.map((r) => [r.key, r.value])).toEqual([
      ['+16175550101', { chatGuid: 'any;-;+16175550101' }],
      ['dad@example.com', { chatGuid: 'any;-;dad@example.com' }],
    ]);
  });

  it('is bounded: the oldest addresses go past the cap', () => {
    const s = stores();
    const a = createRelayDmChatStore(s, 2);
    a.set('+16175550101', 'any;-;+16175550101');
    a.set('+16175550102', 'any;-;+16175550102');
    a.set('+16175550103', 'any;-;+16175550103');
    expect(a.get('+16175550101')).toBeUndefined();
    expect(createRelayDmChatStore(s, 2).get('+16175550103')).toBe('any;-;+16175550103');
    expect(s.group.runtime.list(DM_CHAT_NAMESPACE, { groupId: null })).toHaveLength(2);
  });
});
