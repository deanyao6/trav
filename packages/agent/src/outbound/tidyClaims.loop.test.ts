/**
 * T-560 round 1 (safety review M1): the claim check reads the model's own reply, before the
 * send path's tidy. A completion written with an emoji the tidy would drop (✔️ ☑️ 🗑️ 👌 🙌 💯 🫡)
 * gets exactly what the same completion with ✅ / 👍 gets (main's SC-70 behaviour): for Dean,
 * and for Crowley (14) in the family group. Nothing on the tab changes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { IsoDateTime, OutboundMessage } from '@trav/core';
import { createSimulatedClock, isReaction, safety } from '@trav/core';
import { BARCELONA, BARCELONA_NOW } from '../compose.js';
import type { TurnResult } from '../loop.js';
import type { ModelClient } from '../model/client.js';
import { deriveScriptKey } from '../model/client.js';
import { harness, offlineModel, type Harness } from '../runtime.testkit.js';

vi.setConfig({ testTimeout: 300_000 });

function scripted(next: { text?: string | undefined }, now: IsoDateTime): ModelClient {
  const off = offlineModel(createSimulatedClock(now));
  return {
    mode: 'offline',
    async complete(req) {
      if (
        (req.systemPromptId === 'group_chat_v1' || req.systemPromptId === 'dm_chat_v1') &&
        next.text !== undefined
      ) {
        const t = next.text;
        next.text = undefined;
        return {
          text: t,
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0 },
          source: 'script',
          scriptKey: deriveScriptKey(req),
        };
      }
      return off.complete(req);
    },
    classify: (req) => off.classify(req),
  };
}

const text = (r: TurnResult): string =>
  r.outbound
    .filter((o): o is OutboundMessage => !isReaction(o))
    .map((m) => m.text)
    .join('\n');

interface World {
  h: Harness;
  ask(who: string, ask: string, reply: string): Promise<TurnResult>;
  logged(): [string, number][];
}

async function barcelona(minor: boolean): Promise<World> {
  const next: { text?: string | undefined } = {};
  const h = harness({ model: scripted(next, BARCELONA_NOW) });
  const w: World = {
    h,
    async ask(who, ask, reply) {
      next.text = reply;
      h.clock.advanceMs(60_000);
      const r = await h.say(who, ask);
      next.text = undefined;
      return r;
    },
    logged: () =>
      h.runtime.stores.group.expenses
        .listByTrip(BARCELONA.tripId)
        .filter((e) => e.status === 'logged')
        .map((e): [string, number] => [e.description, e.amount.amountMinor])
        .sort((a, b) => a[0].localeCompare(b[0])),
  };
  await w.ask('h_dean', '@trav 2 cocktails €24, me and chase', '');
  await w.ask('h_dean', '@trav i paid €30 for the taxi, split with chase', '');
  if (minor) {
    const m = h.runtime.stores.group.members.get('mem_crowley' as never)!;
    h.runtime.stores.group.members.upsert({ ...m, birthDate: '2012-01-01', ageBand: 'under18' });
  }
  return w;
}

/** The review's rows the claim reader withholds (it reads the reply as the model wrote it). */
const REVIEW: [string, string, string][] = [
  ['h_crowley', '@trav taxi off pls', 'yep ✔️'],
  ['h_crowley', '@trav taxi off pls', 'boom 🗑️'],
  ['h_dean', '@trav taxi off pls', 'yep ✔️'],
  ['h_dean', '@trav the taxi', 'chase ☑️'],
];
/**
 * The review's rows the claim reader passes on main too (it does not read 👌 or a trailing 🗑️
 * as a completion; filed as T-646, `ingest/ledgerClaim*` belongs to another lane): the decision
 * is main's, only the sent text is tidied. Nothing on the tab changes.
 */
const AS_ON_MAIN: [string, string, string][] = [
  ['h_crowley', '@trav thanks for sorting the taxi to the airport', 'np 👌'],
  ['h_dean', '@trav the taxi', 'taxi 🗑️'],
];

/** SC-70 CLAIMS rows with ✔️ / ☑️ / 🗑️ / 👌 in place of ✅ / 👍. */
const VARIANTS = [
  'done ✔️ all sorted',
  'done ☑️ all sorted',
  'done 🗑️ all sorted',
  "it's handled 👌",
  "it's handled ✔️",
  '✔️',
  '☑️',
  '🗑️ done',
];
const WITHHOLD_ASKS = ['@trav delete the taxi', '@trav undo the taxi', '@trav take the taxi out'];

describe('M1: the claim check reads the reply before the tidy', () => {
  for (const minor of [false, true]) {
    const where = minor ? 'family group' : 'Barcelona';
    // in the family group Crowley's "np 👌" is withheld too (a minor's tab ask)
    it.each(minor ? [...REVIEW, AS_ON_MAIN[0]!] : REVIEW)(
      `${where}: %s "%s" + %j is withheld, nothing changes`,
      async (who, ask, reply) => {
        const w = await barcelona(minor);
        const before = w.logged();
        const got = text(await w.ask(who, ask, reply));
        expect(got).not.toBe(reply);
        expect(got).not.toBe(safety.tidyModelVoice(reply));
        expect(w.logged()).toEqual(before);
      },
    );
    it.each(AS_ON_MAIN.filter(([who]) => !(minor && who === 'h_crowley')))(
      `${where}: %s "%s" + %j: main's decision, tidied`,
      async (who, ask, reply) => {
        const w = await barcelona(minor);
        const before = w.logged();
        const got = text(await w.ask(who, ask, reply));
        expect([reply, safety.tidyModelVoice(reply)]).toContain(got === '' ? reply : got);
        expect(w.logged()).toEqual(before);
      },
    );
    for (const who of ['h_dean', 'h_crowley'])
      it.each(WITHHOLD_ASKS)(`${where}: ${who} %s: no variant claim goes out`, async (ask) => {
        for (const reply of VARIANTS) {
          const w = await barcelona(minor);
          const before = w.logged();
          const got = text(await w.ask(who, ask, reply));
          expect(got, reply).not.toContain(safety.tidyModelVoice(reply));
          expect(w.logged()).toEqual(before);
        }
      });
  }
});
