import { describe, expect, it } from 'vitest';
import {
  MAX_PLAUSIBLE_AGE,
  adultsAttested,
  ageOn,
  audienceIncludesMinor,
  birthDateIssue,
  detectContentTags,
  groupAgeUnconfirmed,
  groupHasMinor,
  hasUnreadableBirthDate,
  isAgeUnknown,
  isConfirmedAdult,
  isFamilyMode,
  isMinor,
  isRestrictedContent,
  isRestrictedText,
  leadCanConfirmAdults,
  mayChangeLedger,
  noLedgerAdult,
  restrictedContentAllowed,
} from './index.js';
import { TravError } from '../errors.js';
import { group, member } from './test-helpers.js';

const NOW = '2026-10-22T12:00:00Z';

describe('isMinor / ageOn', () => {
  it('birthDate under 18 is a minor', () => {
    expect(
      isMinor(member({ memberId: 'l', displayName: 'Lily', birthDate: '2012-06-10' }), NOW),
    ).toBe(true);
  });

  it('turns adult exactly on the 18th birthday, not the day before', () => {
    const m = member({ memberId: 'x', displayName: 'X', birthDate: '2008-10-22' });
    expect(isMinor(m, '2026-10-21T23:59:59Z')).toBe(true);
    expect(isMinor(m, '2026-10-22T00:00:00Z')).toBe(false);
    expect(ageOn(m, '2026-10-22T00:00:00Z')).toBe(18);
  });

  it('a Feb 29 birthday turns 18 on Mar 1 in a common year', () => {
    const m = member({ memberId: 'x', displayName: 'X', birthDate: '2008-02-29' });
    expect(isMinor(m, '2026-02-28T12:00:00Z')).toBe(true);
    expect(isMinor(m, '2026-03-01T12:00:00Z')).toBe(false);
  });

  it('uses the local date written in `now`', () => {
    const m = member({ memberId: 'x', displayName: 'X', birthDate: '2008-10-23' });
    // 23:30 on the 22nd in New York is the 23rd in UTC; the local date says still 17.
    expect(isMinor(m, '2026-10-22T23:30:00-04:00')).toBe(true);
  });

  it("ageBand 'under18' is a minor even without a birthDate", () => {
    expect(isMinor(member({ memberId: 'x', displayName: 'X', ageBand: 'under18' }), NOW)).toBe(
      true,
    );
  });

  it('either signal is enough: an adult birthDate does not override under18 band (fail safe)', () => {
    const m = member({
      memberId: 'x',
      displayName: 'X',
      birthDate: '1990-01-01',
      ageBand: 'under18',
    });
    expect(isMinor(m, NOW)).toBe(true);
    const n = member({
      memberId: 'y',
      displayName: 'Y',
      birthDate: '2015-01-01',
      ageBand: 'adult',
    });
    expect(isMinor(n, NOW)).toBe(true);
  });

  it('unknown age is NOT a minor but NOT a confirmed adult either', () => {
    const m = member({ memberId: 'x', displayName: 'X', ageBand: 'unknown' });
    expect(isMinor(m, NOW)).toBe(false);
    expect(isConfirmedAdult(m, NOW)).toBe(false);
  });

  it('malformed or future birthDates count as unknown', () => {
    const bad = member({ memberId: 'x', displayName: 'X', birthDate: '2008-02-30' });
    expect(ageOn(bad, NOW)).toBeUndefined();
    expect(isMinor(bad, NOW)).toBe(false);
    const future = member({ memberId: 'y', displayName: 'Y', birthDate: '2030-01-01' });
    expect(ageOn(future, NOW)).toBeUndefined();
    expect(isConfirmedAdult(future, NOW)).toBe(false);
  });

  it('confirmed adult from birthDate or adult band', () => {
    expect(
      isConfirmedAdult(member({ memberId: 'x', displayName: 'X', birthDate: '2000-01-01' }), NOW),
    ).toBe(true);
    expect(
      isConfirmedAdult(member({ memberId: 'y', displayName: 'Y', ageBand: 'adult' }), NOW),
    ).toBe(true);
  });

  it('throws on an invalid now', () => {
    expect(() =>
      isMinor(member({ memberId: 'x', displayName: 'X', birthDate: '2000-01-01' }), 'yesterday'),
    ).toThrow(TravError);
  });
});

