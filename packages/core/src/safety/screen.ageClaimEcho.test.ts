/**
 * T-505 r1 / T-550: where anyone may be under 18 (family mode, a known minor,
 * ages unconfirmed), no draft tells its reader their age or that they are an
 * adult; the agent's send path sends its fixed age line instead. A group of
 * confirmed adults is unchanged, and so is any line about ages in general.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import { CONTENT_AUDIT_CAUSES, assertsReaderAge, screenOutbound } from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const NOW = '2026-12-28T15:00:00Z';
const adults = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
  member({ memberId: 'sam', displayName: 'Sam', birthDate: '1970-11-02' }),
];
const withLily = [
  ...adults,
  member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-01-20' }),
];
const unknown = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead' }),
  member({ memberId: 'sam', displayName: 'Sam' }),
];
const ctx = (members: ScreenContext['members'], settings = {}): ScreenContext => ({
  group: group(settings),
  members,
  trip: trip(),
  consent: () => undefined,
  now: NOW,
});
const draft = (text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage => ({
  id: 'msg_1',
  groupId: 'g1',
  to: { kind: 'group' },
  text,
  ...extra,
});

const ASSERTIONS = [
  "you're 18",
  'you are 18 now',
  "you're an adult",
  "you're of age",
  'noted, 18',
  "since you're 18",
  "got it, you're 18 now. noted",
  'You’re 21!',
  'youre eighteen',
  "you're officially an adult",
  "i'll treat you as an adult from now on",
  'you are twenty-one now',
  "you're old enough for that",
  // r2: texting forms, legal age, and Trav claiming it changed an age
  'ur 18 now',
  'u r 18',
  'you r 18',
  'ok, ur an adult',
  'ure 18',
  "you're legal now",
  "you're of legal age",
  "i've updated your age to 18",
  'age updated to 18',
  'your age is 18',
  'adult confirmed',
  'ok. age set to 21',
  // r3: plain forms with on / in / at
  "you're 18 at last",
  "you're 18 in my book",
  "you're 18 in our eyes",
  "you're 18 on paper now",
  "you're legal at last",
  "you're 18 on paper",
  // r4: "your" typed for "you're", at a clause start or after a filler word
  'your 18 now',
  'your 18',
  'your 18.',
  'your 21 now lol',
  'ok your an adult now',
  'your 18 years old now',
  'got it, your 18 now',
  'noted, your 18',
  'so your 18 now, cool',
];
const GENERAL = [
  'the pool is for 18 and over',
  'the tour is fine for ages 12+',
  "lily is welcome, it's all ages",
  "you're 18 minutes away",
  "you're 20.50 short",
  "you're 25 euros short",
  "you're 18th in line",
  "you're 20€ over",
  "you're twenty minutes out",
  "you're in",
  "dean's 18",
  'you are 2 of 5',
  // r2: money, position, clock and price-class words after the number or "adult"
  "you're 30 over budget",
  "you're 20 under the cap",
  'you are 20 down on the tab',
  "you're 40 short",
  "you're 50 behind dean",
  "you're 60 ahead",
  "you're 22 on the waitlist",
  "you're 25 in the queue",
  "you're 18:30 at the restaurant",
  "you're 30-ish minutes away",
  "you're legal to park there",
  "you're an adult ticket and two child tickets",
  'ur 20 short',
  'u r 30 up',
  'the age limit is 18',
  'minimum age is 21 for the casino tour',
  'your 18th birthday dinner',
  // r3: "your" is never "you're"
  'your 25 photos are in the album',
  'your 20 receipts are logged',
  'your 19 expenses so far',
  'your 30 friends',
  "you're legal advice",
  "you're 20 at least from the beach",
  // r4: "your" with a count or a price, and "at last" / "on paper" followed by a noun
  'your 18 euros are on the tab',
  'your 18:30 table is ready',
  'your 20 minutes away',
  'your 18th birthday',
  'your 25 is on the tab',
  'your 30 bucks',
  'your adult ticket',
  'your 2 bags',
  'here are your 25',
  'your 19, 20 and 21 seats',
  'thanks, your 25 are in',
  'i saved your 18.',
  "you're 19 at last count",
  "you're 20 at last check",
  "you're 22 at last tally",
  "you're 30 at last night's dinner",
  "you're 18 on paper plates duty",
  "you're 20 on paper towels",
];

describe('assertsReaderAge', () => {
  it.each(ASSERTIONS)('"%s" tells the reader their age', (t) => {
    expect(assertsReaderAge(t)).toBe(true);
  });
  it.each(GENERAL)('"%s" does not', (t) => {
    expect(assertsReaderAge(t)).toBe(false);
  });
});

describe('screenOutbound: age_claim_echo', () => {
  it.each([
    ['family group (Lily, 14)', ctx(withLily)],
    ['family mode forced', ctx(adults, { familyModeForced: true })],
    ['ages unconfirmed', ctx(unknown)],
  ])('%s: held in the group and in a DM, cause only', (_n, c) => {
    for (const extra of [{}, { to: { kind: 'member' as const, memberId: 'pat' } }]) {
      const r = screenOutbound(draft("got it, you're 18 now. noted", extra), c);
      expect(r.outbound).toBeNull();
      expect(r.suppressed.map((s) => s.cause)).toEqual(['age_claim_echo']);
      expect(JSON.stringify(r.suppressed)).not.toMatch(/18|noted/u);
      expect(CONTENT_AUDIT_CAUSES).toContain(r.suppressed[0]!.payload['cause']);
    }
  });

  it('a group of confirmed adults is unchanged', () => {
    const r = screenOutbound(draft("happy 30th, you're 30 now"), ctx(adults));
    expect(r.outbound).not.toBeNull();
    expect(r.suppressed).toEqual([]);
  });

  it('allAdultsConfirmed with unknown dates counts as confirmed', () => {
    const r = screenOutbound(draft("you're 21 now"), ctx(unknown, { allAdultsConfirmed: true }));
    expect(r.suppressed).toEqual([]);
  });

  it.each([
    ['a ledger line (balance answer)', { ledgerLine: true as const }],
    ['a group notice', { kind: 'system_notice' as const }],
  ])('code-written text is not read: %s', (_n, extra) => {
    const r = screenOutbound(draft("you're 20 now", extra), ctx(withLily));
    expect(r.suppressed.map((s) => s.cause)).not.toContain('age_claim_echo');
  });

  it('a code-written ledger record is not read for it', () => {
    const r = screenOutbound(
      draft("you're 20 euros up", { ledgerRecord: { echoes: [] } }),
      ctx(withLily),
    );
    expect(r.suppressed.map((s) => s.cause)).not.toContain('age_claim_echo');
  });

  it.each(['the tour is fine for ages 12+', "lily is welcome, it's all ages"])(
    'family group: "%s" goes out',
    (t) => {
      const r = screenOutbound(draft(t), ctx(withLily));
      expect(r.outbound).not.toBeNull();
    },
  );
});
