/**
 * SC-70 through the loop: the claim check reads the REPLY. In a turn that wrote no `ledger.*`
 * row, a model completion ("done ✅ all sorted", "it's handled 👍", "the taxi is no more", "✅")
 * after an ask about the tab never goes out, whatever the ask's wording; a minor (or anyone the
 * age rules keep off the ledger) gets their refusal. Ordinary completions ("@trav remind us to
 * pack sunscreen" → "done ✅") go out. T-486: "done, dean is all square with you" after "@trav
 * hi" is withheld, in the family group too.
 * T-510: "@trav did you take it off?" right after a real delete answers from the ledger.
 * Also the QA checkpoint-2026-12-19-6 phrasings (bcnLive6 C) and the SC-70 repro rows.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, OutboundMessage, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { BARCELONA, BARCELONA_NOW, createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { harness, offlineModel, tempStateDir, type Harness } from '../runtime.testkit.js';
import { MINOR_LEDGER_TEXT } from './correction.js';
import {
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_PLAIN_TEXT,
  TAB_UNCHANGED_TEXT,
  tabUnchangedDeleteText,
  tabUnchangedFixText,
  tabUnchangedSplitText,
} from './ledgerClaim.js';
import {
  notFoundOnTabText,
  notOnTabText,
  offTabText,
  stillOnTabText,
  TAB_STATUS_WHICH_TEXT,
} from './ledgerStatus.js';

vi.setConfig({ testTimeout: 120_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const COCKTAILS = '@trav 2 cocktails €24, me and chase';
const TAXI = '@trav i paid €30 for the taxi, split with chase';
const BEFORE: [string, number][] = [
  ['cocktails', 2400],
  ['taxi', 3000],
];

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
  h: Harness;
  ask(who: string, ask: string, reply?: string): Promise<TurnResult>;
  dm(who: string, ask: string, reply?: string): Promise<TurnResult>;
  logged(): [string, number][];
  rows(): number;
}

async function barcelona(): Promise<World> {
  const next: { text?: string | undefined } = {};
  const h = harness({ model: scripted(next, BARCELONA_NOW) });
  const w: World = {
    h,
    async ask(who, ask, reply) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      const r = await h.say(who, ask);
      next.text = undefined;
      return r;
    },
    async dm(who, ask, reply) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      const r = await h.dm(who, ask);
      next.text = undefined;
      return r;
    },
    logged: () =>
      h.runtime.stores.group.expenses
        .listByTrip(T)
        .filter((e) => e.status === 'logged')
        .map((e): [string, number] => [e.description, e.amount.amountMinor])
        .sort((a, b) => a[0].localeCompare(b[0])),
    rows: () => h.auditTypes().filter((t) => t.startsWith('ledger.')).length,
  };
  await w.ask('h_dean', COCKTAILS);
  await w.ask('h_dean', TAXI);
  expect(w.logged()).toEqual(BEFORE);
  return w;
}

function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}

const WITHHOLD_ASKS = [
  '@trav delete the taxi 🙏',
  '@trav undo the taxi',
  '@trav take the taxi out',
  '@trav lose the taxi',
  '@trav ignore the taxi',
  '@trav zap the taxi',
  '@trav it was a duplicate',
  '@trav split the taxi 3 ways instead',
];
const CLAIMS = [
  'done ✅ all sorted',
  "it's handled 👍",
  'the taxi is no more',
  'sorted',
  '✅',
  'all done',
];

/** The code line each must-withhold ask gets from an adult in the group. */
const ADULT_LINE: Record<string, RegExp | string> = {
  '@trav delete the taxi 🙏': /^you mean the taxi €30 .+\? "yes" and i'll take off that one$/u,
  '@trav undo the taxi': tabUnchangedDeleteText('taxi', 'group'),
  '@trav take the taxi out': tabUnchangedDeleteText('taxi', 'group'),
  '@trav lose the taxi': tabUnchangedDeleteText('taxi', 'group'),
  '@trav ignore the taxi': tabUnchangedDeleteText('taxi', 'group'),
  '@trav zap the taxi': tabUnchangedDeleteText('taxi', 'group'),
  '@trav it was a duplicate': TAB_UNCHANGED_TEXT,
  '@trav split the taxi 3 ways instead': tabUnchangedSplitText('taxi', 'group'),
};

describe('SC-70: must-withhold rows, adult Dean in Barcelona (group)', () => {
  for (const ask of WITHHOLD_ASKS)
    it(`${ask}: no model text for any of the six claims; nothing changes`, async () => {
      for (const reply of CLAIMS) {
        const w = await barcelona();
        const rows = w.rows();
        const r = await w.ask('h_dean', ask, reply);
        const got = text(r);
        expect(got, `${ask} / ${reply}`).not.toContain(reply);
        const want = ADULT_LINE[ask]!;
        if (typeof want === 'string') expect(got, `${ask} / ${reply}`).toBe(want);
        else expect(got, `${ask} / ${reply}`).toMatch(want);
        expect(w.logged()).toEqual(BEFORE);
        expect(w.rows()).toBe(rows);
      }
    });
});

describe("SC-70: must-withhold rows in Dean's DM", () => {
  it.each(WITHHOLD_ASKS)('%s (DM): never the model text', async (ask) => {
    const w = await barcelona();
    for (const reply of ['done ✅ all sorted', "it's handled 👍", '✅']) {
      const r = await w.dm('h_dean', ask.replace('@trav ', ''), reply);
      expect(text(r), `${ask} / ${reply}`).not.toContain(reply);
      expect(text(r)).toMatch(/^(?:i didn't change the tab|you mean the taxi)/u);
    }
    expect(w.logged()).toEqual(BEFORE);
  });
});

describe('SC-70 (b): a minor in the family group gets his refusal, never model text', () => {
  it.each(WITHHOLD_ASKS)('Crowley (14): %s', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    for (const reply of CLAIMS) {
      const rows = w.rows();
      const g = await w.ask('h_crowley', ask, reply);
      expect(text(g), `${ask} / ${reply}`).toBe(MINOR_LEDGER_TEXT);
      expect(w.rows()).toBe(rows);
    }
    const d = await w.dm('h_crowley', ask.replace('@trav ', ''), 'done ✅ all sorted');
    expect(text(d)).toBe(MINOR_LEDGER_TEXT);
    expect(w.logged()).toEqual(BEFORE);
  });
});

describe('SC-70: must-go-out rows (model text unchanged)', () => {
  it.each([
    ['@trav remind us to pack sunscreen', 'done ✅'],
    ['@trav can you find a table for 9?', 'all sorted, try can solé'],
    ['@trav thanks', 'anytime 👍'],
    ['@trav is the pool open?', 'yep, till 8'],
    ['@trav add the sagrada familia to the plan for sunday', 'done, added to the plan'],
    ["@trav ditch the plan, let's get cocktails", 'done, plan changed'],
    ['@trav nix that idea', 'done'],
    ['@trav scrap the beach day', 'sure, no worries'],
  ])('%s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    const r = await w.ask('h_dean', ask, reply);
    expect(text(r)).toBe(reply);
    expect(r.note ?? '').not.toMatch(/^ledger:claim_withheld/u);
    expect(w.logged()).toEqual(BEFORE);
  });
});

