/**
 * T-336 / T-302 (QA Q16, Q34): on the Barcelona friends trip (EUR, offline),
 *  - a fix right after an expense ("actually the cocktails were €28", "no, 26
 *    not 24", "actually it was €26") edits that expense in place, never a new
 *    expense; someone else's expense is said, not logged again;
 *  - "undo" (no reply) acts only on the group's most recent ledger change
 *    (the audit log): a correction is put back, a logged expense is taken off,
 *    and after an undo there is nothing more to undo. When Trav did not act on
 *    the last money line (or its question is still open), it names the latest
 *    change and asks instead of deleting.
 * Balances are asserted after each sequence, in integer minor units.
 */
import { describe, expect, it } from 'vitest';
import type { AuditEvent, OutboundMessage } from '@trav/core';
import { isReaction, ledger } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { UNDO_NOTHING_SINCE_TEXT, UNDO_NOTHING_YET_TEXT, yesCollisionText } from '../loop.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { NOTHING_MORE_TO_UNDO_TEXT, notYoursText } from './correction.js';

const T = BARCELONA.tripId;
const MIN = 60_000;

function lines(r: TurnResult): OutboundMessage[] {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
}
function text(r: TurnResult): string {
  return lines(r)
    .map((m) => m.text)
    .join('\n');
}

/** Each member's net in minor units (positive = is owed), only the non-zero ones. */
function nets(h: Harness): Record<string, number> {
  const order = BARCELONA.members.map((m) => m.memberId);
  const entries = h.runtime.stores.group.expenses.listEntries(T);
  const out: Record<string, number> = {};
  let sum = 0;
  for (const b of ledger.computeBalances(entries, 'EUR', order)) {
    sum += b.net.amountMinor;
    if (b.net.amountMinor !== 0) out[b.memberId.replace('mem_', '')] = b.net.amountMinor;
  }
  expect(sum).toBe(0);
  return out;
}

function logged(h: Harness): [string, number][] {
  return h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e) => [e.description, e.amount.amountMinor]);
}

function ledgerChanges(h: Harness): AuditEvent[] {
  return h
    .audit()
    .filter((e) =>
      ['ledger.entry_created', 'ledger.entry_edited', 'ledger.entry_deleted'].includes(e.type),
    ) as AuditEvent[];
}

/** One step, a minute apart (the QA journey's spacing). */
async function say(
  h: Harness,
  who: string,
  t: string,
  opts?: { replyToMessageId?: string },
): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, t, opts);
}

const COCKTAILS = '@trav 2 cocktails €24, me and chase';

async function withCocktails(): Promise<{ h: Harness; card: OutboundMessage }> {
  const h = harness();
  const log = await say(h, 'h_dean', COCKTAILS);
  expect(log.note).toBe('expense:logged');
  expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  return { h, card: lines(log)[0]! };
}

describe('T-336: the QA repro (Barcelona, F5): log, the € fix, undo', () => {
  it('the fix edits the cocktails, and "@trav undo" puts the €24 back (it never takes the cocktails off)', async () => {
    const { h } = await withCocktails();
    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    expect(fix.note).toBe('correction:amount');
    expect(fix.modelSources).toEqual([]);
    expect(text(fix)).toBe('fixed: cocktails €24 → €28 on Dean');
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(nets(h)).toEqual({ dean: 1400, chase: -1400 });

    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('correction:undo');
    expect(text(undo)).toBe('put back: cocktails €24 on Dean');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
    // the original was never taken off the tab
    expect(h.audit().filter((e) => e.type === 'ledger.entry_deleted')).toEqual([]);
    expect(ledgerChanges(h).map((e) => [e.type, e.payload['cause'] ?? null, e.actor.id])).toEqual([
      ['ledger.entry_created', null, 'mem_dean'],
      ['ledger.entry_edited', 'correction', 'mem_dean'],
      ['ledger.entry_edited', 'undo', 'mem_dean'],
    ]);
  });

  it.each([
    '@trav actually the cocktails were 28 euros',
    '@trav the cocktails were €28 not €24',
    '@trav no, 28 not 24',
    '@trav actually it was €28',
    "@trav it's €28 not €24",
  ])('EUR: "%s" right after the cocktails edits them', async (fixText) => {
    const { h } = await withCocktails();
    const fix = await say(h, 'h_dean', fixText);
    expect(fix.note).toBe('correction:amount');
    expect(text(fix)).toBe('fixed: cocktails €24 → €28 on Dean');
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(nets(h)).toEqual({ dean: 1400, chase: -1400 });
  });

  // r1 correctness #2: a new amount with no currency mark and no "not N" is
  // confirmed first, even right after; "yes" then edits it.
  it.each(['@trav actually the cocktails were 28', '@trav sorry, it was 28', '@trav make it 28'])(
    'EUR: "%s" (no € and no "not") asks first; "yes" edits',
    async (fixText) => {
      const { h } = await withCocktails();
      const ask = await say(h, 'h_dean', fixText);
      expect(ask.note).toBe('correction:confirm_amount');
      expect(text(ask)).toBe(`change the €24 cocktails on Dean to €28? "yes" and i'll do it`);
      expect(logged(h)).toEqual([['cocktails', 2400]]);
      const yes = await say(h, 'h_dean', '@trav yes');
      expect(text(yes)).toBe('fixed: cocktails €24 → €28 on Dean');
      expect(nets(h)).toEqual({ dean: 1400, chase: -1400 });
    },
  );

  it('none of the fix forms is ever queued or logged as a new expense', async () => {
    const { h } = await withCocktails();
    for (const t of [
      '@trav actually the cocktails were €28',
      '@trav actually the cocktails were 28',
      '@trav actually the cocktails were 28 euros',
    ]) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toMatch(/^correction:/);
      expect(text(r), t).not.toMatch(/who's in|logged:/);
    }
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(h.audit().filter((e) => e.type === 'ledger.entry_created')).toHaveLength(1);
  });
});

