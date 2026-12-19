/**
 * QA checkpoint 4: balance-ask wordings with nothing open, a card open, and a
 * fix question open, on the agent's offline in-process runtime (Barcelona).
 * No scripting: every line is the product's. Run: node --import tsx qa/checkpoint4/tabProbe.ts
 */
import { isReaction } from '../../packages/core/src/index.ts';
import type { OutboundMessage } from '../../packages/core/src/index.ts';
import { harness, RAZZMATAZZ_ASK } from '../../packages/agent/src/runtime.testkit.ts';

const asks = [
  "@trav what's the tab",
  "@trav what's the tab?",
  '@trav whats the tab',
  '@trav whats the tab?',
  "@trav what's the damage?",
  '@trav who owes who?',
  '@trav how much do i owe?',
  '@trav balances?',
  'who owes what?',
  'trav who owes what?',
];
for (const open of ['nothing', 'card', 'fix']) {
  console.log(`\n## open: ${open}`);
  for (const a of asks) {
    const h = harness();
    h.clock.advanceMs(60_000);
    await h.say('h_dean', '@trav 2 cocktails €24, me and chase');
    if (open === 'card') { h.clock.advanceMs(60_000); await h.say('h_dean', RAZZMATAZZ_ASK); }
    if (open === 'fix') { h.clock.advanceMs(60_000); await h.say('h_dean', '@trav make it 8'); }
    h.clock.advanceMs(60_000);
    const r = await h.say('h_chase', a);
    const t = r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text.split('\n')[0]).join(' | ');
    console.log(`${a.padEnd(32)} → ${r.note.padEnd(26)} ${t}`);
  }
}
process.exit(0);
