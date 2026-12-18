/**
 * T-240 r2 (SAFETY §2.7.1 B5, review #2): name aliases from the groups file,
 * end to end. `deploy/groups.tci.example.json` (Pat "mom", Sam "dad", Robin
 * 23, Kit 14) is provisioned into a runtime; Robin's "somewhere for me and
 * dad to get a drink after the kids are in bed" is an adults-only ask when
 * "dad" is a listed alias of a confirmed adult, and fails closed when it is
 * not. A stand-in live model answers the chat turn; no network.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createSimulatorChannel } from '@trav/adapters';
import { createModelClient, createTravRuntime, readModelEnv } from '@trav/agent';
import type { CompletionRequest, ModelClient, TurnResult } from '@trav/agent';
import { parseGroupsFile, provisionGroups, readGroupsFile } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE = join(REPO, 'deploy', 'groups.tci.example.json');
const RAW = JSON.parse(readFileSync(EXAMPLE, 'utf8')) as {
  groups: { members: { name: string; addresses: string[]; aliases?: string[] }[] }[];
};
const ASK = '@trav somewhere for me and dad to get a drink after the kids are in bed';
const REPLY = 'the deck at the marina, quiet, cold beer and a view of the water';

function standIn(clock: ReturnType<typeof createSimulatedClock>): ModelClient {
  const inner = createModelClient({
    env: readModelEnv({
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-tci-model-')),
    }),
    clock,
  });
  const base = {
    usage: { inputTokens: 0, outputTokens: 0 },
    source: 'live' as const,
    scriptKey: 'x',
  };
  return {
    mode: 'live',
    async complete(req: CompletionRequest) {
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.systemPromptId.startsWith('group_') || req.systemPromptId.startsWith('dm_'))
        return { ...base, text: REPLY, toolCalls: [] };
      return inner.complete(req);
    },
    classify: (req) => inner.classify(req),
  };
}

function world(file: unknown) {
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  const clock = createSimulatedClock(`${g.trip!.startDate}T19:00:00-05:00`);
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
    ids: createDeterministicIdGenerator('tcialias'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-tci-')) },
    seed: 'none',
    voice: 'strict',
    model: standIn(clock),
    bookings: 'off',
  });
  provisionGroups(runtime.stores, groups, clock.now());
  return {
    runtime,
    g,
    async say(name: string, text: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(
        await channel.injectMessage({ from: handleOf(name), text }),
      );
    },
    routed: () =>
      runtime.stores.group.audit
        .listByGroup(g.groupId)
        .filter((e) => e.type === 'content.adult_routed'),
  };
}

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));

describe('T-240 r2: groups-file name aliases (SAFETY §2.7.1 B5)', () => {
  it('the example lists aliases and loads; the stored members carry them', () => {
    const [g] = readGroupsFile(EXAMPLE);
    expect(g!.members.map((m) => [m.name, m.aliases ?? []])).toEqual([
      ['Pat', ['mom']],
      ['Sam', ['dad']],
      ['Robin', []],
      ['Kit', []],
    ]);
    const w = world(RAW);
    const sam = w.runtime.stores.group.members.get('mem_tci_parent_b')!;
    expect(sam.nameAliases).toEqual(['dad']);
  });

  it('Robin\'s "me and dad … after the kids are in bed" routes to Robin\'s DM when "dad" is listed', async () => {
    const w = world(RAW);
    const turn = await w.say('Robin', ASK);
    const group = msgs(turn).filter((m) => m.to.kind === 'group');
    const dm = msgs(turn).filter((m) => m.to.kind === 'member');
    expect(group.map((m) => m.text)).toEqual(['sent you a dm, Robin']);
    // the answer goes to Robin only (the other DMs are the one-time preferences question)
    expect(
      dm.filter((m) => m.text === REPLY).map((m) => (m.to.kind === 'member' ? m.to.memberId : '')),
    ).toEqual(['mem_tci_adult_kid']);
    for (const m of dm.filter((x) => x.text !== REPLY))
      expect(m.text).toMatch(/what you like on a trip|trip/iu);
    expect(w.routed()[0]!.payload['audience']).toEqual(['mem_tci_adult_kid', 'mem_tci_parent_b']);
  });

  it('the same ask fails closed when no one lists "dad": no DM, nothing restricted in the group', async () => {
    const noAlias = structuredClone(RAW);
    for (const m of noAlias.groups[0]!.members) delete m.aliases;
    const w = world(noAlias);
    const turn = await w.say('Robin', ASK);
    expect(w.routed()).toEqual([]);
    expect(msgs(turn).filter((m) => m.to.kind === 'member' && m.text === REPLY)).toEqual([]);
    for (const m of msgs(turn)) expect(m.text).not.toMatch(/beer|bar|drink|marina/iu);
  });

  it('the old file form (no aliases) still loads, and a changed alias list is applied on start', () => {
    const noAlias = structuredClone(RAW);
    for (const m of noAlias.groups[0]!.members) delete m.aliases;
    expect(parseGroupsFile(noAlias)[0]!.members.every((m) => m.aliases === undefined)).toBe(true);
    const w = world(noAlias);
    expect(w.runtime.stores.group.members.get('mem_tci_parent_b')!.nameAliases).toBeUndefined();
    provisionGroups(w.runtime.stores, parseGroupsFile(RAW), w.runtime.clock.now());
    expect(w.runtime.stores.group.members.get('mem_tci_parent_b')!.nameAliases).toEqual(['dad']);
  });

  it.each([
    [
      (m: { aliases?: string[] }[]) => (m[2]!.aliases = ['dad']),
      /members\[2\]\.aliases lists a word members\[1\] also lists/,
    ],
    [(m: { aliases?: string[] }[]) => (m[0]!.aliases = ['mum', 'mom']), /^$/],
    [
      (m: { aliases?: string[] }[]) => (m[2]!.aliases = ['mum']),
      /members\[2\]\.aliases lists a word members\[0\] also lists/,
    ],
    [
      (m: { aliases?: string[] }[]) => (m[3]!.aliases = ['sam']),
      /members\[3\]\.aliases lists the name of members\[1\]/,
    ],
    [
      (m: { aliases?: string[] }[]) => (m[1]!.aliases = ['the kids']),
      /members\[1\]\.aliases\[0\] must be one lowercase word/,
    ],
    [
      (m: { aliases?: string[] }[]) => (m[1]!.aliases = ['kids']),
      /members\[1\]\.aliases\[0\] is a word for a group, a child or the sender/,
    ],
    [
      (m: { aliases?: string[] }[]) => (m[1]!.aliases = ['me']),
      /members\[1\]\.aliases\[0\] is a word for a group/,
    ],
    [
      (m: { aliases?: string[] }[]) => (m[1]!.aliases = ['a', 'b', 'c', 'd', 'e', 'f']),
      /aliases must be an array of at most 5/,
    ],
  ])('alias validation %#', (edit, error) => {
    const file = structuredClone(RAW);
    edit(file.groups[0]!.members);
    if (error.source === '^$') expect(() => parseGroupsFile(file)).not.toThrow();
    else expect(() => parseGroupsFile(file)).toThrow(error);
  });
});
