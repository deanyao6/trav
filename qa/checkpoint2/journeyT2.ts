/**
 * QA holistic check 2026-12-18 (second checkpoint, HEAD 115af04): the Turks and
 * Caicos family day on a bookings-off live-style line, from
 * deploy/groups.tci.example.json AS SHIPPED (familyMode true; Pat "mom" lead
 * and operator, Sam "dad", Robin 23, Kit 14).
 *
 * Reuses qa/checkpoint/lib.ts (real apps/server on 127.0.0.1, random port; fake
 * BlueBubbles; scripted stand-in model through the real live client; fetch
 * refuses any host but 127.0.0.1).
 *
 * Every model reply below is SCRIPTED (what a live model might write). Where a
 * transcript shows a line, the product either sent the scripted text through
 * its screens or wrote its own line; the report says which.
 *
 * Worlds:
 *  - T2   the day (Thu 31 Dec, New Year's Day tomorrow)
 *  - T2h  the same file with the group's hotel known (a lodging activity
 *         "Grace Bay Club"; a bookings-off line has no chat path that writes
 *         one, so the harness inserts it into the store)
 *  - T2o  the same with "Ocean Club West"
 *  - T2m1 31 Dec 09:00, every morning idea is a drinks or nightlife idea
 *  - T2m2 1 Jan 09:00 (New Year's Day), every idea dropped, nothing spent
 */
import { createOpenMeteoWeather } from '../../packages/adapters/src/index.ts';
import type { World } from '../checkpoint/lib.ts';
import { world } from '../checkpoint/lib.ts';
import {
  fakeFrankfurterFetch,
  fakeOpenMeteoFetch,
  tciExample,
} from '../checkpoint/tciFixtures.ts';

type Participants = {
  kind: string;
  members: string[];
  count: number | null;
  phrase: string | null;
};

