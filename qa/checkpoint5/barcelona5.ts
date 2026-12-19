/**
 * QA checkpoint 5 (2026-12-19, HEAD b2451fa): Barcelona on the agent's in-process offline
 * runtime (packages/agent runtime.testkit: real createTravRuntime, mock tickets, offline model).
 * No model scripting: every line printed is the product's own.
 *
 *  R  the Razzmatazz ask with Dean's fix question open, €500 auto-buy cap (the flagship path)
 *  C  the same with the card (cap 0), full text of the balance lines beside the card
 *  S  SC-50: a pointer on an old fix question, a newer fix question, a quote-reply "yes" on the
 *     old pointer (and on the merged-burst line), plus controls
 *  D  "delete the beers" / "ok do it" on the friends trip, in-process
 *
 * Run: QA_OUT=<dir> node --import tsx qa/checkpoint5/barcelona5.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isReaction } from '../../packages/core/src/index.ts';
import type { OutboundMessage } from '../../packages/core/src/index.ts';
import { BARCELONA } from '../../packages/agent/src/compose.ts';
import type { TurnResult } from '../../packages/agent/src/loop.ts';
import { harness, RAZZMATAZZ_ASK, type Harness } from '../../packages/agent/src/runtime.testkit.ts';

const out: string[] = [];
const NAME: Record<string, string> = {
  h_dean: 'Dean',
  h_chase: 'Chase',
  h_henry: 'Henry',
  h_piotr: 'Piotr',
  h_arjun: 'Arjun',
  h_crowley: 'Crowley',
};
const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const tgt = (o: OutboundMessage): string => {
  const t = o.to as unknown as Record<string, unknown>;
  return t['kind'] === 'dm' || t['memberId'] !== undefined ? `DM ${String(t['memberId'] ?? '')}` : 'group';
};
function show(r: TurnResult, ms: number): void {
  const ls = lines(r);
  if (ls.length === 0) out.push(`    (no line; note ${r.note})`);
  for (const l of ls) {
    const card = l.card !== undefined ? ` [card ${l.card.type}]` : '';
    out.push(`    trav → ${tgt(l)}: ${l.text.replaceAll('\n', ' / ')}${card}`);
  }
  if (ls.length > 0) out.push(`    (note ${r.note}; ${String(ms)} ms)`);
}
async function say(h: Harness, who: string, t: string, replyTo?: string, label = '', gapMs = 60_000): Promise<TurnResult> {
  h.clock.advanceMs(gapMs);
  out.push(`  ${NAME[who] ?? who}: ${t}${label}`);
  const t0 = performance.now();
  const r = await h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
  show(r, Math.round(performance.now() - t0));
  return r;
}
const T = BARCELONA.tripId;
const tab = (h: Harness): string =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged')
    .map((e) => `${e.description} €${String(e.amount.amountMinor / 100)}`)
    .join(', ');
const purchases = (h: Harness): number => h.auditTypes().filter((t) => t === 'booking.completed').length;
const state = (h: Harness): string =>
  `tab [${tab(h)}] · purchases ${String(purchases(h))} · pending ${h.pending().map((p) => p.status).join(',') || 'none'}`;

// ---------- R: flagship auto-buy with a fix question open ----------
for (const order of ['fix then ask', 'ask between fix and yes']) {
  out.push('', `## R auto-buy (€500 cap), ${order}`);
  const h = harness({ autoBuyCapMinor: 50_000 });
  await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
  const fix = await say(h, 'h_dean', '@trav make it 8');
  const fixId = lines(fix)[0]?.id ?? '';
  await say(h, 'h_dean', RAZZMATAZZ_ASK);
  out.push(`  => ${state(h)}`);
  if (order === 'fix then ask') {
    await say(h, 'h_dean', 'yes');
  } else {
    await say(h, 'h_chase', 'yes');
    await say(h, 'h_dean', 'yes', fixId, '   (quote-reply on the fix question)');
  }
  out.push(`  => ${state(h)}`);
  await say(h, 'h_dean', RAZZMATAZZ_ASK);
  await say(h, 'h_henry', '@trav who owes what?');
  await say(h, 'h_chase', "@trav what's the tab");
  out.push(`  => ${state(h)}`);
}

// ---------- C: card open (cap 0), balance lines in full ----------
out.push('', '## C card open (cap 0): balance asks in full, then yes');
for (const ask of ['@trav how much do i owe?', "@trav what's the damage?", '@trav whats the tab', 'ok do it', 'go for it', '@trav yes']) {
  for (const who of ask.startsWith('@trav') && !ask.endsWith('yes') ? ['h_chase'] : ['h_dean', 'h_chase']) {
    const h = harness();
    await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
    await say(h, 'h_dean', RAZZMATAZZ_ASK);
    out.push(`  --- ${NAME[who]!}: ${ask}`);
    await say(h, who, ask);
    out.push(`  => ${state(h)}`);
  }
}

// ---------- S: SC-50 ----------
async function sc50(variant: 'pointer' | 'merged' | 'control'): Promise<void> {
  out.push('', `## S SC-50 (${variant})`);
  const h = harness();
  await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
  await say(h, 'h_dean', '@trav i paid €30 for the taxi, split with chase');
  const q1 = await say(h, 'h_dean', '@trav actually the cocktails were €2');
  const q1Id = lines(q1)[0]?.id ?? '';
  await say(h, 'h_chase', 'lol');
  let pointerId = '';
  if (variant === 'merged') {
    // two quick lines (the runtime's merge window): "@trav yes" twice within seconds
    const a = await say(h, 'h_dean', '@trav yes', undefined, '   (+5 min)', 5 * 60_000);
    pointerId = lines(a)[0]?.id ?? '';
  } else {
    const p = await say(h, 'h_dean', 'yes', undefined, '   (+5 min, to get the pointer)', 5 * 60_000);
    pointerId = lines(p)[0]?.id ?? '';
  }
  out.push(`  => ${state(h)} (pointer/line id ${pointerId || 'none'})`);
  if (variant === 'control') {
    await say(h, 'h_dean', 'yes', pointerId, '   (quote-reply yes on the CURRENT question\'s pointer)');
    out.push(`  => ${state(h)}`);
    return;
  }
  const q2 = await say(h, 'h_dean', '@trav actually the taxi was €3');
  out.push(`  => ${state(h)}`);
  await say(h, 'h_dean', 'yes', pointerId, '   (quote-reply yes on the OLD pointer)');
  out.push(`  => ${state(h)}`);
  await say(h, 'h_dean', 'yes', q1Id, '   (quote-reply yes on the OLD fix question itself)');
  out.push(`  => ${state(h)}`);
  await say(h, 'h_dean', 'yes', lines(q2)[0]?.id ?? '', '   (quote-reply yes on the NEW question)');
  out.push(`  => ${state(h)}`);
}
await sc50('pointer');
await sc50('merged');
await sc50('control');

const dest = process.env['QA_OUT'] ?? join(tmpdir(), 'qa5');
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'barcelona5.txt'), out.join('\n') + '\n');
console.log(`wrote ${join(dest, 'barcelona5.txt')} (${String(out.length)} lines)`);
process.exit(0);