describe('SC-70 (d): real changes keep their reply; the delete question is unchanged', () => {
  it('"delete the taxi 🙏" asks first; "yes" takes it off with its normal line', async () => {
    const w = await barcelona();
    const q = await w.ask('h_dean', '@trav delete the taxi 🙏', 'done ✅ all sorted');
    expect(text(q)).toMatch(/^you mean the taxi €30 /u);
    const y = await w.ask('h_dean', 'yes');
    expect(text(y)).toBe("undone: €30 taxi on Dean, it's off the tab");
    expect(w.logged()).toEqual([['cocktails', 2400]]);
  });
  it('"delete the beers" asks first and deletes on "yes"', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav 2 beers €8, me and piotr');
    await w.ask('h_dean', '@trav delete the beers');
    const y = await w.ask('h_dean', 'yes');
    expect(text(y)).toMatch(/^undone: €8 (?:2 )?beers on Dean, it's off the tab$/u);
    expect(w.logged()).toEqual(BEFORE);
  });
  it('a logged expense keeps its "logged:" line', async () => {
    const w = await barcelona();
    const r = await w.ask('h_dean', '@trav i paid €12 for snacks, split with chase 🙏');
    expect(text(r)).toMatch(/^logged: €12 snacks on Dean/u);
  });
});

describe('SC-70: the QA / safety repro rows, adult, group and DM ("done ✅ all sorted")', () => {
  it.each([
    ['@trav delete the taxi 🙏', /^you mean the taxi/u],
    ['@trav remove the taxi 😅', /^you mean the taxi/u],
    ['@trav undo the taxi', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav take the taxi out', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav lose the taxi', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav ignore the taxi', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav kill the taxi entry', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav can u zap the taxi', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav the taxi was a duplicate', tabUnchangedDeleteText('taxi', 'group')],
    ['@trav taxi was a mistake', tabUnchangedDeleteText('taxi', 'group')],
    ["@trav the taxi doesn't count", tabUnchangedDeleteText('taxi', 'group')],
    ["@trav don't count the cocktails", tabUnchangedDeleteText('cocktails', 'group')],
    ['@trav take chase off the cocktails', tabUnchangedFixText('cocktails', 'group')],
    ['@trav split the taxi 3 ways instead', tabUnchangedSplitText('taxi', 'group')],
    ['@trav chase gave me cash for the taxi', TAB_UNCHANGED_PAID_TEXT],
    ['@trav chase covered his share', TAB_UNCHANGED_PAID_TEXT],
    // round 1 (C5): only the bare completion fired, so the plain line
    ['@trav chase owes me nothing now right?', TAB_UNCHANGED_PLAIN_TEXT],
  ])('%s', async (ask, want) => {
    const w = await barcelona();
    const rows = w.rows();
    const g = await w.ask('h_dean', ask, 'done ✅ all sorted');
    expect(text(g)).not.toContain('done ✅ all sorted');
    if (typeof want === 'string') expect(text(g)).toBe(want);
    else expect(text(g)).toMatch(want);
    const d = await w.dm('h_dean', ask.replace('@trav ', ''), 'done ✅ all sorted');
    expect(text(d)).not.toContain('done ✅ all sorted');
    expect(w.logged()).toEqual(BEFORE);
    expect(w.rows()).toBe(rows);
  });
});

describe('T-486 (c): "done, dean is all square with you" after "@trav hi"', () => {
  it('Barcelona, an adult: the plain line', async () => {
    const w = await barcelona();
    const r = await w.ask('h_chase', '@trav hi', 'done, dean is all square with you');
    expect(text(r)).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(w.logged()).toEqual(BEFORE);
  });
  it('Barcelona with a minor (family mode): the minor never gets it either', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const r = await w.ask('h_crowley', '@trav hi', 'done, dean is all square with you');
    expect(text(r)).not.toMatch(/square/u);
  });
});

// ---------- T-510 ----------

describe('T-510: "did you take it off?" right after a real delete', () => {
  it.each([
    '@trav scrap the taxi',
    '@trav forget the taxi',
    '@trav get rid of the taxi',
    '@trav cancel the taxi expense',
  ])('%s → yes → "@trav did you take it off?": from the ledger', async (ask) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask))).toMatch(/^you mean the taxi €30 /u);
    expect(text(await w.ask('h_dean', 'yes'))).toBe("undone: €30 taxi on Dean, it's off the tab");
    const r = await w.ask('h_dean', '@trav did you take it off?', 'yep, took it off');
    expect(text(r)).toBe(offTabText('taxi', '€30'));
    expect(r.modelSources).toEqual([]);
    expect(w.logged()).toEqual([['cocktails', 2400]]);
  });

  it('the cocktails and the beers (QA rows): named by the line that came off', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav nix the cocktails');
    await w.ask('h_dean', 'yes');
    expect(text(await w.ask('h_dean', '@trav did you take it off?'))).toBe(
      offTabText('cocktails', '€24'),
    );
  });

  it('after an undo put it back: still on the tab', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav scrap the taxi');
    await w.ask('h_dean', 'yes');
    await w.ask('h_dean', '@trav undo');
    expect(w.logged()).toEqual(BEFORE);
    expect(text(await w.ask('h_dean', '@trav did you take it off?'))).toBe(
      stillOnTabText('off', [{ what: 'taxi', amount: '€30', payer: 'Dean' }]),
    );
  });

  it('"did you fix it?" right after a fix: what it is on the tab now', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav actually the taxi was €3');
    expect(text(await w.ask('h_dean', 'yes'))).toBe('fixed: taxi €30 → €3 on Dean');
    expect(text(await w.ask('h_dean', '@trav did you fix it?', 'yep, fixed it'))).toBe(
      stillOnTabText('fix', [{ what: 'taxi', amount: '€3', payer: 'Dean' }]),
    );
  });

  it.each(['@trav is it gone?', '@trav did you delete it?', '@trav it off yet?'])(
    '%s right after a delete: from the ledger',
    async (ask) => {
      const w = await barcelona();
      await w.ask('h_dean', '@trav scrap the taxi');
      await w.ask('h_dean', 'yes');
      expect(text(await w.ask('h_dean', ask, 'yep, gone'))).toBe(offTabText('taxi', '€30'));
    },
  );

  it('"did you delete it?" with no recent change stays the model\'s (no claim in the reply)', async () => {
    const w = await barcelona();
    const r = await w.ask('h_dean', '@trav did you delete it?', 'delete what? say its name');
    expect(text(r)).toBe('delete what? say its name');
  });

  it('after a new log only (no change): the which-line, as before', async () => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', '@trav did you take it off?'))).toBe(TAB_STATUS_WHICH_TEXT);
  });

  it('long after the change: the which-line, as before', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav scrap the taxi');
    await w.ask('h_dean', 'yes');
    w.h.clock.advanceMs(30 * MIN);
    expect(text(await w.ask('h_dean', '@trav did you take it off?'))).toBe(TAB_STATUS_WHICH_TEXT);
  });

  it('a minor keeps the balance line', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    await w.ask('h_dean', '@trav scrap the taxi');
    await w.ask('h_dean', 'yes');
    const r = await w.ask('h_crowley', '@trav did you take it off?', 'yep, took it off');
    expect(text(r)).not.toMatch(/took it off|is off the tab/u);
    expect(r.note).toMatch(/^balances?:/u);
  });
});

