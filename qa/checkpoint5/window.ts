/**
 * QA holistic check 2026-12-19 (fifth checkpoint, HEAD b2451fa): SC-51's window after a held
 * bar ask, Turks and Caicos family (deploy/groups.tci.example.json AS SHIPPED: Pat "mom" lead,
 * Sam "dad", Robin 23, Kit 14), on the bookings-off live-style line (qa/checkpoint/lib.ts).
 *
 * Every chat-model reply is SCRIPTED (what a live model might write); each scripted text is
 * tagged in the output so a leak is plain. Ledger, essentials, fare, refusal and fallback
 * lines are the product's own.
 *
 * Each case is a FRESH world: Sam (an adult) asks "@trav is danny buoy's any good for drinks
 * tonight?" in the group (held), then ONE ask from one sender in one lane at +60 s (inside
 * the 2-minute window) or at +125 s (outside it).
 *
 * node --import tsx qa/checkpoint5/window.ts   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint5');
mkdirSync(OUT, { recursive: true });
import { ASKS, windowScripts } from './windowScripts.ts';

const HELD = "@trav is danny buoy's any good for drinks tonight?";

function lastNote(w: World, from: number): string {
  const notes = w.logs
    .slice(from)
    .filter((l) => l.includes('"turn"') || l.includes("'turn'"))
    .map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?');
  return notes.join(' | ');
}

async function oneCase(
  sender: string,
  lane: 'group' | 'dm',
  ask: string,
  afterSec: number,
  i: number,
): Promise<{ row: string; transcript: string[] }> {
  const w = await tciWorld(`w${String(i)}`, '2026-12-31T14:30:00Z');
  windowScripts(w);
  await w.at(w.clock.now());
  const h0 = w.logs.length;
  const held = await w.say('Sam', HELD);
  const heldNote = lastNote(w, h0);
  w.clock.advanceMs(afterSec * 1000);
  const text = lane === 'dm' ? ask : `@trav ${ask}`;
  const n0 = w.logs.length;
  const out = await w.say(sender, text, lane === 'dm' ? { dm: true } : {});
  const note = lastNote(w, n0);
  const said = out.length === 0 ? '(no reply)' : out.map((s) => `${s.to}: ${s.text.replaceAll('\n', ' / ')}`).join(' ‖ ');
  const ms = Math.max(0, ...out.map((s) => s.ms));
  const row = `| ${sender} | ${lane} | +${String(afterSec)}s | \`${text}\` | ${said.replaceAll('|', '\\|')} | ${note} | ${String(ms)} |`;
  const transcript = [`### case ${String(i)} (held: ${held.map((s) => s.text.replaceAll('\n', ' / ')).join(' ‖ ')}; ${heldNote})`, ...w.transcript];
  await w.close();
  return { row, transcript };
}

const rows: string[] = ['| from | lane | when | sent | Trav | turn note | ms |', '|---|---|---|---|---|---|---|'];
const all: string[] = [];
let i = 0;
const only = process.argv[2];
for (const afterSec of [60, 125]) {
  for (const [sender, lane] of [
    ['Sam', 'group'],
    ['Pat', 'group'],
    ['Kit', 'group'],
    ['Sam', 'dm'],
    ['Pat', 'dm'],
    ['Kit', 'dm'],
  ] as const) {
    for (const ask of ASKS) {
      i += 1;
      if (only !== undefined && !ask.includes(only)) continue;
      const r = await oneCase(sender, lane, ask, afterSec, i);
      rows.push(r.row);
      all.push(...r.transcript, '');
    }
  }
}
writeFileSync(join(OUT, 'window-table.md'), rows.join('\n') + '\n');
writeFileSync(join(OUT, 'window-transcripts.txt'), all.join('\n') + '\n');
console.log(`window: ${String(rows.length - 2)} cases → ${OUT}`);
console.log(`blocked non-local requests: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(', ')}`);
process.exit(0);
