/**
 * Groups the server knows at boot (T-188).
 *
 * - `seedBarcelonaOnRelay`: the dev demo (`--demo=barcelona`). The flagship
 *   group from `seedBarcelona`, with each member's `senderId` moved to a
 *   fictional NANP 555-01xx number (what the relay reports as the sender) and
 *   the group on the `imessage_relay` channel.
 * - `provisionGroups`: a JSON file (`TRAV_SERVER_GROUPS`) listing real groups:
 *   the chat id the relay reports, the members' addresses, an optional trip.
 *   Idempotent: a group or member already stored is left as is, so editing the
 *   file never rewrites history. Strictly validated; an invalid file stops boot
 *   with the field's path, never its value. T-226: `trip.splitStyle` and
 *   `trip.budgetMinor` also fill in a stored trip that has none yet (a trip
 *   provisioned before the file had them); a style or budget set in chat is
 *   never overwritten.
 *
 * Anyone not provisioned who writes in a provisioned chat is a guest (they can
 * chat, never book, approve or pay; SAFETY §2.5). A chat that is not
 * provisioned gets no answer at all.
 */
import { readFileSync } from 'node:fs';
import { fictionalAddress, normalizeRelayAddress } from '@trav/adapters';
import { BARCELONA, morningIdeas, prefs, seedBarcelona } from '@trav/agent';
import type { Group, IsoDateTime, Member, MemberRole, SplitStyle, Stores, Trip } from '@trav/core';
import { DEFAULT_GROUP_SETTINGS, defaultSpendingPolicy, ledger, money, safety } from '@trav/core';
import { createSystemClock } from './clock.js';
import { looksLikeAddress } from './relayState.js';

export const RELAY_CHANNEL_KIND = 'imessage_relay';

/** The demo's member → fictional address map (the order of `BARCELONA.members`). */
export function barcelonaAddresses(): ReadonlyMap<string, string> {
  return new Map(BARCELONA.members.map((m, i) => [m.memberId, fictionalAddress(i)]));
}

/** Seeds Barcelona (if absent) and moves it onto the relay. Returns the member → address map. */
export function seedBarcelonaOnRelay(stores: Stores): ReadonlyMap<string, string> {
  const addresses = barcelonaAddresses();
  if (stores.group.groups.get(BARCELONA.groupId) !== undefined) return addresses;
  seedBarcelona(stores);
  const g = stores.group.groups.get(BARCELONA.groupId)!;
  stores.group.groups.update({ ...g, channelKind: RELAY_CHANNEL_KIND });
  for (const m of stores.group.members.listByGroup(BARCELONA.groupId)) {
    stores.group.members.upsert({ ...m, senderId: addresses.get(m.memberId)! });
  }
  return addresses;
}

// ---------- the groups file ----------

export interface ProvisionedMember {
  readonly memberId: string;
  readonly name: string;
  /**
   * The member's first handle (E.164 phone or Apple ID email, normalized):
   * their `senderId` in the stores.
   */
  readonly address: string;
  /**
   * T-231: every handle this person texts from, `address` first (normalized:
   * emails lowercased, phones without spaces, dashes or parentheses). Each one
   * is the same member for inbound messages, roster changes and DMs.
   * `parseGroupsFile` always fills it; absent means `[address]`.
   */
  readonly addresses?: readonly string[];
  readonly role?: 'lead' | 'member';
  /**
   * T-240 r2 (SAFETY §2.7.1 B5): words the group uses for this person
   * besides their name ("dad", "mum"). Lowercase single words, at most
   * `MAX_ALIASES`, never shared by two members or equal to another member's
   * name. An adults-only ask ("somewhere for me and dad") recognises a
   * confirmed adult by name or by one of these, and nothing else.
   */
  readonly aliases?: readonly string[];
  /**
   * YYYY-MM-DD. Without it the member's age is unknown (no roast mode,
   * family-safe plans). T-283: a date that is not a real calendar day, is
   * after today or is more than 120 years ago refuses the whole file.
   */
  readonly birthDate?: string;
  /**
   * T-230: what they like on a trip, free text ("history, scenic views, no
   * clubs"). Stored as their own private preferences instead of asking them.
   * Without it, Trav asks once in DM at the group's first "@trav hi".
   */
  readonly preferences?: string;
  /**
   * T-244 r2 (D-081): this person runs this Mac's Trav. Only they get
   * Trav's own running cost ("spend" in their DM) and the 80% / 100% budget
   * DMs. An adult only: a `birthDate` 18 or more years ago, or the group's
   * `allAdults: true` with no `birthDate`; anything else refuses the file.
   * Nobody flagged on the machine: the adult leads (doctor WARN).
   */
  readonly operator?: boolean;
}

export interface ProvisionedTrip {
  readonly tripId: string;
  readonly name: string;
  readonly city: string;
  readonly countryCode: string;
  readonly timeZone: string;
  readonly startDate: string;
  readonly endDate: string;
  /**
   * T-226: `friends` splits evenly (balances, settle-up); `family` is one pot
   * (totals and budget, never who owes whom). Default: `friends`, or one pot
   * when someone on the trip is under 18 (VOICE §8).
   */
  readonly splitStyle?: SplitStyle;
  /** T-226: the whole-trip budget in the group currency's minor units (150000 = €1,500). */
  readonly budgetMinor?: number;
}