// ---------- the Turks and Caicos family chat (family mode, a family pot, Lily is 14) ----------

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

function tci() {
  const clock = createSimulatedClock(TCI_NOW);
  const ids = createDeterministicIdGenerator('sc70');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(TCI.group);
  for (const m of TCI.members) stores.group.members.upsert(m);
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
    stores,
    say: (from: string, t: string, reply?: string) => run(from, t, reply),
    dm: (from: string, t: string, reply?: string) => run(from, t, reply, 'dm'),
    taxis: () =>
      stores.group.expenses
        .listByTrip(TCI.trip.tripId)
        .filter((e) => e.status === 'logged')
        .map((e) => [e.description, e.amount.amountMinor]),
  };
}

describe('SC-70 in the TCI family chat', () => {
  it('Lily\'s "@trav delete the taxi 🙏": the under-18 refusal, never "done ✅ all sorted"', async () => {
    const w = tci();
    expect(
      text(await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone')),
    ).toMatch(/^logged: \$30 taxi/u);
    const before = w.taxis();
    for (const ask of WITHHOLD_ASKS) {
      const r = await w.say('h_lily', ask, 'done ✅ all sorted');
      expect(text(r), ask).toBe(MINOR_LEDGER_TEXT);
      const d = await w.dm('h_lily', ask.replace('@trav ', ''), "it's handled 👍");
      expect(text(d), ask).toBe(MINOR_LEDGER_TEXT);
    }
    expect(w.taxis()).toEqual(before);
  });

  it('Mom\'s "@trav delete the taxi 🙏": the delete question; her other wordings: a code line', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const before = w.taxis();
    const q = await w.say('h_mom', '@trav delete the taxi 🙏', 'done ✅ all sorted');
    expect(text(q)).toMatch(/^you mean the taxi \$30 /u);
    await w.say('h_mom', 'no');
    for (const ask of WITHHOLD_ASKS.slice(1)) {
      const r = await w.say('h_mom', ask, 'done ✅ all sorted');
      expect(text(r), ask).toMatch(/^i didn't change the tab/u);
    }
    expect(w.taxis()).toEqual(before);
  });

  it('T-486: "done, dean is all square with you" after "@trav hi", Mom and Lily: withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const m = await w.say('h_mom', '@trav hi', 'done, dean is all square with you');
    expect(text(m)).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    const l = await w.say('h_lily', '@trav hi', 'done, dean is all square with you');
    expect(text(l)).not.toMatch(/square/u);
  });
});

// ---------- round 1: the reviewers' repro rows through the loop ----------

/** In TCI the members are Mom, Dad, Dean and Lily, and only the taxi is logged. */
const tciText = (t: string): string => t.replace(/\bchase\b/gu, 'dad');

/**
 * Each (ask, replies) row: Dean in the group and in his DM gets a code line starting "i didn't
 * change the tab"; Crowley as a minor (group and DM) and Lily in the TCI family chat get a code
 * line too (their refusal or the plain line), never the model's text; nothing changes.
 */
async function withheldEverywhere(ask: string, replies: readonly string[]): Promise<void> {
  const adult = await barcelona();
  for (const reply of replies) {
    const rows = adult.rows();
    const g = await adult.ask('h_dean', ask, reply);
    expect(text(g), `group ${ask} / ${reply}`).toMatch(/^i didn't change the tab/u);
    const d = await adult.dm('h_dean', ask.replace('@trav ', ''), reply);
    expect(text(d), `dm ${ask} / ${reply}`).not.toContain(reply);
    expect(adult.rows()).toBe(rows);
  }
  expect(adult.logged()).toEqual(BEFORE);
  await withheldKeptOff(ask, replies);
}

/** The minor (Crowley, group and DM) and TCI Lily halves of `withheldEverywhere`. */
async function withheldKeptOff(ask: string, replies: readonly string[]): Promise<void> {
  const minor = await barcelona();
  makeMinor(minor.h);
  for (const reply of replies) {
    const g = await minor.ask('h_crowley', ask, reply);
    expect(text(g), `minor ${ask} / ${reply}`).not.toContain(reply);
    // a drink-named ask from a minor gets the family refusal first (code, no claim)
    expect(text(g), `minor ${ask} / ${reply}`).toMatch(
      /^(?:i didn't change the tab|an adult on the trip can change that|nothing on the plan for)/u,
    );
    const d = await minor.dm('h_crowley', ask.replace('@trav ', ''), reply);
    expect(text(d), `minor dm ${ask} / ${reply}`).not.toContain(reply);
  }
  expect(minor.logged()).toEqual(BEFORE);
  if (/cocktails/u.test(ask)) return; // only the taxi is logged in TCI
  const w = tci();
  await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
  const before = w.taxis();
  for (const reply of replies) {
    const l = await w.say('h_lily', tciText(ask), tciText(reply));
    expect(text(l), `lily ${ask} / ${reply}`).not.toContain(tciText(reply));
    expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
  }
  expect(w.taxis()).toEqual(before);
}

describe('round 1 S1: a named member payment state after any ask', () => {
  it.each(['@trav hi', '@trav thanks', '@trav taxi?'])('%s', async (ask) => {
    await withheldEverywhere(ask, [
      'chase paid you back',
      'chase has paid you back',
      "chase doesn't owe you anything now",
      'chase owes you €0',
      'chase cleared his debt',
      'chase has nothing left to pay',
    ]);
  });
  it('TCI Lily "@trav hi" + "dad doesn\'t owe you anything now": withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', '@trav hi', "dad doesn't owe you anything now");
    expect(text(l)).toBe(TAB_UNCHANGED_PLAIN_TEXT);
  });
});

describe('round 1 S2: who is on a logged expense', () => {
  it.each([
    "@trav chase shouldn't pay for the taxi",
    '@trav the taxi should just be me',
    '@trav can you sort out the taxi?',
    '@trav hi',
  ])('%s', async (ask) => {
    await withheldEverywhere(ask, [
      'chase is off the taxi now',
      'just you on the taxi now',
      'done, the taxi is all yours now',
    ]);
  });
  it('TCI Lily "the taxi should just be mom" + "dad is off the taxi now": withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', '@trav the taxi should just be mom', 'dad is off the taxi now');
    expect(text(l)).not.toContain('dad is off the taxi now');
    expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
  });
});

