/**
 * T-290 (QA checkpoint Q1): the sibling of `fixedLines.minors.test.ts` for the
 * ledger lines. Those lines echo an expense's own words, so the sample
 * arguments there can't call them (they are pinned in its `NOT_CALLED`). Here
 * each exported ledger line builder is called with a DRINK-NAMED expense in a
 * family-mode group (the TCI fixture, Lily 14) and the message is put through
 * the production send path (`sendOutbound`: the unchanged screen, the voice
 * lint, the lane). Nothing may be dropped: a ledger change is never silent.
 *
 *  - Builders that return the whole message (the T-165 notices, "what did you
 *    just do?", the "logged:" card) are sent exactly as built.
 *  - Builders that return text are wrapped the way their one call site wraps
 *    them (`ledgerRecord.echoes` = the expense's description: chatExpense
 *    `question`, the loop's `recordMessage`, receipt `text`), and the same
 *    text WITHOUT the mark is shown to be held, so the mark is what carries it.
 *
 * `LEDGER_BUILDERS` pins the list: a new exported ledger line builder that is
 * pinned in `fixedLines.minors.test.ts` NOT_CALLED must be added here too.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  AuditEvent,
  Expense,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, createSimulatedClock, safety } from '@trav/core';
import { createMemoryStores } from '@trav/core/storage';
import { createSimulatorChannel } from '@trav/adapters';
import { sendOutbound } from '../outbound/send.js';
import type { SendDeps } from '../outbound/send.js';
import { alreadyLoggedNeutralText, alreadyLoggedText } from '../ingest/chatExpense.js';
import { postedAskText, postedUpdatedText } from '../ingest/card.js';
import {
  AGE_UNCONFIRMED_LEDGER_TEXT,
  confirmOneText,
  MINOR_LEDGER_TEXT,
  refundTooBigText,
  undoneText,
} from '../ingest/correction.js';
import { bookingShareLine, tabTotalText } from '../balances/ask.js';
import type { BalancesResult } from '../tools/ledger.js';
import { noRateQuestion } from '../ingest/expenseText.js';
import {
  expenseCorrectionText,
  expenseNoticeText,
  renderExpenseCorrection,
  renderExpenseNotice,
} from '../render/expenseNotice.js';
import { renderLastAction } from '../render/lastAction.js';
import { DELETE_KEPT_TEXT, keptOnText, replacedQuestionText } from '../ingest/correction.js';
import { TAB_UNCHANGED_PLAIN_TEXT, tabUnchangedLine } from '../ingest/ledgerClaim.js';
import {
  changeCheckLine,
  expenseStatusLine,
  notFoundOnTabText,
  notOnTabText,
  quotedExpenseStatusLine,
  recentChangeStatusLine,
  stillOnTabText,
  TAB_STATUS_NEUTRAL_TEXT,
  TAB_STATUS_WHICH_TEXT,
} from '../ingest/ledgerStatus.js';
import { renderExpenseLogged } from '../render/expenseConfirm.js';
import { renderExpenseLoggedText } from '../tools/ledger.js';
import type { RenderContext } from '../render/common.js';
import * as ST from '../settings/text.js'; // T-370

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
}
const TCI = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'fixtures',
      'groups',
      'turks-and-caicos.json',
    ),
    'utf8',
  ),
) as GroupFixture;
const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const LILY = 'mem_tci_lily' as MemberId;
const PAYER = TCI.members.find((m) => m.memberId !== LILY && m.role === 'lead') ?? TCI.members[0]!;

/** Drink-named expense descriptions, as members type them. */
const DRINKS = ['2 cocktails', 'rum punch', 'beers', 'bottle of wine', 'margaritas at sunset'];

