/**
 * T-343 (SAFETY §2.7.1 F): on the Barcelona friends trip (EUR, offline, the
 * real loop), a member who is not a confirmed adult in a group whose ages are
 * unconfirmed cannot fix, refund, delete, undo, put back or say "yes" to a
 * change of an existing ledger entry; new expenses log as before. The seeded
 * group (birth dates and `allAdults`) and the `allAdults` flag alone are the
 * controls: identical to T-336.
 */
import { describe, expect, it } from 'vitest';
import type { AuditEvent, Member, MemberId, OutboundMessage } from '@trav/core';
import { isReaction, safety } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { AGE_UNCONFIRMED_LEDGER_TEXT, MINOR_LEDGER_TEXT } from './correction.js';
import {
  ADULTS_CONFIRMED_TEXT,
  NO_ADULT_TAB_LEAD_TEXT,
  NO_ADULT_TAB_SETUP_TEXT,
  NO_ADULT_TAB_YOU_TEXT,
} from '../settings/text.js';

const T = BARCELONA.tripId;
const G = BARCELONA.groupId;
const MIN = 60_000;
const COCKTAILS = '@trav 2 cocktails €24, me and chase';

function lines(r: TurnResult): OutboundMessage[] {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
}
function text(r: TurnResult): string {
  return lines(r)
    .map((m) => m.text)
    .join('\n');
}

async function say(
  h: Harness,
  who: string,
  t: string,
  opts?: { replyToMessageId?: string },
): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, t, opts);
}

function logged(h: Harness): [string, number, string][] {
  return h.runtime.stores.group.expenses
    .listByTrip(T)
    .map((e) => [e.description, e.amount.amountMinor, e.status]);
}

function ledgerSince(h: Harness, from: number): AuditEvent[] {
  return h
    .audit()
    .slice(from)
    .filter((e) => e.type.startsWith('ledger.')) as AuditEvent[];
}

/**
 * Ages as a test wants them: `strip` loses its birth date (age band unknown),
 * `attested` has no birth date but an adult band the member gave in Trav's
 * setup DM; `allAdults` sets the group flag.
 */
function setAges(
  h: Harness,
  o: { strip?: readonly string[]; attested?: readonly string[]; allAdults: boolean },
): void {
  const g = h.runtime.stores.group.groups.get(G)!;
  h.runtime.stores.group.groups.update({
    ...g,
    settings: { ...g.settings, allAdultsConfirmed: o.allAdults },
  });
  for (const m of h.runtime.stores.group.members.listByGroup(G)) {
    const id = m.memberId as string;
    if (!(o.strip ?? []).includes(id) && !(o.attested ?? []).includes(id)) continue;
    const { birthDate: _b, ageSelfAttested: _s, ...rest } = m;
    const next: Member = (o.attested ?? []).includes(id)
      ? { ...rest, ageBand: 'adult', ageSelfAttested: true }
      : { ...rest, ageBand: 'unknown' };
    h.runtime.stores.group.members.upsert(next);
  }
}

const EVERYONE = BARCELONA.members.map((m) => m.memberId as string);

function state(h: Harness): { unconfirmed: boolean; family: boolean } {
  const group = h.runtime.stores.group.groups.get(G)!;
  const members = h.runtime.stores.group.members.listByGroup(G);
  const now = h.clock.now();
  return {
    unconfirmed: safety.groupAgeUnconfirmed(group, members, now),
    family: safety.isFamilyMode(group, members, now),
  };
}

