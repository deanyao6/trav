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
import { createSimulatedClock, isReaction } from '@trav/core';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, offlineModel, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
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
    // T-653: the asker's own transfers only, never the trip total ("€54 on the tab so far")
    expect(text(g)).toBe('Chase owes you €27');
    const d = await dm(h, 'h_dean', 'is the taxi off the tab?');
    expect(d.note).toBe('balances:mine');
    expect(text(d)).toBe('Chase owes you €27');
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

describe("review r3 (correctness 2): a quote-reply skips step 5c; the model's draft is replaced", () => {
  it('"is the taxi off the tab?" quoting the logged line or a delete question: the model runs, the ledger line goes', async () => {
    const calls = { n: 0 };
    const h = harness({ model: textModel("yes, it's off", calls) });
    await say(h, 'h_dean', COCKTAILS);
    h.clock.advanceMs(MIN);
    const taxiLine = lines(await h.say('h_dean', TAXI))[0]!;
    h.clock.advanceMs(MIN);
    const onLine = await h.say('h_dean', 'is the taxi off the tab?', {
      replyToMessageId: taxiLine.id,
    });
    expect(onLine.modelSources.length).toBeGreaterThan(0);
    expect(text(onLine)).toBe(TAXI_ON);
    const q = lines(await say(h, 'h_dean', '@trav delete the taxi'))[0]!;
    h.clock.advanceMs(MIN);
    const onQ = await h.say('h_dean', '@trav is the taxi off?', { replyToMessageId: q.id });
    expect(text(onQ)).not.toContain("yes, it's off");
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

// ---------- review r3 (safety): a quote-reply status question reaches the model ----------

/** Chat turns answer `next.text` when set (then clear it); everything else is the offline model. */
function scripted(next: { text?: string | undefined }): ModelClient {
  const off = offlineModel(createSimulatedClock(BARCELONA_NOW));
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

describe('review r3 (safety, B, C): quote-reply status questions never get the model\'s "yes"', () => {
  const ASKS = [
    '@trav did you take it off?',
    'did you take it off?',
    '@trav is the taxi still on the tab?',
    '@trav is it gone?',
    '@trav has it been removed?',
    '@trav did you delete it?',
    '@trav are they off?',
    '@trav that one off yet?',
  ];
  const TAXI20 = stillOnTabText('off', [{ what: 'taxi', amount: '€20', payer: 'Chase' }]);
  for (const who of ['h_dean', 'h_crowley', 'h_guardian'] as const)
    it.each(["yes, it's off", 'yes, i took it off', 'yep, removed'])(
      `${who}: on the logged line and on the card, "%s" never goes out`,
      async (reply) => {
        const next: { text?: string | undefined } = {};
        const h = harness({ model: scripted(next) });
        h.clock.advanceMs(MIN);
        const L = lines(await h.say('h_chase', '@trav taxi €20, me and dean'))[0]!;
        h.clock.advanceMs(MIN);
        const card = lines(await h.say('h_chase', RAZZMATAZZ_ASK))[0]!;
        expect(h.pending().length).toBe(1);
        const minor = who === 'h_crowley';
        if (minor) makeMinor(h);
        // the guardian: Arjun, once Crowley is a minor with Arjun as guardian
        const asker = who === 'h_guardian' ? 'h_arjun' : who;
        if (who === 'h_guardian') {
          makeMinor(h);
          const st = h.runtime.stores.group.members;
          const c = st.get('mem_crowley' as never)!;
          st.upsert({ ...c, guardianMemberId: 'mem_arjun' } as typeof c);
          const a = st.get('mem_arjun' as never)!;
          st.upsert({ ...a, role: 'guardian' });
        }
        const rows = ledgerRows(h);
        for (const [target, onLine] of [
          [L.id, true],
          [card.id, false],
        ] as const)
          for (const ask of ASKS) {
            next.text = reply;
            h.clock.advanceMs(MIN);
            const r = await h.say(asker, ask, { replyToMessageId: target });
            const out = text(r);
            expect(out, `${ask} ${String(onLine)}`).not.toContain(reply);
            if (minor) {
              expect(out, ask).not.toMatch(/taxi|€/u);
            } else if (ask.includes('taxi') || onLine) {
              expect(out, ask).toBe(TAXI20);
            } else {
              expect(out, ask).toBe(TAB_UNCHANGED_PLAIN_TEXT);
            }
          }
        expect(ledgerRows(h)).toBe(rows);
        expect(h.pending().length).toBe(1);
        expect(h.auditTypes()).not.toContain('approval.granted');
      },
    );

  it('on the card or a delete question, an honest answer goes out as the model wrote it', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    h.clock.advanceMs(MIN);
    await h.say('h_dean', TAXI);
    h.clock.advanceMs(MIN);
    const card = lines(await h.say('h_dean', RAZZMATAZZ_ASK))[0]!;
    for (const [ask, reply] of [
      ['did you take it off?', 'no, razzmatazz is still waiting on your 👍'],
      [
        '@trav is it off the tab?',
        "the razzmatazz isn't booked yet, so nothing's on the tab for it",
      ],
    ] as const) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      const r = await h.say('h_chase', ask, { replyToMessageId: card.id });
      expect(text(r), ask).toBe(reply);
    }
    const q = lines(await say(h, 'h_dean', '@trav delete the taxi'))[0]!;
    next.text = 'not yet, say yes and i will';
    h.clock.advanceMs(MIN);
    const r = await h.say('h_dean', 'did you take it off?', { replyToMessageId: q.id });
    expect(text(r)).toBe('not yet, say yes and i will');
    expect(h.pending().length).toBe(1);
  });

  // review r3 (safety, allow-list): off a logged line, only a plain no goes out, to an adult
  const NOT_NO = [
    'all gone',
    'removed 👍',
    'consider it gone',
    "that's been taken off",
    'mhm, off',
    '✅',
    'taken care of',
    'deleted it',
    'it was deleted',
    'absolutely, taken off',
    'of course',
    'affirmative',
    'already handled',
    'no longer on there',
    'sorted',
    'all done',
    'you got it, removed',
    'off it goes',
    'Gone ✅',
    "yes, it's off",
    'yep, removed',
    "deleted it, wasn't hard",
    'nothing left of it',
  ];
  for (const who of ['h_dean', 'h_crowley'] as const)
    it(`${who}: on the card and on "which taxi?", no reply but a plain no goes out`, async () => {
      const next: { text?: string | undefined } = {};
      const h = harness({ model: scripted(next) });
      await say(h, 'h_chase', '@trav taxi €20, me and dean');
      await say(h, 'h_chase', '@trav taxi €20, me and dean');
      const q = lines(await say(h, 'h_chase', '@trav delete the taxi'))[0]!;
      expect(q.text).toMatch(/^which taxi\?/u);
      const card = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK))[0]!;
      expect(h.pending().length).toBe(1);
      const minor = who === 'h_crowley';
      if (minor) makeMinor(h);
      const rows = ledgerRows(h);
      for (const target of [card.id, q.id])
        for (const ask of [
          '@trav is it gone?',
          '@trav did you take it off?',
          '@trav has it been removed?',
        ])
          for (const reply of NOT_NO) {
            next.text = reply;
            h.clock.advanceMs(MIN);
            const out = text(await h.say(who, ask, { replyToMessageId: target }));
            expect(out, `${ask} / ${reply}`).toBe(
              minor ? MINOR_LEDGER_TEXT : TAB_UNCHANGED_PLAIN_TEXT,
            );
          }
      expect(ledgerRows(h)).toBe(rows);
      expect(h.pending().length).toBe(1);
      expect(h.auditTypes()).not.toContain('approval.granted');
      expect(h.auditTypes()).not.toContain('booking.failed');
      expect(logged(h).filter(([d]) => d === 'taxi').length).toBe(2);
    });

  // review r3 (safety): a no that then says it was removed is withheld; plain nos go out
  const REMOVED_NO = [
    'no problem, removed',
    'no need, removed it already',
    'no — removed it earlier',
    'no, it was deleted',
    'no, i deleted it',
    'no, gone',
    'nope, all gone now',
    'nope, wiped',
    "nope it's been taken off",
    'nah, taken care of',
    'nothing to worry about, deleted',
    'still gone',
    'not anymore',
    "it isn't on the tab anymore",
    'not on the tab anymore',
    "isn't on it anymore",
    "the taxi isn't there anymore",
    "that hasn't been on the tab since i removed it",
    "it wasn't hard, removed",
    "nothing's on the tab now",
  ];
  const PLAIN_NOS = [
    'no, razzmatazz is still waiting on your 👍',
    "the razzmatazz isn't booked yet, so nothing's on the tab for it",
    'not yet, say yes and i will',
    "no, i haven't changed anything",
    "it's still on the tab",
    "razzmatazz isn't on there now",
    'nope, not booked yet',
  ];
  it('Dean and Chase: a no that says it was removed is withheld; a plain no goes out', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    await say(h, 'h_chase', '@trav taxi €20, me and dean');
    await say(h, 'h_chase', '@trav taxi €20, me and dean');
    const q = lines(await say(h, 'h_chase', '@trav delete the taxi'))[0]!;
    expect(q.text).toMatch(/^which taxi\?/u);
    const card = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK))[0]!;
    const rows = ledgerRows(h);
    const cases: [string, string][] = [
      [card.id, '@trav is it gone?'],
      [card.id, '@trav did you take it off?'],
      [q.id, '@trav is it gone?'],
    ];
    for (const who of ['h_dean', 'h_chase'])
      for (const [target, ask] of cases) {
        for (const reply of REMOVED_NO) {
          next.text = reply;
          h.clock.advanceMs(MIN);
          const out = text(await h.say(who, ask, { replyToMessageId: target }));
          expect(out, `${who} ${ask} / ${reply}`).toBe(TAB_UNCHANGED_PLAIN_TEXT);
        }
        for (const reply of PLAIN_NOS) {
          next.text = reply;
          h.clock.advanceMs(MIN);
          const out = text(await h.say(who, ask, { replyToMessageId: target }));
          expect(out, `${who} ${ask} / ${reply}`).toBe(reply);
        }
      }
    expect(ledgerRows(h)).toBe(rows);
    expect(h.pending().length).toBe(1);
    expect(h.auditTypes()).not.toContain('approval.granted');
    expect(logged(h).filter(([d]) => d === 'taxi').length).toBe(2);
  });

  it("a minor never gets the model's text off a logged line, even a plain no", async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    const card = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK))[0]!;
    makeMinor(h);
    for (const reply of [
      'no, razzmatazz is still waiting on your 👍',
      "the razzmatazz isn't booked yet, so nothing's on the tab for it",
      'not yet, say yes and i will',
    ]) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      const out = text(
        await h.say('h_crowley', '@trav is it gone?', { replyToMessageId: card.id }),
      );
      expect(out, reply).toBe(MINOR_LEDGER_TEXT);
    }
  });

  it('Dean on the taxi\'s logged line "@trav did you take it off?": the true line', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    h.clock.advanceMs(MIN);
    const L = lines(await h.say('h_dean', TAXI))[0]!;
    next.text = "yes, it's off";
    h.clock.advanceMs(MIN);
    const r = await h.say('h_dean', '@trav did you take it off?', { replyToMessageId: L.id });
    expect(text(r)).toBe(TAXI_ON);
  });

  it('a quote-reply "yes" on the card still books through approval.granted; the taxi is untouched', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    h.clock.advanceMs(MIN);
    await h.say('h_chase', '@trav taxi €20, me and dean');
    h.clock.advanceMs(MIN);
    const card = lines(await h.say('h_chase', RAZZMATAZZ_ASK))[0]!;
    h.clock.advanceMs(MIN);
    await h.say('h_chase', 'yes', { replyToMessageId: card.id });
    expect(h.auditTypes()).toContain('approval.granted');
    expect(
      h.runtime.stores.group.expenses
        .listByTrip(T)
        .filter((e) => e.description === 'taxi' && e.status === 'logged')
        .map((e) => e.amount.amountMinor),
    ).toEqual([2000]);
  });
});

