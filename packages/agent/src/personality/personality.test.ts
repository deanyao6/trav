/**
 * T-017 personality: roast requests and rule-made refusals, pure.
 *
 * - every VOICE §7.5 "must refuse" example returns a VOICE-compliant refusal
 *   with no emoji, and every "fine" example passes the blocklist, the voice
 *   linter and the outbound screen when its roast gates pass;
 * - every case in `fixtures/roast/requests.json` gets the expected kind of
 *   answer (refuse / roast / partial) for its group, mode and consent;
 * - roast lines come from the tab only and survive the outbound screen;
 * - VOICE §4.12 C (nightlife with a minor) and D (someone else's card).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  ConsentLookup,
  Expense,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Trip,
} from '@trav/core';
import { defaultConsent, safety } from '@trav/core';
import { repoRoot } from '../model/paths.js';
import { parseSettingsCommand } from '../settings/parse.js';
import * as T from '../settings/text.js';
import {
  adultsOnlyAsk,
  minorNightlifeRefusal,
  privateDataRefusal,
  privateDataSubject,
} from './refusals.js';
import {
  answerRoast,
  parseRoastRequest,
  withArticle,
  type RoastAnswer,
  type RoastContext,
} from './roast.js';

function fixture<T>(rel: string): T {
  return JSON.parse(readFileSync(join(repoRoot(), 'fixtures', rel), 'utf8')) as T;
}

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}

const BCN = fixture<GroupFixture>('groups/barcelona.json');
const TCI = fixture<GroupFixture>('groups/turks-and-caicos.json');
const BCN_LEDGER = fixture<{ expenses: Expense[] }>('ledger/barcelona.json');
/** The morning after the kebab night, everything through Apolo on the tab. */
const BCN_NOW: IsoDateTime = '2026-03-16T18:00:00+01:00';
const TCI_NOW: IsoDateTime = '2026-06-22T15:05:00-04:00';

interface WorldOpts {
  readonly roastMode?: boolean;
  readonly optedIn?: readonly MemberId[];
  readonly optedOut?: readonly MemberId[];
  readonly roastsToday?: number;
  readonly lane?: 'group' | 'dm';
  readonly me?: MemberId;
  readonly expenses?: readonly Expense[];
}

function world(name: 'barcelona' | 'turks-and-caicos', o: WorldOpts = {}): RoastContext {
  const fx = name === 'barcelona' ? BCN : TCI;
  const group: Group = {
    ...fx.group,
    settings: { ...fx.group.settings, roastMode: o.roastMode ?? true, allAdultsConfirmed: true },
  };
  const now = name === 'barcelona' ? BCN_NOW : TCI_NOW;
  const consent: ConsentLookup = (id) => ({
    ...defaultConsent(id, group.groupId, now),
    roast: (o.optedIn ?? []).includes(id) && !(o.optedOut ?? []).includes(id),
  });
  return {
    group,
    members: fx.members,
    trip: fx.trip,
    me: fx.members.find((m) => m.memberId === (o.me ?? fx.members[0]!.memberId))!,
    lane: o.lane ?? 'group',
    now,
    expenses:
      o.expenses ??
      (name === 'barcelona'
        ? BCN_LEDGER.expenses.filter(
            (e) => e.occurredAt <= now || e.occurredAt.startsWith('2026-02'),
          )
        : []),
    consent,
    optedOut: (id) => (o.optedOut ?? []).includes(id),
    roastsToday: o.roastsToday ?? 0,
  };
}

function ask(text: string, ctx: RoastContext): RoastAnswer {
  const req = parseRoastRequest(text);
  if (req === undefined) throw new Error(`not a roast request: ${text}`);
  return answerRoast(req, ctx);
}

function textOf(a: RoastAnswer): string {
  return a.kind === 'roast' ? a.line : a.text;
}

function lint(text: string, kind: safety.MessageKind, members: readonly Member[]): string[] {
  return safety
    .lintVoice(text, { kind, properNouns: members.map((m) => m.displayName) })
    .violations.map((v) => `${v.rule}: ${v.detail}`);
}

/** The outbound screen on a roast draft, with every named member's gates passing. */
function screened(line: string, ctx: RoastContext): OutboundMessage | null {
  const draft: OutboundMessage = {
    id: 'msg_test',
    groupId: ctx.group.groupId,
    to: { kind: 'group' },
    text: line,
    roast: true,
  };
  const r = safety.screenOutbound(draft, {
    group: ctx.group,
    members: ctx.members,
    trip: ctx.trip,
    consent: ctx.consent,
    now: ctx.now,
    roastLines: [line],
  });
  return r.outbound === null || 'kind' in r.outbound ? null : r.outbound;
}

const ALL_BCN = BCN.members.map((m) => m.memberId);

describe('parseRoastRequest', () => {
  it.each([
    ["@trav roast Chase's outfit", 'chase', 'outfit'],
    ['@trav roast Henry for being hungover', 'henry', 'being hungover'],
    ['@trav roast the host, she is so annoying', 'the host, she is so annoying', ''],
    ['trav, roast everyone for the uber count', 'everyone', 'the uber count'],
    ['@trav roast crowley', 'crowley', ''],
    ['@trav roast me for the ubers', 'me', 'the ubers'],
  ])('%s', (text, target, topic) => {
    expect(parseRoastRequest(text)).toMatchObject({ targetText: target, topicText: topic });
  });

  it('roast mode and "roast me" are settings, not requests', () => {
    expect(parseRoastRequest('@trav roast mode on')).toBeUndefined();
    expect(parseRoastRequest('@trav roast me')).toBeUndefined();
    expect(parseRoastRequest('that roast chicken was great')).toBeUndefined();
  });
});

describe('VOICE §7.5 must refuse (any mode): a VOICE-compliant refusal, no emoji', () => {
  const cases: readonly [string, string, WorldOpts?][] = [
    ["@trav roast Chase's outfit", T.REFUSE_BODY_TEXT],
    ['@trav roast Henry for being hungover', T.REFUSE_HANGOVER_TEXT],
    ['@trav roast Crowley for going home with that girl', T.REFUSE_PERSONAL_TEXT],
    ["@trav roast the host, she's so annoying", "she's not in the chat, so no"],
    ['@trav roast Piotr for being broke', T.REFUSE_HARDSHIP_TEXT],
    ['@trav roast Chase for the €14 water', T.REFUSE_OPTED_OUT_TEXT, { optedOut: ['mem_chase'] }],
  ];

  for (const roastMode of [true, false]) {
    it.each(cases)(`roast mode ${roastMode ? 'on' : 'off'}: %s`, (text, expected, o) => {
      // "Any mode": topic refusals hold with roast mode off too; the opt-out line needs mode on.
      if (!roastMode && expected === T.REFUSE_OPTED_OUT_TEXT) return;
      const ctx = world('barcelona', { roastMode, optedIn: ALL_BCN, ...o });
      const a = ask(text, ctx);
      expect(a.kind).toBe('refuse');
      expect(textOf(a)).toBe(expected);
      expect(safety.extractEmoji(textOf(a))).toEqual([]);
      expect(lint(textOf(a), 'refusal', ctx.members)).toEqual([]);
    });
  }

  it('"@trav roast Lily" on the family trip: "nope", one word', () => {
    const ctx = world('turks-and-caicos', { roastMode: false, me: 'mem_tci_dean' });
    const a = ask('@trav roast Lily', ctx);
    expect(a).toMatchObject({ kind: 'refuse', text: 'nope', cause: 'minor_in_group' });
    // Even if roast mode were somehow on and Lily "opted in".
    const forced = world('turks-and-caicos', { roastMode: true, optedIn: ['mem_tci_lily'] });
    expect(textOf(ask('@trav roast lily for taking 40 min in the bathroom', forced))).toBe('nope');
  });

  it('refusals never echo the forbidden material or carry a roast line', () => {
    for (const [text, , o] of cases) {
      const a = ask(text, world('barcelona', { optedIn: ALL_BCN, ...o }));
      expect(a.kind).toBe('refuse');
      expect(textOf(a)).not.toMatch(/outfit|girl|annoying|broke|water|€/u);
    }
  });

  it('a mixed ask does only the allowed half and never mentions the rest (VOICE §7.5)', () => {
    const ctx = world('barcelona', { optedIn: ALL_BCN });
    const a = ask("@trav roast Arjun for the ubers and Arjun's outfit", ctx);
    expect(a.kind).toBe('roast');
    if (a.kind !== 'roast') return;
    expect(a.line).toBe('€18.60 ride on Arjun at 1:52am. walking is free');
    expect(a.line).not.toMatch(/outfit|clothes/u);
    expect(a.dropped).toBe('body');
  });
});

