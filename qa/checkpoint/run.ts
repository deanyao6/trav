/**
 * node --import tsx qa/checkpoint/run.ts [T|F ...] (QA checkpoint 2026-12-18)
 * Writes each journey's transcript (and the model call log) to $QA_OUT (default: $TMPDIR/trav-qa-out).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from './lib.ts';
import { blockedRequests } from './lib.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint');
mkdirSync(OUT, { recursive: true });

const journeys: Record<string, () => Promise<World>> = {
  A: async () => (await import('./journeyA.ts')).journeyA(),
  Aoff: async () => (await import('./journeyA.ts')).journeyA(true),
  B: async () => (await import('./journeyB.ts')).journeyB(),
  C: async () => (await import('./journeyC.ts')).journeyC(),
  D: async () => (await import('./journeyD.ts')).journeyD(),
  T: async () => (await import('./journeyT.ts')).journeyT(),
  F: async () => (await import('./journeyF.ts')).journeyF(),
  F2: async () => (await import('./journeyF.ts')).journeyF2(),
};

const pick = process.argv.slice(2);
for (const id of pick.length > 0 ? pick : Object.keys(journeys)) {
  const w = await journeys[id]!();
  const modelLog = w.model.log.map(
    (e) =>
      `${e.promptId}${e.searchOffered ? ' [search offered]' : ''} tools=${e.tools.join(',')} :: ${e.scripted} :: ${JSON.stringify(e.user.slice(-120))}`,
  );
  const audit: string[] = [];
  for (const g of w.server.stores.group.groups.list()) {
    for (const e of w.server.stores.group.audit.listByGroup(g.groupId)) {
      if (/^(message\.sent|message\.received)$/.test(e.type)) continue;
      audit.push(`${e.ts} ${e.type} ${JSON.stringify(e.payload).slice(0, 260)}`);
    }
  }
  const errors = w.logs.filter((l) => /"level":"(error|warn)"/.test(l));
  writeFileSync(
    join(OUT, `journey-${id}.txt`),
    [
      ...w.transcript,
      '',
      '--- model calls ---',
      ...modelLog,
      '',
      '--- warn/error log lines ---',
      ...errors,
      '',
      '--- audit (not message.sent/received) ---',
      ...audit,
      '',
    ].join('\n'),
  );
  writeFileSync(join(OUT, `journey-${id}.log`), w.logs.join('\n') + '\n');
  await w.close();
  console.log(
    `journey ${id}: ${String(w.transcript.length)} lines → ${join(OUT, `journey-${id}.txt`)}`,
  );
}
console.log(
  `blocked non-local requests: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(', ')}`,
);
process.exit(0);
