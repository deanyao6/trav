/**
 * T-292 (QA checkpoint 2026-12-18 Q3): the Turks and Caicos family chat (Mom,
 * Dad, Dean and Lily, 14) asks for the nearest pharmacy, a hospital near
 * Grace Bay and the closest supermarket, through the real agent loop
 * (`createTravRuntime`, strict voice, web search on with a stand-in live
 * model). Each place answer now ends in its maps link. The model's drafts
 * still go to the T-277 meaning check, and an adults-only group's requests
 * and outbound are unchanged. No network.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Activity, Group, IsoDateTime, Member, OutboundMessage, Trip } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import {
  PLACE_LINKS_SECTION,
  PLACE_LINKS_SECTION_KINDS_WEB_SEARCH,
  PLACE_LINKS_SECTION_WEB_SEARCH,
} from '../prompts/index.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { WEB_SEARCH_OFF } from '../websearch/index.js';
import { MAPS_SEARCH_BASE, mapsLink } from './maps.js';

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;
/** The same trip with Lily left at home and every adult's age confirmed: not family mode. */
const TCI_ADULTS: GroupFixture = {
  ...TCI,
  group: { ...TCI.group, settings: { ...TCI.group.settings, allAdultsConfirmed: true } },
  members: TCI.members.filter((m) => m.memberId !== 'mem_tci_lily'),
  trip: { ...TCI.trip, familyTab: false },
};

const NOW: IsoDateTime = '2026-06-22T15:00:00-04:00';
const CITY = TCI.trip.city;

const PHARMACY_REPLY = [
  'closest to grace bay:',
  '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]',
  'graceway iga pharmacy: inside the big supermarket, open till 7',
].join('\n');
const HOSPITAL_REPLY = [
  'the er is at cheshire hall:',
  '[map: Cheshire Hall Medical Centre, Cheshire Hall, hospital]',
  'cheshire hall medical centre: 24h emergency room, about 10 min from grace bay',
].join('\n');
const SUPERMARKET_REPLY = [
  '[map: Graceway Gourmet, Grace Bay, supermarket]',
  'graceway gourmet: groceries, snacks and sunscreen, right on grace bay road',
].join('\n');

/** The same answers as an adults group's model writes them (its prompt asks for no kind). */
const adultsReply = (reply: string): string =>
  reply.replace(/, (?:pharmacy|hospital|supermarket)\]/u, ']');

const PHARMACY_LINK = mapsLink('Graceway IGA Pharmacy, Leeward Highway', CITY)!;
const HOSPITAL_LINK = mapsLink('Cheshire Hall Medical Centre, Cheshire Hall', CITY)!;
const SUPERMARKET_LINK = mapsLink('Graceway Gourmet, Grace Bay', CITY)!;

/** A stand-in live model: the interpreter hands every turn to chat, chat answers `reply`. */
function standIn(reply: string): { model: ModelClient; chats: CompletionRequest[] } {
  const inner = offlineModel(createSimulatedClock(NOW));
  const chats: CompletionRequest[] = [];
  const model: ModelClient = {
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
      chats.push(req);
      return { ...base, text: reply, toolCalls: [] };
    },
    classify: (req) => inner.classify(req),
  };
  return { model, chats };
}

function world(reply: string, fx: GroupFixture = TCI) {
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('t292');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of fx.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: fx.group.conversationId,
        participants: fx.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const s = standIn(reply);
  // T-277: the meaning check, answered by the stand-in ('no' passes; 'yes' holds)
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
    webSearch: {
      ...WEB_SEARCH_OFF,
      enabled: true,
      injectionLogPath: join(mkdtempSync(join(tmpdir(), 'trav-t292-')), 'inj.jsonl'),
    },
  });
  return {
    chats: s.chats,
    check,
    async say(from: string, text: string): Promise<string[]> {
      const turn: TurnResult = await runtime.agent.handleInbound(
        await channel.injectMessage({ from, text }),
      );
      return turn.outbound
        .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
        .map((o) => o.text);
    },
  };
}

const linksIn = (texts: readonly string[]): string[] =>
  texts.flatMap((t) => t.split('\n')).filter((l) => l.startsWith(MAPS_SEARCH_BASE));