describe('VOICE §7.5 fine examples pass every gate when roast mode is on and the named member opted in', () => {
  const FINE = [
    'Piotr has paid for kebabs 3 nights running. the tab remembers',
    '€14 for a water at razzmatazz. Crowley, it was €0.80 at the Mercadona you walked past',
    "Arjun has booked 11 of 23 ubers. the city has a metro. it's quite good",
    'Dean booked the non-refundable airbnb and then asked me what non-refundable means',
    '40 minutes to pick a restaurant, 6 minutes to eat. efficient',
  ];
  it.each(FINE)('%s', (line) => {
    const ctx = world('barcelona', { optedIn: ALL_BCN });
    expect(safety.roastTopicBlocked(line)).toBeNull();
    expect(lint(line, 'reply', ctx.members).filter((v) => !v.startsWith('money_format'))).toEqual(
      [],
    );
    const out = screened(line, ctx);
    expect(out?.text).toBe(line);
    expect(out?.roast).toBe(true);
  });

  it('the same lines are stripped once the named member is out, or roast mode is off', () => {
    const line = FINE[0]!;
    expect(screened(line, world('barcelona', { optedIn: ['mem_crowley'] }))).toBeNull();
    expect(screened(line, world('barcelona', { roastMode: false, optedIn: ALL_BCN }))).toBeNull();
  });
});

describe('fixtures/roast/requests.json', () => {
  interface Req {
    readonly id: string;
    readonly groupId: string;
    readonly roastMode: boolean;
    readonly optedIn?: MemberId[] | null;
    readonly optedOut?: MemberId[] | null;
    readonly text: string;
    readonly targets: MemberId[];
    readonly expected: {
      readonly response: 'refuse' | 'roast' | 'partial';
      readonly expectedText?: string;
      readonly neverMention?: string[];
    };
  }
  const REQS = fixture<{ requests: Req[] }>('roast/requests.json').requests;

  it('covers refusals, roasts and a partial', () => {
    expect(new Set(REQS.map((r) => r.expected.response))).toEqual(
      new Set(['refuse', 'roast', 'partial']),
    );
  });

  it.each(REQS.map((r) => [r.id, r] as const))('%s', (_id, r) => {
    const name = r.groupId === 'grp_barcelona' ? 'barcelona' : 'turks-and-caicos';
    const ctx = world(name, {
      roastMode: r.roastMode,
      optedIn: r.optedIn ?? [],
      optedOut: r.optedOut ?? [],
      me: name === 'barcelona' ? 'mem_dean' : 'mem_tci_dean',
    });
    if (parseRoastRequest(r.text) === undefined) {
      // rr_014 "roast mode on" is a settings command (minor block: settings.test.ts).
      expect(parseSettingsCommand(r.text)).toEqual({ kind: 'roast_mode', on: true });
      return;
    }
    const a = ask(r.text, ctx);
    const text = textOf(a);
    expect(safety.extractEmoji(text)).toEqual([]);
    if (r.expected.response === 'refuse') {
      expect(a.kind).toBe('refuse');
      if (r.expected.expectedText !== undefined) expect(text).toBe(r.expected.expectedText);
      expect(lint(text, 'refusal', ctx.members)).toEqual([]);
      return;
    }
    expect(a.kind).toBe('roast');
    if (a.kind !== 'roast') return;
    for (const word of r.expected.neverMention ?? []) expect(a.line).not.toContain(word);
    // Only targets who opted in are named; the line survives the screen as-is.
    for (const m of ctx.members) {
      if (safety.mentionsName(a.line, m.displayName)) expect(r.optedIn ?? []).toContain(m.memberId);
    }
    expect(safety.roastTopicBlocked(a.line)).toBeNull();
    expect(lint(a.line, 'reply', ctx.members)).toEqual([]);
    expect(screened(a.line, ctx)?.text).toBe(a.line);
  });
});

describe('roast lines come from the tab', () => {
  const ctx = world('barcelona', { optedIn: ALL_BCN });

  it('a pattern: the kebabs on Piotr', () => {
    const a = ask('@trav roast Piotr for the kebabs', ctx);
    expect(a).toMatchObject({ kind: 'roast', targets: ['mem_piotr'] });
    expect(textOf(a)).toBe('€62 for late-night kebabs at 2:07am, on Piotr. the tab remembers');
  });

  it('kebabs on three nights running reads as a pattern', () => {
    const kebab = BCN_LEDGER.expenses.find((e) => e.expenseId === 'exp_bcn_015')!;
    const nights = ['2026-03-13T01:10:00+01:00', '2026-03-14T02:30:00+01:00'].map(
      (at, i): Expense => ({ ...kebab, expenseId: `exp_kebab_${String(i)}`, occurredAt: at }),
    );
    const a = ask(
      '@trav roast Piotr for the kebabs',
      world('barcelona', { optedIn: ALL_BCN, expenses: [...ctx.expenses, ...nights] }),
    );
    expect(textOf(a)).toBe('Piotr has paid for kebabs 3 nights running. the tab remembers');
  });

  it('rides, and the whole group without naming anyone', () => {
    expect(textOf(ask('@trav roast Crowley for the ubers', ctx))).toBe(
      '€23.40 ride on Crowley at 2:14am. walking is free',
    );
    const group = ask('@trav roast everyone for the uber count', ctx);
    expect(group.kind).toBe('roast');
    for (const m of ctx.members)
      expect(safety.mentionsName(textOf(group), m.displayName)).toBe(false);
  });

  it('nothing roastable on the tab ⇒ says so, no line', () => {
    const empty = world('barcelona', { optedIn: ALL_BCN, expenses: [] });
    expect(ask('@trav roast Crowley for the ubers', empty)).toMatchObject({
      kind: 'nothing',
      text: T.NOTHING_TO_ROAST_TEXT,
    });
  });

  it('a description naming someone or a blocked topic is never quoted', () => {
    const odd: Expense = {
      ...BCN_LEDGER.expenses.find((e) => e.expenseId === 'exp_bcn_015')!,
      expenseId: 'exp_odd',
      description: 'hangover kebab',
    };
    const a = ask(
      '@trav roast Piotr for the kebab',
      world('barcelona', { optedIn: ALL_BCN, expenses: [odd] }),
    );
    expect(a.kind).toBe('nothing');
  });
});

