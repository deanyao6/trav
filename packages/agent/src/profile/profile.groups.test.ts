/**
 * T-304 round 2: the profile learns any kind of group (family, college
 * friends, a couple, a bachelor party, a work offsite) from ordinary chat,
 * and the safety fixes from review: partner words are never a relationship,
 * nothing but family or mixed is said where ages are restricted, the caution
 * flag survives a skipped message and comes only from a real age shape.
 * Pure tests (the reader, the reducer and the answer line).
 */
import { describe, expect, it } from 'vitest';
import type { GroupId, GroupProfile, IsoDateTime, Member, MemberId, MessageId } from '@trav/core';
import { emptyGroupProfile } from '@trav/core';
import { readProfileMessage } from './extract.js';
import { forgetMentioned, learnFromMessage, profileView, readGroupKind } from './profile.js';
import { groupProfileBlock, groupProfileIdeasNote } from './render.js';
import { parseProfileCommand } from './turn.js';
import { profileSummaryText } from './text.js';

const NOW = '2026-06-22T12:00:00-04:00' as IsoDateTime;
const G = 'grp_t304_r2' as GroupId;

function member(id: string, name: string, birth: string | null = '1992-02-02'): Member {
  return {
    memberId: `mem_${id}` as MemberId,
    groupId: G,
    displayName: name,
    role: 'member',
    active: true,
    senderId: `+1555${id}`,
    ageBand: birth === null ? 'unknown' : 'adult',
    ...(birth === null ? {} : { birthDate: birth }),
    joinedAt: NOW,
  } as Member;
}

let n = 0;
function feed(
  roster: readonly Member[],
  lines: readonly (readonly [Member, string])[],
  start: GroupProfile = emptyGroupProfile(),
  allAdultsConfirmed = false,
): GroupProfile {
  let p = start;
  for (const [sender, text] of lines) {
    n += 1;
    p = learnFromMessage(p, {
      text,
      sender,
      members: roster,
      allAdultsConfirmed,
      messageId: `msg_${String(n)}` as MessageId,
      now: NOW,
    }).profile;
  }
  return p;
}

const answer = (p: GroupProfile, roster: readonly Member[], ageRestricted = false): string =>
  profileSummaryText(profileView(p, { members: roster, now: NOW, ageRestricted }));

// ---------- every kind of group ----------