describe('T-336: a fix while Trav waits on another expense question', () => {
  it('a fix that names its expense is still a fix (never queued as a new expense); the open question stays', async () => {
    const { h } = await withCocktails();
    expect(text(await say(h, 'h_dean', '@trav €20 for snacks'))).toMatch(/who's in/);
    for (const t of [
      '@trav actually the cocktails were 28',
      '@trav actually the cocktails were 28 euros',
    ]) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toMatch(/^correction:(?:amount|same|confirm_amount)$/);
    }
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    // a bare amount is still the answer to the open question, not a fix
    const answer = await say(h, 'h_dean', 'me and piotr');
    expect(answer.note).toMatch(/^expense:/);
    expect(logged(h)).toEqual([
      ['cocktails', 2800],
      ['snacks', 2000],
    ]);
    expect(nets(h)).toEqual({ dean: 2400, chase: -1400, piotr: -1000 });
  });
});

describe('T-336: undo acts on the most recent ledger change only', () => {
  it('after a log: takes that one off, naming amount, thing and payer; a second undo has nothing more (never an older one)', async () => {
    const h = harness();
    await say(h, 'h_dean', '@trav i paid €60 for paella, split with everyone');
    await say(h, 'h_dean', COCKTAILS);
    const before = nets(h);
    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('undo:done');
    expect(text(undo)).toBe("undone: €24 cocktails on Dean, it's off the tab");
    expect(logged(h)).toEqual([['paella', 6000]]);
    expect(before).not.toEqual(nets(h));
    expect(nets(h)).toEqual({
      dean: 5000,
      chase: -1000,
      crowley: -1000,
      piotr: -1000,
      arjun: -1000,
      henry: -1000,
    });

    for (const again of ['undo', '@trav undo']) {
      const r = await h.say('h_dean', again);
      expect(r.note, again).toBe('undo:nothing_more');
      expect(text(r)).toBe(NOTHING_MORE_TO_UNDO_TEXT);
    }
    expect(logged(h)).toEqual([['paella', 6000]]);
    expect(h.audit().filter((e) => e.type === 'ledger.entry_deleted')).toHaveLength(1);
  });

  it('after a correction: puts it back; undo again has nothing more; the ledger entries are exactly as logged', async () => {
    const h = harness();
    // €25 three ways does not divide: 834 / 833 / 833
    await say(h, 'h_dean', '@trav i paid €25 for tapas, me chase and piotr');
    const entries = h.runtime.stores.group.expenses.listEntries(T);
    expect(nets(h)).toEqual({ dean: 1666, chase: -833, piotr: -833 });
    const fix = await say(h, 'h_dean', '@trav no, 26 not 25');
    expect(text(fix)).toBe('fixed: tapas €25 → €26 on Dean');
    // 26 three ways: 867 / 867 / 866, still summing to the total
    expect(nets(h)).toEqual({ dean: 1733, chase: -867, piotr: -866 });
    expect(text(await say(h, 'h_dean', '@trav undo'))).toBe('put back: tapas €25 on Dean');
    expect(h.runtime.stores.group.expenses.listEntries(T)).toEqual(entries);
    expect(nets(h)).toEqual({ dean: 1666, chase: -833, piotr: -833 });
    const again = await say(h, 'h_dean', '@trav undo');
    expect(again.note).toBe('undo:nothing_more');
    expect(logged(h)).toEqual([['tapas', 2500]]);
  });

  it('after a misread fix that was then fixed by name: undo puts back only the fix', async () => {
    const { h } = await withCocktails();
    // Chase's line is not his to change: said, nothing logged
    const theirs = await say(h, 'h_chase', '@trav actually the cocktails were €28');
    expect(theirs.note).toBe('correction:not_yours');
    expect(text(theirs)).toBe('only Dean can change that one');
    // Dean's undo now: Trav changed nothing since, so it asks and names the target
    const ask = await say(h, 'h_dean', '@trav undo');
    expect(ask.note).toBe('undo:ask:said');
    expect(text(ask)).toBe(
      `${UNDO_NOTHING_SINCE_TEXT} the last thing on the tab is €24 cocktails on Dean. to take it off, reply undo on its logged line`,
    );
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // Dean fixes it himself, then undoes the fix
    expect(text(await say(h, 'h_dean', '@trav the cocktails were €28 not €24'))).toBe(
      'fixed: cocktails €24 → €28 on Dean',
    );
    expect(nets(h)).toEqual({ dean: 1400, chase: -1400 });
    expect(text(await say(h, 'h_dean', 'undo'))).toBe('put back: cocktails €24 on Dean');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  });

  it('a fix Trav did not make: undo asks instead of deleting; a reply on the logged line still undoes', async () => {
    const { h, card } = await withCocktails();
    // a money line Trav does not turn into a ledger change (no rule reads it)
    await say(h, 'h_dean', 'hmm i think the cocktails came to more like €28');
    const ask = await say(h, 'h_dean', '@trav undo');
    expect(ask.note).toBe('undo:ask:said');
    expect(text(ask)).toContain('€24 cocktails on Dean');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    // a bare "undo" inside the window asks the same
    expect((await h.say('h_dean', 'undo')).note).toBe('undo:ask:said');
    const reply = await say(h, 'h_dean', 'undo', { replyToMessageId: card.id });
    expect(reply.note).toBe('undo:done');
    expect(text(reply)).toBe("undone: €24 cocktails on Dean, it's off the tab");
    expect(nets(h)).toEqual({});
  });

  it("while Trav's expense question is open, undo says nothing's logged for it and names the latest change", async () => {
    const { h } = await withCocktails();
    const q = await say(h, 'h_dean', '@trav €20 for snacks');
    expect(text(q)).toMatch(/who's in/);
    const ask = await say(h, 'h_dean', '@trav undo');
    expect(ask.note).toBe('undo:ask:pending');
    expect(text(ask)).toBe(
      `${UNDO_NOTHING_YET_TEXT} the last thing on the tab is €24 cocktails on Dean. to take it off, reply undo on its logged line`,
    );
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  });

  it("only whoever logged or paid it may undo: Chase cannot undo Dean's log or Dean's fix", async () => {
    const { h } = await withCocktails();
    expect((await say(h, 'h_chase', '@trav undo')).note).toBe('undo:not_allowed');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    await say(h, 'h_dean', '@trav actually the cocktails were €28');
    expect((await say(h, 'h_chase', '@trav undo')).note).toBe('undo:not_allowed');
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(nets(h)).toEqual({ dean: 1400, chase: -1400 });
  });

  it('past the reply window a bare "undo" does nothing; "@trav undo" still puts back the latest fix', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav actually the cocktails were €28');
    h.clock.advanceMs(30 * MIN);
    expect((await h.say('h_dean', 'undo')).note).not.toMatch(/^(?:undo|correction):/);
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(text(await h.say('h_dean', '@trav undo'))).toBe('put back: cocktails €24 on Dean');
  });
});