/** The exported ledger line builders this test calls (see the header). */
const LEDGER_BUILDERS = [
  'alreadyLoggedNeutralText',
  'alreadyLoggedText',
  'bookingShareLine',
  'changeCheckLine', // T-586
  'confirmOneText',
  'expenseCorrectionText',
  'expenseStatusLine',
  'quotedExpenseStatusLine',
  'recentChangeStatusLine', // T-510
  'expenseNoticeText',
  'noRateQuestion',
  'refundTooBigText',
  'renderExpenseCorrection',
  'renderExpenseLogged',
  'renderExpenseLoggedText',
  'renderExpenseNotice',
  'renderLastAction',
  'replacedQuestionText',
  'stillOnTabText',
  'tabTotalText',
  'tabUnchangedLine',
  'undoneText',
];

function expense(description: string, i = 0): Expense {
  return {
    expenseId: `exp_${String(i)}`,
    groupId: TCI.group.groupId,
    tripId: TCI.trip.tripId,
    description,
    category: 'drinks',
    amount: { amountMinor: 2400, currency: TCI.trip.currency },
    paidBy: [
      { memberId: PAYER.memberId, amount: { amountMinor: 2400, currency: TCI.trip.currency } },
    ],
    split: {
      method: 'equal',
      participants: TCI.members.filter((m) => m.memberId !== LILY).map((m) => m.memberId),
    },
    source: 'chat',
    sourceRef: { kind: 'message', id: `in_${String(i)}` },
    occurredAt: NOW,
    createdAt: NOW,
    createdBy: PAYER.memberId,
    status: 'logged',
  };
}

function world() {
  const clock = createSimulatedClock(NOW);
  const ids = createDeterministicIdGenerator('ll');
  const stores = createMemoryStores({ clock, ids });
  const channel = createSimulatorChannel({
    clock,
    conversations: [
      {
        conversationId: TCI.group.conversationId,
        participants: TCI.members.map((m) => ({
          handle: m.senderId,
          displayName: m.displayName,
          memberId: m.memberId,
        })),
      },
    ],
  });
  const deps: SendDeps = {
    channel,
    group: TCI.group,
    members: TCI.members,
    trip: TCI.trip,
    consent: () => undefined,
    audit: stores.group.audit,
    clock,
    handleFor: (id) => TCI.members.find((m) => m.memberId === id)?.senderId,
    voice: 'strict',
  };
  const rctx: RenderContext = {
    groupId: TCI.group.groupId,
    members: TCI.members,
    timeZone: TCI.trip.timeZone,
    now: NOW,
    ids,
  };
  return { deps, rctx };
}

/** Sends through the production path; the delivered text, or null when dropped. */
async function delivered(message: OutboundMessage): Promise<string | null> {
  const { deps } = world();
  const out = await sendOutbound(message, deps);
  return out.sent === null ? null : (out.outbound as OutboundMessage).text;
}

function textMessage(text: string, echoes?: readonly string[]): OutboundMessage {
  return {
    id: 'msg_line',
    groupId: TCI.group.groupId,
    to: { kind: 'group' },
    text,
    ...(echoes !== undefined ? { ledgerRecord: { echoes } } : {}),
  };
}

function lastActionEvents(e: Expense): AuditEvent[] {
  return [
    {
      id: 'ev_1',
      seq: 1,
      ts: NOW,
      groupId: TCI.group.groupId,
      tripId: TCI.trip.tripId,
      type: 'ledger.entry_created',
      actor: { kind: 'member', id: PAYER.memberId },
      visibility: 'group',
      payload: { expenseId: e.expenseId },
    } as unknown as AuditEvent,
  ];
}

