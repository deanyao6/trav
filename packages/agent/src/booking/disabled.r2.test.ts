/**
 * T-227 r2 (D-058): the review's flaws.
 *
 *  #1 a debounce-merged burst ("yes" + "please", "do" + "it") or a forwarded
 *     "yes" never confirms Trav's "yes to confirm?" on a settings change (the
 *     auto-buy cap, the per-person cap, the trip currency, everyone's 18+),
 *     never confirms "@trav leave" with "delete" + "it", and never answers a
 *     newcomer's "are you 18 or over?". A decline still passes.
 *  #2 with bookings off, a message that states a price is an expense, never a
 *     booking ask: a dozen natural phrasings from a father and son.
 *  #3 / #4 with bookings off nothing Trav says mentions booking.
 *  #5 the asks the booking and ticket readers know get the honest line, and
 *     the offline "not sure" line never says "booked".
 *  #6 "@trav we booked it ourselves, €100" logs or asks a money question.
 */
import { describe, expect, it } from 'vitest';
import type { InboundMessage } from '@trav/adapters';
import type { OutboundMessage } from '@trav/core';
import { DEFAULT_AUTO_BUY_CAP_MINOR, isReaction, ledger } from '@trav/core';
import { BOOKINGS_OFF_TEXT, OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT } from '../approval/text.js';
import { BARCELONA } from '../compose.js';
import { GUEST_REFUSAL_BOOKINGS_OFF_TEXT, type TurnResult } from '../loop.js';
import { OFFLINE_NOT_SURE_TEXT } from '../model/client.js';
import { helloLines } from '../onboarding/text.js';
import * as OB from '../onboarding/text.js';
import { CONTACT_NOTE, CONTACT_NOTE_BOOKINGS_OFF, travContactCard } from '../onboarding/vcard.js';
import { renderAttendanceLine, renderRollCall } from '../roster/index.js';
import * as ST from '../settings/text.js';
import { GUESTS, harness, type Harness } from '../runtime.testkit.js';
import { isBookingAsk, statesPrice } from './disabled.js';

const G = BARCELONA.groupId;
const TRIP = BARCELONA.tripId;

function texts(t: TurnResult): string[] {
  return t.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
}

/** A member's burst as the relay's debounce delivers it: text joined by line breaks, 2+ ids. */
async function merged(
  h: Harness,
  from: string,
  parts: readonly string[],
  opts: { readonly lane?: 'dm'; readonly replyToMessageId?: string } = {},
): Promise<TurnResult> {
  const first = await h.channel.injectMessage({
    from,
    text: parts.join('\n'),
    ...(opts.lane !== undefined ? { lane: opts.lane } : {}),
    ...(opts.replyToMessageId !== undefined ? { replyToMessageId: opts.replyToMessageId } : {}),
  });
  const event: InboundMessage = {
    ...first,
    mergedMessageIds: parts.map((_, i) => `${first.messageId}_${String(i)}`),
  };
  return h.runtime.agent.handleInbound(event);
}

const policy = (h: Harness) => h.runtime.stores.group.groups.get(G)!.spendingPolicy;
const settingsOf = (h: Harness) => h.runtime.stores.group.groups.get(G)!.settings;

// ---------- #1 ----------

