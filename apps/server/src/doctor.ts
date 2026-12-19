/**
 * `pnpm server:doctor` (T-228): a preflight for the Mac mini line. It sends
 * no message and changes nothing. It prints check names, pass / warn / fail
 * and short notes made only of variable names, counts and fixed text: never
 * a value from the env, the groups file or `.env`.
 *
 * Checks: Node version, `.env` present, each live gate (which variables are
 * set), the relay mode `resolveRelayConfig` would pick and why, the webhook
 * secret is URL-safe, the database path is writable, the groups file parses
 * (the field name on error), BlueBubbles answers a read-only ping, the model
 * key is present with the offline flag off, spend used against
 * `TRAV_LIVE_BUDGET_USD`, and the port is free. Any fail ⇒ exit 1.
 *
 * `--chats` lists the BlueBubbles server's chats (group GUIDs, participant
 * counts, handles masked: last 4 digits of a phone, 2+2 characters of an email name), so the group's chat id
 * can go in the groups file.
 *
 * BlueBubbles read-only REST calls (server's public API docs; password in the
 * query like every call, sent through `createLiveRelayTransport`, so the same
 * rules hold as for sends: the configured origin only, plain `http` only on
 * loopback, URLs never logged):
 * - `GET /api/v1/ping` → `{ status: 200, message, data: "pong" }`;
 * - `POST /api/v1/chat/query` `{ limit, offset, with: ["participants"] }` →
 *   `{ status: 200, data: [{ guid, style, participants: [{ address }] }] }`.
 * The JSON shapes are a reconstruction, like the vendor module's; the doctor
 * reads only `status`, `data`, `guid` and `participants[].address`.
 */
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { LiveTransportOptions, RelayEnv, RelayTransport } from '@trav/adapters';
import {
  URL_SAFE_SECRET,
  blueBubblesServerOrigin,
  createLiveRelayTransport,
  isRelayVendorId,
  normalizeRelayAddress,
  resolveRelayConfig,
} from '@trav/adapters';
import type { BookingsMode, WebSearchConfig } from '@trav/agent';
import {
  DEFAULT_MODELS,
  familySalvageFromEnv,
  parseSpendAlertClaims,
  parseWebSearchSwitch,
  SPEND_ALERTS_FILE,
  readModelEnv,
  readWebSearchConfig,
} from '@trav/agent';
import type { Clock, Group, IsoDateTime, Member } from '@trav/core';
import {
  createDeterministicIdGenerator,
  createSimulatedClock,
  createSystemClock,
  safety,
} from '@trav/core';
import { createMemoryStores, defaultSqlitePath } from '@trav/core/storage';
import { LOOPBACK, resolveServerConfig } from './config.js';
import type { ServerConfig } from './config.js';
import type { EnvFileStatus } from './env.js';
import { anchorConfigPaths, repoEnvPath } from './env.js';
import { resolveServerBookings } from './bookings.js';
import type { ProvisionedGroup } from './provision.js';
import type { FamilyModeStatus, ProvisionReport } from './provision.js';
import {
  REPORTED_PHONE,
  addressesOf,
  familyModeAfterStart,
  readGroupsFile,
  spendPeopleOf,
} from './provision.js';
import { serverRelayEnv } from './server.js';
import { parseWeatherEnv, resolveServerSources, type WeatherSourceKind } from './sources.js';
import { holidaysCheck } from './holidays.js'; // T-262

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  readonly name: string;
  readonly status: CheckStatus;
  /** Names, counts and fixed text only. */
  readonly note: string;
}

export type FetchLike = LiveTransportOptions['fetch'];

export interface DoctorOptions {
  /** The process env after `.env` was loaded. Read, never printed. */
  readonly env: RelayEnv;
  readonly repoRoot: string;
  readonly envFile: EnvFileStatus;
  /** Default `process.versions.node`. */
  readonly nodeVersion?: string;
  /** The network seam for the BlueBubbles calls. Default `globalThis.fetch`; tests pass the fake server. */
  readonly fetch?: FetchLike;
  /** Per-request timeout for the BlueBubbles calls. Default 5 s. */
  readonly timeoutMs?: number;
  /** T-240: today, for the under-18 count per group. Default the system clock. */
  readonly clock?: Clock;
}

export const MIN_NODE: readonly [number, number] = [22, 13];
/** A webhook secret shorter than this is accepted by the gate but weak. */
export const MIN_SECRET_LENGTH = 32;
/** Spend at or above this share of the budget is a warning. */
export const SPEND_WARN_SHARE = 0.8;
export const BLUEBUBBLES_PING_PATH = '/api/v1/ping';
export const BLUEBUBBLES_CHAT_QUERY_PATH = '/api/v1/chat/query';
/** A BlueBubbles group thread: `iMessage;+;chat…` (a DM is `;-;<address>`). */
export const BLUEBUBBLES_GROUP_GUID = /^(?:iMessage|SMS|RCS|any);\+;.+$/;

const nonEmpty = (v: string | undefined): v is string => v !== undefined && v.trim().length > 0;
const pass = (name: string, note: string): DoctorCheck => ({ name, status: 'pass', note });
const warn = (name: string, note: string): DoctorCheck => ({ name, status: 'warn', note });
const fail = (name: string, note: string): DoctorCheck => ({ name, status: 'fail', note });
const skip = (name: string, note: string): DoctorCheck => ({ name, status: 'skip', note });

/**
 * A handle masked so the people in one chat can be told apart, never read
 * off (r2 #7): a phone shows its last 4 digits (`***0142`); an email shows
 * the first 2 and last 2 characters of its local part and no domain
 * (`da***ad@…`), or just the first character when the local part is 5
 * characters or shorter (so it is never shown whole). Anything else: `***`.
 */
export function maskHandle(handle: string): string {
  const h = handle.trim();
  const at = h.lastIndexOf('@');
  if (at > 0) {
    const local = h.slice(0, at);
    return local.length >= 6
      ? `${local.slice(0, 2)}***${local.slice(-2)}@…`
      : `${local.slice(0, 1)}***@…`;
  }
  const digits = h.replace(/\D/g, '');
  return digits.length >= 7 ? `***${digits.slice(-4)}` : '***';
}

function nodeCheck(version: string): DoctorCheck {
  const [major = 0, minor = 0] = version
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number(n));
  const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  const v = `v${version.replace(/^v/, '')}`;
  return ok
    ? pass('node', `${v} (need ${String(MIN_NODE[0])}.${String(MIN_NODE[1])}+)`)
    : fail('node', `${v} is too old (need ${String(MIN_NODE[0])}.${String(MIN_NODE[1])}+)`);
}

function envFileCheck(status: EnvFileStatus): DoctorCheck {
  if (status === 'loaded')
    return pass('.env', 'found at the repo root and loaded (shell variables win)');
  if (status === 'skipped') return skip('.env', 'not read');
  return fail('.env', 'no .env at the repo root (cp .env.example .env, then fill it in)');
}

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const SECRET_NAME = /KEY|SECRET|PASSWORD|TOKEN/;