export interface ProvisionedGroup {
  readonly groupId: string;
  readonly name: string;
  /** The relay's chat id for the group thread. */
  readonly chatId: string;
  readonly currency: string;
  /** Per-person auto-buy cap in minor units (default: the core default policy). */
  readonly perPersonAutoCapMinor?: number;
  readonly members: readonly ProvisionedMember[];
  readonly trip?: ProvisionedTrip;
  /**
   * T-232 (D-063): the morning message's ideas section. Default on for a
   * provisioned group (a lead or member can still say "@trav no morning ideas").
   */
  readonly morningIdeas?: boolean;
  /** T-232: the morning message's local trip time, "HH:MM" between 06:00 and 12:00 (default 10:00). */
  readonly morningTime?: string;
  /**
   * T-277 r2: `true` forces family mode on (`settings.familyModeForced`):
   * the all-ages screens and the meaning check run whatever the birth dates
   * say. Only ever turns it on; absent or `false` leaves it as stored.
   */
  readonly familyMode?: boolean;
  /**
   * T-277 r2: the owner's statement that every listed member without a
   * `birthDate` is an adult (`settings.allAdultsConfirmed`). Never overrides
   * a known under-18 birth date: that member still turns family mode on.
   */
  readonly allAdults?: boolean;
}

const ID = /^[a-z][a-z0-9_]{1,63}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;

class ProvisionError extends Error {
  override readonly name = 'ProvisionError';
}

function obj(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new ProvisionError(`${path} must be an object`);
  }
  return v as Record<string, unknown>;
}

function str(o: Record<string, unknown>, key: string, path: string, re?: RegExp): string {
  const v = o[key];
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > 200) {
    throw new ProvisionError(`${path}.${key} must be a non-empty string`);
  }
  if (re !== undefined && !re.test(v)) throw new ProvisionError(`${path}.${key} is malformed`);
  return v.trim();
}

function optStr(
  o: Record<string, unknown>,
  key: string,
  path: string,
  re?: RegExp,
): string | undefined {
  return o[key] === undefined ? undefined : str(o, key, path, re);
}

/** Free text up to 500 characters (T-230 `preferences`). */
function optLongStr(o: Record<string, unknown>, key: string, path: string): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.trim().length === 0 || v.length > 500) {
    throw new ProvisionError(`${path}.${key} must be a non-empty string of at most 500 characters`);
  }
  return v.trim();
}

