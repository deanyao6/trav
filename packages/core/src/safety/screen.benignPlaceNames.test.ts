/**
 * T-320 (SAFETY §2.7.1 E): the outbound screen leaves the agent's benign place
 * names (a resort, the group's own vetted stay) out of its keyword scan, as a
 * whole phrase only; every other word is still read.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import { isRestrictedText, maskBenignPlaceNames, screenOutbound } from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const NOW = '2026-12-31T14:00:00Z';
const members = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
  member({ memberId: 'kit', displayName: 'Kit', birthDate: '2012-01-20' }),
];
const NAMES = ['grace bay club', 'ocean club', 'ocean club west', 'sunset beach club'];
const base: ScreenContext = {
  group: group(),
  members,
  trip: trip(),
  consent: () => undefined,
  now: NOW,
};
const withNames: ScreenContext = { ...base, benignPlaceNames: NAMES };

function draft(text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage {
  return { id: 'msg_1', groupId: 'g1', to: { kind: 'group' }, text, ...extra };
}

describe('T-320 maskBenignPlaceNames', () => {
  // r1 #1 (changed expectation): between a name's words only one run of spaces or tabs, one
  // hyphen, or a dot inside a word; never a sentence or clause break, a line break or an emoji
  it('masks the whole phrase in any case, with accents, a hyphen or spaces between words', () => {
    expect(maskBenignPlaceNames('Grace Bay Club: on the beach', NAMES)).toBe('·: on the beach');
    expect(maskBenignPlaceNames('the OCEAN-CLUB West pool', NAMES)).toBe('the · pool');
    expect(maskBenignPlaceNames('gráce bay club', NAMES)).toBe('·');
    expect(maskBenignPlaceNames('grace  bay\tclub', NAMES)).toBe('·');
  });

  it.each([
    'grace bay. club tonight',
    'grace bay, club tonight',
    'grace bay; club tonight',
    'grace bay: club tonight',
    'grace bay / club tonight',
    'grace bay! club tonight',
    'grace bay? club tonight',
    'grace bay\nclub tonight',
    'grace bay 🎉 club tonight',
    'grace bay -- club tonight',
    'grace bay .club tonight',
  ])('never across a break: %s', (t) => {
    expect(maskBenignPlaceNames(t, NAMES)).toContain('club');
  });

  it('a maps link writes the name with "+": masked inside the link only', () => {
    expect(
      maskBenignPlaceNames('https://www.google.com/maps/search/Grace+Bay+Club,+Grace+Bay', NAMES),
    ).not.toMatch(/club/iu);
    expect(maskBenignPlaceNames('grace+bay+club tonight', NAMES)).toContain('club');
  });

  it('never a part of a word or a different phrase', () => {
    expect(maskBenignPlaceNames('the club tonight', NAMES)).toBe('the club tonight');
    expect(maskBenignPlaceNames('grace bay clubs', NAMES)).toBe('grace bay clubs');
    expect(maskBenignPlaceNames('the beach club', NAMES)).toBe('the beach club');
  });
});

describe('T-320 r2 #2: a dot inside a word never makes a safe phrase (as on b52c192)', () => {
  it.each([
    'the kids.club is great',
    'the snack.bar is great',
    'the juice.bar',
    'the root.beer',
    'the ginger.ale',
    'the alcohol.free',
    'the golf.club',
  ])('%s: still tagged', (t) => {
    expect(isRestrictedText(t)).toBe(true);
  });

  it.each(['the kids club is great', 'the kids-club', 'the snack bar is great', 'the root beer'])(
    '%s: the safe phrase as written',
    (t) => {
      expect(isRestrictedText(t)).toBe(false);
    },
  );
});

describe('T-320 screenOutbound with benign place names (family mode)', () => {
  it.each([
    'grace bay club: on the beach, about 20 min from the airport',
    'about 20 min by taxi to the ocean club',
    'Ocean Club West has a kids pool',
  ])('goes: %s', (text) => {
    expect(screenOutbound(draft(text), base).outbound).toBeNull();
    expect(screenOutbound(draft(text), withNames).outbound).not.toBeNull();
  });

  it('also to the minor’s DM (a hotel is not restricted content)', () => {
    const d = draft('grace bay club is 20 min from the airport', {
      to: { kind: 'member', memberId: 'kit' },
    });
    expect(screenOutbound(d, withNames).outbound).not.toBeNull();
  });

  const MUST_HOLD = [
    'beach day at grace bay. club tonight for mom and dad',
    'morning on grace bay, club tonight 🎉',
    'spend the day on grace bay, club after dinner',
    'the island. club tonight is fun',
  ];

  it.each(MUST_HOLD)('r1 #1 held in the group: %s', (text) => {
    const r = screenOutbound(draft(text), {
      ...withNames,
      benignPlaceNames: [...NAMES, 'island club'],
    });
    expect(r.outbound).toBeNull();
  });

  it.each(MUST_HOLD)('r1 #1 held in the minor’s DM: %s', (text) => {
    const d = draft(text, { to: { kind: 'member', memberId: 'kit' } });
    const r = screenOutbound(d, { ...withNames, benignPlaceNames: [...NAMES, 'island club'] });
    expect(r.outbound).toBeNull();
  });

  it.each([
    'the grace bay club bar is lovely at sunset',
    'cocktails at the ocean club tonight',
    'the lounge at ocean club west',
    'grace bay club, then the club tonight',
  ])('still held: %s', (text) => {
    const r = screenOutbound(draft(text), withNames);
    expect(r.outbound).toBeNull();
    expect(r.suppressed.length).toBeGreaterThan(0);
  });
});