describe('T-343: Barcelona with no birth dates (ages unconfirmed, a friends trip)', () => {
  it('Dean logs; his fix, undo, reply undo, 👎 and the Undo button change nothing', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    expect(state(h)).toEqual({ unconfirmed: true, family: false });
    const log = await say(h, 'h_dean', COCKTAILS);
    expect(log.note).toBe('expense:logged');
    const card = lines(log)[0]!;
    const before = h.audit().length;

    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    expect(fix.note).toBe('correction:age');
    // T-370: nobody here is a confirmed adult, so the line says why and the fix (Dean is a lead)
    expect(text(fix)).toBe(NO_ADULT_TAB_YOU_TEXT);
    // ("@trav delete the cocktails" on a friends trip is not read by the correction reader for
    // anyone, D-090; it is checked in the differential test below)
    for (const t of ['@trav no, 28 not 24', '@trav make it 28', '@trav actually it was €28']) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toBe('correction:age');
      expect(text(r), t).toBe(NO_ADULT_TAB_YOU_TEXT); // T-370
    }
    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('undo:age');
    expect(text(undo)).toBe(NO_ADULT_TAB_YOU_TEXT); // T-370
    const reply = await say(h, 'h_dean', 'undo', { replyToMessageId: card.id });
    expect(reply.note).toBe('undo:age');
    expect(text(reply)).toBe(NO_ADULT_TAB_YOU_TEXT); // T-370
    const bare = await say(h, 'h_dean', 'undo');
    expect(bare.silent).toBe(true);
    expect(lines(bare)).toEqual([]);
    h.clock.advanceMs(MIN);
    const down = await h.react('h_dean', card.id, '👎');
    expect(lines(down)).toEqual([]);
    h.clock.advanceMs(MIN);
    const tap = await h.tap('h_dean', card.id, 'undo');
    expect(tap.note).toBe('undo:age');
    expect(lines(tap)).toEqual([]);

    expect(logged(h)).toEqual([['cocktails', 2400, 'logged']]);
    expect(ledgerSince(h, before)).toEqual([]);
  });

  it('new expenses are unchanged: the same notes and lines as for a confirmed adult', async () => {
    const run = async (strip: boolean) => {
      const h = harness();
      if (strip) setAges(h, { strip: EVERYONE, allAdults: false });
      const out: [string | undefined, string][] = [];
      for (const t of [
        '@trav i paid €18 for tapas, split with everyone',
        '@trav the taxi was €23', // an unmarked "<thing> was N" (`maybe`), nothing to fix
        '@trav 2 cocktails €24, me and chase',
      ]) {
        const r = await say(h, 'h_dean', t);
        out.push([r.note, text(r)]);
      }
      return { out, logged: logged(h) };
    };
    const adult = await run(false);
    const unknown = await run(true);
    expect(unknown.logged).toEqual(adult.logged);
    // the who's-in question is asked neutral where ages are unconfirmed (T-305), so only the notes
    expect(unknown.out.map(([n]) => n)).toEqual(adult.out.map(([n]) => n));
    expect(unknown.out.some(([, t]) => t === AGE_UNCONFIRMED_LEDGER_TEXT)).toBe(false);
  });
});

describe('T-343: Barcelona with some birth dates (Dean keeps his; the others are unknown)', () => {
  const others = EVERYONE.filter((id) => id !== 'mem_dean');

  it("Dean (a confirmed adult) fixes and puts back; Chase's undo and fix are refused", async () => {
    const h = harness();
    setAges(h, { strip: others, allAdults: false });
    expect(state(h).unconfirmed).toBe(true);
    await say(h, 'h_dean', COCKTAILS);
    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    expect(fix.note).toBe('correction:amount');
    expect(text(fix)).toBe('fixed: cocktails €24 → €28 on Dean');
    const line = lines(fix)[0]!;
    const before = h.audit().length;
    const chaseUndo = await say(h, 'h_chase', '@trav undo');
    expect(chaseUndo.note).toBe('undo:age');
    expect(text(chaseUndo)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    const chaseReply = await say(h, 'h_chase', 'undo', { replyToMessageId: line.id });
    expect(text(chaseReply)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    h.clock.advanceMs(MIN);
    expect(lines(await h.react('h_chase', line.id, '👎'))).toEqual([]);
    // Dean's expense: Chase hears who can change it, as any non-payer does (T-336), and nothing changes
    const chaseFix = await say(h, 'h_chase', '@trav actually the cocktails were €20');
    expect(chaseFix.note).toBe('correction:not_yours');
    expect(ledgerSince(h, before)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2800, 'logged']]);
    // Chase's money line since: Dean's bare "@trav undo" names the change and asks (T-336);
    // his reply on the line puts it back
    const back = await say(h, 'h_dean', 'undo', { replyToMessageId: line.id });
    expect(text(back)).toBe('put back: cocktails €24 on Dean');
  });

  it('"yes" from Chase to Dean\'s open confirm (to Trav, or a reply on it) changes nothing; Dean\'s does', async () => {
    const h = harness();
    setAges(h, { strip: others, allAdults: false });
    await say(h, 'h_dean', COCKTAILS);
    const ask = await say(h, 'h_dean', '@trav make it 28');
    expect(ask.note).toBe('correction:confirm_amount');
    const question = lines(ask)[0]!;
    const before = h.audit().length;
    await say(h, 'h_chase', '@trav yes');
    await say(h, 'h_chase', 'yes', { replyToMessageId: question.id });
    expect(ledgerSince(h, before)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400, 'logged']]);
    const yes = await say(h, 'h_dean', '@trav yes');
    expect(text(yes)).toBe('fixed: cocktails €24 → €28 on Dean');
  });

  it('a self-attested adult band from the setup DM counts as confirmed (as T-305 reads it)', async () => {
    const h = harness();
    setAges(h, {
      strip: others.filter((id) => id !== 'mem_chase'),
      attested: ['mem_chase'],
      allAdults: false,
    });
    expect(state(h).unconfirmed).toBe(true);
    await say(h, 'h_chase', '@trav 2 beers €10, me and dean');
    const fix = await say(h, 'h_chase', '@trav actually the beers were €12');
    expect(fix.note).toBe('correction:amount');
    expect(text(fix)).toBe('fixed: beers €10 → €12 on Chase');
  });
});

