/**
 * T-229: `apps/server` on a live BlueBubbles line, against a fake BlueBubbles
 * server on a real 127.0.0.1 socket (no Private API, as on Dean's Mac mini).
 *
 * A member's receipt photo arrives as a webhook naming an attachment guid;
 * the server's `resolveInboundMedia` downloads it from the server (password
 * in the query) into `.trav/attachments/`, the receipt reader reads that
 * file, and Trav's card goes back over HTTP by AppleScript. The in-memory
 * media host is never touched, and no log line carries the password.
 * TRAV_OFFLINE=1: the receipt is read from its fixture by image hash.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeBlueBubblesServer, MockRelay } from '@trav/adapters';
import { createMockRelay, startFakeBlueBubblesServer } from '@trav/adapters';
import { BARCELONA_NOW, RECEIPT_FORMAT_TEXT, defaultAttachmentsDir } from '@trav/agent';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { resolveServerConfig } from './config.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PASSWORD = 'bb-server-pw-not-real-7c1e';
const SECRET = 'b7'.repeat(32);
const LINE = 'trav.line@example.com';
const CHAT = 'iMessage;+;chat229000000001';
const ANA = '+12135550111';
const BO = '+12135550112';

const GROUP: ProvisionedGroup = {
  groupId: 'grp_t229',
  name: 'bcn test',
  chatId: CHAT,
  currency: 'EUR',
  members: [
    // Preset preferences: T-230 then never sends these two its one prefs DM,
    // so the sends below are only what the photo caused.
    {
      memberId: 'mem_t_ana',
      name: 'Ana',
      address: ANA,
      birthDate: '1990-01-01',
      role: 'lead',
      preferences: 'slow mornings, seafood',
    },
    {
      memberId: 'mem_t_bo',
      name: 'Bo',
      address: BO,
      birthDate: '1991-02-02',
      preferences: 'old streets, no clubs',
    },
  ],
  trip: {
    tripId: 'trip_t229',
    name: 'bcn test',
    city: 'Barcelona',
    countryCode: 'ES',
    timeZone: 'Europe/Madrid',
    startDate: '2026-03-12',
    endDate: '2026-03-18',
  },
};

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

async function liveServer(): Promise<{
  server: TravServer;
  bb: FakeBlueBubblesServer;
  mirror: MockRelay;
  attachments: string;
  logs: string[];
  port: number;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t229-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  // Inside the receipt reader's root (`<repo>/.trav/attachments/`), its own subdirectory.
  const attachments = join(defaultAttachmentsDir(), `test-${String(process.pid)}-${dir.slice(-6)}`);
  cleanup.push(() => rmSync(attachments, { recursive: true, force: true }));
  const clock = createSimulatedClock(BARCELONA_NOW);
  const mirror = createMockRelay({
    vendor: 'bluebubbles',
    clock,
    line: LINE,
    apiKey: PASSWORD,
    webhookSecret: SECRET,
    privateApi: false,
    chats: [{ chatId: CHAT, participants: [ANA, BO] }],
  });
  const bb = await startFakeBlueBubblesServer({ password: PASSWORD, mock: mirror });
  cleanup.push(() => bb.close());
  const logs: string[] = [];
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(dir, '.trav', 'trav.sqlite'),
    },
    env: {
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: join(dir, 'state'),
      TRAV_RELAY_VENDOR: 'bluebubbles',
      TRAV_RELAY_LIVE: '1',
      TRAV_RELAY_API_KEY: PASSWORD,
      TRAV_RELAY_WEBHOOK_SECRET: SECRET,
      TRAV_RELAY_LINE: LINE,
      TRAV_BLUEBUBBLES_URL: bb.origin,
      TRAV_BLUEBUBBLES_PRIVATE_API: '',
    },
    clock,
    ids: createDeterministicIdGenerator('t229'),
    log: createLogger({ clock, write: (line) => logs.push(line) }),
    groups: [GROUP],
    attachmentsDir: attachments,
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
  });
  cleanup.push(() => server.close());
  const { port } = await server.listen();
  return { server, bb, mirror, attachments, logs, port };
}

async function post(port: number, hook: { rawBody: string; query?: string }): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${String(port)}/relay/webhook${hook.query ?? ''}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: hook.rawBody,
  });
  return res.status;
}

/** The webhook is acked before the download and the turn run: wait (bounded) for what went out. */
async function settle(server: TravServer, done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await server.idle();
    await server.tick();
  }
}

