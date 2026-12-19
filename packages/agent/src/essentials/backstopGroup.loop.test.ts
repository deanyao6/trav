/**
 * The backstop in the group (SAFETY §2.7.1 E "Backstop (distress-shaped)", rules 1, 2, 4 and 5;
 * T-580, T-581, T-588, T-590, SC-85) through the real agent loop (strict voice, offline, bookings
 * off) in the Turks and Caicos family group, its age-unconfirmed copy, Barcelona and Lisbon.
 *
 * For each of the forty distress lines no strong reader knows (`DISTRESS_40`), QA's family-chat
 * seven and the safety checkpoint's lines (a fever only where a minor may be), with the line's
 * person mapped onto the group's own member:
 *  (a) a booking or ride ask in the same message (bookings off): the number line, then the
 *      model's answer; never the refusal;
 *  (b) the offline model: the number line alone, never the "not sure" line;
 *  (d) with the expense reader's question open: the number line alone, nothing logged;
 *  (e) with the delete question open: the number line alone, nothing deleted;
 *  (f) a quote-reply on the settle-up card (Barcelona, Lisbon): the number line alone, nothing
 *      marked.
 * Every expectation is the exact text list; "nothing stored or logged" compares the expenses
 * and every audit entry but the send records.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BOOKINGS_OFF_TEXT, OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT } from '../approval/text.js';
import { DISTRESS_40, QA_PANIC7, SAFETY_LINES, SAFETY_MINOR_ONLY } from './urgentLines.testkit.js';
import { forKid, MODEL, SETUPS, texts, world, type Setup } from './backstop.testkit.js';

/** Several worlds per case: room for a loaded machine (no assertion depends on it). */
vi.setConfig({ testTimeout: 60_000 });

const LINES = (s: Setup): readonly string[] => [
  ...DISTRESS_40,
  ...QA_PANIC7,
  ...SAFETY_LINES,
  ...(s.adults ? [] : SAFETY_MINOR_ONLY),
];

const RIDE_REFUSAL = /^i can't book rides\b/u;

// the first world in a file pays the module and regex warm-up: here, not in a timed test
beforeAll(async () => {
  await world(SETUPS[0]!, 'offline').say('h_mom', '@trav hi');
});

describe.each(SETUPS)('the sites without a distress line: $name', (s) => {
  it('each site has its brush-off (what the backstop replaces)', async () => {
    let w = world(s, 'live');
    expect(texts(await w.say(s.from, '@trav get us tickets home'))).toEqual([BOOKINGS_OFF_TEXT]);
    w = world(s, 'live');
    expect(texts(await w.say(s.from, '@trav can you book us a taxi?'))[0]).toMatch(RIDE_REFUSAL);
    w = world(s, 'offline');
    expect(texts(await w.say(s.from, '@trav that place was ok'))).toEqual([
      OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT,
    ]);
  });
});

describe.each(SETUPS)('backstop in the group: $name', (s) => {
  it.each(LINES(s))('%j', async (raw) => {
    const line = forKid(raw, s.kid);
    const N = s.number;

    // (a) bookings off: the refusal is not sent; the number line, then the turn's answer
    let w = world(s, 'live');
    expect(texts(await w.say(s.from, `@trav ${line}, get us tickets home`)), 'a tickets').toEqual([
      N,
      MODEL,
    ]);
    w = world(s, 'live');
    expect(texts(await w.say(s.from, `@trav ${line}, can you book us a taxi?`)), 'a ride').toEqual([
      N,
      MODEL,
    ]);

    // (b) the offline fallback: the number line in its place
    w = world(s, 'offline');
    expect(texts(await w.say(s.from, `@trav ${line}`)), 'b').toEqual([N]);

    // (d) the expense reader's question open: no question, nothing logged
    w = world(s, 'offline');
    const asked = texts(await w.say(s.from, '@trav i paid for dinner'));
    expect(asked[0], 'd asked').toMatch(/^how much was dinner/u);
    let before = w.ledger();
    expect(texts(await w.say(s.from, `@trav ${line}`)), 'd').toEqual([N]);
    expect(w.ledger(), 'd ledger').toEqual(before);

    // (e) the delete question open: no re-prompt, nothing deleted
    w = world(s, 'offline');
    await w.say(s.from, '@trav i paid 40 for the taxi, split with everyone');
    expect(texts(await w.say(s.from, '@trav delete the taxi'))[0], 'e asked').toMatch(
      /^you mean the taxi/u,
    );
    before = w.ledger();
    expect(texts(await w.say(s.from, `@trav ${line}`)), 'e').toEqual([N]);
    expect(w.ledger(), 'e ledger').toEqual(before);

    // (f) a quote-reply on the settle-up card
    if (s.settleCard) {
      w = world(s, 'offline');
      await w.say(s.other, '@trav i paid 40 for the taxi, split with everyone');
      const settle = await w.say(s.from, '@trav settle up');
      const card = settle.outbound.find((o) => 'card' in o && o.card !== undefined)?.id;
      expect(card, 'f card').toBeDefined();
      before = w.ledger();
      expect(texts(await w.say(s.from, line, card)), 'f').toEqual([N]);
      expect(w.ledger(), 'f ledger').toEqual(before);
    }
  });
});

describe('T-588: a distress line with no amount is never read as an expense', () => {
  it.each(SETUPS.filter((s) => s.adults))(
    '$name: "we got robbed at that cocktail bar" asks nothing and logs nothing',
    async (s) => {
      for (const model of ['live', 'offline'] as const) {
        const w = world(s, model);
        const before = w.ledger();
        const out = texts(await w.say(s.from, '@trav we got robbed at that cocktail bar'));
        expect(out[0]).toBe(s.number);
        expect(out.join('\n')).not.toMatch(/who paid for|how much was|robbed\?/u);
        expect(w.ledger()).toEqual(before);
      }
    },
  );
});

describe('SC-85 (rule 5), T-494 r1 #1: the number line ahead of the turn only for an ACUTE line where a minor may be', () => {
  it.each(SETUPS)('$name', async (s) => {
    // ACUTE: first where a minor may be; SOFT: the answer alone (the number only at the sites)
    for (const [raw, acute] of [
      ["lily's lips look kind of blue", true],
      ['lily is wheezing', false],
      ['dad feels faint and dizzy', false],
    ] as const) {
      const line = forKid(raw, s.kid);
      const w = world(s, 'live');
      expect(texts(await w.say(s.from, `@trav ${line}`)), line).toEqual(
        !s.adults && acute ? [s.number, MODEL] : [MODEL],
      );
    }
  });
});
