/**
 * Lane age-profile, through the real agent loop (offline, strict voice):
 *
 * - T-420: a forwarded or merged "@trav everyone's 18+" while the chat's
 *   under-18 caution flag is set never shows the command;
 * - T-421: the profile's own flag counts when its settings mirror went stale
 *   (the loop puts the mirror back; the budget and tab lines never offer the
 *   lead's way);
 * - T-338: a line about a birth date or an age is never a trip purpose;
 * - T-337: "what do you know about us?" uses what the setup says (family of
 *   four), learns "father and son trip" and "nothing too pricey", the group's
 *   own "we love …", has a family example, and never shows an age, a birth
 *   date or anything from a member's DM;
 * - T-304e: "we're all friends here" and the like are a stated kind, and a
 *   stated "friends" never clears or weakens the caution flag or family mode;
 * - T-097: family-mode roast asks get the family-mode reason.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { InboundMessage } from '@trav/adapters';
import type { Activity, Group, IsoDateTime, Member, OutboundMessage, Trip } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  safety,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { BARCELONA, BARCELONA_NOW, createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, offlineModel, tempStateDir } from '../runtime.testkit.js';
import * as S from '../settings/text.js';
import { loadGroupProfile } from './store.js';
import {
  PROFILE_FIX_HINT_TEXT,
  PROFILE_NOTHING_YET_FAMILY_TEXT,
  PROFILE_NOTHING_YET_TEXT,
} from './text.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const fx = (name: string): GroupFixture =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', 'fixtures', 'groups', `${name}.json`),
      'utf8',
    ),
  ) as GroupFixture;
const TCI = fx('turks-and-caicos');
const LISBON = fx('lisbon');
const TCI_NOW: IsoDateTime = '2026-06-22T15:00:00-04:00';
const LISBON_NOW: IsoDateTime = '2026-04-16T09:00:00+01:00';

interface World {
  readonly groupId: Group['groupId'];
  readonly stores: ReturnType<typeof createMemoryStores>;
  say(from: string, text: string, how?: 'forwarded' | 'merged'): Promise<TurnResult>;
  dm(from: string, text: string): Promise<TurnResult>;
  group(): Group;
}

function fixtureWorld(
  f: GroupFixture,
  now: IsoDateTime,
  tickets: string,
  edit: (m: Member) => Member = (m) => m,
  settings: Partial<Group['settings']> = {},
): World {
  const clock = createSimulatedClock(now);
  const ids = createDeterministicIdGenerator('agep');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create({ ...f.group, settings: { ...f.group.settings, ...settings } });
  for (const m of f.members) stores.group.members.upsert(edit(m));
  stores.group.trips.create(f.trip);
  for (const a of f.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: f.group.conversationId,
        participants: f.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: offlineModel(clock),
    bookings: 'off',
    providers: {
      tickets: createMockTickets({ clock, ids, inventory: loadTicketInventory(tickets) }),
    },
    familyCheckTimeoutMs: 50,
  });
  const send = async (
    from: string,
    text: string,
    how?: 'forwarded' | 'merged',
    lane?: 'dm',
  ): Promise<TurnResult> => {
    const event = await channel.injectMessage({ from, text, ...(lane ? { lane } : {}) });
    const e: InboundMessage =
      how === 'forwarded'
        ? { ...event, forwarded: true }
        : how === 'merged'
          ? { ...event, mergedMessageIds: [`${event.messageId}_0`, `${event.messageId}_1`] }
          : event;
    return runtime.agent.handleInbound(e);
  };
  return {
    groupId: f.group.groupId,
    stores,
    say: (from, text, how) => send(from, text, how),
    dm: (from, text) => send(from, text, undefined, 'dm'),
    group: () => stores.group.groups.get(f.group.groupId)!,
  };
}

const tci = (edit?: (m: Member) => Member, settings?: Partial<Group['settings']>): World =>
  fixtureWorld(TCI, TCI_NOW, 'turks-and-caicos', edit, settings);

function barcelona(opts: { unconfirmed?: boolean } = {}): World {
  const h = harness();
  const stores = h.runtime.stores as unknown as ReturnType<typeof createMemoryStores>;
  const g = h.runtime.stores.group.groups.get(BARCELONA.groupId)!;
  if (opts.unconfirmed === true) {
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, allAdultsConfirmed: false },
    });
    for (const m of h.runtime.stores.group.members.listByGroup(BARCELONA.groupId)) {
      const { birthDate: _b, ...rest } = m;
      h.runtime.stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as Member);
    }
  }
  const send = async (from: string, text: string, how?: 'forwarded' | 'merged') => {
    const event = await h.channel.injectMessage({ from, text });
    return h.runtime.agent.handleInbound(
      how === 'forwarded'
        ? { ...event, forwarded: true }
        : how === 'merged'
          ? { ...event, mergedMessageIds: [`${event.messageId}_0`, `${event.messageId}_1`] }
          : event,
    );
  };
  return {
    groupId: BARCELONA.groupId,
    stores,
    say: send,
    dm: (from, text) => h.dm(from, text),
    group: () => h.runtime.stores.group.groups.get(BARCELONA.groupId)!,
  };
}

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
const hint = (w: World): boolean => loadGroupProfile(w.stores.group, w.groupId).minorHint;
const mirror = (w: World): boolean => w.group().settings.profileAgeCaution === true;
const ATTEST = "@trav everyone's 18+";
/** The command, in any quoting. */
const COMMAND = /everyone'?s 18\+/u;

