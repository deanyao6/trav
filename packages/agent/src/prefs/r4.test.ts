/**
 * T-230 round 4: a private pace (or budget feel) is private, hard no's never
 * sit in the quiet lean as negatives, the "whose is it" rule in the prompt,
 * and the continuation-window reader fixes. The reviewer's strings.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { DM_CHAT_PROMPT, GROUP_CHAT_PROMPT, SAFETY_SECTION } from '../prompts/index.js';
import { ideasPrompt, offlineIdeas } from '../recaps/morningIdeas.js';
import type { MorningIdeasInput } from '../recaps/morningIdeas.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { blendForModel, blendPrefs, hasPrivatePart, publicPart, soleSource } from './blend.js';
import { isGreeting } from './flow.js';
import { readPrefsRules } from './read.js';
import type { PrefsRead } from './read.js';
import type { StoredPrefs } from './store.js';
import { getPrefs, queuePrefsAsk } from './store.js';
import * as PT from './text.js';

const G = BARCELONA.groupId;
const H: Record<string, string> = Object.fromEntries(
  BARCELONA.members.map((m) => [m.memberId, m.handle]),
);
const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => 'text' in o);
const groupLines = (t: TurnResult): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'group')
    .map((m) => m.text);
const dmsTo = (t: TurnResult, memberId: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === memberId)
    .map((m) => m.text);

function provision(h: Harness, ids: readonly string[]): void {
  for (const memberId of ids)
    queuePrefsAsk(h.runtime.stores, { groupId: G, memberId, now: h.clock.now() });
}
const prefsHarness = (): Harness => harness({ runtime: { onboarding: true } });

const stored = (read: PrefsRead, extra: Partial<StoredPrefs> = {}): StoredPrefs => ({
  v: 1,
  read,
  words: [],
  groupSaid: [],
  source: 'dm',
  updatedAt: '2026-03-12T10:00:00Z',
  ...extra,
});

/** The reviewer's repro: both asked, Dad ("Chase" here) DMs only a pace, Dean has not answered. */
async function dadSaidSlowMornings(): Promise<Harness> {
  const h = prefsHarness();
  provision(h, ['mem_dean', 'mem_chase']);
  await h.say(H['mem_dean']!, '@trav hi');
  const a = await h.dm(H['mem_chase']!, 'slow mornings please');
  expect(a.note).toBe('prefs:answered');
  expect(getPrefs(h.runtime.stores, 'mem_chase', G)!.read.pace).toBe('slow');
  return h;
}

describe('r4 #1: a private answer that is only a pace is private', () => {
  it('"what does everyone like" withholds it: never "pace: mostly slow"', async () => {
    const h = await dadSaidSlowMornings();
    const ask = await h.say(H['mem_dean']!, '@trav what does everyone like?');
    expect(groupLines(ask)).toEqual([PT.ONLY_ONE_TEXT]);
    expect(groupLines(ask).join('\n')).not.toMatch(/pace|slow/u);
  });

  it('the model context gets no pace key, only a day shape under the private note', async () => {
    const h = await dadSaidSlowMornings();
    const before = h.model.completions.length;
    await h.say(H['mem_dean']!, '@trav plan our afternoon');
    const sys = h.model.completions
      .slice(before)
      .map((r) => r.system)
      .join('\n');
    expect(sys).toContain('group_tastes');
    expect(sys).toContain('private tastes told to trav in DMs');
    expect(sys).not.toMatch(/"pace"|blended from what the people going told trav|slow pace/u);
    expect(sys).toContain('day_shape');
  });

  it('the rule: pace or budget from a DM makes a private contributor; said in the group does not', () => {
    expect(hasPrivatePart(stored({ likes: [], dislikes: [], dietary: [], pace: 'slow' }))).toBe(
      true,
    );
    expect(hasPrivatePart(stored({ likes: [], dislikes: [], dietary: [], budget: 'tight' }))).toBe(
      true,
    );
    expect(
      hasPrivatePart(
        stored({ likes: [], dislikes: [], dietary: [], pace: 'slow' }, { saidPace: 'slow' }),
      ),
    ).toBe(false);
    // Two going, two readers, one pace by DM: withheld; the public part has no pace.
    const two = blendPrefs(
      [
        { memberId: 'dad', prefs: stored({ likes: [], dislikes: [], dietary: [], pace: 'slow' }) },
        { memberId: 'dean', prefs: undefined },
      ],
      { minorGoing: false, readers: 2 },
    );
    expect(two.privateContributors).toBe(1);
    expect(soleSource(two)).toBe(true);
    expect(publicPart(two).pace).toBeUndefined();
    // A budget feel by DM in a crowd of three: withheld too.
    const three = blendPrefs(
      [
        { memberId: 'a', prefs: stored({ likes: [], dislikes: [], dietary: [], budget: 'tight' }) },
        { memberId: 'b', prefs: undefined },
        { memberId: 'c', prefs: undefined },
      ],
      { minorGoing: false, readers: 3 },
    );
    expect(three.budget).toBe('tight');
    expect(soleSource(three)).toBe(true);
    expect(publicPart(three).budget).toBeUndefined();
    expect(JSON.stringify(blendForModel(three))).not.toMatch(/tight|budget/u);
  });

  it('a pace said in the group is public; a later DM change makes it private again', async () => {
    const h = prefsHarness();
    const said = await h.say(H['mem_dean']!, '@trav prefs: slow mornings');
    expect(said.note).toBe('prefs:set');
    expect(getPrefs(h.runtime.stores, 'mem_dean', G)!.saidPace).toBe('slow');
    const ask = await h.say(H['mem_dean']!, '@trav what does everyone like?');
    expect(groupLines(ask)[0]).toContain('pace: mostly slow');
    await h.dm(H['mem_dean']!, 'prefs: packed days');
    const p = getPrefs(h.runtime.stores, 'mem_dean', G)!;
    expect(p.read.pace).toBe('packed');
    expect(p.saidPace).toBeUndefined();
    const again = await h.say(H['mem_dean']!, '@trav what does everyone like?');
    expect(groupLines(again)).toEqual([PT.ONLY_ONE_TEXT]);
  });

  it('morning ideas, offline and the live prompt, never list the private pace', () => {
    const h = prefsHarness();
    const members = h.runtime.stores.group.members
      .listByGroup(G)
      .filter((m) => m.memberId === 'mem_dean' || m.memberId === 'mem_chase');
    expect(members.length).toBe(2);
    const blend = blendPrefs(
      [
        {
          memberId: 'mem_chase',
          prefs: stored({ likes: [], dislikes: ['museums'], dietary: [], pace: 'slow' }),
        },
        { memberId: 'mem_dean', prefs: undefined },
      ],
      { minorGoing: false, readers: 2 },
    );
    const input: MorningIdeasInput = {
      city: 'Barcelona',
      timeZone: 'Europe/Madrid',
      date: '2026-03-14',
      dayNumber: 2,
      lastDay: false,
      members,
      going: members,
      blend,
      familySafe: false,
      chatLines: [],
      bookedToday: [],
      visited: [],
      yesterday: [],
    };
    const prompt = ideasPrompt(input);
    expect(prompt).not.toMatch(/pace|slow|hard nos|they like/u);
    // The private hard no reaches the model only as a quiet "never suggest".
    expect(prompt).toContain('never suggest (and never mention avoiding): museums');
    const ideas = offlineIdeas(input);
    expect(ideas.length).toBeGreaterThan(0);
    // The private hard no still shapes the picks; the pace only sets how many (never said).
    expect(ideas.map((i) => i.what).join('\n')).not.toMatch(/museum|pace/u);
  });
});

