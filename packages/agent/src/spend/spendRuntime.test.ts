/**
 * T-244 end to end through `createTravRuntime` (offline, TRAV_OFFLINE=1, the
 * Barcelona group: Dean is the lead). The operator's "spend" DM (Crowley when
 * flagged; with nobody flagged, the adult lead), the group and everyone
 * else's lines with no numbers, ledger and booking asks with spend words
 * unchanged, the 80% / 100% budget DM to the operator only (once, never in
 * the group, claimed in spend-alerts.json across a restart), and
 * byte-identical turns with no spend ask and spend under 80%.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Group, Member, Outbound } from '@trav/core';
import { DEFAULT_GROUP_SETTINGS, defaultSpendingPolicy, isReaction } from '@trav/core';
import type { TurnResult } from '../loop.js';
import type { TranscriptMessage } from '@trav/adapters';
import type { HarnessOptions } from '../runtime.testkit.js';
import { harness, RAZZMATAZZ_ASK } from '../runtime.testkit.js';
import { getOpenAsk, putOpenAsk } from '../prefs/store.js';
import type { SpendAlertEvent, SpendPeople, SpendReader } from './index.js';
import { SPEND_IN_GROUP_TEXT, SPEND_NOT_FOR_YOU_TEXT } from './index.js';
import { fakeReader, record } from './spend.testkit.js';

const ANSWER = `what i've cost to run, estimated from this machine's count:
today $0.42 · since this trip began $3.10, all chats on this machine · $36.90 of $45 left
web search is off
running offline right now, so nothing new is being spent`;

/** Crowley runs this Trav; Dean is the trip lead. */
const CROWLEY_RUNS_IT: SpendPeople = { operators: ['mem_crowley'], leads: ['mem_dean'] };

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

