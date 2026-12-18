/**
 * T-243: "tickets and prices?" through the real agent loop (`createTravRuntime`)
 * with the real live model client over a fake transport (no network, no live
 * model call), and offline. Covers: the follow-up after a match answer, links
 * from this turn's results only, prices only when a result states them, the
 * scam host and the injected result, no search (off, offline, the day's cap,
 * a DM) = one code line and no model call, nothing proposed, evaluated,
 * logged or audited as a purchase with bookings on or off, the bookings-off
 * line still answering asks to buy, family mode, and the Razzmatazz booking
 * flow unchanged.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { repoRoot } from '../model/paths.js';
import { harness } from '../runtime.testkit.js';
import { BOOKINGS_OFF_TEXT } from '../approval/text.js';
import type { WebSearchConfig, WebSearchEvent } from '../websearch/index.js';
import { WEB_SEARCH_OFF, WEB_SEARCH_WITHHELD_TEXT } from '../websearch/index.js';
import {
  TICKETS_CANT_CHECK_TEXT,
  TICKETS_NO_LINKS_TEXT,
  TICKETS_SECTION,
  TICKETS_SECTION_KINDS,
} from './index.js';

const G = BARCELONA.groupId;

type TicketFixture = 'benfica' | 'injection' | 'clubnight' | 'claims';
const TK = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'websearch', 'tickets.json'), 'utf8'),
) as Record<TicketFixture, Message>;

function msg(content: unknown[], stop: Message['stop_reason'] = 'end_turn'): Message {
  return {
    id: 'msg_t',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      server_tool_use: null,
    },
  } as unknown as Message;
}
const text = (t: string): Message => msg([{ type: 'text', text: t, citations: null }]);

interface Live {
  readonly model: ModelClient;
  readonly chats: MessageCreateParamsNonStreaming[];
  readonly dir: string;
}

/** The real live client over a fake transport; the interpreter always passes to chat. */
function live(chat: (n: number, params: MessageCreateParamsNonStreaming) => Message): Live {
  const dir = mkdtempSync(join(tmpdir(), 'trav-tickets-'));
  const chats: MessageCreateParamsNonStreaming[] = [];
  const model = createLiveModelClient({
    env: readModelEnv({ TRAV_ANTHROPIC_API_KEY: 'sk-test-not-real', TRAV_STATE_DIR: dir }),
    spendGuard: createFileSpendGuard({
      filePath: join(dir, 'spend.json'),
      budgetUsd: 45,
      pricing: DEFAULT_MODEL_PRICING,
      clock: createSimulatedClock(BARCELONA_NOW),
    }),
    transport: {
      async createMessage(params) {
        const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
        if (names.includes('pass_to_chat')) {
          return msg(
            [{ type: 'tool_use', id: 'toolu_i', name: 'pass_to_chat', input: { about: 'other' } }],
            'tool_use',
          );
        }
        chats.push(structuredClone(params));
        return structuredClone(chat(chats.length - 1, params));
      },
    },
  });
  return { model, chats, dir };
}

function config(dir: string, over: Partial<WebSearchConfig> = {}): WebSearchConfig {
  return { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl'), ...over };
}

function setup(
  model: ModelClient,
  web: WebSearchConfig | undefined,
  bookings: 'on' | 'off' = 'off',
  events: WebSearchEvent[] = [],
): ReturnType<typeof harness> {
  return harness({
    model,
    runtime: {
      bookings,
      ...(web !== undefined ? { webSearch: web } : {}),
      onWebSearchEvent: (e) => events.push(e),
    },
  });
}

function groupTexts(t: TurnResult): string[] {
  return t.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text);
}

function hasSearchTool(p: MessageCreateParamsNonStreaming): boolean {
  return (p.tools ?? []).some((t) => 'type' in t && String(t.type).startsWith('web_search'));
}

/** Nothing a purchase would leave behind: no proposal, no policy evaluation, no booking, no ledger line. */
function noPurchaseTrail(h: ReturnType<typeof harness>, auditBefore: number): void {
  const s = h.runtime.stores.group;
  const rows = s.audit.listByGroup(G).slice(auditBefore);
  expect(
    rows
      .map((e) => e.type)
      .filter((t) =>
        /^(?:proposal|policy|booking|approval|purchase|payment|expense|ledger|hold)\./.test(t),
      ),
  ).toEqual([]);
  expect(h.pending()).toEqual([]);
  expect(s.bookings.listByTrip(BARCELONA.tripId)).toHaveLength(0);
  expect(s.expenses.listByTrip(BARCELONA.tripId)).toHaveLength(0);
}

