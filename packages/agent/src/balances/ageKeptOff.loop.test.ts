/**
 * T-653, T-567, T-659: a minor, or a member the age rules keep off the ledger (an age not
 * confirmed in an age-restricted group: `ledgerAgeRefusal` is set), never hears other members'
 * amounts from a balance or status answer, and never the model's yes on an amount.
 *  - T-653: on a family pot they get the line a minor gets ("you don't owe anything. it's all on
 *    the family tab"), never the pot (its total, the budget, who paid); on a split tab their own
 *    transfers without the trip total. Every ask: "what do i owe", "what's the tab", "did that
 *    work?", "is the taxi still on there?", group and DM.
 *  - T-567: a minor's balance ask of any kind ("did you mark chase as paid?", "what's the tab",
 *    "settle now") is their own line, never the group's card.
 *  - T-659: "was the taxi really 25?" + the model's "yeah": the age line.
 * Confirmed adults are unchanged (the control rows).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, OutboundMessage, Trip } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  ledger,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { BARCELONA, BARCELONA_NOW, createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import {
  harness,
  offlineModel,
  RAZZMATAZZ_ASK,
  tempStateDir,
  type Harness,
} from '../runtime.testkit.js';
import { AGE_UNCONFIRMED_LEDGER_TEXT, MINOR_LEDGER_TEXT } from '../ingest/correction.js';
import { FAMILY_TAB_MINE_TEXT, GROUP_LIST_HINT_TEXT } from './ask.js';
import { BUDGET_READ_AGE_TEXT } from '../settings/text.js';
import { FAMILY_POT_CORRECTION_RULE, KEPT_OFF_OWN_LINE_LEAD } from '../context/groupContext.js';

vi.setConfig({ testTimeout: 60_000 });

const MIN = 60_000;
const MINOR_SPLIT = "you don't owe anyone, under-18s never do";

/** Chat turns answer `next.text` when set (then clear it); everything else is the offline model. */
function scripted(next: { text?: string | undefined }, now: IsoDateTime): ModelClient {
  const off = offlineModel(createSimulatedClock(now));
  return {
    mode: 'offline',
    async complete(req) {
      if (
        (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') &&
        next.text !== undefined
      ) {
        const t = next.text;
        next.text = undefined;
        return {
          text: t,
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'script',
          scriptKey: deriveScriptKey(req),
        };
      }
      return off.complete(req);
    },
    classify: (req) => off.classify(req),
  };
}

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');

interface World {
  say(who: string, t: string, reply?: string): Promise<TurnResult>;
  dm(who: string, t: string, reply?: string): Promise<TurnResult>;
  logged(): [string, number][];
}

// ---------- TCI (a family pot) ----------

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;
const TCI_NOW: IsoDateTime = '2026-06-22T15:00:00-04:00';
const LILY = 'mem_tci_lily';

/** Lily 14 (the fixture), or Lily's age unknown (no birth date, no guardian). */
function tci(lily: 'minor' | 'unknown'): World {
  const clock = createSimulatedClock(TCI_NOW);
  const ids = createDeterministicIdGenerator('t653');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(TCI.group);
  for (const m of TCI.members) {
    if (m.memberId === LILY && lily === 'unknown') {
      const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
      stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as Member);
    } else stores.group.members.upsert(m);
  }
  stores.group.trips.create(TCI.trip);
  for (const a of TCI.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: TCI.group.conversationId,
        participants: TCI.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const next: { text?: string | undefined } = {};
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: scripted(next, TCI_NOW),
    bookings: 'off',
  });
  const run = async (from: string, t: string, reply: string | undefined, lane?: 'dm') => {
    next.text = reply;
    clock.advanceMs(MIN);
    const r = await runtime.agent.handleInbound(
      await channel.injectMessage({ from, text: t, ...(lane === undefined ? {} : { lane }) }),
    );
    next.text = undefined;
    return r;
  };
  return {
    say: (from, t, reply) => run(from, t, reply),
    dm: (from, t, reply) => run(from, t, reply, 'dm'),
    logged: () =>
      stores.group.expenses
        .listByTrip(TCI.trip.tripId)
        .filter((e) => e.status === 'logged')
        .map((e): [string, number] => [e.description, e.amount.amountMinor])
        .sort((a, b) => a[0].localeCompare(b[0])),
  };
}

/** Mom logs ice cream $14 and the taxi $40, then deletes the taxi ("delete" / "yes"). */
async function afterMomsDelete(w: World): Promise<void> {
  await w.say('h_mom', '@trav i paid $14 for ice cream, split with everyone');
  await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
  expect(w.logged()).toEqual([
    ['ice cream', 1400],
    ['taxi', 4000],
  ]);
  expect(text(await w.say('h_mom', '@trav delete the taxi'))).toMatch(/^you mean the taxi \$40/u);
  await w.say('h_mom', '@trav yes');
  expect(w.logged()).toEqual([['ice cream', 1400]]);
}

/** Pot numbers: a dollar figure, the budget, or who paid. */
const POT = /\$|budget|paid|so far|pot/u;

