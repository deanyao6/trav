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
 *
 * Second batch (T-289, T-296, T-294 and T-301 on top of the above):
 *  - T-294 in the TCI family chat with T-292, T-293 and T-276: prose left
 *    after a dropped bar still goes, a lone opener becomes the held-reply
 *    fallback, the pharmacy link and the Chalk Sound directions stand, and a
 *    confirmed adult's own DM bar ask is answered there and nowhere else.
 *  - T-289's attendance turn next to a ride (T-274), spend (T-244) or place
 *    answer (T-276) ask in an adult group; in a family or unconfirmed-age
 *    group an attendance clause changes nothing.
 *  - T-296 with T-299: a provisioned (`planning`) trip mid-dates gets one
 *    morning per local morning; roast stays blocked with a minor.
 *  - T-301 with T-290: the new FX rate line on a drink-named expense in a
 *    family group still goes out as a ledger record.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  Expense,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  Trip,
} from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  DEFAULT_GROUP_SETTINGS,
  defaultSpendingPolicy,
  isReaction,
  money,
  safety,
  tripStatusAt,
} from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel, ECB_REFERENCE_SOURCE } from '@trav/adapters';
import { BARCELONA_NOW, createTravRuntime } from './compose.js';
import type { TurnResult } from './loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from './model/client.js';
import { sendOutbound } from './outbound/send.js';
import { MAPS_DIRECTIONS_BASE, MAPS_SEARCH_BASE, mapsLink } from './places/maps.js';
import { MORNING_IDEAS_PROMPT_ID, MORNING_SENT_NS } from './recaps/morningIdeas.js';
import { renderExpenseLogged } from './render/expenseConfirm.js';
import { voiceViolations } from './render/lint.js';
import { familyCheckStandIn, harness, offlineModel, tempStateDir } from './runtime.testkit.js';
import { ALL_AGES_DM_MINOR_TEXT, ROAST_MINOR_TEXT } from './settings/text.js';
import { renderExpenseLoggedText } from './tools/ledger.js';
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
  const transcript = (lane: 'group' | 'dm', handle?: string): string[] =>
    channel
      .transcript()
      .filter(
        (e) =>
          e.direction === 'outbound' &&
          e.lane === lane &&
          (handle === undefined || JSON.stringify(e).includes(`"${handle}"`)),
      )
      .map((e) => ('text' in e ? String(e.text) : ''));
  return {
    s,
    check,
    runtime,
    groupOut: () => transcript('group'),
    dmOut: (handle: string) => transcript('dm', handle),
    async dm(from: string, text: string, reply = ''): Promise<TurnResult> {
      clock.advanceMs(20 * 60_000);
      s.reply = reply;
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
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

// ====================== second batch: T-289, T-296, T-294, T-301 ======================

// ---------- T-294 in the TCI family chat (with T-292, T-293, T-276) ----------

/** The QA checkpoint's stand-in reply: an opener, then one bar. */
const QA_BAR_REPLY = [
  'for the two of you:',
  '[map: Infiniti Bar, Grace Bay Club, bar]',
  'infiniti bar: long infinity-edge bar on the beach, cocktails at sunset',
].join('\n');
const QA_BAR_DM =
  'for the two of you:\ninfiniti bar: long infinity-edge bar on the beach, cocktails at sunset';
// T-365: a line with a subject of its own (a subjectless stub now goes with the dropped place)
const PROSE = 'the airport is about 15 min by taxi from the hotel.';
const PROSE_THEN_BAR = `${PROSE}\n[map: Danny Buoys, Grace Bay, bar]\ndanny buoys: rum punch on the way back`;
const OPENER_ALONE = /^[^\n]*:\s*$/u;
const BAR_WORDS = /infiniti|cocktail|danny|rum punch/iu;

describe('integration: T-294 in the TCI family chat (with T-292, T-293, T-276)', () => {
  it('prose after a dropped bar goes, a lone opener becomes the fallback, the pharmacy link and directions stand', async () => {
    const w = tciWorld();

    // prose left once the bar is dropped by kind still goes (T-294 r2), nothing of the bar
    const prose = await w.say('h_mom', '@trav how far is the airport?', PROSE_THEN_BAR);
    expect(prose.out.join('\n')).toContain(PROSE);
    expect(prose.out.join('\n')).not.toMatch(BAR_WORDS);

    // only an opener left: never sent alone, the held-reply fallback answers in the group
    const sunset = await w.say('h_mom', '@trav somewhere nice for sunset tonight?', QA_BAR_REPLY);
    expect(sunset.out.length).toBeGreaterThan(0);
    for (const t of sunset.out) {
      expect(t).not.toMatch(OPENER_ALONE);
      expect(t).not.toMatch(BAR_WORDS);
    }
    expect(sunset.out.join('\n')).toMatch(/^for the four of you: /u);

    // T-292: the pharmacy answer still ends in its maps link
    const pharmacy = await w.say('h_dad', "@trav where's the nearest pharmacy?", PHARMACY_REPLY);
    expect(pharmacy.out.at(-1)!.split('\n').at(-1)).toBe(PHARMACY_LINK);

    // T-293: "how do we get to chalk sound" is still the directions answer
    const chalk = await w.say('h_mom', '@trav how do we get to chalk sound', CHALK_ANSWER);
    expect(chalk.turn.note ?? '').not.toMatch(/^rides:/u);
    expect(chalk.out.join('\n')).toContain(MAPS_DIRECTIONS_BASE);
    expect(chalk.out.join('\n')).toContain('destination=Chalk+Sound');

    for (const t of [...w.groupOut(), ...w.dmOut('h_lily')]) expect(t).not.toMatch(BAR_WORDS);
    expect(w.dmOut('h_lily')).toEqual([]);
  });

  it('Mom\'s own DM "find us a bar for tonight, just me and dad": the bar, in her DM only', async () => {
    const w = tciWorld();
    const groupBefore = w.groupOut().length;
    const turn = await w.dm('h_mom', 'find us a bar for tonight, just me and dad', QA_BAR_REPLY);
    const sent = turn.outbound.filter((o): o is OutboundMessage => !isReaction(o));
    expect(sent.map((o) => o.text)).toEqual([QA_BAR_DM]);
    expect(sent.every((o) => o.to.kind === 'member' && o.to.memberId === 'mem_tci_mom')).toBe(true);
    expect(w.groupOut().length).toBe(groupBefore);
    expect(w.dmOut('h_lily')).toEqual([]);

    // the same ask in Lily's DM: the all-ages line, no bar
    const lily = await w.dm('h_lily', 'find us a bar for tonight, just me and dad', QA_BAR_REPLY);
    const lilyTexts = lily.outbound.filter((o): o is OutboundMessage => !isReaction(o));
    expect(lilyTexts.map((o) => o.text)).toEqual([ALL_AGES_DM_MINOR_TEXT]);
    expect(w.groupOut().length).toBe(groupBefore);
  });
});

// ---------- T-289's attendance turn next to T-274, T-244 and T-276 ----------

interface LiveSeen {
  readonly model: ModelClient;
  /** Per chat call: whether `set_attendance` was offered, and whether search was. */
  readonly attendance: boolean[];
  readonly search: boolean[];
}

function liveSeen(replies: readonly string[]): LiveSeen {
  const inner = offlineModel(createSimulatedClock(BARCELONA_NOW));
  const attendance: boolean[] = [];
  const search: boolean[] = [];
  return {
    attendance,
    search,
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
        const n = attendance.length;
        if (req.systemPromptId === 'group_chat_v1') {
          attendance.push((req.tools ?? []).some((t) => t.name === 'set_attendance'));
          search.push(req.webSearch !== undefined);
        }
        return { ...base, text: replies[Math.min(n, replies.length - 1)]!, toolCalls: [] };
      },
      classify: (req) => inner.classify(req),
    },
  };
}

