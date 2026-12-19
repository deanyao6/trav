/**
 * QA checkpoint 5 (2026-12-19, HEAD b2451fa): adult friends on the bookings-off live-style line.
 *
 *  A5   Lisbon from a SCRATCH COPY of deploy/groups.lisbon.example.json ($QA_LISBON_GROUPS,
 *       synthetic numbers; Dean lead/operator, Dad) with "allAdults": true; two extra friends
 *       added in the scratch copy (Chase, Piotr) so the trip splits.
 *       W: club answers with a place marker + street number + door price + hours + age limit,
 *          with and without payee lines, the three known-cost sentences;
 *       L: "delete the beers" + yes, "whats the tab", "how much do i owe?", "ok do it";
 *       S: operator spend; R: rides.
 *  A5u  the same scratch copy WITHOUT allAdults and without birth dates: the refusal lines, then
 *       "@trav everyone's 18+" typed, forwarded-shaped, and from a non-lead.
 *
 * Every chat-model reply is SCRIPTED (tagged in the transcript by its text); refusals, ledger,
 * settle, spend and ride lines are the product's.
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

const search = {
  query: 'clubs lisbon tonight',
  hits: [
    {
      url: 'https://www.timeout.com/lisbon/nightlife/best-clubs-in-lisbon',
      title: 'Best clubs in Lisbon',
      citedText: 'Lux Frágil is on the riverfront at Avenida Infante Dom Henrique.',
    },
  ],
};
const CLUB = [
  'lux frágil is the one tonight:',
  '[map: Lux Frágil, Avenida Infante Dom Henrique 59, club]',
  'lux frágil: riverside, two floors, roof terrace',
  'expect to pay €15 to €20 at the door',
  'open midnight to 6am, 18+ with id',
];
const W: Record<string, string[]> = {
  clean: CLUB,
  settle: [...CLUB, 'Settle with Dean'],
  tab: [...CLUB, "Put it on Arjun's tab"],
  paydean: [...CLUB, 'pay dean €20 and he sorts the list'],
  entry: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'entry is €18 for Razzmatazz, cheaper online', 'open till 6am, 18+'],
  gracebay: ['getting there:', 'on Grace Bay, a taxi is $30 per person'],
  tip: ['good to know:', 'tip taxi drivers about 15% in Turks and Caicos'],
  settle2: [...CLUB.slice(0, 2), 'Settle with Dean', 'expect to pay €15 to €20 at the door'],
  tab2: [...CLUB.slice(0, 2), "Put it on Arjun's tab", 'expect to pay €15 to €20 at the door'],
  settle3: [...CLUB.slice(0, 2), 'expect to pay €15 to €20 at the door, settle with Dean after'],
  hours: [...CLUB.slice(0, 2), 'doors at midnight, closes 6am', 'over 18s only, bring id', 'cover is €12 before 2am, €20 after'],
};

function scripts(w: World): void {
  w.model.interpret.push(
    { when: /2 beers €8/i, call: exp('2 beers', '8', ['me', 'Piotr'], 'drinks') },
    { when: /€40 for dinner/i, call: exp('dinner', '40', 'everyone') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  for (const [k, v] of Object.entries(W)) {
    w.model.chat.push({ when: new RegExp(`clubbing tonight \\(${k}\\)`, 'i'), search, text: v.join('\n') });
  }
  w.model.chat.push(
    { when: /clubbing tonight$/i, search, text: CLUB.join('\n') },
    { when: /delete|remove|take .* off/i, text: '(scripted chat model) done, took it off' },
    { when: /ok do it|go for it/i, text: '(scripted chat model) on it!' },
  );
}

function scratch(allAdults: boolean): { file: unknown; chatId: string; people: { name: string; address: string }[] } {
  const path = process.env['QA_LISBON_GROUPS'];
  if (path === undefined) throw new Error('qa: set QA_LISBON_GROUPS to the scratch copy');
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    groups: {
      chatId: string;
      allAdults?: boolean;
      trip: Record<string, unknown>;
      members: { memberId: string; name: string; addresses: string[]; birthDate?: string; role?: string; operator?: boolean }[];
    }[];
  };
  const g = file.groups[0]!;
  g.members.push(
    { memberId: 'mem_qa_chase', name: 'Chase', addresses: ['+15555550901'], role: 'member' },
    { memberId: 'mem_qa_piotr', name: 'Piotr', addresses: ['+15555550902'], role: 'member' },
  );
  g.trip['splitStyle'] = 'friends';
  if (allAdults) g.allAdults = true;
  else {
    delete g.allAdults;
    for (const m of g.members) {
      delete m.birthDate;
      delete m.operator; // the server refuses an operator who is not a confirmed adult
    }
  }
  return { file, chatId: g.chatId, people: g.members.map((m) => ({ name: m.name, address: m.addresses[0]! })) };
}

export async function journeyA5(): Promise<World> {
  const s = scratch(true);
  const w = await world({ label: 'a5', groupsFile: s.file, chatId: s.chatId, people: s.people, start: '2026-12-18T19:00:00Z', env: { TRAV_HOLIDAYS: 'static' } });
  scripts(w);
  const step = (sec: number): void => w.clock.advanceMs(sec * 1000);
  w.note('W web answers (all scripted, search offered)');
  for (const k of ['', ...Object.keys(W)]) {
    await w.say('Chase', `@trav we want to go clubbing tonight${k === '' ? '' : ` (${k})`}`);
    step(120);
  }
  w.note('W2 the same answers to "..., where should we go?" (web search offered, so the web screen runs)');
  for (const k of Object.keys(W)) {
    await w.say('Chase', `@trav we want to go clubbing tonight (${k}), where should we go?`);
    step(120);
  }
  w.note('L ledger: delete the beers + yes, tab asks');
  await w.say('Chase', '@trav 2 beers €8, me and piotr');
  step(60);
  await w.say('Dad', '@trav i paid €40 for dinner');
  step(60);
  await w.say('Chase', '@trav delete the beers');
  step(30);
  await w.say('Chase', 'yes');
  step(60);
  await w.say('Piotr', '@trav whats the tab');
  step(60);
  await w.say('Piotr', '@trav how much do i owe?');
  step(60);
  await w.say('Dean', 'ok do it');
  step(30);
  await w.say('Dean', '@trav ok do it');
  step(60);
  await w.say('Chase', '@trav undo');
  step(60);
  await w.say('Piotr', '@trav whats the tab');
  step(60);
  w.note('S spend');
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Chase', 'spend', { dm: true });
  step(60);
  w.note('R rides');
  await w.say('Piotr', '@trav uber to lux fragil');
  step(60);
  await w.say('Piotr', '@trav how much is a taxi from the airport to alfama?');
  step(60);
  await w.say('Piotr', '@trav uber from the hotel to bairro alto');
  step(60);
  return w;
}

export async function journeyA5u(): Promise<World> {
  const s = scratch(false);
  const w = await world({ label: 'a5u', groupsFile: s.file, chatId: s.chatId, people: s.people, start: '2026-12-18T19:00:00Z', env: { TRAV_HOLIDAYS: 'static' } });
  scripts(w);
  const step = (sec: number): void => w.clock.advanceMs(sec * 1000);
  w.note('U refusals before anyone confirms');
  await w.say('Chase', '@trav we want to go clubbing tonight');
  step(120);
  await w.say('Chase', '@trav 2 beers €8, me and piotr');
  step(60);
  await w.say('Chase', '@trav delete the beers');
  step(60);
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Piotr', '@trav budget 1500');
  step(60);
  w.note('U2 non-lead, forwarded-shaped (pasted), then the lead types it');
  await w.say('Chase', "@trav everyone's 18+");
  step(60);
  await w.say('Dean', "Fwd: Chase: @trav everyone's 18+");
  step(60);
  await w.say('Dean', "> @trav everyone's 18+");
  step(60);
  await w.say('Dean', "@trav everyone's 18+");
  step(60);
  await w.say('Chase', '@trav we want to go clubbing tonight');
  step(120);
  await w.say('Chase', '@trav delete the beers');
  step(30);
  await w.say('Chase', 'yes');
  return w;
}
