/**
 * QA checkpoint 4: unaddressed chatter from other members while Trav's fix
 * question (asked of Dean) is open, vs nothing open, on the agent's offline
 * in-process runtime (Barcelona). No scripting.
 * Run: node --import tsx qa/checkpoint4/chatterProbe.ts
 */
import { isReaction } from '../../packages/core/src/index.ts';
import type { OutboundMessage } from '../../packages/core/src/index.ts';
import { harness } from '../../packages/agent/src/runtime.testkit.ts';

for (const open of ['nothing', 'fix question (Dean)']) {
  for (const [who, t] of [['h_chase', 'lol nice'], ['h_piotr', 'who wants ice cream later'], ['h_chase', 'where should we eat tonight?'], ['h_dean', 'lol nice'], ['h_henry', 'feeling better btw']] as const) {
    const h = harness();
    h.clock.advanceMs(60_000);
    await h.say('h_dean', '@trav 2 cocktails €24, me and chase');
    if (open !== 'nothing') { h.clock.advanceMs(60_000); await h.say('h_dean', '@trav make it 8'); }
    for (const mins of [1, 10]) {
      h.clock.advanceMs(mins * 60_000);
      const r = await h.say(who, t);
      const txt = r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text.split('\n')[0]).join(' | ');
      console.log(`${open.padEnd(20)} +${String(mins).padStart(2)}m ${who.padEnd(8)} ${t.padEnd(30)} → ${r.note.padEnd(22)} ${txt || '(no line)'}`);
    }
  }
}
process.exit(0);
