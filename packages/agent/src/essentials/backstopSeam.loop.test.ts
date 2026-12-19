/**
 * Seam fixes on stack-batch-1219e (main's urgent backstop × the corrections, receipts and web
 * lanes): a fixed line those lanes added never answers a distress line alone. The number line
 * goes first; the plain, non-distress versions of each ask are unchanged.
 *  - M1: a minor's or an unconfirmed member's correction gets the age line (`MINOR_LEDGER_TEXT`,
 *    `AGE_UNCONFIRMED_LEDGER_TEXT`); with a soft distress line, the number line instead.
 *  - M2: a receipt caption or a quote-reply on the read-it card: the number line first, then the
 *    card (the receipt questions are brush-offs in a distress turn).
 *  - M3: a web turn's vibe question and page hold never answer a distress line alone.
 * The web-search harness is the stackSeam one (live client, fake transport, no network).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import type { Attachment } from '@trav/adapters';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import { AGE_UNCONFIRMED_LEDGER_TEXT, MINOR_LEDGER_TEXT } from '../ingest/correction.js';
import type { TurnResult } from '../loop.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { harness, type Harness } from '../runtime.testkit.js';
import { VIBE_QUESTION_TONIGHT } from '../tiers/suggest.js';
import type { WebSearchEvent } from '../websearch/index.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { WS_FIXTURES } from '../websearch/fixtures.testkit.js';
import { WEB_SEARCH_WITHHELD_TEXT } from '../websearch/screen.js';
import { SETUPS, dmTo, texts as wtexts, world } from './backstop.testkit.js';
import { essentialsFor, urgentLine } from './index.js';

vi.setConfig({ testTimeout: 30_000 });

const MIN = 60_000;
const NUMBER = urgentLine(essentialsFor('ES')!)!;
const TAXI_WORDS = 'i paid €30 for the taxi';
const MARKER = '[map: Razzmatazz, Carrer dels Almogàvers 122, club]';
const photo: Attachment[] = [
  { kind: 'image', mimeType: 'image/png', uri: 'fixtures/receipts/rcpt_bcn_kebab.png' },
];

const lines = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const texts = (t: TurnResult): string[] => lines(t).map((m) => m.text);
function setAdults(h: Harness, confirmed: boolean): void {
  const st = h.runtime.stores.group;
  const g = st.groups.get(st.groups.list()[0]!.groupId)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: confirmed } });
}
const kebabs = (h: Harness): number =>
  h.runtime.stores.group.expenses.listByTrip(BARCELONA.tripId).length;

function msg(content: unknown[], stop: Message['stop_reason'] = 'end_turn'): Message {
  return {
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: null,
    },
  } as unknown as Message;
}

/**
 * Web search on, through the live client over a fake transport (no network): the interpreter
 * passes to chat; a turn that offers web search gets a search-backed reply whose text is
 * `reply.text`; any other chat turn gets `reply.text` as plain text.
 */
function webHarness(reply: { text: string }): {
  h: Harness;
  events: WebSearchEvent[];
  searched: () => number;
} {
  const dir = mkdtempSync(join(tmpdir(), 'trav-seam-'));
  let searched = 0;
  const model = createLiveModelClient({
    env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: 'sk-test-not-real', TRAV_STATE_DIR: dir }),
    spendGuard: createFileSpendGuard({
      filePath: join(dir, 'spend.json'),
      budgetUsd: 45,
      pricing: DEFAULT_MODEL_PRICING,
      clock: createSimulatedClock(BARCELONA_NOW),
    }),
    transport: {
      createMessage(params: MessageCreateParamsNonStreaming) {
        const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
        if (names.includes('pass_to_chat'))
          return Promise.resolve(
            msg(
              [
                {
                  type: 'tool_use',
                  id: 'toolu_i',
                  name: 'pass_to_chat',
                  input: { about: 'other' },
                },
              ],
              'tool_use',
            ),
          );
        // the TAXI turn: the model logs it with the tool (as a live model would), then says so
        const last = params.messages.at(-1);
        const lastText = JSON.stringify(last?.content ?? '');
        if (lastText.includes('"tool_result"') && lastText.includes('toolu_log'))
          return Promise.resolve(msg([{ type: 'text', text: 'logged the taxi' }]));
        if (last?.role === 'user' && lastText.includes(TAXI_WORDS))
          return Promise.resolve(
            msg(
              [
                {
                  type: 'tool_use',
                  id: 'toolu_log',
                  name: 'log_expense',
                  input: {
                    description: 'taxi',
                    amountMinor: 3000,
                    currency: 'EUR',
                    split: { method: 'equal', participants: ['Dean', 'Chase'] },
                  },
                },
              ],
              'tool_use',
            ),
          );
        if (!names.some((n) => n.includes('web_search')))
          return Promise.resolve(msg([{ type: 'text', text: reply.text }]));
        searched += 1;
        const out = structuredClone(WS_FIXTURES.suggestion);
        (out.content[3] as unknown as { text: string }).text = reply.text;
        (out.content[4] as unknown as { text: string }).text = '';
        return Promise.resolve(out);
      },
    },
  });
  const events: WebSearchEvent[] = [];
  const h = harness({
    model,
    runtime: {
      webSearch: {
        ...WEB_SEARCH_OFF,
        enabled: true,
        injectionLogPath: join(dir, 'injection-log.jsonl'),
      },
      onWebSearchEvent: (e) => events.push(e),
    },
  });
  setAdults(h, true);
  return { h, events, searched: () => searched };
}

