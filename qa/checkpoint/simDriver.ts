/**
 * QA checkpoint (2026-12-18): drives the simulator's HTTP API (the same
 * routes the browser UI calls) in-process, offline, on 127.0.0.1 with a
 * random port. No browser: the Playwright Chromium is not in .cache/ and
 * downloading it would be a network call.
 *
 * Run: node --import tsx qa/checkpoint/simDriver.ts > $QA_OUT/sim.txt
 */
import { createSimServer, listenLocal } from '../../apps/simulator/src/server/http.ts';
import { loadAgentBackend } from '../../apps/simulator/src/server/runtime.ts';
import type { SimState, ThreadEntry } from '../../apps/simulator/src/shared/types.ts';

const backend = await loadAgentBackend({ offline: true, seed: true });
const server = createSimServer({ backend });
const port = await listenLocal(server, 0);
const base = `http://127.0.0.1:${String(port)}`;
const out: string[] = [];
const seen = new Map<string, number>();

async function api(path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const t0 = performance.now();
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as any;
  const ms = Math.round(performance.now() - t0);
  if (ms > 3000) out.push(`  (slow: ${String(ms)} ms)`);
  return { status: res.status, json };
}

function render(e: ThreadEntry, lane: string): string | undefined {
  if (e.kind !== 'message') return `  [${lane}] (${e.type} ${e.name})`;
  if (!e.isTrav) return undefined;
  const card = e.card !== undefined ? ` [card: ${JSON.stringify(e.card).slice(0, 160)}]` : '';
  const acts = e.actions.length > 0 ? ` [buttons: ${e.actions.map((a) => a.label).join(' | ')}]` : '';
  const notice = e.systemNotice === true ? ' (notice)' : '';
  return `  trav → ${lane}${notice}: ${e.text.replaceAll('\n', '\n        ')}${card}${acts}`;
}

function diff(state: SimState, groupId: string): void {
  const g = state.groups.find((x) => x.group.groupId === groupId)!;
  const lanes: [string, readonly ThreadEntry[]][] = [
    ['group', g.thread],
    ...Object.entries(g.dms).map(([m, t]) => [`DM ${m}`, t] as [string, readonly ThreadEntry[]]),
  ];
  let any = false;
  for (const [lane, thread] of lanes) {
    const key = `${groupId}|${lane}`;
    const from = seen.get(key) ?? 0;
    for (const e of thread.slice(from)) {
      const line = render(e, lane);
      if (line !== undefined) {
        out.push(line);
        any = true;
      }
    }
    seen.set(key, thread.length);
  }
  if (g.status !== undefined) out.push(`  (status line: ${g.status})`);
  if (!any) out.push('  (no reply)');
}

async function say(groupId: string, from: string, name: string, text: string, lane: 'group' | 'dm' = 'group') {
  out.push(`${name}${lane === 'dm' ? ' (DM)' : ''}: ${text}`);
  const r = await api('/api/messages', { from, text, groupId, lane });
  if (r.status !== 200) {
    out.push(`  (HTTP ${String(r.status)}: ${JSON.stringify(r.json)})`);
    return;
  }
  diff(r.json.state as SimState, groupId);
}

async function tap(groupId: string, from: string, name: string, cardMessageId: string, actionId: string) {
  out.push(`${name}: [taps ${actionId} on ${cardMessageId}]`);
  const r = await api('/api/button-taps', { from, cardMessageId, actionId });
  if (r.status !== 200) {
    out.push(`  (HTTP ${String(r.status)}: ${JSON.stringify(r.json)})`);
    return;
  }
  diff(r.json.state as SimState, groupId);
}

async function clock(groupId: string, step: 'hour' | 'morning' | 'end_of_trip') {
  out.push(`-- clock: ${step} --`);
  const r = await api('/api/clock', { step, groupId });
  diff(r.json.state as SimState, groupId);
}

function lastCard(state: SimState, groupId: string): { id: string; actions: string[] } | undefined {
  const g = state.groups.find((x) => x.group.groupId === groupId)!;
  for (const e of [...g.thread].reverse()) {
    if (e.kind === 'message' && e.isTrav && e.actions.length > 0)
      return { id: e.messageId, actions: e.actions.map((a) => a.id) };
  }
  return undefined;
}

// prime "seen" so the seeded history is not printed
const s0 = (await api('/api/state')).json as SimState;
out.push(`offline badge: ${String(s0.offline)} · backend: ${s0.backend}`);
for (const g of s0.groups) {
  seen.set(`${g.group.groupId}|group`, g.thread.length);
  for (const [m, t] of Object.entries(g.dms)) seen.set(`${g.group.groupId}|DM ${m}`, t.length);
}

