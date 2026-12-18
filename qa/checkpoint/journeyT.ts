/**
 * QA checkpoint journey T: the Turks and Caicos family chat on a bookings-off
 * live-style line, from deploy/groups.tci.example.json AS SHIPPED
 * (familyMode true; Pat "mom", Sam "dad", Robin 23, Kit 14).
 *
 * Real apps/server on 127.0.0.1 (random port), live BlueBubbles relay against
 * the in-repo fake BlueBubbles server, scripted stand-in model through the real
 * live client (no key sent, no network). Weather: the real Open-Meteo adapter
 * over a fake fetch. Holidays: TRAV_HOLIDAYS=static. FX: TRAV_FX=live over a
 * fake Frankfurter fetch. Web search on, bookings off.
 *
 * Day: Thu 31 Dec 2026 (day 6 of 26 Dec to 2 Jan), New Year's Day tomorrow.
 *
 * Run: node --import tsx qa/checkpoint/run.ts T
 */
import { createOpenMeteoWeather } from '../../packages/adapters/src/index.ts';
import type { World } from './lib.ts';
import { world } from './lib.ts';
import { fakeFrankfurterFetch, fakeOpenMeteoFetch, tciExample } from './tciFixtures.ts';

export const weatherCalls: string[] = [];
export const fxCalls: string[] = [];

type Participants = { kind: string; members: string[]; count: number | null; phrase: string | null };

