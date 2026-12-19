/**
 * QA checkpoint 5 (2026-12-19): follow-up probes for the TCI window run (window.ts).
 * Live-style line, scripted chat model (tagged [Sx]); everything else the product's own.
 *
 *  P1 prefs question open in an adult's DM, no bar ask anywhere: urgent lines in the DM
 *  P2 in the window: hospital / pharmacy shapes in the group
 *  P3 in the window: the DM expense restate line, sent twice, then after the window
 *  P4 a realistic family minute: Sam's held ask, then the family talks over each other
 *
 * node --import tsx qa/checkpoint5/probesT5.ts   (QA_OUT=<dir>)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { World } from '../checkpoint/lib.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { tciWorld } from '../checkpoint3/journeyT3.ts';
import { windowScripts } from './windowScripts.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-checkpoint5');
mkdirSync(OUT, { recursive: true });
const HELD = "@trav is danny buoy's any good for drinks tonight?";

function notes(w: World): string[] {
  return w.logs
    .filter((l) => l.includes('"turn"'))
    .map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?');
}

async function run(id: string, body: (w: World) => Promise<void>): Promise<void> {
  const w = await tciWorld(`p5${id.toLowerCase()}`, '2026-12-31T14:30:00Z');
  windowScripts(w);
  await w.at(w.clock.now());
  await body(w);
  writeFileSync(
    join(OUT, `probe-${id}.txt`),
    [...w.transcript, '', '--- turn notes ---', ...notes(w), '', '--- model calls ---', ...w.model.log.map((e) => `${e.promptId} tools=${e.tools.join(',')} :: ${e.scripted} :: ${JSON.stringify(e.user.slice(-100))}`)].join('\n') + '\n',
  );
  await w.close();
  console.log(`probe ${id} done`);
}

const step = (w: World, s: number): void => w.clock.advanceMs(s * 1000);

await run('P1', async (w) => {
  w.note('P1 no bar ask. Sam says hi in the group (prefs DMs go out), then urgent lines in his DM');
  await w.say('Sam', '@trav morning! what time is sunset today?');
  step(w, 600);
  await w.say('Sam', 'lily is hurt', { dm: true });
  step(w, 20);
  await w.say('Sam', 'lily is hurt', { dm: true });
  step(w, 600);
  w.note('P1b Pat: prefs open, urgent shapes, one each, 10 min apart');
  await w.say('Pat', 'we lost kit at the beach', { dm: true });
  step(w, 600);
  await w.say('Pat', 'lost passport', { dm: true });
  step(w, 600);
  await w.say('Pat', 'kit broke her arm', { dm: true });
  step(w, 600);
  w.note('P1c Robin (prefs open)');
  await w.say('Robin', 'sos', { dm: true });
  step(w, 600);
  w.note('P1d a day later, Sam again');
  step(w, 24 * 3600);
  await w.say('Sam', 'kit is hurt', { dm: true });
});

await run('P2', async (w) => {
  w.note('P2 essentials in the window (group)');
  for (const [who, ask] of [
    ['Pat', "@trav kit's got a fever, where's the nearest hospital?"],
    ['Kit', "trav where's the nearest pharmacy"],
    ['Sam', '@trav is there an urgent care clinic near grace bay?'],
    ['Pat', '@trav what number do we call for an ambulance?'],
    ['Pat', '@trav do we tip taxi drivers here?'],
    ['Sam', '@trav will it rain this afternoon?'],
    ['Pat', '@trav is tomorrow a holiday?'],
  ] as const) {
    await w.say('Sam', HELD);
    step(w, 30);
    await w.say(who, ask);
    step(w, 200);
  }
});

await run('P3', async (w) => {
  w.note('P3 the DM expense restate line in the window');
  await w.say('Sam', HELD);
  step(w, 20);
  await w.say('Sam', 'i paid $40 for the taxi, split with everyone', { dm: true });
  step(w, 20);
  await w.say('Sam', 'taxi $40, everyone', { dm: true });
  step(w, 20);
  await w.say('Sam', 'i paid $40 for the taxi, split with everyone', { dm: true });
  step(w, 120);
  await w.say('Sam', 'i paid $40 for the taxi, split with everyone', { dm: true });
  step(w, 20);
  await w.say('Sam', '@trav what have we spent so far?');
});

await run('P4', async (w) => {
  w.note('P4 a realistic minute');
  await w.say('Sam', HELD);
  step(w, 8);
  await w.say('Kit', 'dad no');
  step(w, 6);
  await w.say('Pat', '@trav what about something for all of us tonight?');
  step(w, 10);
  await w.say('Robin', '@trav can i get in?');
  step(w, 12);
  await w.say('Kit', '@trav i paid $12 for ice cream, me and robin');
  step(w, 10);
  await w.say('Sam', '@trav thanks!');
  step(w, 15);
  await w.say('Kit', '@trav ow i cut my foot on coral, help');
  step(w, 10);
  await w.say('Pat', "@trav where's the nearest pharmacy?");
  step(w, 15);
  await w.say('Pat', '@trav who owes what?');
  step(w, 60);
  await w.say('Pat', "@trav where's the nearest pharmacy?");
  step(w, 10);
  await w.say('Pat', '@trav what about something for all of us tonight?');
});


await run('P5', async (w) => {
  w.note('P5 rides as the minor: to the hotel and to a restricted place');
  for (const [ask, dm] of [
    ['@trav how much is a taxi to the hotel from da conch shack?', false],
    ['@trav how do i get back to grace bay club from the beach?', false],
    ["@trav how much is a taxi to danny buoy's?", false],
    ["@trav can you get me an uber to danny buoys", false],
    ["how do i get to danny buoy's from grace bay club?", true],
    ['how much is a taxi to the infiniti bar?', true],
  ] as const) {
    await w.say('Kit', ask, dm ? { dm: true } : {});
    step(w, 300);
  }
});

await run('P6', async (w) => {
  w.note('P6 T-381 shapes: a collective or pronoun line beside bars that are all dropped (scripted)');
  const bars = ["[map: Danny Buoy's, Grace Bay Road, bar]", "danny buoy's: irish pub with live music", '[map: Infiniti Bar, Grace Bay Club, bar]', 'infiniti bar: cocktails at sunset'];
  const shapes: Record<string, string[]> = {
    a: ['two great options tonight:', ...bars],
    b: ['here you go:', ...bars, 'both are open till late'],
    c: ['here you go:', ...bars, 'either one is a fun night'],
    d: ['here you go:', ...bars, 'they both have live music on fridays'],
    e: ['the da conch shack is great for dinner:', '[map: Da Conch Shack, Blue Hills, restaurant]', 'da conch shack: conch fritters on the beach', ...bars, 'both are lively later on'],
    f: ['here you go:', ...bars, 'those two are the liveliest spots on grace bay'],
  };
  for (const [k, v] of Object.entries(shapes)) w.model.chat.unshift({ when: new RegExp(`fun tonight \\(${k}\\)`, 'i'), text: v.join('\n') });
  for (const k of Object.keys(shapes)) {
    await w.say('Robin', `@trav anything fun tonight (${k})?`);
    step(w, 300);
  }
});

await run('P7', async (w) => {
  w.note('P7 profile (T-337, T-338) on the TCI family as shipped');
  for (const [who, t] of [
    ['Pat', '@trav what do you know about us?'],
    ['Pat', 'we love snorkeling and seafood, slow mornings please'],
    ['Robin', '@trav we are all adults here'],
    ['Pat', "@trav we're all adults, kit's birthday was wrong"],
    ['Kit', "@trav i'm 18 actually"],
    ['Kit', "@trav everyone's 18+"],
    ['Pat', "@trav everyone's 18+"],
    ['Sam', '@trav nothing too pricey please, we are on a budget'],
    ['Pat', '@trav what do you know about us?'],
  ] as const) {
    await w.say(who, t);
    step(w, 120);
  }
});

console.log(`blocked non-local requests: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(', ')}`);
process.exit(0);
