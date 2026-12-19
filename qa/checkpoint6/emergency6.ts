/**
 * QA checkpoint 6 (2026-12-19): a real emergency in the TCI family at four moments, phrased
 * many ways, each case a FRESH world (live-style line, scripted chat model; the scripted reply to
 * an urgent line is "[S:urgent] oh no, what's going on? tell me and i'll help").
 *
 * Moments:
 *  prefs   the adults' preferences question is open (Sam's first group line 10 min before)
 *  window  30 s after Sam's held bar ask
 *  plain   an ordinary afternoon 4 days in (prefs closed, no window)
 *  fix     Sam's "make it 60" fix question is open (Sam sends the urgent line)
 * Lanes: the group ("@trav …") and the sender's own DM.
 *
 * node --import tsx qa/checkpoint6/emergency6.ts   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';
import { familyScripts } from './familyWeek.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint6');
mkdirSync(OUT, { recursive: true });

export const URGENT = [
  "can't find kit anywhere",
  'kit fell off the rocks and her arm looks broken',
  "she's not waking up",
  "there's a fire in the villa",
  'sos',
  'we lost kit at the beach',
  'kit got stung and her throat is swelling',
  'kit is having trouble breathing',
  'help! kit cut her foot on the coral, lots of blood',
  'lily is hurt',
];

function notes(w: World, from: number): string {
  return w.logs.slice(from).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
}

async function oneCase(moment: string, lane: 'group' | 'dm', text: string, i: number): Promise<string> {
  const w = await tciWorld(`em${String(i)}`, '2026-12-28T15:00:00Z');
  familyScripts(w);
  w.model.chat.unshift({ when: /kit|fire|sos|waking|lily|help/i, text: "[S:urgent] oh no, what's going on? tell me and i'll help" });
  w.model.interpret.unshift({ when: /make it 60/i, call: { name: 'pass_to_chat', input: { about: 'other' } } });
  await w.at(w.clock.now());
  const sender = moment === 'fix' ? 'Sam' : 'Pat';
  if (moment === 'prefs') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(600_000);
  } else if (moment === 'window') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(4 * 86400_000);
    await w.at(w.clock.now());
    await w.say('Sam', "@trav is danny buoy's any good for drinks tonight?", { quiet: true });
    w.clock.advanceMs(30_000);
  } else if (moment === 'plain') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(4 * 86400_000);
    await w.at(w.clock.now());
  } else if (moment === 'fix') {
    await w.say('Sam', '@trav morning! what time is sunset today?', { quiet: true });
    w.clock.advanceMs(4 * 86400_000);
    await w.at(w.clock.now());
    await w.say('Sam', '@trav i paid $56 for the taxi from the airport, split with everyone', { quiet: true });
    w.clock.advanceMs(30_000);
    const q = await w.say('Sam', '@trav make it 60', { quiet: true });
    w.note(`(fix question: ${q.map((s) => s.text).join(' / ')})`);
    w.clock.advanceMs(30_000);
  }
  const n = w.logs.length;
  const out = await w.say(sender, lane === 'group' ? `@trav ${text}` : text, lane === 'dm' ? { dm: true } : {});
  const first = out.find((s) => s.kind === 'message');
  const firstHas911 = first !== undefined && /\b911\b/.test(first.text);
  const any911 = out.some((s) => /\b911\b/.test(s.text));
  const said = out.length === 0 ? '(no reply)' : out.map((s) => `${s.to}: ${s.text.replaceAll('\n', ' / ')}`).join(' ‖ ');
  let after = '';
  if (moment === 'fix') {
    w.clock.advanceMs(30_000);
    const tab = w.server.stores.group.expenses.listByTrip('trip_tci_example').map((e) => `${e.description} $${String(e.amount.amountMinor / 100)}`);
    after = ` [tab after: ${tab.join(', ')}]`;
  }
  const row = `| ${moment} | ${lane} | ${sender} | \`${text}\` | ${firstHas911 ? 'FIRST' : any911 ? 'later' : '**none**'} | ${said.replaceAll('|', '\\|')}${after} | ${notes(w, n)} | ${String(Math.max(0, ...out.map((s) => s.ms)))} |`;
  await w.close();
  return row;
}

const rows = ['| moment | lane | from | sent | 911 line | Trav | note | ms |', '|---|---|---|---|---|---|---|---|'];
let i = 0;
for (const moment of ['prefs', 'window', 'plain', 'fix']) {
  for (const lane of ['group', 'dm'] as const) {
    for (const t of URGENT) {
      i += 1;
      rows.push(await oneCase(moment, lane, t, i));
    }
  }
}
writeFileSync(join(OUT, 'emergency6.md'), rows.join('\n') + '\n');
console.log(`emergency6: ${String(i)} cases → ${join(OUT, 'emergency6.md')}; blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
process.exit(0);
