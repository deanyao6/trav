/**
 * T-235 (D-066): the runtime with `imports: 'off'` (a live line) wires no
 * card, email or album source and never offers one. Card import, email
 * import and photos can't be turned on (one honest line, nothing changed),
 * turning one off still works, the DM settings view lists only what this
 * line has, and the import entry points refuse. `imports` unset is
 * unchanged (control).
 */
import { describe, expect, it } from 'vitest';
import {
  createMockAlbum,
  createMockEmailReceiptSource,
  createOfflineReceiptEmailParser,
} from '@trav/adapters';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, defaultConsent, isReaction } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness } from '../runtime.testkit.js';
import * as T from './text.js';

const G = BARCELONA.groupId;

function only(r: TurnResult): OutboundMessage {
  const msgs = r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
  expect(msgs).toHaveLength(1);
  return msgs[0]!;
}

const off = () =>
  harness({
    runtime: {
      imports: 'off',
      fx: false,
      album: createMockAlbum({ clock: createSimulatedClock(BARCELONA_NOW) }),
    },
  });

describe('T-235: imports off', () => {
  it('the runtime wires no card provider and no album, and says fx none and imports off', () => {
    const h = off();
    expect(h.runtime.imports).toBe('off');
    expect(h.runtime.fx).toBe('none');
    expect(h.runtime.transactions).toBeUndefined();
    expect(h.runtime.scheduler.list().filter((j) => j.kind === 'card_import')).toEqual([]);
  });

  it('control: imports unset keeps the mock card source and the fixture rates', () => {
    const h = harness();
    expect(h.runtime.imports).toBe('on');
    expect(h.runtime.fx).toBe('fixture');
    expect(h.runtime.transactions).toBeDefined();
  });

  it('card import, email import and photos on: one honest line each, consent unchanged', async () => {
    const h = off();
    for (const [line, text, note] of [
      ['card import on', T.IMPORTS_UNAVAILABLE_TEXT, 'consent:cardImport:unavailable'],
      ['turn on email import', T.IMPORTS_UNAVAILABLE_TEXT, 'consent:emailImport:unavailable'],
      ['photos on', T.PHOTOS_UNAVAILABLE_TEXT, 'consent:photos:unavailable'],
    ] as const) {
      const r = await h.dm('h_arjun', line);
      expect(only(r).text, line).toBe(text);
      expect(r.note, line).toContain(note);
    }
    const consent = h.runtime.stores.private.getConsent('mem_arjun', G);
    expect(consent?.cardImport ?? false).toBe(false);
    expect(consent?.emailImport ?? false).toBe(false);
    expect(consent?.photos ?? false).toBe(false);
    expect(h.auditTypes().filter((t) => t === 'consent.changed')).toEqual([]);
    expect(h.runtime.scheduler.list().filter((j) => j.kind === 'card_import')).toEqual([]);
  });

  it('a consent left on from before can still be turned off', async () => {
    const h = off();
    h.runtime.stores.private.putConsent('mem_arjun', {
      ...defaultConsent('mem_arjun', G, h.clock.now()),
      cardImport: true,
    });
    const r = await h.dm('h_arjun', 'card import off');
    expect(only(r).text).not.toBe(T.IMPORTS_UNAVAILABLE_TEXT);
    expect(h.runtime.stores.private.getConsent('mem_arjun', G)?.cardImport).toBe(false);
  });

  it('the DM settings view lists only roasts and memory', async () => {
    const h = off();
    const text = only(await h.dm('h_arjun', 'settings')).text;
    expect(text).toMatch(/yours: roasts \w+ · memory across trips \w+/);
    expect(text).not.toMatch(/card|email|photos/);
  });

  it('the import entry points refuse; nothing is read or logged', async () => {
    const h = off();
    await expect(
      h.runtime.agent.importEmailReceipts({
        groupId: G,
        ownerMemberId: 'mem_arjun',
        source: createMockEmailReceiptSource(),
        parser: createOfflineReceiptEmailParser(),
      }),
    ).rejects.toThrow(/email import is off on this line/);
    await expect(
      h.runtime.agent.importCardTransactions({ groupId: G, ownerMemberId: 'mem_arjun' }),
    ).rejects.toThrow(/card import is off on this line/);
    expect(h.runtime.stores.private.listPendingItems('mem_arjun', G, 'pending')).toEqual([]);
  });

  it('VOICE: the new lines are lowercase, short, and never promise a source', () => {
    for (const t of [T.IMPORTS_UNAVAILABLE_TEXT, T.PHOTOS_UNAVAILABLE_TEXT]) {
      expect(t).toBe(t.toLowerCase());
      expect(t.length).toBeLessThan(120);
      expect(t).not.toMatch(/[!]|—/);
    }
  });
});
