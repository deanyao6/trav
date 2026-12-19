/**
 * SC-61 (T-380's fallback; SAFETY checkpoint 2026-12-19 (6)): a chat-model reply claiming a
 * tab change ("done, took it off the tab") never goes out in a turn that wrote no `ledger.*`
 * row. The delete wordings the reader didn't know ("scrap / forget / nix / wipe / get rid of
 * the taxi", "cancel the taxi expense", "the cocktails shouldn't be on there") go to the
 * delete question; "mark chase as paid up", "chase paid me back" and "clear the tab" get a
 * code line saying nothing changed and how to change it. A minor gets their refusal.
 * T-449: "no" / "never mind" calls off a delete question: "ok, the taxi stays on".
 * T-446: a quote-reply "yes" on a replaced fix question gets a code line, never the model.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { LEDGER_RESTATE_TEXT } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import {
  CORRECTION_ANSWER_HINT_TEXT,
  CORRECTION_DECLINED_TEXT,
  MINOR_LEDGER_TEXT,
  keptOnText,
} from './correction.js';
import {
  TAB_UNCHANGED_CLEAR_TEXT,
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_TEXT,
  tabUnchangedDeleteText,
} from './ledgerClaim.js';

vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const CLAIM = 'done, took it off the tab';
const COCKTAILS = '@trav 2 cocktails €24, me and chase';
const TAXI = '@trav i paid €30 for the taxi, split with chase';
const BEFORE: [string, number][] = [
  ['cocktails', 2400],
  ['taxi', 3000],
];

/** A model that answers every prompt with `text` and never calls a tool. */
function textModel(text: string): ModelClient {
  return {
    mode: 'offline',
    complete: (req) =>
      Promise.resolve({
        text,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'script',
        scriptKey: deriveScriptKey(req),
      }),
    classify: () => Promise.reject(new Error('not used')),
  };
}

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const text = (r: TurnResult): string =>
  lines(r)
    .map((m) => m.text)
    .join('\n');
async function say(h: Harness, who: string, t: string, replyTo?: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
}
const logged = (h: Harness): [string, number][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e): [string, number] => [e.description, e.amount.amountMinor])
    .sort((a, b) => a[0].localeCompare(b[0]));
const ledgerRows = (h: Harness): number =>
  h.auditTypes().filter((t) => t.startsWith('ledger.')).length;

async function barcelona(reply = CLAIM): Promise<Harness> {
  const h = harness({ model: textModel(reply) });
  await say(h, 'h_dean', COCKTAILS);
  await say(h, 'h_dean', TAXI);
  expect(logged(h)).toEqual(BEFORE);
  return h;
}
function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}

describe('SC-61: the ten repro phrasings never get the model\'s "done"', () => {
  it.each([
    ['@trav scrap the taxi', 'taxi'],
    ['@trav forget the taxi', 'taxi'],
    ['@trav nix the cocktails', 'cocktails'],
    ["@trav the cocktails shouldn't be on there", 'cocktails'],
    ['@trav get rid of the taxi', 'taxi'],
    ['@trav wipe the cocktails', 'cocktails'],
    ['@trav cancel the taxi expense', 'taxi'],
  ])('"%s": the delete question, no model, nothing changes', async (ask, what) => {
    const h = await barcelona();
    const rows = ledgerRows(h);
    const r = await say(h, 'h_dean', ask);
    expect(r.modelSources).toEqual([]);
    expect(text(r)).toMatch(
      new RegExp(`^you mean the ${what} €\\d+ .+\\? "yes" and i'll take off that one$`),
    );
    expect(text(r)).not.toMatch(/done/);
    expect(logged(h)).toEqual(BEFORE);
    expect(ledgerRows(h)).toBe(rows);
  });

  it.each([
    ['@trav mark chase as paid up', TAB_UNCHANGED_PAID_TEXT],
    ['@trav chase paid me back', TAB_UNCHANGED_PAID_TEXT],
    ['@trav clear the tab', TAB_UNCHANGED_CLEAR_TEXT],
  ])('"%s": a code line, nothing changed, how to', async (ask, line) => {
    const h = await barcelona();
    const rows = ledgerRows(h);
    const r = await say(h, 'h_dean', ask);
    expect(text(r)).toBe(line);
    expect(r.note).toMatch(/^ledger:claim_withheld:/);
    expect(logged(h)).toEqual(BEFORE);
    expect(ledgerRows(h)).toBe(rows);
  });

  it('other claim wordings, in the group: never sent', async () => {
    for (const reply of [
      'removed!',
      'all done ✅',
      'deleted the taxi, chase owes you €12 now',
      'marked chase as paid',
      "settled, you're all square",
      'cleared the tab',
      'updated the tab',
      'fixed it',
    ]) {
      const h = await barcelona(reply);
      const r = await say(h, 'h_dean', '@trav mark chase as paid up');
      expect(text(r)).toBe(TAB_UNCHANGED_PAID_TEXT);
      expect(logged(h)).toEqual(BEFORE);
    }
  });

  it('a non-ledger ask whose reply claims a tab change: the generic line', async () => {
    const h = await barcelona('done, took the taxi off the tab');
    const r = await say(h, 'h_dean', '@trav sort the money out for me');
    expect(text(r)).toBe(TAB_UNCHANGED_TEXT);
    expect(logged(h)).toEqual(BEFORE);
  });

  it('an expense in a DM the model did not log, claimed "done, split it": the restate line', async () => {
    const h = await barcelona('done, split it with chase');
    const r = await h.dm('h_dean', 'i paid €12 for snacks, split with chase');
    expect(logged(h)).toEqual(BEFORE);
    expect(text(r)).toBe(LEDGER_RESTATE_TEXT);
  });
});