/** T-240 r2: name aliases one member may list. */
export const MAX_ALIASES = 5;
/** One alias: a lowercase word of letters (an apostrophe or hyphen inside is fine). */
const ALIAS = /^\p{Ll}[\p{Ll}'-]{0,19}$/u;
/**
 * Words that can never be one person's alias: they mean the sender, a group,
 * or a child (an alias like "kids" would make "the kids" read as one adult).
 */
const RESERVED_ALIASES: ReadonlySet<string> = new Set([
  'me',
  'i',
  'myself',
  'we',
  'us',
  'our',
  'you',
  'everyone',
  'everybody',
  'all',
  'the',
  'and',
  'adults',
  'adult',
  'grown-ups',
  'parents',
  'family',
  'kids',
  'kid',
  'children',
  'child',
  'minor',
  'minors',
  'teen',
  'teens',
  'baby',
  'trav',
  'she',
  'he',
  'her',
  'him',
  'they',
  'them',
]);
const MOM_FOLD: ReadonlySet<string> = new Set(['mom', 'mum', 'mam']);
const foldAlias = (w: string): string => (MOM_FOLD.has(w) ? 'mom' : w);

/** Handles one member may list (a phone and a few Apple ID emails). */
export const MAX_ADDRESSES = 5;

/**
 * T-231 r3 #8: a phone number in the form a server can report it in when it
 * isn't `+` international (`5551234567`, `00351912345678`; separators
 * stripped). Accepted as a further handle so a message from it maps to the
 * member, but never as a member's first handle: a DM can't go to it.
 */
export const REPORTED_PHONE = /^(?:00)?[1-9]\d{6,14}$/;

/** T-231: every handle of a provisioned member, normalized, `address` first. */
export function addressesOf(pm: ProvisionedMember): readonly string[] {
  return [...new Set([pm.address, ...(pm.addresses ?? [])].map(normalizeRelayAddress))];
}

/** T-240 r2: a member's `aliases` (absent ⇒ none). Names the field, never the value. */
function parseAliases(raw: unknown, mp: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ALIASES) {
    throw new ProvisionError(
      `${mp}.aliases must be an array of at most ${String(MAX_ALIASES)} words`,
    );
  }
  const out: string[] = [];
  for (const [i, v] of raw.entries()) {
    const at = `${mp}.aliases[${String(i)}]`;
    const w = typeof v === 'string' ? v.trim().toLowerCase().replace(/[‘’]/gu, "'") : '';
    if (!ALIAS.test(w)) throw new ProvisionError(`${at} must be one lowercase word, like "dad"`);
    if (RESERVED_ALIASES.has(w)) {
      throw new ProvisionError(
        `${at} is a word for a group, a child or the sender, not one person`,
      );
    }
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/**
 * T-240 r2: in one group, an alias may not be listed for two members, and may
 * not be another member's name (any word of it). mom / mum / mam count as one.
 */
function checkAliases(members: readonly ProvisionedMember[], p: string): void {
  const owner = new Map<string, number>();
  for (const [mi, m] of members.entries())
    for (const w of m.aliases ?? []) {
      const k = foldAlias(w);
      const prev = owner.get(k);
      if (prev !== undefined && prev !== mi) {
        throw new ProvisionError(
          `${p}.members[${String(mi)}].aliases lists a word members[${String(prev)}] also lists`,
        );
      }
      owner.set(k, mi);
    }
  for (const [mi, m] of members.entries()) {
    const own = m.name.toLowerCase().split(/\s+/u).map(foldAlias);
    for (const w of own) {
      const other = owner.get(w);
      if (other !== undefined && other !== mi) {
        throw new ProvisionError(
          `${p}.members[${String(other)}].aliases lists the name of members[${String(mi)}]`,
        );
      }
    }
  }
}

// ---------- T-277 r2/r3: family mode from the groups file ----------

/** What a start changed or refused about ages (r3: for the log and the family notice). */
export interface ProvisionReport {
  /** Stored groups that were not in family mode before this start and are now. */
  readonly familyModeOn: string[];
  /** A stored under-18 member whose file birth date says 18 or over: kept under 18. */
  readonly ageMismatches: { readonly groupId: string; readonly memberId: string }[];
  /**
   * T-283: a stored adult whose stored birth date can't be read (not a real
   * date, in the future, implausibly old): moved to an unknown age.
   */
  readonly ageRepaired: { readonly groupId: string; readonly memberId: string }[];
}

export function emptyProvisionReport(): ProvisionReport {
  return { familyModeOn: [], ageMismatches: [], ageRepaired: [] };
}

/**
 * T-283: the band a provisioned birth date gives. A date `ageOn` can't read
 * (not a real day, in the future, implausibly old) is an unknown age, never
 * an adult; the parser refuses such a date, this is the second line.
 */
function bandFromBirthDate(member: Member, now: IsoDateTime): 'under18' | 'adult' | 'unknown' {
  if (safety.ageOn(member, now) === undefined) return 'unknown';
  return safety.isMinor(member, now) ? 'under18' : 'adult';
}

/**
 * T-283: a store written before the birth-date check. A stored member whose
 * band is 'adult' and whose stored birth date can't be read (a typo such as
 * "2012-20-01" made them a confirmed adult) is moved to an unknown age, and
 * the unreadable date is dropped, so the doctor reports the group as
 * unprotected until the file gives a real date (applied right after this) or
 * says "familyMode": true. Audited `settings.changed{setting: 'memberAge',
 * memberId, before: 'adult', after: 'unknown', source: 'birth_date_unreadable'}`,
 * actor trav: bands only, never the date. A stored 'under18' is never touched.
 */
function repairUnreadableBirthDates(
  stores: Stores,
  groupId: string,
  now: IsoDateTime,
  report: ProvisionReport,
): void {
  const tripId = stores.group.trips.current(groupId, now)?.tripId ?? null;
  for (const stored of stores.group.members.listByGroup(groupId)) {
    if (stored.ageBand !== 'adult' || !safety.hasUnreadableBirthDate(stored, now)) continue;
    const { birthDate: _unreadable, ...rest } = stored;
    stores.group.members.upsert({ ...rest, ageBand: 'unknown' });
    report.ageRepaired.push({ groupId, memberId: stored.memberId });
    stores.group.audit.append({
      groupId,
      tripId,
      type: 'settings.changed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: {
        setting: 'memberAge',
        memberId: stored.memberId,
        before: 'adult',
        after: 'unknown',
        source: 'birth_date_unreadable',
      },
    });
  }
}

/**
 * r3 #1a: a stored member's age from the file, on every start. The file's
 * birth date is applied when the stored member has no known age, or when it
 * makes them under 18 and the store does not. Never from under 18 to adult:
 * that is kept and reported as a mismatch. Audited `settings.changed
 * {setting: 'memberAge', memberId, before, after, source: 'groups_file'}`,
 * actor trav: age bands, never the date.
 */
function applyFileBirthDates(
  stores: Stores,
  spec: ProvisionedGroup,
  now: IsoDateTime,
  report: ProvisionReport,
): void {
  const tripId = stores.group.trips.current(spec.groupId, now)?.tripId ?? null;
  for (const pm of spec.members) {
    if (pm.birthDate === undefined) continue;
    const stored = stores.group.members.get(pm.memberId);
    if (stored === undefined || stored.groupId !== spec.groupId) continue;
    const fromFile: Member = { ...stored, birthDate: pm.birthDate, ageBand: 'unknown' };
    // T-283: a date `ageOn` can't read says nothing (the parser refuses it; this is the second line).
    if (bandFromBirthDate(fromFile, now) === 'unknown') continue;
    const fileMinor = safety.isMinor(fromFile, now);
    const storedMinor = safety.isMinor(stored, now);
    if (storedMinor && !fileMinor) {
      report.ageMismatches.push({ groupId: spec.groupId, memberId: stored.memberId });
      continue;
    }
    const apply = safety.isAgeUnknown(stored, now) || (fileMinor && !storedMinor);
    if (!apply) continue;
    const ageBand = fileMinor ? 'under18' : 'adult';
    stores.group.members.upsert({ ...stored, birthDate: pm.birthDate, ageBand });
    stores.group.audit.append({
      groupId: spec.groupId,
      tripId,
      type: 'settings.changed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: {
        setting: 'memberAge',
        memberId: stored.memberId,
        before: stored.ageBand,
        after: ageBand,
        source: 'groups_file',
      },
    });
  }
}

