/**
 * T-230 round 3: one test (or more) per reviewer flaw, with the reviewer's
 * scenarios. Offline model, strict voice.
 */
import { describe, expect, it } from 'vitest';
import type { Member, OutboundMessage } from '@trav/core';
import { addMinutes } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { blendPrefs, soleSource } from './blend.js';
import { readPrefsRules } from './read.js';
import type { StoredPrefs } from './store.js';
import { continuationUntil, getOpenAsk, getPrefs, queuePrefsAsk } from './store.js';
import * as PT from './text.js';

const G = BARCELONA.groupId;
const H: Record<string, string> = Object.fromEntries(
  BARCELONA.members.map((m) => [m.memberId, m.handle]),
);

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => 'text' in o);
const dmsTo = (t: TurnResult, memberId: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === memberId)
    .map((m) => m.text);
const groupLines = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const member = (h: Harness, id: string): Member => h.runtime.stores.group.members.get(id)!;

function provision(h: Harness, ids: readonly string[]): void {
  for (const memberId of ids)
    queuePrefsAsk(h.runtime.stores, { groupId: G, memberId, now: h.clock.now() });
}
const prefsHarness = (): Harness => harness({ runtime: { onboarding: true } });

/** Dean and "Dad" (Chase here) were asked; each answered in a DM. */
async function deanAndDad(): Promise<Harness> {
  const h = prefsHarness();
  provision(h, ['mem_dean', 'mem_chase']);
  await h.say(H['mem_dean']!, '@trav hi');
  await h.dm(H['mem_chase']!, 'I love fado and port wine. hate museums');
  await h.dm(H['mem_dean']!, 'good food');
  return h;
}

describe('r3 #1: two private contributors are never listed to other readers', () => {
  it('"what does everyone like" withholds; the model gets only the quiet lean', async () => {
    const h = await deanAndDad();
    const ask = await h.say(H['mem_dean']!, '@trav what does everyone like?');
    expect(groupLines(ask)).toEqual([PT.ONLY_ONE_TEXT]);
    const before = h.model.completions.length;
    // Barcelona has a catalog (code answers "what should we do"); the model turn:
    await h.say(H['mem_dean']!, '@trav what should we do this afternoon?');
    await h.say(H['mem_dean']!, '@trav plan our afternoon');
    const sys = h.model.completions
      .slice(before)
      .map((r) => r.system)
      .join('\n');
    expect(sys).toContain('group_tastes');
    expect(sys).toContain('quiet_lean');
    expect(sys).not.toMatch(/"likes"|"hard_nos"/u);
    const group = h.channel
      .groupTranscript(BARCELONA.conversationId)
      .filter((e) => e.type === 'message' && e.direction === 'outbound')
      .map((e) => ('text' in e ? e.text : ''))
      .join('\n');
    expect(group).not.toMatch(/fado|port wine|museums|good food/u);
  });

  it('tastes said in the group are public and listed; the DM ones still are not', async () => {
    const h = await deanAndDad();
    await h.say(H['mem_piotr']!, '@trav prefs: beaches');
    const ask = await h.say(H['mem_dean']!, '@trav what does everyone like?');
    const line = groupLines(ask)[0]!;
    expect(line).toBe(
      PT.saidHereThenPrivateText({
        ...blendPrefs([], { minorGoing: false }),
        likes: ['beaches'],
      }),
    );
    expect(line).not.toMatch(/fado|port wine|museums|food/u);
  });

  it('the rule: readers > 1 and one or two private contributors', () => {
    const s = (likes: string): StoredPrefs => ({
      v: 1,
      read: readPrefsRules(likes),
      words: [],
      groupSaid: [],
      source: 'dm',
      updatedAt: '2026-03-12T10:00:00Z',
    });
    const two = blendPrefs(
      [
        { memberId: 'a', prefs: s('fado') },
        { memberId: 'b', prefs: s('food') },
      ],
      { minorGoing: false, readers: 2 },
    );
    expect(soleSource(two)).toBe(true);
    expect(soleSource({ ...two, readers: 1 })).toBe(false);
    expect(soleSource({ ...two, privateContributors: 3 })).toBe(false);
    expect(soleSource({ ...two, privateContributors: 0 })).toBe(false);
  });
});

