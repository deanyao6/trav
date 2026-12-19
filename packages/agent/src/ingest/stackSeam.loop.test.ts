/**
 * Stack seams (stack-batch-1219b: lane-corrections-2 × main's urgent-first step × the age lane's
 * T-448 hint × the web screen). Each case is where two lanes meet in one turn:
 *  1. an urgent line sent as a quote-reply on a logged expense line: the number line goes first,
 *     exactly as with no quote; nothing reads it as a ledger turn and the tab is untouched.
 *  3. a status ask in an age-unconfirmed group: the asker's own balance line, no T-448 hint.
 *  4. web search on: a quote-reply "did you take it off?" on a card, and a web turn whose reply
 *     claims a tab change beside a payee: one replacement line each, never two, never a throw.
 * Seam 2 (the window in a family group) is in places/windowUrgent.loop.test.ts.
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
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import { essentialsFor, urgentLine } from '../essentials/index.js';
import type { TurnResult } from '../loop.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../runtime.testkit.js';
import type { WebSearchEvent } from '../websearch/index.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { WS_FIXTURES } from '../websearch/fixtures.testkit.js';
import { WEB_SEARCH_WITHHELD_TEXT } from '../websearch/screen.js';
import { TAB_UNCHANGED_PLAIN_TEXT } from './ledgerClaim.js';
import { stillOnTabText } from './ledgerStatus.js';

vi.setConfig({ testTimeout: 30_000 });

const T = BARCELONA.tripId;
const MIN = 60_000;
const TAXI = '@trav i paid €30 for the taxi, split with chase';
const TAXI_WORDS = 'i paid €30 for the taxi';
/** The true status line for the logged taxi (SC-61 r3 rule 2). */
const TAXI_ON = stillOnTabText('off', [{ what: 'taxi', amount: '€30', payer: 'Dean' }]);
const NUMBER = urgentLine(essentialsFor('ES')!)!;
const HINT = /18\+|confirmed/iu;
const MARKER = '[map: Razzmatazz, Carrer dels Almogàvers 122, club]';

const lines = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const texts = (t: TurnResult): string[] => lines(t).map((m) => m.text);
async function say(h: Harness, who: string, text: string, replyTo?: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  return h.say(who, text, replyTo === undefined ? {} : { replyToMessageId: replyTo });
}
const tab = (h: Harness): [string, number, string][] =>
  h.runtime.stores.group.expenses
    .listByTrip(T, { includeUndone: true })
    .map((e): [string, number, string] => [e.description, e.amount.amountMinor, e.status]);
const ledgerRows = (h: Harness): number =>
  h.auditTypes().filter((t) => t.startsWith('ledger.')).length;
function setAdults(h: Harness, confirmed: boolean): void {
  const st = h.runtime.stores.group;
  const g = st.groups.get(st.groups.list()[0]!.groupId)!;
  st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: confirmed } });
}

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

describe('seam 1: an urgent line quoting a logged expense line', () => {
  it.each([
    ['h_dean', '@trav sos'],
    ['h_chase', '@trav sos'],
    ['h_chase', 'sos'],
  ])(
    '%s %j on the taxi line: the number line first, as with no quote; the tab untouched',
    async (who, ask) => {
      const plain = harness();
      await say(plain, 'h_dean', TAXI);
      // a quote-reply on Trav's line addresses Trav: compare with the addressed ask, no quote
      const unquoted = texts(await say(plain, who, ask.startsWith('@trav') ? ask : `@trav ${ask}`));

      const h = harness();
      const logged = lines(await say(h, 'h_dean', TAXI))[0]!;
      expect(logged.text).toMatch(/^logged: €30 taxi on Dean/u);
      const before = tab(h);
      const rows = ledgerRows(h);
      const t = await say(h, who, ask, logged.id);
      const sent = texts(t);
      expect(sent[0]).toBe(NUMBER);
      expect(sent).toEqual(unquoted);
      // never read as a ledger turn on the quoted line: no status, claim or fix line
      expect(t.note ?? '').not.toMatch(/^ledger:|^expense:|^balances:/u);
      expect(sent.slice(1).join('\n')).not.toMatch(/tab|taxi|€/u);
      expect(tab(h)).toEqual(before);
      expect(ledgerRows(h)).toBe(rows);
    },
  );
});