function dropMirror(w: World): void {
  const g = w.group();
  const { profileAgeCaution: _p, ...settings } = g.settings;
  w.stores.group.groups.update({ ...g, settings });
  expect(mirror(w)).toBe(false);
}

function setMirrorOnly(w: World): void {
  const g = w.group();
  w.stores.group.groups.update({ ...g, settings: { ...g.settings, profileAgeCaution: true } });
}

// ---------- T-420 ----------

describe('T-420: the not-typed refusal never shows the command while the caution flag is set', () => {
  for (const how of ['forwarded', 'merged'] as const) {
    it(`${how}, flag set by chat: nothing changes, no command, no "18+"`, async () => {
      const w = barcelona({ unconfirmed: true });
      await w.say('h_chase', 'my little sister is coming with us btw');
      expect(hint(w)).toBe(true);
      const r = await w.say('h_dean', ATTEST, how);
      expect(r.note).toBe('settings:adults:not_typed');
      expect(texts(r)).toEqual([S.ADULTS_NOT_TYPED_CAUTION_TEXT]);
      expect(texts(r).join(' ')).not.toMatch(COMMAND);
      expect(texts(r).join(' ')).not.toMatch(/18|under|minor|age/u);
      expect(w.group().settings.allAdultsConfirmed).toBe(false);
      expect(hint(w)).toBe(true);
      expect(mirror(w)).toBe(true);
    });

    it(`${how}, only the settings mirror says so: the same line (fail closed)`, async () => {
      const w = barcelona({ unconfirmed: true });
      setMirrorOnly(w);
      expect(hint(w)).toBe(false);
      const r = await w.say('h_dean', ATTEST, how);
      expect(texts(r)).toEqual([S.ADULTS_NOT_TYPED_CAUTION_TEXT]);
    });

    it(`${how}, no flag (control): the type-it-yourself line (T-386)`, async () => {
      const w = barcelona({ unconfirmed: true });
      const r = await w.say('h_dean', ATTEST, how);
      expect(texts(r)).toEqual([S.ADULTS_NOT_TYPED_TEXT]);
    });
  }

  it("unchanged (D-088, open with Dean): the lead's own typed line still clears the flag", async () => {
    const w = barcelona({ unconfirmed: true });
    await w.say('h_chase', 'my little sister is coming with us btw');
    const r = await w.say('h_dean', ATTEST);
    expect(r.note).toBe('settings:adults');
    expect(hint(w)).toBe(false);
    expect(mirror(w)).toBe(false);
  });
});

// ---------- T-421 ----------

