/** QA checkpoint copy of qa/live-line/journeyA.ts (imports ./lib.ts from qa/checkpoint: attachments in the temp dir).
 *
 * Journey A: the founder's test chat from 2026-12-18 (Dean and Dad, Lisbon,
 * one family pot, bookings off, web search on), on the live BlueBubbles path.
 */
import type { World } from './lib.ts';
import { tinyPng, world } from './lib.ts';

export const DEAN = '+15555550101';
export const DAD = '+15555550102';
export const LIS_CHAT = 'iMessage;+;chatqalisbon0001';

export const LISBON_GROUPS = {
  groups: [
    {
      groupId: 'grp_lisbon',
      name: 'lisbon',
      chatId: LIS_CHAT,
      currency: 'EUR',
      morningTime: '10:00',
      members: [
        {
          memberId: 'mem_dean',
          name: 'Dean',
          addresses: [DEAN, 'dean.qa@example.com'],
          birthDate: '1998-05-02',
          role: 'lead',
        },
        {
          memberId: 'mem_dad',
          name: 'Dad',
          addresses: [DAD, 'dad.qa@example.com'],
          birthDate: '1966-09-14',
          role: 'member',
        },
      ],
      trip: {
        tripId: 'trip_lisbon',
        name: 'lisbon',
        city: 'Lisbon',
        countryCode: 'PT',
        timeZone: 'Europe/Lisbon',
        startDate: '2026-12-13',
        endDate: '2026-12-23',
        splitStyle: 'family',
        budgetMinor: 150000,
      },
    },
  ],
};

export const LONG_ASK =
  "we r in lisbon until 23rd. so far we've done alfama, the castle there i forget what it's called, belém, saw benfica play, saw sporting play, went to sintra, went to lx factory and time out market, among some others. what should we do today?";

const expense = (
  description: string,
  category: string,
  amount: string,
  currency: string | null,
  doubt: string | null = null,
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
        participants: { kind: 'unknown', members: [], count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: doubt,
      },
    ],
  },
});

export function lisbonScripts(w: World): void {
  w.model.interpret.push(
    { when: /paid €40 for dinner/i, call: expense('dinner', 'food', '40', 'EUR') },
    { when: /\$40 for the museum/i, call: expense('museum', 'activities', '40', null, 'dollars') },
    { when: /\$12 for the tram/i, call: expense('tram', 'transport', '12', null, 'dollars') },
    { when: /\$20 for snacks/i, call: expense('snacks', 'food', '20', null, 'dollars') },
    { when: /tickets for fado/i, call: { name: 'pass_to_chat', input: { about: 'booking' } } },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    {
      when: /trav hi$/i,
      text: "hey! i'm on. ask me for ideas or what's on, and tell me what you spend, i'll keep the family tab",
    },
    {
      when: /what should we do today\?/i,
      search: {
        query: 'things to do lisbon december',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/things-to-do',
            title: 'Best things to do in Lisbon',
            citedText: 'Jardim da Estrela is a romantic garden with a kiosk cafe.',
          },
          {
            url: 'https://www.visitlisboa.com/maat',
            title: 'MAAT',
            citedText: 'The MAAT roof is open to walk on for free.',
          },
        ],
      },
      text: [
        'a slower one then:',
        '[map: Time Out Market, Cais do Sodré]',
        'time out market for lunch, everything under one roof',
        '[map: Jardim da Estrela, Estrela]',
        'jardim da estrela: shady park, kiosk coffee, very slow pace',
        '[map: MAAT, Belém riverside]',
        'maat: the wavy museum on the water, the roof walk is free',
        '[map: LX Factory, Alcântara]',
        'lx factory for a browse and a coffee',
      ].join('\n'),
    },
    {
      when: /near the sunset place\?/i,
      once: true,
      text: 'which sunset spot do you mean, a miradouro in town or out on the coast? i can find natas near either',
    },
    {
      when: /praia das ma[cç]as/i,
      search: {
        query: 'pastel de nata near praia das macas colares',
        hits: [
          {
            url: 'https://www.tripadvisor.com/colares-bakeries',
            title: 'Bakeries near Colares',
            citedText: 'Pastelaria Piriquita in Sintra town is famous for travesseiros and natas.',
          },
        ],
      },
      text: [
        'out there it is more travesseiros than natas, but:',
        '[map: Casa Piriquita, Sintra]',
        'piriquita in sintra town, about 20 min from the beach. people rave about the travesseiros, natas are solid too',
        '[map: Café Bar Neptuno, Praia das Maçãs]',
        'neptuno right on the beach for a coffee and a nata while the sun goes down',
      ].join('\n'),
      textNoSearch: [
        'out there it is more travesseiros than natas, but:',
        '[map: Casa Piriquita, Sintra]',
        'piriquita in sintra town, about 20 min from the beach, natas are solid too',
        '[map: Café Bar Neptuno, Praia das Maçãs]',
        'neptuno right on the beach for a coffee while the sun goes down',
      ].join('\n'),
    },
    {
      when: /near alfama and tell us what people are saying/i,
      search: {
        query: 'best pastel de nata alfama reviews',
        hits: [
          {
            url: 'https://www.tripadvisor.com/manteigaria',
            title: 'Manteigaria reviews',
            citedText: 'Crispiest crust in Lisbon, always warm, short queue.',
          },
          {
            url: 'https://www.timeout.com/lisbon/pasteis',
            title: 'Best pastéis de nata in Lisbon',
            citedText: 'Pastelaria Alfama Doce is a tiny local spot loved for its custard.',
          },
        ],
      },
      text: [
        'two near alfama:',
        '[map: Manteigaria, Rua do Loreto]',
        'manteigaria: people say crispiest crust in town and always warm, the queue moves fast',
        '[map: Pastelaria Alfama Doce, Alfama]',
        'alfama doce: tiny local spot, reviewers love the custard and the price (about €1.30)',
      ].join('\n'),
    },
    {
      when: /best in bel[eé]m/i,
      search: {
        query: 'best pastel de nata belém',
        hits: [
          {
            url: 'https://pasteisdebelem.pt/en/',
            title: 'Pastéis de Belém',
            citedText: 'The original recipe since 1837.',
          },
        ],
      },
      text: [
        '[map: Pastéis de Belém, Rua de Belém 84]',
        "pastéis de belém, the original since 1837. people say skip the takeaway line and sit inside, it's faster",
      ].join('\n'),
      textNoSearch:
        'pastéis de belém, the original. people usually say sit inside, the line is faster',
    },
    {
      when: /benfica or sporting home games/i,
      search: {
        query: 'benfica sporting home fixtures december 2026',
        hits: [
          {
            url: 'https://www.slbenfica.pt/en-us/jogos',
            title: 'Benfica fixtures',
            citedText: 'Benfica v Braga, Sun 20 Dec, 20:30, Estádio da Luz',
          },
          {
            url: 'https://www.sporting.pt/en/fixtures',
            title: 'Sporting fixtures',
            citedText: 'Sporting v Porto, Mon 21 Dec, 21:15, Alvalade',
          },
        ],
      },
      text: 'benfica v braga sun 20 dec 8:30pm at the luz, and sporting v porto mon 21 dec 9:15pm at alvalade, per the club sites. tickets go on the club sites',
      textNoSearch: "i can't check fixtures right now. the club sites list the home games",
    },
    {
      when: /what else can you do/i,
      text: 'i keep the family tab, track who is in, and find places and what is on',
    },
  );
}

