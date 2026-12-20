/**
 * QA checkpoint 8 (2026-12-19, HEAD 8dbebab; copied from checkpoint 7 and extended): a Lisbon adult trip on the bookings-off live-style
 * line (qa/checkpoint/lib.ts; the real apps/server on 127.0.0.1, fake BlueBubbles, default T-071
 * pacing). Four adults, "allAdults": true, built in memory (synthetic numbers and chat id).
 *
 * Chat-model replies are SCRIPTED and tagged "[S:…]". Expense reads are scripted record_expense
 * calls, as in the loop tests. Ledger, fare, rides, settle, claim and fallback lines are the product's.
 *
 *  A  rides and fares, flights from several origins, expenses, who owes what mid-trip, corrections
 *  B  a busy day (T-500): many Trav sends, then an expense, a fix question and its yes: every ack out?
 *
 * node --import tsx qa/checkpoint7/lisbon8.ts [A B]   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests, world } from '../checkpoint/lib.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint8');
mkdirSync(OUT, { recursive: true });
const NAMES = ['Dean', 'Dad', 'Chase', 'Piotr'];
const P = NAMES.map((_, i) => `+155555507${String(40 + i)}`);
const CHAT = 'iMessage;+;chatqalis0007';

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
        participants: members === 'everyone' ? { kind: 'everyone', members: [], count: null, phrase: null } : { kind: 'list', members, count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

export async function lisWorldForClaims(label: string): Promise<World> {
  return lisWorld(label);
}

async function lisWorld(label: string): Promise<World> {
  const w = await world({
    label,
    groupsFile: {
      groups: [
        {
          groupId: 'grp_lis7',
          name: 'lisbon crew',
          chatId: CHAT,
          currency: 'EUR',
          morningTime: '09:00',
          allAdults: true,
          members: NAMES.map((name, i) => ({
            memberId: `mem_l7_${name.toLowerCase()}`,
            name,
            addresses: [P[i]!],
            role: i === 0 ? 'lead' : 'member',
            ...(i === 0 ? { operator: true } : {}),
          })),
          trip: {
            tripId: 'trip_lis7',
            name: 'lisbon crew',
            city: 'Lisbon',
            countryCode: 'PT',
            timeZone: 'Europe/Lisbon',
            startDate: '2026-12-18',
            endDate: '2026-12-23',
            splitStyle: 'friends',
          },
        },
      ],
    },
    chatId: CHAT,
    people: NAMES.map((name, i) => ({ name, address: P[i]! })),
    start: '2026-12-19T10:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  w.model.interpret.push(
    { when: /€22 for the taxi/i, call: exp('taxi from the airport', '22', ['me', 'Dad'], 'transport') },
    { when: /dinner €96/i, call: exp('dinner', '96', 'everyone') },
    { when: /€14 for pastéis/i, call: exp('pastéis de nata', '14', 'everyone') },
    { when: /€36 for the tram tickets/i, call: exp('tram tickets', '36', 'everyone', 'transport') },
    { when: /€18 for the uber/i, call: exp('uber to belém', '18', ['me', 'Chase', 'Piotr'], 'transport') },
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /flights?/i, text: '[S:flights] boston and new york both have nonstops into lisbon, about 7h' },
    { when: /did you|did that|still on|is the .* still/i, text: '[S:status] yep, all done' },
    { when: /delete|scrap|undo|fix|wrong|take .* off|remove/i, text: '[S:claim] done, fixed it' },
    { when: /./, text: '[S:generic] sounds good' },
  );
  return w;
}

function notes(w: World, from: number): string {
  return w.logs.slice(from).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
}
let slow = 0;
async function say(w: World, who: string, text: string, o: { dm?: boolean } = {}): Promise<string> {
  const n = w.logs.length;
  const out = await w.say(who, text, o);
  const ms = Math.max(0, ...out.map((s) => s.ms));
  slow = Math.max(slow, ms);
  w.note(`   (turn notes: ${notes(w, n) || '-'}; ${String(ms)} ms)`);
  return out.map((s) => s.text).join('\n');
}
const ledger = (w: World): string =>
  w.server.stores.group.expenses
    .listByTrip('trip_lis7')
    .filter((e) => e.status === 'logged')
    .map((e) => `${e.description} €${String(e.amount.amountMinor / 100)}`)
    .join(', ') || '(empty)';

const parts: Record<string, () => Promise<string[]>> = {
  A: async () => {
    const w = await lisWorld('a7');
    await w.at(w.clock.now());
    const step = (s = 90): void => w.clock.advanceMs(s * 1000);
    await say(w, 'Dean', '@trav how much is a taxi from the airport to alfama?');
    step();
    await say(w, 'Dad', '@trav just landed, how much is a taxi to the hotel in chiado?');
    step();
    await say(w, 'Chase', '@trav get us an uber from the hotel to belém');
    step();
    await say(w, 'Piotr', "@trav we're 4, flying BOS JFK ORD SFO into LIS fri dec 18, home wed dec 23. find flights that land around the same time");
    step();
    await say(w, 'Dean', '@trav flights from boston and new york to lisbon for 2 of us?');
    step();
    await say(w, 'Dad', '@trav i paid €22 for the taxi from the airport, split with dean');
    step();
    await say(w, 'Chase', '@trav dinner €96 at cervejaria ramiro, i paid, split everyone');
    step();
    await say(w, 'Piotr', '@trav i paid €14 for pastéis, everyone');
    step();
    await say(w, 'Dean', '@trav who owes what?');
    step();
    await say(w, 'Piotr', '@trav how much do i owe?');
    step();
    w.note(`[ledger: ${ledger(w)}]`);
    await say(w, 'Chase', '@trav that was 69 not 96');
    step(30);
    await say(w, 'Chase', 'yes');
    step(30);
    await say(w, 'Chase', '@trav did that work?');
    step(30);
    w.note(`[ledger: ${ledger(w)}]`);
    await say(w, 'Chase', '@trav undo that');
    step(30);
    await say(w, 'Chase', '@trav did that work?');
    step(30);
    w.note(`[ledger: ${ledger(w)}]`);
    await say(w, 'Piotr', '@trav delete the pastéis');
    step(30);
    await say(w, 'Piotr', 'yes');
    step(30);
    await say(w, 'Piotr', '@trav is it still on there?');
    step(30);
    await say(w, 'Dad', '@trav take dean off the taxi');
    step(30);
    await say(w, 'Dad', '@trav the taxi was just me actually');
    step(30);
    w.note(`[ledger: ${ledger(w)}]`);
    await say(w, 'Dean', '@trav whats the tab');
    const t = [...w.transcript, '', `slowest turn ${String(slow)} ms`];
    await w.close();
    return t;
  },
  B: async () => {
    const w = await lisWorld('b7');
    await w.at(w.clock.now());
    const step = (s = 60): void => w.clock.advanceMs(s * 1000);
    w.note('a busy morning: Dean asks a lot, Trav sends prefs and payment DMs');
    await say(w, 'Dean', '@trav i paid €22 for the taxi from the airport, split with dad');
    step();
    await say(w, 'Dean', '@trav what time is sunset?');
    step();
    await say(w, 'Dean', '@trav will it rain today?');
    step();
    await say(w, 'Dean', '@trav how much is a taxi from the airport to alfama?');
    step();
    await say(w, 'Dean', '@trav whats the tab');
    step();
    await say(w, 'Dean', '@trav i paid €36 for the tram tickets, everyone');
    step();
    await say(w, 'Dean', '@trav whats the tab');
    step();
    await say(w, 'Dean', '@trav i paid €18 for the uber, me chase and piotr');
    step();
    w.note('now the confirmation round');
    await say(w, 'Dean', '@trav the tram tickets were €40');
    step(20);
    await say(w, 'Dean', '@trav that was 46 not 36');
    step(20);
    await say(w, 'Dean', 'yes');
    step(20);
    await say(w, 'Dean', '@trav dinner €96 at cervejaria ramiro, i paid, split everyone');
    step(20);
    await w.collect('after the last line');
    w.clock.advanceMs(120_000);
    await w.collect('after +2 min');
    const t = [...w.transcript, '', `[ledger: ${ledger(w)}]`];
    await w.close();
    return t;
  },
};
if (process.argv[1]?.endsWith('lisbon8.ts') === true) for (const id of process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(parts)) {
  const t = await parts[id]!();
  writeFileSync(join(OUT, `lisbon8-${id}.txt`), t.join('\n') + '\n');
  console.log(`lisbon8 ${id} done`);
}
if (process.argv[1]?.endsWith('lisbon8.ts') === true) {
  console.log(`blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
  process.exit(0);
}