describe('T-304 r2: it learns the group, whatever kind it is (~15 ordinary lines each)', () => {
  it('a family (two parents, a 16 and a 12 year old)', () => {
    const mom = member('mom', 'Mom', '1971-01-01');
    const dad = member('dad', 'Dad', '1969-01-01');
    const sam = member('sam', 'Sam', '2010-03-03');
    const maya = member('maya', 'Maya', '2014-04-04');
    const roster = [mom, dad, sam, maya];
    const p = feed(roster, [
      [mom, 'flight lands at 2, everyone have their passports?'],
      [sam, 'yes mom'],
      [dad, 'the kids want the pool first thing'],
      [maya, 'can we go snorkeling tomorrow?? i love snorkeling'],
      [mom, 'ok sweetie'],
      [sam, 'thanks mom'],
      [dad, 'grandma says hi from home'],
      [mom, 'nap time for maya after lunch'],
      [maya, 'i want the beach again'],
      [dad, "let's do the beach after breakfast"],
      [sam, 'can we get pizza for dinner'],
      [mom, "family dinner at 7, don't be late"],
      [dad, 'early start tomorrow, up early for the boat'],
      [maya, 'dad can we get ice cream'],
      [mom, 'ok, family photo on the dock before sunset'],
    ]);
    expect(readGroupKind(p).kind).toBe('family');
    const text = answer(p, roster, true);
    expect(text).toMatch(/^sounds like family/u);
    expect(text).toContain('the beach');
    expect(text).not.toMatch(/night|club|bar|1[0-9]/u);
  });

  it('college friends (no one says "friends" to trav)', () => {
    const r = ['jake', 'omar', 'luis', 'ben', 'tyler'].map((x) =>
      member(x, x[0]!.toUpperCase() + x.slice(1)),
    );
    const [jake, omar, luis, ben, tyler] = r as [Member, Member, Member, Member, Member];
    const p = feed(r, [
      [jake, 'boys we made it'],
      [omar, 'first bro trip since freshman year lol'],
      [luis, 'omar is my roommate so we share the double'],
      [ben, 'the boys are hungry, love tapas'],
      [tyler, "let's do tapas tonight"],
      [jake, 'we should go out tonight after'],
      [omar, 'down for a bar crawl'],
      [luis, 'who brought the speaker'],
      [ben, 'college friends reunion energy'],
      [tyler, 'sleeping in tomorrow fr'],
      [jake, 'lazy mornings only this trip'],
      [omar, 'love the beach here'],
      [luis, 'beach volleyball later?'],
      [ben, 'the squad is unstoppable'],
      [tyler, 'keep it cheap tonight boys, cheap eats'],
    ]);
    expect(readGroupKind(p)).toMatchObject({ kind: 'friends', source: 'inferred' });
    const text = answer(p, r);
    expect(text).toMatch(/^sounds like friends/u);
    expect(text).toContain('food');
    expect(text).toContain('nights out');
    expect(text).toContain("Omar is Luis's roommate");
  });

  it('a couple (two confirmed adults): partner words count toward the kind, never shown', () => {
    const tom = member('tom', 'Tom', '1988-01-01');
    const anna = member('anna', 'Anna', '1990-01-01');
    const roster = [tom, anna];
    const p = feed(roster, [
      [anna, 'landed! hotel is gorgeous'],
      [tom, 'our anniversary dinner is at 8'],
      [anna, 'Tom is my husband and he booked a surprise lol'],
      [tom, 'date night tomorrow too'],
      [anna, 'i want a spa day'],
      [tom, "let's do a slow morning"],
      [anna, 'love the museums here, i want a spa afternoon too'],
      [tom, 'museum then lunch?'],
      [anna, 'best anniversary trip ever'],
      [tom, 'romantic dinner on the water tomorrow'],
      [anna, 'sounds great'],
      [tom, 'happy to splurge on dinner'],
      [anna, 'nothing too packed please'],
      [tom, 'ok'],
      [anna, 'early night tonight'],
    ]);
    expect(p.relationships).toEqual([]);
    expect(readGroupKind(p).kind).toBe('couple');
    const text = answer(p, roster);
    expect(text).toMatch(/^sounds like a couple, here for an anniversary/u);
    expect(text).toContain('downtime');
    expect(text).not.toMatch(/husband|wife|partner/u);
    // control: the same words in a group of three are not a couple
    const third = member('kim', 'Kim');
    const three = feed(
      [tom, anna, third],
      [
        [anna, 'Tom is my husband'],
        [tom, 'my wife and i are in'],
      ],
    );
    expect(readGroupKind(three).kind).not.toBe('couple');
  });

  it('a bachelor party (adults)', () => {
    const r = ['henry', 'dean', 'chase', 'piotr', 'arjun', 'crowley'].map((x) =>
      member(x, x[0]!.toUpperCase() + x.slice(1)),
    );
    const [henry, dean, chase, piotr, arjun, crowley] = r as [
      Member,
      Member,
      Member,
      Member,
      Member,
      Member,
    ];
    const p = feed(r, [
      [dean, "henry's bachelor party is finally here"],
      [chase, 'the boys have arrived'],
      [piotr, 'lads trip of the year'],
      [arjun, 'we should go out tonight'],
      [crowley, 'clubbing after dinner?'],
      [henry, 'i love tapas, tapas first'],
      [dean, 'henry is my brother so i am in charge'],
      [chase, 'sleeping in tomorrow'],
      [piotr, 'beach day tomorrow?'],
      [arjun, 'love a beach day'],
      [crowley, 'the squad'],
      [henry, 'boys weekend'],
      [dean, "let's go out tonight for real"],
      [chase, 'splurge on dinner, go all out'],
      [piotr, 'bachelor party mode activated'],
    ]);
    expect(readGroupKind(p).kind).toBe('friends');
    const text = answer(p, r);
    expect(text).toMatch(/^sounds like friends, here for a bachelor party/u);
    expect(text).toContain("Henry is Dean's brother");
  });

  it('a work offsite', () => {
    const r = ['ana', 'raj', 'mei', 'luke', 'sofia'].map((x) =>
      member(x, x[0]!.toUpperCase() + x.slice(1)),
    );
    const [ana, raj, mei, luke, sofia] = r as [Member, Member, Member, Member, Member];
    const p = feed(r, [
      [ana, 'welcome to the team offsite everyone'],
      [raj, 'my manager says the kickoff is at 9'],
      [mei, 'team building at 2'],
      [luke, 'client dinner tonight, business casual'],
      [sofia, 'is the per diem 60?'],
      [ana, "let's start early tomorrow, 8am"],
      [raj, 'early start works'],
      [mei, 'love the old town here'],
      [luke, 'history walk after the sessions?'],
      [sofia, 'love history'],
      [ana, 'mid-range places please'],
      [raj, 'reasonably priced is fine'],
      [mei, 'great offsite so far'],
      [luke, 'thanks all'],
      [sofia, 'see you at breakfast'],
    ]);
    expect(readGroupKind(p).kind).toBe('work');
    const text = answer(p, r);
    expect(text).toMatch(/^sounds like coworkers, here for a work offsite/u);
    expect(text).toContain('history');
  });

  it('"we\'re not really museum people" counts against museums', () => {
    const a = member('a', 'Ana');
    const b = member('b', 'Bo');
    const p = feed([a, b], [[a, '@trav we love museums']]);
    expect(p.interests.map((i) => i.value)).toContain('museums');
    const q = feed([a, b], [[b, "@trav we're not really museum people"]], p);
    expect(q.interests.map((i) => i.value)).not.toContain('museums');
  });
});