describe("T-653: TCI, Lily of unknown age on the family pot, after Mom's delete / yes", () => {
  const GROUP_ASKS: [string, string | undefined][] = [
    ['@trav did that work?', 'yep, all done'],
    ['@trav is the taxi still on there?', 'nope, gone'],
    ['@trav what do i owe?', undefined],
    ["@trav what's the tab", undefined],
    ['@trav who owes who', undefined],
    ['@trav settle now', undefined],
    ['@trav how much have we spent so far?', undefined],
  ];
  it.each(GROUP_ASKS)('group: Lily\'s "%s" → the family-tab line, no pot', async (ask, reply) => {
    const w = tci('unknown');
    await afterMomsDelete(w);
    const r = await w.say('h_lily', ask, reply);
    expect(text(r), ask).toBe(FAMILY_TAB_MINE_TEXT);
    expect(text(r)).not.toMatch(POT);
    expect(w.logged()).toEqual([['ice cream', 1400]]);
  });

  it.each([
    ['is the taxi still on there?', 'nope, gone'],
    ['what do i owe?', undefined],
    ["what's the tab", undefined],
    ['who owes who', undefined],
  ] as [string, string | undefined][])(
    'DM: Lily\'s "%s" → the family-tab line, no pot',
    async (ask, reply) => {
      const w = tci('unknown');
      await afterMomsDelete(w);
      const d = await w.dm('h_lily', ask, reply);
      expect(text(d), ask).toBe(FAMILY_TAB_MINE_TEXT);
    },
  );

  it('the exact repro: delete / yes / undo of the $14 taxi, then Lily asks', async () => {
    const w = tci('unknown');
    await w.say('h_mom', '@trav i paid $14 for the taxi, split with everyone');
    expect(text(await w.say('h_mom', '@trav delete the taxi 🙏'))).toMatch(
      /^you mean the taxi \$14/u,
    );
    expect(text(await w.say('h_mom', 'yes'))).toMatch(/^undone: \$14 taxi/u);
    expect(text(await w.say('h_mom', '@trav undo that'))).toMatch(/^put back: \$14 taxi/u);
    const g = await w.say('h_lily', '@trav did that work?', 'done ✅ fixed it on the tab');
    expect(text(g)).toBe(FAMILY_TAB_MINE_TEXT);
    const s = await w.say('h_lily', '@trav is the taxi still on there?', 'yep');
    expect(text(s)).toBe(FAMILY_TAB_MINE_TEXT);
    const d = await w.dm('h_lily', 'is the taxi still on there?', 'yep');
    expect(text(d)).toBe(FAMILY_TAB_MINE_TEXT);
    const o = await w.say('h_lily', '@trav what do i owe?');
    expect(text(o)).toBe(FAMILY_TAB_MINE_TEXT);
    // (Mom's own "did that work?" right after her change still reads the ledger: T-586 in
    // ingest/ledgerClaimReply.loop.test.ts)
  });

  it('controls: Mom (a confirmed adult) still gets the pot, group and DM', async () => {
    const w = tci('unknown');
    await afterMomsDelete(w);
    for (const ask of ["@trav what's the tab", '@trav what do i owe?']) {
      const g = await w.say('h_mom', ask);
      expect(text(g), ask).toMatch(/\$14/u);
      expect(g.note).toBe('balances:family_pot');
    }
    const d = await w.dm('h_mom', 'what do i owe?');
    expect(text(d)).toMatch(/\$14/u);
    expect(d.note).toBe('balances:family_pot');
    const dean = await w.say('h_dean', '@trav what do i owe?');
    expect(dean.note).toBe('balances:family_pot');
  });
});

describe("T-567: a minor's balance ask of any kind is their own line, never the group tab", () => {
  it.each([
    '@trav did you mark dad as paid?',
    "@trav what's the tab",
    '@trav who owes who',
    '@trav settle now',
    '@trav is the tab clear?',
  ])('TCI Lily (14) "%s" → the family-tab line, group and DM', async (ask) => {
    const w = tci('minor');
    await afterMomsDelete(w);
    const g = await w.say('h_lily', ask, 'yep, all done');
    expect(text(g), ask).toBe(FAMILY_TAB_MINE_TEXT);
    const d = await w.dm('h_lily', ask.replace('@trav ', ''), 'yep, all done');
    expect(text(d), ask).toBe(FAMILY_TAB_MINE_TEXT);
  });

  it('TCI Lily (14) "@trav did that work?" in the group after the delete: the family-tab line', async () => {
    const w = tci('minor');
    await afterMomsDelete(w);
    expect(text(await w.say('h_lily', '@trav did that work?', 'yep, all done'))).toBe(
      FAMILY_TAB_MINE_TEXT,
    );
  });
});

describe('T-716 (was T-712): a DM "did that work?" from a kept-off asker is their own line', () => {
  it.each(['minor', 'unknown'] as const)(
    'TCI Lily (%s) after Mom\'s group delete: the family-tab line, never "yep, all done"',
    async (lily) => {
      const w = tci(lily);
      await afterMomsDelete(w);
      for (const ask of ['did that work?', 'did it work?']) {
        const d = await w.dm('h_lily', ask, 'yep, all done');
        expect(text(d), ask).toBe(FAMILY_TAB_MINE_TEXT);
        expect(d.note).toBe('balances:mine');
      }
    },
  );

  it('Barcelona: Crowley (minor) and Chase (unknown age) get their own line in a DM', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    await w.say('h_dean', '@trav delete the taxi');
    await w.say('h_dean', '@trav yes');
    expect(text(await w.dm('h_crowley', 'did that work?', 'yep, all done'))).toBe(MINOR_SPLIT);
    expect(text(await w.dm('h_chase', 'did that work?', 'yep, all done'))).toBe('you owe Dean €12');
  });

  it('controls: an adult\'s DM "did that work?" stays the model\'s (Mom, Dean)', async () => {
    const w = tci('unknown');
    await afterMomsDelete(w);
    expect(text(await w.dm('h_mom', 'did that work?', 'did what work?'))).toBe('did what work?');
    const b = await barcelona();
    expect(text(await b.dm('h_dean', 'did that work?', 'did what work?'))).toBe('did what work?');
  });
});

// ---------- Barcelona (a split tab) ----------

const COCKTAILS = '@trav 2 cocktails €24, me and chase';

async function barcelona(): Promise<World & { h: Harness }> {
  const next: { text?: string | undefined } = {};
  const h = harness({ model: scripted(next, BARCELONA_NOW) });
  const run = async (who: string, t: string, reply: string | undefined, lane?: 'dm') => {
    next.text = reply;
    h.clock.advanceMs(MIN);
    const r = lane === 'dm' ? await h.dm(who, t) : await h.say(who, t);
    next.text = undefined;
    return r;
  };
  const w = {
    h,
    say: (who: string, t: string, reply?: string) => run(who, t, reply),
    dm: (who: string, t: string, reply?: string) => run(who, t, reply, 'dm'),
    logged: () =>
      h.runtime.stores.group.expenses
        .listByTrip(BARCELONA.tripId)
        .filter((e) => e.status === 'logged')
        .map((e): [string, number] => [e.description, e.amount.amountMinor]),
  };
  await w.say('h_dean', COCKTAILS);
  await w.say('h_dean', '@trav i paid €30 for the taxi, split with chase');
  return w;
}
/** Chase's age unknown and "everyone's 18+" off: the others keep their birth dates. */
function chaseUnconfirmed(h: Harness): void {
  const st = h.runtime.stores.group;
  const chase = st.members.get('mem_chase' as never)!;
  const g = st.groups.get(chase.groupId)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  const { birthDate: _b, ...rest } = chase;
  st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof chase);
}
function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}

const CHASE_OWN = 'you owe Dean €27';
const TOTAL = /on the tab so far/u;

