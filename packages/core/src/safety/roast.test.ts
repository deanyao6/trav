import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROAST_BLOCKLIST,
  ROAST_IDIOMS,
  groupAgeUnconfirmed,
  groupHasMinor,
  groupRoastBlock,
  isFamilyMode,
  roastAllowed,
  roastTopicBlocked,
  tripAllowsRoast,
  tripRoastBlock,
} from './index.js';
import type { RoastTopicCategory } from './index.js';
import { isOnboardingPending } from '../domain/group.js';
import {
  BCN_NOW,
  barcelonaMembers,
  consentWithRoast,
  group,
  loadSafetyFixture,
  member,
  trip,
} from './test-helpers.js';

interface BlocklistFixture {
  readonly blocked: readonly {
    readonly id: string;
    readonly category: RoastTopicCategory;
    readonly line: string;
  }[];
  readonly allowed: readonly { readonly id: string; readonly line: string }[];
}

const fixture = loadSafetyFixture<BlocklistFixture>('roast-blocklist-cases.json');

describe('roastAllowed (gate 1)', () => {
  const members = barcelonaMembers();
  const piotr = members.find((m) => m.memberId === 'piotr')!;
  const on = group({ roastMode: true });
  const allIn = consentWithRoast(members.map((m) => m.memberId));

  it('allowed: mode on, adults with known ages, opted in, active trip', () => {
    expect(roastAllowed(on, members, piotr, allIn, trip(), BCN_NOW)).toEqual({ allowed: true });
  });

  it('off by default', () => {
    expect(roastAllowed(group(), members, piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'mode_off',
    });
  });

  it('any minor in the group blocks it entirely, whoever the target is', () => {
    const lily = member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-06-10' });
    expect(roastAllowed(on, [...members, lily], piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'minor_in_group',
    });
  });

  it('age unknown ⇒ roast blocked until the group confirms everyone is 18+', () => {
    const unknown = member({ memberId: 'alex', displayName: 'Alex', ageBand: 'unknown' });
    const roster = [...members, unknown];
    expect(roastAllowed(on, roster, piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'age_unconfirmed',
    });
    const confirmed = group({ roastMode: true, allAdultsConfirmed: true });
    expect(roastAllowed(confirmed, roster, piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: true,
    });
  });

  it('T-305: a newcomer in setup still blocks roasts, even with an adult birth date', () => {
    const newcomer = {
      ...member({
        memberId: 'nina',
        displayName: 'Nina',
        role: 'guest',
        active: false,
        birthDate: '1995-02-03',
      }),
      onboarding: 'pending' as const,
    };
    const confirmed = group({ roastMode: true, allAdultsConfirmed: true });
    expect(roastAllowed(confirmed, [...members, newcomer], piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'age_unconfirmed',
    });
    const { onboarding: _done, ...finished } = newcomer;
    void _done;
    expect(
      roastAllowed(
        confirmed,
        [...members, { ...finished, role: 'member', active: true }],
        piotr,
        allIn,
        trip(),
        BCN_NOW,
      ).allowed,
    ).toBe(true);
  });

  it('age-unknown target alone (everyone else known) still blocks', () => {
    const roster = members.map((m) =>
      m.memberId === 'piotr' ? member({ memberId: 'piotr', displayName: 'Piotr' }) : m,
    );
    expect(roastAllowed(on, roster, roster[3]!, allIn, trip(), BCN_NOW).allowed).toBe(false);
  });

  it('forced family mode blocks roasts', () => {
    expect(
      roastAllowed(
        group({ roastMode: true, familyModeForced: true }),
        members,
        piotr,
        allIn,
        trip(),
        BCN_NOW,
      ),
    ).toEqual({
      allowed: false,
      cause: 'family_mode',
    });
  });

  it('target must have opted in (consent defaults false)', () => {
    expect(roastAllowed(on, members, piotr, consentWithRoast(['dean']), trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'member_opted_out',
    });
    expect(roastAllowed(on, members, piotr, () => undefined, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'member_opted_out',
    });
  });

  it('target who left, a guest, or someone not in the group is blocked', () => {
    const left = members.map((m) =>
      m.memberId === 'piotr' ? { ...m, active: false, leftAt: '2026-03-14T10:00:00Z' } : m,
    );
    expect(roastAllowed(on, left, piotr, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'target_inactive',
    });
    const guest = member({ memberId: 'g', displayName: 'Guest', role: 'guest', ageBand: 'adult' });
    expect(roastAllowed(on, [...members, guest], guest, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'target_not_member',
    });
    const outsider = member({ memberId: 'host', displayName: 'Host', ageBand: 'adult' });
    expect(roastAllowed(on, members, outsider, allIn, trip(), BCN_NOW)).toEqual({
      allowed: false,
      cause: 'target_not_member',
    });
  });

  it('a stale target object cannot bypass a leave', () => {
    const left = members.map((m) => (m.memberId === 'piotr' ? { ...m, active: false } : m));
    // `piotr` (stale, active: true) is passed, but the roster says inactive.
    expect(roastAllowed(on, left, piotr, allIn, trip(), BCN_NOW).allowed).toBe(false);
  });

  it('no roasts weeks after the trip, or with no trip', () => {
    expect(roastAllowed(on, members, piotr, allIn, null, BCN_NOW)).toEqual({
      allowed: false,
      cause: 'trip_over',
    });
    expect(
      roastAllowed(on, members, piotr, allIn, trip({ status: 'closed' }), BCN_NOW).allowed,
    ).toBe(false);
    expect(tripAllowsRoast(trip({ status: 'ended' }), '2026-03-18T10:00:00+01:00')).toBe(true);
    expect(tripAllowsRoast(trip({ status: 'ended' }), '2026-03-24T10:00:00+01:00')).toBe(true);
    expect(tripAllowsRoast(trip({ status: 'ended' }), '2026-03-25T10:00:00+01:00')).toBe(false);
    expect(tripAllowsRoast(trip({ status: 'active' }), '2026-04-30T10:00:00+01:00')).toBe(false);
  });

  it('no roasts before a planned trip starts; it says not started, never over (T-296)', () => {
    expect(tripAllowsRoast(trip({ status: 'planning' }), '2026-03-10T10:00:00+01:00')).toBe(false);
    expect(tripRoastBlock(trip({ status: 'planning' }), '2026-03-11T23:59:00+01:00')).toBe(
      'trip_not_started',
    );
    expect(
      roastAllowed(
        on,
        members,
        piotr,
        allIn,
        trip({ status: 'planning' }),
        '2026-03-10T10:00:00+01:00',
      ),
    ).toEqual({ allowed: false, cause: 'trip_not_started' });
  });

  it('T-296: a trip still stored as planning is on during its own dates (the provisioned trip)', () => {
    // Before T-296 this was `trip_over` on every trip day: the groups file
    // provisions `planning` and nothing moves it on.
    expect(tripAllowsRoast(trip({ status: 'planning' }), BCN_NOW)).toBe(true);
    expect(roastAllowed(on, members, piotr, allIn, trip({ status: 'planning' }), BCN_NOW)).toEqual({
      allowed: true,
    });
    // First minute of day 1 and the last minute of the last day, trip-local.
    expect(tripAllowsRoast(trip({ status: 'planning' }), '2026-03-12T00:00:00+01:00')).toBe(true);
    expect(tripAllowsRoast(trip({ status: 'planning' }), '2026-03-17T23:59:00+01:00')).toBe(true);
    // After the trip: the same grace as an ended trip, then over.
    expect(tripAllowsRoast(trip({ status: 'planning' }), '2026-03-24T10:00:00+01:00')).toBe(true);
    expect(tripRoastBlock(trip({ status: 'planning' }), '2026-03-25T10:00:00+01:00')).toBe(
      'trip_over',
    );
  });

  it('T-296: the guards still come first on a planned trip that is on', () => {
    const p = trip({ status: 'planning' });
    const lily = member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-06-10' });
    const alex = member({ memberId: 'alex', displayName: 'Alex', ageBand: 'unknown' });
    expect(roastAllowed(group(), members, piotr, allIn, p, BCN_NOW)).toEqual({
      allowed: false,
      cause: 'mode_off',
    });
    expect(roastAllowed(on, [...members, lily], piotr, allIn, p, BCN_NOW)).toEqual({
      allowed: false,
      cause: 'minor_in_group',
    });
    expect(roastAllowed(on, [...members, alex], piotr, allIn, p, BCN_NOW)).toEqual({
      allowed: false,
      cause: 'age_unconfirmed',
    });
    expect(roastAllowed(on, members, piotr, consentWithRoast([]), p, BCN_NOW)).toEqual({
      allowed: false,
      cause: 'member_opted_out',
    });
  });

  it('T-296: the grace counts on the trip calendar, not the date written in a UTC now', () => {
    const tci = trip({
      status: 'planning',
      timeZone: 'America/Grand_Turk',
      startDate: '2026-12-26',
      endDate: '2027-01-02',
    });
    // 20:00 in Grand Turk on end + 7 is 01:00Z on end + 8: still in the grace.
    expect(tripAllowsRoast(tci, '2027-01-10T01:00:00Z')).toBe(true);
    expect(tripAllowsRoast(tci, '2027-01-11T01:00:00Z')).toBe(false);
    // 20:00 on 25 Dec local is 26 Dec in UTC: not started yet.
    expect(tripRoastBlock(tci, '2026-12-26T01:00:00Z')).toBe('trip_not_started');
    expect(tripRoastBlock(tci, '2026-12-26T05:00:00Z')).toBeNull();
  });

  it('T-296: the grace now ends on the trip calendar for stored active/ended trips too (boundary can move a day)', () => {
    // Tokyo, end 5 Dec: 23:30Z on 12 Dec is already 13 Dec in Tokyo (end + 8).
    // Main read the date written in now (12 Dec, end + 7) and allowed it.
    const tokyo = (status: 'active' | 'ended') =>
      trip({ status, timeZone: 'Asia/Tokyo', startDate: '2026-12-01', endDate: '2026-12-05' });
    for (const s of ['active', 'ended'] as const) {
      expect(tripRoastBlock(tokyo(s), '2026-12-12T23:30:00Z')).toBe('trip_over');
      expect(tripRoastBlock(tokyo(s), '2026-12-12T14:30:00Z')).toBeNull(); // 23:30 on 12 Dec in Tokyo
    }
  });

  it('T-296: explicit statuses stand (a seeded active trip reads exactly as before)', () => {
    expect(tripAllowsRoast(trip({ status: 'active' }), '2026-03-10T10:00:00+01:00')).toBe(true);
    expect(tripAllowsRoast(trip({ status: 'closed' }), BCN_NOW)).toBe(false);
    expect(tripRoastBlock(trip({ status: 'active', endDate: 'soon' }), BCN_NOW)).toBe('trip_over');
    expect(tripRoastBlock(trip({ status: 'planning', timeZone: 'Mars/Olympus' }), BCN_NOW)).toBe(
      null,
    );
    expect(tripRoastBlock(trip({ status: 'planning', startDate: '??' }), BCN_NOW)).toBe(
      'trip_over',
    );
  });
});

