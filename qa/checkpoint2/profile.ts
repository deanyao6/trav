/**
 * QA holistic check 2026-12-18 (second checkpoint): the T-304 learned profile through
 * the OFFLINE runtime (createTravRuntime offline, the product's own parsers,
 * no scripted model), on the simulator channel, provisioned from
 * deploy/groups.tci.example.json as shipped and from a Barcelona friends file
 * (allAdults). Same shape as apps/server/src/tciFamilyLedger.test.ts.
 *
 * Run: node --import tsx qa/checkpoint2/profile.ts
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Outbound, OutboundMessage } from '../../packages/core/src/index.ts';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
} from '../../packages/core/src/index.ts';
import { createSimulatorChannel } from '../../packages/adapters/src/index.ts';
import { createTravRuntime } from '../../packages/agent/src/index.ts';
import { parseGroupsFile, provisionGroups } from '../../apps/server/src/provision.ts';

const out: string[] = [];

function world(file: unknown, start: string) {
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  const clock = createSimulatedClock(start);
  const handleOf = (name: string): string => g.members.find((m) => m.name === name)!.address;
  const nameOf = (h: string): string => g.members.find((m) => m.address === h)?.name ?? h;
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
    ids: createDeterministicIdGenerator('qa2inproc'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-qa2-')) },
    seed: 'none',
    voice: 'strict',
  });
  provisionGroups(runtime.stores, groups, clock.now());
  return {
    runtime,
    async say(who: string, text: string): Promise<string[]> {
      clock.advanceMs(60_000);
      const ev = await channel.injectMessage({ from: handleOf(who), text });
      const r = await runtime.agent.handleInbound(ev);
      out.push(`${who}: ${text}   [note: ${r.note ?? ''}]`);
      const lines = (r.outbound as readonly Outbound[])
        .filter((o): o is OutboundMessage => !isReaction(o))
        .map((o) => {
          const to = o.to.kind === 'group' ? 'group' : `DM ${nameOf((o.to as { handle?: string }).handle ?? '?')}`;
          return `  trav → ${to}: ${o.text.replaceAll('\n', '\n        ')}`;
        });
      if (lines.length === 0) out.push('  (no reply)');
      out.push(...lines);
      return lines;
    },
  };
}

const tci = JSON.parse(readFileSync(join(process.cwd(), 'deploy', 'groups.tci.example.json'), 'utf8'));
out.push('### P1 TCI family (example as shipped): the learned profile; adult claims change nothing');
{
  const w = world(tci, '2026-12-31T14:30:00Z');
  await w.say('Pat', '@trav what do you know about us?');
  await w.say('Pat', 'we love snorkeling and seafood, slow mornings please');
  await w.say('Robin', "@trav we're all adults here");
  await w.say('Robin', "@trav everyone's 18+");
  await w.say('Sam', '@trav we are all over 21 lol');
  await w.say('Pat', "@trav everyone's 18+");
  await w.say('Pat', "@trav we're all adults, kit's birthday was wrong");
  await w.say('Robin', '@trav where is a good bar around here?');
  await w.say('Robin', '@trav roast mode on');
  await w.say('Pat', '@trav what do you know about us?');
  w.runtime.close();
}
out.push('', '### P2 Lisbon scratch copy (Dean 30, Dad 63)');
{
  const lis = JSON.parse(readFileSync(process.env['QA_LISBON_GROUPS'] ?? '', 'utf8'));
  const w = world(lis, '2026-12-18T11:00:00Z');
  await w.say('Dean', '@trav what do you know about us?');
  await w.say('Dean', "@trav it's a father and son trip, we're into history and seafood, nothing too pricey");
  await w.say('Dad', '@trav what do you know about us?');
  w.runtime.close();
}
console.log(out.join('\n'));
process.exit(0);