function bcn(replies: readonly string[] = ['noted']) {
  const seen = liveSeen(replies);
  const h = harness({ model: seen.model, runtime: { bookings: 'off', webSearch: webConfig() } });
  return { h, seen };
}

describe('integration: T-289 attendance with rides (T-274), spend (T-244) and a place answer (T-276), adult group', () => {
  it('"dad can\'t make it. how much is a cab to the airport?": the attendance turn; the bare ride ask is still the fare rule', async () => {
    const { h, seen } = bcn();
    const both = await h.say(
      'h_dean',
      "@trav dad can't make it. how much is a cab to the airport?",
    );
    expect(both.note).toBe('model:text');
    expect(seen.attendance).toEqual([true]);
    expect(seen.search).toEqual([false]);
    expect(groupTexts(both)).toEqual(['noted']);

    const bare = bcn();
    const fare = await bare.h.say('h_dean', '@trav how much is a cab to the airport?');
    expect(fare.note).toBe('rides:links:fare');
    expect(groupTexts(fare).join('\n')).toContain('taxi from the centre to the airport');
  });

  it('"henry\'s out. spend": the attendance turn, never a cost figure; a bare "spend" is still deflected in the group', async () => {
    const { h, seen } = bcn();
    const both = await h.say('h_dean', "@trav henry's out. spend");
    expect(both.note ?? '').not.toMatch(/^spend:/u);
    expect(seen.attendance).toEqual([true]);
    for (const t of groupTexts(both)) expect(t).not.toMatch(/\$\d|budget|cost/iu);

    const bare = bcn();
    const spend = await bare.h.say('h_dean', '@trav spend');
    expect(spend.note).toBe('spend:group');
  });

  it("the answer to Trav's place question with an attendance clause: the attendance turn, no inherited search", async () => {
    const { h, seen } = bcn([QUESTION, 'noted']);
    await h.say('h_dean', ASK);
    h.clock.advanceMs(30_000);
    await h.say('h_dean', "henry can't make it. north - towards praia das macas.");
    expect(seen.attendance).toEqual([false, true]);
    expect(seen.search).toEqual([true, false]);

    // control: the plain answer still inherits the search (T-276)
    const plain = bcn([QUESTION, 'noted']);
    await plain.h.say('h_dean', ASK);
    plain.h.clock.advanceMs(30_000);
    await plain.h.say('h_dean', 'north - towards praia das macas.');
    expect(plain.seen.search).toEqual([true, true]);
  });
});

