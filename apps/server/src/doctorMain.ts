/**
 * `pnpm server:doctor [--chats]` (T-228): the Mac mini preflight. Loads the
 * repo's `.env` the way the server does (shell variables win), runs the
 * checks in `doctor.ts`, prints names and pass/fail only, and exits 1 on any
 * fail. `--chats` lists the BlueBubbles server's group chats instead. Sends
 * no message.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chatsFailed,
  doctorFailed,
  formatChats,
  formatChecks,
  listChats,
  runDoctor,
} from './doctor.js';
import { loadServerEnv, repoEnvPath } from './env.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

async function main(): Promise<number> {
  let envFile;
  try {
    envFile = loadServerEnv({ path: repoEnvPath(REPO_ROOT) });
  } catch {
    console.log('FAIL  .env  could not be read (check its permissions)');
    return 1;
  }
  const options = { env: process.env, repoRoot: REPO_ROOT, envFile };
  if (process.argv.includes('--chats')) {
    const list = await listChats(options);
    console.log(formatChats(list));
    return chatsFailed(list) ? 1 : 0;
  }
  const checks = await runDoctor(options);
  console.log(formatChecks(checks));
  return doctorFailed(checks) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    // The error's class only: a message could carry a path.
    console.log(`doctor crashed: ${e instanceof Error ? e.name : typeof e}`);
    process.exit(1);
  },
);
