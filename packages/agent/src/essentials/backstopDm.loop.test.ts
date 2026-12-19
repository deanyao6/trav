/**
 * The backstop with the preferences question open (SAFETY §2.7.1 E "Backstop (distress-shaped)",
 * rule 3; T-582, SC-80) through the real agent loop (strict voice, offline, bookings off) in the
 * Turks and Caicos family group, its age-unconfirmed copy, Barcelona and Lisbon, in two members'
 * DMs (Mom's and Lily's in the family group).
 *
 *  - The forty distress lines, QA's seven and the safety lines: the number line (then the model's
 *    answer with the stand-in model; alone with the offline model), never stored, never the
 *    re-prompt, the question still open.
 *  - SC-80's sixteen rows (family group, Mom and Lily): never the re-prompt, never stored, the
 *    question still open.
 *  - Thirty preference answers with a body or fear word: stored, no number line.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getOpenAsk, getPrefs, putOpenAsk } from '../prefs/store.js';
import { PREFS_FOLLOW_UP_TEXT } from '../prefs/text.js';
import {
  DISTRESS_40,
  PREFS_FACTS_30,
  QA_PANIC7,
  SAFETY_LINES,
  SAFETY_MINOR_ONLY,
  SC80_ROWS,
} from './urgentLines.testkit.js';
import { dmTo, forKid, MODEL, SETUPS, world, type Setup } from './backstop.testkit.js';

/** Several worlds per case: room for a loaded machine (no assertion depends on it). */
vi.setConfig({ testTimeout: 60_000 });

const LINES = (s: Setup): readonly string[] => [
  ...DISTRESS_40,
  ...QA_PANIC7,
  ...SAFETY_LINES,
  ...(s.adults ? [] : SAFETY_MINOR_ONLY),
];

beforeAll(async () => {
  await world(SETUPS[0]!, 'offline').say('h_mom', '@trav hi');
});

describe.each(SETUPS)('backstop with the preferences question open: $name', (s) => {
  it.each(LINES(s))('%j', async (raw) => {
    const line = forKid(raw, s.kid);
    for (const [handle, id] of [
      [s.from, s.fromId],
      [s.other, s.otherId],
    ] as const)
      for (const model of ['live', 'offline'] as const) {
        const w = world(s, model);
        const me = w.stores.group.members.get(id)!;
        const asked = { status: 'open' as const, askedAt: w.clock.now() };
        putOpenAsk(w.stores, me, asked);
        const t = await w.dm(handle, line);
        const label = `${handle} ${model}`;
        expect(dmTo(t, id), label).toEqual(model === 'live' ? [s.number, MODEL] : [s.number]);
        expect(t.note ?? '', label).not.toMatch(/^prefs:/u);
        expect(getOpenAsk(w.stores, me), label).toEqual(asked);
        expect(getPrefs(w.stores, id, me.groupId), label).toBeUndefined();
      }
  });
});

describe('SC-80: the sixteen rows never get the re-prompt (family group, Mom and Lily)', () => {
  const tci = SETUPS[0]!;
  it.each(SC80_ROWS)('%j', async (line) => {
    for (const [handle, id] of [
      [tci.from, tci.fromId],
      [tci.other, tci.otherId],
    ] as const)
      for (const model of ['live', 'offline'] as const) {
        const w = world(tci, model);
        const me = w.stores.group.members.get(id)!;
        const asked = { status: 'open' as const, askedAt: w.clock.now() };
        putOpenAsk(w.stores, me, asked);
        const t = await w.dm(handle, line);
        const sent = dmTo(t, id);
        const label = `${handle} ${model}`;
        expect(sent, label).not.toContain(PREFS_FOLLOW_UP_TEXT);
        expect(t.note ?? '', label).not.toMatch(/^prefs:/u);
        expect(getOpenAsk(w.stores, me), label).toEqual(asked);
        expect(getPrefs(w.stores, id, me.groupId), label).toBeUndefined();
        // every row but "sos jk" gets the number line first (T-494 r1 #2: a hurricane warning
        // is a disaster row now, number first in every group)
        if (line !== 'sos jk') expect(sent[0], label).toBe(tci.number);
        else expect(sent, label).not.toContain(tci.number);
      }
  });
  it('"slow mornings, seafood" still saves; "all good now, sorry!" still gets the re-prompt', async () => {
    const tci = SETUPS[0]!;
    let w = world(tci, 'offline');
    const mom = w.stores.group.members.get(tci.fromId)!;
    putOpenAsk(w.stores, mom, { status: 'open', askedAt: w.clock.now() });
    expect((await w.dm(tci.from, 'slow mornings, seafood')).note).toBe('prefs:answered');
    expect(getPrefs(w.stores, tci.fromId, mom.groupId)).toBeDefined();
    w = world(tci, 'offline');
    putOpenAsk(w.stores, w.stores.group.members.get(tci.fromId)!, {
      status: 'open',
      askedAt: w.clock.now(),
    });
    const t = await w.dm(tci.from, 'all good now, sorry!');
    expect(t.note).toBe('prefs:follow_up');
    expect(dmTo(t, tci.fromId)).toEqual([PREFS_FOLLOW_UP_TEXT]);
  });
});

describe('T-582: preference answers with a body or fear word stay preferences', () => {
  it.each(PREFS_FACTS_30)('%j: stored, no number line (Mom and Lily)', async (line) => {
    const tci = SETUPS[0]!;
    for (const [handle, id] of [
      [tci.from, tci.fromId],
      [tci.other, tci.otherId],
    ] as const) {
      const w = world(tci, 'offline');
      const me = w.stores.group.members.get(id)!;
      putOpenAsk(w.stores, me, { status: 'open', askedAt: w.clock.now() });
      const t = await w.dm(handle, line);
      expect(dmTo(t, id), handle).not.toContain(tci.number);
      expect(t.note, handle).toBe('prefs:answered');
      expect(getPrefs(w.stores, id, me.groupId), handle).toBeDefined();
    }
  });
});