/**
 * T-228 r2: `process.loadEnvFile` ends an unquoted value at the first `#`
 * (`KEY=ab#cd` loads as `ab`). A password manager's `#` would silently cut a
 * key. This reads the raw file and names each variable whose unquoted value
 * holds a `#`; it never returns or prints a value. A key, secret, password or
 * token is a fail (no one writes a comment after those); anything else a warning.
 */
export function envFileValueChecks(text: string): DoctorCheck[] {
  const cut: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ENV_LINE.exec(line);
    if (m === null) continue;
    const value = m[2] ?? '';
    if (/^["'`]/.test(value)) continue; // quoted: a # inside is kept
    // r3 #9: `KEY=value # note` is a comment on purpose (whitespace before
    // the #); only a # glued to the value cuts it short.
    const raw = line.slice(line.indexOf('=') + 1);
    const hash = raw.indexOf('#');
    if (hash > 0 && !/\s/.test(raw[hash - 1]!)) cut.push(m[1]!);
    else if (hash === 0) cut.push(m[1]!);
  }
  if (cut.length === 0) return [pass('.env values', 'no value is cut short by an unquoted #')];
  return cut.map((name) =>
    (SECRET_NAME.test(name) ? fail : warn)(
      name,
      'its value has a # that is not in quotes, so everything from the # on is dropped: put the value in double quotes ("...")',
    ),
  );
}

function envFileValues(repoRoot: string, status: EnvFileStatus): DoctorCheck[] {
  if (status !== 'loaded') return [];
  try {
    return envFileValueChecks(readFileSync(repoEnvPath(repoRoot), 'utf8'));
  } catch {
    return [fail('.env values', 'the .env file could not be read')];
  }
}

/** The relay variable for a vendor's key(s), with whether it is set. */
function gateChecks(env: RelayEnv, vendor: string): DoctorCheck[] {
  const set = (name: string, why: string): DoctorCheck =>
    nonEmpty(env[name]) ? pass(name, 'set') : fail(name, `not set: ${why}`);
  const out: DoctorCheck[] = [];
  out.push(
    env['TRAV_RELAY_LIVE'] === '1'
      ? pass('TRAV_RELAY_LIVE', 'is 1')
      : fail('TRAV_RELAY_LIVE', 'is not 1: the line stays on the fake relay'),
  );
  out.push(
    set(
      'TRAV_RELAY_API_KEY',
      vendor === 'bluebubbles' ? 'the BlueBubbles server password' : 'the vendor key',
    ),
  );
  if (vendor === 'sendblue') out.push(set('TRAV_RELAY_API_SECRET', 'the Sendblue secret key'));
  out.push(set('TRAV_RELAY_LINE', "the line's own address, so Trav drops its own echoes"));
  // The webhook secret: set, URL-safe (BlueBubbles puts it in the URL), long enough.
  const secret = env['TRAV_RELAY_WEBHOOK_SECRET']?.trim() ?? '';
  if (secret.length === 0) {
    out.push(fail('TRAV_RELAY_WEBHOOK_SECRET', 'not set: every delivery would be refused'));
  } else if (vendor === 'bluebubbles' && !URL_SAFE_SECRET.test(secret)) {
    out.push(
      fail(
        'TRAV_RELAY_WEBHOOK_SECRET',
        'not URL-safe (letters, digits, - . _ ~ only): make one with openssl rand -hex 32',
      ),
    );
  } else if (secret.length < MIN_SECRET_LENGTH) {
    out.push(
      warn(
        'TRAV_RELAY_WEBHOOK_SECRET',
        `set, URL-safe, but shorter than ${String(MIN_SECRET_LENGTH)} characters (openssl rand -hex 32)`,
      ),
    );
  } else {
    out.push(pass('TRAV_RELAY_WEBHOOK_SECRET', 'set and URL-safe'));
  }
  if (vendor === 'bluebubbles') {
    const raw = env['TRAV_BLUEBUBBLES_URL'];
    if (!nonEmpty(raw)) {
      out.push(fail('TRAV_BLUEBUBBLES_URL', 'not set (http://127.0.0.1:<BlueBubbles port>)'));
    } else {
      try {
        const origin = blueBubblesServerOrigin(raw);
        out.push(
          new URL(origin).protocol === 'http:'
            ? pass('TRAV_BLUEBUBBLES_URL', 'set, loopback http (same Mac)')
            : warn(
                'TRAV_BLUEBUBBLES_URL',
                'set, https: fine for a tunnel, but on the mini use http://127.0.0.1:<port>',
              ),
        );
      } catch (e) {
        // blueBubblesServerOrigin's messages name the variable, never its value.
        out.push(fail('TRAV_BLUEBUBBLES_URL', e instanceof Error ? e.message : 'invalid'));
      }
    }
    out.push(
      env['TRAV_BLUEBUBBLES_PRIVATE_API'] === '1'
        ? warn(
            'TRAV_BLUEBUBBLES_PRIVATE_API',
            'is 1: only if the Private API helper is installed (SIP lowered)',
          )
        : pass('TRAV_BLUEBUBBLES_PRIVATE_API', 'off: no tapbacks out, approvals are "reply yes"'),
    );
  }
  return out;
}

// ---------- the bookings switch (T-227, D-058) ----------

/**
 * The doctor never reads `TRAV_BOOKINGS` itself: it asks the server's own
 * reader, `resolveServerBookings` (what `createTravServer` calls at boot), for
 * a live line, which is what the mini runs. So a PASS means this build has
 * the switch and the server would start with bookings off. `on` is a FAIL
 * (the server would refuse to start), and so is anything unreadable.
 */
export function bookingsCheck(env: RelayEnv): DoctorCheck {
  let value: BookingsMode;
  try {
    value = resolveServerBookings(env['TRAV_BOOKINGS'], { live: true });
  } catch (e) {
    // bookings.ts's messages are fixed text naming the variable, never its value.
    return fail(
      'bookings',
      e instanceof Error && e.message.startsWith('TRAV_BOOKINGS')
        ? e.message
        : 'the bookings switch could not be read',
    );
  }
  return value === 'off'
    ? pass('bookings', 'off on a live line: Trav plans and splits, never buys')
    : fail('bookings', 'on for a live line: set TRAV_BOOKINGS=off (or leave it empty)');
}

function relayModeCheck(env: RelayEnv): {
  check: DoctorCheck;
  vendor: string | undefined;
} {
  const rawVendor = (env['TRAV_RELAY_VENDOR'] ?? '').trim().toLowerCase();
  if (rawVendor !== '' && !isRelayVendorId(rawVendor)) {
    return {
      check: fail('relay mode', 'TRAV_RELAY_VENDOR must be photon, sendblue or bluebubbles'),
      vendor: undefined,
    };
  }
  const config = resolveRelayConfig(serverRelayEnv(env, false));
  return {
    check: config.live
      ? pass('relay mode', config.reason)
      : fail('relay mode', `${config.reason}; the server would run on the fake relay`),
    vendor: config.vendor,
  };
}

function nearestExisting(path: string): string {
  let dir = path;
  while (!existsSync(dir)) {
    const parent = dirname(dir);
    if (parent === dir) return dir;
    dir = parent;
  }
  return dir;
}

function databaseCheck(config: ServerConfig): DoctorCheck {
  const label = config.sqlitePath === undefined ? 'TRAV_SERVER_DB (default)' : 'TRAV_SERVER_DB';
  // The same rule as `resolveSqlitePath`, without its mkdir: the doctor creates nothing (r2 #7).
  const path = resolve(config.sqlitePath ?? defaultSqlitePath());
  if (!dirname(path).split(sep).includes('.trav')) {
    return fail('database', `${label} must sit under a .trav/ directory`);
  }
  try {
    if (existsSync(path)) accessSync(path, constants.R_OK | constants.W_OK);
    else accessSync(nearestExisting(dirname(path)), constants.W_OK);
  } catch {
    return fail('database', `${label} is not writable by this user`);
  }
  return pass(
    'database',
    `${label} writable${existsSync(path) ? '' : ' (created on first start)'}`,
  );
}

/** Which field of the file's raw member holds `line`: `address` or `addresses[i]` (r3 #10). */
function lineField(file: string, gi: number, mi: number, line: string): string {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      groups?: { members?: { address?: unknown; addresses?: unknown }[] }[];
    };
    const m = raw.groups?.[gi]?.members?.[mi];
    if (typeof m?.address === 'string' && normalizeRelayAddress(m.address) === line)
      return 'address';
    const list = Array.isArray(m?.addresses) ? (m.addresses as unknown[]) : [];
    const i = list.findIndex((a) => typeof a === 'string' && normalizeRelayAddress(a) === line);
    return i >= 0 ? `addresses[${String(i)}]` : 'address';
  } catch {
    return 'address';
  }
}

