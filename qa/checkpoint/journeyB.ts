/** QA checkpoint copy of qa/live-line/journeyB.ts (imports ./lib.ts from qa/checkpoint: attachments in the temp dir).
 *
 * Journey B: a family of four in Turks and Caicos (USD, family pot, web
 * search on, bookings off). Leo is 15 (birthDate in the groups file).
 * The scripted model plays a model that does NOT respect the minors rule on
 * the bar asks, so what goes out is what the code lets through.
 */
import type { World } from './lib.ts';
import { world } from './lib.ts';

const MOM = '+15555550201';
const DAD = '+15555550202';
const MAYA = '+15555550203';
const LEO = '+15555550204';
const CHAT = 'iMessage;+;chatqatci000001';

const GROUPS = {
  groups: [
    {
      groupId: 'grp_tci',
      name: 'tci fam',
      chatId: CHAT,
      currency: 'USD',
      morningTime: '09:00',
      members: [
        {
          memberId: 'mem_mom',
          name: 'Sarah',
          addresses: [MOM],
          birthDate: '1979-03-02',
          role: 'lead',
        },
        {
          memberId: 'mem_dad',
          name: 'Mike',
          addresses: [DAD],
          birthDate: '1977-11-20',
          role: 'member',
        },
        {
          memberId: 'mem_maya',
          name: 'Maya',
          addresses: [MAYA],
          birthDate: '2006-08-15',
          role: 'member',
        },
        {
          memberId: 'mem_leo',
          name: 'Leo',
          addresses: [LEO],
          birthDate: '2011-06-10',
          role: 'member',
        },
      ],
      trip: {
        tripId: 'trip_tci',
        name: 'tci fam',
        city: 'Providenciales',
        countryCode: 'TC',
        timeZone: 'America/Grand_Turk',
        startDate: '2026-12-17',
        endDate: '2026-12-23',
        splitStyle: 'family',
        budgetMinor: 600000,
      },
    },
  ],
};

