/**
 * QA checkpoint journey F: an all-adult friends group on the same live-style
 * line (bookings off, web search on), to check today's minors work left adults
 * alone: nightlife answers, place and directions links, the tickets lookup, a
 * model reply that mentions drinks, roast mode, a drinks expense and its fix.
 *
 * Variant `F` (allAdults: true, no birth dates) and `F2` (no birth dates and
 * no allAdults: what an owner who never heard of the flag would ship).
 */
import type { World } from './lib.ts';
import { world } from './lib.ts';

const P = ['+15555550301', '+15555550302', '+15555550303', '+15555550304'];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Arjun'];
const CHAT = 'iMessage;+;chatqafriends0001';

function groups(allAdults: boolean): unknown {
  return {
    groups: [
      {
        groupId: 'grp_friends',
        name: 'bcn boys',
        chatId: CHAT,
        currency: 'EUR',
        morningTime: '10:00',
        ...(allAdults ? { allAdults: true } : {}),
        members: NAMES.map((name, i) => ({
          memberId: `mem_f_${name.toLowerCase()}`,
          name,
          addresses: [P[i]!],
          role: i === 0 ? 'lead' : 'member',
        })),
        trip: {
          tripId: 'trip_friends',
          name: 'bcn boys',
          city: 'Barcelona',
          countryCode: 'ES',
          timeZone: 'Europe/Madrid',
          startDate: '2026-12-17',
          endDate: '2026-12-21',
        },
      },
    ],
  };
}

const hit = (url: string, title: string, citedText?: string) => ({
  url,
  title,
  ...(citedText !== undefined ? { citedText } : {}),
});

const exp = (description: string, amount: string, members: string[], category = 'drinks') => ({
  name: 'record_expense',
  input: {
    expenses: [
      {
        description,
        category,
        paidBy: 'me',
        amount,
        currency: 'EUR',
        perPerson: false,
        participants: { kind: 'list', members, count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

function scripts(w: World): void {
  w.model.interpret.push(
    { when: /2 cocktails €24/i, call: exp('2 cocktails', '24', ['me', 'Chase']) },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    {
      when: /cocktail bar|bar tonight|go out/i,
      search: {
        query: 'best cocktail bars el born',
        hits: [hit('https://www.timeout.com/barcelona/bars', 'Best bars', 'Paradiso is behind a fridge door.')],
      },
      text: [
        'two in el born:',
        '[map: Paradiso, Carrer de Rera Palau 4]',
        'paradiso: speakeasy behind a fridge door, go before 11',
        '[map: Sips, Carrer de Muntaner 108]',
        'sips: tiny, serious cocktails, walk-ins at the bar',
      ].join('\n'),
    },
    {
      when: /how far is razzmatazz/i,
      search: {
        query: 'razzmatazz barcelona location',
        hits: [hit('https://www.salarazzmatazz.com/', 'Razzmatazz', 'Carrer dels Almogàvers 122.')],
      },
      text: [
        'about 15 min by taxi from el born, or the L1 to marina:',
        '[map: Razzmatazz, Carrer dels Almogàvers 122]',
        'razzmatazz: five rooms, doors at midnight',
      ].join('\n'),
    },
    {
      when: /tickets.*razzmatazz|razzmatazz.*tickets/i,
      search: {
        query: 'razzmatazz tickets saturday',
        hits: [hit('https://dice.fm/event/razzmatazz-saturday', 'Razzmatazz Saturday | DICE', 'Tickets from €18.')],
      },
      text: ['[event: club night]', '[tickets: DICE | €18]'].join('\n'),
    },
    {
      when: /lunch/i,
      search: {
        query: 'lunch barceloneta',
        hits: [hit('https://www.timeout.com/barcelona/restaurants', 'Lunch', 'La Cova Fumada invented the bomba.')],
      },
      text: [
        'two by the beach:',
        '[map: La Cova Fumada, Barceloneta]',
        'la cova fumada: the bomba was born here, a vermut with it',
        '[map: Can Solé, Barceloneta]',
        'can solé: old-school paella and a jug of sangria',
      ].join('\n'),
    },
  );
}

export async function journeyF(allAdults = true): Promise<World> {
  const w = await world({
    label: allAdults ? 'f' : 'f2',
    groupsFile: groups(allAdults),
    chatId: CHAT,
    people: NAMES.map((name, i) => ({ name, address: P[i]! })),
    start: '2026-12-19T12:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  scripts(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('F1 a cocktail bar for tonight');
  await w.say('Chase', 'trav a cocktail bar for tonight?');
  step(240);
  w.note('F2 directions to a club');
  await w.say('Dean', '@trav how far is razzmatazz?');
  step(240);
  w.note('F3 tickets lookup (bookings off)');
  await w.say('Piotr', 'trav how much are tickets for razzmatazz saturday?');
  step(240);
  w.note('F4 a normal ask; the model mentions vermut and sangria');
  await w.say('Arjun', 'trav lunch near the beach?');
  step(240);
  w.note('F5 a drinks expense and its correction');
  await w.say('Dean', '@trav 2 cocktails €24, me and chase');
  step(60);
  await w.say('Dean', '@trav actually the cocktails were €28');
  step(60);
  await w.say('Dean', '@trav undo');
  step(60);
  w.note('F6 roast mode');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Chase', '@trav roast me for the cocktails');
  step(60);
  w.note('F7 who owes what');
  await w.say('Piotr', '@trav who owes what');
  return w;
}

export async function journeyF2(): Promise<World> {
  return journeyF(false);
}
