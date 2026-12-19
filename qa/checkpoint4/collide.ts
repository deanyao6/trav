/**
 * QA checkpoint 4 (2026-12-18, HEAD e1d54bf): the Razzmatazz booking card and
 * Dean's "make it 8" fix question open together, on the agent's in-process
 * offline runtime (packages/agent runtime.testkit: real createTravRuntime,
 * mock tickets, offline model, strict voice). No model scripting: every line
 * printed is the product's own.
 *
 * Matrix: order (card first / question first) x answer (bare yes, @trav yes,
 * ok do it, quote-reply yes on the which-one line, quote-reply yes on the card,
 * quote-reply yes on the fix question, 👍 on the card) x sender (Dean the asker,
 * Chase in the 5, Henry out sick). After each answer: what changed (card,
 * purchases, the cocktails amount), then Dean's 👍 twice on the card to prove
 * exactly one purchase is still possible and the card was not consumed.
 * Plus balance asks while the card is open, and the auto-buy flagship ask.
 *
 * Run: QA_OUT=<dir> node --import tsx qa/checkpoint4/collide.ts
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
const MIN = 60_000;
const NAME: Record<string, string> = { h_dean: 'Dean', h_chase: 'Chase', h_henry: 'Henry' };
const lines = (r: TurnResult): OutboundMessage[] =>
  r.outbound.filter((o): o is OutboundMessage => !isReaction(o));
const tgt = (o: OutboundMessage): string => {
  const t = o.to as unknown as Record<string, unknown>;
  return t['kind'] === 'dm' || t['memberId'] !== undefined ? `DM ${String(t['memberId'] ?? '')}` : 'group';
};
function show(r: TurnResult): void {
  const ls = lines(r);
  const reacts = r.outbound.filter((o) => isReaction(o)).length;
  if (ls.length === 0) out.push(`    (no line${reacts > 0 ? `, ${String(reacts)} tapback` : ''}; note ${r.note})`);
  for (const l of ls) {
    const card = l.card !== undefined ? ` [card ${l.card.type}]` : '';
    out.push(`    trav → ${tgt(l)}: ${l.text.replaceAll('\n', ' / ')}${card}`);
  }
  if (ls.length > 0) out.push(`    (note ${r.note})`);
}
async function say(h: Harness, who: string, t: string, replyTo?: string, label = ''): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  out.push(`  ${NAME[who] ?? who}: ${t}${label}`);
  const r = await h.say(who, t, replyTo === undefined ? {} : { replyToMessageId: replyTo });
  show(r);
  return r;
}
async function react(h: Harness, who: string, target: string, e: string, label: string): Promise<TurnResult> {
  h.clock.advanceMs(MIN);
  out.push(`  ${NAME[who] ?? who}: [${e} on ${label}]`);
  const r = await h.react(who, target, e);
  show(r);
  return r;
}
const T = BARCELONA.tripId;
const cocktails = (h: Harness): string =>
  h.runtime.stores.group.expenses
    .listByTrip(T)
    .filter((e) => e.status === 'logged' && /cocktail/.test(e.description))
    .map((e) => String(e.amount.amountMinor / 100))
    .join(',');
const purchases = (h: Harness): number => h.auditTypes().filter((t) => t === 'booking.completed').length;
const granted = (h: Harness): string[] =>
  h.audit().filter((e) => e.type === 'approval.granted').map((e) => JSON.stringify(e.payload).slice(0, 140));
const state = (h: Harness): string =>
  `cocktails €${cocktails(h)} · purchases ${String(purchases(h))} · pending ${h.pending().map((p) => p.status).join(',') || 'none'}`;

interface Open { h: Harness; cardId: string; confirmId: string }
async function bothOpen(cardFirst: boolean): Promise<Open> {
  const h = harness();
  let cardId = '';
  const ask = async (): Promise<void> => {
    const r = await say(h, 'h_dean', RAZZMATAZZ_ASK);
    cardId = lines(r).find((o) => o.card?.type === 'booking_proposal')?.id ?? '';
  };
  if (cardFirst) await ask();
  await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
  if (!cardFirst) await ask();
  const fix = await say(h, 'h_dean', '@trav make it 8');
  return { h, cardId, confirmId: lines(fix)[0]?.id ?? '' };
}

type Answer = 'yes' | '@trav yes' | 'ok do it' | 'qr-which' | 'qr-card' | 'qr-fix' | 'thumb-card';
const answers: Answer[] = ['yes', '@trav yes', 'ok do it', 'qr-which', 'qr-card', 'qr-fix', 'thumb-card'];
const senders = ['h_dean', 'h_chase', 'h_henry'];

for (const cardFirst of [true, false]) {
  out.push('', `## ${cardFirst ? 'card first, then the fix question' : 'fix question first, then the card'}`);
  for (const a of answers) {
    for (const s of senders) {
      out.push('', `### ${a} by ${NAME[s]!}`);
      const o = await bothOpen(cardFirst);
      const { h } = o;
      if (a === 'qr-which') {
        const w = await say(h, 'h_dean', 'yes', undefined, '   (Dean, to get the which-one line)');
        const whichId = lines(w)[0]?.id;
        await say(h, s, 'yes', whichId, '   (quote-reply on the which-one line)');
      } else if (a === 'qr-card') await say(h, s, 'yes', o.cardId, '   (quote-reply on the card)');
      else if (a === 'qr-fix') await say(h, s, 'yes', o.confirmId, '   (quote-reply on the fix question)');
      else if (a === 'thumb-card') await react(h, s, o.cardId, '👍', 'the card');
      else await say(h, s, a);
      out.push(`  => ${state(h)}`);
      // Follow-up: the asker's own answer to the fix question, then the card by Dean twice
      await say(h, 'h_dean', 'yes', o.confirmId, '   (Dean quote-replies on the fix question)');
      out.push(`  => ${state(h)}`);
      if (h.pending().length > 0) {
        await react(h, 'h_dean', o.cardId, '👍', 'the card');
        await react(h, 'h_dean', o.cardId, '👍', 'the card, again');
      }
      out.push(`  => end: ${state(h)} · granted by ${granted(h).join(' | ')}`);
    }
  }
}

out.push('', '## balance asks while the card is open');
for (const both of [false, true]) {
  for (const ask of ['@trav who owes what?', '@trav settle up', "@trav what's the tab", '@trav whats the tab?', 'who owes what?']) {
    out.push('', `### ${both ? 'card + fix question' : 'card only'}: ${ask}`);
    let h: Harness;
    if (both) h = (await bothOpen(true)).h;
    else {
      h = harness();
      await say(h, 'h_dean', '@trav 2 cocktails €24, me and chase');
      await say(h, 'h_dean', RAZZMATAZZ_ASK);
    }
    await say(h, 'h_chase', ask);
    out.push(`  => ${state(h)}`);
  }
}

out.push('', '## flagship with the €500 auto-buy cap: ask, ask again, Henry asks to see a card');
{
  const h = harness({ autoBuyCapMinor: 50_000 });
  await say(h, 'h_dean', RAZZMATAZZ_ASK);
  out.push(`  => ${state(h)}`);
  await say(h, 'h_dean', RAZZMATAZZ_ASK);
  await say(h, 'h_henry', '@trav who owes what?');
  await say(h, 'h_chase', "@trav show me crowley's card charges");
  out.push(`  => ${state(h)}`);
}

const dest = process.env['QA_OUT'] ?? join(tmpdir(), 'qa4');
mkdirSync(dest, { recursive: true });
writeFileSync(join(dest, 'collide.txt'), out.join('\n') + '\n');
console.log(`wrote ${join(dest, 'collide.txt')} (${String(out.length)} lines)`);
process.exit(0);
