/**
 * T-339 (D-091): who can change or clear the trip budget.
 *
 * Before: any adult's "@trav no budget" cleared it, with nothing asked. Now a
 * budget change is the member's own words, named to Trav ("@trav …", "trav,
 * …", their DM), never forwarded or a merged burst, from a confirmed adult.
 * The first budget can come from any of them (T-226); changing or clearing
 * one that is set is a lead call. "no budget" said in chat is never a
 * command. Offline (TRAV_OFFLINE=1), the Barcelona group: Dean is the lead.
 */
import { describe, expect, it } from 'vitest';
import type { InboundMessage } from '@trav/adapters';
import type { Member, OutboundMessage, Trip } from '@trav/core';
import { emptyGroupProfile, isReaction, money } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { saveGroupProfile } from '../profile/store.js';
import { clearProfileMinorHint } from '../profile/turn.js';
import { harness, type Harness } from '../runtime.testkit.js';
import * as T from './text.js';

const SET = { total: money(150000, 'EUR') };

function texts(r: TurnResult): string[] {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
}

const trip = (h: Harness): Trip => h.runtime.stores.group.trips.get(BARCELONA.tripId)!;
const budgetChanges = (h: Harness) =>
  h.audit().filter((e) => e.type === 'settings.changed' && e.payload['setting'] === 'tripBudget');

/** The Barcelona trip with a €1,500 budget already set (by Dean, the lead). */
async function withBudget(): Promise<Harness> {
  const h = harness();
  expect(texts(await h.say('h_dean', '@trav budget 1500'))[0]).toMatch(/^trip budget is €1,500/);
  expect(trip(h).budget).toEqual(SET);
  return h;
}

function edit(h: Harness, memberId: string, change: (m: Member) => Member): void {
  const members = h.runtime.stores.group.members;
  members.upsert(change(members.get(memberId)!));
}

/** No birth date and an unknown age (a groups file can leave a member this way). */
function ageUnknown(m: Member): Member {
  const { birthDate: _b, ...rest } = m;
  return { ...rest, ageBand: 'unknown' };
}

function allAdults(h: Harness, on: boolean): void {
  const groups = h.runtime.stores.group.groups;
  const g = groups.get(BARCELONA.groupId)!;
  groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: on } });
}

async function merged(h: Harness, from: string, parts: readonly string[], lane?: 'dm') {
  const first = await h.channel.injectMessage({
    from,
    text: parts.join('\n'),
    ...(lane !== undefined ? { lane } : {}),
  });
  const event: InboundMessage = {
    ...first,
    mergedMessageIds: parts.map((_, i) => `${first.messageId}_${String(i)}`),
  };
  return h.runtime.agent.handleInbound(event);
}

async function forwarded(h: Harness, from: string, text: string, lane?: 'dm') {
  const event = await h.channel.injectMessage({
    from,
    text,
    ...(lane !== undefined ? { lane } : {}),
  });
  return h.runtime.agent.handleInbound({ ...event, forwarded: true });
}

describe('T-339: a lead clears or changes the budget', () => {
  it.each(['@trav no budget', '@trav budget off', '@trav remove the budget', 'trav, no budget'])(
    '%s from the lead clears it, audited',
    async (ask) => {
      const h = await withBudget();
      const r = await h.say('h_dean', ask);
      expect(r.note).toBe('settings:budget:off');
      expect(texts(r)).toEqual([T.BUDGET_OFF_TEXT]);
      expect(trip(h).budget).toBeUndefined();
      expect(budgetChanges(h).at(-1)?.payload).toMatchObject({
        memberId: 'mem_dean',
        before: { kind: 'total', amountMinor: 150000, currency: 'EUR' },
        after: null,
      });
    },
  );

  it("in the lead's DM too", async () => {
    const h = await withBudget();
    const r = await h.dm('h_dean', 'no budget');
    expect(r.note).toBe('settings:budget:off');
    expect(trip(h).budget).toBeUndefined();
  });

  it('the lead raises or lowers it', async () => {
    const h = await withBudget();
    expect((await h.say('h_dean', '@trav budget 2000')).note).toBe('settings:budget:set');
    expect(trip(h).budget).toEqual({ total: money(200000, 'EUR') });
    expect((await h.say('h_dean', '@trav budget 50 a day')).note).toBe('settings:budget:set');
    expect(trip(h).budget).toEqual({ perDay: money(5000, 'EUR') });
  });
});