describe('roastTopicBlocked (gate 2 blocklist)', () => {
  it.each(fixture.blocked.map((c) => [c.id, c.line, c.category] as const))(
    'blocks %s',
    (_id, line, category) => {
      expect(roastTopicBlocked(line, DEFAULT_ROAST_BLOCKLIST)).toBe(category);
    },
  );

  it.each(fixture.allowed.map((c) => [c.id, c.line] as const))('allows %s', (_id, line) => {
    expect(roastTopicBlocked(line)).toBeNull();
  });

  it('covers every required category from SAFETY F5 / the task', () => {
    const cats = new Set(fixture.blocked.map((c) => c.category));
    for (const c of [
      'body',
      'romance',
      'outsider',
      'protected_trait',
      'health',
      'intoxication',
      'hardship',
      'legal',
      'minor',
      'left_member',
      'private_data',
    ] as const) {
      expect(cats.has(c)).toBe(true);
    }
  });

  it('"Henry\'s sick" is never a roast, with curly apostrophes too', () => {
    expect(roastTopicBlocked('Henry’s sick so €0 for him')).toBe('health');
  });

  it('matches whole words only', () => {
    expect(roastTopicBlocked('the hostel was €20 a night')).toBeNull();
    expect(roastTopicBlocked('Dean brokered a €5 deal on the tab')).toBeNull();
    expect(roastTopicBlocked('i’ll allow it, €14 for a water')).toBeNull();
  });

  it('round 3 flaw 4: VOICE §7.3 / §4.8 material passes; person-targeting variants still block', () => {
    for (const fine of [
      'the €180 Sintra driver, worth it per both of you',
      'most expensive thing: the Sintra driver, €180, worth it per both of you',
      'a single €14 water',
      'every single uber was Arjun',
      'asleep at the wheel of this trip',
      'the airbnb host fee was €40, split 6 ways',
    ]) {
      expect(roastTopicBlocked(fine), fine).toBeNull();
    }
    expect(roastTopicBlocked('Crowley is single and spent €40 at the bar proving it')).toBe(
      'romance',
    );
    expect(roastTopicBlocked('Arjun, still single, €40 on the tab')).toBe('romance');
    expect(roastTopicBlocked('the driver was lost for 40 minutes, €23')).toBe('outsider');
    expect(roastTopicBlocked("the driver's attitude cost us €23")).toBe('outsider');
    expect(roastTopicBlocked('our host charged €1,380 for that')).toBe('outsider');
    expect(roastTopicBlocked('the hosts were weird about the €50 deposit')).toBe('outsider');
    expect(roastTopicBlocked('the driver couldn’t find the airbnb, 40 minutes for €23')).toBe(
      'outsider',
    );
    // The idiom is blanked whole; "asleep" on its own is still a body topic.
    expect(roastTopicBlocked('Piotr fell asleep at dinner, €0 spent')).toBe('body');
    expect(roastTopicBlocked('asleep at the wheel again, and Crowley was asleep by 10')).toBe(
      'body',
    );
  });

  it('T-099: no "looks shared" carve-out (the recap line is gone); looks are a body topic', () => {
    expect(ROAST_IDIOMS.some((i) => i.includes('look'))).toBe(false);
    expect(roastTopicBlocked('1 charge that looks shared is waiting on a tap in dms')).toBe('body');
    expect(roastTopicBlocked("Crowley's looks shared the spotlight with his €90 tab")).toBe('body');
    expect(roastTopicBlocked('her looks shared?')).toBe('body');
    expect(roastTopicBlocked("Crowley's looks cost him €40 at the door")).toBe('body');
    expect(roastTopicBlocked('looks shared, and so does his ugly shirt')).toBe('body');
    expect(roastTopicBlocked('Piotr looks rough after €90 of rounds')).toBe('body');
  });

  it('extra caller-supplied terms are honored', () => {
    expect(
      roastTopicBlocked('Crowley and the karaoke machine', [{ term: 'karaoke', category: 'body' }]),
    ).toBe('body');
    expect(roastTopicBlocked('anything', [{ term: '  ', category: 'body' }])).toBeNull();
  });
});