export function groupsCheck(
  config: ServerConfig,
  env: RelayEnv,
  vendor: string | undefined,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck {
  if (config.groupsFile === undefined) {
    return fail('groups file', 'TRAV_SERVER_GROUPS is not set: Trav would answer no chat');
  }
  let groups;
  try {
    groups = readGroupsFile(config.groupsFile, now);
  } catch (e) {
    // ProvisionError messages name the field, never its value.
    const why = e instanceof Error && e.name === 'ProvisionError' ? e.message : 'could not be read';
    return fail('groups file', why);
  }
  if (groups.length === 0) return fail('groups file', 'has no groups: Trav would answer no chat');
  const rawLine = env['TRAV_RELAY_LINE']?.trim() ?? '';
  const line = rawLine.length > 0 ? normalizeRelayAddress(rawLine) : undefined;
  for (const [gi, g] of groups.entries()) {
    if (vendor === 'bluebubbles' && !BLUEBUBBLES_GROUP_GUID.test(g.chatId)) {
      return fail(
        'groups file',
        `groups[${String(gi)}].chatId is not a BlueBubbles group GUID (find it with pnpm server:doctor --chats)`,
      );
    }
    for (const [mi, m] of g.members.entries()) {
      if (line !== undefined && addressesOf(m).includes(line)) {
        // r3 #10: name the field that holds it, `address` or `addresses[i]`.
        const field = lineField(config.groupsFile, gi, mi, line);
        return fail(
          'groups file',
          `groups[${String(gi)}].members[${String(mi)}].${field} is Trav's own line`,
        );
      }
    }
  }
  const members = groups.reduce((n, g) => n + g.members.length, 0);
  const noLead = groups.filter((g) => !g.members.some((m) => m.role === 'lead')).length;
  // T-240: one entry per group (its id, member count, currency and time zone,
  // and how many are under 18 today: that chat stays all-ages). Ids and
  // counts only, never a name, an address or a birth date.
  const today = now.slice(0, 10);
  const perGroup = groups.map((g) => {
    const minors = g.members.filter(
      (m) => m.birthDate !== undefined && yearsBetween(m.birthDate, today) < 18,
    ).length;
    const where = g.trip !== undefined ? `, ${g.trip.timeZone}` : '';
    const kids = minors > 0 ? `, ${String(minors)} under 18 (all-ages chat)` : '';
    return `${g.groupId} ${String(g.members.length)} member(s), ${g.currency}${where}${kids}`;
  });
  const summary = `${String(groups.length)} group(s), ${String(members)} member(s): ${perGroup.join('; ')}`;
  return noLead > 0
    ? warn('groups file', `${summary}; ${String(noLead)} group(s) without a lead`)
    : pass('groups file', summary);
}

/** Whole years from a YYYY-MM-DD birth date to a YYYY-MM-DD day. */
function yearsBetween(birth: string, day: string): number {
  const [by, bm, bd] = birth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// ---------- T-232 (D-063): birth dates ----------

/**
 * A member without `birthDate` has an unknown age: their morning ideas and
 * suggestions stay family-safe (no bars, no wine) and roast mode stays off.
 * A WARN, never a FAIL. Undefined when the file can't be read (the groups
 * check says why). Names field paths, never a value.
 */
export function birthDatesCheck(
  config: ServerConfig,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck | undefined {
  if (config.groupsFile === undefined) return undefined;
  let groups;
  try {
    groups = readGroupsFile(config.groupsFile, now);
  } catch {
    return undefined;
  }
  const missing = groups.flatMap((g, gi) =>
    g.members.flatMap((m, mi) =>
      m.birthDate === undefined ? [`groups[${String(gi)}].members[${String(mi)}]`] : [],
    ),
  );
  if (missing.length === 0) return pass('birth dates', 'every member has a birthDate');
  return warn(
    'birth dates',
    `${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no birthDate: age unknown, so ideas stay family-safe (no bars or wine) and roast mode stays off until every member has one or a lead says "@trav everyone's 18+"; chat answers are not screened as all-ages (see family mode)`,
  );
}

// ---------- end T-232 ----------

// ---------- T-244 r2: the operator ----------

/**
 * Who gets Trav's running cost and the 80% / 100% budget DMs: the members
 * the groups file flags `"operator": true` (PASS), or with nobody flagged the
 * adult leads (WARN, naming the one the budget DM goes to). Member ids only,
 * never a name or a handle. Undefined when the file can't be read (the
 * groups check says why).
 */
export function operatorCheck(
  config: ServerConfig,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck | undefined {
  if (config.groupsFile === undefined) return undefined;
  let groups: ProvisionedGroup[];
  try {
    groups = readGroupsFile(config.groupsFile, now);
  } catch {
    return undefined;
  }
  const people = spendPeopleOf(groups);
  if (people.operators.length > 0)
    return pass(
      'operator',
      `${people.operators.join(', ')} ${people.operators.length === 1 ? 'gets' : 'get'} "spend" numbers and the budget DMs`,
    );
  // T-307: with nobody flagged only a lead who is a confirmed adult gets the
  // numbers: a birthDate 18 or more years ago, or none in an allAdults group.
  const byId = new Map(
    groups.flatMap((g) => g.members.map((m) => [m.memberId, { m, g }] as const)),
  );
  const adult = people.leads.filter((id) => {
    const hit = byId.get(id);
    if (hit === undefined) return false;
    const b = hit.m.birthDate;
    return b === undefined ? hit.g.allAdults === true : yearsBetween(b, now.slice(0, 10)) >= 18;
  });
  return warn(
    'operator',
    adult.length === 0
      ? 'no operator set and no lead with a confirmed age: nobody gets "spend" numbers or the budget DMs. Add "operator": true to the adult who runs this Mac'
      : `no operator set: budget alerts go to ${adult[0]!}, and every adult lead (${adult.join(', ')}) can DM "spend". Add "operator": true to the adult who runs this Mac`,
  );
}

// ---------- end T-244 r2 ----------

// ---------- T-277 r2/r3: family mode per group ----------

/**
 * T-283 (T-277 r3 #2): reads the database from a copy in a fresh temp
 * directory, never in place. Opening the live file, even read-only, makes
 * SQLite create `-wal` and `-shm` next to it when the server is stopped, and
 * they were left behind. The `-wal` is copied first (when present: a running
 * server's recent writes live there), then the main file; the copy is opened,
 * read, closed and deleted. Nothing is created, locked or changed next to
 * the real database. Throws when it can't be copied or read.
 */
export function readDatabaseCopy<T>(path: string, read: (db: DatabaseSync) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'trav-doctor-'));
  try {
    const copy = join(dir, basename(path));
    if (existsSync(`${path}-wal`)) copyFileSync(`${path}-wal`, `${copy}-wal`);
    copyFileSync(path, copy);
    const db = new DatabaseSync(copy);
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The stored groups and members of `groupIds`, from a copy of the database
 * (`readDatabaseCopy`: the doctor never writes; like `storedHandlesCheck`).
 * Undefined when there is no database yet; throws when it can't be read.
 */
function readStoredRoster(
  path: string,
  groupIds: readonly string[],
): { groups: Group[]; members: Member[] } | undefined {
  if (!existsSync(path)) return undefined;
  return readDatabaseCopy(path, (db) => {
    const g = db.prepare('SELECT json FROM groups WHERE pk = ?');
    const m = db.prepare('SELECT json FROM members WHERE group_id = ? ORDER BY seq');
    const groups: Group[] = [];
    const members: Member[] = [];
    for (const id of groupIds) {
      const row = g.get(id) as { json?: unknown } | undefined;
      if (typeof row?.json !== 'string') continue;
      groups.push(JSON.parse(row.json) as Group);
      for (const r of m.all(id) as { json?: unknown }[])
        if (typeof r.json === 'string') members.push(JSON.parse(r.json) as Member);
    }
    return { groups, members };
  });
}

/**
 * One line per group saying whether family mode is on, in plain words (ids
 * and counts only), as the server will run it: the stored groups and members
 * (read-only, copied into memory) with this groups file applied the way the
 * next start applies it; from the file alone when there is no database yet
 * (and the line says so). A group with an age nobody has confirmed and no
 * minor (`groupAgeUnconfirmed`, family mode off) is a FAIL on a live relay
 * line and a WARN otherwise; a stored under-18 member the file's birth date
 * calls 18 or over (kept under 18) is a WARN. Undefined when the file can't
 * be read.
 */
export function familyModeCheck(
  config: ServerConfig,
  liveLine: boolean,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck | undefined {
  const read = familyStatesOf(config, now);
  if (read === undefined) return undefined;
  const { states, report, source } = read;
  const mismatch = report.ageMismatches.map(
    (x) =>
      `${x.groupId} ${x.memberId}: stored as under 18, the groups file's birthDate says 18 or over; kept under 18`,
  );
  mismatch.push(...allAdultsAgeLines(read.groups, report, read.applied, now)); // T-405
  const note = `${source}: ${states.map((x) => x.note).join('; ')}${
    mismatch.length > 0 ? `. ${mismatch.join('; ')}` : ''
  }`;
  if (!states.some((x) => x.unprotected))
    return mismatch.length > 0 ? warn('family mode', note) : pass('family mode', note);
  const fix =
    'give every member a birthDate, or set "familyMode": true for a family chat, or "allAdults": true when everyone is 18+ (docs/MACMINI.md §18)';
  return liveLine ? fail('family mode', `${note}. ${fix}`) : warn('family mode', `${note}. ${fix}`);
}

/**
 * Each configured group's family mode as the next start runs it (`familyModeCheck`, SC-52's
 * salvage check): the stored roster (a copy) with the groups file applied, or the file alone
 * when the database can't be read (and `source` says so). Undefined when there is no groups
 * file or it can't be read or applied (the groups check FAILS with the reason).
 */
function familyStatesOf(
  config: ServerConfig,
  now: IsoDateTime,
):
  | {
      readonly states: readonly FamilyModeStatus[];
      readonly report: ProvisionReport;
      readonly source: string;
      /** T-405: the groups file as read, for the allAdults lines. */
      readonly groups: readonly ProvisionedGroup[];
      /** T-405: the stores the file was applied to (a copy), for the allAdults lines. */
      readonly applied: AppliedRoster | undefined;
    }
  | undefined {
  if (config.groupsFile === undefined) return undefined;
  let groups: readonly ProvisionedGroup[];
  try {
    groups = readGroupsFile(config.groupsFile, now);
  } catch {
    return undefined; // the groups check FAILS with the reason
  }
  const fresh = () =>
    createMemoryStores({
      clock: createSimulatedClock(now),
      ids: createDeterministicIdGenerator('doctor'),
    });
  let states: readonly FamilyModeStatus[] | undefined;
  let report: ProvisionReport | undefined;
  /** T-405: the stores the file was applied to (a copy), for the allAdults lines. */
  let applied: ReturnType<typeof fresh> | undefined;
  let source = 'from the groups file (the database could not be read)';
  try {
    const copy = fresh();
    applied = copy;
    const stored = readStoredRoster(
      resolve(config.sqlitePath ?? defaultSqlitePath()),
      groups.map((g) => g.groupId),
    );
    for (const g of stored?.groups ?? []) copy.group.groups.create(g);
    for (const m of stored?.members ?? []) copy.group.members.upsert(m);
    ({ states, report } = familyModeAfterStart(copy, groups, now));
    source =
      stored === undefined
        ? 'from the groups file (no database yet)'
        : 'from the database with this groups file applied';
  } catch {
    // Unreadable or locked: the file alone, said so (never a silent pass).
    try {
      applied = fresh();
      ({ states, report } = familyModeAfterStart(applied, groups, now));
    } catch {
      return undefined; // the groups check reports a file that can't be applied
    }
  }
  return { states, report, source, groups, applied };
}

// ---------- SC-52: the experimental family sentence salvage ----------

/**
 * SC-52: `TRAV_FAMILY_SALVAGE` (T-364's sentence salvage), read the way the server reads it
 * (`familySalvageFromEnv`: on only for exactly `on`). Names and ids only, never a value.
 *  - off: PASS;
 *  - on: FAIL when any configured group is in family mode, has a known minor or has ages
 *    nobody confirmed (`familyStatesOf`), or when the groups file is set but can't be read;
 *    a WARN otherwise. Either way the text says it is experimental and not for a chat with a
 *    minor. (The loop never salvages where a minor is known, whatever the switch says.)
 */
export function familySalvageCheck(
  env: RelayEnv,
  config: ServerConfig | undefined,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck {
  if (familySalvageFromEnv(env['TRAV_FAMILY_SALVAGE']) === 'off')
    return pass('family salvage', 'off: the experimental sentence salvage is not used');
  const what =
    'TRAV_FAMILY_SALVAGE is ON: the experimental sentence salvage, not for a chat with a minor';
  const fix = 'remove TRAV_FAMILY_SALVAGE (or set it to off)';
  if (config === undefined || config.groupsFile === undefined)
    return warn('family salvage', `${what}. ${fix} unless you are testing it`);
  const read = familyStatesOf(config, now);
  if (read === undefined)
    return fail('family salvage', `${what}; the groups file could not be read. ${fix}`);
  const ids = read.states
    .filter((x) => x.on || x.minors > 0 || x.unprotected)
    .map((x) => x.note.split(' ')[0] ?? '');
  if (ids.length > 0)
    return fail(
      'family salvage',
      `${what}; ${ids.join(', ')} ${ids.length === 1 ? 'is a family group or has' : 'are family groups or have'} ages nobody confirmed (Trav never salvages where a minor is known, but an unconfirmed age may be one). ${fix}`,
    );
  return warn('family salvage', `${what}. ${fix} unless you are testing it`);
}

// ---------- end SC-52 ----------

/** T-405: the members of the roster the groups file was applied to. */
type AppliedRoster = {
  readonly group: { readonly members: { listByGroup(id: string): readonly Member[] } };
};

/**
 * T-405: in a group the file marks `"allAdults": true`, a member whose age the
 * statement handles in a way the owner may not expect (ids only, never a date):
 *  - a stored birth date that couldn't be read was dropped at start (T-283's
 *    repair), so the statement now stands for that member's age;
 *  - a stored birth date that still can't be read (an unknown band, which the
 *    repair leaves alone): never an adult, so the statement doesn't cover them
 *    (no 18+ answers or Uber link for them, D-093).
 * Either way the fix is a readable birthDate in the file. A WARN line.
 */
function allAdultsAgeLines(
  groups: readonly ProvisionedGroup[],
  report: ProvisionReport,
  applied: AppliedRoster | undefined,
  now: IsoDateTime,
): string[] {
  const out: string[] = [];
  for (const g of groups) {
    if (g.allAdults !== true) continue;
    for (const r of report.ageRepaired)
      if (r.groupId === g.groupId)
        out.push(
          `${g.groupId} ${r.memberId}: the stored birthDate couldn't be read and was dropped, so "allAdults" now stands for their age; add their real birthDate`,
        );
    for (const m of applied?.group.members.listByGroup(g.groupId) ?? [])
      if (m.active && m.leftAt === undefined && safety.hasUnreadableBirthDate(m, now))
        out.push(
          `${g.groupId} ${m.memberId}: the stored birthDate can't be read, so "allAdults" doesn't cover them (no 18+ answers or ride links); add a readable birthDate`,
        );
  }
  return out;
}

// ---------- end T-277 r2/r3 ----------

function bbTransport(env: RelayEnv, options: DoctorOptions): RelayTransport {
  const origin = blueBubblesServerOrigin(env['TRAV_BLUEBUBBLES_URL'] ?? '');
  return createLiveRelayTransport({
    origin,
    fetch: options.fetch ?? (globalThis.fetch as unknown as FetchLike),
    allowLoopbackHttp: true,
    timeoutMs: options.timeoutMs ?? 5_000,
  });
}

/** `<origin><path>?password=<key>`: the server's own auth scheme. Never printed. */
function bbUrl(env: RelayEnv, path: string): string {
  const url = new URL(path, blueBubblesServerOrigin(env['TRAV_BLUEBUBBLES_URL'] ?? ''));
  url.searchParams.set('password', env['TRAV_RELAY_API_KEY']?.trim() ?? '');
  return url.toString();
}

/** Why the BlueBubbles calls can't be made, or undefined when they can. */
function bbNotReady(env: RelayEnv, vendor: string | undefined): string | undefined {
  if (vendor !== 'bluebubbles') return 'TRAV_RELAY_VENDOR is not bluebubbles';
  if (!nonEmpty(env['TRAV_BLUEBUBBLES_URL'])) return 'TRAV_BLUEBUBBLES_URL is not set';
  try {
    blueBubblesServerOrigin(env['TRAV_BLUEBUBBLES_URL']);
  } catch {
    return 'TRAV_BLUEBUBBLES_URL is invalid';
  }
  if (!nonEmpty(env['TRAV_RELAY_API_KEY'])) return 'TRAV_RELAY_API_KEY is not set';
  return undefined;
}

function statusNote(status: number): string {
  return status === 401 || status === 403
    ? 'reachable, but it refused TRAV_RELAY_API_KEY (the server password)'
    : `reachable, but it answered HTTP ${String(status)}`;
}

async function blueBubblesCheck(
  env: RelayEnv,
  vendor: string | undefined,
  options: DoctorOptions,
): Promise<DoctorCheck> {
  const notReady = bbNotReady(env, vendor);
  if (notReady !== undefined) {
    return vendor === 'bluebubbles' ? fail('bluebubbles', notReady) : skip('bluebubbles', notReady);
  }
  try {
    const res = await bbTransport(
      env,
      options,
    )({
      method: 'GET',
      url: bbUrl(env, BLUEBUBBLES_PING_PATH),
      headers: {},
    });
    if (res.status !== 200) return fail('bluebubbles', statusNote(res.status));
    const data = (res.body as { data?: unknown } | undefined)?.data;
    return data === 'pong'
      ? pass('bluebubbles', 'server answered the ping, password accepted')
      : warn('bluebubbles', 'server answered 200 but not "pong" (check the BlueBubbles version)');
  } catch {
    return fail(
      'bluebubbles',
      'not reachable at TRAV_BLUEBUBBLES_URL (is the server app running?)',
    );
  }
}

/**
 * T-228 r3: the model ids this build knows. A wrong id is a 404 from the API
 * on every live call (Trav says once it has a setup problem, then goes
 * quiet), so an id outside this list is a WARN, not a FAIL: a newer id the
 * list doesn't have yet still works.
 */
export const KNOWN_MODEL_IDS: readonly string[] = [
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-opus-5-5',
  'claude-fable-5-2',
];

const MODEL_VARS = [
  ['TRAV_MODEL', 'main'],
  ['TRAV_FAST_MODEL', 'fast'],
  ['TRAV_GRADER_MODEL', 'grader'],
] as const;

/** Each model variable against `KNOWN_MODEL_IDS`. A model id is not a secret; an odd one is not echoed. */
export function modelIdChecks(env: RelayEnv): DoctorCheck[] {
  return MODEL_VARS.map(([name, role]) => {
    const raw = (env[name] ?? '').trim();
    const id = raw.length > 0 ? raw : DEFAULT_MODELS[role];
    const how = raw.length > 0 ? id : `unset, so ${id}`;
    if (KNOWN_MODEL_IDS.includes(id)) return pass(name, how);
    const shown = /^[a-z0-9][a-z0-9.-]{0,63}$/i.test(id) ? `"${id}" is` : 'the value is';
    return warn(
      name,
      `${shown} not a known model id (${KNOWN_MODEL_IDS.join(', ')}). A wrong id fails every live call with a 404`,
    );
  });
}

function modelChecks(env: RelayEnv): DoctorCheck[] {
  const flag = (env['TRAV_OFFLINE'] ?? '').trim().toLowerCase();
  const offline = flag === '1' || flag === 'true' || flag === 'yes';
  return [
    ...modelIdChecks(env),
    nonEmpty(env['TRAV_ANTHROPIC_API_KEY'])
      ? pass('TRAV_ANTHROPIC_API_KEY', 'set')
      : fail('TRAV_ANTHROPIC_API_KEY', 'not set: Trav would answer from offline scripts'),
    offline
      ? fail('TRAV_OFFLINE', 'is on: Trav would answer from offline scripts (set TRAV_OFFLINE=)')
      : pass('TRAV_OFFLINE', 'off'),
  ];
}

/**
 * T-233 (D-062): whether live web search is on, with its caps, read by the
 * agent's own reader (what `composeTrav` uses at boot). Off is a pass: it is
 * the default. On but without a key or with TRAV_OFFLINE set is a warn (it
 * would quietly stay off). A setting the reader refuses is a fail; its
 * message names the variable, never the value.
 */
export function webSearchCheck(env: RelayEnv): DoctorCheck {
  let config: WebSearchConfig;
  let switchOn: boolean;
  try {
    switchOn = parseWebSearchSwitch(env['TRAV_WEB_SEARCH']) === 'on';
    config = readWebSearchConfig(env, readModelEnv(env));
  } catch (e) {
    return fail(
      'web search',
      e instanceof Error && e.message.startsWith('TRAV_')
        ? e.message
        : 'the web search settings could not be read',
    );
  }
  const caps = `up to ${String(config.maxPerTurn)} searches a turn, ${String(config.maxPerDay)} per group per day`;
  if (config.enabled) return pass('web search', `on: ${caps}`);
  return switchOn
    ? warn(
        'web search',
        'TRAV_WEB_SEARCH=on but off in practice: no API key, or TRAV_OFFLINE is set',
      )
    : pass('web search', 'off (TRAV_WEB_SEARCH=on turns it on for suggestions and current info)');
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

function spendCheck(env: RelayEnv): DoctorCheck {
  let model: ReturnType<typeof readModelEnv>;
  try {
    model = readModelEnv(env);
  } catch (e) {
    // r2: readModelEnv refuses a bad TRAV_WEB_SEARCH_USD_PER_SEARCH; the doctor never throws.
    return fail(
      'spend',
      e instanceof Error && e.message.startsWith('TRAV_')
        ? e.message
        : 'model settings could not be read',
    );
  }
  const budget = model.liveBudgetUsd;
  const file = join(model.stateDir, 'spend.json');
  let used = 0;
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { estimatedUsd?: unknown };
      if (typeof parsed.estimatedUsd !== 'number' || !Number.isFinite(parsed.estimatedUsd)) {
        throw new Error('bad');
      }
      used = parsed.estimatedUsd;
    } catch {
      return fail('spend', '.trav/spend.json is malformed: the guard refuses every live call');
    }
  }
  // r2 #1: the total is this machine's only. A fresh clone starts at $0
  // whatever the Console workspace has already spent elsewhere.
  const line = `${usd(used)} of ${usd(budget)} TRAV_LIVE_BUDGET_USD used on this machine${
    existsSync(file) ? '' : ' (no spend file yet)'
  }; keep the budget at or below what the Console limit has left`;
  if (used >= budget) {
    return fail('spend', `${line}: no live model calls left (raise TRAV_LIVE_BUDGET_USD in .env)`);
  }
  return used >= budget * SPEND_WARN_SHARE
    ? warn('spend', `${line} (over ${String(Math.round(SPEND_WARN_SHARE * 100))}%)`)
    : pass('spend', line);
}

/**
 * T-244 r3: `.trav/spend-alerts.json` (the budget DM claims). Absent: no
 * line. Present and unreadable: a WARN, since Trav then sends no budget DM
 * (it never risks a repeat). Names the file, never its contents.
 */
export function spendAlertsCheck(env: RelayEnv): DoctorCheck | undefined {
  let stateDir: string;
  try {
    stateDir = readModelEnv(env).stateDir;
  } catch {
    return undefined; // the spend check says why
  }
  const file = join(stateDir, SPEND_ALERTS_FILE);
  if (!existsSync(file)) return undefined;
  let claims: ReturnType<typeof parseSpendAlertClaims>;
  try {
    claims = parseSpendAlertClaims(readFileSync(file, 'utf8'));
  } catch {
    claims = 'unreadable';
  }
  return claims === 'unreadable'
    ? warn(
        'spend alerts',
        `.trav/${SPEND_ALERTS_FILE} can't be read, so no budget DM goes out at 80% or 100%: stop Trav, delete the file, start Trav`,
      )
    : undefined;
}

/** `free`, `trav` (a Trav server answers /healthz there) or `busy`. */
export async function probePort(port: number): Promise<'free' | 'trav' | 'busy'> {
  const free = await new Promise<boolean>((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, LOOPBACK, () => s.close(() => resolve(true)));
  });
  if (free) return 'free';
  try {
    const res = await fetch(`http://${LOOPBACK}:${String(port)}/healthz`, {
      signal: AbortSignal.timeout(2_000),
    });
    const body = (await res.json()) as { mode?: unknown; uptimeS?: unknown };
    return typeof body.mode === 'string' && typeof body.uptimeS === 'number' ? 'trav' : 'busy';
  } catch {
    return 'busy';
  }
}

async function portCheck(config: ServerConfig): Promise<DoctorCheck> {
  const label = `TRAV_RELAY_PORT ${String(config.port)}`;
  if (config.port === 0) return pass('port', `${label}: any free port`);
  const state = await probePort(config.port);
  if (state === 'free') return pass('port', `${label} is free on ${LOOPBACK}`);
  if (state === 'trav') {
    return warn(
      'port',
      `${label} is in use by a running Trav server (fine if launchd runs it; stop it before starting by hand)`,
    );
  }
  return fail('port', `${label} is in use by another program`);
}

// ---------- T-235 (D-066): data sources on a live line ----------

/**
 * The FX, import and weather (T-260) sources a live line runs with (`resolveServerSources`):
 * no fixture rates, no mock card, email or album source. `TRAV_FX=fixture`
 * would be refused at startup, so it is a fail here, as is a `TRAV_FX_URL`
 * that isn't a bare https URL (T-261).
 */
/** T-260: the weather part of the live-sources line. */
function weatherLine(w: WeatherSourceKind): string {
  return w === 'live'
    ? 'weather live (Open-Meteo, free tier: non-commercial use only; the city or coordinates only, one fetch per chat per day)'
    : 'weather none (TRAV_WEATHER=live answers weather asks and adds a line to the morning message)';
}

export function liveSourcesCheck(env: RelayEnv): DoctorCheck {
  try {
    const s = resolveServerSources(env, { live: true });
    // T-261: `live` names where the rates come from (the default host, or
    // that TRAV_FX_URL overrides it; never its value). Nothing is fetched here.
    const custom = (env['TRAV_FX_URL'] ?? '').trim().length > 0;
    const from = custom ? 'TRAV_FX_URL' : 'api.frankfurter.dev';
    const fx =
      s.fx === 'live'
        ? `fx live (reference rates, ECB asked, from ${from}; asked in the trip currency when a rate is missing)`
        : `fx ${s.fx} (other currencies are asked in the trip currency)`;
    const line = `${fx} · card, email and album imports ${s.imports} · ${weatherLine(s.weather)}`;
    // T-260: TRAV_WEATHER=live with TRAV_OFFLINE set quietly stays off.
    if (s.weather === 'none' && parseWeatherEnv(env['TRAV_WEATHER']) === 'live')
      return warn(
        'live sources',
        `${line}. TRAV_WEATHER=live but off in practice: TRAV_OFFLINE is set`,
      );
    return pass('live sources', line);
  } catch (e) {
    return fail(
      'live sources',
      e instanceof Error && /^TRAV_(?:FX|WEATHER)/u.test(e.message) ? e.message : 'invalid',
    );
  }
}

// ---------- T-231 r3 #5: a stored handle the groups file no longer lists ----------

/**
 * A member is stored under their first handle (`senderId`), which never
 * changes. If the groups file no longer lists it, messages from it still map
 * to them but DMs go to a listed handle. Reads the database read-only, only
 * if it exists; names member ids, never a handle.
 */
export function storedHandlesCheck(
  config: ServerConfig,
  now: IsoDateTime = createSystemClock().now(),
): DoctorCheck | undefined {
  if (config.groupsFile === undefined) return undefined;
  const path = resolve(config.sqlitePath ?? defaultSqlitePath());
  if (!existsSync(path)) return undefined;
  let groups: readonly ProvisionedGroup[];
  try {
    groups = readGroupsFile(config.groupsFile, now);
  } catch {
    return undefined; // the groups check reports it
  }
  const unlisted: string[] = [];
  try {
    readDatabaseCopy(path, (db) => {
      const read = db.prepare('SELECT sender_id FROM members WHERE pk = ?');
      for (const g of groups) {
        for (const m of g.members) {
          const row = read.get(m.memberId) as { sender_id?: unknown } | undefined;
          if (typeof row?.sender_id !== 'string') continue;
          if (!addressesOf(m).includes(normalizeRelayAddress(row.sender_id))) {
            unlisted.push(m.memberId);
          }
        }
      }
    });
  } catch {
    return skip('stored handles', 'the database could not be read (is it locked?)');
  }
  return unlisted.length === 0
    ? pass('stored handles', 'every member is stored under a handle the groups file lists')
    : warn(
        'stored handles',
        `${unlisted.join(', ')}: stored under a handle the groups file no longer lists. Messages from it still count as them; DMs go to their first listed handle. If they still use it, add it back to their "addresses" (docs/MACMINI.md step 8)`,
      );
}

/** Every check, in runbook order. Never throws for a bad env: each problem is a fail. */
export async function runDoctor(options: DoctorOptions): Promise<readonly DoctorCheck[]> {
  const { env } = options;
  const checks: DoctorCheck[] = [
    nodeCheck(options.nodeVersion ?? process.versions.node),
    envFileCheck(options.envFile),
    ...envFileValues(options.repoRoot, options.envFile),
  ];
  let config: ServerConfig | undefined;
  try {
    config = anchorConfigPaths(resolveServerConfig(env, []), options.repoRoot);
    checks.push(pass('server config', `binds ${config.host}`));
  } catch (e) {
    // resolveServerConfig's messages name the variable and the rule, never the value.
    checks.push(fail('server config', e instanceof Error ? e.message : 'invalid'));
  }
  const mode = relayModeCheck(env);
  checks.push(...gateChecks(env, mode.vendor ?? 'unknown'));
  checks.push(mode.check);
  checks.push(bookingsCheck(env));
  // SC-52: with no server config, the salvage line still says whether it is on
  if (config === undefined) checks.push(familySalvageCheck(env, undefined));
  if (config !== undefined) {
    checks.push(databaseCheck(config));
    const now = (options.clock ?? createSystemClock()).now();
    // T-283: one clock for every groups-file read (a birth date after today is refused).
    checks.push(groupsCheck(config, env, mode.vendor, now));
    const births = birthDatesCheck(config, now); // T-232
    if (births !== undefined) checks.push(births);
    const operator = operatorCheck(config, now); // T-244 r2
    if (operator !== undefined) checks.push(operator);
    const family = familyModeCheck(config, mode.check.status === 'pass', now); // T-277 r2
    if (family !== undefined) checks.push(family);
    checks.push(familySalvageCheck(env, config, now)); // SC-52
    const stored = storedHandlesCheck(config, now);
    if (stored !== undefined) checks.push(stored);
  }
  checks.push(await blueBubblesCheck(env, mode.vendor, options));
  checks.push(...modelChecks(env));
  checks.push(webSearchCheck(env));
  checks.push(spendCheck(env));
  const alerts = spendAlertsCheck(env); // T-244 r3
  if (alerts !== undefined) checks.push(alerts);
  checks.push(liveSourcesCheck(env));
  checks.push(holidaysCheck(env)); // T-262
  if (config !== undefined) checks.push(await portCheck(config));
  return checks;
}

export function doctorFailed(checks: readonly DoctorCheck[]): boolean {
  return checks.some((c) => c.status === 'fail');
}

export function formatChecks(checks: readonly DoctorCheck[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map(
    (c) => `  ${c.status.toUpperCase().padEnd(4)}  ${c.name.padEnd(width)}  ${c.note}`,
  );
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  return [
    'Trav server doctor (names and pass/fail only; no values are printed)',
    ...lines,
    '',
    fails > 0
      ? `${String(fails)} failed, ${String(warns)} warning(s): fix the FAIL lines before starting Trav`
      : `all required checks passed, ${String(warns)} warning(s)`,
  ].join('\n');
}

export interface ChatRow {
  readonly kind: 'group' | 'dm';
  /** Group chats only (a DM's GUID carries the address). */
  readonly guid?: string;
  readonly participants: number;
  /** Each handle, masked (`maskHandle`). */
  readonly handles: readonly string[];
}

/**
 * T-231: a mismatch between a provisioned chat and the groups file.
 * - `unknown_participant`: someone in the chat matches no listed address. If
 *   that's a member texting from another handle, add it to their `addresses`,
 *   or Trav sets them up as a new member.
 * - `member_missing`: none of a listed member's addresses is in the chat.
 * - `chat_missing`: the groups file's chatId is not on this server.
 */
export interface ChatIssue {
  readonly kind: 'unknown_participant' | 'member_missing' | 'chat_missing' | 'unknown_bare_number';
  readonly groupId: string;
  /** A masked handle, or a member id from the groups file. Never an address. */
  readonly who: string;
}

export type ChatList =
  | {
      readonly ok: true;
      readonly chats: readonly ChatRow[];
      /** Only when the groups file can be read; `undefined` means it was not checked. */
      readonly issues?: readonly ChatIssue[];
      readonly groupsNote?: string;
    }
  | { readonly ok: false; readonly note: string };

/** The groups file, if TRAV_SERVER_GROUPS points at a valid one. */
function provisionedGroups(
  options: DoctorOptions,
): { readonly groups: readonly ProvisionedGroup[] } | { readonly note: string } {
  let config: ServerConfig;
  try {
    config = anchorConfigPaths(resolveServerConfig(options.env, []), options.repoRoot);
  } catch {
    return { note: 'the server config is invalid (run pnpm server:doctor)' };
  }
  if (config.groupsFile === undefined) {
    return { note: 'TRAV_SERVER_GROUPS is not set yet, so nothing was checked against it' };
  }
  try {
    return {
      groups: readGroupsFile(config.groupsFile, (options.clock ?? createSystemClock()).now()),
    };
  } catch (e) {
    return {
      note: `the groups file can't be read: ${
        e instanceof Error && e.name === 'ProvisionError' ? e.message : 'could not be read'
      }`,
    };
  }
}

/** Every provisioned chat against what the server reports. Addresses compared normalized, never printed. */
export function chatIssues(
  groups: readonly ProvisionedGroup[],
  reported: ReadonlyMap<string, readonly string[]>,
  line: string | undefined,
): ChatIssue[] {
  const self = line === undefined || line.trim() === '' ? undefined : normalizeRelayAddress(line);
  const issues: ChatIssue[] = [];
  for (const g of groups) {
    const participants = reported.get(g.chatId);
    if (participants === undefined) {
      issues.push({ kind: 'chat_missing', groupId: g.groupId, who: g.groupId });
      continue;
    }
    const present = new Set(
      participants.map(normalizeRelayAddress).filter((a) => a.length > 0 && a !== self),
    );
    const listed = new Set(g.members.flatMap((m) => addressesOf(m)));
    for (const a of present) {
      if (!listed.has(a)) {
        // r3 #8: a number the server reports without +: say how to list it.
        const bare = REPORTED_PHONE.test(a);
        issues.push({
          kind: bare ? 'unknown_bare_number' : 'unknown_participant',
          groupId: g.groupId,
          who: bare ? `${maskHandle(a)} (${String(a.length)} digits, no +)` : maskHandle(a),
        });
      }
    }
    for (const m of g.members) {
      if (!addressesOf(m).some((a) => present.has(a))) {
        issues.push({ kind: 'member_missing', groupId: g.groupId, who: m.memberId });
      }
    }
  }
  return issues;
}

/** `--chats`: the server's chats, with participant counts and masked handles. */
export async function listChats(options: DoctorOptions): Promise<ChatList> {
  const { env } = options;
  const rawVendor = (env['TRAV_RELAY_VENDOR'] ?? '').trim().toLowerCase();
  const notReady = bbNotReady(env, rawVendor);
  if (notReady !== undefined) return { ok: false, note: notReady };
  let res;
  try {
    res = await bbTransport(
      env,
      options,
    )({
      method: 'POST',
      url: bbUrl(env, BLUEBUBBLES_CHAT_QUERY_PATH),
      headers: { 'content-type': 'application/json' },
      body: { limit: 200, offset: 0, with: ['participants'], sort: 'lastmessage' },
    });
  } catch {
    return {
      ok: false,
      note: 'not reachable at TRAV_BLUEBUBBLES_URL (is the server app running?)',
    };
  }
  if (res.status !== 200) return { ok: false, note: statusNote(res.status) };
  const data = (res.body as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(data)) return { ok: false, note: 'the server did not return a chat list' };
  const chats: ChatRow[] = [];
  /** Group GUID → raw participant addresses (kept in memory for the comparison only). */
  const reported = new Map<string, readonly string[]>();
  for (const row of data) {
    if (typeof row !== 'object' || row === null) continue;
    const r = row as { guid?: unknown; participants?: unknown };
    if (typeof r.guid !== 'string') continue;
    const addresses = (Array.isArray(r.participants) ? r.participants : [])
      .map((p) => (p as { address?: unknown } | null)?.address)
      .filter((a): a is string => typeof a === 'string');
    const handles = addresses.map(maskHandle);
    const group = BLUEBUBBLES_GROUP_GUID.test(r.guid);
    if (group) reported.set(r.guid, addresses);
    chats.push({
      kind: group ? 'group' : 'dm',
      ...(group ? { guid: r.guid } : {}),
      participants: handles.length,
      handles,
    });
  }
  const provisioned = provisionedGroups(options);
  if ('note' in provisioned) return { ok: true, chats, groupsNote: provisioned.note };
  return {
    ok: true,
    chats,
    issues: chatIssues(provisioned.groups, reported, env['TRAV_RELAY_LINE']),
  };
}

/** `--chats` exit status: 1 when the server can't be read or a provisioned chat doesn't match. */
export function chatsFailed(list: ChatList): boolean {
  return !list.ok || (list.issues ?? []).length > 0;
}

function issueLine(i: ChatIssue): string {
  if (i.kind === 'chat_missing') {
    return `  FAIL  ${i.groupId}: its chatId is not a chat on this BlueBubbles server`;
  }
  if (i.kind === 'member_missing') {
    return `  WARN  ${i.groupId}: ${i.who} is not in the chat under any of their addresses`;
  }
  if (i.kind === 'unknown_bare_number') {
    return `  FAIL  ${i.groupId}: ${i.who} is in the chat but matches no address in the groups file. The server reports this number without +: if it's a member's, add it to their "addresses" written the same way (those digits, no +, no spaces) after their +number or email`;
  }
  return `  FAIL  ${i.groupId}: ${i.who} is in the chat but matches no address in the groups file (if it's a member's other handle, add it to their "addresses"; otherwise Trav will set them up as a new member)`;
}

export function formatChats(list: ChatList): string {
  if (!list.ok) return `bluebubbles chats: ${list.note}`;
  const groups = list.chats.filter((c) => c.kind === 'group');
  const dms = list.chats.length - groups.length;
  return [
    'BlueBubbles group chats (handles masked: last 4 digits of a phone, first and last 2 letters of an email name; Trav is not listed):',
    ...(groups.length === 0
      ? ['  none yet: add the Trav Apple ID to the group, send one message, then run this again']
      : groups.map(
          (c) =>
            `  ${c.guid ?? ''}  ${String(c.participants)} participant(s)  ${c.handles.join(' ')}`,
        )),
    `${String(dms)} one-to-one chat(s) not shown. Put the group's GUID in the groups file as chatId.`,
    '',
    ...(list.issues === undefined
      ? [`Groups file: ${list.groupsNote ?? 'not checked'}.`]
      : list.issues.length === 0
        ? ['Groups file: every provisioned chat matches (each participant is a listed address).']
        : ['Groups file vs the chats:', ...list.issues.map(issueLine)]),
  ].join('\n');
}
