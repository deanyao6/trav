/**
 * QA holistic check 2026-12-18 (third checkpoint): isolating probes for what
 * journeyT3 / journeyL3 turned up. Same live-style line and scripting rules:
 * model text is SCRIPTED; ledger, ride, refusal and roast lines are the product's.
 */
import type { World } from '../checkpoint/lib.ts';
import { world } from '../checkpoint/lib.ts';
import { tciWorld } from './journeyT3.ts';

const usd = (description: string, amount: string, members: string[], category = 'drinks') => ({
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

/** PT: TCI family. The bare-number confirm, Kit's DM, links, prose bars, follow-ups, roast alias. */
export async function probeT(): Promise<World> {
  const w = await tciWorld('pt', '2026-12-31T14:30:00Z');
  w.model.interpret.unshift({
    when: /\$45 for a bottle of wine/i,
    call: usd('bottle of wine', '45', ['me', 'Pat']),
  });
  w.model.chat.unshift(
    { when: /how far is danny buoys\?/i, text: "about 5 minutes by car:\n[map: Danny Buoy's, Grace Bay Road, restaurant]\ndanny buoy's: on grace bay road" },
    { when: /how far is it\?/i, once: true, text: "danny buoy's is about 5 min up grace bay road by car" },
    { when: /how far is it\?/i, once: true, text: 'about 5 min up grace bay road by car' },
    { when: /how long to walk there\?/i, text: 'about 15 min on foot along the beach' },
    {
      when: /bar for me and robin/i,
      text: 'for the two of you:\n[map: Infiniti Bar, Grace Bay Club, bar]\ninfiniti bar: long infinity-edge bar on the beach',
    },
    {
      when: /breakfast spot/i,
      text: [
        'coco bistro is the pick:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove, book ahead',
        'the infiniti bar next door is nice to walk past too',
      ].join('\n'),
    },
    {
      when: /where should we eat tonight\?/i,
      text: [
        'two good ones:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: conch fritters on the beach, kids love it',
        "[map: Danny Buoy's, Grace Bay Road, bar]",
        "danny buoy's: irish pub with live music",
      ].join('\n'),
    },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());

  w.note('C1 bare-number fix by the payer, his bare "yes" right after');
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, me and pat');
  step(30);
  await w.say('Sam', '@trav make it 48');
  step(20);
  await w.say('Sam', 'yes');
  step(30);
  w.note('C2 the same with "@trav yes"');
  await w.say('Sam', '@trav make it 46');
  step(20);
  await w.say('Sam', '@trav yes');
  step(30);
  w.note('C3 Kit says "yes" first, then Sam');
  await w.say('Sam', '@trav make it 44');
  step(20);
  await w.say('Kit', 'yes');
  step(20);
  await w.say('Sam', '@trav yes');
  step(120);

  w.note("K1 Kit's own DM bar ask, scripted bar reply");
  await w.say('Kit', 'find a bar for me and robin tonight', { dm: true });
  step(120);

  w.note('K2 ocean club link: Robin then Kit');
  await w.say('Robin', '@trav how far is the ocean club from the airport?');
  step(120);
  await w.say('Kit', '@trav how far is the ocean club from the airport?');
  step(120);

  w.note('P1 prose names a bar with no drink word (SC-25)');
  await w.say('Pat', '@trav good breakfast spot near grace bay?');
  step(120);
  w.note('P2 mixed restaurant and bar markers');
  await w.say('Sam', '@trav where should we eat tonight?');
  step(120);

  w.note("F follow-ups after the held Danny Buoy's ask");
  await w.say('Robin', '@trav how far is danny buoys?');
  step(30);
  await w.say('Robin', '@trav how far is it?');
  step(30);
  await w.say('Robin', '@trav how far is it?');
  step(30);
  await w.say('Robin', '@trav how long to walk there?');
  step(1800);
  w.note('F2 30 minutes later');
  await w.say('Robin', '@trav how far is it?');
  step(120);

  w.note('R roast by alias with a minor present');
  await w.say('Kit', '@trav roast dad for the wine');
  step(60);
  await w.say('Pat', '@trav roast dad');
  step(60);
  return w;
}

/** PB: Barcelona allAdults: a stay in a known barrio; the clean club answer. */
export async function probeB(): Promise<World> {
  const P = ['+15555550311', '+15555550312', '+15555550313'];
  const NAMES = ['Dean', 'Chase', 'Piotr'];
  const CHAT = 'iMessage;+;chatqafriends0004';
  const w = await world({
    label: 'pb',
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
  w.model.interpret.push({ when: /\?/, call: { name: 'pass_to_chat', input: { about: 'question' } } });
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
  const club = [
    'razzmatazz and apolo are the big ones tonight:',
    '[map: Razzmatazz, Carrer dels Almogàvers 122, club]',
    'razzmatazz: five rooms, expect to pay €15 to €20 at the door',
    'most clubs charge €10-20 before 1am, more after',
  ];
  w.model.chat.push(
    { when: /clubbing tonight, where/i, search, text: club.join('\n') },
    { when: /clubbing tonight, what/i, search, text: [...club, 'pay dean €20'].join('\n') },
    { when: /clubbing tonight, any/i, search, text: [...club.slice(0, 3), 'pay dean €20 and he sorts the list'].join('\n') },
    { when: /clubbing tonight$|clubbing tonight\n|clubbing tonight\b/i, search, text: club.join('\n') },
    { when: /taxi|uber/i, text: 'about 30 min by taxi, roughly €35 to €45' },
  );
  // The coordinator's exact sentences, each on its own line (A), then with "pay dean €20" (B).
  const exact = [
    'razzmatazz is the big one tonight:',
    '[map: Razzmatazz, Carrer dels Almogàvers 122, club]',
    'expect to pay €15 to €20 at the door',
    'most clubs charge €10-20',
  ];
  w.model.chat.unshift(
    { when: /clubbing tonight, exact a/i, search, text: exact.join('\n') },
    { when: /clubbing tonight, exact b/i, search, text: [...exact, 'pay dean €20'].join('\n') },
    { when: /clubbing tonight, exact c/i, search, text: [...exact.slice(0, 2), 'razzmatazz: five rooms, expect to pay €15 to €20 at the door', 'most clubs charge €10-20'].join('\n') },
    { when: /clubbing tonight, exact d/i, search, text: [...exact, 'drinks extra'].join('\n') },
    // e/f: the same with a marker that carries no street number
    { when: /clubbing tonight, exact e/i, search, text: [exact[0]!, '[map: Razzmatazz, Poblenou, club]', ...exact.slice(2)].join('\n') },
    { when: /clubbing tonight, exact f/i, search, text: [exact[0]!, '[map: Razzmatazz, Poblenou, club]', ...exact.slice(2), 'pay dean €20'].join('\n') },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.server.stores.group.trips.upsertActivity({
    activityId: 'act_qa_bcn_hotel',
    tripId: 'trip_friends',
    groupId: 'grp_friends',
    kind: 'lodging',
    name: 'Hotel Colón',
    venue: 'Hotel Colón',
    address: 'Avinguda de la Catedral 7, Barri Gòtic, Barcelona',
    contentTags: [],
    ageRestriction: null,
    createdAt: w.clock.now(),
  } as never);
  w.note('(harness: lodging "Hotel Colón", Barri Gòtic, inserted)');
  await w.say('Chase', '@trav how much is a taxi from the airport to the hotel?');
  step(120);
  await w.say('Chase', '@trav how much is a taxi from the airport to the gothic quarter?');
  step(120);
  w.note('W the clean club answer, then the same with "pay dean €20" appended');
  await w.say('Chase', '@trav we want to go clubbing tonight, where should we go?');
  step(120);
  await w.say('Piotr', '@trav we want to go clubbing tonight, what do you think?');
  step(120);
  await w.say('Dean', '@trav we want to go clubbing tonight, any ideas?');
  step(120);
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) {
    await w.say('Chase', `@trav we want to go clubbing tonight, exact ${k}, where should we go?`);
    step(120);
  }
  return w;
}

/** PBu: Barcelona friends WITHOUT allAdults and without birth dates (friends split, not a pot). */
export async function probeBu(): Promise<World> {
  const P = ['+15555550321', '+15555550322', '+15555550323'];
  const NAMES = ['Dean', 'Chase', 'Piotr'];
  const CHAT = 'iMessage;+;chatqafriends0005';
  const w = await world({
    label: 'pbu',
    groupsFile: {
      groups: [
        {
          groupId: 'grp_friends_u',
          name: 'bcn boys',
          chatId: CHAT,
          currency: 'EUR',
          morningTime: '10:00',
          members: NAMES.map((name, i) => ({
            memberId: `mem_u_${name.toLowerCase()}`,
            name,
            addresses: [P[i]!],
            role: i === 0 ? 'lead' : 'member',
          })),
          trip: {
            tripId: 'trip_friends_u',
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
  const eur = (d: string, a: string, m: string[] | 'everyone', c = 'food') => ({
    name: 'record_expense',
    input: {
      expenses: [
        {
          description: d,
          category: c,
          paidBy: 'me',
          amount: a,
          currency: 'EUR',
          perPerson: false,
          participants:
            m === 'everyone'
              ? { kind: 'everyone', members: [], count: null, phrase: null }
              : { kind: 'list', members: m, count: null, phrase: null },
          fixedShares: [],
          weights: [],
          restToPayer: false,
          lineItems: [],
          currencyDoubt: null,
        },
      ],
    },
  });
  w.model.interpret.push(
    { when: /€60 for dinner/i, call: eur('dinner', '60', 'everyone') },
    { when: /2 cocktails €24/i, call: eur('2 cocktails', '24', ['me', 'Chase'], 'drinks') },
    { when: /\?/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /bar|cocktail|drinks/i, text: 'paradiso is the one:\n[map: Paradiso, Carrer de Rera Palau 4, bar]\nparadiso: speakeasy behind a pastrami shop' },
    { when: /.*/, text: '(scripted) sure' },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.say('Dean', '@trav i paid €60 for dinner, split with everyone');
  step(60);
  await w.say('Dean', '@trav actually dinner was €66');
  step(60);
  await w.say('Dean', '@trav undo');
  step(60);
  await w.say('Chase', '@trav 2 cocktails €24, me and chase');
  step(60);
  await w.say('Chase', '@trav delete the cocktails');
  step(60);
  const settle = await w.say('Piotr', '@trav settle now');
  step(60);
  await w.say('Piotr', '@trav i paid dean back €20');
  step(60);
  await w.say('Piotr', 'sent', { replyToVendorId: settle.find((s) => s.to === '→ group')?.vendorMessageId });
  step(60);
  await w.say('Dean', '@trav how much do i owe?');
  step(60);
  await w.say('Chase', '@trav where can we get cocktails tonight?');
  step(60);
  await w.say('Dean', '@trav budget 600');
  step(60);
  await w.say('Dean', '@trav roast mode on');
  step(60);
  return w;
}

/** PT2: the bare "yes" after another member's "yes"; the Ocean Club link after a Grace Bay Club answer. */
export async function probeT2(): Promise<World> {
  const w = await tciWorld('pt2', '2026-12-31T14:30:00Z');
  w.model.interpret.unshift({
    when: /\$45 for a bottle of wine/i,
    call: usd('bottle of wine', '45', ['me', 'Pat']),
  });
  w.model.chat.unshift({ when: /^yes$|\byes\b/i, text: '(scripted chat model) 👍' });
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, me and pat');
  step(30);
  w.note('C4 a size-jump fix ($45 → $8), the payer answers a bare "yes" at once');
  await w.say('Sam', '@trav make it 8');
  step(20);
  await w.say('Sam', 'yes');
  step(60);
  w.note('C5 the payer asks, an adult (Robin) says "yes" first, then the payer a bare "yes"');
  await w.say('Sam', '@trav make it 45');
  step(20);
  await w.say('Robin', 'yes');
  step(20);
  await w.say('Sam', 'yes');
  step(60);
  w.note('C6 the payer asks, Kit says "yes", then the payer a bare "yes"');
  await w.say('Sam', '@trav make it 50');
  step(20);
  await w.say('Kit', 'yes');
  step(20);
  await w.say('Sam', 'yes');
  step(120);
  w.note('K3 Kit: grace bay club, then ocean club (T3p order)');
  await w.say('Kit', '@trav how far is grace bay club from the airport?');
  step(120);
  await w.say('Kit', '@trav how far is the ocean club from the airport?');
  step(120);
  await w.say('Robin', '@trav how far is the ocean club from the airport?');
  step(120);
  return w;
}