describe('#1 a merged burst never confirms a settings change', () => {
  it('"yes" + "yes" (no exact reply at all) confirms nothing either', async () => {
    const h = harness({ autoBuyCapMinor: DEFAULT_AUTO_BUY_CAP_MINOR });
    const before = policy(h).autoApproveCapMinor;
    await h.say('h_dean', '@trav set the auto-buy cap to €400');
    await merged(h, 'h_dean', ['yes', 'yes']);
    expect(policy(h).autoApproveCapMinor).toBe(before);
    expect(h.auditTypes()).not.toContain('policy.changed');
  });

  it.each([[['yes', 'please']], [['do', 'it']], [['yes', 'book it']]])(
    'auto-buy cap: %j asks for one clear yes and changes nothing; a single "yes" then applies it',
    async (parts) => {
      const h = harness({ autoBuyCapMinor: DEFAULT_AUTO_BUY_CAP_MINOR });
      const before = policy(h).autoApproveCapMinor;
      const ask = await h.say('h_dean', '@trav set the auto-buy cap to €400');
      expect(texts(ask)[0]).toMatch(
        /^change the auto-approve cap from .* to €400\? yes to confirm$/,
      );
      const burst = await merged(h, 'h_dean', parts);
      expect(burst.note).toBe('settings:confirm:merged');
      expect(texts(burst)).toEqual([ST.MERGED_CONFIRM_TEXT]);
      expect(policy(h).autoApproveCapMinor).toBe(before);
      expect(h.auditTypes()).not.toContain('policy.changed');
      // The question is still open: one clear "yes" confirms it.
      const yes = await h.say('h_dean', 'yes');
      expect(yes.note).toBe('settings:set:autoApproveCapMinor');
      expect(policy(h).autoApproveCapMinor).toBe(40000);
    },
  );

  it('a merged burst quote-replying the question is refused the same way', async () => {
    const h = harness();
    const ask = await h.say('h_dean', '@trav set the per-person cap to €200');
    const q = ask.outbound.find((o): o is OutboundMessage => !isReaction(o))!;
    h.clock.advanceMs(5 * 60 * 1000);
    const burst = await merged(h, 'h_dean', ['yes', 'please'], { replyToMessageId: q.id });
    expect(texts(burst)).toEqual([ST.MERGED_CONFIRM_TEXT]);
    expect(policy(h).perPersonAutoCapMinor).toBe(6000);
  });

  it('a forwarded "yes" never confirms either', async () => {
    const h = harness();
    await h.say('h_dean', '@trav set the per-person cap to €200');
    const fwd = await h.channel.injectMessage({ from: 'h_dean', text: 'yes' });
    const turn = await h.runtime.agent.handleInbound({ ...fwd, forwarded: true });
    expect(turn.note).toBe('settings:confirm:merged');
    expect(policy(h).perPersonAutoCapMinor).toBe(6000);
  });

  it('trip currency: a merged "yes" + "please" leaves EUR', async () => {
    const h = harness();
    await h.say('h_dean', '@trav set trip currency to USD');
    await merged(h, 'h_dean', ['yes', 'please']);
    expect(h.runtime.stores.group.trips.get(TRIP)!.currency).toBe('EUR');
    expect((await h.say('h_dean', 'yes')).note).toBe('settings:set:tripCurrency');
  });

  it('"everyone\'s 18+?": a merged "yes" + "please" turns nothing on (roast mode, the minors rules)', async () => {
    const h = harness();
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, allAdultsConfirmed: false },
    });
    const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
    const { birthDate: _b, ...noBirth } = crowley;
    h.runtime.stores.group.members.upsert({ ...noBirth, ageBand: 'unknown' });

    const ask = await h.say('h_dean', '@trav roast mode on');
    expect(texts(ask)).toEqual([ST.ROAST_AGE_QUESTION_TEXT]);
    const burst = await merged(h, 'h_dean', ['yes', 'please']);
    expect(texts(burst)).toEqual([ST.MERGED_CONFIRM_TEXT]);
    expect(settingsOf(h)).toMatchObject({ roastMode: false, allAdultsConfirmed: false });
    expect(h.auditTypes()).not.toContain('settings.changed');
    const yes = await h.say('h_dean', 'yes');
    expect(texts(yes)).toEqual([ST.ROAST_ON_TEXT]);
    expect(settingsOf(h)).toMatchObject({ roastMode: true, allAdultsConfirmed: true });
  });

  it('a merged decline still passes (it changes nothing)', async () => {
    const h = harness();
    await h.say('h_dean', '@trav set the per-person cap to €200');
    const no = await merged(h, 'h_dean', ['drop', 'it']);
    expect(texts(no)).toEqual([ST.CONFIRM_DECLINED_TEXT]);
    expect(policy(h).perPersonAutoCapMinor).toBe(6000);
  });

  it('"@trav leave": a merged "delete" + "it" deletes nothing; "delete it" on its own does', async () => {
    const h = harness({ runtime: { onboarding: true } });
    await h.say('h_dean', '@trav leave');
    const burst = await merged(h, 'h_dean', ['delete', 'it']);
    expect(burst.note).toBe('leave:merged');
    expect(texts(burst)).toEqual([OB.LEAVE_MERGED_TEXT]);
    expect(h.runtime.stores.group.groups.get(G)).toBeDefined();
    const fwd = await h.channel.injectMessage({ from: 'h_dean', text: 'delete it' });
    expect((await h.runtime.agent.handleInbound({ ...fwd, forwarded: true })).note).toBe(
      'leave:merged',
    );
    expect(h.runtime.stores.group.groups.get(G)).toBeDefined();
    const done = await h.say('h_dean', 'delete it');
    expect(done.note).toMatch(/^leave:done/);
    expect(h.runtime.stores.group.groups.get(G)).toBeUndefined();
  });

  it("a newcomer's age: a merged burst is asked again, never read as an answer", async () => {
    const h = harness({ runtime: { onboarding: true } });
    const PHONE = '+16175550199';
    await h.channel.injectMemberJoined({ participant: { handle: PHONE, displayName: PHONE } });
    await h.say(PHONE, 'hey all');
    await h.dm(PHONE, 'sam');
    const burst = await merged(h, PHONE, ['no', 'yes lol'], { lane: 'dm' });
    expect(burst.note).toBe('onboarding:age_merged');
    expect(texts(burst)).toEqual([OB.AGE_AGAIN_TEXT]);
    const row = h.runtime.stores.group.members.getBySenderId(G, PHONE)!;
    expect(row.onboarding).toBe('pending');
    expect((await h.dm(PHONE, 'yes')).note).toBe('onboarding:done:adult');
  });
});