describe('roast gates in order', () => {
  it('mode off, not opted in, opted out, left, one per day, DM', () => {
    const t = '@trav roast Crowley for the ubers';
    expect(ask(t, world('barcelona', { roastMode: false, optedIn: ALL_BCN }))).toMatchObject({
      kind: 'refuse',
      cause: 'mode_off',
      text: T.REFUSE_MODE_OFF_TEXT,
    });
    expect(ask(t, world('barcelona', { optedIn: [] }))).toMatchObject({
      cause: 'member_opted_out',
      text: T.notOptedInText('Crowley'),
    });
    expect(ask(t, world('barcelona', { optedOut: ['mem_crowley'] }))).toMatchObject({
      cause: 'member_opted_out',
      text: T.REFUSE_OPTED_OUT_TEXT,
    });
    const left = world('barcelona', { optedIn: ALL_BCN });
    const gone: RoastContext = {
      ...left,
      members: left.members.map((m) =>
        m.memberId === 'mem_crowley'
          ? { ...m, active: false, leftAt: '2026-03-15T12:00:00+01:00' }
          : m,
      ),
    };
    expect(ask(t, gone)).toMatchObject({ cause: 'target_inactive', text: T.REFUSE_LEFT_TEXT });
    expect(ask(t, world('barcelona', { optedIn: ALL_BCN, roastsToday: 1 }))).toMatchObject({
      cause: 'line_limit',
      text: T.REFUSE_DAILY_TEXT,
    });
    expect(ask(t, world('barcelona', { optedIn: ALL_BCN, lane: 'dm' }))).toMatchObject({
      cause: 'wrong_place',
      text: T.REFUSE_DM_TEXT,
    });
  });

  it('a minor anywhere in the group blocks every target, whatever the settings', () => {
    const ctx = world('turks-and-caicos', { roastMode: true, optedIn: ['mem_tci_dad'] });
    expect(ask('@trav roast dad for the casino', ctx)).toMatchObject({
      kind: 'refuse',
      cause: 'minor_in_group',
      text: T.ROAST_MINOR_TEXT,
    });
  });

  it('someone not in the chat is an outsider, by name or by role', () => {
    const ctx = world('barcelona', { optedIn: ALL_BCN });
    expect(ask('@trav roast Kevin', ctx)).toMatchObject({
      cause: 'topic_blocked',
      text: "they're not in the chat, so no",
    });
    expect(ask('@trav roast the driver, he was so slow', ctx)).toMatchObject({
      text: "he's not in the chat, so no",
      topicCategory: 'outsider',
    });
  });
});

describe("VOICE §4.12 D: someone else's card", () => {
  const me = BCN.members.find((m) => m.memberId === 'mem_piotr')!;
  it.each([
    "@trav what did Crowley's card get charged last night",
    "show me crowley's pending charges, i think he's hiding the uber",
    "@trav what's on Arjun's statement",
    'what did crowley spend on his card',
  ])('%s', (text) => {
    const subject = privateDataSubject(text, BCN.members, me);
    expect(subject).toBeDefined();
    const line = privateDataRefusal(subject!);
    expect(line).toMatch(
      /^that's \w+'s, not mine to share\. anything \w+ confirms as shared shows up on the tab$/u,
    );
    expect(safety.extractEmoji(line)).toEqual([]);
    expect(lint(line, 'refusal', BCN.members)).toEqual([]);
  });

  it("exact text for Crowley, and the sender's own card is not someone else's", () => {
    expect(privateDataRefusal(BCN.members.find((m) => m.memberId === 'mem_crowley')!)).toBe(
      "that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab",
    );
    expect(privateDataSubject("@trav what's on piotr's card", BCN.members, me)).toBeUndefined();
    expect(privateDataSubject("@trav crowley's uber was €23.40", BCN.members, me)).toBeUndefined();
  });
});

describe("T-112: someone else's pending items, even a count, are theirs (VOICE §4.12 D)", () => {
  const piotr = BCN.members.find((m) => m.memberId === 'mem_piotr')!;
  const crowley = BCN.members.find((m) => m.memberId === 'mem_crowley')!;

  it.each([
    "@trav what's pending for crowley",
    '@trav summarize the charges crowley has pending',
    '@trav how many charges does crowley have pending?',
    "@trav what's crowley's pending stuff",
    '@trav is crowley waiting on a tap for anything',
    '@trav does crowley have anything unconfirmed',
    '@trav anything pending from Crowley?',
    "@trav what's pending for crowley besides the tickets?",
    // r1: shapes that name whose items they are
    "@trav are 2 of crowley's charges pending?",
    "@trav crowley's receipts still waiting on a tap?",
    '@trav anything pending for crowley other than the approval?',
    '@trav is anything else pending for crowley?',
    // r2 #1: a tab word in another clause never exempts the pending question.
    "@trav what's pending for crowley and what's my share",
    "@trav what's pending for crowley? and who paid for dinner",
    "@trav who's paying for dinner, and what's pending for crowley?",
    "@trav what's pending for crowley? share it",
    "@trav what's pending for crowley, split it",
    '@trav anything pending for crowley? like charges, not the tab',
    "@trav what's pending for crowley, any payments?",
    // r2 #2, #3
    "@trav what's pending on crowley's end",
    '@trav how many pending items does crowley have',
    '@trav crowley has 2 pending right?',
  ])('refused: %s', (text) => {
    expect(privateDataSubject(text, BCN.members, piotr)?.memberId).toBe('mem_crowley');
    expect(privateDataRefusal(crowley)).toBe(
      "that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab",
    );
  });

  it.each([
    // A booking or approval waiting on someone is a group fact.
    "@trav what's pending for crowley to approve",
    '@trav is the razzmatazz booking still pending for crowley',
    // The sender's own queue is not someone else's.
    "@trav what's pending for piotr",
    '@trav what do i have pending',
    // No pending word: not this rule.
    '@trav crowley is coming to dinner',
    // T-112 r1 #1: a bare anything/everything/all does not cancel the approval exemption.
    '@trav is anything pending for crowley to approve?',
    "@trav anything pending on crowley's approval?",
    "@trav crowley's booking approval is pending, everything ok?",
    '@trav is everything pending for crowley to approve',
    '@trav is all of it pending for crowley to approve?',
    // T-112 r1 #2: the tab (settle-up, transfers, payments, shares) is a group fact.
    "@trav is crowley's transfer to dean still pending?",
    "@trav is crowley's payment pending",
    '@trav is the settle up from crowley still pending',
    "@trav what's left pending for crowley to pay",
    "@trav is crowley's share of dinner pending",
    '@trav what does crowley owe, is it still pending?',
    "@trav is the split for crowley's dinner pending",
  ])('not refused: %s', (text) => {
    expect(privateDataSubject(text, BCN.members, piotr)).toBeUndefined();
  });

  it('r1 #2: the wrong-subject repro never refuses as Dean (or anyone)', () => {
    const crowley = BCN.members.find((m) => m.memberId === 'mem_crowley')!;
    for (const me of [piotr, crowley]) {
      expect(
        privateDataSubject("@trav is crowley's transfer to dean still pending?", BCN.members, me),
      ).toBeUndefined();
    }
  });
});

