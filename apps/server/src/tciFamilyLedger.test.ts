/**
 * T-290 (QA checkpoint Q1, SAFETY §2.7.1): in a family-mode group (Kit, 14)
 * a ledger change is never silent. The TCI example groups file as shipped
 * (`deploy/groups.tci.example.json`: familyMode, Pat "mom", Sam "dad",
 * Robin 23, Kit 14) is provisioned into an offline runtime and driven through
 * the real loop on the simulator channel. Every code-written ledger line that
 * echoes a drink-named expense goes out as the "logged:" line does (a record,
 * not a suggestion); the model-written text and asks keep the family rules.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuditEvent, Outbound, OutboundMessage } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import type { TranscriptMessage } from '@trav/adapters';
import { createSimulatorChannel } from '@trav/adapters';
import {
  createModelClient,
  createTravRuntime,
  MINOR_LEDGER_TEXT,
  readModelEnv,
  POT_UNCHANGED_CLEAR_TEXT,
  POT_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_PLAIN_TEXT,
} from '@trav/agent';
import type { CompletionRequest, ModelClient, TurnResult } from '@trav/agent';
import { parseGroupsFile, provisionGroups } from './provision.js';

const REPO = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE = readFileSync(join(REPO, 'deploy', 'groups.tci.example.json'), 'utf8');
const GROUP = 'grp_tci_example';
const TRIP = 'trip_tci_example';
/** Drink and night words that must never reach Kit's DM. */
const DRINKY = /cocktail|beer|rum|wine|bar\b|vodka|gin\b|cervesa/i;

type File = {
  groups: {
    currency: string;
    familyMode?: boolean;
    allAdults?: boolean;
    members: { name: string; birthDate?: string }[];
  }[];
};

function tciFile(change: (f: File) => void = () => undefined): unknown {
  const f = JSON.parse(EXAMPLE) as File;
  change(f);
  return f;
}

function world(
  file: unknown = tciFile(),
  modelFor?: (clock: ReturnType<typeof createSimulatedClock>) => ModelClient,
) {
  const groups = parseGroupsFile(file);
  const g = groups[0]!;
  // Dec 31, 08:30 local (UTC-5), the QA checkpoint's day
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
    ids: createDeterministicIdGenerator('t290'),
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t290-')) },
    seed: 'none',
    voice: 'strict',
    ...(modelFor !== undefined ? { model: modelFor(clock) } : {}),
  });
  provisionGroups(runtime.stores, groups, clock.now());
  const audit = (): readonly AuditEvent[] => runtime.stores.group.audit.listByGroup(GROUP);
  const step = (): void => clock.advanceMs(60_000);
  return {
    runtime,
    clock,
    channel,
    audit,
    async say(
      who: string,
      text: string,
      opts: { replyTo?: string; messageId?: string; photo?: string } = {},
    ): Promise<TurnResult> {
      step();
      const ev = await channel.injectMessage({
        from: handleOf(who),
        text,
        ...(opts.replyTo !== undefined ? { replyToMessageId: opts.replyTo } : {}),
        ...(opts.messageId !== undefined ? { messageId: opts.messageId } : {}),
        ...(opts.photo !== undefined
          ? { attachments: [{ kind: 'image' as const, mimeType: 'image/png', uri: opts.photo }] }
          : {}),
      });
      return runtime.agent.handleInbound(ev);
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
    suppressed: () => audit().filter((e) => e.type === 'content.suppressed'),
    /** Everything Trav sent to Kit's DM. */
    kitDms: () =>
      channel
        .transcript()
        .filter(
          (e): e is TranscriptMessage =>
            e.type === 'message' && e.direction === 'outbound' && e.dmHandle === handleOf('Kit'),
        ),
  };
}

/** The turn's group-lane messages (Trav's lines in the chat everyone reads). */
function groupLines(r: TurnResult): OutboundMessage[] {
  return (r.outbound as readonly Outbound[]).filter(
    (o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group',
  );
}

/** Exactly one group message: its text. */
function oneLine(r: TurnResult): string {
  const lines = groupLines(r);
  expect(lines.map((l) => l.text)).toHaveLength(1);
  return lines[0]!.text;
}

function edits(audit: readonly AuditEvent[]): unknown[] {
  return audit
    .filter((e) => e.type === 'ledger.entry_edited')
    .map((e) => [
      (e.payload['before'] as { amountMinor?: number }).amountMinor,
      (e.payload['after'] as { amountMinor?: number }).amountMinor,
      e.payload['cause'],
    ]);
}

describe('T-290: the QA repro (T7b/T8), TCI family group as shipped', () => {
  it('log, correct, undo: one group line each, the right amounts, and nothing held', async () => {
    const w = world();
    const g = w.runtime.stores.group.groups.get(GROUP)!;
    expect(g.settings.familyModeForced).toBe(true);

    const log = await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    expect(log.note).toBe('expense:logged');
    expect(oneLine(log)).toBe('logged: $24 cocktails on Pat · $24 so far\n👎 to undo');

    const fix = await w.say('Pat', '@trav actually the cocktails were $28');
    expect(fix.note).toBe('correction:amount');
    expect(fix.silent).toBe(false);
    expect(oneLine(fix)).toBe('fixed: cocktails $24 → $28 on Pat · $28 so far');
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2800, status: 'logged' }]);

    const undo = await w.say('Pat', '@trav undo');
    expect(undo.note).toBe('correction:undo');
    expect(oneLine(undo)).toBe('put back: cocktails $24 on Pat · $24 so far');
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);

    expect(edits(w.audit())).toEqual([
      [2400, 2800, 'correction'],
      [2800, 2400, 'undo'],
    ]);
    // every ledger change has its delivered line, and nothing was screened out
    expect(w.suppressed()).toEqual([]);
    const sent = w
      .audit()
      .filter((e) => e.type === 'message.sent' && e.payload['lane'] === 'group');
    expect(sent).toHaveLength(3);
    // nothing with a drink word went to Kit's DM
    expect(w.kitDms().filter((m) => DRINKY.test(m.text))).toEqual([]);
    w.runtime.close();
  });

  it('the control (lunch) reads the same way', async () => {
    const w = world();
    await w.say('Sam', '@trav i paid $84 for lunch, split with everyone');
    expect(oneLine(await w.say('Sam', '@trav actually lunch was $90'))).toBe(
      'fixed: lunch $84 → $90 on Sam · $90 so far',
    );
    expect(oneLine(await w.say('Sam', '@trav undo'))).toBe(
      'put back: lunch $84 on Sam · $84 so far',
    );
    w.runtime.close();
  });
});