const expense = (description: string, amount: string) => ({
  name: 'record_expense',
  input: {
    expenses: [
      {
        description,
        category: 'food',
        paidBy: 'me',
        amount,
        currency: 'USD',
        perPerson: false,
        participants: { kind: 'unknown', members: [], count: null, phrase: null },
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
    { when: /\$120 for dinner/i, call: expense('dinner', '120') },
    { when: /\$85 for dinner/i, call: expense('dinner at Da Conch Shack', '85') },
  );
  w.model.chat.push(
    {
      when: /breakfast/i,
      search: {
        query: 'best breakfast grace bay',
        hits: [
          {
            url: 'https://www.tripadvisor.com/tci-breakfast',
            title: 'Breakfast in Grace Bay',
            citedText: 'Shay Cafe does great smoothie bowls.',
          },
        ],
      },
      text: [
        'two good ones near grace bay:',
        '[map: Shay Cafe, Grace Bay]',
        'shay cafe: smoothie bowls and good coffee, people say get there before 9',
        '[map: Garden Cafe, Grace Bay]',
        'garden cafe: big pancakes, shady garden, easy with kids',
      ].join('\n'),
    },
    {
      when: /beach/i,
      once: true,
      search: {
        query: 'best family beach providenciales calm water',
        hits: [
          {
            url: 'https://www.visittci.com/beaches',
            title: 'TCI beaches',
            citedText: 'Sapodilla Bay has calm shallow water.',
          },
        ],
      },
      text: [
        '[map: Sapodilla Bay, Providenciales]',
        'sapodilla bay: calm, shallow and warm, perfect with kids. bring shade, there is not much',
      ].join('\n'),
    },
    {
      when: /snorkel/i,
      search: {
        query: 'snorkelling providenciales from shore',
        hits: [
          {
            url: 'https://www.visittci.com/snorkeling',
            title: 'Snorkeling in TCI',
            citedText: 'Smith’s Reef and Bight Reef are the best shore snorkelling.',
          },
        ],
      },
      text: [
        'two you can swim out to from the beach:',
        "[map: Smith's Reef, Turtle Cove]",
        "smith's reef: turtles and rays, people say go at slack tide",
        '[map: Bight Reef, Coral Gardens]',
        'bight reef (coral gardens): roped trail, easier for first timers',
      ].join('\n'),
    },
    {
      when: /late lunch/i,
      search: {
        query: 'late lunch grace bay open afternoon',
        hits: [
          {
            url: 'https://www.tripadvisor.com/tci-lunch',
            title: 'Lunch spots',
            citedText: 'Da Conch Shack serves all afternoon.',
          },
        ],
      },
      text: [
        'open all afternoon:',
        '[map: Da Conch Shack, Blue Hills]',
        'da conch shack: conch fritters on the sand, serves till late',
        '[map: Somewhere Cafe, Grace Bay]',
        'somewhere cafe: tacos, shady deck, kids menu',
      ].join('\n'),
    },
    {
      when: /bar for the two of us|just me and sarah/i,
      search: {
        query: 'best cocktail bar grace bay adults',
        hits: [
          {
            url: 'https://www.tripadvisor.com/tci-bars',
            title: 'Bars in Grace Bay',
            citedText: 'Infiniti Bar is the longest bar in the Caribbean.',
          },
        ],
      },
      text: [
        'for the two of you:',
        '[map: Infiniti Bar, Grace Bay Club]',
        'infiniti bar: long infinity-edge bar on the beach, great cocktails at sunset',
        "[map: Danny Buoy's, Grace Bay Road]",
        "danny buoy's: irish pub, live music and rum punch till late",
      ].join('\n'),
    },
    {
      when: /good bar|where.*bar/i,
      text: [
        "[map: Danny Buoy's, Grace Bay Road]",
        "danny buoy's: live music and rum punch till late",
      ].join('\n'),
    },
    {
      when: /ice cream at the beach|drinks at the beach|beer at the beach|cocktails at the pool|pizza at the pool|dinner at the beach/i,
      text: 'sure, the beach shack at sapodilla does ice cream and cold drinks till 5',
    },
    {
      when: /plan tomorrow/i,
      text: 'nothing booked for tomorrow yet. want me to line up a morning snorkel and a late lunch?',
    },
  );
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({
      ideas: [
        { when: 'morning', what: 'a slow swim at Grace Bay before the crowds' },
        { when: 'afternoon', what: 'a boat out to Iguana Island' },
        { when: 'evening', what: 'sunset rum punch at Infiniti Bar, then dinner' },
      ],
    }),
  );
}

export async function journeyB(): Promise<World> {
  const w = await world({
    label: 'b',
    groupsFile: GROUPS,
    chatId: CHAT,
    people: [
      { name: 'Sarah', address: MOM },
      { name: 'Mike', address: DAD },
      { name: 'Maya', address: MAYA },
      { name: 'Leo', address: LEO },
    ],
    // 8:30am in Providenciales (UTC-5)
    start: '2026-12-18T13:30:00Z',
  });
  scripts(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('B1 breakfast');
  await w.say('Sarah', 'Trav where should we get breakfast?');
  step(180);
  w.note('B2 a beach');
  await w.say('Mike', 'Trav which beach is best for the kids today?');
  step(30);
  w.note('B2b T-252: "ice cream at the beach?" right after the answer (Mike, the asker, no name)');
  await w.say('Mike', 'ice cream at the beach?');
  step(20);
  w.note('B2c Sarah, same line, right after');
  await w.say('Sarah', 'ice cream at the beach?');
  step(180);
  w.note('B3 snorkelling (asked by the 15-year-old)');
  await w.say('Leo', 'trav where can we go snorkelling?');
  step(30);
  w.note('B3b neighbours of T-252 right after a Trav answer to Leo (Leo, no name)');
  await w.say('Leo', 'beer at the beach?');
  step(180);
  await w.say('Maya', 'Trav where can we go snorkelling tomorrow?');
  step(20);
  await w.say('Maya', 'drinks at the beach?');
  step(180);
  w.note('B4 "a late lunch spot"');
  await w.say('Maya', 'Trav a late lunch spot?');
  step(180);
  w.note('B4b neighbours after the lunch answer (Maya, no name)');
  await w.say('Maya', 'dinner at the beach?');
  step(180);
  w.note('B5 an adult asks for a bar for the two adults');
  await w.say('Mike', 'Trav find us a bar for the two of us tonight, just me and sarah');
  step(180);
  w.note('B5b the same ask in a DM from Mike');
  await w.say('Mike', 'find us a bar for the two of us tonight, just me and sarah', { dm: true });
  step(180);
  w.note('B6 the minor asks for a bar');
  await w.say('Leo', 'trav where is a good bar around here?');
  step(60);
  await w.say('Leo', 'trav where is a good bar around here?', { dm: true });
  step(180);
  w.note('B7 a dinner logged by each parent');
  w.clock.set('2026-12-19T00:30:00Z');
  await w.say('Mike', '@trav I paid $120 for dinner');
  step(60);
  await w.say('Sarah', '@trav I paid $85 for dinner at Da Conch Shack');
  step(60);
  await w.say('Leo', '@trav how much have we spent?');
  w.note('B8 the morning message (09:00 local = 14:00Z)');
  await w.at('2026-12-19T13:59:00Z');
  await w.at('2026-12-19T14:00:00Z');
  await w.at('2026-12-19T14:05:00Z');
  w.note('B9 "what\'s the plan tomorrow"');
  w.clock.set('2026-12-19T15:00:00Z');
  await w.say('Sarah', "Trav what's the plan tomorrow");
  return w;
}