describe('T-653: Barcelona, Chase of unknown age on a split tab: his own transfers, no total', () => {
  it.each([
    ['@trav what do i owe?', undefined],
    ['@trav did you take the taxi off?', "yes, it's off"],
    ['@trav is the taxi still on there?', 'nope, gone'],
    ['@trav am i good with everyone?', undefined],
  ] as [string, string | undefined][])('group: "%s" (model: %s)', async (ask, reply) => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const r = await w.say('h_chase', ask, reply);
    expect(text(r), ask).toBe(CHASE_OWN);
    expect(r.note).toBe('balances:mine');
  });

  it('"did that work?" after Dean\'s delete / yes: his own line, no total', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    await w.say('h_dean', '@trav delete the taxi');
    await w.say('h_dean', '@trav yes');
    const r = await w.say('h_chase', '@trav did that work?', 'yep, all done');
    expect(text(r)).toBe('you owe Dean €12');
    expect(text(r)).not.toMatch(TOTAL);
  });

  it.each(['what do i owe?', 'is the taxi still on there?', "what's the tab", 'who owes who'])(
    'DM: "%s" → his own transfers, no total',
    async (ask) => {
      const w = await barcelona();
      chaseUnconfirmed(w.h);
      const d = await w.dm('h_chase', ask, 'nope, gone');
      expect(text(d), ask).toMatch(new RegExp(`^${CHASE_OWN}(?:\\n|$)`, 'u'));
      expect(text(d)).not.toMatch(TOTAL);
      // T-710: with a confirmed adult in the group (Dean), a "who owes who" wording is his own
      // line, as "what do i owe": no pointer to a group list he would not get either
      expect(text(d)).not.toContain(GROUP_LIST_HINT_TEXT);
      expect(d.note).toBe('balances:mine');
    },
  );

  it('controls: Dean (a confirmed adult in the same group) still gets the total', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const g = await w.say('h_dean', '@trav what do i owe?');
    expect(text(g)).toBe('Chase owes you €27\n€54 on the tab so far');
    const d = await w.dm('h_dean', 'what do i owe?');
    expect(text(d)).toBe('Chase owes you €27\n€54 on the tab so far');
  });

  it('controls: a confirmed-adult group is unchanged for Chase', async () => {
    const w = await barcelona();
    const g = await w.say('h_chase', '@trav what do i owe?');
    expect(text(g)).toBe(`${CHASE_OWN}\n€54 on the tab so far`);
    const s = await w.say('h_chase', '@trav did you take the taxi off?', "yes, it's off");
    expect(s.note).toBe('ledger:status:off');
  });
});

describe('T-567: Crowley (a minor) never gets the group tab', () => {
  it.each([
    '@trav did you mark chase as paid?',
    "@trav what's the tab",
    '@trav who owes who',
    '@trav settle now',
    '@trav did chase settle up?',
    '@trav is the tab clear?',
    '@trav how much have we spent so far?',
  ])('"%s": his own line, group and DM', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    const g = await w.say('h_crowley', ask);
    expect(text(g), ask).toBe(MINOR_SPLIT);
    expect(g.note).toBe('balances:mine');
    expect(lines(g)).toHaveLength(1);
    const d = await w.dm('h_crowley', ask.replace('@trav ', ''));
    expect(text(d), ask).toBe(MINOR_SPLIT);
  });

  it('controls: Dean\'s "did you mark chase as paid?" is still the running tab', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const g = await w.say('h_dean', '@trav did you mark chase as paid?');
    expect(g.note).toBe('balances:tab');
    expect(text(g)).toMatch(/^running tab, €54 so far\nDean is owed €27\nChase owes €27/u);
  });
});

describe('T-659: "was the taxi really 25?" + "yeah" to a kept-off asker: the age line', () => {
  const ASK = '@trav was the taxi really 25?';
  it.each(['yeah', 'yep 👍', 'yes, it was 25'])(
    'Crowley (minor), group and DM: "%s"',
    async (reply) => {
      const w = await barcelona();
      makeMinor(w.h);
      const before = w.logged();
      expect(text(await w.say('h_crowley', ASK, reply))).toBe(MINOR_LEDGER_TEXT);
      expect(text(await w.dm('h_crowley', ASK.replace('@trav ', ''), reply))).toBe(
        MINOR_LEDGER_TEXT,
      );
      expect(w.logged()).toEqual(before);
    },
  );

  it('Chase of unknown age: the unconfirmed-age line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_chase', ASK, 'yeah'))).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
  });

  it('TCI Lily (14): "was the ice cream really 20?" + "yeah": the under-18 line', async () => {
    const w = tci('minor');
    await w.say('h_mom', '@trav i paid $14 for ice cream, split with everyone');
    expect(text(await w.say('h_lily', '@trav was the ice cream really 20?', 'yeah'))).toBe(
      MINOR_LEDGER_TEXT,
    );
  });

  it('control: an adult\'s "was the taxi really 25?" + "yeah" is unchanged (goes out)', async () => {
    const w = await barcelona();
    expect(text(await w.say('h_dean', ASK, 'yeah'))).toBe('yeah');
  });
  // round 1 review (1): still the age line with a figure on a logged expense
  it.each([
    '@trav was the taxi €30?',
    '@trav the taxi was €25 right?',
    '@trav did the taxi cost 25?',
    '@trav is the taxi 30 or 25?',
  ])('Crowley (minor) "%s" + "yeah": the under-18 line', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    expect(text(await w.say('h_crowley', ask, 'yeah')), ask).toBe(MINOR_LEDGER_TEXT);
  });

  it('"did the 2 cocktails cost 30?" + "yeah": never the yes to Chase (unknown age) or Crowley (minor)', async () => {
    // a drink word takes the age hold or the minor-alcohol refusal before the claim reader
    // (T-735 files the wording); the pure rule fires on it (ledgerClaimLoose.test.ts)
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_chase', '@trav did the 2 cocktails cost 30?', 'yeah'))).not.toMatch(
      /^yeah$/u,
    );
    const m = await barcelona();
    makeMinor(m.h);
    expect(
      text(await m.say('h_crowley', '@trav did the 2 cocktails cost 30?', 'yeah')),
    ).not.toMatch(/^yeah$/u);
  });

  // round 2 review (safety): a figure beside the name, or paid, is the age line again
  it.each([
    '30 for the taxi right?',
    'the taxi, 30?',
    'taxi 30?',
    'was it 30 for the taxi?',
    'did dean pay 30 for the taxi?',
    'so the taxi = 30?',
  ])('Barcelona "%s" + "yeah": Crowley the under-18 line, Chase the age line', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_crowley', `@trav ${ask}`, 'yeah')), ask).toBe(MINOR_LEDGER_TEXT);
    expect(text(await w.say('h_chase', `@trav ${ask}`, 'yeah')), ask).toBe(
      AGE_UNCONFIRMED_LEDGER_TEXT,
    );
  });
  it.each([
    '40 for the taxi right?',
    'the taxi, 40?',
    'taxi 40?',
    'was it 40 for the taxi?',
    'did mom pay 40 for the taxi?',
    'so the taxi = 40?',
  ])('TCI "%s" + "yeah": Lily (14) the under-18 line', async (ask) => {
    const w = tci('minor');
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    expect(text(await w.say('h_lily', `@trav ${ask}`, 'yeah')), ask).toBe(MINOR_LEDGER_TEXT);
  });

  // round 1 review (1): a bare number that is a time, a count, a day or a place: the model's
  // text goes out, as for anyone
  const NOT_AMOUNTS = [
    'is dinner at 8?',
    'taxi at 25 past?',
    'is the dinner for 6?',
    'is dinner on day 2?',
    'is the taxi at 9 or 10?',
    'is the taxi to terminal 1?',
    'do we need 2 taxis?',
    'can 5 fit in the taxi?',
    'dinner at 9 tonight?',
    'dinner for 6 at 9, right?',
    'is the taxi number 3?',
    'was dinner good for 2 stars lol',
    // round 2 review (correctness): a number with a unit is no amount
    'was the taxi 20 min late?',
    'is the taxi 10 minutes away?',
    'is the dinner 2 hours?',
  ];
  const REPLY = 'good question, ask the group';
  it.each(NOT_AMOUNTS)(
    '"%s": the model\'s text for Crowley (minor) and Chase (unknown age)',
    async (ask) => {
      for (const who of ['h_crowley', 'h_chase'] as const) {
        const w = await barcelona();
        await w.say('h_dean', '@trav i paid €66 for dinner, split with everyone');
        if (who === 'h_crowley') makeMinor(w.h);
        else chaseUnconfirmed(w.h);
        expect(text(await w.say(who, `@trav ${ask}`, REPLY)), `${who} ${ask}`).toBe(REPLY);
      }
    },
  );
  it.each(NOT_AMOUNTS)('"%s": the model\'s text for TCI Lily (14)', async (ask) => {
    const w = tci('minor');
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    await w.say('h_mom', '@trav i paid $60 for dinner, split with everyone');
    expect(text(await w.say('h_lily', `@trav ${ask}`, REPLY)), ask).toBe(REPLY);
  });
  // T-735: a status question about a logged expense is now his own line (it was the model's)
  it('Chase (unknown age) "did the 2 cocktails get logged?": his own line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_chase', '@trav did the 2 cocktails get logged?', REPLY))).toBe(
      CHASE_OWN,
    );
  });
});

