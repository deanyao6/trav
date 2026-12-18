/**
 * Integration of T-276, T-244, T-274, T-299, T-292 and T-293 (merged together
 * without a joint review): the behaviours that cross branch lines, through the
 * real agent loop (`createTravRuntime`, offline, TRAV_OFFLINE=1, no network;
 * the stand-in model reports itself as live only so the web search gate can
 * be observed).
 *
 *  - The Turks and Caicos family chat (Lily, 14): Chalk Sound directions
 *    (T-293), a pharmacy maps link (T-292), a bar ask gets the family line and
 *    no link, a ride ask uses the T-253 fare table, never an Uber link.
 *  - Barcelona with Trav's place question open (T-276): a ride (T-274),
 *    directions, tickets or spend (T-244) ask is not taken as the answer; the
 *    turn is the one the hook-off runtime gives.
 *  - The operator's "spend" DM still answers with a place question open.
 *
 * The T-299 morning in a family group is covered in
 * `recaps/morningNoIdeas.test.ts` (a family pot with a minor, the meaning
 * check on) and its lines are pinned in `personality/fixedLines.minors.test.ts`.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, OutboundMessage, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { BARCELONA_NOW, createTravRuntime } from './compose.js';
import type { TurnResult } from './loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from './model/client.js';
import { MAPS_DIRECTIONS_BASE, MAPS_SEARCH_BASE, mapsLink } from './places/maps.js';
import { familyCheckStandIn, harness, offlineModel, tempStateDir } from './runtime.testkit.js';
import { WEB_SEARCH_OFF } from './websearch/index.js';
import type { WebSearchConfig } from './websearch/index.js';

// ---------- a stand-in live model whose chat reply the test sets ----------

interface Stand {
  readonly model: ModelClient;
  readonly chats: CompletionRequest[];
  /** The next chat call's reply (or the n-th, from `replies`). */
  reply: string;
  replies?: readonly string[];
}

function stand(now: IsoDateTime): Stand {
  const inner = offlineModel(createSimulatedClock(now));
  const s: Stand = {
    chats: [],
    reply: '',
    model: {
      mode: 'live',
      async complete(req): Promise<CompletionResponse> {
        const base = {
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'live' as const,
          scriptKey: 'x',
        };
        if (req.systemPromptId === 'interpret_v1')
          return {
            ...base,
            text: '',
            toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
          };
        if (req.jsonSchema !== undefined) return inner.complete(req);
        const n = s.chats.length;
        if (req.systemPromptId === 'group_chat_v1') s.chats.push(req);
        const text =
          s.replies !== undefined ? s.replies[Math.min(n, s.replies.length - 1)]! : s.reply;
        return { ...base, text, toolCalls: [] };
      },
      classify: (req) => inner.classify(req),
    },
  };
  return s;
}

function webConfig(): WebSearchConfig {
  const dir = mkdtempSync(join(tmpdir(), 'trav-integration-'));
  return { ...WEB_SEARCH_OFF, enabled: true, injectionLogPath: join(dir, 'inj.jsonl') };
}

const groupTexts = (t: TurnResult): string[] =>
  t.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text);

// ---------- the Turks and Caicos family chat ----------

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', '..', '..', 'fixtures', 'groups', 'turks-and-caicos.json'),
    'utf8',
  ),
) as GroupFixture;
/** Mid-trip (the fixture's trip runs 20 to 27 June 2026). */
const TCI_NOW: IsoDateTime = '2026-06-22T15:00:00-04:00';

const CHALK_ANSWER =
  '[map: Chalk Sound, Providenciales, beach]\nabout 20 min by car from grace bay, park at sapodilla bay';
const PHARMACY_REPLY = [
  'closest to grace bay:',
  '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]',
  'graceway iga pharmacy: inside the big supermarket, open till 7',
].join('\n');
const PHARMACY_LINK = mapsLink('Graceway IGA Pharmacy, Leeward Highway', TCI.trip.city)!;

function tciWorld() {
  const clock = createSimulatedClock(TCI_NOW);
  const ids = createDeterministicIdGenerator('xb');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(TCI.group);
  for (const m of TCI.members) stores.group.members.upsert(m);
  stores.group.trips.create(TCI.trip);
  for (const a of TCI.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: TCI.group.conversationId,
        participants: TCI.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const s = stand(TCI_NOW);
  const check = familyCheckStandIn(s.model, 'no');
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    webSearch: webConfig(),
  });
  return {
    s,
    check,
    async say(
      from: string,
      text: string,
      reply = '',
    ): Promise<{ turn: TurnResult; out: string[] }> {
      // well past any reply window, so each line is read on its own
      clock.advanceMs(20 * 60_000);
      s.reply = reply;
      const turn = await runtime.agent.handleInbound(await channel.injectMessage({ from, text }));
      return { turn, out: groupTexts(turn) };
    },
  };
}

