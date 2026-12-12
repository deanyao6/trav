/**
 * `pnpm relay:record` (T-229): run on the relay Mac **instead of** Trav, to
 * capture what the real BlueBubbles server sends.
 *
 *   pnpm relay:record                 # record webhooks until Ctrl-C
 *   pnpm relay:record --server-info   # also save the read-only GET /api/v1/server/info reply
 *
 * Listens on 127.0.0.1:<TRAV_RELAY_PORT, default 5181>/relay/webhook with the
 * same `?token=<TRAV_RELAY_WEBHOOK_SECRET>` check as Trav, so the webhook
 * already registered in BlueBubbles works unchanged. Each delivery is saved,
 * with phone numbers, emails, names and message text replaced by same-shape
 * placeholders, to `.trav/relay-capture/` (gitignored). Nothing is sent to
 * anyone and nothing is answered but `200`. Then run `pnpm relay:check-capture`.
 *
 * Env (read from the shell, never printed): TRAV_RELAY_WEBHOOK_SECRET
 * (required), TRAV_RELAY_PORT; for --server-info also TRAV_BLUEBUBBLES_URL and
 * TRAV_RELAY_API_KEY (the server password).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import {
  RELAY_CAPTURE_DIR,
  SERVER_INFO_FILE,
  SERVER_INFO_MAX_BYTES,
  createCaptureRedactor,
  fetchServerInfo,
} from '../packages/adapters/src/channel/relay/capture.js';
import { createLiveGet } from '../packages/adapters/src/channel/relay/config.js';
import {
  DEFAULT_RELAY_PORT,
  DEFAULT_WEBHOOK_PATH,
  createCaptureRecorderHandler,
  listenRelayWebhook,
} from '../packages/adapters/src/channel/relay/http.js';
import { blueBubblesServerOrigin } from '../packages/adapters/src/channel/relay/vendors/bluebubbles.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(REPO_ROOT, RELAY_CAPTURE_DIR);

function fail(why: string): never {
  console.error(`relay:record: ${why}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const env = process.env;
  const secret = (env['TRAV_RELAY_WEBHOOK_SECRET'] ?? '').trim();
  const portRaw = (env['TRAV_RELAY_PORT'] ?? '').trim();
  const port = /^\d{2,5}$/.test(portRaw) ? Number(portRaw) : DEFAULT_RELAY_PORT;
  const redactor = createCaptureRedactor();

  if (process.argv.includes('--server-info')) {
    const raw = (env['TRAV_BLUEBUBBLES_URL'] ?? '').trim();
    const password = (env['TRAV_RELAY_API_KEY'] ?? '').trim();
    if (raw === '' || password === '') {
      fail('--server-info needs TRAV_BLUEBUBBLES_URL and TRAV_RELAY_API_KEY');
    }
    let origin: string;
    try {
      origin = blueBubblesServerOrigin(raw);
    } catch (e) {
      fail(e instanceof Error ? e.message : 'TRAV_BLUEBUBBLES_URL is invalid');
    }
    const get = createLiveGet({
      origin,
      maxBytes: SERVER_INFO_MAX_BYTES,
      allowLoopbackHttp: true,
    });
    const info = await fetchServerInfo({ serverUrl: origin, password, get });
    if (info.ok) {
      mkdirSync(DIR, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(DIR, SERVER_INFO_FILE),
        `${JSON.stringify(redactor.redact(info.body), null, 2)}\n`,
        { mode: 0o600 },
      );
      console.log(`saved ${SERVER_INFO_FILE}`);
    } else {
      console.log(`server info: ${info.why} (continuing with webhooks)`);
    }
  }

  let handler: ReturnType<typeof createCaptureRecorderHandler>;
  try {
    handler = createCaptureRecorderHandler({
      secret,
      dir: DIR,
      // A CLI, not domain code: file names use the wall clock.
      nowMs: () => Date.now(),
      redactor,
      onSaved: (file) => console.log(`saved ${file}`),
      onSkipped: (type) => console.log(`not recorded: ${type} (never saved)`),
      onRefused: (status, why) => console.log(`refused ${String(status)}: ${why}`),
    });
  } catch (e) {
    fail(e instanceof Error ? e.message : 'bad configuration');
  }
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  const bound = await listenRelayWebhook(server, port);
  console.log(
    `recording BlueBubbles webhooks on http://127.0.0.1:${String(bound)}${DEFAULT_WEBHOOK_PATH} (token required) into ${RELAY_CAPTURE_DIR}/. Ctrl-C to stop.`,
  );
  const stop = (): void => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: unknown) => {
  // The class only: a message could carry a value.
  fail(e instanceof Error ? e.name : 'error');
});