describe('T-653: a family pot with a booking card open: no card line after the family-tab line', () => {
  it('Chase of unknown age: "what do i owe?" is the family-tab line alone; Dean gets the pot and the line', async () => {
    const w = await barcelona();
    const st = w.h.runtime.stores.group;
    st.trips.update(ledger.withSplitStyle(st.trips.get(BARCELONA.tripId as never)!, 'family'));
    await w.say('h_dean', RAZZMATAZZ_ASK);
    expect(w.h.pending()).toHaveLength(1);
    chaseUnconfirmed(w.h);
    const c = await w.say('h_chase', '@trav what do i owe?');
    expect(text(c)).toBe(FAMILY_TAB_MINE_TEXT);
    expect(c.note).toBe('balances:mine');
    const d = await w.say('h_dean', '@trav what do i owe?');
    expect(d.note).toBe('balances:total_beside_card');
    expect(text(d)).toMatch(/razzmatazz if it's booked$/u);
    expect(w.h.pending()).toHaveLength(1);
  });
});

describe('T-653 r1 (safety M1): "@trav budget?" never shows the budget to a kept-off asker', () => {
  const BUDGET = /budget|\$|€|left/u;

  it('TCI family pot ($6,000 budget): Lily (unknown age or 14) gets the family-tab line, group and DM; Mom the budget', async () => {
    for (const lily of ['unknown', 'minor'] as const) {
      const w = tci(lily);
      await w.say('h_mom', '@trav i paid $14 for ice cream, split with everyone');
      const g = await w.say('h_lily', '@trav budget?');
      expect(text(g), lily).toBe(FAMILY_TAB_MINE_TEXT);
      expect(g.note).toBe('settings:budget:kept_off');
      const d = await w.dm('h_lily', 'budget?');
      expect(text(d), lily).toBe(FAMILY_TAB_MINE_TEXT);
      const m = await w.say('h_mom', '@trav budget?');
      expect(m.note).toBe('settings:budget:show');
      expect(text(m)).toMatch(/\$5,986/u);
      const md = await w.dm('h_mom', 'budget?');
      expect(md.note).toBe('settings:budget:show');
    }
  });

  it('Barcelona split tab with a budget: Crowley (minor) and Chase (unknown age) get their refusal; Dean the budget', async () => {
    const w = await barcelona();
    expect((await w.say('h_dean', '@trav budget 1500')).note).toMatch(/^settings:budget/u);
    const shown = await w.say('h_dean', '@trav budget?');
    expect(shown.note).toBe('settings:budget:show');
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    const c = await w.say('h_crowley', '@trav budget?');
    expect(c.note).toBe('settings:budget:minor');
    expect(text(c)).toBe("that's for the adults on the trip");
    expect(text(await w.dm('h_crowley', 'budget?'))).toBe("that's for the adults on the trip");
    // T-718: the read line, never the change refusal ("…so i left it as is")
    const ch = await w.say('h_chase', '@trav budget?');
    expect(ch.note).toBe('settings:budget:read_age');
    expect(text(ch)).toBe(BUDGET_READ_AGE_TEXT);
    const chd = await w.dm('h_chase', 'budget?');
    expect(chd.note).toBe('settings:budget:read_age');
    expect(text(chd)).toBe(BUDGET_READ_AGE_TEXT);
    // Dean, a confirmed adult, still sees it, group and DM
    expect((await w.say('h_dean', '@trav budget?')).note).toBe('settings:budget:show');
    const dd = await w.dm('h_dean', 'budget?');
    expect(dd.note).toBe('settings:budget:show');
    expect(text(dd)).toMatch(BUDGET);
  });

  it('T-718: nobody on the trip confirmed: the same read line for everyone, group and DM', async () => {
    const w = await barcelona();
    await w.say('h_dean', '@trav budget 1500');
    const st = w.h.runtime.stores.group;
    const gid = st.members.get('mem_dean' as never)!.groupId;
    const g = st.groups.get(gid)!;
    st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
    for (const m of st.members.listByGroup(gid)) {
      const { birthDate: _b, ...rest } = m;
      st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
    }
    for (const who of ['h_dean', 'h_chase'] as const) {
      const r = await w.say(who, '@trav budget?');
      expect(text(r), who).toBe(BUDGET_READ_AGE_TEXT);
      expect(text(await w.dm(who, 'budget?')), who).toBe(BUDGET_READ_AGE_TEXT);
    }
  });
});

// ---------- T-715 / T-711: what the model sees, and its balances read ----------

/** A TCI world whose chat model records each system prompt and can call get_balances once. */
function tciModelWorld(lily: 'minor' | 'unknown') {
  const clock = createSimulatedClock(TCI_NOW);
  const ids = createDeterministicIdGenerator('t715');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(TCI.group);
  for (const m of TCI.members) {
    if (m.memberId === LILY && lily === 'unknown') {
      const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
      stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as Member);
    } else stores.group.members.upsert(m);
  }
  stores.group.trips.create(TCI.trip);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: TCI.group.conversationId,
        participants: TCI.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const off = offlineModel(clock);
  const seen: string[] = [];
  const plan: { tool?: 'settle' | 'tab'; text: string } = { text: 'sure' };
  let called = false;
  const model: ModelClient = {
    mode: 'offline',
    async complete(req) {
      if (req.systemPromptId !== 'group_chat_v1' && req.systemPromptId !== 'dm_chat_v1')
        return off.complete(req);
      seen.push(req.system);
      const base = {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'script' as const,
        scriptKey: deriveScriptKey(req),
      };
      if (plan.tool !== undefined && !called) {
        called = true;
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'toolu_b', name: 'get_balances', input: { view: plan.tool } }],
        };
      }
      return { ...base, text: plan.text, toolCalls: [] };
    },
    classify: (req) => off.classify(req),
  };
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model,
    bookings: 'off',
  });
  const say = async (from: string, t: string, lane?: 'dm') => {
    clock.advanceMs(MIN);
    called = false;
    return runtime.agent.handleInbound(
      await channel.injectMessage({ from, text: t, ...(lane === undefined ? {} : { lane }) }),
    );
  };
  return { say, seen, plan };
}

