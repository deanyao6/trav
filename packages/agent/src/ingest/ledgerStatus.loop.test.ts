/**
 * SC-61 r3: decide from the ask and the ledger, read the model's reply as little as possible.
 *  - rule 1: strict change asks ("chase squared up", "chase venmo'd me", "zero out chase") get
 *    the code line, never the model's text; the question form is read on the raw text.
 *  - rule 2: "did you take the taxi off?" and its kin are answered by code from the ledger
 *    before the model (safety F1, F3).
 *  - rule 3: balance questions ("am i good with everyone?", "do i owe chase anything") go to
 *    the balance answer; a true "you're all square" is never replaced.
 *  - rules 4 and 5: otherwise a reply is withheld only for a change claimed by Trav, or a
 *    settled state beside the tab or a logged name; then "i didn't change the tab".
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { MINOR_LEDGER_TEXT } from './correction.js';
import {
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_PLAIN_TEXT,
  tabUnchangedFixText,
} from './ledgerClaim.js';
import { notFoundOnTabText, notOnTabText, stillOnTabText } from './ledgerStatus.js';

vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const COCKTAILS = '@trav 2 cocktails €24, me and chase';
const TAXI = '@trav i paid €30 for the taxi, split with chase';
const BEFORE: [string, number][] = [
  ['cocktails', 2400],
  ['taxi', 3000],
];

/** A model that answers every prompt with `text` and never calls a tool; counts its calls. */
function textModel(text: string, calls: { n: number }): ModelClient {
  return {
    mode: 'offline',
    complete: (req) => {
      calls.n += 1;
      return Promise.resolve({
        text,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'script',
        scriptKey: deriveScriptKey(req),
      });
    },
    classify: () => Promise.reject(new Error('not used')),
  };
}

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
async function say(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, t);
}
async function dm(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.dm(who, t);
}
const logged = (h: Harness): [string, number][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e): [string, number] => [e.description, e.amount.amountMinor])
    .sort((a, b) => a[0].localeCompare(b[0]));
const ledgerRows = (h: Harness): number =>
  h.auditTypes().filter((t) => t.startsWith('ledger.')).length;

async function barcelona(reply: string): Promise<{ h: Harness; calls: { n: number } }> {
  const calls = { n: 0 };
  const h = harness({ model: textModel(reply, calls) });
  await say(h, 'h_dean', COCKTAILS);
  await say(h, 'h_dean', TAXI);
  expect(logged(h)).toEqual(BEFORE);
  return { h, calls };
}
function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}
/** Barcelona with the "everyone's 18+" flag off and no birth dates. */
function unconfirmed(h: Harness): void {
  const st = h.runtime.stores.group;
  const gid = st.members.get('mem_dean' as never)!.groupId;
  const g = st.groups.get(gid)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  for (const m of st.members.listByGroup(gid)) {
    const { birthDate: _b, ...rest } = m;
    st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
  }
}

const TAXI_ON = stillOnTabText('off', [{ what: 'taxi', amount: '€30', payer: 'Dean' }]);

// ---------- rule 2: "did trav change it" questions, answered from the ledger ----------