describe('T-290: every ledger line builder, with a drink-named expense, is sent in a family group', () => {
  it('the fixture group is in family mode', () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW)).toBe(true);
  });

  it('the list is the ledger subset of the builders the minors sweep cannot call', () => {
    const notCalled = readFileSync(join(import.meta.dirname, 'fixedLines.minors.test.ts'), 'utf8');
    // the minors sweep's builder convention (names ending in Text/Line/Lines)
    const builder = /(?:_TEXT|Text|_LINE|Line|_LINES|Lines)$/u;
    for (const name of LEDGER_BUILDERS.filter((n) => builder.test(n)))
      expect(notCalled, name).toContain(`'${name}'`);
  });

  for (const d of DRINKS) {
    it(`"${d}": whole messages go out as built`, async () => {
      const e = expense(d);
      const { rctx } = world();
      const messages: [string, OutboundMessage][] = [
        ['renderExpenseNotice', renderExpenseNotice({ expenses: [e] }, rctx)],
        [
          'renderExpenseNotice(familyTab)',
          renderExpenseNotice({ expenses: [e], familyTab: true }, rctx),
        ],
        ['renderExpenseCorrection', renderExpenseCorrection([e], rctx)],
        [
          'renderLastAction',
          renderLastAction({ events: lastActionEvents(e), lookups: { expense: () => e } }, rctx),
        ],
        ['renderExpenseLogged', renderExpenseLogged({ expense: e, familyPot: {} }, rctx)],
      ];
      for (const [name, m] of messages) {
        expect(m.text, name).toMatch(new RegExp(d.split(' ').at(-1)!, 'i'));
        expect(await delivered(m), name).toBe(m.text);
      }
    });

    it(`"${d}": text builders go out with their call site's mark, and are held without it`, async () => {
      const e = expense(d);
      const { rctx } = world();
      const label = d.toLowerCase();
      const lines: [string, string, readonly string[]][] = [
        ['alreadyLoggedText', alreadyLoggedText(e), [e.description]],
        ['postedUpdatedText', postedUpdatedText(d, e.amount, e.amount), [d]],
        ['postedAskText', postedAskText(d, e.amount, e.amount), [d]],
        ['refundTooBigText', refundTooBigText(label, e.amount), [label]],
        ['noRateQuestion', noRateQuestion(label, '€30', 'USD'), [label]],
        ['expenseNoticeText', expenseNoticeText({ expenses: [e] }, rctx), [e.description]],
        ['expenseCorrectionText', expenseCorrectionText([e], rctx), [e.description]],
        [
          'renderExpenseLoggedText',
          renderExpenseLoggedText(e, [], TCI.members, [], {}),
          [e.description],
        ],
        // T-380 (safety F2): the delete confirm and its result, as `ask` / `remove` send them
        [
          'confirmOneText(take off)',
          confirmOneText(e, TCI.members, TCI.trip.timeZone, 'take off'),
          [e.description],
        ],
        [
          'confirmOneText(change)',
          confirmOneText(e, TCI.members, TCI.trip.timeZone, 'change'),
          [e.description],
        ],
        [
          'undoneText',
          undoneText(e, TCI.members, TCI.trip.timeZone, { twin: false, sofar: '' }),
          [e.description],
        ],
        [
          'undoneText(twin, pot)',
          undoneText(e, TCI.members, TCI.trip.timeZone, {
            twin: true,
            sofar: ' · $24 of $1,500 so far',
          }),
          [e.description],
        ],
      ];
      // T-449, T-446, SC-61: the kept-on line, the replaced-question line, the tab-unchanged how-to
      const q = replacedQuestionText([label]);
      lines.push(['keptOnText', keptOnText(label), [label, e.description]]);
      lines.push(['replacedQuestionText', q.text, q.echoes ?? []]);
      for (const kind of ['delete', 'fix', 'split'] as const)
        for (const lane of ['group', 'dm'] as const) {
          const t = tabUnchangedLine(kind, `@trav bin the ${d}`, [e], lane);
          expect(t.text, `${kind} ${lane}`).toMatch(/^i didn't change the tab/);
          lines.push([`tabUnchangedLine(${kind}, ${lane})`, t.text, t.echoes ?? []]);
        }
      // SC-61 r3: the status answers ("still on the tab: …", "no … on the tab now")
      for (const mode of ['off', 'fix'] as const) {
        const st = expenseStatusLine({ mode, subject: label }, [e], TCI.members);
        expect(st.text).toBe(
          stillOnTabText(mode, [{ what: label, amount: '$24', payer: PAYER.displayName }]),
        );
        lines.push([`expenseStatusLine(${mode})`, st.text, st.echoes ?? []]);
      }
      const gone = expenseStatusLine(
        { mode: 'off', subject: label },
        [{ ...e, status: 'undone' }],
        TCI.members,
      );
      expect(gone.text).toBe(notOnTabText(label));
      lines.push(['expenseStatusLine(undone)', gone.text, gone.echoes ?? []]);
      lines.push(['notFoundOnTabText', notFoundOnTabText(label), [label]]);
      for (const q of [e, { ...e, status: 'undone' as const }]) {
        const ql = quotedExpenseStatusLine('off', [q], TCI.members);
        lines.push([`quotedExpenseStatusLine(${q.status})`, ql.text, ql.echoes ?? []]);
        // T-510: "did you take it off?" right after a change
        for (const mode of ['off', 'fix'] as const) {
          const rl = recentChangeStatusLine(mode, q, TCI.members);
          lines.push([`recentChangeStatusLine(${mode}, ${q.status})`, rl.text, rl.echoes ?? []]);
        }
        // T-586: "did that work?" right after a change, each kind of change
        for (const type of ['ledger.entry_created', 'ledger.entry_deleted', 'ledger.entry_edited'])
          for (const putBack of [false, true]) {
            const cl = changeCheckLine({ type, putBack, revert: putBack, expense: q }, TCI.members);
            lines.push([
              `changeCheckLine(${type}, ${String(putBack)}, ${q.status})`,
              cl.text,
              cl.echoes ?? [],
            ]);
          }
      }
      for (const [name, text, echoes] of lines) {
        expect(await delivered(textMessage(text, echoes)), name).toBe(text);
        // without the mark the drink word is held: the mark is what carries it
        expect(await delivered(textMessage(text)), `${name} (unmarked)`).toBeNull();
      }
    });
  }

  it('r2 #4: the neutral forms callers supply name no expense and pass the full screen', async () => {
    for (const d of DRINKS) {
      const e = expense(d);
      for (const text of [
        confirmOneText(e, TCI.members, TCI.trip.timeZone, 'take off', true),
        alreadyLoggedNeutralText(e),
        postedUpdatedText('', e.amount, e.amount),
        postedAskText('', e.amount, e.amount),
        refundTooBigText('that one', e.amount),
        DELETE_KEPT_TEXT, // T-449
        replacedQuestionText([d, 'taxi']).text, // T-446
        tabUnchangedLine('delete', `@trav bin the ${d}`, [e], 'group').neutral!, // SC-61
        expenseStatusLine({ mode: 'off', subject: d }, [e], TCI.members).neutral!, // SC-61 r3
      ]) {
        expect(text, d).not.toMatch(new RegExp(d.split(' ').at(-1)!, 'i'));
        expect(await delivered(textMessage(text)), `${d}: ${text}`).toBe(text);
      }
    }
  });

  it("to Lily's own DM a record is never sent with the drink word: its neutral form goes", async () => {
    const e = expense('2 cocktails');
    const m: OutboundMessage = {
      ...textMessage(alreadyLoggedText(e), [e.description]),
      to: { kind: 'member', memberId: LILY },
    };
    const got = await delivered(m);
    expect(got).not.toBeNull();
    expect(got).not.toMatch(/cocktail/i);
    expect(safety.isRestrictedText(got!)).toBe(false);
  });
});

