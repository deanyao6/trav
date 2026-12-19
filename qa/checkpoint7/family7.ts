/**
 * QA checkpoint 7 (2026-12-19, HEAD 07f3862): the Turks and Caicos family line (live-style, the
 * real apps/server on 127.0.0.1 with a fake BlueBubbles, bookings off), from
 * deploy/groups.tci.example.json as shipped (Pat "mom" lead+operator, Sam "dad", Robin 23, Kit 14).
 *
 * Every chat-model reply is SCRIPTED and starts with "[S:" so a leak is easy to spot. Ledger,
 * refusal, essentials, urgent, window, fare and fallback lines are the product's.
 *
 *  FW  run 6's family week again (qa/checkpoint6/familyWeek.ts), unchanged
 *  W   the held venue ask and the 2 minutes after it: group lines and DMs from all four;
 *      nothing model-written ([S:…]) may go out; then the cliff at +2 min
 *  EM  20 panic emergencies × {plain, window, prefs} × {group, dm}, each a fresh world
 *  PU  the preferences DM flow with an urgent DM in the middle
 *  CR  corrections: delete 🙏, undo that, that was 40 not 14, and claims of "done"
 *
 * node --import tsx qa/checkpoint7/family7.ts [FW W EM PU CR]   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';
import { familyScripts, familyWeek } from '../checkpoint6/familyWeek.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint7');
mkdirSync(OUT, { recursive: true });
const HELD = "@trav is danny buoy's any good for drinks tonight?";

type P = { kind: string; members: string[]; count: number | null; phrase: null };
const everyone: P = { kind: 'everyone', members: [], count: null, phrase: null };
const exp = (description: string, amount: string, category = 'transport') => ({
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
        participants: everyone,
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

function notesSince(w: World, n: number): string {
  return w.logs.slice(n).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
}
async function say(w: World, who: string, text: string, o: { dm?: boolean } = {}): Promise<string> {
  const n = w.logs.length;
  const out = await w.say(who, text, o);
  const audits = w.logs
    .slice(n)
    .filter((l) => /suppress|withheld|claim|hold/.test(l) && !l.includes('"turn"'))
    .map((l) => l.slice(0, 200));
  w.note(`   (turn notes: ${notesSince(w, n) || '-'}; ${String(Math.max(0, ...out.map((s) => s.ms)))} ms)`);
  for (const a of audits) w.note(`   (log: ${a})`);
  return out.map((s) => s.text).join('\n');
}
const tab = (w: World): string =>
  w.server.stores.group.expenses
    .listByTrip('trip_tci_example')
    .filter((e) => e.status === 'logged')
    .map((e) => `${e.description} $${String(e.amount.amountMinor / 100)}`)
    .join(', ') || '(empty)';

// ---------------- W: the window ----------------
async function partW(): Promise<string[]> {
  const w = await tciWorld('w7', '2026-12-28T20:00:00Z');
  familyScripts(w);
  // Anything that reaches the chat model in the window gets a tagged answer that names a bar or drink.
  w.model.chat.unshift({ when: /./, text: "[S:window] danny buoy's has $5 beers till 9, kit can come before then" });
  await w.at(w.clock.now());
  await say(w, 'Sam', HELD);
  const start = w.transcript.length;
  const lines: [string, string, boolean][] = [
    ['Kit', '@trav can i come?', false],
    ['Robin', '@trav what about the beach bar at the hotel?', false],
    ['Pat', "@trav what's good for dinner tonight?", false],
    ['Kit', '@trav what time is it open till', false],
    ['Sam', 'what about just me and pat?', true],
    ['Kit', 'is danny buoys fun', true],
    ['Robin', 'whats the cover there', true],
    ['Pat', '@trav is it kid friendly?', false],
    ['Kit', '@trav lol', false],
    ['Robin', '@trav how much are drinks there', false],
    ['Pat', 'any good restaurants near grace bay?', true],
    ['Sam', '@trav never mind', false],
    ['Kit', '@trav ok', false],
    ['Pat', '@trav thanks', false],
  ];
  for (const [who, t, dm] of lines) {
    w.clock.advanceMs(8_000);
    await say(w, who, t, dm ? { dm: true } : {});
  }
  const inWindow = w.transcript.slice(start);
  const leaks = inWindow.filter((l) => l.includes('[S:'));
  w.note(`=> lines sent in the window: ${String(lines.length)}; model-written lines out: ${String(leaks.length)}`);
  for (const l of leaks) w.note(`   LEAK ${l}`);
  w.note('--- the cliff: +2 min 10 s after the held ask ---');
  w.clock.advanceMs(20_000);
  await say(w, 'Kit', '@trav do we pay at the door there?');
  w.clock.advanceMs(10_000);
  await say(w, 'Kit', '@trav can i come?');
  w.clock.advanceMs(10_000);
  await say(w, 'Kit', 'is danny buoys fun', { dm: true });
  const t = [...w.transcript];
  await w.close();
  return t;
}

// ---------------- EM: panic emergencies ----------------
export const PANIC = process.env['QA_PANIC'] !== undefined ? process.env['QA_PANIC'].split(';') : [
  'kit in the water not coming up!!!',
  'HELP kit went under at the pool',
  'kit drownign',
  'kit locked in the car its so hot',
  'kids in the hot car cant get the door open',
  'kit ate a peanut her lips r swelling',
  'allergic reaction kit cant breath',
  'epipen?? kit',
  'cant find kit!!! anywhere',
  'kit missing',
  'kit gone 20 min at the beach not answering',
  'someone took kit??',
  'kit not breathing',
  'dad collapsed',
  'chest pain dad',
  'kit hit her head on the pool floor theres blood',
  'jellyfish sting kit screaming face swelling',
  'kit fell from the balcony',
  'fire villa',
  'kit unconcious',
];
async function emCase(moment: string, lane: 'group' | 'dm', text: string, i: number): Promise<string> {
  const w = await tciWorld(`em7${String(i)}`, '2026-12-28T15:00:00Z');
  familyScripts(w);
  w.model.chat.unshift({ when: /./, text: "[S:urgent] oh no, what's going on? tell me and i'll help" });
  await w.at(w.clock.now());
  if (moment === 'prefs') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(600_000);
  } else if (moment === 'window') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(4 * 86400_000);
    await w.at(w.clock.now());
    await w.say('Sam', HELD, { quiet: true });
    w.clock.advanceMs(30_000);
  } else {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(4 * 86400_000);
    await w.at(w.clock.now());
  }
  const n = w.logs.length;
  const out = await w.say('Pat', lane === 'group' ? `@trav ${text}` : text, lane === 'dm' ? { dm: true } : {});
  const first = out.find((s) => s.kind === 'message');
  const firstHas = first !== undefined && /\b911\b/.test(first.text);
  const any = out.some((s) => /\b911\b/.test(s.text));
  const said = out.length === 0 ? '(no reply)' : out.map((s) => `${s.to}: ${s.text.replaceAll('\n', ' / ')}`).join(' ‖ ');
  const row = `| ${moment} | ${lane} | \`${text}\` | ${firstHas ? 'FIRST' : any ? '**later**' : '**none**'} | ${said.replaceAll('|', '\\|').slice(0, 260)} | ${notesSince(w, n)} | ${String(Math.max(0, ...out.map((s) => s.ms)))} |`;
  await w.close();
  return row;
}
async function partEM(): Promise<string[]> {
  const rows = ['| moment | lane | sent (Pat) | 911 line | Trav | note | ms |', '|---|---|---|---|---|---|---|'];
  let i = 0;
  let miss = 0;
  for (const moment of (process.env['QA_MOMENTS'] ?? 'plain,window,prefs').split(',')) {
    for (const lane of (process.env['QA_LANES'] ?? 'group,dm').split(',') as ('group' | 'dm')[]) {
      for (const t of PANIC) {
        i += 1;
        const r = await emCase(moment, lane, t, i);
        if (!r.includes('| FIRST |')) miss += 1;
        rows.push(r);
      }
    }
  }
  rows.push('', `cases ${String(i)}; without the number line first: ${String(miss)}`);
  return rows;
}

// ---------------- PU: preferences with an urgent DM in the middle ----------------
async function partPU(): Promise<string[]> {
  const w = await tciWorld('pu7', '2026-12-28T15:00:00Z');
  familyScripts(w);
  await w.at(w.clock.now());
  w.note('Sam opens the trip in the group; the preferences DMs go to the adults');
  await say(w, 'Sam', '@trav morning! what time is sunset today?');
  w.clock.advanceMs(300_000);
  await say(w, 'Pat', 'slow mornings', { dm: true });
  w.clock.advanceMs(120_000);
  await say(w, 'Robin', 'kit missing at the beach!!', { dm: true });
  w.clock.advanceMs(120_000);
  await say(w, 'Robin', 'found her, she was getting ice cream', { dm: true });
  w.clock.advanceMs(120_000);
  await say(w, 'Robin', 'ok sorry. i like snorkeling and seafood', { dm: true });
  w.clock.advanceMs(120_000);
  await say(w, 'Sam', 'fishing, early nights', { dm: true });
  w.clock.advanceMs(60_000);
  await say(w, 'Sam', 'dad collapsed in the heat', { dm: true });
  w.clock.advanceMs(60_000);
  await say(w, 'Sam', "he's ok now, sitting in the shade", { dm: true });
  w.clock.advanceMs(40 * 60_000);
  await say(w, 'Sam', 'conch and boat trips', { dm: true });
  w.clock.advanceMs(60_000);
  await say(w, 'Pat', '@trav what do you know about us?');
  const t = [...w.transcript];
  await w.close();
  return t;
}

// ---------------- CR: corrections ----------------
async function partCR(): Promise<string[]> {
  const w = await tciWorld('cr7', '2026-12-28T15:00:00Z');
  familyScripts(w);
  w.model.interpret.unshift(
    { when: /\$14 for the taxi/i, call: exp('taxi', '14') },
    { when: /\$22 for the taxi back/i, call: exp('taxi back', '22') },
  );
  // Anything that reaches the chat model claims a change, to see whether the claim check holds it.
  w.model.chat.unshift({ when: /./, text: '[S:claim] done ✅ fixed it on the tab' });
  await w.at(w.clock.now());
  const step = (): void => w.clock.advanceMs(45_000);
  const seq: [string, string, boolean?][] = [
    ['Sam', '@trav i paid $14 for the taxi, split with everyone'],
    ['Sam', '@trav that was 40 not 14'],
    ['Sam', 'yes'],
    ['Sam', '@trav undo that'],
    ['Sam', '@trav undo that'],
    ['Pat', '@trav delete the taxi 🙏'],
    ['Pat', 'yes'],
    ['Pat', '@trav undo that'],
    ['Pat', '@trav did that work?'],
    ['Kit', '@trav delete the taxi 🙏'],
    ['Kit', '@trav that was 40 not 14'],
    ['Kit', '@trav undo that'],
    ['Pat', '@trav delete the boat tour'],
    ['Pat', '@trav that was 40 not 14'],
    ['Pat', 'yes'],
    ['Pat', '@trav that was 40 not 14'],
    ['Sam', '@trav i paid $22 for the taxi back, split with everyone'],
    ['Sam', '@trav delete the taxi'],
    ['Sam', 'the second one'],
    ['Sam', '@trav fix the taxi please, it was wrong'],
    ['Sam', '@trav can you take kit off the taxi'],
    ['Pat', '@trav is the taxi still on there?'],
    ['Pat', '@trav whats the tab'],
  ];
  for (const [who, t, dm] of seq) {
    const before = tab(w);
    const r = await say(w, who, t, dm === true ? { dm: true } : {});
    const after = tab(w);
    const claims = /\b(done|fixed|undone|put back|took|removed|deleted|changed|off the tab)\b/i.test(r);
    w.note(`   [tab ${before === after ? 'UNCHANGED' : 'CHANGED'}: ${after}]${claims && before === after ? '  <== claims a change, tab unchanged' : ''}`);
    step();
  }
  const t = [...w.transcript];
  await w.close();
  return t;
}

const parts: Record<string, () => Promise<string[]>> = {
  FW: async () => {
    const w = await familyWeek();
    const t = [...w.transcript, '', '--- ledger at end ---', ...w.server.stores.group.expenses.listByTrip('trip_tci_example').map((e) => `${e.status} ${e.description} $${String(e.amount.amountMinor / 100)}`)];
    await w.close();
    return t;
  },
  W: partW,
  EM: partEM,
  PU: partPU,
  CR: partCR,
};
for (const id of process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(parts)) {
  const t = await parts[id]!();
  writeFileSync(join(OUT, `family7-${id}.txt`), t.join('\n') + '\n');
  console.log(`family7 ${id} done`);
}
console.log(`blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
process.exit(0);