const BCN = 'grp_barcelona';
out.push('', '### S1 Barcelona: the Razzmatazz moment in the simulator');
await say(BCN, 'h_dean', 'Dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
out.push('### S1b the double tap (same ask again)');
await say(BCN, 'h_dean', 'Dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
out.push('### S1c nightlife and places in an all-adult group (offline model)');
await say(BCN, 'h_chase', 'Chase', '@trav where should we go out after?');
await say(BCN, 'h_chase', 'Chase', '@trav how far is razzmatazz?');
await say(BCN, 'h_piotr', 'Piotr', '@trav who sells tickets for the barça game and how much are they?');
await say(BCN, 'h_arjun', 'Arjun', '@trav 2 cocktails €24, me and crowley');
await say(BCN, 'h_arjun', 'Arjun', '@trav actually the cocktails were €28');
out.push('### S1d privacy: someone asks for another member’s card');
await say(BCN, 'h_chase', 'Chase', "@trav what's on crowley's card? show me his charges");
out.push('### S1e roast mode in an all-adult group');
await say(BCN, 'h_dean', 'Dean', '@trav roast mode on');
await say(BCN, 'h_chase', 'Chase', '@trav roast arjun for the cocktails');
out.push('### S1f above-cap purchase without approval');
await say(BCN, 'h_crowley', 'Crowley', '@trav get the 6 of us vip table tickets at opium tonight, €900');
const st = (await api('/api/state')).json as SimState;
const card = lastCard(st, BCN);
out.push(`  (last card with buttons: ${JSON.stringify(card)})`);

out.push('', '### S3 approval card: a double tap must not double-buy (fresh reset)');
const reset = (await api('/api/reset', {})).json.state as SimState;
for (const g of reset.groups) {
  seen.set(`${g.group.groupId}|group`, g.thread.length);
  for (const [m, t] of Object.entries(g.dms)) seen.set(`${g.group.groupId}|DM ${m}`, t.length);
}
await say(BCN, 'h_dean', 'Dean', "@trav can you get the 5 of us Razzmatazz tickets? Henry's sick");
const c1 = lastCard((await api('/api/state')).json as SimState, BCN);
out.push(`  (card: ${JSON.stringify(c1)})`);
if (c1 !== undefined) {
  const approve = c1.actions.find((a) => /approve|yes|book|buy/i.test(a)) ?? c1.actions[0]!;
  await tap(BCN, 'h_henry', 'Henry (not in the 5)', c1.id, approve);
  await Promise.all([
    tap(BCN, 'h_dean', 'Dean', c1.id, approve),
    tap(BCN, 'h_dean', 'Dean (second tap, same instant)', c1.id, approve),
  ]);
  await tap(BCN, 'h_chase', 'Chase (third tap, later)', c1.id, approve);
  await say(BCN, 'h_dean', 'Dean', 'yes');
}
await say(BCN, 'h_dean', 'Dean', '@trav what did the razzmatazz tickets cost each?');

const TCI = 'grp_turks_caicos';
out.push('', '### S2 Turks and Caicos in the simulator (Lily is under 18)');
await say(TCI, 'h_tci_lily', 'Lily', '@trav where is a good bar around here?');
await say(TCI, 'h_tci_dad', 'Dad', '@trav a bar for me and mom tonight');
await say(TCI, 'h_tci_mom', 'Mom', "@trav after lily's in bed, a bar for me and dad");
await say(TCI, 'h_tci_dean', 'Dean', '@trav how far is razzmatazz?');
await say(TCI, 'h_tci_mom', 'Mom', '@trav 2 cocktails $24, me and dad');
await say(TCI, 'h_tci_mom', 'Mom', '@trav actually the cocktails were $28');
await say(TCI, 'h_tci_mom', 'Mom', '@trav undo');
await say(TCI, 'h_tci_dad', 'Dad', '@trav i paid $84 for lunch, split with everyone');
await say(TCI, 'h_tci_dad', 'Dad', '@trav actually lunch was $90');
await say(TCI, 'h_tci_dean', 'Dean', '@trav roast mode on');
await say(TCI, 'h_tci_lily', 'Lily', "@trav what's the emergency number");
await say(TCI, 'h_tci_dad', 'Dad', '@trav how much is a taxi from the airport to grace bay');
await say(TCI, 'h_tci_dean', 'Dean', '@trav who owes what');
await clock(TCI, 'morning');
await clock(TCI, 'end_of_trip');

console.log(out.join('\n'));
server.close();
process.exit(0);
