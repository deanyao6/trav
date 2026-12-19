/**
 * T-329 (QA Q27, D-093): the Uber link in a group the owner says is all
 * adults, and never for a minor. Pure checks of `mayGetRideLink`, then end
 * to end through `createTravRuntime` (offline, TRAV_OFFLINE=1, no network)
 * on the Barcelona demo group with its birth dates taken away, as a groups
 * file with `"allAdults": true` and no birth dates leaves it.
 */
import { describe, expect, it } from 'vitest';
import type { Group, IsoDateTime, Member, OutboundMessage } from '@trav/core';
import { DEFAULT_GROUP_SETTINGS, defaultSpendingPolicy, isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import { BARCELONA } from '../compose.js';
import { harness, type Harness, type HarnessOptions } from '../runtime.testkit.js';
import { loadGroupProfile, saveGroupProfile } from '../profile/index.js';
import { mayGetRideLink } from './linkAge.js';

const NOW: IsoDateTime = '2026-12-18T12:00:00+01:00';
const GID = 'grp_x';

function m(over: Partial<Member> = {}): Member {
  return {
    memberId: 'mem_a',
    groupId: GID,
    displayName: 'A',
    role: 'member',
    active: true,
    senderId: 'h_a',
    ageBand: 'unknown',
    joinedAt: '2026-12-01T10:00:00+01:00',
    ...over,
  } as Member;
}

function g(settings: Partial<Group['settings']> = {}): Group {
  return {
    groupId: GID,
    name: 'x',
    conversationId: 'conv_x',
    channelKind: 'simulator',
    currency: 'EUR',
    settings: { ...DEFAULT_GROUP_SETTINGS, ...settings },
    spendingPolicy: defaultSpendingPolicy(GID, 'EUR'),
    createdAt: '2026-12-01T10:00:00+01:00',
  } as Group;
}

describe('mayGetRideLink (pure)', () => {
  const me = m();
  const other = m({ memberId: 'mem_b', senderId: 'h_b', displayName: 'B' });
  const all = [me, other];
  const ADULTS = g({ allAdultsConfirmed: true });

  it('the owner says all adults: a member with no birth date may get the link', () => {
    expect(mayGetRideLink({ group: ADULTS, members: all, me, now: NOW })).toBe(true);
    expect(
      mayGetRideLink({ group: ADULTS, members: all, me, now: NOW, fileAllAdultsGroups: [GID] }),
    ).toBe(true);
  });

  it('a groups file that does not mark the group (a chat-set "everyone\'s 18+"): no link', () => {
    expect(
      mayGetRideLink({ group: ADULTS, members: all, me, now: NOW, fileAllAdultsGroups: [] }),
    ).toBe(false);
    expect(
      mayGetRideLink({
        group: ADULTS,
        members: all,
        me,
        now: NOW,
        fileAllAdultsGroups: ['grp_other'],
      }),
    ).toBe(false);
  });

  it('no statement at all: no link (as before)', () => {
    expect(mayGetRideLink({ group: g(), members: all, me, now: NOW })).toBe(false);
    expect(
      mayGetRideLink({ group: g(), members: all, me, now: NOW, fileAllAdultsGroups: [GID] }),
    ).toBe(false);
  });

  it("the under-18 caution flag (T-304), family mode forced, or anyone under 18: today's behaviour", () => {
    const caution = g({ allAdultsConfirmed: true, profileAgeCaution: true });
    expect(mayGetRideLink({ group: caution, members: all, me, now: NOW })).toBe(false);
    const forced = g({ allAdultsConfirmed: true, familyModeForced: true });
    expect(mayGetRideLink({ group: forced, members: all, me, now: NOW })).toBe(false);
    for (const kid of [
      m({ memberId: 'mem_k', senderId: 'h_k', birthDate: '2011-05-05', ageBand: 'under18' }),
      m({ memberId: 'mem_k', senderId: 'h_k', ageBand: 'under18' }),
      m({ memberId: 'mem_k', senderId: 'h_k', birthDate: '2012-02-02' }),
    ])
      expect(mayGetRideLink({ group: ADULTS, members: [me, kid], me, now: NOW })).toBe(false);
  });

  it('r1: the saved profile hint alone (settings mirror unset) refuses too', () => {
    expect(mayGetRideLink({ group: ADULTS, members: all, me, now: NOW, ageCaution: true })).toBe(
      false,
    );
    expect(mayGetRideLink({ group: ADULTS, members: all, me, now: NOW, ageCaution: false })).toBe(
      true,
    );
  });

  it('a minor is never offered a ride link for themselves, whatever the group says', () => {
    for (const kid of [
      m({ birthDate: '2011-05-05', ageBand: 'under18' }),
      m({ ageBand: 'under18' }),
      m({ ageBand: 'under18', ageSelfAttested: true }),
      m({ birthDate: '2010-01-01', ageBand: 'adult' }),
    ]) {
      expect(mayGetRideLink({ group: ADULTS, members: [kid, other], me: kid, now: NOW })).toBe(
        false,
      );
      expect(
        mayGetRideLink({
          group: ADULTS,
          members: [kid, other],
          me: kid,
          now: NOW,
          fileAllAdultsGroups: [GID],
        }),
      ).toBe(false);
    }
  });

  it('an unreadable birth date, a guest, someone who left, a newcomer in setup or a self-attested age: not covered', () => {
    for (const x of [
      m({ birthDate: '2012-20-01' }),
      m({ birthDate: '2030-01-01', ageBand: 'adult' }),
      m({ role: 'guest' }),
      m({ active: false }),
      m({ leftAt: '2026-12-10T10:00:00+01:00' }),
      m({ onboarding: 'pending' }),
      m({ ageBand: 'adult', ageSelfAttested: true }),
    ])
      expect(mayGetRideLink({ group: ADULTS, members: [x, other], me: x, now: NOW })).toBe(false);
  });

  it('a confirmed adult by birth date keeps the link, as before (no statement needed)', () => {
    const adult = m({ birthDate: '1990-01-01', ageBand: 'adult' });
    expect(mayGetRideLink({ group: g(), members: [adult], me: adult, now: NOW })).toBe(true);
  });
});

const G = BARCELONA.groupId;

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((x): x is OutboundMessage => !isReaction(x)).map((x) => x.text);

/** What a groups file with `"allAdults": true` and no birth dates leaves in the stores. */
function allAdultsNoDates(h: Harness, settings: Partial<Group['settings']> = {}): void {
  const s = h.runtime.stores.group;
  for (const x of s.members.listByGroup(G)) {
    const { birthDate: _b, ...rest } = x;
    s.members.upsert({ ...rest, ageBand: 'unknown' });
  }
  const group = s.groups.get(G)!;
  s.groups.update({
    ...group,
    settings: { ...group.settings, allAdultsConfirmed: true, ...settings },
  });
}

function build(o: HarnessOptions = {}, settings: Partial<Group['settings']> = {}): Harness {
  const h = harness(o);
  allAdultsNoDates(h, settings);
  return h;
}

const ASK = '@trav how much is a taxi to sagrada família?';
const hasLink = (t: TurnResult): boolean => texts(t).join('\n').includes('m.uber.com');

describe('T-329: the Uber link in an allAdults group, end to end', () => {
  it('QA Q27 repro: the Barcelona friends, no birth dates, the file says allAdults: estimate then link', async () => {
    for (const runtime of [{}, { spendPeople: { operators: [], allAdultsGroups: [G] } }]) {
      const h = build({ runtime });
      const t = await h.say('h_chase', ASK);
      expect(t.note).toBe('rides:links:fare');
      expect(texts(t)).toHaveLength(2);
      expect(texts(t)[0]).toMatch(/^taxi from the centre to Sagrada Família: about €\d+ to €\d+/u);
      expect(texts(t)[1]).toMatch(
        /^an Uber link with the dropoff set, you book it in the app:\nhttps:\/\/m\.uber\.com\/ul\/\?/u,
      );
      expect(h.model.completions).toHaveLength(0);
      // an app question offers the link too
      expect(texts(await h.say('h_dean', '@trav want an uber?'))[0]).toContain(
        "tell me where to and i'll send an Uber link",
      );
    }
  });

  it('a server groups file that does not mark the group allAdults (chat-set only): no link', async () => {
    const h = build({ runtime: { spendPeople: { operators: [], allAdultsGroups: [] } } });
    const t = await h.say('h_chase', ASK);
    expect(t.note).toBe('rides:links:fare');
    expect(texts(t)).toHaveLength(1);
    expect(hasLink(t)).toBe(false);
  });

  it('the under-18 caution flag, or family mode forced: the figures alone, as before', async () => {
    for (const settings of [{ profileAgeCaution: true }, { familyModeForced: true }]) {
      const h = build({}, settings);
      const t = await h.say('h_chase', ASK);
      expect(t.note, JSON.stringify(settings)).toBe('rides:links:fare');
      expect(texts(t), JSON.stringify(settings)).toHaveLength(1);
      expect(hasLink(t)).toBe(false);
      const d = await h.dm('h_chase', 'how much is a taxi to sagrada familia');
      expect(hasLink(d), JSON.stringify(settings)).toBe(false);
    }
  });

  it('one member with an under-18 birth date: nobody gets the link on the group lane, and never the minor', async () => {
    const h = build();
    const s = h.runtime.stores.group;
    const crowley = s.members.get('mem_crowley' as Member['memberId'])!;
    s.members.upsert({
      ...crowley,
      birthDate: '2011-01-10',
      ageBand: 'under18',
      guardianMemberId: 'mem_dean' as Member['memberId'],
    });
    for (const who of ['h_chase', 'h_crowley']) {
      const t = await h.say(who, ASK);
      expect(t.note).toBe('rides:links:fare');
      expect(hasLink(t), who).toBe(false);
    }
    // the minor's own DM: still no link for themselves
    const d = await h.dm('h_crowley', 'how much is a taxi to sagrada familia');
    expect(d.note).toBe('rides:links:fare');
    expect(hasLink(d)).toBe(false);
    expect(texts(d).join('\n')).not.toContain("i'll send an Uber link");
  });

  it('a member whose own band says under 18 (no birth date) never gets a link, even in their DM', async () => {
    const h = build();
    const s = h.runtime.stores.group;
    const crowley = s.members.get('mem_crowley' as Member['memberId'])!;
    s.members.upsert({ ...crowley, ageBand: 'under18', ageSelfAttested: true });
    const d = await h.dm('h_crowley', 'how much is a taxi to sagrada familia');
    expect(hasLink(d)).toBe(false);
    const app = await h.dm('h_crowley', 'want an uber?');
    expect(texts(app).join('\n')).not.toMatch(/uber\.com|send an Uber link/u);
  });

  it('r1 (reviewer probe): "henry is only 15" in the chat, then a dated adult asks in the group: figures, no link; his DM keeps it', async () => {
    const h = harness();
    const s = h.runtime.stores.group;
    const group = s.groups.get(G)!;
    s.groups.update({ ...group, settings: { ...group.settings, allAdultsConfirmed: true } });
    // control: before the hint, Dean (dated adult) gets the link on the group lane
    expect(hasLink(await h.say('h_dean', ASK))).toBe(true);
    await h.say('h_piotr', 'henry is only 15, so go easy on him tonight');
    expect(loadGroupProfile(s, G).minorHint).toBe(true);
    const t = await h.say('h_dean', ASK);
    expect(t.note).toBe('rides:links:fare');
    expect(texts(t)).toHaveLength(1);
    expect(texts(t)[0]).toMatch(/^taxi from the centre to Sagrada Família: about €\d+ to €\d+/u);
    expect(hasLink(t)).toBe(false);
    expect(texts(await h.say('h_dean', '@trav want an uber?')).join('\n')).not.toContain(
      "i'll send an Uber link",
    );
    // the dated adult's own DM is unchanged
    expect(hasLink(await h.dm('h_dean', 'how much is a taxi to sagrada familia'))).toBe(true);
  });

  it('r1: the profile hint saved with the settings mirror unset: no link on the group lane, and none for an undated member anywhere', async () => {
    const h = build();
    const s = h.runtime.stores.group;
    saveGroupProfile(s, G, { ...loadGroupProfile(s, G), minorHint: true });
    expect(s.groups.get(G)!.settings.profileAgeCaution).not.toBe(true);
    const t = await h.say('h_chase', ASK);
    expect(t.note).toBe('rides:links:fare');
    expect(hasLink(t)).toBe(false);
    expect(hasLink(await h.dm('h_chase', 'how much is a taxi to sagrada familia'))).toBe(false);
  });
});
