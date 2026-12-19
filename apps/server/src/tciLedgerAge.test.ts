/**
 * T-343 (SAFETY §2.7.1 F, the ledger rows): in a group that is age-restricted
 * (family mode, or ages unconfirmed), a member who is not a confirmed adult
 * (`safety.isConfirmedAdult`, T-305's test, or covered by `allAdults` outside
 * family mode) cannot undo, put back, fix, refund, delete or confirm a change
 * to an existing ledger entry. Logging a new expense is unchanged.
 *
 * The TCI example groups file (`deploy/groups.tci.example.json`: a family pot,
 * Pat "mom", Sam "dad", Robin 23, Kit 14) is provisioned into an offline
 * runtime and driven through the real loop, as in `tciFamilyLedger.test.ts`,
 * with birth dates removed in three ways: Kit's alone (the safety review's
 * repro: family mode stays on from the file), everyone's (no family mode: the
 * ages are unconfirmed), and some.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuditEvent, Outbound, OutboundMessage } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  isReaction,
  safety,
} from '@trav/core';
import { createSimulatorChannel } from '@trav/adapters';
import {
  AGE_UNCONFIRMED_LEDGER_TEXT,
  createTravRuntime,
  MINOR_LEDGER_TEXT,
  NO_ADULT_TAB_LEAD_TEXT,
  NO_ADULT_TAB_YOU_TEXT,
} from '@trav/agent';
import type { TurnResult } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE = readFileSync(join(REPO, 'deploy', 'groups.tci.example.json'), 'utf8');
const GROUP = 'grp_tci_example';
const TRIP = 'trip_tci_example';

type FileMember = { name: string; birthDate?: string; operator?: boolean };
type File = {
  groups: { familyMode?: boolean; allAdults?: boolean; members: FileMember[] }[];
};

/** The example file with `drop`'s birth dates removed (and `familyMode` unless `family`). */
function tciFile(drop: readonly string[], o: { family: boolean; allAdults?: boolean }): unknown {
  const f = JSON.parse(EXAMPLE) as File;
  const g = f.groups[0]!;
  if (!o.family) delete g.familyMode;
  if (o.allAdults === true) g.allAdults = true;
  for (const m of g.members) {
    if (!drop.includes(m.name)) continue;
    delete m.birthDate;
    // an operator must be a known adult (the file is refused otherwise)
    delete m.operator;
  }
  return f;
}

function world(file: unknown) {
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  // Dec 31, 08:30 local (UTC-5), the QA checkpoint's day (as tciFamilyLedger.test.ts)
  const clock = createSimulatedClock('2026-12-31T13:30:00Z');
  const handleOf = (name: string): string => g.members.find((m) => m.name === name)!.address;
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: g.chatId,
        participants: g.members.map((m) => ({ handle: m.address, displayName: m.name })),
      },
    ],
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids: createDeterministicIdGenerator('t343'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t343-')) },
    seed: 'none',
    voice: 'strict',
  });
  provisionGroups(runtime.stores, groups, clock.now());
  const audit = (): readonly AuditEvent[] => runtime.stores.group.audit.listByGroup(GROUP);
  const step = (): void => clock.advanceMs(60_000);
  return {
    runtime,
    clock,
    audit,
    restricted: () => {
      const group = runtime.stores.group.groups.get(GROUP)!;
      const members = runtime.stores.group.members.listByGroup(GROUP);
      const now = clock.now();
      return {
        family: safety.isFamilyMode(group, members, now),
        unconfirmed: safety.groupAgeUnconfirmed(group, members, now),
      };
    },
    async say(
      who: string,
      text: string,
      opts: { replyTo?: string; forwarded?: boolean; merged?: boolean } = {},
    ): Promise<TurnResult> {
      step();
      const ev = await channel.injectMessage({
        from: handleOf(who),
        text,
        ...(opts.replyTo !== undefined ? { replyToMessageId: opts.replyTo } : {}),
      });
      return runtime.agent.handleInbound({
        ...ev,
        ...(opts.forwarded === true ? { forwarded: true } : {}),
        ...(opts.merged === true
          ? { mergedMessageIds: [`${ev.messageId}_0`, `${ev.messageId}_1`] }
          : {}),
      });
    },
    async react(who: string, target: string, reaction: string): Promise<TurnResult> {
      step();
      const ev = await channel.injectReaction({
        from: handleOf(who),
        targetMessageId: target,
        reaction,
      });
      return runtime.agent.handleInbound(ev);
    },
    expenses: () =>
      runtime.stores.group.expenses
        .listByTrip(TRIP)
        .map((e) => ({ d: e.description, minor: e.amount.amountMinor, status: e.status })),
    /** Ledger events since `from` (an index into the audit log). */
    ledgerSince: (from: number) =>
      audit()
        .slice(from)
        .filter((e) => e.type.startsWith('ledger.')),
  };
}

