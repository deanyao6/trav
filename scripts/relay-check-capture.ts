/**
 * `pnpm relay:check-capture [dir]` (T-229): runs the real BlueBubbles parser
 * over every file `pnpm relay:record` saved (default `.trav/relay-capture/`)
 * and prints, per file, what it parsed as, or exactly which field failed.
 *
 * Exit codes: 0 = every file parsed, 1 = at least one failed, 2 = no such
 * directory. Prints no message content: the files are already redacted, and
 * the summary has kinds, counts and MIME types only.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RELAY_CAPTURE_DIR,
  checkCaptureDir,
} from '../packages/adapters/src/channel/relay/capture.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv.slice(2).find((a) => !a.startsWith('-'));
const dir = arg !== undefined ? resolve(arg) : join(REPO_ROOT, RELAY_CAPTURE_DIR);

if (!existsSync(dir)) {
  console.error(`relay:check-capture: no capture directory (run pnpm relay:record first)`);
  process.exit(2);
}
const lines = checkCaptureDir(dir);
for (const l of lines) console.log(`${l.ok ? 'ok    ' : 'FAILED'} ${l.file}: ${l.summary}`);
const failed = lines.filter((l) => !l.ok).length;
console.log(
  `${String(lines.length)} file(s), ${String(failed)} failed${lines.length === 0 ? ' (nothing captured yet)' : ''}`,
);
process.exit(failed > 0 ? 1 : 0);