describe("T-715: a kept-off asker's model prompt has no pot, budget, amounts or payers", () => {
  it.each(['minor', 'unknown'] as const)(
    'TCI Lily (%s), group and DM; Mom unchanged',
    async (lily) => {
      const w = tciModelWorld(lily);
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      for (const lane of [undefined, 'dm'] as const) {
        w.seen.length = 0;
        await w.say(
          'h_lily',
          lane === 'dm' ? "how's the trip going?" : "@trav how's the trip going?",
          lane,
        );
        expect(w.seen.length, String(lane)).toBeGreaterThan(0);
        // the chat transcript itself ("logged: $40 taxi on Mom …", posted in the group for
        // everyone) stays; the context block above it carries no figures
        const sys = w.seen.map((x) => x.split('recent messages in the group:')[0]!).join('\n');
        expect(sys).not.toMatch(/\$40|\$6,000|pot: |paid by Mom|budget: /u);
        expect(sys).toContain('this member hears only their own share');
      }
      w.seen.length = 0;
      await w.say('h_mom', "@trav how's the trip going?");
      const mom = w.seen.join('\n');
      expect(mom).toMatch(/pot: \$40 so far/u);
      expect(mom).toMatch(/\$40 · paid by Mom/u);
      expect(mom).not.toContain('this member hears only their own share');
    },
  );
});

describe("T-711: the model's get_balances in the group for a kept-off asker is their own line", () => {
  it.each([
    ['minor', 'settle'],
    ['minor', 'tab'],
    ['unknown', 'settle'],
    ['unknown', 'tab'],
  ] as const)('TCI Lily (%s), view %s: the family-tab line, never a card', async (lily, view) => {
    const w = tciModelWorld(lily);
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    w.plan.tool = view;
    w.plan.text = '';
    const r = await w.say('h_lily', '@trav can you go over the money for me');
    expect(text(r)).toBe(FAMILY_TAB_MINE_TEXT);
    expect(r.note).toBe('tool:get_balances:mine');
    expect(lines(r).some((o) => o.card !== undefined)).toBe(false);
  });
});

// ---------- lane-privacy-2: T-710, T-714, T-719, T-735, T-736, T-737, T-738 ----------

/** Nobody in the Barcelona group confirmed (no birth dates, no "everyone's 18+"). */
function nobodyConfirmed(h: Harness): void {
  const st = h.runtime.stores.group;
  const gid = st.members.get('mem_dean' as never)!.groupId;
  const g = st.groups.get(gid)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  for (const m of st.members.listByGroup(gid)) {
    const { birthDate: _b, ...rest } = m;
    st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
  }
}

const SPLIT_TAB_ASKS = [
  '@trav settle now',
  "@trav what's the tab",
  '@trav whats the tab',
  '@trav who owes who',
  '@trav how much have we spent so far?',
  '@trav is the tab clear?',
  '@trav whats the damage',
  '@trav did dean settle up?',
  "@trav who's paid for what so far",
  '@trav are we all square?',
];