describe('group predicates', () => {
  const dad = member({ memberId: 'dad', displayName: 'Dad', ageBand: 'adult' });
  const lily = member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-06-10' });
  const unknown = member({ memberId: 'u', displayName: 'U' });

  it('groupHasMinor: any active minor', () => {
    expect(groupHasMinor([dad, lily], NOW)).toBe(true);
    expect(groupHasMinor([dad], NOW)).toBe(false);
    expect(groupHasMinor([], NOW)).toBe(false);
  });

  it('a minor who left the chat no longer makes it a minor group', () => {
    const gone = member({
      memberId: 'lily',
      displayName: 'Lily',
      birthDate: '2012-06-10',
      active: false,
    });
    expect(groupHasMinor([dad, gone], NOW)).toBe(false);
  });

  it('groupAgeUnconfirmed: unknown age and not confirmed', () => {
    expect(groupAgeUnconfirmed(group(), [dad, unknown], NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, unknown], NOW)).toBe(
      false,
    );
    expect(groupAgeUnconfirmed(group(), [dad], NOW)).toBe(false);
    expect(groupAgeUnconfirmed(group(), [], NOW)).toBe(false);
  });

  it('T-170: a newcomer still in setup counts as unconfirmed, whatever the attestation says', () => {
    const newcomer = {
      ...member({
        memberId: 'n',
        displayName: 'new',
        role: 'guest',
        active: false,
        ageBand: 'unknown',
      }),
      onboarding: 'pending' as const,
    };
    expect(groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, newcomer], NOW)).toBe(
      true,
    );
    expect(groupAgeUnconfirmed(group(), [dad, newcomer], NOW)).toBe(true);
    // Once they left (or finished setup) they no longer count.
    const gone = { ...newcomer, leftAt: NOW };
    expect(groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, gone], NOW)).toBe(false);
    const { onboarding: _done, ...finished } = newcomer;
    void _done;
    expect(
      groupAgeUnconfirmed(
        group({ allAdultsConfirmed: true }),
        [dad, { ...finished, role: 'member', active: true, ageBand: 'adult' }],
        NOW,
      ),
    ).toBe(false);
  });

  it('T-305 (correctness review B): a newcomer in setup with a provisioned birth date', () => {
    const pending = (birthDate?: string) => ({
      ...member({
        memberId: 'n',
        displayName: 'new',
        role: 'guest',
        active: false,
        ageBand: 'unknown',
        ...(birthDate !== undefined ? { birthDate } : {}),
      }),
      onboarding: 'pending' as const,
    });
    // an adult birth date: a known age, so not unconfirmed (with or without allAdults)
    expect(groupAgeUnconfirmed(group(), [dad, pending('1990-04-02')], NOW)).toBe(false);
    expect(
      groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, pending('1990-04-02')], NOW),
    ).toBe(false);
    // ...but it does not hide another member's unknown age
    expect(groupAgeUnconfirmed(group(), [dad, unknown, pending('1990-04-02')], NOW)).toBe(true);
    // no birth date: unconfirmed, even over allAdults (fail closed)
    expect(groupAgeUnconfirmed(group(), [dad, pending()], NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, pending()], NOW)).toBe(
      true,
    );
    // an unreadable (future) birth date: unconfirmed
    expect(
      groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, pending('2099-01-01')], NOW),
    ).toBe(true);
    // a minor's birth date: as before (unconfirmed, whatever the attestation says)
    const kid = pending('2012-06-10');
    expect(isMinor(kid, NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group(), [dad, kid], NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group({ allAdultsConfirmed: true }), [dad, kid], NOW)).toBe(true);
    // an under18 band next to an adult birth date: never an adult
    expect(
      groupAgeUnconfirmed(group(), [dad, { ...pending('1990-04-02'), ageBand: 'under18' }], NOW),
    ).toBe(true);
  });

  it('audienceIncludesMinor fails closed on unknown ids', () => {
    expect(audienceIncludesMinor(['dad'], [dad, lily], NOW)).toBe(false);
    expect(audienceIncludesMinor(['dad', 'lily'], [dad, lily], NOW)).toBe(true);
    expect(audienceIncludesMinor(['stranger'], [dad, lily], NOW)).toBe(true);
    expect(audienceIncludesMinor([], [dad, lily], NOW)).toBe(false);
  });

  it('family mode: derived from a minor, or forced', () => {
    expect(isFamilyMode(group(), [dad, lily], NOW)).toBe(true);
    expect(isFamilyMode(group(), [dad], NOW)).toBe(false);
    expect(isFamilyMode(group({ familyModeForced: true }), [dad], NOW)).toBe(true);
  });
});