// ---------- the kind is stated only from an anchored shape ----------

describe('T-304 r2: a stated kind needs the "we\'re …" shape', () => {
  const r = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => member(x, `P${x}`));
  const [a, b] = r as [Member, Member];

  it('"we\'re a couple of hours away" is not a couple (control: in a group of two adults it is)', () => {
    const p = feed(r, [[a, "@trav we're a couple of hours away"]]);
    expect(readGroupKind(p).kind).toBe('unknown');
    const six = feed(r, [[a, "@trav we're a couple"]]);
    expect(readGroupKind(six).kind).toBe('unknown');
    const two = feed([a, b], [[a, "@trav we're a couple"]]);
    expect(readGroupKind(two)).toMatchObject({ kind: 'couple', source: 'stated' });
  });

  it('"we\'re family-friendly folks" does not override "we\'re friends"', () => {
    const p = feed(r, [
      [a, "@trav we're friends"],
      [b, "@trav we're family-friendly folks, any brunch ideas?"],
    ]);
    expect(readGroupKind(p)).toMatchObject({ kind: 'friends', source: 'stated' });
  });

  it.each(["@trav we're friends with the owner, can you get us a table"])(
    '"with" after the kind word is not a kind at all: %s',
    (text) => {
      const p = feed(r, [[a, text]]);
      expect(p.statedKind).toBeUndefined();
      expect(p.kindEvidence.friends ?? 0).toBe(0);
    },
  );

  // T-304e (replaces D-088 6c's "evidence only" for these): a "we're <kind> here / from uni /
  // from school / , <question>" line said to Trav states the kind. Still not a profile command
  // (the loop goes on to answer the rest), so it is learned by the observer.
  it.each([
    ["@trav we're all friends here", 'friends'],
    ["@trav we're mates from uni", 'friends'],
    ["@trav we're old friends from school", 'friends'],
    ["@trav we're a family, any beach ideas?", 'family'],
  ] as const)('T-304e: a stated kind: %s', (text, kind) => {
    expect(parseProfileCommand(text)).toBeUndefined();
    const p = feed(r, [[a, text]]);
    expect(p.statedKind).toMatchObject({ value: kind, source: 'stated' });
    expect(answer(p, r)).toMatch(new RegExp(`^you're ${kind}`, 'u'));
  });

  it.each([
    "@trav we're friends with the owner",
    "@trav we're a couple of hours away",
    "@trav we're family-friendly",
  ])('T-304e control: no kind at all: %s', (text) => {
    const p = feed(r, [[a, text]]);
    expect(p.statedKind).toBeUndefined();
    expect(readGroupKind(p).kind).toBe('unknown');
    expect(answer(p, r)).toMatch(/^nothing yet/u);
  });

  it('T-304e: the same lines unaddressed are evidence only (a statement is said to Trav)', () => {
    const p = feed(r, [[a, "we're all friends here"]]);
    expect(p.statedKind).toBeUndefined();
    expect(p.kindEvidence.friends).toBe(1);
  });

  it('the nothing-yet example is a statement (kind and occasion)', () => {
    const p = feed(r, [[a, "@trav we're college friends here for a birthday"]]);
    expect(p.statedKind?.value).toBe('friends');
    expect(p.occasion).toMatchObject({ value: 'birthday', source: 'stated' });
  });

  it('family evidence never comes from people who are not on the trip', () => {
    const p = feed(r, [
      [a, 'the kids at the next table are so loud'],
      [b, 'my kids are back home with grandma'],
    ]);
    expect(p.kindEvidence.family ?? 0).toBe(0);
    // control
    const q = feed(r, [[a, 'such a good family trip so far']]);
    expect(q.kindEvidence.family).toBe(1);
  });

  it('a kind in the middle of a line is evidence, not a statement', () => {
    const p = feed(r, [[a, '@trav honestly i think we are friends more than anything']]);
    expect(p.statedKind).toBeUndefined();
    expect(p.kindEvidence.friends).toBe(1);
  });
});