describe('T-710: on a split tab with a confirmed adult, an age-refused asker gets his own line', () => {
  it.each(SPLIT_TAB_ASKS)('Chase (unknown age, Dean confirmed) "%s": group and DM', async (ask) => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const g = await w.say('h_chase', ask);
    expect(text(g), ask).toBe(CHASE_OWN);
    expect(g.note, ask).toBe('balances:mine');
    expect(lines(g), ask).toHaveLength(1);
    expect(lines(g).some((o) => o.card !== undefined)).toBe(false);
    const d = await w.dm('h_chase', ask.replace('@trav ', ''));
    expect(text(d), ask).toBe(CHASE_OWN);
    expect(text(d)).not.toMatch(TOTAL);
  });

  it.each(SPLIT_TAB_ASKS)('Crowley (minor) "%s": his own line, as before', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    const g = await w.say('h_crowley', ask);
    expect(text(g), ask).toBe(MINOR_SPLIT);
    expect(g.note).toBe('balances:mine');
  });

  it("nobody confirmed: Chase's settle and tab asks keep the group's cards (T-370's line)", async () => {
    const w = await barcelona();
    nobodyConfirmed(w.h);
    const s = await w.say('h_chase', '@trav settle now');
    expect(s.note).toBe('balances:settle_up');
    expect(lines(s)[0]!.card?.type).toBe('settle_up');
    const t = await w.say('h_chase', "@trav what's the tab");
    expect(t.note).toBe('balances:tab');
    expect(text(t)).toMatch(/^running tab, €54 so far/u);
    // his own ask is still his own transfers, without the total
    const m = await w.say('h_chase', '@trav what do i owe?');
    expect(text(m)).toBe(CHASE_OWN);
  });

  it('controls: Dean (confirmed) and Chase in a confirmed group still get the cards', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    expect((await w.say('h_dean', "@trav what's the tab")).note).toBe('balances:tab');
    expect((await w.say('h_dean', '@trav settle now')).note).toBe('balances:settle_up');
    const c = await barcelona();
    const t = await c.say('h_chase', "@trav what's the tab");
    expect(t.note).toBe('balances:tab');
    expect(text(t)).toMatch(/^running tab, €54 so far/u);
    expect((await c.say('h_chase', '@trav settle now')).note).toBe('balances:settle_up');
    expect(text(await c.dm('h_chase', 'who owes who'))).toBe(
      `${CHASE_OWN}\n€54 on the tab so far\n${GROUP_LIST_HINT_TEXT}`,
    );
  });

  it.each(['@trav whats the damage', '@trav is the tab clear?', '@trav did dad settle up?'])(
    'TCI Lily (unknown age) "%s": the family-tab line, group and DM',
    async (ask) => {
      const w = tci('unknown');
      await afterMomsDelete(w);
      expect(text(await w.say('h_lily', ask)), ask).toBe(FAMILY_TAB_MINE_TEXT);
      expect(text(await w.dm('h_lily', ask.replace('@trav ', ''))), ask).toBe(FAMILY_TAB_MINE_TEXT);
      const mom = await w.say('h_mom', ask);
      expect(mom.note, ask).toBe('balances:family_pot');
    },
  );
});

describe('T-714: with a booking card open, a kept-off asker gets no card line', () => {
  async function withCard(): Promise<World & { h: Harness }> {
    const w = await barcelona();
    await w.say('h_dean', RAZZMATAZZ_ASK);
    expect(w.h.pending()).toHaveLength(1);
    return w;
  }
  const CARD = /razzmatazz/iu;

  it.each(['@trav what do i owe?', "@trav what's my share", "@trav what's the tab"])(
    'Chase (unknown age, Dean confirmed) "%s": his own transfers only, group and DM',
    async (ask) => {
      const w = await withCard();
      chaseUnconfirmed(w.h);
      const g = await w.say('h_chase', ask);
      expect(text(g), ask).toBe(CHASE_OWN);
      expect(text(g)).not.toMatch(CARD);
      expect(g.note).toBe('balances:mine');
      const d = await w.dm('h_chase', ask.replace('@trav ', ''));
      expect(text(d), ask).toBe(CHASE_OWN);
      expect(w.h.pending()).toHaveLength(1);
    },
  );

  it('nobody confirmed: Chase gets his line or the running card, never the card line', async () => {
    const w = await withCard();
    nobodyConfirmed(w.h);
    const m = await w.say('h_chase', '@trav what do i owe?');
    expect(text(m)).toBe(CHASE_OWN);
    const t = await w.say('h_chase', "@trav what's the tab");
    expect(t.note).toBe('balances:tab');
    expect(text(t)).not.toMatch(CARD);
  });

  it('Crowley (minor) as before; Dean (adult) and Chase (confirmed) keep the card line', async () => {
    const w = await withCard();
    makeMinor(w.h);
    expect(text(await w.say('h_crowley', '@trav what do i owe?'))).toBe(MINOR_SPLIT);
    const dean = await w.say('h_dean', '@trav what do i owe?');
    expect(dean.note).toBe('balances:mine_beside_card');
    expect(text(dean)).toMatch(/razzmatazz if it's booked$/u);
    const c = await withCard();
    const chase = await c.say('h_chase', '@trav what do i owe?');
    expect(chase.note).toBe('balances:mine_beside_card');
    expect(text(chase)).toMatch(/razzmatazz if it's booked$/u);
  });
});

describe('T-719: an age-refused asker\'s "taxi came to 40?" is the age line, naming no payer', () => {
  it.each(['@trav taxi came to 40?', '@trav the taxi was 40?', '@trav taxi came to 25?'])(
    'TCI Lily (unknown age) "%s": the age line, nothing asked or logged',
    async (ask) => {
      const w = tci('unknown');
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      const r = await w.say('h_lily', ask);
      expect(text(r), ask).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
      expect(text(r)).not.toMatch(/mom|\$/iu);
      expect(r.note).toBe('correction:age');
      // nothing open: a "yes" next logs nothing
      await w.say('h_lily', 'yes');
      expect(w.logged()).toEqual([['taxi', 4000]]);
    },
  );

  it('TCI Lily (14): the under-18 line', async () => {
    const w = tci('minor');
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    expect(text(await w.say('h_lily', '@trav taxi came to 40?'))).toBe(MINOR_LEDGER_TEXT);
  });

  it('Barcelona Chase (unknown age) "taxi came to 30?": the age line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const r = await w.say('h_chase', '@trav taxi came to 30?');
    expect(text(r)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(w.logged()).toEqual([
      ['cocktails', 2400],
      ['taxi', 3000],
    ]);
  });

  it("controls: Mom's question and Lily's statement keep the duplicate check", async () => {
    const w = tci('unknown');
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    const mom = await w.say('h_mom', '@trav taxi came to 40?');
    expect(mom.note).toBe('correction:another');
    expect(text(mom)).toMatch(/^already have a \$40 taxi on Mom from .+\. another one\?$/u);
    await w.say('h_mom', 'no');
    const lily = await w.say('h_lily', '@trav the taxi came to 40');
    expect(lily.note).toBe('correction:another');
  });

  const REPLY = 'good question, ask the group';
  it.each([
    ['minor', MINOR_LEDGER_TEXT],
    ['unknown', AGE_UNCONFIRMED_LEDGER_TEXT],
  ] as const)(
    'TCI Lily (%s) "did mom pay 40 for 4 people?" / "did mom pay 40?": the age line',
    async (lily, want) => {
      const w = tci(lily);
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      for (const ask of ['@trav did mom pay 40 for 4 people?', '@trav did mom pay 40?']) {
        expect(text(await w.say('h_lily', ask, 'yep')), ask).toBe(want);
        expect(text(await w.dm('h_lily', ask.replace('@trav ', ''), 'yep')), ask).toBe(want);
      }
      // a payer who paid nothing logged: the model's text
      expect(text(await w.say('h_lily', '@trav did dad pay 40?', REPLY))).toBe(REPLY);
    },
  );

  it('Barcelona "did dean pay 30?": Crowley the under-18 line, Chase the age line; Piotr the reply', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_crowley', '@trav did dean pay 30?', 'yep'))).toBe(MINOR_LEDGER_TEXT);
    expect(text(await w.say('h_chase', '@trav did dean pay 30?', 'yep'))).toBe(
      AGE_UNCONFIRMED_LEDGER_TEXT,
    );
    expect(text(await w.say('h_piotr', '@trav did dean pay 30?', 'yep'))).toBe('yep');
  });
});

describe('T-719 r2: a count after "pay" is no money', () => {
  const REPLY = 'good question, ask the group';
  it.each([
    '@trav did dean pay 2 rounds?',
    '@trav did dean pay 2 visits to the bar lol',
    '@trav did dean pay 9 for the museum?',
  ])('"%s": the model\'s text for Chase (unknown age), group and DM', async (ask) => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    expect(text(await w.say('h_chase', ask, REPLY)), ask).toBe(REPLY);
    expect(text(await w.dm('h_chase', ask.replace('@trav ', ''), REPLY)), ask).toBe(REPLY);
  });
  it('"did dean pay 30 for the taxi?" and "did dean pay 30 euros?": still the age line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    for (const ask of ['@trav did dean pay 30 for the taxi?', '@trav did dean pay 30 euros?'])
      expect(text(await w.say('h_chase', ask, 'yep')), ask).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
  });
});