describe('integration: T-289 in a family or unconfirmed-age group: an attendance clause changes nothing', () => {
  const TICKETS = "tickets are about $25 on the venue's site, doors at 8";

  it('TCI family: the tickets ask with and without "dad can\'t make it." takes the same turn', async () => {
    const ask = '@trav how much are tickets for the junkanoo show?';
    const a = tciWorld();
    const plain = await a.say('h_mom', ask, TICKETS);
    const b = tciWorld();
    const withClause = await b.say('h_mom', `@trav dad can't make it. ${ask.slice(6)}`, TICKETS);
    expect(withClause.turn.note).toBe(plain.turn.note);
    expect(withClause.out).toEqual(plain.out);
    expect(b.s.chats.every((c) => !(c.tools ?? []).some((t) => t.name === 'set_attendance'))).toBe(
      true,
    );
  });

  it('Barcelona with one age unconfirmed: "henry can\'t make it. how much are razzmatazz tickets?" is the tickets turn, as without the clause', async () => {
    const run = async (text: string) => {
      const { h, seen } = bcn(['noted']);
      const g = h.runtime.stores.group;
      const groupId = 'grp_barcelona';
      const crowley = g.members.listByGroup(groupId).find((m) => m.memberId === 'mem_crowley')!;
      const { birthDate: _b, ...rest } = crowley;
      g.members.upsert({ ...rest, ageBand: 'unknown' });
      const seeded = g.groups.get(groupId)!;
      g.groups.update({ ...seeded, settings: { ...seeded.settings, allAdultsConfirmed: false } });
      const group = g.groups.get(groupId)!;
      expect(safety.groupAgeUnconfirmed(group, g.members.listByGroup(groupId), BARCELONA_NOW)).toBe(
        true,
      );
      const turn = await h.say('h_dean', text);
      return { note: turn.note, out: groupTexts(turn), attendance: seen.attendance };
    };
    const plain = await run('@trav how much are razzmatazz tickets?');
    const withClause = await run("@trav henry can't make it. how much are razzmatazz tickets?");
    expect(plain.note).toMatch(/^model:tickets/u);
    expect(withClause.note).toBe(plain.note);
    expect(withClause.out).toEqual(plain.out);
    expect(withClause.attendance.every((x) => !x)).toBe(true);
  });
});

// ---------- T-296 with T-299: a provisioned trip mid-dates ----------

const PROV_G = 'grp_prov';
const PROV_CONV = 'conv_prov';
const PROV_TRIP: Trip = {
  tripId: 'trip_prov',
  groupId: PROV_G,
  name: 'Turks and Caicos',
  city: 'Providenciales',
  countryCode: 'TC',
  timeZone: 'America/Grand_Turk',
  startDate: '2026-12-27',
  endDate: '2027-01-03',
  currency: 'USD',
  status: 'planning',
  familyTab: true,
  createdBy: 'mem_sam',
  createdAt: '2026-11-01T10:00:00+00:00',
};

/** `hh:mm` in Providenciales (UTC-5) as a UTC instant, as the server's clock writes it. */
function provo(date: string, hh: number, mm = 0): IsoDateTime {
  const ms = Date.parse(`${date}T00:00:00Z`) + ((hh + 5) * 60 + mm) * 60_000;
  return new Date(ms).toISOString().replace('.000Z', '+00:00');
}

