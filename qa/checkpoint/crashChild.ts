/**
 * Child process for the hard-kill test (journey C7): the real server on a live
 * BlueBubbles line, SQLite on disk, scripted model with a configurable delay.
 * Env: QA_BB_ORIGIN, QA_DIR, QA_DELAY_MS, QA_PORT_FILE.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createSimulatedClock,
  createDeterministicIdGenerator,
} from '../../packages/core/src/index.ts';
import { resolveServerConfig } from '../../apps/server/src/config.ts';
import { createLogger } from '../../apps/server/src/log.ts';
import { parseGroupsFile } from '../../apps/server/src/provision.ts';
import { createTravServer } from '../../apps/server/src/server.ts';
import { FAKE_KEY, LINE, PASSWORD, SECRET, scriptedModel } from './lib.ts';
import { LISBON_GROUPS } from './journeyA.ts';

const dir = process.env['QA_DIR']!;
const clock = createSimulatedClock('2026-12-18T15:00:00Z');
const model = scriptedModel(clock, join(dir, 'state'));
model.chatDelayMs = Number(process.env['QA_DELAY_MS'] ?? '0');
model.chat.push(
  {
    when: /coffee/i,
    text: [
      '[map: Hello Kristof, Rua do Poço dos Negros]',
      'hello kristof: tiny specialty coffee bar',
      '[map: Copenhagen Coffee Lab, Príncipe Real]',
      'copenhagen coffee lab: big tables',
    ].join('\n'),
  },
  {
    when: /cake/i,
    text: [
      'three near rossio:',
      '[map: Confeitaria Nacional, Praça da Figueira]',
      'confeitaria nacional: since 1829',
      '[map: Pastelaria Suíça, Rossio]',
      'suíça: big terrace',
      '[map: Casa Brasileira, Rua Augusta]',
      'casa brasileira: open late',
    ].join('\n'),
  },
  { when: /hello/i, text: 'hey, here' },
);
const server = createTravServer({
  config: {
    ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
    sqlitePath: join(dir, '.trav', 'trav.sqlite'),
  },
  env: {
    TRAV_STATE_DIR: join(dir, 'state'),
    TRAV_RELAY_VENDOR: 'bluebubbles',
    TRAV_RELAY_LIVE: '1',
    TRAV_RELAY_API_KEY: PASSWORD,
    TRAV_RELAY_WEBHOOK_SECRET: SECRET,
    TRAV_RELAY_LINE: LINE,
    TRAV_BLUEBUBBLES_URL: process.env['QA_BB_ORIGIN']!,
    TRAV_BLUEBUBBLES_PRIVATE_API: '',
    TRAV_BOOKINGS: 'off',
    TRAV_FX: '',
    TRAV_WEB_SEARCH: 'on',
    TRAV_ANTHROPIC_API_KEY: FAKE_KEY,
  },
  clock,
  ids: createDeterministicIdGenerator(`qacrash${String(process.pid)}`),
  log: createLogger({ clock, write: (l) => process.stdout.write(`${l}\n`) }),
  groups: parseGroupsFile(LISBON_GROUPS),
  model,
  attachmentsDir: join(dir, 'attachments'), // QA checkpoint: never the repo's .trav/
  timers: false,
  sleep: async () => undefined,
  voice: 'log',
});
const { port } = await server.listen();
setInterval(() => void server.tick(), 50);
writeFileSync(process.env['QA_PORT_FILE']!, String(port));
