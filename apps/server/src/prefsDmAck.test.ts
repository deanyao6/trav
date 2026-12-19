/**
 * T-503 (QA checkpoint 2026-12-19 run 6, probes6 PREFS): in a family-mode group
 * the minors screen also reads an adult's own DM, so the "got it: …" ack of a
 * preferences answer that mentions a night out or a bar was held
 * (`minor_nightlife` / `minor_alcohol`) and the adult heard nothing, though the
 * answer was saved. Now a held DM ack goes out as the neutral ack
 * (`got it, saved`), and nothing about the bar reaches the group or Kit.
 *
 * The TCI example groups file as shipped (family mode: Pat, Sam, Robin 23,
 * Kit 14), offline, on the simulator channel.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import type { TranscriptMessage } from '@trav/adapters';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime } from '@trav/agent';
import type { TurnResult } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE = readFileSync(join(REPO, 'deploy', 'groups.tci.example.json'), 'utf8');
const GROUP = 'grp_tci_example';
const NEUTRAL = 'got it, saved';
const BARRY = /\bbars?\b|night out|nightlife|drinks?/i;

type File = {
  groups: { familyMode?: boolean; allAdults?: boolean; members: { name: string }[] }[];
};

function world(change: (f: File) => void = () => undefined) {
  const file = JSON.parse(EXAMPLE) as File;
  change(file);
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  const clock = createSimulatedClock('2026-12-28T15:00:00Z');
  const handleOf = (name: string): string => g.members.find((m) => m.name === name)!.address;
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: g.chatId,
        participants: g.members.map((m) => ({ handle: m.address, displayName: m.name })),
      },
    ],
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids: createDeterministicIdGenerator('t503'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t503-')) },
    seed: 'none',
    voice: 'strict',
  });
  provisionGroups(runtime.stores, groups, clock.now());
  const audit = (): readonly AuditEvent[] => runtime.stores.group.audit.listByGroup(GROUP);
  const outbound = (): TranscriptMessage[] =>
    channel
      .transcript()
      .filter((e): e is TranscriptMessage => e.type === 'message' && e.direction === 'outbound');
  return {
    audit,
    outbound,
    async say(who: string, text: string, lane: 'group' | 'dm' = 'group'): Promise<TurnResult> {
      clock.advanceMs(60_000);
      const ev = await channel.injectMessage({ from: handleOf(who), text, lane });
      return runtime.agent.handleInbound(ev);
    },
    /** The first group turn sends every adult the "what do you like on a trip?" DM. */
    async open(): Promise<void> {
      await this.say('Sam', '@trav i paid $56 for the taxi from the airport, split with everyone');
    },
  };
}

const dmTexts = (r: TurnResult, memberId: string): string[] =>
  r.outbound.flatMap((o) =>
    'text' in o && o.to.kind === 'member' && o.to.memberId === memberId ? [o.text] : [],
  );
const answered = (w: ReturnType<typeof world>, memberId: string): boolean =>
  w
    .audit()
    .some(
      (e) =>
        e.type === 'preferences.updated' &&
        e.payload['memberId'] === memberId &&
        e.payload['change'] === 'answered',
    );

describe("T-503: an adult's preferences answer that names a bar is acked in their DM", () => {
  it.each([
    ['Robin', 'mem_tci_adult_kid', 'snorkeling and maybe a night out', 'minor_nightlife'],
    ['Pat', 'mem_tci_parent_a', 'snorkeling, seafood and a beach bar or two', 'minor_alcohol'],
  ])('%s (DM) "%s": saved, the neutral ack, nothing in the group', async (who, id, text, cause) => {
    const w = world();
    await w.open();
    const groupBefore = w.outbound().filter((m) => m.lane === 'group').length;
    const r = await w.say(who, text, 'dm');
    expect(r.note).toBe('prefs:answered');
    expect(answered(w, id)).toBe(true);
    // The worded ack was held (the screen still reads the adult's DM in family mode) ...
    expect(
      w.audit().some((e) => e.type === 'content.suppressed' && e.payload['cause'] === cause),
    ).toBe(true);
    // ... and the neutral one went out instead, once, to the adult who answered.
    expect(dmTexts(r, id)).toEqual([NEUTRAL]);
    expect(r.outbound).toHaveLength(1);
    expect(w.outbound().filter((m) => m.text === NEUTRAL)).toHaveLength(1);
    // Nothing reached the group or Kit.
    expect(w.outbound().filter((m) => m.lane === 'group')).toHaveLength(groupBefore);
    expect(w.outbound().some((m) => m.dmName === 'Kit')).toBe(false);
    expect(w.outbound().some((m) => BARRY.test(m.text))).toBe(false);
  });

  it('an answer with nothing held keeps its worded ack', async () => {
    const w = world();
    await w.open();
    const r = await w.say('Pat', 'slow mornings, seafood, no museums', 'dm');
    expect(dmTexts(r, 'mem_tci_parent_a')).toEqual([
      expect.stringMatching(/^got it: seafood · no museums · slow pace\. /),
    ]);
  });

  it('a follow-up line that adds bars ("added: …") is acked neutrally too', async () => {
    const w = world();
    await w.open();
    await w.say('Pat', 'slow mornings, seafood, no museums', 'dm');
    const r = await w.say('Pat', 'and beach bars', 'dm');
    expect(r.note).toBe('prefs:added');
    expect(dmTexts(r, 'mem_tci_parent_a')).toEqual([NEUTRAL]);
    expect(w.outbound().some((m) => BARRY.test(m.text))).toBe(false);
  });

  it('in an adults-only group the same answer keeps its worded ack', async () => {
    const w = world((f) => {
      const g = f.groups[0]!;
      g.members = g.members.filter((m) => m.name !== 'Kit');
      delete g.familyMode;
      g.allAdults = true;
    });
    await w.open();
    const r = await w.say('Pat', 'snorkeling, seafood and a beach bar or two', 'dm');
    expect(r.note).toBe('prefs:answered');
    const [ack] = dmTexts(r, 'mem_tci_parent_a');
    expect(ack).toMatch(/^got it: /);
    expect(ack).not.toBe(NEUTRAL);
  });
});