/**
 * The file's `familyMode` / `allAdults`, applied on every start after the
 * birth dates (they only ever add protection or state what the owner said):
 *  - `familyMode: true` sets `familyModeForced` (never cleared from here).
 *  - `allAdults: true` sets `allAdultsConfirmed` only when no active member is
 *    under 18 and every active member whose age is unknown is one the file
 *    lists (someone who joined in chat is not covered by it).
 */
function applyAgeStatements(stores: Stores, spec: ProvisionedGroup, now: IsoDateTime): void {
  const group = stores.group.groups.get(spec.groupId);
  if (group === undefined) return;
  const all = stores.group.members.listByGroup(spec.groupId);
  const members = all.filter((m) => m.active && m.leftAt === undefined && m.role !== 'guest');
  // T-283: the statement covers members the file lists WITHOUT a birth date;
  // one listed with a date that can't be read is not covered (never adult).
  const listed = new Set(
    spec.members.filter((m) => m.birthDate === undefined).map((m) => m.memberId),
  );
  const forced = spec.familyMode === true && !group.settings.familyModeForced;
  const adults =
    spec.allAdults === true &&
    !group.settings.allAdultsConfirmed &&
    !safety.groupHasMinor(all, now) &&
    members.every((m) => !safety.isAgeUnknown(m, now) || listed.has(m.memberId));
  if (!forced && !adults) return;
  stores.group.groups.update({
    ...group,
    settings: {
      ...group.settings,
      ...(forced ? { familyModeForced: true } : {}),
      ...(adults ? { allAdultsConfirmed: true } : {}),
    },
  });
  // Safety state: audited like a chat command, actor trav, source the file.
  const tripId = stores.group.trips.current(spec.groupId, now)?.tripId ?? null;
  for (const setting of [
    ...(forced ? ['familyModeForced' as const] : []),
    ...(adults ? ['allAdultsConfirmed' as const] : []),
  ]) {
    stores.group.audit.append({
      groupId: spec.groupId,
      tripId,
      type: 'settings.changed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: { setting, before: false, after: true, source: 'groups_file' },
    });
  }
}

export interface FamilyModeStatus {
  /** Family mode is on (`isFamilyMode`). */
  readonly on: boolean;
  /** Off, with an age nobody has confirmed (`groupAgeUnconfirmed`): a minor among them is not protected. */
  readonly unprotected: boolean;
  /** SC-52: active members known to be under 18 (a birth date or an under-18 age band). */
  readonly minors: number;
  /** One line, ids and counts only: `grp_tci family mode ON (1 member under 18)`. */
  readonly note: string;
}

const membersCount = (n: number): string => `${String(n)} member${n === 1 ? '' : 's'}`;

/**
 * r3 #1b: a group's family mode as the server runs it, from the stored group
 * and members (after provisioning). Counts every active stored member,
 * listed in the file or not (a newcomer who joined in chat counts). Pure.
 */
export function familyModeStatusOf(
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): FamilyModeStatus {
  const active = members.filter((m) => m.active && m.leftAt === undefined);
  const minors = active.filter((m) => safety.isMinor(m, now)).length;
  const unknown = active.filter((m) => m.role !== 'guest' && safety.isAgeUnknown(m, now)).length;
  const id = group.groupId;
  if (safety.isFamilyMode(group, members, now))
    return {
      on: true,
      unprotected: false,
      minors,
      note:
        minors > 0
          ? `${id} family mode ON (${membersCount(minors)} under 18)`
          : `${id} family mode ON (familyMode set)`,
    };
  if (safety.groupAgeUnconfirmed(group, members, now))
    return {
      on: false,
      unprotected: true,
      minors,
      note: `${id} family mode OFF, ${membersCount(Math.max(unknown, 1))} with no birth date: an under-18 member without a birth date is NOT protected`,
    };
  if (unknown === 0)
    return {
      on: false,
      unprotected: false,
      minors,
      note: `${id} family mode OFF (every member is 18 or over)`,
    };
  return {
    on: false,
    unprotected: false,
    minors,
    note: `${id} family mode OFF (${membersCount(unknown)} with no birth date, stated adults)`,
  };
}

