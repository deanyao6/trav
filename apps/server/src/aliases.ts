/**
 * T-231: one member, several handles. A person texts from a phone number and
 * from one or more Apple ID emails, and iMessage reports whichever one their
 * device used. The groups file lists them all (`members[].addresses`); the
 * stores keep one `senderId` per member (the first address, D-055 §1). This
 * directory maps every alias of a provisioned member to that `senderId`, so
 *
 * - an inbound message, reaction or tap from an alias is that member's
 *   (`canonicalize` rewrites the sender before the agent or any server
 *   command sees it, so STOP, "delete my data" and the opt-out list all key
 *   on one address);
 * - a roster change never makes a provisioned member "left" while another of
 *   their aliases is still in the chat, and an alias joining is not a newcomer;
 * - a DM to the member goes to the alias they last spoke from, else (r3)
 *   the first listed handle that is in the chat's saved roster, else the
 *   first listed handle (`preferredAddress`, used by the relay's
 *   `resolveContact`). Only a handle a DM can go to (an E.164 number or an
 *   email) is ever picked; the stored `senderId` only when nothing listed is.
 *
 * Built from the groups file at every boot, so adding an alias to the file
 * takes effect on restart (provisioning itself never rewrites stored rows).
 * Only provisioned members have aliases: anyone else is one handle, one row,
 * as before. "Last spoke from" is stored (runtime-wide, ids and addresses
 * only) so it survives a restart, and only ever names one of that member's
 * own listed handles.
 */
import { normalizeRelayAddress } from '@trav/adapters';
import type { InboundEvent } from '@trav/adapters';
import type { Member, Stores } from '@trav/core';
import { isOnboardingPending } from '@trav/core';
import type { ProvisionedGroup } from './provision.js';
import { addressesOf } from './provision.js';
import { ROSTER_NAMESPACE, looksLikeAddress } from './relayState.js';

export const LAST_ALIAS_NAMESPACE = 'member_last_alias';

export interface AliasDirectory {
  /** The member an address is in a group, if it is a provisioned member's alias. */
  memberOf(groupId: string, address: string): Member | undefined;
  /** Every handle of a member (its `senderId` first), or `[]` for one with no aliases. */
  aliasesOf(memberId: string): readonly string[];
  /** For a DM: the one `senderId` this address stands for across groups, if unambiguous. */
  senderIdAnywhere(address: string): string | undefined;
  /** Where a DM to the member goes: the alias they last spoke from, else the first address. */
  preferredAddress(memberId: string): string | undefined;
  /** Notes that the member just spoke from `address` (one of their own aliases only). */
  rememberUsed(memberId: string, address: string): void;
  /** Forgets the "last spoke from" note ("delete my data"). */
  forget(memberId: string): void;
  /**
   * The event as the agent should see it: an alias sender rewritten to the
   * member's `senderId`; `undefined` for a roster change that is only another
   * alias of a member (a join while they're in, a leave while another alias
   * is still in the chat). `roster` is the chat's current participants.
   */
  canonicalize(
    event: InboundEvent,
    groupId: string | undefined,
    roster: () => Promise<readonly string[] | undefined>,
  ): Promise<{
    readonly event?: InboundEvent;
    readonly dropped?: 'alias_join' | 'alias_still_in' | 'roster_unavailable';
  }>;
  /** Pending newcomer rows whose handle is now a listed alias of someone (removed at boot). */
  readonly orphanedNewcomers: readonly Member[];
  /** Completed member rows whose handle is a listed alias of someone else (left alone, logged). */
  readonly conflicts: number;
  /**
   * r3: members whose stored `senderId` is no longer listed in the groups
   * file (ids only). Messages from it still map to them; DMs go to a listed
   * handle. Warned at boot and by the doctor.
   */
  readonly unlistedSenderIds: readonly string[];
}