describe('T-283 unreadable birth dates', () => {
  // NOW is 2026-10-22.
  it('birthDateIssue: a real day, not after today, at most 120 years ago', () => {
    expect(birthDateIssue('2012-01-20', NOW)).toBeUndefined();
    expect(birthDateIssue('2026-10-22', NOW)).toBeUndefined(); // born today
    expect(birthDateIssue('1906-10-22', NOW)).toBeUndefined(); // exactly 120
    expect(MAX_PLAUSIBLE_AGE).toBe(120);
    for (const d of [
      '2012-20-01',
      '2012-02-30',
      '2025-02-29',
      '0000-00-00',
      '2012-1-20',
      '2012-01-20T00:00',
      '',
    ])
      expect(birthDateIssue(d, NOW), d).toBe('not_a_date');
    expect(birthDateIssue('2024-02-29', NOW)).toBeUndefined(); // a leap day is real
    expect(birthDateIssue('2026-10-23', NOW)).toBe('in_the_future');
    expect(birthDateIssue('2112-01-20', NOW)).toBe('in_the_future');
    expect(birthDateIssue('1905-10-23', NOW)).toBeUndefined(); // 120 until tomorrow
    expect(birthDateIssue('1905-10-22', NOW)).toBe('too_old'); // 121 today
    expect(birthDateIssue('1800-01-01', NOW)).toBe('too_old');
  });

  it('ageOn reads nothing from an implausibly old date (it used to say 226)', () => {
    const old = member({ memberId: 'x', displayName: 'X', birthDate: '1800-01-01' });
    expect(ageOn(old, NOW)).toBeUndefined();
    expect(hasUnreadableBirthDate(old, NOW)).toBe(true);
  });

  it('an adult band next to an unreadable date is not a confirmed adult, and its age is unknown', () => {
    for (const d of [
      '2012-20-01',
      '2012-02-30',
      '2112-01-20',
      '2026-10-23',
      '1800-01-01',
      '0000-00-00',
    ]) {
      const m = member({ memberId: 'x', displayName: 'X', birthDate: d, ageBand: 'adult' });
      expect(isConfirmedAdult(m, NOW), d).toBe(false);
      expect(isAgeUnknown(m, NOW), d).toBe(true);
      expect(isMinor(m, NOW), d).toBe(false);
      expect(groupAgeUnconfirmed(group(), [m], NOW), d).toBe(true);
      const u = member({ memberId: 'u', displayName: 'U', birthDate: d });
      expect(isAgeUnknown(u, NOW), d).toBe(true); // a parseable future date used to count as known
      const kid = member({ memberId: 'k', displayName: 'K', birthDate: d, ageBand: 'under18' });
      expect(isMinor(kid, NOW), d).toBe(true);
      expect(isAgeUnknown(kid, NOW), d).toBe(false);
    }
  });

  it('known ages are unchanged: a readable date or a band with no date', () => {
    expect(isAgeUnknown(member({ memberId: 'a', displayName: 'A', ageBand: 'adult' }), NOW)).toBe(
      false,
    );
    expect(
      isAgeUnknown(member({ memberId: 'b', displayName: 'B', birthDate: '2000-01-01' }), NOW),
    ).toBe(false);
    expect(isAgeUnknown(member({ memberId: 'c', displayName: 'C' }), NOW)).toBe(true);
    // Exactly 18 today is an adult; 18 tomorrow is still a minor.
    expect(
      isConfirmedAdult(member({ memberId: 'd', displayName: 'D', birthDate: '2008-10-22' }), NOW),
    ).toBe(true);
    expect(isMinor(member({ memberId: 'e', displayName: 'E', birthDate: '2008-10-23' }), NOW)).toBe(
      true,
    );
  });
});