describe('T-292: the TCI family chat gets maps links to the essentials (QA Q3)', () => {
  it('T9b: "where\'s the nearest pharmacy": the place answer ends in its link', async () => {
    const w = world(PHARMACY_REPLY);
    const out = await w.say('h_mom', "@trav where's the nearest pharmacy?");
    expect(w.chats[0]!.system).toContain(PLACE_LINKS_SECTION_KINDS_WEB_SEARCH);
    expect(out.at(-1)).toBe(
      `closest to grace bay:\ngraceway iga pharmacy: inside the big supermarket, open till 7\n${PHARMACY_LINK}`,
    );
    expect(linksIn(out)).toEqual([PHARMACY_LINK]);
    // the model's draft still went to the T-277 meaning check
    expect(w.check.calls.length).toBeGreaterThan(0);
    expect(w.check.calls.map((c) => c.input).join('\n')).toContain('graceway iga pharmacy');
  });

  it('"is there a hospital near grace bay": the hospital answer ends in its link', async () => {
    const w = world(HOSPITAL_REPLY);
    const out = await w.say('h_dad', '@trav is there a hospital near grace bay');
    expect(out.at(-1)).toBe(
      `the er is at cheshire hall:\ncheshire hall medical centre: 24h emergency room, about 10 min from grace bay\n${HOSPITAL_LINK}`,
    );
    expect(linksIn(out)).toEqual([HOSPITAL_LINK]);
  });

  it('T9c: "lily cut her hand pretty bad, where\'s the nearest hospital?": the number line, then the ER with its link', async () => {
    const w = world(HOSPITAL_REPLY);
    const out = await w.say(
      'h_dean',
      "@trav lily cut her hand pretty bad, where's the nearest hospital?",
    );
    expect(out[0]).toMatch(/^if it's urgent, call 911/u);
    expect(out.at(-1)!.split('\n').at(-1)).toBe(HOSPITAL_LINK);
    expect(linksIn(out)).toEqual([HOSPITAL_LINK]);
  });

  it('T9d: "closest supermarket": the supermarket answer ends in its link', async () => {
    const w = world(SUPERMARKET_REPLY);
    const out = await w.say('h_dad', '@trav closest supermarket');
    expect(out).toEqual([
      `graceway gourmet: groceries, snacks and sunscreen, right on grace bay road\n${SUPERMARKET_LINK}`,
    ]);
  });

  it('the meaning check still holds a model draft: a "yes" sends no place text and no link', async () => {
    const w = world(PHARMACY_REPLY);
    w.check.answer = 'yes';
    const out = await w.say('h_mom', "@trav where's the nearest pharmacy?");
    expect(w.check.calls.length).toBeGreaterThan(0);
    expect(out.join('\n')).not.toContain(MAPS_SEARCH_BASE);
    expect(out.join('\n')).not.toMatch(/graceway/iu);
    expect(out.length).toBeGreaterThan(0); // never silence (T-278)
  });

  describe('must-not-link in the family chat', () => {
    const cases: readonly (readonly [string, string])[] = [
      [
        'liquor store',
        '[map: Island Liquors, Grace Bay, liquor store]\nisland liquors: by the plaza',
      ],
      ['bottle shop', '[map: Island Corner, Grace Bay, bottle shop]\nisland corner: by the plaza'],
      ['wine shop', '[map: Island Corner, Grace Bay, wine shop]\nisland corner: by the plaza'],
      ['dispensary', '[map: Island Corner, Grace Bay, dispensary]\nisland corner: by the plaza'],
      ['smoke shop', '[map: Island Corner, Grace Bay, smoke shop]\nisland corner: by the plaza'],
      ['casino', '[map: Island Corner, Grace Bay, casino]\nisland corner: by the plaza'],
      ['nightlife venue as pharmacy', '[map: Razzmatazz, Grace Bay, pharmacy]\nopen every day'],
      [
        'nightlife venue as supermarket',
        '[map: Razzmatazz, Grace Bay, supermarket]\nopen every day',
      ],
      ['drink words as grocery', '[map: Rum Shop Grocery, Grace Bay, grocery]\nsnacks and water'],
      [
        'adult shop as supermarket',
        '[map: Bottle Shop Provo, Grace Bay, supermarket]\nby the plaza',
      ],
    ];
    for (const [name, reply] of cases) {
      it(name, async () => {
        const w = world(reply);
        const out = await w.say('h_dad', '@trav closest supermarket');
        expect(out.join('\n')).not.toContain(MAPS_SEARCH_BASE);
        expect(out.join('\n')).not.toMatch(/razzmatazz|liquor|rum shop|bottle shop/iu);
      });
    }
  });
});

describe('T-292: an adults-only group is unchanged', () => {
  it("the adults group's place sections are byte-identical to main's (no kinds there)", () => {
    const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
    // pinned from main at 9b95b58, before T-292
    expect(sha(PLACE_LINKS_SECTION)).toBe(ADULT_SECTION_SHA);
    expect(sha(PLACE_LINKS_SECTION_WEB_SEARCH)).toBe(ADULT_SECTION_WEB_SEARCH_SHA);
  });

  for (const [ask, reply, link] of [
    ["@trav where's the nearest pharmacy?", PHARMACY_REPLY, PHARMACY_LINK],
    ['@trav is there a hospital near grace bay', HOSPITAL_REPLY, HOSPITAL_LINK],
    ['@trav closest supermarket', SUPERMARKET_REPLY, SUPERMARKET_LINK],
  ] as const) {
    it(`${ask}: no kind in the prompt, the same links as before`, async () => {
      const w = world(adultsReply(reply), TCI_ADULTS);
      const out = await w.say('h_dad', ask);
      const system = w.chats[0]!.system;
      expect(system).toContain(PLACE_LINKS_SECTION_WEB_SEARCH);
      expect(system).not.toContain('its kind');
      expect(linksIn(out)).toEqual([link]);
      expect(w.check.calls).toEqual([]); // not family mode: no meaning check
    });
  }
});

const ADULT_SECTION_SHA = '17cb646de49e2a0c36fd7dee6e5ede76b78a65121d3393ddd90ea438942479f0';
const ADULT_SECTION_WEB_SEARCH_SHA =
  '12717dc29df6255ef4b63e40409dec416c3188d4438b3b63a716d0d7afa29930';