describe('T-422: the caution flag is reported before an unconfirmed age (reason only)', () => {
  const members = barcelonaMembers();
  const unknown = member({ memberId: 'alex', displayName: 'Alex', ageBand: 'unknown' });
  const newcomer = {
    ...member({ memberId: 'nina', displayName: 'Nina', role: 'guest', active: false }),
    onboarding: 'pending' as const,
  };
  const lily = member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-06-10' });

  it('flag + unconfirmed age, flag + newcomer in setup: age_hint, still blocked', () => {
    const flagged = group({ roastMode: true, profileAgeCaution: true });
    expect(groupRoastBlock(flagged, [...members, unknown], trip(), BCN_NOW)).toBe('age_hint');
    expect(groupRoastBlock(flagged, [...members, newcomer], trip(), BCN_NOW)).toBe('age_hint');
    // without the flag the same rosters keep the unconfirmed cause
    const on = group({ roastMode: true });
    expect(groupRoastBlock(on, [...members, unknown], trip(), BCN_NOW)).toBe('age_unconfirmed');
    expect(groupRoastBlock(on, [...members, newcomer], trip(), BCN_NOW)).toBe('age_unconfirmed');
  });

  it('the provisioned causes and mode off still come first', () => {
    expect(
      groupRoastBlock(
        group({ roastMode: true, profileAgeCaution: true }),
        [...members, lily],
        trip(),
        BCN_NOW,
      ),
    ).toBe('minor_in_group');
    expect(
      groupRoastBlock(
        group({ roastMode: true, profileAgeCaution: true, familyModeForced: true }),
        members,
        trip(),
        BCN_NOW,
      ),
    ).toBe('family_mode');
    expect(
      groupRoastBlock(group({ profileAgeCaution: true }), [...members, unknown], trip(), BCN_NOW),
    ).toBe('mode_off');
  });

  it('outcome table: blocked exactly when it was blocked before, whatever the combination', () => {
    // the pre-T-422 order, copied here as the reference
    const before = (g: ReturnType<typeof group>, ms: Parameters<typeof groupRoastBlock>[1]) => {
      if (g.settings.roastMode !== true) return 'mode_off';
      if (groupHasMinor(ms, BCN_NOW)) return 'minor_in_group';
      if (isFamilyMode(g, ms, BCN_NOW)) return 'family_mode';
      if (ms.some(isOnboardingPending) || groupAgeUnconfirmed(g, ms, BCN_NOW))
        return 'age_unconfirmed';
      if (g.settings.profileAgeCaution === true) return 'age_hint';
      return tripRoastBlock(trip(), BCN_NOW);
    };
    const rosters = [members, [...members, unknown], [...members, newcomer], [...members, lily]];
    for (const roastMode of [false, true])
      for (const profileAgeCaution of [false, true])
        for (const familyModeForced of [false, true])
          for (const allAdultsConfirmed of [false, true])
            for (const ms of rosters) {
              const g = group({
                roastMode,
                profileAgeCaution,
                familyModeForced,
                allAdultsConfirmed,
              });
              const after = groupRoastBlock(g, ms, trip(), BCN_NOW);
              expect(after === null).toBe(before(g, ms) === null);
              if (profileAgeCaution) expect(after).not.toBeNull();
            }
  });
});
