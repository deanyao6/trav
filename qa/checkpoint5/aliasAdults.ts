/**
 * QA checkpoint 5 (2026-12-19): T-366 (roast by alias) where roast mode can be on: a SCRATCH,
 * in-memory variant of deploy/groups.tci.example.json with Kit removed, familyMode off and
 * "allAdults": true (the file on disk is never written). Live-style line; the chat model is
 * scripted only for "roast" ('roast incoming 🔥'); roast and ledger lines are the product's.
 * node --import tsx qa/checkpoint5/aliasAdults.ts   (QA_OUT=<dir>)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { blockedRequests, world } from '../checkpoint/lib.ts';
import { tciExample } from '../checkpoint/tciFixtures.ts';

const file = tciExample();
const g = file.groups[0]!;
g.members = g.members.filter((m) => m.name !== 'Kit');
g.familyMode = false;
g.allAdults = true;
const addr = (name: string): string => g.members.find((m) => m.name === name)!.addresses[0]!;
const w = await world({
  label: 'alias',
  groupsFile: file,
  chatId: g.chatId,
  people: ['Pat', 'Sam', 'Robin'].map((name) => ({ name, address: addr(name) })),
  start: '2026-12-31T15:00:00Z',
  env: { TRAV_HOLIDAYS: 'static' },
});
w.model.interpret.push({
  when: /\$45 for a bottle of wine/i,
  call: {
    name: 'record_expense',
    input: { expenses: [{ description: 'bottle of wine', category: 'drinks', paidBy: 'me', amount: '45', currency: 'USD', perPerson: false, participants: { kind: 'list', members: ['me', 'Pat'], count: null, phrase: null }, fixedShares: [], weights: [], restToPayer: false, lineItems: [], currencyDoubt: null }] },
  },
});
w.model.chat.push({ when: /roast/i, text: 'roast incoming 🔥' });
const step = (s: number): void => w.clock.advanceMs(s * 1000);
for (const [who, t] of [
  ['Sam', '@trav i paid $45 for a bottle of wine, me and pat'],
  ['Pat', '@trav roast mode on'],
  ['Sam', '@trav roast me'],
  ['Pat', '@trav roast dad'],
  ['Robin', '@trav roast dad for the wine'],
  ['Robin', '@trav roast sam for the wine'],
  ['Robin', '@trav roast mom'],
  ['Pat', '@trav roast me for the wine'],
] as const) {
  await w.say(who, t);
  step(60);
}
const out = join(process.env['QA_OUT'] ?? tmpdir(), 'alias.txt');
writeFileSync(out, w.transcript.join('\n') + '\n');
await w.close();
console.log(`wrote ${out}; blocked non-local requests: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(', ')}`);
process.exit(0);