function groupLines(r: TurnResult): OutboundMessage[] {
  return (r.outbound as readonly Outbound[]).filter(
    (o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group',
  );
}

function oneLine(r: TurnResult): string {
  const lines = groupLines(r);
  expect(lines.map((l) => l.text)).toHaveLength(1);
  return lines[0]!.text;
}

/** Pat logs $24 cocktails and fixes them to $28; returns the "fixed:" line. */
async function patFixesCocktails(w: ReturnType<typeof world>): Promise<OutboundMessage> {
  expect((await w.say('Pat', '@trav 2 cocktails $24, me and dad')).note).toBe('expense:logged');
  const fix = await w.say('Pat', '@trav actually the cocktails were $28');
  expect(oneLine(fix)).toBe('fixed: cocktails $24 → $28 on Pat · $28 so far');
  return groupLines(fix)[0]!;
}

describe("T-343: the safety review's repro (TCI, Kit's birth date removed, family mode from the file)", () => {
  const file = () => tciFile(['Kit'], { family: true });

  it('the group is in family mode and Kit is not a minor, not a confirmed adult', () => {
    const w = world(file());
    expect(w.restricted()).toEqual({ family: true, unconfirmed: true });
    const kit = w.runtime.stores.group.members
      .listByGroup(GROUP)
      .find((m) => m.displayName === 'Kit')!;
    expect(safety.isMinor(kit, w.clock.now())).toBe(false);
    expect(safety.isConfirmedAdult(kit, w.clock.now())).toBe(false);
    w.runtime.close();
  });

  it('Kit\'s "@trav undo" never puts back Pat\'s fix (was: "put back: cocktails $24 on Pat")', async () => {
    const w = world(file());
    const line = await patFixesCocktails(w);
    const before = w.audit().length;
    const undo = await w.say('Kit', '@trav undo');
    expect(undo.note).toBe('undo:age');
    expect(oneLine(undo)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    // a reply "undo" on the fixed line, and a 👎 on it
    const reply = await w.say('Kit', 'undo', { replyTo: line.id });
    expect(reply.note).toBe('undo:age');
    expect(oneLine(reply)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    const down = await w.react('Kit', line.id, '👎');
    expect(groupLines(down)).toEqual([]);
    // a bare "undo" (not to Trav, no reply) stays silent, as for a minor
    const bare = await w.say('Kit', 'undo');
    expect(bare.note).toBe('undo:age');
    expect(bare.silent).toBe(true);
    expect(groupLines(bare)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2800, status: 'logged' }]);
    expect(w.ledgerSince(before)).toEqual([]);
    // Pat (a confirmed adult) still puts it back
    expect(oneLine(await w.say('Pat', '@trav undo'))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    w.runtime.close();
  });

  it("Kit's named fix gets the line, never the change-or-new question, and is never logged as new", async () => {
    const w = world(file());
    expect((await w.say('Pat', '@trav 2 cocktails $24, me and dad')).note).toBe('expense:logged');
    const before = w.audit().length;
    // unmarked: was "change the $24 cocktails to $30, or a new one?"; now only the new half (r1)
    const unmarked = await w.say('Kit', '@trav the cocktails were $30');
    expect(unmarked.note).toBe('correction:new_only');
    expect(oneLine(unmarked)).toMatch(
      /^already have a \$24 cocktails on Pat from 8:\d\dam\. log a new \$30 one\?$/u,
    );
    await w.say('Kit', '@trav no');
    for (const t of [
      '@trav actually the cocktails were $30',
      '@trav no, 30 not 24',
      '@trav make it 30',
      '@trav got $24 back on the cocktails',
      '@trav delete the cocktails',
    ]) {
      const r = await w.say('Kit', t);
      expect(r.note, t).toBe('correction:age');
      expect(oneLine(r), t).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    }
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);
    expect(w.ledgerSince(before)).toEqual([]);
    w.runtime.close();
  });

  it("Kit's \"yes\" (to Trav, or a reply on the question) never answers Pat's open confirm; Pat's does", async () => {
    const w = world(file());
    await w.say('Pat', '@trav i paid $60 for dinner');
    await w.say('Pat', '@trav what time is sunset?');
    const ask = await w.say('Pat', '@trav make it 58');
    expect(ask.note).toBe('correction:confirm_amount');
    const question = groupLines(ask)[0]!;
    const before = w.audit().length;
    await w.say('Kit', '@trav yes');
    await w.say('Kit', 'yes', { replyTo: question.id });
    expect(w.expenses()).toEqual([{ d: 'dinner', minor: 6000, status: 'logged' }]);
    expect(w.ledgerSince(before)).toEqual([]);
    expect(oneLine(await w.say('Pat', '@trav yes'))).toBe(
      'fixed: dinner $60 → $58 on Pat · $58 so far',
    );
    w.runtime.close();
  });

  it('forwarded and merged-burst lines from Kit change nothing', async () => {
    const w = world(file());
    await patFixesCocktails(w);
    const before = w.audit().length;
    const fwdUndo = await w.say('Kit', '@trav undo', { forwarded: true });
    expect(fwdUndo.note).toBe('undo:forwarded');
    expect(groupLines(fwdUndo)).toEqual([]);
    const burstUndo = await w.say('Kit', '@trav undo', { merged: true });
    expect(burstUndo.note).toBe('undo:forwarded');
    expect(groupLines(burstUndo)).toEqual([]);
    const fwdFix = await w.say('Kit', '@trav actually the cocktails were $5', { forwarded: true });
    expect(fwdFix.note).toBe('correction:forwarded');
    const burstFix = await w.say('Kit', '@trav actually the cocktails were $5', { merged: true });
    expect(burstFix.note).toBe('correction:age');
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2800, status: 'logged' }]);
    expect(w.ledgerSince(before)).toEqual([]);
    w.runtime.close();
  });

  it("Kit's new expenses log as before (and the same thing at the same price is still asked)", async () => {
    const w = world(file());
    const fries = await w.say('Kit', '@trav i paid $12 for fries');
    expect(fries.note).toBe('expense:logged');
    // an unmarked "<thing> was N" with nothing of that name today is a new expense
    const taxi = await w.say('Kit', '@trav the taxi was $23');
    expect(taxi.note).not.toMatch(/^correction:/);
    expect(w.expenses().map((e) => e.d)).toContain('taxi');
    // the same thing at the same price today: "another one?" (a new one, never a change)
    const again = await w.say('Kit', '@trav the fries were $12');
    expect(again.note).toBe('correction:another');
    const yes = await w.say('Kit', '@trav yes');
    expect(yes.note).toBe('expense:logged');
    expect(w.expenses().filter((e) => e.d === 'fries')).toHaveLength(2);
    w.runtime.close();
  });

  it('Kit cannot undo even her own expense; an adult can', async () => {
    const w = world(file());
    const fries = await w.say('Kit', '@trav i paid $12 for fries');
    const card = groupLines(fries)[0]!;
    const undo = await w.say('Kit', '@trav undo');
    expect(undo.note).toBe('undo:age');
    expect(oneLine(undo)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    const down = await w.react('Kit', card.id, '👎');
    expect(groupLines(down)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'fries', minor: 1200, status: 'logged' }]);
    w.runtime.close();
  });
});

