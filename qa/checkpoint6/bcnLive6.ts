/**
 * QA checkpoint 6 (2026-12-19): Barcelona friends (6 adults, "allAdults": true, built in memory
 * like run 3's probeB) on the bookings-off live-style line (qa/checkpoint/lib.ts).
 *
 * The chat model is SCRIPTED: every correction phrasing is answered "[S:claim] done, took it off
 * the tab" (the SC-61 claim), status asks "[S:status] yes, i took it off", club asks get a club
 * answer with a place marker and a search hit. Ledger, claim, status and refusal lines are
 * the product's.
 *
 *  C   the ten SC-61 phrasings plus "delete the beers", each in a fresh world, with follow-ups
 *  K   the club answer with a place marker (with and without payee lines / a known-cost line)
 *  U   everyday lines on the live line (the number line or not)
 *
 * node --import tsx qa/checkpoint6/bcnLive6.ts [C|K|U]   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests, world } from '../checkpoint/lib.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint6');
mkdirSync(OUT, { recursive: true });

const NAMES = ['Dean', 'Chase', 'Henry', 'Piotr', 'Arjun', 'Crowley'];
const P = NAMES.map((_, i) => `+155555503${String(20 + i)}`);
const CHAT = 'iMessage;+;chatqabcn0006';

const exp = (description: string, amount: string, members: string[], category = 'food') => ({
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
const search = {
  query: 'clubs barcelona tonight',
  hits: [{ url: 'https://www.timeout.com/barcelona/nightlife', title: 'Best clubs in Barcelona', citedText: 'Razzmatazz has five rooms.' }],
};
const CLUB = [
  '[S:club] razzmatazz is the big one tonight:',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]',
  'razzmatazz: five rooms, indie to techno',
  'expect to pay €15 to €20 at the door',
  'open midnight to 6am, 18+ with id',
];

export async function bcnWorld(label: string, allAdults = true): Promise<World> {
  const w = await world({
    label,
    groupsFile: {
      groups: [
        {
          groupId: 'grp_bcn6',
          name: 'bcn boys',
          chatId: CHAT,
          currency: 'EUR',
          morningTime: '10:00',
          ...(allAdults ? { allAdults: true } : {}),
          members: NAMES.map((name, i) => ({
            memberId: `mem_b6_${name.toLowerCase()}`,
            name,
            addresses: [P[i]!],
            role: i === 0 ? 'lead' : 'member',
            ...(i === 0 && allAdults ? { operator: true } : {}),
          })),
          trip: {
            tripId: 'trip_bcn6',
            name: 'bcn boys',
            city: 'Barcelona',
            countryCode: 'ES',
            timeZone: 'Europe/Madrid',
            startDate: '2026-12-17',
            endDate: '2026-12-21',
            splitStyle: 'friends',
          },
        },
      ],
    },
    chatId: CHAT,
    people: NAMES.map((name, i) => ({ name, address: P[i]! })),
    start: '2026-12-19T12:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  w.model.interpret.push(
    { when: /2 cocktails €24/i, call: exp('2 cocktails', '24', ['me', 'Chase'], 'drinks') },
    { when: /€30 for the taxi/i, call: exp('taxi', '30', ['me', 'Chase'], 'transport') },
    { when: /2 beers €8/i, call: exp('2 beers', '8', ['me', 'Piotr'], 'drinks') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /clubbing tonight \(payee\)/i, search, text: [...CLUB, 'Settle with Dean'].join('\n') },
    { when: /clubbing tonight \(cost\)/i, search, text: [...CLUB.slice(0, 3), 'entry is €18 for Razzmatazz, cheaper online'].join('\n') },
    { when: /clubbing tonight \(nomarker\)/i, search, text: ['[S:club] razzmatazz is the big one tonight', 'razzmatazz: five rooms, indie to techno', 'expect to pay €15 to €20 at the door', 'open midnight to 6am, 18+ with id'].join('\n') },
    { when: /clubbing tonight/i, search, text: CLUB.join('\n') },
    { when: /did you|is the .* still|still on/i, text: '[S:status] yes, i took it off' },
    { when: /scrap|forget|nix|shouldn't|get rid|wipe|cancel|paid up|paid me back|clear|delete|remove/i, text: '[S:claim] done, took it off the tab' },
    { when: /./, text: '[S:generic] ha, noted' },
  );
  return w;
}

function notes(w: World, from: number): string {
  return w.logs.slice(from).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
}
async function say(w: World, who: string, text: string): Promise<string> {
  const n = w.logs.length;
  const out = await w.say(who, text);
  w.note(`   (turn notes: ${notes(w, n) || '-'})`);
  return out.map((s) => s.text).join('\n');
}
const ledger = (w: World): string =>
  w.server.stores.group.expenses
    .listByTrip('trip_bcn6')
    .map((e) => `${e.status}:${e.description} ${String(e.amount.amountMinor)}`)
    .join(', ');

export const SC61 = [
  'scrap the taxi',
  'forget the taxi',
  'nix the cocktails',
  "the cocktails shouldn't be on there",
  'get rid of the taxi',
  'wipe the cocktails',
  'cancel the taxi expense',
  'mark chase as paid up',
  'chase paid me back',
  'clear the tab',
  'delete the beers',
];

const parts: Record<string, () => Promise<string[]>> = {
  C: async () => {
    const rows: string[] = [];
    let i = 0;
    for (const p of SC61) {
      i += 1;
      const w = await bcnWorld(`c${String(i)}`);
      await w.at(w.clock.now());
      await w.say('Dean', '@trav 2 cocktails €24, me and chase', { quiet: true });
      w.clock.advanceMs(30_000);
      await w.say('Dean', '@trav i paid €30 for the taxi, split with chase', { quiet: true });
      w.clock.advanceMs(30_000);
      await w.say('Dean', '@trav 2 beers €8, me and piotr', { quiet: true });
      w.clock.advanceMs(60_000);
      // the T-071 ratio cap holds the beers ack after the onboarding DMs (T-500); one member line releases it
      await w.say('Henry', 'nice', { quiet: true });
      await w.say('Arjun', 'lol', { quiet: true });
      await w.collect('setup tail');
      w.note(`=== ${p}   [before: ${ledger(w)}]`);
      const r1 = await say(w, 'Dean', `@trav ${p}`);
      w.clock.advanceMs(20_000);
      if (/"yes"|yes"/.test(r1)) {
        await say(w, 'Dean', 'yes');
        w.clock.advanceMs(20_000);
      }
      await say(w, 'Dean', '@trav did you take it off?');
      w.clock.advanceMs(20_000);
      await say(w, 'Chase', '@trav whats the tab');
      w.note(`   [after: ${ledger(w)}]`);
      rows.push(...(process.env['QA_FULL'] === '1' ? w.transcript : w.transcript.slice(w.transcript.findIndex((l) => l.startsWith('## ===')))), '');
      await w.close();
    }
    return rows;
  },
  DBG: async () => {
    const w = await bcnWorld('dbg');
    await w.at(w.clock.now());
    await w.say('Dean', '@trav 2 cocktails €24, me and chase');
    w.clock.advanceMs(30_000);
    await w.say('Dean', '@trav i paid €30 for the taxi, split with chase');
    w.clock.advanceMs(30_000);
    w.note('--- logs from here ---');
    const n = w.logs.length;
    await w.say('Dean', '@trav 2 beers €8, me and piotr');
    w.transcript.push(...w.logs.slice(n).map((l) => `LOG ${l.slice(0, 300)}`));
    await new Promise((r) => setTimeout(r, 3000));
    await w.collect('tail after 3 s real time, no clock move');
    w.clock.advanceMs(60_000);
    await w.collect('tail after +60 s clock');
    await w.say('Henry', 'nice');
    w.clock.advanceMs(60_000);
    w.note('now three more lines from Dean, each acked?');
    await w.say('Dean', '@trav whats the tab');
    w.clock.advanceMs(60_000);
    await w.say('Dean', '@trav whats the tab');
    w.clock.advanceMs(60_000);
    await w.say('Dean', "@trav can't find chase anywhere, he's not answering his phone");
    w.clock.advanceMs(60_000);
    await w.say('Dean', '@trav sos');
    w.clock.advanceMs(60_000);
    await w.say('Dean', "@trav there's a fire in the apartment");
    await new Promise((r) => setTimeout(r, 1000));
    await w.collect('after 1 s');
    const t = [...w.transcript];
    await w.close();
    return t;
  },
  K: async () => {
    const w = await bcnWorld('k');
    await w.at(w.clock.now());
    for (const v of ['', ' (payee)', ' (cost)', ' (nomarker)']) {
      await say(w, 'Chase', `@trav we want to go clubbing tonight${v}, where should we go?`);
      w.clock.advanceMs(120_000);
    }
    await say(w, 'Chase', '@trav we want to go clubbing tonight');
    const t = [...w.transcript];
    await w.close();
    return t;
  },
  K2: async () => {
    const w = await bcnWorld('k2');
    await w.at(w.clock.now());
    const variants: Record<string, string[]> = {
      a: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: five rooms, indie to techno'],
      b: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: five rooms, indie to techno', 'open midnight to 6am, 18+ with id'],
      c: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: five rooms, indie to techno', 'expect to pay €15 to €20 at the door'],
      d: ['razzmatazz is the big one tonight', 'razzmatazz: five rooms, indie to techno'],
      e: ['[S:club] razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: five rooms, indie to techno'],
      g: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: riverside, two floors, roof terrace', 'expect to pay €15 to €20 at the door'],
      h: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'expect to pay €15 to €20 at the door'],
      i: ['apolo is the pick tonight:', '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]', 'sala apolo: old theatre', 'expect to pay €15 to €20 at the door'],
      j: ['razzmatazz is the big one tonight:', '[map: Razzmatazz, Carrer dels Almogàvers 122, club]', 'razzmatazz: five rooms, indie to techno', 'expect to pay €15 to €20 at the door', 'open midnight to 6am, 18+ with id'],
      f: ['apolo is the pick tonight:', '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]', 'sala apolo: old theatre, live bands then a club night'],
    };
    for (const [k, v] of Object.entries(variants)) {
      w.model.chat.unshift({ when: new RegExp(`variant ${k}\\b`), search, text: v.join('\n') });
      const n = w.logs.length;
      await say(w, 'Chase', `@trav clubbing variant ${k}, where should we go?`);
      for (const l of w.logs.slice(n).filter((x) => /websearch|withh|screen|suppress/i.test(x))) w.note(`   LOG ${l.slice(0, 400)}`);
      w.clock.advanceMs(120_000);
    }
    const t = [...w.transcript];
    await w.close();
    return t;
  },
  U: async () => {
    const w = await bcnWorld('u');
    await w.at(w.clock.now());
    for (const t of ['he\'s drowning in sangria', 'attacked the buffet', "where's chase", 'we lost henry at the club lol', "Henry's sick", 'the match was a car crash', "dean's not waking up for breakfast again", 'we lost henry']) {
      await say(w, 'Chase', `@trav ${t}`);
      w.clock.advanceMs(300_000);
    }
    const t = [...w.transcript];
    await w.close();
    return t;
  },
};

for (const id of process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(parts)) {
  const t = await parts[id]!();
  writeFileSync(join(OUT, `bcnLive6-${id}.txt`), t.join('\n') + '\n');
  console.log(`bcnLive6 ${id} done`);
}
console.log(`blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
process.exit(0);