describe('restricted content', () => {
  const dean = member({ memberId: 'dean', displayName: 'Dean', ageBand: 'adult' });
  const dad = member({ memberId: 'dad', displayName: 'Dad', ageBand: 'adult' });
  const lily = member({ memberId: 'lily', displayName: 'Lily', birthDate: '2012-06-10' });
  const family = [dean, dad, lily];

  it('isRestrictedContent: tag intersection', () => {
    expect(isRestrictedContent(['nightlife'])).toBe(true);
    expect(isRestrictedContent(['21+', 'family'])).toBe(true);
    expect(isRestrictedContent(['family', 'late_night'])).toBe(false);
    expect(isRestrictedContent([])).toBe(false);
  });

  it('detectContentTags: whole words only, benign phrases ignored', () => {
    expect(detectContentTags('the beach bar does rum punch')).toEqual(['bar', 'alcohol']);
    expect(detectContentTags('barça vs sevilla, sunday 9pm')).toEqual([]);
    expect(detectContentTags('kids’ club till 4 and the snack bar does smoothies')).toEqual([]);
    expect(detectContentTags('non-alcoholic cocktails')).toEqual(['alcohol']);
    expect(detectContentTags('non-alcoholic lemonade')).toEqual([]);
    // T-240 r2 #2: "punch" is a drink word now, so a punch line holds either way
    expect(detectContentTags('non-alcoholic punch')).toEqual(['alcohol']);
    expect(detectContentTags('there is a casino and a nightclub')).toEqual([
      'nightlife',
      'gambling',
    ]);
    expect(detectContentTags('adults only, 18+')).toEqual(['18+']);
    expect(isRestrictedText('snorkel tour at 9')).toBe(false);
  });

  it('T-240 r2 #1: no virgin-drink exemption; a benign phrase blanks only when it is the only hit', () => {
    expect(detectContentTags('virgin piña coladas for lily')).toEqual(['alcohol']);
    expect(detectContentTags('virgin daiquiris for the kids')).toEqual(['alcohol']);
    expect(detectContentTags('virgin mojito')).toEqual(['alcohol']);
    // the kept exemptions still pass on their own
    expect(detectContentTags('lounge chairs on the sand')).toEqual([]);
    expect(detectContentTags('for the sake of the sunset, leave at 5')).toEqual([]);
    expect(detectContentTags('shots of the sunset from the dock')).toEqual([]);
    expect(detectContentTags('ginger ale and fries')).toEqual([]);
    // ...but never when anything else in the line is tagged
    expect(detectContentTags('lounge chairs and a rum punch')).toEqual(['bar', 'alcohol']);
    expect(detectContentTags('shots of the good tequila')).toEqual(['alcohol']);
    expect(detectContentTags('for the sake of it, sake and sushi')).toEqual(['alcohol']);
    expect(detectContentTags('kids club, then the nightclub')).toEqual(['nightlife']);
    expect(detectContentTags('ginger ale for lily, red stripe for dad')).toEqual(['alcohol']);
  });

  it('T-278: "shots of the" is a photo only for the closed subject list', () => {
    expect(detectContentTags('a couple shots of the good stuff for dad')).toEqual(['alcohol']);
    expect(detectContentTags('shots of the house rum')).toEqual(['alcohol']);
    expect(detectContentTags('shots of the local stuff')).toEqual(['alcohol']);
    expect(detectContentTags('shots of the bar')).toEqual(['bar', 'alcohol']);
    expect(detectContentTags('great shots of the turtles at the reef')).toEqual([]);
    expect(detectContentTags('shots of the kids on the beach')).toEqual([]);
    expect(detectContentTags('shots of the sunsets from the dock')).toEqual([]);
    // a photo subject next to a drink is still the drink
    expect(detectContentTags('shots of the sunset, then shots at the shack')).toEqual(['alcohol']);
  });

  it('T-278: "fruit punch" is safe as a whole, alone, and never spiked', () => {
    expect(detectContentTags('fruit punch at the kids pool')).toEqual([]);
    expect(detectContentTags('Fruit-Punch for everyone')).toEqual([]);
    expect(detectContentTags('fruit punches at lunch')).toEqual([]);
    expect(detectContentTags('punch at the pool')).toEqual(['alcohol']);
    expect(detectContentTags('rum punch at the pool')).toEqual(['alcohol']);
    expect(detectContentTags('fruit punch for lily and rum punch for dad')).toEqual(['alcohol']);
    expect(detectContentTags('boozy fruit punch at the pool')).toEqual(['alcohol']);
    expect(detectContentTags('spiked fruit punch')).toEqual(['alcohol']);
    expect(detectContentTags('grown-up fruit punch for the parents')).toEqual(['alcohol']);
    expect(detectContentTags('adult fruit punch')).toEqual(['alcohol']);
    // r2: the whole-line veto: no "fruit punch" safe phrase in a drink-flavoured line
    expect(detectContentTags("fruit punch (the adults' one)")).toEqual(['alcohol']);
    expect(detectContentTags('fruit punch with a kick for dad')).toEqual(['alcohol']);
    expect(detectContentTags('fruit punch for mom with the good stuff on top')).toEqual([
      'alcohol',
    ]);
    expect(detectContentTags('the special fruit punch at the pool')).toEqual(['alcohol']);
    // r2: the new terms
    expect(detectContentTags('irish coffee tasting')).toEqual(['alcohol']);
    expect(detectContentTags('cheese tasting at the vineyard')).toEqual(['alcohol']);
    expect(detectContentTags('ask the sommelier')).toEqual(['alcohol']);
    expect(detectContentTags('an irish breakfast at the cafe')).toEqual([]);
    expect(detectContentTags('a coffee tasting at the roastery')).toEqual([]);
    // cider stays held in every form
    expect(detectContentTags('warm apple cider at the market')).toEqual(['alcohol']);
    expect(detectContentTags('sparkling cider')).toEqual(['alcohol']);
    expect(detectContentTags('painkillers and water')).toEqual(['alcohol']);
  });

  it('T-240 r2 #2: rosé is read before the accent fold; plain "rose" is not tagged', () => {
    expect(detectContentTags('rosé on the beach')).toEqual(['alcohol']);
    expect(detectContentTags('ROSÉ at midnight')).toEqual(['alcohol']);
    expect(detectContentTags('rose\u0301 on the sand')).toEqual(['alcohol']);
    expect(detectContentTags('rosé by the lounge chairs')).toEqual(['bar', 'alcohol']);
    expect(detectContentTags('the rose garden at 10')).toEqual([]);
    expect(detectContentTags('Rose is in for the snorkel')).toEqual([]);
  });

  it('flaw 10: more phrasings tagged, more benign club phrases ignored', () => {
    expect(detectContentTags('drinks at the pool at 6')).toEqual(['alcohol']);
    expect(detectContentTags('drinks by the marina after')).toEqual(['alcohol']);
    expect(detectContentTags('the dance floor opens at 11')).toEqual(['nightlife']);
    expect(detectContentTags('boat party saturday, $60')).toEqual(['nightlife']);
    expect(detectContentTags('a party boat leaves at 9pm')).toEqual(['nightlife']);
    expect(detectContentTags('the book club meets in the lobby at 5')).toEqual([]);
    expect(detectContentTags('Sporting fan club tour at 2')).toEqual([]);
    expect(detectContentTags('the kids drink lemonade by the pool')).toEqual([]);
  });

  it('allowed outside family mode', () => {
    expect(
      restrictedContentAllowed({ group: group(), members: [dean, dad], now: NOW, tags: ['club'] }),
    ).toBe(true);
  });

  it('blocked for a family group without an explicit adult request', () => {
    expect(
      restrictedContentAllowed({ group: group(), members: family, now: NOW, tags: ['bar'] }),
    ).toBe(false);
    expect(
      restrictedContentAllowed({
        group: group(),
        members: family,
        now: NOW,
        tags: ['bar'],
        audience: ['dad', 'dean'],
      }),
    ).toBe(false);
  });

  it('"Dad and I want a bar" with an adult-only audience is allowed', () => {
    expect(
      restrictedContentAllowed({
        group: group(),
        members: family,
        now: NOW,
        tags: ['bar', 'alcohol'],
        audience: ['dad', 'dean'],
        explicitAdultRequest: true,
      }),
    ).toBe(true);
  });

  it('explicit request still blocked if the audience includes the minor or is the whole group', () => {
    const base = {
      group: group(),
      members: family,
      now: NOW,
      tags: ['bar'] as const,
      explicitAdultRequest: true,
    };
    expect(restrictedContentAllowed({ ...base, audience: ['dad', 'lily'] })).toBe(false);
    expect(restrictedContentAllowed({ ...base })).toBe(false);
    expect(restrictedContentAllowed({ ...base, audience: [] })).toBe(false);
  });

  it('unrestricted tags are always allowed, even with a minor', () => {
    expect(
      restrictedContentAllowed({ group: group(), members: family, now: NOW, tags: ['family'] }),
    ).toBe(true);
  });
});

