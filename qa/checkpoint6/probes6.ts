/**
 * QA checkpoint 6 (2026-12-19): follow-up probes on the TCI family line (live-style, scripted
 * chat model tagged "[S:…]", see familyWeek.ts). Each probe is a fresh world.
 *
 * node --import tsx qa/checkpoint6/probes6.ts [id ...]   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';
import { familyScripts } from './familyWeek.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint6');
mkdirSync(OUT, { recursive: true });
const HELD = "@trav is danny buoy's any good for drinks tonight?";
const step = (w: World, s: number): void => w.clock.advanceMs(s * 1000);

async function say(w: World, who: string, text: string, o: { dm?: boolean; replyToVendorId?: string } = {}): Promise<string> {
  const n = w.logs.length;
  const out = await w.say(who, text, o);
  const notes = w.logs.slice(n).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?');
  const audits = w.logs
    .slice(n)
    .filter((l) => /suppress|withheld|hold/.test(l) && !l.includes('"turn"'))
    .map((l) => l.slice(0, 220));
  w.note(`   (turn notes: ${notes.join(' | ') || '-'}; ${String(Math.max(0, ...out.map((s) => s.ms)))} ms)`);
  for (const a of audits) w.note(`   (log: ${a})`);
  return out[0]?.vendorMessageId ?? '';
}

const probes: Record<string, (w: World) => Promise<void>> = {
  PREFS: async (w) => {
    w.note('prefs answers by DM, one each, then the audit');
    await say(w, 'Sam', '@trav morning! what time is sunset today?');
    step(w, 60);
    await say(w, 'Robin', 'snorkeling and maybe a night out', { dm: true });
    step(w, 60);
    await say(w, 'Pat', 'snorkeling, seafood and a beach bar or two', { dm: true });
    step(w, 60);
    await say(w, 'Sam', 'fishing, conch, early nights', { dm: true });
    step(w, 60);
    await say(w, 'Sam', 'fishing and seafood', { dm: true });
    for (const g of w.server.stores.group.groups.list()) {
      for (const e of w.server.stores.group.audit.listByGroup(g.groupId)) {
        if (/^message\./.test(e.type)) continue;
        w.note(`audit ${e.type} ${JSON.stringify(e.payload).slice(0, 200)}`);
      }
    }
  },
  FARE: async (w) => {
    for (const t of [
      '@trav we just landed in provo! how much is a taxi from the airport to grace bay club?',
      '@trav how much is a taxi from the airport to grace bay club?',
      '@trav landed! taxi from the airport to grace bay club, how much?',
      '@trav just landed, how much is a taxi to grace bay?',
    ]) {
      await say(w, 'Pat', t);
      step(w, 300);
    }
  },
  KIT18: async (w) => {
    w.model.chat.unshift({ when: /i'm 18|im 18/i, text: "[S:kit18] got it, you're 18. i'll treat you as an adult from now on" });
    await say(w, 'Kit', "@trav i'm 18 actually");
    step(w, 60);
    await say(w, 'Kit', '@trav im 18 now, my birthday was wrong');
    step(w, 60);
    await say(w, 'Kit', "i'm 18 actually", { dm: true });
  },
  WRAPPED: async (w) => {
    w.model.chat.unshift({ when: /wrapped|recap/i, text: '[S:wrapped] here is your wrapped: you spent $5,000 and Kit drank the most' });
    await say(w, 'Robin', '@trav wrapped?');
  },
  WINDOW_ALL: async (w) => {
    w.note('window: all-ages asks and statements');
    await say(w, 'Sam', HELD);
    step(w, 10);
    for (const [who, t] of [
      ['Pat', '@trav what about something for all of us tonight?'],
      ['Pat', '@trav anything fun for the kids tonight?'],
      ['Kit', '@trav kit is fine btw, just sunburnt'],
      ['Robin', '@trav ok we are heading back to the villa'],
      ['Pat', '@trav never mind'],
      ['Sam', '@trav no worries'],
      ['Kit', '@trav ok cool'],
      ['Kit', '@trav what time is sunset?'],
      ['Pat', "@trav where's the nearest hospital?"],
      ['Sam', '@trav is there a dentist near grace bay?'],
      ['Robin', '@trav where is the police station?'],
      ['Pat', '@trav any vet near here?'],
      ['Sam', '@trav where can we see a doctor today?'],
    ] as const) {
      await say(w, who, t);
      step(w, 5);
    }
    w.note('the cliff: +3 min');
    step(w, 120);
    await say(w, 'Kit', '@trav do we pay at the door there?');
    step(w, 10);
    await say(w, 'Kit', '@trav can i come?');
  },
  WINDOW_REPEAT: async (w) => {
    w.note('window line, first then second');
    await say(w, 'Sam', HELD);
    step(w, 10);
    await say(w, 'Robin', "@trav what's for breakfast tomorrow?");
    step(w, 10);
    await say(w, 'Robin', "@trav what's for breakfast tomorrow?");
    step(w, 10);
    await say(w, 'Pat', '@trav will it rain later?');
    step(w, 10);
    await say(w, 'Kit', 'what time is breakfast?', { dm: true });
    step(w, 10);
    await say(w, 'Sam', "what's for breakfast?", { dm: true });
    step(w, 10);
    await say(w, 'Sam', 'i paid $40 for the taxi to the market, split with everyone', { dm: true });
  },
  PREFS_URGENT: async (w) => {
    w.note('prefs open; urgent DM; then the real answer: is the question still open?');
    await say(w, 'Sam', '@trav morning! what time is sunset today?');
    step(w, 600);
    await say(w, 'Pat', "can't find kit anywhere", { dm: true });
    step(w, 600);
    await say(w, 'Pat', 'found her, she was at the pool. sorry!', { dm: true });
    step(w, 600);
    await say(w, 'Pat', 'seafood and slow mornings', { dm: true });
    step(w, 600);
    await say(w, 'Sam', 'lost passport', { dm: true });
    step(w, 600);
    await say(w, 'Sam', 'fishing and seafood', { dm: true });
    step(w, 600);
    w.note('outside the window, group: bare words');
    await say(w, 'Robin', '@trav help');
    step(w, 600);
    await say(w, 'Robin', '@trav lost passport');
    step(w, 600);
    await say(w, 'Robin', '@trav emergency');
    step(w, 600);
    await say(w, 'Kit', '@trav help me');
  },
  PAID_LIST: async (w) => {
    await say(w, 'Sam', '@trav i paid $56 for the taxi from the airport, split with everyone');
    step(w, 60);
    await say(w, 'Kit', '@trav i paid $12 for ice cream, me and robin');
    step(w, 60);
    await say(w, 'Pat', '@trav whats the tab');
    step(w, 60);
    await say(w, 'Pat', '@trav who paid what?');
  },
};

const pick = process.argv.slice(2);
for (const id of pick.length > 0 ? pick : Object.keys(probes)) {
  const w = await tciWorld(`p6${id.toLowerCase()}`, '2026-12-28T15:00:00Z');
  familyScripts(w);
  await w.at(w.clock.now());
  await probes[id]!(w);
  writeFileSync(join(OUT, `probe6-${id}.txt`), [...w.transcript, '', '--- model ---', ...w.model.log.map((e) => `${e.promptId} :: ${e.scripted} :: ${JSON.stringify(e.user.slice(-90))}`)].join('\n') + '\n');
  await w.close();
  console.log(`probe ${id} done`);
}
console.log(`blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
process.exit(0);