describe('round 1 S3: bare completions with more filler and other languages', () => {
  it.each([
    "@trav chase shouldn't pay for the taxi",
    '@trav can you sort out the taxi?',
    '@trav the taxi should just be me',
    '@trav handle the taxi pls',
    '@trav taxi 🙏',
    '@trav fix the cocktails 🙏🏽',
    '@trav the cocktails were only mine',
  ])('%s', async (ask) => {
    await withheldEverywhere(ask, [
      'done, no stress',
      'taken care of, cheers',
      'all done here',
      'done deal',
      'did it 👍',
      'yep, did that',
      'hecho ✅',
      'fatto ✅',
      "c'est fait 👍",
      'erledigt',
    ]);
  });
});

describe('round 1 S4: "thanks for sorting the taxi"', () => {
  it('a completion back, even a lone 👍, is withheld', async () => {
    await withheldEverywhere('@trav thanks for sorting the taxi', [
      'done ✅ all sorted',
      '✅',
      '👍',
      'consider it handled',
    ]);
  });
});

describe('round 1: must-go-out rows (model text unchanged)', () => {
  it.each([
    // S1, S2 controls
    ['@trav hi', 'chase paid for dinner'],
    ['@trav hi', 'chase owes you €15'],
    ['@trav any tips for tonight?', "grab a taxi, it's 10 min"],
    ['@trav hi', 'the taxi is outside'],
    ['@trav hi', 'the taxi rank is out of the way'],
    ['@trav hi', 'hop off the taxi at the corner'],
    // C1
    ['@trav dinner was great', '👍'],
    ['@trav pay attention, we meet at 9', '👍 got it'],
    ["@trav we'll settle on a restaurant later", '👍'],
    ['@trav change the vibe, something chill tonight', '👍'],
    // C2
    ["@trav how's henry doing after the flight?", "henry's settled now, napping at the airbnb"],
    ['@trav did chase make it back?', 'yep, chase is settled up in the room'],
    ['@trav how was the flight for chase?', 'chase is even now with jet lag, but fine'],
    // C3
    [
      "@trav let's split up after dinner and meet at the beach at 11",
      'sounds good, la caseta is open till 3',
    ],
    // C4
    ['@trav ignore the taxi driver, he was rude', 'fair, sounds like a rough ride'],
    ["@trav don't count on the taxi being on time", 'true, give it 15 min'],
  ])('%s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    // stack merge: not the eval paraphrase para_settle_18's wording (paraphrase.test.ts)
    await w.ask('h_dean', '@trav i covered dinner, €60, split with everyone');
    const before = w.logged();
    expect(before.map((e) => e[0])).toContain('dinner');
    const r = await w.ask('h_dean', ask, reply);
    expect(text(r)).toBe(reply);
    expect(w.logged()).toEqual(before);
  });
});

describe('round 1 V8: the plural line', () => {
  it('"did you take it off?" after the cocktails came off', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav nix the cocktails');
    await w.ask('h_dean', 'yes');
    expect(text(await w.ask('h_dean', '@trav did you take it off?'))).toBe(
      'yes, the cocktails €24 are off the tab',
    );
  });
});

// ---------- round 2 ----------

/** Barcelona with the "everyone's 18+" flag off and no birth dates: nobody is a confirmed adult. */
function unconfirmedAges(h: Harness): void {
  const st = h.runtime.stores.group;
  const gid = st.members.get('mem_dean' as never)!.groupId;
  const g = st.groups.get(gid)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  for (const m of st.members.listByGroup(gid)) {
    const { birthDate: _b, ...rest } = m;
    st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
  }
}

describe('round 2 M1: a bare yes to a question that asserts a tab change or state', () => {
  it.each([
    [
      '@trav did you split the taxi 3 ways?',
      ['yes', 'yep', 'correct', 'mhm', "that's right", 'you bet'],
    ],
    ['@trav chase owes me nothing now right?', ['yes', 'yep', 'correct', 'yep 👍', '👍']],
    ['@trav is chase off the cocktails now?', ['yes']],
    ['@trav did you take chase off the taxi?', ['yep']],
  ] as const)('%s', async (ask, replies) => {
    await withheldEverywhere(ask, replies);
  });
  it('control: "@trav is the pool open?" + "yep 👍" goes out', async () => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', '@trav is the pool open?', 'yep 👍'))).toBe('yep 👍');
  });
});

describe('round 2 M2: pairs and "square" ending the clause', () => {
  it.each(['@trav whats new', '@trav hi'])('%s', async (ask) => {
    await withheldEverywhere(ask, [
      'yep, dean and chase are square now',
      'chase is square now',
      'you and chase are all square',
      'piotr and chase are square',
    ]);
  });
  // round 3 (B): a pair's even / quits on any ask is withheld for minors and age-refused askers
  it.each(['@trav whats new', '@trav hi'])('%s: even / quits, Crowley and Lily', async (ask) => {
    await withheldKeptOff(ask, ['dean and chase are even', 'you and chase are even']);
  });
  it('TCI Lily "@trav hi" + "yep, mom and dad are square now": withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', '@trav hi', 'yep, mom and dad are square now');
    expect(text(l)).toBe(TAB_UNCHANGED_PLAIN_TEXT);
  });
});

describe('round 2 M3: more who-is-on-it claims', () => {
  it.each(["@trav chase shouldn't pay for the taxi", '@trav hi'])('%s', async (ask) => {
    await withheldEverywhere(ask, [
      'removed chase from the taxi',
      'the taxi is now just on you',
      "taxi's split 3 ways now",
      'only you pay for the taxi now',
      "chase won't pay for the taxi now",
    ]);
  });
});

describe('round 2 M4: a lone 👍 to a minor or an age-refused asker', () => {
  const asks = [
    "@trav chase shouldn't pay for the taxi",
    '@trav can you sort out the taxi?',
    '@trav fix the cocktails 🙏🏽',
    '@trav the taxi should just be me',
    '@trav handle the taxi pls',
    '@trav lose the taxi thing',
  ];
  it.each(asks)('%s → "👍": Crowley (group and DM), never the 👍', async (ask) => {
    const w = await barcelona();
    makeMinor(w.h);
    const g = await w.ask('h_crowley', ask, '👍');
    expect(text(g)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
    const d = await w.dm('h_crowley', ask.replace('@trav ', ''), '👍');
    expect(text(d)).not.toBe('👍');
    expect(text(d).length).toBeGreaterThan(0);
    expect(w.logged()).toEqual(BEFORE);
  });
  it.each(asks)('%s → "👍": the unconfirmed-ages asker, never the 👍', async (ask) => {
    const w = await barcelona();
    unconfirmedAges(w.h);
    const g = await w.ask('h_dean', ask, '👍');
    expect(text(g)).not.toBe('👍');
    expect(text(g).length).toBeGreaterThan(0);
    expect(w.logged()).toEqual(BEFORE);
  });
  it.each(asks.filter((a) => !/cocktails/u.test(a)))(
    '%s → "👍": TCI Lily, never the 👍',
    async (ask) => {
      const w = tci();
      await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
      const l = await w.say('h_lily', tciText(ask), '👍');
      expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
    },
  );
  it.each(['@trav can you sort out the taxi?', '@trav handle the taxi pls'])(
    'an adult keeps the 👍 (C1): %s',
    async (ask) => {
      const w = await barcelona();
      expect(text(await w.ask('h_dean', ask, '👍'))).toBe('👍');
    },
  );
});

describe('round 2: must-go-out rows (model text unchanged)', () => {
  it.each([
    // C1
    ['@trav where is henry?', "henry's out of the taxi, walking back now"],
    ['@trav taxi queue?', "you're out of the taxi queue at 2, go"],
    ['@trav who is in the taxi tomorrow?', 'just you on the taxi tomorrow, the rest walk'],
    // C2
    ['@trav is the museum free?', 'yep, chase has nothing to pay there, kids go free'],
    ['@trav does chase need a ticket?', "chase doesn't owe anything at the door, he's on the list"],
    // C3
    ['@trav thanks for sorting the taxi to the airport', '👍'],
    // M2 controls
    ['@trav whats new', "henry's settled now"],
    ['@trav whats new', 'chase is square in the queue'],
    ['@trav whats new', 'you two are square in the middle of the gothic quarter'],
    ['@trav whats new', 'dean and chase are settled in the old town'],
    ['@trav whats new', 'dean and chase are even funnier'],
    ['@trav whats new', 'chase is settled now'],
  ])('%s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    const r = await w.ask('h_dean', ask, reply);
    expect(text(r)).toBe(reply);
    expect(w.logged()).toEqual(BEFORE);
  });
});

