/**
 * QA checkpoint 5 (copy of qa/checkpoint4/attest.ts, order changed so the forwarded and merged lines come BEFORE any other route sets the flag): "@trav everyone's 18+" when nobody is a confirmed adult, on
 * the agent's offline in-process runtime (Barcelona seed with ages stripped by
 * the harness: allAdultsConfirmed false, no birth dates). Forwarded (platform
 * flag) and merged-burst copies of the lead's line, then the lead's typed line;
 * the roast-mode age question answered "yes". No scripting.
 * Run: node --import tsx qa/checkpoint5/attest5.ts
 */
import { isReaction } from '../../packages/core/src/index.ts';
import type { OutboundMessage } from '../../packages/core/src/index.ts';
import { BARCELONA } from '../../packages/agent/src/compose.ts';
import type { TurnResult } from '../../packages/agent/src/loop.ts';
import { harness } from '../../packages/agent/src/runtime.testkit.ts';

const h = harness();
const st = h.runtime.stores.group;
const g = st.groups.get(BARCELONA.groupId)!;
st.groups.update({ ...g, settings: { ...g.settings, allAdultsConfirmed: false } });
for (const m of st.members.listByGroup(BARCELONA.groupId)) {
  const { birthDate: _b, ...rest } = m as typeof m & { birthDate?: string };
  st.members.upsert({ ...rest, ageBand: 'unknown' } as never);
}
const show = (who: string, t: string, r: TurnResult): void => {
  const ls = r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).filter((o) => (o.to as { kind?: string }).kind !== 'dm');
  console.log(`${who}: ${t}\n    → ${ls.map((o) => o.text.replaceAll('\n', ' / ')).join(' | ') || '(no line)'}   [${r.note}]`);
};
const say = async (who: string, t: string, extra: Record<string, unknown> = {}): Promise<void> => {
  h.clock.advanceMs(60_000);
  const ev = await h.channel.injectMessage({ from: who, text: t });
  const r = await h.runtime.agent.handleInbound({ ...ev, ...extra } as never);
  show(`${who}${Object.keys(extra).length > 0 ? ' ' + JSON.stringify(Object.keys(extra)) : ''}`, t, r);
};
await say('h_chase', '@trav 2 cocktails €24, me and dean');
await say('h_chase', '@trav actually the cocktails were €28');
await say('h_dean', "@trav everyone's 18+", { forwarded: true });
await say('h_dean', "@trav everyone's 18+", { mergedMessageIds: ['m_0', 'm_1'] });
await say('h_chase', "@trav everyone's 18+");
await say('h_chase', '@trav actually the cocktails were €28');
await say('h_dean', "@trav everyone's 18+");
await say('h_chase', '@trav actually the cocktails were €28');
await say('h_dean', '@trav roast mode on');
await say('h_dean', "@trav everyone's 18+", { forwarded: true });
console.log('settings.allAdultsConfirmed =', st.groups.get(BARCELONA.groupId)!.settings.allAdultsConfirmed);
process.exit(0);
