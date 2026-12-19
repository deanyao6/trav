/**
 * T-509 (QA checkpoint 2026-12-19 run 6, familyWeek): the Turks and Caicos
 * Wrapped awarded "Uber Captain: Sam (2 rides)" for two taxis on Provo, where
 * Trav's own fare line says "no Uber or Lyft on Provo". Where the destination's
 * fare table says there is no ride-hailing, the award is "Taxi Captain";
 * everywhere else (Barcelona, Lisbon) it is unchanged.
 *
 * The TCI example groups file as shipped, offline, through the scheduled
 * Wrapped job on a fake clock.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Outbound, OutboundMessage } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE = JSON.parse(
  readFileSync(join(REPO, 'deploy', 'groups.tci.example.json'), 'utf8'),
) as unknown;
const GROUP = 'grp_tci_example';

describe('T-509: the TCI Wrapped names the rides award for taxis', () => {
  it('two taxis on Provo: "Taxi Captain: Sam (2 rides)", never Uber', async () => {
    const groups = parseGroupsFile(EXAMPLE);
    const g = groups[0]!;
    // Sat 26 Dec, 11:00 local (UTC-5)
    const clock = createSimulatedClock('2026-12-26T16:00:00Z');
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
      ids: createDeterministicIdGenerator('t509'),
      offline: true,
      env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t509-')) },
      seed: 'none',
      voice: 'strict',
    });
    provisionGroups(runtime.stores, groups, clock.now());
    runtime.scheduleTripJobs([GROUP]);
    const out: OutboundMessage[] = [];
    const keep = (outbound: readonly Outbound[]): void => {
      for (const o of outbound) if (!isReaction(o)) out.push(o);
    };
    const say = async (who: string, text: string): Promise<void> => {
      clock.advanceMs(60_000);
      const ev = await channel.injectMessage({ from: handleOf(who), text });
      keep((await runtime.agent.handleInbound(ev)).outbound);
    };
    await say('Sam', '@trav i paid $56 for the taxi from the airport, split with everyone');
    await say('Sam', '@trav i paid $40 for a taxi to grace bay, split with everyone');
    await say('Pat', '@trav groceries $212.40 at graceway iga, all four');
    // the day after the trip ends (Sat 2 Jan), past 10:00 local
    for (const iso of ['2027-01-02T23:00:00Z', '2027-01-03T16:00:00Z']) {
      clock.set(iso);
      for (const t of await runtime.drain({ groupId: GROUP })) keep(t.outbound);
    }
    const wrapped = out.find((o) => o.card?.type === 'wrapped');
    expect(wrapped).toBeDefined();
    expect(wrapped!.text).toContain('Taxi Captain: Sam (2 rides)');
    expect(wrapped!.text).not.toMatch(/uber|lyft/i);
    expect(JSON.stringify(wrapped!.card)).not.toMatch(/Uber Captain/);
  });
});