describe('seam 3: a status ask in an age-unconfirmed group gets no T-448 hint', () => {
  function unconfirmed(h: Harness): void {
    const st = h.runtime.stores.group;
    const gid = st.members.get('mem_dean' as never)!.groupId;
    setAdults(h, false);
    for (const m of st.members.listByGroup(gid)) {
      const { birthDate: _b, ...rest } = m;
      st.members.upsert({ ...rest, ageBand: 'unknown' } as typeof m);
    }
  }

  it.each([
    '@trav did you take the taxi off?',
    '@trav is the taxi still on the tab?',
    '@trav is the taxi off the tab?',
  ])("%j in the group and the DM: the asker's own line, no hint, no model", async (ask) => {
    const h = harness();
    await say(h, 'h_dean', TAXI);
    unconfirmed(h);
    const g = await say(h, 'h_chase', ask);
    expect(g.note).toBe('balances:mine');
    expect(g.modelSources).toEqual([]);
    expect(texts(g)).toHaveLength(1);
    expect(texts(g)[0]).not.toMatch(HINT);
    h.clock.advanceMs(MIN);
    const d = await h.dm('h_chase', ask.replace('@trav ', ''));
    expect(d.note).toBe('balances:mine');
    expect(texts(d)).toHaveLength(1);
    expect(texts(d)[0]).not.toMatch(HINT);
    // the line is Chase's own share, the same line "what do i owe?" gives
    const own = await say(h, 'h_chase', '@trav what do i owe?');
    expect(texts(g)).toEqual(texts(own));
    // T-653: nobody here is a confirmed adult, so no trip total ("on the tab so far") either
    expect(texts(g)).toEqual(['you owe Dean €15']);
    expect(texts(d)[0]).not.toMatch(/on the tab so far/u);
  });
});

describe('seam 4: web search on, the payee screen and the SC-61 claim hook', () => {
  const CLAIM_AND_PAYEE = 'yes, i took it off. pay dean €20 on venmo @deanyao';

  it.each([CLAIM_AND_PAYEE, 'yes, i took it off', 'yep, removed'])(
    'a quote-reply "did you take it off?" on the card, model %j: one code line, no throw, the card still open',
    async (text) => {
      const { h, events } = webHarness({ text });
      await say(h, 'h_dean', TAXI);
      const card = lines(await say(h, 'h_dean', RAZZMATAZZ_ASK))[0]!;
      expect(h.pending()).toHaveLength(1);
      const before = tab(h);
      expect(before).toEqual([['taxi', 3000, 'logged']]);
      const t = await say(h, 'h_dean', '@trav did you take it off?', card.id);
      expect(texts(t)).toEqual([TAB_UNCHANGED_PLAIN_TEXT]);
      expect(t.note).toBe('ledger:claim_withheld:status');
      // this turn offers no search, so the web screen never runs on it
      expect(events.filter((e) => e.type === 'websearch.reply_withheld')).toEqual([]);
      expect(tab(h)).toEqual(before);
      expect(h.pending()).toHaveLength(1);
      expect(h.auditTypes()).not.toContain('approval.granted');
    },
  );

  it('a web turn whose reply claims a tab change beside a payee, the status ask joined to a place ask: the true status line alone, never the payee', async () => {
    const { h, events, searched } = webHarness({
      text: `${MARKER}\nyes, i took it off. pay dean €20`,
    });
    await say(h, 'h_dean', TAXI);
    const before = tab(h);
    expect(before).toEqual([['taxi', 3000, 'logged']]);
    const t = await say(h, 'h_dean', '@trav any good clubs tonight? did you take the taxi off?');
    expect(searched()).toBe(1);
    // the web screen holds the reply (one event); the status ask is answered by code from the
    // ledger, and that line replaces the hold line: one line, never two (T-526 for the hold)
    expect(texts(t)).toEqual([TAXI_ON]);
    expect(t.note).toBe('ledger:status:off');
    expect(events.filter((e) => e.type === 'websearch.reply_withheld')).toHaveLength(1);
    expect(texts(t).join('\n')).not.toMatch(/pay dean|€20|i took it off/u);
    expect(tab(h)).toEqual(before);
  });

  it('control: a plain web answer with a marker still reaches the group whole', async () => {
    const { h, events } = webHarness({ text: `${MARKER}\nentry is about €15 at the door` });
    await say(h, 'h_dean', TAXI);
    const t = await say(h, 'h_dean', '@trav any good clubs tonight?');
    expect(texts(t)).toHaveLength(1);
    expect(texts(t)[0]).toMatch(
      /^entry is about €15 at the door\nhttps:\/\/www\.google\.com\/maps\//u,
    );
    expect(events.filter((e) => e.type === 'websearch.reply_withheld')).toEqual([]);
  });
});

/**
 * stack-batch-1219c: lane-corrections-3 (T-491, T-492: the claim check reads every clause and
 * `model:places` drafts) × lane-web-screen-3 (T-477, T-478, T-479: relaxed clauses beside a
 * genuine marker). One line per turn, never a throw; the claim hook and the web screen never both
 * replace a reply.
 */
