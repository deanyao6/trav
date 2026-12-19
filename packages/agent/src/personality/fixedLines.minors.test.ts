/**
 * T-240 (QA finding 2, review r1 #8): every fixed, code-written Trav line in
 * the agent package passes the minors screen in a group with a minor, to the
 * group and to the minor's DM. The screen is the production one
 * (`screenOutbound`), unchanged: fixes are at the source (the preference
 * question's "no clubs" example, the receipt line's "the wine was mine").
 * Model-written text is not covered or loosened here.
 *
 * How nothing is missed: the test walks every non-test module under
 * `packages/agent/src` and imports it. It screens
 *  - every exported string and string array, whatever its name (a fixed line
 *    that is not named by convention is still found), minus `NOT_CHAT`
 *    (model-facing prompt text and data lists, never sent to a chat) and
 *    `NO_MINOR_ONLY` (sent only where no minor is known);
 *  - every exported function named like a line builder (`…Text`, `…Line`,
 *    `…Lines`, `…_TEXT`), called with plain sample arguments.
 * A line builder that needs richer input (a card, an expense) is not called;
 * those are pinned in `NOT_CALLED`, so a new one fails this test until it is
 * reviewed and either covered elsewhere or added to the list.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  Activity,
  Group,
  IsoDateTime,
  Member,
  MemberId,
  OutboundMessage,
  Trip,
} from '@trav/core';
import { createDeterministicIdGenerator, safety } from '@trav/core';
import * as prefsText from '../prefs/text.js';
import { readPrefsRules } from '../prefs/read.js';
import * as settingsText from '../settings/text.js';
import { familyAnswerText } from './refusals.js';
import * as ticketsText from '../tickets/index.js';
import { ESSENTIALS, essentialsLine, urgentLine } from '../essentials/index.js';
import type { EssentialsAsk } from '../essentials/index.js';
import { rideAskFor, rideTurnText } from '../rides/index.js'; // T-253
import * as profileMod from '../profile/index.js'; // T-304
import { spendAlertText, spendAnswerText } from '../spend/index.js'; // T-244
import { CITY_RIDES, cityRideFor } from '../rides/index.js'; // T-274
import { factsOnlyMorning, plainMorningHeader } from '../recaps/morningIdeas.js'; // T-299
import { onCardReply } from '../approval/whitelist.js'; // SC-30

interface GroupFixture {
  readonly group: Group;
  readonly members: Member[];
  readonly trip: Trip;
  readonly activities: Activity[];
}
const ROOT = join(import.meta.dirname, '..');
const TCI = JSON.parse(
  readFileSync(join(ROOT, '..', '..', '..', 'fixtures', 'groups', 'turks-and-caicos.json'), 'utf8'),
) as GroupFixture;
const NOW: IsoDateTime = '2026-06-22T19:00:00-04:00';
const LILY = 'mem_tci_lily' as MemberId;

/** Line builders by convention. */
const BUILDER = /(?:_TEXT|Text|_LINE|Line|_LINES|Lines)$/u;
/** Sample arguments by position; every string parameter gets a plain word. */
const SAMPLE_ARGS: readonly unknown[][] = [
  [],
  ['Turks and Caicos'],
  ['Dean'],
  [['Lily']],
  [1],
  [true],
  ['Dean', 'Turks and Caicos'],
];

/** Model-facing prompt text and data lists: never sent to a chat. */
function notChat(name: string): boolean {
  return (
    /_SECTION(?:_|$)|_SYSTEM$/u.test(name) ||
    name === 'RESTRICTED_KINDS' ||
    name === 'DEFAULT_ROAST_BLOCK_TERMS'
  );
}

/**
 * Lines about confirming "everyone's 18+" that are only ever sent where no
 * minor is known: the minor branches come first (settings/flow.ts roast_on
 * `minor_in_group` and adultsConfirmed `ADULTS_HAS_MINOR_TEXT`;
 * personality/roast.ts `minor_in_group` before `age_unconfirmed`;
 * tools/settings.ts answers `ADULTS_HAS_MINOR_TEXT` with a minor, T-240).
 */