// ---------- #2 ----------

const FATHER_AND_SON = [
  '@trav 120 for the rental car',
  '@trav €120 for the rental car, get it on the tab',
  '@trav dinner was 84',
  '@trav got the train tickets, 23 each',
  '@trav paid for the museum tickets €30',
  '@trav booked the fado show myself, 50 total',
  '@trav I grabbed the tram passes, €12',
  '@trav the hotel was 300, I put it on my card',
  '@trav 45 for the taxi from the airport',
  '@trav got us seats at the fado place, €60 for both',
  '@trav put the 18 for parking on the tab',
  '@trav lunch came to 36, split it',
  '@trav we booked it ourselves, €100',
] as const;

describe('#2 with bookings off, a stated price is an expense, never a booking ask', () => {
  it.each(FATHER_AND_SON)(
    '%s: logged or one money question, never the bookings-off line',
    async (t) => {
      const h = harness({ runtime: { bookings: 'off' } });
      const turn = await h.say('h_dean', t);
      expect(turn.note).toMatch(/^expense:(?:logged|clarify)/);
      expect(texts(turn)).not.toContain(BOOKINGS_OFF_TEXT);
      expect(texts(turn).join('\n')).not.toMatch(/not sure what you mean/);
    },
  );

  it.each(FATHER_AND_SON)('%s: reads the same with bookings on (control)', async (t) => {
    const off = harness({ runtime: { bookings: 'off' } });
    const on = harness();
    const a = await off.say('h_dean', t);
    const b = await on.say('h_dean', t);
    expect(a.note).toBe(b.note);
    expect(texts(a)).toEqual(texts(b));
  });

  it.each(FATHER_AND_SON)('%s: statesPrice, not a booking ask', (t) => {
    expect(statesPrice(t)).toBe(true);
    expect(isBookingAsk(t)).toBe(false);
  });

  it.each([
    '@trav get us 5 tickets, €20 each',
    '@trav book a table for 2 at 9, around €40 a head',
    '@trav get the 5 of us Razzmatazz tickets, Henry is sick',
    '@trav book a table for 6 at 9',
  ])('still a booking ask with a number in it: %s', (t) => {
    expect(isBookingAsk(t)).toBe(true);
  });
});

// ---------- #3 / #4 ----------