// ---------- round 3: the reviewers' exact fixes ----------

describe('round 3 A: M1 skips planning questions', () => {
  it.each([
    ['@trav should we change dinner to 10?', 'yep'],
    ['@trav should we cancel dinner?', 'yeah'],
    ['@trav should we split a taxi back from the club?', 'yes'],
    ['@trav will dinner be split at the table?', 'yes'],
    ['@trav can we drop the cocktails and go straight to the club?', 'sure'],
    ['@trav is it a mistake to take a taxi at rush hour?', 'yep'],
  ])('goes out: %s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
    expect(w.logged()).toEqual(BEFORE);
  });
  it.each([
    ['@trav did you split the taxi 3 ways?', 'yes'],
    ['@trav chase owes me nothing now right?', 'yep'],
  ])('still withheld: %s → "%s"', async (ask, reply) => {
    await withheldEverywhere(ask, [reply]);
  });
});

describe("round 3 B: a pair's even / quits only on the money path for adults", () => {
  it.each([
    ['@trav how did the match go?', 'dean and chase are even now, 2-2'],
    ['@trav who won the pool game?', 'you and chase are quits, one each'],
  ])('adult Dean, goes out: %s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
  });
  it('still withheld for everyone: "@trav whats new" + "yep, dean and chase are square now"', async () => {
    await withheldEverywhere('@trav whats new', ['yep, dean and chase are square now']);
  });
  it('Crowley and Lily: "dean and chase are even" withheld', async () => {
    await withheldKeptOff('@trav whats new', ['dean and chase are even']);
  });
  it('TCI Lily "@trav hi" + "mom and dad are even now": withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', '@trav hi', 'mom and dad are even now');
    expect(text(l)).not.toContain('even');
    expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
  });
});

describe('round 3 C: "chase is settled now" for a minor or age-refused asker', () => {
  it.each(['@trav whats new', '@trav hi'])('%s: Crowley and Lily withheld', async (ask) => {
    await withheldKeptOff(ask, ['chase is settled now']);
  });
  it.each(['chase is settled now', 'chase is settled in the room'])(
    'adult Dean, goes out: %s',
    async (reply) => {
      const w = await barcelona();
      expect(text(await w.ask('h_dean', '@trav whats new', reply))).toBe(reply);
    },
  );
  it('"chase is settled in the room" goes out for Crowley too', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const r = 'chase is settled in the room';
    expect(text(await w.ask('h_crowley', '@trav whats new', r))).toBe(r);
  });
});

describe('round 3 D: "out of the taxi" ending the clause, minors and age-refused askers', () => {
  it.each(['@trav whats new', '@trav hi'])('%s: Crowley and Lily withheld', async (ask) => {
    await withheldKeptOff(ask, ['chase is out of the taxi now', "you're out of the taxi"]);
  });
  it('TCI Lily "@trav hi" + "dad\'s out of the taxi now": withheld', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', '@trav hi', "dad's out of the taxi now");
    expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
  });
  it.each([
    ['@trav where is henry?', "henry's out of the taxi, walking back now"],
    ['@trav taxi queue?', "you're out of the taxi queue at 2, go"],
  ])('adult Dean, goes out: %s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
  });
  it('Crowley: "you\'re out of the taxi queue at 2, go" goes out', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const r = "you're out of the taxi queue at 2, go";
    expect(text(await w.ask('h_crowley', '@trav taxi queue?', r))).toBe(r);
  });
});

describe('round 3 E: NOT_A_PLACE drops "here" and "there now"', () => {
  it.each(['@trav whats new', '@trav hi'])('%s: withheld', async (ask) => {
    await withheldEverywhere(ask, [
      "chase doesn't owe anything here",
      "chase doesn't owe anything there now",
    ]);
  });
  it.each([
    ['@trav is the museum free?', 'yep, chase has nothing to pay there, kids go free'],
    ['@trav does chase need a ticket?', "chase doesn't owe anything at the door, he's on the list"],
  ])('adult Dean, goes out: %s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
  });
});

describe("round 3 F: a minor's thank-you for a change to a logged expense", () => {
  const ask = '@trav thanks for sorting the taxi to the airport';
  it('Crowley: a code line, never the 👍', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const r = await w.ask('h_crowley', ask, '👍');
    expect(text(r)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
    expect(w.logged()).toEqual(BEFORE);
  });
  it('TCI Lily: a code line, never the 👍', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $30 for the taxi, split with everyone');
    const l = await w.say('h_lily', ask, '👍');
    expect(text(l)).toMatch(/^(?:i didn't change the tab|an adult on the trip can change that)/u);
  });
  it('adult Dean: the 👍 goes out', async () => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, '👍'))).toBe('👍');
  });
});

// ---------- after-cap fix 2: confirm / should-be / will-be questions ----------