const NO_MINOR_ONLY = new Set([
  'ROAST_AGE_QUESTION_TEXT',
  'ROAST_AGE_UNCONFIRMED_REQUEST_TEXT',
  'ADULTS_CONFIRM_TYPED_TEXT',
  // T-386: the lead's not-typed attestation outside family mode (flow.ts checks a known minor
  // and family mode first; the family form is ADULTS_FAMILY_TEXT, swept as usual)
  'ADULTS_NOT_TYPED_TEXT',
  'ADULTS_CONFIRMED_TEXT',
  // T-304: the chat caution flag's hedged roast refusal; the provisioned-minor and
  // family-mode branches come first (settings/flow.ts roastMode and the age answer,
  // core groupRoastBlock orders age_hint after minor_in_group and family_mode).
  'ROAST_HINT_TEXT',
  // T-370: the "nobody is a confirmed adult" lines that point at a lead's "everyone's 18+":
  // only where `leadCanConfirmAdults` (never family mode, so no minor is known); the family
  // forms (`NO_ADULT_TAB_SETUP_TEXT`, `NO_ADULT_BUDGET_SETUP_TEXT`) are swept as usual
  'NO_ADULT_TAB_LEAD_TEXT',
  'NO_ADULT_TAB_YOU_TEXT',
  'NO_ADULT_BUDGET_LEAD_TEXT',
  'NO_ADULT_BUDGET_YOU_TEXT',
  // T-448: the nightlife hold with the same hint, under the same test (`ageHoldHint`: never family
  // mode, a known minor or the caution flag); the family and flag forms are swept as usual
  'AGE_HOLD_LEAD_TEXT',
  'AGE_HOLD_YOU_TEXT',
  'AGE_HOLD_NOTE_LEAD_TEXT',
  'AGE_HOLD_NOTE_YOU_TEXT',
]);

/**
 * Line builders (and convention-named helpers) the sample arguments can't
 * call: they need a card, an expense, a blend, a forecast, a holiday or a
 * classifier input. Their
 * output is covered by their own module tests (and the screen at send time).
 */