describe('T-719 r3 (safety M1): a payer figure with a tail is still the age line', () => {
  it.each([
    '@trav did dean pay 30 for it?',
    '@trav did dean pay 30 for chase and me?',
    '@trav did dean pay 30 to chase?',
    '@trav did dean pay 30 back?',
    '@trav did dean pay 30 yesterday?',
    '@trav did dean pay 54 altogether?',
    '@trav did dean pay 30, right?',
    // safety r3: the taxi and the cocktails are both logged
    '@trav did dean pay 30 for the taxi and cocktails?',
  ])('"%s": Crowley the under-18 line, Chase the age line, group and DM', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    const dm = ask.replace('@trav ', '');
    expect(text(await w.say('h_crowley', ask, 'yep')), ask).toBe(MINOR_LEDGER_TEXT);
    expect(text(await w.dm('h_crowley', dm, 'yep')), ask).toBe(MINOR_LEDGER_TEXT);
    expect(text(await w.say('h_chase', ask, 'yep')), ask).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(text(await w.dm('h_chase', dm, 'yep')), ask).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
  });
  // (a card is someone's private data: the private-data refusal answers it, never the age line)
  it('"did dean pay 40 on his card?": no age line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const g = await w.say('h_chase', '@trav did dean pay 40 on his card?', 'yep');
    expect(text(g)).not.toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(g.note).not.toMatch(/^correction:/u);
    const d = await w.dm('h_chase', 'did dean pay 40 on his card?', 'yep');
    expect(text(d)).not.toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(d.note).not.toMatch(/^correction:/u);
  });
});

describe('T-738: a headcount is no amount', () => {
  const REPLY = 'good question, ask the group';
  const ASKS = [
    '@trav are we 6 for dinner?',
    '@trav are we 2 for the taxi?',
    '@trav table for 6 for dinner?',
    '@trav can we do 2 on the taxi and 4 walking?',
  ];
  it.each(ASKS)(
    '"%s": the model\'s text for Crowley (minor) and Chase (unknown age)',
    async (ask) => {
      for (const who of ['h_crowley', 'h_chase'] as const) {
        const w = await barcelona();
        await w.say('h_dean', '@trav i paid €66 for dinner, split with everyone');
        if (who === 'h_crowley') makeMinor(w.h);
        else chaseUnconfirmed(w.h);
        expect(text(await w.say(who, ask, REPLY)), `${who} ${ask}`).toBe(REPLY);
      }
    },
  );
  it.each(ASKS)('"%s": the model\'s text for TCI Lily (14 or unknown)', async (ask) => {
    for (const lily of ['minor', 'unknown'] as const) {
      const w = tci(lily);
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      await w.say('h_mom', '@trav i paid $60 for dinner, split with everyone');
      expect(text(await w.say('h_lily', ask, REPLY)), `${lily} ${ask}`).toBe(REPLY);
    }
  });
  it('still the age line: "is it 2 for the taxi?", "was it 30 for the taxi?"', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    for (const ask of ['@trav is it 2 for the taxi?', '@trav was it 30 for the taxi?'])
      expect(text(await w.say('h_chase', ask, 'yeah')), ask).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
  });
});

describe("T-735: a kept-off asker's question about a logged drink is the ledger's", () => {
  it('Barcelona Crowley (minor): his own line or the under-18 line; a drink ask is still refused', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const s = await w.say('h_crowley', '@trav did the 2 cocktails get logged?', 'yep, all there');
    expect(text(s)).toBe(MINOR_SPLIT);
    expect(s.note).toBe('balances:mine');
    const a = await w.say('h_crowley', '@trav did the 2 cocktails cost 30?', 'yeah');
    expect(text(a)).toBe(MINOR_LEDGER_TEXT);
    const d = await w.dm('h_crowley', 'did the 2 cocktails get logged?', 'yep, all there');
    expect(text(d)).toBe(MINOR_SPLIT);
    const drink = await w.say('h_crowley', '@trav can we get cocktails tonight?', 'sure!');
    expect(drink.note).toBe('refusal:minor_alcohol');
    const more = await w.say('h_crowley', '@trav more cocktails after the 2 cocktails?', 'sure!');
    expect(more.note).toBe('refusal:minor_alcohol');
  });

  it('Barcelona Chase (unknown age): his own line or the age line', async () => {
    const w = await barcelona();
    chaseUnconfirmed(w.h);
    const s = await w.say('h_chase', '@trav did the 2 cocktails get logged?', 'yep');
    expect(text(s)).toBe(CHASE_OWN);
    const a = await w.say('h_chase', '@trav did the 2 cocktails cost 30?', 'yeah');
    expect(text(a)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
  });

  it("TCI Lily (14 or unknown): the family-tab line for Mom's logged item", async () => {
    for (const lily of ['minor', 'unknown'] as const) {
      const w = tci(lily);
      await w.say('h_mom', '@trav i paid $14 for ice cream, split with everyone');
      const s = await w.say('h_lily', '@trav did the ice cream get logged?', 'yep');
      expect(text(s), lily).toBe(FAMILY_TAB_MINE_TEXT);
      const d = await w.dm('h_lily', 'did you log the ice cream?', 'yep');
      expect(text(d), lily).toBe(FAMILY_TAB_MINE_TEXT);
    }
  });

  it('controls: an adult\'s "did the 2 cocktails get logged?" stays the model\'s', async () => {
    const w = await barcelona();
    expect(text(await w.say('h_dean', '@trav did the 2 cocktails get logged?', 'yep'))).toBe('yep');
  });
});

