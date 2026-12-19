/**
 * T-236 (QA S4): the live model is unavailable (a refused key, an overloaded
 * API, a timeout, the budget out) and Trav is still useful. Everything with a
 * deterministic path works exactly as offline: a plain expense, a correction,
 * a delete, undo, the pot summary, settings commands, journal answers and the
 * morning recap (without ideas). Only a turn that truly needs the model gets
 * the existing honest line, once per lane for the budget and a refused key.
 *
 * The real live client and spend guard, with a scripted transport (no network).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LiveTransport, TurnResult } from '@trav/agent';
import { createModelClient, createTravRuntime, readModelEnv } from '@trav/agent';
import type { OutboundMessage } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createSimulatorChannel } from '@trav/adapters';
import { parseGroupsFile, provisionGroups } from './provision.js';

const DEAN = '+15555550101';
const DAD = '+15555550102';
const CHAT = 'iMessage;+;chat_lisbon_outage';
const GROUP = 'grp_lisbon';

const TURN_FAILED =
  "something went wrong on my end. no charge went through\n@ me again in a minute and i'll retry";
const MISCONFIGURED =
  "i can't reach my model because of a setup problem on my end, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through\neverything logged so far is saved. i'll be back once it's fixed";
const BUDGET_OUT =
  "i've hit my usage limit, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through\neverything logged so far is saved. i'll be back once the limit is raised";

const FILE = {
  groups: [
    {
      groupId: GROUP,
      name: 'lisbon',
      chatId: CHAT,
      currency: 'EUR',
      members: [
        {
          memberId: 'mem_dean',
          name: 'Dean',
          address: DEAN,
          birthDate: '1998-05-02',
          role: 'lead',
        },
        { memberId: 'mem_dad', name: 'Dad', address: DAD, birthDate: '1966-09-14', role: 'member' },
      ],
      trip: {
        tripId: 'trip_lisbon',
        name: 'lisbon',
        city: 'Lisbon',
        countryCode: 'PT',
        timeZone: 'Europe/Lisbon',
        startDate: '2026-12-13',
        endDate: '2026-12-17',
        splitStyle: 'family',
        budgetMinor: 150000,
      },
    },
  ],
};

/** What the SDK throws, by the fields `classifyApiFailure` reads (no body text, no key). */
function apiError(status: number, type: string, name: string): Error {
  return Object.assign(new Error(`${String(status)} ${type}`), {
    name,
    status,
    error: { type: 'error', error: { type, message: 'scripted' } },
  });
}

type Failure = 'refused_401' | 'overloaded_529' | 'timeout' | 'budget_out';

function failureFor(kind: Failure): Error {
  switch (kind) {
    case 'refused_401':
      return apiError(401, 'authentication_error', 'AuthenticationError');
    case 'overloaded_529':
      return apiError(529, 'overloaded_error', 'InternalServerError');
    case 'timeout':
      return Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' });
    case 'budget_out':
      return new Error('the spend guard stops this before the transport');
  }
}

function world(kind: Failure) {
  const clock = createSimulatedClock('2026-12-13T09:00:00Z');
  const ids = createDeterministicIdGenerator('out');
  const stateDir = mkdtempSync(join(tmpdir(), 'trav-outage-'));
  mkdirSync(stateDir, { recursive: true });
  if (kind === 'budget_out') {
    writeFileSync(
      join(stateDir, 'spend.json'),
      JSON.stringify({
        calls: 900,
        inputTokens: 1,
        outputTokens: 1,
        estimatedUsd: 45.01,
        byModel: {},
        updatedAt: '',
      }),
    );
  }
  let transportCalls = 0;
  const transport: LiveTransport = {
    createMessage: () => {
      transportCalls += 1;
      return Promise.reject(failureFor(kind));
    },
  };
  const env = {
    TRAV_ANTHROPIC_API_KEY: 'sk-test-not-a-real-key-outage',
    TRAV_STATE_DIR: stateDir,
    TRAV_LIVE_BUDGET_USD: '45',
  };
  const model = createModelClient({ env: readModelEnv(env), clock, transport });
  expect(model.mode).toBe('live');
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: CHAT,
        participants: [
          { handle: DEAN, displayName: 'Dean' },
          { handle: DAD, displayName: 'Dad' },
        ],
      },
    ],
  });
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    model,
    env: { TRAV_STATE_DIR: stateDir },
    seed: 'none',
    voice: 'strict',
    bookings: 'off',
  });
  provisionGroups(runtime.stores, parseGroupsFile(FILE), clock.now());
  runtime.scheduleTripJobs([GROUP]);
  return {
    runtime,
    clock,
    calls: () => transportCalls,
    /** Each line 30s after the last, like a real chat. */
    async say(from: string, text: string): Promise<TurnResult> {
      clock.advanceMs(30_000);
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
    },
    async dm(from: string, text: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
  };
}

/** The group lines of a turn (a first @trav also DMs each member the preferences question). */
const groupText = (r: TurnResult): string =>
  r.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text)
    .join('\n');

const HONEST: Record<Failure, string> = {
  refused_401: MISCONFIGURED,
  overloaded_529: TURN_FAILED,
  timeout: TURN_FAILED,
  budget_out: BUDGET_OUT,
};
const ONCE_PER_LANE: Record<Failure, boolean> = {
  refused_401: true,
  overloaded_529: false,
  timeout: false,
  budget_out: true,
};

