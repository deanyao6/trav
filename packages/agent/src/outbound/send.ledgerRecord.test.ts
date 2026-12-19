/**
 * T-290 (QA checkpoint Q1): the send path and code-written ledger lines
 * (`OutboundMessage.ledgerRecord`) in a family-mode group.
 *  - A record goes out as the "logged:" line does; the channel never sees the mark.
 *  - A record the minors screen still holds (her own DM, a drink word Trav's
 *    template carries) goes out in its neutral form (amounts, no description),
 *    same id and lane, screened in full: never silence after a ledger write.
 *  - Unmarked text (model-written or not a ledger record) is held as before.
 */
import { describe, expect, it } from 'vitest';
import type { Member, OutboundMessage } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import type { TranscriptMessage } from '@trav/adapters';
import { createSimulatorChannel } from '@trav/adapters';
import {
  GROUP_ID,
  NOW,
  barcelonaGroup,
  barcelonaMembers,
  barcelonaTrip,
  consentFor,
} from '../render/testkit.js';
import type { SendDeps } from './send.js';
import { sendOutbound } from './send.js';

const MINOR = 'mem_henry';

function harness(family = true) {
  const clock = createSimulatedClock(NOW);
  const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('lr') });
  const members: Member[] = barcelonaMembers().map((m) =>
    family && m.memberId === MINOR ? { ...m, birthDate: '2012-01-20', ageBand: 'under18' } : m,
  );
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: 'conv_barcelona',
        participants: members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const deps: SendDeps = {
    channel,
    group: barcelonaGroup(),
    members,
    trip: barcelonaTrip(),
    consent: consentFor(),
    audit: stores.group.audit,
    clock,
    handleFor: (id) => members.find((m) => m.memberId === id)?.senderId,
  };
  const sent = (): TranscriptMessage[] =>
    channel
      .transcript()
      .filter((e): e is TranscriptMessage => e.type === 'message' && e.direction === 'outbound');
  const causes = (): unknown[] =>
    stores.group.audit
      .listByGroup(GROUP_ID)
      .filter((e) => e.type === 'content.suppressed')
      .map((e) => e.payload['cause']);
  return { deps, sent, causes };
}

const FIXED = 'fixed: 2 cocktails €24 → €28 · €112 so far';

function record(text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    id: 'msg_fix',
    groupId: GROUP_ID,
    to: { kind: 'group' },
    text,
    ledgerRecord: { echoes: ['2 cocktails'] },
    ...extra,
  };
}

describe('T-290: ledger records on the send path', () => {
  it('a drink-named record goes to the group as written; the channel never sees the mark', async () => {
    const h = harness();
    const out = await sendOutbound(record(FIXED), h.deps);
    expect(out.suppressed).toBe(false);
    expect(out.sent).not.toBeNull();
    expect(h.sent().map((m) => m.text)).toEqual([FIXED]);
    expect(h.sent()[0]!.outbound).not.toHaveProperty('ledgerRecord');
    expect(out.outbound).not.toHaveProperty('ledgerRecord');
    expect(h.causes()).toEqual([]);
  });

  it('the same text without the mark is still held (model text is not widened)', async () => {
    const h = harness();
    const { ledgerRecord: _m, ...plain } = record(FIXED);
    const out = await sendOutbound(plain, h.deps);
    expect(out.suppressed).toBe(true);
    expect(h.sent()).toEqual([]);
    expect(h.causes()).toEqual(['minor_alcohol']);
  });

  it("to the minor's own DM: held whole, and her neutral line (no drink word) goes instead", async () => {
    const h = harness();
    const out = await sendOutbound(
      record(FIXED, { to: { kind: 'member', memberId: MINOR } }),
      h.deps,
    );
    expect(out.sent).not.toBeNull();
    expect(out.suppressions.map((s) => s.cause)).toEqual(['minor_alcohol']);
    expect(h.sent().map((m) => [m.dmHandle, m.text])).toEqual([
      ['h_henry', 'fixed: €24 → €28 · €112 so far'],
    ]);
    expect(h.causes()).toEqual(['minor_alcohol']);
  });

  it("a held record with a drink word outside the echoes falls back to the caller's neutral form", async () => {
    const h = harness();
    const out = await sendOutbound(
      record(`${FIXED} at the rum bar`, {
        ledgerRecord: { echoes: ['2 cocktails'], neutral: 'fixed: €24 → €28 · €112 so far' },
      }),
      h.deps,
    );
    expect(out.sent).not.toBeNull();
    expect(out.outbound.id).toBe('msg_fix');
    expect(h.sent().map((m) => m.text)).toEqual(['fixed: €24 → €28 · €112 so far']);
    const sentRows = h.deps.audit
      .listByGroup(GROUP_ID)
      .filter((e) => e.type === 'message.sent')
      .map((e) => e.payload['messageId']);
    expect(sentRows).toEqual(['msg_fix']);
  });

  it('a neutral form that is still restricted is held too: nothing restricted ever goes out', async () => {
    const h = harness();
    const out = await sendOutbound(
      record(FIXED, { ledgerRecord: { echoes: [], neutral: 'fixed: the rum €24 → €28' } }),
      h.deps,
    );
    expect(out.sent).toBeNull();
    expect(h.sent()).toEqual([]);
  });

  it('a non-family group: the record goes out unchanged', async () => {
    const h = harness(false);
    await sendOutbound(record(FIXED), h.deps);
    expect(h.sent().map((m) => m.text)).toEqual([FIXED]);
    expect(h.causes()).toEqual([]);
  });
});