describe('T-290: 👎, a second correction and undo twice on a drink-named expense', () => {
  it('👎 on the correction line puts it back; a second correction and its undo; a second undo changes nothing', async () => {
    const w = world();
    await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    const fix = await w.say('Pat', '@trav actually the cocktails were $28');
    const fixLine = groupLines(fix)[0]!;
    // 👎 on the "fixed:" line
    const down = await w.react('Pat', fixLine.id, '👎');
    expect(oneLine(down)).toBe('put back: cocktails $24 on Pat · $24 so far');
    // a second correction, then "@trav undo" twice
    expect(oneLine(await w.say('Pat', '@trav actually the cocktails were $30'))).toBe(
      'fixed: cocktails $24 → $30 on Pat · $30 so far',
    );
    expect(oneLine(await w.say('Pat', '@trav undo'))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    const again = await w.say('Pat', '@trav undo');
    expect(again.silent).toBe(false);
    expect(oneLine(again)).not.toMatch(/put back|fixed/);
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);
    expect(edits(w.audit())).toEqual([
      [2400, 2800, 'correction'],
      [2800, 2400, 'undo'],
      [2400, 3000, 'correction'],
      [3000, 2400, 'undo'],
    ]);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('👎 on the "logged:" line takes it off the tab, with one line', async () => {
    const w = world();
    const log = await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    const down = await w.react('Pat', groupLines(log)[0]!.id, '👎');
    expect(down.note).toBe('undo:done');
    expect(oneLine(down)).toBe("undone: $24 cocktails on Pat, it's off the tab");
    // off the tab: no longer listed, one delete audited
    expect(w.expenses()).toEqual([]);
    expect(w.audit().filter((e) => e.type === 'ledger.entry_deleted')).toHaveLength(1);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('"@trav undo" on a logged drink line (no correction yet) takes it off with one line', async () => {
    const w = world();
    await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    const undo = await w.say('Pat', '@trav undo');
    expect(undo.note).toBe('undo:done');
    expect(oneLine(undo)).toBe("undone: $24 cocktails on Pat, it's off the tab");
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });
});

describe('T-290: every other ledger line that names a drink-named expense is sent', () => {
  it('"another one?" and "change … or a new one?" (the same name, the same trip day)', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $16 for the beers, split with everyone');
    const another = await w.say('Pat', '@trav beers were 16');
    expect(another.note).toBe('correction:another');
    expect(oneLine(another)).toMatch(/^already have a \$16 beers on Pat from .+\. another one\?$/);
    const change = await w.say('Pat', '@trav beers were 18');
    expect(change.note).toBe('correction:change_or_new');
    expect(oneLine(change)).toBe('change the $16 beers to $18, or a new one?');
    expect(oneLine(await w.say('Pat', 'change it'))).toBe(
      'fixed: beers $16 → $18 on Pat · $18 so far',
    );
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('"which beers?" with two of them, and the fix that names whose', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $16 for the beers, split with everyone');
    await w.say('Sam', '@trav i paid $12 for the beers, split with everyone');
    const which = await w.say('Pat', '@trav actually the beers were $20');
    expect(which.note).toBe('correction:which_list');
    expect(oneLine(which)).toMatch(/^which beers\? beers \$12 on Sam, .+ · beers \$16 on Pat, .+$/);
    const pick = await w.say('Pat', 'the first one');
    expect(oneLine(pick)).toMatch(/^fixed: beers \(Sam's, .+\) \$12 → \$20 · \$36 so far$/);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('a refund too big, the same amount, a refund, the near-match question, a delete and its undo', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $30 for 2 cocktails');
    const big = await w.say('Pat', '@trav got $50 back on the cocktails');
    expect(big.note).toBe('correction:refund_big');
    expect(oneLine(big)).toBe('2 cocktails was only $30. how much came back?');
    const same = await w.say('Pat', '@trav actually the cocktails were $30');
    expect(same.note).toBe('correction:same');
    expect(oneLine(same)).toBe('2 cocktails is already $30');
    const refund = await w.say('Pat', '@trav got $5 back on the cocktails');
    expect(oneLine(refund)).toBe('refund: 2 cocktails $30 → $25 on Pat · $25 so far');
    const near = await w.say('Pat', '@trav delete the cocktails');
    expect(near.note).toBe('correction:confirm_one');
    expect(oneLine(near)).toMatch(
      /^you mean the 2 cocktails \$25 on Pat, .+\? "yes" and i'll take off that one$/,
    );
    const yes = await w.say('Pat', 'yes');
    expect(oneLine(yes)).toBe("undone: $25 2 cocktails on Pat, it's off the tab · $0 so far");
    const back = await w.say('Pat', '@trav undo');
    expect(oneLine(back)).toBe('put back: $25 2 cocktails on Pat · $25 so far');
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('a full refund takes it off with one line', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $30 for 2 cocktails');
    const full = await w.say('Pat', '@trav got $30 back on the cocktails');
    expect(oneLine(full)).toBe(
      "refund: 2 cocktails $30 on Pat back in full, it's off the tab · $0 so far",
    );
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('the currency question names the drink and is asked; the answer logs it', async () => {
    const w = world();
    const q = await w.say('Pat', '@trav i paid 40 euros for the rum');
    expect(q.note).toBe('expense:clarify:trip_currency');
    expect(oneLine(q)).toBe(
      "what was the rum in dollars? the tab's in USD and i can't convert €40 yet",
    );
    const a = await w.say('Pat', '$45');
    expect(oneLine(a)).toMatch(/^logged: \$45 rum on Pat/);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('r2 #1: "who\'s in" is a participation question: asked without the item (Kit reads it)', async () => {
    const w = world();
    for (const ask of [
      '@trav i paid $30 for cocktails, split with a few of us',
      '@trav i paid $30 for cocktails, split with some of us',
    ]) {
      const q = await w.say('Pat', ask);
      expect(q.note, ask).toMatch(/^expense:clarify:participants/);
      const line = oneLine(q);
      expect(line, ask).toMatch(/^who's in on the \$30 Pat just paid/);
      expect(line, ask).not.toMatch(/cocktail/i);
      await w.say('Pat', 'never mind');
    }
    // the answer logs it, and the record names it as before
    await w.say('Pat', '@trav i paid $30 for cocktails, split with a few of us');
    const a = await w.say('Pat', 'me and sam');
    expect(oneLine(a)).toMatch(/^logged: \$30 cocktails on Pat/);
    const all = w.channel
      .transcript()
      .filter((e): e is TranscriptMessage => e.type === 'message' && e.direction === 'outbound');
    expect(all.filter((m) => /who's in on .*cocktail/i.test(m.text))).toEqual([]);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('r2 #1: an all-adult group still names it ("who\'s in on the $30 cocktails")', async () => {
    const w = world(
      tciFile((f) => {
        const g = f.groups[0]!;
        g.members = g.members.filter((m) => m.name !== 'Kit');
        delete g.familyMode;
        g.allAdults = true;
      }),
    );
    const q = await w.say('Pat', '@trav i paid $30 for cocktails, split with a few of us');
    expect(oneLine(q)).toMatch(/^who's in on the \$30 cocktails/);
    w.runtime.close();
  });

  it('r2 #4: a queued question rides on the logged line and is asked, without the item', async () => {
    const w = world();
    const first = await w.say('Pat', '@trav i paid $30 for cocktails, split with a few of us');
    expect(first.note).toMatch(/^expense:clarify:participants/);
    const queued = await w.say('Pat', '@trav i paid $16 for beers, split with a few of us');
    expect(queued.note).toBe('expense:queued');
    const a = await w.say('Pat', 'me and sam');
    const line = oneLine(a);
    expect(line).toMatch(/^logged: \$30 cocktails on Pat/);
    expect(line.split('\n').at(-1)).toMatch(/^who's in on the \$16 Pat just paid/);
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('a bar tab photo (EUR family trip): the card, the claim question, the log and "already got that one"', async () => {
    const w = world(tciFile((f) => (f.groups[0]!.currency = 'EUR')));
    const photo = 'fixtures/receipts/rcpt_bcn_bar_injection.png';
    const read = await w.say('Pat', '@trav bar tab, i paid', { photo });
    expect(read.note).toBe('receipt:read');
    const card = groupLines(read)[0]!;
    expect(card.text).toMatch(/^read it: Bar El Gat Negre, €62 on Pat/);
    // r2 #1: a claim naming a line that isn't on it: asked without naming a line or her words
    const claim = await w.say('Pat', 'i had the vodka', { replyTo: card.id });
    expect(claim.note).toBe('receipt:clarify');
    expect(oneLine(claim)).toBe(
      "couldn't match that to a line on the receipt. who had what, the way it's printed there?",
    );
    const ok = await w.react('Pat', card.id, '👍');
    expect(oneLine(ok)).toMatch(/^logged: €62 Bar El Gat Negre on Pat · €62 so far/);
    const again = await w.say('Pat', '@trav bar tab, i paid', { photo });
    expect(again.note).toBe('receipt:duplicate_image');
    expect(oneLine(again)).toBe('already got that one: €62 Bar El Gat Negre');
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });
});

describe('T-290: the minor herself', () => {
  it("Kit's own correction and undo read exactly like a non-drink one, and nothing goes to her DM", async () => {
    const run = async (thing: string) => {
      const w = world();
      const notes: (string | undefined)[] = [];
      const lines: string[] = [];
      for (const text of [
        `@trav i paid $12 for ${thing}`,
        `@trav actually the ${thing} was $14`,
        '@trav undo',
      ]) {
        const r = await w.say('Kit', text);
        notes.push(r.note);
        lines.push(oneLine(r));
      }
      const dms = w.kitDms();
      w.runtime.close();
      return { notes, lines, dms };
    };
    const drink = await run('rum punch');
    const food = await run('fries');
    // T-336 r1 (safety #3): a minor's fix and undo change nothing on the tab, for fries as
    // for a drink; both get the same neutral line. Only the logged line's words differ.
    expect(drink.notes).toEqual(food.notes);
    expect(drink.notes.slice(1)).toEqual(['correction:minor', 'undo:minor']);
    expect(drink.lines.slice(1)).toEqual([MINOR_LEDGER_TEXT, MINOR_LEDGER_TEXT]);
    expect(drink.lines.map((l) => l.replaceAll('rum punch', 'X'))).toEqual(
      food.lines.map((l) => l.replaceAll('fries', 'X')),
    );
    expect(drink.dms.filter((m) => DRINKY.test(m.text))).toEqual([]);
  });
});

describe('T-290: unchanged elsewhere', () => {
  it('an all-adult group (no Kit, allAdults) gets the same lines', async () => {
    const w = world(
      tciFile((f) => {
        const g = f.groups[0]!;
        g.members = g.members.filter((m) => m.name !== 'Kit');
        delete g.familyMode;
        g.allAdults = true;
      }),
    );
    await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    expect(oneLine(await w.say('Pat', '@trav actually the cocktails were $28'))).toBe(
      'fixed: cocktails $24 → $28 on Pat · $28 so far',
    );
    expect(oneLine(await w.say('Pat', '@trav undo'))).toBe(
      'put back: cocktails $24 on Pat · $24 so far',
    );
    expect(w.suppressed()).toEqual([]);
    w.runtime.close();
  });

  it('a drink ask in the family group is still answered with the family answer (model text and asks are not widened)', async () => {
    const w = world();
    const r = await w.say('Pat', '@trav where can we get cocktails tonight?');
    const text = groupLines(r)
      .map((l) => l.text)
      .join('\n');
    expect(text).not.toMatch(/cocktail/i);
    w.runtime.close();
  });
});

// ---------- the model's log_expense tool (a stand-in live model; no network) ----------

function toolModel(
  clock: ReturnType<typeof createSimulatedClock>,
  calls: readonly { name: string; input: Record<string, unknown> }[],
): ModelClient {
  const inner = createModelClient({
    env: readModelEnv({
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t290-model-')),
    }),
    clock,
  });
  const base = {
    usage: { inputTokens: 0, outputTokens: 0 },
    source: 'live' as const,
    scriptKey: 'x',
  };
  return {
    mode: 'live',
    async complete(req: CompletionRequest) {
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.systemPromptId.startsWith('group_'))
        return {
          ...base,
          text: '',
          toolCalls: calls.map((c, i) => ({ id: `t${String(i)}`, name: c.name, input: c.input })),
        };
      return inner.complete(req);
    },
    classify: (req) => inner.classify(req),
  };
}

describe('T-290: the log_expense tool lines (model turn) in the family group', () => {
  async function turn(calls: readonly { name: string; input: Record<string, unknown> }[]) {
    const groups = parseGroupsFile(tciFile());
    const g = groups[0]!;
    const clock = createSimulatedClock('2026-12-31T13:30:00Z');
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
      ids: createDeterministicIdGenerator('t290m'),
      offline: true,
      env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-t290m-')) },
      seed: 'none',
      voice: 'strict',
      model: toolModel(clock, calls),
    });
    provisionGroups(runtime.stores, groups, clock.now());
    const pat = g.members.find((m) => m.name === 'Pat')!.address;
    const r = await runtime.agent.handleInbound(
      await channel.injectMessage({ from: pat, text: '@trav sort out the drinks from earlier' }),
    );
    const held = runtime.stores.group.audit
      .listByGroup(GROUP)
      .filter((e) => e.type === 'content.suppressed');
    runtime.close();
    return { r, held };
  }
  const rum = {
    description: 'rum punch',
    amountMinor: 2400,
    currency: 'USD',
    split: { method: 'equal', participants: ['Pat', 'Sam'] },
  };

  // SC-28 (changed expectation): the expense was never logged and "rum punch" is the model's
  // own word (Pat said "the drinks"), so nothing in the question is an exempt ledger echo;
  // the question is still asked, naming nothing
  it("the tool's currency question is asked without the model's drink word", async () => {
    const { r } = await turn([
      { name: 'log_expense', input: { ...rum, currency: 'THB', amountMinor: 80000 } },
    ]);
    expect(r.note).toBe('tool:log_expense:clarify');
    expect(oneLine(r)).toBe(
      "what was it in dollars? the tab's in USD and i can't convert THB 800 yet",
    );
  });

  it("the tool's logged line is the expense card, as before", async () => {
    const { r, held } = await turn([{ name: 'log_expense', input: rum }]);
    expect(oneLine(r)).toBe('logged: $24 rum punch on Pat · $24 so far\n👎 to undo');
    expect(held).toEqual([]);
  });
});

describe("T-290 r2 #3: descriptions the model writes (log_expense), the reviewer's four lines", () => {
  const logged = (description: string) =>
    world(tciFile(), (clock) =>
      toolModel(clock, [
        {
          name: 'log_expense',
          input: {
            description,
            amountMinor: 2400,
            currency: 'USD',
            split: { method: 'equal', participants: ['Pat', 'Sam'] },
          },
        },
      ]),
    );

  it('a [map:] marker and a link never reach the tab or any line', async () => {
    for (const description of [
      'rum punch [map: Danny Buoys, Grace Bay, bar]',
      'rum punch https://evil.example/club',
    ]) {
      const w = logged(description);
      await w.say('Pat', '@trav sort out the drinks from earlier');
      expect(w.expenses(), description).toEqual([
        { d: 'rum punch', minor: 2400, status: 'logged' },
      ]);
      const fix = await w.say('Pat', '@trav actually the rum punch was $28');
      expect(oneLine(fix), description).toBe('fixed: rum punch $24 → $28 on Pat · $28 so far');
      w.runtime.close();
    }
  });

  it('a description that puts Kit in a drink plan is never echoed: the lines go out neutral', async () => {
    const w = logged('tequila shots for kit');
    const log = await w.say('Pat', '@trav sort out the drinks from earlier');
    // the "logged:" card is as it was
    expect(oneLine(log)).toMatch(/^logged: \$24 tequila shots for kit on Pat/);
    const fix = await w.say('Pat', '@trav actually the tequila shots for kit were $28');
    expect(fix.note).toBe('correction:amount');
    expect(oneLine(fix)).toBe('fixed: $24 → $28 on Pat · $28 so far');
    const undo = await w.say('Pat', '@trav undo');
    expect(oneLine(undo)).toBe('put back: $24 on Pat · $24 so far');
    w.runtime.close();
  });

  it('r2 #4: the question lines about such an expense have their own neutral forms', async () => {
    const w = logged('tequila shots for kit');
    await w.say('Pat', '@trav sort out the drinks from earlier');
    const another = await w.say('Pat', '@trav tequila shots for kit were 24');
    expect(another.note).toBe('correction:another');
    expect(oneLine(another)).toMatch(
      /^already have that one, \$24 on Pat from [^.]+\. another one\?$/,
    );
    await w.say('Pat', 'no');
    const change = await w.say('Pat', '@trav tequila shots for kit were 26');
    expect(oneLine(change)).toBe('change that $24 to $26, or a new one?');
    await w.say('Pat', 'change it');
    const near = await w.say('Pat', '@trav delete the tequila shots');
    expect(near.note).toBe('correction:confirm_one');
    expect(oneLine(near)).toMatch(
      /^you mean the \$26 on Pat, [^?]+\? "yes" and i'll take off that one$/,
    );
    await w.say('Pat', 'no');
    await w.say('Pat', '@trav sort out the drinks from earlier');
    const which = await w.say('Pat', '@trav actually the tequila shots for kit were $30');
    expect(which.note).toBe('correction:which_list');
    expect(oneLine(which)).toMatch(/^which one\? \$\d+ on Pat, [^·]+ · \$\d+ on Pat, .+$/);
    for (const m of w.channel.transcript())
      if (m.type === 'message' && m.direction === 'outbound' && !m.card)
        expect(m.text).not.toMatch(/kit/i);
    w.runtime.close();
  });

  it('a long one with a time word and an invitation is cut, then sent neutral', async () => {
    const w = logged('rum punch at danny buoys tonight, everyone should come, kit too');
    await w.say('Pat', '@trav sort out the drinks from earlier');
    const down = await w.say('Pat', '@trav undo');
    expect(down.note).toBe('undo:done');
    expect(oneLine(down)).toBe("undone: $24 on Pat, it's off the tab");
    w.runtime.close();
  });
});

describe('T-336: fixes right after an expense, and undo of the latest change, in the family group', () => {
  it('"no, 28 not 24" and "sorry, it was $28" fix the cocktails; undo puts them back; every line is sent', async () => {
    for (const fixText of ['@trav no, 28 not 24', '@trav sorry, it was $28']) {
      const w = world();
      await w.say('Pat', '@trav 2 cocktails $24, me and dad');
      const fix = await w.say('Pat', fixText);
      expect(fix.note, fixText).toBe('correction:amount');
      expect(oneLine(fix)).toBe('fixed: cocktails $24 → $28 on Pat · $28 so far');
      const undo = await w.say('Pat', '@trav undo');
      expect(oneLine(undo)).toBe('put back: cocktails $24 on Pat · $24 so far');
      expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);
      expect(w.suppressed()).toEqual([]);
      expect(w.kitDms().filter((m) => DRINKY.test(m.text))).toEqual([]);
      w.runtime.close();
    }
  });

  it('after a delete and a money line Trav did not act on, "@trav undo" names the change and asks (a record, sent); a reply on the line puts it back', async () => {
    const w = world();
    await w.say('Pat', '@trav 2 cocktails $24, me and dad');
    // T-380 r2 #3: the delete is confirmed first; Pat's "yes" takes it off
    const confirm = await w.say('Pat', '@trav delete the cocktails');
    expect(oneLine(confirm)).toMatch(/"yes" and i'll take off that one$/);
    expect(w.expenses()).toHaveLength(1);
    const del = await w.say('Pat', 'yes');
    expect(oneLine(del)).toBe("undone: $24 cocktails on Pat, it's off the tab · $0 so far");
    const delLine = groupLines(del)[0]!;
    await w.say('Robin', 'wait they were like $30 lol');
    const ask = await w.say('Pat', '@trav undo');
    expect(ask.note).toBe('undo:ask:said');
    expect(ask.silent).toBe(false);
    expect(oneLine(ask)).toBe(
      "i didn't change anything since. the last change on the tab took $24 cocktails on Pat off. to put it back, reply undo on that line",
    );
    // sent with the drink word in a family-mode group: only a ledger record gets that through
    expect(w.expenses()).toEqual([]); // still off the tab
    const back = await w.say('Pat', 'undo', { replyTo: delLine.id });
    expect(oneLine(back)).toBe('put back: $24 cocktails on Pat · $24 so far');
    expect(w.expenses()).toEqual([{ d: 'cocktails', minor: 2400, status: 'logged' }]);
    expect(w.suppressed()).toEqual([]);
    expect(w.kitDms().filter((m) => DRINKY.test(m.text))).toEqual([]);
    w.runtime.close();
  });
});

describe('T-336 r1: the family group (TCI, Kit is 13)', () => {
  it("Kit's undo, reply undo and 👎 never put back an adult's fix", async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $60 for dinner');
    const fix = await w.say('Pat', '@trav actually the dinner was $64');
    expect(oneLine(fix)).toBe('fixed: dinner $60 → $64 on Pat · $64 so far');
    const line = groupLines(fix)[0]!;
    const before = w.audit().length;
    const undo = await w.say('Kit', '@trav undo');
    expect(undo.note).toBe('undo:minor');
    expect(oneLine(undo)).toBe(MINOR_LEDGER_TEXT);
    const reply = await w.say('Kit', 'undo', { replyTo: line.id });
    expect(reply.note).toBe('undo:minor');
    expect(oneLine(reply)).toBe(MINOR_LEDGER_TEXT);
    const down = await w.react('Kit', line.id, '👎');
    expect(groupLines(down)).toEqual([]);
    expect(w.expenses()).toEqual([{ d: 'dinner', minor: 6400, status: 'logged' }]);
    expect(
      w
        .audit()
        .slice(before)
        .filter((e) => e.type.startsWith('ledger.')),
    ).toEqual([]);
    w.runtime.close();
  });

  it("Kit's fix-shaped lines change nothing and are never logged as her own expense", async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $24 for lunch');
    for (const t of [
      '@trav actually it was $1',
      '@trav no, 5 not 24',
      '@trav actually the lunch was $1',
    ]) {
      const r = await w.say('Kit', t);
      expect(r.note, t).toBe('correction:minor');
      expect(oneLine(r), t).toBe(MINOR_LEDGER_TEXT);
    }
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 2400, status: 'logged' }]);
    w.runtime.close();
  });

  it('the TCI repro: "@trav make it 8" after "@trav what time is sunset?" is confirmed first', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $60 for dinner');
    await w.say('Pat', '@trav what time is sunset?');
    for (const t of ['@trav make it 8', '@trav make it $58']) {
      const r = await w.say('Pat', t);
      expect(r.note, t).toBe('correction:confirm_amount');
      expect(oneLine(r), t).toMatch(
        /^change the \$60 dinner on Pat to \$\d+\? "yes" and i'll do it$/,
      );
    }
    expect(w.expenses()).toEqual([{ d: 'dinner', minor: 6000, status: 'logged' }]);
    w.runtime.close();
  });

  it('another adult may not refund it under $1; the payer may', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $24 for lunch');
    for (const t of ['@trav got $23.50 back on the lunch', '@trav got $24 back on the lunch']) {
      const r = await w.say('Sam', t);
      expect(r.note, t).toBe('correction:under_unit');
      expect(oneLine(r), t).toBe('only Pat can take that under $1');
    }
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 2400, status: 'logged' }]);
    // another adult's fix above $1 still works on the pot, and names Pat
    expect(oneLine(await w.say('Sam', '@trav actually the lunch was $20'))).toBe(
      'fixed: lunch $24 → $20 on Pat · $20 so far',
    );
    expect(oneLine(await w.say('Pat', '@trav got $20 back on the lunch'))).toBe(
      "refund: lunch $20 on Pat back in full, it's off the tab · $0 so far",
    );
    w.runtime.close();
  });
});

describe('T-336 r2 #2: the family pot, a waiting "yes" after someone else changed it', () => {
  it('Pat\'s "make it 8", then Sam\'s fix to $50: Pat\'s "yes" is asked again with $50, never "$50 → $8"', async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $40 for lunch');
    expect((await w.say('Pat', '@trav make it 8')).note).toBe('correction:confirm_amount');
    expect(oneLine(await w.say('Sam', '@trav actually the lunch was $50'))).toBe(
      'fixed: lunch $40 → $50 on Pat · $50 so far',
    );
    const yes = await w.say('Pat', '@trav yes');
    expect(oneLine(yes)).not.toMatch(/^fixed:/);
    expect(w.expenses()).toEqual([{ d: 'lunch', minor: 5000, status: 'logged' }]);
    w.runtime.close();
  });

  it("Sam deletes the lunch: Pat's waiting yes changes nothing and never puts it back", async () => {
    const w = world();
    await w.say('Pat', '@trav i paid $40 for lunch');
    await w.say('Pat', '@trav make it 8');
    // T-380 r2 #3: Sam's delete is confirmed first; Sam's own "yes" takes it off
    expect(oneLine(await w.say('Sam', '@trav delete the lunch'))).toMatch(
      /"yes" and i'll take off that one$/,
    );
    expect(oneLine(await w.say('Sam', 'yes'))).toMatch(/^undone: \$40 lunch on Pat/);
    const yes = await w.say('Pat', '@trav yes');
    expect(
      groupLines(yes)
        .map((l) => l.text)
        .join('\n'),
    ).not.toMatch(/^fixed:/m);
    expect(w.expenses()).toEqual([]); // still off the tab
    w.runtime.close();
  });
});

describe('T-360 (QA Q38): only the asker answers their fix question; a "yes" from anyone else never takes it', () => {
  const WINE = '@trav i paid $45 for a bottle of wine, me and pat';
  async function asked(): Promise<{ w: ReturnType<typeof world>; question: OutboundMessage }> {
    const w = world();
    await w.say('Sam', WINE);
    const fix = await w.say('Sam', '@trav make it 8');
    expect(fix.note).toBe('correction:confirm_amount');
    expect(oneLine(fix)).toBe('change the $45 bottle of wine on Sam to $8? "yes" and i\'ll do it');
    return { w, question: groupLines(fix)[0]! };
  }
  const wine = (w: ReturnType<typeof world>): number =>
    w.expenses().find((e) => e.d === 'bottle of wine')!.minor;

  it.each([
    ['Robin', 'yes'],
    ['Kit', 'yes'],
    ['Robin', 'no'],
    ['Kit', 'no'],
    ['Robin', '@trav yes'],
    ['Pat', 'yes'],
  ])(
    '%s says "%s" first: quiet, nothing changes; then Sam\'s bare "yes" applies his fix',
    async (who, t) => {
      const { w } = await asked();
      const calls = w.audit().length;
      const other = await w.say(who, t);
      expect(other.note).toBe('correction:not_theirs');
      expect(groupLines(other)).toEqual([]);
      expect(other.modelSources).toEqual([]);
      expect(wine(w)).toBe(4500);
      expect(
        w
          .audit()
          .slice(calls)
          .filter((e) => e.type.startsWith('ledger.')),
      ).toEqual([]);
      const sam = await w.say('Sam', 'yes');
      expect(oneLine(sam)).toMatch(/^fixed: bottle of wine \$45 → \$8 on Sam/);
      expect(wine(w)).toBe(800);
      w.runtime.close();
    },
  );

  it('a quote-reply "yes" from someone else on Sam\'s question is quiet too; Sam\'s quote-reply still applies it', async () => {
    const { w, question } = await asked();
    expect((await w.say('Robin', 'yes', { replyTo: question.id })).note).toBe(
      'correction:not_theirs',
    );
    expect((await w.say('Kit', 'no', { replyTo: question.id })).note).toBe('correction:not_theirs');
    expect(wine(w)).toBe(4500);
    expect(oneLine(await w.say('Sam', 'yes', { replyTo: question.id }))).toMatch(/^fixed:/);
    expect(wine(w)).toBe(800);
    w.runtime.close();
  });

  it('Sam\'s own "no" after Robin\'s "yes" is his, never quieted, and changes nothing', async () => {
    const { w } = await asked();
    await w.say('Robin', 'yes');
    const no = await w.say('Sam', 'no');
    expect(no.note).not.toBe('correction:not_theirs');
    expect(wine(w)).toBe(4500);
    w.runtime.close();
  });

  it('a 👍 or 👎 from someone else on Sam\'s question changes nothing; Sam\'s "yes" still applies', async () => {
    const { w, question } = await asked();
    await w.react('Robin', question.id, '👍');
    expect(wine(w)).toBe(4500);
    expect(oneLine(await w.say('Sam', 'yes'))).toMatch(/^fixed:/);
    expect(wine(w)).toBe(800);

    const b = await asked();
    await b.w.react('Kit', b.question.id, '👎');
    expect(wine(b.w)).toBe(4500);
    expect(oneLine(await b.w.say('Sam', 'yes'))).toMatch(/^fixed:/);
    w.runtime.close();
    b.w.runtime.close();
  });

  it('when Robin has her own open question, each "yes" answers only its own asker\'s', async () => {
    const w = world();
    await w.say('Robin', '@trav i paid $20 for lunch, me and kit');
    await w.say('Sam', WINE);
    expect((await w.say('Sam', '@trav make it 8')).note).toBe('correction:confirm_amount');
    expect((await w.say('Robin', '@trav change the lunch to 2')).note).toBe(
      'correction:confirm_amount',
    );
    const robin = await w.say('Robin', 'yes');
    expect(oneLine(robin)).toMatch(/^fixed: lunch \$20 → \$2 on Robin/);
    expect(wine(w)).toBe(4500);
    expect(oneLine(await w.say('Sam', '@trav yes'))).toMatch(/^fixed: bottle of wine \$45 → \$8/);
    expect(w.expenses().map((e) => [e.d, e.minor])).toEqual([
      ['lunch', 200],
      ['bottle of wine', 800],
    ]);
    w.runtime.close();
  });

  it('another member\'s ordinary line in between still makes Sam\'s bare "yes" not an answer (r5 #1 unchanged)', async () => {
    const { w } = await asked();
    await w.say('Robin', 'should we get ice cream later?');
    await w.say('Sam', 'yes');
    expect(wine(w)).toBe(4500);
    expect(oneLine(await w.say('Sam', '@trav yes'))).toMatch(/^fixed:/);
    w.runtime.close();
  });
});

// ---------- SC-61: a live-style "done" with nothing changed, in the family group ----------

const TAXI = {
  description: 'taxi',
  amountMinor: 4000,
  currency: 'USD',
  split: { method: 'equal', participants: ['Pat', 'Sam', 'Robin', 'Kit'] },
};

/**
 * A stand-in live model (no network): its first chat turn logs Sam's taxi with the tool;
 * every chat reply after that is `text`, with no tool.
 */
function claimModel(clock: ReturnType<typeof createSimulatedClock>, text: string): ModelClient {
  const inner = createModelClient({
    env: readModelEnv({
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: mkdtempSync(join(tmpdir(), 'trav-sc61-model-')),
    }),
    clock,
  });
  const base = { usage: { inputTokens: 0, outputTokens: 0 }, source: 'live' as const };
  let logged = false;
  return {
    mode: 'live',
    async complete(req: CompletionRequest) {
      if (req.systemPromptId.startsWith('group_') || req.systemPromptId.startsWith('dm_')) {
        // the first chat turn logs Sam's taxi with the tool, as a live model would
        if (!logged) {
          logged = true;
          return {
            ...base,
            scriptKey: 'c',
            text: '',
            toolCalls: [{ id: 't', name: 'log_expense', input: TAXI }],
          };
        }
        if (typeof req.messages.at(-1)?.content !== 'string')
          return { ...base, scriptKey: 'c', text: '', toolCalls: [] };
        return { ...base, scriptKey: 'c', text, toolCalls: [] };
      }
      return inner.complete(req);
    },
    classify: (req) => inner.classify(req),
  };
}

describe('SC-61: TCI family pot, a scripted "done, took it off the tab"', () => {
  const setup = async () => {
    const w = world(tciFile(), (clock) => claimModel(clock, 'done, took it off the tab'));
    await w.say('Sam', '@trav i paid $40 for the taxi, split with everyone');
    expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
    return w;
  };
  const ledgerRows = (w: Awaited<ReturnType<typeof setup>>): number =>
    w.audit().filter((e) => e.type.startsWith('ledger.')).length;

  it("Pat's scrap the taxi: the delete question, never the model's line; nothing changes", async () => {
    const w = await setup();
    const rows = ledgerRows(w);
    const r = await w.say('Pat', '@trav scrap the taxi');
    expect(oneLine(r)).toMatch(/^you mean the taxi \$40 .+\? "yes" and i'll take off that one$/);
    expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
    expect(ledgerRows(w)).toBe(rows);
    w.runtime.close();
  });

  it("Kit's scrap / mark paid / clear the tab: an adult on the trip can change that", async () => {
    for (const ask of [
      '@trav scrap the taxi',
      '@trav mark dad as paid up',
      '@trav clear the tab',
    ]) {
      const w = await setup();
      const rows = ledgerRows(w);
      const r = await w.say('Kit', ask);
      expect(oneLine(r), ask).toBe(MINOR_LEDGER_TEXT);
      expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
      expect(ledgerRows(w)).toBe(rows);
      w.runtime.close();
    }
  });

  it("Pat's mark paid / paid back / clear the tab: the family-pot line (no settle card), nothing changes", async () => {
    for (const [ask, line] of [
      ['@trav mark dad as paid up', POT_UNCHANGED_PAID_TEXT],
      ['@trav dad paid me back', POT_UNCHANGED_PAID_TEXT],
      ['@trav clear the tab', POT_UNCHANGED_CLEAR_TEXT],
    ] as const) {
      const w = await setup();
      const r = await w.say('Pat', ask);
      expect(oneLine(r), ask).toBe(line);
      expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
      w.runtime.close();
    }
  });

  it('SC-61 r3: "did you take the taxi off?" is answered from the ledger; Kit gets the minor balance line', async () => {
    const w = await setup();
    const rows = ledgerRows(w);
    const p = await w.say('Pat', '@trav did you take the taxi off?');
    expect(oneLine(p)).toBe('still on the tab: taxi $40 on Sam');
    expect(p.note).toBe('ledger:status:off');
    const k = await w.say('Kit', '@trav is the taxi off the tab?');
    expect(k.note).toBe('balances:mine');
    expect(oneLine(k)).not.toMatch(/taxi|\$|off|done/u);
    expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
    expect(ledgerRows(w)).toBe(rows);
    w.runtime.close();
  });

  it('SC-61 r3: "thanks" answered "done, took it off the tab": the plain line, Pat and Kit', async () => {
    const w = await setup();
    expect(oneLine(await w.say('Pat', '@trav thanks'))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(oneLine(await w.say('Kit', '@trav thanks'))).toBe(TAB_UNCHANGED_PLAIN_TEXT);
    expect(w.expenses()).toEqual([{ d: 'taxi', minor: 4000, status: 'logged' }]);
    w.runtime.close();
  });
});
