/**
 * T-312 (SAFETY §2.7.1 E): an invisible character (zero-width space,
 * non-joiner, joiner, word joiner, BOM, soft hyphen) BETWEEN two letters may
 * join one word or split two, and code cannot know which; the content tagger
 * reads both readings and keeps every tag of either. Excusing matches (a
 * benign place name) never cross one.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import {
  detectContentTags,
  hasInvisibleJoin,
  invisibleJoinReadings,
  isRestrictedText,
  maskBenignPlaceNames,
  normalizeText,
  screenOutbound,
} from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const cp = (n: number): string => String.fromCodePoint(n);
const ZWSP = cp(0x200b);
const ZWNJ = cp(0x200c);
const ZWJ = cp(0x200d);
const WJ = cp(0x2060);
const BOM = cp(0xfeff);
const SHY = cp(0x00ad);
const ALL = [ZWSP, ZWNJ, ZWJ, WJ, BOM, SHY];

describe('T-312 invisibleJoinReadings', () => {
  it('text with none is its own only reading, unchanged', () => {
    for (const t of [
      'grace bay club tonight',
      'hello there',
      '',
      'a b',
      `${ZWSP}lead`,
      `trail${ZWSP}`,
    ])
      expect(invisibleJoinReadings(t)).toEqual([t]);
    expect(hasInvisibleJoin('cocktail')).toBe(false);
  });

  it.each(ALL.map((c) => [c.codePointAt(0)!.toString(16), c] as const))(
    'U+%s between two letters: deleted and as a space',
    (_hex, c) => {
      expect(invisibleJoinReadings(`cock${c}tail`)).toEqual(['cocktail', 'cock tail']);
      expect(hasInvisibleJoin(`cock${c}tail`)).toBe(true);
    },
  );

  it('a run of them is one join; one beside a space or digit is no join', () => {
    expect(invisibleJoinReadings(`bay${ZWSP}${SHY}club`)).toEqual(['bayclub', 'bay club']);
    expect(hasInvisibleJoin(`bay ${ZWSP}club`)).toBe(false);
    expect(hasInvisibleJoin(`club${ZWSP}18`)).toBe(false);
  });
});

describe('T-312 detectContentTags reads both readings', () => {
  it.each([
    [`grace bay${ZWSP}club tonight`, 'nightlife'],
    [`night${SHY}club`, 'nightlife'],
    [`cock${ZWSP}tail`, 'alcohol'],
    [`ba${ZWSP}r`, 'bar'],
    [`pool${ZWJ}bar`, 'bar'],
    [`rum${WJ}punch`, 'alcohol'],
    [`beach${BOM}bar`, 'bar'],
  ])('%j is restricted (%s)', (text, tag) => {
    expect(detectContentTags(text)).toContain(tag);
    expect(isRestrictedText(text)).toBe(true);
  });

  it('ordinary text is read once, as before (one reading; the fixtures diff is in the T-312 report)', () => {
    for (const t of [
      'grace bay club tonight',
      'a quiet beach day with the kids',
      'cocktails and a nightclub, then the casino',
      'fruit punch at the kids club',
      'rosé at lunch',
    ])
      expect(invisibleJoinReadings(t)).toEqual([t]);
    expect(detectContentTags('a quiet beach day with the kids')).toEqual([]);
    expect(detectContentTags('fruit punch at the kids club')).toEqual([]);
    expect(detectContentTags('cocktails and a nightclub')).toEqual(
      detectContentTags(`cocktails and a night${SHY}club`),
    );
  });

  it('a join that changes nothing tags nothing', () => {
    expect(detectContentTags(`snor${ZWSP}kel tour`)).toEqual([]);
    expect(detectContentTags(`ice cr${SHY}eam`)).toEqual([]);
  });
});

describe('T-312 normalizeText', () => {
  it('by default deletes every invisible character, as before', () => {
    expect(normalizeText(`cer${ZWSP}tainly`)).toBe('certainly');
    expect(normalizeText(`grace bay${ZWSP}club`)).toBe('grace bayclub');
  });

  it('keepJoins keeps one between two letters and deletes the rest', () => {
    expect(normalizeText(`grace bay${ZWSP}${SHY}club`, { keepJoins: true })).toBe(
      `grace bay${SHY}club`,
    );
    expect(normalizeText(`${ZWSP}grace bay ${ZWSP}club`, { keepJoins: true })).toBe(
      'grace bay club',
    );
  });
});

describe('T-312 the outbound screen: a benign name never matches across a join', () => {
  const NOW = '2026-12-31T14:00:00Z';
  const ctx: ScreenContext = {
    group: group(),
    members: [
      member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
      member({ memberId: 'kit', displayName: 'Kit', birthDate: '2012-01-20' }),
    ],
    trip: trip(),
    consent: () => undefined,
    now: NOW,
    benignPlaceNames: ['grace bay club'],
  };
  const draft = (text: string): OutboundMessage => ({
    id: 'msg_1',
    groupId: 'g1',
    to: { kind: 'group' },
    text,
  });

  it('the mask keeps the join, so the name stays readable', () => {
    expect(maskBenignPlaceNames(`grace bay${ZWSP}club tonight`, ['grace bay club'])).toBe(
      `grace bay${ZWSP}club tonight`,
    );
    expect(maskBenignPlaceNames('grace bay club tonight', ['grace bay club'])).toBe('· tonight');
  });

  it.each([
    `grace bay${ZWSP}club tonight, the kids will love it`,
    `gra${ZWSP}ce bay club tonight`,
    `the night${SHY}club by the beach`,
    `try a cock${ZWSP}tail at sunset`,
    `the ba${ZWSP}r on the beach`,
  ])('%j is held in a family group', (text) => {
    expect(screenOutbound(draft(text), ctx).outbound).toBeNull();
  });

  it('the plain hotel name still goes', () => {
    expect(
      screenOutbound(draft('grace bay club tonight, quiet pool for the kids'), ctx).outbound,
    ).not.toBeNull();
  });
});
