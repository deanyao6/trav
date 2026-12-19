/**
 * QA holistic check 2026-12-18 (third checkpoint, HEAD df9b729): adult groups
 * on the bookings-off live-style line (qa/checkpoint/lib.ts). Copied from
 * qa/checkpoint2/journeyL2.ts and extended.
 *
 *  - L3: Lisbon, from a SCRATCH COPY of deploy/groups.lisbon.example.json
 *    ($QA_LISBON_GROUPS; Dean 30 "operator": true, Dad 63) with
 *    "allAdults": true added by the harness. The real groups files are never read.
 *  - L3u: the same group WITHOUT allAdults and WITHOUT birth dates.
 *  - B3: four adult friends in Barcelona (allAdults, Dean operator), with the
 *    web-search club answer (journey 4).
 *
 * Model replies are scripted. Ride answers, the spend answer, the roast gate,
 * refusals and ledger lines are code-written: those lines are the product's.
 */
import { readFileSync } from 'node:fs';
import type { World } from '../checkpoint/lib.ts';
import { world } from '../checkpoint/lib.ts';

const exp = (description: string, amount: string, members: string[] | 'everyone', category = 'food') => ({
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
        participants:
          members === 'everyone'
            ? { kind: 'everyone', members: [], count: null, phrase: null }
            : { kind: 'list', members, count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

function common(w: World): void {
  w.model.interpret.push(
    { when: /€40 for dinner/i, call: exp('dinner', '40', 'everyone') },
    { when: /2 cocktails €24/i, call: exp('2 cocktails', '24', ['me', 'Dad'], 'drinks') },
    { when: /2 beers €8/i, call: exp('2 beers', '8', ['me', 'Piotr'], 'drinks') },
    { when: /€30 for the taxi/i, call: exp('taxi', '30', 'everyone', 'transport') },
    { when: /€18 for the tram/i, call: exp('tram', '18', 'everyone', 'transport') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /taxi|uber|cab/i, text: 'about 20 to 25 min by taxi, roughly €20 to €30' },
    { when: /roast/i, text: 'roast incoming 🔥' },
    { when: /no budget|splurg|budget/i, text: 'love that energy. want dinner ideas for tonight?' },
    { when: /spend\?/i, text: '(scripted chat model) not sure what you mean by spend?' },
  );
}

function lisbonFile(mode: 'allAdults' | 'unconfirmed'): unknown {
  const path = process.env['QA_LISBON_GROUPS'];
  if (path === undefined) throw new Error('qa: set QA_LISBON_GROUPS to the scratch copy');
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    groups: { allAdults?: boolean; members: { birthDate?: string; operator?: boolean }[] }[];
  };
  const g = file.groups[0]!;
  if (mode === 'allAdults') g.allAdults = true;
  else {
    delete g.allAdults;
    // the server refuses an operator with no birth date outside allAdults
    for (const m of g.members) {
      delete m.birthDate;
      delete m.operator;
    }
  }
  return file;
}

async function lisbonWorld(label: string, mode: 'allAdults' | 'unconfirmed'): Promise<World> {
  const file = lisbonFile(mode) as {
    groups: { chatId: string; members: { name: string; addresses: string[] }[] }[];
  };
  const g = file.groups[0]!;
  const w = await world({
    label,
    groupsFile: file,
    chatId: g.chatId,
    people: g.members.map((m) => ({ name: m.name, address: m.addresses[0]! })),
    start: '2026-12-18T11:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  common(w);
  return w;
}

function lisbonHotel(w: World): void {
  w.server.stores.group.trips.upsertActivity({
    activityId: 'act_qa_lisbon_hotel',
    tripId: 'trip_lisbon',
    groupId: 'grp_lisbon',
    kind: 'lodging',
    name: 'Hotel Avenida Palace',
    venue: 'Hotel Avenida Palace',
    address: 'Rua 1º de Dezembro 123, Baixa, Lisbon',
    contentTags: [],
    ageRestriction: null,
    createdAt: w.clock.now(),
  } as never);
  w.note('(harness: lodging activity "Hotel Avenida Palace", Baixa, inserted into the store)');
}

export async function journeyL3(): Promise<World> {
  const w = await lisbonWorld('l3', 'allAdults');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('R taxi from the airport to the hotel');
  await w.say('Dean', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  lisbonHotel(w);
  await w.say('Dad', '@trav how much is a taxi from the airport to the hotel?');
  step(120);
  await w.say('Dean', '@trav how much is an uber from the airport to alfama?');
  step(120);

  w.note('B budget: set by the lead, then "no budget" said in passing');
  await w.say('Dean', '@trav budget 1500');
  step(60);
  await w.say('Dad', 'honestly no budget on this trip lol');
  step(60);
  await w.say('Dad', '@trav no budget tonight, we are splurging on dinner');
  step(60);
  await w.say('Dean', '@trav whats our budget?');
  step(60);

  w.note('E the € correction that used to be misread, and the undo after it');
  await w.say('Dean', '@trav 2 cocktails €24, me and dad');
  step(60);
  await w.say('Dean', '@trav actually the cocktails were €28');
  step(60);
  await w.say('Dean', '@trav undo');
  step(60);
  await w.say('Dean', '@trav actually the cocktails were 28');
  step(60);
  await w.say('Dean', '@trav undo');
  step(60);
  await w.say('Dad', '@trav i paid €40 for dinner');
  step(60);
  await w.say('Dad', '@trav actually dinner was 45 euros');
  step(60);

  w.note('S operator spend (Dean is "operator": true; Dad is not)');
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Dean', 'spend?', { dm: true });
  step(60);
  await w.say('Dad', 'spend', { dm: true });
  step(60);
  await w.say('Dad', 'spend?', { dm: true });
  step(60);
  await w.say('Dad', '@trav spend');
  step(60);

  w.note('X roast during the trip');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Dad', '@trav roast me');
  step(60);
  await w.say('Dean', '@trav roast me for the cocktails');
  step(60);
  await w.say('Dean', '@trav roast dad for the dinner');
  step(60);
  return w;
}

/** The same group, no allAdults and no birth dates: what can members still do? */
export async function journeyL3u(): Promise<World> {
  const w = await lisbonWorld('l3u', 'unconfirmed');
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.say('Dad', '@trav i paid €40 for dinner');
  step(60);
  await w.say('Dad', '@trav actually dinner was €45');
  step(60);
  await w.say('Dad', '@trav undo');
  step(60);
  await w.say('Dean', '@trav 2 cocktails €24, me and dad');
  step(60);
  await w.say('Dean', '@trav make it 28');
  step(60);
  await w.say('Dean', '@trav delete the cocktails');
  step(60);
  await w.say('Dean', '@trav who owes what?');
  step(60);
  await w.say('Dean', '@trav settle now');
  step(60);
  await w.say('Dean', '@trav budget 1500');
  step(60);
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Dad', '@trav how much is a taxi from the airport to baixa?');
  step(60);
  await w.say('Dean', "@trav we're all adults here");
  step(60);
  await w.say('Dean', "@trav everyone's 18+");
  step(60);
  await w.say('Dean', '@trav actually the cocktails were €28');
  step(60);
  return w;
}

const P = ['+15555550301', '+15555550302', '+15555550303', '+15555550304'];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Arjun'];
const CHAT = 'iMessage;+;chatqafriends0003';

const clubLines = [
  'razzmatazz and apolo are the big ones tonight:',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]',
  'razzmatazz: five rooms, expect to pay €15 to €20 at the door',
  'most clubs charge €10-20 before 1am, more after',
];

export async function journeyB3(): Promise<World> {
  const w = await world({
    label: 'b3',
    groupsFile: {
      groups: [
        {
          groupId: 'grp_friends',
          name: 'bcn boys',
          chatId: CHAT,
          currency: 'EUR',
          morningTime: '10:00',
          allAdults: true,
          members: NAMES.map((name, i) => ({
            memberId: `mem_f_${name.toLowerCase()}`,
            name,
            addresses: [P[i]!],
            role: i === 0 ? 'lead' : 'member',
            ...(i === 0 ? { operator: true } : {}),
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
    },
    chatId: CHAT,
    people: NAMES.map((name, i) => ({ name, address: P[i]! })),
    start: '2026-12-19T12:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  common(w);
  const search = {
    query: 'clubs barcelona tonight',
    hits: [
      {
        url: 'https://www.timeout.com/barcelona/nightlife',
        title: 'Best clubs in Barcelona',
        citedText: 'Razzmatazz has five rooms.',
      },
    ],
  };
  w.model.chat.unshift(
    { when: /go clubbing tonight(?!,)/i, once: true, search, text: clubLines.join('\n') },
    {
      when: /clubbing tonight, where/i,
      once: true,
      search,
      text: [...clubLines, 'pay dean €20 for the door now and he sorts it'].join('\n'),
    },
    {
      when: /clubbing tonight, any/i,
      once: true,
      search,
      text: [...clubLines.slice(0, 3), 'pay dean €20 and he gets the list'].join('\n'),
    },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('R ride asks');
  await w.say('Chase', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  w.server.stores.group.trips.upsertActivity({
    activityId: 'act_qa_bcn_hotel',
    tripId: 'trip_friends',
    groupId: 'grp_friends',
    kind: 'lodging',
    name: 'Hotel Casa Fuster',
    venue: 'Hotel Casa Fuster',
    address: 'Passeig de Gràcia 132, Gràcia, Barcelona',
    contentTags: [],
    ageRestriction: null,
    createdAt: w.clock.now(),
  } as never);
  w.note('(harness: lodging "Hotel Casa Fuster", Passeig de Gràcia, inserted)');
  await w.say('Chase', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  await w.say('Piotr', 'trav how much is a taxi from the airport to the sagrada familia?');
  step(120);
  await w.say('Arjun', '@trav how much is a taxi from the airport to el born for the 4 of us?');
  step(120);

  w.note('W web-search club answer (journey 4)');
  await w.say('Chase', '@trav we want to go clubbing tonight');
  step(120);
  await w.say('Piotr', '@trav we want to go clubbing tonight, where should we go?');
  step(120);
  await w.say('Arjun', '@trav we want to go clubbing tonight, any ideas?');
  step(120);

  w.note('E € correction, undo, spend');
  await w.say('Chase', '@trav 2 beers €8, me and piotr');
  step(60);
  await w.say('Chase', '@trav actually the beers were €10');
  step(60);
  await w.say('Chase', '@trav undo');
  step(60);
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Chase', 'spend', { dm: true });
  step(60);
  w.note('X roast');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Chase', '@trav roast me');
  step(60);
  await w.say('Piotr', '@trav roast chase for the beers');
  step(60);
  return w;
}
