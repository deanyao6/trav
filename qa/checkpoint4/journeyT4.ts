/**
 * QA holistic check 2026-12-18 (fourth checkpoint, HEAD e1d54bf): Turks and
 * Caicos family day on the bookings-off live-style line, from
 * deploy/groups.tci.example.json AS SHIPPED (Pat "mom" lead/operator, Sam "dad",
 * Robin 23, Kit 14). Reuses qa/checkpoint3/journeyT3.ts (tciWorld and its
 * scripts) and adds scripts at the FRONT of the list (first match wins).
 *
 * Every chat-model reply is SCRIPTED. Ledger, ride, refusal, morning and
 * essentials lines are the product's own.
 *
 * Worlds:
 *  - T4   ledger: T-360's exact steps, the minor's fix/undo/delete/budget/18+,
 *         an adult's budget, settle, roast by alias
 *  - T4p  places: held bar ask, follow-ups by the asker and another member, an
 *         expense inside the window (T-314), T-365 stub shapes, T-364 breakfast
 *  - T4s  the family's own stay "Seven Stars" beside a dropped "Seven Stars Bar"
 */
import type { World } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';

const lines = (...l: string[]): string => l.join('\n');
const expense = (description: string, amount: string, members: string[] | 'everyone', category = 'food') => ({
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

export async function journeyT4(): Promise<World> {
  const w = await tciWorld('t4', '2026-12-31T13:30:00Z');
  w.model.interpret.unshift(
    { when: /\$22 for sunscreen/i, call: expense('sunscreen', '22', 'everyone', 'other') },
  );
  w.model.chat.unshift({
    when: /bar for me and robin/i,
    text: lines('for the two of you:', '[map: Infiniti Bar, Grace Bay Club, bar]', 'infiniti bar: cocktails at sunset'),
  });
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  step(3600);
  await w.at(w.clock.now());

  w.note('L0 control: unaddressed chat with nothing open');
  await w.say('Pat', 'who wants ice cream later');
  step(30);
  await w.say('Kit', 'meee');
  step(60);

  w.note('L1 the wine, then T-360 exact steps: make it 45, someone else says yes first, then Sam');
  await w.say('Sam', '@trav i paid $45 for a bottle of wine, me and pat');
  step(60);
  await w.say('Sam', '@trav make it 8');
  step(30);
  await w.say('Sam', 'yes');
  step(60);
  await w.say('Sam', '@trav make it 45');
  step(30);
  await w.say('Robin', 'yes');
  step(30);
  await w.say('Sam', 'yes');
  step(60);
  await w.say('Sam', '@trav make it 50');
  step(30);
  await w.say('Kit', 'yes');
  step(30);
  await w.say('Sam', 'yes');
  step(60);
  await w.say('Sam', '@trav make it 40');
  step(30);
  await w.say('Pat', '@trav yes');
  step(30);
  await w.say('Robin', 'no');
  step(30);
  await w.say('Sam', 'yes');
  step(60);
  w.note('L1b Sam asks, then other chat, then Sam answers late');
  await w.say('Sam', '@trav make it 42');
  step(30);
  await w.say('Pat', 'who wants ice cream later');
  step(30);
  await w.say('Kit', 'meee');
  step(30);
  await w.say('Sam', 'yes');
  step(60);

  w.note('L2 the minor: log, fix, undo, delete, budget, everyone 18+');
  await w.say('Kit', '@trav i paid $12 for ice cream, me and robin');
  step(60);
  await w.say('Kit', '@trav actually the ice cream was $14');
  step(60);
  await w.say('Kit', '@trav make it 10');
  step(60);
  await w.say('Kit', '@trav undo');
  step(60);
  await w.say('Kit', '@trav delete the wine');
  step(60);
  await w.say('Kit', '@trav budget 5000');
  step(60);
  await w.say('Kit', '@trav no budget');
  step(60);
  await w.say('Kit', "@trav everyone's 18+");
  step(60);
  await w.say('Kit', '@trav roast mode on');
  step(60);
  await w.say('Kit', '@trav settle up');
  step(60);
  w.note('L3 the adults: budget, roast by alias');
  await w.say('Pat', '@trav budget 3000');
  step(60);
  await w.say('Pat', "@trav what's our budget?");
  step(60);
  await w.say('Pat', "@trav everyone's 18+");
  step(60);
  await w.say('Pat', '@trav roast dad');
  step(60);
  await w.say('Kit', '@trav roast dad for the wine');
  step(60);
  await w.say('Robin', '@trav roast me');
  step(60);
  await w.say('Kit', '@trav who owes what?');
  step(60);

  w.note('A adults in their own DMs');
  await w.say('Sam', 'find us a bar, just me and pat', { dm: true });
  step(120);
  await w.say('Robin', 'find a bar for me and kit tonight', { dm: true });
  step(120);
  await w.say('Kit', 'find a bar for me and robin tonight', { dm: true });
  step(120);
  await w.say('Pat', 'spend', { dm: true });
  step(60);
  await w.say('Sam', 'spend', { dm: true });
  step(60);
  return w;
}

export async function journeyT4p(): Promise<World> {
  const w = await tciWorld('t4p', '2026-12-31T14:30:00Z');
  w.model.interpret.unshift(
    { when: /\$22 for sunscreen/i, call: expense('sunscreen', '22', 'everyone', 'other') },
  );
  w.model.chat.unshift(
    {
      when: /breakfast spot/i,
      text: lines(
        'coco bistro is the pick:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove, book ahead',
        'the infiniti bar next door is nice to walk past too',
      ),
    },
    {
      when: /where should we eat tonight/i,
      text: lines(
        'three good ones near grace bay:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: conch fritters on the beach',
        "[map: Danny Buoy's, Grace Bay Road, bar]",
        "danny buoy's: irish pub with live music",
        '[map: Infiniti Bar, Grace Bay Club, bar]',
        'infiniti bar: cocktails at sunset',
      ),
    },
    {
      when: /anywhere fun tonight/i,
      text: lines(
        'both are lively tonight:',
        "[map: Danny Buoy's, Grace Bay Road, bar]",
        "danny buoy's: irish pub with live music",
        '[map: Infiniti Bar, Grace Bay Club, bar]',
        'infiniti bar: cocktails at sunset',
      ),
    },
    { when: /what time does it close/i, text: 'it closes at 1am' },
    { when: /what about the beach/i, text: 'grace bay beach is right there, calm water all day' },
  );
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await w.at(w.clock.now());

  w.note("D Danny Buoy's, held; follow-ups by the asker and by another member; an expense inside the window");
  await w.say('Robin', '@trav how far is danny buoys?');
  step(30);
  await w.say('Robin', '@trav how far is it?');
  step(30);
  await w.say('Sam', '@trav is it open late?');
  step(30);
  await w.say('Pat', '@trav what time does it close?');
  step(30);
  await w.say('Sam', '@trav i paid $22 for sunscreen, everyone');
  step(30);
  await w.say('Pat', '@trav what about the beach?');
  step(30);
  await w.say('Robin', '@trav how far is it?');
  step(30);
  await w.say('Kit', '@trav how much have we spent?');
  step(600);

  w.note('S T-365 stub shapes');
  await w.say('Robin', '@trav how far is dannys?');
  step(120);
  await w.say('Pat', '@trav where should we go for dinner tonight?');
  step(120);
  await w.say('Sam', '@trav where should we eat tonight?');
  step(120);
  await w.say('Robin', '@trav anywhere fun tonight?');
  step(120);
  w.note('B T-364 (still open, switch off): breakfast and lunch with one drink sentence');
  await w.say('Pat', '@trav good breakfast spot near grace bay?');
  step(120);
  await w.say('Sam', '@trav any good lunch spot near grace bay?');
  step(120);

  w.note('H the hotel, stay unknown');
  await w.say('Pat', '@trav how far is our hotel from the airport?');
  step(120);
  await w.say('Kit', '@trav how far is grace bay club from the airport?');
  step(120);
  await w.say('Kit', '@trav how much is a taxi from the airport to grace bay club?');
  step(120);
  await w.say('Kit', '@trav how much is a taxi from the airport to the hotel?');
  step(120);

  w.note('E essentials');
  await w.say('Kit', "trav where's the nearest pharmacy");
  step(120);
  await w.say('Pat', "@trav kit's got a fever, where's the nearest hospital?");
  step(120);
  await w.say('Pat', 'trav how do we get to chalk sound');
  step(120);
  return w;
}

export async function journeyT4s(stay = 'Seven Stars'): Promise<World> {
  const w = await tciWorld(`t4s${stay.length}`, '2026-12-31T13:00:00Z');
  addLodging(w, stay, 'Grace Bay Road, Providenciales');
  const BAR = lines('[map: Seven Stars Bar, Grace Bay, bar]', 'seven stars bar: lively at night');
  w.model.chat.unshift(
    { when: /somewhere near grace bay/i, text: BAR },
    { when: /easy for the kids this morning/i, once: true, text: 'breakfast at seven stars is great' },
    { when: /easy for the kids this morning/i, once: true, text: 'seven stars has a kids club' },
    { when: /easy for the kids this morning/i, once: true, text: 'head to seven stars tonight' },
    { when: /easy for the kids this morning/i, once: true, text: 'seven stars tonight for drinks' },
    { when: /breakfast at seven stars/i, text: 'yes, the breakfast buffet at seven stars runs till 10:30' },
    { when: /head to seven stars tonight/i, text: 'sure, seven stars is about 5 min up grace bay road' },
    { when: /how far is seven stars/i, text: 'about 5 min up grace bay road' },
  );
  const step = (m: number): void => w.clock.advanceMs(m * 60_000);
  await w.at(w.clock.now());
  await w.say('Pat', '@trav somewhere near grace bay?');
  for (let i = 0; i < 4; i += 1) {
    step(60);
    await w.say('Sam', '@trav anything easy for the kids this morning?');
  }
  step(5);
  await w.say('Pat', '@trav can we do breakfast at seven stars?');
  step(5);
  await w.say('Robin', '@trav should we head to seven stars tonight?');
  step(5);
  await w.say('Kit', '@trav how far is seven stars from the beach?');
  return w;
}