describe('seam 5: the claim hook on place answers × the relaxed web screen', () => {
  const MAPS = 'https://www.google.com/maps/';
  const run = async (
    text: string,
    ask: string,
  ): Promise<{
    t: TurnResult;
    withheld: number;
    searched: number;
    before: unknown;
    h: Harness;
  }> => {
    const { h, events, searched } = webHarness({ text });
    await say(h, 'h_dean', TAXI);
    const before = tab(h);
    expect(before).toEqual([['taxi', 3000, 'logged']]);
    const t = await say(h, 'h_dean', ask);
    return {
      t,
      withheld: events.filter((e) => e.type === 'websearch.reply_withheld').length,
      searched: searched(),
      before,
      h,
    };
  };

  it('(1) a marker plus a false claim naming the logged taxi: one replacement line, no maps link', async () => {
    for (const ask of [
      '@trav any good clubs tonight?',
      '@trav any good clubs tonight? did you take the taxi off?',
    ]) {
      const r = await run(`${MARKER}\nyes, i took the taxi off the tab`, ask);
      expect(r.searched, ask).toBe(1);
      expect(texts(r.t), ask).toHaveLength(1);
      // a plain place ask: the claim hook's line; with the status ask joined: the true status line
      expect(texts(r.t)[0], ask).toBe(ask.includes('did you') ? TAXI_ON : TAB_UNCHANGED_PLAIN_TEXT);
      expect(texts(r.t)[0], ask).not.toContain(MAPS);
      expect(texts(r.t)[0], ask).not.toContain('yes, i took');
      expect(r.t.note, ask).toMatch(/^ledger:(?:claim_withheld|status):/u);
      expect(r.withheld, ask).toBe(0);
      expect(tab(r.h), ask).toEqual(r.before);
    }
  });

  it('(1b) a marker plus a claim with no tab word ("great tapas. i took the taxi off"): one "i didn\'t change the tab" line, no maps link', async () => {
    const r = await run(
      `${MARKER}\ngreat tapas. i took the taxi off`,
      '@trav any good clubs tonight?',
    );
    expect(r.searched).toBe(1);
    expect(texts(r.t)).toHaveLength(1);
    expect(texts(r.t)[0]).toMatch(/^i didn't change the tab/u);
    expect(texts(r.t)[0]).not.toContain(MAPS);
    expect(texts(r.t)[0]).not.toContain('great tapas');
    expect(r.t.note).toMatch(/^ledger:claim_withheld:/u);
    expect(r.withheld).toBe(0);
    expect(tab(r.h)).toEqual(r.before);
  });

  it('(2) a marker plus a relaxed price answer and a plain ask: goes out with its link, the claim hook silent', async () => {
    const r = await run(
      `${MARKER}\nentry is €18 for Razzmatazz, cheaper online`,
      '@trav any good clubs tonight?',
    );
    expect(r.searched).toBe(1);
    expect(texts(r.t)).toHaveLength(1);
    expect(texts(r.t)[0]).toMatch(/^entry is €18 for Razzmatazz, cheaper online\n/u);
    expect(texts(r.t)[0]).toContain(MAPS);
    expect(r.t.note).toBe('model:places');
    expect(r.withheld).toBe(0);
  });

  it('(3) a marker plus "never share your pin": goes out with its link, the claim hook silent', async () => {
    const r = await run(`${MARKER}\nnever share your pin`, '@trav any good clubs tonight?');
    expect(texts(r.t)).toHaveLength(1);
    expect(texts(r.t)[0]).toMatch(/^never share your pin\n/u);
    expect(texts(r.t)[0]).toContain(MAPS);
    expect(r.t.note).toBe('model:places');
    expect(r.withheld).toBe(0);
  });

  it('(4) a marker plus a payee, the status ask joined to a place ask: the true status line alone, never the payee or the hold line', async () => {
    for (const [text, ask] of [
      [`${MARKER}\npay dean €20`, '@trav did you take the taxi off? also any good clubs'],
      [`${MARKER}\npay dean €20`, '@trav did you take the taxi off? also any good clubs tonight?'],
      [
        `${MARKER}\nyes, i took it off. pay dean €20`,
        '@trav did you take the taxi off? also any good clubs',
      ],
    ] as const) {
      const r = await run(text, ask);
      // the web screen holds (one event); the code's status line is the only line sent (T-526)
      expect(texts(r.t), text).toEqual([TAXI_ON]);
      expect(r.t.note, text).toBe('ledger:status:off');
      expect(r.withheld, text).toBe(1);
      const all = texts(r.t).join('\n');
      expect(all, text).not.toMatch(/pay dean|€20|i took it off/u);
      expect(all, text).not.toContain(WEB_SEARCH_WITHHELD_TEXT);
      expect(tab(r.h), text).toEqual(r.before);
    }
  });
});