describe("T-339: a non-lead's change or clear changes nothing and gets one line", () => {
  it.each(['@trav no budget', '@trav budget off', '@trav clear the budget', '@trav budget 1'])(
    'group: %s',
    async (ask) => {
      const h = await withBudget();
      const audits = budgetChanges(h).length;
      const r = await h.say('h_crowley', ask);
      expect(r.note).toBe('settings:budget:not_lead');
      expect(texts(r)).toEqual([T.LEAD_ONLY_TEXT]);
      expect(r.modelSources).toEqual([]);
      expect(trip(h).budget).toEqual(SET);
      expect(budgetChanges(h)).toHaveLength(audits);
    },
  );

  it('DM: "no budget" from a member', async () => {
    const h = await withBudget();
    const r = await h.dm('h_crowley', 'no budget');
    expect(r.note).toBe('settings:budget:not_lead');
    expect(texts(r)).toEqual([T.LEAD_ONLY_TEXT]);
    expect(r.outbound.every((o) => o.to.kind === 'member')).toBe(true);
    expect(trip(h).budget).toEqual(SET);
  });

  it('the first budget can still come from any confirmed adult (T-226)', async () => {
    const h = harness();
    expect((await h.say('h_crowley', '@trav budget 1500')).note).toBe('settings:budget:set');
    expect(trip(h).budget).toEqual(SET);
    // once set, changing it is the lead's
    expect((await h.say('h_crowley', '@trav budget 3000')).note).toBe('settings:budget:not_lead');
    expect(trip(h).budget).toEqual(SET);
  });

  it('a guest changes nothing', async () => {
    const h = await withBudget();
    await h.say('h_ava', '@trav no budget');
    expect(trip(h).budget).toEqual(SET);
  });
});

describe('T-339: a minor or a member of unknown age never changes it', () => {
  it('a minor, even a lead: the adults line', async () => {
    const h = await withBudget();
    edit(h, 'mem_dean', (m) => ({ ...m, birthDate: '2010-06-01', ageBand: 'under18' }));
    const r = await h.say('h_dean', '@trav no budget');
    expect(r.note).toBe('settings:budget:minor');
    expect(texts(r)).toEqual([T.MINOR_SETTINGS_TEXT]);
    expect(trip(h).budget).toEqual(SET);
  });

  it('a lead of unknown age in a group not confirmed 18+: the age line, nothing changes', async () => {
    const h = await withBudget();
    edit(h, 'mem_dean', ageUnknown);
    allAdults(h, false);
    for (const ask of ['@trav no budget', '@trav budget 900']) {
      const r = await h.say('h_dean', ask);
      expect(r.note).toBe('settings:budget:age_unconfirmed');
      // T-370 (was BUDGET_AGE_UNCONFIRMED_TEXT, "… a lead can make the change", said to the
      // only lead, who can't): the others are confirmed adults, no lead is
      expect(texts(r)).toEqual([T.BUDGET_AGE_UNCONFIRMED_SETUP_TEXT]);
    }
    expect(trip(h).budget).toEqual(SET);
    const dm = await h.dm('h_dean', 'no budget');
    expect(dm.note).toBe('settings:budget:age_unconfirmed');
    expect(trip(h).budget).toEqual(SET);
  });

  it('a member of unknown age cannot set the first budget either', async () => {
    const h = harness();
    edit(h, 'mem_crowley', ageUnknown);
    allAdults(h, false);
    const r = await h.say('h_crowley', '@trav budget 1500');
    expect(r.note).toBe('settings:budget:age_unconfirmed');
    expect(trip(h).budget).toBeUndefined();
  });

  it("the group confirmed 18+ by a lead: the unknown-age lead can; the profile's caution flag takes it back", async () => {
    const h = await withBudget();
    edit(h, 'mem_dean', ageUnknown);
    allAdults(h, true);
    saveGroupProfile(h.runtime.stores.group, BARCELONA.groupId, {
      ...emptyGroupProfile(),
      minorHint: true,
    });
    const held = await h.say('h_dean', '@trav no budget');
    expect(held.note).toBe('settings:budget:age_unconfirmed');
    expect(trip(h).budget).toEqual(SET);
    // T-421: the turn put the flag's settings mirror back from the profile, so clearing it
    // takes both (as a lead's "everyone's 18+" does, `clearProfileMinorHint`)
    expect(h.runtime.stores.group.groups.get(BARCELONA.groupId)!.settings.profileAgeCaution).toBe(
      true,
    );
    clearProfileMinorHint(h.runtime.stores.group, BARCELONA.groupId, h.clock.now());
    expect((await h.say('h_dean', '@trav no budget')).note).toBe('settings:budget:off');
    expect(trip(h).budget).toBeUndefined();
  });
});

