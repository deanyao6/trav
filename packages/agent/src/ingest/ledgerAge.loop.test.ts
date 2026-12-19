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
import { AGE_UNCONFIRMED_LEDGER_TEXT } from './correction.js';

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
    expect(text(fix)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    for (const t of ['@trav no, 28 not 24', '@trav make it 28', '@trav delete the cocktails']) {
      const r = await say(h, 'h_dean', t);
      expect(r.note, t).toBe('correction:age');
      expect(text(r), t).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    }
    const undo = await say(h, 'h_dean', '@trav undo');
    expect(undo.note).toBe('undo:age');
    expect(text(undo)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    const reply = await say(h, 'h_dean', 'undo', { replyToMessageId: card.id });
    expect(reply.note).toBe('undo:age');
    expect(text(reply)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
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
    const chaseFix = await say(h, 'h_chase', '@trav actually the cocktails were €20');
    expect(chaseFix.note).toBe('correction:age');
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
