/**
 * T-271 r2 (flaws 2, 3, 4) with web search on: the real live model client
 * over a fake transport (no network, no key), the Barcelona trip (Spain has
 * an entry: 112). A hospital ask left to the search turn gets the plain
 * number line first and the search turn then runs; a nearest-place ask the
 * search turn would not take ("the closest pharmacy", an answer to Trav's
 * own question) gets the essentials line; an emergency-shaped line gets the
 * number first and then its normal turn.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Message,
  MessageCreateParamsNonStreaming,
} from '@anthropic-ai/sdk/resources/messages/messages';
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { createFileSpendGuard, DEFAULT_MODEL_PRICING, readModelEnv } from '../model/client.js';
import { createLiveModelClient } from '../model/live.js';
import { harness } from '../runtime.testkit.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';

const NUMBER_LINE =
  "if it's urgent, call 112 for police, ambulance or fire\n112 from my notes (dec 2026)";

function msg(content: unknown[]): Message {
  return {
    id: 'msg_t',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content,
    stop_reason: 'end_turn',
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

interface Live {
  readonly model: ModelClient;
  readonly chats: MessageCreateParamsNonStreaming[];
  readonly dir: string;
}

/** The interpreter is always sent to chat; chat calls answer `reply`. */
function live(reply: (n: number) => string): Live {
  const dir = mkdtempSync(join(tmpdir(), 'trav-ess-live-'));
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
      createMessage(params) {
        const names = (params.tools ?? []).map((t) => ('name' in t ? t.name : ''));
        if (names.includes('pass_to_chat'))
          return Promise.resolve(
            msg([
              { type: 'tool_use', id: 'toolu_i', name: 'pass_to_chat', input: { about: 'other' } },
            ]),
          );
        chats.push(structuredClone(params));
        return Promise.resolve(
          msg([{ type: 'text', text: reply(chats.length - 1), citations: null }]),
        );
      },
    },
  });
  return { model, chats, dir };
}

function setup(l: Live) {
  return harness({
    model: l.model,
    runtime: {
      bookings: 'off',
      webSearch: {
        ...WEB_SEARCH_OFF,
        enabled: true,
        injectionLogPath: join(l.dir, 'injection-log.jsonl'),
      },
    },
  });
}

const texts = (t: TurnResult): string[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);

const offersSearch = (p: MessageCreateParamsNonStreaming): boolean =>
  (p.tools ?? []).some((t) => 'type' in t && String(t.type).startsWith('web_search'));

describe('T-271 with web search on', () => {
  it('flaw 2: a hospital ask: the number line goes out first, then the search turn runs', async () => {
    const l = live(() => 'the big one near you is hospital clínic, per its site');
    const h = setup(l);
    const turn = await h.say('h_dean', "@trav where's the nearest hospital?");
    const out = texts(turn);
    expect(out[0]).toBe(NUMBER_LINE);
    expect(out.length).toBeGreaterThan(1);
    expect(out.slice(1).join('\n')).toContain('hospital clínic');
    expect(l.chats).toHaveLength(1);
    expect(offersSearch(l.chats[0]!)).toBe(true);
    expect(turn.note ?? '').not.toMatch(/^essentials/u);
  });

  it('flaw 2: a pharmacy ask goes to the search turn alone', async () => {
    const l = live(() => 'farmàcia clapés on la rambla is open late, per its site');
    const h = setup(l);
    const out = texts(await h.say('h_dean', "@trav where's the nearest pharmacy?"));
    expect(out).not.toContain(NUMBER_LINE);
    expect(l.chats).toHaveLength(1);
    expect(offersSearch(l.chats[0]!)).toBe(true);
  });

  it('flaw 3: "the closest pharmacy" is not a search ask, so essentials answers it', async () => {
    const l = live(() => 'should not be asked');
    const h = setup(l);
    const turn = await h.say('h_dean', '@trav the closest pharmacy');
    expect(turn.note).toBe('essentials:nearest:pharmacy');
    expect(texts(turn)[0]).toMatch(/^can't look up the nearest pharmacy from here/u);
    expect(l.chats).toHaveLength(0);
  });

  it("flaw 3: right after Trav asked this member something, the search turn won't run, so essentials answers", async () => {
    const l = live(() => 'fancy or casual tonight?');
    const h = setup(l);
    await h.say('h_dean', '@trav what should we do tonight?');
    expect(l.chats).toHaveLength(1);
    const turn = await h.say('h_dean', "@trav where's the nearest pharmacy?");
    expect(turn.note).toBe('essentials:nearest:pharmacy');
    expect(l.chats).toHaveLength(1);
  });

  it('flaw 4: an emergency-shaped line: the number first, then its normal turn', async () => {
    const l = live(() => 'on it. keep them still and cool, help is the number above');
    const h = setup(l);
    for (const ask of ['@trav someone is hurt', "@trav chase got stung, where's the hospital"]) {
      const before = l.chats.length;
      const out = texts(await h.say('h_dean', ask));
      expect(out[0]).toBe(NUMBER_LINE);
      expect(l.chats.length).toBe(before + 1);
    }
    const plain = texts(await h.say('h_dean', '@trav that dinner bill hurt'));
    expect(plain).not.toContain(NUMBER_LINE);
  });
});