describe("T-421: the profile's own flag counts when its settings mirror is stale", () => {
  it('any turn puts a dropped mirror back (a forwarded line, which teaches the profile nothing)', async () => {
    const w = barcelona();
    await w.say('h_chase', 'my little sister is coming with us btw');
    expect(mirror(w)).toBe(true);
    dropMirror(w);
    await w.say('h_piotr', 'lol', 'forwarded');
    expect(mirror(w)).toBe(true);
    // the roast gate reads it again
    const g = w.group();
    const members = w.stores.group.members.listByGroup(w.groupId);
    const trip = w.stores.group.trips.current(w.groupId, BARCELONA_NOW) ?? null;
    expect(
      safety.groupRoastBlock(
        { ...g, settings: { ...g.settings, roastMode: true } },
        members,
        trip,
        BARCELONA_NOW,
      ),
    ).toBe('age_hint');
  });

  it('a DM turn puts it back too', async () => {
    const w = barcelona();
    await w.say('h_chase', 'my little sister is coming with us btw');
    dropMirror(w);
    await w.dm('h_piotr', 'hey');
    expect(mirror(w)).toBe(true);
  });

  it('never the other way: no profile flag, no mirror is added', async () => {
    const w = barcelona();
    await w.say('h_piotr', 'lol', 'forwarded');
    expect(mirror(w)).toBe(false);
  });

  it("budget, nobody confirmed, flag only in the mirror: the setup line, never the lead's way", async () => {
    const w = barcelona({ unconfirmed: true });
    setMirrorOnly(w);
    const r = await w.say('h_dean', '@trav budget 2000');
    expect(r.note).toBe('settings:budget:age_unconfirmed');
    expect(texts(r)).toEqual([S.NO_ADULT_BUDGET_SETUP_TEXT]);
    expect(texts(r).join(' ')).not.toMatch(COMMAND);
  });

  it('budget, nobody confirmed, flag only in the profile (mirror dropped): the setup line', async () => {
    const w = barcelona({ unconfirmed: true });
    await w.say('h_chase', 'my little sister is coming with us btw');
    dropMirror(w);
    const r = await w.say('h_dean', '@trav budget 2000', 'forwarded');
    // forwarded is refused first; the named one from the lead hears the setup line
    expect(r.note).toBe('settings:budget:not_typed');
    dropMirror(w);
    const named = await w.say('h_dean', '@trav budget 2000');
    expect(texts(named)).toEqual([S.NO_ADULT_BUDGET_SETUP_TEXT]);
  });

  it('control: no flag anywhere, the lead hears their own way (T-370 unchanged)', async () => {
    const w = barcelona({ unconfirmed: true });
    const r = await w.say('h_dean', '@trav budget 2000');
    expect(texts(r)).toEqual([S.NO_ADULT_BUDGET_YOU_TEXT]);
  });
});

// ---------- T-338 ----------

