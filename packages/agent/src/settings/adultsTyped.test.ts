/**
 * T-370 r1 (safety review, item 3): since T-370 points members at a lead's
 * "@trav everyone's 18+", the attestation counts only as the lead's own typed
 * line. A forwarded one or one the relay joined to another message changes
 * nothing and gets the typed-it-yourself line; a quoted one is no command; a
 * non-lead and a group with a known minor are refused as before. Offline,
 * Barcelona with every birth date removed (ages unconfirmed); Dean is the lead.
 */
import { describe, expect, it } from 'vitest';
import type { InboundMessage } from '@trav/adapters';
import type { Group, Member, OutboundMessage } from '@trav/core';
import { isReaction } from '@trav/core';
import { BARCELONA } from '../compose.js';
import type { TurnResult } from '../loop.js';
import { harness, type Harness } from '../runtime.testkit.js';
import * as T from './text.js';

const G = BARCELONA.groupId;
const ATTEST = "@trav everyone's 18+";

function texts(r: TurnResult): string[] {
  return r.outbound.filter((o): o is OutboundMessage => !isReaction(o)).map((o) => o.text);
}
const group = (h: Harness): Group => h.runtime.stores.group.groups.get(G)!;

function setup(opts: { caution?: boolean } = {}): Harness {
  const h = harness();
  const g = group(h);
  h.runtime.stores.group.groups.update({
    ...g,
    settings: {
      ...g.settings,
      allAdultsConfirmed: false,
      ...(opts.caution === true ? { profileAgeCaution: true } : {}),
    },
  });
  for (const m of h.runtime.stores.group.members.listByGroup(G)) {
    const { birthDate: _b, ...rest } = m;
    h.runtime.stores.group.members.upsert({ ...rest, ageBand: 'unknown' } as Member);
  }
  return h;
}

function edit(h: Harness, id: string, change: (m: Member) => Member): void {
  const ms = h.runtime.stores.group.members;
  ms.upsert(change(ms.get(id as never)!));
}

async function forwarded(h: Harness, from: string, text: string): Promise<TurnResult> {
  const event = await h.channel.injectMessage({ from, text });
  return h.runtime.agent.handleInbound({ ...event, forwarded: true });
}

async function merged(h: Harness, from: string, parts: readonly string[]): Promise<TurnResult> {
  const first = await h.channel.injectMessage({ from, text: parts.join('\n') });
  const event: InboundMessage = {
    ...first,
    mergedMessageIds: parts.map((_, i) => `${first.messageId}_${String(i)}`),
  };
  return h.runtime.agent.handleInbound(event);
}

const confirmed = (h: Harness): boolean => group(h).settings.allAdultsConfirmed;
const adultsAudits = (h: Harness) =>
  h
    .audit()
    .filter((e) => e.type === 'settings.changed' && e.payload['setting'] === 'allAdultsConfirmed');

describe('T-370 r1: "everyone\'s 18+" must be the lead\'s own typed line', () => {
  it('control: the lead (age unknown) typing it marks the group', async () => {
    const h = setup();
    const r = await h.say('h_dean', ATTEST);
    expect(r.note).toBe('settings:adults');
    expect(texts(r)).toEqual([T.ADULTS_CONFIRMED_TEXT]);
    expect(confirmed(h)).toBe(true);
    expect(adultsAudits(h)).toHaveLength(1);
  });

  it('forwarded from the lead: refused, nothing changes', async () => {
    const h = setup();
    const r = await forwarded(h, 'h_dean', ATTEST);
    expect(r.note).toBe('settings:adults:not_typed');
    expect(texts(r)).toEqual([T.ADULTS_NOT_TYPED_TEXT]);
    expect(confirmed(h)).toBe(false);
    expect(adultsAudits(h)).toEqual([]);
  });

  it('joined to another message by the relay: refused, nothing changes', async () => {
    const h = setup();
    const r = await merged(h, 'h_dean', ['@trav', "everyone's 18+"]);
    expect(confirmed(h)).toBe(false);
    expect(adultsAudits(h)).toEqual([]);
    expect(r.note).not.toBe('settings:adults');
    // the same one-line form inside a burst of one command and a filler
    const two = await merged(h, 'h_dean', [ATTEST, ATTEST]);
    expect(two.note).not.toBe('settings:adults');
    expect(confirmed(h)).toBe(false);
  });

  it('a merged burst that reads as the command is refused with the typed line', async () => {
    const h = setup();
    const first = await h.channel.injectMessage({ from: 'h_dean', text: ATTEST });
    const r = await h.runtime.agent.handleInbound({
      ...first,
      mergedMessageIds: [`${first.messageId}_0`, `${first.messageId}_1`],
    });
    expect(r.note).toBe('settings:adults:not_typed');
    expect(texts(r)).toEqual([T.ADULTS_NOT_TYPED_TEXT]);
    expect(confirmed(h)).toBe(false);
  });

  it('quoted inside a sentence: no command, nothing changes', async () => {
    const h = setup();
    const r = await h.say('h_dean', `chase said "${ATTEST}" lol`);
    expect(r.note).not.toBe('settings:adults');
    expect(confirmed(h)).toBe(false);
  });

  it('a non-lead: the lead line, nothing changes', async () => {
    const h = setup();
    const r = await h.say('h_chase', ATTEST);
    expect(r.note).toBe('settings:adults:not_lead');
    // T-386: the lead by name, never "ask one of them"
    expect(texts(r)).toEqual(["that's Dean's call"]);
    expect(confirmed(h)).toBe(false);
  });

  it('a guardian counts as a lead: typed it marks, forwarded it does not', async () => {
    const h = setup();
    edit(h, 'mem_chase', (m) => ({ ...m, role: 'guardian' }));
    expect((await forwarded(h, 'h_chase', ATTEST)).note).toBe('settings:adults:not_typed');
    expect(confirmed(h)).toBe(false);
    expect((await h.say('h_chase', ATTEST)).note).toBe('settings:adults');
    expect(confirmed(h)).toBe(true);
  });

  it('a known minor in the chat: refused as before, typed or forwarded', async () => {
    const h = setup();
    edit(h, 'mem_crowley', (m) => ({ ...m, birthDate: '2011-02-02', ageBand: 'under18' }));
    for (const r of [await h.say('h_dean', ATTEST), await forwarded(h, 'h_dean', ATTEST)]) {
      expect(r.note).toBe('settings:adults:minor');
      expect(texts(r)).toEqual([T.ADULTS_HAS_MINOR_TEXT]);
    }
    expect(confirmed(h)).toBe(false);
  });

  it('a forwarded attestation never clears the caution flag', async () => {
    const h = setup({ caution: true });
    await forwarded(h, 'h_dean', ATTEST);
    expect(group(h).settings.profileAgeCaution).toBe(true);
    expect(confirmed(h)).toBe(false);
  });
});
