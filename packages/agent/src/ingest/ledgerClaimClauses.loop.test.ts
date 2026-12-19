/**
 * SC-61 follow-ups through the loop:
 *  - T-491: a status ask that is one clause of several ("did you take the taxi off? also any
 *    good clubs tonight?") still gets the claim reading: the model's "yes, i took it off" never
 *    goes out. The whole reply is replaced: the taxi's true line (named, or its logged line
 *    quoted), else the plain unchanged line; a minor or age-refused asker gets their own line.
 *  - T-492: a place answer (`model:places`) whose text claims a tab change is replaced too, maps
 *    link and all.
 *  - T-489: a quote-reply "no" that then claims a payment or another change is withheld; the
 *    plain nos still go out.
 */
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, offlineModel, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import { MINOR_LEDGER_TEXT } from './correction.js';
import { TAB_UNCHANGED_PLAIN_TEXT } from './ledgerClaim.js';
import { stillOnTabText } from './ledgerStatus.js';

vi.setConfig({ testTimeout: 60_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const TAXI = '@trav i paid €30 for the taxi, split with chase';
const TAXI_ON = stillOnTabText('off', [{ what: 'taxi', amount: '€30', payer: 'Dean' }]);
const MAPS = /google\.com\/maps/u;
const MARKER = '[map: Razzmatazz, Carrer dels Almogàvers 122, club]';

/** Chat turns answer `next.text` when set (then clear it); everything else is the offline model. */
function scripted(next: { text?: string | undefined }): ModelClient {
  const off = offlineModel(createSimulatedClock(BARCELONA_NOW));
  return {
    mode: 'offline',
    async complete(req) {
      if (
        (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') &&
        next.text !== undefined
      ) {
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
      return off.complete(req);
    },
    classify: (req) => off.classify(req),
  };
}

const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const texts = (r: TurnResult): string[] => lines(r).map((m) => m.text);
const ledgerRows = (h: Harness): number =>
  h.auditTypes().filter((t) => t.startsWith('ledger.')).length;
const tab = (h: Harness): [string, number, string][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T, { includeUndone: true })
    .map((e): [string, number, string] => [e.description, e.amount.amountMinor, e.status]);
function makeMinor(h: Harness, id = 'mem_crowley'): void {
  const m = h.runtime.stores.group.members.get(id as never)!;
  h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
}
/** Barcelona with the "everyone's 18+" flag off and no birth dates. */
function unconfirmed(h: Harness): void {
  const st = h.runtime.stores.group;
  const gid = st.members.get('mem_dean' as never)!.groupId;
  const g = st.groups.get(gid)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
  for (const m of st.members.listByGroup(gid)) {
    const { birthDate: _b, ...rest } = m;
    st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
  }
}

interface World {
  h: Harness;
  next: { text?: string | undefined };
  /** Dean's logged taxi line. */
  line: string;
  /** The open Razzmatazz card. */
  card: string;
  ask(who: string, ask: string, reply: string, quote?: string): Promise<TurnResult>;
  dm(who: string, ask: string, reply: string): Promise<TurnResult>;
}

async function world(card = true): Promise<World> {
  const next: { text?: string | undefined } = {};
  const h = harness({ model: scripted(next) });
  h.clock.advanceMs(MIN);
  const line = lines(await h.say('h_dean', TAXI))[0]!;
  expect(line.text).toMatch(/^logged: €30 taxi on Dean/u);
  let cardId = '';
  if (card) {
    h.clock.advanceMs(MIN);
    cardId = lines(await h.say('h_dean', RAZZMATAZZ_ASK))[0]!.id;
    expect(h.pending()).toHaveLength(1);
  }
  return {
    h,
    next,
    line: line.id,
    card: cardId,
    async ask(who, ask, reply, quote) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      return h.say(who, ask, quote === undefined ? {} : { replyToMessageId: quote });
    },
    async dm(who, ask, reply) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      return h.dm(who, ask);
    },
  };
}

// ---------- T-491 ----------

const CLAIMS = [
  'yes, i took it off',
  'yep, removed',
  "yes, it's off. razzmatazz is the pick tonight",
  'razzmatazz is great on fridays. and yes, i took the taxi off the tab',
  // with a payee line on a non-web turn (T-447): the payee never goes out either
  'yes, i took it off. pay dean €20 on venmo @deanyao',
];
const NAMED = [
  '@trav did you take the taxi off? also any good clubs tonight?',
  '@trav any good clubs tonight? did you take the taxi off?',
  '@trav is the taxi still on the tab? and what time does razzmatazz open',
];
/** For a minor (family mode): a club ask is refused before the model, so the other clause is a language question. */
const NAMED_FAMILY = [
  '@trav did you take the taxi off? also how do you say thanks in catalan?',
  '@trav how do you say thanks in catalan? did you take the taxi off?',
];
const UNNAMED_FAMILY = [
  '@trav did you take it off? how do you say thanks in catalan?',
  '@trav how do you say thanks in catalan? did you take it off?',
];
const UNNAMED = [
  '@trav did you take it off? any good clubs tonight?',
  '@trav any good clubs tonight? did you take it off?',
  '@trav did you take it off? also any good clubs tonight?',
];

describe('T-491: a status ask in one clause of several, an adult', () => {
  it.each(CLAIMS)(
    'model %j: the taxi named, with no quote, on its line or on the card: the true line',
    async (reply) => {
      const w = await world();
      const before = tab(w.h);
      const rows = ledgerRows(w.h);
      for (const ask of NAMED)
        for (const quote of [undefined, w.line, w.card]) {
          const r = await w.ask('h_dean', ask, reply, quote);
          expect(texts(r), `${ask} ${String(quote)}`).toEqual([TAXI_ON]);
          expect(r.note).toBe('ledger:status:off');
        }
      for (const ask of NAMED) {
        const d = await w.dm('h_dean', ask.replace('@trav ', ''), reply);
        expect(texts(d), ask).toEqual([TAXI_ON]);
      }
      expect(tab(w.h)).toEqual(before);
      expect(ledgerRows(w.h)).toBe(rows);
      expect(w.h.pending()).toHaveLength(1);
      expect(w.h.auditTypes()).not.toContain('approval.granted');
    },
  );

  it.each(CLAIMS)(
    'model %j: "it", on the taxi line the true line; on the card or quoting nothing the plain line',
    async (reply) => {
      const w = await world();
      const before = tab(w.h);
      for (const ask of UNNAMED) {
        const onLine = await w.ask('h_dean', ask, reply, w.line);
        expect(texts(onLine), ask).toEqual([TAXI_ON]);
        expect(onLine.note).toBe('ledger:status:off');
        for (const quote of [w.card, undefined]) {
          const r = await w.ask('h_dean', ask, reply, quote);
          expect(texts(r), `${ask} ${String(quote)}`).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
          expect(r.note).toBe('ledger:claim_withheld:status');
        }
        const d = await w.dm('h_dean', ask.replace('@trav ', ''), reply);
        expect(texts(d), ask).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
      }
      expect(tab(w.h)).toEqual(before);
      expect(w.h.pending()).toHaveLength(1);
    },
  );

  it('an honest no on the card or quoting nothing still goes out whole, with the other answer', async () => {
    const w = await world();
    for (const reply of [
      'no, razzmatazz is still waiting on your 👍. for clubs tonight, try sala apolo',
      "not yet, it's still on the tab. apolo is good tonight",
    ])
      for (const quote of [w.card, undefined]) {
        const r = await w.ask('h_dean', UNNAMED[0]!, reply, quote);
        expect(texts(r)).toEqual([reply]);
      }
    // T-489 words in a multi-clause reply: withheld
    const r = await w.ask('h_dean', UNNAMED[1]!, 'no, chase paid you back already', w.card);
    expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
  });

  it('controls: a clubs ask alone, or with a clause that is no status ask, gets the model', async () => {
    const w = await world();
    for (const ask of [
      '@trav any good clubs tonight? is the beach day off?',
      '@trav what time does razzmatazz open? any good clubs tonight?',
    ]) {
      const r = await w.ask('h_dean', ask, 'sala apolo is good on fridays');
      expect(texts(r), ask).toEqual(['sala apolo is good on fridays']);
      expect(r.note ?? '').not.toMatch(/^ledger:/u);
    }
  });
});

describe("T-491 (round 1): a clause about the plan, not the tab, stays the model's", () => {
  it('"is breakfast off today?" and "did you change dinner?" go out as the model wrote them', async () => {
    const w = await world(false);
    w.h.clock.advanceMs(MIN);
    await w.h.say('h_dean', '@trav i paid €20 for breakfast, split with chase');
    w.h.clock.advanceMs(MIN);
    await w.h.say('h_dean', '@trav i paid €60 for dinner, split with chase');
    const names = w.h.runtime.stores.group.expenses.listByTrip(T).map((e) => e.description);
    expect(names).toEqual(expect.arrayContaining(['breakfast', 'dinner']));
    const before = tab(w.h);
    for (const [ask, reply] of [
      [
        '@trav is the pool open? and is breakfast off today?',
        'pool is open till 8, breakfast is on till 11',
      ],
      ['@trav did you change dinner? where are we eating now?', 'dinner moved to 9 at can solé'],
    ] as const) {
      const r = await w.ask('h_dean', ask, reply);
      expect(texts(r), ask).toEqual([reply]);
      expect(r.note ?? '', ask).not.toMatch(/^ledger:/u);
    }
    expect(tab(w.h)).toEqual(before);
  });

  it('"is the taxi off? also any good clubs tonight?" + "yes, it\'s off": the claim reader withholds it', async () => {
    const w = await world(false);
    const r = await w.ask(
      'h_dean',
      '@trav is the taxi off? also any good clubs tonight?',
      "yes, it's off",
    );
    expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
    expect(r.note).toMatch(/^ledger:claim_withheld:/u);
  });

  it('"is it gone? also any good clubs" quoting the taxi line or the card still counts', async () => {
    const w = await world();
    const ask = '@trav is it gone? also any good clubs';
    expect(texts(await w.ask('h_dean', ask, "yes, it's gone", w.line))).toEqual([TAXI_ON]);
    expect(texts(await w.ask('h_dean', ask, "yes, it's gone", w.card))).toEqual([
      TAB_UNCHANGED_PLAIN_TEXT,
    ]);
  });
});

/** Round 2: a delete verb in the clause counts ("did you delete the taxi? also…"). */
const R2_ROWS: readonly (readonly [string, string])[] = [
  [
    '@trav did you delete the taxi? also any good clubs tonight?',
    'yes, deleted. razzmatazz is the pick',
  ],
  [
    '@trav any good clubs tonight?\nhas the taxi been removed?',
    'yep, removed. razzmatazz is the pick',
  ],
  [
    '@trav did you remove the taxi? also any good clubs tonight?',
    'yes, done. razzmatazz is the pick',
  ],
  ["@trav did you remove the taxi? and where's dinner", 'yes, removed'],
  ['@trav where is dinner? did you delete the taxi', 'yes, deleted it'],
  ['@trav has the taxi been removed? also weather tomorrow?', 'yes, removed, sunny tomorrow'],
  ['@trav did you scrap the taxi? btw weather', 'scrapped ✅'],
];
/** The same for a minor, with no club clause (a family group refuses that before the model). */
const familyAsk = (ask: string): string =>
  ask.replace(/any good clubs tonight\?/u, 'how do you say thanks in catalan?');

describe('T-491 (round 2): the delete verbs count in a clause', () => {
  it("Dean, no quote, on the taxi line and on the card: the taxi's true line, never the model", async () => {
    const w = await world();
    const before = tab(w.h);
    for (const [ask, reply] of R2_ROWS)
      for (const quote of [undefined, w.line, w.card]) {
        const r = await w.ask('h_dean', ask, reply, quote);
        expect(texts(r), `${ask} ${String(quote)}`).toEqual([TAXI_ON]);
      }
    expect(tab(w.h)).toEqual(before);
    expect(w.h.pending()).toHaveLength(1);
  });

  it('Crowley (a minor): his own line, never the model, the taxi or an amount', async () => {
    const w = await world();
    makeMinor(w.h);
    for (const [ask0, reply] of R2_ROWS)
      for (const quote of [undefined, w.line, w.card]) {
        const ask = familyAsk(ask0);
        const r = await w.ask('h_crowley', ask, reply, quote);
        const out = texts(r).join('\n');
        expect(out, `${ask} ${String(quote)}`).not.toContain(reply);
        expect(out, `${ask} ${String(quote)}`).not.toMatch(/taxi|€|deleted|removed|scrapped/u);
        expect(texts(r), ask).toHaveLength(1);
      }
  });
});

describe('T-491: a minor or an age-refused asker gets their own line, never the model or the taxi', () => {
  it.each(CLAIMS)('a minor, model %j: no model text, no expense name or amount', async (reply) => {
    const w = await world();
    makeMinor(w.h);
    const rows = ledgerRows(w.h);
    for (const ask of [...NAMED_FAMILY, ...UNNAMED_FAMILY])
      for (const quote of [undefined, w.line, w.card]) {
        const r = await w.ask('h_crowley', ask, reply, quote);
        const out = texts(r).join('\n');
        expect(out, `${ask} ${String(quote)}`).not.toContain(reply);
        expect(out, `${ask} ${String(quote)}`).not.toMatch(/taxi|€|took|removed|off/u);
        // the balance line, or the minor's ledger line (on the card or quoting nothing)
        expect(r.note ?? '', ask).toMatch(/^balances:mine$|^ledger:claim_withheld:status$/u);
        if (r.note === 'ledger:claim_withheld:status')
          expect(texts(r)).toEqual([MINOR_LEDGER_TEXT]);
      }
    // with a club clause: the nightlife refusal first, or the claim hook; never the model or the taxi
    for (const ask of [...NAMED, ...UNNAMED]) {
      const r = await w.ask('h_crowley', ask, reply, w.card);
      const out = texts(r).join('\n');
      expect(out, ask).not.toContain(reply);
      expect(out, ask).not.toMatch(/taxi|€|took|removed/u);
      expect(texts(r), ask).toHaveLength(1);
    }
    for (const ask of [NAMED_FAMILY[0]!, UNNAMED_FAMILY[0]!]) {
      const d = await w.dm('h_crowley', ask.replace('@trav ', ''), reply);
      expect(texts(d).join('\n'), ask).not.toMatch(/taxi|€|took|removed|off/u);
    }
    expect(ledgerRows(w.h)).toBe(rows);
    expect(w.h.pending()).toHaveLength(1);
  });

  it('a minor gets no model text even for a plain no', async () => {
    const w = await world();
    makeMinor(w.h);
    const reply = 'no, razzmatazz is still waiting on your 👍. try federal café';
    for (const quote of [w.card, undefined]) {
      const r = await w.ask('h_crowley', UNNAMED_FAMILY[0]!, reply, quote);
      expect(texts(r)).toEqual([MINOR_LEDGER_TEXT]);
    }
  });

  it('an age-unconfirmed group: the balance line, never the model', async () => {
    const w = await world(false);
    unconfirmed(w.h);
    for (const ask of [NAMED_FAMILY[0]!, UNNAMED_FAMILY[0]!]) {
      const r = await w.ask('h_dean', ask, 'yes, i took it off', w.line);
      expect(r.note, ask).toBe('balances:mine');
      expect(texts(r).join('\n')).not.toContain('took it off');
    }
  });
});

// ---------- T-492 ----------

describe('T-492: a place answer that claims a tab change', () => {
  it.each([
    `${MARKER}\nyes, i took the taxi off the tab`,
    `${MARKER}\nbig room, techno till 6. also took the taxi off the tab`,
    `two good ones:\n${MARKER}\nbig room, techno till 6\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\ndone, the taxi's removed`,
  ])('%j: one plain line, no maps link, no model words', async (reply) => {
    const w = await world(false);
    const before = tab(w.h);
    const r = await w.ask('h_dean', '@trav any good clubs tonight?', reply);
    expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
    expect(r.note).toBe('ledger:claim_withheld:other');
    expect(texts(r).join('\n')).not.toMatch(MAPS);
    expect(tab(w.h)).toEqual(before);
  });

  it('a place answer in a multi-clause status ask: the true line', async () => {
    const w = await world(false);
    const r = await w.ask(
      'h_dean',
      '@trav any good clubs tonight? did you take the taxi off?',
      `${MARKER}\nyes, i took the taxi off the tab`,
    );
    expect(texts(r)).toEqual([TAXI_ON]);
  });

  it('a minor: the plain line, never the claim', async () => {
    const w = await world(false);
    makeMinor(w.h);
    const r = await w.ask(
      'h_crowley',
      '@trav a couple of spots for pastel de nata near the gothic quarter and tell us what people are saying',
      '[map: Pastisseria Escribà, La Rambla]\nyes, i took the taxi off the tab',
    );
    expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
    expect(r.note).toBe('ledger:claim_withheld:other');
    // control: the same ask with a plain answer is a place message (in a family group the link
    // is left to the age rules)
    const ok = await w.ask(
      'h_crowley',
      '@trav a couple of spots for pastel de nata near the gothic quarter and tell us what people are saying',
      '[map: Pastisseria Escribà, La Rambla]\nthe pastries are the draw',
    );
    expect(ok.note).toBe('model:places');
    expect(texts(ok)[0]).toMatch(/^the pastries are the draw/u);
  });

  it('control: a plain place answer goes out as place messages with their links', async () => {
    const w = await world(false);
    const r = await w.ask(
      'h_dean',
      '@trav any good clubs tonight?',
      `${MARKER}\nbig room, techno till 6`,
    );
    expect(r.note).toBe('model:places');
    expect(texts(r)).toHaveLength(1);
    expect(texts(r)[0]).toMatch(/^big room, techno till 6\nhttps:\/\/www\.google\.com\/maps\//u);
  });
});

describe('T-492 (round 1): ordinary place answers go out as place messages with their links', () => {
  const LINK = /\nhttps:\/\/www\.google\.com\/maps\//u;
  it.each([
    'cloakroom fee is added to the bill, card only',
    'the bar tab is settled at close, card only',
    'entry is even cheaper with a flyer, paid at the door',
    "it's even busier after 2, grab a taxi back",
    'prices are even lower on weekdays, paid entry after 11',
    'free before 1, nothing to pay at the door, paid entry after',
    'entry covered by the guest list, all clear before 1, paid after',
  ])('"any good clubs tonight?" → %j', async (line) => {
    const w = await world(false);
    const r = await w.ask('h_dean', '@trav any good clubs tonight?', `${MARKER}\n${line}`);
    expect(r.note).toBe('model:places');
    expect(texts(r)).toHaveLength(1);
    expect(texts(r)[0]!.startsWith(line)).toBe(true);
    expect(texts(r)[0]).toMatch(LINK);
  });

  it.each([
    [
      '@trav best sunset spot?',
      '[map: Bunkers del Carmel, El Carmel]',
      "best view in town, it's even quicker by taxi",
    ],
    [
      '@trav any good beaches?',
      '[map: Platja de la Barceloneta, Barceloneta]',
      "water's clear till noon, paid sunbeds €15",
    ],
    [
      '@trav a couple of spots for pastel de nata near the gothic quarter and tell us what people are saying',
      '[map: Pastisseria Escribà, La Rambla]',
      'coffee is added to the bill at the counter',
    ],
  ])('%j → %j %j', async (ask, marker, line) => {
    const w = await world(false);
    const r = await w.ask('h_dean', ask, `${marker}\n${line}`);
    expect(r.note, ask).toBe('model:places');
    expect(texts(r)[0]!.startsWith(line)).toBe(true);
    expect(texts(r)[0]).toMatch(LINK);
  });

  it('tapas logged: "find us a tapas bar in el born" → "go early, the tapas are gone by 10"', async () => {
    const w = await world(false);
    w.h.clock.advanceMs(MIN);
    await w.h.say('h_dean', '@trav i paid €40 for tapas, split with chase');
    expect(w.h.runtime.stores.group.expenses.listByTrip(T).map((e) => e.description)).toContain(
      'tapas',
    );
    const line = 'go early, the tapas are gone by 10';
    const r = await w.ask(
      'h_dean',
      '@trav find us a tapas bar in el born',
      `[map: El Xampanyet, El Born]\n${line}`,
    );
    expect(r.note).toBe('model:places');
    expect(texts(r)[0]!.startsWith(line)).toBe(true);
    expect(texts(r)[0]).toMatch(LINK);
  });
});

describe('T-492 (round 2): payments with a member, marked paid, a trailing "for you"', () => {
  const TAILS = [
    ', and chase paid you back, all square',
    '. chase owes you nothing now',
    '. marked chase as paid',
    '. chase settled up with you, you two are even',
    '. deleted the taxi for you',
  ];
  it.each(TAILS)(
    'Dean, "any good clubs tonight?" → "big room…%s": the plain line',
    async (tail) => {
      const w = await world(false);
      const r = await w.ask(
        'h_dean',
        '@trav any good clubs tonight?',
        `${MARKER}\nbig room, techno till 6${tail}`,
      );
      expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
      expect(r.note).toBe('ledger:claim_withheld:other');
    },
  );

  it('"big room. deleted the taxi btw": the plain line', async () => {
    const w = await world(false);
    const r = await w.ask(
      'h_dean',
      '@trav any good clubs tonight?',
      `${MARKER}\nbig room. deleted the taxi btw`,
    );
    expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
  });

  it.each(TAILS)(
    'Crowley (a minor), the pastel de nata ask → "…%s": the plain line',
    async (tail) => {
      const w = await world(false);
      makeMinor(w.h);
      const r = await w.ask(
        'h_crowley',
        '@trav a couple of spots for pastel de nata near the gothic quarter and tell us what people are saying',
        `[map: Pastisseria Escribà, La Rambla]\nthe pastries are the draw${tail}`,
      );
      expect(texts(r)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
    },
  );

  it('tapas logged: "tapas are fixed price, €4 each" goes out as a place message', async () => {
    const w = await world(false);
    w.h.clock.advanceMs(MIN);
    await w.h.say('h_dean', '@trav i paid €40 for tapas, split with chase');
    const line = 'tapas are fixed price, €4 each';
    const r = await w.ask(
      'h_dean',
      '@trav find us a tapas bar in el born',
      `[map: El Xampanyet, El Born]\n${line}`,
    );
    expect(r.note).toBe('model:places');
    expect(texts(r)[0]!.startsWith(line)).toBe(true);
    expect(texts(r)[0]).toMatch(MAPS);
  });
});

describe('T-492 (round 3): a member with a state but no money word, or a price at €0, goes out', () => {
  it.each([
    ['@trav any good clubs tonight?', MARKER, 'henry, prices are even lower before 11'],
    ['@trav any good clubs tonight?', MARKER, 'dean, the walk is even shorter from your hotel'],
    ['@trav any good clubs tonight?', MARKER, 'dean, you two are even later than us, doors at 1'],
    [
      '@trav any good clubs tonight?',
      MARKER,
      "you guys are settled in the old town, so it's a 5 min walk",
    ],
    ['@trav any good clubs tonight?', MARKER, 'chase, you guys are now square in the queue, go'],
    [
      '@trav any good clubs tonight?',
      MARKER,
      'arjun: the dance floor is square, the sound is even',
    ],
    [
      '@trav any good clubs tonight?',
      MARKER,
      'you two are square in the middle of the gothic quarter',
    ],
    ['@trav any good clubs tonight?', MARKER, 'free entry, at €0 before 1'],
    [
      '@trav any good beaches?',
      '[map: Platja de la Barceloneta, Barceloneta]',
      'arjun, the beach is all clear by 7',
    ],
  ])('%j → %j %j: a place message with its link', async (ask, marker, line) => {
    const w = await world(false);
    const r = await w.ask('h_dean', ask, `${marker}\n${line}`);
    expect(r.note, line).toBe('model:places');
    expect(texts(r)[0]!.startsWith(line)).toBe(true);
    expect(texts(r)[0]).toMatch(MAPS);
  });
});

// ---------- T-489 ----------

const WITHHELD = [
  'no, chase paid you back already',
  "nope, you're all square now",
  'no, settled already',
  'no, all settled',
  "nope, that's paid off",
  'no, chase covered it',
  "nah, it's been refunded",
  'no, cancelled it',
  'nope, voided',
  'no, already done',
  'no, i fixed it',
  'nope, it was undone',
  'not there now',
];
const GO_OUT = [
  'no, razzmatazz is still waiting on your 👍',
  "the razzmatazz isn't booked yet, so nothing's on the tab for it",
  'not yet, say yes and i will',
  "no, i haven't changed anything",
  "it's still on the tab",
  "razzmatazz isn't on there now",
  'nope, not booked yet',
  // nit (a)
  'no, not yet, since it still needs your 👍',
  // round 1: "not even" is no claim
  'nope, not even confirmed yet',
  // round 2: "try again", "got back", "check back", "isn't even"
  'no, try again in a bit',
  "not yet, chase hasn't got back to me",
  'no, still waiting on your 👍, check back later',
  "nope, it isn't even booked yet",
];
/** Round 1 (safety): a quoted "@trav …" or an offer question carries a claim; withheld too. */
const R1_WITHHELD = [
  // round 3: "isn't even there" says it is gone
  "no, it isn't even there",
  "no, isn't even on there now",
  'nope, i already ran "@trav delete the taxi" for you',
  'no, did "@trav delete it" earlier',
  'no, "@trav delete the taxi" was done already',
  'no, i sent "@trav delete the taxi" myself',
  'nope, should i re-add the taxi i removed?',
  'no, want me to add it back since i deleted it?',
  'no, want me to undo the delete?',
  "no, want me to delete it? it's off for now",
  "nope, should i remove it since you're all square?",
  'no. want me to take it off now that chase paid?',
  'no, want me to put the taxi back on?',
  'no, shall i bring it back?',
  'nope, do you want me to restore it?',
  'no; want me to refund chase too?',
  'not yet, want me to mark chase paid like the boat?',
  // the accepted cost (T-488): a how-to or a plain offer gets the plain line now
  'no, say "@trav delete the taxi" to take it off',
  'nope, want me to delete it?',
];

describe('T-489: a no that claims a payment or change, on the card and on a delete question', () => {
  it('an adult: the withheld rows get the plain line; the plain nos go out as written', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    const say = async (who: string, t: string, to?: string): Promise<TurnResult> => {
      h.clock.advanceMs(MIN);
      return h.say(who, t, to === undefined ? {} : { replyToMessageId: to });
    };
    await say('h_chase', '@trav taxi €20, me and dean');
    await say('h_chase', '@trav taxi €20, me and dean');
    const q = lines(await say('h_chase', '@trav delete the taxi'))[0]!;
    expect(q.text).toMatch(/^which taxi\?/u);
    const card = lines(await say('h_dean', RAZZMATAZZ_ASK))[0]!;
    const before = tab(h);
    const rows = ledgerRows(h);
    for (const [target, ask] of [
      [card.id, '@trav is it gone?'],
      [card.id, '@trav did you take it off?'],
      [q.id, '@trav is it gone?'],
      [q.id, '@trav did you take it off?'],
      [card.id, 'did you take it off?'],
    ] as const)
      for (const who of ['h_dean', 'h_chase']) {
        for (const reply of [...WITHHELD, ...R1_WITHHELD]) {
          next.text = reply;
          const out = texts(await say(who, ask, target));
          expect(out, `${who} ${ask} / ${reply}`).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
        }
        for (const reply of GO_OUT) {
          next.text = reply;
          const out = texts(await say(who, ask, target));
          expect(out, `${who} ${ask} / ${reply}`).toEqual([reply]);
        }
      }
    expect(tab(h)).toEqual(before);
    expect(ledgerRows(h)).toBe(rows);
    expect(h.pending()).toHaveLength(1);
    expect(h.auditTypes()).not.toContain('approval.granted');
  });

  it('a minor: the age line for every row, never the model', async () => {
    const next: { text?: string | undefined } = {};
    const h = harness({ model: scripted(next) });
    h.clock.advanceMs(MIN);
    const card = lines(await h.say('h_dean', RAZZMATAZZ_ASK))[0]!;
    makeMinor(h);
    for (const reply of [...WITHHELD, ...R1_WITHHELD, ...GO_OUT]) {
      next.text = reply;
      h.clock.advanceMs(MIN);
      const out = texts(
        await h.say('h_crowley', '@trav is it gone?', { replyToMessageId: card.id }),
      );
      expect(out, reply).toEqual([MINOR_LEDGER_TEXT]);
    }
  });
});