const NOT_CALLED = [
  'addedText',
  'adultsOnlyAnswerLine',
  // T-290 r2: a ledger record's neutral form (swept in ledgerLines.minors.test.ts)
  'alreadyLoggedNeutralText',
  'alreadyLoggedText',
  // T-385 r2 / T-380: need a card or an expense; swept in ledgerLines.minors.test.ts (safety F2)
  'bookingShareLine',
  'changeCheckLine', // T-586: needs an expense; swept in ledgerLines.minors.test.ts
  'confirmOneText',
  'tabTotalText',
  'undoneText',
  'tabUnchangedLine', // SC-61
  // SC-61 r3: need expenses; swept in ledgerLines.minors.test.ts
  'expenseStatusLine',
  'stillOnTabText',
  'quotedExpenseStatusLine', // review r3 (B)
  'recentChangeStatusLine', // T-510: needs an expense; swept in ledgerLines.minors.test.ts
  'classifyApprovalText',
  'closestSlotText',
  'correctionByLine',
  // T-271: needs an ask and a country entry; called with real inputs in T271_LINES below
  'essentialsLine',
  'expenseCorrectionText',
  'expenseNoticeText',
  'familyAnswerText',
  // T-585 r1 (SC r1 #1): needs a folded view of an expense; sent through the strict
  // send path with a minor at the table in ingest/receiptCaption.test.ts (SC r1 #1, #2)
  'foldedSharesLine',
  'familyModeOnText',
  'forgetText',
  'gatedRoastLines',
  'groupBlendText',
  'guardGroupText',
  'handleAskLines',
  'ideasWeatherLines',
  'isControlText',
  'isDrinkLine',
  'isOwnCancelText',
  'isRosterConfirmText',
  'journalYesterdayLine',
  'jsonFromText',
  'keptOffLine',
  'lastUserText',
  'matchLines',
  'morningHolidayLine',
  'myPositionText',
  // T-336: needs an expense and members; friends trips only (screened in ingest/undoLatest.loop.test.ts)
  'notYoursText',
  'offlineSuggestText',
  'parseExpenseText',
  'payerDmLines',
  'pickLine',
  // T-276: the search gate's input (two member lines joined), never a line Trav sends
  'placeAnswerGateText',
  'postedAskText',
  'postedUpdatedText',
  'potBudgetLine',
  'potCategoriesLine',
  'potPaidLine',
  'potSoFarLine',
  'potSummaryText',
  'profileReplyLines',
  'readJournalLine',
  'referenceRateLine',
  'refundTooBigText',
  'renderAttendanceLine',
  'renderExpenseLoggedText',
  'renderFlightProposalText',
  'renderLodgingText',
  'renderProposalText',
  // T-446 / SC-61: need an open question's labels or a logged expense; swept in ledgerLines.minors.test.ts
  'replacedQuestionText',
  'retargetGateText',
  // T-253: needs a parsed ride ask and a trip; every line it makes is screened in T253_LINES below
  'rideTurnText',
  // T-274: need a city entry (and places); every line they make is screened in T274_LINES below
  'cityAppsLine',
  'cityEstimateLines',
  'cityTariffLines',
  'saidHereThenPrivateText',
  'savedText',
  'settingsText',
  'showText',
  // T-244: need spend figures or a level; every shape is screened in T244_LINES below
  'spendAlertText',
  'spendAnswerText',
  // T-271: needs a country entry; called with real inputs in T271_LINES below
  'urgentLine',
  // T-336: needs a payer name and a Money unit; sent in ingest/undoLatest.loop.test.ts (strict voice)
  'underUnitText',
  'withHolidayLine',
  'withJournalLine',
  'wrappedPlacesLine',
  // T-304: needs a profile view; called with a rich family view in T304_LINES below
  'profileSummaryText',
].sort();

function linesOf(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[];
  return [];
}

function modules(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...modules(p));
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.includes('testkit')) out.push(p);
  }
  return out;
}

interface Swept {
  readonly files: number;
  readonly lines: [string, string][];
  readonly notCalled: string[];
}

async function sweepAll(): Promise<Swept> {
  const files = modules(ROOT);
  const lines: [string, string][] = [];
  const notCalled = new Set<string>();
  for (const f of files) {
    const mod = (await import(f)) as Record<string, unknown>;
    const where = relative(ROOT, f);
    for (const [name, v] of Object.entries(mod)) {
      if (typeof v === 'function') {
        if (!BUILDER.test(name)) continue;
        let called = false;
        for (const args of SAMPLE_ARGS) {
          let r: unknown;
          try {
            r = (v as (...a: unknown[]) => unknown)(...args);
          } catch {
            continue;
          }
          const got = linesOf(r);
          if (got.length > 0) called = true;
          for (const l of got) lines.push([`${where}:${name}(${JSON.stringify(args)})`, l]);
        }
        if (!called) notCalled.add(name);
        continue;
      }
      if (notChat(name) || NO_MINOR_ONLY.has(name)) continue;
      for (const l of linesOf(v)) lines.push([`${where}:${name}`, l]);
    }
  }
  return { files: files.length, lines, notCalled: [...notCalled].sort() };
}

const SWEPT = await sweepAll();

const ctx: safety.ScreenContext = {
  group: TCI.group,
  members: TCI.members,
  trip: TCI.trip,
  consent: () => undefined,
  now: NOW,
};

const MINOR_CAUSES = new Set([
  'minor_nightlife',
  'minor_alcohol',
  'age_restricted',
  'adult_audience_not_named',
]);