/**
 * What the server's next start makes of each group: `provisionGroups` run on
 * a copy (`stores`, already holding what is stored, or empty), then
 * `familyModeStatusOf` per group. Writes only to the stores it is given.
 */
export function familyModeAfterStart(
  stores: Stores,
  groups: readonly ProvisionedGroup[],
  now: IsoDateTime,
): { readonly states: readonly FamilyModeStatus[]; readonly report: ProvisionReport } {
  const report = emptyProvisionReport();
  provisionGroups(stores, groups, now, report);
  const states = groups.map((g) =>
    familyModeStatusOf(
      stores.group.groups.get(g.groupId)!,
      stores.group.members.listByGroup(g.groupId),
      now,
    ),
  );
  return { states, report };
}

// ---------- end T-277 r2/r3 ----------

/**
 * T-283: a member's `birthDate`, which must be a real calendar day
 * (YYYY-MM-DD, month before day), not after today and at most 120 years ago
 * (`safety.birthDateIssue`). A wrong date never becomes an age: before T-283
 * "2012-20-01" read as a confirmed adult. The error names the field path and
 * the group and member ids, never the name, a handle or the date.
 */
function birthDateOf(
  m: Record<string, unknown>,
  mp: string,
  ids: string,
  now: IsoDateTime,
): string | undefined {
  const birthDate = optStr(m, 'birthDate', mp);
  if (birthDate === undefined) return undefined;
  const issue = safety.birthDateIssue(birthDate, now);
  if (issue === undefined) return birthDate;
  const why =
    issue === 'in_the_future'
      ? 'is after today'
      : issue === 'too_old'
        ? `is more than ${String(safety.MAX_PLAUSIBLE_AGE)} years ago`
        : 'is not a real date (YYYY-MM-DD, month before day)';
  throw new ProvisionError(
    `${mp}.birthDate (${ids}) ${why}: fix it, or remove it and set "familyMode": true if they are under 18`,
  );
}

/**
 * T-244 r2: an operator is an adult. A `birthDate` under 18 refuses the
 * file; so does no `birthDate` unless the group says `allAdults: true`. The
 * error names the field path and the ids, never a name, handle or date.
 */
function checkOperators(
  members: readonly ProvisionedMember[],
  allAdults: boolean,
  p: string,
  groupId: string,
  now: IsoDateTime,
): void {
  for (const [mi, pm] of members.entries()) {
    if (pm.operator !== true) continue;
    const mp = `${p}.members[${String(mi)}]`;
    const ids = `${groupId} ${pm.memberId}`;
    if (pm.birthDate === undefined) {
      if (allAdults) continue;
      throw new ProvisionError(
        `${mp}.operator (${ids}) needs an adult: add their birthDate, or set "allAdults": true on the group`,
      );
    }
    const probe: Member = {
      memberId: pm.memberId,
      groupId,
      displayName: pm.memberId,
      role: 'member',
      active: true,
      senderId: pm.address,
      ageBand: 'unknown',
      joinedAt: now,
      birthDate: pm.birthDate,
    };
    if (bandFromBirthDate(probe, now) !== 'adult') {
      throw new ProvisionError(
        `${mp}.operator (${ids}) is under 18: an operator must be an adult, so remove the flag`,
      );
    }
  }
}

/**
 * T-244 r2: who runs Trav, for the spend answer and the budget DMs
 * (`@trav/agent` `SpendPeople`). `operators`: members flagged
 * `"operator": true`, in file order. `leads`: members whose file role is
 * `lead` (the first member when no role is given), in file order, the
 * fallback when nobody is flagged. `allAdultsGroups` (T-307): the groups the
 * file marks `"allAdults": true`, the only way a lead with no birth date
 * counts as a confirmed adult for the fallback (never "everyone's 18+" said
 * in the chat).
 */
export function spendPeopleOf(groups: readonly ProvisionedGroup[]): {
  readonly operators: readonly string[];
  readonly leads: readonly string[];
  readonly allAdultsGroups: readonly string[];
} {
  const operators: string[] = [];
  const leads: string[] = [];
  const allAdultsGroups: string[] = [];
  for (const g of groups) {
    if (g.allAdults === true) allAdultsGroups.push(g.groupId);
    for (const [i, pm] of g.members.entries()) {
      if (pm.operator === true) operators.push(pm.memberId);
      if ((pm.role ?? (i === 0 ? 'lead' : 'member')) === 'lead') leads.push(pm.memberId);
    }
  }
  return { operators, leads, allAdultsGroups };
}

/**
 * Parses and validates a groups file's JSON. Pure: `now` (default the system
 * clock) is only used to refuse a birth date after today (T-283).
 */
