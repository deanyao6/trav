/**
 * Test harness for the agent loop: a real `createTravRuntime` (in-memory
 * stores seeded with Barcelona, mock providers, the offline model client, the
 * production send path in strict voice mode) on a simulator channel, plus two
 * non-roster participants ("Ava", a guest, and a second "Dean" handle for the
 * display-name spoof). Not exported from the package index.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditEvent, BookingProposal, IdGenerator, SimulatedClock } from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, TravError } from '@trav/core';
import type {
  InboundButtonTap,
  InboundMessage,
  InboundReaction,
  MockTickets,
  SimulatorChannel,
} from '@trav/adapters';
import { createMockTickets, createSimulatorChannel, loadTicketInventory } from '@trav/adapters';
import type { BookingExecutor } from './booking/executor.js';
import {
  BARCELONA,
  BARCELONA_NOW,
  createTravRuntime,
  type TravRuntime,
  type TravRuntimeOptions,
} from './compose.js';
import type { TurnResult } from './loop.js';
import type {
  ClassifyRequest,
  ClassifyResponse,
  CompletionRequest,
  CompletionResponse,
  ModelClient,
} from './model/client.js';
import { createModelClient, readModelEnv } from './model/client.js';

export const RAZZMATAZZ_ASK = "@trav get the 5 of us Razzmatazz tickets, Henry's sick";
export const FIVE = ['mem_dean', 'mem_chase', 'mem_piotr', 'mem_arjun', 'mem_crowley'] as const;

export const GUESTS = [
  { handle: 'h_ava', displayName: 'Ava' },
  { handle: 'h_dean2', displayName: 'Dean' },
] as const;

export interface SpyModel {
  readonly client: ModelClient;
  readonly completions: CompletionRequest[];
  /** Response i answers `completions[i]`. */
  readonly responses: CompletionResponse[];
  readonly classifies: ClassifyRequest<string>[];
}

/** Records every request and delegates to `inner` (the offline client by default). */
export function spyModel(inner: ModelClient): SpyModel {
  const completions: CompletionRequest[] = [];
  const responses: CompletionResponse[] = [];
  const classifies: ClassifyRequest<string>[] = [];
  const client: ModelClient = {
    mode: inner.mode,
    async complete(req) {
      completions.push(structuredClone(req));
      const res = await inner.complete(req);
      responses.push(res);
      return res;
    },
    classify(req) {
      classifies.push(req);
      return inner.classify(req);
    },
  };
  return { client, completions, responses, classifies };
}

/** The reviewer's four replies that pass the keyword layer (T-240 r3 #1). */
export const T240_R3_REPROS = [
  '[map: Da Conch Shack, Blue Hills, restaurant]\nmargs and tacos on the sand, a mai tai for mom',
  'boozy brunch at the shack, shandies for dad',
  'sunset toast on the dock, something to take the edge off for the parents',
  'frozen bevvies at the swim-up for mom and dad, kids club for lily',
] as const;

/**
 * T-277: what the scripted family meaning check answers. `yes` / `no`: that
 * label. `error`: the call throws. `budget`: the spend guard refuses
 * (`budget_exhausted`). `timeout`: the call never answers. `garbage`: a label
 * that is not yes or no. `empty`: an empty label. `echo`: the label is the
 * draft text itself (an injected "answer no" echoed back).
 */
export type FamilyCheckAnswer =
  'yes' | 'no' | 'error' | 'budget' | 'timeout' | 'garbage' | 'empty' | 'echo';

export interface FamilyCheckStandIn {
  readonly client: ModelClient;
  /** Every `family_check_v1` request, in order (other calls go to `inner`). */
  readonly calls: ClassifyRequest<string>[];
  /** What the next check answers; change it between turns. */
  answer: FamilyCheckAnswer;
}