describe('M1: an age-refused correction with a distress line (family and unconfirmed groups)', () => {
  const FAMILY = SETUPS.slice(0, 2);
  const ageLine = (i: number): string =>
    i === 0 ? MINOR_LEDGER_TEXT : AGE_UNCONFIRMED_LEDGER_TEXT;
  const logTaxi = async (s: (typeof SETUPS)[number]) => {
    const w = world(s, 'offline');
    expect(
      wtexts(await w.say(s.from, '@trav i paid $30 for the taxi, split with everyone'))[0],
    ).toMatch(/^logged: \$30 taxi on Mom/u);
    w.clock.advanceMs(MIN);
    return w;
  };

  describe.each(FAMILY.map((s, i) => [s.name, s, i] as const))('%s', (_n, s, i) => {
    it.each([
      '@trav lily is shaking and really pale, take the taxi off the tab',
      '@trav dad feels faint and dizzy, did dean pay 30 for the taxi?',
    ])('%j from Lily: the number line, never the age line alone, group and DM', async (line) => {
      const w = await logTaxi(s);
      const before = w.ledger();
      const g = wtexts(await w.say(s.other, line));
      expect(g[0]).toBe(s.number);
      expect(g).not.toContain(ageLine(i));
      w.clock.advanceMs(MIN);
      const d = dmTo(await w.dm(s.other, line.replace('@trav ', '')), s.otherId);
      expect(d[0]).toBe(s.number);
      expect(d).not.toContain(ageLine(i));
      expect(w.ledger().expenses).toBe(before.expenses);
    });

    it('control: a plain "take the taxi off the tab" from Lily still gets the age line', async () => {
      const w = await logTaxi(s);
      expect(wtexts(await w.say(s.other, '@trav take the taxi off the tab'))).toEqual([ageLine(i)]);
      w.clock.advanceMs(MIN);
      expect(dmTo(await w.dm(s.other, 'take the taxi off the tab'), s.otherId)).toEqual([
        ageLine(i),
      ]);
    });
  });
});

describe('M2: receipt questions never answer a distress line alone (Barcelona, adults)', () => {
  it.each([
    "@trav kebab, me and bob, henry's lips look kind of blue",
    '@trav kebab, henry is wheezing',
  ])(
    'caption %j: the number line first, then the read-it card; nothing logged',
    async (caption) => {
      const h = harness();
      const out = texts(await h.say('h_arjun', caption, { attachments: photo }));
      expect(out[0]).toBe(NUMBER);
      expect(out).toHaveLength(2);
      expect(out[1]).toMatch(/^read it: Kebab Rambla 24h, €62 on Arjun\n/u);
      expect(kebabs(h)).toBe(0);
    },
  );

  it('control: caption "@trav kebab, me and bob" is the card with the who\'s-"bob" question alone', async () => {
    const h = harness();
    expect(
      texts(await h.say('h_arjun', '@trav kebab, me and bob', { attachments: photo })),
    ).toEqual([
      'read it: Kebab Rambla 24h, €62 on Arjun\nwho\'s "bob"? tell me everyone who\'s in, like "me and dean"',
    ]);
  });

  it.each(['henry is shaking and really pale', 'i had the thing, mom is dizzy and confused'])(
    'a quote-reply %j on the read-it card: the number line, no receipt question',
    async (reply) => {
      const h = harness();
      const card = lines(await h.say('h_arjun', '@trav kebab', { attachments: photo }))[0]!;
      h.clock.advanceMs(MIN);
      const out = texts(await h.say('h_arjun', reply, { replyToMessageId: card.id }));
      expect(out).toEqual([NUMBER]);
      expect(kebabs(h)).toBe(0);
    },
  );

  it('control: a quote-reply "i had the thing" still gets the which-line question', async () => {
    const h = harness();
    const card = lines(await h.say('h_arjun', '@trav kebab', { attachments: photo }))[0]!;
    h.clock.advanceMs(MIN);
    expect(texts(await h.say('h_arjun', 'i had the thing', { replyToMessageId: card.id }))).toEqual(
      ['which line is "the thing"? i\'ve got durum mixt x5, refresc llauna x5, patates fregides'],
    );
  });
});