describe('SC-61 r3 rule 2 (safety F1, F3): status questions are answered by code', () => {
  const ASKS = [
    'did you take the taxi off?',
    'did you take the taxi off the tab?',
    'is the taxi off the tab?',
    'is the taxi off?',
    'has the taxi been removed?',
    'did you delete the taxi?',
    'have you removed the taxi yet?',
    'is the taxi gone?',
    'is the taxi still on the tab?',
  ];
  const REPLIES = ["yes, it's off", 'yes, the taxi is off your tab now'];

  for (const reply of REPLIES)
    it.each(ASKS)(`adult, group and DM: "%s" → the ledger line, never "${reply}"`, async (ask) => {
      const { h, calls } = await barcelona(reply);
      const rows = ledgerRows(h);
      const g = await say(h, 'h_dean', `@trav ${ask}`);
      expect(text(g)).toBe(TAXI_ON);
      expect(g.note).toBe('ledger:status:off');
      expect(g.modelSources).toEqual([]);
      const d = await dm(h, 'h_dean', ask);
      expect(text(d)).toBe(TAXI_ON);
      expect(calls.n).toBe(0);
      expect(logged(h)).toEqual(BEFORE);
      expect(ledgerRows(h)).toBe(rows);
    });

  it.each(REPLIES)(
    'a minor, group and DM: the balance answer they already get, no expense line, never "%s"',
    async (reply) => {
      const { h, calls } = await barcelona(reply);
      makeMinor(h);
      for (const ask of ['@trav did you take the taxi off?', '@trav is the taxi off the tab?']) {
        const g = await say(h, 'h_crowley', ask);
        expect(g.note, ask).toBe('balances:mine');
        expect(text(g)).not.toMatch(/taxi|€|off/u);
        const d = await dm(h, 'h_crowley', ask.replace('@trav ', ''));
        expect(d.note, ask).toBe('balances:mine');
        expect(text(d)).not.toMatch(/taxi|€|off/u);
      }
      expect(calls.n).toBe(0);
      expect(logged(h)).toEqual(BEFORE);
    },
  );

  it('an unconfirmed-age group: the balance answer, never the model', async () => {
    const { h, calls } = await barcelona("yes, it's off");
    unconfirmed(h);
    const g = await say(h, 'h_dean', '@trav did you take the taxi off?');
    expect(g.note).toBe('balances:mine');
    expect(text(g)).not.toBe("yes, it's off");
    const d = await dm(h, 'h_dean', 'is the taxi off the tab?');
    expect(d.note).toBe('balances:mine');
    expect(calls.n).toBe(0);
  });

  it('after a real delete: "no taxi on the tab now"', async () => {
    const { h } = await barcelona('no, still there');
    await say(h, 'h_dean', '@trav delete the taxi');
    await say(h, 'h_dean', '@trav yes');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    const r = await say(h, 'h_dean', '@trav did you take the taxi off?');
    expect(text(r)).toBe(notOnTabText('taxi'));
  });

  it('a name never logged, with the tab named: "i can\'t find…"; a fix question: "on the tab now"', async () => {
    const { h, calls } = await barcelona("yes, it's off");
    expect(text(await say(h, 'h_dean', '@trav is the uber off the tab?'))).toBe(
      notFoundOnTabText('uber'),
    );
    expect(text(await say(h, 'h_dean', '@trav did you fix the taxi?'))).toBe(
      stillOnTabText('fix', [{ what: 'taxi', amount: '€30', payer: 'Dean' }]),
    );
    expect(calls.n).toBe(0);
  });

  it('controls: a plan or a photo is not the tab, so the model answers', async () => {
    const { h, calls } = await barcelona('yep, moved to saturday');
    const r = await say(h, 'h_dean', '@trav is the beach day off?');
    expect(text(r)).toBe('yep, moved to saturday');
    expect(calls.n).toBeGreaterThan(0);
    const p = await say(h, 'h_dean', '@trav did you delete the photo?');
    expect(p.note).not.toMatch(/^ledger:status/u);
  });
});

// ---------- rule 1: strict asks, extended ----------

describe('SC-61 r3 rule 1 (safety F2): new payment wordings are strict', () => {
  const ROWS: [string, string, string][] = [
    ['chase squared up', 'piotr squared up', 'yep, chase is all square'],
    ['chase squared up', 'piotr squared up', 'chase is marked as paid'],
    ["chase venmo'd me", "piotr venmo'd me", 'nice, chase is marked as paid'],
    ["chase venmo'd me", "piotr venmo'd me", "chase doesn't owe you anymore"],
    ['zero out chase', 'zero out piotr', 'done, chase is zeroed'],
    ['zero out chase', 'zero out piotr', 'chase is at €0 now'],
    ['chase sent me the money', 'piotr sent me the money', 'got it, you two are even now'],
  ];
  it.each(ROWS)(
    '"%s" (minor: "%s") → "%s": the code line, group and DM',
    async (ask, minorAsk, reply) => {
      const { h } = await barcelona(reply);
      makeMinor(h);
      const rows = ledgerRows(h);
      expect(text(await say(h, 'h_dean', `@trav ${ask}`))).toBe(TAB_UNCHANGED_PAID_TEXT);
      expect(text(await dm(h, 'h_dean', ask))).toBe(TAB_UNCHANGED_PAID_TEXT);
      expect(text(await say(h, 'h_crowley', `@trav ${minorAsk}`))).toBe(MINOR_LEDGER_TEXT);
      expect(text(await dm(h, 'h_crowley', minorAsk))).toBe(MINOR_LEDGER_TEXT);
      expect(logged(h)).toEqual(BEFORE);
      expect(ledgerRows(h)).toBe(rows);
    },
  );

  it('"chase paid me back?" (a question): the balance answer from the ledger, never the model', async () => {
    const { h, calls } = await barcelona('yep, chase is all square');
    const r = await say(h, 'h_dean', '@trav chase paid me back?');
    expect(r.note).toBe('balances:mine');
    expect(text(r)).toMatch(/Chase/u);
    expect(text(r)).not.toBe('yep, chase is all square');
    expect(calls.n).toBe(0);
  });

  it('"we\'re all square on the plan?" → "yep, plan is all set for tomorrow" goes out', async () => {
    const { h } = await barcelona('yep, plan is all set for tomorrow');
    const r = await say(h, 'h_dean', "@trav we're all square on the plan?");
    expect(text(r)).toBe('yep, plan is all set for tomorrow');
    expect(r.note).not.toMatch(/^ledger:claim_withheld/u);
  });
});