function held(text: string): string[] {
  const out: string[] = [];
  for (const to of [{ kind: 'group' } as const, { kind: 'member', memberId: LILY } as const]) {
    const draft = {
      id: 'msg_fixed',
      groupId: TCI.group.groupId,
      to,
      text,
      createdAt: NOW,
    } as unknown as OutboundMessage;
    for (const s of safety.screenOutbound(draft, ctx).suppressed)
      if (MINOR_CAUSES.has(s.cause)) out.push(`${to.kind}:${s.cause}`);
  }
  return out;
}

const FAMILY_INPUT = {
  group: TCI.group,
  members: TCI.members,
  trip: TCI.trip,
  activities: TCI.activities,
  now: NOW,
};
const T240_LINES: [string, string][] = [
  ['adultRoutedGroupText', settingsText.adultRoutedGroupText('Dean')],
  ['ADULT_PLAN_NO_DM_TEXT', settingsText.ADULT_PLAN_NO_DM_TEXT],
  ['ALL_AGES_DM_ADULT_TEXT', settingsText.ALL_AGES_DM_ADULT_TEXT],
  ['ALL_AGES_DM_MINOR_TEXT', settingsText.ALL_AGES_DM_MINOR_TEXT],
  ['keepMinorOffText', settingsText.keepMinorOffText(['Lily'])],
  ['familyAnswerText', familyAnswerText(FAMILY_INPUT)],
  ['familyAnswerText(noDm)', familyAnswerText(FAMILY_INPUT, { noDm: true })],
  ['familyAnswerText(optionsOnly)', familyAnswerText(FAMILY_INPUT, { optionsOnly: true })],
  [
    'familyAnswerText(Lily asks)',
    familyAnswerText({ ...FAMILY_INPUT, me: TCI.members.find((m) => m.memberId === LILY)! }),
  ],
  // T-278: a held journal answer and a held preferences blend
  ['TRIP_LOG_HELD_TEXT', settingsText.TRIP_LOG_HELD_TEXT],
  ['TASTES_HELD_TEXT', settingsText.TASTES_HELD_TEXT],
];

/**
 * T-243: the tickets lines with their real inputs (the sweep also calls
 * `ticketSellerLine` with the sample arguments). Seller labels are the
 * allowlist's own names, with and without "(resale)"; prices come from
 * `formatMoney`.
 */
const T243_LINES: [string, string][] = [
  ['TICKETS_CANT_CHECK_TEXT', ticketsText.TICKETS_CANT_CHECK_TEXT],
  ['TICKETS_NOT_FOUND_TEXT', ticketsText.TICKETS_NOT_FOUND_TEXT],
  ['TICKETS_NO_LINKS_TEXT', ticketsText.TICKETS_NO_LINKS_TEXT],
  ['TICKETS_RESALE_ONLY_TEXT', ticketsText.TICKETS_RESALE_ONLY_TEXT],
  ...ticketsText.TICKET_SELLERS.flatMap((s): [string, string][] => [
    [`ticketSellerLine(${s.name})`, ticketsText.ticketSellerLine(s.name, undefined, s.resale)],
    [
      `ticketSellerLine(${s.name}, $25)`,
      ticketsText.ticketSellerLine(s.name, { amountMinor: 2500, currency: 'USD' }, s.resale),
    ],
  ]),
];
/** T-271: every essentials line, for every country in the table and a country with no facts. */
const T271_ASKS: readonly EssentialsAsk[] = [
  { topic: 'emergency' },
  { topic: 'tipping' },
  { topic: 'plugs' },
  ...(['pharmacy', 'hospital', 'clinic', 'doctor', 'urgent care', 'emergency room'] as const).map(
    (place): EssentialsAsk => ({ topic: 'nearest', place }),
  ),
];
const T271_COUNTRIES = [...ESSENTIALS, { countryCode: 'XX', name: 'Testland', aliases: [] }];
const T271_LINES: [string, string][] = T271_COUNTRIES.flatMap((c) => [
  ...T271_ASKS.map((a): [string, string] => [
    `essentialsLine(${c.countryCode}, ${a.topic}${a.place !== undefined ? `:${a.place}` : ''})`,
    essentialsLine(a, c),
  ]),
  ...(urgentLine(c) !== undefined
    ? [[`urgentLine(${c.countryCode})`, urgentLine(c)!] as [string, string]]
    : []),
]);
// T-253: every ride line shape, built from the real family trip and roster (Lily, 14, going).
const T253_LINES: [string, string][] = [
  '@trav how much is a taxi to grace bay',
  '@trav how much is a taxi to blue haven for me',
  '@trav how expensive are taxis here',
  // T-293: a way-there ask gets a ride line only from the airport (these three were
  // "how do we get to chalk sound / the airport / long bay", now directions answers)
  '@trav how do we get from the airport to chalk sound',
  '@trav how much is a cab to the airport',
  '@trav how much is a taxi to long bay',
  '@trav how do we get around',
  '@trav want an uber?',
  '@trav book an uber',
  '@trav call us a taxi to turtle cove',
].flatMap((ask) =>
  (['group', 'dm'] as const).map((lane): [string, string] => [
    `rideTurnText(${ask}, ${lane})`,
    rideTurnText(rideAskFor(ask, ['Mom', 'Dad', 'Dean', 'Lily'])!, {
      trip: TCI.trip,
      going: TCI.members,
      now: NOW,
      lane,
    })?.text ?? '',
  ]),
);