describe('T-338: a line about a birth date or an age is never a trip purpose', () => {
  it('the QA repro (TCI, Pat): "we\'re all adults, kit\'s birthday was wrong" teaches no birthday', async () => {
    const w = tci();
    await w.say('h_mom', "@trav we're all adults, lily's birthday was wrong");
    expect(loadGroupProfile(w.stores.group, w.groupId).occasion).toBeUndefined();
    const r = await w.say('h_dad', '@trav what do you know about us?');
    expect(texts(r).join('\n')).not.toMatch(/birthday/u);
  });

  it.each([
    "@trav we're all adults, kit's birthday was wrong",
    "kit's birthday was wrong, it's 2012 not 2011",
    '@trav fix lily’s birthday please',
    "dean's bday is in may actually",
    'she turns 15 in june, birthday cake!',
    '@trav his birth date is wrong, birthday is the 3rd',
    "we're all over 18, birthday trip",
  ])('no occasion: %s', async (line) => {
    const w = barcelona();
    await w.say('h_dean', line);
    expect(loadGroupProfile(w.stores.group, w.groupId).occasion).toBeUndefined();
  });

  it('control: a trip purpose with no age or birth date is still learned', async () => {
    const w = barcelona();
    await w.say('h_dean', "@trav we're college friends here for a birthday");
    expect(loadGroupProfile(w.stores.group, w.groupId).occasion?.value).toBe('birthday');
    const r = await w.say('h_chase', '@trav what do you know about us?');
    expect(texts(r)[0]).toMatch(/^you're friends, here for a birthday/u);
  });
});

// ---------- T-337 ----------

/** Anything that would tell an age or a birth date. */
const AGE_WORDS =
  /\b(?:\d{1,2}|under\s*18|18\+?|minor|age[sd]?|years?\s+old|born|birth|birthday|teen|kid|child)\b|20\d\d|19\d\d/iu;

describe('T-337: "what do you know about us?" in the family group', () => {
  it('fresh TCI group: what the setup says (a family of 4); no age, birth date or name', async () => {
    const w = tci();
    const r = await w.say('h_mom', '@trav what do you know about us?');
    expect(r.note).toBe('profile:what');
    expect(texts(r)).toEqual([`you're a family of 4\n${PROFILE_FIX_HINT_TEXT}`]);
    expect(texts(r).join(' ').replace('a family of 4', '')).not.toMatch(AGE_WORDS);
    for (const m of TCI.members) expect(texts(r).join(' ')).not.toContain(m.displayName);
  });

  it('forced family mode, nobody known under 18: the same', async () => {
    const w = tci(
      (m) =>
        m.memberId === 'mem_tci_lily'
          ? ({ ...m, birthDate: undefined, ageBand: 'unknown' } as unknown as Member)
          : m,
      { familyModeForced: true },
    );
    const r = await w.say('h_mom', '@trav what do you know about us?');
    expect(texts(r)[0]).toMatch(/^you're a family of 4\n/u);
  });

  it('the group\'s own unaddressed "we love …" is learned offline and shown, family-safe', async () => {
    const w = tci();
    await w.say('h_mom', 'we love snorkeling and seafood, slow mornings please');
    const r = await w.say('h_dad', '@trav what do you know about us?');
    const [text] = texts(r);
    expect(text).toContain("you're a family of 4");
    expect(text).toContain('water sports');
    expect(text).toContain('food');
    expect(text).toMatch(/late starts/u);
    expect(text!.replace('a family of 4', '')).not.toMatch(AGE_WORDS);
  });

  it('never from a DM (the member\'s private lane), even a "we love …"', async () => {
    const w = tci();
    await w.dm('h_dad', 'we love hiking and museums, keep it cheap');
    const r = await w.say('h_mom', '@trav what do you know about us?');
    expect(texts(r)[0]).not.toMatch(/hik|museum|budget|cheap/u);
  });

  it('a stated kind in a family group never shows "friends", and family mode stays', async () => {
    const w = tci();
    await w.say('h_dean', "@trav we're all friends here");
    const r = await w.say('h_mom', '@trav what do you know about us?');
    expect(texts(r)[0]).not.toMatch(/friends/u);
    expect(texts(r)[0]).toMatch(/^you're a family of 4/u);
    const members = w.stores.group.members.listByGroup(w.groupId);
    expect(safety.isFamilyMode(w.group(), members, TCI_NOW)).toBe(true);
  });

  it('Lisbon: "it\'s a father and son trip, we\'re into history and seafood, nothing too pricey"', async () => {
    const w = fixtureWorld(LISBON, LISBON_NOW, 'lisbon');
    await w.say(
      'h_dean',
      "@trav it's a father and son trip, we're into history and seafood, nothing too pricey",
    );
    const r = await w.say('h_dad', '@trav what do you know about us?');
    const [text] = texts(r);
    expect(text).toMatch(/^you're family/u);
    expect(text).toContain('history');
    expect(text).toContain('food');
    expect(text).toMatch(/budget/u);
  });

  it('an unconfirmed-age group with nothing learned: the family example, never "college friends"', async () => {
    const w = barcelona({ unconfirmed: true });
    const r = await w.say('h_dean', '@trav what do you know about us?');
    expect(texts(r)).toEqual([PROFILE_NOTHING_YET_FAMILY_TEXT]);
    expect(PROFILE_NOTHING_YET_FAMILY_TEXT).not.toMatch(/friends|birthday|bachelor|night|bar/u);
    // control: an adult group keeps the original example
    const adults = barcelona();
    expect(texts(await adults.say('h_dean', '@trav what do you know about us?'))).toEqual([
      PROFILE_NOTHING_YET_TEXT,
    ]);
  });

  it('the family example is itself read the way it says (a liked thing and a pace)', async () => {
    const w = barcelona({ unconfirmed: true });
    await w.say('h_dean', '@trav we love the beach and slow mornings');
    const r = await w.say('h_chase', '@trav what do you know about us?');
    expect(texts(r)[0]).toMatch(/the beach/u);
    expect(texts(r)[0]).toMatch(/late starts/u);
  });
});

// ---------- T-304e ----------

describe('T-304e: stated-kind phrasings', () => {
  it.each([
    ["@trav we're all friends here", "you're friends"],
    ["@trav we're mates from uni", "you're friends"],
    ["@trav we're old friends from school", "you're friends"],
    ["@trav we're a family, any beach ideas?", "you're family"],
  ] as const)('%s → %s', async (line, said) => {
    const w = barcelona();
    await w.say('h_dean', line);
    const r = await w.say('h_chase', '@trav what do you know about us?');
    expect(texts(r)[0]!.split('\n')[0]).toBe(said);
  });

  it.each([
    "@trav we're friends with the owner",
    "@trav we're a couple of hours away",
    "@trav we're family-friendly",
  ])('control, no kind: %s', async (line) => {
    const w = barcelona();
    await w.say('h_dean', line);
    const r = await w.say('h_chase', '@trav what do you know about us?');
    expect(texts(r)).toEqual([PROFILE_NOTHING_YET_TEXT]);
  });

  it('"@trav we\'re a family, any beach ideas?" never switches the tab to one pot', async () => {
    const w = barcelona();
    const r = await w.say('h_dean', "@trav we're a family, any beach ideas?");
    expect(r.note ?? '').not.toMatch(/split_style/u);
    expect(w.stores.group.trips.get(BARCELONA.tripId as never)?.splitStyle ?? 'split').not.toBe(
      'family',
    );
  });

  for (const line of [
    "@trav we're all friends here",
    "@trav we're mates from uni",
    "@trav we're just friends",
  ]) {
    it(`a stated "friends" never clears or weakens the caution flag: ${line}`, async () => {
      const w = barcelona({ unconfirmed: true });
      await w.say('h_chase', 'my little sister is coming with us btw');
      await w.say('h_dean', line);
      expect(loadGroupProfile(w.stores.group, w.groupId).statedKind?.value).toBe('friends');
      expect(hint(w)).toBe(true);
      expect(mirror(w)).toBe(true);
      expect(w.group().settings.allAdultsConfirmed).toBe(false);
      // roast stays off with the hedged line, and a bar ask stays all-ages
      const roast = await w.say('h_dean', '@trav roast mode on');
      expect(roast.note).toBe('settings:roast_on:hint');
      const bar = await w.say('h_dean', '@trav any bars near us?');
      expect(texts(bar).join(' ')).not.toMatch(
        /\b(?:bars?|club|cocktail)\b.*\b(?:open|try|go)\b/iu,
      );
      const r = await w.say('h_chase', '@trav what do you know about us?');
      expect(texts(r)[0]).not.toMatch(/friends/u);
    });
  }

  it('a stated "friends" in the family group never turns family mode off', async () => {
    const w = tci();
    for (const line of ["@trav we're all friends here", "@trav we're not a family, just friends"])
      await w.say('h_dean', line);
    const members = w.stores.group.members.listByGroup(w.groupId);
    expect(safety.isFamilyMode(w.group(), members, TCI_NOW)).toBe(true);
    expect((await w.say('h_dad', '@trav roast mode on')).note).toBe('settings:roast_on:minor');
  });
});

// ---------- T-097 ----------

describe('T-097: family-mode roast asks through the loop (seeded TCI)', () => {
  it.each([
    ['h_lily', '@trav roast my brother'],
    ['h_dean', '@trav roast dad for his spending'],
    ['h_dean', '@trav roast us'],
    ['h_lily', '@trav roast my dad'],
    ['h_mom', "@trav roast dean's outfit"],
  ])(
    '%s: %s → the family-mode reason, never "not in the chat" or "turn it on"',
    async (from, text) => {
      const w = tci();
      const r = await w.say(from, text);
      expect(r.note).toBe('roast:refused:minor_in_group');
      expect(texts(r)).toEqual([S.ROAST_MINOR_TEXT]);
      expect(w.group().settings.roastMode).toBe(false);
    },
  );

  it('"@trav roast lily" from her brother: "nope"', async () => {
    const w = tci();
    expect(texts(await w.say('h_dean', '@trav roast lily'))).toEqual(['nope']);
  });
});

// ---------- SC-53, T-386 ----------

describe('SC-53 / T-386: "everyone\'s 18+" refusals reach the chat and point the right way', () => {
  const forced = (): World =>
    tci(
      (m) =>
        m.memberId === 'mem_tci_lily'
          ? ({ ...m, birthDate: undefined, ageBand: 'unknown' } as unknown as Member)
          : m,
      { familyModeForced: true },
    );
  const attestAudits = (w: World) =>
    w.stores.group.audit
      .listByGroup(w.groupId)
      .filter(
        (e) => e.type === 'settings.changed' && e.payload['setting'] === 'allAdultsConfirmed',
      );

  for (const how of ['forwarded', 'merged'] as const)
    it(`forced family mode, the lead's ${how} line: a line that reaches the chat, nothing stored`, async () => {
      const w = forced();
      const r = await w.say('h_mom', ATTEST, how);
      expect(r.note).toBe('settings:adults:not_typed');
      expect(r.silent ?? false).toBe(false);
      expect(texts(r)).toEqual([S.ADULTS_FAMILY_TEXT]);
      expect(texts(r).join(' ')).not.toMatch(/18/u);
      expect(w.group().settings.allAdultsConfirmed).toBe(false);
      expect(attestAudits(w)).toEqual([]);
    });

  it('forced family mode, typed by the lead: stored and audited as before, acknowledged, family mode stays', async () => {
    const w = forced();
    const r = await w.say('h_mom', ATTEST);
    expect(r.note).toBe('settings:adults');
    expect(texts(r)).toEqual([S.ADULTS_FAMILY_TEXT]);
    expect(w.group().settings.allAdultsConfirmed).toBe(true);
    expect(attestAudits(w)).toHaveLength(1);
    expect(w.group().settings.familyModeForced).toBe(true);
    const members = w.stores.group.members.listByGroup(w.groupId);
    expect(safety.isFamilyMode(w.group(), members, TCI_NOW)).toBe(true);
    // it confirms nobody there: roast and a bar ask stay refused, and Lily (age unknown) still
    // can't change the budget (SC-53: the family budget check ignores it, as the ledger does)
    expect((await w.say('h_dad', '@trav roast mode on')).note).toBe('settings:roast_on:minor');
    expect(
      safety.mayChangeLedger(
        w.group(),
        members,
        members.find((m) => m.memberId === 'mem_tci_lily')!,
        TCI_NOW,
      ),
    ).toBe(false);
    const budget = await w.say('h_lily', '@trav budget 900');
    expect(budget.note).toBe('settings:budget:age_unconfirmed');
  });

  it.each(['h_lily', 'h_dean', 'h_mom'])(
    'a known minor in the chat: the minor line for every sender (%s), never "ask one of them"',
    async (from) => {
      const w = tci();
      for (const how of [undefined, 'forwarded'] as const) {
        const r = await w.say(from, ATTEST, how);
        expect(r.note).toBe('settings:adults:minor');
        expect(texts(r)).toEqual([S.ADULTS_HAS_MINOR_TEXT]);
      }
      expect(w.group().settings.allAdultsConfirmed).toBe(false);
    },
  );

  it('a non-lead with no minor known: the leads by name', async () => {
    const w = barcelona({ unconfirmed: true });
    const r = await w.say('h_chase', ATTEST);
    expect(texts(r)).toEqual(["that's Dean's call"]);
    expect(S.leadCallText([])).toBe("that's a lead's call");
    expect(S.leadCallText(['Pat', 'Sam'])).toBe("that's Pat or Sam's call");
    expect(S.leadCallText(['Pat', 'Sam', 'Ana'])).toBe("that's Pat, Sam or Ana's call");
  });
});
