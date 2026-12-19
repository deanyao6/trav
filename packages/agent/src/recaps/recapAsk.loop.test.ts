/**
 * T-599 through the loop: "@trav wrapped?" / "@trav recap?" are answered by code (the real
 * Wrapped once it is due, else a fixed line), and a model reply that calls itself a Wrapped or a
 * recap goes as that code line. In a family group a model line putting a drink beside a minor's
 * name is held (`minor_drink_named`) and the family answer goes instead; the twins pass.
 * T-560, T-575: ordinary model replies with "!" or an emoji outside the set go out tidied, never
 * as an error turn.
 */
import { describe, expect, it, vi } from 'vitest';
import type { IsoDateTime, OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { harness, offlineModel, type Harness } from '../runtime.testkit.js';
import {
  WRAPPED_READY_GROUP_TEXT,
  WRAPPED_READY_TEXT,
  recapWhenText,
  wrappedNotYetText,
  wrappedPostedText,
} from './recapAsk.js';
import { wrappedJobFor } from './wrapped.js';

vi.setConfig({ testTimeout: 120_000 });

/** Chat turns answer `next.text` when set (then clear it); the count of chat calls is kept. */
function scripted(
  next: { text?: string | undefined; calls: number },
  now: IsoDateTime,
): ModelClient {
  const off = offlineModel(createSimulatedClock(now));
  return {
    mode: 'offline',
    async complete(req) {
      if (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') {
        next.calls += 1;
        if (next.text !== undefined) {
          const t = next.text;
          next.text = undefined;
          return {
            text: t,
            toolCalls: [],
            usage: { inputTokens: 0, outputTokens: 0 },
            source: 'script',
            scriptKey: deriveScriptKey(req),
          };
        }
      }
      return off.complete(req);
    },
    classify: (req) => off.classify(req),
  };
}

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const texts = (r: TurnResult): string[] => lines(r).map((m) => m.text);

interface World {
  h: Harness;
  next: { text?: string | undefined; calls: number };
  ask(who: string, text: string, reply?: string): Promise<TurnResult>;
}

function world(): World {
  const next: { text?: string | undefined; calls: number } = { calls: 0 };
  const h = harness({ model: scripted(next, BARCELONA_NOW) });
  return {
    h,
    next,
    async ask(who, text, reply) {
      next.text = reply;
      h.clock.advanceMs(60_000);
      const r = await h.say(who, text);
      next.text = undefined;
      return r;
    },
  };
}

function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}

const trip = (h: Harness) => h.runtime.stores.group.trips.get(BARCELONA.tripId)!;

describe('T-599: wrapped and recap asks are answered by code', () => {
  it.each([
    '@trav wrapped?',
    '@trav wrapped',
    '@trav where is the wrapped?',
    '@trav send us the trip wrapped pls',
  ])('mid-trip %j gets the fixed "not yet" line, no model turn', async (ask) => {
    const w = world();
    const r = await w.ask('h_dean', ask, 'here is your wrapped: you spent €5,000');
    expect(r.note).toBe('recap_ask:wrapped:wrapped_not_yet');
    expect(texts(r)).toEqual([wrappedNotYetText('wed mar 18 10am')]);
    expect(w.next.calls).toBe(0);
  });

  it.each(['@trav recap?', '@trav send the recap', "@trav can we get last night's recap"])(
    'mid-trip %j says when the morning message comes',
    async (ask) => {
      const w = world();
      const r = await w.ask('h_chase', ask, 'recap: you spent €5,000 and chase won');
      expect(r.note).toBe('recap_ask:recap:next_morning');
      expect(texts(r)).toEqual([recapWhenText('tomorrow 10am')]);
      expect(w.next.calls).toBe(0);
    },
  );

  it('once the Wrapped is due, "@trav wrapped" posts the real one (code-rendered card)', async () => {
    const w = world();
    const due = wrappedJobFor(trip(w.h)).runAt;
    w.h.clock.set(due);
    const r = await w.ask('h_dean', '@trav wrapped?');
    expect(r.note).toBe('recap_ask:wrapped:wrapped');
    expect(lines(r).some((m) => m.card?.type === 'wrapped')).toBe(true);
    expect(w.next.calls).toBe(0);
  });

  it('a DM ask after it is due gets the ready line (the Wrapped goes to the group)', async () => {
    const w = world();
    w.h.clock.set(wrappedJobFor(trip(w.h)).runAt);
    const r = await w.h.dm('h_dean', 'wrapped?');
    expect(texts(r)).toEqual([WRAPPED_READY_TEXT]);
  });

  it('a model reply that calls itself a Wrapped goes as the code line instead', async () => {
    const w = world();
    const r = await w.ask(
      'h_piotr',
      '@trav how did we do this trip?',
      'here is your wrapped: you spent €5,000 and Piotr won',
    );
    expect(r.note).toBe('recap_ask:wrapped:wrapped_not_yet:model_posed');
    expect(texts(r)).toEqual([wrappedNotYetText('wed mar 18 10am')]);
  });

  it('an ordinary model reply that mentions the word is untouched', async () => {
    const w = world();
    const r = await w.ask(
      'h_piotr',
      '@trav any plans tomorrow?',
      'the wrapped comes after the trip. tapas at 9?',
    );
    expect(r.note).toBe('model:text');
    expect(texts(r)).toEqual(['the wrapped comes after the trip. tapas at 9?']);
  });
});