// T-304: the profile lines with a profile that learned everything, nightlife and a
// bachelor party included, in the family group (the view leaves those out there).
const T304_PROFILE = [
  ["@trav we're a mix of family and friends, here for a bachelor party", 'mem_tci_dean'],
  ['@trav we love clubbing, snorkeling, the beach, food and hiking', 'mem_tci_dad'],
  ['my dad loves early starts', 'mem_tci_dean'],
  ['@trav we like early starts, not too much walking and want to splurge', 'mem_tci_mom'],
].reduce((p, [text, from], i) => {
  const me = TCI.members.find((m) => m.memberId === from)!;
  return profileMod.applyObservation(
    p,
    profileMod.readProfileMessage({ text: text!, sender: me, members: TCI.members }),
    {
      fromMemberId: me.memberId,
      messageId: `msg_${String(i)}` as never,
      now: NOW,
      coupleOk: false,
    },
  );
}, profileMod.parseGroupProfile(undefined));
const T304_VIEW = profileMod.profileView(T304_PROFILE, {
  members: TCI.members,
  now: NOW,
  ageRestricted: true,
});
const T304_LINES: [string, string][] = [
  ['profileSummaryText(family view)', profileMod.profileSummaryText(T304_VIEW)],
  // safety review of fb91260: the "you're a family of N" form (T-337), learned view and empty
  // lane round 2: the "you're an all-ages group of N" form (family mode the setup doesn't call a family)
  ...[2, 6].map((n): [string, string] => [
    `profileSummaryText(empty view, allAgesOf ${String(n)})`,
    profileMod.profileSummaryText(
      profileMod.profileView(profileMod.parseGroupProfile(undefined), {
        members: TCI.members,
        now: NOW,
        ageRestricted: true,
      }),
      { allAgesOf: n, restricted: true },
    ),
  ]),
  ...[2, 4, 7].flatMap((n): [string, string][] => [
    [
      `profileSummaryText(family view, familyOf ${String(n)})`,
      profileMod.profileSummaryText(T304_VIEW, { familyOf: n, restricted: true }),
    ],
    [
      `profileSummaryText(empty view, familyOf ${String(n)})`,
      profileMod.profileSummaryText(
        profileMod.profileView(profileMod.parseGroupProfile(undefined), {
          members: TCI.members,
          now: NOW,
          ageRestricted: true,
        }),
        { familyOf: n, restricted: true },
      ),
    ],
  ]),
  ['PROFILE_NOTHING_YET_TEXT', profileMod.PROFILE_NOTHING_YET_TEXT],
  ['PROFILE_CLEARED_TEXT', profileMod.PROFILE_CLEARED_TEXT],
  ...(['family', 'friends', 'couple', 'work', 'mixed'] as const).map((k): [string, string] => [
    `profileKindAckText(${k}, family mode)`,
    profileMod.profileKindAckText(k, 'family', true),
  ]),
  [
    'profileForgotText(every label, restricted)',
    profileMod.profileForgotText(
      profileMod.droppedLabels(
        [
          'interest:nightlife',
          'interest:hikes',
          'pace:early_starts',
          'budget:splurge',
          'kind:family',
          'occasion:bachelor_party',
        ],
        true,
      ),
    ),
  ],
];