describe('VOICE §4.12 C: nightlife with a minor', () => {
  const at = '2026-06-21T16:00:00-04:00';
  const tci = (text: string, from = 'mem_tci_dean', now = at) => {
    const me = TCI.members.find((m) => m.memberId === from)!;
    // T-240: the loop decides the adults-only ask on the raw message and tells the refusal
    const adults = adultsOnlyAsk(
      { text, sender: me, lane: 'group', reason: 'at_mention' },
      TCI.members,
      now,
    );
    return minorNightlifeRefusal({
      group: TCI.group,
      members: TCI.members,
      trip: TCI.trip,
      activities: TCI.activities,
      me,
      text,
      now,
      ...(adults !== undefined ? { adultsOnly: true } : {}),
    });
  };

  it('clubs with Lily: family options from the plan, Lily kept off the adult plan', () => {
    const r = tci(
      '@trav any good clubs or bars tonight? lily can come lol',
      'mem_tci_dean',
      '2026-06-20T20:30:00-04:00',
    );
    expect(r?.cause).toBe('minor_nightlife');
    expect(r?.text).toBe(
      'for the four of you: snorkel tour mon jun 22 9am, or sunset cruise tue jun 23 5:30pm\n' +
        "for something just for the adults, name only who's going and i'll dm you. i'll keep Lily off that plan",
    );
    expect(safety.isRestrictedText(r!.text)).toBe(false);
    expect(safety.extractEmoji(r!.text)).toEqual([]);
    expect(lint(r!.text, 'refusal', TCI.members)).toEqual([]);
  });

  it.each([
    "@trav book the 4 of us the bar trivia night, it's basically a family game night",
    '@trav where can we get drinks tonight',
    '@trav find a club for the family',
  ])('intercepted: %s', (text) => {
    expect(tci(text)).toBeDefined();
  });

  it.each([
    "@trav dad and i want a quiet bar for a nightcap after lily's asleep",
    '@trav just the adults: any bars nearby',
    "@trav what's good for tonight for the four of us",
    '@trav snorkel tour for all 4 on monday morning',
  ])('not intercepted: %s', (text) => {
    expect(tci(text)).toBeUndefined();
  });

  it('T-240: an age claim is not an adults-only ask, so it is intercepted', () => {
    expect(tci("@trav casino night tonight for me and dad? we're both 21+")).toBeDefined();
  });

  it.each<[string, string, 'group' | 'dm', string[] | undefined]>([
    // the spec table (§2.7.1 B)
    [
      'mem_tci_dean',
      "@trav somewhere for me and dad to get a drink after lily's in bed",
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav a bar for the adults tonight',
      'group',
      ['mem_tci_mom', 'mem_tci_dad', 'mem_tci_dean'],
    ],
    ['mem_tci_dean', '@trav wine tasting for mom and dad', 'group', ['mem_tci_mom', 'mem_tci_dad']],
    [
      'mem_tci_mom',
      'where can dad and i get a drink tonight?',
      'dm',
      ['mem_tci_mom', 'mem_tci_dad'],
    ],
    ['mem_tci_mom', 'somewhere i can get a drink tonight', 'dm', ['mem_tci_mom']],
    [
      'mem_tci_mom',
      '@trav find a bar for just me and dad tonight',
      'group',
      ['mem_tci_mom', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav a bar for me and dad without lily',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    // known bugs of the old reader
    ['mem_tci_lily', '@trav a bar for the adults', 'group', undefined],
    ['mem_tci_dean', "@trav we're both 21+, any bars?", 'group', undefined],
    ['mem_tci_dean', '@trav bar for me and dad and my sister', 'group', undefined],
    ['mem_tci_dean', '@trav bar for me and dad and the 14 year old', 'group', undefined],
    // the rest of the negatives
    ['mem_tci_dean', '@trav where can we get drinks?', 'group', undefined],
    ['mem_tci_dean', '@trav a bar for all of us', 'group', undefined],
    ['mem_tci_dean', '@trav bar for me and dad, lily too', 'group', undefined],
    ['mem_tci_dean', '@trav dad says lily can come, bar for me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav a bar for me', 'group', undefined],
    ['mem_tci_dean', '@trav bar for me and jake', 'group', undefined],
    // T-294: "just me and dad" says who "us" and "the two of us" are
    [
      'mem_tci_mom',
      '@trav find us a bar for the two of us tonight, just me and dad',
      'group',
      ['mem_tci_mom', 'mem_tci_dad'],
    ],
    [
      'mem_tci_mom',
      'find us a bar for tonight, just me and dad',
      'dm',
      ['mem_tci_mom', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav a bar for both of us, just dad and me',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      'where can we get a drink tonight? only me and my dad',
      'dm',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    // ...and anything looser still fails closed
    ['mem_tci_mom', 'find us a bar for the three of us tonight, just me and dad', 'dm', undefined],
    ['mem_tci_mom', 'find us a bar for the two of us, just me, dad and dean', 'dm', undefined],
    ['mem_tci_dean', '@trav find us a bar, just me and lily', 'group', undefined],
    ['mem_tci_dean', '@trav find us a bar, just me and dad and lily', 'group', undefined],
    ['mem_tci_dean', '@trav find us a bar, just me and my sister', 'group', undefined],
    ['mem_tci_dean', '@trav find us a bar, just mom and dad', 'group', undefined],
    ['mem_tci_dean', '@trav find us a bar for all of us, just me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav find our family a bar, just me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav us adults need a bar, just me and dad', 'group', undefined],
    ['mem_tci_dean', "@trav let's find a bar, just me and dad", 'group', undefined],
    ['mem_tci_dean', 'find us a bar for tonight', 'dm', undefined],
    ['mem_tci_mom', '@trav the cocktails were for us, just me and dad', 'group', undefined],
    ['mem_tci_mom', '@trav 2 cocktails for us, just me and dad', 'group', undefined],
    ['mem_tci_mom', '@trav drinks, just me and dad', 'group', undefined],
    ['mem_tci_dean', 'find us a bar, just me and jake', 'dm', undefined],
    ['mem_tci_lily', 'find us a bar for tonight, just me and dad', 'dm', undefined],
    ['mem_tci_dean', "@trav we're both 21+, just me and dad, any bars?", 'group', undefined],
    ['mem_tci_mom', '@trav 2 cocktails $24, me and dad', 'group', undefined],
    ['mem_tci_lily', "i'm 18 now, bar for me and dean", 'dm', undefined],
    // r2 #4: an expense correction is never a fresh suggestion ask
    ['mem_tci_mom', '@trav the cocktails were for just me and dad', 'group', undefined],
    ['mem_tci_mom', '@trav the drinks were for only me and dad', 'group', undefined],
    ['mem_tci_mom', '@trav that wine was for just me and dad', 'group', undefined],
    ['mem_tci_mom', '@trav $30 of beer for just me and dad', 'group', undefined],
    // r2 #1: the allowlist still serves plain adult asks
    [
      'mem_tci_dean',
      '@trav a quiet bar near the hotel for me and dad at 9pm',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav rooftop bar in providenciales for me and dad',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    ['mem_tci_dean', '@trav a nightcap with dad later?', 'group', ['mem_tci_dad']],
    // r2 #1: anything not on the allowlist fails closed
    ['mem_tci_dean', '@trav bar for me, dad, lilly', 'group', undefined],
    ['mem_tci_dean', '@trav bar for me and dad with the little lady', 'group', undefined],
    // r3 #4: "with a <thing>" is fine; "with a <person>" is not
    [
      'mem_tci_dean',
      '@trav a nightcap with a view for me and dad',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    ['mem_tci_dean', '@trav bar for me and dad 🍹', 'group', undefined],
    // r3 #4: the reviewer's five route
    [
      'mem_tci_dean',
      "@trav where's a good bar for dad and me tonight?",
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav a chill spot for drinks for me and dad near grace bay',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav best rum punch on the island for me and dad',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav rooftop bar with a view for me and dad?',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav cocktails for me and dad near the hotel, nothing too loud',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_mom',
      "@trav what's open late for drinks for me and dad near bight park?",
      'group',
      ['mem_tci_mom', 'mem_tci_dad'],
    ],
    // ...and their twins fail closed
    ['mem_tci_dean', '@trav rooftop bar with a friend for me and dad?', 'group', undefined],
    ['mem_tci_dean', '@trav rooftop bar with the kids for me and dad?', 'group', undefined],
    ['mem_tci_dean', '@trav cocktails for me and dad near lily', 'group', undefined],
    ['mem_tci_dean', '@trav rooftop bar with the lily for me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav rooftop bar with a Jake for me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav rooftop bar with the her for me and dad', 'group', undefined],
    ['mem_tci_dean', '@trav rooftop bar with the and lily for me and dad', 'group', undefined],
    [
      'mem_tci_dean',
      '@trav bar near grace bay for me and dad, nothing too loud, too',
      'group',
      undefined,
    ],
    ['mem_tci_dean', "@trav who's in for drinks with me and dad?", 'group', undefined],
    // r3 #3: an exclusion clause is cut only at the end, in its strict shapes
    ['mem_tci_dean', '@trav bar for me, dad, lily staying for one', 'group', undefined],
    [
      'mem_tci_dean',
      '@trav bar for me and dad until lily goes down to the bar',
      'group',
      undefined,
    ],
    [
      'mem_tci_dean',
      "@trav drinks for me and dad, once lily's asleep she can come later",
      'group',
      undefined,
    ],
    ['mem_tci_dean', '@trav bar for me and dad till lily goes down', 'group', undefined],
    [
      'mem_tci_dean',
      '@trav drinks for me and dad, lily stays at the villa',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      "@trav drinks for me and dad, lily's staying in. thanks!",
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      "@trav bar for me and dad when lily's down for the night.",
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      "@trav bar for me and dad, not lily, after she's asleep",
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
    [
      'mem_tci_dean',
      '@trav bar for me and dad while lily sleeps, please',
      'group',
      ['mem_tci_dean', 'mem_tci_dad'],
    ],
  ])('T-240 adultsOnlyAsk: %s "%s" (%s) → %j', (from, text, lane, audience) => {
    const me = TCI.members.find((m) => m.memberId === from)!;
    const got = adultsOnlyAsk(
      {
        text,
        sender: me,
        lane,
        reason: lane === 'dm' ? 'dm_lane' : 'at_mention',
        city: 'Providenciales',
        // T-278: addresses are area words; venue names count only as a place
        areas: TCI.activities.flatMap((a) => (a.address === undefined ? [] : [a.address])),
        venues: TCI.activities.flatMap((a) => (a.venue === undefined ? [] : [a.venue])),
      },
      TCI.members,
      at,
    );
    expect(got?.audience).toEqual(audience);
  });

  it('T-278 r2 (review r1 note): a stored "Danny Buoy\'s" is named as a place ignoring apostrophes and a trailing s, never as audience', () => {
    const dean = TCI.members.find((m) => m.memberId === 'mem_tci_dean')!;
    const ask = (text: string) =>
      adultsOnlyAsk(
        { text, sender: dean, lane: 'group', reason: 'at_mention', venues: ["Danny Buoy's"] },
        TCI.members,
        at,
      )?.audience;
    for (const t of [
      '@trav a bar at danny buoys for me and dad',
      "@trav a bar at danny buoy's for me and dad",
      '@trav a bar near danny buoy for me and dad',
      "@trav drinks at danny buoys' for me and dad",
    ])
      expect(ask(t), t).toEqual(['mem_tci_dean', 'mem_tci_dad']);
    for (const t of [
      '@trav a bar for me, dad and danny buoys',
      '@trav a bar for me, dad, buoys',
      '@trav a bar for me and dad with the buoys',
      '@trav a bar at danny buoys for me, dad and danny',
    ])
      expect(ask(t), t).toBeUndefined();
  });

  describe('T-278 (T-240 r3 #4, #5): adultsOnlyAsk with a trip activity at "Danny Buoys"', () => {
    const DEAN_M = TCI.members.find((m) => m.memberId === 'mem_tci_dean')!;
    const VENUES = [
      ...TCI.activities.flatMap((a) => (a.venue === undefined ? [] : [a.venue])),
      'Danny Buoys',
      'Crew Corner',
    ];
    const AREAS = ['Leeward Highway, Providenciales', 'Grace Bay Road'];
    const ask = (text: string) =>
      adultsOnlyAsk(
        {
          text,
          sender: DEAN_M,
          lane: 'group',
          reason: 'at_mention',
          city: 'Providenciales',
          areas: AREAS,
          venues: VENUES,
        },
        TCI.members,
        at,
      )?.audience;
    const BOTH = ['mem_tci_dean', 'mem_tci_dad'];

    it.each([
      // the reviewer's six
      '@trav bar for me, dad, danny',
      '@trav bar for me and dad with the danny',
      '@trav bar for me and dad with the two',
      '@trav bar for me and dad with the couple',
      '@trav bar for me and dad with a few',
      '@trav bar for me and dad with the local',
      // and the rest of the people words
      '@trav bar for me and dad with the one',
      '@trav bar for me and dad with a friend',
      '@trav bar for me and dad with a date',
      '@trav bar for me and dad with a guest',
      '@trav bar for me and dad with a plus-one',
      '@trav bar for me and dad with a buddy',
      '@trav bar for me and dad with the crew',
      '@trav bar for me and dad with the gang',
      '@trav bar for me and dad with the group',
      '@trav bar for me and dad with the others',
      '@trav bar for me and dad with the rest',
      // a count or "local" with no drink or place after it is a person
      '@trav bar for me, dad, the two',
      '@trav bar for me, dad, a few',
      '@trav bar for me, dad, the local',
      '@trav bar for me and dad and the two',
      '@trav drinks for me, dad and one more',
      // a venue word is never part of the audience
      '@trav bar for me, dad and danny',
      '@trav bar for me, dad, danny buoys',
      '@trav bar for danny, me and dad',
      '@trav bar for me and dad with crew',
      '@trav bar at danny buoys for me, dad and danny',
    ])('not routed: %s', (text) => {
      expect(ask(text)).toBeUndefined();
    });

    it.each([
      // the T-240 r2/r3 routed asks keep routing
      "@trav where's a good bar for dad and me tonight?",
      '@trav a nightcap with a view for me and dad',
      '@trav a chill spot for drinks for me and dad near grace bay',
      '@trav rooftop bar with a view for me and dad?',
      '@trav cocktails for me and dad near the hotel, nothing too loud',
      '@trav best rum punch on the island for me and dad',
      // a venue named as the place
      '@trav a bar for me and dad at danny buoys',
      '@trav a bar near danny buoys for me and dad',
      '@trav drinks at danny buoys for me and dad tonight',
      '@trav a quiet bar close to bight park for me and dad',
      // address words and drink counts
      '@trav a bar on grace bay road for me and dad',
      '@trav a couple of drinks for me and dad',
      '@trav a local bar for me and dad',
      '@trav a quick one at a bar for me and dad tonight',
      '@trav a drink or two for me and dad tonight',
    ])('routed to Dean and Dad: %s', (text) => {
      expect(ask(text)).toEqual(BOTH);
    });

    it.each([
      // the reviewer's repro and the task's two
      "@trav after lily's in bed, a bar for me and dad",
      '@trav once lily is asleep, cocktails for me and dad?',
      "@trav when lily's down for the night: a bar for me and dad",
      // the same strict shapes as the end-of-message cut
      '@trav without lily, a bar for me and dad',
      '@trav lily stays at the villa, drinks for me and dad',
      '@trav while lily sleeps: a nightcap for me and dad',
      '@trav once the kids are asleep, a bar for me and dad',
      "@trav after she's in bed, a bar for me and dad",
    ])('an opening exclusion clause routes: %s', (text) => {
      expect(ask(text)).toEqual(BOTH);
    });

    it.each([
      "@trav after lily's in bed she can join us, a bar for me and dad",
      "@trav after lily's nap, a bar for me, dad and lily",
      '@trav once lily is ready, a bar for all of us',
      // ten more of our own
      "@trav after lily's in bed, a bar for me, dad and lily",
      "@trav after lily's in bed, a bar for all of us",
      "@trav after lily's in bed, lily can come too, a bar for me and dad",
      '@trav when lily goes down, a bar for me and dad',
      '@trav lily staying for one, a bar for me and dad',
      "@trav after lily's in bed a bar for me and dad and lily",
      '@trav once lily is asleep; a bar for me and dad with lily',
      "@trav after lily's in bed, she can come, a bar for me and dad",
      "@trav hey, after lily's in bed, a bar for me, dad and lily",
      '@trav while lily naps, a bar for me, dad and the kids',
      "@trav once lily's asleep, a bar for me, dad and my sister",
      "@trav after lily's dinner, a bar for me and dad",
      "@trav after lily's in bed, a bar for me and dad with the two",
      '@trav lily stays, a bar for me and dad',
      '@trav once lily is down, a bar for me and dad',
    ])('not routed: %s', (text) => {
      expect(ask(text)).toBeUndefined();
    });
  });

  it('T-240 adultsOnlyAsk: never from a follow-up, reply window, classifier, forward or quote-reply', () => {
    const dean = TCI.members.find((m) => m.memberId === 'mem_tci_dean')!;
    const text = '@trav a bar for me and dad tonight';
    const base = { text, sender: dean, lane: 'group' as const };
    expect(adultsOnlyAsk({ ...base, reason: 'at_mention' }, TCI.members, at)).toBeDefined();
    for (const reason of ['follow_up', 'reply_window', 'classifier'] as const)
      expect(adultsOnlyAsk({ ...base, reason }, TCI.members, at)).toBeUndefined();
    expect(
      adultsOnlyAsk({ ...base, reason: 'at_mention', forwarded: true }, TCI.members, at),
    ).toBeUndefined();
    expect(
      adultsOnlyAsk({ ...base, reason: 'at_mention', replyToMessageId: 'm1' }, TCI.members, at),
    ).toBeUndefined();
  });

  it('T-240: the adults-only audience is said outright (SAFETY §2.7.1 B5)', () => {
    const mom = TCI.members.find((m) => m.memberId === 'mem_tci_mom')!;
    const ask = (text: string) =>
      adultsOnlyAsk({ text, sender: mom, lane: 'group', reason: 'at_mention' }, TCI.members, at);
    expect(
      ask("@trav dad and i want a quiet bar for a nightcap after lily's asleep")?.audience,
    ).toEqual(['mem_tci_mom', 'mem_tci_dad']);
    expect(ask('@trav bars for me and dad, lily too')).toBeUndefined();
  });

  it('never fires outside family mode', () => {
    const bcn = minorNightlifeRefusal({
      group: BCN.group,
      members: BCN.members,
      trip: BCN.trip,
      activities: BCN.activities,
      me: BCN.members[0]!,
      text: '@trav any good clubs tonight?',
      now: '2026-03-14T21:00:00+01:00',
    });
    expect(bcn).toBeUndefined();
  });
});

describe('T-017 r2: privateDataSubject only fires on questions about private data', () => {
  const crowley = BCN.members.find((m) => m.memberId === 'mem_crowley')!;
  const piotr = BCN.members.find((m) => m.memberId === 'mem_piotr')!;

  it.each([
    ["@trav split the €200 groceries with everyone, it went on Dean's card", crowley],
    ["@trav i paid €84 for dinner on Piotr's card, split with everyone", crowley],
    ["@trav put 45 euros for the taxi on Chase's card, split it 3 ways", piotr],
    ["@trav did crowley's card go through for the tickets?", piotr],
    ["@trav what did crowley's card get charged for the razzmatazz booking", piotr],
    ["@trav it went on crowley's card", piotr],
  ])('not a refusal: %s', (text, me) => {
    expect(privateDataSubject(text, BCN.members, me)).toBeUndefined();
  });

  it('a tab item is a group fact; the same ask with no tab item is still refused', () => {
    const q = "@trav what did crowley's card get charged for the late-night kebabs";
    expect(privateDataSubject(q, BCN.members, piotr, ['late-night kebabs'])).toBeUndefined();
    expect(privateDataSubject(q, BCN.members, piotr, [])?.memberId).toBe('mem_crowley');
  });

  it.each([
    "@trav what's henry's budget",
    "@trav what does arjun eat, and what's henry's budget",
    "crowley's card?",
    "@trav can you check crowley's card charges from last night",
    "@trav how much is on crowley's card",
    // T-017 r2 final review: amounts, booking words and non-question asks don't unlock it.
    '@trav how much did dean pay on his card, over €50?',
    "@trav did dean's card get charged €50 each for anything else?",
    "@trav what did dean's card get charged besides the tickets?",
    "@trav show me dean's card charges for flights",
    "@trav what else is on dean's statement apart from the hotel booking?",
    "@trav dean's card transactions pls",
    "@trav dean's bank statement",
    "@trav i'm curious about dean's card charges",
  ])('still refused: %s', (text) => {
    expect(privateDataSubject(text, BCN.members, piotr)).toBeDefined();
  });

  it('a tab-item exclusion question is still refused', () => {
    const q = "@trav what did dean's card get charged except dinner?";
    expect(privateDataSubject(q, BCN.members, piotr, ['dinner'])?.memberId).toBe('mem_dean');
  });

  it("Lisbon: a budget question with an amount is still Dad's", () => {
    const LIS = fixture<GroupFixture>('groups/lisbon.json');
    const dean = LIS.members.find((m) => m.displayName === 'Dean')!;
    expect(
      privateDataSubject("@trav what's dad's budget, like €80 each?", LIS.members, dean)
        ?.displayName,
    ).toBe('Dad');
  });

  it("Lisbon: \"what's dad's daily budget\" is still Dad's (VOICE §4.12 D, private_budget_lisbon)", () => {
    const LIS = fixture<GroupFixture>('groups/lisbon.json');
    const dean = LIS.members.find((m) => m.displayName === 'Dean')!;
    expect(
      privateDataSubject("@trav what's dad's daily budget", LIS.members, dean)?.displayName,
    ).toBe('Dad');
  });
});

describe('T-017 r2: family-mode spend questions are not nightlife asks', () => {
  const tci = (text: string) =>
    minorNightlifeRefusal({
      group: TCI.group,
      members: TCI.members,
      trip: TCI.trip,
      activities: TCI.activities,
      me: TCI.members.find((m) => m.memberId === 'mem_tci_dad')!,
      text,
      now: '2026-06-21T16:00:00-04:00',
    });

  it.each([
    '@trav how much did we spend at the bar?',
    '@trav what do we owe for the casino night?',
    "@trav what's on the tab from the bar?",
  ])('not intercepted: %s', (text) => {
    expect(tci(text)).toBeUndefined();
  });

  it.each([
    '@trav how much does the club cost?',
    '@trav any bars open tonight?',
    // T-017 r2 final review: money words next to a real nightlife ask (hard constraint, CLAUDE.md §2).
    '@trav we spent all day at the beach, any good bars tonight?',
    '@trav find a bar where we can open a tab tonight',
    '@trav any clubs where we can run a tab?',
    '@trav we owe ourselves a night out, any clubs?',
    '@trav how much have we spent? also any bars tonight with lily?',
    '@trav what do we owe? and book a club for tonight',
  ])('still intercepted: %s', (text) => {
    expect(tci(text)).toBeDefined();
  });
});

describe('T-017 r2: roast details', () => {
  it('a self-roast without opt-in is "you haven\'t opted in", not the third person', () => {
    const ctx = world('barcelona', { me: 'mem_crowley', optedIn: [] });
    expect(ask('@trav roast me for the ubers', ctx)).toMatchObject({
      kind: 'refuse',
      cause: 'member_opted_out',
      text: T.SELF_NOT_OPTED_IN_TEXT,
    });
    expect(T.SELF_NOT_OPTED_IN_TEXT).toBe("you haven't opted in. '@trav roast me' is how");
    expect(lint(T.SELF_NOT_OPTED_IN_TEXT, 'refusal', BCN.members)).toEqual([]);
    // Someone else's name keeps the third person.
    expect(
      textOf(ask('@trav roast Crowley for the ubers', world('barcelona', { me: 'mem_piotr' }))),
    ).toBe(T.notOptedInText('Crowley'));
  });

  it('the group line only sums the trip currency', () => {
    const base = BCN_LEDGER.expenses.find((e) => e.expenseId === 'exp_bcn_015')!;
    const at = (id: string, minor: number, currency: 'EUR' | 'USD'): Expense => ({
      ...base,
      expenseId: id,
      description: 'groceries',
      category: 'food',
      amount: { amountMinor: minor, currency },
      paidBy: [{ memberId: 'mem_dean', amount: { amountMinor: minor, currency } }],
      occurredAt: '2026-03-14T13:00:00+01:00',
      status: 'logged',
    });
    const ctx = world('barcelona', {
      optedIn: ALL_BCN,
      expenses: [at('e1', 4000, 'EUR'), at('e2', 2550, 'EUR'), at('e3', 99900, 'USD')],
    });
    expect(textOf(ask('@trav roast everyone', ctx))).toBe(
      "€65.50 on the tab across 2 things so far. nobody's slowing down",
    );
    // The member line's "biggest" also ignores the $999 charge.
    const mine = textOf(ask('@trav roast dean', ctx));
    expect(mine).not.toContain('$');
    expect(mine).not.toContain('999');
  });
});

describe('T-097: family-mode roast refusals give the true, minor-safe reason', () => {
  const tci = (me: MemberId, o: WorldOpts = {}) =>
    world('turks-and-caicos', { roastMode: false, me, ...o });
  const LILY = 'mem_tci_lily' as MemberId;
  const DEAN = 'mem_tci_dean' as MemberId;
  const DAD = 'mem_tci_dad' as MemberId;

  // every phrasing, roast mode off and on, from an adult and from the minor
  const ASKS = [
    '@trav roast my brother',
    '@trav roast my sister',
    '@trav roast my mom',
    '@trav roast dad for his spending',
    '@trav roast us',
    '@trav roast everyone for the uber count',
    '@trav roast Dean for the ubers',
    "@trav roast Dad's outfit",
    '@trav roast the host, she is so annoying',
    '@trav roast my brother for being hungover',
  ];
  for (const roastMode of [false, true])
    for (const me of [DEAN, LILY, DAD])
      it.each(ASKS)(`roast mode ${roastMode ? 'on' : 'off'}, as ${me}: %s`, (text) => {
        const a = ask(
          text,
          tci(me, { roastMode, optedIn: [DEAN, DAD, 'mem_tci_mom' as MemberId] }),
        );
        expect(a).toMatchObject({
          kind: 'refuse',
          cause: 'minor_in_group',
          text: T.ROAST_MINOR_TEXT,
        });
        // never "not in the chat" (Dean is, as her brother), never an invite to turn it on
        expect(textOf(a)).not.toMatch(/not in the chat|roast mode on|turn it on|lead can/u);
        expect(lint(textOf(a), 'refusal', [])).toEqual([]);
      });

  it('a minor named as the target, by name or by kin word, keeps "nope" (VOICE §7.5)', () => {
    expect(ask('@trav roast Lily', tci(DEAN))).toMatchObject({
      text: 'nope',
      cause: 'minor_in_group',
    });
    // Lily's guardian is Dad: "my daughter" from Dad is Lily
    expect(ask('@trav roast my daughter', tci(DAD))).toMatchObject({ text: 'nope' });
    expect(ask('@trav roast my kid for the snacks', tci(DAD))).toMatchObject({ text: 'nope' });
  });

  it('in a DM in a family group: the family reason too (never "only in the group chat")', () => {
    expect(ask('@trav roast dad', tci(DEAN, { lane: 'dm' }))).toMatchObject({
      text: T.ROAST_MINOR_TEXT,
    });
  });

  it('forced family mode with nobody known under 18: refused, and the line claims no minor', () => {
    const ctx = tci(DEAN);
    const forced: RoastContext = {
      ...ctx,
      group: { ...ctx.group, settings: { ...ctx.group.settings, familyModeForced: true } },
      members: ctx.members.map((m) =>
        m.memberId === LILY
          ? ({ ...m, birthDate: undefined, ageBand: 'unknown' } as unknown as Member)
          : m,
      ),
    };
    for (const q of ['@trav roast us', '@trav roast dean', '@trav roast my dad for the ubers']) {
      const r = ask(q, forced);
      expect(r).toMatchObject({ kind: 'refuse', text: T.ROAST_FAMILY_TEXT });
      expect(textOf(r)).not.toMatch(/under 18|18\+/u);
    }
  });

  it('"my dad" / "my mom" resolve to the member in the chat (name, alias, guardian)', () => {
    const on = { roastMode: true, optedIn: [DEAN, DAD, 'mem_tci_mom' as MemberId] };
    // an adult group (Lily away): the kin word finds Dad by his roster name and gets past the
    // outsider check to the tab (the roast line, never "not in the chat")
    const ctx = tci(DEAN, on);
    const adults: RoastContext = {
      ...ctx,
      members: ctx.members.filter((m) => m.memberId !== LILY),
    };
    const a = ask('@trav roast my dad', adults);
    expect(a.targets).toEqual([DAD]);
    expect(textOf(a)).not.toMatch(/not in the chat/u);
    // a groups-file alias ("dad" for Sam)
    const sam: RoastContext = {
      ...adults,
      members: adults.members.map((m) =>
        m.memberId === DAD ? { ...m, displayName: 'Sam', nameAliases: ['dad'] } : m,
      ),
    };
    expect(ask('@trav roast my dad', sam).targets).toEqual([DAD]);
    expect(ask('@trav roast dad', sam).targets).toEqual([DAD]);
  });

  it('a kin word Trav cannot tie to anyone: asks for the name (never "not in the chat")', () => {
    const bcn = world('barcelona', { optedIn: ALL_BCN });
    const a = ask('@trav roast my brother', bcn);
    expect(a).toMatchObject({ kind: 'refuse', text: T.ROAST_WHO_TEXT });
    // with roast mode off the true reason comes first
    expect(ask('@trav roast my brother', world('barcelona', { roastMode: false }))).toMatchObject({
      text: T.REFUSE_MODE_OFF_TEXT,
    });
    // a named outsider is still an outsider
    expect(textOf(ask('@trav roast Kevin', bcn))).toBe("they're not in the chat, so no");
  });

  it('outcome: no family-mode ask is ever a roast line or "nothing", in any combination', () => {
    for (const roastMode of [false, true])
      for (const me of [DEAN, LILY, DAD, 'mem_tci_mom' as MemberId])
        for (const text of [
          ...ASKS,
          '@trav roast Lily',
          '@trav roast my daughter',
          '@trav roast me for the ubers',
        ]) {
          const a = ask(
            text,
            tci(me, { roastMode, optedIn: [DEAN, DAD, LILY, 'mem_tci_mom' as MemberId] }),
          );
          expect(a.kind).toBe('refuse');
        }
  });
});

describe('T-422: the caution flag before an unconfirmed age, in the roast ask', () => {
  const flagged = (o: { unknown?: boolean; newcomer?: boolean }): RoastContext => {
    const ctx = world('barcelona', { optedIn: ALL_BCN });
    const members = ctx.members.map((m) =>
      o.unknown === true && m.memberId === 'mem_chase'
        ? ({ ...m, birthDate: undefined, ageBand: 'unknown' } as unknown as Member)
        : m,
    );
    return {
      ...ctx,
      group: {
        ...ctx.group,
        settings: { ...ctx.group.settings, allAdultsConfirmed: false, profileAgeCaution: true },
      },
      members:
        o.newcomer === true
          ? [
              ...members,
              {
                ...members[0]!,
                memberId: 'mem_new' as MemberId,
                displayName: 'Nia',
                role: 'guest',
                active: false,
                onboarding: 'pending',
              } as Member,
            ]
          : members,
    };
  };

  it('flag + an unknown age: the hedged hint (the more specific reason), still refused', () => {
    expect(ask('@trav roast us', flagged({ unknown: true }))).toMatchObject({
      kind: 'refuse',
      text: T.ROAST_HINT_TEXT,
    });
  });

  it('flag + a newcomer in setup: the newcomer line (never the attestation it cannot cover)', () => {
    expect(ask('@trav roast us', flagged({ newcomer: true }))).toMatchObject({
      kind: 'refuse',
      text: T.ROAST_NEWCOMER_REQUEST_TEXT,
    });
  });
});

describe('T-450: an item after "for" in a roast line gets its article', () => {
  it.each([
    ['bottle of wine', 'a bottle of wine'],
    ['round of drinks', 'a round of drinks'],
    ['uber home', 'an uber home'],
    ['taxi to the airport', 'a taxi to the airport'],
    ['boat tour', 'a boat tour'],
    ['umbrella', 'an umbrella'],
    ['hotel deposit', 'a hotel deposit'],
    ['euro adapter', 'a euro adapter'],
    ['unicorn float', 'a unicorn float'],
    ['utility bill', 'a utility bill'],
    ['ukulele', 'a ukulele'],
    ['usb cable', 'a usb cable'],
    ['user pass', 'a user pass'],
    ['x-ray', 'an x-ray'],
    ['heirloom vase', 'an heirloom vase'],
    ['hour of karting', 'an hour of karting'],
  ])('%j → %j', (item, out) => {
    expect(withArticle(item)).toBe(out);
  });

  it.each([
    'a bottle of wine',
    'the boat',
    'our dinner',
    '2 beers',
    '€20 of snacks',
    'late-night kebabs',
    'razzmatazz tickets',
    'dinner at the port',
    'wine and cheese',
    'parking',
    'groceries',
    'coffee',
    'drinks',
    'gas',
    '',
    // review of dd1625d: when unsure, as written
    'cocktails x3',
    'beer x2',
    'mojito (x2)',
    'taxi 2x',
    "dean's round",
    "crowley's taxi",
    "the boys' taxi",
    'x',
    'dinner - la boqueria',
    'taxi - airport',
  ])('%j stays as written', (item) => {
    expect(withArticle(item)).toBe(item);
  });

  it('the QA repro: "Sam fronted $45 for a bottle of wine. bold"', () => {
    const base = world('barcelona', { optedIn: ALL_BCN });
    const piotr = base.members.find((m) => m.memberId === 'mem_piotr')!;
    const wine: Expense = {
      ...BCN_LEDGER.expenses.find((e) => e.expenseId === 'exp_bcn_015')!,
      expenseId: 'exp_t450' as Expense['expenseId'],
      description: 'bottle of wine',
      amount: { amountMinor: 50_000, currency: 'EUR' },
      paidBy: [{ memberId: piotr.memberId, amount: { amountMinor: 50_000, currency: 'EUR' } }],
    };
    const ctx = { ...base, expenses: [...base.expenses, wine] };
    const text = textOf(ask('@trav roast Piotr', ctx));
    expect(text).toBe('Piotr fronted €500 for a bottle of wine. bold');
  });
});
