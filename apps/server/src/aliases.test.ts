/**
 * T-231: one member, several handles.
 *
 * Dad is provisioned by phone and also texts from his Apple ID email. With
 * the email listed in `members[].addresses` he is one member whichever handle
 * his device used: no setup DM, no newcomer row, no "left" when the relay's
 * roster shows the email instead of the phone, and his DMs go to the handle
 * he last spoke from. With the email not listed he is a newcomer (by design,
 * documented in docs/MACMINI.md §8), and `pnpm server:doctor --chats` flags
 * the unlisted handle before that can happen.
 *
 * Over the fake relay, TRAV_OFFLINE=1; both vendor shapes: Photon posts
 * membership webhooks, Sendblue reports the roster on each group message.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MockRelay, RelayVendorId, SignedWebhook } from '@trav/adapters';
import { createMemoryMediaHost, createMockRelay } from '@trav/adapters';
import { BARCELONA_NOW, onboarding, prefs } from '@trav/agent';
import type { SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock } from '@trav/core';
import { resolveServerConfig } from './config.js';
import { chatIssues, formatChats } from './doctor.js';
import { createLogger } from './log.js';
import type { ProvisionedGroup } from './provision.js';
import { parseGroupsFile } from './provision.js';
import { ROSTER_NAMESPACE } from './relayState.js';
import type { TravServer } from './server.js';
import { createTravServer } from './server.js';

const CHAT = 'iMessage;+;chat777000111';
const DEAN = '+12135550121';
const DAD_PHONE = '+12135550122';
const DAD_EMAIL = 'dad.lisbon@example.com';
const DAD_EMAIL_2 = 'dad.old.id@example.com';

function groupsFile(dad: Record<string, unknown>): ProvisionedGroup[] {
  return parseGroupsFile({
    groups: [
      {
        groupId: 'grp_lisbon',
        name: 'lisbon',
        chatId: CHAT,
        currency: 'EUR',
        members: [
          // File side normalization: spaces, dashes and parentheses go.
          { memberId: 'mem_dean', name: 'Dean', address: '+1 (213) 555-0121', role: 'lead' },
          { memberId: 'mem_dad', name: 'Dad', birthDate: '1960-08-09', ...dad },
        ],
        trip: {
          tripId: 'trip_lisbon',
          name: 'lisbon',
          city: 'Lisbon',
          countryCode: 'PT',
          timeZone: 'Europe/Lisbon',
          startDate: '2026-03-12',
          endDate: '2026-03-18',
        },
      },
    ],
  });
}

const WITH_ALIASES = { addresses: [DAD_PHONE, 'Dad.Lisbon@Example.com', DAD_EMAIL_2] };
const PHONE_ONLY = { address: DAD_PHONE };

interface World {
  readonly dir: string;
  readonly clock: SimulatedClock;
  readonly logs: string[];
  readonly vendor: RelayVendorId;
  mock?: MockRelay;
}

const dirs: string[] = [];
const servers: TravServer[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world(vendor: RelayVendorId = 'photon'): World {
  const dir = mkdtempSync(join(tmpdir(), 'trav-t231-'));
  dirs.push(dir);
  return { dir, clock: createSimulatedClock(BARCELONA_NOW), logs: [], vendor };
}

function boot(w: World, life: string, groups: readonly ProvisionedGroup[]): TravServer {
  const server = createTravServer({
    config: {
      ...resolveServerConfig({ TRAV_RELAY_PORT: '0' }),
      sqlitePath: join(w.dir, '.trav', 'trav.sqlite'),
    },
    env: {
      TRAV_OFFLINE: '1',
      TRAV_STATE_DIR: join(w.dir, 'state'),
      TRAV_RELAY_VENDOR: w.vendor,
    },
    clock: w.clock,
    ids: createDeterministicIdGenerator(life),
    log: createLogger({ clock: w.clock, write: (line) => w.logs.push(line) }),
    mockRelay: (chats) => {
      w.mock ??= createMockRelay({
        vendor: w.vendor,
        clock: w.clock,
        chats,
        media: createMemoryMediaHost(),
      });
      return w.mock;
    },
    timers: false,
    sleep: async () => undefined,
    voice: 'strict',
    groups,
  });
  servers.push(server);
  return server;
}

async function deliver(s: TravServer, hook: SignedWebhook | Promise<SignedWebhook> | undefined) {
  if (hook === undefined) return;
  await (
    await s.relay.handleWebhook(await hook)
  ).delivered;
  await s.idle();
  await s.paced.tick();
}

const inGroup = (mock: MockRelay, from: string, text: string) =>
  mock.memberMessage({ chat: { kind: 'group', chatId: CHAT }, from, text });
const inDm = (mock: MockRelay, from: string, text: string) =>
  mock.memberMessage({ chat: { kind: 'dm', address: from }, from, text });

const dmsTo = (mock: MockRelay, address: string): string[] =>
  mock
    .sends()
    .filter((s) => s.chat.kind === 'dm' && s.chat.address === address)
    .map((s) => s.text);

const setupDms = (mock: MockRelay): number =>
  mock.sends().filter((s) => s.chat.kind === 'dm' && s.text.includes(onboarding.READS_GROUP_LINE))
    .length;

describe('T-231: Dad provisioned by phone speaks from his Apple ID email (listed as an alias)', () => {
  for (const vendor of ['photon', 'sendblue'] as const) {
    it(`${vendor}: same member, no setup DM, no "left"; DMs go to the handle he last used`, async () => {
      const w = world(vendor);
      const server = boot(w, 'a', groupsFile(WITH_ALIASES));
      const mock = w.mock!;
      const members = () => server.stores.group.members.listByGroup('grp_lisbon');
      // One member row per person; the stored id is the first address, normalized.
      expect(members().map((m) => [m.memberId, m.senderId])).toEqual([
        ['mem_dean', DEAN],
        ['mem_dad', DAD_PHONE],
      ]);

      await deliver(server, inGroup(mock, DAD_EMAIL, '@trav hi'));
      expect(members()).toHaveLength(2);
      expect(server.stores.group.members.getBySenderId('grp_lisbon', DAD_EMAIL)).toBeUndefined();
      expect(setupDms(mock)).toBe(0);
      // Answered as a member, in the group.
      expect(mock.sends().some((s) => s.chat.kind === 'group')).toBe(true);
      // T-230's prefs question went to the handle Dad just used, not the phone.
      expect(dmsTo(mock, DAD_EMAIL)).toContain(prefs.prefsAskText('lisbon'));
      expect(dmsTo(mock, DAD_PHONE)).toEqual([]);

      // His DM from the email is answered at the email.
      let n = mock.sends().length;
      await deliver(server, inDm(mock, DAD_EMAIL, 'what do i owe?'));
      const dmReplies = mock.sends().slice(n);
      expect(dmReplies.length).toBeGreaterThan(0);
      for (const s of dmReplies) expect(s.chat).toEqual({ kind: 'dm', address: DAD_EMAIL });

      // The relay's roster loses the phone (his iPhone now reports the email):
      // never "left" while another of his handles is in the chat.
      const left = mock.memberLeft({ chatId: CHAT, address: DAD_PHONE });
      await deliver(server, left);
      if (left === undefined) await deliver(server, inGroup(mock, DEAN, 'ok who is hungry'));
      const dad = server.stores.group.members.get('mem_dad')!;
      expect(dad.active).toBe(true);
      expect(dad.leftAt).toBeUndefined();
      expect(w.logs.some((l) => l.includes('"reason":"alias_still_in"'))).toBe(true);

      // Another of his handles joining is not a newcomer.
      await deliver(server, mock.memberJoined({ chatId: CHAT, address: DAD_EMAIL_2 }));
      await deliver(server, inGroup(mock, DAD_EMAIL_2, 'hi from the ipad'));
      expect(members()).toHaveLength(2);
      expect(setupDms(mock)).toBe(0);

      // Back on the phone: the next DM follows him there.
      await deliver(server, inGroup(mock, DAD_PHONE, 'back on my phone'));
      n = mock.sends().length;
      const r = await server.relay.sendDirect(DAD_PHONE, {
        id: 'msg_t231_probe',
        groupId: 'grp_lisbon',
        to: { kind: 'member', memberId: 'mem_dad' },
        text: 'probe',
      });
      expect(r.ok).toBe(true);
      expect(
        mock
          .sends()
          .slice(n)
          .map((s) => s.chat),
      ).toEqual([{ kind: 'dm', address: DAD_PHONE }]);
      // A DM is only ever to one of his own handles: Dean's id never reaches Dad.
      expect(
        (
          await server.relay.sendDirect(DEAN, {
            id: 'msg_t231_x',
            groupId: 'grp_lisbon',
            to: { kind: 'member', memberId: 'mem_dad' },
            text: 'x',
          })
        ).ok,
      ).toBe(false);
    }, 45_000);
  }

  it('he really leaves only when none of his handles is left in the chat', async () => {
    const w = world('photon');
    const server = boot(w, 'a', groupsFile(WITH_ALIASES));
    const mock = w.mock!;
    await deliver(server, inGroup(mock, DAD_EMAIL, 'hi'));
    await deliver(server, mock.memberLeft({ chatId: CHAT, address: DAD_PHONE }));
    expect(server.stores.group.members.get('mem_dad')!.active).toBe(true);
    await deliver(server, mock.memberLeft({ chatId: CHAT, address: DAD_EMAIL }));
    const dad = server.stores.group.members.get('mem_dad')!;
    expect(dad.active).toBe(false);
    expect(dad.leftAt).toBeDefined();
  }, 30_000);

  it('STOP from the email opts Dad out as one person: no DM to any of his handles', async () => {
    const w = world('photon');
    const server = boot(w, 'a', groupsFile(WITH_ALIASES));
    const mock = w.mock!;
    await deliver(server, inDm(mock, DAD_EMAIL, 'STOP'));
    expect(server.optOuts.has(DAD_PHONE)).toBe(true);
    const before = mock.sends().length;
    await deliver(server, inGroup(mock, DEAN, '@trav hi'));
    const dms = mock
      .sends()
      .slice(before)
      .filter((s) => s.chat.kind === 'dm' && s.chat.address !== DEAN);
    expect(dms).toEqual([]);
  }, 30_000);
});

describe('T-231: the unlisted handle, and adding it later', () => {
  it('not listed: his email is a newcomer (one setup DM to it); the doctor would have flagged it', async () => {
    const w = world('photon');
    const groups = groupsFile(PHONE_ONLY);
    const server = boot(w, 'a', groups);
    const mock = w.mock!;
    await deliver(server, inGroup(mock, DAD_EMAIL, 'hi all'));
    const row = server.stores.group.members.getBySenderId('grp_lisbon', DAD_EMAIL);
    expect(row).toMatchObject({ onboarding: 'pending' });
    expect(setupDms(mock)).toBe(1);
    expect(dmsTo(mock, DAD_EMAIL)).toHaveLength(1);

    // What `pnpm server:doctor --chats` says about this chat beforehand.
    const issues = chatIssues(
      groups,
      new Map([[CHAT, [DEAN, DAD_EMAIL]]]),
      'trav.line@example.com',
    );
    expect(issues).toEqual([
      { kind: 'unknown_participant', groupId: 'grp_lisbon', who: 'da***on@…' },
      { kind: 'member_missing', groupId: 'grp_lisbon', who: 'mem_dad' },
    ]);
    const out = formatChats({ ok: true, chats: [], issues });
    expect(out).toContain('matches no address in the groups file');
    expect(out).toContain('mem_dad is not in the chat');
    expect(out).not.toContain(DAD_EMAIL);
    expect(out).not.toContain(DEAN);
    // Listed: nothing to flag.
    expect(
      chatIssues(groupsFile(WITH_ALIASES), new Map([[CHAT, [DEAN, DAD_EMAIL]]]), undefined),
    ).toEqual([]);
  }, 30_000);

  it('adding the alias to the file takes effect on restart: the half-set-up email row goes, Dad is Dad', async () => {
    const w = world('photon');
    const first = boot(w, 'a', groupsFile(PHONE_ONLY));
    const mock = w.mock!;
    await deliver(first, inGroup(mock, DAD_EMAIL, 'hi all'));
    expect(setupDms(mock)).toBe(1);
    await first.close();

    const second = boot(w, 'b', groupsFile(WITH_ALIASES));
    expect(second.stores.group.members.getBySenderId('grp_lisbon', DAD_EMAIL)).toBeUndefined();
    expect(second.stores.group.members.listByGroup('grp_lisbon')).toHaveLength(2);
    expect(w.logs.some((l) => l.includes('"event":"aliases.merged"'))).toBe(true);
    await deliver(second, inGroup(mock, DAD_EMAIL, '@trav hi'));
    expect(setupDms(mock)).toBe(1);
    expect(second.stores.group.members.listByGroup('grp_lisbon')).toHaveLength(2);
    // "Last spoke from" survives a restart too.
    await second.close();
    const third = boot(w, 'c', groupsFile(WITH_ALIASES));
    const n = mock.sends().length;
    await third.relay.sendDirect(DAD_PHONE, {
      id: 'msg_t231_after',
      groupId: 'grp_lisbon',
      to: { kind: 'member', memberId: 'mem_dad' },
      text: 'probe',
    });
    expect(
      mock
        .sends()
        .slice(n)
        .map((s) => s.chat),
    ).toEqual([{ kind: 'dm', address: DAD_EMAIL }]);
  }, 45_000);
});

describe('T-231: the groups file', () => {
  it('addresses: normalized, the first is the member id, duplicates refused by field name', () => {
    const [g] = groupsFile({ addresses: ['+1 (213) 555-0122', 'DAD.Lisbon@example.com'] });
    expect(g!.members[1]).toMatchObject({
      address: DAD_PHONE,
      addresses: [DAD_PHONE, DAD_EMAIL],
    });
    expect(g!.members[0]).toMatchObject({ address: DEAN, addresses: [DEAN] });
    // address + addresses together, the same handle once.
    const [both] = groupsFile({ address: DAD_PHONE, addresses: [DAD_PHONE, DAD_EMAIL] });
    expect(both!.members[1]!.addresses).toEqual([DAD_PHONE, DAD_EMAIL]);
    expect(() => groupsFile({ addresses: [DAD_PHONE, 'not an address'] })).toThrow(
      /^groups\[0\]\.members\[1\]\.addresses\[1\] must be a \+international number \(\+ and the country code\), an email, or a number exactly as pnpm server:doctor --chats reports it$/,
    );
    // r3 #8: a number as the server reports it (no +) is a further handle, never the first.
    const [bare] = groupsFile({ addresses: [DAD_PHONE, '213 555 0122', '00351912345678'] });
    expect(bare!.members[1]!.addresses).toEqual([DAD_PHONE, '2135550122', '00351912345678']);
    expect(() => groupsFile({ addresses: ['2135550122', DAD_PHONE] })).toThrow(
      /^groups\[0\]\.members\[1\]\.addresses\[0\] is a number without \+: put the person's \+international number or email first, then this one$/,
    );
    expect(() => groupsFile({ addresses: [] })).toThrow(/members\[1\]\.addresses must be/);
    expect(() => groupsFile({ addresses: [DAD_PHONE, '+1 213 555 0121'] })).toThrow(
      /^groups\[0\]\.members\[1\]\.addresses\[1\] is a duplicate$/,
    );
    expect(() => groupsFile({})).toThrow(/members\[1\]\.address must be a non-empty string/);
  });
});

describe('T-231 r3: review fixes', () => {
  it('#4: before Dad has spoken, his DM goes to the listed handle that is in the chat', async () => {
    const w = world('photon');
    // The phone is listed first, but the chat has him under his email.
    const server = boot(w, 'a', groupsFile(WITH_ALIASES));
    const mock = w.mock!;
    server.stores.group.runtime.put({
      namespace: ROSTER_NAMESPACE,
      groupId: null,
      key: CHAT,
      value: { participants: [DEAN, DAD_EMAIL] },
    });
    const n = mock.sends().length;
    const r = await server.relay.sendDirect(DAD_PHONE, {
      id: 'msg_r3_roster',
      groupId: 'grp_lisbon',
      to: { kind: 'member', memberId: 'mem_dad' },
      text: 'probe',
    });
    expect(r.ok).toBe(true);
    expect(
      mock
        .sends()
        .slice(n)
        .map((s) => s.chat),
    ).toEqual([{ kind: 'dm', address: DAD_EMAIL }]);
  }, 30_000);

  it('#5: a stored handle no longer listed is warned at boot, and DMs go to a listed one', async () => {
    const w = world('photon');
    const first = boot(w, 'a', groupsFile(WITH_ALIASES));
    await first.close();
    // The phone (his stored id) is taken out of the file.
    const second = boot(w, 'b', groupsFile({ addresses: [DAD_EMAIL, DAD_EMAIL_2] }));
    const mock = w.mock!;
    const warned = w.logs
      .map(
        (l) => JSON.parse(l) as { event: string; level: string; count?: number; detail?: string },
      )
      .filter((e) => e.event === 'aliases.unlisted_sender');
    expect(warned).toEqual([
      expect.objectContaining({ level: 'warn', count: 1, detail: 'mem_dad' }),
    ]);
    for (const l of w.logs) expect(l).not.toContain(DAD_PHONE);
    expect(second.stores.group.members.get('mem_dad')!.senderId).toBe(DAD_PHONE);
    const n = mock.sends().length;
    await second.relay.sendDirect(DAD_PHONE, {
      id: 'msg_r3_unlisted',
      groupId: 'grp_lisbon',
      to: { kind: 'member', memberId: 'mem_dad' },
      text: 'probe',
    });
    expect(
      mock
        .sends()
        .slice(n)
        .map((s) => s.chat),
    ).toEqual([{ kind: 'dm', address: DAD_EMAIL }]);
    // A message from the old phone still counts as Dad.
    await deliver(second, inGroup(mock, DAD_PHONE, 'still me'));
    expect(second.stores.group.members.listByGroup('grp_lisbon')).toHaveLength(2);
  }, 30_000);

  it('#6: STOP from a handle before it was listed carries over to Dad once it is', async () => {
    const w = world('photon');
    const first = boot(w, 'a', groupsFile(PHONE_ONLY));
    const mock = w.mock!;
    await deliver(first, inDm(mock, DAD_EMAIL, 'STOP'));
    expect(first.optOuts.has(DAD_EMAIL)).toBe(true);
    expect(first.optOuts.has(DAD_PHONE)).toBe(false);
    await first.close();
    const second = boot(w, 'b', groupsFile(WITH_ALIASES));
    expect(second.optOuts.has(DAD_PHONE)).toBe(true);
    expect(second.optOuts.has(DAD_EMAIL)).toBe(false);
    // No DM reaches any of his handles.
    const before = mock.sends().length;
    await deliver(second, inGroup(mock, DEAN, '@trav hi'));
    const dms = mock
      .sends()
      .slice(before)
      .filter((s) => s.chat.kind === 'dm' && s.chat.address !== DEAN);
    expect(dms).toEqual([]);
    // START from the email (now his) undoes it for him.
    await deliver(second, inDm(mock, DAD_EMAIL, 'START'));
    expect(second.optOuts.has(DAD_PHONE)).toBe(false);
  }, 30_000);

  it('#7: a leave the roster cannot verify keeps a member with several handles, and logs it', async () => {
    const w = world('photon');
    const server = boot(w, 'a', groupsFile(WITH_ALIASES));
    const mock = w.mock!;
    const relay = server.relay as unknown as {
      listParticipants: (id: string) => Promise<unknown>;
    };
    relay.listParticipants = () =>
      Promise.resolve({ ok: false, error: { code: 'provider_unavailable', message: 'down' } });
    await deliver(server, mock.memberLeft({ chatId: CHAT, address: DAD_PHONE }));
    const dad = server.stores.group.members.get('mem_dad')!;
    expect(dad.active).toBe(true);
    expect(dad.leftAt).toBeUndefined();
    expect(
      w.logs.some(
        (l) => l.includes('"event":"member_left.unverified"') && l.includes('"level":"warn"'),
      ),
    ).toBe(true);
    // One handle only: the leave is the leave.
    await deliver(server, mock.memberLeft({ chatId: CHAT, address: DEAN }));
    expect(server.stores.group.members.get('mem_dean')!.active).toBe(false);
  }, 30_000);

  it('#8: a number the server reports without + can be listed and maps to the member', async () => {
    const w = world('photon');
    const server = boot(w, 'a', groupsFile({ addresses: [DAD_PHONE, '2135550122'] }));
    const mock = w.mock!;
    await deliver(server, inGroup(mock, '2135550122', '@trav hi'));
    expect(server.stores.group.members.listByGroup('grp_lisbon')).toHaveLength(2);
    expect(setupDms(mock)).toBe(0);
    // --chats says how to list one that isn't yet.
    const issues = chatIssues(
      groupsFile(PHONE_ONLY),
      new Map([[CHAT, [DEAN, DAD_PHONE, '2135550199']]]),
      undefined,
    );
    expect(issues).toEqual([
      { kind: 'unknown_bare_number', groupId: 'grp_lisbon', who: '***0199 (10 digits, no +)' },
    ]);
    const out = formatChats({ ok: true, chats: [], issues });
    expect(out).toContain('written the same way (those digits, no +, no spaces)');
    expect(out).not.toContain('2135550199');
  }, 30_000);

  it('#10: a half-set-up row merged at boot is audited member.left, like any removal', async () => {
    const w = world('photon');
    const first = boot(w, 'a', groupsFile(PHONE_ONLY));
    const mock = w.mock!;
    await deliver(first, inGroup(mock, DAD_EMAIL, 'hi all'));
    const pending = first.stores.group.members.getBySenderId('grp_lisbon', DAD_EMAIL)!;
    await first.close();
    const second = boot(w, 'b', groupsFile(WITH_ALIASES));
    const left = second.stores.group.audit
      .listByGroup('grp_lisbon')
      .filter((e) => e.type === 'member.left');
    expect(left).toHaveLength(1);
    expect(left[0]!.payload).toEqual({
      memberId: pending.memberId,
      onboarding: 'removed',
      reason: 'alias_listed',
    });
    expect(second.runtime.scheduler.list().some((j) => j.jobId.includes(pending.memberId))).toBe(
      false,
    );
  }, 30_000);
});