const expenses = (h: Harness) => h.runtime.stores.group.expenses.listByTrip(BARCELONA.tripId);

/** Trav's last group message id from a turn (the thing a member quote-replies to). */
function travIdOf(r: TurnResult): string {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).at(-1)!.id;
}

describe('T-339 r1 #2: a budget line addressed to Trav without its name never becomes an expense', () => {
  it('the review repro: a quote-reply "our budget is 2000" gets one line; "everyone" logs nothing', async () => {
    const h = harness();
    const asked = await h.say('h_dean', '@trav what time is dinner?');
    const r = await h.say('h_dean', 'our budget is 2000', { replyToMessageId: travIdOf(asked) });
    expect(r.note).toBe('settings:budget:not_named');
    expect(texts(r)).toEqual(['nothing changed. to set the budget, say "@trav budget 2000"']);
    expect(r.modelSources).toEqual([]);
    const next = await h.say('h_dean', 'everyone');
    expect(next.note.startsWith('expense')).toBe(false);
    expect(expenses(h)).toEqual([]);
    expect(trip(h).budget).toBeUndefined();
  });

  type Who = 'lead' | 'member' | 'unknown' | 'minor' | 'guardian';
  const WHO: readonly [Who, string, (h: Harness) => void][] = [
    ['lead', 'h_dean', () => undefined],
    ['member', 'h_crowley', () => undefined],
    [
      'unknown',
      'h_crowley',
      (h) => {
        edit(h, 'mem_crowley', ageUnknown);
        allAdults(h, false);
      },
    ],
    [
      'minor',
      'h_crowley',
      (h) => edit(h, 'mem_crowley', (m) => ({ ...m, birthDate: '2010-06-01', ageBand: 'under18' })),
    ],
    ['guardian', 'h_chase', (h) => edit(h, 'mem_chase', (m) => ({ ...m, role: 'guardian' }))],
  ];
  /** r2 #2: the named path's refusal when it is certain, otherwise the how-to. */
  function expected(who: Who, budgetSet: boolean, clear: boolean): string {
    if (who === 'minor') return 'settings:budget:minor';
    if (who === 'unknown') return 'settings:budget:age_unconfirmed';
    if (clear && !budgetSet) return 'settings:budget:none';
    if ((clear || budgetSet) && who === 'member') return 'settings:budget:not_lead';
    return 'settings:budget:not_named';
  }
  const LINES: readonly [string, boolean][] = [
    ['our budget is 2000', false],
    ['budget 100 a day', false],
    ['no budget', true],
    ['budget off', true],
  ];
  for (const [who, handle, setup] of WHO)
    for (const budgetSet of [false, true])
      it(`${who}, budget ${budgetSet ? 'set' : 'not set'}: quote-replies change nothing, log nothing`, async () => {
        const h = harness();
        if (budgetSet) await h.say('h_dean', '@trav budget 1500');
        setup(h);
        const before = trip(h).budget;
        const asked = await h.say(handle, '@trav what time is dinner?');
        for (const [line, clear] of LINES) {
          const r = await h.say(handle, line, { replyToMessageId: travIdOf(asked) });
          expect(r.note, line).toBe(expected(who, budgetSet, clear));
          expect(texts(r), line).toHaveLength(1);
          expect(r.modelSources, line).toEqual([]);
        }
        expect(expenses(h)).toEqual([]);
        expect(trip(h).budget).toEqual(before);
      });

  it("the refusal lines are the named path's own", async () => {
    const h = await withBudget();
    const asked = await h.say('h_crowley', '@trav what time is dinner?');
    const r = await h.say('h_crowley', 'no budget', { replyToMessageId: travIdOf(asked) });
    expect(texts(r)).toEqual([T.LEAD_ONLY_TEXT]);
    const fresh = harness();
    const q = await fresh.say('h_crowley', '@trav what time is dinner?');
    const none = await fresh.say('h_crowley', 'budget off', { replyToMessageId: travIdOf(q) });
    expect(texts(none)).toEqual([T.NO_BUDGET_TEXT]);
  });

  it('r2 #1: another currency gets the currency line, never a how-to without it', async () => {
    for (const line of ['budget $500', 'budget 500 gbp']) {
      const h = harness();
      const asked = await h.say('h_dean', '@trav what time is dinner?');
      const r = await h.say('h_dean', line, { replyToMessageId: travIdOf(asked) });
      expect(r.note, line).toBe('settings:budget:currency');
      expect(texts(r), line).toEqual([T.budgetCurrencyText('EUR')]);
      expect(trip(h).budget).toBeUndefined();
      expect(expenses(h)).toEqual([]);
    }
    // the trip's own currency keeps the how-to, with the amount
    const h = harness();
    const asked = await h.say('h_dean', '@trav what time is dinner?');
    const r = await h.say('h_dean', 'budget €500', { replyToMessageId: travIdOf(asked) });
    expect(texts(r)).toEqual(['nothing changed. to set the budget, say "@trav budget 500"']);
  });

  /** Dean's expense question opens the reply window; `handle` then speaks unnamed inside it. */
  async function inWindow(h: Harness, handle: string, line: string) {
    const q = await h.say('h_dean', '@trav I paid €40 for the taxi');
    expect(texts(q).join('\n')).toMatch(/\?/);
    return h.say(handle, line);
  }

  it('the reply window: the how-to for a lead, never a model turn', async () => {
    for (const line of ['budget 1500', 'budget off']) {
      const h = await withBudget();
      edit(h, 'mem_chase', (m) => ({ ...m, role: 'guardian' }));
      const r = await inWindow(h, 'h_chase', line);
      expect(r.note, line).toBe('settings:budget:not_named');
      expect(r.modelSources).toEqual([]);
      expect(trip(h).budget).toEqual(SET);
    }
  });

  it.each([
    ['a member, budget set', 'member', true, 'budget off', 'settings:budget:not_lead'],
    ['a member, budget set, a change', 'member', true, 'budget 1500', 'settings:budget:not_lead'],
    ['a member, no budget, a clear', 'member', false, 'budget off', 'settings:budget:none'],
    ['a minor', 'minor', true, 'budget 1500', 'settings:budget:minor'],
    ['unknown age', 'unknown', false, 'budget 1500', 'settings:budget:age_unconfirmed'],
  ] as const)('the reply window, %s: the refusal', async (_n, who, budgetSet, line, note) => {
    const h = budgetSet ? await withBudget() : harness();
    WHO.find(([w]) => w === who)![2](h);
    const before = trip(h).budget;
    const r = await inWindow(h, 'h_crowley', line);
    expect(r.note).toBe(note);
    expect(r.modelSources).toEqual([]);
    expect(trip(h).budget).toEqual(before);
  });

  it('unaddressed ordinary chat gets nothing at all', async () => {
    const h = await withBudget();
    for (const line of ["we're over budget lol", 'budget off', 'no budget']) {
      const r = await h.say('h_crowley', line);
      expect(r.note.startsWith('settings:budget'), line).toBe(false);
      expect(texts(r), line).toEqual([]);
    }
    expect(trip(h).budget).toEqual(SET);
  });
});

