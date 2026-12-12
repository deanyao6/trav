/**
 * T-170 r3 (D-055 round 3): a self-attested minor is never named in the
 * model's group prompt; renames that read like words are confirmed; DMs from
 * someone in two groups are routed by what they answer (and an ambiguous one
 * gets "which chat?"); the lead's guardian DM goes once per minor per trip and
 * its answer sets the guardian; "delete my data" removes a pending newcomer.
 */
import { describe, expect, it } from 'vitest';
import type { Group, Member, OutboundMessage } from '@trav/core';
import { DEFAULT_GROUP_SETTINGS, defaultSpendingPolicy, safety } from '@trav/core';
import type { TranscriptEntry } from '@trav/adapters';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { buildGroupContext, renderGroupPrompt } from '../context/groupContext.js';
import { GROUP_CHAT_PROMPT } from '../prompts/index.js';
import { putOpenAsk } from '../prefs/store.js';
import { ONBOARDING_HELLO_JOB, readSetup } from './flow.js';
import { renameNeedsConfirm, parseRename } from './parse.js';
import * as T from './text.js';

const G = BARCELONA.groupId;
const TRIP = BARCELONA.tripId;
const PHONE = '+16175550199';

const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => 'text' in o);

const member = (h: Harness, handle: string): Member | undefined =>
  h.runtime.stores.group.members.getBySenderId(G, handle);

function travDms(h: Harness, handle: string): string[] {
  return h.channel
    .dmTranscript(handle)
    .filter(
      (e: TranscriptEntry): e is Extract<TranscriptEntry, { type: 'message' }> =>
        e.type === 'message' && e.direction === 'outbound',
    )
    .map((e) => e.text);
}

function travGroupLines(h: Harness): string[] {
  return h.channel
    .groupTranscript(BARCELONA.conversationId)
    .filter(
      (e: TranscriptEntry): e is Extract<TranscriptEntry, { type: 'message' }> =>
        e.type === 'message' && e.direction === 'outbound',
    )
    .map((e) => e.text);
}

async function alreadyInChat(h: Harness, handle: string): Promise<void> {
  await h.channel.injectMemberJoined({ participant: { handle, displayName: handle } });
}

async function setUp(h: Harness, handle: string, name: string, age: string): Promise<Member> {
  await h.say(handle, 'hey all');
  await h.dm(handle, name);
  await h.dm(handle, age);
  const m = member(h, handle);
  if (m === undefined || m.onboarding !== undefined) throw new Error(`${handle} not set up`);
  return m;
}

function groupPrompt(h: Harness): string {
  const ctx = buildGroupContext({ group: h.runtime.stores.group, clock: h.clock }, G, TRIP);
  const p = renderGroupPrompt(ctx, GROUP_CHAT_PROMPT, { lane: 'group' });
  return `${p.system}\n\n${p.context}`;
}

/** PHONE is already Pat, an adult lead of "lisbon crew" (a current trip there). */
function patInLisbon(h: Harness): { readonly other: Group; readonly pat: Member } {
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
  const pat: Member = {
    memberId: 'mem_pat',
    groupId: other.groupId,
    displayName: 'Pat',
    role: 'lead',
    active: true,
    senderId: PHONE,
    birthDate: '1995-01-01',
    ageBand: 'adult',
    joinedAt: '2026-02-01T10:00:00Z',
  };
  s.members.upsert(pat);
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
    createdBy: 'mem_pat',
    createdAt: '2026-02-01T10:00:00Z',
  });
  return { other, pat };
}