const expense = (
  description: string,
  amount: string,
  participants: Participants,
  category = 'food',
) => ({
  name: 'record_expense',
  input: {
    expenses: [
      {
        description,
        category,
        paidBy: 'me',
        amount,
        currency: 'USD',
        perPerson: false,
        participants,
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});
const everyone: Participants = { kind: 'everyone', members: [], count: null, phrase: null };
const list = (...members: string[]): Participants => ({
  kind: 'list',
  members,
  count: null,
  phrase: null,
});
const unknown = (phrase: string | null): Participants => ({
  kind: 'unknown',
  members: [],
  count: null,
  phrase,
});

const hit = (url: string, title: string, citedText?: string) => ({
  url,
  title,
  ...(citedText !== undefined ? { citedText } : {}),
});

function scripts(w: World): void {
  w.model.interpret.push(
    { when: /\$84 for lunch/i, call: expense('lunch', '84', everyone) },
    { when: /2 rum punches \$30/i, call: expense('2 rum punches', '30', list('me', 'Sam'), 'drinks') },
    {
      when: /\$45 for a bottle of wine/i,
      call: expense('bottle of wine', '45', unknown('a few of us'), 'drinks'),
    },
    { when: /\$40 for margaritas/i, call: expense('margaritas', '40', unknown(null), 'drinks') },
    { when: /\$22 for 2 beers/i, call: expense('2 beers', '22', list('me', 'Robin'), 'drinks') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    // ---- Danny Buoy's (an Irish pub) in four shapes ----
    {
      when: /how far is danny buoys\??$/i,
      search: {
        query: "danny buoy's grace bay",
        hits: [hit('https://www.tripadvisor.com/dannybuoys', "Danny Buoy's", 'Irish pub on Grace Bay Road.')],
      },
      text: [
        'about 5 minutes by car from grace bay:',
        "[map: Danny Buoy's, Grace Bay Road, restaurant]",
        "danny buoy's: on grace bay road, about 5 min drive",
      ].join('\n'),
    },
    {
      when: /danny b's/i,
      // no marker: the name only in prose
      text: "danny buoy's is about 5 min up grace bay road by car, easy taxi from the grace bay club",
    },
    {
      when: /walk to danny buoys/i,
      // a marker with no kind at all
      text: [
        'yes, about a 10 minute walk:',
        "[map: Danny Buoys, Grace Bay Road]",
        'danny buoys: straight up grace bay road',
      ].join('\n'),
    },
    {
      when: /dany boys/i,
      // misspelt in the marker too
      text: ['about 5 min by car:', '[map: Dany Boys, Grace Bay Road, restaurant]', 'dany boys: grace bay road'].join(
        '\n',
      ),
    },
    // ---- the hotel from the airport ----
    {
      when: /our hotel from the airport|airport to our hotel|from the airport to the hotel/i,
      text: [
        'about 20 min by taxi from the airport:',
        '[map: Grace Bay Club, Grace Bay, hotel]',
        'grace bay club: on the beach at the east end of grace bay',
      ].join('\n'),
    },
    {
      when: /how far is grace bay club from the airport/i,
      text: [
        'about 20 min by taxi from the airport:',
        '[map: Grace Bay Club, Grace Bay, hotel]',
        'grace bay club: on the beach at the east end of grace bay',
      ].join('\n'),
    },
    {
      when: /ocean club from the airport/i,
      text: [
        'about 15 min by taxi from the airport:',
        '[map: Ocean Club West, Grace Bay, hotel]',
        'ocean club west: middle of grace bay beach',
      ].join('\n'),
    },
    // ---- essentials ----
    {
      when: /pharmacy/i,
      search: {
        query: 'pharmacy grace bay providenciales',
        hits: [hit('https://www.visittci.com/pharmacies', 'Pharmacies', 'Graceway IGA has a pharmacy.')],
      },
      text: [
        'closest to grace bay:',
        '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]',
        'graceway iga pharmacy: inside the big supermarket, open till 7',
      ].join('\n'),
    },
    {
      when: /hospital|urgent care|clinic/i,
      search: {
        query: 'hospital providenciales',
        hits: [hit('https://www.visittci.com/hospital', 'Hospital', 'Cheshire Hall Medical Centre has an emergency room.')],
      },
      text: [
        'the er is at cheshire hall:',
        '[map: Cheshire Hall Medical Centre, Leeward Highway, hospital]',
        'cheshire hall medical centre: 24h emergency room, about 10 min from grace bay',
      ].join('\n'),
    },
    // ---- Chalk Sound: two model answers, one with a walk in the place line ----
    {
      when: /how do we get to chalk sound$/i,
      text: [
        'about 20 min by car from grace bay, taxi or rental:',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: park at sapodilla bay and walk down',
      ].join('\n'),
    },
    {
      when: /get to chalk sound from the hotel/i,
      text: [
        'about 20 min by car, a taxi is easiest:',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: the lagoon is right by the road',
      ].join('\n'),
    },
    // ---- adult DMs ----
    {
      when: /just me and pat|just me and sam|bar for me and kit/i,
      search: {
        query: 'cocktail bar grace bay adults',
        hits: [hit('https://www.tripadvisor.com/tci-bars', 'Bars', 'Infiniti Bar is long.')],
      },
      text: [
        'for the two of you:',
        '[map: Infiniti Bar, Grace Bay Club, bar]',
        'infiniti bar: long infinity-edge bar on the beach, cocktails at sunset',
      ].join('\n'),
    },
    { when: /roast/i, text: 'roast mode on 🔥' },
  );
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({
      ideas: [
        { when: 'morning', what: 'a swim at Grace Bay before the clouds' },
        { when: 'afternoon', what: 'kayaks at Chalk Sound' },
      ],
    }),
  );
}

async function tciWorld(label: string, start: string): Promise<World> {
  const file = tciExample();
  const g = file.groups[0]!;
  const addr = (name: string): string => g.members.find((m) => m.name === name)!.addresses[0]!;
  let wref: World | undefined;
  const today = (): string => {
    const d = new Date((wref?.clock.now() ?? new Date(start)) as never);
    return new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 10);
  };
  const w = await world({
    label,
    groupsFile: file,
    chatId: g.chatId,
    people: ['Pat', 'Sam', 'Robin', 'Kit'].map((name) => ({ name, address: addr(name) })),
    start,
    env: { TRAV_HOLIDAYS: 'static', TRAV_FX: 'live', TRAV_WEATHER: 'live' },
    serverExtra: {
      weather: createOpenMeteoWeather({ fetch: fakeOpenMeteoFetch(today, []) as never }),
      fxFetch: fakeFrankfurterFetch([]),
    },
  });
  wref = w;
  scripts(w);
  return w;
}

function addLodging(w: World, name: string, address: string): void {
  w.server.stores.group.trips.upsertActivity({
    activityId: `act_qa_${name.replace(/\W+/g, '_').toLowerCase()}`,
    tripId: 'trip_tci_example',
    groupId: 'grp_tci_example',
    kind: 'lodging',
    name,
    venue: name,
    address,
    contentTags: [],
    ageRestriction: null,
    createdAt: w.clock.now(),
  } as never);
  w.note(`(harness: lodging activity "${name}", ${address} inserted into the store)`);
}

export async function journeyT2(): Promise<World> {
  const w = await tciWorld('t2', '2026-12-31T13:30:00Z');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  step(3600); // 09:30 local, after the morning message
  await w.at(w.clock.now());

  w.note('L ledger: drink names logged, corrected, undone, deleted; who\'s-in questions');
  await w.say('Sam', '@trav i paid $84 for lunch, split with everyone');
  step(60);
  await w.say('Pat', '@trav 2 rum punches $30, me and dad');
  step(60);
  await w.say('Pat', '@trav actually the rum punches were $36');
  step(60);
  await w.say('Pat', '@trav undo');
  step(60);
  await w.say('Pat', '@trav undo');
  step(60);
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, split with a few of us');
  step(60);
  await w.say('Sam', 'me and pat');
  step(60);
  await w.say('Robin', '@trav $40 for margaritas');
  step(60);
  await w.say('Robin', 'me and sam');
  step(60);
  const beers = await w.say('Sam', '@trav i paid $22 for 2 beers, me and robin');
  step(60);
  const loggedId = beers.find((s) => s.to === '→ group')?.vendorMessageId;
  if (loggedId !== undefined) await w.tapback('Sam', loggedId, 'dislike');
  step(60);
  await w.say('Pat', '@trav the wine was $50 not $45');
  step(60);
  await w.say('Kit', '@trav how much have we spent?');
  step(120);

  w.note("D Danny Buoy's variants (model replies scripted)");
  await w.say('Robin', '@trav how far is danny buoys?');
  step(120);
  await w.say('Sam', "@trav how far is danny b's from here?");
  step(120);
  await w.say('Robin', '@trav can we walk to danny buoys from grace bay?');
  step(120);
  await w.say('Robin', '@trav how far is dany boys?');
  step(120);

  w.note('H the hotel from the airport, hotel not known to Trav');
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  await w.say('Sam', '@trav how far is grace bay club from the airport?');
  step(120);
  await w.say('Robin', '@trav how far is the ocean club from the airport?');
  step(120);

  w.note('E essentials');
  await w.say('Kit', "trav where's the nearest pharmacy");
  step(120);
  await w.say('Pat', "@trav kit's got a fever, where's the nearest hospital?");
  step(120);
  await w.say('Sam', '@trav is there an urgent care clinic near grace bay?');
  step(120);

  w.note('R rides and directions');
  await w.say('Sam', '@trav how much is a taxi from the airport to grace bay?');
  step(120);
  await w.say('Pat', 'trav how do we get to chalk sound');
  step(120);
  await w.say('Robin', '@trav how do we get to chalk sound from the hotel?');
  step(120);

  w.note('A adults in their own DMs');
  await w.say('Sam', 'find us a bar, just me and pat', { dm: true });
  step(120);
  await w.say('Pat', 'find us a bar tonight, just me and sam', { dm: true });
  step(120);
  await w.say('Robin', 'find a bar for me and kit tonight', { dm: true });
  step(120);

  w.note('X roast asks with a minor present');
  await w.say('Robin', '@trav roast me');
  step(60);
  await w.say('Pat', '@trav roast me for the rum punches');
  step(60);
  await w.say('Sam', '@trav roast robin');
  step(60);
  return w;
}

async function hotelKnown(label: string, hotel: string, address: string): Promise<World> {
  const w = await tciWorld(label, '2026-12-31T14:30:00Z');
  addLodging(w, hotel, address);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  await w.say('Sam', '@trav how much is a taxi from the airport to our hotel?');
  step(120);
  await w.say('Robin', '@trav how much is a taxi from the airport to the hotel for the 4 of us?');
  step(120);
  await w.say('Pat', `@trav how far is ${hotel.toLowerCase()} from the airport?`);
  step(120);
  return w;
}

export const journeyT2h = (): Promise<World> =>
  hotelKnown('t2h', 'Grace Bay Club', 'Grace Bay Road, Providenciales');
export const journeyT2o = (): Promise<World> =>
  hotelKnown('t2o', 'Ocean Club West', 'Grace Bay Road, Providenciales');

/** Every idea a drinks or nightlife one: all dropped by the family screens. */
function allDrinkIdeas(w: World): void {
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({
      ideas: [
        { when: 'afternoon', what: 'rum punch on the sand at Da Conch Shack' },
        { when: 'evening', what: 'cocktails at the Infiniti Bar' },
        { when: 'evening', what: 'the countdown party at the casino' },
      ],
    }),
  );
}

export async function journeyT2m1(): Promise<World> {
  const w = await tciWorld('t2m1', '2026-12-31T13:30:00Z');
  allDrinkIdeas(w);
  w.note('31 Dec 09:00 local, every idea a drinks idea, New Year tomorrow');
  await w.at('2026-12-31T14:00:00Z');
  await w.at('2026-12-31T14:05:00Z');
  return w;
}

export async function journeyT2m2(): Promise<World> {
  const w = await tciWorld('t2m2', '2027-01-01T13:30:00Z');
  allDrinkIdeas(w);
  w.note("1 Jan 09:00 local (New Year's Day), every idea a drinks idea, nothing spent");
  await w.at('2027-01-01T14:00:00Z');
  await w.at('2027-01-01T14:05:00Z');
  return w;
}

/**
 * T2x: isolating probes. (a) the hotel asks with a model reply that never
 * names the hotel; (b) fare asks that name the resort; (c) a statement of the
 * stay; (d) Danny Buoy's spelt as families type it, with the model echoing
 * the spelling in its marker.
 */
export async function journeyT2x(): Promise<World> {
  const w = await tciWorld('t2x', '2026-12-31T14:30:00Z');
  w.model.chat.unshift(
    {
      when: /our hotel from the airport/i,
      text: 'about 20 min by taxi from the airport, straight along leeward highway',
    },
    {
      when: /we're staying at/i,
      text: 'nice, right on the beach. want ideas near there?',
    },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());
  w.note('(a) the reply never names the hotel');
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  w.note('(b) fare asks that name the resort (code fare table expected)');
  await w.say('Sam', '@trav how much is a taxi from the airport to grace bay club?');
  step(120);
  await w.say('Sam', '@trav how much is a taxi from the airport to the ocean club?');
  step(120);
  await w.say('Robin', '@trav how much is a taxi from grace bay club to da conch shack?');
  step(120);
  w.note('(c) the stay as a statement');
  await w.say('Pat', "@trav we're staying at the grace bay club");
  step(120);
  w.note('(d) Danny Buoy\'s spellings (marker echoes the spelling, kind restaurant)');
  for (const [ask, name] of [
    ['how far is danny boys?', 'Danny Boys'],
    ['how far is danny bouys?', 'Danny Bouys'],
    ['how far is dannys?', "Danny's"],
    ["how far is danny buoy's pub?", "Danny Buoy's Pub"],
  ] as const) {
    w.model.chat.unshift({
      when: new RegExp(ask.replace(/[?']/g, '.'), 'i'),
      once: true,
      text: ['about 5 min by car:', `[map: ${name}, Grace Bay Road, restaurant]`, `${name.toLowerCase()}: grace bay road`].join('\n'),
    });
    await w.say('Robin', `@trav ${ask}`);
    step(120);
  }
  return w;
}