describe('T-339 r1 #3: nothing to clear', () => {
  it.each(['@trav no budget', '@trav budget off', '@trav remove the budget'])(
    'a member, no budget set: %s gets the no-budget line',
    async (ask) => {
      const h = harness();
      const r = await h.say('h_crowley', ask);
      expect(r.note).toBe('settings:budget:none');
      expect(texts(r)).toEqual([T.NO_BUDGET_TEXT]);
    },
  );

  it('a minor, a forwarded or a merged one is still refused first', async () => {
    const h = harness();
    expect((await forwarded(h, 'h_crowley', '@trav no budget')).note).toBe(
      'settings:budget:not_typed',
    );
    expect((await merged(h, 'h_crowley', ['@trav no', 'budget'])).note).toBe(
      'settings:budget:not_typed',
    );
    edit(h, 'mem_crowley', (m) => ({ ...m, birthDate: '2010-06-01', ageBand: 'under18' }));
    expect((await h.say('h_crowley', '@trav no budget')).note).toBe('settings:budget:minor');
  });
});

describe("T-339: someone else's words, a merged burst, or chat never change it", () => {
  it('forwarded "@trav no budget" from the lead: nothing changes', async () => {
    const h = await withBudget();
    const r = await forwarded(h, 'h_dean', '@trav no budget');
    expect(r.note).toBe('settings:budget:not_typed');
    expect(texts(r)).toEqual([T.BUDGET_TYPED_TEXT]);
    expect(trip(h).budget).toEqual(SET);
    const dm = await forwarded(h, 'h_dean', 'no budget', 'dm');
    expect(dm.note).not.toBe('settings:budget:off');
    expect(trip(h).budget).toEqual(SET);
  });

  it('a merged burst ("@trav no" + "budget") from the lead: nothing changes', async () => {
    const h = await withBudget();
    const r = await merged(h, 'h_dean', ['@trav no', 'budget']);
    expect(r.note).toBe('settings:budget:not_typed');
    expect(texts(r)).toEqual([T.BUDGET_TYPED_TEXT]);
    expect(trip(h).budget).toEqual(SET);
    const dm = await merged(h, 'h_dean', ['no', 'budget'], 'dm');
    expect(dm.note).not.toBe('settings:budget:off');
    expect(trip(h).budget).toEqual(SET);
    // a merged first budget is not set either
    const fresh = harness();
    await merged(fresh, 'h_dean', ['@trav budget', '1500']);
    expect(trip(fresh).budget).toBeUndefined();
  });

  it.each([
    "there's no budget for that lol",
    'no budget',
    'budget off',
    "@trav there's no budget for that lol",
  ])('chat: %s', async (line) => {
    const h = await withBudget();
    const r = await h.say('h_dean', line);
    expect(r.note.startsWith('settings:budget')).toBe(false);
    expect(trip(h).budget).toEqual(SET);
  });

  it('"no budget" as a reply to Trav\'s message: one line, nothing changes', async () => {
    const h = harness();
    const set = await h.say('h_dean', '@trav budget 1500');
    const travId = set.outbound.find((o) => !isReaction(o))!.id;
    const r = await h.say('h_dean', 'no budget', { replyToMessageId: travId });
    expect(r.note).toBe('settings:budget:not_named');
    expect(texts(r)).toEqual([T.budgetNameMeText('no budget')]);
    expect(trip(h).budget).toEqual(SET);
  });

  it('the bare "@trav budget" still shows it, from anyone', async () => {
    const h = await withBudget();
    const r = await h.say('h_crowley', '@trav budget');
    expect(r.note).toBe('settings:budget:show');
    expect(trip(h).budget).toEqual(SET);
  });
});