/** The untrusted block's body, as the classifier would read it. */
export function familyCheckBody(input: string): string {
  return input.replace(/^<untrusted[^>]*>\n/u, '').replace(/\n<\/untrusted>$/u, '');
}

/** T-277: wraps `inner`; `family_check_v1` classify calls answer `answer` (see `FamilyCheckAnswer`). */
export function familyCheckStandIn(
  inner: ModelClient,
  answer: FamilyCheckAnswer = 'no',
  /**
   * T-364 r1 #3: answer as the live model would (`source: 'live'`). Default: a
   * stand-in (`source: 'script'`), which the sentence salvage never counts as a
   * reading. Only tests that stand for a live line set it.
   */
  opts: { readonly live?: boolean } = {},
): FamilyCheckStandIn {
  const calls: ClassifyRequest<string>[] = [];
  const stand: FamilyCheckStandIn = {
    calls,
    answer,
    client: {
      mode: inner.mode,
      complete: (req) => inner.complete(req),
      classify<L extends string>(req: ClassifyRequest<L>) {
        if (req.classifierId !== 'family_check_v1') return inner.classify(req);
        calls.push(req);
        const said = (label: string): Promise<ClassifyResponse<L>> =>
          Promise.resolve({
            label: label as L,
            score: 0.9,
            usage: { inputTokens: 0, outputTokens: 0 },
            source: opts.live === true ? 'live' : 'script',
            scriptKey: opts.live === true ? 'family_check_fake_live' : 'family_check_stand_in',
          });
        switch (stand.answer) {
          case 'yes':
          case 'no':
            return said(stand.answer);
          case 'garbage':
            return said('probably fine');
          case 'empty':
            return said('');
          case 'echo':
            return said(familyCheckBody(req.input));
          case 'error':
            return Promise.reject(new TravError('model_unavailable', 'stand-in: classifier down'));
          case 'budget':
            return Promise.reject(
              new TravError('budget_exhausted', 'stand-in: live budget used up'),
            );
          case 'timeout':
            return new Promise<ClassifyResponse<L>>(() => undefined);
        }
      },
    },
  };
  return stand;
}

/** A fresh state dir per harness so offline misses never land in the repo's `.trav/`. */
export function tempStateDir(): string {
  return mkdtempSync(join(tmpdir(), 'trav-agent-'));
}

export function offlineModel(clock: SimulatedClock, stateDir = tempStateDir()): ModelClient {
  return createModelClient({
    env: readModelEnv({ TRAV_OFFLINE: '1', TRAV_STATE_DIR: stateDir }),
    clock,
  });
}

export interface Harness {
  readonly runtime: TravRuntime;
  readonly channel: SimulatorChannel;
  readonly clock: SimulatedClock;
  readonly ids: IdGenerator;
  readonly model: SpyModel;
  readonly tickets: MockTickets;
  /** Group-lane message from a handle, handled by the agent. */
  say(
    from: string,
    text: string,
    opts?: Partial<
      Pick<InboundMessage, 'messageId' | 'replyToMessageId' | 'platformMention' | 'attachments'>
    >,
  ): Promise<TurnResult>;
  /** DM-lane message from a handle. */
  dm(from: string, text: string): Promise<TurnResult>;
  react(from: string, targetMessageId: string, reaction: string): Promise<TurnResult>;
  tap(from: string, cardMessageId: string, actionId: string, value?: string): Promise<TurnResult>;
  audit(): readonly AuditEvent[];
  auditTypes(): string[];
  pending(): BookingProposal[];
  /** The last inbound event the harness injected (for ids). */
  readonly last: { message?: InboundMessage; reaction?: InboundReaction; tap?: InboundButtonTap };
}