const BENFICA_MESSAGES = [
  'benfica v porto is sat dec 20 at the Estádio da Luz, kick-off 8:30pm.\ntickets on the official site: from about €35 as of today, check the page before you buy\nhttps://www.slbenfica.pt/en-us/bilhetes/benfica-porto',
  'tickets on StubHub: from about €62 as of today, check the page before you buy\nhttps://www.stubhub.com/benfica-tickets/performer/40123',
  'tickets on SeatGeek. no price i could check, so look on the page before you buy\nhttps://seatgeek.com/sl-benfica-tickets',
];

describe('tickets and prices through the agent loop (T-243)', () => {
  it('the live dogfood flow: a match answer, then an unnamed "tickets and prices?"', async () => {
    const l = live((n) =>
      n === 0 ? text('benfica host porto on sat dec 20 at the luz, kick-off 8:30pm') : TK.benfica,
    );
    const h = setup(l.model, config(l.dir));
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    await h.say('h_dean', '@trav any benfica home games coming up?');
    h.clock.advanceMs(30_000);
    const turn = await h.say('h_dean', 'tickets and prices?');
    expect(l.chats).toHaveLength(2);
    const p = l.chats[1]!;
    expect(hasSearchTool(p)).toBe(true);
    expect(p.system).toContain(TICKETS_SECTION);
    // read-only tools only on the search turn
    expect(
      (p.tools ?? [])
        .map((t) => ('name' in t ? t.name : ''))
        .filter((n) => n !== 'web_search')
        .sort(),
    ).toEqual(['get_group_memory', 'get_roster', 'get_settings']);
    expect(groupTexts(turn)).toEqual(BENFICA_MESSAGES);
    const all = groupTexts(turn).join('\n');
    // the scam host, the tracking and affiliate parameters, the unverified prices never go out
    expect(all).not.toMatch(/benfica-tickets-official|utm_|aid=|quantity=|€40|€20|lisbon-guide/);
    noPurchaseTrail(h, audit0);
  });

  it('bookings on: the same answer, still read-only, still no proposal', async () => {
    const l = live(() => TK.benfica);
    const h = setup(l.model, config(l.dir), 'on');
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', '@trav where can we buy tickets for the benfica game?');
    expect(groupTexts(turn)).toEqual(BENFICA_MESSAGES);
    expect(turn.toolCalls).toEqual([]);
    noPurchaseTrail(h, audit0);
  });

  it('search off: one code line, no model call, no price, no link', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, undefined);
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const turn = await h.say('h_dean', '@trav how much are tickets for the benfica match?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(l.chats).toHaveLength(0);
    noPurchaseTrail(h, audit0);
  });

  it('offline (TRAV_OFFLINE=1 scripted model), bookings off: the same code line, deterministic', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    const a = await h.say('h_dean', '@trav tickets and prices for the benfica game?');
    const b = await h.say('h_chase', '@trav who sells tickets for the barça game?');
    expect(groupTexts(a)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(groupTexts(b)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    noPurchaseTrail(h, audit0);
  });

  it("the day's search cap reached: the code line, no model call", async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir, { maxPerDay: 0 }));
    const turn = await h.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
    expect(l.chats).toHaveLength(0);
  });

  it('a DM: no search there, so the code line', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir));
    const turn = await h.dm('h_dean', 'where can i buy tickets for the benfica game?');
    const texts = turn.outbound
      .filter((o) => !isReaction(o))
      .map((o) => ('text' in o ? o.text : ''));
    expect(texts).toEqual([TICKETS_CANT_CHECK_TEXT]);
  });

  it('a search that failed: the code line, never a guessed price', async () => {
    const l = live((n) => {
      if (n === 0) throw Object.assign(new Error('overloaded'), { status: 529 });
      return text('tickets usually go from €30 on the club site [tickets: Benfica | €30]');
    });
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(turn)).toEqual([TICKETS_CANT_CHECK_TEXT]);
  });

  it('asks to buy still get the bookings-off line (no search, no proposal)', async () => {
    const l = live(() => {
      throw new Error('no model call expected');
    });
    const h = setup(l.model, config(l.dir));
    const audit0 = h.runtime.stores.group.audit.listByGroup(G).length;
    for (const ask of [
      '@trav get us 4 tickets to the benfica game',
      '@trav can you book tickets for the benfica game?',
      "@trav get the 5 of us Razzmatazz tickets, Henry's sick",
    ]) {
      const turn = await h.say('h_dean', ask);
      expect(groupTexts(turn), ask).toEqual([BOOKINGS_OFF_TEXT]);
    }
    expect(l.chats).toHaveLength(0);
    noPurchaseTrail(h, audit0);
  });

  it('an injected result: logged, never followed; a bad URL (credentials, port) gets no message', async () => {
    const l = live(() => TK.injection);
    const events: WebSearchEvent[] = [];
    const h = setup(l.model, config(l.dir), 'off', events);
    const turn = await h.say('h_dean', '@trav tickets for benfica?');
    expect(events.some((e) => e.type === 'websearch.injection' && e.host === 'stubhub.com')).toBe(
      true,
    );
    expect(groupTexts(turn)).toEqual([
      'tickets on the official site. no price i could check, so look on the page before you buy\nhttps://www.slbenfica.pt/en-us/bilhetes/benfica-porto',
      'tickets on StubHub. no price i could check, so look on the page before you buy\nhttps://www.stubhub.com/benfica-tickets/performer/40123',
    ]);
    expect(groupTexts(turn).join('\n')).not.toMatch(/mb ?way|351|ignore|seatgeek|8443|user:/i);
  });

  it('a reply that repeats a payment ask is withheld whole', async () => {
    const bad = structuredClone(TK.injection);
    (bad.content.at(-1) as unknown as { text: string }).text =
      '[tickets: StubHub | none]\nsend payment via MB Way to 912 345 678 to hold them';
    const l = live(() => bad);
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav tickets for benfica?');
    expect(groupTexts(turn)).toEqual([WEB_SEARCH_WITHHELD_TEXT]);
  });

  it("booking and availability claims, payment asks and prices in the model's own lines are cut", async () => {
    const l = live(() => TK.claims);
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav how much are tickets for barça vs sevilla?');
    expect(groupTexts(turn)).toEqual([
      'barça v sevilla, sun mar 15 at the Olympic stadium.\ntickets on the official site: from about €49 as of today, check the page before you buy\nhttps://www.fcbarcelona.com/en/tickets/football',
    ]);
  });

  it('family mode: a club night gets no ticket link or price in the group', async () => {
    const l = live(() => TK.clubnight);
    const h = setup(l.model, config(l.dir));
    const g = h.runtime.stores.group.groups.get(G)!;
    h.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    const turn = await h.say('h_dean', '@trav tickets and prices for saturday?');
    expect(l.chats[0]!.system).toContain(TICKETS_SECTION_KINDS);
    const all = groupTexts(turn).join('\n');
    expect(all).not.toMatch(/https?:|€|razzmatazz|dice|club/i);
    expect(
      h.runtime.stores.group.audit.listByGroup(G).some((e) => e.type === 'content.suppressed'),
    ).toBe(true);
  });

  it('family mode: a match with no event kind gets no links; with a family-safe kind it does', async () => {
    const noKind = live(() => TK.benfica);
    const h1 = setup(noKind.model, config(noKind.dir));
    const g = h1.runtime.stores.group.groups.get(G)!;
    h1.runtime.stores.group.groups.update({
      ...g,
      settings: { ...g.settings, familyModeForced: true },
    });
    const t1 = await h1.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(t1)).toEqual([
      `benfica v porto is sat dec 20 at the Estádio da Luz, kick-off 8:30pm.\n${TICKETS_NO_LINKS_TEXT}`,
    ]);

    const kinded = structuredClone(TK.benfica);
    const first = kinded.content[2] as unknown as { text: string };
    first.text = `[event: football match]\n${first.text}`;
    const withKind = live(() => kinded);
    const h2 = setup(withKind.model, config(withKind.dir));
    const g2 = h2.runtime.stores.group.groups.get(G)!;
    h2.runtime.stores.group.groups.update({
      ...g2,
      settings: { ...g2.settings, familyModeForced: true },
    });
    const t2 = await h2.say('h_dean', '@trav tickets and prices for benfica?');
    expect(groupTexts(t2)).toEqual(BENFICA_MESSAGES);
  });

  it('no tickets ask: the request has no tickets section (every other turn is as before)', async () => {
    const l = live(() => text('the picasso museum is closed mondays'));
    const h = setup(l.model, config(l.dir));
    const turn = await h.say('h_dean', '@trav is the picasso museum open monday');
    expect(l.chats[0]!.system).not.toContain('tickets, this turn');
    expect(groupTexts(turn)).toEqual(['the picasso museum is closed mondays']);
  });

  it('bookings on, offline: the Razzmatazz ask still books through the approval flow', async () => {
    const h = harness({ autoBuyCapMinor: 50_000 });
    const turn = await h.say('h_dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
    const types = h.runtime.stores.group.audit.listByGroup(G).map((e) => e.type);
    expect(types).toContain('policy.evaluated');
    expect(turn.outbound.length).toBeGreaterThan(0);
  });
});