export function createAliasDirectory(
  stores: Stores,
  groups: readonly ProvisionedGroup[],
): AliasDirectory {
  const runtime = stores.group.runtime;
  /** `<groupId>\n<address>` → memberId. */
  const byAddress = new Map<string, string>();
  const aliases = new Map<string, string[]>();
  const key = (groupId: string, address: string): string =>
    `${groupId}\n${normalizeRelayAddress(address)}`;
  const orphanedNewcomers: Member[] = [];
  let conflicts = 0;
  const unlistedSenderIds: string[] = [];
  /** memberId → the file's own handles, in file order (no stored senderId unless listed). */
  const listedOf = new Map<string, readonly string[]>();

  for (const spec of groups) {
    for (const pm of spec.members) {
      const member = stores.group.members.get(pm.memberId);
      if (member === undefined || member.groupId !== spec.groupId) continue;
      // The stored senderId first (a reordered file never moves who they are).
      const listed = addressesOf(pm);
      const all = [...new Set([member.senderId, ...listed])];
      aliases.set(member.memberId, all);
      listedOf.set(member.memberId, listed);
      if (!listed.includes(normalizeRelayAddress(member.senderId))) {
        unlistedSenderIds.push(member.memberId);
      }
      for (const a of all) {
        byAddress.set(key(spec.groupId, a), member.memberId);
        if (a === member.senderId) continue;
        // Someone already holds this handle as their own row (they spoke from
        // it before it was listed). A pending newcomer has nothing on the tab:
        // its row goes. A finished one is left alone and logged.
        const other = stores.group.members.getBySenderId(spec.groupId, a);
        if (other === undefined || other.memberId === member.memberId) continue;
        if (isOnboardingPending(other)) orphanedNewcomers.push(other);
        else conflicts += 1;
      }
    }
  }

  /** The member's group chat's saved roster (normalized), or empty when none is saved. */
  const savedRosterOf = (memberId: string): ReadonlySet<string> => {
    const m = stores.group.members.get(memberId);
    const chatId = m === undefined ? undefined : stores.group.groups.get(m.groupId)?.conversationId;
    if (chatId === undefined) return new Set();
    const v = runtime.get(ROSTER_NAMESPACE, null, chatId)?.value as
      { readonly participants?: unknown } | undefined;
    const list = Array.isArray(v?.participants) ? (v.participants as unknown[]) : [];
    return new Set(
      list.filter((a): a is string => typeof a === 'string').map(normalizeRelayAddress),
    );
  };

  const memberOf = (groupId: string, address: string): Member | undefined => {
    const id = byAddress.get(key(groupId, address));
    return id === undefined ? undefined : stores.group.members.get(id);
  };

  const senderIdAnywhere = (address: string): string | undefined => {
    const found = new Set<string>();
    for (const g of stores.group.groups.list()) {
      const m = memberOf(g.groupId, address);
      if (m !== undefined) found.add(m.senderId);
    }
    return found.size === 1 ? [...found][0] : undefined;
  };

  const rememberUsed = (memberId: string, address: string): void => {
    const a = normalizeRelayAddress(address);
    const own = aliases.get(memberId);
    if (own === undefined || !own.includes(a)) return;
    const prev = runtime.get(LAST_ALIAS_NAMESPACE, null, memberId)?.value as
      { readonly address?: unknown } | undefined;
    if (prev?.address === a) return;
    runtime.put({
      namespace: LAST_ALIAS_NAMESPACE,
      groupId: null,
      key: memberId,
      value: { address: a },
    });
  };

  return {
    memberOf,
    aliasesOf: (memberId) => aliases.get(memberId) ?? [],
    senderIdAnywhere,
    preferredAddress(memberId) {
      const own = aliases.get(memberId);
      if (own === undefined) return undefined;
      const v = runtime.get(LAST_ALIAS_NAMESPACE, null, memberId)?.value as
        { readonly address?: unknown } | undefined;
      // Only ever one of the member's own handles, and one a DM can go to.
      if (
        typeof v?.address === 'string' &&
        own.includes(v.address) &&
        looksLikeAddress(v.address)
      ) {
        return v.address;
      }
      const listed = (listedOf.get(memberId) ?? []).filter(looksLikeAddress);
      // r3 #4: before they've spoken, the listed handle that is in the chat.
      const inChat = savedRosterOf(memberId);
      const present = listed.find((a) => inChat.has(a));
      if (present !== undefined) return present;
      // r3 #5: a stored senderId no longer listed is not where a DM goes.
      return listed[0] ?? own[0];
    },
    rememberUsed,
    forget(memberId) {
      runtime.delete(LAST_ALIAS_NAMESPACE, null, memberId);
    },
    async canonicalize(event, groupId, roster) {
      if (event.type === 'member_joined' || event.type === 'member_left') {
        if (groupId === undefined || event.participant.isTrav) return { event };
        const member = memberOf(groupId, event.participant.handle);
        if (member === undefined) return { event };
        if (event.type === 'member_joined') {
          // Another handle of someone who is in: not a newcomer, not news.
          if (member.active && member.leftAt === undefined) return { dropped: 'alias_join' };
          return {
            event: { ...event, participant: { ...event.participant, handle: member.senderId } },
          };
        }
        const listed = await roster();
        const own = aliases.get(member.memberId) ?? [];
        // r3 #7: with several handles and no roster to check, a leave can't
        // be told from "one of their handles left": keep them, log it.
        if (listed === undefined && own.length > 1) return { dropped: 'roster_unavailable' };
        const present = new Set(listed ?? []);
        if (own.some((a) => present.has(a))) return { dropped: 'alias_still_in' };
        return {
          event: { ...event, participant: { ...event.participant, handle: member.senderId } },
        };
      }
      if (!('sender' in event)) return { event };
      const raw = event.sender;
      const member =
        event.lane === 'group' && groupId !== undefined
          ? memberOf(groupId, raw)
          : (() => {
              const senderId = senderIdAnywhere(raw);
              if (senderId === undefined) return undefined;
              for (const g of stores.group.groups.list()) {
                const m = memberOf(g.groupId, raw);
                if (m !== undefined && m.senderId === senderId) return m;
              }
              return undefined;
            })();
      if (member === undefined) return { event };
      // Every row this person is (one per group) now prefers this handle for DMs.
      for (const g of stores.group.groups.list()) {
        const m = memberOf(g.groupId, raw);
        if (m !== undefined && m.senderId === member.senderId) rememberUsed(m.memberId, raw);
      }
      return member.senderId === raw ? { event } : { event: { ...event, sender: member.senderId } };
    },
    orphanedNewcomers,
    conflicts,
    unlistedSenderIds,
  };
}