describe('T-229: the server on a live BlueBubbles line (fake server on 127.0.0.1)', () => {
  it('a receipt photo is downloaded into .trav/attachments/, read, and the card goes back by AppleScript', async () => {
    const { server, bb, mirror, attachments, logs, port } = await liveServer();
    expect(server.relayConfig).toMatchObject({
      live: true,
      vendor: 'bluebubbles',
      privateApi: false,
    });
    const hook = await mirror.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: ANA,
      text: '@trav dinner receipt, i paid',
      vendorMessageId: 'PHOTO-T229-1',
      attachments: [
        { kind: 'image', mimeType: 'image/heic', uri: 'IMG_0001.HEIC', fileName: 'IMG_0001.HEIC' },
      ],
    });
    // The server converted the iPhone HEIC on download: what comes back is the receipt's own bytes.
    const bytes = readFileSync(join(REPO, 'fixtures', 'receipts', 'rcpt_bcn_gatblau.png'));
    bb.attachment('at_0_PHOTO-T229-1', { bytes, contentType: 'image/jpeg' });
    expect(await post(port, hook)).toBe(200);
    await settle(server, () => mirror.sends().length > 0);

    // Downloaded with the password, once, saved under a generated name.
    const downloads = bb.hits().filter((h) => h.method === 'GET');
    expect(downloads).toEqual([
      {
        method: 'GET',
        path: '/api/v1/attachment/at_0_PHOTO-T229-1/download',
        params: ['password'],
        passwordOk: true,
        contentType: '',
      },
    ]);
    const saved = readdirSync(attachments);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^bb-[0-9a-z]+-[0-9a-f]{16}\.png$/);
    expect(readFileSync(join(attachments, saved[0]!))).toEqual(bytes);

    // The card went back to the group as plain text by AppleScript, no thread.
    const sends = mirror.sends();
    expect(sends).toHaveLength(1);
    expect(sends[0]!.chat).toEqual({ kind: 'group', chatId: CHAT });
    expect(sends[0]!.text.split('\n')[0]).toBe('read it: Taverna del Gat Blau, €184 on Ana');
    expect(mirror.requests()[0]!.body).toMatchObject({ method: 'apple-script' });
    expect(mirror.requests()[0]!.body).not.toHaveProperty('selectedMessageGuid');
    // The in-memory media host (the fake relay's) was never used on the live line.
    expect(server.mock.media.size()).toBe(0);
    expect(server.mock.requests()).toEqual([]);
    // Logs: the download is a content-free diagnostic; no password, line or number anywhere.
    expect(logs.some((l) => l.includes('"type":"attachment_saved"'))).toBe(true);
    for (const l of logs) {
      for (const leak of [PASSWORD, SECRET, LINE, ANA, 'IMG_0001']) expect(l).not.toContain(leak);
    }
  }, 30_000);

  it('a HEIC the server did not convert gets one honest line to the poster; nothing is saved', async () => {
    const { server, bb, mirror, attachments, port } = await liveServer();
    const hook = await mirror.memberMessage({
      chat: { kind: 'group', chatId: CHAT },
      from: BO,
      text: '@trav',
      vendorMessageId: 'PHOTO-T229-2',
      attachments: [{ kind: 'image', mimeType: 'image/heic', uri: 'IMG_0002.HEIC' }],
    });
    bb.attachment('at_0_PHOTO-T229-2', {
      bytes: Buffer.concat([
        Buffer.from([0, 0, 0, 0x18]),
        Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'),
        Buffer.alloc(64),
      ]),
      contentType: 'image/heic',
    });
    expect(await post(port, hook)).toBe(200);
    await settle(server, () => mirror.sends().length > 0);
    const sends = mirror.sends();
    expect(sends).toHaveLength(1);
    expect(sends[0]!.chat).toEqual({ kind: 'dm', address: BO });
    expect(sends[0]!.text).toBe(RECEIPT_FORMAT_TEXT);
    expect(existsSync(attachments) ? readdirSync(attachments) : []).toEqual([]);
  }, 30_000);
});