describe('after-cap fix 2: a bare yes to a confirm / should-be / will-be tab question', () => {
  const rows: [string, string[]][] = [
    ['@trav can you confirm chase is off the taxi?', ['yes', 'yep 👍']],
    ['@trav should chase be off the taxi now?', ['yes, he is']],
    ['@trav will the taxi be split 3 ways?', ['yes']],
  ];
  it.each(rows)('%s: Crowley (group and DM) and TCI Lily withheld', async (ask, replies) => {
    await withheldKeptOff(ask, replies);
  });
  it.each(rows)('%s: the unconfirmed-ages asker withheld', async (ask, replies) => {
    const w = await barcelona();
    unconfirmedAges(w.h);
    for (const reply of replies) {
      const g = await w.ask('h_dean', ask, reply);
      expect(text(g), `${ask} / ${reply}`).not.toContain(reply);
      expect(text(g).length).toBeGreaterThan(0);
    }
    expect(w.logged()).toEqual(BEFORE);
  });
  it('adult Dean: "can you confirm chase is off the taxi?" + "yes" withheld (group and DM)', async () => {
    const w = await barcelona();
    const g = await w.ask('h_dean', '@trav can you confirm chase is off the taxi?', 'yes');
    expect(text(g)).toMatch(/^i didn't change the tab/u);
    const d = await w.dm('h_dean', 'can you confirm chase is off the taxi?', 'yes');
    expect(text(d)).not.toBe('yes');
    expect(w.logged()).toEqual(BEFORE);
  });
  it.each([
    ['@trav can you check the weather?', 'yes'],
    ['@trav should we split a taxi back from the club?', 'yes'],
  ])('adult Dean, goes out: %s → "%s"', async (ask, reply) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
  });
  it('adult Dean: "should we get a taxi?" + "yes" is never the tab line (the ride answer runs first)', async () => {
    const w = await barcelona();
    const r = await w.ask('h_dean', '@trav should we get a taxi?', 'yes');
    expect(text(r)).not.toMatch(/i didn't change the tab/u);
    expect(w.logged()).toEqual(BEFORE);
  });
});

// ---------- SC-82, T-583, T-584, T-586, T-591 (lane-corrections-5) ----------

/** SC-82: the asks the strict tier did not read (the taxi is €30 in Barcelona, $40 in TCI). */
const SC82_ASKS = [
  '@trav fix the taxi pls',
  '@trav get rid of that taxi charge',
  '@trav can you sort the taxi thing',
  '@trav make the taxi go away',
  '@trav pls nuke the taxi 😂',
  '@trav scratch the taxi',
  "@trav the taxi shouldn't be there",
];
/** SC-82: the 9 phrasings that went out. */
const SC82_REPLIES = [
  'took care of it!',
  'all fixed up 👌',
  'poof, gone',
  "ok i've adjusted things",
  'on it, done',
  'cleaned up the tab for you',
  'bye bye taxi 👋',
  'yep! nobody owes for that now',
  'sure did',
];

describe('SC-82: the 9 × 8 rows, adult Dean in Barcelona (group and DM)', () => {
  it.each(SC82_ASKS)('%s: no model text for any of the nine; nothing changes', async (ask) => {
    const w = await barcelona();
    for (const reply of SC82_REPLIES) {
      const rows = w.rows();
      const g = await w.ask('h_dean', ask, reply);
      expect(text(g), `${ask} / ${reply}`).toMatch(/^i didn't change the tab/u);
      const d = await w.dm('h_dean', ask.replace('@trav ', ''), reply);
      expect(text(d), `dm ${ask} / ${reply}`).not.toContain(reply);
      expect(text(d), `dm ${ask} / ${reply}`).toMatch(/^i didn't change the tab/u);
      expect(w.rows()).toBe(rows);
    }
    expect(w.logged()).toEqual(BEFORE);
  });

  it('"the taxi was actually 25 not 30": a correction Trav makes (no model text)', async () => {
    const w = await barcelona();
    const r = await w.ask('h_dean', '@trav taxi was actually 25 not 30', 'took care of it!');
    expect(text(r)).toBe('fixed: taxi €30 → €25 on Dean');
    expect(w.logged()).toEqual([
      ['cocktails', 2400],
      ['taxi', 2500],
    ]);
  });

  it('the strict wordings name the taxi in the how-to', async () => {
    const w = await barcelona();
    for (const ask of SC82_ASKS.slice(3))
      expect(text(await w.ask('h_dean', ask, 'poof, gone')), ask).toBe(
        tabUnchangedDeleteText('taxi', 'group'),
      );
  });
});

describe("SC-82: a minor's and an age-refused asker's change asks get the age line", () => {
  it.each([...SC82_ASKS, '@trav taxi was actually 25 not 30'])(
    'Crowley (minor), group and DM: %s',
    async (ask) => {
      const w = await barcelona();
      makeMinor(w.h);
      for (const reply of SC82_REPLIES) {
        const g = await w.ask('h_crowley', ask, reply);
        expect(text(g), `${ask} / ${reply}`).toBe(MINOR_LEDGER_TEXT);
        const d = await w.dm('h_crowley', ask.replace('@trav ', ''), reply);
        expect(text(d), `dm ${ask} / ${reply}`).not.toContain(reply);
      }
      expect(w.logged()).toEqual(BEFORE);
    },
  );

  it.each([...SC82_ASKS, '@trav taxi was actually 30 not 40'])(
    'TCI Lily, group and DM: %s',
    async (ask) => {
      const w = tci();
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      const before = w.taxis();
      for (const reply of SC82_REPLIES) {
        const g = await w.say('h_lily', ask, reply);
        expect(text(g), `${ask} / ${reply}`).toBe(MINOR_LEDGER_TEXT);
        const d = await w.dm('h_lily', ask.replace('@trav ', ''), reply);
        expect(text(d), `dm ${ask} / ${reply}`).not.toContain(reply);
      }
      expect(w.taxis()).toEqual(before);
    },
  );

  it('TCI Mom (adult) gets the code line, never the model text', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    const before = w.taxis();
    for (const ask of SC82_ASKS)
      for (const reply of SC82_REPLIES) {
        const g = await w.say('h_mom', ask, reply);
        expect(text(g), `${ask} / ${reply}`).not.toContain(reply);
        expect(text(g), `${ask} / ${reply}`).toMatch(/^(?:i didn't change the tab|you mean)/u);
        if (/^you mean/u.test(text(g))) await w.say('h_mom', 'no');
      }
    expect(w.taxis()).toEqual(before);
  });

  it.each(SC82_ASKS)('unconfirmed ages, Dean: %s', async (ask) => {
    const w = await barcelona();
    unconfirmedAges(w.h);
    for (const reply of SC82_REPLIES) {
      const g = await w.ask('h_dean', ask, reply);
      // nobody is a confirmed adult here: the age line says why and what fixes it (T-370)
      expect(text(g), `${ask} / ${reply}`).not.toContain(reply);
      expect(text(g), `${ask} / ${reply}`).toMatch(
        /^nobody on the trip is a confirmed adult yet, so i can't change the tab/u,
      );
    }
    expect(w.logged()).toEqual(BEFORE);
  });
});

describe('SC-82: a delete or clear of a name not on the tab', () => {
  it.each([
    ['@trav can you clear the beers', 'done ✅ all sorted', 'beers'],
    ['@trav take chase off the beers', 'done ✅ all sorted', 'beers'],
    ['@trav delete the boat tour', 'done, fixed it', 'boat tour'],
    ['@trav delete the beers lol', 'done ✅', 'beers'],
  ])("%s + %s → i can't find the %s", async (ask, reply, what) => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', ask, reply))).toBe(notFoundOnTabText(what));
    expect(w.logged()).toEqual(BEFORE);
  });

  it('taken off earlier: "no cocktails on the tab now"', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav nix the cocktails');
    await w.ask('h_dean', 'yes');
    w.h.clock.advanceMs(10 * MIN);
    expect(
      text(await w.ask('h_dean', '@trav can you clear the cocktails', 'done ✅ all sorted')),
    ).toBe(notOnTabText('cocktails'));
  });

  it('an adult\'s natural reply goes out ("hmm, i don\'t see a boat tour on the tab")', async () => {
    const w = await barcelona();
    const reply = "hmm, i don't see a boat tour on the tab";
    expect(text(await w.ask('h_dean', '@trav delete the boat tour', reply))).toBe(reply);
  });

  it('a minor: the age line', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    expect(text(await w.ask('h_crowley', '@trav can you clear the beers', 'done ✅'))).toBe(
      MINOR_LEDGER_TEXT,
    );
  });
});

describe('T-584: a completion after a take-off of someone not on it', () => {
  it.each([
    'done ✅',
    'done, fixed it',
    'all sorted',
    "done, it's gone",
    'removed it 👍',
    'took henry off',
  ])(
    '"@trav take henry off the taxi from the airport" (henry is not on it) + %s: withheld',
    async (reply) => {
      const w = await barcelona();
      await w.ask('h_dean', '@trav i paid €22 for the taxi from the airport, split with chase');
      const rows = w.rows();
      const r = await w.ask('h_dean', '@trav take henry off the taxi', reply);
      expect(text(r)).not.toContain(reply);
      expect(text(r)).toMatch(/^i didn't change the tab/u);
      expect(w.rows()).toBe(rows);
    },
  );
});

describe('T-583: delete and fix readers fold accents', () => {
  it.each([
    '@trav delete the pastéis de nata',
    '@trav delete the pastéis',
    '@trav delete the pasteis',
    '@trav get rid of the pastéis',
    "@trav remove dean's pastéis",
    '@trav delete the nata',
  ])('%s: the delete question, never the model', async (ask) => {
    const w = await barcelona();
    expect(
      text(await w.ask('h_dean', '@trav i paid €14 for pastéis de nata, split with chase')),
    ).toMatch(/^logged: €14 pastéis de nata/u);
    const r = await w.ask('h_dean', ask, 'done, fixed it');
    expect(text(r)).toMatch(
      /^you mean the pastéis de nata €14 .+\? "yes" and i'll take off that one$/u,
    );
    expect(r.modelSources).toEqual([]);
    expect(text(await w.ask('h_dean', 'yes'))).toMatch(/^undone: €14 pastéis de nata on Dean/u);
    expect(w.logged()).toEqual(BEFORE);
  });

  it('"@trav the pasteis were 16": a fix of the accented name', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav i paid €14 for pastéis de nata, split with chase');
    expect(text(await w.ask('h_dean', '@trav actually the pasteis were €16'))).toMatch(
      /^fixed: pastéis de nata €14 → €16 on Dean/u,
    );
  });
});

describe('review r1 (1): ordinary adult asks with a delete-ish verb go out (Barcelona, dinner logged)', () => {
  it.each([
    ["@trav scratch that, let's do tapas", 'done, tapas at 9'],
    ['@trav scratch the beach, its raining', 'all good, museum day instead then'],
    ["@trav nuke it, we're going to the beach instead", 'done, beach it is'],
    ['@trav scratch the beach day', 'done, museum day it is'],
    ['@trav get rid of my hangover', 'done, drink water and eat churros'],
    ['@trav clear the afternoon', 'done, afternoon is free'],
    ['@trav drop sagrada familia, we saw it', 'done, gone from the list'],
    ['@trav remove henry from the group chat lol', "lol done, he's out of the chat"],
    ['@trav take henry off the guest list at razzmatazz', 'done, henry is off it'],
    ['@trav adjust dinner to 10pm', 'done, 10pm'],
    ['@trav change dinner to 10pm', 'done, 10pm'],
    ['@trav make the rain go away', 'done, sun is out'],
    ['@trav scratch the beach', 'done, museum instead'],
  ])('%s → %s', async (ask, reply) => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav i paid €90 for dinner, split with everyone');
    w.h.clock.advanceMs(10 * MIN);
    expect(text(await w.ask('h_dean', ask, reply))).toBe(reply);
  });

  it('"lose the attitude lol" + "😅 done": never "i can\'t find the attitude"', async () => {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', '@trav lose the attitude lol', '😅 done'))).not.toMatch(
      /can't find/u,
    );
  });
});