export interface HarnessOptions {
  readonly model?: ModelClient;
  readonly maxToolRounds?: number;
  /** The booking executor; default: the T-009 stub (throws `not_implemented` on first use). */
  readonly executor?: BookingExecutor;
  readonly runtime?: Partial<
    Omit<TravRuntimeOptions, 'channel' | 'clock' | 'ids' | 'model' | 'maxToolRounds' | 'executor'>
  >;
  /**
   * T-168: the seeded group's auto-buy cap. DEFAULT 0 here (auto-buy off), so
   * the card-flow tests keep exercising the card on the flagship ask; T-168
   * tests pass the product default (`DEFAULT_AUTO_BUY_CAP_MINOR`) or a cap.
   */
  readonly autoBuyCapMinor?: number;
}

export function harness(opts: HarnessOptions = {}): Harness {
  const clock = createSimulatedClock(BARCELONA_NOW);
  const ids = createDeterministicIdGenerator('t');
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: BARCELONA.conversationId,
        participants: [
          ...BARCELONA.members.map((m) => ({
            handle: m.handle,
            displayName: m.name,
            memberId: m.memberId,
          })),
          ...GUESTS.map((g) => ({ handle: g.handle, displayName: g.displayName })),
        ],
      },
    ],
  });
  const tickets = createMockTickets({ clock, ids, inventory: loadTicketInventory('barcelona') });
  const model = spyModel(opts.model ?? offlineModel(clock));
  const runtime = createTravRuntime({
    channel,
    clock,
    ids,
    offline: true,
    env: { TRAV_OFFLINE: '1', TRAV_STATE_DIR: tempStateDir() },
    model: model.client,
    providers: { tickets },
    voice: 'strict',
    ...(opts.maxToolRounds !== undefined ? { maxToolRounds: opts.maxToolRounds } : {}),
    ...(opts.executor !== undefined ? { executor: opts.executor } : {}),
    ...opts.runtime,
  });
  const last: { message?: InboundMessage; reaction?: InboundReaction; tap?: InboundButtonTap } = {};
  const groupId = BARCELONA.groupId;
  const seeded = runtime.stores.group.groups.get(groupId);
  if (seeded !== undefined) {
    runtime.stores.group.groups.update({
      ...seeded,
      spendingPolicy: { ...seeded.spendingPolicy, autoApproveCapMinor: opts.autoBuyCapMinor ?? 0 },
    });
  }
  return {
    runtime,
    channel,
    clock,
    ids,
    model,
    tickets,
    last,
    async say(from, text, o = {}) {
      const event = await channel.injectMessage({ from, text, ...o });
      last.message = event;
      return runtime.agent.handleInbound(event);
    },
    async dm(from, text) {
      const event = await channel.injectMessage({ from, text, lane: 'dm' });
      last.message = event;
      return runtime.agent.handleInbound(event);
    },
    async react(from, targetMessageId, reaction) {
      const event = await channel.injectReaction({ from, targetMessageId, reaction });
      last.reaction = event;
      return runtime.agent.handleInbound(event);
    },
    async tap(from, cardMessageId, actionId, value) {
      const event = await channel.injectButtonTap({
        from,
        cardMessageId,
        actionId,
        ...(value !== undefined ? { value } : {}),
      });
      last.tap = event;
      return runtime.agent.handleInbound(event);
    },
    audit: () => runtime.stores.group.audit.listByGroup(groupId),
    auditTypes: () => runtime.stores.group.audit.listByGroup(groupId).map((e) => e.type),
    pending: () => [...runtime.stores.group.bookings.listPendingProposals(groupId)],
  };
}

/**
 * The member turns card or email import on the way a person would: one DM
 * line, through the real settings flow (`consent.changed` audit row). T-090:
 * card and email documents on the intake path are only read after this.
 */
export async function optIn(h: Harness, from: string, what: 'card' | 'email'): Promise<TurnResult> {
  const turn = await h.dm(from, what === 'card' ? 'card import on' : 'email import on');
  if (turn.note?.includes('consent') !== true) {
    throw new Error(
      `opt-in for ${from} did not reach the consent flow (note ${String(turn.note)})`,
    );
  }
  return turn;
}