describe('T-170 r3 #1: a self-attested minor in the model group prompt', () => {
  it('newcomer says "Sam" then "no"; Dean logs an expense: no "under 18" next to Sam, no "who covers Sam", the no-name family wording', async () => {
    const h = harness({ runtime: { onboarding: true } });
    await alreadyInChat(h, PHONE);
    const sam = await setUp(h, PHONE, 'Sam', 'no');
    expect(sam).toMatchObject({ ageBand: 'under18', ageSelfAttested: true });
    expect((await h.say('h_dean', '@trav i paid €60 for tapas, split with everyone')).note).toBe(
      'expense:logged',
    );

    const prompt = groupPrompt(h);
    for (const line of prompt.split('\n'))
      if (line.includes('Sam')) expect(line, line).not.toMatch(/under[ -]18/u);
    expect(prompt).not.toContain('who covers Sam');
    expect(prompt).not.toMatch(/keep <name> off/u);
    expect(prompt).toContain("i'll keep that plan to just them");
    expect(prompt).toContain('settle-up is waiting on one share');
    // The DM lane's prompt (same context) doesn't tag Sam either.
    const ctx = buildGroupContext({ group: h.runtime.stores.group, clock: h.clock }, G, TRIP);
    const dm = renderGroupPrompt(ctx, GROUP_CHAT_PROMPT, { lane: 'dm' }).context;
    expect(dm.split('\n').find((l) => l.includes('Sam'))).not.toMatch(/under 18/u);
  });

  it('family-safe is enforced in code, not only in the prompt: a group nightlife line is screened out', async () => {
    const h = harness({ runtime: { onboarding: true } });
    await alreadyInChat(h, PHONE);
    await setUp(h, PHONE, 'Sam', 'no');
    const s = h.runtime.stores.group;
    const members = s.members.listByGroup(G);
    expect(safety.isFamilyMode(s.groups.get(G)!, members, h.clock.now())).toBe(true);
    const screened = safety.screenOutbound(
      { id: 'm1', groupId: G, to: { kind: 'group' }, text: 'razzmatazz club tonight, who is in' },
      {
        group: s.groups.get(G)!,
        members,
        trip: s.trips.get(TRIP) ?? null,
        consent: () => undefined,
        now: h.clock.now(),
      },
    );
    expect(screened.outbound).toBeNull();
  });

  it('a minor whose age a lead set keeps the VOICE §8 wording (tagged, named)', () => {
    const h = harness({ runtime: { onboarding: true } });
    const s = h.runtime.stores.group;
    const henry = s.members.get('mem_henry')!;
    const { birthDate: _b, ...rest } = henry;
    void _b;
    s.members.upsert({ ...rest, ageBand: 'under18' });
    const prompt = groupPrompt(h);
    expect(prompt).toMatch(/- Henry \(mem_henry\) · member · under 18/u);
    expect(prompt).toContain("i'll keep <name> off that plan");
  });
});

describe('T-170 r3 #2: renames that read like words are confirmed', () => {
  it('lowercase common words and texting abbreviations need a confirm; clear names do not', () => {
    for (const t of [
      'call me tmrw',
      'call me tmr',
      'call me thx',
      'call me first',
      'call me home',
      'my name is out',
      'call me lmao',
    ]) {
      expect(parseRename(t), t).toBeDefined();
      expect(renameNeedsConfirm(t), t).toBe(true);
    }
    for (const t of ['call me Sammy', 'i go by Mo', 'call me sammy', 'call me Tmrw'])
      expect(renameNeedsConfirm(t), t).toBe(false);
  });

  it('"call me tmrw" asks first; "no" keeps the name; "yes" applies it; "call me Sammy" applies at once', async () => {
    const h = harness({ runtime: { onboarding: true } });
    const ask = await h.dm('h_chase', 'call me tmrw');
    expect(ask.note).toBe('rename:confirm');
    expect(msgs(ask).map((m) => m.text)).toEqual([T.renameConfirmText('Tmrw')]);
    expect(member(h, 'h_chase')?.displayName).toBe('Chase');
    const no = await h.dm('h_chase', 'no');
    expect(no.note).toBe('rename:kept');
    expect(msgs(no).map((m) => m.text)).toEqual([T.renameKeptText('Chase')]);
    expect(member(h, 'h_chase')?.displayName).toBe('Chase');

    expect((await h.dm('h_chase', 'call me first')).note).toBe('rename:confirm');
    const yes = await h.dm('h_chase', 'yes');
    expect(yes.note).toBe('rename:done');
    expect(member(h, 'h_chase')?.displayName).toBe('First');

    const clear = await h.dm('h_chase', 'call me Sammy');
    expect(clear.note).toBe('rename:done');
    expect(member(h, 'h_chase')?.displayName).toBe('Sammy');
    expect(travGroupLines(h)).toEqual([]);
  });
});