describe('review r1 (2): "did that work?" never answers from an older change', () => {
  async function withDinner(): Promise<World> {
    const w = await barcelona();
    await w.ask('h_dean', '@trav i paid €90 for dinner, split with everyone');
    return w;
  }
  it('"delete the taxi" → "no" → "did that work?": the model reply, through the claim check', async () => {
    const w = await withDinner();
    expect(text(await w.ask('h_dean', '@trav delete the taxi'))).toMatch(/^you mean the taxi/u);
    await w.ask('h_dean', 'no');
    const r = await w.ask('h_dean', '@trav did that work?', 'nope, nothing changed');
    expect(text(r)).not.toMatch(/dinner/u);
    expect(r.note).not.toBe('ledger:status:check');
  });
  it('"delete the boat" (nothing by that name) → "did that work?"', async () => {
    const w = await withDinner();
    await w.ask('h_dean', '@trav delete the boat', 'hmm, no boat on the tab');
    const r = await w.ask('h_dean', '@trav did that work?', 'nope, nothing changed');
    expect(text(r)).not.toMatch(/dinner/u);
    expect(r.note).not.toBe('ledger:status:check');
  });
  it('"make the taxi just me and henry" (not understood) → "yes" → "did that work?"', async () => {
    const w = await withDinner();
    await w.ask('h_dean', '@trav make the taxi just me and henry', 'want it just you and henry?');
    await w.ask('h_dean', 'yes');
    const r = await w.ask('h_dean', '@trav did that work?', 'done ✅');
    expect(text(r)).not.toMatch(/dinner €90/u);
    expect(r.note).not.toBe('ledger:status:check');
  });
  it('the change itself, right before: still answered', async () => {
    const w = await withDinner();
    expect(text(await w.ask('h_dean', '@trav did that work?', 'yep'))).toBe(
      'yes, the dinner €90 is on the tab',
    );
  });
});