describe('#3 #4 with bookings off nothing says "book"', () => {
  it('the newcomer hello and the contact card say "plans, ideas and the tab"', async () => {
    expect(helloLines('lisbon', undefined, false)[0]).toBe(
      'hey, i\'m Trav. i handle plans, ideas and the tab in "lisbon".',
    );
    expect(helloLines('lisbon', undefined)[0]).toContain('plans, bookings and the tab');
    const card = travContactCard({ line: '+15555550100', bookings: 'off' });
    expect(card).toContain('plans\\, ideas and the tab');
    expect(card).not.toMatch(/book/i);
    expect(CONTACT_NOTE_BOOKINGS_OFF).not.toMatch(/book/i);
    expect(travContactCard({ line: '+15555550100' })).toContain(
      CONTACT_NOTE.split(',')[0]!.replace(/'/g, "'"),
    );

    const h = harness({ runtime: { onboarding: true, bookings: 'off' } });
    const PHONE = '+16175550199';
    await h.channel.injectMemberJoined({ participant: { handle: PHONE, displayName: PHONE } });
    const hello = await h.say(PHONE, 'hey all');
    expect(texts(hello)[0]).toContain('plans, ideas and the tab');
    expect(texts(hello).join('\n')).not.toMatch(/book/i);
  });

  it('roll call and a maybe never say "when i book"', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const maybe = await h.say('h_dean', '@trav henry is a maybe for tonight');
    expect(texts(maybe).join('\n')).not.toMatch(/book/);
    expect(texts(maybe).join('\n')).toMatch(/count them as out until they say/);
    const roll = await h.say('h_dean', "@trav who's in tonight?");
    expect(roll.note).toBe('roster:roll_call');
    expect(texts(roll).join('\n')).toMatch(/maybe: Henry \(counted as out for now\)/);
    expect(texts(roll).join('\n')).not.toMatch(/book/);
  });

  it('the renderers keep the booking wording with bookings on (control)', () => {
    const h = harness();
    const s = h.runtime.stores.group;
    const act = s.trips.getActivity(BARCELONA.razzmatazzActivityId)!;
    const members = s.members.listByGroup(G);
    const roster = {
      activityId: act.activityId,
      inMemberIds: ['mem_dean'],
      outMemberIds: [],
      maybeMemberIds: ['mem_henry'],
      asOf: h.clock.now(),
    };
    expect(renderRollCall(act, roster, members, 'Europe/Madrid', h.clock.now())).toMatch(
      /counts as out when i book/,
    );
    expect(renderAttendanceLine(act, roster, members, 'mem_henry', 'maybe')).toMatch(/when i book/);
    expect(
      renderAttendanceLine(act, roster, members, 'mem_henry', 'maybe', undefined, false),
    ).not.toMatch(/book/);
  });

  it('a guest who @s Trav gets the bookings-off guest line', async () => {
    const h = harness({ runtime: { bookings: 'off', onboarding: false } });
    const turn = await h.say(GUESTS[0].handle, '@trav can you add me');
    expect(texts(turn)).toEqual([GUEST_REFUSAL_BOOKINGS_OFF_TEXT]);
    expect(GUEST_REFUSAL_BOOKINGS_OFF_TEXT).not.toMatch(/book/);
  });
});

// ---------- #5 ----------

describe('#5 the readers the loop already has', () => {
  it.each([
    '@trav razzmatazz for the 5 of us',
    '@trav snag us 5 for razzmatazz tonight',
    '@trav sort tickets for the 6 of us for razzmatazz',
    '@trav can i get one too',
  ])('%s: the honest line, nothing held', async (t) => {
    const h = harness({ runtime: { bookings: 'off' } });
    const turn = await h.say('h_chase', t);
    expect(turn.note).toBe('bookings_off:ask');
    expect(texts(turn)).toEqual([BOOKINGS_OFF_TEXT]);
    expect(h.pending()).toEqual([]);
  });

  it('the offline not-sure line never says "booked"', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', '@trav hmm what about the thing from before');
    const said = texts(turn).join('\n');
    expect(said).not.toContain(OFFLINE_NOT_SURE_TEXT);
    expect(said).not.toMatch(/book/);
    if (turn.note === 'model:text')
      expect(texts(turn)).toEqual([OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT]);
  });
});

// ---------- #6 ----------

describe('#6 "@trav we booked it ourselves, €100"', () => {
  it('offline, splitting: one money question (who is in), then it is on the tab; never the generic fallback', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', '@trav we booked it ourselves, €100');
    expect(turn.note).toBe('expense:clarify:participants');
    const said = texts(turn).join('\n');
    expect(said).not.toContain(OFFLINE_NOT_SURE_TEXT);
    expect(said).not.toContain(OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT);
    expect(said).toMatch(/^who's in on the €100/);
    const answer = await h.say('h_dean', 'everyone');
    expect(answer.note).toBe('expense:logged:answer');
    expect(texts(answer)[0]).toMatch(/^logged: €100 .* on Dean, 6 ways/);
  });

  it('offline, one family pot (Dean and his dad): logged at once', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const trip = h.runtime.stores.group.trips.get(TRIP)!;
    h.runtime.stores.group.trips.update(ledger.withSplitStyle(trip, 'family'));
    const turn = await h.say('h_dean', '@trav we booked it ourselves, €100');
    expect(turn.note).toBe('expense:logged');
    expect(texts(turn)[0]).toMatch(/^logged: €100 .* on Dean · €100 so far/);
  });
});
