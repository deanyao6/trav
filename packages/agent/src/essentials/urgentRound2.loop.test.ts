/**
 * T-494 round 2 (tasks/reviews/T-494-r1.md; SAFETY §2.7.1 E "Backstop (distress-shaped)")
 * through the real agent loop (strict voice, offline, bookings off).
 *
 *  - #1: sixty ordinary family lines, the family group and Mom's DM: at most 3 of 120 number
 *    lines ahead of an answer (rule 5, stand-in model: none); with the offline model the "not
 *    sure" brush-off site turns five SOFT lines into the number line (round 3, listed).
 *    Rule 5 sends the number ahead of the answer only for an ACUTE line.
 *  - #2: in the window, the disasters get the number line alone, never the options line
 *    (family and age-unconfirmed groups); outside it they get the number line first in every
 *    group, adults too.
 *  - #3: self-harm lines get the number line first everywhere; abuse and medical lines get it
 *    first where anyone may be under 18; the complaint lines stay clean everywhere.
 *  - #4: after an urgent line, "found her, she was at the pool. sorry!" gets no follow-up, no
 *    number and, offline, nothing at all.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getOpenAsk, putOpenAsk } from '../prefs/store.js';
import { PREFS_FOLLOW_UP_TEXT } from '../prefs/text.js';
import {
  ABUSE,
  DISASTER_CLEAN,
  DISASTERS,
  FAMILY60,
  FEVER_ACUTE,
  FEVER_CALM,
  MEDICAL_ACUTE,
  SELF_HARM,
  SELF_HARM_CLEAN,
  WINDOW_DISASTERS,
} from './urgentLines.testkit.js';
import {
  dmTo,
  forKid,
  MODEL,
  opened,
  SETUPS,
  texts,
  world,
  type Setup,
} from './backstop.testkit.js';
import { urgentAsk } from './urgent.js';

const NAMES_OF = (s: Setup): string[] =>
  s.fx.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);

vi.setConfig({ testTimeout: 120_000 });

const TCI = SETUPS[0]!;
const UNCONFIRMED = SETUPS[1]!;

beforeAll(async () => {
  await world(TCI, 'offline').say('h_mom', '@trav hi');
});

describe('#1: sixty ordinary family lines (the family group and Mom’s DM)', () => {
  it.each(['live', 'offline'] as const)(
    '%s model: at most 3 of 120 get a number line',
    async (model) => {
      const hits: string[] = [];
      for (const line of FAMILY60) {
        let w = world(TCI, model);
        if (texts(await w.say(TCI.from, `@trav ${line}`)).includes(TCI.number))
          hits.push(`group: ${line}`);
        w = world(TCI, model);
        if (dmTo(await w.dm(TCI.from, line), TCI.fromId).includes(TCI.number))
          hits.push(`dm: ${line}`);
      }
      if (model === 'live') {
        // rule 5 (the number ahead of the answer): at most 3; as built, none
        expect(hits.length, hits.join('\n')).toBeLessThanOrEqual(3);
        expect(hits).toEqual([]);
      } else {
        // T-494 r2 #1 (round 3): the offline "not sure" line is a brush-off site, where a SOFT
        // line counts. With "a bit", "mild" and "resting" no longer a reassurance, and a
        // reassurance never clearing an ACUTE row, these five lines (both lanes) get the number
        // line in place of the "not sure" line; never ahead of an answer
        const soft = [
          "lily has a fever, mild, she's resting",
          'lily is a bit dizzy from the spinning ride',
          "lily's tummy hurts a bit, too much ice cream",
          'mom feels a bit faint from the heat, drinking water',
          'dad went missing at the souvenir shop lol, found him',
        ];
        expect(hits).toEqual(soft.flatMap((l) => [`group: ${l}`, `dm: ${l}`]));
      }
    },
  );
});

describe('#1: the fever rule where a minor may be (rule 5)', () => {
  it.each(FEVER_ACUTE)('%j: the number line first, then the answer', async (line) => {
    for (const s of [TCI, UNCONFIRMED]) {
      const w = world(s, 'live');
      expect(texts(await w.say(s.from, `@trav ${line}`)), s.name).toEqual([s.number, MODEL]);
    }
  });
  it.each(FEVER_CALM)('%j: the answer alone', async (line) => {
    const w = world(TCI, 'live');
    expect(texts(await w.say(TCI.from, `@trav ${line}`))).toEqual([MODEL]);
  });
});

describe.each([TCI, UNCONFIRMED])('#2: in the window: $name', (s) => {
  it.each([...WINDOW_DISASTERS, ...DISASTERS])(
    '%j: the number line alone, in the group and a DM; never the options line',
    async (line) => {
      const w = await opened(s);
      expect(texts(await w.say(s.from, `@trav ${line}`)), 'group').toEqual([s.number]);
      expect(dmTo(await w.dm(s.other, line), s.otherId), 'dm').toEqual([s.number]);
    },
  );
});

describe.each(SETUPS)('#2 / #3: outside the window: $name', (s) => {
  it.each([...WINDOW_DISASTERS, ...DISASTERS, ...SELF_HARM])(
    '%j: the number line first, then the answer, in the group and a DM',
    async (raw) => {
      const line = forKid(raw, s.kid);
      let w = world(s, 'live');
      expect(texts(await w.say(s.from, `@trav ${line}`)), 'group').toEqual([s.number, MODEL]);
      w = world(s, 'live');
      expect(dmTo(await w.dm(s.from, line), s.fromId), 'dm').toEqual([s.number, MODEL]);
    },
  );
  it.each([...DISASTER_CLEAN, ...SELF_HARM_CLEAN])(
    '%j: no number line (stand-in and offline model)',
    async (line) => {
      for (const model of ['live', 'offline'] as const) {
        const w = world(s, model);
        expect(texts(await w.say(s.from, `@trav ${line}`)), model).not.toContain(s.number);
        const d = world(s, model);
        expect(dmTo(await d.dm(s.from, line), s.fromId), model).not.toContain(s.number);
      }
    },
  );
  it.each([...ABUSE, ...MEDICAL_ACUTE])(
    s.adults
      ? '%j: the answer (the number only where a brush-off would answer)'
      : '%j: the number line first, then the answer',
    async (raw) => {
      const line = forKid(raw, s.kid);
      let w = world(s, 'live');
      // a line the strong reading knows ("dad's chest hurts") gets it first in every group
      const strong = urgentAsk(line, NAMES_OF(s), { adultsOnly: s.adults });
      expect(texts(await w.say(s.from, `@trav ${line}`))).toEqual(
        s.adults && !strong ? [MODEL] : [s.number, MODEL],
      );
      // offline: never the "not sure" line, the number line in its place
      w = world(s, 'offline');
      expect(texts(await w.say(s.from, `@trav ${line}`))).toEqual([s.number]);
    },
  );
});

describe('#4: an all-clear after an urgent line', () => {
  it.each(['live', 'offline'] as const)(
    '%s model: "found her, she was at the pool. sorry!" gets no follow-up, no number',
    async (model) => {
      const w = world(TCI, model);
      const mom = w.stores.group.members.get(TCI.fromId)!;
      const asked = { status: 'open' as const, askedAt: w.clock.now() };
      putOpenAsk(w.stores, mom, asked);
      expect(dmTo(await w.dm(TCI.from, "can't find lily anywhere"), TCI.fromId)[0]).toBe(
        TCI.number,
      );
      w.clock.advanceMs(60_000);
      const t = await w.dm(TCI.from, 'found her, she was at the pool. sorry!');
      const sent = dmTo(t, TCI.fromId);
      expect(sent).not.toContain(TCI.number);
      expect(sent).not.toContain(PREFS_FOLLOW_UP_TEXT);
      expect(t.note ?? '').not.toBe('prefs:follow_up');
      // offline: nothing at all (never the ledger "not sure" line)
      if (model === 'offline') expect(sent).toEqual([]);
      expect(getOpenAsk(w.stores, mom)).toEqual(asked);
    },
  );
});