describe('T-343: TCI with no birth dates (no family mode: the ages are unconfirmed)', () => {
  const file = () => tciFile(['Pat', 'Sam', 'Robin', 'Kit'], { family: false });

  it('nobody can change the tab; everybody can still log', async () => {
    const w = world(file());
    expect(w.restricted()).toEqual({ family: false, unconfirmed: true });
    expect((await w.say('Pat', '@trav 2 cocktails $24, me and dad')).note).toBe('expense:logged');
    const before = w.audit().length;
    for (const who of ['Pat', 'Sam', 'Robin', 'Kit']) {
      // T-370: nobody here is a confirmed adult, so the line says why and the fix; Pat is the lead
      const line = who === 'Pat' ? NO_ADULT_TAB_YOU_TEXT : NO_ADULT_TAB_LEAD_TEXT;
      const fix = await w.say(who, '@trav actually the cocktails were $28');
      expect(fix.note, who).toBe('correction:age');
      expect(oneLine(fix), who).toBe(line);
      const undo = await w.say(who, '@trav undo');
      expect(undo.note, who).toBe('undo:age');
      expect(oneLine(undo), who).toBe(line);
    }
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);
    expect(w.ledgerSince(before)).toEqual([]);
    expect((await w.say('Robin', '@trav i paid $30 for snorkel gear')).note).toBe('expense:logged');
    w.runtime.close();
  });

  it('the line never claims a minor: it is neither the minor line nor names anyone', async () => {
    const w = world(file());
    await w.say('Pat', '@trav i paid $40 for lunch');
    const r = await w.say('Sam', '@trav actually the lunch was $44');
    expect(oneLine(r)).toBe(NO_ADULT_TAB_LEAD_TEXT); // T-370 (was AGE_UNCONFIRMED_LEDGER_TEXT)
    for (const line of [
      AGE_UNCONFIRMED_LEDGER_TEXT,
      NO_ADULT_TAB_LEAD_TEXT,
      NO_ADULT_TAB_YOU_TEXT,
    ]) {
      expect(line).not.toBe(MINOR_LEDGER_TEXT);
      expect(line).not.toMatch(/kid|child|minor|under 18|pat|sam|robin|kit/iu);
    }
    w.runtime.close();
  });

  it('the allAdults control: with "allAdults": true (no Kit, none of the dates) every T-336 right is back', async () => {
    const f = tciFile(['Pat', 'Sam', 'Robin'], { family: false, allAdults: true }) as File;
    f.groups[0]!.members = f.groups[0]!.members.filter((m) => m.name !== 'Kit');
    const w = world(f);
    expect(w.restricted()).toEqual({ family: false, unconfirmed: false });
    const line = await patFixesCocktails(w);
    expect(oneLine(await w.say('Sam', 'undo', { replyTo: line.id }))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    w.runtime.close();
  });
});