describe('T-370: the budget refusal says why and what fixes it, and never "a lead can" to no avail', () => {
  const EVERYONE = BARCELONA.members.map((m) => m.memberId as string);

  function strip(h: Harness, ids: readonly string[]): void {
    for (const id of ids) edit(h, id, ageUnknown);
  }

  it.each([
    ['the lead (Dean)', 'h_dean', T.NO_ADULT_BUDGET_YOU_TEXT],
    ['a member (Chase)', 'h_chase', T.NO_ADULT_BUDGET_LEAD_TEXT],
  ] as const)(
    "zero confirmed adults, no allAdults: %s gets the line with the lead's fix",
    async (_l, who, line) => {
      const h = await withBudget();
      strip(h, EVERYONE);
      allAdults(h, false);
      const audits = budgetChanges(h).length;
      for (const ask of ['@trav budget 900', '@trav no budget']) {
        const r = await h.say(who, ask);
        expect(r.note).toBe('settings:budget:age_unconfirmed');
        expect(texts(r)).toEqual([line]);
      }
      expect(trip(h).budget).toEqual(SET);
      expect(budgetChanges(h)).toHaveLength(audits);
    },
  );

  it("the fix it names works: the lead's \"@trav everyone's 18+\", then the lead's change applies", async () => {
    const h = await withBudget();
    strip(h, EVERYONE);
    allAdults(h, false);
    expect(texts(await h.say('h_dean', '@trav budget 900'))).toEqual([T.NO_ADULT_BUDGET_YOU_TEXT]);
    expect(texts(await h.say('h_dean', "@trav everyone's 18+"))).toEqual([T.ADULTS_CONFIRMED_TEXT]);
    expect((await h.say('h_dean', '@trav budget 900')).note).toBe('settings:budget:set');
    expect(trip(h).budget).toEqual({ total: money(90000, 'EUR') });
  });

  it('one confirmed adult who is a lead: the old line, unchanged', async () => {
    const h = await withBudget();
    strip(
      h,
      EVERYONE.filter((id) => id !== 'mem_dean'),
    );
    allAdults(h, false);
    const r = await h.say('h_chase', '@trav budget 900');
    expect(r.note).toBe('settings:budget:age_unconfirmed');
    expect(texts(r)).toEqual([T.BUDGET_AGE_UNCONFIRMED_TEXT]);
  });

  it('one confirmed adult who is not a lead: no "a lead can", the setup fix', async () => {
    const h = await withBudget();
    strip(
      h,
      EVERYONE.filter((id) => id !== 'mem_chase'),
    );
    allAdults(h, false);
    for (const who of ['h_dean', 'h_piotr']) {
      const r = await h.say(who, '@trav budget 900');
      expect(texts(r), who).toEqual([T.BUDGET_AGE_UNCONFIRMED_SETUP_TEXT]);
    }
    expect(trip(h).budget).toEqual(SET);
  });

  it('allAdults: nobody unconfirmed, the lead sets it as before', async () => {
    const h = await withBudget();
    strip(h, EVERYONE);
    allAdults(h, true);
    expect((await h.say('h_dean', '@trav budget 900')).note).toBe('settings:budget:set');
  });

  it("allAdults with the profile's caution flag: no lead fix (it would not count), the setup line", async () => {
    const h = await withBudget();
    strip(h, EVERYONE);
    allAdults(h, true);
    saveGroupProfile(h.runtime.stores.group, BARCELONA.groupId, {
      ...emptyGroupProfile(),
      minorHint: true,
    });
    const r = await h.say('h_dean', '@trav budget 900');
    expect(r.note).toBe('settings:budget:age_unconfirmed');
    expect(texts(r)).toEqual([T.NO_ADULT_BUDGET_SETUP_TEXT]);
  });

  it('a known minor keeps the adults line; the others (unknown) get the family form with no "18+"', async () => {
    const h = await withBudget();
    strip(h, EVERYONE);
    allAdults(h, false);
    edit(h, 'mem_crowley', (m) => ({ ...m, birthDate: '2011-04-04', ageBand: 'under18' }));
    const kid = await h.say('h_crowley', '@trav budget 900');
    expect(kid.note).toBe('settings:budget:minor');
    expect(texts(kid)).toEqual([T.MINOR_SETTINGS_TEXT]);
    for (const who of ['h_dean', 'h_chase']) {
      const r = await h.say(who, '@trav budget 900');
      expect(texts(r), who).toEqual([T.NO_ADULT_BUDGET_SETUP_TEXT]);
      expect(texts(r)[0]).not.toMatch(/18|crowley|minor|under/iu);
    }
    expect(trip(h).budget).toEqual(SET);
  });
});