describe('T-236 S4: the model is out, the rules still keep the tab', () => {
  it.each(['refused_401', 'overloaded_529', 'timeout', 'budget_out'] as const)(
    '%s: expenses, corrections, deletes, undo, balances, settings and the journal still work',
    async (kind) => {
      const w = world(kind);
      w.clock.set('2026-12-13T12:00:00Z');

      // a plain expense: the normal "logged:" line
      const coffee = await w.say(DEAN, '@trav I paid €10 for coffee');
      expect(groupText(coffee).split('\n')[0]).toBe(
        'logged: €10 coffee on Dean · €10 of €1,500 so far',
      );
      expect(coffee.note).toMatch(/^expense:logged/);

      // the pot summary, by rules
      const soFar = await w.say(DAD, '@trav how much so far');
      expect(groupText(soFar).split('\n')[0]).toBe('€10 on the family tab so far · €10 today');

      // a suggestion truly needs the model: the existing honest line
      const callsBefore = w.calls();
      const ideas = await w.say(DAD, '@trav where should we eat tonight?');
      expect(groupText(ideas)).toBe(HONEST[kind]);
      expect(ideas.note).toMatch(/^error:/);
      // never a second call to a model that just failed in the same turn
      expect(w.calls() - callsBefore).toBe(kind === 'budget_out' ? 0 : 1);

      // once per lane for the budget and a refused key; a busy API says it again
      const again = await w.say(DEAN, '@trav any ideas for tomorrow?');
      if (ONCE_PER_LANE[kind]) expect(again.silent).toBe(true);
      else expect(groupText(again)).toBe(TURN_FAILED);

      // after the notice, a plain expense is still logged (the QA's silent drop)
      const water = await w.say(DAD, '@trav €5 for water');
      expect(groupText(water).split('\n')[0]).toBe(
        'logged: €5 water on Dad · €15 of €1,500 so far',
      );

      // a correction, a delete, undo
      expect(groupText(await w.say(DEAN, '@trav actually the coffee was €8'))).toBe(
        'fixed: coffee €10 → €8 on Dean · €13 of €1,500 so far',
      );
      // T-380 r2 #3: the delete is confirmed first, by rules, model or not
      expect(groupText(await w.say(DAD, '@trav delete the water'))).toMatch(
        /^you mean the water €5 on Dad, [^?]+\? "yes" and i'll take off that one$/,
      );
      expect(groupText(await w.say(DAD, 'yes'))).toBe(
        "undone: €5 water on Dad, it's off the tab · €8 of €1,500 so far",
      );
      await w.say(DAD, '@trav €3 for a pastel de nata');
      expect(groupText(await w.say(DAD, '@trav undo'))).toMatch(
        /^undone: €3 pastel de nata on Dad/,
      );

      // settings commands
      expect(groupText(await w.say(DEAN, '@trav quieter'))).toBe(
        'quiet mode on. mornings are just the recap now, no ideas',
      );
      expect(groupText(await w.say(DEAN, '@trav quiet mode off'))).toBe(
        'quiet mode off. ideas are back in the morning message',
      );
      expect(groupText(await w.say(DEAN, '@trav budget 1200')).split('\n')[0]).toBe(
        'trip budget is €1,200',
      );

      // the journal, answered by the rules as offline
      await w.say(DAD, 'just left the tile museum, so good');
      const been = await w.say(DEAN, '@trav have we been to the tile museum');
      expect(groupText(been)).toMatch(/^yes, Tile Museum/);

      // the morning recap still goes out, without ideas
      w.clock.set('2026-12-14T10:00:00Z');
      const turns = await w.runtime.drain({ groupId: GROUP });
      const morning = turns.flatMap((t) =>
        t.outbound.filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group'),
      );
      expect(morning).toHaveLength(1);
      expect(morning[0]!.text).toContain('€8 yesterday · €8 so far');
      expect(morning[0]!.text).not.toContain('ideas for today');

      // the tab: one €8 coffee
      const logged = w.runtime.stores.group.expenses
        .listByTrip('trip_lisbon')
        .filter((e) => e.status === 'logged');
      expect(logged.map((e) => [e.description, e.amount.amountMinor])).toEqual([['coffee', 800]]);
      w.runtime.close();
    },
  );

  it('a refused key in a DM: the pot summary still answers there; a model ask gets its own one line', async () => {
    const w = world('refused_401');
    w.clock.set('2026-12-13T12:00:00Z');
    await w.say(DEAN, '@trav I paid €10 for coffee');
    const dmText = (r: TurnResult): string =>
      r.outbound
        .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'member')
        .map((o) => o.text)
        .join('\n');
    const sum = await w.dm(DEAN, 'how much so far?');
    expect(sum.note).toMatch(/^balances:/);
    expect(dmText(sum).split('\n')[0]).toBe('€10 on the family tab so far · €10 today');
    const ask = await w.dm(DEAN, 'where should we eat?');
    expect(dmText(ask)).toBe(MISCONFIGURED);
    expect((await w.dm(DEAN, 'any ideas?')).silent).toBe(true);
    w.runtime.close();
  });
});
