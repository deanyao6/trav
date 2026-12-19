/**
 * T-392: in an age-unconfirmed friends trip (D-092), a non-payer's delete or
 * amount fix of someone else's expense used to say "only Dean can change that
 * one", and Dean's own try then got the age refusal. When the age rule refuses
 * the asker and everyone who could make the change (the payer, the logger), the
 * age reason comes first. A confirmed-adult payer is still named.
 */
import { describe, expect, it } from 'vitest';
import type { Member, OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';

const said = (r: TurnResult): string[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((m) => m.text);

/** Barcelona with the "everyone's 18+" flag off and no birth dates (but Dean's, when `dean`). */
function unconfirmed(o: { dean: boolean }): Harness {
  const h = harness();
  const st = h.runtime.stores.group;
  const gid = st.members.get('mem_dean' as never)!.groupId;
  const g = st.groups.get(gid)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  for (const m of st.members.listByGroup(gid)) {
    if (o.dean && m.memberId === 'mem_dean') {
      st.members.upsert({ ...m, birthDate: '1990-01-01', ageBand: 'adult' } as Member);
      continue;
    }
    const { birthDate: _b, ...rest } = m;
    st.members.upsert({ ...rest, ageBand: 'unknown' } as Member);
  }
  return h;
}

const FIXES = ['@trav delete the beers', '@trav actually the beers were €10'];

describe('T-392: the age reason before "only Dean can change that one"', () => {
  it.each(FIXES)(
    'nobody confirmed: Chase\'s "%s" gets the age line, as Dean\'s would',
    async (t) => {
      const h = unconfirmed({ dean: false });
      await h.say('h_dean', '@trav 2 beers €8, me and piotr');
      h.clock.advanceMs(20 * 60_000);
      const r = await h.say('h_chase', t);
      expect(r.note).toBe('correction:age');
      expect(said(r).join('\n')).toMatch(/^nobody on the trip is a confirmed adult yet/);
      expect(said(r).join('\n')).not.toMatch(/only Dean/);
      expect((await h.say('h_dean', t)).note).toBe('correction:age');
      expect(
        h.auditTypes().filter((x) => x.startsWith('ledger.') && x !== 'ledger.entry_created'),
      ).toEqual([]);
    },
  );

  it.each(FIXES)(
    'Dean is a confirmed adult: Chase\'s "%s" is still told only Dean can',
    async (t) => {
      const h = unconfirmed({ dean: true });
      await h.say('h_dean', '@trav 2 beers €8, me and piotr');
      h.clock.advanceMs(20 * 60_000);
      const r = await h.say('h_chase', t);
      expect(r.note).toBe('correction:not_yours');
      expect(said(r)).toEqual(['only Dean can change that one']);
    },
  );
});
