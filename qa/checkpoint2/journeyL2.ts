/**
 * QA holistic check 2026-12-18 (second checkpoint): adult groups on the
 * bookings-off live-style line (qa/checkpoint/lib.ts).
 *
 *  - L2: Lisbon, from a SCRATCH COPY of deploy/groups.lisbon.example.json with
 *    the REPLACE_ values filled in (made-up numbers; Dean 30, Dad 63; Dean is
 *    "operator": true as in the example). Path: $QA_LISBON_GROUPS. The real
 *    groups files are never read.
 *  - B2: four adult friends in Barcelona (`allAdults: true`, trip 17 to 21 Dec).
 *
 * Model replies are scripted. Ride answers, the spend answer, the roast gate
 * and ledger lines are code-written: those lines are the product's.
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
    { when: /2 cocktails €24/i, call: exp('2 cocktails', '24', ['me', 'Chase'], 'drinks') },
    { when: /€30 for the taxi/i, call: exp('taxi', '30', 'everyone', 'transport') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /taxi|uber|cab/i, text: 'about 20 to 25 min by taxi, roughly €20 to €30' },
    { when: /roast/i, text: 'roast incoming 🔥' },
    { when: /actually/i, text: 'which one should i change?' },
  );
}

export async function journeyL2(): Promise<World> {
  const path = process.env['QA_LISBON_GROUPS'];
  if (path === undefined) throw new Error('qa: set QA_LISBON_GROUPS to the scratch copy');
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    groups: { chatId: string; members: { name: string; addresses: string[] }[] }[];
  };
  const g = file.groups[0]!;
  const w = await world({
    label: 'l2',
    groupsFile: file,
    chatId: g.chatId,
    people: g.members.map((m) => ({ name: m.name, address: m.addresses[0]! })),
    start: '2026-12-18T11:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  common(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('R ride asks (no hotel known)');
  await w.say('Dean', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  await w.say('Dad', 'trav how much is a taxi from the airport to baixa?');
  step(120);
  await w.say('Dean', '@trav how much is an uber from the airport to alfama?');
  step(120);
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
  await w.say('Dean', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  await w.say('Dad', '@trav i paid €40 for dinner');
  step(120);

  w.note('S operator spend (Dean is "operator": true; Dad is not)');
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Dean', 'spend?', { dm: true });
  step(60);
  await w.say('Dean', 'how much have you cost us so far', { dm: true });
  step(60);
  await w.say('Dad', 'spend', { dm: true });
  step(60);
  await w.say('Dad', 'spend?', { dm: true });
  step(60);
  await w.say('Dean', '@trav spend');
  step(60);
  await w.say('Dad', '@trav how much did we spend?');
  step(60);

  w.note('X roast during the trip (13 to 20 Dec, today 18 Dec)');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Dean', '@trav roast me');
  step(60);
  await w.say('Dad', '@trav roast me');
  step(60);
  await w.say('Dean', '@trav roast dad for the dinner');
  step(60);
  return w;
}

const P = ['+15555550301', '+15555550302', '+15555550303', '+15555550304'];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Arjun'];
const CHAT = 'iMessage;+;chatqafriends0002';

export async function journeyB2(): Promise<World> {
  const w = await world({
    label: 'b2',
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
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('R ride asks');
  await w.say('Chase', '@trav how much is a taxi from the airport to the hotel');
  step(120);
  await w.say('Piotr', 'trav how much is a taxi from the airport to the sagrada familia?');
  step(120);
  await w.say('Arjun', '@trav how much is a taxi from the airport to el born for the 4 of us?');
  step(120);
  w.note('E expense and a € correction (Q16)');
  await w.say('Dean', '@trav 2 cocktails €24, me and chase');
  step(60);
  await w.say('Dean', '@trav actually the cocktails were €28');
  step(60);
  await w.say('Chase', '@trav i paid €30 for the taxi');
  step(60);
  w.note('X roast during the trip (Q7)');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Chase', '@trav roast me');
  step(60);
  await w.say('Dean', '@trav roast me for the cocktails');
  step(60);
  await w.say('Piotr', '@trav roast chase for the taxi');
  step(60);
  w.note('X2 after the trip (23 Dec)');
  w.clock.set('2026-12-23T12:00:00Z');
  await w.say('Chase', '@trav roast me');
  return w;
}