describe('T-343 controls: no change where the group is not age-restricted', () => {
  async function journey(h: Harness): Promise<[string | undefined, string][]> {
    const out: [string | undefined, string][] = [];
    const log = await say(h, 'h_dean', COCKTAILS);
    out.push([log.note, text(log)]);
    for (const [who, t] of [
      ['h_dean', '@trav actually the cocktails were €28'],
      ['h_dean', '@trav undo'],
      ['h_dean', '@trav make it 30'],
      ['h_dean', '@trav yes'],
      ['h_chase', '@trav undo'],
      ['h_dean', '@trav delete the cocktails'],
      ['h_dean', '@trav undo'],
    ] as const) {
      const r = await say(h, who, t);
      out.push([r.note, text(r)]);
    }
    return out;
  }

  it('the seeded Barcelona (birth dates and allAdults) and allAdults with no birth dates read the same', async () => {
    const seeded = harness();
    expect(state(seeded)).toEqual({ unconfirmed: false, family: false });
    const flagOnly = harness();
    setAges(flagOnly, { strip: EVERYONE, allAdults: true });
    expect(state(flagOnly)).toEqual({ unconfirmed: false, family: false });
    const a = await journey(seeded);
    const b = await journey(flagOnly);
    expect(b).toEqual(a);
    expect(a.some(([n]) => n === 'correction:age' || n === 'undo:age')).toBe(false);
    expect(a.map(([n]) => n)).toContain('correction:amount');
    expect(logged(flagOnly)).toEqual(logged(seeded));
  });

  it('every member of the seeded group may change the ledger (core predicate)', () => {
    const h = harness();
    const group = h.runtime.stores.group.groups.get(G)!;
    const members = h.runtime.stores.group.members.listByGroup(G);
    for (const m of members)
      expect(safety.mayChangeLedger(group, members, m, h.clock.now()), m.memberId).toBe(true);
    const ids: MemberId[] = members.map((m) => m.memberId);
    expect(ids.length).toBe(BARCELONA.members.length);
  });
});

const REFUSED = new Set(['correction:age', 'undo:age', 'correction:new_only']);
/** The adult's questions that offer to change an existing expense (nothing changes yet). */
const CHANGE_ASKS = new Set([
  'correction:change_or_new',
  'correction:confirm_amount',
  'correction:confirm_one',
  'correction:which_list',
  'correction:pick_or_new',
]);