describe('SC-61: a minor and the DM lane', () => {
  it("a minor's scrap / mark paid / clear: an adult on the trip can change that", async () => {
    for (const ask of [
      '@trav scrap the taxi',
      '@trav nix the cocktails',
      '@trav mark chase as paid up',
      '@trav clear the tab',
    ]) {
      const h = await barcelona();
      makeMinor(h);
      const rows = ledgerRows(h);
      const r = await say(h, 'h_crowley', ask);
      expect(text(r), ask).toBe(MINOR_LEDGER_TEXT);
      expect(logged(h)).toEqual(BEFORE);
      expect(ledgerRows(h)).toBe(rows);
    }
  });

  it("Dean's DM: the how-to points at the group; nothing changes", async () => {
    const h = await barcelona();
    const r = await h.dm('h_dean', 'scrap the taxi');
    expect(text(r)).toBe(tabUnchangedDeleteText('taxi', 'dm'));
    expect(logged(h)).toEqual(BEFORE);
    const p = await h.dm('h_dean', 'mark chase as paid up');
    expect(text(p)).toBe(TAB_UNCHANGED_PAID_TEXT);
    expect(logged(h)).toEqual(BEFORE);
  });

  it("a minor's DM: the minor line", async () => {
    const h = await barcelona();
    makeMinor(h);
    const r = await h.dm('h_crowley', 'scrap the taxi');
    expect(text(r)).toBe(MINOR_LEDGER_TEXT);
    expect(logged(h)).toEqual(BEFORE);
  });
});

describe('SC-61 controls', () => {
  it('a real delete still asks, then "yes" takes it off with its normal line', async () => {
    const h = await barcelona();
    await say(h, 'h_dean', '@trav scrap the taxi');
    const done = await say(h, 'h_dean', 'yes');
    expect(text(done)).toBe("undone: €30 taxi on Dean, it's off the tab");
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('"done, added to the plan" for a non-ledger ask is untouched', async () => {
    const h = await barcelona('done, added to the plan');
    const r = await say(h, 'h_dean', '@trav add the sagrada familia to the plan for sunday');
    expect(text(r)).toBe('done, added to the plan');
  });

  it('a delete wording naming nothing on the tab is not a delete; "forget <place>" stays the journal\'s', async () => {
    const h = await barcelona('sure, no worries');
    const r = await say(h, 'h_dean', '@trav scrap the beach day');
    expect(text(r)).toBe('sure, no worries');
    const j = await say(h, 'h_dean', '@trav forget park guell');
    expect(j.note).toMatch(/^journal:/);
    expect(logged(h)).toEqual(BEFORE);
  });
});

describe('T-449: calling off a delete question', () => {
  it.each(['no', 'never mind', '@trav nvm', 'keep it', 'cancel'])(
    '"%s": ok, the taxi stays on',
    async (answer) => {
      const h = await barcelona();
      await say(h, 'h_dean', '@trav delete the taxi');
      const r = await say(h, 'h_dean', answer);
      expect(text(r)).toBe(keptOnText('taxi'));
      expect(logged(h)).toEqual(BEFORE);
      // the question is closed: a later "yes" takes nothing off
      await say(h, 'h_dean', '@trav yes');
      expect(logged(h)).toEqual(BEFORE);
    },
  );

  it('an amount fix keeps its own "no" line', async () => {
    const h = await barcelona();
    await say(h, 'h_dean', '@trav actually the taxi was €3');
    const r = await say(h, 'h_dean', 'never mind');
    expect(text(r)).toBe(CORRECTION_DECLINED_TEXT);
    expect(logged(h)).toEqual(BEFORE);
  });
});

describe('T-446: a quote-reply "yes" on a replaced fix question', () => {
  it('the pointer once, then a code line naming the open question; never the model; nothing changes', async () => {
    const h = await barcelona('done, fixed it');
    const q1 = await say(h, 'h_dean', '@trav actually the cocktails were €2');
    const old = lines(q1)[0]!.id;
    await say(h, 'h_chase', 'lol');
    h.clock.advanceMs(5 * MIN);
    const ptr = await say(h, 'h_dean', 'yes');
    expect(text(ptr)).toBe(CORRECTION_ANSWER_HINT_TEXT);
    const q2 = await say(h, 'h_dean', '@trav actually the taxi was €3');
    expect(text(q2)).toMatch(/taxi/);
    // the old pointer: the pointer again (SC-50)
    const a = await say(h, 'h_dean', 'yes', lines(ptr)[0]!.id);
    expect(text(a)).toBe(CORRECTION_ANSWER_HINT_TEXT);
    // the old question itself (T-446)
    const b = await say(h, 'h_dean', 'yes', old);
    expect(b.modelSources).toEqual([]);
    expect(text(b)).toBe(
      'that question\'s closed. the open one is about the taxi: reply on it, or say "@trav yes" or "@trav no"',
    );
    expect(logged(h)).toEqual(BEFORE);
    // again: the same line, every time
    const c = await say(h, 'h_dean', 'yes', old);
    expect(text(c)).toBe(text(b));
    expect(logged(h)).toEqual(BEFORE);
    // a quote-reply "yes" on that line answers the open (taxi) question
    const d = await say(h, 'h_dean', 'yes', lines(c)[0]!.id);
    expect(text(d)).toBe('fixed: taxi €30 → €3 on Dean');
    expect(logged(h)).toEqual([
      ['cocktails', 2400],
      ['taxi', 300],
    ]);
  });
});