function provMember(memberId: string, displayName: string, birthDate: string): Member {
  return {
    memberId,
    groupId: PROV_G,
    displayName,
    role: memberId === 'mem_sam' ? 'lead' : 'member',
    active: true,
    senderId: `h_${memberId.slice(4)}`,
    ageBand: birthDate > '2009-01-01' ? 'under18' : 'adult',
    birthDate,
    joinedAt: '2026-11-01T10:00:00+00:00',
  };
}

function provisioned() {
  const clock = createSimulatedClock(provo('2026-12-29', 6));
  const ids = createDeterministicIdGenerator('xp');
  const stores = createMemoryStores({ clock, ids });
  const group: Group = {
    groupId: PROV_G,
    name: 'Turks and Caicos',
    conversationId: PROV_CONV,
    channelKind: 'simulator',
    currency: 'USD',
    // roast mode stored on (as if set before a minor joined): the minor is what blocks it
    settings: { ...DEFAULT_GROUP_SETTINGS, morningIdeas: true, roastMode: true },
    spendingPolicy: defaultSpendingPolicy(PROV_G, 'USD'),
    createdAt: '2026-11-01T10:00:00+00:00',
  };
  stores.group.groups.create(group);
  const members = [
    provMember('mem_sam', 'Sam', '1978-03-02'),
    provMember('mem_pat', 'Pat', '1980-07-19'),
    provMember('mem_kit', 'Kit', '2012-05-05'),
  ];
  for (const m of members) stores.group.members.upsert(m);
  stores.group.trips.create(PROV_TRIP);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: PROV_CONV,
        participants: members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  // offline, except the morning ideas call: two all-ages ideas, new each morning
  const offline = offlineModel(clock);
  let ideas = 0;
  const model: ModelClient = {
    mode: 'offline',
    async complete(req) {
      if (req.systemPromptId !== MORNING_IDEAS_PROMPT_ID) return offline.complete(req);
      ideas += 1;
      const text = JSON.stringify({
        ideas: [
          { when: 'morning', what: `snorkelling at reef number ${String(ideas)}` },
          { when: 'lunch', what: `conch fritters at beach shack ${String(ideas)}` },
        ],
      });
      return {
        text,
        toolCalls: [],
        json: JSON.parse(text) as unknown,
        usage: { inputTokens: 1, outputTokens: 1 },
        source: 'script',
        scriptKey: 'test:integration',
      };
    },
    classify: (req) => offline.classify(req),
  };
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model,
    voice: 'strict',
    transactions: false,
  });
  const sends = (): string[] =>
    channel
      .groupTranscript(PROV_CONV)
      .filter((m) => m.direction === 'outbound')
      .map((m) => ('text' in m ? m.text : ''));
  return { clock, stores, runtime, channel, sends, group, members };
}

describe('integration: T-296 with T-299, a provisioned trip mid-dates in a family group', () => {
  it('one morning per local morning, then roast stays blocked by the minor', async () => {
    const w = provisioned();
    expect(tripStatusAt(PROV_TRIP, w.clock.now())).toBe('active');

    // jobs before the 29th are stale catch-ups: run the 29th's at 10:00 Provo
    w.clock.set(provo('2026-12-29', 10));
    await w.runtime.drain({ groupId: PROV_G });
    const day3 = w.sends();
    expect(day3.filter((t) => /^morning, day 3\b/u.test(t))).toHaveLength(1);

    // drained again the same morning (and late that night, already the 30th in UTC): nothing more
    w.clock.set(provo('2026-12-29', 10, 30));
    await w.runtime.drain({ groupId: PROV_G });
    w.clock.set(provo('2026-12-29', 22));
    await w.runtime.drain({ groupId: PROV_G });
    expect(w.sends()).toEqual(day3);

    // the next local morning gets its own, once
    w.clock.set(provo('2026-12-30', 10));
    await w.runtime.drain({ groupId: PROV_G });
    const all = w.sends();
    expect(all.filter((t) => /^morning, day 3\b/u.test(t))).toHaveLength(1);
    expect(all.filter((t) => /^morning, day 4\b/u.test(t))).toHaveLength(1);
    const sent = w.stores.group.runtime
      .list(MORNING_SENT_NS, { groupId: PROV_G })
      .map((e) => e.key);
    expect(sent).toEqual(expect.arrayContaining(['2026-12-29', '2026-12-30']));

    // roast: the trip is on (T-296), but the minor blocks it first, never a trip reason
    expect(safety.groupRoastBlock(w.group, w.members, PROV_TRIP, w.clock.now())).toBe(
      'minor_in_group',
    );
    for (const ask of ['@trav roast mode on', '@trav roast pat']) {
      w.clock.advanceMs(60_000);
      const turn = await w.runtime.agent.handleInbound(
        await w.channel.injectMessage({ from: 'h_sam', text: ask }),
      );
      expect(groupTexts(turn)).toEqual([ROAST_MINOR_TEXT]);
    }
    const causes = w.stores.group.audit
      .listByGroup(PROV_G)
      .filter((e) => e.type === 'roast.suppressed')
      .map((e) => e.payload['cause']);
    expect(causes).not.toContain('trip_over');
    expect(causes).not.toContain('trip_not_started');
  });
});

