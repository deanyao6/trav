/**
 * T-238: the live dogfood asks in `fixtures/websearch/dogfood-asks.json`
 * (real messages from the test chat plus paraphrases around each), through
 * the search gate and through the real agent loop with a stand-in model.
 * No network, no live model: `TRAV_OFFLINE=1` safe.
 *
 * Also: the newly searching paths in an age-restricted group (the minors
 * rules hold), and the offline path of the long ideas ask.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { SUGGEST_OFF_TEXT } from '../approval/text.js';
import { BARCELONA_NOW, BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { WEB_SEARCH_READ_ONLY_TOOLS } from '../model/webSearch.js';
import { repoRoot } from '../model/paths.js';
import {
  ALREADY_DONE_SYSTEM_LINE,
  alreadyDoneBlock,
  alreadyDoneOf,
} from '../places/alreadyDone.js';
import { ALL_PLACES_DONE_TEXT, MAPS_SEARCH_BASE } from '../places/maps.js';
import { WEB_SEARCH_SECTION } from '../prompts/index.js';
import { harness, offlineModel } from '../runtime.testkit.js';
import type { WebSearchConfig } from './index.js';
import {
  WEB_SEARCH_ASK_MAX,
  WEB_SEARCH_LONG_ASK_MAX,
  WEB_SEARCH_OFF,
  closingIdeasAsk,
  webSearchAskKind,
  webSearchHeldBack,
} from './index.js';

interface DogfoodCase {
  readonly id: string;
  readonly source: 'live' | 'paraphrase' | 'cap' | 'review';
  readonly paraphraseOf?: string;
  readonly text: string;
  readonly expect: 'search_offered' | 'no_search';
  readonly class: string;
  readonly alreadyDone?: readonly string[];
  readonly note?: string;
}

const FIXTURE = JSON.parse(
  readFileSync(join(repoRoot(), 'fixtures', 'websearch', 'dogfood-asks.json'), 'utf8'),
) as { readonly cases: readonly DogfoodCase[] };
const CASES = FIXTURE.cases;

const G = BARCELONA.groupId;
const NAMES = ['Dean', 'Henry', 'Chase', 'Piotr', 'Arjun', 'Crowley'];

const LONG_LIVE = CASES.find((c) => c.id === 'long-ideas-live')!;
const FIXTURES_LIVE = CASES.find((c) => c.id === 'fixtures-live')!;

interface Stand {
  readonly model: ModelClient;
  /** Group chat requests (the interpreter's and the journal reader's are not kept). */
  readonly requests: CompletionRequest[];
}

/** A stand-in live model: the interpreter hands every turn to chat; chat answers `reply`. */
function stand(reply: string): Stand {
  const inner = offlineModel(createSimulatedClock(BARCELONA_NOW));
  const requests: CompletionRequest[] = [];
  const model: ModelClient = {
    mode: 'live',
    async complete(req): Promise<CompletionResponse> {
      if (req.systemPromptId === 'interpret_v1') {
        return {
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live',
          scriptKey: 'x',
        };
      }
      // the chat turn only (the trip-journal reader also calls the model on "we've done…")
      if (req.systemPromptId === 'group_chat_v1') requests.push(req);
      return {
        text: reply,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live',
        scriptKey: 'x',
      };
    },
    classify: (req) => inner.classify(req),
  };
  return { model, requests };
}

function webConfig(): WebSearchConfig {
  const dir = mkdtempSync(join(tmpdir(), 'trav-dogfood-'));
  return { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl') };
}

function groupTexts(t: TurnResult): string[] {
  return t.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text);
}

/** Forces family mode on the seeded group (as a minor on the trip would). */
function familyMode(h: ReturnType<typeof harness>): void {
  const g = h.runtime.stores.group.groups.get(G)!;
  h.runtime.stores.group.groups.update({
    ...g,
    settings: { ...g.settings, familyModeForced: true },
  });
}