describe("r4 (ii): hard no's and pace never sit in the quiet lean as words to echo", () => {
  it('quiet_lean has likes and food only; avoid_quietly says to just not suggest them', () => {
    const b = blendPrefs(
      [
        {
          memberId: 'dad',
          prefs: stored({ likes: ['fado'], dislikes: ['museums'], dietary: [], pace: 'slow' }),
        },
        { memberId: 'dean', prefs: stored({ likes: ['seafood'], dislikes: [], dietary: [] }) },
      ],
      { minorGoing: false, readers: 2 },
    );
    expect(soleSource(b)).toBe(true);
    const m = blendForModel(b);
    expect(m['quiet_lean']).toBe('fado; seafood');
    expect(String(m['quiet_lean'])).not.toMatch(/\bnot\b|museums|pace|slow/u);
    expect(m['avoid_quietly']).toEqual({
      note: "simply don't suggest these. never mention avoiding or skipping them, or that anything was left out",
      things: ['museums'],
    });
    expect(JSON.stringify(m)).not.toMatch(/not museums|slow pace|"pace"/u);
    expect(m['day_shape']).toMatchObject({ shape: 'fewer plans, nothing early' });
  });
});

describe('r4 (i): what a specific member likes is theirs to share', () => {
  it('is a rule in the group prompt (and the DM one)', () => {
    const line =
      "- asked what a specific member likes, won't do or told you about their tastes: say that's theirs to share. never confirm or deny, never guess.";
    expect(SAFETY_SECTION).toContain(line);
    expect(GROUP_CHAT_PROMPT.persona).toContain(line);
    expect(DM_CHAT_PROMPT.persona).toContain(line);
  });
});

describe('r4 (iv): the reader in the minutes after an answer', () => {
  async function answered(): Promise<Harness> {
    const h = prefsHarness();
    provision(h, ['mem_dean', 'mem_chase']);
    await h.say(H['mem_dean']!, '@trav hi');
    const a = await h.dm(H['mem_chase']!, 'I like fado');
    expect(a.note).toBe('prefs:answered');
    return h;
  }

  it('"need coffee", "want a beer" and "I like the hotel" are not saved as tastes', async () => {
    const h = await answered();
    for (const line of ['need coffee', 'want a beer', 'I like the hotel']) {
      const t = await h.dm(H['mem_chase']!, line);
      expect(t.note.startsWith('prefs:'), line).toBe(false);
    }
    expect(getPrefs(h.runtime.stores, 'mem_chase', G)!.read).toEqual({
      likes: ['fado'],
      dislikes: [],
      dietary: [],
    });
    // A taste said as a wish still counts.
    const castle = await h.dm(H['mem_chase']!, 'want to see the castle');
    expect(castle.note).toBe('prefs:added');
  });

  it('"oh and no early starts" never saves the like "oh"', async () => {
    expect(readPrefsRules('oh and no early starts')).toEqual({
      likes: [],
      dislikes: [],
      dietary: [],
      pace: 'slow',
    });
    const h = await answered();
    const t = await h.dm(H['mem_chase']!, 'oh and no early starts');
    expect(t.note).toBe('prefs:added');
    expect(dmsTo(t, 'mem_chase')[0]).not.toMatch(/\boh\b/u);
    expect(getPrefs(h.runtime.stores, 'mem_chase', G)!.read.likes).toEqual(['fado']);
  });

  it('"hi trav 😊" is a greeting, never an answer', async () => {
    expect(isGreeting('hi trav 😊')).toBe(true);
    expect(isGreeting('hey trav :)')).toBe(true);
    const h = prefsHarness();
    provision(h, ['mem_dean', 'mem_chase']);
    await h.say(H['mem_dean']!, '@trav hi');
    const hi = await h.dm(H['mem_chase']!, 'hi trav 😊');
    expect(hi.note.startsWith('prefs:')).toBe(false);
  });
});