// ---------- T-301 with T-290: the FX rate line on a family-group ledger record ----------

describe('integration: T-301 rate line on a drink-named expense in the TCI family group (T-290)', () => {
  const NOW_TCI: IsoDateTime = '2026-06-22T19:00:00-04:00';
  /** €24 rum punch at 0.9223 EUR per USD (ECB, Fri 19 Jun) ⇒ $26.02 on the family pot. */
  const RUM: Expense = {
    expenseId: 'exp_rum',
    groupId: TCI.group.groupId,
    tripId: TCI.trip.tripId,
    description: 'rum punch',
    category: 'drinks',
    amount: money(2602, 'USD'),
    original: {
      amount: money(2400, 'EUR'),
      rate: '0.9223',
      rateDate: '2026-06-19',
      source: ECB_REFERENCE_SOURCE,
    },
    paidBy: [{ memberId: 'mem_tci_dad', amount: money(2602, 'USD') }],
    split: {
      method: 'equal',
      participants: ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean'],
    },
    source: 'chat',
    sourceRef: { kind: 'message', id: 'in_rum' },
    occurredAt: NOW_TCI,
    createdAt: NOW_TCI,
    createdBy: 'mem_tci_dad',
    status: 'logged',
  };
  const RATE = "€1 = $1.08 at the ECB reference rate for fri jun 19. your bank's may differ";

  async function delivered(m: OutboundMessage): Promise<string | null> {
    const clock = createSimulatedClock(NOW_TCI);
    const ids = createDeterministicIdGenerator('xf');
    const stores = createMemoryStores({ clock, ids });
    const channel = createSimulatorChannel({
      clock,
      conversations: [
        {
          conversationId: TCI.group.conversationId,
          participants: TCI.members.map((x) => ({
            handle: x.senderId,
            displayName: x.displayName,
            memberId: x.memberId,
          })),
        },
      ],
    });
    const out = await sendOutbound(m, {
      channel,
      group: TCI.group,
      members: TCI.members,
      trip: TCI.trip,
      consent: () => undefined,
      audit: stores.group.audit,
      clock,
      handleFor: (id) => TCI.members.find((x) => x.memberId === id)?.senderId,
      voice: 'strict',
    });
    return out.sent === null ? null : (out.outbound as OutboundMessage).text;
  }

  it('the "logged:" card and the text line carry the rate line and go out as ledger records', async () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW_TCI)).toBe(true);
    const ctx = {
      groupId: TCI.group.groupId,
      members: TCI.members,
      timeZone: TCI.trip.timeZone,
      now: NOW_TCI,
      ids: createDeterministicIdGenerator('xr'),
    };
    const card = renderExpenseLogged({ expense: RUM, familyPot: {} }, ctx);
    expect(card.text).toContain(`${RATE}, tell me the dollar amount and i'll fix it`);
    expect(card.text).toMatch(/rum punch/u);
    expect(voiceViolations(card, TCI.members, TCI.trip)).toEqual([]);
    expect(await delivered(card)).toBe(card.text);

    const text = renderExpenseLoggedText(RUM, [], TCI.members, [], {});
    expect(text).toContain(`${RATE}, tell me the dollar amount and i'll fix it`);
    const base: OutboundMessage = {
      id: 'msg_rum',
      groupId: TCI.group.groupId,
      to: { kind: 'group' },
      text,
    };
    expect(await delivered({ ...base, ledgerRecord: { echoes: [RUM.description] } })).toBe(text);
    // without the T-290 mark the drink word is held: the mark is what carries it
    expect(await delivered(base)).toBeNull();

    // the undo notice: no rate line, still a record
    const undone = renderExpenseLogged(
      { expense: { ...RUM, status: 'undone' }, familyPot: {} },
      ctx,
    );
    expect(undone.text).not.toContain('reference rate');
    expect(await delivered(undone)).toBe(undone.text);
  });
});