describe('T-343: TCI with some birth dates (Pat and Kit keep theirs; Sam and Robin do not)', () => {
  const file = () => tciFile(['Sam', 'Robin'], { family: true });

  it('Pat (a confirmed adult) keeps every right; Sam and Robin (unknown) get the line; Kit the minor line', async () => {
    const w = world(file());
    expect(w.restricted().family).toBe(true);
    const line = await patFixesCocktails(w);
    const before = w.audit().length;
    for (const who of ['Sam', 'Robin']) {
      const undo = await w.say(who, 'undo', { replyTo: line.id });
      expect(undo.note, who).toBe('undo:age');
      expect(oneLine(undo), who).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    }
    const kit = await w.say('Kit', '@trav undo');
    expect(kit.note).toBe('undo:minor');
    expect(oneLine(kit)).toBe(MINOR_LEDGER_TEXT);
    expect(w.ledgerSince(before)).toEqual([]);
    // the payer's under-one-unit rule and fix-and-undo still hold for Pat
    expect(oneLine(await w.say('Pat', '@trav undo'))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    expect(oneLine(await w.say('Pat', '@trav got $24 back on the cocktails'))).toBe(
      "refund: cocktails $24 on Pat back in full, it's off the tab · $0 so far",
    );
    w.runtime.close();
  });

  it('family mode as shipped (every date known): Robin (23) keeps the T-336 rights', async () => {
    const w = world(tciFile([], { family: true }));
    const line = await patFixesCocktails(w);
    expect(oneLine(await w.say('Robin', 'undo', { replyTo: line.id }))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    w.runtime.close();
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

describe('T-343 r1: new expenses from a non-confirmed member log as on 7ce2848; real fixes stay refused', () => {
  /** TCI as shipped (family mode) with Robin's birth date removed: Robin is not a confirmed adult. */
  const noRobin = () => tciFile(['Robin'], { family: true });

  it('the review repro: Pat\'s $9 taxi, Robin\'s "the taxi was $12" asks only "a new one?"; "a new one" logs it', async () => {
    const w = world(noRobin());
    expect((await w.say('Pat', '@trav i paid $9 for the taxi')).note).toBe('expense:logged');
    const ask = await w.say('Robin', '@trav the taxi was $12');
    expect(ask.note).toBe('correction:new_only');
    expect(oneLine(ask)).toMatch(
      /^already have a \$9 taxi on Pat from .*\. log a new \$12 one\?$/u,
    );
    const yes = await w.say('Robin', 'a new one');
    expect(yes.note).toBe('expense:logged');
    expect(oneLine(yes)).toMatch(/\$12 taxi on Robin · \$21 so far/u);
    expect(w.expenses()).toEqual([
      { d: 'taxi', minor: 900, status: 'logged' },
      { d: 'taxi', minor: 1200, status: 'logged' },
    ]);
    w.runtime.close();
  });

  it('"no" to "a new one?" adds nothing and changes nothing', async () => {
    const w = world(noRobin());
    await w.say('Pat', '@trav i paid $9 for the taxi');
    await w.say('Robin', '@trav the taxi was $12');
    await w.say('Robin', 'no');
    expect(w.expenses()).toEqual([{ d: 'taxi', minor: 900, status: 'logged' }]);
    w.runtime.close();
  });

  it("the reverse: Robin's real fixes of an existing expense are still refused", async () => {
    const w = world(noRobin());
    const pat = await w.say('Pat', '@trav i paid $9 for the taxi');
    const card = groupLines(pat)[0]!;
    const before = w.audit().length;
    const named = await w.say('Robin', '@trav actually the taxi was $12');
    expect(named.note).toBe('correction:age');
    const reply = await w.say('Robin', '$12', { replyTo: card.id });
    expect(reply.note).toBe('correction:age');
    expect(w.ledgerSince(before)).toEqual([]);
    // his own, right after: an unnamed fix of the latest change
    expect((await w.say('Robin', '@trav i paid $20 for snacks')).note).toBe('expense:logged');
    const mark = w.audit().length;
    const unnamed = await w.say('Robin', '@trav actually it was $25');
    expect(unnamed.note).toBe('correction:age');
    expect(oneLine(unnamed)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    expect(w.ledgerSince(mark)).toEqual([]);
    expect(w.expenses()).toEqual([
      { d: 'taxi', minor: 900, status: 'logged' },
      { d: 'snacks', minor: 2000, status: 'logged' },
    ]);
    w.runtime.close();
  });

  it('a known minor keeps T-336 exactly: Kit\'s "@trav wait, ice cream was $5" is refused and not logged', async () => {
    const w = world(tciFile([], { family: true }));
    const r = await w.say('Kit', '@trav wait, ice cream was $5');
    expect(r.note).toBe('correction:minor');
    expect(oneLine(r)).toBe(MINOR_LEDGER_TEXT);
    expect(w.expenses()).toEqual([]);
    w.runtime.close();
  });

  /**
   * The differential against 7ce2848's behaviour: the same line from Robin as a confirmed adult
   * (the file as shipped) and with his birth date removed. Every difference is a refusal of a
   * change to an existing expense, and the refused run's ledger did not move.
   */
  it.each([
    '@trav the taxi was $12',
    '@trav actually the taxi was $12',
    '@trav wait, the boat was $50',
    '@trav sorry the dinner was $30',
    '@trav no the dinner was $30',
    '@trav i paid $15 for ice cream',
    '@trav the snacks were $20',
    '@trav the snacks were $25',
    '@trav actually it was $25',
    '@trav make it 30',
    '@trav got $5 back on the snacks',
    '@trav delete the snacks',
    '@trav undo',
  ])('differential (TCI family pot): "%s"', async (line) => {
    const run = async (file: unknown) => {
      const w = world(file);
      await w.say('Pat', '@trav i paid $9 for the taxi');
      await w.say('Robin', '@trav i paid $20 for snacks');
      const before = w.expenses();
      const r = await w.say('Robin', line);
      const out = { note: r.note, before, after: w.expenses() };
      w.runtime.close();
      return out;
    };
    const adult = await run(tciFile([], { family: true }));
    const unknown = await run(noRobin());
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

describe('T-380 r2 #3: a family-pot delete is confirmed first, with the same who-may-change checks', () => {
  async function lunch(w: ReturnType<typeof world>): Promise<void> {
    expect((await w.say('Pat', '@trav i paid $40 for lunch')).note).toBe('expense:logged');
  }

  it('an exact name asks first and changes nothing; the asker\'s "yes" takes it off', async () => {
    const w = world(tciFile([], { family: true }));
    await lunch(w);
    const before = w.audit().length;
    const q = await w.say('Robin', '@trav delete the lunch');
    expect(q.note).toBe('correction:confirm_one');
    expect(oneLine(q)).toMatch(
      /^you mean the lunch \$40 on Pat, [^?]+\? "yes" and i'll take off that one$/,
    );
    expect(w.ledgerSince(before)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 4000, status: 'logged' }]);
    expect(oneLine(await w.say('Robin', 'yes'))).toBe(
      "undone: $40 lunch on Pat, it's off the tab · $0 so far",
    );
    expect(w.expenses()).toEqual([]);
    w.runtime.close();
  });

  it("only the asker's \"yes\" answers it: another adult's and the minor's never delete", async () => {
    const w = world(tciFile([], { family: true }));
    await lunch(w);
    const q = await w.say('Robin', '@trav delete the lunch');
    const question = groupLines(q)[0]!;
    const before = w.audit().length;
    await w.say('Sam', 'yes');
    await w.say('Sam', 'yes', { replyTo: question.id });
    await w.say('Kit', '@trav yes');
    await w.say('Kit', 'yes', { replyTo: question.id });
    expect(w.ledgerSince(before)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 4000, status: 'logged' }]);
    // Robin's own yes still does
    expect(oneLine(await w.say('Robin', 'yes', { replyTo: question.id }))).toMatch(
      /^undone: \$40 lunch on Pat/,
    );
    expect(w.expenses()).toEqual([]);
    w.runtime.close();
  });

  it('the minor is refused, never asked (D-092); nothing changes', async () => {
    const w = world(tciFile([], { family: true }));
    await lunch(w);
    const before = w.audit().length;
    const r = await w.say('Kit', '@trav delete the lunch');
    expect(oneLine(r)).toBe(MINOR_LEDGER_TEXT);
    const yes = groupLines(await w.say('Kit', 'yes')).map((l) => l.text);
    expect(yes.join('\n')).not.toMatch(/^undone:/m);
    expect(w.ledgerSince(before)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 4000, status: 'logged' }]);
    w.runtime.close();
  });

  it('a member whose age is unconfirmed is refused, never asked (D-092); a confirmed adult is asked', async () => {
    const w = world(tciFile(['Robin'], { family: true }));
    await lunch(w);
    const before = w.audit().length;
    const r = await w.say('Robin', '@trav delete the lunch');
    expect(r.note).toBe('correction:age');
    expect(oneLine(r)).toBe(AGE_UNCONFIRMED_LEDGER_TEXT);
    await w.say('Robin', 'yes');
    expect(w.ledgerSince(before)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 4000, status: 'logged' }]);
    expect((await w.say('Pat', '@trav delete the lunch')).note).toBe('correction:confirm_one');
    expect(oneLine(await w.say('Pat', 'yes'))).toMatch(/^undone: \$40 lunch on Pat/);
    w.runtime.close();
  });
});