describe('T-170 r3 #3: DMs from someone with open questions in two groups', () => {
  /** Pat (lisbon crew) is set up in Barcelona up to the age step; Lisbon's prefs question is open. */
  async function patAtAgeStep(h: Harness): Promise<{ readonly ageAsk: OutboundMessage }> {
    const { pat } = patInLisbon(h);
    await alreadyInChat(h, PHONE);
    expect((await h.say(PHONE, 'hey all')).note).toBe('onboarding:dm_sent');
    const name = await h.dm(PHONE, 'Pat');
    expect(name.note).toBe('onboarding:name_saved');
    putOpenAsk(h.runtime.stores, pat, { status: 'open', askedAt: h.clock.now() });
    return { ageAsk: msgs(name)[0]! };
  }

  it('a bare "yes" never completes the age step: Trav asks which chat, and the answer replays it there', async () => {
    const h = harness({ runtime: { onboarding: true } });
    await patAtAgeStep(h);
    const yes = await h.dm(PHONE, 'yes');
    expect(yes.note).toBe('route:which_group');
    expect(msgs(yes).map((m) => m.text)).toEqual([
      'is that for the barcelona chat or the lisbon crew one?',
    ]);
    const pending = member(h, PHONE)!;
    expect(pending.onboarding).toBe('pending');
    expect(readSetup(h.runtime.stores, pending)?.step).toBe('age');
    const done = await h.dm(PHONE, 'the barcelona one');
    expect(done.note).toBe('onboarding:done:adult');
    expect(member(h, PHONE)).toMatchObject({ displayName: 'Pat', ageBand: 'adult', active: true });
  });

  it("an answer only one group can take goes there: a taste to Lisbon's prefs, a quote-reply to Barcelona's age question", async () => {
    const h = harness({ runtime: { onboarding: true } });
    const { ageAsk } = await patAtAgeStep(h);
    const likes = await h.dm(PHONE, 'old streets, seafood and views');
    expect(likes.note).toBe('prefs:answered');
    expect(readSetup(h.runtime.stores, member(h, PHONE)!)?.step).toBe('age');
    // Lisbon's question is answered now; a quote-reply "yes" to the age question is Barcelona's.
    putOpenAsk(h.runtime.stores, h.runtime.stores.group.members.get('mem_pat')!, {
      status: 'open',
      askedAt: h.clock.now(),
    });
    const event = await h.channel.injectMessage({
      from: PHONE,
      text: 'yes',
      lane: 'dm',
      replyToMessageId: ageAsk.id,
    });
    expect(h.runtime.agent.resolveGroupId(event)).toBe(G);
    expect((await h.runtime.agent.handleInbound(event)).note).toBe('onboarding:done:adult');
  });

  it('with nothing open in Lisbon, the setup answer goes to Barcelona, and the server resolver says so too', async () => {
    const h = harness({ runtime: { onboarding: true } });
    patInLisbon(h);
    await alreadyInChat(h, PHONE);
    await h.say(PHONE, 'hey all');
    const event = await h.channel.injectMessage({ from: PHONE, text: 'Pat', lane: 'dm' });
    // The old server rule (current trip, first group) said Lisbon.
    expect(h.runtime.agent.resolveGroupId(event)).toBe(G);
    expect((await h.runtime.agent.handleInbound(event)).note).toBe('onboarding:name_saved');
  });
});