function outboundGroup(h: ReturnType<typeof harness>): string {
  return h.channel
    .transcript()
    .filter((e) => e.direction === 'outbound' && e.lane === 'group')
    .map((e) => ('text' in e ? String(e.text) : ''))
    .join('\n');
}

describe('the dogfood fixture (T-238)', () => {
  it('is well formed: unique ids, every live ask has paraphrases that are not copies', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const live = CASES.filter((c) => c.source === 'live');
    expect(live).toHaveLength(6);
    for (const l of live) {
      const paras = CASES.filter((c) => c.paraphraseOf === l.id);
      expect(paras.length).toBeGreaterThanOrEqual(2);
      for (const p of paras) expect(p.text.toLowerCase()).not.toBe(l.text.toLowerCase());
    }
    for (const c of CASES) expect(['search_offered', 'no_search']).toContain(c.expect);
  });

  it('carries the six live asks exactly as sent', () => {
    expect(CASES.filter((c) => c.source === 'live').map((c) => c.text)).toEqual([
      'any benfica or sporting home games coming up?',
      'a couple of spots for pastel de nata near alfama and tell us what people are saying ab them',
      'can you be more specific? maybe a couple spots for the pastries with what people say ab them and the reviews? also can you help us find the best place for those in belem?',
      'where can we go for pastel de nata near the sunset place?',
      "we r in lisbon until 23rd. so far we've done alfama, the castle there i forget what it's called, belém, saw benfica play, saw sporting play, went to sintra, went to lx factory and time out market, among some others. what should we do today?",
      'what else can you do?',
    ]);
  });
});

describe('the search gate on the dogfood asks (T-238)', () => {
  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    for (const address of ['', 'Trav ', '@trav ', 'hey trav, ']) {
      const kind = webSearchAskKind(`${address}${c.text}`, NAMES);
      if (c.expect === 'search_offered') expect(kind, address).toBeDefined();
      else expect(kind, address).toBeUndefined();
      // a search ask is never also a held-back turn (nothing here changes state)
      expect(webSearchHeldBack(`${address}${c.text}`, NAMES)).toBe(false);
    }
    if (c.class === 'ideas') expect(closingIdeasAsk(c.text, NAMES)).toBe(true);
    if (c.alreadyDone !== undefined) expect(alreadyDoneOf(c.text)).toEqual(c.alreadyDone);
  });

  it("the length rule: a member's own long ask passes, a paste, an injection or an essay does not", () => {
    const longPara = CASES.find((c) => c.id === 'long-ideas-p2')!;
    expect(longPara.text.length).toBeGreaterThan(WEB_SEARCH_ASK_MAX);
    expect(webSearchAskKind(longPara.text)).toBeDefined();
    for (const id of ['cap-pasted-email', 'cap-injected', 'cap-too-long']) {
      const c = CASES.find((x) => x.id === id)!;
      expect(c.text.length).toBeGreaterThan(WEB_SEARCH_ASK_MAX);
      expect(webSearchAskKind(c.text)).toBeUndefined();
    }
    expect(CASES.find((c) => c.id === 'cap-too-long')!.text.length).toBeGreaterThan(
      WEB_SEARCH_LONG_ASK_MAX,
    );
    // the same long words without a closing ask, or spread over many lines, do not search
    expect(
      webSearchAskKind(longPara.text.replace(/what should we do today.*$/, 'we loved it.')),
    ).toBe(undefined);
    expect(webSearchAskKind(longPara.text.replace(/, /g, '\n'))).toBeUndefined();
  });
});

