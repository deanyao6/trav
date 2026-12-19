/**
 * QA holistic check 2026-12-18 (second checkpoint): the ledger lines through
 * the OFFLINE runtime (createTravRuntime offline, the product's own parsers,
 * no scripted model), on the simulator channel, provisioned from
 * deploy/groups.tci.example.json as shipped and from a Barcelona friends file
 * (allAdults). Same shape as apps/server/src/tciFamilyLedger.test.ts.
 *
 * Run: node --import tsx qa/checkpoint2/inproc.ts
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
out.push('### I1 TCI family (example file as shipped), offline parsers');
{
  const w = world(tci, '2026-12-31T14:30:00Z');
  await w.say('Pat', '@trav 2 rum punches $30, me and dad');
  await w.say('Pat', '@trav actually the rum punches were $36');
  await w.say('Pat', '@trav undo');
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, split with a few of us');
  await w.say('Sam', 'me and pat');
  await w.say('Pat', '@trav the wine was $50 not $45');
  await w.say('Pat', '@trav actually the wine was $50');
  await w.say('Robin', '@trav $40 for margaritas');
  await w.say('Robin', '@trav paid $36 for beers, split with some of us');
  await w.say('Robin', 'never mind');
  await w.say('Sam', '@trav delete the margaritas');
  await w.say('Kit', '@trav undo');
  await w.say('Kit', '@trav who owes what');
  w.runtime.close();
}

out.push('', '### I2 Barcelona friends (allAdults), the € correction (Q16)');
{
  const file = {
    groups: [
      {
        groupId: 'grp_friends',
        name: 'bcn boys',
        chatId: 'iMessage;+;chatqafriends0003',
        currency: 'EUR',
        allAdults: true,
        members: ['Dean', 'Chase', 'Piotr', 'Arjun'].map((name, i) => ({
          memberId: `mem_f_${name.toLowerCase()}`,
          name,
          addresses: [`+1555555031${String(i)}`],
          role: i === 0 ? 'lead' : 'member',
        })),
        trip: {
          tripId: 'trip_friends',
          name: 'bcn boys',
          city: 'Barcelona',
          countryCode: 'ES',
          timeZone: 'Europe/Madrid',
          startDate: '2026-12-17',
          endDate: '2026-12-21',
        },
      },
    ],
  };
  const w = world(file, '2026-12-19T12:00:00Z');
  await w.say('Dean', '@trav 2 cocktails €24, me and chase');
  await w.say('Dean', '@trav actually the cocktails were €28');
  await w.say('Dean', '@trav actually the cocktails were 28');
  await w.say('Dean', '@trav actually the cocktails were 28 euros');
  w.runtime.close();
}

console.log(out.join('\n'));
process.exit(0);