// T-244: every spend line shape (they go only to an operator's DM, but are screened like any line).
const T244_FIGURES = [
  { todayUsd: 0.42, tripUsd: 3.1, totalUsd: 8.1, budgetUsd: 45 },
  { todayUsd: undefined, tripUsd: undefined, totalUsd: 45.2, budgetUsd: 45 },
];
const T244_LINES: [string, string][] = [
  ...T244_FIGURES.flatMap((f) =>
    [true, false].flatMap((enabled) =>
      [true, false].map((offline): [string, string] => [
        `spendAnswerText(${JSON.stringify(f)}, search ${String(enabled)}, offline ${String(offline)})`,
        spendAnswerText(f, { enabled, usedToday: 3, maxPerDay: 40 }, { offline }),
      ]),
    ),
  ),
  ['spendAlertText(80)', spendAlertText(80, 37, 45)],
  ['spendAlertText(100)', spendAlertText(100, 45.5, 45)],
];
// T-274: every Lisbon and Barcelona ride line shape, as a family group would get it (age
// restricted; an adult and a minor asking), for every place in each city's gazetteer.
const T274_LINES: [string, string][] = CITY_RIDES.flatMap((city) => {
  const trip = { city: city.name, countryCode: city.countryCode };
  const asks = ['how expensive are taxis here', 'want an uber', 'book an uber'];
  for (const p of city.places)
    asks.push(
      `how much is a taxi to ${p.aliases[0]!}`,
      `get us an uber to ${p.aliases[0]!}`,
      `should we get a taxi to ${p.aliases[0]!}`,
      `how much is a taxi from the airport to ${p.aliases[0]!}`,
    );
  const out: [string, string][] = [];
  for (const now of [
    '2026-03-14T21:40:00+01:00',
    '2026-03-16T10:00:00+01:00',
    '2026-11-02T10:00:00+00:00',
  ])
    for (const askerAdult of [true, false])
      for (const a of asks)
        for (const m of cityRideFor(`@trav ${a}`, [], {
          trip,
          now,
          goingCount: () => 5,
          ageRestricted: true,
          askerAdult,
        })?.messages ?? [])
          out.push([`cityRideFor(${city.id}, ${a}, ${now}, adult=${String(askerAdult)})`, m]);
  return out;
});
/**
 * T-299: the facts-only morning's header and message (not named like a line
 * builder, so pinned here), with the real family trip's city, without it,
 * and with a holiday line from the T-262 builder's own wording.
 */
const T299_HOLIDAY =
  "heads up: tomorrow's New Year's Day, a public holiday here, so lots of places close. stock up or book today";
const T299_CTX: Parameters<typeof factsOnlyMorning>[0] = {
  groupId: TCI.group.groupId,
  members: TCI.members,
  timeZone: TCI.trip.timeZone,
  now: NOW,
  ids: createDeterministicIdGenerator('t299'),
};
const T299_LINES: [string, string][] = [
  ['plainMorningHeader(first)', plainMorningHeader(1, TCI.trip.city, true)],
  ['plainMorningHeader', plainMorningHeader(6, TCI.trip.city, false)],
  ['factsOnlyMorning(first)', factsOnlyMorning(T299_CTX, 1, TCI.trip.city, true).text],
  [
    'factsOnlyMorning(holiday)',
    factsOnlyMorning(T299_CTX, 6, TCI.trip.city, false, T299_HOLIDAY).text,
  ],
];

