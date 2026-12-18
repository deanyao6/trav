/**
 * T-254: directions answers through the real agent loop (`createTravRuntime`,
 * bookings off as on the live line). A stand-in model writes the reply; code
 * builds the directions link. No network.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityId, IsoDateTime, OutboundMessage, TripId, GroupId } from '@trav/core';
import { createSimulatedClock, isReaction } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionResponse, ModelClient } from '../model/client.js';
import {
  DIRECTIONS_SECTION,
  DIRECTIONS_SECTION_KINDS,
  PLACE_LINKS_SECTION,
} from '../prompts/index.js';
import { harness, offlineModel } from '../runtime.testkit.js';
import { MAPS_DIRECTIONS_BASE, MAPS_SEARCH_BASE } from './maps.js';

const G = BARCELONA.groupId;
const DIR = 'https://www.google.com/maps/dir/?api=1&destination=';

interface Stand {
  readonly model: ModelClient;
  readonly systems: string[];
}

/** A stand-in model: the interpreter hands the turn to chat; every chat call answers `reply`. */
function stand(reply: string, mode: 'live' | 'offline' = 'live'): Stand {
  const inner = offlineModel(createSimulatedClock(BARCELONA_NOW));
  const systems: string[] = [];
  const model: ModelClient = {
    mode,
    async complete(req): Promise<CompletionResponse> {
      if (req.systemPromptId === 'interpret_v1') {
        return {
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: mode === 'live' ? 'live' : 'script',
          scriptKey: 'x',
        };
      }
      systems.push(req.system);
      return {
        text: reply,
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        source: mode === 'live' ? 'live' : 'script',
        scriptKey: 'x',
      };
    },
    classify: (req) => inner.classify(req),
  };
  return { model, systems };
}

function groupTexts(t: TurnResult): string[] {
  return t.outbound
    .filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group')
    .map((o) => o.text);
}

const outboundAll = (h: ReturnType<typeof harness>): string =>
  h.channel
    .transcript()
    .filter((e) => e.direction === 'outbound')
    .map((e) => ('text' in e ? String(e.text) : ''))
    .join('\n');

const familyMode = (h: ReturnType<typeof harness>): void => {
  const g = h.runtime.stores.group.groups.get(G)!;
  h.runtime.stores.group.groups.update({
    ...g,
    settings: { ...g.settings, familyModeForced: true },
  });
};

/** Crowley becomes 14: a real minor in the group. */
const minorInGroup = (h: ReturnType<typeof harness>): void => {
  const crowley = h.runtime.stores.group.members.get('mem_crowley')!;
  h.runtime.stores.group.members.upsert({
    ...crowley,
    birthDate: '2012-02-01',
    ageBand: 'under18',
  });
};

const PARK_GUELL =
  '[map: Park Güell, Gràcia]\nabout 25 min on the metro: L3 to lesseps, then uphill';
const PARK_GUELL_LINK = `${DIR}Park+G%C3%BCell,+Gr%C3%A0cia,+Barcelona&travelmode=transit`;
const ASK = '@trav how do we get to park güell from here?';

