/** T-283: the startup family-mode notice's quiet hours (21:00 to the group's morning time). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_GROUP_SETTINGS } from '@trav/core';
import { FAMILY_NOTICE_JOB, familyNoticeAt, familyNoticeJob } from './familyNotice.js';

const TZ = 'America/Grand_Turk'; // UTC-5 in December
const group = (morningTime?: string) => ({
  settings: { ...DEFAULT_GROUP_SETTINGS, ...(morningTime !== undefined ? { morningTime } : {}) },
});

describe('familyNoticeAt', () => {
  it('daytime is now; before the morning time it is that morning; from 21:00 it is the next morning', () => {
    const g = group('09:00');
    expect(familyNoticeAt(g, TZ, '2026-12-20T09:00:00-05:00')).toBeUndefined();
    expect(familyNoticeAt(g, TZ, '2026-12-20T20:59:00-05:00')).toBeUndefined();
    expect(familyNoticeAt(g, TZ, '2026-12-20T03:00:00-05:00')).toBe('2026-12-20T09:00:00-05:00');
    expect(familyNoticeAt(g, TZ, '2026-12-20T08:59:00-05:00')).toBe('2026-12-20T09:00:00-05:00');
    expect(familyNoticeAt(g, TZ, '2026-12-20T21:00:00-05:00')).toBe('2026-12-21T09:00:00-05:00');
    expect(familyNoticeAt(g, TZ, '2026-12-20T23:30:00-05:00')).toBe('2026-12-21T09:00:00-05:00');
  });

  it('reads the clock in the group time zone, whatever offset `now` is written in', () => {
    // 07:00 UTC is 02:00 in Grand Turk: quiet.
    expect(familyNoticeAt(group('09:00'), TZ, '2026-12-20T07:00:00Z')).toBe(
      '2026-12-20T09:00:00-05:00',
    );
  });

  it('the default morning time is 10:00; minutes are kept', () => {
    expect(familyNoticeAt(group(), TZ, '2026-12-20T09:30:00-05:00')).toBe(
      '2026-12-20T10:00:00-05:00',
    );
    expect(familyNoticeAt(group('07:30'), 'Europe/Lisbon', '2026-12-20T06:00:00Z')).toBe(
      '2026-12-20T07:30:00Z',
    );
  });

  it('one job per group', () => {
    expect(familyNoticeJob('grp_x', '2026-12-20T09:00:00-05:00')).toEqual({
      jobId: 'family_notice:grp_x',
      groupId: 'grp_x',
      tripId: null,
      kind: FAMILY_NOTICE_JOB,
      runAt: '2026-12-20T09:00:00-05:00',
      payload: {},
    });
  });
});
