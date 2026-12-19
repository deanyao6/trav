/**
 * T-305 (SAFETY §2.7.1): in a group whose ages are unconfirmed (an active
 * member with no known age, no `allAdultsConfirmed`, no known minor), the
 * restricted-content screen reads model-written drafts (`modelWritten`, or a
 * meaning-check hold) and code-written ledger records exactly as in family
 * mode, except in a DM to a confirmed adult. Every other draft there, and
 * every draft in a group of confirmed adults, is unchanged.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import { groupAgeUnconfirmed, isFamilyMode, screenOutbound } from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const NOW = '2026-12-31T14:00:00Z';
const unknown = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead' }),
  member({ memberId: 'sam', displayName: 'Sam' }),
];
const mixed = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
  member({ memberId: 'sam', displayName: 'Sam' }),
];
const adults = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
  member({ memberId: 'sam', displayName: 'Sam', birthDate: '1970-11-02' }),
];
const base = (members: ScreenContext['members'], allAdults = false): ScreenContext => ({
  group: group({ allAdultsConfirmed: allAdults }),
  members,
  trip: trip(),
  consent: () => undefined,
  now: NOW,
});
const UNCONFIRMED = base(unknown);
const BAR = 'shots at razzmatazz, then the sunset bar';

function draft(text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage {
  return { id: 'msg_1', groupId: 'g1', to: { kind: 'group' }, text, ...extra };
}
const dm = (to: string): Partial<OutboundMessage> => ({ to: { kind: 'member', memberId: to } });

describe('T-305 the screen in a group whose ages are unconfirmed', () => {
  it('the fixtures: unconfirmed, mixed and adults; none is family mode', () => {
    for (const m of [unknown, mixed, adults]) expect(isFamilyMode(group(), m, NOW)).toBe(false);
    expect(groupAgeUnconfirmed(group(), unknown, NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group(), mixed, NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group(), adults, NOW)).toBe(false);
  });

  it('a model-written bar line to the group is held, cause and tags only', () => {
    const r = screenOutbound(draft(BAR), { ...UNCONFIRMED, modelWritten: true });
    expect(r.outbound).toBeNull();
    expect(r.suppressed.map((s) => s.cause)).toEqual(['minor_alcohol']);
    expect(JSON.stringify(r.suppressed)).not.toMatch(/razzmatazz|sunset/u);
  });

  it('control: the same line with no model mark (a code-written line) is unchanged', () => {
    const r = screenOutbound(draft(BAR), UNCONFIRMED);
    expect(r.suppressed).toEqual([]);
    expect((r.outbound as OutboundMessage).text).toBe(BAR);
  });

  it('a meaning-check hold is read there too (fail closed even with no mark)', () => {
    const r = screenOutbound(draft('about 15 min by taxi.'), {
      ...UNCONFIRMED,
      meaningHold: 'budget',
    });
    expect(r.outbound).toBeNull();
    expect(r.suppressed[0]).toMatchObject({ cause: 'minor_meaning_check', detail: 'budget' });
  });

  it('a neutral model line goes out', () => {
    const r = screenOutbound(draft('about 15 min by taxi from the hotel.'), {
      ...UNCONFIRMED,
      modelWritten: true,
    });
    expect(r.suppressed).toEqual([]);
  });

  it('DMs: an unknown-age member is screened; a confirmed adult in a mixed group is not', () => {
    const toSam = screenOutbound(draft(BAR, dm('sam')), {
      ...base(mixed),
      modelWritten: true,
    });
    expect(toSam.outbound).toBeNull();
    const toPat = screenOutbound(draft(BAR, dm('pat')), { ...base(mixed), modelWritten: true });
    expect(toPat.suppressed).toEqual([]);
    // an id that is no member fails closed
    const toNobody = screenOutbound(draft(BAR, dm('zed')), {
      ...base(mixed),
      modelWritten: true,
    });
    expect(toNobody.outbound).toBeNull();
  });

  it('a ledger record is read as in family mode: its own words pass, any other drink word is held', () => {
    const fixed = 'fixed: 2 cocktails €24 → €28 · €112 so far';
    const ok = screenOutbound(
      draft(fixed, { ledgerRecord: { echoes: ['2 cocktails'] } }),
      UNCONFIRMED,
    );
    expect(ok.suppressed).toEqual([]);
    const extra = screenOutbound(
      draft(`${fixed}\nanother round of margaritas?`, {
        ledgerRecord: { echoes: ['2 cocktails'] },
      }),
      UNCONFIRMED,
    );
    expect(extra.outbound).toBeNull();
  });

  it('a group of confirmed adults, or one the lead attested, is never screened here', () => {
    for (const ctx of [base(adults), base(unknown, true)]) {
      const r = screenOutbound(draft(BAR), { ...ctx, modelWritten: true, meaningHold: 'yes' });
      expect(r.suppressed).toEqual([]);
      expect((r.outbound as OutboundMessage).text).toBe(BAR);
    }
  });
});
