/**
 * T-322 (QA Q20): the operator's "spend" DM is never an open DM question's
 * answer. With the trip-preferences question open, Dean's "spend" got
 * `say it however you like ...` and was read as his preferences. Now the
 * operator gets T-244's spend line and the question stays open, answerable
 * next. A non-operator's "spend" (a lead who isn't the operator, a member, a
 * minor flagged as operator) keeps its old path, the answer window included.
 *
 * Also: other whole-message DM commands that the open question swallowed
 * ("photos off", "card import on", "settings", "balances", "no morning
 * ideas") now run, and the question stays open (`isOwnCommand`).
 *
 * Offline (TRAV_OFFLINE=1), the Barcelona group: Dean is the lead.
 */
import { describe, expect, it } from 'vitest';
import type { Outbound } from '@trav/core';
import { isReaction } from '@trav/core';
import { harness } from '../runtime.testkit.js';
import { isNotAnAnswer, isOwnCommand } from '../prefs/flow.js';
import { getOpenAsk, getPrefs, putOpenAsk, type OpenAsk } from '../prefs/store.js';
import { PREFS_FOLLOW_UP_TEXT } from '../prefs/text.js';
import { isOperatorSpendDm, SPEND_NOT_FOR_YOU_TEXT, type SpendPeople } from './index.js';
import { fakeReader } from './spend.testkit.js';

const ANSWER = `what i've cost to run, estimated from this machine's count:
today $0.42 · since this trip began $3.10, all chats on this machine · $36.90 of $45 left
web search is off
running offline right now, so nothing new is being spent`;

/** Crowley runs this Trav; Dean is the trip lead. */
const CROWLEY_RUNS_IT: SpendPeople = { operators: ['mem_crowley'], leads: ['mem_dean'] };

function texts(out: readonly Outbound[]): string[] {
  return out.map((o) => (isReaction(o) ? `reaction:${o.emoji}` : o.text));
}

function build(extra: Parameters<typeof harness>[0] = {}) {
  return harness({
    ...extra,
    runtime: { spend: fakeReader(), spendPeople: CROWLEY_RUNS_IT, ...(extra.runtime ?? {}) },
  });
}

type H = ReturnType<typeof build>;

function member(h: H, id: string) {
  return h.runtime.stores.group.members.get(id)!;
}

/** The trip-preferences question, open for `id` (as the provisioning DM leaves it). */
function askPrefs(h: H, id: string, status: OpenAsk['status'] = 'open'): OpenAsk {
  const ask: OpenAsk = { status, askedAt: h.clock.now() };
  putOpenAsk(h.runtime.stores, member(h, id), ask);
  return ask;
}

const openAsk = (h: H, id: string) => getOpenAsk(h.runtime.stores, member(h, id));
const savedPrefs = (h: H, id: string) => getPrefs(h.runtime.stores, id, member(h, id).groupId);