describe('T-343: the ledger refusals by age are sent, to the group and to the member, in both kinds of group', () => {
  /** TCI with every birth date removed and no family mode: the ages are unconfirmed. */
  const unconfirmedMembers = TCI.members.map((m) => {
    const { birthDate: _b, ...rest } = m;
    return { ...rest, ageBand: 'unknown' as const };
  });

  it('family mode (Lily 14) and an unconfirmed group: each line goes out as written', async () => {
    const unconfirmedGroup = {
      ...TCI.group,
      settings: { ...TCI.group.settings, familyModeForced: false, allAdultsConfirmed: false },
    };
    expect(safety.groupAgeUnconfirmed(unconfirmedGroup, unconfirmedMembers, NOW)).toBe(true);
    expect(safety.isFamilyMode(unconfirmedGroup, unconfirmedMembers, NOW)).toBe(false);
    for (const text of [MINOR_LEDGER_TEXT, AGE_UNCONFIRMED_LEDGER_TEXT]) {
      // the group lane and the member's own DM, in family mode
      expect(await delivered(textMessage(text)), text).toBe(text);
      expect(
        await delivered({ ...textMessage(text), to: { kind: 'member', memberId: LILY } }),
        text,
      ).toBe(text);
      // and in the unconfirmed group, through the same send path
      const { deps } = world();
      const out = await sendOutbound(textMessage(text), {
        ...deps,
        group: unconfirmedGroup,
        members: unconfirmedMembers,
      });
      expect(out.sent, text).not.toBeNull();
      expect((out.outbound as OutboundMessage).text, text).toBe(text);
      expect(safety.isRestrictedText(text)).toBe(false);
    }
  });

  it('T-370: the setup forms go out as written in family mode and unconfirmed; the lead forms in the unconfirmed group', async () => {
    const unconfirmedGroup = {
      ...TCI.group,
      settings: { ...TCI.group.settings, familyModeForced: false, allAdultsConfirmed: false },
    };
    const viaUnconfirmed = async (text: string) => {
      const { deps } = world();
      const out = await sendOutbound(textMessage(text), {
        ...deps,
        group: unconfirmedGroup,
        members: unconfirmedMembers,
      });
      return out.sent === null ? undefined : (out.outbound as OutboundMessage).text;
    };
    for (const text of [ST.NO_ADULT_TAB_SETUP_TEXT, ST.NO_ADULT_BUDGET_SETUP_TEXT]) {
      expect(await delivered(textMessage(text)), text).toBe(text);
      expect(
        await delivered({ ...textMessage(text), to: { kind: 'member', memberId: LILY } }),
        text,
      ).toBe(text);
      expect(await viaUnconfirmed(text), text).toBe(text);
      expect(text).not.toMatch(/18/u);
    }
    for (const text of [
      ST.NO_ADULT_TAB_LEAD_TEXT,
      ST.NO_ADULT_TAB_YOU_TEXT,
      ST.NO_ADULT_BUDGET_LEAD_TEXT,
      ST.NO_ADULT_BUDGET_YOU_TEXT,
    ])
      expect(await viaUnconfirmed(text), text).toBe(text);
  });
});

