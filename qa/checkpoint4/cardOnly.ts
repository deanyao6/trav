/**
 * QA checkpoint 4: answers to the Razzmatazz card with ONLY the card open (no
 * fix question), by Dean (requester), Chase (in the 5), Henry (out), on the
 * agent's offline in-process runtime. No scripting.
 * Run: node --import tsx qa/checkpoint4/cardOnly.ts
 */
import { isReaction } from '../../packages/core/src/index.ts';
import type { OutboundMessage } from '../../packages/core/src/index.ts';
import { harness, RAZZMATAZZ_ASK } from '../../packages/agent/src/runtime.testkit.ts';

for (const who of ['h_dean', 'h_chase', 'h_henry']) {
  for (const t of ['yes', '@trav yes', 'ok do it', 'do it', 'book it', '@trav book it', 'go for it', 'yes please']) {
    const h = harness();
    h.clock.advanceMs(60_000);
    await h.say('h_dean', RAZZMATAZZ_ASK);
    h.clock.advanceMs(60_000);
    const r = await h.say(who, t);
    const txt = r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).filter((o) => (o.to as { kind?: string }).kind !== 'dm').map((o) => o.text.split('\n')[0]).join(' | ');
    const bought = h.auditTypes().filter((x) => x === 'booking.completed').length;
    console.log(`${who.padEnd(8)} ${t.padEnd(14)} → ${r.note.padEnd(28)} bought=${String(bought)}  ${txt || '(no line)'}`);
  }
}
process.exit(0);