describe('T-322: the operator\'s "spend" with the preferences question open', () => {
  it('"spend" gets the spend line; the question stays open and takes the next line', async () => {
    const h = build();
    const asked = askPrefs(h, 'mem_crowley');
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
    expect(turn.outbound.map((o) => (o.to.kind === 'member' ? o.to.memberId : 'group'))).toEqual([
      'mem_crowley',
    ]);
    expect(h.model.completions).toHaveLength(0);
    // never stored as a preference, and the question is untouched
    expect(savedPrefs(h, 'mem_crowley')).toBeUndefined();
    expect(openAsk(h, 'mem_crowley')).toEqual(asked);

    const answer = await h.dm('h_crowley', 'slow mornings, seafood, no museums');
    expect(answer.note).toBe('prefs:answered');
    expect(openAsk(h, 'mem_crowley')).toBeUndefined();
    const saved = savedPrefs(h, 'mem_crowley');
    expect(saved?.words).toEqual(['slow mornings, seafood, no museums']);
    expect(JSON.stringify(saved)).not.toMatch(/spend/);
  });

  it.each([
    'spend',
    'Spend.',
    '@trav spend',
    'spend?',
    'spend check',
    'spend report',
    'how much have you spent',
    'your api budget',
    'what do you cost to run',
  ])('%s: the spend line, and the question stays open', async (ask) => {
    const h = build();
    const asked = askPrefs(h, 'mem_crowley');
    const turn = await h.dm('h_crowley', ask);
    expect(turn.note).toBe('spend:answer');
    expect(texts(turn.outbound)).toEqual([ANSWER]);
    expect(openAsk(h, 'mem_crowley')).toEqual(asked);
    expect(savedPrefs(h, 'mem_crowley')).toBeUndefined();
  });

  it('after the one follow-up: still the spend line, and the follow-up is not used up', async () => {
    const h = build();
    const asked = askPrefs(h, 'mem_crowley', 'followed_up');
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note).toBe('spend:answer');
    expect(openAsk(h, 'mem_crowley')).toEqual(asked);
    expect((await h.dm('h_crowley', 'beaches and late dinners')).note).toBe('prefs:answered');
  });

  it('the same reply as with no question open', async () => {
    const plain = build();
    const before = await plain.dm('h_crowley', 'spend');
    const h = build();
    askPrefs(h, 'mem_crowley');
    const after = await h.dm('h_crowley', 'spend');
    expect(after.note).toBe(before.note);
    expect(texts(after.outbound)).toEqual(texts(before.outbound));
  });

  it("a spend file that cannot be read: the can't-read line, the question still open", async () => {
    const reader = fakeReader();
    reader.fail = true;
    const h = build({ runtime: { spend: reader } });
    const asked = askPrefs(h, 'mem_crowley');
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note).toBe('spend:unavailable');
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
    expect(openAsk(h, 'mem_crowley')).toEqual(asked);
  });

  it('nobody flagged: the adult lead is the operator, same priority', async () => {
    const h = build({ runtime: { spendPeople: { operators: [], leads: ['mem_dean'] } } });
    const asked = askPrefs(h, 'mem_dean');
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:answer');
    expect(openAsk(h, 'mem_dean')).toEqual(asked);
  });

  it('forwarded "spend" from the operator is not an ask: the old path', async () => {
    const h = build();
    askPrefs(h, 'mem_crowley');
    const asked = openAsk(h, 'mem_crowley');
    const event = await h.channel.injectMessage({ from: 'h_crowley', text: 'spend', lane: 'dm' });
    const turn = await h.runtime.agent.handleInbound({ ...event, forwarded: true });
    expect(turn.note.startsWith('spend:')).toBe(false);
    // the preferences flow never reads forwarded words either: the question is untouched
    expect(openAsk(h, 'mem_crowley')).toEqual(asked);
    expect(savedPrefs(h, 'mem_crowley')).toBeUndefined();
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });
});