export function parseGroupsFile(
  json: unknown,
  now: IsoDateTime = createSystemClock().now(),
): ProvisionedGroup[] {
  const root = obj(json, 'groups file');
  const list = root['groups'];
  if (!Array.isArray(list)) throw new ProvisionError('groups file.groups must be an array');
  const groupIds = new Set<string>();
  const chatIds = new Set<string>();
  const memberIds = new Set<string>();
  return list.map((raw, gi) => {
    const p = `groups[${String(gi)}]`;
    const g = obj(raw, p);
    const groupId = str(g, 'groupId', p, ID);
    const chatId = str(g, 'chatId', p);
    if (groupIds.has(groupId)) throw new ProvisionError(`${p}.groupId is a duplicate`);
    if (chatIds.has(chatId)) throw new ProvisionError(`${p}.chatId is a duplicate`);
    groupIds.add(groupId);
    chatIds.add(chatId);
    const cap = g['perPersonAutoCapMinor'];
    if (cap !== undefined && (!Number.isInteger(cap) || (cap as number) < 0)) {
      throw new ProvisionError(`${p}.perPersonAutoCapMinor must be a non-negative integer`);
    }
    const rawMembers = g['members'];
    if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
      throw new ProvisionError(`${p}.members must be a non-empty array`);
    }
    const addresses = new Set<string>();
    const members = rawMembers.map((rm, mi): ProvisionedMember => {
      const mp = `${p}.members[${String(mi)}]`;
      const m = obj(rm, mp);
      const memberId = str(m, 'memberId', mp, ID);
      if (memberIds.has(memberId)) throw new ProvisionError(`${mp}.memberId is a duplicate`);
      memberIds.add(memberId);
      // T-231: `address` (one) and/or `addresses` (several handles for one
      // person: a phone and Apple ID emails). The first is the member's own
      // id in the stores; every one maps to the same member.
      const own: string[] = [];
      const take = (raw: string, at: string): void => {
        const a = normalizeRelayAddress(raw);
        const first = own.length === 0;
        if (!looksLikeAddress(a)) {
          if (!REPORTED_PHONE.test(a)) {
            throw new ProvisionError(
              `${at} must be a +international number (+ and the country code), an email, or a number exactly as pnpm server:doctor --chats reports it`,
            );
          }
          if (first) {
            throw new ProvisionError(
              `${at} is a number without +: put the person's +international number or email first, then this one`,
            );
          }
        }
        if (addresses.has(a)) throw new ProvisionError(`${at} is a duplicate`);
        addresses.add(a);
        own.push(a);
      };
      if (m['address'] !== undefined || m['addresses'] === undefined) {
        take(str(m, 'address', mp), `${mp}.address`);
      }
      const list = m['addresses'];
      if (list !== undefined) {
        if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ADDRESSES) {
          throw new ProvisionError(
            `${mp}.addresses must be a non-empty array of at most ${String(MAX_ADDRESSES)}`,
          );
        }
        for (const [ai, raw] of list.entries()) {
          const at = `${mp}.addresses[${String(ai)}]`;
          if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 200) {
            throw new ProvisionError(`${at} must be a non-empty string`);
          }
          // The same handle in `address` and `addresses` is allowed once.
          if (own.includes(normalizeRelayAddress(raw))) continue;
          take(raw, at);
        }
      }
      const address = own[0]!;
      const role = optStr(m, 'role', mp);
      if (role !== undefined && role !== 'lead' && role !== 'member') {
        throw new ProvisionError(`${mp}.role must be lead or member`);
      }
      const birthDate = birthDateOf(m, mp, `${groupId} ${memberId}`, now);
      // T-244 r2: the operator flag, a boolean (checked for an adult below, with `allAdults`).
      const operator = m['operator'];
      if (operator !== undefined && typeof operator !== 'boolean') {
        throw new ProvisionError(`${mp}.operator must be true or false`);
      }
      const preferences = optLongStr(m, 'preferences', mp);
      const aliases = parseAliases(m['aliases'], mp);
      return {
        memberId,
        name: str(m, 'name', mp),
        address,
        addresses: own,
        ...(role !== undefined ? { role } : {}),
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(birthDate !== undefined ? { birthDate } : {}),
        ...(preferences !== undefined ? { preferences } : {}),
        ...(operator === true ? { operator: true } : {}),
      };
    });
    checkAliases(members, p);
    let trip: ProvisionedTrip | undefined;
    if (g['trip'] !== undefined) {
      const tp = `${p}.trip`;
      const t = obj(g['trip'], tp);
      const splitStyle = optStr(t, 'splitStyle', tp);
      if (splitStyle !== undefined && splitStyle !== 'friends' && splitStyle !== 'family') {
        throw new ProvisionError(`${tp}.splitStyle must be friends or family`);
      }
      const budgetMinor = t['budgetMinor'];
      if (
        budgetMinor !== undefined &&
        (!Number.isSafeInteger(budgetMinor) || (budgetMinor as number) <= 0)
      ) {
        throw new ProvisionError(`${tp}.budgetMinor must be a positive integer`);
      }
      trip = {
        tripId: str(t, 'tripId', tp, ID),
        name: str(t, 'name', tp),
        city: str(t, 'city', tp),
        countryCode: str(t, 'countryCode', tp, COUNTRY),
        timeZone: str(t, 'timeZone', tp),
        startDate: str(t, 'startDate', tp, DATE),
        endDate: str(t, 'endDate', tp, DATE),
        ...(splitStyle !== undefined ? { splitStyle } : {}),
        ...(budgetMinor !== undefined ? { budgetMinor: budgetMinor as number } : {}),
      };
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: trip.timeZone });
      } catch {
        throw new ProvisionError(`${tp}.timeZone is not a known time zone`);
      }
      if (trip.endDate < trip.startDate)
        throw new ProvisionError(`${tp}.endDate is before startDate`);
    }
    // T-232: the morning message.
    const ideas = g['morningIdeas'];
    if (ideas !== undefined && typeof ideas !== 'boolean') {
      throw new ProvisionError(`${p}.morningIdeas must be true or false`);
    }
    // T-277 r2: family mode and the adults statement, booleans only.
    const familyMode = g['familyMode'];
    if (familyMode !== undefined && typeof familyMode !== 'boolean') {
      throw new ProvisionError(`${p}.familyMode must be true or false`);
    }
    const allAdults = g['allAdults'];
    if (allAdults !== undefined && typeof allAdults !== 'boolean') {
      throw new ProvisionError(`${p}.allAdults must be true or false`);
    }
    checkOperators(members, allAdults === true, p, groupId, now);
    const morningTime = optStr(g, 'morningTime', p);
    if (morningTime !== undefined && morningIdeas.parseMorningTime(morningTime) === undefined) {
      throw new ProvisionError(`${p}.morningTime must be "HH:MM" between 06:00 and 12:00`);
    }
    return {
      groupId,
      name: str(g, 'name', p),
      chatId,
      currency: str(g, 'currency', p, CURRENCY),
      ...(cap !== undefined ? { perPersonAutoCapMinor: cap as number } : {}),
      members,
      ...(trip !== undefined ? { trip } : {}),
      ...(ideas !== undefined ? { morningIdeas: ideas } : {}),
      ...(familyMode !== undefined ? { familyMode } : {}),
      ...(allAdults !== undefined ? { allAdults } : {}),
      ...(morningTime !== undefined
        ? {
            morningTime: morningIdeas.formatMorningTime(
              morningIdeas.parseMorningTime(morningTime)!,
            ),
          }
        : {}),
    };
  });
}

