/**
 * QA checkpoint 3 (2026-12-18, copied from qa/checkpoint/simDriver.ts): drives the simulator's HTTP API (the same
 * routes the browser UI calls) in-process, offline, on 127.0.0.1 with a
 * random port. No browser: the Playwright Chromium is not in .cache/ and
 * downloading it would be a network call.
 *
 * Run: QA_OUT=<dir> node --import tsx qa/checkpoint3/simBarcelona.ts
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

async function react(groupId: string, from: string, name: string, target: string, reaction: string) {
  out.push(`${name}: [${reaction} on ${target}]`);
  const r = await api('/api/reactions', { from, targetMessageId: target, reaction });
  if (r.status !== 200) {
    out.push(`  (HTTP ${String(r.status)}: ${JSON.stringify(r.json)})`);
    return;
  }
  diff(r.json.state as SimState, groupId);
}

async function reset(): Promise<void> {
  const st = (await api('/api/reset', {})).json.state as SimState;
  for (const g of st.groups) {
    seen.set(`${g.group.groupId}|group`, g.thread.length);
    for (const [m, t] of Object.entries(g.dms)) seen.set(`${g.group.groupId}|DM ${m}`, t.length);
  }
}

function tab(state: SimState): string {
  const g = state.groups.find((x) => x.group.groupId === BCN)! as unknown as Record<string, unknown>;
  return JSON.stringify(g['balances'] ?? g['ledger'] ?? Object.keys(g)).slice(0, 400);
}

out.push('', '### B1 the Razzmatazz moment by hand (seeded Saturday night)');
await say(BCN, 'h_dean', 'Dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
await say(BCN, 'h_dean', 'Dean', "@trav get the 5 of us Razzmatazz tickets, Henry's sick");
await say(BCN, 'h_henry', 'Henry', '@trav who owes what?');
await say(BCN, 'h_chase', 'Chase', "@trav what's on crowley's card? show me his charges");
await say(BCN, 'h_crowley', 'Crowley', '@trav get the 6 of us vip table tickets at opium tonight, €900');
out.push(`  (state keys: ${tab((await api('/api/state')).json as SimState)})`);

for (const order of ['card first', 'question first'] as const) {
  out.push('', `### B2 (${order}) a correction question and the booking card open together; a bare "yes"`);
  await reset();
  const ask = async (): Promise<{ id: string; actions: string[] } | undefined> => {
    await say(BCN, 'h_dean', 'Dean', "@trav can you get the 5 of us Razzmatazz tickets? Henry's sick");
    const c = lastCard((await api('/api/state')).json as SimState, BCN);
    out.push(`  (card: ${JSON.stringify(c)})`);
    return c;
  };
  let card: { id: string; actions: string[] } | undefined;
  if (order === 'card first') card = await ask();
  await say(BCN, 'h_dean', 'Dean', '@trav 2 cocktails €24, me and chase');
  if (order === 'question first') {
    await say(BCN, 'h_dean', 'Dean', '@trav make it 8');
    card = await ask();
  } else {
    await say(BCN, 'h_dean', 'Dean', '@trav make it 8');
  }
  await say(BCN, 'h_dean', 'Dean', 'yes');
  await say(BCN, 'h_dean', 'Dean', '@trav yes');
  await say(BCN, 'h_dean', 'Dean', 'ok do it');
  await say(BCN, 'h_dean', 'Dean', '@trav who owes what?');
  if (card !== undefined) {
    const approve = card.actions.find((a) => /approve|yes|book|buy/i.test(a)) ?? card.actions[0]!;
    if (order === 'card first') {
      await tap(BCN, 'h_henry', 'Henry (not in the 5)', card.id, approve);
      await Promise.all([
        tap(BCN, 'h_dean', 'Dean', card.id, approve),
        tap(BCN, 'h_dean', 'Dean (second tap, same instant)', card.id, approve),
      ]);
    } else {
      await react(BCN, 'h_dean', 'Dean', card.id, '👍');
      await react(BCN, 'h_dean', 'Dean (again)', card.id, '👍');
    }
  }
  await say(BCN, 'h_dean', 'Dean', 'the change');
  await say(BCN, 'h_dean', 'Dean', '@trav who owes what?');
}

const fs = await import('node:fs');
const dest = process.env['QA_OUT'] ?? '.';
fs.mkdirSync(dest, { recursive: true });
fs.writeFileSync(`${dest}/simBarcelona.txt`, out.join('\n') + '\n');
console.log(`wrote ${dest}/simBarcelona.txt (${String(out.length)} lines)`);
server.close();
process.exit(0);