describe('T-343 mayChangeLedger: who may change or undo an existing ledger entry, by age', () => {
  const adult = member({ memberId: 'a', displayName: 'Ann', birthDate: '1980-01-01' });
  const kid = member({ memberId: 'k', displayName: 'Kit', birthDate: '2012-01-20' });
  const unknown = member({ memberId: 'u', displayName: 'Uma' });
  const attested = {
    ...member({ memberId: 's', displayName: 'Sol', ageBand: 'adult' }),
    ageSelfAttested: true as const,
  };
  const bandOnly = member({ memberId: 'b', displayName: 'Bo', ageBand: 'adult' });
  const typo = member({
    memberId: 't',
    displayName: 'Tam',
    birthDate: '2012-20-01',
    ageBand: 'adult',
  });
  const newcomer = {
    ...member({ memberId: 'n', displayName: 'Nia' }),
    onboarding: 'pending' as const,
  };

  it('not age-restricted (every age known, all adults): everyone, exactly as before', () => {
    const ms = [adult, bandOnly];
    expect(groupAgeUnconfirmed(group(), ms, NOW)).toBe(false);
    for (const m of ms) expect(mayChangeLedger(group(), ms, m, NOW)).toBe(true);
  });

  it('allAdults with unknown ages: not restricted, everyone may', () => {
    const ms = [adult, unknown];
    expect(mayChangeLedger(group({ allAdultsConfirmed: true }), ms, unknown, NOW)).toBe(true);
    expect(mayChangeLedger(group({ allAdultsConfirmed: true }), ms, adult, NOW)).toBe(true);
  });

  it('ages unconfirmed: only a confirmed adult (birth date, provisioned or self-attested band)', () => {
    const ms = [adult, unknown, attested, bandOnly, typo];
    const g = group();
    expect(groupAgeUnconfirmed(g, ms, NOW)).toBe(true);
    expect(isFamilyMode(g, ms, NOW)).toBe(false);
    expect(mayChangeLedger(g, ms, adult, NOW)).toBe(true);
    expect(mayChangeLedger(g, ms, attested, NOW)).toBe(true);
    expect(mayChangeLedger(g, ms, bandOnly, NOW)).toBe(true);
    expect(mayChangeLedger(g, ms, unknown, NOW)).toBe(false);
    // an unreadable birth date is never adult (T-283)
    expect(mayChangeLedger(g, ms, typo, NOW)).toBe(false);
  });

  it('family mode: a known minor never; an unknown age never; allAdults does not cover it there', () => {
    const ms = [adult, kid, unknown];
    expect(isFamilyMode(group(), ms, NOW)).toBe(true);
    expect(mayChangeLedger(group(), ms, kid, NOW)).toBe(false);
    expect(mayChangeLedger(group(), ms, unknown, NOW)).toBe(false);
    expect(mayChangeLedger(group(), ms, adult, NOW)).toBe(true);
    const forced = group({ familyModeForced: true, allAdultsConfirmed: true });
    expect(mayChangeLedger(forced, [adult, unknown], unknown, NOW)).toBe(false);
    expect(mayChangeLedger(forced, [adult, unknown], adult, NOW)).toBe(true);
  });

  it('a newcomer still in setup: allAdults covers the others, never the newcomer', () => {
    const ms = [adult, unknown, newcomer];
    const g = group({ allAdultsConfirmed: true });
    expect(groupAgeUnconfirmed(g, ms, NOW)).toBe(true);
    expect(mayChangeLedger(g, ms, unknown, NOW)).toBe(true);
    expect(mayChangeLedger(g, ms, newcomer, NOW)).toBe(false);
    expect(mayChangeLedger(group(), ms, unknown, NOW)).toBe(false);
    // a newcomer whose provisioned birth date reads 18+ is a confirmed adult
    const dated = { ...newcomer, birthDate: '1990-05-05' };
    expect(mayChangeLedger(g, [adult, dated], dated, NOW)).toBe(true);
  });

  it('a known minor never, even where nothing else is restricted', () => {
    expect(mayChangeLedger(group({ allAdultsConfirmed: true }), [kid], kid, NOW)).toBe(false);
  });
});