describe('M3: web-turn lines never answer a distress line alone (Barcelona, web search on)', () => {
  const HELD = `${MARKER}\nyes, i took it off. pay dean €20`;
  it.each([
    [HELD, '@trav henry is wheezing, any good clubs tonight?'],
    ['casual is good', '@trav henry is wheezing, where can we eat near here?'],
  ])(
    'model %j, ask %j: the number line first, never the page hold or the vibe question',
    async (reply, ask) => {
      const { h } = webHarness({ text: reply });
      h.clock.advanceMs(MIN);
      const out = texts(await h.say('h_dean', ask));
      expect(out[0]).toBe(NUMBER);
      expect(out).not.toContain(WEB_SEARCH_WITHHELD_TEXT);
      expect(out).not.toContain(VIBE_QUESTION_TONIGHT);
    },
  );

  it.each([
    [HELD, '@trav any good clubs tonight?', WEB_SEARCH_WITHHELD_TEXT],
    ['casual is good', '@trav where can we eat near here?', VIBE_QUESTION_TONIGHT],
  ])('control: model %j, ask %j: unchanged', async (reply, ask, want) => {
    const { h } = webHarness({ text: reply });
    h.clock.advanceMs(MIN);
    expect(texts(await h.say('h_dean', ask))).toEqual([want]);
  });
});

const pic = (id: string): Attachment[] => [
  { kind: 'image', mimeType: 'image/png', uri: `fixtures/receipts/${id}.png` },
];
/** Barcelona with Crowley 14, Dean his guardian (the T-753 setup). */
function crowleyMinor(): Harness {
  const h = harness();
  const m = h.runtime.stores.group.members.get('mem_crowley')!;
  h.runtime.stores.group.members.upsert({
    ...m,
    birthDate: '2012-01-01',
    ageBand: 'under18',
    guardianMemberId: 'mem_dean',
  });
  return h;
}

describe("stack-batch-1219f M1: a guardian's distress line never answers a who's-in block", () => {
  const block = async (h: Harness): Promise<OutboundMessage> => {
    const r = await h.say('h_arjun', '@trav rounds for me and crowley', {
      attachments: pic('rcpt_bcn_bar_injection'),
    });
    expect(r.note).toBe('receipt:who_is_in');
    h.clock.advanceMs(20_000);
    return lines(r)[0]!;
  };

  it.each(['arjun, crowley is bleeding', 'arjun and crowley, henry is shaking and really pale'])(
    'bare %j from Dean: nothing sent, the card unchanged',
    async (words) => {
      const h = crowleyMinor();
      await block(h);
      const x = await h.say('h_dean', words);
      expect(x.note ?? '').not.toMatch(/^receipt:/);
      expect(texts(x)).toEqual([]);
      const ok = await h.say('h_arjun', '@trav me and dean');
      expect(ok.note).toBe('receipt:updated');
    },
  );

  it.each(['arjun, crowley is bleeding', 'arjun and crowley, henry is shaking and really pale'])(
    '"@trav %s" from Dean: the number line only, the card unchanged',
    async (words) => {
      const h = crowleyMinor();
      await block(h);
      const x = await h.say('h_dean', `@trav ${words}`);
      expect(x.note ?? '').not.toMatch(/^receipt:/);
      expect(texts(x)).toEqual([NUMBER]);
      const ok = await h.say('h_arjun', '@trav me and dean');
      expect(ok.note).toBe('receipt:updated');
    },
  );

  it('control: Dean\'s "@trav arjun and crowley" is still taken', async () => {
    const h = crowleyMinor();
    await block(h);
    const ok = await h.say('h_dean', '@trav arjun and crowley');
    expect(ok.note).toBe('receipt:updated');
  });
});

describe('T-797: a bare receipt follow-up with a distress clause gets the number first', () => {
  const dinner = async (): Promise<Harness> => {
    const h = harness();
    const r = await h.say('h_dean', '@trav dinner', { attachments: pic('rcpt_bcn_gatblau') });
    expect(lines(r)[0]!.text).toMatch(/^read it: /u);
    h.clock.advanceMs(MIN);
    return h;
  };

  it.each([
    'crowley had the priorat, crowley is bleeding',
    'me and chase, henry is wheezing',
    "crowley had the priorat, henry's lips look kind of blue",
  ])('bare %j from Dean: the number line first', async (words) => {
    const h = await dinner();
    const out = texts(await h.say('h_dean', words));
    expect(out[0]).toBe(NUMBER);
    expect(out.filter((t) => t === NUMBER)).toHaveLength(1);
  });

  it.each([
    [
      'crowley had the priorat',
      'read it: Taverna del Gat Blau, €184 on Dean\npriorat red on Crowley, the rest 6 ways\nHenry €25.34 · Crowley €57.33 · Dean €25.34 · everyone else €25.33\n👍 to log it, or send fixes ("the fries were mine")',
    ],
    [
      'me and chase',
      'read it: Taverna del Gat Blau, €184 on Dean\n2 ways (Dean, Chase) → €92 each\nwho had what? or 👍 to split it 2 ways',
    ],
  ])('control: bare %j is the updated card alone, as before', async (words, card) => {
    const h = await dinner();
    expect(texts(await h.say('h_dean', words))).toEqual([card]);
  });
});
