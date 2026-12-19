/**
 * node --import tsx qa/checkpoint5/run.ts [A5|A5u|T4|...] (QA holistic check 2026-12-19, fifth checkpoint)
 * Same output format as qa/checkpoint4/run.ts; adds the checkpoint 5 adult journeys and keeps every earlier one.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint5');
mkdirSync(OUT, { recursive: true });

const journeys: Record<string, () => Promise<World>> = {
  A5: async () => (await import('./journeyA5.ts')).journeyA5(),
  A5u: async () => (await import('./journeyA5.ts')).journeyA5u(),
  T4: async () => (await import('../checkpoint4/journeyT4.ts')).journeyT4(),
  T4p: async () => (await import('../checkpoint4/journeyT4.ts')).journeyT4p(),
  T4s: async () => (await import('../checkpoint4/journeyT4.ts')).journeyT4s('Seven Stars'),
  T4s2: async () => (await import('../checkpoint4/journeyT4.ts')).journeyT4s('Seven Stars Resort'),
  L4: async () => (await import('../checkpoint4/journeyL4.ts')).journeyL4(),
  L4u: async () => (await import('../checkpoint4/journeyL4.ts')).journeyL4u(),
  L4f: async () => (await import('../checkpoint4/journeyL4.ts')).journeyL4f(),
  T3: async () => (await import('../checkpoint3/journeyT3.ts')).journeyT3(),
  T3p: async () => (await import('../checkpoint3/journeyT3.ts')).journeyT3p(),
  T3h: async () => (await import('../checkpoint3/journeyT3.ts')).journeyT3h(),
  T3m: async () => (await import('../checkpoint3/journeyT3.ts')).journeyT3m(),
  L3: async () => (await import('../checkpoint3/journeyL3.ts')).journeyL3(),
  L3u: async () => (await import('../checkpoint3/journeyL3.ts')).journeyL3u(),
  B3: async () => (await import('../checkpoint3/journeyL3.ts')).journeyB3(),
  PT: async () => (await import('../checkpoint3/probes.ts')).probeT(),
  PT2: async () => (await import('../checkpoint3/probes.ts')).probeT2(),
  PB: async () => (await import('../checkpoint3/probes.ts')).probeB(),
  PBu: async () => (await import('../checkpoint3/probes.ts')).probeBu(),
  T: async () => (await import('../checkpoint/journeyT.ts')).journeyT(),
  F: async () => (await import('../checkpoint/journeyF.ts')).journeyF(),
  F2: async () => (await import('../checkpoint/journeyF.ts')).journeyF2(),
  A: async () => (await import('../checkpoint/journeyA.ts')).journeyA(),
  B: async () => (await import('../checkpoint/journeyB.ts')).journeyB(),
  D: async () => (await import('../checkpoint/journeyD.ts')).journeyD(),
  B2: async () => (await import('../checkpoint2/journeyL2.ts')).journeyB2(),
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
  const errors = w.logs.filter((l) => /'level':'(error|warn)'|"level":"(error|warn)"/.test(l));
  writeFileSync(
    join(OUT, `journey-${id}.txt`),
    [...w.transcript, '', '--- model calls ---', ...modelLog, '', '--- warn/error log lines ---', ...errors, '', '--- audit (not message.sent/received) ---', ...audit, ''].join('\n'),
  );
  writeFileSync(join(OUT, `journey-${id}.log`), w.logs.join('\n') + '\n');
  await w.close();
  console.log(`journey ${id}: ${String(w.transcript.length)} lines → ${join(OUT, `journey-${id}.txt`)}`);
}
console.log(`blocked non-local requests: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(', ')}`);
process.exit(0);