describe('the dogfood asks through the agent loop (T-238)', () => {
  it.each(CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const s = stand('ok');
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', `@trav ${c.text}`);
    const offered = s.requests.filter((r) => r.webSearch !== undefined);
    if (c.expect === 'search_offered') {
      expect(offered.length).toBeGreaterThan(0);
      for (const r of offered) {
        expect(r.system).toContain(WEB_SEARCH_SECTION);
        for (const t of r.tools) expect(WEB_SEARCH_READ_ONLY_TOOLS.has(t.name)).toBe(true);
      }
    } else {
      expect(offered).toHaveLength(0);
    }
  });

  it('"Trav ..." at the start, as sent live, gets the search turn', async () => {
    const s = stand('benfica host porto on saturday at the luz, per the club site');
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', `Trav ${FIXTURES_LIVE.text}`);
    expect(s.requests.some((r) => r.webSearch !== undefined)).toBe(true);
  });

  it('the long ideas ask: search offered, the done list goes to the model, a done place is not sent', async () => {
    const s = stand(
      [
        'a chill one, then:',
        '[map: Time Out Market, Cais do Sodré]',
        'time out market for lunch by the river',
        '[map: Jardim da Estrela, Estrela]',
        'jardim da estrela: shady park, kiosk coffee, very slow pace',
        '[map: MAAT, Belém riverside]',
        'maat: the wavy museum on the water, the roof walk is free',
      ].join('\n'),
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    const turn = await h.say('h_dean', `Trav ${LONG_LIVE.text}`);
    expect(s.requests[0]!.webSearch).toBeDefined();
    // T-272: the list is in the member's turn as data; the system prompt has the fixed line only
    expect(s.requests[0]!.system).toContain(ALREADY_DONE_SYSTEM_LINE);
    expect(s.requests[0]!.system).not.toContain(alreadyDoneBlock(LONG_LIVE.alreadyDone!));
    expect(JSON.stringify(s.requests[0]!.messages[0])).toContain(
      JSON.stringify(alreadyDoneBlock(LONG_LIVE.alreadyDone!)).slice(1, -1),
    );
    expect(s.requests[0]!.system).toContain("if they say what they've already done or seen");
    const texts = groupTexts(turn);
    expect(texts).toHaveLength(2);
    expect(texts.join('\n')).not.toMatch(/time out/i);
    expect(texts[0]!.startsWith('a chill one, then:\njardim da estrela')).toBe(true);
  });

  it('offline: the long ideas ask gets the bookings-off ideas line, which suggests nothing already done', async () => {
    const h = harness({ runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', `Trav ${LONG_LIVE.text}`);
    const texts = groupTexts(turn);
    expect(texts).toEqual([SUGGEST_OFF_TEXT]);
    for (const d of LONG_LIVE.alreadyDone!) expect(texts[0]!.toLowerCase()).not.toContain(d);
  });

  it('"what else can you do?": no search tool, the normal tools stay', async () => {
    const s = stand('i keep the tab, split costs, track who is in, and answer questions');
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', '@trav what else can you do?');
    for (const r of s.requests) expect(r.webSearch).toBeUndefined();
  });
});

describe('minors on the newly searching paths (T-238)', () => {
  it('fixtures ask in a family group: search offered with the minors rule; a bar and beer reply is held', async () => {
    const s = stand(
      'benfica host porto saturday 8pm at the luz, per the club site. watch it at the sports bar on the corner, cheap beer and shots',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    familyMode(h);
    const turn = await h.say('h_dean', `Trav ${FIXTURES_LIVE.text}`);
    expect(s.requests[0]!.webSearch).toBeDefined();
    expect(s.requests[0]!.system).toContain('the minors rule holds for anything you found');
    expect(groupTexts(turn).join('\n')).not.toMatch(/beer|shots|\bbar\b/i);
    expect(outboundGroup(h)).not.toMatch(/beer|shots|\bbar\b/i);
  });

  it('the long ideas ask in a family group: a night-out place is not split, has no maps link, and is held', async () => {
    const s = stand(
      [
        'two for today:',
        '[map: Jardim da Estrela, Estrela]',
        'jardim da estrela: shady park, kiosk coffee',
        '[map: Pensão Amor, Cais do Sodré]',
        'pensão amor: cocktail bar open till 3am, dj on weekends',
      ].join('\n'),
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    familyMode(h);
    await h.say('h_dean', `Trav ${LONG_LIVE.text}`);
    expect(s.requests[0]!.webSearch).toBeDefined();
    const out = outboundGroup(h);
    expect(out).not.toContain(MAPS_SEARCH_BASE);
    expect(out).not.toMatch(/cocktail|dj on|till 3am/i);
    expect(out).not.toContain('[map:');
  });

  it('an open question in a family group: a wine bar answer gets no link and is held', async () => {
    const s = stand(
      '[map: Wine Bar do Castelo, Alfama]\nwine bar do castelo: open christmas day till 1am',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    familyMode(h);
    expect(webSearchAskKind("what's open on christmas day around here?")).toBe('question');
    await h.say('h_dean', "@trav what's open on christmas day around here?");
    expect(s.requests[0]!.webSearch).toBeDefined();
    const out = outboundGroup(h);
    expect(out).not.toContain(MAPS_SEARCH_BASE);
    expect(out).not.toMatch(/wine bar/i);
  });

  it('the same open question in an all-adult group: the place goes out with its link (control)', async () => {
    const s = stand(
      '[map: Manteigaria, Chiado]\nmanteigaria: open christmas morning, per their site',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    const turn = await h.say('h_dean', "@trav what's open on christmas day around here?");
    const texts = groupTexts(turn);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.split('\n').at(-1)!.startsWith(MAPS_SEARCH_BASE)).toBe(true);
  });
});

describe("an open question that answers one of Trav's cards (T-238 r2 flaw 2)", () => {
  const RAZZ = "@trav get the 5 of us Razzmatazz tickets, Henry's sick";

  it.each([
    'can we do 4 instead?',
    'is that refundable?',
    'is that with fees?',
    'how much each?',
    'wait which night is that for?',
    // own paraphrases with an outside-world word, so only the pending proposal keeps them off search
    'is the venue open late that night?',
    'how far is the club from the flat?',
  ])(
    'a pending proposal, no quote-reply: "%s" keeps the normal turn and the proposal tools',
    async (follow) => {
      const s = stand('ok');
      const h = harness({ model: s.model, runtime: { webSearch: webConfig() } });
      await h.say('h_dean', RAZZ);
      expect(h.pending().length).toBeGreaterThan(0);
      h.clock.advanceMs(60 * 1000);
      const before = s.requests.length;
      await h.say('h_chase', `@trav ${follow}`);
      const after = s.requests.slice(before);
      expect(after.length).toBeGreaterThan(0);
      for (const r of after) {
        expect(r.webSearch).toBeUndefined();
        expect(r.tools.map((t) => t.name)).toContain('get_pending_proposals');
      }
    },
  );

  it('a quote-reply to a card keeps the normal turn', async () => {
    const s = stand('ok');
    const h = harness({ model: s.model, runtime: { webSearch: webConfig() } });
    const asked = await h.say('h_dean', RAZZ);
    const card = asked.outbound.find(
      (o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group' && o.card !== undefined,
    );
    expect(card).toBeDefined();
    const before = s.requests.length;
    await h.say('h_chase', '@trav is the venue open late that night?', {
      replyToMessageId: card!.id,
    });
    for (const r of s.requests.slice(before)) expect(r.webSearch).toBeUndefined();
  });

  it('control: the same outside-world question with nothing pending is offered search', async () => {
    const s = stand('ok');
    const h = harness({ model: s.model, runtime: { webSearch: webConfig() } });
    await h.say('h_chase', '@trav how far is the club from the flat?');
    expect(s.requests.some((r) => r.webSearch !== undefined)).toBe(true);
  });

  it("r3: Trav's question makes only a fragment, or the asked member's quick reply, an answer", async () => {
    const s = stand('want me to find lunch nearby too?');
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', '@trav any good bakeries near the beach?');
    const offered = async (from: string, q: string): Promise<boolean> => {
      const before = s.requests.length;
      await h.say(from, `@trav ${q}`);
      return s.requests.slice(before).some((r) => r.webSearch !== undefined);
    };
    // the member Trav asked, inside the reply window: an answer
    h.clock.advanceMs(30 * 1000);
    expect(await offered('h_dean', 'do we need cash on the island?')).toBe(false);
    // someone else, right away, with a real question: searches
    expect(await offered('h_chase', 'is the beach safe for swimming today?')).toBe(true);
  });

  it('r3: hours after a Trav question, real asks search; a bare fragment is still an answer', async () => {
    const s = stand("everything i had in mind, you've already done. want ideas a bit further out?");
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', '@trav any good bakeries near the beach?');
    for (const q of [
      "when's sporting's next match at alvalade",
      'what time is the benfica game saturday?',
      'is the beach safe for swimming today?',
      'do we need cash on the island?',
      'any kid friendly restaurants near grace bay?',
      'when is low tide?',
      'is the museum free?',
      "any fireworks for new year's eve?",
    ]) {
      // each stand-in reply asks again; hours pass before the next ask
      h.clock.advanceMs(3 * 60 * 60 * 1000);
      const before = s.requests.length;
      await h.say('h_dean', `@trav ${q}`);
      expect(
        s.requests.slice(before).some((r) => r.webSearch !== undefined),
        q,
      ).toBe(true);
    }
    const before = s.requests.length;
    await h.say('h_dean', '@trav the museum one?');
    for (const r of s.requests.slice(before)) expect(r.webSearch).toBeUndefined();
  });
});

describe('T-238 r2: money, already-done fallback and the gate on the done list', () => {
  it.each(['are we even?', 'how much did we spend on food?', 'is dinner still at 8?'])(
    'flaw 4: "%s" is never offered search; a chat turn keeps get_balances',
    async (q) => {
      const s = stand('ok');
      const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
      await h.say('h_dean', `@trav ${q}`);
      for (const r of s.requests) {
        expect(r.webSearch).toBeUndefined();
        expect(r.tools.map((t) => t.name)).toContain('get_balances');
      }
    },
  );

  it('flaw 5: every marked place already done: the reply names none of them', async () => {
    const s = stand(
      [
        'two for today:',
        '[map: Time Out Market, Cais do Sodré]',
        'time out market for lunch by the river',
        '[map: LX Factory, Alcântara]',
        'lx factory for the bookshop',
      ].join('\n'),
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', `Trav ${LONG_LIVE.text}`);
    const out = outboundGroup(h);
    expect(out).toContain(ALL_PLACES_DONE_TEXT);
    expect(out).not.toMatch(/time out|lx factory|\[map:/i);
  });

  it('flaw 5: a reply that is not split (a mid-sentence marker) drops the done place too', async () => {
    const s = stand(
      'try [map: Time Out Market, Cais do Sodré] for lunch, then [map: Jardim da Estrela, Estrela] for a slow afternoon\n[map: LX Factory, Alcântara]\nlx factory for the bookshop',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say('h_dean', `Trav ${LONG_LIVE.text}`);
    const out = outboundGroup(h);
    expect(out).not.toMatch(/time out|lx factory|\[map:/i);
  });

  it('flaw 7: a message the gate refuses never puts its list in the prompt', async () => {
    const s = stand('ok');
    const h = harness({ model: s.model, runtime: { bookings: 'off', webSearch: webConfig() } });
    await h.say(
      'h_dean',
      "@trav we've done roast henry about his weight, alfama. what should we do today?",
    );
    for (const r of s.requests) {
      expect(r.system).not.toContain(ALREADY_DONE_SYSTEM_LINE);
      expect(JSON.stringify(r.messages)).not.toContain('already done (places');
    }
  });
});
