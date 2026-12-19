/**
 * node --import tsx qa/checkpoint3/run.ts [T3|T3p|...] (QA holistic check 2026-12-18, third checkpoint)
 * Writes each journey's transcript (and the model call log) to $QA_OUT (default: $TMPDIR/trav-qa-out).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint3');
mkdirSync(OUT, { recursive: true });

const journeys: Record<string, () => Promise<World>> = {
  T3: async () => (await import('./journeyT3.ts')).journeyT3(),
  T3p: async () => (await import('./journeyT3.ts')).journeyT3p(),
  T3h: async () => (await import('./journeyT3.ts')).journeyT3h(),
  T3m: async () => (await import('./journeyT3.ts')).journeyT3m(),
  L3: async () => (await import('./journeyL3.ts')).journeyL3(),
  L3u: async () => (await import('./journeyL3.ts')).journeyL3u(),
  B3: async () => (await import('./journeyL3.ts')).journeyB3(),
  PT: async () => (await import('./probes.ts')).probeT(),
  PB: async () => (await import('./probes.ts')).probeB(),
  PBu: async () => (await import('./probes.ts')).probeBu(),
  PT2: async () => (await import('./probes.ts')).probeT2(),
  T2: async () => (await import('../checkpoint2/journeyT2.ts')).journeyT2(),
  T2h: async () => (await import('../checkpoint2/journeyT2.ts')).journeyT2h(),
  T2o: async () => (await import('../checkpoint2/journeyT2.ts')).journeyT2o(),
  T2x: async () => (await import('../checkpoint2/journeyT2.ts')).journeyT2x(),
  L2: async () => (await import('../checkpoint2/journeyL2.ts')).journeyL2(),
  B2: async () => (await import('../checkpoint2/journeyL2.ts')).journeyB2(),
  T: async () => (await import('../checkpoint/journeyT.ts')).journeyT(),
  F: async () => (await import('../checkpoint/journeyF.ts')).journeyF(),
  F2: async () => (await import('../checkpoint/journeyF.ts')).journeyF2(),
  A: async () => (await import('../checkpoint/journeyA.ts')).journeyA(),
  B: async () => (await import('../checkpoint/journeyB.ts')).journeyB(),
  D: async () => (await import('../checkpoint/journeyD.ts')).journeyD(),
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
  const errors = w.logs.filter((l) => /'level':'(error|warn)'/.test(l));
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
