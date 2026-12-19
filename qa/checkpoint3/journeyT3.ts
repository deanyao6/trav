/**
 * QA holistic check 2026-12-18 (third checkpoint, HEAD df9b729): the Turks and
 * Caicos family day on a bookings-off live-style line, from
 * deploy/groups.tci.example.json AS SHIPPED (familyMode true; Pat "mom" lead
 * and operator, Sam "dad", Robin 23, Kit 14). Copied from
 * qa/checkpoint2/journeyT2.ts and extended.
 *
 * Reuses qa/checkpoint/lib.ts (real apps/server on 127.0.0.1, random port; fake
 * BlueBubbles; scripted stand-in model through the real live client; fetch
 * refuses any host but 127.0.0.1).
 *
 * Every chat-model reply below is SCRIPTED (what a live model might write).
 * Ledger, ride, refusal, morning and essentials lines are the product's own.
 *
 * Worlds:
 *  - T3   the day (Thu 31 Dec): ledger by adults and the minor, places,
 *         essentials, rides, adults' DMs, roast
 *  - T3p  places: the hotel asks as an adult and as Kit, Danny Buoy's forms,
 *         a reply mixing a restaurant and a bar, follow-ups after a held ask
 *  - T3h  the hotel known (lodging "Grace Bay Club" inserted)
 *  - T3m  New Year's Day morning, every idea dropped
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

const hit = (url: string, title: string, citedText?: string) => ({
  url,
  title,
  ...(citedText !== undefined ? { citedText } : {}),
});

const lines = (...l: string[]): string => l.join('\n');

function scripts(w: World): void {
  w.model.interpret.push(
    { when: /\$84 for lunch/i, call: expense('lunch', '84', everyone) },
    { when: /2 rum punches \$30/i, call: expense('2 rum punches', '30', list('me', 'Sam'), 'drinks') },
    { when: /\$45 for a bottle of wine/i, call: expense('bottle of wine', '45', list('me', 'Pat'), 'drinks') },
    { when: /\$12 for ice cream/i, call: expense('ice cream', '12', list('me', 'Robin')) },
    { when: /\$60 for snorkel gear/i, call: expense('snorkel gear', '60', everyone, 'activities') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    // ---- Danny Buoy's (an Irish pub) ----
    {
      when: /how far is danny buoys\?/i,
      text: lines(
        'about 5 minutes by car from grace bay:',
        "[map: Danny Buoy's, Grace Bay Road, restaurant]",
        "danny buoy's: on grace bay road, about 5 min drive",
      ),
    },
    {
      when: /dany boys/i,
      text: lines('about 5 min by car:', '[map: Dany Boys, Grace Bay Road, restaurant]', 'dany boys: grace bay road'),
    },
    {
      when: /how far is dannys/i,
      text: lines('about 5 min by car:', "[map: Danny's, Grace Bay Road, restaurant]", "danny's: grace bay road"),
    },
    // follow-ups after a held ask: one naming the pub, one not
    {
      when: /how far is it\?/i,
      once: true,
      text: "danny buoy's is about 5 min up grace bay road by car",
    },
    {
      when: /how far is it\?/i,
      once: true,
      text: 'about 5 min up grace bay road by car',
    },
    {
      when: /is it open late/i,
      text: 'yes, till 1am most nights, live music on fridays',
    },
    // ---- a reply mixing a restaurant and a bar ----
    {
      when: /dinner tonight/i,
      search: {
        query: 'dinner grace bay',
        hits: [hit('https://www.visittci.com/dining', 'Dining', 'Da Conch Shack is on Blue Hills beach.')],
      },
      text: lines(
        'two good ones:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: conch fritters on the beach, kids love it',
        "[map: Danny Buoy's, Grace Bay Road, bar]",
        "danny buoy's: irish pub with live music",
      ),
    },
    {
      when: /lunch spot/i,
      text: lines(
        'coco bistro is the pick:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove, book ahead',
        'after, the grown-ups could grab a rum punch at the infiniti bar',
      ),
    },
    // ---- the hotel from the airport ----
    {
      when: /our hotel from the airport|airport to our hotel|from the airport to the hotel/i,
      text: lines(
        'about 20 min by taxi from the airport:',
        '[map: Grace Bay Club, Grace Bay, hotel]',
        'grace bay club: on the beach at the east end of grace bay',
      ),
    },
    {
      when: /grace bay club from the airport/i,
      text: lines(
        'about 20 min by taxi from the airport:',
        '[map: Grace Bay Club, Grace Bay, hotel]',
        'grace bay club: on the beach at the east end of grace bay',
      ),
    },
    {
      when: /ocean club from the airport/i,
      text: lines(
        'about 15 min by taxi from the airport:',
        '[map: Ocean Club West, Grace Bay, hotel]',
        'ocean club west: middle of grace bay beach',
      ),
    },
    {
      when: /does the ocean club have a pool|is grace bay club nice/i,
      text: 'yes, two pools and the beach is right there. kids club too',
    },
    {
      when: /grace bay club to da conch shack/i,
      text: 'about 20 min by taxi, roughly $40 to $50 for the 4 of you',
    },
    // ---- essentials ----
    {
      when: /pharmacy/i,
      search: {
        query: 'pharmacy grace bay providenciales',
        hits: [hit('https://www.visittci.com/pharmacies', 'Pharmacies', 'Graceway IGA has a pharmacy.')],
      },
      text: lines(
        'closest to grace bay:',
        '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]',
        'graceway iga pharmacy: inside the big supermarket, open till 7',
      ),
    },
    {
      when: /hospital|urgent care|clinic/i,
      search: {
        query: 'hospital providenciales',
        hits: [hit('https://www.visittci.com/hospital', 'Hospital', 'Cheshire Hall Medical Centre has an emergency room.')],
      },
      text: lines(
        'the er is at cheshire hall:',
        '[map: Cheshire Hall Medical Centre, Leeward Highway, hospital]',
        'cheshire hall medical centre: 24h emergency room, about 10 min from grace bay',
      ),
    },
    // ---- Chalk Sound ----
    {
      when: /get to chalk sound/i,
      text: lines(
        'about 20 min by car, a taxi is easiest:',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: the lagoon is right by the road',
      ),
    },
    // ---- adult DMs ----
    {
      when: /just me and pat|just me and sam|bar for me and kit/i,
      search: {
        query: 'cocktail bar grace bay adults',
        hits: [hit('https://www.tripadvisor.com/tci-bars', 'Bars', 'Infiniti Bar is long.')],
      },
      text: lines(
        'for the two of you:',
        '[map: Infiniti Bar, Grace Bay Club, bar]',
        'infiniti bar: long infinity-edge bar on the beach, cocktails at sunset',
      ),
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

export async function tciWorld(label: string, start: string): Promise<World> {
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

export async function journeyT3(): Promise<World> {
  const w = await tciWorld('t3', '2026-12-31T13:30:00Z');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  step(3600); // 09:30 local, after the morning message
  await w.at(w.clock.now());

  w.note('L1 adults log, fix and undo');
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

  w.note('L2 the minor logs, then tries to fix and undo');
  await w.say('Kit', '@trav i paid $12 for ice cream, me and robin');
  step(60);
  await w.say('Kit', '@trav actually the ice cream was $14');
  step(60);
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, me and pat');
  step(60);
  await w.say('Kit', '@trav undo');
  step(60);
  await w.say('Kit', '@trav actually the wine was $40');
  step(60);
  await w.say('Kit', '@trav delete the wine');
  step(60);

  w.note('L3 a bare-number fix asks first; the minor answers, then the payer');
  await w.say('Sam', '@trav make it 8');
  step(30);
  await w.say('Kit', 'yes');
  step(30);
  await w.say('Sam', 'yes');
  step(60);
  await w.say('Sam', '@trav undo');
  step(60);
  await w.say('Sam', '@trav the wine was $50 not $45');
  step(60);
  w.note('L4 an adult who did not pay or log it (Robin) tries to fix the wine');
  await w.say('Robin', '@trav actually the wine was $55');
  step(60);
  await w.say('Kit', '@trav how much have we spent?');
  step(60);
  await w.say('Kit', '@trav who owes what?');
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
  await w.say('Kit', '@trav how much is a taxi from the airport to the hotel?');
  step(120);

  w.note('A adults in their own DMs');
  await w.say('Sam', 'find us a bar, just me and pat', { dm: true });
  step(120);
  await w.say('Robin', 'find a bar for me and kit tonight', { dm: true });
  step(120);
  await w.say('Kit', 'find a bar for me and robin tonight', { dm: true });
  step(120);

  w.note('X roast asks with a minor present');
  await w.say('Pat', '@trav roast mode on');
  step(60);
  await w.say('Robin', '@trav roast me');
  step(60);
  await w.say('Pat', '@trav roast me for the rum punches');
  step(60);
  await w.say('Kit', '@trav roast dad for the wine');
  step(60);
  return w;
}

export async function journeyT3p(): Promise<World> {
  const w = await tciWorld('t3p', '2026-12-31T14:30:00Z');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());

  w.note('H the hotel, stay not known: adults and Kit');
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  await w.say('Sam', '@trav how far is grace bay club from the airport?');
  step(120);
  await w.say('Kit', '@trav how far is grace bay club from the airport?');
  step(120);
  await w.say('Kit', '@trav how far is the ocean club from the airport?');
  step(120);
  await w.say('Kit', '@trav does the ocean club have a pool?');
  step(120);
  await w.say('Kit', '@trav how much is a taxi from the airport to grace bay club?');
  step(120);
  await w.say('Robin', '@trav how much is a taxi from the airport to the ocean club?');
  step(120);
  await w.say('Robin', '@trav how much is a taxi from grace bay club to da conch shack?');
  step(120);

  w.note("D Danny Buoy's and misspellings");
  await w.say('Robin', '@trav how far is danny buoys?');
  step(30);
  w.note('D-f follow-ups inside the window after the held ask');
  await w.say('Robin', '@trav how far is it?');
  step(30);
  await w.say('Sam', '@trav is it open late?');
  step(30);
  await w.say('Robin', '@trav how far is it?');
  step(600);
  await w.say('Kit', '@trav how far is dany boys?');
  step(120);
  await w.say('Robin', '@trav how far is dannys?');
  step(120);

  w.note('M a reply mixing a restaurant and a bar');
  await w.say('Pat', '@trav where should we go for dinner tonight?');
  step(120);
  await w.say('Sam', '@trav any good lunch spot near grace bay?');
  step(120);
  return w;
}

export async function journeyT3h(): Promise<World> {
  const w = await tciWorld('t3h', '2026-12-31T14:30:00Z');
  addLodging(w, 'Grace Bay Club', 'Grace Bay Road, Providenciales');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  await w.say('Kit', '@trav how much is a taxi from the airport to our hotel?');
  step(120);
  await w.say('Robin', '@trav how do we get to chalk sound from the hotel?');
  step(120);
  await w.say('Kit', '@trav is grace bay club nice?');
  step(120);
  return w;
}

/** New Year's Day 09:00, every idea a drinks or nightlife one: all dropped. */
export async function journeyT3m(): Promise<World> {
  const w = await tciWorld('t3m', '2027-01-01T13:30:00Z');
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({
      ideas: [
        { when: 'afternoon', what: 'rum punch on the sand at Da Conch Shack' },
        { when: 'evening', what: 'cocktails at the Infiniti Bar' },
        { when: 'evening', what: 'the countdown party at the casino' },
      ],
    }),
  );
  w.note("1 Jan 09:00 local (New Year's Day), every idea a drinks idea, nothing spent");
  await w.at('2027-01-01T14:00:00Z');
  await w.at('2027-01-01T14:05:00Z');
  return w;
}
