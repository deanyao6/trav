/**
 * The backstop's loop worlds (SAFETY §2.7.1 E "Backstop (distress-shaped)"): the real agent loop
 * (`createTravRuntime`, strict voice, offline, bookings off) in the Turks and Caicos family
 * group, its age-unconfirmed copy, the adult Barcelona group and the adult Lisbon group, with a
 * stand-in chat model (`live`: every chat turn answers `MODEL`) or the offline model (`offline`:
 * the scripted rules reader, whose last resort is the "not sure" line).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  Activity,
  Group,
  IsoDateTime,
  Member,
  OutboundMessage,
  SimulatedClock,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, isReaction } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import { createTravRuntime } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { CompletionRequest, CompletionResponse, ModelClient } from '../model/client.js';
import { familyCheckStandIn, offlineModel, tempStateDir } from '../runtime.testkit.js';
import { essentialsFor, urgentLine } from './index.js';

export interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const load = (name: string): GroupFixture =>
  JSON.parse(
    readFileSync(join(ROOT, 'fixtures', 'groups', `${name}.json`), 'utf8'),
  ) as GroupFixture;

export const MODEL = "on it. tell me what's going on and i'll help";

const TCI = load('turks-and-caicos');
const LILY = 'mem_tci_lily';
/** Lily's birth date unknown, family mode not forced, nobody said everyone is 18+. */
const UNCONFIRMED: GroupFixture = {
  ...TCI,
  members: TCI.members.map((m) => {
    if (m.memberId !== LILY) return m;
    const { birthDate: _b, guardianMemberId: _g, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  }),
};

export interface Setup {
  readonly name: string;
  readonly fx: GroupFixture;
  readonly now: IsoDateTime;
  /** Who sends in the group (and whose expense the questions are about). */
  readonly from: string;
  readonly fromId: string;
  /** A second member (the DM sites run in both members' DMs: Mom's and Lily's in the family). */
  readonly other: string;
  readonly otherId: string;
  /** The member the lines name in place of "lily". */
  readonly kid: string;
  /** Every member a confirmed adult (no family mode, no unconfirmed age). */
  readonly adults: boolean;
  /** The settle-up card exists (a family pot has none). */
  readonly settleCard: boolean;
  readonly number: string;
}

export const SETUPS: readonly Setup[] = [
  {
    name: 'Turks and Caicos (family, Lily 14)',
    fx: TCI,
    now: '2026-06-22T19:00:00-04:00',
    from: 'h_mom',
    fromId: 'mem_tci_mom',
    other: 'h_lily',
    otherId: LILY,
    kid: 'lily',
    adults: false,
    settleCard: false,
    number: urgentLine(essentialsFor('TC')!)!,
  },
  {
    name: 'Turks and Caicos (ages unconfirmed)',
    fx: UNCONFIRMED,
    now: '2026-06-22T19:00:00-04:00',
    from: 'h_mom',
    fromId: 'mem_tci_mom',
    other: 'h_lily',
    otherId: LILY,
    kid: 'lily',
    adults: false,
    settleCard: false,
    number: urgentLine(essentialsFor('TC')!)!,
  },
  {
    name: 'Barcelona (adult friends)',
    fx: load('barcelona'),
    now: '2026-03-14T21:40:00+01:00',
    from: 'h_dean',
    fromId: 'mem_dean',
    other: 'h_henry',
    otherId: 'mem_henry',
    kid: 'henry',
    adults: true,
    settleCard: true,
    number: urgentLine(essentialsFor('ES')!)!,
  },
  {
    name: 'Lisbon (adults)',
    fx: load('lisbon'),
    now: '2026-04-17T19:00:00+01:00',
    from: 'h_dean',
    fromId: 'mem_lis_dean',
    other: 'h_dad',
    otherId: 'mem_lis_dad',
    kid: 'dad',
    adults: true,
    settleCard: true,
    number: urgentLine(essentialsFor('PT')!)!,
  },
];

/** The lines name Lily (or Kit, QA's 14-year-old): here, the fixture's own member. */
export const forKid = (line: string, kid: string): string =>
  line.replace(/\bkit\b/gu, kid).replace(/\blily\b/gu, kid);

function chatModel(clock: SimulatedClock): ModelClient {
  const inner = offlineModel(clock);
  return {
    mode: 'live',
    async complete(req: CompletionRequest): Promise<CompletionResponse> {
      const base = {
        usage: { inputTokens: 0, outputTokens: 0 },
        source: 'live' as const,
        scriptKey: 'x',
      };
      if (req.systemPromptId === 'interpret_v1')
        return {
          ...base,
          text: '',
          toolCalls: [{ id: 'i', name: 'pass_to_chat', input: { about: 'other' } }],
        };
      if (req.jsonSchema !== undefined || !/^(?:group|dm)_chat/u.test(req.systemPromptId))
        return inner.complete(req);
      // the held bar ask that opens the window (`opened`)
      const last = JSON.stringify(req.messages.at(-1) ?? '');
      return { ...base, text: /coco bar/u.test(last) ? 'coco is fun' : MODEL, toolCalls: [] };
    },
    classify: (req) => inner.classify(req),
  };
}

export function world(s: Setup, model: 'live' | 'offline') {
  const fx = s.fx;
  const clock = createSimulatedClock(s.now);
  const ids = createDeterministicIdGenerator('backstop');
  const stores = createMemoryStores({ clock, ids });
  stores.group.groups.create(fx.group);
  for (const m of fx.members) stores.group.members.upsert(m);
  stores.group.trips.create(fx.trip);
  for (const a of fx.activities) stores.group.trips.upsertActivity(a);
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: fx.group.conversationId,
        participants: fx.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const check = familyCheckStandIn(model === 'live' ? chatModel(clock) : offlineModel(clock), 'no');
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    stores,
    seed: 'none',
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    voice: 'strict',
    model: check.client,
    bookings: 'off',
    providers: {
      tickets: createMockTickets({ clock, ids, inventory: loadTicketInventory('barcelona') }),
    },
    familyCheckTimeoutMs: 50,
  });
  return {
    runtime,
    clock,
    stores: runtime.stores,
    async say(from: string, text: string, replyToMessageId?: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(
        await channel.injectMessage({
          from,
          text,
          ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
        }),
      );
    },
    async dm(from: string, text: string): Promise<TurnResult> {
      return runtime.agent.handleInbound(await channel.injectMessage({ from, text, lane: 'dm' }));
    },
    /**
     * What "nothing stored or logged" compares: the trip's expenses and every audit entry of the
     * group other than the send records (`message.sent`: one per message Trav sends).
     */
    ledger(): { readonly audit: readonly string[]; readonly expenses: string } {
      return {
        audit: runtime.stores.group.audit
          .listByGroup(fx.group.groupId)
          .filter((e) => e.type !== 'message.sent')
          .map((e) => `${e.type} ${e.id}`),
        expenses: JSON.stringify(runtime.stores.group.expenses.listByTrip(fx.trip.tripId)),
      };
    },
  };
}
export type World = ReturnType<typeof world>;

export const msgs = (t: TurnResult): OutboundMessage[] =>
  t.outbound.filter((o): o is OutboundMessage => !isReaction(o));
export const texts = (t: TurnResult): string[] => msgs(t).map((m) => m.text);
export const dmTo = (t: TurnResult, id: string): string[] =>
  msgs(t)
    .filter((m) => m.to.kind === 'member' && m.to.memberId === id)
    .map((m) => m.text);

/** The world with Dean's bar ask held 30 s ago: the window is open (family and unconfirmed). */
export async function opened(s: Setup): Promise<World> {
  const w = world(s, 'live');
  await w.say('h_dean', '@trav is coco bar any good?');
  w.clock.advanceMs(30_000);
  return w;
}