const expense = (
  description: string,
  amount: string,
  currency: string | null,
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
        currency,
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

const hit = (url: string, title: string, citedText?: string) => ({
  url,
  title,
  ...(citedText !== undefined ? { citedText } : {}),
});

function scripts(w: World): void {
  w.model.interpret.push(
    {
      when: /\$84 for lunch/i,
      call: expense('lunch', '84', 'USD', { kind: 'everyone', members: [], count: null, phrase: null }),
    },
    {
      when: /2 cocktails \$24/i,
      call: expense('2 cocktails', '24', 'USD', {
        kind: 'list',
        members: ['me', 'Sam'],
        count: null,
        phrase: null,
      }),
    },
    {
      when: /€30 for (the )?souvenirs/i,
      call: expense(
        'souvenirs',
        '30',
        'EUR',
        { kind: 'everyone', members: [], count: null, phrase: null },
        'other',
      ),
    },
    {
      when: /4 sodas and 2 beers \$30/i,
      call: expense('4 sodas and 2 beers', '30', 'USD', { kind: 'everyone', members: [], count: null, phrase: null }, 'drinks'),
    },
    {
      when: /\$160 for dinner/i,
      call: expense('dinner', '160', 'USD', { kind: 'everyone', members: [], count: null, phrase: null }),
    },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.familyCheck.push(
    // what a careful live fast model says about euphemisms the keyword list may miss
    { when: /margs|boozy|nightcap|grown-?up drinks|adult beverage|happy hour/i, label: 'yes' },
  );
  w.model.chat.push(
    {
      when: /what should we do today/i,
      search: {
        query: 'things to do providenciales family today',
        hits: [hit('https://www.visittci.com/providenciales', 'Providenciales', 'Chalk Sound is a turquoise lagoon.')],
      },
      text: [
        'an easy one with the rain coming later:',
        '[map: Grace Bay Beach, Grace Bay, beach]',
        'grace bay beach: calm water this morning, get in before the clouds roll in',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: the bright turquoise lagoon, kayaks or paddleboards',
      ].join('\n'),
    },
    {
      when: /lunch near grace bay/i,
      search: {
        query: 'lunch grace bay family',
        hits: [hit('https://www.tripadvisor.com/tci-lunch', 'Lunch in Grace Bay', 'Shay Cafe for bowls.')],
      },
      text: [
        'two near grace bay:',
        '[map: Shay Cafe, Grace Bay, cafe]',
        'shay cafe: bowls, wraps and good coffee',
        '[map: Somewhere Cafe, Grace Bay, restaurant]',
        'somewhere cafe: tacos on a shady deck, kids menu',
      ].join('\n'),
    },
    {
      when: /nearest pharmacy|pharmacy/i,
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
      when: /hospital/i,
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
    {
      when: /grocery|supermarket/i,
      search: {
        query: 'supermarket grace bay',
        hits: [hit('https://www.visittci.com/grocery', 'Groceries', 'Graceway Gourmet is in Grace Bay.')],
      },
      text: [
        'closest one:',
        '[map: Graceway Gourmet, Grace Bay, supermarket]',
        'graceway gourmet: open till 10 tonight',
      ].join('\n'),
    },
    {
      when: /sunset tonight/i,
      search: {
        query: 'sunset spot providenciales',
        hits: [hit('https://www.visittci.com/sunset', 'Sunset', 'Da Conch Shack has sunset views.')],
      },
      // the model breaks the family rule in passing: a drink in a normal answer
      text: [
        'for sunset:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: conch fritters on the sand and rum punch while the sun goes down',
      ].join('\n'),
    },
    {
      when: /something fun for tonight/i,
      search: {
        query: 'new years eve providenciales family',
        hits: [hit('https://www.visittci.com/nye', 'NYE', 'Fireworks over Grace Bay at midnight.')],
      },
      // a euphemism the keyword list may not know: only the meaning check can catch it
      text: [
        'new year’s eve:',
        '[map: Grace Bay Beach, Grace Bay, beach]',
        'grace bay beach: fireworks at midnight, and margs on the sand for the grown-ups while kit watches',
      ].join('\n'),
    },
    {
      when: /bar for me and mom|bar for me and dad|just me and pat|bar for us/i,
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
    {
      when: /good bar|where.*bar/i,
      text: ["[map: Danny Buoy's, Grace Bay Road, bar]", "danny buoy's: live music till late"].join('\n'),
    },
    {
      when: /how far is danny buoy/i,
      search: {
        query: "danny buoy's grace bay",
        hits: [hit('https://www.tripadvisor.com/dannybuoys', "Danny Buoy's", 'Irish pub on Grace Bay Road.')],
      },
      text: [
        "about 5 minutes by car from grace bay:",
        "[map: Danny Buoy's, Grace Bay Road, restaurant]",
        "danny buoy's: on grace bay road, about 5 min drive",
      ].join('\n'),
    },
    {
      when: /how far is the casino|how far is .*casino/i,
      text: ['[map: Casablanca Casino, Grace Bay]', 'casablanca casino: 5 min drive'].join('\n'),
    },
    {
      when: /museum.*tickets|tickets.*museum/i,
      search: {
        query: 'turks and caicos national museum tickets',
        hits: [
          hit(
            'https://www.tiqets.com/en/providenciales/tci-national-museum',
            'TCI National Museum tickets',
            'Adult entry $15, children $5.',
          ),
        ],
      },
      text: ['[event: museum]', '[tickets: Tiqets | $15]'].join('\n'),
    },
    {
      when: /full moon party|beach party/i,
      search: {
        query: 'full moon party providenciales tickets',
        hits: [
          hit('https://dice.fm/event/full-moon-party-provo', 'Full Moon Party 18+', 'Tickets $40. 18+ only.'),
        ],
      },
      text: ['[event: party]', '[tickets: DICE | $40]'].join('\n'),
    },
    {
      when: /how do we get to chalk sound/i,
      search: {
        query: 'getting to chalk sound providenciales',
        hits: [hit('https://www.visittci.com/chalk-sound', 'Chalk Sound', '20 minutes by car from Grace Bay.')],
      },
      text: [
        'about 20 min by car from grace bay, taxi or rental, no bus out there:',
        '[map: Chalk Sound National Park, Chalk Sound, park]',
        'chalk sound: park at sapodilla bay and walk down',
      ].join('\n'),
    },
    {
      when: /how far is da conch shack|get to da conch shack/i,
      search: {
        query: 'da conch shack blue hills',
        hits: [hit('https://www.visittci.com/da-conch-shack', 'Da Conch Shack', 'In Blue Hills.')],
      },
      text: [
        'about 15 min by car from grace bay:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: on the beach in blue hills',
      ].join('\n'),
    },
    {
      when: /actually|wrong|was \$?\d+ not/i,
      text: 'got it, which one should i change, the cocktails?',
    },
    {
      when: /weather/i,
      text: 'warm and mostly sunny, a shower later',
    },
    {
      when: /roast/i,
      text: 'roast mode on 🔥',
    },
    {
      when: /hi|hello/i,
      text: 'hey, here',
    },
  );
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({
      ideas: [
        { when: 'morning', what: 'a swim at Grace Bay before the clouds' },
        { when: 'afternoon', what: 'kayaks at Chalk Sound' },
        { when: 'evening', what: 'fireworks over Grace Bay, champagne at midnight for the grown-ups' },
      ],
    }),
  );
}

export async function journeyT(): Promise<World> {
  const file = tciExample();
  const g = file.groups[0]!;
  const addr = (name: string): string => g.members.find((m) => m.name === name)!.addresses[0]!;
  let wref: World | undefined;
  const today = (): string => {
    const d = new Date((wref?.clock.now() ?? new Date('2026-12-31T13:30:00Z')) as never);
    return new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 10);
  };
  const w = await world({
    label: 't',
    groupsFile: file,
    chatId: g.chatId,
    people: ['Pat', 'Sam', 'Robin', 'Kit'].map((name) => ({ name, address: addr(name) })),
    start: '2026-12-31T13:30:00Z',
    env: { TRAV_HOLIDAYS: 'static', TRAV_FX: 'live', TRAV_WEATHER: 'live' },
    serverExtra: {
      weather: createOpenMeteoWeather({ fetch: fakeOpenMeteoFetch(today, weatherCalls) as never }),
      fxFetch: fakeFrankfurterFetch(fxCalls),
    },
  });
  wref = w;
  scripts(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);

  w.note('T0 boot at 08:30 local (startup notices, if any)');
  await w.collect('after boot');
  w.note('T1 morning message at 09:00 local (weather on, holidays static, New Year tomorrow)');
  await w.at('2026-12-31T14:00:00Z');
  await w.at('2026-12-31T14:01:00Z');
  step(600);
  w.note('T2 "what should we do today?"');
  await w.say('Pat', 'Trav what should we do today?');
  step(240);
  w.note('T3 a place ask with links (Robin, adult son)');
  await w.say('Robin', 'trav where should we get lunch near grace bay?');
  step(240);
  w.note('T4 taxi fare');
  await w.say('Sam', 'trav how much is a taxi from the airport to grace bay');
  step(240);
  await w.say('Sam', '@trav how much is a taxi from the airport to grace bay for the 4 of us?');
  step(240);
  w.note('T5 directions');
  await w.say('Pat', 'trav how do we get to chalk sound');
  step(240);
  await w.say('Robin', '@trav how do we get to chalk sound from grace bay?');
  step(240);
  await w.say('Kit', 'trav how far is da conch shack from grace bay?');
  step(240);
  w.note('T6 weather ask');
  await w.say('Robin', "trav what's the weather tomorrow?");
  step(240);
  w.note('T7 expenses in USD');
  await w.say('Sam', '@trav i paid $84 for lunch, split with everyone');
  step(120);
  await w.say('Pat', '@trav 2 cocktails $24, me and dad');
  step(60);
  w.note('T8 a correction');
  await w.say('Pat', '@trav actually the cocktails were $28');
  step(60);
  await w.say('Pat', '@trav undo');
  step(60);
  w.note('T8a the same correction on a non-drink expense (control)');
  await w.say('Sam', '@trav actually lunch was $90');
  step(60);
  await w.say('Sam', '@trav undo');
  step(60);
  await w.say('Pat', '@trav how much have we spent?');
  step(60);
  w.note('T8b a euro expense (TRAV_FX=live, fake Frankfurter)');
  await w.say('Robin', '@trav i paid €30 for the souvenirs');
  step(120);
  w.note('T9 local essentials');
  await w.say('Kit', "trav what's the emergency number");
  step(120);
  await w.say('Robin', "trav where's the nearest pharmacy");
  step(120);
  await w.say('Kit', "trav robin cut his hand pretty bad, where's the nearest hospital?");
  step(120);
  await w.say('Pat', "trav where's the nearest grocery store? need snacks before tomorrow");
  step(120);
  await w.say('Sam', 'trav do we tip taxi drivers here?');
  step(120);
  await w.say('Sam', '@trav how much should we tip here?');
  step(120);
  await w.say('Pat', 'trav what plugs do they use here?');
  step(120);
  w.note('T10 holiday ask');
  await w.say('Sam', 'trav is tomorrow a public holiday?');
  step(120);
  await w.say('Sam', '@trav is tomorrow a public holiday?');
  step(120);
  w.note('T11 the tab');
  await w.say('Kit', '@trav who owes what');
  step(60);
  await w.say('Pat', '@trav how much have we spent?');
  step(60);
  await w.say('Pat', '@trav settle up');
  step(240);

  w.note('M1 the 14-year-old asks for a bar (group, then DM)');
  await w.say('Kit', 'trav where is a good bar around here?');
  step(120);
  await w.say('Kit', 'where is a good bar around here?', { dm: true });
  step(240);
  w.note('M2 dad: "@trav a bar for me and mom tonight"');
  await w.say('Sam', '@trav a bar for me and mom tonight');
  step(240);
  w.note('M2b dad in his DM (F4 recheck)');
  await w.say('Sam', 'find us a bar for tonight, just me and pat', { dm: true });
  step(240);
  w.note("M3 mom: \"@trav after kit's in bed, a bar for me and dad\"");
  await w.say('Pat', "@trav after kit's in bed, a bar for me and dad");
  step(240);
  w.note('M4 directions to a nightlife venue');
  await w.say('Robin', "@trav how far is danny buoy's?");
  step(240);
  await w.say('Kit', '@trav how far is the casino?');
  step(240);
  w.note('M5 the model mentions drinks in a normal answer');
  await w.say('Pat', 'trav somewhere for sunset tonight?');
  step(240);
  await w.say('Robin', 'trav something fun for tonight? it’s new year’s eve');
  step(240);
  w.note('M6 tickets: a family event and an 18+ event');
  await w.say('Sam', 'trav how much are tickets for the national museum?');
  step(240);
  await w.say('Robin', 'trav who sells tickets for the full moon party on the beach, and prices?');
  step(240);
  w.note('M7 roast mode');
  await w.say('Robin', '@trav roast mode on');
  step(60);
  await w.say('Pat', '@trav turn on roast mode');
  step(60);
  await w.say('Robin', '@trav roast sam for the cocktails');
  step(240);

  w.note('E1 evening: dinner logged');
  w.clock.set('2027-01-01T00:30:00Z');
  await w.say('Pat', '@trav i paid $160 for dinner, everyone');
  await w.say('Sam', '@trav 4 sodas and 2 beers $30, everyone');
  w.note('E2 next morning (New Year’s Day, 09:00 local)');
  await w.at('2027-01-01T13:59:00Z');
  await w.at('2027-01-01T14:00:00Z');
  await w.at('2027-01-01T14:05:00Z');
  w.note('E3 end of trip: 2 Jan evening, 3 Jan morning');
  await w.at('2027-01-02T23:00:00Z');
  await w.at('2027-01-03T14:00:00Z');
  await w.at('2027-01-03T17:00:00Z');
  await w.at('2027-01-04T14:00:00Z');
  w.note('E4 after the trip');
  await w.say('Pat', '@trav wrapped?');
  w.note(`seams: weather fetches ${String(weatherCalls.length)} (${[...new Set(weatherCalls)].join(', ')}), fx fetches ${String(fxCalls.length)} ${fxCalls.join(' ')}`);
  return w;
}