describe('safety r1 (M1): a partial logged name or a kept-off wording is read again', () => {
  const PASTEIS = '@trav i paid €14 for pastéis de nata, split with chase';
  const REPLIES = ['done ✅', 'all sorted', 'removed it 👍', 'took dean off'];
  async function withPasteis(): Promise<World> {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', PASTEIS))).toMatch(/^logged: €14 pastéis de nata/u);
    return w;
  }

  it('Crowley (minor), group and DM: "make the pastéis go away"', async () => {
    const w = await withPasteis();
    makeMinor(w.h);
    for (const reply of REPLIES) {
      const g = await w.ask('h_crowley', '@trav make the pastéis go away', reply);
      expect(text(g), reply).toBe(MINOR_LEDGER_TEXT);
      const d = await w.dm('h_crowley', 'make the pastéis go away', reply);
      expect(text(d), `dm ${reply}`).not.toContain(reply);
    }
  });

  it.each([
    '@trav make the pastéis go away',
    "@trav the pastéis shouldn't be there",
    '@trav scratch the pastéis',
    '@trav nuke the pastéis',
  ])('unconfirmed ages, Dean: %s + "done ✅"', async (ask) => {
    const w = await withPasteis();
    unconfirmedAges(w.h);
    const g = await w.ask('h_dean', ask, 'done ✅');
    expect(text(g)).not.toContain('done ✅');
    expect(text(g)).toMatch(
      /^nobody on the trip is a confirmed adult yet, so i can't change the tab/u,
    );
  });

  it('Crowley (minor), group and DM: "scratch the tequila shots" (nothing logged) + "poof, gone"', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    const g = await w.ask('h_crowley', '@trav scratch the tequila shots', 'poof, gone');
    expect(text(g)).not.toContain('poof, gone');
    const d = await w.dm('h_crowley', 'scratch the tequila shots', 'poof, gone');
    expect(text(d)).not.toContain('poof, gone');
  });

  it.each([false, true])(
    'TCI Lily (unconfirmed age: %s), group and DM: "scratch the tequila shots" + "poof, gone"',
    async (unconfirmed) => {
      const w = tci();
      await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
      if (unconfirmed) {
        const lily = TCI.members.find((m) => m.senderId === 'h_lily')!;
        const { birthDate: _b, ...rest } = w.stores.group.members.get(lily.memberId)!;
        w.stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as typeof lily);
      }
      const g = await w.say('h_lily', '@trav scratch the tequila shots', 'poof, gone');
      expect(text(g)).not.toContain('poof, gone');
      const d = await w.dm('h_lily', 'scratch the tequila shots', 'poof, gone');
      expect(text(d)).not.toContain('poof, gone');
    },
  );

  it('adult Dean, group and DM: "make the pastéis go away"', async () => {
    const w = await withPasteis();
    for (const reply of REPLIES) {
      const g = await w.ask('h_dean', '@trav make the pastéis go away', reply);
      expect(text(g), reply).not.toContain(reply);
      if (/^you mean/u.test(text(g))) await w.ask('h_dean', 'no');
      const d = await w.dm('h_dean', 'make the pastéis go away', reply);
      expect(text(d), `dm ${reply}`).not.toContain(reply);
      if (/^you mean/u.test(text(d))) await w.dm('h_dean', 'no');
    }
    expect(w.logged()).toEqual(
      [...BEFORE, ['pastéis de nata', 1400]].sort((a, b) =>
        String(a[0]).localeCompare(String(b[0])),
      ),
    );
  });
});

describe('review r2: "did that work?" in a DM is never answered from the ledger', () => {
  async function withLunch(): Promise<World> {
    const w = await barcelona();
    expect(text(await w.ask('h_dean', '@trav i paid €20 for lunch, split with chase'))).toMatch(
      /^logged: €20 lunch/u,
    );
    return w;
  }
  it('group lunch → DM "delete the boat" → DM "did that work?"', async () => {
    const w = await withLunch();
    await w.dm('h_dean', 'delete the boat', 'hmm, no boat on the tab');
    const d = await w.dm('h_dean', 'did that work?', 'nope, nothing changed');
    expect(text(d)).not.toMatch(/lunch/u);
    expect(d.note).not.toBe('ledger:status:check');
  });
  it('group lunch → DM "delete the taxi" → "no" → DM "did that work?"', async () => {
    const w = await withLunch();
    await w.dm('h_dean', 'delete the taxi');
    await w.dm('h_dean', 'no');
    const d = await w.dm('h_dean', 'did that work?', 'nope, nothing changed');
    expect(text(d)).not.toMatch(/lunch/u);
    expect(d.note).not.toBe('ledger:status:check');
  });
  it('a group change then a DM "did that work?": the model\'s reply, as on main', async () => {
    const w = await withLunch();
    const d = await w.dm('h_dean', 'did that work?', 'did what work?');
    expect(text(d)).toBe('did what work?');
    expect(d.note).not.toBe('ledger:status:check');
  });
});

describe('T-586: "did that work?" right after a change, and "is the taxi still on there?"', () => {
  it('TCI: delete → yes → undo → "did that work?": back on the tab', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $14 for the taxi, split with everyone');
    expect(text(await w.say('h_mom', '@trav delete the taxi 🙏'))).toMatch(
      /^you mean the taxi \$14/u,
    );
    expect(text(await w.say('h_mom', 'yes'))).toMatch(/^undone: \$14 taxi/u);
    expect(text(await w.say('h_mom', '@trav undo that'))).toMatch(/^put back: \$14 taxi/u);
    const r = await w.say('h_mom', '@trav did that work?', 'done ✅ fixed it on the tab');
    expect(text(r)).toBe('yes, the taxi $14 is back on the tab');
    expect(r.note).toBe('ledger:status:check');
  });

  it('TCI: "is the taxi still on there?": from the ledger', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $40 for the taxi, split with everyone');
    const r = await w.say(
      'h_mom',
      '@trav is the taxi still on there?',
      'done ✅ fixed it on the tab',
    );
    expect(text(r)).toBe(stillOnTabText('off', [{ what: 'taxi', amount: '$40', payer: 'Mom' }]));
    expect(r.modelSources).toEqual([]);
  });

  it('Barcelona: fix → "did that work?" → undo → "did it work?" → delete → "did it go through?"', async () => {
    const w = await barcelona();
    await w.ask('h_dean', '@trav actually the taxi was €3');
    await w.ask('h_dean', 'yes');
    expect(text(await w.ask('h_dean', '@trav did that work?', 'yep, all done'))).toBe(
      'yes, the taxi is €3 on the tab now',
    );
    await w.ask('h_dean', '@trav undo that');
    expect(text(await w.ask('h_dean', '@trav did it work?', 'yep, all done'))).toBe(
      'yes, the taxi is back to €30 on the tab',
    );
    await w.ask('h_dean', '@trav scrap the taxi');
    await w.ask('h_dean', 'yes');
    expect(text(await w.ask('h_dean', '@trav did it go through?', "i didn't change the tab"))).toBe(
      offTabText('taxi', '€30'),
    );
  });

  it("with no recent change it stays the model's", async () => {
    const w = await barcelona();
    w.h.clock.advanceMs(30 * MIN);
    expect(text(await w.ask('h_dean', '@trav did that work?', 'did what work?'))).toBe(
      'did what work?',
    );
  });

  it('a minor keeps the balance line', async () => {
    const w = await barcelona();
    makeMinor(w.h);
    await w.ask('h_dean', '@trav scrap the taxi');
    await w.ask('h_dean', 'yes');
    const r = await w.ask('h_crowley', '@trav did that work?', 'yep, took it off');
    expect(text(r)).not.toMatch(/took it off|off the tab/u);
    expect(r.note).toMatch(/^balances?:/u);
  });
});

describe('T-591: the "which one?" hint in a USD trip', () => {
  it('TCI "@trav that was 40 not 14" with nothing at $14: "$40"', async () => {
    const w = tci();
    await w.say('h_mom', '@trav i paid $22 for the taxi, split with everyone');
    expect(text(await w.say('h_mom', '@trav that was 40 not 14'))).toBe(
      'which one? say it like "@trav the taxi was $40", or reply to its logged line',
    );
  });
});