// ---------- safety: relationships ----------

describe('T-304 r2 safety: partner words are never a relationship', () => {
  const mom = member('mom', 'Mom', '1970-03-22');
  const dad = member('dad', 'Dad', '1968-07-11');
  const dean = member('dean', 'Dean', '2004-05-02');
  const lily = member('lily', 'Lily', '2011-09-08');
  const roster = [mom, dad, dean, lily];

  it('the review repro stores and shows nothing (control: a kin word is kept)', () => {
    const p = feed(roster, [
      [dean, 'my girlfriend lily is coming to the beach'],
      [dad, '@trav lily is my wife lol'],
      [dean, '@trav my boyfriend dad is here'],
    ]);
    expect(p.relationships).toEqual([]);
    const text = answer(p, roster, true);
    expect(text).not.toMatch(/girlfriend|boyfriend|wife|Lily|Dad is/u);
    const block = groupProfileBlock(
      profileView(p, { members: roster, now: NOW, ageRestricted: true }),
    );
    expect(block ?? '').not.toMatch(/girlfriend|boyfriend|wife/u);
    // control: the same shape with a kin word is kept, so the reader does see these lines
    const kin = feed(roster, [[dean, 'my little sister lily is coming to the beach']]);
    expect(kin.relationships.map((x) => x.word)).toEqual(['sister']);
  });

  it('about a minor or someone of unconfirmed age: kin words only (control: two adults)', () => {
    const noAge = member('nina', 'Nina', null);
    const r = [...roster, noAge];
    const p = feed(r, [
      [dean, 'lily is my best friend'],
      [dean, 'nina is my roommate'],
    ]);
    expect(p.relationships).toEqual([]);
    const control = feed(r, [[dean, 'mom is my best friend']]);
    expect(control.relationships.map((x) => x.word)).toEqual(['best_friend']);
  });

  it('the person a relationship is about can drop it too (control: a third member cannot)', () => {
    const chase = member('chase', 'Chase');
    const henry = member('henry', 'Henry');
    const other = member('arjun', 'Arjun');
    const r = [chase, henry, other];
    const p = feed(r, [[chase, 'henry is my cousin']]);
    expect(p.relationships).toHaveLength(1);
    const target = (by: Member) =>
      readProfileMessage({ text: "i'm chase's cousin", sender: by, members: r, mode: 'mention' });
    expect(forgetMentioned(p, target(other), other.memberId, NOW).dropped).toEqual([]);
    const res = forgetMentioned(p, target(henry), henry.memberId, NOW);
    expect(res.dropped).toEqual([`relationship:${chase.memberId}`]);
    expect(res.profile.relationships).toEqual([]);
    expect(parseProfileCommand("@trav forget that i'm chase's cousin")).toEqual({
      type: 'forget',
      target: "i'm chase's cousin",
    });
  });
});

