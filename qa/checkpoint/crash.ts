/**
 * Journey C7: a HARD kill (SIGKILL, power loss, a crash) of the server
 * process, as launchd's KeepAlive would then restart it:
 *   (a) between a member's ask and Trav's answer,
 *   (b) between place message 1 and 2.
 * Each time BlueBubbles redelivers the webhook after the restart.
 *
 * node --import tsx qa/checkpoint/crash.ts (copy of qa/live-line/crash.ts)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockRelay } from '../../packages/adapters/src/index.ts';
import { startFakeBlueBubblesServer } from '../../packages/adapters/src/testing.ts';
import { createSimulatedClock } from '../../packages/core/src/index.ts';
import { LINE, PASSWORD, SECRET } from './lib.ts';
import { DAD, DEAN, LIS_CHAT } from './journeyA.ts';

const OUT = process.env['QA_OUT'] ?? join(tmpdir(), 'trav-qa-out');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'trav-qa-crash-'));
const clock = createSimulatedClock('2026-12-18T15:00:00Z');
const mirror = createMockRelay({
  vendor: 'bluebubbles',
  clock,
  line: LINE,
  apiKey: PASSWORD,
  webhookSecret: SECRET,
  privateApi: false,
  chats: [{ chatId: LIS_CHAT, participants: [DEAN, DAD] }],
});
const bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
const t: string[] = [];
let cursor = 0;
let child: ChildProcess | undefined;
let port = 0;

async function boot(delayMs: number): Promise<void> {
  const portFile = join(dir, `port-${String(Date.now())}`);
  child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'crashChild.ts')], {
    env: {
      ...process.env,
      QA_BB_ORIGIN: bb.origin,
      QA_DIR: dir,
      QA_DELAY_MS: String(delayMs),
      QA_PORT_FILE: portFile,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 600 && !existsSync(portFile); i += 1) await sleep(50);
  port = Number(readFileSync(portFile, 'utf8'));
  t.push(`=== server process up (model delay ${String(delayMs)} ms) ===`);
}
function kill(): void {
  child?.kill('SIGKILL');
  t.push('=== SIGKILL ===');
}
async function post(hook: { rawBody: string; query?: string }): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${String(port)}/relay/webhook${hook.query ?? ''}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: hook.rawBody,
  });
  return res.status;
}
function show(label: string): void {
  const s = mirror.sends().slice(cursor);
  cursor = mirror.sends().length;
  t.push(`(${label})`);
  for (const x of s)
    t.push(
      `  trav → ${x.chat.kind === 'group' ? 'group' : 'DM'}: ${x.text.replaceAll('\n', '\n        ')}`,
    );
  if (s.length === 0) t.push('  (nothing on any phone)');
}
async function hookFor(text: string, id: string): Promise<{ rawBody: string; query?: string }> {
  return mirror.memberMessage({
    chat: { kind: 'group', chatId: LIS_CHAT },
    from: DEAN,
    text,
    vendorMessageId: id,
  });
}

// prefs out of the way
await boot(0);
await post(await hookFor('@trav prefs: slow mornings', 'CR-000'));
await post(
  await mirror.memberMessage({
    chat: { kind: 'group', chatId: LIS_CHAT },
    from: DAD,
    text: '@trav prefs: fado',
    vendorMessageId: 'CR-001',
  }),
);
await sleep(800);
cursor = mirror.sends().length;

t.push('## C7a SIGKILL between the ask and the answer (model takes 3 s)');
kill();
await boot(3000);
const ask = await hookFor('Trav where can we get good coffee in principe real?', 'CR-002');
t.push(
  `Dean [CR-002]: Trav where can we get good coffee in principe real?   (acked HTTP ${String(await post(ask))})`,
);
await sleep(600);
kill();
show('right after the kill');
await boot(0);
t.push('(BlueBubbles redelivers CR-002 after the restart)');
t.push(`  (acked HTTP ${String(await post(ask))})`);
await sleep(1500);
show('after redelivery');

t.push('## C7b SIGKILL between place message 1 and 2');
let hold = true;
mirror.onSend(async (send) => {
  if (hold && /confeitaria nacional/i.test(send.text)) {
    hold = false;
    await sleep(2000);
  }
});
const cake = await hookFor('Trav cake near rossio?', 'CR-003');
t.push(`Dean [CR-003]: Trav cake near rossio?   (acked HTTP ${String(await post(cake))})`);
for (let i = 0; i < 200 && !mirror.sends().some((s) => /confeitaria/i.test(s.text)); i += 1)
  await sleep(10);
kill();
await sleep(2100);
show('after the kill');
await boot(0);
t.push('(BlueBubbles redelivers CR-003 after the restart)');
t.push(`  (acked HTTP ${String(await post(cake))})`);
await sleep(1500);
show('after redelivery');
const hello = await hookFor('Trav hello?', 'CR-004');
t.push(`Dean [CR-004]: Trav hello?   (acked HTTP ${String(await post(hello))})`);
await sleep(1500);
show('the line still works');
kill();
await bb.close();
writeFileSync(join(OUT, 'journey-C7.txt'), t.join('\n') + '\n');
rmSync(dir, { recursive: true, force: true });
console.log(t.join('\n'));
process.exit(0);