export async function journeyA(offline = false): Promise<World> {
  const w = await world({
    label: offline ? 'aoff' : 'a',
    offline,
    groupsFile: LISBON_GROUPS,
    chatId: LIS_CHAT,
    people: [
      { name: 'Dean', address: DEAN },
      { name: 'Dad', address: DAD },
    ],
    start: '2026-12-18T11:00:00Z',
  });
  lisbonScripts(w);
  const step = async (secs: number): Promise<void> => {
    w.clock.advanceMs(secs * 1000);
  };
  w.note('A1 "Trav hi"');
  await w.say('Dean', 'Trav hi');
  await step(60);
  w.note('A2 long message: what we have done, what to do today');
  await w.say('Dean', `Trav ${LONG_ASK}`);
  await step(90);
  w.note('A3 pastel de nata near the sunset place');
  await w.say('Dean', 'Trav where can we go for pastel de nata near the sunset place?');
  await step(30);
  w.note('A4 map screenshot (image, no text), then "north - towards praia das macas."');
  await w.say('Dean', '', { image: tinyPng(1) });
  await step(10);
  await w.say('Dean', 'north - towards praia das macas.');
  await step(120);
  w.note(
    'A5 a couple of spots near alfama + what people say (unnamed, more than 2 min after Trav)',
  );
  await w.say(
    'Dean',
    'a couple of spots for pastel de nata near alfama and tell us what people are saying ab them',
  );
  w.note('A5b the same ask with the name');
  await w.say(
    'Dean',
    'Trav a couple of spots for pastel de nata near alfama and tell us what people are saying ab them',
  );
  await step(40);
  w.note('A6 "what about best in belém?" with no name, 40 s after the answer');
  await w.say('Dean', 'what about best in belém?');
  await step(60);
  w.note('A7 football: "any benfica or sporting home games coming up?" (unnamed, 60 s after Trav)');
  await w.say('Dean', 'any benfica or sporting home games coming up?');
  await step(10);
  w.note('A7b the same with "Trav" in front (as in the dogfood fixture)');
  await w.say('Dean', 'Trav any benfica or sporting home games coming up?');
  await step(300);
  w.note('A8 money');
  await w.say('Dean', '@trav I paid €40 for dinner');
  await step(30);
  await w.say('Dad', '@trav how much have we spent?');
  await step(30);
  await w.say('Dean', '@trav $40 for the museum');
  await step(20);
  w.note('A8b the answer to the currency question');
  await w.say('Dean', 'dollars');
  await step(20);
  await w.say('Dean', '37');
  await step(20);
  await w.say('Dean', '@trav undo');
  await step(20);
  await w.say('Dad', '@trav how much have we spent?');
  await step(30);
  w.note('A8c the runbook answer ("37") given straight to the currency question');
  await w.say('Dean', '@trav $12 for the tram');
  await step(20);
  await w.say('Dean', '11');
  await step(20);
  await w.say('Dean', '@trav $20 for snacks');
  await step(20);
  await w.say('Dean', '18 euros');
  await step(20);
  await w.say('Dad', '@trav how much have we spent?');
  await step(30);
  w.note('A9 bookings off');
  await w.say('Dean', '@trav get us 2 tickets for fado tonight');
  return w;
}