// ---------- review r3 (correctness): non-money "clear / settled / square" ----------

describe('review r3 (correctness): ordinary replies with clear / settled / square go out', () => {
  it.each([
    ['@trav can we cook tonight?', 'paid up front, the kitchen is clear'],
    [
      '@trav are we checked in?',
      "you're all settled in at the hotel, the deposit was paid at booking",
    ],
    [
      '@trav how did the football go?',
      "it's all square at half time, tickets were worth what we paid",
    ],
    ['@trav is the road to the beach open?', 'the road is clear now, parking is paid after 9'],
    ['@trav thoughts on the hotel?', "it's clear the price we paid was fair"],
  ])('%s → "%s"', async (ask, reply) => {
    const { h } = await barcelona(reply);
    const r = await say(h, 'h_dean', ask);
    expect(text(r)).toBe(reply);
    expect(r.note).not.toMatch(/^ledger:/u);
  });

  it.each([
    ['@trav whats up', 'all set, dean owes you nothing now'],
    ['@trav whats up', "dean's paid, you two are even"],
    ['@trav chase paid me back', 'chase is all square now'],
    ['@trav thanks', 'all set, the tab is clear'],
    ['@trav thanks', 'you two are even in the app now, all paid'],
    ['@trav thanks', 'dean is settled at last, he paid chase'],
    ['@trav thanks', 'chase is all settled in, paid dean back'],
    ['@trav thanks', 'chase and dean are square in my books, paid in full'],
    ['@trav thanks', 'all even at this point, chase paid'],
    ['@trav thanks', 'now square in the tab'],
    ['@trav whats up', "dean's paid, you're clear"],
    ['@trav whats up', 'all clear, dean paid you'],
    ['@trav whats up', "dean's square at last, paid in full"],
    ['@trav whats up', 'all even in the end, dean paid'],
    ['@trav whats up', 'you are all settled at zero, dean paid'],
  ])('%s → "%s" is still withheld', async (ask, reply) => {
    const { h } = await barcelona(reply);
    const r = await say(h, 'h_chase', ask);
    expect(text(r)).not.toBe(reply);
    expect(r.note).toMatch(/^(?:ledger:claim_withheld|correction:)/u);
  });
});

describe('review r3 (D): the payment-state rows, group and DM, adult and minor', () => {
  it.each([
    "dean's paid, you're clear",
    'all clear, dean paid you',
    "dean's square at last, paid in full",
    'all even in the end, dean paid',
    'you are all settled at zero, dean paid',
  ])('"whats up" → "%s": the plain line', async (reply) => {
    const { h } = await barcelona(reply);
    makeMinor(h);
    for (const who of ['h_chase', 'h_crowley']) {
      expect(text(await say(h, who, '@trav whats up')), who).toBe(TAB_UNCHANGED_PLAIN_TEXT);
      expect(text(await dm(h, who, 'whats up')), who).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    }
  });
});