describe('directions answers through the agent loop (T-254)', () => {
  it('a directions ask: one message ending in the code-built directions link, no origin', async () => {
    const s = stand(PARK_GUELL);
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', ASK);
    expect(turn.note).toBe('model:places');
    expect(groupTexts(turn)).toEqual([
      `about 25 min on the metro: L3 to lesseps, then uphill\n${PARK_GUELL_LINK}`,
    ]);
    expect(s.systems[0]).toContain(PLACE_LINKS_SECTION);
    expect(s.systems[0]).toContain(DIRECTIONS_SECTION);
    const link = new URL(groupTexts(turn)[0]!.split('\n').at(-1)!);
    expect(link.searchParams.has('origin')).toBe(false);
    // through the send path: audited as sent
    const sentIds = h
      .audit()
      .filter((e) => e.type === 'message.sent')
      .map((e) => (e.payload as { messageId?: string }).messageId);
    for (const o of turn.outbound) expect(sentIds).toContain(o.id);
  });

  it('works offline (TRAV_OFFLINE=1) the same way', async () => {
    const s = stand(PARK_GUELL, 'offline');
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', ASK);
    expect(groupTexts(turn).map((t) => t.split('\n').at(-1))).toEqual([PARK_GUELL_LINK]);
  });

  it('"how far" and "how long" asks too; the mode is read from the answer', async () => {
    const cases: [string, string, string][] = [
      [
        '@trav how far is the sagrada familia?',
        '[map: Sagrada Família, Eixample]\nabout 2 km, a 25 min walk up passeig de sant joan',
        `${DIR}Sagrada+Fam%C3%ADlia,+Eixample,+Barcelona&travelmode=walking`,
      ],
      [
        '@trav how long does it take to get to the bunkers?',
        "[map: Bunkers del Carmel, El Carmel]\na taxi's about 20 min, then a short climb",
        `${DIR}Bunkers+del+Carmel,+El+Carmel,+Barcelona&travelmode=driving`,
      ],
      [
        // r2 #1: a caution means no mode, Maps picks
        '@trav how long does it take to get to the bunkers?',
        "[map: Bunkers del Carmel, El Carmel]\ntoo far to walk, a taxi's about 20 min",
        `${DIR}Bunkers+del+Carmel,+El+Carmel,+Barcelona`,
      ],
      [
        '@trav how do we get to montjuïc?',
        '[map: Montjuïc, Sants-Montjuïc]\nroughly 20 min, it is close',
        `${DIR}Montju%C3%AFc,+Sants-Montju%C3%AFc,+Barcelona`,
      ],
    ];
    for (const [ask, reply, link] of cases) {
      const s = stand(reply);
      const h = harness({ model: s.model, runtime: { bookings: 'off' } });
      const turn = await h.say('h_dean', ask);
      const texts = groupTexts(turn);
      expect(texts).toHaveLength(1);
      expect(texts[0]!.split('\n').at(-1)).toBe(link);
      expect(texts[0]!.match(/https:\/\//g)).toHaveLength(1);
    }
  });

  it('no directions ask: no directions prompt, and a place answer keeps its search link', async () => {
    const s = stand(
      '[map: Forn Baluard, Barceloneta]\nforn baluard: the custard tarts sell out early',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', '@trav a couple of spots for pastries near the beach');
    expect(s.systems[0]).toContain(PLACE_LINKS_SECTION);
    expect(s.systems[0]).not.toContain('directions, this turn:');
    expect(groupTexts(turn)).toEqual([
      'forn baluard: the custard tarts sell out early\n' +
        'https://www.google.com/maps/search/Forn+Baluard,+Barceloneta,+Barcelona',
    ]);
  });

  it('a directions answer with no marker: one ordinary message, no link', async () => {
    const s = stand('take the L3 to lesseps, then walk up, about 25 min');
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', ASK);
    expect(groupTexts(turn)).toEqual(['take the L3 to lesseps, then walk up, about 25 min']);
  });

  it('a group with a minor: no directions link to a nightlife venue, whatever kind the model gives', async () => {
    for (const reply of [
      '[map: Razzmatazz, Poblenou, club]\n20 min by taxi',
      '[map: Razzmatazz, Poblenou, landmark]\n20 min by taxi',
      '[map: Razzmatazz, Poblenou]\n20 min by taxi',
      '[map: Sky Bar, Eixample, viewpoint]\n10 min walk, open till 3am',
    ]) {
      for (const setup of [familyMode, minorInGroup]) {
        const s = stand(reply);
        const h = harness({ model: s.model, runtime: { bookings: 'off' } });
        setup(h);
        await h.say('h_dean', '@trav how do we get to razzmatazz?');
        const all = outboundAll(h);
        expect(all).not.toContain(MAPS_DIRECTIONS_BASE);
        expect(all).not.toContain(MAPS_SEARCH_BASE);
        expect(all).not.toContain('[map:');
      }
    }
  });

  it('r2 #2: a group with a minor: an ask naming a club or drinks gets no link, whatever the marker says', async () => {
    const repros: [string, string][] = [
      [
        '@trav how do we get to razzmatazz?',
        '[map: Carrer dels Almogàvers 122, Poblenou, landmark]\n20 min by taxi',
      ],
      [
        '@trav how do we get to razzmatazz?',
        '[map: Sala Razz, Poblenou, landmark]\n20 min by taxi',
      ],
      [
        '@trav how do we get to the sunset drinks cruise?',
        '[map: Port Vell Marina, Port Vell, boat trip]\n15 min walk down la rambla',
      ],
      // the same hole for a search link
      ['@trav is razzmatazz open late?', '[map: Sala Razz, Poblenou, landmark]\nthe big hall'],
    ];
    for (const [ask, reply] of repros) {
      for (const setup of [familyMode, minorInGroup]) {
        const s = stand(reply);
        const h = harness({ model: s.model, runtime: { bookings: 'off' } });
        setup(h);
        await h.say('h_dean', ask);
        const all = outboundAll(h);
        expect(all, ask).not.toContain(MAPS_DIRECTIONS_BASE);
        expect(all, ask).not.toContain(MAPS_SEARCH_BASE);
        expect(all, ask).not.toContain('[map:');
      }
    }
  });

  it('r2 #2: an ordinary family ask keeps its link; an adults group keeps the club link', async () => {
    const s = stand(
      '[map: Forn Baluard, Barceloneta, bakery]\nforn baluard: the custard tarts sell out early',
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    minorInGroup(h);
    const turn = await h.say('h_dean', '@trav a couple of spots for pastries near the beach');
    expect(groupTexts(turn)).toEqual([
      'forn baluard: the custard tarts sell out early\n' +
        'https://www.google.com/maps/search/Forn+Baluard,+Barceloneta,+Barcelona',
    ]);
    const a = stand('[map: Sala Razz, Poblenou]\n20 min by taxi');
    const ha = harness({ model: a.model, runtime: { bookings: 'off' } });
    const adult = await ha.say('h_dean', '@trav how do we get to razzmatazz?');
    expect(groupTexts(adult)).toEqual([
      `20 min by taxi\n${DIR}Sala+Razz,+Poblenou,+Barcelona&travelmode=driving`,
    ]);
  });

  it('r3 #1: two places: the second takes no mode from the first', async () => {
    const s = stand(
      [
        '[map: Park Güell, Gràcia]',
        'park güell: metro L3 to lesseps, about 25 min',
        '[map: Bunkers del Carmel, El Carmel]',
        'the bunkers: up the hill from there, about 20 min',
      ].join('\n'),
    );
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    const turn = await h.say('h_dean', '@trav how do we get to park güell and the bunkers?');
    expect(groupTexts(turn).map((t) => t.split('\n').at(-1))).toEqual([
      PARK_GUELL_LINK,
      `${DIR}Bunkers+del+Carmel,+El+Carmel,+Barcelona`,
    ]);
  });

  it('r3 #3: a family group: a tasting or a pint ask gets no link', async () => {
    for (const [ask, reply] of [
      [
        '@trav how do we get to the tasting?',
        '[map: Codorníu, Sant Sadurní, tour]\nabout 50 min by train',
      ],
      ['@trav how far to grab a pint?', '[map: Forn Baluard, Barceloneta, bakery]\n10 min walk'],
    ] as const) {
      const s = stand(reply);
      const h = harness({ model: s.model, runtime: { bookings: 'off' } });
      familyMode(h);
      await h.say('h_dean', ask);
      const all = outboundAll(h);
      expect(all, ask).not.toContain(MAPS_DIRECTIONS_BASE);
      expect(all, ask).not.toContain(MAPS_SEARCH_BASE);
      expect(all, ask).not.toContain('[map:');
    }
  });

  it('a group with a minor: a family-safe destination gets its directions link', async () => {
    const s = stand('[map: Park Güell, Gràcia, park]\nabout 25 min on the metro: L3 to lesseps');
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    minorInGroup(h);
    const turn = await h.say('h_dean', ASK);
    expect(s.systems[0]).toContain(DIRECTIONS_SECTION_KINDS);
    expect(groupTexts(turn)).toEqual([
      `about 25 min on the metro: L3 to lesseps\n${PARK_GUELL_LINK}`,
    ]);
  });

  it("the group's lodging is never a destination: the words go, no link", async () => {
    const h0 = stand('[map: Hotel Casa Fuster, Gràcia]\nabout 20 min by taxi from here');
    const h = harness({ model: h0.model, runtime: { bookings: 'off' } });
    const now: IsoDateTime = BARCELONA_NOW;
    h.runtime.stores.group.trips.upsertActivity({
      activityId: 'act_stay' as ActivityId,
      tripId: BARCELONA.tripId as TripId,
      groupId: G as GroupId,
      kind: 'lodging',
      name: 'Hotel Casa Fuster',
      venue: 'Hotel Casa Fuster',
      address: 'Passeig de Gràcia 132',
      contentTags: [],
      ageRestriction: null,
      createdAt: now,
    });
    const turn = await h.say('h_dean', '@trav how far is casa fuster from the beach?');
    expect(groupTexts(turn)).toEqual(['about 20 min by taxi from here']);
    expect(outboundAll(h)).not.toContain('https://');
  });

  it('a DM and a state-change turn are unchanged: no directions prompt, no link, no marker', async () => {
    const s = stand(PARK_GUELL);
    const h = harness({ model: s.model, runtime: { bookings: 'off' } });
    await h.dm('h_dean', 'how do we get to park güell?');
    await h.say('h_dean', '@trav dinner was 64, how do we get to park güell?');
    for (const sys of s.systems) expect(sys).not.toContain('directions, this turn:');
    const all = outboundAll(h);
    expect(all).not.toContain(MAPS_DIRECTIONS_BASE);
    expect(all).not.toContain('[map:');
  });
});