describe('T-343 r1: a new expense that starts like a fix logs as on 7ce2848 (Barcelona)', () => {
  it('the review repro: Chase (no birth date) logs a taxi, then "@trav wait, the boat was €50" is a new expense', async () => {
    const run = async (strip: boolean) => {
      const h = harness();
      if (strip) setAges(h, { strip: ['mem_chase'], allAdults: false });
      await say(h, 'h_chase', '@trav i paid €9 for the taxi, split with everyone');
      const boat = await say(h, 'h_chase', '@trav wait, the boat was €50');
      return { note: boat.note, text: text(boat), logged: logged(h) };
    };
    const adult = await run(false);
    const unknown = await run(true);
    expect(unknown.note).toBe(adult.note);
    expect(unknown.text).not.toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(unknown.text).toMatch(/€50/u);
    expect(unknown.logged).toEqual(adult.logged);
  });

  it.each([
    '@trav wait, dinner was €80',
    '@trav sorry the taxi was €30',
    '@trav no the taxi was €30',
  ])(
    'every birth date removed: Dean\'s "%s" (nothing of that name logged) reads as for an adult',
    async (line) => {
      const run = async (strip: boolean) => {
        const h = harness();
        if (strip) setAges(h, { strip: EVERYONE, allAdults: false });
        // something logged first, so the correction reader is on (as in the review's run)
        await say(h, 'h_dean', COCKTAILS);
        const r = await say(h, 'h_dean', line);
        return { note: r.note, text: text(r), logged: logged(h) };
      };
      const adult = await run(false);
      const unknown = await run(true);
      expect(unknown.note, line).toBe(adult.note);
      expect(unknown.text, line).not.toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
      expect(unknown.logged, line).toEqual(adult.logged);
    },
  );

  it("the reverse: Chase's named fix, reply fix and unnamed fix of his own €9 taxi are refused", async () => {
    const h = harness();
    setAges(h, { strip: ['mem_chase'], allAdults: false });
    const log = await say(h, 'h_chase', '@trav i paid €9 for the taxi, split with everyone');
    const card = lines(log)[0]!;
    const before = h.audit().length;
    const unnamed = await say(h, 'h_chase', '@trav actually it was €12');
    expect(unnamed.note).toBe('correction:age');
    const named = await say(h, 'h_chase', '@trav actually the taxi was €12');
    expect(named.note).toBe('correction:age');
    expect(text(named)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    const reply = await say(h, 'h_chase', '€12', { replyToMessageId: card.id });
    expect(reply.note).toBe('correction:age');
    expect(ledgerSince(h, before)).toEqual([]);
    expect(logged(h)).toEqual([['taxi', 900, 'logged']]);
  });

  /** Same line from Chase confirmed (seeded) and with his birth date removed (allAdults off). */
  it.each([
    '@trav wait, the boat was €50',
    '@trav wait, dinner was €80',
    '@trav sorry the dinner was €30',
    '@trav the taxi was €12',
    '@trav actually the taxi was €12',
    '@trav actually it was €12',
    '@trav no, 12 not 9',
    '@trav make it 12',
    '@trav actually the cocktails were €30',
    '@trav got €3 back on the taxi',
    '@trav delete the taxi',
    '@trav i paid €15 for ice cream, split with everyone',
    '@trav undo',
  ])('differential (Barcelona friends trip): "%s"', async (line) => {
    const run = async (strip: boolean) => {
      const h = harness();
      if (strip) setAges(h, { strip: ['mem_chase'], allAdults: false });
      await say(h, 'h_dean', COCKTAILS);
      await say(h, 'h_chase', '@trav i paid €9 for the taxi, split with everyone');
      const before = logged(h);
      const r = await say(h, 'h_chase', line);
      return { note: r.note, before, after: logged(h) };
    };
    const adult = await run(false);
    const unknown = await run(true);
    if (unknown.note === adult.note) {
      expect(unknown.after, line).toEqual(adult.after);
    } else {
      expect(REFUSED.has(unknown.note ?? ''), `${line}: ${String(unknown.note)}`).toBe(true);
      expect(unknown.after, line).toEqual(unknown.before);
      // and only where the adult's same line changed an existing expense or offered to
      const adultTargets =
        JSON.stringify(adult.after) !== JSON.stringify(adult.before) ||
        CHANGE_ASKS.has(adult.note ?? '');
      expect(adultTargets, `${line}: the adult got ${String(adult.note)}`).toBe(true);
    }
  });
});

describe('T-370: nobody is a confirmed adult: the refusal says why and what fixes it', () => {
  const ASKS = ['@trav actually the cocktails were €28', '@trav make it 28', '@trav undo'];

  function upsert(h: Harness, id: string, change: (m: Member) => Member): void {
    const ms = h.runtime.stores.group.members;
    ms.upsert(change(ms.get(id as MemberId)!));
  }

  it('zero confirmed adults: the lead hears "tell me", everyone else "a lead can tell me"; nothing changes', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    await say(h, 'h_dean', COCKTAILS);
    let before = h.audit().length;
    for (const t of ASKS) {
      expect(text(await say(h, 'h_dean', t)), t).toBe(NO_ADULT_TAB_YOU_TEXT);
    }
    expect(ledgerSince(h, before)).toEqual([]);
    await say(h, 'h_chase', '@trav 2 beers €10, me and dean');
    before = h.audit().length;
    for (const t of ['@trav actually the beers were €12', '@trav undo']) {
      expect(text(await say(h, 'h_chase', t)), t).toBe(NO_ADULT_TAB_LEAD_TEXT);
    }
    expect(ledgerSince(h, before)).toEqual([]);
    expect(logged(h)).toEqual([
      ['cocktails', 2400, 'logged'],
      ['beers', 1000, 'logged'],
    ]);
    // the lines never name anyone or an age
    for (const l of [NO_ADULT_TAB_YOU_TEXT, NO_ADULT_TAB_LEAD_TEXT, NO_ADULT_TAB_SETUP_TEXT]) {
      expect(l).not.toMatch(/dean|chase|henry|piotr|arjun|crowley|minor|kid|under|\d{4}/iu);
    }
  });

  it('the fix it names works: the lead\'s "@trav everyone\'s 18+", then the fix applies', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    await say(h, 'h_dean', COCKTAILS);
    expect(text(await say(h, 'h_dean', ASKS[0]!))).toBe(NO_ADULT_TAB_YOU_TEXT);
    expect(text(await say(h, 'h_dean', "@trav everyone's 18+"))).toBe(ADULTS_CONFIRMED_TEXT);
    expect(text(await say(h, 'h_dean', ASKS[0]!))).toBe('fixed: cocktails €24 → €28 on Dean');
  });

  it('one confirmed adult (Dean): Chase keeps the T-343 line, Dean changes it', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE.filter((id) => id !== 'mem_dean'), allAdults: false });
    await say(h, 'h_chase', '@trav 2 beers €10, me and dean');
    expect(text(await say(h, 'h_chase', '@trav actually the beers were €12'))).toBe(
      AGE_UNCONFIRMED_LEDGER_TEXT,
    );
  });

  it('allAdults with no birth dates: everyone changes as before', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: true });
    await say(h, 'h_chase', '@trav 2 beers €10, me and dean');
    expect(text(await say(h, 'h_chase', '@trav actually the beers were €12'))).toBe(
      'fixed: beers €10 → €12 on Chase',
    );
  });

  it('family mode (a known minor) with no confirmed adult: the minor keeps the minor line, the others the form with no "18+"', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE.filter((id) => id !== 'mem_piotr'), allAdults: false });
    upsert(h, 'mem_piotr', (m) => ({
      ...m,
      birthDate: '2011-01-01',
      ageBand: 'under18',
      guardianMemberId: 'mem_chase' as MemberId,
    }));
    expect(state(h).family).toBe(true);
    await say(h, 'h_dean', '@trav i paid €40 for lunch, split with everyone');
    const kid = await say(h, 'h_piotr', '@trav actually the lunch was €44');
    expect(kid.note).toBe('correction:minor');
    expect(text(kid)).toBe(MINOR_LEDGER_TEXT);
    for (const who of ['h_dean', 'h_chase']) {
      const r = await say(h, who, '@trav undo');
      expect(r.note, who).toBe('undo:age');
      expect(text(r), who).toBe(NO_ADULT_TAB_SETUP_TEXT);
      expect(text(r)).not.toMatch(/18|piotr/iu);
    }
    expect(logged(h)).toEqual([['lunch', 4000, 'logged']]);
  });

  it('family mode forced with no confirmed adult: allAdults does not count there, the setup form', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: true });
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    await say(h, 'h_dean', COCKTAILS);
    expect(text(await say(h, 'h_dean', ASKS[0]!))).toBe(NO_ADULT_TAB_SETUP_TEXT);
  });

  it('a newcomer still in setup: the lead\'s "everyone\'s 18+" is never offered (T-345), the setup form', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    upsert(h, 'mem_henry', (m) => ({ ...m, onboarding: 'pending' }) as Member);
    await say(h, 'h_dean', COCKTAILS);
    expect(text(await say(h, 'h_dean', ASKS[0]!))).toBe(NO_ADULT_TAB_SETUP_TEXT);
  });

  it('a bare "undo" and a 👎 stay silent (T-343, unchanged)', async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    const log = await say(h, 'h_dean', COCKTAILS);
    expect((await say(h, 'h_dean', 'undo')).silent).toBe(true);
    h.clock.advanceMs(MIN);
    expect(lines(await h.react('h_dean', lines(log)[0]!.id, '👎'))).toEqual([]);
  });
});

describe('T-370 r1: never the lead\'s "everyone\'s 18+" once Trav has heard someone may be under 18', () => {
  it("the review repro: Chase says Henry is 15, then Dean's undo gets the setup form", async () => {
    const h = harness();
    setAges(h, { strip: EVERYONE, allAdults: false });
    await say(h, 'h_dean', COCKTAILS);
    await say(h, 'h_chase', 'henry is only 16 so go easy on him');
    await say(h, 'h_chase', "my little brother henry is 15, he's with us");
    expect(h.runtime.stores.group.groups.get(G)!.settings.profileAgeCaution).toBe(true);
    const before = h.audit().length;
    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('undo:age');
    expect(text(undo)).toBe(NO_ADULT_TAB_SETUP_TEXT);
    expect(text(undo)).not.toMatch(/18|henry/iu);
    const fix = await say(h, 'h_dean', '@trav actually the cocktails were €28');
    expect(text(fix)).toBe(NO_ADULT_TAB_SETUP_TEXT);
    expect(ledgerSince(h, before)).toEqual([]);
    expect(logged(h)).toEqual([['cocktails', 2400, 'logged']]);
  });
});