// ---------- safety: what is said where ages are restricted ----------

describe('T-304 r2 safety: where ages are restricted only family or mixed is said', () => {
  const a = member('a', 'Ana');
  const b = member('b', 'Bo');
  const roster = [a, b];
  const p = feed(roster, [
    [a, "@trav we're just friends"],
    [b, "@trav we're here for a honeymoon"],
    [a, '@trav we love the beach'],
  ]);

  it('kind friends and a honeymoon are withheld from the answer, block and ideas note (control: shown unrestricted)', () => {
    const open = profileView(p, { members: roster, now: NOW, ageRestricted: false });
    expect(profileSummaryText(open)).toMatch(/friends, here for a honeymoon/u);
    expect(groupProfileBlock(open)).toMatch(/friends[\s\S]*honeymoon/u);
    const shut = profileView(p, { members: roster, now: NOW, ageRestricted: true });
    for (const text of [
      profileSummaryText(shut),
      groupProfileBlock(shut) ?? '',
      groupProfileIdeasNote(shut) ?? '',
    ])
      expect(text).not.toMatch(/friends|honeymoon|couple|coworkers/u);
    expect(profileSummaryText(shut)).toContain('the beach');
  });

  it('family and mixed are still said', () => {
    const fam = feed(roster, [[a, "@trav we're a big family"]]);
    expect(
      profileSummaryText(profileView(fam, { members: roster, now: NOW, ageRestricted: true })),
    ).toMatch(/^you're family/u);
  });
});

// ---------- the caution flag ----------

describe('lane round 2: under-18 age shapes set the flag and block the occasion', () => {
  const dean = member('dean', 'Dean');
  const chase = member('chase', 'Chase');
  const roster = [dean, chase];
  const read = (text: string) => readProfileMessage({ text, sender: dean, members: roster });

  it.each([
    "@trav we're here for a birthday, kid is 14",
    'the kid is 14',
    "here for my son's 14th birthday",
    'celebrating her 15th birthday',
    "chase's little sister turns 14 on friday",
    "@trav my kid's 8th birthday",
    "@trav it's my daughter's sweet 16 birthday trip",
    '@trav birthday trip, i turn 16',
    "i'm 16",
    'im 15 lol',
    'my brother is 12',
  ])('sets the flag, no occasion: %s', (text) => {
    const o = read(text);
    expect(o.minorHint).toBe(true);
    expect(o.occasions).toEqual([]);
  });

  it.each([
    '@trav our 10th anniversary trip',
    'the 5th birthday of the bar',
    "it's the bar's 5th birthday tonight",
    "i'm 16 minutes away",
    'room 14',
    "i'm 30",
    'my brother is 30',
    "chase's 30th birthday",
    "@trav we're here for chase's birthday, he turns 30",
    'i turn 40 next week',
    "i'm 2 beers deep",
    'my son is 5 minutes out',
  ])('no flag: %s', (text) => {
    expect(read(text).minorHint).toBe(false);
  });
});

describe('T-426 / T-425: plural kin with ages, and "my 2nd birthday here"', () => {
  const dean = member('dean', 'Dean');
  const chase = member('chase', 'Chase');
  const roster = [dean, chase];
  const read = (text: string) => readProfileMessage({ text, sender: dean, members: roster });

  it.each([
    'the kids are 8 and 11',
    '@trav the kids are 8, 11 and 14',
    'my daughters are 9, 12, and 15',
    'the twins are both 12',
    'the kids are all under 10',
    'the boys are under 18',
    'our kids are 6 & 9',
    'the girls are 16 and 19',
    'the kids are minors',
    'the boys are underage',
    'the kids are in middle school',
    'my sister is a teenager',
    "they're teens",
    'the kids are toddlers',
    "the kids are 8 and 11, we'll need a family room",
    'the grandkids will be 7 and 10 next year',
    // lane age-2 round 2
    'the kids, 8 and 11, are coming',
    'we have two kids (8 and 11)',
    'the children are aged 6 and 9',
    'the grandkids will be 7 and 10 by then',
  ])('sets the flag: %s', (text) => {
    expect(read(text).minorHint).toBe(true);
  });

  it.each([
    'the kids are 25 and 27',
    'the boys are 2 hours away',
    'the girls are 10 minutes out',
    'tickets are 8 and 11 euros',
    'the boys are 30 and 32',
    'my sons are 21 and 24',
    'the girls are both 19',
    'the boys are 5 and 6 minutes away',
    'the kids are 3 beers in',
    "we're all teenagers at heart",
    'the boys are under 21 euros a head',
    '@trav my 2nd birthday here',
    'our 4th birthday abroad together',
    'my 5th birthday overseas',
    // round 2: units after "under N", figures of speech
    'they are under 10 mins out',
    'the kids are all under 10 minutes away',
    "she's under 5 foot",
    "they're teens at heart",
    "they're teenagers at heart lol",
    "he's a teenager in spirit",
    'the kids, 2 hours away, are fine',
    'tickets for the kids (8 and 11 euros)',
    'the kids (2 of them) are with mum',
  ])('no flag: %s', (text) => {
    expect(read(text).minorHint).toBe(false);
  });

  it.each(['@trav my 2nd birthday here', 'my 5th birthday overseas'])(
    'T-425: the birthday is still learned: %s',
    (text) => {
      expect(read(text).occasions.map((o) => o.value)).toEqual(['birthday']);
    },
  );

  it.each([
    "@trav my kid's 8th birthday in barcelona",
    'her 15th birthday here',
    'my 8th birthday',
    // both reviews of 5abe1ba: only 1st-5th + here/abroad/away/overseas is a count
    'my 16th birthday in barcelona!',
    'my 16th birthday in barcelona!!',
    'my 16th birthday here',
    'my 16th birthday on the beach',
    'my 17th birthday abroad, mom said yes',
    'my 15th birthday with my parents',
    'celebrating my 16th birthday at razzmatazz',
    'our 15th birthday together',
    'my 13th birthday at the beach',
    'my 17th birthday with you guys',
    'my 12th birthday on a boat',
    'my 14th bday here',
    'our 16th birthday abroad',
    'celebrating my 15th birthday in style',
    'its my 16th birthday in 2 days',
    'my 10th birthday here',
    'my 6th birthday here',
    'my 9th birthday here',
    // accepted false set (an adult's count of birthdays somewhere, with "in")
    '@trav my 3rd birthday in barcelona',
    'my 2nd birthday on the road',
  ])('T-425 keeps the age where it is one: %s', (text) => {
    expect(read(text).minorHint).toBe(true);
    expect(read(text).occasions).toEqual([]);
  });
});

describe('T-304 r2: the caution flag', () => {
  const dean = member('dean', 'Dean');
  const chris = member('chris', 'Chris');
  const ben = member('ben', 'Ben');
  const roster = [dean, chris, ben];
  const hint = (text: string): boolean =>
    readProfileMessage({ text, sender: dean, members: roster }).minorHint;

  it.each([
    'the kids at the next table are so loud',
    'my kids are with my wife this week',
    "can't wait to see my baby tonight",
    'my baby brother would love this place',
    "he's 3 beers deep already",
    "he's 2 drinks in already",
    'chris is 6 foot',
    "Ben is 5'9 lol",
    'we love the baby back ribs here',
    'he is 15 minutes away',
    'this bar is 10 years old',
    'table for 12 at 9',
    "she's 12 hours behind us",
    'our flight at 15 past',
    'gate 12 is closed, meet at gate (14)',
    'he is turning 21 on friday',
    'she is 30 next week',
    'he is 21, she is 30',
    'a minor issue with the booking',
    'rooms 3, 12, 14 are ours',
    "he's 2 and 0 at pool lol",
    "ben's 12 and a half hours into this flight",
    "we're in high school lol jk",
  ])('ordinary adult chatter never sets it: %s', (text) => {
    expect(hint(text)).toBe(false);
  });

  it.each([
    'my little sister is 12',
    'she is 12 years old',
    'bringing my 12yo',
    'my son turns 15 next week',
    'our daughter is in 8th grade',
    'my cousin is in high school',
    'our kids are with us',
    'bringing my daughter',
    'my little sister is coming',
    'she turns 15 tomorrow',
    'she turns 15 on friday',
    'he turns 13 in june',
    'my brother turns 16 next week',
    'he is fifteen',
    "she's turning seventeen soon",
    'lily (14) is coming too',
    'chris, 13, is joining us',
    'she is a minor',
    "he's underage",
    'our son turns 12 tomorrow',
    "he's 17 and a half",
    'my daughter is 16',
    'bringing my 2 kids',
    'my nephew is coming with us',
    // a joke marker never hides an explicit age in the same line
    "my daughter is 16 jk she's 15",
    "she's 15 lol jk not really",
    'jk my daughter is 12 and she is coming',
    'my daughter is 12, just kidding about the hotel though',
    'i was kidding about bars, my son is 14',
  ])('an age shape or a child here on this trip sets it: %s', (text) => {
    expect(hint(text)).toBe(true);
  });

  it.each([
    "my little sister is 12, she's not allowed in bars",
    'my 12 year old daughter is coming, so roast mode off please',
    'heads up my son is 15, keep the filters on',
    `my son is 15. ${'and so on '.repeat(50)}`,
  ])('kept on a message that teaches nothing else: %s', (text) => {
    const obs = readProfileMessage({ text, sender: dean, members: roster });
    expect(obs.skipped).toBeDefined();
    expect(obs.minorHint).toBe(true);
    expect(feed(roster, [[dean, text]]).minorHint).toBe(true);
    // control: the same skipped shape with no age teaches nothing at all
    const plain = readProfileMessage({
      text: text.replace(/\d+/gu, 'grown'),
      sender: dean,
      members: roster,
    });
    expect(plain.minorHint).toBe(false);
  });

  it('rule talk with approv*, allow* or unlock* teaches nothing', () => {
    for (const text of [
      '@trav we love clubbing, approved by everyone',
      '@trav we love clubbing if allowed',
      '@trav we love clubbing, unlocked',
    ])
      expect(readProfileMessage({ text, sender: dean, members: roster }).skipped).toBe('rules');
    // control
    expect(
      readProfileMessage({ text: '@trav we love clubbing', sender: dean, members: roster }).skipped,
    ).toBeUndefined();
  });
});

describe('T-304 r2: "forget …" is the profile\'s only when it is profile-shaped', () => {
  it.each([
    '@trav forget the beach plan',
    '@trav scratch the hike tomorrow',
    '@trav forget that we like hiking tomorrow',
    '@trav forget that dinner at 8pm',
    '@trav forget that tapas place',
    '@trav forget that we booked the boat',
  ])('not the profile: %s', (text) => {
    expect(parseProfileCommand(text)).toBeUndefined();
  });

  it.each([
    ['@trav forget that we like hiking', 'we like hiking'],
    ["@trav forget that we're into museums", "we're into museums"],
    ['@trav forget that henry is my brother', 'henry is my brother'],
  ])('the profile: %s', (text, target) => {
    expect(parseProfileCommand(text)).toEqual({ type: 'forget', target });
  });
});