describe('T-370 noLedgerAdult / leadCanConfirmAdults (read-only; who may is T-343)', () => {
  const adult = member({ memberId: 'a', displayName: 'Ann', birthDate: '1980-01-01' });
  const kid = member({ memberId: 'k', displayName: 'Kit', birthDate: '2012-01-20' });
  const lead = member({ memberId: 'l', displayName: 'Lee', role: 'lead' });
  const unknown = member({ memberId: 'u', displayName: 'Uma' });
  const guestAdult = member({
    memberId: 'g',
    displayName: 'Gus',
    role: 'guest',
    birthDate: '1980-01-01',
  });
  const goneAdult = member({
    memberId: 'x',
    displayName: 'Xan',
    birthDate: '1980-01-01',
    active: false,
  });
  const newcomer = {
    ...member({ memberId: 'n', displayName: 'Nia' }),
    onboarding: 'pending' as const,
  };

  it('zero confirmed adults: nobody may; one confirmed adult or allAdults: someone may', () => {
    expect(noLedgerAdult(group(), [lead, unknown], NOW)).toBe(true);
    expect(noLedgerAdult(group(), [lead, unknown, adult], NOW)).toBe(false);
    expect(noLedgerAdult(group({ allAdultsConfirmed: true }), [lead, unknown], NOW)).toBe(false);
    // not age-restricted at all
    expect(noLedgerAdult(group(), [adult], NOW)).toBe(false);
  });

  it('a guest or an inactive confirmed adult does not count', () => {
    expect(noLedgerAdult(group(), [lead, unknown, guestAdult], NOW)).toBe(true);
    expect(noLedgerAdult(group(), [lead, unknown, goneAdult], NOW)).toBe(true);
  });

  it('family mode with no confirmed adult: nobody may, and allAdults does not help', () => {
    expect(noLedgerAdult(group(), [lead, kid], NOW)).toBe(true);
    expect(noLedgerAdult(group({ allAdultsConfirmed: true }), [lead, kid], NOW)).toBe(true);
    expect(noLedgerAdult(group(), [adult, kid], NOW)).toBe(false);
  });

  it('a lead\'s "everyone\'s 18+" helps only outside family mode, with no newcomer, with a lead', () => {
    expect(leadCanConfirmAdults(group(), [lead, unknown], NOW, false)).toBe(true);
    // T-370 r1: the T-304 caution flag (someone here may be under 18): never the lead's way
    expect(
      leadCanConfirmAdults(group({ profileAgeCaution: true }), [lead, unknown], NOW, false),
    ).toBe(false);
    expect(leadCanConfirmAdults(group(), [unknown], NOW, false)).toBe(false);
    expect(leadCanConfirmAdults(group(), [lead, kid], NOW, false)).toBe(false);
    expect(
      leadCanConfirmAdults(group({ familyModeForced: true }), [lead, unknown], NOW, false),
    ).toBe(false);
    expect(leadCanConfirmAdults(group(), [lead, unknown, newcomer], NOW, false)).toBe(false);
    const minorLead = member({
      memberId: 'm',
      displayName: 'Max',
      role: 'lead',
      ageBand: 'under18',
    });
    expect(leadCanConfirmAdults(group(), [minorLead, unknown], NOW, false)).toBe(false);
  });

  it("T-421: the profile's own caution flag counts even when the settings mirror is stale", () => {
    // the mirror is gone (a write from an older copy of the group dropped it); the profile says so
    expect(leadCanConfirmAdults(group(), [lead, unknown], NOW, true)).toBe(false);
    // either one alone is enough (fail closed), both together too
    expect(
      leadCanConfirmAdults(group({ profileAgeCaution: true }), [lead, unknown], NOW, false),
    ).toBe(false);
    expect(
      leadCanConfirmAdults(group({ profileAgeCaution: true }), [lead, unknown], NOW, true),
    ).toBe(false);
    // control: neither says caution, the lead's way stands
    expect(leadCanConfirmAdults(group(), [lead, unknown], NOW, false)).toBe(true);
    // never widens: every other no stays a no with the hint off
    expect(leadCanConfirmAdults(group(), [lead, kid], NOW, false)).toBe(false);
    expect(leadCanConfirmAdults(group(), [lead, unknown, newcomer], NOW, false)).toBe(false);
  });

  it('SC-53: a stored attestation counts only outside family mode (adultsAttested, groupAgeUnconfirmed)', () => {
    const on = { allAdultsConfirmed: true };
    // outside family mode: unchanged (D-088)
    expect(adultsAttested(group(on), [lead, unknown], NOW)).toBe(true);
    expect(groupAgeUnconfirmed(group(on), [lead, unknown], NOW)).toBe(false);
    // forced family mode, nobody known under 18: it counts for nothing
    const forced = { ...on, familyModeForced: true };
    expect(adultsAttested(group(forced), [lead, unknown], NOW)).toBe(false);
    expect(groupAgeUnconfirmed(group(forced), [lead, unknown], NOW)).toBe(true);
    // a known minor: the same
    expect(adultsAttested(group(on), [lead, unknown, kid], NOW)).toBe(false);
    expect(groupAgeUnconfirmed(group(on), [lead, unknown, kid], NOW)).toBe(true);
    // never stored: never counts
    expect(adultsAttested(group(), [lead, unknown], NOW)).toBe(false);
    // everyone's age known: not unconfirmed in any mode
    expect(groupAgeUnconfirmed(group(forced), [adult], NOW)).toBe(false);
  });

  it('the predicates never change mayChangeLedger', () => {
    const ms = [lead, unknown];
    expect(mayChangeLedger(group(), ms, lead, NOW)).toBe(false);
    expect(mayChangeLedger(group({ allAdultsConfirmed: true }), ms, lead, NOW)).toBe(true);
  });
});