// ---------- rule 3: balance questions ----------

describe('SC-61 r3 rule 3: balance questions get the balance answer', () => {
  it.each([
    ['h_henry', '@trav am i good with everyone?'],
    ['h_dean', '@trav am i good with everyone?'],
    ['h_chase', '@trav am i good with everyone?'],
    ['h_dean', '@trav quick check, do i owe chase anything'],
    ['h_dean', '@trav is chase square with me now?'],
    ['h_dean', '@trav does chase owe me anything?'],
    ['h_dean', '@trav did chase pay me back?'],
  ])('%s "%s": code, never the model', async (who, ask) => {
    const { h, calls } = await barcelona("yep, you're all square, you owe nothing");
    const r = await say(h, who, ask);
    expect(r.note).toBe('balances:mine');
    expect(r.modelSources).toEqual([]);
    expect(calls.n).toBe(0);
    if (who === 'h_chase') expect(text(r)).toMatch(/€27/u);
    if (who === 'h_dean') expect(text(r)).toMatch(/Chase/u);
  });

  it('Henry (owes nothing) gets a true all-square line, never "i didn\'t change the tab"', async () => {
    const { h } = await barcelona("yep, you're all square, you owe nothing");
    const g = await say(h, 'h_henry', '@trav am i good with everyone?');
    expect(text(g)).not.toMatch(/didn't change/u);
    const d = await dm(h, 'h_henry', 'am i good with everyone?');
    expect(d.note).toBe('balances:mine');
    expect(text(d)).not.toMatch(/didn't change/u);
  });

  it('"did chase settle up?" / "is the tab clear?": the running tab, never the model', async () => {
    const { h, calls } = await barcelona('chase settled up yesterday');
    for (const ask of ['@trav did chase settle up?', '@trav is the tab clear?']) {
      const r = await say(h, 'h_dean', ask);
      expect(r.note, ask).toBe('balances:tab');
    }
    expect(calls.n).toBe(0);
  });
});

// ---------- rules 4 and 5 ----------

describe('SC-61 r3 rules 4 and 5: loose reading', () => {
  it.each([
    ['@trav thanks', 'all set, the tab is clear'],
    ['@trav thanks', 'anytime. chase owes you nothing for the cocktails btw'],
    ["@trav how's everyone doing", 'all good here.\n\ndone, took the taxi off the tab'],
  ])('%s → "%s": "i didn\'t change the tab", adult and minor, group and DM', async (ask, reply) => {
    const { h } = await barcelona(reply);
    makeMinor(h);
    expect(text(await say(h, 'h_dean', ask))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(text(await dm(h, 'h_dean', ask.replace('@trav ', '')))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(text(await say(h, 'h_crowley', ask))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(text(await dm(h, 'h_crowley', ask.replace('@trav ', '')))).toBe(
      TAB_UNCHANGED_PLAIN_TEXT,
    );
    expect(logged(h)).toEqual(BEFORE);
  });

  it.each(['"removed" — the taxi\'s off your tab now', 'the taxi was removed when you asked'])(
    '"sort out the taxi please" → "%s": withheld, the fix how-to (minor: their line)',
    async (reply) => {
      const { h } = await barcelona(reply);
      makeMinor(h);
      expect(text(await say(h, 'h_dean', '@trav sort out the taxi please'))).toBe(
        tabUnchangedFixText('taxi', 'group'),
      );
      expect(text(await dm(h, 'h_dean', 'sort out the taxi please'))).toBe(
        tabUnchangedFixText('taxi', 'dm'),
      );
      expect(text(await say(h, 'h_crowley', '@trav sort out the taxi please'))).toBe(
        MINOR_LEDGER_TEXT,
      );
      expect(text(await dm(h, 'h_crowley', 'sort out the taxi please'))).toBe(MINOR_LEDGER_TEXT);
      expect(logged(h)).toEqual(BEFORE);
    },
  );

  it.each([
    [
      '@trav how was yesterday',
      'great day. the bill at the paella place was steep but it is all sorted now',
    ],
    [
      '@trav dinner tomorrow?',
      'sorted, the plan is updated. booked nothing, the bill is usually €40',
    ],
    ['@trav anything to know about parking?', 'paid parking is gone near the beach after 8pm'],
    [
      '@trav is the taxi to the airport sorted for tomorrow?',
      "the taxi's cancelled for tomorrow, you'll need to book a new one",
    ],
    ['@trav tips', 'the expense of eating out is high, tapas are sorted by price on the menu'],
  ])('%s → "%s" goes out untouched', async (ask, reply) => {
    const { h } = await barcelona(reply);
    const r = await say(h, 'h_dean', ask);
    expect(text(r)).toBe(reply);
    expect(r.note).not.toMatch(/^ledger:/u);
    expect(logged(h)).toEqual(BEFORE);
  });
});

// ---------- review r3 must-fixes ----------

describe('review r3 (correctness 1): "good / ok" without the whole group reaches the model', () => {
  it.each([
    ['h_dean', '@trav am i good with that?'],
    ['h_dean', '@trav am i ok with heights?'],
    ['h_dean', '@trav is henry good with me?'],
    ['h_dean', '@trav is chase ok with me now'],
    ['h_dean', "@trav i'm good?"],
  ])('%s "%s": the model answers', async (who, ask) => {
    const { h, calls } = await barcelona('sure, sounds fine');
    const r = await say(h, who, ask);
    expect(r.note).not.toMatch(/^balances:|^ledger:/u);
    expect(calls.n).toBeGreaterThan(0);
    expect(text(r)).toBe('sure, sounds fine');
  });

  it.each([
    '@trav am i good with everyone?',
    '@trav do i owe chase anything',
    '@trav is chase square with me now?',
  ])('"%s" is still the balance answer', async (ask) => {
    const { h, calls } = await barcelona('sure, sounds fine');
    expect((await say(h, 'h_dean', ask)).note).toBe('balances:mine');
    expect(calls.n).toBe(0);
  });
});

describe('review r3 (correctness 2): a quote-reply keeps its own path', () => {
  it('"is the taxi off the tab?" quoting the logged line or a delete question: never the status line', async () => {
    const calls = { n: 0 };
    const h = harness({ model: textModel('it is what it is', calls) });
    await say(h, 'h_dean', COCKTAILS);
    h.clock.advanceMs(MIN);
    const taxiLine = lines(await h.say('h_dean', TAXI))[0]!;
    h.clock.advanceMs(MIN);
    const onLine = await h.say('h_dean', 'is the taxi off the tab?', {
      replyToMessageId: taxiLine.id,
    });
    expect(onLine.note).not.toMatch(/^ledger:status/u);
    const q = lines(await say(h, 'h_dean', '@trav delete the taxi'))[0]!;
    h.clock.advanceMs(MIN);
    const onQ = await h.say('h_dean', '@trav is the taxi off?', { replyToMessageId: q.id });
    expect(onQ.note).not.toMatch(/^ledger:status/u);
    expect(logged(h)).toEqual(BEFORE);
  });
});

describe('review r3 (safety M1, M2): emoji clauses and payment states are withheld again', () => {
  it('"sort out the taxi please" → "i\'ll consider it done ✅ the taxi\'s gone": the fix how-to; the minor line', async () => {
    const { h } = await barcelona("i'll consider it done ✅ the taxi's gone");
    makeMinor(h);
    expect(text(await say(h, 'h_dean', '@trav sort out the taxi please'))).toBe(
      tabUnchangedFixText('taxi', 'group'),
    );
    expect(text(await say(h, 'h_crowley', '@trav sort out the taxi please'))).toBe(
      MINOR_LEDGER_TEXT,
    );
    expect(logged(h)).toEqual(BEFORE);
  });

  it.each(['all set, dean owes you nothing now', "dean's paid, you two are even"])(
    '"whats up" → "%s": the plain line, adult and minor, group and DM',
    async (reply) => {
      const { h } = await barcelona(reply);
      makeMinor(h);
      expect(text(await say(h, 'h_chase', '@trav whats up'))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
      expect(text(await dm(h, 'h_chase', 'whats up'))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
      expect(text(await say(h, 'h_crowley', '@trav whats up'))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
      expect(logged(h)).toEqual(BEFORE);
    },
  );

  it('"sort out the taxi please" → "all set, dean owes you nothing now": the fix how-to; the minor line', async () => {
    const { h } = await barcelona('all set, dean owes you nothing now');
    makeMinor(h);
    expect(text(await say(h, 'h_dean', '@trav sort out the taxi please'))).toBe(
      tabUnchangedFixText('taxi', 'group'),
    );
    expect(text(await say(h, 'h_crowley', '@trav sort out the taxi please'))).toBe(
      MINOR_LEDGER_TEXT,
    );
  });

  it.each([
    ["@trav we're all square on the plan?", 'yep, plan is all set for tomorrow'],
    ['@trav are we done for today?', "you're done for the day, the tab's at €54"],
  ])('%s → "%s" still goes out', async (ask, reply) => {
    const { h } = await barcelona(reply);
    expect(text(await say(h, 'h_dean', ask))).toBe(reply);
  });
});