describe('T-290 r2: neutral forms on the send path', () => {
  it('#3: a description that puts the minor in a drink plan goes out neutral, even to the group', async () => {
    const { deps, sent, causes } = harness();
    const text = 'fixed: tequila shots for henry €24 → €28 · €28 so far';
    const echoes = ['tequila shots for henry'];
    const r = await sendOutbound(record(text, { ledgerRecord: { echoes } }), deps);
    expect(r.suppressed).toBe(false);
    expect(sent().map((m) => m.text)).toEqual(['fixed: €24 → €28 · €28 so far']);
    expect(causes()).toEqual([]);
  });

  it('#3: the same line in a group with no minor is sent as written', async () => {
    const { deps, sent } = harness(false);
    const text = 'fixed: tequila shots for henry €24 → €28 · €28 so far';
    await sendOutbound(
      record(text, { ledgerRecord: { echoes: ['tequila shots for henry'] } }),
      deps,
    );
    expect(sent().map((m) => m.text)).toEqual([text]);
  });

  it("#2/#4: a caller's neutral form is what the minor's own DM gets", async () => {
    const { deps, sent } = harness();
    const text = 'your rum bar grace bay charge posted at €30, not €24. updated it on the tab';
    const neutral = 'your charge posted at €30, not €24. updated it on the tab';
    await sendOutbound(
      record(text, {
        to: { kind: 'member', memberId: MINOR },
        ledgerRecord: { echoes: ['rum bar grace bay'], neutral },
      }),
      deps,
    );
    expect(sent().map((m) => m.text)).toEqual([neutral]);
  });
});

describe('T-305 (correctness review C): a group whose ages are unconfirmed', () => {
  /** No minor, Henry's age unknown, no allAdults: not family mode, ages unconfirmed. */
  function unconfirmedHarness() {
    const h = harness(false);
    const members = h.deps.members.map((m) => {
      if (m.memberId !== MINOR) return m;
      const { birthDate: _b, ...rest } = m;
      return { ...rest, ageBand: 'unknown' as const };
    });
    const group = barcelonaGroup();
    const deps: SendDeps = {
      ...h.deps,
      members,
      group: { ...group, settings: { ...group.settings, allAdultsConfirmed: false } },
    };
    return { ...h, deps };
  }

  it('a held record falls back to its neutral form; a neutral form still restricted is held too', async () => {
    const a = unconfirmedHarness();
    await sendOutbound(
      record(`${FIXED} at the rum bar`, {
        ledgerRecord: { echoes: ['2 cocktails'], neutral: 'fixed: €24 → €28 · €112 so far' },
      }),
      a.deps,
    );
    expect(a.sent().map((m) => m.text)).toEqual(['fixed: €24 → €28 · €112 so far']);
    const b = unconfirmedHarness();
    const out = await sendOutbound(
      record(FIXED, { ledgerRecord: { echoes: [], neutral: 'fixed: the rum €24 → €28' } }),
      b.deps,
    );
    expect(out.sent).toBeNull();
    expect(b.sent()).toEqual([]);
  });

  it('a record with only its echoes restricted goes out as written (the echoes are masked)', async () => {
    const h = unconfirmedHarness();
    await sendOutbound(record(FIXED), h.deps);
    expect(h.sent().map((m) => m.text)).toEqual([FIXED]);
  });
});
