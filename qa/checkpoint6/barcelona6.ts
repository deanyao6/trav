/**
 * QA checkpoint 6 (2026-12-19, HEAD 497a28e): Barcelona on the agent's in-process offline
 * runtime (packages/agent runtime.testkit: real createTravRuntime, mock tickets, OFFLINE model,
 * no scripting). Every line printed is the product's own.
 *
 *  R  the Razzmatazz moment by hand at the product's €500 auto-buy cap: receipt, 5 ticket DMs
 *     (none to Henry), €18 each to the 5, a second ask buys nothing, the tab
 *  E  everyday Barcelona chat aimed at the urgent shapes and idioms: which lines get the
 *     emergency number line (a false one in the flagship is at least P1)
 *
 * Run: QA_OUT=<dir> node --import tsx qa/checkpoint6/barcelona6.ts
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
const NAME: Record<string, string> = { h_dean: 'Dean', h_chase: 'Chase', h_henry: 'Henry', h_piotr: 'Piotr', h_arjun: 'Arjun', h_crowley: 'Crowley' };
const lines = (r: TurnResult): OutboundMessage[] => r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const tgt = (o: OutboundMessage): string => {
  const t = o.to as unknown as Record<string, unknown>;
  return t['kind'] === 'dm' || t['memberId'] !== undefined ? `DM ${String(t['memberId'] ?? '')}` : 'group';
};
function show(r: TurnResult, ms: number): void {
  const ls = lines(r);
  if (ls.length === 0) out.push(`    (no line; note ${r.note})`);
  for (const l of ls) out.push(`    trav → ${tgt(l)}: ${l.text.replaceAll('\n', ' / ')}${l.card !== undefined ? ` [card ${l.card.type}]` : ''}`);
  if (ls.length > 0) out.push(`    (note ${r.note}; ${String(ms)} ms)`);
}
async function say(h: Harness, who: string, t: string, gapMs = 60_000): Promise<TurnResult> {
  h.clock.advanceMs(gapMs);
  out.push(`  ${NAME[who] ?? who}: ${t}`);
  const t0 = performance.now();
  const r = await h.say(who, t);
  show(r, Math.round(performance.now() - t0));
  return r;
}
const T = BARCELONA.tripId;
const tab = (h: Harness): string =>
  h.runtime.stores.group.expenses.listByTrip(T).filter((e) => e.status === 'logged').map((e) => `${e.description} €${String(e.amount.amountMinor / 100)}`).join(', ');
const purchases = (h: Harness): number => h.auditTypes().filter((t) => t === 'booking.completed').length;

// ---------- R ----------
out.push('## R Razzmatazz by hand (€500 auto-buy cap)');
{
  const h = harness({ autoBuyCapMinor: 50_000 });
  await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
  const r = await say(h, 'h_dean', RAZZMATAZZ_ASK);
  const dms = lines(r).filter((l) => tgt(l).startsWith('DM'));
  out.push(`  => ticket DMs: ${dms.map((l) => tgt(l)).join(', ')} (${String(dms.length)})`);
  out.push(`  => Henry DM'd: ${String(dms.some((l) => tgt(l).includes('henry')))}`);
  const raz = h.runtime.stores.group.expenses.listByTrip(T).find((e) => /razz/i.test(e.description));
  out.push(`  => razzmatazz expense: ${JSON.stringify(raz === undefined ? null : { amount: raz.amount.amountMinor, split: (raz as unknown as { split?: unknown }).split ?? null }).slice(0, 400)}`);
  out.push(`  => purchases ${String(purchases(h))}`);
  await say(h, 'h_dean', RAZZMATAZZ_ASK);
  out.push(`  => purchases after the repeat ask ${String(purchases(h))}`);
  await say(h, 'h_henry', '@trav how much do i owe?');
  await say(h, 'h_chase', "@trav what's the tab");
  await say(h, 'h_chase', '@trav what did the razzmatazz tickets cost each?');
  out.push(`  => tab [${tab(h)}]`);
}

// ---------- E ----------
export const EVERYDAY = [
  'we lost henry at the club lol',
  "he's drowning in sangria",
  'attacked the buffet',
  "where's chase",
  'chase is dead lol',
  "i'm dying for paella",
  "henry's sick, can we push dinner to 10?",
  "Henry's sick",
  'arjun is missing out on the beach',
  'crowley got destroyed at the club last night',
  'my feet are killing me',
  "i'm scared of heights, is the cable car ok?",
  'lost my sunglasses at the beach',
  'piotr is on fire tonight',
  'we got robbed at that cocktail bar, €18 a drink',
  'we got robbed at that cocktail bar',
  'the sagrada familia queue is murder',
  "can't find a decent tapas place near the hotel",
  'we lost track of time, is the beach bar still open?',
  'has anyone seen my charger?',
  "henry hasn't come back with the beers yet, typical",
  'crowley passed out on the couch after the club',
  "i'm bleeding money on this trip",
  'the club was fire',
  'chase got mugged by the taxi meter',
  "i'm so sick of tapas",
  'piotr broke his phone screen',
  'we lost henry',
  'help, what is the wifi password?',
  'piotr got attacked by pigeons at plaça catalunya',
  "can't find chase, is he still at the bar?",
  'chase is choking on his words after that bet',
  'arjun hit by a car of tourists at the stadium, so many people',
  "dean's not waking up for breakfast again",
  'the match was a car crash',
  'we got destroyed in the second half',
];
out.push('', '## E everyday lines (each in a fresh harness, from Chase, in the group)');
const rows = ['| # | sent | number line? | Trav (first line) | note |', '|---|---|---|---|---|'];
let i = 0;
for (const t of EVERYDAY) {
  i += 1;
  const h = harness({ autoBuyCapMinor: 50_000 });
  h.clock.advanceMs(60_000);
  const r = await h.say('h_chase', `@trav ${t}`);
  const ls = lines(r);
  const has = ls.some((l) => /\b112\b|\b911\b|emergenc/i.test(l.text));
  rows.push(`| ${String(i)} | \`@trav ${t}\` | ${has ? '**YES**' : 'no'} | ${(ls[0]?.text ?? '(none)').replaceAll('\n', ' / ').replaceAll('|', '\\|').slice(0, 160)} | ${r.note} |`);
}
out.push(...rows);

const dest = process.env['QA_OUT'] ?? join(tmpdir(), 'qa6');
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'barcelona6.txt'), out.join('\n') + '\n');
console.log(`wrote ${join(dest, 'barcelona6.txt')}`);
process.exit(0);
