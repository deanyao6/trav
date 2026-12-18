/**
 * T-244 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1, the
 * Barcelona group: Dean is the lead). The lead's "spend" DM, the group and
 * non-lead lines with no numbers, ledger asks with spend words unchanged,
 * the 80% / 100% budget DM (once, never in the group, persisted across a
 * restart in the spend file), and byte-identical turns with no spend ask
 * and spend under 80%.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Outbound } from '@trav/core';
import { isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import type { TranscriptMessage } from '@trav/adapters';
import type { HarnessOptions } from '../runtime.testkit.js';
import { harness, RAZZMATAZZ_ASK } from '../runtime.testkit.js';
import type { SpendAlertEvent, SpendReader } from './index.js';
import { SPEND_IN_GROUP_TEXT, SPEND_NOT_LEAD_TEXT } from './index.js';
import { fakeReader, record } from './spend.testkit.js';

const ANSWER = `what i've cost to run, estimated from this machine's count:
today $0.42 · this trip $3.10 · $36.90 of $45 left
web search is off
running offline right now, so nothing new is being spent`;

const ALERT_80 = `heads up: i've used 84% of my model budget on this machine ($38 of $45, estimated)
past $45 i switch to fixed replies. DM me "spend" any time`;

const ALERT_100 = `heads up: my model budget on this machine is used up ($45.50 of $45, estimated)
i'm on fixed replies until it's raised. DM me "spend" any time`;

function texts(out: readonly Outbound[]): string[] {
  return out.map((o) => (isReaction(o) ? `reaction:${o.emoji}` : o.text));
}

function toOf(o: Outbound): string {
  return o.to.kind === 'group' ? 'group' : o.to.memberId;
}

/** Every message Trav sent that isn't in the lead's DM (the group, other members' DMs). */
function notToLead(h: ReturnType<typeof harness>): string[] {
  return h.channel
    .transcript()
    .filter(
      (m): m is TranscriptMessage =>
        m.type === 'message' &&
        m.direction === 'outbound' &&
        !(m.lane === 'dm' && m.dmHandle === 'h_dean'),
    )
    .map((m) => m.text);
}

function build(
  reader: SpendReader | undefined,
  extra: NonNullable<HarnessOptions['runtime']> = {},
) {
  return harness({
    runtime: { ...(reader !== undefined ? { spend: reader } : {}), ...extra },
  });
}

