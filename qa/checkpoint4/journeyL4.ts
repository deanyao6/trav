/**
 * QA holistic check 2026-12-18 (fourth checkpoint, HEAD e1d54bf): adult groups
 * on the bookings-off live-style line (qa/checkpoint/lib.ts).
 *
 *  - L4:  Lisbon from a SCRATCH COPY of deploy/groups.lisbon.example.json
 *         ($QA_LISBON_GROUPS; Dean 30 operator, Dad 63) + "allAdults": true.
 *  - L4u: friends in Barcelona (split trip, so the settle card exists), WITHOUT
 *         allAdults and WITHOUT birth dates and operator: every refusal line for
 *         fix, undo, delete, settle "sent", budget; the lead's hint; a merged
 *         "@trav everyone's 18+"; a pasted one; a non-lead's; then the lead types
 *         it and every step is repeated.
 *  - L4f: the same friends WITH allAdults and Dean operator: DM spend, fix, undo, roast.
 *
 * Model replies are scripted (the interpreter's expense reads and any chat
 * answer). Refusals, ledger, settle, budget and spend lines are the product's.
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
    { when: /\?\s*$/, call: { name: 'pass_to_chat', input: { about: 'question' } } },
  );
  w.model.chat.push(
    { when: /roast/i, text: 'roast incoming 🔥' },
    { when: /budget|splurg/i, text: 'love that energy. want dinner ideas for tonight?' },
    { when: /delete|remove|take .* off/i, text: '(scripted chat model) done, took it off' },
  );
}

export async function journeyL4(): Promise<World> {
  const path = process.env['QA_LISBON_GROUPS'];
  if (path === undefined) throw new Error('qa: set QA_LISBON_GROUPS to the scratch copy');
  const file = JSON.parse(readFileSync(path, 'utf8')) as {
    groups: { chatId: string; allAdults?: boolean; members: { name: string; addresses: string[] }[] }[];
  };
  const g = file.groups[0]!;
  g.allAdults = true;
  const w = await world({
    label: 'l4',
    groupsFile: file,
    chatId: g.chatId,
    people: g.members.map((m) => ({ name: m.name, address: m.addresses[0]! })),
    start: '2026-12-18T11:00:00Z',
    env: { TRAV_HOLIDAYS: 'static' },
  });
  common(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note('S spend in a DM: operator Dean, then Dad (not operator)');
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Dad', 'spend', { dm: true });
  step(60);
  await w.say('Dad', 'what does trav cost?', { dm: true });
  step(60);
  await w.say('Dad', 'slow mornings, seafood, no museums', { dm: true });
  step(60);
  await w.say('Dad', 'spend', { dm: true });
  step(60);
  await w.say('Dad', '@trav spend');
  step(60);
  w.note('E corrections and undo');
  await w.say('Dean', '@trav 2 cocktails €24, me and dad');
  step(60);
  await w.say('Dean', '@trav actually the cocktails were €28');
  step(60);
  await w.say('Dean', '@trav undo');
  step(60);
  await w.say('Dad', '@trav i paid €40 for dinner');
  step(60);
  await w.say('Dad', '@trav make it 45');
  step(30);
  await w.say('Dean', 'yes');
  step(30);
  await w.say('Dad', 'yes');
  step(60);
  await w.say('Dad', '@trav delete the dinner');
  step(60);
  await w.say('Dad', '@trav undo');
  step(60);
  w.note('X roast');
  await w.say('Dean', '@trav roast mode on');
  step(60);
  await w.say('Dad', '@trav roast me');
  step(60);
  await w.say('Dean', '@trav roast dad for the dinner');
  step(60);
  return w;
}

const P = ['+15555550301', '+15555550302', '+15555550303', '+15555550304'];
const NAMES = ['Dean', 'Chase', 'Piotr', 'Arjun'];
const CHAT = 'iMessage;+;chatqafriends0004';

async function friends(label: string, allAdults: boolean): Promise<World> {
  const w = await world({
    label,
    groupsFile: {
      groups: [
        {
          groupId: 'grp_friends',
          name: 'bcn boys',
          chatId: CHAT,
          currency: 'EUR',
          morningTime: '10:00',
          ...(allAdults ? { allAdults: true } : {}),
          members: NAMES.map((name, i) => ({
            memberId: `mem_f_${name.toLowerCase()}`,
            name,
            addresses: [P[i]!],
            role: i === 0 ? 'lead' : 'member',
            ...(i === 0 && allAdults ? { operator: true } : {}),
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
  return w;
}

async function ledgerRound(w: World, tag: string): Promise<void> {
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  w.note(`${tag} the payer fixes, undoes and deletes his own; the lead fixes someone else's`);
  await w.say('Chase', '@trav 2 beers €8, me and piotr');
  step(60);
  await w.say('Chase', '@trav actually the beers were €10');
  step(60);
  await w.say('Chase', '@trav make it 12');
  step(30);
  await w.say('Chase', 'yes');
  step(60);
  await w.say('Chase', '@trav undo');
  step(60);
  await w.say('Chase', '@trav delete the beers');
  step(60);
  await w.say('Dean', '@trav actually the beers were €9');
  step(60);
  w.note(`${tag} settle: the card, then Piotr replies "sent" on it, then Chase 👍`);
  const card = await w.say('Dean', '@trav settle now');
  const cardId = card.find((s) => s.to === '→ group')?.vendorMessageId;
  step(60);
  if (cardId !== undefined) {
    await w.say('Piotr', 'sent', { replyToVendorId: cardId });
    step(60);
    await w.tapback('Chase', cardId, 'like');
    step(60);
  }
  w.note(`${tag} budget by the lead and by a member`);
  await w.say('Dean', '@trav budget 1500');
  step(60);
  await w.say('Piotr', '@trav budget 2000');
  step(60);
  await w.say('Dean', '@trav no budget');
  step(60);
  await w.say('Dean', "@trav what's our budget?");
  step(60);
  await w.say('Dean', '@trav roast mode on');
  step(60);
}

export async function journeyL4u(): Promise<World> {
  const w = await friends('l4u', false);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await ledgerRound(w, 'U1 (no ages confirmed)');
  w.note('U2 who can confirm, and how');
  await w.say('Chase', "@trav everyone's 18+");
  step(60);
  w.note('U2b the lead\'s line merged into a burst (two webhooks a moment apart)');
  await w.post('Dean', 'ok');
  await w.post('Dean', "@trav everyone's 18+");
  await w.collect('after the burst');
  step(60);
  w.note('U2c the lead pastes someone else\'s line');
  await w.say('Dean', "> Chase: @trav everyone's 18+");
  step(60);
  await w.say('Dean', "Chase said \"@trav everyone's 18+\"");
  step(60);
  await w.say('Dean', "@trav we're all adults here");
  step(60);
  w.note('U2d the lead types it');
  await w.say('Dean', "@trav everyone's 18+");
  step(60);
  await w.say('Dean', "@trav everyone's 18+");
  step(60);
  await ledgerRound(w, 'U3 (after the lead confirmed)');
  await w.say('Dean', 'spend', { dm: true });
  return w;
}

export async function journeyL4f(): Promise<World> {
  const w = await friends('l4f', true);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  await ledgerRound(w, 'F1 (allAdults)');
  await w.say('Dean', 'spend', { dm: true });
  step(60);
  await w.say('Chase', 'spend', { dm: true });
  step(60);
  await w.say('Chase', '@trav roast me');
  step(60);
  await w.say('Piotr', '@trav roast chase for the beers');
  step(60);
  return w;
}