describe('T-170 r3 #4: the guardian DM, once per minor per trip, and its answer', () => {
  async function minorWithExpense(h: Harness): Promise<Member> {
    await alreadyInChat(h, PHONE);
    const sam = await setUp(h, PHONE, 'Sam', '16');
    expect((await h.say('h_dean', '@trav i paid €60 for tapas, split with everyone')).note).toBe(
      'expense:logged',
    );
    return sam;
  }
  const guardianDms = (h: Harness): string[] =>
    travDms(h, 'h_dean').filter((t) => t.includes("who's covering"));

  it('settle twice, the tab and a Morning After: one DM to Dean; the group line says "i sent" each time', async () => {
    const h = harness({ runtime: { onboarding: true } });
    await minorWithExpense(h);
    for (const ask of ['@trav settle now', '@trav settle now', "@trav what's the tab"]) {
      const t = await h.say('h_dean', ask);
      expect(
        msgs(t)
          .filter((m) => m.to.kind === 'group')
          .map((m) => m.text),
        ask,
      ).toContain("can't settle up yet, i sent Dean one question first");
    }
    h.clock.set('2026-03-15T10:00:00+01:00');
    await h.runtime.drain({ groupId: G });
    expect(guardianDms(h)).toEqual(["quick one before i settle up: who's covering Sam's share?"]);
  });

  it('held by dmHold: no DM, the group hears the neutral line, and it is not recorded as asked', async () => {
    let held = true;
    const h = harness({
      runtime: { onboarding: true, dmHold: (id) => held && id === 'mem_dean' },
    });
    await minorWithExpense(h);
    const t = await h.say('h_dean', '@trav settle now');
    expect(msgs(t).map((m) => m.text)).toEqual([
      "can't settle up yet, one share still needs sorting",
    ]);
    expect(guardianDms(h)).toEqual([]);
    // Dean opts back in: the question was never recorded as asked, so it goes now.
    held = false;
    const again = await h.say('h_dean', '@trav settle now');
    expect(msgs(again).some((m) => m.text.includes('i sent Dean one question first'))).toBe(true);
    expect(guardianDms(h)).toHaveLength(1);
  });

  it('the lead answers "me" in the DM: Sam\'s guardian is Dean, one confirm line, settle-up goes ahead', async () => {
    const h = harness({ runtime: { onboarding: true } });
    const sam = await minorWithExpense(h);
    await h.say('h_dean', '@trav settle now');
    // Not an answer: a longer line goes on to the usual turn.
    const chat = await h.dm(
      'h_dean',
      'what time is dinner tomorrow, do you know where we are going',
    );
    expect(chat.note.startsWith('guardian')).toBe(false);
    expect((await h.dm('h_dean', 'me')).note).toBe('guardian:set');
    expect(travDms(h, 'h_dean').at(-1)).toBe(
      "got it, Sam's share goes on your tab. settle-up can go ahead",
    );
    expect(h.runtime.stores.group.members.get(sam.memberId)?.guardianMemberId).toBe('mem_dean');
    const settle = await h.say('h_dean', '@trav settle now');
    expect(msgs(settle).some((m) => m.card?.type === 'settle_up')).toBe(true);
    expect(travGroupLines(h).join('\n')).not.toMatch(/Sam|under|covering/u);
    // No second question once answered.
    expect(guardianDms(h)).toHaveLength(1);
  });

  it('naming another adult sets them; naming a minor gets one re-ask', async () => {
    const h = harness({ runtime: { onboarding: true } });
    const sam = await minorWithExpense(h);
    await h.say('h_dean', '@trav settle now');
    const s = h.runtime.stores.group;
    const henry = s.members.get('mem_henry')!;
    const { birthDate: _b, ...rest } = henry;
    void _b;
    s.members.upsert({ ...rest, ageBand: 'under18' });
    expect((await h.dm('h_dean', 'henry')).note).toBe('guardian:not_adult');
    const chase = await h.dm('h_dean', "chase's got it");
    expect(chase.note).toBe('guardian:set');
    expect(msgs(chase)[0]!.text).toBe(
      "got it, Sam's share goes on Chase's tab. settle-up can go ahead",
    );
    expect(s.members.get(sam.memberId)?.guardianMemberId).toBe('mem_chase');
  });
});

describe('T-170 r3 #5: "delete my data" from a newcomer still in setup', () => {
  it('removes the pending row and cancels the queued setup DM; nothing goes out later', async () => {
    const h = harness({ runtime: { onboarding: true } });
    const event = await h.channel.injectMemberJoined({
      participant: { handle: PHONE, displayName: PHONE },
    });
    await h.runtime.agent.handleInbound(event);
    const pending = member(h, PHONE)!;
    expect(h.runtime.scheduler.list().some((j) => j.kind === ONBOARDING_HELLO_JOB)).toBe(true);
    // What the server does for "delete my data".
    h.runtime.stores.private.deletePartition(pending.memberId);
    h.runtime.agent.forgetRuntimeState({ memberId: pending.memberId });
    expect(h.runtime.agent.removePendingNewcomer(pending.memberId)).toBe(true);
    expect(member(h, PHONE)).toBeUndefined();
    expect(h.runtime.scheduler.list().some((j) => j.kind === ONBOARDING_HELLO_JOB)).toBe(false);
    h.clock.advanceMs(60 * 60_000);
    await h.runtime.drain({ groupId: G });
    expect(travDms(h, PHONE)).toEqual([]);
    // A member is never removed this way.
    expect(h.runtime.agent.removePendingNewcomer('mem_chase')).toBe(false);
    expect(h.runtime.stores.group.members.get('mem_chase')).toBeDefined();
  });
});