/** Every message Trav sent that isn't in `handle`'s DM (the group, other members' DMs). */
function notTo(h: ReturnType<typeof harness>, handle: string): string[] {
  return h.channel
    .transcript()
    .filter(
      (m): m is TranscriptMessage =>
        m.type === 'message' &&
        m.direction === 'outbound' &&
        !(m.lane === 'dm' && m.dmHandle === handle),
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

describe("T-244: the operator's spend ask", () => {
  it('the operator DMs "spend": one code-written DM with the numbers, no model call', async () => {
    const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
    expect(turn.outbound.map(toOf)).toEqual(['mem_crowley']);
    expect(h.model.completions).toHaveLength(0);
    expect(h.model.classifies).toHaveLength(0);
    expect(turn.modelSources).toEqual([]);
  });

  it.each([
    '@trav spend',
    'trav spend',
    'spend?',
    'spend check',
    'spend report',
    'spend update pls',
    'your api budget',
    'what do you cost to run',
    'how much have you spent',
    'how much have you spent so far?',
    'how much did you spend?',
    'what did you spend',
    'how much have you spent this trip',
    'how much did you spend in total',
    "what's your spend",
  ])("close form in the operator's DM: %s", async (ask) => {
    const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    const turn = await h.dm('h_crowley', ask);
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
  });

  it('a trip lead who is not the operator gets the not-for-you line, never numbers', async () => {
    const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:not_for_you');
    expect(texts(turn.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
    expect(turn.outbound.map(toOf)).toEqual(['mem_dean']);
    await h.dm('h_chase', 'spend');
    await h.dm('h_crowley', 'spend');
    for (const t of notTo(h, 'h_crowley')) expect(t).not.toMatch(/\$\d/);
  });

  it('nobody flagged: the adult lead is the fallback; a member is not', async () => {
    const h = build(fakeReader(), { spendPeople: { operators: [], leads: ['mem_dean'] } });
    expect((await h.dm('h_dean', 'spend')).note).toBe('spend:answer');
    const chase = await h.dm('h_chase', 'spend');
    expect(chase.note).toBe('spend:not_for_you');
    expect(texts(chase.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
    // the simulator passes no groups-file info: the same rule over the stores
    expect((await build(fakeReader()).dm('h_dean', 'spend')).note).toBe('spend:answer');
  });

  it('in the group: one line with no numbers, from the operator or anyone', async () => {
    for (const from of ['h_crowley', 'h_dean', 'h_chase']) {
      const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
      const turn = await h.say(from, '@trav spend');
      expect(turn.note).toBe('spend:group');
      expect(texts(turn.outbound)).toEqual([SPEND_IN_GROUP_TEXT]);
      expect(turn.outbound.map(toOf)).toEqual(['group']);
      const lead = await h.say(from, 'trav, spend');
      expect(texts(lead.outbound)).toEqual([SPEND_IN_GROUP_TEXT]);
      for (const t of notTo(h, 'h_crowley')) expect(t).not.toMatch(/\$\d/);
    }
  });

  it('an operator who is a minor is not one', async () => {
    const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    h.runtime.stores.group.members.upsert({
      ...crowley,
      birthDate: '2010-01-01',
      ageBand: 'under18',
    });
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note).toBe('spend:not_for_you');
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
today $0 · since this trip began $0, all chats on this machine · $45 of $45 left
web search is off
running offline right now, so nothing new is being spent`,
    ]);
  });
});

describe('T-244: an operator in two chats', () => {
  /** Dean is also in "lisbon crew" (same address); both chats have a question open for him (onboarding on, T-170 r3 routing). */
  function twoChats(h: ReturnType<typeof harness>): void {
    const s = h.runtime.stores.group;
    const other: Group = {
      groupId: 'grp_a_other',
      name: 'lisbon crew',
      conversationId: 'conv_other',
      channelKind: 'simulator',
      currency: 'EUR',
      settings: { ...DEFAULT_GROUP_SETTINGS, allAdultsConfirmed: true },
      spendingPolicy: defaultSpendingPolicy('grp_a_other', 'EUR'),
      createdAt: '2026-02-01T10:00:00Z',
    };
    s.groups.create(other);
    const deanLisbon: Member = {
      memberId: 'mem_dean_lisbon',
      groupId: other.groupId,
      displayName: 'Dean',
      role: 'lead',
      active: true,
      senderId: 'h_dean',
      birthDate: '1998-01-01',
      ageBand: 'adult',
      joinedAt: '2026-02-01T10:00:00Z',
    };
    s.members.upsert(deanLisbon);
    s.trips.create({
      tripId: 'trip_other',
      groupId: other.groupId,
      name: 'Lisbon weekend',
      city: 'Lisbon',
      countryCode: 'PT',
      timeZone: 'Europe/Lisbon',
      startDate: '2026-03-12',
      endDate: '2026-03-17',
      currency: 'EUR',
      status: 'active',
      familyTab: false,
      createdBy: 'mem_dean_lisbon',
      createdAt: '2026-02-01T10:00:00Z',
    });
    for (const m of [s.members.get('mem_dean')!, deanLisbon])
      putOpenAsk(h.runtime.stores, m, { status: 'open', askedAt: h.clock.now() });
  }
  const DEAN_RUNS_IT: SpendPeople = { operators: ['mem_dean', 'mem_dean_lisbon'], leads: [] };

  it('"spend" is answered before "which chat?"; other DMs still get asked', async () => {
    const h = build(fakeReader(), { spendPeople: DEAN_RUNS_IT, onboarding: true });
    twoChats(h);
    const yes = await h.dm('h_dean', 'yes');
    expect(yes.note).toBe('route:which_group');
    const spend = await h.dm('h_dean', 'spend');
    expect(spend.note).toBe('spend:answer');
    expect(texts(spend.outbound)).toHaveLength(1);
    expect(texts(spend.outbound)[0]).toMatch(/^what i've cost to run/);
    expect(h.model.completions).toHaveLength(0);
  });

  // T-367 changed this one: it asked "which chat?" because a non-operator's "spend" was a
  // possible preferences answer in both chats. It is no answer now, so there is nothing to
  // route: the not-for-you line (the same in every chat, no numbers), both questions still open.
  it('the same DM from a non-operator: the not-for-you line, no "which chat?" (T-367)', async () => {
    const h = build(fakeReader(), {
      spendPeople: { operators: ['mem_crowley'], leads: [] },
      onboarding: true,
    });
    twoChats(h);
    const spend = await h.dm('h_dean', 'spend');
    expect(spend.note).toBe('spend:not_for_you');
    expect(texts(spend.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
    const s = h.runtime.stores.group;
    for (const id of ['mem_dean', 'mem_dean_lisbon'])
      expect(getOpenAsk(h.runtime.stores, s.members.get(id as never)!)?.status).toBe('open');
    // any other line that could answer either chat's question still asks which chat
    expect((await h.dm('h_dean', 'yes')).note).toBe('route:which_group');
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
    // r3 #1: ledger asks in a trip chat (operator_only)
    '@trav spend report',
    '@trav spend update',
    '@trav spend update pls',
    '@trav spend stats',
    '@trav spend numbers',
    '@trav spend check',
    '@trav spend?',
    '@trav spend report?',
    'trav, spend update',
    'trav, spend?',
    // r3: tickets and rides asks with "cost"
    '@trav how much do the tickets cost',
    '@trav what does an uber cost',
    'trav, how much do the tickets cost?',
    'trav, what does an uber cost to the airport?',
    '@trav set a daily budget of 100',
    '@trav how much did we spend today',
    '@trav we spent too much lol',
    // r2 #2: about what Trav bought, outside an operator's DM
    '@trav how much did you spend?',
    '@trav what did you spend',
    '@trav how much have you spent this trip',
    '@trav how much did you spend in total',
    'trav, how much did you spend?',
    'trav, what did you spend',
    'trav, how much have you spent this trip',
    'trav, how much did you spend in total',
    // r2 #6: the trip budget
    '@trav budget left?',
    'trav, budget left?',
  ];

  // Feature-absent equality: the same turn whatever the spend file says
  // (nothing at all, or 99% of the budget with alerts off), in the group
  // (named or leading-name) and in a non-operator's DM (a trip lead, a member).
  it.each(ASKS)('%s', async (ask) => {
    const runs: { note: string; texts: string[] }[] = [];
    for (const reader of [undefined, fakeReader(record({ estimatedUsd: 44.5 }))]) {
      for (const [lane, from] of [
        ['group', 'h_dean'],
        ['group', 'h_crowley'],
        ['dm', 'h_dean'],
        ['dm', 'h_chase'],
      ] as const) {
        const h = build(reader, { spendPeople: CROWLEY_RUNS_IT });
        const t: TurnResult = lane === 'group' ? await h.say(from, ask) : await h.dm(from, ask);
        expect(t.note.startsWith('spend:')).toBe(false);
        runs.push({ note: t.note, texts: texts(t.outbound) });
      }
    }
    expect(runs.slice(4)).toEqual(runs.slice(0, 4));
  });

  it.each([
    '@trav budget left?',
    'budget left?',
    'any budget left?',
    'how much do the tickets cost',
    'what does an uber cost',
    'how much does a taxi cost to the airport?',
  ])("the operator's DM: %s keeps its old turn too", async (ask) => {
    const h = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    expect((await h.dm('h_crowley', ask)).note.startsWith('spend:')).toBe(false);
  });
});

describe('T-244: the budget DM to the operator', () => {
  it('at 80%: one DM to the operator after the next turn, never the lead or the group; then nothing', async () => {
    const reader = fakeReader(record({ estimatedUsd: 38 }));
    const events: SpendAlertEvent[] = [];
    const h = build(reader, {
      spendAlerts: true,
      spendPeople: CROWLEY_RUNS_IT,
      onSpendAlert: (e) => events.push(e),
    });
    const turn = await h.say('h_chase', '@trav who owes who');
    const alerts = turn.outbound.filter((o) => !isReaction(o) && o.text === ALERT_80);
    expect(alerts.map(toOf)).toEqual(['mem_crowley']);
    expect(reader.claims).toEqual([80]);
    for (const t of notTo(h, 'h_crowley')) expect(t).not.toMatch(/\$\d/);
    expect(events).toEqual([{ type: 'spend.alert_sent', level: 80, count: 1 }]);
    // the event carries the level and a count, never an amount or an id
    expect(Object.keys(events[0]!).sort()).toEqual(['count', 'level', 'type']);

    const again = await h.say('h_chase', '@trav who owes who');
    expect(texts(again.outbound)).not.toContain(ALERT_80);
    expect(reader.claims).toEqual([80]);

    // a restart (a new runtime on the same spend file) never resends
    const h2 = build(reader, { spendAlerts: true, spendPeople: CROWLEY_RUNS_IT });
    const after = await h2.say('h_chase', '@trav who owes who');
    expect(texts(after.outbound)).not.toContain(ALERT_80);

    // at 100% (live calls refused): one more
    reader.rec = { ...reader.rec, estimatedUsd: 45.5 };
    const full = await h2.dm('h_chase', 'hi');
    expect(full.outbound.filter((o) => !isReaction(o) && o.text === ALERT_100).map(toOf)).toEqual([
      'mem_crowley',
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

  it('nobody flagged: the first adult lead gets it', async () => {
    const reader = fakeReader(record({ estimatedUsd: 38 }));
    const h = build(reader, {
      spendAlerts: true,
      spendPeople: { operators: [], leads: ['mem_dean'] },
    });
    const turn = await h.say('h_chase', '@trav who owes who');
    expect(turn.outbound.filter((o) => !isReaction(o) && o.text === ALERT_80).map(toOf)).toEqual([
      'mem_dean',
    ]);
  });

  it('the operator opted out (no DM lane): a warning event once, nothing sent, nothing claimed', async () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    const events: SpendAlertEvent[] = [];
    const h = build(reader, {
      spendAlerts: true,
      onSpendAlert: (e) => events.push(e),
      dmHold: (m) => m === 'mem_dean',
    });
    await h.say('h_chase', '@trav who owes who');
    await h.say('h_chase', '@trav who owes who');
    expect(events).toEqual([{ type: 'spend.alert_no_lane', level: 80, count: 0 }]);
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

  it('the real spend file: the claim goes in spend-alerts.json, so a restart never resends', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'spend.json'), JSON.stringify(record({ estimatedUsd: 38 })));
    const env = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir };
    const a = build(undefined, { env, spendAlerts: true });
    const first = await a.say('h_chase', '@trav who owes who');
    expect(texts(first.outbound)).toContain(ALERT_80);
    const claims = JSON.parse(readFileSync(join(dir, 'spend-alerts.json'), 'utf8')) as {
      claims: { level: number; budgetUsd: number; totalUsd: number }[];
    };
    expect(claims.claims.map((x) => [x.level, x.budgetUsd, x.totalUsd])).toEqual([[80, 45, 38]]);
    expect(readdirSync(dir).sort()).toEqual(['spend-alerts.json', 'spend.json']);
    expect(JSON.parse(readFileSync(join(dir, 'spend.json'), 'utf8'))).toEqual(
      record({ estimatedUsd: 38 }),
    );
    const b = build(undefined, { env, spendAlerts: true });
    const second = await b.say('h_chase', '@trav who owes who');
    expect(texts(second.outbound)).not.toContain(ALERT_80);
  });
});

describe('T-244 r3: the claims file through the runtime', () => {
  const write = (dir: string, estimatedUsd: number) =>
    writeFileSync(join(dir, 'spend.json'), JSON.stringify(record({ estimatedUsd })));

  it('#3: claim at $36.10, spend.json deleted, $33 then $36.30: the new period gets its DM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    const env = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir };
    write(dir, 36.1);
    const h = build(undefined, { env, spendAlerts: true });
    expect(texts((await h.say('h_chase', '@trav who owes who')).outbound).join('\n')).toContain(
      "heads up: i've used 80%",
    );
    rmSync(join(dir, 'spend.json'));
    write(dir, 33);
    const under = await h.say('h_chase', '@trav who owes who');
    expect(texts(under.outbound).some((t) => t.startsWith('heads up'))).toBe(false);
    write(dir, 36.3);
    const again = await h.say('h_chase', '@trav who owes who');
    expect(
      again.outbound
        .filter((o) => !isReaction(o) && o.text.startsWith("heads up: i've used 80%"))
        .map(toOf),
    ).toEqual(['mem_dean']);
  });

  it('#2: a damaged claims file sends nothing and warns once per process, level only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trav-t244-'));
    const env = { TRAV_OFFLINE: '1', TRAV_STATE_DIR: dir };
    write(dir, 40);
    writeFileSync(join(dir, 'spend-alerts.json'), '{not json');
    const events: SpendAlertEvent[] = [];
    const h = build(undefined, { env, spendAlerts: true, onSpendAlert: (e) => events.push(e) });
    await h.say('h_chase', '@trav who owes who');
    await h.say('h_chase', '@trav who owes who');
    write(dir, 46);
    await h.say('h_chase', '@trav who owes who');
    expect(events).toEqual([{ type: 'spend.alerts_unreadable', level: 80, count: 0 }]);
    expect(
      h.channel.transcript().some((m) => m.type === 'message' && m.text.startsWith('heads up')),
    ).toBe(false);
    expect(readFileSync(join(dir, 'spend-alerts.json'), 'utf8')).toBe('{not json');
  });

  it('#2: the fake reader too: unreadable claims never send', async () => {
    const reader = fakeReader(record({ estimatedUsd: 40 }));
    reader.unreadable = true;
    const h = build(reader, { spendAlerts: true });
    const turn = await h.say('h_chase', '@trav who owes who');
    expect(texts(turn.outbound).some((t) => t.startsWith('heads up'))).toBe(false);
    expect(reader.claims).toEqual([]);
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
    const withSpend = build(fakeReader(record({ estimatedUsd: 35.99 })), {
      spendAlerts: true,
      spendPeople: CROWLEY_RUNS_IT,
    });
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

describe('T-307: nobody flagged, the numbers go only to a lead who is a confirmed adult', () => {
  /** Dean (the lead) with no birth date and an unknown age, as a groups file can leave him. */
  function deanAgeUnknown(h: ReturnType<typeof harness>): void {
    const members = h.runtime.stores.group.members;
    const { birthDate: _b, ...dean } = members.get('mem_dean')!;
    members.upsert({ ...dean, ageBand: 'unknown' });
  }
  const NONE: SpendPeople = { operators: [], leads: ['mem_dean'], allAdultsGroups: [] };
  const GROUP = 'grp_barcelona';

  /** A member's burst as the relay's debounce delivers it: 2+ ids on one event. */
  async function merged(h: ReturnType<typeof harness>, from: string, parts: readonly string[]) {
    const first = await h.channel.injectMessage({ from, text: parts.join('\n'), lane: 'dm' });
    return h.runtime.agent.handleInbound({
      ...first,
      mergedMessageIds: parts.map((_, i) => `${first.messageId}_${String(i)}`),
    });
  }

  it('a lead of unknown age gets the not-for-you line; the stored "everyone\'s 18+" is not the file', async () => {
    const h = build(fakeReader(), { spendPeople: NONE });
    deanAgeUnknown(h);
    expect(h.runtime.stores.group.groups.get(GROUP)!.settings.allAdultsConfirmed).toBe(true);
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:not_for_you');
    expect(texts(turn.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });

  it('the groups file says allAdults: the same lead sees them', async () => {
    const h = build(fakeReader(), { spendPeople: { ...NONE, allAdultsGroups: [GROUP] } });
    deanAgeUnknown(h);
    expect((await h.dm('h_dean', 'spend')).note).toBe('spend:answer');
  });

  it('a lead of unknown age gets no budget DM: nobody does, a warning event once', async () => {
    const reader = fakeReader(record({ estimatedUsd: 38 }));
    const events: SpendAlertEvent[] = [];
    const h = build(reader, {
      spendAlerts: true,
      spendPeople: NONE,
      onSpendAlert: (e) => events.push(e),
    });
    deanAgeUnknown(h);
    await h.say('h_chase', '@trav who owes who');
    expect(events).toEqual([{ type: 'spend.alert_no_lane', level: 80, count: 0 }]);
    expect(reader.claims).toEqual([]);
    expect(
      h.channel.transcript().some((m) => m.type === 'message' && m.text.startsWith('heads up')),
    ).toBe(false);
  });

  it('a minor lead never; the adult lead in file order does', async () => {
    const h = build(fakeReader(), { spendPeople: NONE });
    const members = h.runtime.stores.group.members;
    members.upsert({ ...members.get('mem_dean')!, birthDate: '2010-01-01', ageBand: 'under18' });
    expect((await h.dm('h_dean', 'spend')).note).toBe('spend:not_for_you');
  });

  it('a merged burst gets no numbers with nobody flagged; with an operator flagged it is unchanged', async () => {
    const h = build(fakeReader(), { spendPeople: { ...NONE, allAdultsGroups: [GROUP] } });
    const burst = await merged(h, 'h_dean', ['@trav', 'spend']);
    expect(burst.note).toBe('spend:not_for_you');
    expect(texts(burst.outbound).join('\n')).not.toMatch(/\$\d/);
    expect((await h.dm('h_dean', 'spend')).note).toBe('spend:answer');
    const flagged = build(fakeReader(), { spendPeople: CROWLEY_RUNS_IT });
    expect((await merged(flagged, 'h_crowley', ['@trav', 'spend'])).note).toBe('spend:answer');
  });

  it('a forwarded "spend" from the confirmed lead gets no numbers', async () => {
    const h = build(fakeReader(), { spendPeople: NONE });
    const event = await h.channel.injectMessage({ from: 'h_dean', text: 'spend', lane: 'dm' });
    const turn = await h.runtime.agent.handleInbound({ ...event, forwarded: true });
    expect(turn.note.startsWith('spend:answer')).toBe(false);
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });

  it('a lead turned guest never', async () => {
    const h = build(fakeReader(), { spendPeople: { ...NONE, allAdultsGroups: [GROUP] } });
    const members = h.runtime.stores.group.members;
    members.upsert({ ...members.get('mem_dean')!, role: 'guest' });
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).not.toBe('spend:answer');
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });
});
