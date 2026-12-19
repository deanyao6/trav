/**
 * SC-38 / T-326 (D-090): on the Barcelona friends trip, "@trav the taxi was
 * 25" (no correction word) naming an expense the asker logged or paid today is
 * read as a fix through the existing correction path ("change the €20 taxi to
 * €25, or a new one?"), never logged as a second expense. "wait the boat was
 * 50" and "the wine was $50 not $45" are fixes too (USD and EUR). Someone
 * else's expense of that name is never changed: only "log a new one?". No
 * match: the expense reader as before.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import {
  CORRECTION_MERGED_TEXT,
  CORRECTION_NOTHING_ADDED_TEXT,
  MINOR_LEDGER_TEXT,
} from './correction.js';

vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const TAXI = '@trav taxi €20, me and chase';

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
async function merged(h: Harness, who: string, t: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  const ev = await h.channel.injectMessage({ from: who, text: t });
  return h.runtime.agent.handleInbound({
    ...ev,
    mergedMessageIds: [`${ev.messageId}_0`, `${ev.messageId}_1`],
  });
}
const logged = (h: Harness): [string, number][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e) => [e.description, e.amount.amountMinor]);
function usd(): Harness {
  const h = harness();
  const trip = h.runtime.stores.group.trips.get(T)!;
  h.runtime.stores.group.trips.update({ ...trip, currency: 'USD' });
  return h;
}
function makeMinor(h: Harness): void {
  const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
  h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
}

describe('SC-38: "@trav the taxi was 25" names a logged expense', () => {
  it.each(['@trav the taxi was 25', '@trav the taxi was €25', 'trav, the taxi was 25 euros'])(
    '"%s": the fix question, never a second expense; "change" edits it',
    async (t) => {
      const h = harness();
      await say(h, 'h_dean', TAXI);
      await say(h, 'h_piotr', 'lol');
      const q = await say(h, 'h_dean', t);
      expect(q.note).toBe('correction:change_or_new');
      expect(text(q)).toBe('change the €20 taxi to €25, or a new one?');
      expect(logged(h)).toEqual([['taxi', 2000]]);
      expect(text(await say(h, 'h_dean', '@trav change it'))).toBe('fixed: taxi €20 → €25 on Dean');
      expect(logged(h)).toEqual([['taxi', 2500]]);
    },
  );

  it('"yes" right after the question changes it; "a new one" logs a second one only when asked', async () => {
    const yes = harness();
    await say(yes, 'h_dean', TAXI);
    await say(yes, 'h_dean', '@trav the taxi was 25');
    expect(text(await say(yes, 'h_dean', 'yes'))).toBe('fixed: taxi €20 → €25 on Dean');
    const fresh = harness();
    await say(fresh, 'h_dean', TAXI);
    await say(fresh, 'h_dean', '@trav the taxi was 25');
    // "a new one": the original line goes through the expense reader, as before
    const n = await say(fresh, 'h_dean', '@trav a new one');
    expect(text(n)).toBe("who's in on the €25 taxi, everyone or just some of you?");
    await say(fresh, 'h_dean', 'me and chase');
    expect(logged(fresh)).toEqual([
      ['taxi', 2000],
      ['taxi', 2500],
    ]);
  });

  it('"@trav wait the boat was 50": confirmed first, then fixed', async () => {
    const h = harness();
    await say(h, 'h_dean', '@trav boat €40, me and chase');
    const q = await say(h, 'h_dean', '@trav wait the boat was 50');
    expect(text(q)).toBe('change the €40 boat on Dean to €50? "yes" and i\'ll do it');
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: boat €40 → €50 on Dean');
    expect(logged(h)).toEqual([['boat', 5000]]);
  });

  it('the same amount again: "another one?", never logged twice silently', async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    const q = await say(h, 'h_dean', '@trav the taxi was €20');
    expect(q.note).toBe('correction:another');
    expect(text(await say(h, 'h_dean', 'no'))).toBe(CORRECTION_NOTHING_ADDED_TEXT);
    expect(logged(h)).toEqual([['taxi', 2000]]);
  });

  it('someone else\'s taxi: never changed, only "log a new one?"; no adds nothing', async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    const q = await say(h, 'h_chase', '@trav the taxi was 25');
    expect(q.note).toBe('correction:new_only');
    expect(text(q)).toMatch(/^already have a €20 taxi on Dean from .+\. log a new €25 one\?$/);
    expect(logged(h)).toEqual([['taxi', 2000]]);
    // "change it" is no answer to that question: the taxi stays Dean's €20
    await say(h, 'h_chase', '@trav change it');
    expect(logged(h)).toEqual([['taxi', 2000]]);
    const again = harness();
    await say(again, 'h_dean', TAXI);
    await say(again, 'h_chase', '@trav the taxi was 25');
    expect(text(await say(again, 'h_chase', 'no'))).toBe(CORRECTION_NOTHING_ADDED_TEXT);
    expect(logged(again)).toEqual([['taxi', 2000]]);
  });

  it('a minor changes nothing and logs nothing', async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    makeMinor(h);
    const r = await say(h, 'h_crowley', '@trav the taxi was 25');
    expect(text(r)).toBe(MINOR_LEDGER_TEXT);
    expect(logged(h)).toEqual([['taxi', 2000]]);
  });

  it('a merged burst may ask, but a merged answer changes nothing', async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    const q = await merged(h, 'h_dean', '@trav the taxi was 25');
    expect(q.note).toBe('correction:change_or_new');
    const m = await merged(h, 'h_dean', '@trav change it');
    expect(text(m)).toBe(CORRECTION_MERGED_TEXT);
    expect(logged(h)).toEqual([['taxi', 2000]]);
  });

  it('a forwarded "the taxi was 25" is silent and changes nothing', async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    h.clock.advanceMs(MIN);
    const ev = await h.channel.injectMessage({ from: 'h_dean', text: '@trav the taxi was 25' });
    const r = await h.runtime.agent.handleInbound({ ...ev, forwarded: true });
    expect(lines(r)).toEqual([]);
    expect(logged(h)).toEqual([['taxi', 2000]]);
  });

  it("no match keeps today's behaviour: nothing of that name, or only yesterday's", async () => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    const r = await say(h, 'h_dean', '@trav the dinner was 84');
    expect(r.note).toBe('expense:clarify:participants');
    const y = harness();
    await say(y, 'h_dean', TAXI);
    y.clock.advanceMs(26 * 60 * MIN);
    const next = await say(y, 'h_dean', '@trav the taxi was 25');
    expect(next.note).toBe('expense:clarify:participants');
  });
});

describe('T-326: "the wine was $50 not $45" (USD and EUR)', () => {
  it.each([
    [
      'USD',
      usd,
      '@trav i paid $45 for the wine, me and chase',
      '@trav the wine was $50 not $45',
      'fixed: wine $45 → $50 on Dean',
    ],
    [
      'EUR',
      harness,
      '@trav i paid €45 for the wine, me and chase',
      '@trav the wine was €50 not €45',
      'fixed: wine €45 → €50 on Dean',
    ],
  ] as const)('%s: "not" fixes it directly', async (_, make, log, fix, want) => {
    const h = make();
    await say(h, 'h_dean', log);
    await say(h, 'h_piotr', 'lol');
    expect(text(await say(h, 'h_dean', fix))).toBe(want);
    expect(logged(h)).toEqual([['wine', 5000]]);
  });

  it.each([
    ['USD', usd, '$', '@trav the wine was $50'],
    ['EUR', harness, '€', '@trav the wine was €50'],
  ] as const)('%s: without "not", the fix question (SC-38)', async (_, make, sym, fix) => {
    const h = make();
    await say(h, 'h_dean', `@trav i paid ${sym}45 for the wine, me and chase`);
    const q = await say(h, 'h_dean', fix);
    expect(text(q)).toBe(`change the ${sym}45 wine to ${sym}50, or a new one?`);
    expect(logged(h)).toEqual([['wine', 4500]]);
  });
});

describe('T-380: "@trav delete the beers" on a friends trip goes to the ledger delete path', () => {
  const BEERS = '@trav 2 beers €8, me and piotr';
  const ledgerTypes = (h: Harness): string[] =>
    h.auditTypes().filter((t) => t.startsWith('ledger.'));

  it.each([
    '@trav delete the beers',
    '@trav remove the beers',
    'trav, delete beers',
    '@trav take the beers off the tab',
  ])(
    '"%s": confirmed first, no model; "yes" takes it off with an audit row; undo puts it back',
    async (t) => {
      const h = harness();
      await say(h, 'h_chase', BEERS);
      const writes = ledgerTypes(h).length;
      const q = await say(h, 'h_chase', t);
      expect(q.modelSources).toEqual([]);
      expect(text(q)).toMatch(/^you mean the beers .+\? "yes" and i'll take off that one$/);
      expect(logged(h)).toEqual([['beers', 800]]);
      expect(ledgerTypes(h)).toHaveLength(writes);
      const done = await say(h, 'h_chase', 'yes');
      expect(text(done)).toBe("undone: €8 beers on Chase, it's off the tab");
      expect(logged(h)).toEqual([]);
      expect(ledgerTypes(h).slice(writes)).toContain('ledger.entry_deleted');
      await say(h, 'h_chase', '@trav undo');
      expect(logged(h)).toEqual([['beers', 800]]);
    },
  );

  it('"no" leaves it', async () => {
    const h = harness();
    await say(h, 'h_chase', BEERS);
    await say(h, 'h_chase', '@trav delete the beers');
    await say(h, 'h_chase', 'no');
    expect(logged(h)).toEqual([['beers', 800]]);
  });

  it("someone else's beers: only the payer can, nothing deleted, no model", async () => {
    const h = harness();
    await say(h, 'h_chase', BEERS);
    const r = await say(h, 'h_dean', '@trav delete the beers');
    expect(text(r)).toBe('only Chase can change that one');
    expect(r.modelSources).toEqual([]);
    expect(logged(h)).toEqual([['beers', 800]]);
  });

  it('a minor deletes nothing', async () => {
    const h = harness();
    await say(h, 'h_chase', BEERS);
    makeMinor(h);
    expect(text(await say(h, 'h_crowley', '@trav delete the beers'))).toBe(MINOR_LEDGER_TEXT);
    expect(logged(h)).toEqual([['beers', 800]]);
  });

  it("a booking's expense is never deleted this way", async () => {
    const h = harness();
    await say(h, 'h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    await say(h, 'h_dean', 'yes');
    const before = logged(h);
    expect(before.length).toBe(1);
    await say(h, 'h_dean', '@trav delete razzmatazz saturday club night');
    await say(h, 'h_dean', 'yes');
    expect(logged(h)).toEqual(before);
  });

  it('no match: nothing changes ("remove henry from the razzmatazz" is not a ledger delete)', async () => {
    const h = harness();
    await say(h, 'h_chase', BEERS);
    for (const t of ['@trav delete the wine', '@trav remove henry from the razzmatazz']) {
      const r = await say(h, 'h_chase', t);
      expect(text(r), t).not.toMatch(/take off|took .* off|deleted/);
    }
    expect(logged(h)).toEqual([['beers', 800]]);
  });
});