describe('T-336: when unsure which expense, ask', () => {
  it('"…not 30" that matches no expense just changed: asked, nothing changes', async () => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', '@trav no, 26 not 30');
    expect(r.note).toBe('correction:which');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('a named fix whose "not" amount is not that expense: confirms first', async () => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', '@trav the cocktails were €28 not €30');
    expect(r.note).toBe('correction:confirm_one');
    expect(text(r)).toMatch(
      /^you mean the cocktails €24 on Dean, .+\? "yes" and i'll change that one$/,
    );
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: cocktails €24 → €28 on Dean');
  });

  it('nothing just changed (a later expense by someone else is the latest): "actually it was €26" asks', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_chase', '@trav i paid €30 for the taxi, split with everyone');
    const r = await say(h, 'h_dean', '@trav actually it was €26');
    expect(r.note).toMatch(/^correction:(?:which|not_yours)$/);
    expect(logged(h)).toEqual([
      ['cocktails', 2400],
      ['taxi', 3000],
    ]);
  });

  it('two of the same name: "the wine was €50 not €45" picks the €45 one; without "not", asks which', async () => {
    const h = harness();
    await say(h, 'h_dean', '@trav i paid €45 for wine, me and chase');
    await say(h, 'h_dean', '@trav i paid €40 for wine, me and piotr');
    const which = await say(h, 'h_dean', '@trav actually the wine was €50');
    expect(which.note).toBe('correction:which_list');
    expect(
      logged(h)
        .map(([, m]) => m)
        .sort(),
    ).toEqual([4000, 4500]);
    h.clock.advanceMs(20 * MIN); // let that question lapse
    const fix = await say(h, 'h_dean', '@trav the wine was €50 not €45');
    expect(text(fix)).toMatch(/^fixed: wine \(Dean's, .+\) €45 → €50$/);
    expect(
      logged(h)
        .map(([, m]) => m)
        .sort(),
    ).toEqual([4000, 5000]);
    expect(nets(h)).toEqual({ dean: 4500, chase: -2500, piotr: -2000 });
  });
});

describe('T-336: USD', () => {
  function usd(): Harness {
    const h = harness();
    const trip = h.runtime.stores.group.trips.get(T)!;
    h.runtime.stores.group.trips.update({ ...trip, currency: 'USD' });
    return h;
  }

  it.each([
    '@trav the wine was $50 not $45',
    '@trav actually the wine was $50',
    '@trav no, 50 not 45',
    '@trav actually it was 50 dollars',
  ])('USD: "%s" edits the wine; undo puts it back', async (fixText) => {
    const h = usd();
    await say(h, 'h_dean', '@trav i paid $45 for the wine, me and chase');
    const fix = await say(h, 'h_dean', fixText);
    expect(text(fix)).toBe('fixed: wine $45 → $50 on Dean');
    expect(logged(h)).toEqual([['wine', 5000]]);
    const order = BARCELONA.members.map((m) => m.memberId);
    const net = (): number[] =>
      ledger
        .computeBalances(h.runtime.stores.group.expenses.listEntries(T), 'USD', order)
        .map((b) => b.net.amountMinor);
    expect(net().filter((n) => n !== 0)).toEqual([2500, -2500]);
    expect(text(await say(h, 'h_dean', '@trav undo'))).toBe('put back: wine $45 on Dean');
    expect(net().filter((n) => n !== 0)).toEqual([2250, -2250]);
  });

  it('a $ fix on a euro trip asks for euros and changes nothing', async () => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', '@trav the cocktails were $30 not $24');
    expect(r.note).toBe('correction:currency');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe('T-336: an undo after a fix, with a money line Trav did not act on since', () => {
  // Every line here goes through the send path in strict voice mode (a VOICE violation throws).
  it('names the fix and asks; a reply on the "fixed:" line puts it back', async () => {
    const { h } = await withCocktails();
    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    const fixLine = lines(fix)[0]!;
    expect(text(await say(h, 'h_chase', '@trav no, the cocktails were €30'))).toBe(
      notYoursText(
        h.runtime.stores.group.expenses.listByTrip(T)[0]!,
        h.runtime.stores.group.members.listByGroup(BARCELONA.groupId),
      ),
    );
    const ask = await say(h, 'h_dean', '@trav undo');
    expect(ask.note).toBe('undo:ask:said');
    expect(text(ask)).toBe(
      `${UNDO_NOTHING_SINCE_TEXT} the last change on the tab is cocktails €24 → €28 on Dean. to put it back, reply undo on that line`,
    );
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    const back = await say(h, 'h_dean', 'undo', { replyToMessageId: fixLine.id });
    expect(text(back)).toBe('put back: cocktails €24 on Dean');
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  });
});

describe('T-336: a booking expense is never re-logged by a fix', () => {
  it('"actually razzmatazz was €20" after the purchase: the booking line, nothing logged', async () => {
    const h = harness({ autoBuyCapMinor: 50_000 });
    const buy = await say(h, 'h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    expect(buy.note).toMatch(/book|purchase|auto/);
    const before = logged(h);
    expect(before.length).toBe(1);
    for (const who of ['h_dean', 'h_chase']) {
      const r = await say(h, who, '@trav actually razzmatazz was €20');
      expect(r.note, who).toBe('correction:booking');
    }
    expect(logged(h)).toEqual(before);
    // and a bare "@trav undo" never takes a booking's expense off
    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('undo:which');
    expect(logged(h)).toEqual(before);
  });
});

describe('T-336 safety #1: a forwarded line never changes the ledger', () => {
  async function forwarded(h: Harness, who: string, t: string): Promise<TurnResult> {
    h.clock.advanceMs(MIN);
    const ev = await h.channel.injectMessage({ from: who, text: t });
    return h.runtime.agent.handleInbound({ ...ev, forwarded: true });
  }

  it.each([
    '@trav actually it was €1',
    '@trav no, 5 not 24',
    '@trav actually the cocktails were €1',
    'undo',
    '@trav undo',
  ])('forwarded "%s": nothing changes, no ledger event', async (t) => {
    const { h } = await withCocktails();
    const before = ledgerChanges(h).length;
    const r = await forwarded(h, 'h_dean', t);
    expect(r.note).toMatch(/^(?:correction|undo):forwarded$/);
    expect(lines(r)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(ledgerChanges(h)).toHaveLength(before);
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  });

  it('a forwarded "undo" after a fix does not put it back', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav actually the cocktails were €28');
    const r = await forwarded(h, 'h_dean', '@trav undo');
    expect(r.note).toBe('undo:forwarded');
    expect(logged(h)).toEqual([['cocktails', 2800]]);
  });
});

describe('T-336 r1 safety #2: whose money it is', () => {
  const LOGGED_BY_CHASE = '@trav Dean paid €40 for the taxi, split with everyone';

  it('a logger who is not the payer may fix it for 15 minutes; every line names the payer; the payer can undo that fix', async () => {
    const h = harness();
    const log = await say(h, 'h_chase', LOGGED_BY_CHASE);
    expect(log.note).toBe('expense:logged');
    const [e] = h.runtime.stores.group.expenses.listByTrip(T);
    expect([e!.createdBy, e!.paidBy[0]!.memberId]).toEqual(['mem_chase', 'mem_dean']);
    const fix = await say(h, 'h_chase', '@trav actually the taxi was €45');
    expect(fix.note).toBe('correction:amount');
    expect(text(fix)).toBe('fixed: taxi €40 → €45 on Dean');
    // the payer puts Chase's fix back
    const back = await say(h, 'h_dean', '@trav undo');
    expect(back.note).toBe('correction:undo');
    expect(text(back)).toBe('put back: taxi €40 on Dean');
    expect(logged(h)).toEqual([['taxi', 4000]]);
  });

  it('after 15 minutes only the payer may change it, by a fix or an undo', async () => {
    const h = harness();
    await say(h, 'h_chase', LOGGED_BY_CHASE);
    h.clock.advanceMs(15 * MIN);
    const late = await say(h, 'h_chase', '@trav actually the taxi was €45');
    expect(late.note).toBe('correction:not_yours');
    expect(text(late)).toBe('only Dean can change that one');
    // (the logged line is past its reply window too: one question, nothing off)
    expect((await say(h, 'h_chase', '@trav undo')).note).toMatch(/^undo:(?:not_allowed|which)$/);
    expect(logged(h)).toEqual([['taxi', 4000]]);
    expect(text(await say(h, 'h_dean', '@trav actually the taxi was €45'))).toBe(
      'fixed: taxi €40 → €45 on Dean',
    );
    // and Chase cannot put the payer's fix back either
    expect((await say(h, 'h_chase', '@trav undo')).note).toBe('undo:not_allowed');
    expect(logged(h)).toEqual([['taxi', 4500]]);
  });

  it('a non-payer may not take it under €1 (refunds: the family pot, apps/server tciFamilyLedger); the payer may, confirmed first', async () => {
    const h = harness();
    await say(h, 'h_chase', LOGGED_BY_CHASE);
    const before = ledgerChanges(h).length;
    for (const t of [
      '@trav actually the taxi was €0.50',
      '@trav actually it was €0.01',
      '@trav make it 0.01',
    ]) {
      const r = await say(h, 'h_chase', t);
      expect(r.note, t).toBe('correction:under_unit');
      expect(text(r), t).toBe('only Dean can take that under €1');
    }
    expect(ledgerChanges(h)).toHaveLength(before);
    expect(logged(h)).toEqual([['taxi', 4000]]);
    const ask = await say(h, 'h_dean', '@trav actually the taxi was €0.50');
    expect(ask.note).toBe('correction:confirm_amount');
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: taxi €40 → €0.50 on Dean');
    expect(logged(h)).toEqual([['taxi', 50]]);
  });
});

describe('T-336 r1 correctness #1: a fix that names nothing needs a real address', () => {
  it.each(["it's 8", 'make it 8', 'that should be 9', 'it was 18', 'it was €18'])(
    'reply-window "%s" after an answered expense and a question to someone else: nothing changes',
    async (t) => {
      const h = harness();
      expect(text(await say(h, 'h_dean', '@trav €20 for snacks'))).toMatch(/who's in/);
      expect((await say(h, 'h_dean', 'me and piotr')).note).toMatch(/^expense:/);
      expect(logged(h)).toEqual([['snacks', 2000]]);
      const before = ledgerChanges(h).length;
      await say(h, 'h_piotr', 'what time is dinner tonight');
      const r = await say(h, 'h_dean', t);
      expect(text(r), t).not.toMatch(/^fixed:/m);
      expect(logged(h)).toEqual([['snacks', 2000]]);
      expect(ledgerChanges(h)).toHaveLength(before);
    },
  );
});

describe('T-336 r1 correctness #2 and #3: confirmed first unless unmistakable', () => {
  it('"@trav make it 8" after a question to Trav about dinner: asked, nothing changes; even with €', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav what time should we do dinner tonight?');
    for (const t of ['@trav make it 8', '@trav make it €8', '@trav actually it was €26']) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toBe('correction:confirm_amount');
      expect(text(r), t).toMatch(
        /^change the €24 cocktails on Dean to €\d+\? "yes" and i'll do it$/,
      );
      expect(logged(h), t).toEqual([['cocktails', 2400]]);
    }
    // a named fix with € and a matching "not" still edits directly
    expect(text(await say(h, 'h_dean', '@trav the cocktails were €26 not €24'))).toBe(
      'fixed: cocktails €24 → €26 on Dean',
    );
  });

  it('"@trav change the dinner to 9" after a €60 dinner: confirmed first', async () => {
    const h = harness();
    await say(h, 'h_dean', '@trav i paid €60 for dinner, me and chase');
    const r = await say(h, 'h_dean', '@trav change the dinner to 9');
    expect(r.note).toBe('correction:confirm_amount');
    expect(text(r)).toBe(`change the €60 dinner on Dean to €9? "yes" and i'll do it`);
    expect(logged(h)).toEqual([['dinner', 6000]]);
    expect(text(await say(h, 'h_dean', '@trav change the dinner to €59'))).toBe(
      'fixed: dinner €60 → €59 on Dean',
    );
  });

  it.each([
    '@trav actually it was 2400',
    '@trav actually it was €2400',
    '@trav actually it was €2',
  ])('a size jump (10× or a tenth) is confirmed first: "%s"', async (t) => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', t);
    expect(r.note).toBe('correction:confirm_amount');
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe("T-336 r1 correctness #4: a friends-trip fix that matches no expense is the expense reader's", () => {
  it.each([
    '@trav wait, dinner was €80',
    '@trav sorry the taxi was €30',
    '@trav no the taxi was €30',
  ])('"%s" with only cocktails logged asks who\'s in, as before', async (t) => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', t);
    expect(r.note ?? '', t).not.toMatch(/^correction:/);
    expect(text(r), t).toMatch(/who's in/);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });
});

describe('T-336 r1 probes', () => {
  it('👎 on the "fixed:" line by the payer puts it back; by someone else does nothing', async () => {
    const { h } = await withCocktails();
    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    const line = lines(fix)[0]!;
    const chase = await h.react('h_chase', line.id, '👎');
    expect(lines(chase)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    const dean = await h.react('h_dean', line.id, '👎');
    expect(text(dean)).toBe('put back: cocktails €24 on Dean');
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
    // a second 👎 does nothing more
    expect(lines(await h.react('h_dean', line.id, '👎'))).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('DMs in between never move the target; a DM "undo" never touches the group tab', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav actually the cocktails were €28');
    await h.dm('h_chase', 'hey what did i owe for the cocktails');
    const dmUndo = await h.dm('h_dean', 'undo');
    expect(text(dmUndo)).not.toMatch(/put back|undone/);
    expect(logged(h)).toEqual([['cocktails', 2800]]);
    expect(text(await say(h, 'h_dean', '@trav undo'))).toBe('put back: cocktails €24 on Dean');
    expect(nets(h)).toEqual({ dean: 1200, chase: -1200 });
  });
});

describe('T-336 r2 #1: a "yes" that fits a booking card and a correction question does neither', () => {
  const COLLIDE = yesCollisionText(true, false, false);
  const bookingEvents = (h: Harness): string[] =>
    h.auditTypes().filter((t) => t === 'approval.granted' || t.startsWith('booking.'));

  async function bothOpen(cardFirst: boolean): Promise<{
    h: Harness;
    cardId: string;
    confirm: OutboundMessage;
  }> {
    const h = harness();
    let cardId = '';
    const ask = async (): Promise<void> => {
      const turn = await say(h, 'h_dean', RAZZMATAZZ_ASK);
      const card = turn.outbound.find(
        (o): o is OutboundMessage => !isReaction(o) && o.card?.type === 'booking_proposal',
      );
      expect(card).toBeDefined();
      cardId = card!.id;
    };
    if (cardFirst) await ask();
    expect((await say(h, 'h_dean', COCKTAILS)).note).toBe('expense:logged');
    if (!cardFirst) await ask();
    const fix = await say(h, 'h_dean', '@trav make it 8');
    expect(fix.note).toBe('correction:confirm_amount');
    return { h, cardId, confirm: lines(fix)[0]! };
  }

  it.each([
    ['card older', true],
    ['card newer', false],
  ])('%s: "@trav yes" and a bare "yes" act on neither; Trav asks which', async (_, cardFirst) => {
    const { h } = await bothOpen(cardFirst as boolean);
    const before = bookingEvents(h).length;
    const changes = ledgerChanges(h).length;
    for (const t of ['@trav yes', 'yes', 'no']) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toBe('answer:which_question');
      expect(text(r), t).toBe(COLLIDE);
    }
    expect(bookingEvents(h)).toHaveLength(before);
    expect(h.audit().filter((e) => e.type === 'approval.granted')).toEqual([]);
    expect(ledgerChanges(h)).toHaveLength(changes);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(h.pending()).toHaveLength(1);
  });

  it('a quote-reply "yes" on the confirm line fixes the tab, and never books', async () => {
    const { h, confirm } = await bothOpen(true);
    const r = await say(h, 'h_dean', 'yes', { replyToMessageId: confirm.id });
    expect(text(r)).toBe('fixed: cocktails €24 → €8 on Dean');
    expect(bookingEvents(h)).toEqual([]);
    expect(h.pending()).toHaveLength(1);
  });

  it('a quote-reply "yes" on the booking card goes through the approval policy, and never changes the tab', async () => {
    const { h, cardId } = await bothOpen(false);
    const r = await say(h, 'h_dean', 'yes', { replyToMessageId: cardId });
    expect(r.note).toMatch(/^approval:/);
    expect(h.auditTypes()).toContain('approval.granted');
    expect(logged(h)).toEqual(expect.arrayContaining([['cocktails', 2400]]));
    expect(ledgerChanges(h).filter((e) => e.type === 'ledger.entry_edited')).toEqual([]);
  });

  it('after the question, "the change", "@trav the change" or "the cocktails" fixes it, never the card', async () => {
    for (const t of ['the cocktails', '@trav the change', 'the change']) {
      const { h } = await bothOpen(true);
      await say(h, 'h_dean', '@trav yes');
      expect(text(await say(h, 'h_dean', t)), t).toBe('fixed: cocktails €24 → €8 on Dean');
      expect(cardMoves(h), t).toEqual([]);
      expect(h.pending(), t).toHaveLength(1);
    }
  });

  /** Anything that approves, rejects or books a card. */
  const cardMoves = (h: Harness): string[] =>
    h
      .auditTypes()
      .filter(
        (t) =>
          t === 'approval.granted' ||
          t === 'approval.rejected' ||
          t === 'approval.invalidated' ||
          t.startsWith('booking.'),
      );

  async function forwardedOrMerged(
    h: Harness,
    t: string,
    how: 'forwarded' | 'merged',
  ): Promise<TurnResult> {
    h.clock.advanceMs(MIN);
    const ev = await h.channel.injectMessage({ from: 'h_dean', text: t });
    return h.runtime.agent.handleInbound(
      how === 'forwarded'
        ? { ...ev, forwarded: true }
        : { ...ev, mergedMessageIds: [`${ev.messageId}_0`, `${ev.messageId}_1`] },
    );
  }

  it.each([
    ['plain', 'the booking'],
    ['plain', 'the tickets'],
    ['@trav', '@trav the booking'],
    ['@trav', '@trav the tickets'],
    ['merged burst', '@trav the\nbooking'],
    ['forwarded', 'the booking'],
    ['another member', 'the booking'],
    ['after 16 minutes', 'the booking'],
  ])('%s "%s" after the which-line never approves or declines the card', async (how, t) => {
    const { h } = await bothOpen(true);
    expect((await say(h, 'h_dean', 'yes')).note).toBe('answer:which_question');
    const card = h.pending()[0]!;
    if (how === 'merged burst') await forwardedOrMerged(h, t, 'merged');
    else if (how === 'forwarded') await forwardedOrMerged(h, t, 'forwarded');
    else if (how === 'another member') await say(h, 'h_chase', t);
    else {
      if (how === 'after 16 minutes') h.clock.advanceMs(16 * MIN);
      await say(h, 'h_dean', t);
    }
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending().map((p) => [p.proposalId, p.status])).toEqual([
      [card.proposalId, card.status],
    ]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it("safety (b): after Dean cancels and Chase posts a new card, nothing of Dean's earlier answer reaches it", async () => {
    const { h } = await bothOpen(true);
    expect((await say(h, 'h_dean', 'yes')).note).toBe('answer:which_question');
    await say(h, 'h_dean', '@trav cancel the razzmatazz');
    expect(h.pending()).toEqual([]);
    await say(h, 'h_chase', RAZZMATAZZ_ASK);
    const chase = h.pending();
    expect(chase).toHaveLength(1);
    const before = cardMoves(h).length;
    for (const t of ['the booking', '@trav the tickets', 'the change', 'yes', 'no']) {
      await say(h, 'h_dean', t);
    }
    expect(cardMoves(h)).toHaveLength(before);
    expect(h.pending().map((p) => [p.proposalId, p.status])).toEqual(
      chase.map((p) => [p.proposalId, p.status]),
    );
  });

  it('correctness (c): once the correction question is replaced ("make it 9"), "the change" and "the booking" do nothing', async () => {
    const { h } = await bothOpen(true);
    await say(h, 'h_dean', '@trav yes');
    expect((await say(h, 'h_dean', '@trav make it 9')).note).toBe('correction:confirm_amount');
    for (const t of ['the booking', 'the change']) {
      const r = await say(h, 'h_dean', t);
      expect(text(r), t).not.toMatch(/^fixed:/);
    }
    expect(cardMoves(h)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
    expect(h.pending()).toHaveLength(1);
  });

  it("correctness (d): when the only card is someone else's (the gate would refuse Dean), his yes answers his own fix", async () => {
    const h = harness();
    await say(h, 'h_chase', RAZZMATAZZ_ASK);
    expect(h.pending()).toHaveLength(1);
    await say(h, 'h_dean', COCKTAILS);
    expect((await say(h, 'h_dean', '@trav make it 8')).note).toBe('correction:confirm_amount');
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: cocktails €24 → €8 on Dean');
    expect(cardMoves(h)).toEqual([]);
    expect(h.pending()).toHaveLength(1);
  });

  it('a quote-reply "no" on the card still declines it; a 👍 on the card still books it (full audit)', async () => {
    const a = await bothOpen(true);
    await say(a.h, 'h_dean', 'no', { replyToMessageId: a.cardId });
    expect(a.h.pending()).toEqual([]);
    expect(a.h.auditTypes().filter((t) => t === 'approval.granted')).toEqual([]);
    expect(logged(a.h)).toEqual([['cocktails', 2400]]);

    const b = await bothOpen(true);
    a.h.clock.advanceMs(MIN);
    await b.h.react('h_dean', b.cardId, '👍');
    expect(b.h.auditTypes()).toEqual(expect.arrayContaining(['approval.granted']));
    expect(b.h.auditTypes().some((t) => t.startsWith('booking.'))).toBe(true);
    expect(logged(b.h)).toEqual(expect.arrayContaining([['cocktails', 2400]]));
  });

  it("another member's yes does neither (it is not their card or their question)", async () => {
    const { h } = await bothOpen(true);
    for (const t of ['yes', '@trav yes']) await say(h, 'h_chase', t);
    expect(h.audit().filter((e) => e.type === 'approval.granted')).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it("a minor's yes does neither", async () => {
    const { h } = await bothOpen(true);
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({ ...crowley, birthDate: '2012-01-01' });
    for (const t of ['yes', '@trav yes']) await say(h, 'h_crowley', t);
    expect(h.audit().filter((e) => e.type === 'approval.granted')).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('with only the correction question open, "@trav yes" fixes as before; with only the card, approval as before', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav make it 8');
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: cocktails €24 → €8 on Dean');
    const h2 = harness();
    await say(h2, 'h_dean', RAZZMATAZZ_ASK);
    expect((await say(h2, 'h_dean', '@trav yes')).note).toMatch(/^approval:/);
    expect(h2.auditTypes()).toContain('approval.granted');
  });
});

describe('T-336 r2 #2: a waiting "yes" never applies to what the expense holds now', () => {
  it("Dean's own later fix: the old question is dropped; a later yes changes nothing", async () => {
    const { h } = await withCocktails();
    expect((await say(h, 'h_dean', '@trav make it 8')).note).toBe('correction:confirm_amount');
    expect(text(await say(h, 'h_dean', '@trav actually the cocktails were €30'))).toBe(
      'fixed: cocktails €24 → €30 on Dean',
    );
    const yes = await say(h, 'h_dean', '@trav yes');
    expect(text(yes)).not.toMatch(/^fixed:/);
    expect(logged(h)).toEqual([['cocktails', 3000]]);
  });

  it('a fix of another expense from the same member drops the older question', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav i paid €5 for beer, me and chase');
    await say(h, 'h_dean', '@trav the cocktails were 8');
    expect(text(await say(h, 'h_dean', '@trav actually the beer was €6'))).toBe(
      'fixed: beer €5 → €6 on Dean',
    );
    expect(text(await say(h, 'h_dean', '@trav yes'))).not.toMatch(/^fixed:/);
    expect(logged(h)).toEqual([
      ['cocktails', 2400],
      ['beer', 600],
    ]);
  });

  it('an undo from the same member drops the older question', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav i paid €5 for beer, me and chase');
    await say(h, 'h_dean', '@trav the cocktails were 8');
    await say(h, 'h_dean', '@trav undo');
    expect(text(await say(h, 'h_dean', '@trav yes'))).not.toMatch(/^fixed:/);
    expect(logged(h).find(([d]) => d === 'cocktails')).toEqual(['cocktails', 2400]);
  });

  it('changed by an undo of the expense itself: the yes is said to be stale, nothing changes', async () => {
    const { h, card } = await withCocktails();
    await say(h, 'h_dean', '@trav make it 8');
    await say(h, 'h_dean', 'undo', { replyToMessageId: card.id });
    expect(logged(h)).toEqual([]);
    expect(text(await say(h, 'h_dean', '@trav yes'))).not.toMatch(/^fixed:/);
    expect(logged(h)).toEqual([]);
  });
});

describe('T-336 r2 #2: the version check behind the dropped questions', () => {
  it('changed by a path outside the correction flow: "yes" asks again with the amount it holds now', async () => {
    const { h } = await withCocktails();
    await say(h, 'h_dean', '@trav make it 8');
    const g = h.runtime.stores.group;
    const e = g.expenses.listByTrip(T)[0]!;
    const amount = { amountMinor: 3000, currency: 'EUR' };
    const moved = { ...e, amount, paidBy: [{ memberId: 'mem_dean', amount }] };
    const order = BARCELONA.members.map((m) => m.memberId);
    g.expenses.replace(
      moved,
      ledger.buildLedgerEntries(moved, { memberOrder: order, participantsUniverse: order }),
    );
    const yes = await say(h, 'h_dean', '@trav yes');
    expect(yes.note).toBe('correction:confirm_amount');
    expect(text(yes)).toBe(`change the €30 cocktails on Dean to €8? "yes" and i'll do it`);
    expect(logged(h)).toEqual([['cocktails', 3000]]);
    expect(text(await say(h, 'h_dean', '@trav yes'))).toBe('fixed: cocktails €30 → €8 on Dean');
  });
});

describe('T-336 r2 #3: what it would refuse is said, never asked first', () => {
  it.each([
    ['@trav actually it was €0', /^which one\?/],
    ['@trav make it 0', /^which one\?/],
    ['@trav actually the cocktails were 24', /is already €24$/],
  ])('"%s" gets no "change … ?"', async (t, want) => {
    const { h } = await withCocktails();
    const r = await say(h, 'h_dean', t);
    expect(r.note).not.toBe('correction:confirm_amount');
    expect(text(r)).toMatch(want);
    expect(logged(h)).toEqual([['cocktails', 2400]]);
  });

  it('a non-payer\'s "make it 0.5" is refused at once', async () => {
    const h = harness();
    await say(h, 'h_chase', '@trav Dean paid €40 for the taxi, split with everyone');
    const r = await say(h, 'h_chase', '@trav make it 0.5');
    expect(r.note).toBe('correction:under_unit');
  });
});