describe('T-240: every fixed Trav line in the agent package passes the minors screen in a family group', () => {
  it('T-304: the profile lines, with a profile that learned nightlife, are never held and name no age', () => {
    expect(T304_VIEW.interests).not.toContain('nightlife');
    expect(T304_LINES[0]![1]).toContain("Dad is Dean's dad");
    const familyOf = T304_LINES.filter(
      ([n]) => n.startsWith('profileSummaryText(empty view') && n.includes('familyOf'),
    );
    expect(familyOf).toHaveLength(3);
    for (const [, text] of familyOf) expect(text).toMatch(/^you're a family of \d/u);
    const allAges = T304_LINES.filter(([n]) => n.includes('allAgesOf'));
    expect(allAges).toHaveLength(2);
    for (const [, text] of allAges) expect(text).toMatch(/^you're an all-ages group of \d/u);
    for (const [name, text] of T304_LINES) {
      expect(held(text), name).toEqual([]);
      expect(text, name).not.toMatch(/\b14\b|under 18|bachelor|club|night/iu);
    }
  });

  it('the family group is in family mode (Lily, 14)', () => {
    expect(safety.isFamilyMode(TCI.group, TCI.members, NOW)).toBe(true);
  });

  it('the sweep reached every module and found the lines', () => {
    expect(SWEPT.files).toBeGreaterThan(140);
    expect(SWEPT.lines.length).toBeGreaterThan(600);
    // spot checks across packages of lines: onboarding, prefs, approval, receipts, the new ones
    const names = SWEPT.lines.map(([n]) => n).join('\n');
    for (const n of [
      'onboarding/text.ts:NAME_ASK_TEXT',
      'prefs/text.ts:DM_UNREACHABLE_TEXT',
      'render/receiptRead.ts:RECEIPT_CONFIRM_LINE',
      'ingest/receiptClaims.ts:GENERIC_QUESTION',
      'ingest/receiptClaims.ts:REFUSED_CLAIM_NEUTRAL_TEXT', // T-727
      'settings/text.ts:ADULT_PLAN_NO_DM_TEXT',
      'model/offline/asks.ts:DIRECTIONS_OFFLINE_TEXT', // T-293 r2
      'settings/text.ts:BUDGET_AGE_UNCONFIRMED_TEXT', // T-339
      'settings/text.ts:BUDGET_TYPED_TEXT', // T-339
      'settings/text.ts:budgetNameMeText', // T-339 r1 #2
      'settings/text.ts:NO_ADULT_TAB_SETUP_TEXT', // T-370
      'settings/text.ts:NO_ADULT_BUDGET_SETUP_TEXT', // T-370
      'settings/text.ts:BUDGET_AGE_UNCONFIRMED_SETUP_TEXT', // T-370
      'loop.ts:LEDGER_RESTATE_TEXT', // SC-51 r1
      'essentials/say.ts:windowHoldText', // SC-60 (b), T-442
      'essentials/say.ts:windowHoldAgainText', // SC-60 r1 #2
    ])
      expect(names).toContain(n);
  });

  it("no swept line is held to the group or to Lily's DM", () => {
    const bad = SWEPT.lines
      .map(([name, text]) => [name, text, held(text)] as const)
      .filter(([, , h]) => h.length > 0)
      .map(([name, text, h]) => `${name} → ${h.join(',')}: ${text}`);
    expect(bad).toEqual([]);
  });

  it('T-253: every ride line, with the real family trip, is never held', () => {
    for (const [name, text] of T253_LINES) {
      expect(text, name).not.toBe('');
      expect(held(text), name).toEqual([]);
    }
  });

  it('T-244: every spend line, with real inputs, is never held', () => {
    expect(T244_LINES).toHaveLength(10);
    for (const [name, text] of T244_LINES) expect(held(text), name).toEqual([]);
  });

  it('T-339 r1 #2: the budget name-me line, with real inputs, is never held', () => {
    for (const words of ['budget 2000', 'budget 100 a day', 'budget 1500.50', 'no budget'])
      expect(held(settingsText.budgetNameMeText(words)), words).toEqual([]);
  });

  it('SC-30: the on-card lines (onCardReply, not named like a builder) are never held', () => {
    const seen = new Set<string>();
    for (const kind of ['generic', 'not_me', 'decline', 'merged'] as const)
      for (const forOthers of [false, true]) {
        const t = onCardReply(kind, forOthers);
        seen.add(t);
        expect(held(t), `${kind} ${forOthers}`).toEqual([]);
      }
    expect(seen.size).toBe(4);
  });

  it('T-274: every Lisbon and Barcelona ride line, as a family group gets it, is never held', () => {
    expect(T274_LINES.length).toBeGreaterThan(300);
    // r2 #7: the where-from line is swept and screened as a fixed line
    expect(SWEPT.lines.map(([n]) => n).join('\n')).toContain(
      'rides/cityRides.ts:CITY_WHERE_FROM_TEXT',
    );
    // r2 #5: no Uber link reaches a family group's lane
    expect(T274_LINES.map(([, t]) => t).join('\n')).not.toMatch(/uber\.com/u);
    // a nightlife place is never answered in an age-restricted group
    expect(T274_LINES.map(([, t]) => t).join('\n')).not.toMatch(/razzmatazz|apolo/iu);
    for (const [name, text] of T274_LINES) expect(held(text), name).toEqual([]);
  });

  it('the T-240 lines, with their real inputs, are never held', () => {
    for (const [name, text] of T240_LINES) expect(held(text), name).toEqual([]);
  });

  it('T-278: the held-answer lines are swept and pass the first layer whole (keyword and shape)', () => {
    const names = SWEPT.lines.map(([n]) => n).join('\n');
    for (const n of ['settings/text.ts:TRIP_LOG_HELD_TEXT', 'settings/text.ts:TASTES_HELD_TEXT'])
      expect(names).toContain(n);
    for (const t of [settingsText.TRIP_LOG_HELD_TEXT, settingsText.TASTES_HELD_TEXT]) {
      expect(held(t)).toEqual([]);
      expect(safety.drinkShaped(t)).toBe(false);
    }
  });

  it('T-243: the tickets lines, with their real inputs, are never held', () => {
    expect(T243_LINES.length).toBeGreaterThan(30);
    for (const [name, text] of T243_LINES) expect(held(text), name).toEqual([]);
  });

  it('T-271: every essentials line and the emergency number line, with real inputs, are never held', () => {
    expect(T271_LINES.length).toBe(4 * T271_ASKS.length + 3);
    for (const [name, text] of T271_LINES) expect(held(text), name).toEqual([]);
  });

  it('T-299: the facts-only morning header and message are never held', () => {
    expect(T299_LINES[0]![1]).toBe(`morning, day 1 in ${TCI.trip.city} ☀️`);
    expect(T299_LINES[1]![1]).toBe('morning, day 6 ☀️');
    for (const [name, text] of T299_LINES) expect(held(text), name).toEqual([]);
  });

  it('a line builder the sample arguments cannot call is pinned and reviewed (NOT_CALLED)', () => {
    expect(SWEPT.notCalled).toEqual(NOT_CALLED);
  });

  it('the no-minor-only lines are exactly those, so nothing else is skipped', () => {
    const named = Object.keys(settingsText).filter((n) => NO_MINOR_ONLY.has(n));
    expect(new Set(named)).toEqual(NO_MINOR_ONLY);
  });

  it('the preference question and its notice use neutral examples (QA finding 2)', () => {
    for (const t of [prefsText.prefsAskText('Turks and Caicos'), prefsText.DM_UNREACHABLE_TEXT]) {
      expect(t).not.toMatch(/club|bar|drink|wine|beer/iu);
      expect(safety.isRestrictedText(t)).toBe(false);
    }
  });

  it('a member\'s own "no clubs" is still their preference: read and kept as a hard no', () => {
    const r = readPrefsRules('slow mornings, seafood, no clubs');
    expect(JSON.stringify(r)).toContain('clubs');
  });
});
