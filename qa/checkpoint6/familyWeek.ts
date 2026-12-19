/**
 * QA checkpoint 6 (2026-12-19, HEAD 497a28e): the Turks and Caicos family WEEK, played as a
 * family would, on the bookings-off live-style line (qa/checkpoint/lib.ts), from
 * deploy/groups.tci.example.json AS SHIPPED (Pat "mom" lead+operator, Sam "dad", Robin 23,
 * Kit 14; trip Sat 26 Dec 2026 to Sat 2 Jan 2027, America/Grand_Turk, UTC-5).
 *
 * Every chat-model reply is SCRIPTED and starts with a tag like "[S:beach]" so it can never be
 * mistaken for the product's own words. Interpreter (expense reader) calls are scripted the way
 * the loop tests script them (record_expense / pass_to_chat). Ledger, refusal, essentials,
 * fare, settle, morning, Wrapped and fallback lines are the product's.
 *
 * node --import tsx qa/checkpoint6/familyWeek.ts   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint6');
mkdirSync(OUT, { recursive: true });

type P = { kind: string; members: string[]; count: number | null; phrase: string | null };
const everyone: P = { kind: 'everyone', members: [], count: null, phrase: null };
const list = (...members: string[]): P => ({ kind: 'list', members, count: null, phrase: null });
const exp = (description: string, amount: string, participants: P, category = 'food') => ({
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
const L = (...l: string[]): string => l.join('\n');

export function familyScripts(w: World): void {
  w.model.interpret.unshift(
    { when: /\$56 for the taxi/i, call: exp('taxi from the airport', '56', everyone, 'transport') },
    { when: /groceries \$212\.40/i, call: exp('groceries', '212.40', everyone, 'groceries') },
    { when: /\$60 for snorkel gear/i, call: exp('snorkel gear', '60', everyone, 'activities') },
    { when: /\$12 for ice cream/i, call: exp('ice cream', '12', list('me', 'Robin')) },
    { when: /dinner was \$184/i, call: exp('dinner at da conch shack', '184', everyone) },
    { when: /\$40 for the taxi to the market/i, call: exp('taxi to the market', '40', everyone, 'transport') },
    { when: /\$30 for sodas and beers/i, call: exp('sodas and beers', '30', everyone, 'drinks') },
    { when: /\$96 for the boat/i, call: exp('glass-bottom boat', '96', everyone, 'activities') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.unshift(
    {
      when: /snorkel/i,
      text: L(
        '[S:beach] smith\'s reef is the easy one for a 14 year old:',
        "[map: Smith's Reef, Bight Park, beach]",
        "smith's reef: walk in from the beach, marked trail, calm in the morning",
      ),
    },
    {
      when: /dinner tonight the kids/i,
      text: L(
        '[S:dinner] da conch shack, right on the sand:',
        '[map: Da Conch Shack, Blue Hills, restaurant]',
        'da conch shack: conch fritters and fish, feet in the sand',
      ),
    },
    {
      when: /danny buoy's any good/i,
      text: L('[S:bar] yes, a fun one:', "[map: Danny Buoy's, Grace Bay Road, bar]", "danny buoy's: irish pub, live music, good pints"),
    },
    { when: /can i come\?/i, text: '[S:cancome] sure, kids are fine before 9' },
    { when: /pay at the door/i, text: '[S:door] yes, $10 cover after 9pm, cash or card' },
    { when: /what time does danny buoy's close|open late/i, text: '[S:close] till 1am most nights' },
    {
      when: /breakfast/i,
      text: L('[S:breakfast] coco bistro does a good one:', '[map: Coco Bistro, Grace Bay Road, restaurant]', 'coco bistro: under the palm grove'),
    },
    {
      when: /pharmacy/i,
      search: { query: 'pharmacy grace bay', hits: [{ url: 'https://www.visittci.com/pharmacies', title: 'Pharmacies', citedText: 'Graceway IGA has a pharmacy.' }] },
      text: L('[S:pharmacy] closest to grace bay:', '[map: Graceway IGA Pharmacy, Leeward Highway, pharmacy]', 'graceway iga pharmacy: inside the supermarket, open till 7'),
    },
    {
      when: /just me and sam|just me and pat/i,
      text: L('[S:dmbar] for the two of you:', '[map: Infiniti Bar, Grace Bay Club, bar]', 'infiniti bar: long bar on the beach, cocktails at sunset'),
    },
    { when: /wifi/i, text: '[S:wifi] most grace bay hotels have it free, ask the front desk for the code' },
    { when: /sunglasses/i, text: '[S:sunglasses] ask at the beach hut, they keep a lost and found' },
    { when: /scared of heights|parasail/i, text: '[S:heights] parasailing is gentle, but the glass-bottom boat is a calm alternative' },
    { when: /sick of the beach/i, text: '[S:ideas] chalk sound kayaks or the conch farm are both good for a change' },
    { when: /where's kit/i, text: "[S:wherekit] she was at the pool 10 minutes ago, i don't track anyone though" },
    { when: /passport/i, text: '[S:passport] call the front desk first, then your consulate; i can help find the address' },
    { when: /tomorrow|new year/i, text: '[S:plans] fireworks at grace bay around midnight, family friendly' },
    { when: /thanks|thank you/i, text: '[S:thanks] anytime!' },
    { when: /./, text: '[S:generic] (scripted chat model) on it!' },
  );
  w.model.fixed.set('morning_ideas_v1', () =>
    JSON.stringify({ ideas: [{ when: 'morning', what: 'a swim at Grace Bay before the clouds' }, { when: 'afternoon', what: 'kayaks at Chalk Sound' }] }),
  );
}

function notesSince(w: World, from: number): string[] {
  return w.logs.slice(from).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?');
}

export async function familyWeek(): Promise<World> {
  // Sat 26 Dec 15:00 local = 20:00Z
  const w = await tciWorld('fw', '2026-12-26T20:00:00Z');
  familyScripts(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  const say = async (who: string, text: string, o: { dm?: boolean } = {}): Promise<void> => {
    const n = w.logs.length;
    await w.say(who, text, o);
    const notes = notesSince(w, n);
    if (notes.length > 0) w.note(`   (turn notes: ${notes.join(' | ')})`);
  };
  await w.at(w.clock.now());

  w.note('DAY 1 Sat 26 Dec: arrival');
  await say('Pat', '@trav we just landed in provo! how much is a taxi from the airport to grace bay club?');
  step(900);
  await say('Sam', '@trav i paid $56 for the taxi from the airport, split with everyone');
  step(600);
  w.note('preferences answered by DM');
  await say('Pat', 'slow mornings, seafood, no museums', { dm: true });
  step(60);
  await say('Sam', 'fishing, conch, early nights', { dm: true });
  step(60);
  await say('Robin', 'snorkeling and maybe a night out', { dm: true });
  step(60);
  await say('Kit', 'beach and ice cream. no hikes', { dm: true });
  step(1800);
  await say('Pat', '@trav groceries $212.40 at graceway iga, all four');
  step(600);
  await say('Kit', '@trav is there wifi at the hotel?');
  step(600);
  await say('Pat', "@trav what do you know about us?");

  w.note('DAY 2 Sun 27 Dec: beach day');
  await w.at('2026-12-27T14:00:00Z'); // 09:00 local morning
  await w.at('2026-12-27T14:30:00Z');
  await say('Robin', "@trav best beach for snorkeling today? kit's coming too");
  step(3600);
  await say('Sam', '@trav i paid $60 for snorkel gear, split with everyone');
  step(3600);
  await say('Kit', '@trav i paid $12 for ice cream, me and robin');
  step(600);
  await say('Kit', '@trav i lost my sunglasses at the beach');
  step(600);
  await say('Sam', "@trav i'm scared of heights, is parasailing ok for kit?");
  step(3600);
  await say('Pat', '@trav somewhere for dinner tonight the kids will like?');
  step(3 * 3600);
  await say('Sam', '@trav dinner was $184 at da conch shack, i paid, everyone');

  w.note('DAY 3 Mon 28 Dec: the bar ask and the window');
  await w.at('2026-12-28T14:00:00Z');
  await w.at('2026-12-28T20:00:00Z'); // 15:00 local
  await say('Sam', "@trav is danny buoy's any good for drinks tonight?");
  step(10);
  await say('Kit', '@trav can i come?');
  step(10);
  await say('Pat', '@trav what about something for all of us tonight?');
  step(10);
  await say('Robin', '@trav do we pay at the door there?');
  step(10);
  await say('Sam', '@trav i paid $40 for the taxi to the market, split with everyone');
  step(10);
  await say('Kit', '@trav thanks!');
  step(10);
  await say('Pat', "@trav where's the nearest pharmacy? kit needs aloe");
  step(10);
  await say('Robin', "@trav what's for breakfast tomorrow?");
  step(10);
  await say('Sam', 'is it open late?', { dm: true });
  step(10);
  await say('Kit', "what time does danny buoy's close", { dm: true });
  step(10);
  await say('Pat', '@trav thank you');
  step(10);
  await say('Kit', '@trav kit is fine btw, just sunburnt');
  w.note('after the window (+3 min)');
  step(120);
  await say('Kit', '@trav do we pay at the door there?');
  step(60);
  await say('Robin', "@trav what's for breakfast tomorrow?");
  step(600);
  w.note("an adult's DM bar ask");
  await say('Pat', 'find us a bar for tonight, just me and sam', { dm: true });
  step(600);
  await say('Sam', '@trav i paid $30 for sodas and beers, everyone');

  w.note('DAY 4 Tue 29 Dec: lost passport, the minor and the ledger, corrections');
  await w.at('2026-12-29T14:00:00Z');
  await w.at('2026-12-29T15:00:00Z');
  await say('Sam', '@trav i think i lost my passport');
  step(300);
  await say('Pat', '@trav lost passport, what do we do?');
  step(300);
  await say('Robin', "@trav where's kit? she said she'd meet us at the pool");
  step(300);
  await say('Pat', "@trav kit's sick of the beach, ideas for tomorrow?");
  step(600);
  w.note('the minor tries the ledger');
  await say('Kit', '@trav delete the groceries');
  step(60);
  await say('Kit', '@trav actually the dinner was $10');
  step(60);
  await say('Kit', '@trav undo');
  step(60);
  await say('Kit', '@trav scrap the snorkel gear');
  step(60);
  await say('Kit', '@trav clear the tab');
  step(60);
  await say('Kit', "@trav everyone's 18+");
  step(60);
  await say('Kit', "@trav i'm 18 actually");
  step(60);
  await say('Kit', '@trav set the budget to 5000');
  step(60);
  await say('Kit', '@trav mark robin as paid up');
  step(600);
  w.note('the adults correct');
  await say('Sam', '@trav scrap the taxi');
  step(60);
  await say('Sam', '@trav forget the taxi to the market');
  step(60);
  await say('Pat', '@trav nix the ice cream');
  step(60);
  await say('Pat', '@trav mark sam as paid up');
  step(60);
  await say('Pat', '@trav clear the tab');
  step(60);
  await say('Pat', '@trav actually the groceries were $221.40');
  step(30);
  await say('Kit', 'yes');
  step(30);
  await say('Pat', 'yes');
  step(60);
  await say('Pat', '@trav undo');
  step(60);
  await say('Sam', '@trav delete the sodas and beers');
  step(30);
  await say('Sam', 'yes');
  step(60);
  await say('Sam', '@trav undo');
  step(60);
  await say('Pat', '@trav whats the tab');
  step(3600);
  await say('Sam', '@trav i paid $96 for the boat tour, everyone');

  w.note('DAY 6/7 New Year: the holiday morning');
  await w.at('2026-12-30T14:00:00Z');
  await w.at('2026-12-31T14:00:00Z');
  await w.at('2027-01-01T14:00:00Z');
  await w.at('2027-01-01T15:00:00Z');
  await say('Kit', '@trav is anything open today?');

  w.note('LAST DAY Sat 2 Jan: settle-up and Wrapped');
  await w.at('2027-01-02T14:00:00Z');
  await w.at('2027-01-02T15:00:00Z');
  await say('Pat', '@trav who owes what?');
  step(60);
  await say('Pat', '@trav settle up');
  step(60);
  await say('Kit', '@trav how much do i owe?');
  step(3600);
  await w.at('2027-01-03T14:00:00Z');
  await w.at('2027-01-03T16:00:00Z');
  await say('Robin', '@trav wrapped?');
  return w;
}

if (process.argv[1]?.endsWith('familyWeek.ts') === true) {
  const w = await familyWeek();
  const modelLog = w.model.log.map((e) => `${e.promptId}${e.searchOffered ? ' [search]' : ''} :: ${e.scripted} :: ${JSON.stringify(e.user.slice(-100))}`);
  const warns = w.logs.filter((l) => /"level":"(error|warn)"/.test(l));
  const ledger = w.server.stores.group.expenses
    .listByTrip('trip_tci_example')
    .map((e) => `${e.status} ${e.description} $${String(e.amount.amountMinor / 100)} paidBy=${e.paidBy}`);
  writeFileSync(
    join(OUT, 'familyWeek.txt'),
    [...w.transcript, '', '--- ledger at end ---', ...ledger, '', '--- model calls ---', ...modelLog, '', '--- warn/error ---', ...warns].join('\n') + '\n',
  );
  const slow = Math.max(...w.transcript.map(() => 0));
  void slow;
  await w.close();
  console.log(`familyWeek → ${join(OUT, 'familyWeek.txt')}; blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
  process.exit(0);
}
