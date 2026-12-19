/**
 * T-394 (safety F3): a minor's ledger delete gets `MINOR_LEDGER_TEXT` whatever
 * the wording ("delete", "remove", "take … off (the tab)") and whatever the
 * expense is called. "take the beers off the tab" used to be read as a drink
 * ask and got the all-ages refusal. Nothing changes; an adult is asked first.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { BARCELONA } from '../compose.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { MINOR_LEDGER_TEXT } from './correction.js';

const said = (r: TurnResult): string[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((m) => m.text);

const DRINKS = ['beers', 'cocktails', 'wine', 'shots'] as const;
const WORDINGS = [
  (d: string) => `@trav delete the ${d}`,
  (d: string) => `@trav remove the ${d}`,
  (d: string) => `@trav take the ${d} off the tab`,
  (d: string) => `@trav take the ${d} off the bill`,
  (d: string) => `@trav take the ${d} off`,
];

async function logged(d: string): Promise<Harness> {
  const h = harness();
  const r = await h.say('h_chase', `@trav 2 ${d} €8, me and piotr`);
  expect(r.note, d).toBe('expense:logged');
  const m = h.runtime.stores.group.members.get('mem_henry' as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
  h.clock.advanceMs(10_000);
  return h;
}

const onTab = (h: Harness): string[] =>
  h.runtime.stores.group.expenses
    .listByTrip(BARCELONA.tripId)
    .filter((e) => e.status === 'logged')
    .map((e) => e.description);

describe('T-394: every delete wording from a minor gets MINOR_LEDGER_TEXT', () => {
  for (const d of DRINKS) {
    it.each(WORDINGS.map((w) => w(d)))('%s', async (t) => {
      const h = await logged(d);
      const before = onTab(h);
      const r = await h.say('h_henry', t);
      expect(r.note).toBe('correction:minor');
      expect(said(r)).toEqual([MINOR_LEDGER_TEXT]);
      // a later "yes" from the minor changes nothing either
      await h.say('h_henry', 'yes');
      expect(onTab(h)).toEqual(before);
      expect(h.auditTypes()).not.toContain('ledger.entry_deleted');
    });
  }

  it('an adult (the payer) saying the take-off wording is asked first, then "yes" takes it off', async () => {
    const h = await logged('beers');
    const q = await h.say('h_chase', '@trav take the beers off the tab');
    expect(q.note).toBe('correction:confirm_one');
    expect(onTab(h)).toEqual(['beers']);
    const yes = await h.say('h_chase', 'yes');
    expect(said(yes)[0]).toMatch(/^undone: €8 beers on Chase/);
    expect(onTab(h)).toEqual([]);
  });
});