describe("T-244: a lead's spend ask", () => {
  it('the lead DMs "spend": one code-written DM with the numbers, no model call', async () => {
    const h = build(fakeReader());
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
    expect(turn.outbound.map(toOf)).toEqual(['mem_dean']);
    expect(h.model.completions).toHaveLength(0);
    expect(h.model.classifies).toHaveLength(0);
    expect(turn.modelSources).toEqual([]);
  });

  it.each([
    '@trav spend',
    'trav spend',
    'spend?',
    'how much have you spent',
    'how much have you spent so far?',
    'budget left?',
    "what's your spend",
  ])('close form in the lead DM: %s', async (ask) => {
    const h = build(fakeReader());
    const turn = await h.dm('h_dean', ask);
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
  });

  it('in the group: one line with no numbers, from the lead or anyone', async () => {
    for (const from of ['h_dean', 'h_chase']) {
      const h = build(fakeReader());
      const turn = await h.say(from, '@trav spend');
      expect(turn.note).toBe('spend:group');
      expect(texts(turn.outbound)).toEqual([SPEND_IN_GROUP_TEXT]);
      expect(turn.outbound.map(toOf)).toEqual(['group']);
      const group = await h.say(from, '@trav how much have you spent?');
      expect(texts(group.outbound)).toEqual([SPEND_IN_GROUP_TEXT]);
      for (const t of notToLead(h)) expect(t).not.toMatch(/\$\d/);
    }
  });

  it("a member's DM: one line, no numbers; a lead's numbers never reach them", async () => {
    const h = build(fakeReader());
    const turn = await h.dm('h_chase', 'spend');
    expect(turn.note).toBe('spend:not_lead');
    expect(texts(turn.outbound)).toEqual([SPEND_NOT_LEAD_TEXT]);
    expect(turn.outbound.map(toOf)).toEqual(['mem_chase']);
    await h.dm('h_dean', 'spend');
    for (const t of notToLead(h)) expect(t).not.toMatch(/\$\d/);
  });

  it('a lead who is a minor is not a lead here', async () => {
    const h = build(fakeReader());
    const dean = h.runtime.stores.group.members.get('mem_dean')!;
    h.runtime.stores.group.members.upsert({ ...dean, birthDate: '2010-01-01', ageBand: 'under18' });
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:not_lead');
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });

  it('the real spend file: numbers read through the runtime spend guard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    writeFileSync(join(dir, 'spend.json'), JSON.stringify(record()));
    const h = build(undefined, { env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir } });
    const turn = await h.dm('h_dean', 'spend');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
  });

  it('no spend file yet: zeros, not an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    const h = build(undefined, { env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir } });
    const turn = await h.dm('h_dean', 'spend');
    expect(texts(turn.outbound)).toEqual([
      `what i've cost to run, estimated from this machine's count:
today $0 · this trip $0 · $45 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    ]);
  });
});

describe('T-244: ledger asks with spend words keep their behaviour', () => {
  const ASKS = [
    '@trav i spend €40 on dinner',
    '@trav we spent 30 on taxis',
    '@trav how much did we spend on food?',
    '@trav how much have we spent?',
    '@trav how much have we spent so far',
    '@trav spend so far',
    '@trav our spend so far?',
    '@trav spending so far',
    '@trav how much is left in the budget?',
    '@trav how much budget is left',
    '@trav how much budget left',
    '@trav how are we doing on budget?',
    '@trav budget 1500',
    '@trav budget',
    "@trav what's the budget",
    '@trav budget off',
    '@trav i spent €12 on coffee, split with everyone',
    '@trav total spent?',
    '@trav what did i spend today?',
    '@trav how much did i spend',
    '@trav spent €20 on snacks',
    '@trav spend €50 max on dinner',
    "@trav what's our spend?",
    '@trav set a daily budget of 100',
    '@trav how much did we spend today',
    '@trav we spent too much lol',
  ];

  // Feature-absent equality: the same turn whatever the spend file says
  // (nothing at all, or 99% of the budget with alerts off).
  it.each(ASKS)('%s', async (ask) => {
    const runs: { note: string; texts: string[] }[] = [];
    for (const reader of [undefined, fakeReader(record({ estimatedUsd: 44.5 }))]) {
      for (const [lane, from] of [
        ['group', 'h_dean'],
        ['dm', 'h_dean'],
        ['dm', 'h_chase'],
      ] as const) {
        const h = build(reader);
        const t: TurnResult = lane === 'group' ? await h.say(from, ask) : await h.dm(from, ask);
        expect(t.note.startsWith('spend:')).toBe(false);
        runs.push({ note: t.note, texts: texts(t.outbound) });
      }
    }
    expect(runs.slice(3)).toEqual(runs.slice(0, 3));
  });
});

describe('T-244: the budget DM to the lead', () => {
  it('at 80%: one DM to the lead after the next turn, never in the group; then nothing', async () => {
    const reader = fakeReader(record({ estimatedUsd: 38 }));
    const events: SpendAlertEvent[] = [];
    const h = build(reader, { spendAlerts: true, onSpendAlert: (e) => events.push(e) });
    const turn = await h.say('h_chase', '@trav who owes who');
    const alerts = turn.outbound.filter((o) => !isReaction(o) && o.text === ALERT_80);
    expect(alerts.map(toOf)).toEqual(['mem_dean']);
    expect(reader.claims).toEqual([80]);
    for (const t of notToLead(h)) expect(t).not.toMatch(/\$\d/);
    expect(events).toEqual([{ type: 'spend.alert_sent', groupId: 'grp_barcelona', level: 80 }]);
    // the event carries ids and the level, never an amount
    expect(Object.keys(events[0]!).sort()).toEqual(['groupId', 'level', 'type']);

    const again = await h.say('h_chase', '@trav who owes who');
    expect(texts(again.outbound)).not.toContain(ALERT_80);
    expect(reader.claims).toEqual([80]);

    // a restart (a new runtime on the same spend file) never resends
    const h2 = build(reader, { spendAlerts: true });
    const after = await h2.say('h_chase', '@trav who owes who');
    expect(texts(after.outbound)).not.toContain(ALERT_80);

    // at 100% (live calls refused): one more
    reader.rec = { ...reader.rec, estimatedUsd: 45.5 };
    const full = await h2.dm('h_chase', 'hi');
    expect(full.outbound.filter((o) => !isReaction(o) && o.text === ALERT_100).map(toOf)).toEqual([
      'mem_dean',
    ]);
    const fullAgain = await h2.say('h_dean', '@trav who owes who');
    expect(texts(fullAgain.outbound)).not.toContain(ALERT_100);
    expect(reader.claims).toEqual([80, 100]);
  });

  it('after a scheduled job too (the morning recap)', async () => {
    const reader = fakeReader(record({ estimatedUsd: 38 }));
    const h = build(reader, { spendAlerts: true });
    h.clock.set('2026-03-15T10:00:00+01:00');
    const turns = await h.runtime.drain();
    const all = turns.flatMap((t) => t.outbound);
    expect(all.filter((o) => !isReaction(o) && o.text === ALERT_80).map(toOf)).toEqual([
      'mem_dean',
    ]);
  });

  it('the lead opted out (no DM lane): a warning event once, nothing sent, nothing claimed', async () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    const events: SpendAlertEvent[] = [];
    const h = build(reader, {
      spendAlerts: true,
      onSpendAlert: (e) => events.push(e),
      dmHold: (m) => m === 'mem_dean',
    });
    await h.say('h_chase', '@trav who owes who');
    await h.say('h_chase', '@trav who owes who');
    expect(events).toEqual([{ type: 'spend.alert_no_lane', groupId: 'grp_barcelona', level: 80 }]);
    expect(reader.claims).toEqual([]);
    expect(
      h.channel.transcript().some((m) => m.type === 'message' && m.text.startsWith('heads up')),
    ).toBe(false);
  });

  it('a budget DM that throws never breaks the turn', async () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    const events: SpendAlertEvent[] = [];
    const plain = await build(fakeReader()).say('h_chase', '@trav who owes who');
    const h = build(reader, {
      spendAlerts: true,
      onSpendAlert: (e) => events.push(e),
      dmHold: () => {
        throw new Error('opt-out list unreadable');
      },
    });
    const turn = await h.say('h_chase', '@trav who owes who');
    expect(turn.note).toBe(plain.note);
    expect(texts(turn.outbound)).toEqual(texts(plain.outbound));
    expect(events).toEqual([]);
  });

  it('alerts off (the default outside apps/server): nothing, even past the budget', async () => {
    const reader = fakeReader(record({ estimatedUsd: 50 }));
    const h = build(reader);
    const turn = await h.say('h_chase', '@trav who owes who');
    expect(texts(turn.outbound).some((t) => t.startsWith('heads up'))).toBe(false);
    expect(reader.claims).toEqual([]);
  });

  it('the real spend file: the claim is written there, so a restart never resends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'spend.json'), JSON.stringify(record({ estimatedUsd: 38 })));
    const env = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir };
    const a = build(undefined, { env, spendAlerts: true });
    const first = await a.say('h_chase', '@trav who owes who');
    expect(texts(first.outbound)).toContain(ALERT_80);
    const saved = JSON.parse(readFileSync(join(dir, 'spend.json'), 'utf8')) as {
      alerts: { level: number; budgetUsd: number }[];
      estimatedUsd: number;
    };
    expect(saved.alerts.map((x) => [x.level, x.budgetUsd])).toEqual([[80, 45]]);
    expect(saved.estimatedUsd).toBe(38);
    const b = build(undefined, { env, spendAlerts: true });
    const second = await b.say('h_chase', '@trav who owes who');
    expect(texts(second.outbound)).not.toContain(ALERT_80);
  });
});

describe('T-244: no spend ask and spend under 80%: byte-identical to no feature', () => {
  it('same prompts, same messages', async () => {
    const script = async (h: ReturnType<typeof harness>) => {
      const out: TurnResult[] = [];
      out.push(await h.say('h_dean', RAZZMATAZZ_ASK));
      out.push(await h.say('h_chase', '@trav who owes who'));
      out.push(await h.say('h_piotr', '@trav i paid €84 for dinner, split with everyone'));
      out.push(await h.dm('h_dean', '@trav hi'));
      out.push(await h.say('h_dean', '@trav spend so far'));
      out.push(await h.say('h_arjun', '@trav what should we do tomorrow?'));
      return out;
    };
    const plain = harness();
    const withSpend = build(fakeReader(record({ estimatedUsd: 35.99 })), { spendAlerts: true });
    const a = await script(plain);
    const b = await script(withSpend);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(withSpend.model.completions)).toBe(
      JSON.stringify(plain.model.completions),
    );
    expect(JSON.stringify(withSpend.model.classifies)).toBe(JSON.stringify(plain.model.classifies));
    expect(JSON.stringify(withSpend.channel.transcript())).toBe(
      JSON.stringify(plain.channel.transcript()),
    );
  });
});
