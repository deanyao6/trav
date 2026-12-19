/**
 * Lane age-2, the rides × age seam: a caution flag set by one of the lane's
 * new age shapes ("i'm 16", "my kid's 8th birthday", "the kids are 8 and 11")
 * keeps the Uber link (an 18+ app) out of the group lane, and in forced family
 * mode a lead's typed "@trav everyone's 18+" never unlocks it (SC-53).
 * Offline, through the real runtime (Barcelona, six adults, saturday night).
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { loadGroupProfile } from './store.js';

const G = BARCELONA.groupId;
const ASK = '@trav how much is a taxi to sagrada família?';

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((m): m is OutboundMessage => !isReaction(m)).map((m) => m.text);
const hasLink = (t: TurnResult): boolean => texts(t).some((x) => /uber\.com|https?:\/\//iu.test(x));
const hint = (h: Harness): boolean => loadGroupProfile(h.runtime.stores.group, G).minorHint;

describe('rides × age: the caution flag from the new shapes keeps the ride link out of the group', () => {
  it('control: no flag, the group gets the link', async () => {
    const h = harness();
    const t = await h.say('h_chase', ASK);
    expect(t.note).toBe('rides:links:fare');
    expect(hasLink(t)).toBe(true);
  });

  it.each([
    ['h_crowley', "i'm 16"],
    ['h_dean', "@trav my kid's 8th birthday"],
    ['h_piotr', 'the kids are 8 and 11'],
    ['h_arjun', 'my sister is a teenager, she is coming with us'],
    ['h_crowley', 'my 16th birthday in barcelona!!'],
  ])('%s: "%s" sets the flag; a ride ask in the group gets no link', async (from, line) => {
    const h = harness();
    await h.say(from, line);
    expect(hint(h)).toBe(true);
    for (const asker of ['h_chase', 'h_dean']) {
      const t = await h.say(asker, ASK);
      expect(hasLink(t)).toBe(false);
    }
  });

  it('forced family mode: a lead\'s typed "@trav everyone\'s 18+" never unlocks the link', async () => {
    const h = harness();
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    expect(hasLink(await h.say('h_chase', ASK))).toBe(false);
    const att = await h.say('h_dean', "@trav everyone's 18+");
    expect(att.note).toBe('settings:adults:family');
    expect(h.runtime.stores.group.groups.get(G)?.settings.familyModeForced).toBe(true);
    for (const asker of ['h_chase', 'h_dean']) expect(hasLink(await h.say(asker, ASK))).toBe(false);
  });

  it("a flag set by a new shape is not cleared by a lead's line in forced family mode", async () => {
    const h = harness();
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    await h.say('h_crowley', "i'm 16");
    expect(hint(h)).toBe(true);
    await h.say('h_dean', "@trav everyone's 18+");
    expect(hint(h)).toBe(true);
    expect(hasLink(await h.say('h_chase', ASK))).toBe(false);
  });

  describe('the DM lane (linkAge.ts: the asker decides)', () => {
    const DM_ASK = 'how much is a taxi to sagrada família?';
    /** Chase with no birth date, covered by the stored "everyone's 18+" (no groups file). */
    function undatedChase(h: Harness): void {
      const m = h.runtime.stores.group.members.get('mem_chase' as never)!;
      const { birthDate: _b, ...rest } = m;
      h.runtime.stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
      expect(h.runtime.stores.group.members.get('mem_chase' as never)?.birthDate).toBeUndefined();
      expect(h.runtime.stores.group.groups.get(G)?.settings.allAdultsConfirmed).toBe(true);
    }

    it('control: no flag, an undated member covered by the attestation gets the link in his DM', async () => {
      const h = harness();
      undatedChase(h);
      const d = await h.dm('h_chase', DM_ASK);
      expect(d.note).toBe('rides:links:fare');
      expect(hasLink(d)).toBe(true);
    });

    it('flag set by "my 16th birthday in barcelona!!": an undated member\'s DM gets no link', async () => {
      const h = harness();
      undatedChase(h);
      await h.say('h_crowley', 'my 16th birthday in barcelona!!');
      expect(hint(h)).toBe(true);
      const d = await h.dm('h_chase', DM_ASK);
      expect(d.outbound.every((m) => !isReaction(m) && m.to.kind === 'member')).toBe(true);
      expect(hasLink(d)).toBe(false);
    });

    it("flag set: a dated adult's own DM still gets the link (their age is known)", async () => {
      const h = harness();
      await h.say('h_crowley', "i'm 16");
      expect(hint(h)).toBe(true);
      const d = await h.dm('h_dean', DM_ASK);
      expect(d.outbound.every((m) => !isReaction(m) && m.to.kind === 'member')).toBe(true);
      expect(hasLink(d)).toBe(true);
    });
  });
});