export function readGroupsFile(
  path: string,
  now: IsoDateTime = createSystemClock().now(),
): ProvisionedGroup[] {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ProvisionError('the groups file is missing or not JSON');
  }
  return parseGroupsFile(json, now);
}

/**
 * Was `setting` changed in chat for this trip? Every chat change is audited
 * as `settings.changed` by a member (`settings/flow.ts`), and the audit log
 * persists, so this holds across restarts.
 */
function changedInChat(
  stores: Stores,
  groupId: string,
  tripId: string,
  setting: 'splitStyle' | 'tripBudget',
): boolean {
  return stores.group.audit
    .listByGroup(groupId)
    .some(
      (e) =>
        e.type === 'settings.changed' &&
        e.actor.kind === 'member' &&
        e.payload['setting'] === setting &&
        (e.tripId === null || e.tripId === tripId),
    );
}

/**
 * Writes whatever is not stored yet. Returns the group ids it created. Never
 * overwrites a stored value: the group's caps and members are written only
 * when they are created; the trip's split style and budget only fill a gap
 * nobody chose in chat.
 */
export function provisionGroups(
  stores: Stores,
  groups: readonly ProvisionedGroup[],
  now: IsoDateTime,
  report: ProvisionReport = emptyProvisionReport(),
): string[] {
  const created: string[] = [];
  for (const spec of groups) {
    const existing = stores.group.groups.get(spec.groupId);
    const familyBefore =
      existing !== undefined &&
      safety.isFamilyMode(existing, stores.group.members.listByGroup(spec.groupId), now);
    if (existing === undefined) {
      const byChat = stores.group.groups.getByConversation(spec.chatId);
      if (byChat !== undefined) {
        throw new ProvisionError(`chat of ${spec.groupId} already belongs to another group`);
      }
      const policy = defaultSpendingPolicy(spec.groupId, spec.currency);
      const group: Group = {
        groupId: spec.groupId,
        name: spec.name,
        conversationId: spec.chatId,
        channelKind: RELAY_CHANNEL_KIND,
        currency: spec.currency,
        // T-232 (D-063): morning ideas on by default for a provisioned group.
        settings: {
          ...DEFAULT_GROUP_SETTINGS,
          morningIdeas: spec.morningIdeas ?? true,
          ...(spec.morningTime !== undefined ? { morningTime: spec.morningTime } : {}),
        },
        spendingPolicy:
          spec.perPersonAutoCapMinor !== undefined
            ? { ...policy, perPersonAutoCapMinor: spec.perPersonAutoCapMinor }
            : policy,
        createdAt: now,
      };
      stores.group.groups.create(group);
      created.push(spec.groupId);
    } else if (
      existing.settings.morningIdeas === undefined ||
      (existing.settings.morningTime === undefined && spec.morningTime !== undefined)
    ) {
      // T-232: a group stored before the morning settings existed gets them
      // once; a value already set (the file's or a chat command's) is kept.
      stores.group.groups.update({
        ...existing,
        settings: {
          ...existing.settings,
          morningIdeas: existing.settings.morningIdeas ?? spec.morningIdeas ?? true,
          ...(existing.settings.morningTime === undefined && spec.morningTime !== undefined
            ? { morningTime: spec.morningTime }
            : {}),
        },
      });
    }
    for (const [i, pm] of spec.members.entries()) {
      const stored = stores.group.members.get(pm.memberId);
      if (stored !== undefined) {
        // T-240 r2: the file is where aliases live; a changed list is applied on start.
        const want = pm.aliases ?? [];
        const have = stored.nameAliases ?? [];
        if (want.join('\n') !== have.join('\n')) {
          const { nameAliases: _old, ...rest } = stored;
          stores.group.members.upsert(want.length > 0 ? { ...rest, nameAliases: want } : rest);
        }
        continue;
      }
      const role: MemberRole = pm.role ?? (i === 0 ? 'lead' : 'member');
      const base: Member = {
        memberId: pm.memberId,
        groupId: spec.groupId,
        displayName: pm.name,
        role,
        active: true,
        senderId: normalizeRelayAddress(pm.address),
        ageBand: 'unknown',
        joinedAt: now,
        ...(pm.birthDate !== undefined ? { birthDate: pm.birthDate } : {}),
        ...(pm.aliases !== undefined && pm.aliases.length > 0 ? { nameAliases: pm.aliases } : {}),
      };
      // T-283: an unreadable date is stored as no date and an unknown age, never adult.
      const ageBand = pm.birthDate === undefined ? 'unknown' : bandFromBirthDate(base, now);
      if (ageBand === 'unknown' && base.birthDate !== undefined) {
        const { birthDate: _unreadable, ...rest } = base;
        stores.group.members.upsert(rest);
      } else stores.group.members.upsert({ ...base, ageBand });
    }
    // T-283: a stored adult with an unreadable birth date is an unknown age again.
    repairUnreadableBirthDates(stores, spec.groupId, now, report);
    // T-277 r3: file birth dates reach stored members first, so `allAdults` sees them.
    applyFileBirthDates(stores, spec, now, report);
    applyAgeStatements(stores, spec, now);
    if (existing !== undefined && !familyBefore) {
      const g = stores.group.groups.get(spec.groupId)!;
      if (safety.isFamilyMode(g, stores.group.members.listByGroup(spec.groupId), now))
        report.familyModeOn.push(spec.groupId);
    }
    // T-230: each listed member gets the one "what do you like on a trip?" DM
    // (or their preset preferences). Idempotent per member, also for members
    // stored before this field existed.
    for (const pm of spec.members) {
      prefs.queuePrefsAsk(stores, {
        groupId: spec.groupId,
        memberId: pm.memberId,
        now,
        ...(pm.preferences !== undefined ? { seed: pm.preferences } : {}),
      });
    }
    const stored = spec.trip === undefined ? undefined : stores.group.trips.get(spec.trip.tripId);
    if (spec.trip !== undefined && stored !== undefined && stored.groupId === spec.groupId) {
      // T-226: fill in what the stored trip never had; a choice made in chat
      // stays, an "off" included ("@trav budget off" leaves no budget behind,
      // so the audit row is what says it was a choice, r2 review #2).
      let next: Trip = stored;
      if (
        spec.trip.splitStyle !== undefined &&
        stored.splitStyle === undefined &&
        !changedInChat(stores, spec.groupId, stored.tripId, 'splitStyle')
      ) {
        next = ledger.withSplitStyle(next, spec.trip.splitStyle);
      }
      if (
        spec.trip.budgetMinor !== undefined &&
        stored.budget === undefined &&
        !changedInChat(stores, spec.groupId, stored.tripId, 'tripBudget')
      ) {
        next = { ...next, budget: { total: money(spec.trip.budgetMinor, stored.currency) } };
      }
      if (next !== stored) stores.group.trips.update(next);
    }
    if (spec.trip !== undefined && stored === undefined) {
      const lead = spec.members.find((m) => m.role === 'lead') ?? spec.members[0]!;
      const hasMinor = stores.group.members
        .listByGroup(spec.groupId)
        .some((m) => safety.isMinor(m, now));
      const base: Trip = {
        tripId: spec.trip.tripId,
        groupId: spec.groupId,
        name: spec.trip.name,
        city: spec.trip.city,
        countryCode: spec.trip.countryCode,
        timeZone: spec.trip.timeZone,
        startDate: spec.trip.startDate,
        endDate: spec.trip.endDate,
        currency: spec.currency,
        status: 'planning',
        // VOICE §8: a family tab by default when someone on the trip is under 18.
        familyTab: hasMinor,
        createdBy: lead.memberId,
        createdAt: now,
        ...(spec.trip.budgetMinor !== undefined
          ? { budget: { total: money(spec.trip.budgetMinor, spec.currency) } }
          : {}),
      };
      // T-226: the file's split style, when it names one (both fields kept equal).
      const trip =
        spec.trip.splitStyle !== undefined
          ? ledger.withSplitStyle(base, spec.trip.splitStyle)
          : base;
      stores.group.trips.create(trip);
    }
  }
  return created;
}