describe('r3 #2: an answer sent as several texts', () => {
  it('"Hi Trav", "I like fado", "and seafood", "no museums": all kept, short acks', async () => {
    const h = prefsHarness();
    provision(h, ['mem_dean', 'mem_chase']);
    await h.say(H['mem_dean']!, '@trav hi');
    const hi = await h.dm(H['mem_chase']!, 'Hi Trav');
    expect(hi.note.startsWith('prefs:')).toBe(false);
    // The greeting neither answered nor used up the follow-up.
    expect(getOpenAsk(h.runtime.stores, member(h, 'mem_chase'))?.status).toBe('open');

    const a = await h.dm(H['mem_chase']!, 'I like fado');
    expect(a.note).toBe('prefs:answered');
    const b = await h.dm(H['mem_chase']!, 'and seafood');
    expect(b.note).toBe('prefs:added');
    expect(dmsTo(b, 'mem_chase')).toEqual(['added: seafood']);
    const c = await h.dm(H['mem_chase']!, 'no museums');
    expect(c.note).toBe('prefs:added');
    expect(dmsTo(c, 'mem_chase')).toEqual(['added: no museums']);
    const p = getPrefs(h.runtime.stores, 'mem_chase', G)!;
    expect(p.read.likes).toEqual(['fado', 'seafood']);
    expect(p.read.dislikes).toEqual(['museums']);
  });

  it('the window is persisted, ends after ~10 minutes, and skips questions and requests', async () => {
    const h = prefsHarness();
    provision(h, ['mem_dean', 'mem_chase']);
    await h.say(H['mem_dean']!, '@trav hi');
    await h.dm(H['mem_chase']!, 'fado and seafood');
    expect(continuationUntil(h.runtime.stores, member(h, 'mem_chase'))).toBeDefined();
    const q = await h.dm(H['mem_chase']!, 'what time is dinner?');
    expect(q.note.startsWith('prefs:')).toBe(false);
    const r = await h.dm(H['mem_chase']!, 'book us a table for seafood at 8');
    expect(r.note.startsWith('prefs:')).toBe(false);
    h.clock.set(addMinutes(h.clock.now(), 11));
    const late = await h.dm(H['mem_chase']!, 'and museums');
    expect(late.note.startsWith('prefs:')).toBe(false);
    expect(getPrefs(h.runtime.stores, 'mem_chase', G)!.read.likes).toEqual(['fado', 'seafood']);
  });
});

describe('r3 #3: a line break ends a sentence', () => {
  it('reads the three reviewer strings', () => {
    expect(readPrefsRules('slow mornings\nseafood\nno clubs')).toMatchObject({
      likes: ['seafood'],
      dislikes: ['clubs'],
      pace: 'slow',
    });
    expect(readPrefsRules('ok\nslow mornings, seafood\nno clubs')).toMatchObject({
      likes: ['seafood'],
      dislikes: ['clubs'],
      pace: 'slow',
    });
    const r = readPrefsRules('Good food\nFado\nNot too much walking');
    expect(r.likes).toEqual(['food', 'fado']);
    expect(r.dislikes).toEqual(['walking']);
  });
});

describe('r3 #4: requests, wishes for things and forwarded headers are not tastes', () => {
  it('drops "buy me a watch", reads nothing from "i want a watch", strips "Fwd:"', () => {
    expect(readPrefsRules('seafood, buy me a watch').likes).toEqual(['seafood']);
    expect(readPrefsRules('i want a watch')).toEqual({ likes: [], dislikes: [], dietary: [] });
    expect(readPrefsRules('Fwd: slow mornings, seafood')).toMatchObject({
      likes: ['seafood'],
      pace: 'slow',
    });
    // A wish for a trip taste still counts; "check out" is not a request.
    expect(readPrefsRules('i want to see the castle').likes).toEqual(['castle']);
    expect(readPrefsRules('check out the markets').likes.length).toBe(1);
  });
});

describe('r3 #5: the withheld line is true whoever said what in the group', () => {
  it('never says "one person" and passes VOICE', () => {
    expect(PT.ONLY_ONE_TEXT).not.toContain('one person');
    expect(PT.ONLY_ONE_TEXT).toBe(
      "what i got in DMs stays private, so i'll use it for ideas without listing it",
    );
  });
});
