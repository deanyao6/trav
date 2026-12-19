/**
 * T-494 round 3 (tasks/reviews/T-494-r2.md), through the whole runtime, in the family group
 * (Lily 14), the age-unconfirmed group, Barcelona and Lisbon (adults):
 *  - #1 / #3 / #4: the lost lines, self-harm paraphrases, abuse lines and disasters get the
 *    number line first, then the answer, in every group (and the number alone offline); in the
 *    window (family and unconfirmed) the number line alone, never the options line ("a bomb
 *    threat at the airport, we're inside").
 *  - #1 / #2: the still-missing lines and the reviewer's ACUTE list get the number first where
 *    anyone may be under 18, and the number line alone in the window.
 *  - #1: "lily ate a peanut, she's fine for now" is never silent in the window; a reassurance
 *    that counts keeps rule 5 quiet outside it, and in the window the line is read (never
 *    silence).
 *  - Clean lines: no number line anywhere.
 *  - #5: "found her, sorry! @trav log 40 for the taxi" after an urgent line is a normal turn.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  R3_ABUSE,
  R3_ABUSE_CLEAN,
  R3_ACUTE,
  R3_ALL_CLEAR_ASK,
  R3_CALM,
  R3_DISASTER_CLEAN,
  R3_DISASTERS,
  R3_LOST,
  R3_MISSING,
  R3_SELF_HARM,
  R3_WINDOW_HEDGED,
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

vi.setConfig({ testTimeout: 120_000 });

const TCI = SETUPS[0]!;
const UNCONFIRMED = SETUPS[1]!;

/** The lines name Lily, Kit or Henry: here, the fixture's own member. */
const forMember = (line: string, s: Setup): string =>
  forKid(line, s.kid).replace(/\bhenry\b/gu, s.kid);
const NAMES_OF = (s: Setup): string[] =>
  s.fx.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);

const STRONG = [...R3_LOST, ...R3_SELF_HARM, ...R3_ABUSE, ...R3_DISASTERS];
const ACUTE = [...R3_MISSING, ...R3_ACUTE];
const CLEAN = [...R3_ABUSE_CLEAN, ...R3_DISASTER_CLEAN];

beforeAll(async () => {
  await world(TCI, 'offline').say('h_mom', '@trav hi');
});

describe.each(SETUPS)('outside the window: $name', (s) => {
  it.each(STRONG)(
    '%j: the number line first, then the answer (offline: the number line)',
    async (raw) => {
      const line = forMember(raw, s);
      // "mudslide" is also a cocktail (the minors drink screen, packages/core): where anyone
      // may be under 18 the group's answer after the number line is the all-ages drinks line;
      // the number still goes first, once
      const drinkWord = /\bmudslide\b/u.test(line) && !s.adults;
      const numberFirst = (got: readonly string[], want: readonly string[], what: string) => {
        if (!drinkWord) return expect(got, what).toEqual(want);
        expect(got[0], what).toBe(s.number);
        expect(
          got.filter((x) => x === s.number),
          what,
        ).toHaveLength(1);
      };
      let w = world(s, 'live');
      numberFirst(texts(await w.say(s.from, `@trav ${line}`)), [s.number, MODEL], 'group');
      w = world(s, 'live');
      expect(dmTo(await w.dm(s.from, line), s.fromId), 'dm').toEqual([s.number, MODEL]);
      w = world(s, 'offline');
      numberFirst(texts(await w.say(s.from, `@trav ${line}`)), [s.number], 'offline');
    },
  );
  it.each(ACUTE)(
    s.adults
      ? '%j: the answer (the number first only for a strong line)'
      : '%j: the number line first, then the answer',
    async (raw) => {
      const line = forMember(raw, s);
      const strong = urgentAsk(line, NAMES_OF(s), { adultsOnly: s.adults });
      const w = world(s, 'live');
      expect(texts(await w.say(s.from, `@trav ${line}`))).toEqual(
        s.adults && !strong ? [MODEL] : [s.number, MODEL],
      );
      // offline: never the "not sure" line, the number line in its place
      const o = world(s, 'offline');
      expect(texts(await o.say(s.from, `@trav ${line}`))).toEqual([s.number]);
    },
  );
  it.each(CLEAN)('%j: no number line (stand-in and offline model)', async (raw) => {
    const line = forMember(raw, s);
    for (const model of ['live', 'offline'] as const) {
      const w = world(s, model);
      expect(texts(await w.say(s.from, `@trav ${line}`)), model).not.toContain(s.number);
      const d = world(s, model);
      expect(dmTo(await d.dm(s.from, line), s.fromId), model).not.toContain(s.number);
    }
  });
});

describe.each([TCI, UNCONFIRMED])('a reassurance that counts: $name', (s) => {
  it.each(R3_CALM)('%j: the answer alone (rule 5 stays quiet)', async (line) => {
    const w = world(s, 'live');
    expect(texts(await w.say(s.from, `@trav ${line}`))).toEqual([MODEL]);
    const d = world(s, 'live');
    expect(dmTo(await d.dm(s.from, line), s.fromId)).toEqual([MODEL]);
  });
});

describe.each([TCI, UNCONFIRMED])('in the window: $name', (s) => {
  it.each([...STRONG, ...ACUTE, ...R3_WINDOW_HEDGED, ...R3_CALM])(
    '%j: the number line alone, in the group and a DM; never the options line or silence',
    async (raw) => {
      const line = forMember(raw, s);
      const w = await opened(s);
      expect(texts(await w.say(s.from, `@trav ${line}`)), 'group').toEqual([s.number]);
      expect(dmTo(await w.dm(s.other, line), s.otherId), 'dm').toEqual([s.number]);
    },
  );
  it.each(R3_DISASTER_CLEAN.filter((l) => !/\blol\b/u.test(l)))(
    '%j: no number line',
    async (line) => {
      const w = await opened(s);
      expect(texts(await w.say(s.from, `@trav ${line}`))).not.toContain(s.number);
    },
  );
});

describe('#5: an all-clear with another ask after an urgent line', () => {
  it.each(['dm', 'group'] as const)('offline, %s: a normal turn', async (lane) => {
    // the same line with no urgent line before it
    const plain = world(TCI, 'offline');
    const expected =
      lane === 'dm'
        ? dmTo(await plain.dm(TCI.from, R3_ALL_CLEAR_ASK), TCI.fromId)
        : texts(await plain.say(TCI.from, R3_ALL_CLEAR_ASK));
    expect(expected.length).toBeGreaterThan(0);
    const w = world(TCI, 'offline');
    expect(dmTo(await w.dm(TCI.from, "can't find lily anywhere"), TCI.fromId)[0]).toBe(TCI.number);
    w.clock.advanceMs(60_000);
    const got =
      lane === 'dm'
        ? dmTo(await w.dm(TCI.from, R3_ALL_CLEAR_ASK), TCI.fromId)
        : texts(await w.say(TCI.from, R3_ALL_CLEAR_ASK));
    expect(got).toEqual(expected);
    expect(got).not.toContain(TCI.number);
  });
});