describe('T-322: anyone else\'s "spend" keeps its old behaviour', () => {
  // T-367 changed these three: a non-operator's "spend" is no longer the
  // preferences question's (it got `prefs:follow_up` and, live, was read as
  // their preferences); it gets the not-for-you line and the question stays open.
  it('a lead who is not the operator: the not-for-you line (T-367), no numbers', async () => {
    const h = build();
    const asked = askPrefs(h, 'mem_dean');
    const turn = await h.dm('h_dean', 'spend');
    expect(turn.note).toBe('spend:not_for_you');
    expect(texts(turn.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
    expect(openAsk(h, 'mem_dean')).toEqual(asked);
    // with no question open, still the not-for-you line
    const other = build();
    const plain = await other.dm('h_dean', 'spend');
    expect(plain.note).toBe('spend:not_for_you');
    expect(texts(plain.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
  });

  it('a member: same; "spend?" (operator-only form) goes on as a question, never numbers', async () => {
    const h = build();
    askPrefs(h, 'mem_chase');
    expect((await h.dm('h_chase', 'spend')).note).toBe('spend:not_for_you'); // T-367
    const q = await h.dm('h_chase', 'spend?');
    expect(q.note.startsWith('spend:')).toBe(false);
    expect(q.note.startsWith('prefs:')).toBe(false);
    for (const t of texts(q.outbound)) expect(t).not.toMatch(/\$\d/);
  });

  it('an operator who is a minor is refused as operator: the old path, no numbers', async () => {
    const h = build();
    const crowley = member(h, 'mem_crowley');
    h.runtime.stores.group.members.upsert({
      ...crowley,
      birthDate: '2010-01-01',
      ageBand: 'under18',
    });
    askPrefs(h, 'mem_crowley');
    const turn = await h.dm('h_crowley', 'spend');
    expect(turn.note.startsWith('spend:answer')).toBe(false);
    expect(turn.note).toBe('spend:not_for_you'); // T-367
    expect(texts(turn.outbound).join('\n')).not.toMatch(/\$\d/);
  });

  it('the pure check: only a spend form, only in a DM, only for someone who sees the numbers', () => {
    expect(isOperatorSpendDm({ text: 'spend', lane: 'dm', sees: true })).toBe(true);
    expect(isOperatorSpendDm({ text: 'spend?', lane: 'dm', sees: true })).toBe(true);
    expect(isOperatorSpendDm({ text: 'spend', lane: 'dm', sees: false })).toBe(false);
    expect(isOperatorSpendDm({ text: 'spend', lane: 'group', sees: true })).toBe(false);
    expect(isOperatorSpendDm({ text: 'i spend too much on food', lane: 'dm', sees: true })).toBe(
      false,
    );
    expect(isOperatorSpendDm({ text: 'seafood', lane: 'dm', sees: true })).toBe(false);
  });
});

describe('T-322: other DM questions stay open too', () => {
  it('a rename "call you Tmrw?" survives the operator\'s "spend"', async () => {
    const h = build({ runtime: { onboarding: true } });
    expect((await h.dm('h_crowley', 'call me tmrw')).note).toBe('rename:confirm');
    expect((await h.dm('h_crowley', 'spend')).note).toBe('spend:answer');
    expect((await h.dm('h_crowley', 'yes')).note).toBe('rename:done');
    expect(member(h, 'mem_crowley').displayName).toBe('Tmrw');
  });
});

describe('T-322: whole-message commands are not preference answers', () => {
  it.each([
    ['photos on', 'consent:photos:on:changed'],
    ['card import on', 'consent:cardImport:on:changed'],
    ['roast me', 'consent:roast:on:changed'],
    ['settings', 'settings:show'],
    ['balances', 'balances:mine'],
    ['no morning ideas', 'morning:ideas_unchanged'],
  ])('%s runs as with no question open, and the question stays open', async (cmd, note) => {
    const plain = build();
    const before = await plain.dm('h_chase', cmd);
    expect(before.note).toBe(note);
    const h = build();
    const asked = askPrefs(h, 'mem_chase');
    const turn = await h.dm('h_chase', cmd);
    expect(turn.note).toBe(note);
    expect(texts(turn.outbound)).toEqual(texts(before.outbound));
    expect(openAsk(h, 'mem_chase')).toEqual(asked);
    expect(savedPrefs(h, 'mem_chase')).toBeUndefined();
    expect((await h.dm('h_chase', 'tapas and the beach')).note).toBe('prefs:answered');
  });

  it('"photos off" with the question open really turns photos off', async () => {
    const h = build();
    expect((await h.dm('h_chase', 'photos on')).note).toBe('consent:photos:on:changed');
    askPrefs(h, 'mem_chase');
    const off = await h.dm('h_chase', 'photos off');
    expect(off.note).toBe('consent:photos:off:changed');
    expect(openAsk(h, 'mem_chase')).toBeDefined();
  });

  // r1 #1-#5: a lookalike the command path would not act on for this sender now stays an answer.
  const LOOKALIKES = [
    'budget',
    'budget friendly stuff',
    'family style',
    'no budget',
    'chill',
    'Chill.',
    'ok chill',
    'mornings at the beach',
    'morning at a cafe',
    'mornings for yoga',
    'quieter',
    "lily's photos on",
    'set the per person cap to lots',
  ];

  it.each(LOOKALIKES)(
    'a taste that only looks like a setting is still an answer: %s',
    async (taste) => {
      const h = build();
      askPrefs(h, 'mem_chase');
      const turn = await h.dm('h_chase', taste);
      expect(turn.note.startsWith('prefs:'), turn.note).toBe(true);
    },
  );

  it.each(['mornings at the beach', 'morning at a cafe', 'no budget', 'chill'])(
    '%s: saved as the preferences answer',
    async (taste) => {
      const h = build();
      askPrefs(h, 'mem_chase');
      expect((await h.dm('h_chase', taste)).note).toBe('prefs:answered');
      expect(savedPrefs(h, 'mem_chase')?.words).toEqual([taste]);
      expect(openAsk(h, 'mem_chase')).toBeUndefined();
    },
  );

  // The offline rules reader has no word for yoga, so it gets the one follow-up
  // (as before T-322); the point is that the morning-time command never takes it.
  it('"mornings for yoga" goes to the question, not the morning time', async () => {
    const h = build();
    askPrefs(h, 'mem_chase');
    const turn = await h.dm('h_chase', 'mornings for yoga');
    expect(turn.note).toBe('prefs:follow_up');
    expect(openAsk(h, 'mem_chase')?.status).toBe('followed_up');
    expect((await h.dm('h_chase', 'yoga, beaches and tapas')).note).toBe('prefs:answered');
  });

  it('"no budget" from a member answering the question leaves the trip budget alone', async () => {
    const h = build();
    const groupId = member(h, 'mem_chase').groupId;
    const tripBudget = () => h.runtime.stores.group.trips.current(groupId, h.clock.now())?.budget;
    expect(texts((await h.say('h_dean', '@trav budget 1500')).outbound)[0]).toMatch(/€1,500/);
    const before = tripBudget();
    expect(before).toBeDefined();
    askPrefs(h, 'mem_chase');
    const turn = await h.dm('h_chase', 'no budget');
    expect(turn.note).toBe('prefs:answered');
    expect(savedPrefs(h, 'mem_chase')?.words).toEqual(['no budget']);
    expect(tripBudget()).toEqual(before);
  });

  it.each([false, true])(
    '"chill" is a taste with roast mode %s: saved, roast mode unchanged',
    async (on) => {
      const h = build();
      const groups = h.runtime.stores.group.groups;
      const g = groups.get(member(h, 'mem_chase').groupId)!;
      groups.update({ ...g, settings: { ...g.settings, roastMode: on, allAdultsConfirmed: true } });
      askPrefs(h, 'mem_chase');
      const turn = await h.dm('h_chase', 'chill');
      expect(turn.note).toBe('prefs:answered');
      expect(savedPrefs(h, 'mem_chase')?.words).toEqual(['chill']);
      expect(groups.get(g.groupId)!.settings.roastMode).toBe(on);
    },
  );

  it('a named consent counts only for someone in the chat', async () => {
    const h = build();
    const members = h.runtime.stores.group.members.listByGroup(member(h, 'mem_chase').groupId);
    expect(isOwnCommand("lily's photos on", { members })).toBe(false);
    expect(isOwnCommand("lily's photos on")).toBe(false);
    expect(isOwnCommand("henry's photos on", { members })).toBe(true);
    expect(isOwnCommand("henry's photos on")).toBe(false);
  });

  it('isOwnCommand / isNotAnAnswer', () => {
    for (const t of [
      'photos off',
      '@trav card import off',
      'turn on email import',
      'stop roasting me',
      'roast mode on',
      'show settings',
      'budget 1500',
      'per person cap to 80',
      'balances',
      'who owes who',
      'no morning ideas',
      'morning ideas on',
    ]) {
      expect(isOwnCommand(t), t).toBe(true);
      expect(isNotAnAnswer(t), t).toBe(true);
    }
    for (const t of [
      'slow mornings, seafood, no museums',
      'budget',
      'budget friendly stuff',
      ...LOOKALIKES,
      'budget off',
      'beaches',
      'spend',
    ])
      expect(isOwnCommand(t), t).toBe(false);
  });
});

describe("T-367: nobody's spend ask is a trip preference", () => {
  const SPEND_FORMS = [
    'spend',
    'Spend.',
    '@trav spend',
    'spend?',
    'spend check',
    'spend report',
    'your budget',
    'your spend',
    'how much have you spent',
    'your api budget',
    'what do you cost to run',
  ];

  function makeMinor(h: H, id: string): void {
    h.runtime.stores.group.members.upsert({
      ...member(h, id),
      birthDate: '2011-03-01',
      ageBand: 'under18',
    });
  }

  const WHO = [
    ['a non-operator adult (Chase)', 'mem_chase', 'h_chase', false],
    ['a non-operator lead (Dean)', 'mem_dean', 'h_dean', false],
    ['a minor (Piotr)', 'mem_piotr', 'h_piotr', true],
  ] as const;

  for (const [label, id, handle, minor] of WHO) {
    it.each(SPEND_FORMS)(
      `${label}: %s gets what it gets with no question open, never numbers; the question stays open`,
      async (ask) => {
        const plain = build();
        if (minor) makeMinor(plain, id);
        const without = await plain.dm(handle, ask);
        const h = build();
        if (minor) makeMinor(h, id);
        const asked = askPrefs(h, id);
        const turn = await h.dm(handle, ask);
        expect(turn.note).toBe(without.note);
        expect(texts(turn.outbound)).toEqual(texts(without.outbound));
        expect(turn.note.startsWith('prefs:')).toBe(false);
        expect(turn.note).not.toBe('spend:answer');
        for (const t of texts(turn.outbound)) {
          expect(t).not.toMatch(/\$\d/);
          expect(t).not.toBe(PREFS_FOLLOW_UP_TEXT);
        }
        expect(savedPrefs(h, id)).toBeUndefined();
        expect(openAsk(h, id)).toEqual(asked);
        const answer = await h.dm(handle, 'slow mornings, seafood, no museums');
        expect(answer.note).toBe('prefs:answered');
        expect(JSON.stringify(savedPrefs(h, id))).not.toMatch(/spend|budget|cost/);
      },
    );
  }

  it.each(WHO)(
    '%s: the bare "spend" is the not-for-you line, with or without the question',
    async (_l, id, handle, minor) => {
      for (const open of [false, true]) {
        const h = build();
        if (minor) makeMinor(h, id);
        if (open) askPrefs(h, id);
        const turn = await h.dm(handle, 'spend');
        expect(turn.note).toBe('spend:not_for_you');
        expect(texts(turn.outbound)).toEqual([SPEND_NOT_FOR_YOU_TEXT]);
        expect(
          turn.outbound.map((o) => (o.to.kind === 'member' ? o.to.memberId : 'group')),
        ).toEqual([id]);
      }
    },
  );

  it('after the one follow-up: a non-operator\'s "spend" does not close the question', async () => {
    const h = build();
    const asked = askPrefs(h, 'mem_chase', 'followed_up');
    expect((await h.dm('h_chase', 'spend')).note).toBe('spend:not_for_you');
    expect(openAsk(h, 'mem_chase')).toEqual(asked);
    expect((await h.dm('h_chase', 'beaches and late dinners')).note).toBe('prefs:answered');
  });

  it('in the minutes after an answer, "spend" is not added to it', async () => {
    const h = build();
    askPrefs(h, 'mem_chase');
    expect((await h.dm('h_chase', 'tapas and the beach')).note).toBe('prefs:answered');
    const before = savedPrefs(h, 'mem_chase');
    const turn = await h.dm('h_chase', 'spend');
    expect(turn.note).toBe('spend:not_for_you');
    expect(savedPrefs(h, 'mem_chase')).toEqual(before);
  });

  it.each([false, true])(
    'the operator (Crowley), question open: %s: the numbers, question untouched (T-322 unchanged)',
    async (open) => {
      const h = build();
      const asked = open ? askPrefs(h, 'mem_crowley') : undefined;
      const turn = await h.dm('h_crowley', 'spend');
      expect(turn.note).toBe('spend:answer');
      expect(texts(turn.outbound)).toEqual([ANSWER]);
      expect(openAsk(h, 'mem_crowley')).toEqual(asked);
      expect(savedPrefs(h, 'mem_crowley')).toBeUndefined();
    },
  );

  it('isNotAnAnswer: every spend form; isOwnCommand unchanged', () => {
    for (const t of SPEND_FORMS) expect(isNotAnAnswer(t), t).toBe(true);
    expect(isOwnCommand('spend')).toBe(false);
    for (const t of ['seafood', 'spending time outdoors', 'i spend a lot on food, so cheap eats'])
      expect(isNotAnAnswer(t), t).toBe(false); // a taste that mentions spending is still an answer
  });
});
