/**
 * T-229 r2: each member's DM thread id as the line last reported it, kept
 * across restarts. On newer macOS BlueBubbles reports a one-to-one chat as
 * `any;-;<address>` rather than `iMessage;-;<address>`; Trav's DMs go to the
 * exact guid the member's own last DM came in on (the vendor module uses it
 * only when it names that same address, else rebuilds one).
 *
 * Stored in `GroupStore.runtime` (the T-185 tables), runtime-wide
 * (`groupId: null`), address → thread id, nothing else. Bounded: the oldest
 * entries go past `cap`.
 */
import type { RelayDmChatStore } from '@trav/adapters';
import type { Stores } from '@trav/core';

export const DM_CHAT_NAMESPACE = 'relay_dm_chat';
/** Threads remembered (members across every group on the line). */
export const DM_CHAT_CAP = 2_000;

export function createRelayDmChatStore(stores: Stores, cap = DM_CHAT_CAP): RelayDmChatStore {
  const runtime = stores.group.runtime;
  const order: string[] = runtime.list(DM_CHAT_NAMESPACE, { groupId: null }).map((e) => e.key);
  const known = new Set(order);
  return {
    get(address) {
      const v = runtime.get(DM_CHAT_NAMESPACE, null, address)?.value as
        { readonly chatGuid?: unknown } | undefined;
      return typeof v?.chatGuid === 'string' ? v.chatGuid : undefined;
    },
    set(address, vendorChatId) {
      const prev = runtime.get(DM_CHAT_NAMESPACE, null, address)?.value as
        { readonly chatGuid?: unknown } | undefined;
      if (prev?.chatGuid === vendorChatId) return;
      runtime.put({
        namespace: DM_CHAT_NAMESPACE,
        groupId: null,
        key: address,
        value: { chatGuid: vendorChatId },
      });
      if (!known.has(address)) {
        known.add(address);
        order.push(address);
      }
      while (order.length > cap) {
        const oldest = order.shift()!;
        known.delete(oldest);
        runtime.delete(DM_CHAT_NAMESPACE, null, oldest);
      }
    },
  };
}