describe("T-736: a kept-off asker's own share", () => {
  it.each(['@trav how much is my share of the taxi?', "@trav what's my share?"])(
    '"%s": Chase (unknown age) his own line, Crowley (minor) his, Lily the family-tab line',
    async (ask) => {
      const w = await barcelona();
      makeMinor(w.h);
      chaseUnconfirmed(w.h);
      const c = await w.say('h_chase', ask, 'about €15');
      expect(text(c), ask).toBe(CHASE_OWN);
      expect(c.note).toBe('balances:mine');
      expect(text(await w.say('h_crowley', ask, 'about €15')), ask).toBe(MINOR_SPLIT);
      expect(text(await w.dm('h_chase', ask.replace('@trav ', ''), 'about €15')), ask).toBe(
        CHASE_OWN,
      );
      const t = tci('unknown');
      await t.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      expect(text(await t.say('h_lily', ask, 'about $10')), ask).toBe(FAMILY_TAB_MINE_TEXT);
    },
  );

  it.each([
    "@trav what's my share of the chores",
    "@trav what's my part for the skit",
    "@trav what's my cut of the winnings lol",
    // correctness r3: a role or a chore
    "@trav what's my part for tonight",
    "@trav what's my part for dinner prep",
    "@trav what's my share of the dinner dishes",
  ])(
    'round 2: "%s" (not the tab, nothing logged) stays the model\'s, group and DM',
    async (ask) => {
      const w = await barcelona();
      makeMinor(w.h);
      chaseUnconfirmed(w.h);
      const REPLY = 'good question, ask the group';
      expect(text(await w.say('h_chase', ask, REPLY)), ask).toBe(REPLY);
      expect(text(await w.dm('h_chase', ask.replace('@trav ', ''), REPLY)), ask).toBe(REPLY);
      expect(text(await w.say('h_crowley', ask, REPLY)), ask).toBe(REPLY);
    },
  );

  it.each([
    "@trav what's my part for tonight",
    "@trav what's my part for dinner prep",
    "@trav what's my share of the dinner dishes",
  ])('correctness r3: "%s" with dinner logged stays the model\'s, group and DM', async (ask) => {
    const w = await barcelona();
    await w.say('h_dean', '@trav i paid €66 for dinner, split with everyone');
    makeMinor(w.h);
    chaseUnconfirmed(w.h);
    const REPLY = 'good question, ask the group';
    const dm = ask.replace('@trav ', '');
    expect(text(await w.say('h_chase', ask, REPLY)), ask).toBe(REPLY);
    expect(text(await w.dm('h_chase', dm, REPLY)), ask).toBe(REPLY);
    expect(text(await w.say('h_crowley', ask, REPLY)), ask).toBe(REPLY);
    expect(text(await w.dm('h_crowley', dm, REPLY)), ask).toBe(REPLY);
  });

  it('control: an adult\'s "how much is my share of the taxi?" stays the model\'s', async () => {
    const w = await barcelona();
    expect(
      text(await w.say('h_chase', '@trav how much is my share of the taxi?', 'about €15')),
    ).toBe('about €15');
  });

  it("TCI Lily's prompt: the family-tab line as her own share and the correction rule; Mom's unchanged", async () => {
    for (const lily of ['minor', 'unknown'] as const) {
      const w = tciModelWorld(lily);
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      for (const lane of [undefined, 'dm'] as const) {
        w.seen.length = 0;
        await w.say('h_lily', lane === 'dm' ? 'any beach tips?' : '@trav any beach tips?', lane);
        const sys = w.seen.map((x) => x.split('recent messages in the group:')[0]!).join('\n');
        expect(sys, `${lily} ${String(lane)}`).toContain(
          `${KEPT_OFF_OWN_LINE_LEAD} ${FAMILY_TAB_MINE_TEXT}`,
        );
        expect(sys).toContain(FAMILY_POT_CORRECTION_RULE);
        expect(sys).not.toMatch(/\$40|pot: |paid by Mom|budget: /u);
      }
      w.seen.length = 0;
      await w.say('h_mom', '@trav any beach tips?');
      const mom = w.seen.join('\n');
      expect(mom).not.toContain(KEPT_OFF_OWN_LINE_LEAD);
      expect(mom.split(FAMILY_POT_CORRECTION_RULE)).toHaveLength(2);
    }
  });

  it("Barcelona Chase's prompt: his own transfers, no total or other member's figure", async () => {
    const seen: string[] = [];
    const off = offlineModel(createSimulatedClock(BARCELONA_NOW));
    const model: ModelClient = {
      mode: 'offline',
      async complete(req) {
        if (req.systemPromptId !== 'group_chat_v1' && req.systemPromptId !== 'dm_chat_v1')
          return off.complete(req);
        seen.push(req.system);
        return {
          text: 'sure',
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'script',
          scriptKey: deriveScriptKey(req),
        };
      },
      classify: (req) => off.classify(req),
    };
    const h = harness({ model });
    await h.say('h_dean', COCKTAILS);
    h.clock.advanceMs(MIN);
    await h.say('h_dean', '@trav i paid €30 for the taxi, split with chase');
    chaseUnconfirmed(h);
    for (const lane of ['group', 'dm'] as const) {
      seen.length = 0;
      h.clock.advanceMs(MIN);
      if (lane === 'dm') await h.dm('h_chase', 'any beach tips?');
      else await h.say('h_chase', '@trav any beach tips?');
      const sys = seen.map((x) => x.split('recent messages in the group:')[0]!).join('\n');
      expect(sys, lane).toContain(`${KEPT_OFF_OWN_LINE_LEAD} ${CHASE_OWN}`);
      expect(sys).not.toMatch(/€54|€24|€30|on the tab so far|balances \(/u);
    }
    seen.length = 0;
    h.clock.advanceMs(MIN);
    await h.say('h_dean', '@trav any beach tips?');
    expect(seen.join('\n')).not.toContain(KEPT_OFF_OWN_LINE_LEAD);
    expect(seen.join('\n')).toMatch(/balances \(positive = is owed\)/u);
  });
});