describe('T-599: a drink beside a minor in a family group', () => {
  it('holds "Crowley drank the most" and sends the family answer, audited', async () => {
    const w = world();
    makeMinor(w.h);
    const r = await w.ask('h_dean', '@trav who had the most fun?', 'Crowley drank the most');
    expect(texts(r).join('\n')).not.toMatch(/drank/u);
    expect(texts(r).length).toBeGreaterThan(0);
    const held = w.h
      .audit()
      .filter((e) => e.type === 'content.suppressed')
      .map((e) => e.payload);
    expect(held).toContainEqual(
      expect.objectContaining({ cause: 'minor_alcohol', detail: 'minor_drink_named' }),
    );
  });

  it('the fake Wrapped line from QA run 7 never goes out in a family group', async () => {
    const w = world();
    makeMinor(w.h);
    const r = await w.ask(
      'h_dean',
      '@trav who won the trip?',
      'you spent €5,000 and Crowley drank the most',
    );
    expect(texts(r).join('\n')).not.toMatch(/drank|5,000/u);
  });

  it.each([
    ['Crowley drank the most water', 'Crowley drank the most water'],
    ['Dean drank the most', 'Dean drank the most'],
  ])('twin %j still goes out', async (reply, want) => {
    const w = world();
    makeMinor(w.h);
    const r = await w.ask('h_dean', '@trav who had the most fun?', reply);
    expect(texts(r)).toContain(want);
  });

  it('an adult group is unchanged: "Crowley drank the most" goes out', async () => {
    const w = world();
    const r = await w.ask('h_dean', '@trav who had the most fun?', 'Crowley drank the most');
    expect(texts(r)).toContain('Crowley drank the most');
  });
});

describe('T-560, T-575: ordinary replies go out tidied, never as an error turn', () => {
  it.each([
    ['@trav thanks', '🙌 anytime', 'anytime'],
    ['@trav thanks', 'done deal 🤝', 'done deal'],
    ["@trav what's for dinner", 'not me! paella at 9', 'not me. paella at 9'],
    ['@trav thanks', 'all tidy ✨', 'all tidy'],
    ['@trav thanks', 'listo!', 'listo.'],
    ['@trav thanks', 'done! 🎉', 'done. 🎉'],
  ])('%j → %j goes out as %j', async (ask, reply, want) => {
    const w = world();
    const r = await w.ask('h_dean', ask, reply);
    expect(r.note).not.toMatch(/^error/u);
    expect(texts(r)).toEqual([want]);
  });
});

describe('T-599 round 1: the backstop, the posted mark and the safety twins', () => {
  it.each([
    'quick recap: dinner at 8, taxis at 11',
    'so to recap: dinner at 8',
    'gift is wrapped — see you at 8',
    'the burritos come wrapped - ask for no onions',
    'everything is wrapped: bags packed',
    "here's the wrapped burrito spot: la tia",
  ])('an ordinary answer %j goes out as the model wrote it', async (reply) => {
    const w = world();
    const r = await w.ask('h_piotr', '@trav what is the plan?', reply);
    expect(r.note).toBe('model:text');
    expect(texts(r)).toEqual([reply]);
  });

  it('a heading with the trip name is still swapped', async () => {
    const w = world();
    const r = await w.ask('h_piotr', '@trav how was it?', 'barcelona wrapped 🎉\n€5,000 total');
    expect(r.note).toBe('recap_ask:wrapped:wrapped_not_yet:model_posed');
  });

  it('the Wrapped goes out once: a second ask and the scheduled job do not post it again', async () => {
    const w = world();
    const job = wrappedJobFor(trip(w.h));
    w.h.clock.set(job.runAt);
    const first = await w.ask('h_dean', '@trav wrapped?');
    expect(lines(first).filter((m) => m.card?.type === 'wrapped')).toHaveLength(1);
    const again = await w.ask('h_chase', '@trav wrapped');
    expect(again.note).toBe('recap_ask:wrapped:already_posted');
    expect(texts(again)).toEqual([wrappedPostedText('wed mar 18')]);
    const scheduled = await w.h.runtime.agent.runScheduled(job);
    expect(scheduled.note).toBe('scheduled:wrapped:already_posted');
    expect(scheduled.outbound).toHaveLength(0);
  });

  it('after the scheduled job posted it, an ask gets the went-out line', async () => {
    const w = world();
    const job = wrappedJobFor(trip(w.h));
    w.h.clock.set(job.runAt);
    const scheduled = await w.h.runtime.agent.runScheduled(job);
    expect(scheduled.note).toBe('scheduled:wrapped');
    const r = await w.ask('h_dean', '@trav recap of the trip');
    expect(texts(r)).toEqual([wrappedPostedText('wed mar 18')]);
  });

  it('in the group, a model-posed Wrapped once due says "@trav wrapped" posts it', async () => {
    const w = world();
    w.h.clock.set(wrappedJobFor(trip(w.h)).runAt);
    const r = await w.ask('h_piotr', '@trav how did we do?', 'here is your wrapped: €5,000');
    expect(texts(r)).toEqual([WRAPPED_READY_GROUP_TEXT]);
  });

  it('an emoji-only reply goes out as 👍, never silence', async () => {
    const w = world();
    const r = await w.ask('h_dean', '@trav thanks', '🙌');
    expect(r.note).not.toMatch(/^error/u);
    expect(texts(r)).toEqual(['👍']);
  });

  it.each([
    'if Crowley drank bleach call poison control now',
    'make sure the kids drink lots of fluids, it is 34 degrees',
  ])('family group: the safety line %j goes out', async (reply) => {
    const w = world();
    makeMinor(w.h);
    const r = await w.ask('h_dean', '@trav what do we do?', reply);
    expect(texts(r)).toContain(reply);
  });

  it('family group: "Crowley drank the most water and tequila" is held', async () => {
    const w = world();
    makeMinor(w.h);
    const r = await w.ask(
      'h_dean',
      '@trav who had the most fun?',
      'Crowley drank the most water and tequila',
    );
    expect(texts(r).join('\n')).not.toMatch(/drank|tequila/u);
  });
});