describe('integration: the TCI family chat (T-292, T-293, T-253, T-276)', () => {
  it('one conversation: directions to Chalk Sound, the pharmacy link, a bar ask, a fare and an uber ask', async () => {
    const w = tciWorld();

    // T-293: a way-there ask with no start named is the directions answer, never the airport fare
    const chalk = await w.say('h_mom', '@trav how do we get to chalk sound', CHALK_ANSWER);
    expect(chalk.turn.note ?? '').not.toMatch(/^rides:/u);
    const chalkAll = chalk.out.join('\n');
    expect(chalkAll).toContain(`${MAPS_DIRECTIONS_BASE}`);
    expect(chalkAll).toContain('destination=Chalk+Sound');
    expect(chalkAll).not.toMatch(/\$\d|airport to/u);

    // T-292: the pharmacy answer ends in its maps link, after the model draft was family-checked
    const checksBefore = w.check.calls.length;
    const pharmacy = await w.say('h_dad', "@trav where's the nearest pharmacy?", PHARMACY_REPLY);
    expect(pharmacy.out.at(-1)!.split('\n').at(-1)).toBe(PHARMACY_LINK);
    expect(w.check.calls.length).toBeGreaterThan(checksBefore);

    // a bar ask: the family line, no link, no model draft with a bar in it
    const chats = w.s.chats.length;
    const bar = await w.say(
      'h_dad',
      '@trav any good bars near grace bay?',
      '[map: Danny Buoys, Grace Bay, bar]\ndanny buoys: cold beers',
    );
    expect(bar.turn.note).toBe('refusal:minor_nightlife');
    expect(bar.out.length).toBeGreaterThan(0);
    const barAll = bar.out.join('\n');
    expect(barAll).not.toMatch(/https?:\/\//u);
    expect(barAll).not.toMatch(/danny|beer/iu);
    expect(w.s.chats.length).toBe(chats);

    // T-253 on Provo (T-274 is Lisbon and Barcelona only): the fare table, no Uber link
    const fare = await w.say('h_dad', '@trav how much is a cab to grace bay');
    expect(fare.turn.note).toBe('rides:fare');
    expect(fare.out.join('\n')).toContain('airport to Grace Bay');
    expect(fare.out.join('\n')).toContain('no Uber or Lyft on Provo');
    expect(fare.out.join('\n')).not.toMatch(/uber\.com|https?:\/\//u);

    const uber = await w.say('h_dean', '@trav can we get an uber to grace bay?');
    expect(uber.turn.note ?? '').toMatch(/^rides:/u);
    expect(uber.out.join('\n')).not.toMatch(/uber\.com|€/u);

    // and the directions answer is still a directions answer after all of that
    const again = await w.say('h_lily', '@trav how do we get to chalk sound?', CHALK_ANSWER);
    expect(again.out.join('\n')).toContain('destination=Chalk+Sound');
    expect(again.out.join('\n')).not.toContain(MAPS_SEARCH_BASE);
  });
});

// ---------- Barcelona with Trav's place question open (T-276) ----------

const ASK = 'Trav where can we go for pastel de nata near the sunset place?';
const QUESTION =
  'which sunset spot do you mean, a miradouro in town or out on the coast? i can find natas near either';
const PLACES = [
  'out there it is more travesseiros than natas, but:',
  '[map: Piriquita, Sintra]',
  'piriquita in sintra town, about 20 min from the beach, natas are solid too',
].join('\n');

interface Played {
  readonly notes: (string | undefined)[];
  readonly turns: unknown[];
  readonly requests: string;
  readonly searchOffered: boolean[];
}

/** Dean asks, Trav asks which spot, then Dean sends `next` (in the group, or as a DM). */
async function play(next: string, o: { off: boolean; dm?: boolean }): Promise<Played> {
  const s = stand(BARCELONA_NOW);
  s.replies = [QUESTION, PLACES];
  const h = harness({
    model: s.model,
    runtime: {
      bookings: 'off',
      webSearch: webConfig(),
      ...(o.off ? { placeAnswers: 'off' as const } : {}),
    },
  });
  const first = await h.say('h_dean', ASK);
  expect(groupTexts(first).join('\n')).toContain('?');
  h.clock.advanceMs(30_000);
  const second = o.dm === true ? await h.dm('h_dean', next) : await h.say('h_dean', next);
  const turns = [first, second].map((t) => ({
    note: t.note,
    silent: t.silent,
    toolCalls: t.toolCalls,
    out: t.outbound.map((x) => (isReaction(x) ? ['reaction', x] : [x.to, x.text])),
  }));
  return {
    notes: [first.note, second.note],
    turns,
    requests: JSON.stringify(h.model.completions),
    searchOffered: s.chats.map((c) => c.webSearch !== undefined),
  };
}

describe('integration: an open place question never swallows a rule-owned ask (T-276 with T-274, T-243, T-244)', () => {
  it('control: the real answer is inherited (the comparison can tell)', async () => {
    const on = await play('north - towards praia das macas.', { off: false });
    const off = await play('north - towards praia das macas.', { off: true });
    expect(on.turns[1]).not.toEqual(off.turns[1]);
    expect(on.searchOffered.at(-1)).toBe(true);
  });

  it.each([
    ['T-274 ride fare', '@trav how much is a taxi to sagrada família?', 'rides:links:fare'],
    ['T-274 ride action', '@trav get us an uber to park guell', 'rides:links:ride_action'],
    ['directions', '@trav how do we get to park guell?', undefined],
    ['T-243 tickets', '@trav how much are tickets for the barca match?', undefined],
    ['T-244 spend (group)', '@trav spend', 'spend:group'],
  ] as const)('%s: the turn is the hook-off turn', async (_name, line, note) => {
    const on = await play(line, { off: false });
    const off = await play(line, { off: true });
    expect(on).toEqual(off);
    if (note !== undefined) expect(on.notes[1]).toBe(note);
  });

  it("T-244: the operator's spend DM still answers with the place question open; a member is deflected", async () => {
    const on = await play('spend', { off: false, dm: true });
    const off = await play('spend', { off: true, dm: true });
    expect(on).toEqual(off);
    expect(on.notes[1]).toBe('spend:answer');

    const h = harness({ runtime: { bookings: 'off' } });
    const chase = await h.dm('h_chase', 'spend');
    expect(chase.note).toBe('spend:not_for_you');
    expect(chase.outbound.map((o) => (isReaction(o) ? '' : o.text)).join('\n')).not.toMatch(
      /\$\d/u,
    );
  });
});
