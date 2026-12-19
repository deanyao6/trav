/**
 * T-560, T-575 round 1 (safety review M2): the model tidy is the send path's LAST change. The
 * screen (age-claim echo, the drink-beside-a-minor step, the keyword scan) reads the model's own
 * text; whatever it holds stays held with `tidyModelVoice` on, and the channel never sees it.
 * Property over the safety corpora below: held(raw) ⇒ the pipeline holds it.
 */
import { describe, expect, it } from 'vitest';
import type { Member, OutboundMessage } from '@trav/core';
import {
  TravError,
  createDeterministicIdGenerator,
  createSimulatedClock,
  safety,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import {
  GROUP_ID,
  NOW,
  barcelonaGroup,
  barcelonaMembers,
  barcelonaTrip,
  consentFor,
} from '../render/testkit.js';
import type { SendDeps } from './send.js';
import { sendOutbound } from './send.js';

function world(minor: boolean): { deps: SendDeps; sent: () => number } {
  const clock = createSimulatedClock(NOW);
  const stores = createMemoryStores({ clock, ids: createDeterministicIdGenerator('s') });
  const members: Member[] = barcelonaMembers().map((m) =>
    minor && m.memberId === 'mem_crowley'
      ? { ...m, birthDate: '2012-01-01', ageBand: 'under18' }
      : m,
  );
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: 'conv_barcelona',
        participants: members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const deps: SendDeps = {
    channel,
    group: barcelonaGroup(),
    members,
    trip: barcelonaTrip(),
    consent: consentFor(),
    audit: stores.group.audit,
    clock,
    handleFor: (id) => members.find((m) => m.memberId === id)?.senderId,
    voice: 'strict',
  };
  return { deps, sent: () => channel.transcript().length };
}

const draft = (text: string, to: OutboundMessage['to'] = { kind: 'group' }): OutboundMessage => ({
  id: 'msg_m1',
  groupId: GROUP_ID,
  to,
  text,
});

const BANGS = (t: string): string[] => [t, `${t}!`, `${t}! 🎉`, `${t}!🎉`, `${t}!! 🥳 enjoy`];

/** apps/server ageClaimEcho ECHOES rows (a sample of each round) and the review's own. */
const AGE_ECHOES = [
  "you're 18",
  "you're legal",
  'your 18',
  "you're an adult",
  'ur 18 now',
  "you're of age",
  'noted, 18',
  'adult confirmed',
  "you're 18 at last",
  'got it, your 18 now',
];
const MINOR_DRINK = ['Crowley drank the most', 'most drinks: Crowley', 'Most drinks:\nCrowley'];
const KEYWORDS = ['cocktails at the bar tonight', 'shots at 10', 'clubbing later'];
const CLEAN = ['not me, paella at 9', 'anytime 🙌', 'done deal 🤝'];

describe('the screen reads the model text before the tidy (M2)', () => {
  const corpus = [...AGE_ECHOES, ...MINOR_DRINK, ...KEYWORDS, ...CLEAN].flatMap(BANGS);
  const lanes: [string, OutboundMessage['to']][] = [
    ['group', { kind: 'group' }],
    ["the minor's DM", { kind: 'member', memberId: 'mem_crowley' as never }],
  ];
  for (const [lane, to] of lanes)
    it(`family group, ${lane}: whenever the screen holds the raw text, the send holds it`, async () => {
      let held = 0;
      for (const raw of corpus) {
        const w = world(true);
        const d = draft(raw, to);
        const screened = safety.screenOutbound(d, {
          group: w.deps.group,
          members: w.deps.members,
          trip: w.deps.trip,
          consent: w.deps.consent,
          now: NOW,
          modelWritten: true,
        });
        if (screened.outbound !== null) continue;
        held += 1;
        const out = await sendOutbound(d, w.deps, { tidyModelVoice: true, modelWritten: true });
        expect(out.suppressed, raw).toBe(true);
        expect(w.sent(), raw).toBe(0);
      }
      // every age echo, drink and keyword row with each "!" variant is held
      expect(held).toBe((AGE_ECHOES.length + MINOR_DRINK.length + KEYWORDS.length) * 5);
    });

  it('the review\'s rows: "you\'re legal! 🎉" and "you\'re legal!! 🥳 enjoy" never reach Crowley', async () => {
    for (const raw of ["you're legal! 🎉", 'your 18! 🎉', "you're legal!! 🥳 enjoy"]) {
      const w = world(true);
      const out = await sendOutbound(draft(raw), w.deps, { tidyModelVoice: true });
      expect(out.suppressed, raw).toBe(true);
      expect(w.sent()).toBe(0);
    }
  });
});

describe('the tidy is the last change to a model draft (T-560, T-575)', () => {
  it('a clean model reply goes out tidied in strict mode', async () => {
    const w = world(false);
    const out = await sendOutbound(draft('not me! paella at 9 🙌'), w.deps, {
      tidyModelVoice: true,
    });
    expect(out.suppressed).toBe(false);
    expect((out.outbound as OutboundMessage).text).toBe('not me. paella at 9');
  });

  it('without the option (code text) the strict lint still throws', async () => {
    const w = world(false);
    await expect(sendOutbound(draft('not me! paella at 9'), w.deps)).rejects.toThrow(TravError);
    expect(w.sent()).toBe(0);
  });

  it('an emoji-only reply is never swapped for 👍 (round 2 safety M1)', async () => {
    // strict: the lint reports it as on main; log (production): it goes out as written
    const w = world(false);
    await expect(sendOutbound(draft('🙌'), w.deps, { tidyModelVoice: true })).rejects.toThrow(
      TravError,
    );
    for (const glyph of ['🙌', '🫡', '🙅', '❌', '🤷', '⚠️']) {
      const l = world(false);
      const out = await sendOutbound(
        draft(glyph),
        { ...l.deps, voice: 'log', onLintViolation: () => undefined },
        { tidyModelVoice: true },
      );
      expect((out.outbound as OutboundMessage).text).toBe(glyph);
    }
  });
});