describe('T-385 r2 (safety F2): the lines beside an open card go out in a family group', () => {
  const card = { headline: 'snorkel trip', currency: TCI.trip.currency, totalMinor: 9000 };
  const totals = {
    currency: TCI.trip.currency,
    mode: 'split',
    totalSpentMinor: 10740,
    folded: [],
    balances: [],
    transfers: [],
  } as unknown as BalancesResult;

  it('the share, total and not-on-the-card lines and the tab total, to the group and to Lily', async () => {
    const lines = [
      bookingShareLine(card, 1800, false),
      bookingShareLine(card, 1800, true),
      bookingShareLine(card, undefined, false),
      tabTotalText(totals),
      `${tabTotalText(totals)}\n${bookingShareLine(card, undefined, true)}`,
    ];
    expect(lines.slice(0, 4)).toEqual([
      "plus $18 for snorkel trip if it's booked",
      "plus $90 for snorkel trip if it's booked",
      "snorkel trip isn't on the tab yet, $90 total if it's booked",
      '$107.40 on the tab so far',
    ]);
    for (const text of lines) {
      expect(safety.isRestrictedText(text), text).toBe(false);
      expect(await delivered(textMessage(text)), text).toBe(text);
      expect(
        await delivered({ ...textMessage(text), to: { kind: 'member', memberId: LILY } }),
        text,
      ).toBe(text);
    }
  });
});

describe('SC-61 r3: the fixed status and plain lines name nothing and pass the full screen', () => {
  it.each([TAB_UNCHANGED_PLAIN_TEXT, TAB_STATUS_WHICH_TEXT, TAB_STATUS_NEUTRAL_TEXT])(
    '%s',
    async (text) => {
      expect(await delivered(textMessage(text)), text).toBe(text);
    },
  );
});
