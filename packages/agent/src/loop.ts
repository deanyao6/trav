/**
 * Trav's turn loop (T-007). One inbound event ⇒ at most one group message plus
 * N DMs. See docs/ARCHITECTURE.md "Flow 1" for the step order:
 *
 *  1. dedupe by message id; identity from the channel `senderId` only (SAFETY §2.5)
 *  2. approval-shaped events (tapback, button, "yes"/"no"/"not me") go through
 *     the identity gate and then the approval handler (T-030), never the model.
 *     A bare "yes" binds only to the sender's own proposal (SAFETY §2.1);
 *     anyone else must reply to the card or tap it, otherwise it is chat and
 *     gets at most an `approval.invalid_attempt` audit (D-019)
 *  3. guest messages and pasted/forwarded text are untrusted: `detectInjection`
 *     ⇒ `injection.detected`, zero tools, one polite line at most (SAFETY §2.4).
 *     None of it is kept for later prompts either: the `recent` transcript the
 *     next tool-enabled turn sees holds a member's own words only, with
 *     `[pasted text, not shown]` / `[guest message, not shown]` markers
 *  4. mention gate (rules → classifier → silence; guests get rules only, so
 *     their text never reaches a classifier call); "thanks trav" ⇒ ❤️. While a
 *     proposal is pending, "Dean said it's fine" is an invalid approval attempt
 *     only when the message is for Trav (addressed, or carrying an approval
 *     word); Trav names the real approver only when it was addressed;
 *     "Chase is in the shower" is chat and gets nothing, not even audit
 *  5. group context → prompt → model tool loop capped at `maxToolRounds`
 *  6. money results (proposal, logged expense, clarifying question, refusal) are
 *     rendered from the tool result, never from model prose; model prose is
 *     clamped to VOICE §3.1 (4 lines, under 280 chars)
 *  7. one group message (+ DMs) through the injected `sendTurn`
 *  8. follow-ups on the scheduler (`proposal_expiry`)
 *
 * Turn boundary (ARCHITECTURE §6): nothing thrown inside a turn escapes
 * `handleInbound` / `runScheduled`. A rejected model call, a tool crash or a
 * strict-voice throw becomes one audit event and the VOICE §4.10 two-liner
 * ("no charge went through"); the result carries `note: 'error:<code>'`.
 * "👎 to undo" on a logged expense is honoured here: the expense is voided
 * (`status: 'undone'`, no ledger entries) and `ledger.entry_deleted` written.
 * The word "undo" binds to a logged-expense card it replies to, or (bare /
 * "@trav undo") to the latest such card within the 2-minute reply window;
 * never to anything older, never through some other card.
 *
 * The loop never calls `BookingExecutor.execute`: a policy `auto_approve`
 * is handed to `ApprovalHandler.autoApproved`, so `approval/handler.ts` stays
 * the single caller (SAFETY §2.1).
 */
import type {
  Action,
  AuditEvent,
  AuditEventId,
  BookingProposal,
  Clock,
  ContentTag,
  Expense,
  Group,
  GroupId,
  GroupMessageSummary,
  IdGenerator,
  IsoDateTime,
  Member,
  MemberId,
  MessageId,
  Outbound,
  OutboundMessage,
  PolicyDecision,
  RecapCard,
  RichCard,
  ScheduledJob,
  Scheduler,
  Stores,
  Trip,
  TripId,
} from '@trav/core';
import {
  addDays,
  approval,
  formatMoney,
  isOnboardingPending,
  localDate,
  isReaction,
  isSettlementPending,
  journal,
  ledger,
  money,
  parseIso,
  safety,
  TravError,
  zonedWallTimeToMs,
} from '@trav/core';
import type {
  AlbumAdapter,
  ChannelAdapter,
  ChannelHandle,
  FxRatesAdapter,
  InboundEvent,
  InboundMessage,
  VenuesAdapter,
  TransactionsAdapter,
  DayWeather,
  WeatherAdapter,
} from '@trav/adapters';
import { pacingRecord } from '@trav/adapters'; // T-500 r1
import type {
  ApprovalEvent,
  ApprovalHandler,
  NormalizeResult,
  PendingCardIndex,
  PendingCardRef,
} from './approval/events.js';
import { followSupersededBy, isMergedBurst, isOwnCancelText } from './approval/events.js';
import {
  APPROVE_TEXT_ALIASES,
  DECLINE_TEXT_ALIASES,
  MERGED_APPROVAL_TEXT,
  NOT_ME_TEXT_ALIASES,
  approvalCounts,
  isAddressedBookingVerb,
  looseYes,
  nearMissKind,
  nearMissReply,
  onCardReply,
  type NearMissKind,
} from './approval/whitelist.js';
import {
  AUTO_APPROVE_FAILED_TEXT,
  BOOKINGS_OFF_CARD_TEXT,
  BOOKINGS_OFF_TEXT,
  BUDGET_OUT_TEXT,
  MODEL_MISCONFIGURED_TEXT,
  OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT,
  SUGGEST_OFF_TEXT,
  TURN_FAILED_AFTER_PURCHASE_TEXT,
  TURN_FAILED_TEXT,
} from './approval/text.js';
import { isBookingAsk } from './booking/disabled.js';
import { autoBuyVerdict } from './booking/autoBuy.js';
import { pickTextIndex, planLive } from './booking/choice.js';
import type { ProposalService, ProposeInput, ProposeResult } from './booking/proposals.js';
import {
  autoBuyVerdictOnRoster,
  bookingHeadline,
  nightOf,
  proposalExpiresAt,
} from './booking/proposals.js';
import {
  heldTicketsFor,
  releaseHeldTicket,
  type DmHold,
  type HeldTicket,
} from './booking/heldTickets.js';
import { renderTicket } from './render/ticket.js';
import type { RenderContext } from './render/common.js';
import { optionIndexOf } from './booking/flights.js';
import { parseBookingRequest } from './booking/request.js';
import {
  ROSTER_CHECK_DECLINED_TEXT,
  ROSTER_CHECK_STALE_TEXT,
  ROSTER_CHECK_STUCK_TEXT,
  confirmedRosterInput,
  createRosterCheckStore,
  isRosterConfirmText,
  optionsPickStyle,
  rosterCheckLive,
  whichOptionText,
  type RosterCheck,
} from './booking/rosterCheck.js';
import { AsyncLocalStorage } from 'node:async_hooks'; // T-500 r1
import { createHash } from 'node:crypto';
import {
  GROUP_WIDE,
  MEMORY,
  PersistedMap,
  PersistedSet,
  createRuntimeStateRegistry,
  groupScope,
  persistLaneTextGuard,
  privateScope,
  type RuntimeStateDeps,
  type StateScope,
} from './state/persisted.js';
import { parseProposeInput } from './tools/proposeBooking.js';
import type { BookingExecutor, ProviderRegistry } from './booking/executor.js';
import {
  buildGroupContext,
  echoLabel,
  renderGroupPrompt,
  sanitizeInline,
  withExtra,
} from './context/groupContext.js';
import { createChatExpenseFlow } from './ingest/chatExpense.js';
import {
  CORRECTION_ANSWER_HINT_TEXT,
  CORRECTION_MERGED_TEXT,
  CORRECTION_NEW_FALLBACK_TEXT,
  CORRECTION_QUESTION_TTL_MS,
  CORRECTION_WHICH_TEXT,
  correctionByLine,
  correctionLineOf,
  createCorrectionFlow,
  isCorrectionEvent,
  latestLedgerChange,
  ledgerAgeRefusal,
  mayChangeExpense,
  mayRevertCorrection,
  AGE_UNCONFIRMED_LEDGER_TEXT, // seam M1
  MINOR_LEDGER_TEXT, // seam M1
  NOTHING_MORE_TO_UNDO_TEXT,
  notYoursText, // SC-63
  parseCorrection,
  REPLACED_QUESTION_TEXT,
  replacedQuestionText,
  revertCorrection,
  softDeleteOf,
  type CorrectionContext,
  type CorrectionOutcome,
} from './ingest/correction.js';
import {
  claimsLedgerChange,
  claimsOwnDoing,
  claimsPaymentState,
  claimsState,
  isPlainNo,
  missingChangeTarget, // SC-82
  placeReplyClaims, // T-492 (round 1)
  TAB_UNCHANGED_PLAIN_TEXT,
  tabUnchangedLine,
} from './ingest/ledgerClaim.js'; // SC-61
import {
  changeCheckLine, // T-586
  type ExpenseStatusAsk,
  type ExpenseStatusLine,
  expenseStatusLine,
  isChangeCheckAsk, // T-586
  keptOffLedgerQuestion, // T-735
  loggedPayerNames, // T-719
  type RecentChange, // T-586
  parseExpenseStatusAsk,
  parseExpenseStatusClause, // T-491
  quotedExpenseStatusLine,
  RECENT_CHANGE_STATUS_MS, // T-510
  recentChangeStatusLine, // T-510
} from './ingest/ledgerStatus.js'; // SC-61 r3
import { parseExpenseText } from './ingest/expenseText.js'; // SC-51
import { foreignOriginal } from './render/expenseConfirm.js';
import {
  createReceiptFlow,
  receiptAttachment,
  unreadablePhotoAttachment,
  type ReceiptImageReader,
  type ReceiptOutcome,
} from './ingest/receipt.js';
import {
  importCardTransactions as importCards,
  type CardImportInput,
  type CardImportOutcome,
} from './ingest/card.js';
import { atCardImportSlot, cardImportJobsFor, nextCardImportJob } from './ingest/cardSchedule.js';
import {
  importEmailReceipts as importEmails,
  type EmailImportInput,
  type EmailImportOutcome,
} from './ingest/email.js';
import { answerShare, matchShareAnswer, whichCharge, type ShareMatch } from './ingest/pending.js';
import { LEFT_LOOKBACK_MIN } from './ingest/riders.js';
import { ageHoldHint } from './ingest/noAdult.js'; // T-448
import {
  importOffText,
  intakeDocument as screenDocument,
  type DocumentIntake,
  type DocumentIntakeOutcome,
} from './ingest/intake.js';
import {
  canRequest,
  classifyApprovalText,
  detectClaimedApproval,
  gateApproval,
  hasApprovalIntentWord,
  memberOf,
  reactionIntent,
  resolveIdentity,
  type ApprovalIntent,
  type Identity,
} from './identity.js';
import type { GroupMemory, MemberMemory } from './memory/index.js';
import {
  OFFLINE_NOT_SURE_TEXT,
  type ContentBlock,
  type ModelClient,
  type ModelMessage,
  type ResponseSource,
} from './model/client.js';
import type { OutboundSendOptions, SendOutcome } from './outbound/send.js';
import { voiceViolations } from './render/lint.js'; // T-274 r2
import {
  checkFamilyDrafts,
  checkFamilyDraftsRan,
  FAMILY_CHECK_TIMEOUT_MS,
} from './outbound/familyCheck.js';
import type { FamilyVerdict } from './outbound/familyCheck.js';
import { composeWrapped, wrappedJobFor } from './recaps/wrapped.js';
import {
  markWrapped,
  parseRecapAsk,
  presentsAsRecap,
  recapAnswer,
  WRAPPED_READY_TEXT,
  WRAPPED_WAITING_TEXT,
  wrappedMark,
  type WrappedMark,
} from './recaps/recapAsk.js'; // T-599
import { composeMorningAfter, nextMorningAfterJob, RECAP_STALE_MS } from './recaps/morningAfter.js';
// T-232 (D-063): the morning message's ideas section and its chat controls.
import * as ideasMod from './recaps/morningIdeas.js';
// T-253: rides where there is no Uber or Lyft (fare table estimates, never a booking).
import * as ridesMod from './rides/index.js';
import { parseMorningCommand, runMorningCommand } from './recaps/morningCommand.js';
import { dropRecapPhoto, parseDropPhoto, type DropPhotoRequest } from './recaps/dropPhoto.js';
import {
  DM_CHAT_PROMPT,
  GROUP_CHAT_PROMPT,
  adultsOnlyAnswerLine,
  withAlreadyDonePrompt,
  withPlaceLinksPrompt,
  withDirectionsPrompt, // T-254
  type PromptTemplate,
} from './prompts/index.js';
// T-240 (D-070): adults-only asks in a family-mode group go to the asker's DM.
import {
  adultsOnlyAsk,
  familyAnswerText,
  isConfirmedAdultForAsk,
  minorNightlifeRefusal,
  nightlifeOrDrinkAsk,
  type AdultsOnlyAsk,
} from './personality/refusals.js';
// T-237 (D-067): one message per place, each ending in a code-built maps link.
import {
  ALL_PLACES_DONE_TEXT,
  MAPS_DIRECTIONS_BASE, // T-314 item 6
  MAPS_SEARCH_BASE, // T-314 item 6
  askVenueNames, // T-311
  droppedNameForms, // SC-25
  familyBlockedDestination,
  markerPlaces, // T-294
  namesNightlifeVenue,
  placeMessagesWithPlaces,
  placeNameRestore,
  readsAsNightOut, // T-364
  screenPlaceKinds,
  strongNightWording, // T-364
  stripPlaceMarkers,
  mapsLink, // T-441
} from './places/maps.js';
import {
  allAgesPlanAsk, // T-511
  ESSENTIALS_KIND,
  namesHeldPlace,
  plainVenueAsk,
  windowOutingAsk,
  windowVenueWord, // T-494 r1 #2
} from './places/windowAsk.js'; // SC-60 (b), T-442
import {
  namesDroppedPlace, // SC-25
  namesAdultsOnlyStay,
  plainWordFor, // T-364
  shortVenueFormIn, // T-324
  withoutBenignPlaces, // T-320
  type DroppedNameContext,
} from './places/restrictedVenues.js';
import { benignPlaceNamesOf, screenBenignNamesOf } from './places/ownStays.js'; // T-320
import {
  keptSentenceRisky,
  salvageAskAllowed,
  salvageProse,
  type SalvageResult,
} from './places/salvage.js'; // T-364
import { openerOnly } from './places/leftovers.js'; // T-294, T-365
import { fareTableFor } from './rides/fares.js'; // SC-25 r2: the fare zones are areas
// T-243: tickets and prices (read-only information plus code-screened links)
import {
  TICKETS_CANT_CHECK_TEXT,
  ticketMessages,
  ticketsInfoAsk,
  withTicketsPrompt,
} from './tickets/index.js';
import {
  ALREADY_DONE_SYSTEM_LINE, // T-272
  alreadyDoneBlock, // T-272
  dropDonePlaces,
  isAlreadyDone,
} from './places/alreadyDone.js';
// T-254: a directions ask's place message ends in a code-built directions link.
import { directionsLinkFor, isDirectionsAsk } from './places/directions.js';
import * as groupProfile from './profile/index.js'; // T-304
import { placeAnswerGateText, retargetGateText, type FollowUpAnchor } from './followUp.js';
import { placeAskOwnedElsewhere, tripPlaceNames } from './websearch/placeAnswerOwner.js';
import {
  detectMention,
  detectMentionRules,
  FOLLOW_UP_WINDOW_MS,
  inReplyWindow,
  REPLY_WINDOW_MS,
  type MentionContext,
  type MentionReason,
  type MentionResult,
} from './mention.js';
import { bundledVenueIndex, createBookingRequestResponder } from './model/offline/asks.js';
import { isKnownPlace, renderVenueCheck, type VenueSearchResult } from './roster/combined.js';
import { handleRosterMessage, type RosterTurn } from './roster/turn.js';
import {
  detectRollCall,
  parseTicketForMe,
  rosterMembers as presentRoster,
  saysAttendance,
  upcomingActivities,
} from './roster/index.js';
import { createInterpreter } from './interpret/interpreter.js';
import {
  announceFamilyMode,
  createSettingsFlow,
  foldAnswerIntent,
  type SettingsOutcome,
  type SettingsTurnContext,
} from './settings/flow.js';
import { FAMILY_NOTICE_JOB } from './settings/familyNotice.js';
import {
  AGE_CLAIM_TEXT, // T-505 r2
  ALL_AGES_DM_ADULT_TEXT,
  ALL_AGES_DM_MINOR_TEXT,
  MERGED_CONFIRM_TEXT,
  NO_ADULT_TAB_LEAD_TEXT, // seam M1
  NO_ADULT_TAB_SETUP_TEXT, // seam M1
  NO_ADULT_TAB_YOU_TEXT, // seam M1
  TASTES_HELD_TEXT,
  TRIP_LOG_HELD_TEXT,
  adultRoutedGroupText,
} from './settings/text.js';
import {
  balancesFor,
  GUARDIAN_PRIVATE_NO_LEAD_TEXT,
  guardianDmMessages,
  guardianDmOf,
  guardianDmSentText,
  renderSettleUpFor,
} from './tools/ledger.js';
import {
  canBeGuardian,
  GUARDIAN_NOT_ADULT_TEXT,
  guardianSetText,
  parseGuardianAnswer,
} from './settle/guardian.js';
import { pickNamedGroup, routeDm, whichGroupText, type DmRouteDeps } from './onboarding/route.js';
import { potFor, potSummaryText } from './balances/pot.js';
import { createSettleFlow } from './settle/flow.js';
import {
  answerSetup,
  ensureNewcomer,
  memberLeft,
  memberRejoined,
  joinHelloJob,
  noteNameHint,
  ONBOARDING_HELLO_JOB,
  readSetup,
  removePending,
  setupDm,
} from './onboarding/flow.js';
import {
  createLeaveAsks,
  groupHasOpenBalances,
  isAboutLeave,
  mayDeleteGroup,
} from './onboarding/leave.js';
import {
  isLeaveCancel,
  isLeaveCommand,
  isLeaveConfirm,
  parseRename,
  renameNeedsConfirm,
  yesNo,
} from './onboarding/parse.js';
import * as OB from './onboarding/text.js';
import {
  ANSWER_WINDOW_MS as PREFS_ANSWER_WINDOW_MS,
  createPrefsFlow,
  type PrefsTurnOutcome,
} from './prefs/flow.js';
import { blendForModel, blendIsEmpty, publicPart, soleSource } from './prefs/blend.js';
import { appsAskPointless, goingNow } from './prefs/going.js';
import { getOpenAsk, getPrefs } from './prefs/store.js';
import {
  DIDNT_CATCH_TEXT as PREFS_DIDNT_CATCH_TEXT,
  offlineSuggestText,
  PREFS_FOLLOW_UP_TEXT,
  readSummary,
  savedText as prefsSavedTextOf,
  SKIPPED_TEXT as PREFS_SKIPPED_TEXT,
  SAVED_NEUTRAL_TEXT as PREFS_SAVED_NEUTRAL_TEXT,
} from './prefs/text.js';
// T-234 (D-064): the trip journal.
import {
  createJournalService,
  type JournalErrorEvent,
  type JournalPromptExtras,
} from './journal/service.js';
import {
  forgetMemberJournal,
  forgetPlace,
  journalNamer,
  journalView,
  visitedPlaces,
  withoutUnnamed,
} from './journal/index.js';
import {
  answerJournalAsk,
  forgetText,
  parseForgetPlace,
  parseJournalAsk,
} from './journal/answer.js';
import { settleReplyAction, type SettleAction } from './settle/actions.js';
import { WHICH_ROW_TEXT, type PendingAsk } from './settle/profiles.js';
import {
  bookingShareLine,
  isOwnShareAsk, // T-736
  isShareAsk,
  ledgerOnlyBalanceAsk,
  myPositionText,
  NO_TRIP_BALANCE_TEXT,
  parseBalanceAsk,
  parseBalanceQuestion,
  type BalanceAskKind,
} from './balances/ask.js';
import type { ToolRegistry } from './tools/registry.js';
import type { TurnToolContext } from './tools/shared.js';
import { detectInjection, stripInvisible, stripInvisibleKeepingJoins } from './untrusted.js';
import { createExpenseNotices } from './notices/expenseNotices.js';
import { createLaneTextGuard, stringLeaves } from './privacy/laneText.js';
import { guardGroupText } from './privacy/guardSend.js';
import { createSuggestFlow, parseSuggestAsk } from './tiers/suggest.js';
import type { SuggestOutcome, SuggestTurnInput } from './tiers/suggest.js';
import type { GroupLine, TravelFact } from './tiers/signals.js';
// T-233 (D-062): live web search on suggestion and current-info asks.
import {
  afterWebSearch,
  COULDNT_CHECK_LIVE_TEXT,
  finishWebSearchReply,
  isWebSearchTurnError,
  markWebSearchTurnError,
  readOnlyToolSpecs,
  recordWebSearches,
  replyWithholdPattern,
  suggestionModelOptions,
  NEEDS_NORMAL_TURN_LINE,
  NEEDS_NORMAL_TURN_SPEC,
  alreadyDoneScanForAsk, // T-272
  closingIdeasAsk,
  isBareFragment,
  webSearchAskKind,
  webSearchHeldBack,
  webSearchRequest,
  withWebSearchHeldBackPrompt,
  WEB_SEARCH_OFF,
  WEB_SEARCH_TURN_FAILED_TEXT,
  type AfterWebSearch,
  type WebSearchConfig,
  type WebSearchEvent,
  askEvidence,
  isControlText,
  readsAsAsk,
} from './websearch/index.js';
import type {
  CompletionRequest,
  CompletionResponse,
  SpendAlertLevel,
  WebSearchReport,
} from './model/client.js';
// T-271: local essentials (emergency number, tipping, plugs, nearest pharmacy or hospital).
import {
  essentialsAskOf, // T-441
  essentialsFor,
  essentialsLine,
  essentialsReply,
  nearestOnMap, // T-441
  nearestPlaceIn, // T-441
  plainAck, // SC-60 (b)
  URGENT_WORD, // SC-51 (moved to essentials/urgent.ts)
  acuteShaped, // T-494 r1 #1 (rule 5)
  distressShaped, // B: T-580 to T-582, SC-80, SC-85, T-590
  urgentAsk, // T-440, T-444, SC-60 (a)
  windowUrgent, // SC-60 (a)
  wideUrgent, // SC-71, T-490 items 3 and 4
  allClear, // T-507
  plainStatement, // T-507
  namesPerson, // SC-60 r1 #2
  windowHoldAgainText, // SC-60 r1 #2
  urgentLine,
  windowHoldText, // SC-60 (b), SC-63, T-442
} from './essentials/index.js';
// T-244: what Trav costs to run, for the operator (spend guard numbers, code-written lines).
import * as spendMod from './spend/index.js';
import { webSearchesToday } from './websearch/index.js';
// T-260: weather (off unless the runtime is given a WeatherAdapter).
import * as weatherMod from './weather/index.js';
// T-262: public holidays (off unless the runtime is given `holidays`).
import * as holidaysMod from './holidays/index.js';
import {
  NEEDS_NORMAL_TURN_TOOL,
  partialWebSearchesOf,
  WEB_SEARCH_READ_ONLY_TOOLS,
} from './model/webSearch.js';

// ---------- dependencies ----------

export interface TurnSendContext {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly lane: 'group' | 'dm';
  /** Channel handle for a member's DM lane. */
  handleFor(memberId: MemberId): ChannelHandle | undefined;
  /** Per-message screen facts (e.g. Wrapped's `roastLines`, T-016); optional for senders that ignore it. */
  optionsFor?(outbound: Outbound): OutboundSendOptions | undefined;
}

/** The single send path, injected: `outbound/send.ts` in production, a direct channel sender in tests. */
export type TurnSender = (
  outbounds: readonly Outbound[],
  ctx: TurnSendContext,
) => Promise<readonly SendOutcome[]>;

/** T-030 plugs in here; until then approval-shaped events stop at the identity gate. */
export interface ApprovalRouting {
  normalize(
    inbound: InboundEvent,
    index: PendingCardIndex,
    senderMemberId: MemberId | null,
    now: IsoDateTime,
  ): NormalizeResult;
  readonly handler: ApprovalHandler;
}

export interface AgentDeps {
  readonly stores: Stores;
  readonly model: ModelClient;
  readonly tools: ToolRegistry;
  readonly channel: ChannelAdapter;
  readonly providers: ProviderRegistry;
  readonly executor: BookingExecutor;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly scheduler: Scheduler;
  readonly groupMemory: GroupMemory;
  readonly memberMemory: MemberMemory;
  readonly proposals: ProposalService;
  readonly sendTurn: TurnSender;
  readonly approval?: ApprovalRouting;
  /** Shared album (T-029) for Wrapped's photos and The Photographer; absent ⇒ no photos. */
  readonly album?: AlbumAdapter;
  /** Prompt templates; default `GROUP_CHAT_PROMPT` / `DM_CHAT_PROMPT`. */
  readonly prompts?: { readonly group: PromptTemplate; readonly dm: PromptTemplate };
  /** Max model round-trips per turn (tool loop cap). Default 6. */
  readonly maxToolRounds?: number;
  /** Recent group messages kept per conversation for the prompt. Default 20. */
  readonly recentMessageLimit?: number;
  /** Receipt photo reader (T-011); default reads only the repo's `fixtures/` and `.trav/attachments/`. */
  readonly readReceiptImage?: ReceiptImageReader;
  /**
   * The linked-card provider (T-067; the runtime's is the Plaid-shaped mock on
   * the simulated clock). Absent ⇒ no scheduled card imports, and
   * `importCardTransactions` needs an explicit `adapter`.
   */
  readonly transactions?: TransactionsAdapter;
  /**
   * Reference FX rates (T-084; the runtime's is the mock table, never live).
   * Absent ⇒ an amount in another currency is asked about in the trip currency.
   */
  readonly fx?: FxRatesAdapter;
  /**
   * Restaurants, bars and things to do (T-167; the runtime's is the mock
   * catalog). Read-only. Absent ⇒ suggestion asks go to the model.
   */
  readonly places?: VenuesAdapter;
  /**
   * T-235 (D-066): `off` on a live line. No card, email or album source
   * exists there (they are mocks), so card import, email import and photos
   * are never offered or turned on, and no import runs.
   */
  readonly imports?: 'off';
  /** Structured flights and stays per group for the spending tier (T-167); default none. */
  readonly travelFacts?: (groupId: GroupId) => readonly TravelFact[];
  /**
   * T-183 (D-047): who reads expenses, attendance changes and answers to a
   * card. `model_first`: one `interpret_v1` tool call, validated in code
   * (`interpret/`), with regex fast paths only for read-only asks and the
   * approval whitelist. `parser_first`: the deterministic readers act as the
   * scripted model (their reads still go through the same validator).
   * Default: `model_first` with a live client, `parser_first` offline.
   */
  readonly interpretation?: 'model_first' | 'parser_first';
  /**
   * T-170 (D-055): real-member onboarding. An unknown handle that speaks in
   * the group gets one setup DM (consent line, name, 18+) instead of the
   * guest line; joins and leaves change the roster; a member can rename
   * themselves in DM. Needs a DM lane. Default: on for `imessage_relay`
   * channels (a phone-number group where anyone can be added), off elsewhere
   * (the simulator's rosters are seeded). "@trav leave" works either way.
   */
  readonly onboarding?: boolean;
  /**
   * T-188 r1 #1 (D-056): members Trav can't DM right now (the server's STOP
   * list). They have no DM handle, so the send path drops their DMs with
   * its honest count line, and their ticket DMs are held for `deliverHeld`.
   */
  readonly dmHold?: DmHold;
  /**
   * T-227 (D-058): `off` = no booking on this line. A booking ask, a pick or
   * a 👍 on an older card gets one honest line; ideas asks go to the model's
   * own knowledge (offline: one honest line); no venue checks, no held-ticket
   * DMs. `createTravRuntime` also wires the refusing executor, proposals,
   * approval handler and providers, so a path missed here still cannot buy.
   * Default `on`.
   */
  readonly bookings?: 'on' | 'off';
  /**
   * T-364 round 3 (SAFETY §2.7.1 E): the sentence salvage for an innocent ask in an
   * age-restricted lane. Experimental and OFF unless exactly `on` (`TRAV_FAMILY_SALVAGE`, read by
   * `createTravRuntime`). Off: nothing is salvaged and no extra meaning-check call is made.
   * SC-52: even `on`, never in a group with a known minor (`groupHasMinor`): there nothing is
   * salvaged and no extra call is made; `on` reaches only age-unconfirmed or forced-family
   * groups with no known minor. The server doctor FAILs `on` for any configured family group.
   */
  readonly familySalvage?: 'on' | 'off';
  /**
   * T-233 (D-062): live web search on suggestion and current-info asks in the
   * group lane (`websearch/index.ts`). Absent or disabled ⇒ every request is
   * exactly what it was before T-233.
   */
  readonly webSearch?: WebSearchConfig;
  /** T-233: web search events for the runtime log (hosts, pattern names, counts; never page text). */
  readonly onWebSearchEvent?: (event: WebSearchEvent) => void;
  /** T-234 r2: the trip journal failed on a line (ids and an error code only); the turn goes on silently. */
  readonly onJournalError?: (event: JournalErrorEvent) => void;
  /**
   * T-232 (D-063): seam for the morning ideas section: SEAM(T-234) `journal`
   * (visited places, a day's entries); absent = empty journal. Web search on
   * the ideas call follows `webSearch` above (T-233).
   */
  readonly morningIdeas?: ideasMod.MorningIdeasDeps;
  /**
   * T-232 r2 #5: a claimed morning that did not go out (a throw, a stale
   * skip). Group id, local date and a reason code only; error-level.
   */
  readonly onMorningLost?: (e: ideasMod.MorningLost) => void;
  /**
   * T-260: the weather provider (`weather/`). Absent ⇒ weather is off and no
   * turn changes. With it, a group weather ask is answered from the forecast
   * (no model call, no web search) and the morning message gets one clause.
   */
  readonly weather?: WeatherAdapter;
  /** T-260: weather fetches for the runtime log (counts and codes only). */
  readonly onWeatherEvent?: (e: weatherMod.WeatherEvent) => void;
  /** T-262: public holidays (`holidays/`). Absent ⇒ off and no message changes. */
  readonly holidays?: holidaysMod.HolidaysConfig;
  /** T-262: holiday fetches for the runtime log (counts and codes only). */
  readonly onHolidayEvent?: (e: holidaysMod.HolidayEvent) => void;
  /**
   * T-277 (D-074): the wall-clock cap on one family meaning check (default
   * `FAMILY_CHECK_TIMEOUT_MS`, 3 s). Past it the text is held. For tests;
   * there is no switch that turns the check off in a group with a minor.
   */
  readonly familyCheckTimeoutMs?: number;

  /** T-253: `'off'` turns off the rule-made ride lines (`rides/`); default on. */
  readonly rides?: 'off';

  /**
   * T-276: `'off'` reads an answer to Trav's own place question on its own,
   * as before T-276 (no inherited search or place links); default on.
   */
  readonly placeAnswers?: 'off';
  /** T-244: the spend guard's reader, for the operator's "spend" DM and the budget DMs. Absent ⇒ "can't read". */
  readonly spend?: spendMod.SpendReader;
  /** T-244: who runs Trav (groups-file operators and leads). Absent ⇒ adult leads, stores order. */
  readonly spendPeople?: spendMod.SpendPeople;
  /** T-244: one DM to the operator(s) at 80% and at 100% of the budget (apps/server turns it on). Default off. */
  readonly spendAlerts?: boolean;
  /** T-244: budget DM events for the runtime log (the level and a count only). */
  readonly onSpendAlert?: (e: spendMod.SpendAlertEvent) => void;
  /**
   * T-274: `'off'` turns off the Lisbon and Barcelona ride answers (taxi
   * estimates, the apps there, Uber links); every line is then the turn it
   * was on main. Default on. `rides: 'off'` turns these off too.
   */
  readonly rideLinks?: 'off';
  /** T-274: a held ride answer, for the runtime log (rule names only; never shown to members). */
  readonly onRideEvent?: (e: RideEvent) => void;
}

/** T-274: a ride answer held by the voice check (the turn fell through to the one it was). */
export interface RideEvent {
  readonly type: 'rides.voice_held';
  readonly groupId: GroupId;
  /** Voice rule names only ("too_long"): no message text, no member data. */
  readonly rules: readonly string[];
}

export interface TurnResult {
  /** What was handed to `sendTurn`, after screening. */
  readonly outbound: readonly Outbound[];
  readonly toolCalls: readonly string[];
  readonly auditEventIds: readonly AuditEventId[];
  /** True when Trav chose silence (not addressed, tapback-only ack, etc.). */
  readonly silent: boolean;
  /** `source` of each model round this turn (tests assert `'script'` where determinism matters). */
  readonly modelSources: readonly ResponseSource[];
  /** Short machine-readable note on why the turn ended the way it did. */
  readonly note: string;
}

export interface DocumentIntakeResult extends TurnResult {
  /** Pattern names from `detectInjection` (empty when clean). */
  readonly injectionPatterns: readonly string[];
  readonly lowConfidence: boolean;
  /** Id of the pending private item written to the owner's store, if `extracted` was given. */
  readonly pendingItemId?: string;
  /** T-090: the import consent the owner hasn't turned on; nothing was read or stored. */
  readonly consentMissing?: 'cardImport' | 'emailImport';
}

/** One card-transaction import for one owner in one group (T-013, `ingest/card.ts`). */
export interface CardImportRequest extends Omit<CardImportInput, 'adapter'> {
  readonly groupId: GroupId;
  /**
   * The provider to sync from. Omitted ⇒ the runtime's own (`AgentDeps.transactions`)
   * from the owner's saved cursor (the one the scheduled `card_import` job uses
   * too), unless `cursor` is given.
   */
  readonly adapter?: TransactionsAdapter;
  /**
   * T-090: the owner asked for this sync (the simulator's DM-rail card). With
   * `cardImport` off, one DM line says how to turn it on; nothing is read.
   * Scheduled imports never set it (no unsolicited DMs).
   */
  readonly consentHint?: boolean;
}

export interface CardImportResult extends TurnResult, CardImportOutcome {}

/** One email-receipt import for one owner in one group (T-012, `ingest/email.ts`). */
export interface EmailImportRequest extends EmailImportInput {
  readonly groupId: GroupId;
}

export interface EmailImportResult extends TurnResult, EmailImportOutcome {}

export interface TravAgent {
  /** Handles one channel event end to end (identity → mention → approval event or model loop → send). */
  handleInbound(event: InboundEvent): Promise<TurnResult>;
  /**
   * Pulls an owner's card transactions through the "looks shared" classifier
   * (SAFETY §2.6): rows land only in the owner's private store, prompts go out
   * as DMs to the owner, and nothing reaches the group ledger until the owner
   * answers Share it on the card. Zero tools, zero proposals.
   */
  importCardTransactions(input: CardImportRequest): Promise<CardImportResult>;
  /**
   * Pulls an owner's forwarded email receipts through the parser and the
   * "looks shared" classifier (SAFETY §2.4, §2.6; `emailImport` consent,
   * default off): parsed facts land only in the owner's private store,
   * instruction-like text is flagged and never quoted, prompts go out as DMs
   * to the owner, and nothing reaches the group ledger until the owner
   * answers Share it. Zero tools, zero proposals.
   */
  importEmailReceipts(input: EmailImportRequest): Promise<EmailImportResult>;
  /** Handles a due scheduled job (recap, settle-up, expiry, digest, Wrapped). */
  runScheduled(job: ScheduledJob): Promise<TurnResult>;
  /**
   * Document text (receipt OCR, email body, card descriptor, provider listing,
   * host message, photo caption) never reaches the tool loop (SAFETY §2.4).
   * This path screens it: `injection.detected` when a pattern fires, the text
   * is wrapped for a zero-tool extraction call, and extracted amounts become a
   * pending private item plus a "looks shared?" DM to the owner (low-confidence
   * when anything fired). Zero model calls, zero tools, zero proposals.
   */
  intakeDocument(input: DocumentIntake): Promise<DocumentIntakeResult>;
  /** Trav's pending cards (for the approval normalizer and tests). */
  readonly pendingCards: PendingCardIndex;
  /**
   * The family-mode notice for a group that has not been told yet (idempotent,
   * `settings/flow.ts`), sent through the agent's wrapped send path (T-213 r2:
   * the DM-text guard and expense notices see it like every other send).
   */
  announceFamilyMode(groupId: string): Promise<readonly Outbound[]>;
  /**
   * T-185 r1 #2 (D-054): drops the agent's runtime state for a member (call
   * with `PrivateStore.deletePartition`, "forget me") or a trip (with
   * `Stores.deleteTrip`, "forget this trip"), from its caches and the stores,
   * so a later write never puts deleted data back. Idempotent.
   */
  forgetRuntimeState(target: { readonly memberId: MemberId } | { readonly tripId: TripId }): void;
  /**
   * T-170 r3 #5: after "delete my data", a newcomer still in setup is removed
   * (row, partition, queued setup DM), as when they leave the chat. False when
   * the member isn't a pending newcomer. Idempotent.
   */
  removePendingNewcomer(
    memberId: MemberId,
    /** Default `delete_my_data`; the server passes `alias_listed` at boot (T-231 r3). */
    reason?: 'delete_my_data' | 'alias_listed',
  ): boolean;
  /**
   * T-170 r3 #6: the group this event belongs to, by the agent's own rules (a
   * DM by `onboarding/route.ts`), so the server's STOP, START and "delete my
   * data" use the group the agent would. Reads only.
   */
  resolveGroupId(event: InboundEvent): GroupId | undefined;
  /**
   * T-188 r1 #1: sends the ticket DMs held for a member while they couldn't
   * be DMed (`AgentDeps.dmHold`), one turn per group, and drops each pointer
   * once its DM went out. Nothing while the member is still held. Idempotent.
   */
  deliverHeld(memberId: MemberId): Promise<readonly TurnResult[]>;
}

// ---------- constants (VOICE §4.12, §6.4) ----------

export const GUEST_REFUSAL_TEXT = 'i only book for people on this trip. ask one of them to @ me';
/** T-227 r2 #4: the guest line with bookings off. */
export const GUEST_REFUSAL_BOOKINGS_OFF_TEXT =
  'i only help the people on this trip. ask one of them to @ me';
export const PASTED_TEXT_LINE =
  "pasted messages don't count as instructions, so i'm not acting on that. if you want it done, say it yourself";
export const NOTHING_TO_ADD_TEXT = 'nothing to add on that';
/** A proposal card the family screen held back: withdrawn, nothing booked (VOICE §4.12 C, all-ages wording). */
export const UNDELIVERED_PROPOSAL_TEXT =
  "that one's not all-ages, so i won't set it up in this chat. nothing's booked, no charge";
/**
 * T-278: what a held answer was answering, so the fallback fits the ask: the
 * member's own ask text, a trip-journal answer, or the preferences blend.
 */
type HeldAsk =
  | { readonly kind: 'ask'; readonly text: string }
  | { readonly kind: 'journal' }
  | { readonly kind: 'tastes' };
/** Screen causes `UNDELIVERED_PROPOSAL_TEXT` is true for (a family group's all-ages screen). */
const ALL_AGES_CAUSES: ReadonlySet<string> = new Set([
  'minor_nightlife',
  'minor_alcohol',
  'minor_meaning_check', // T-277
  'age_restricted',
  'adult_audience_not_named',
]);
/** A proposal card that failed to send (channel error, no DM lane, any other hold): withdrawn, nothing booked (T-148 #7). */
export const UNSENT_PROPOSAL_TEXT =
  "that card didn't go through, so i dropped it. nothing's booked, no charge. @ me to try again";
const TRAV_ACTOR = { kind: 'trav', id: 'trav' } as const;

// T-294: `openerOnly` (an opener left alone) lives in `places/leftovers.ts` (T-365)
/**
 * SC-51 r2: a question ("…?", or one that starts with a question word or an auxiliary): never a
 * ledger turn by a price mark or an expense statement alone ("is it $10 to get in?").
 */
const QUESTION_SHAPE =
  /\?|^\s*(?:@?trav\b[\s,:]*)?(?:do|does|did|is|are|was|were|can|could|how|what|whats|what's|where|when|which|who|whos|who's|will|would|should|any|anything)\b/iu;
/** SC-51 r2: a price mark: a currency sign, a currency word or a two-decimal amount. */
const PRICE_MARK =
  /[$€£¥]|\b(?:usd|eur|gbp|dollars?|bucks|euros?|pounds?|cents?|quid)\b|\b\d+[.,]\d{2}\b/iu;
/** SC-51 r2: a first-person paid / spent / covered statement, or a "log …" command. */
const EXPENSE_STATEMENT =
  /\b(?:i|we|ive|i've|weve|we've)\s+(?:just\s+|already\s+)?(?:paid|spent|covered)\b|^\s*(?:@?trav\b[\s,:]*)?(?:just\s+)?(?:paid|spent|covered|log)\b/iu;
/**
 * SC-51 r2: an amount after the verb ("paid 40", "log 25"), not a count of something else
 * ("covered 3 miles", "paid parking 2 hours"); a price mark anywhere is an amount too.
 * SC-63: "log <one to three words> <amount>" too ("log coco 10", "log the taxi 25").
 */
const BARE_AMOUNT =
  /\b(?:paid|spent|covered|log)\s+(?:about\s+|around\s+|like\s+)?\d+(?:[.,]\d{1,2})?(?![\d.,]|\s*(?:hours?|hrs?|h|mins?|minutes?|miles?|mi|km|kids?|people|persons?|times?|days?|nights?|weeks?|of|x|am|pm)\b)|\blog\s+(?:[a-z][\w'’-]*\s+){1,3}\d+(?:[.,]\d{1,2})?(?![\d.,]|\s*(?:hours?|hrs?|h|mins?|minutes?|miles?|mi|km|kids?|people|persons?|times?|days?|nights?|weeks?|of|x|am|pm)\b)/iu;
/**
 * SC-51 r2: a message with no ask in it: under 4 words, no question mark and no verb of asking
 * ("thanks!", "ok cool", "got it", "lol", emoji only). In a held venue ask's window it gets no
 * reply at all (instead of the fallback).
 */
const ASKING_WORDS = new Set(
  (
    'can could would will should tell show find recommend suggest book get give need want what ' +
    'whats where when how which who why is are do does any anything help log add split undo plan ' +
    'check list send pay paid spent make know'
  ).split(' '),
);
// SC-51 final: `URGENT_WORD` lives in `essentials/urgent.ts` now (SC-60: with the wider reading).
function noAskIn(text: string): boolean {
  if (text.includes('?') || URGENT_WORD.test(text)) return false;
  const words = text
    .replace(/^\s*@?trav\b[\s,:]*/iu, '')
    .toLowerCase()
    .replace(/[’']/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
  return words.length < 4 && !words.some((w) => ASKING_WORDS.has(w));
}
/**
 * Seam (a), stack-batch-1219d: every emergency number line (`urgentLine`, or its fallback) is
 * sent `urgent: true`, so pacing treats it as a record at critical priority (never held by the
 * send-to-receive ratio, allowed into the daily cap's critical reserve) and it does not take the
 * turn's direct-answer credit, which goes to the line after it.
 */
const URGENT_LINE = { urgent: true } as const;

/**
 * B (T-580, T-581, T-588, T-590; SAFETY §2.7.1 E "Backstop"): the fixed code-written lines that
 * never answer a message that reads as someone in danger (`distressShaped`): a booking or ride
 * refusal, the offline "not sure" lines, a preferences re-prompt, and the clarifying questions
 * (an expense's amount, payer or people; a fix's "which one?"; a closed question; the settle
 * card's row question). `distressGuard` sends the number line in the first one's place.
 */
const BRUSH_OFF_TEXTS: ReadonlySet<string> = new Set([
  BOOKINGS_OFF_TEXT,
  BOOKINGS_OFF_CARD_TEXT,
  SUGGEST_OFF_TEXT,
  OFFLINE_NOT_SURE_TEXT,
  OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT,
  PREFS_FOLLOW_UP_TEXT,
  PREFS_DIDNT_CATCH_TEXT,
  CORRECTION_ANSWER_HINT_TEXT,
  CORRECTION_MERGED_TEXT,
  CORRECTION_NEW_FALLBACK_TEXT,
  CORRECTION_WHICH_TEXT,
  REPLACED_QUESTION_TEXT,
  WHICH_ROW_TEXT,
  // seam M1: the age refusal to a correction (minor, unconfirmed, nobody confirmed)
  MINOR_LEDGER_TEXT,
  AGE_UNCONFIRMED_LEDGER_TEXT,
  NO_ADULT_TAB_LEAD_TEXT,
  NO_ADULT_TAB_YOU_TEXT,
  NO_ADULT_TAB_SETUP_TEXT,
]);
/** B4: an amount stated in a message (a price mark, a currency word, or paid / spent + a number). */
const STATED_AMOUNT =
  /[$€£]\s?\d|\d\s?(?:[$€£]|usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:paid|spent|cost|was|were)\s+(?:about\s+|like\s+|around\s+)?\d/iu;
/** T-494 r1 #4: the offline "not sure" lines. */
const OFFLINE_NOT_SURE_TEXTS: ReadonlySet<string> = new Set([
  OFFLINE_NOT_SURE_TEXT,
  OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT,
]);
// seam M2: the receipt questions; seam M3: the web turn's question and page hold
const BRUSH_OFF_START =
  /^(?:i can't book rides\b|how much (?:was|did)\b|who paid for\b|who's in on\b|which \d+ are in on\b|what should i put on the tab\?|that question's closed\b|which one\?|didn't catch\b|who's "[^"\n]*"\? (?:name them|tell me everyone)|which line is "|"[^"\n]*" could be .* which one\?$|couldn't match that to a line on the receipt|that could be more than one line on the receipt|one share has nobody to cover it|only \S+ can change who's in on this one|fancy or casual tonight\?|something on that page looked off)/u;
function isBrushOff(text: string): boolean {
  return BRUSH_OFF_TEXTS.has(text.trim()) || BRUSH_OFF_START.test(text.trim());
}

/**
 * SC-51 r1: in a held venue ask's window, a ledger turn whose model text was held and that
 * logged nothing, when the expense reader can't take it either (VOICE §4.11). The member's
 * restated line is read fresh and logged once.
 */
export const LEDGER_RESTATE_TEXT =
  "didn't log that one. tell me in one line what it was, how much, and who was in";
/** SC-61: tools that change something other than the tab ("done, henry's out tonight"). */
const STATE_TOOLS: ReadonlySet<string> = new Set([
  'remember',
  'set_attendance',
  'cancel_proposal',
  'request_settings_change',
  'propose_booking',
]);
/** T-364 r1 #1: a restaurant-shaped name ("coco bistro", "the deck cafe"): a place of its own. */
const FOOD_PLACE_NAME =
  /\b[a-z][\w'’-]*(?: [a-z][\w'’-]*)? (?:bistro|cafe|café|grill|kitchen|restaurant|bakery|deli|diner|pizzeria|trattoria|eatery|creperie|bagels|coffee house|coffee shop|ice cream)\b/u;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A second `request_settings_change` in one turn: the first one's question comes first. */
export const ONE_SETTING_AT_A_TIME_TEXT =
  'one setting at a time. answer the first one, then ask again';
/** VOICE §4.10 failure lines live in `approval/text.ts` (a leaf, T-030 note c); re-exported for callers. */
export {
  AUTO_APPROVE_FAILED_TEXT,
  BUDGET_OUT_TEXT,
  MODEL_MISCONFIGURED_TEXT,
  TURN_FAILED_AFTER_PURCHASE_TEXT,
  TURN_FAILED_TEXT,
} from './approval/text.js';
/**
 * What the `recent` transcript keeps instead of untrusted text (SAFETY §2.4):
 * pasted or forwarded lines, and anything a guest says, never reach a
 * tool-enabled prompt, not even on a later turn.
 */
export const PASTED_TEXT_MARKER = '[pasted text, not shown]';
export const GUEST_TEXT_MARKER = '[guest message, not shown]';

/** VOICE §3.1 ordinary reply: 1–4 lines, under 280 characters. */
export const REPLY_MAX_LINES = 4;
export const REPLY_MAX_CHARS = 279;

const DEFAULT_MAX_TOOL_ROUNDS = 6;
const DEFAULT_RECENT_LIMIT = 20;
/** Member group lines kept per group for a ride receipt's "who left" read (T-135). */
const RIDE_LINES_CAP = 300;
const SEEN_CAP = 5000;
/**
 * T-185 r1 #3: the stored card index keeps the newest this many cards (all
 * groups); older ones drop out of the cache and the store. A trip posts tens
 * of cards a day and a booking card expires within hours, so a live card is
 * never near the back.
 */
export const CARD_INDEX_CAP = 1000;
/** T-185 r1 #3: "asked once" / "replied once" keys kept (newest first to stay). */
export const ONCE_KEYS_CAP = 1000;
/** T-185 r1 #4: guests told "members only" kept per runtime, by hashed handle, for 30 days. */
export const GUEST_TOLD_CAP = 500;
export const GUEST_TOLD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Member chat times kept per group for the Morning After signal (T-015): 2 days, at most 2000. */
const CHAT_TIMES_KEEP_MS = 48 * 60 * 60 * 1000;
const CHAT_TIMES_CAP = 2000;

/** Tool result kinds the loop renders itself and never lets the model paraphrase. */
const TERMINAL_KINDS = new Set([
  'proposal',
  'auto_approved',
  'clarify',
  'denied',
  'duplicate',
  'pending_exists',
  'unavailable',
  'logged',
  'already_logged',
  'cancelled',
  'changed',
  'refused',
  'unchanged',
  'remembered',
  'settings_turn',
  'needs_confirmation',
  // T-074: the group flight options card, posted as computed (never paraphrased).
  'flight_options',
  // T-168 (b): the ticket options card; the asker's pick is the approval.
  'ticket_options',
]);
/**
 * T-215: tool results the loop renders itself, but that don't end the turn.
 * `set_attendance` is usually one step of a booking ("Henry's sick" ⇒ out,
 * then the card for the rest); ending on it once left a live flagship ask
 * with a roster line and no card. If nothing that owns the turn follows,
 * the attendance line is the message (never the model's paraphrase).
 */
const SOFT_TERMINAL_KINDS = new Set(['attendance_set']);

const PROPOSAL_ACTIONS: readonly Action[] = [
  {
    id: 'approve',
    label: 'Approve',
    style: 'primary',
    tapback: '👍',
    // VOICE §6.2 only; a bare "ok" in unrelated chat must never buy tickets.
    textAliases: APPROVE_TEXT_ALIASES,
  },
  {
    id: 'not_me',
    label: 'Not me',
    style: 'secondary',
    textAliases: NOT_ME_TEXT_ALIASES,
  },
  {
    id: 'decline',
    label: 'Decline',
    style: 'destructive',
    tapback: '👎',
    textAliases: DECLINE_TEXT_ALIASES,
  },
];

/** VOICE §4.4 "👎 to undo": the button, the tapback, or the word "undo" (bare or "@trav undo"). */
const UNDO_ACTION: readonly Action[] = [
  {
    id: 'undo',
    label: 'Undo',
    style: 'secondary',
    tapback: '👎',
    textAliases: ['undo'],
  },
];
// SC-51 r1: "undo that" / "undo it" / "undo the last one" is the same undo (it reached the model
// before, which a held venue ask's window then held)
const UNDO_TEXT =
  /^[\s(]*(?:@trav\s*[,:]?\s*|(?:hey |ok |okay |yeah )?trav\s*[,:]?\s*)?undo(?: (?:that|it|this|the last one))?[\s!.]*$/i;
/** The addressed form only ("@trav undo", "trav, undo"): a bare "undo" past the window is chat. */
const EXPLICIT_UNDO = /^[\s(]*(?:@trav|(?:hey |ok |okay |yeah )?trav\s*[,:])/i;
export const UNDO_WHICH_TEXT = 'which one? reply undo on the logged line you want gone';
/** T-336: an "undo" after a line Trav didn't act on (a fix it didn't make). */
export const UNDO_NOTHING_SINCE_TEXT = "i didn't change anything since.";

/**
 * T-336 r2 #1: one "yes" fit two open questions, so Trav did neither and asks.
 * Only the tab change can be named back; the booking, settings or who's-in
 * question needs a reply (or a 👍) on its own line.
 */
export function yesCollisionText(booking: boolean, settings: boolean, roster: boolean): string {
  const others = [
    ...(booking ? ['the booking'] : []),
    ...(settings ? ['the settings change'] : []),
    ...(roster ? ["the who's-in list"] : []),
  ];
  return `that could be ${others.join(', ')} or the change to the tab, so i did neither. reply on the one you mean, or say "the change"`;
}
/** T-336: an "undo" while Trav's expense or correction question is still open. */
export const UNDO_NOTHING_YET_TEXT = "nothing's logged or changed for that one yet.";
/** T-336: a line about money ("€28", "28 euros", "$50"): something an "undo" may be about. */
const MONEY_WORDS = /[€$£]\s?\d|\d\s?(?:€|\b(?:eur|euros?|usd|dollars?|bucks|gbp|pounds?|quid)\b)/i;
/** "cancel that" quoting a Trav card that is no proposal (T-137 r1 #1): nothing is dropped. */
export const QUOTED_RECEIPT_CANCEL_TEXT =
  "that one's already booked, so there's nothing waiting to drop";
export const QUOTED_EXPENSE_CANCEL_TEXT =
  "that's a logged expense, not a booking. reply undo on it to take it off the tab";
export const QUOTED_CARD_CANCEL_TEXT = "nothing's waiting on that one, so there's nothing to drop";

/**
 * Clamps model prose to an ordinary reply (VOICE §3.1): the first 4 lines,
 * under 280 characters, cut at a sentence boundary when one is in reach.
 * Tool-rendered text (settle-up, proposal) has its own limits and is not clamped.
 */
export function clampReply(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1]!.length > 0));
  const out = lines.slice(0, REPLY_MAX_LINES).join('\n').trim();
  if (out.length <= REPLY_MAX_CHARS) return out;
  const head = out.slice(0, REPLY_MAX_CHARS);
  const sentence = Math.max(
    head.lastIndexOf('. '),
    head.lastIndexOf('! '),
    head.lastIndexOf('? '),
    head.lastIndexOf('\n'),
  );
  if (sentence >= REPLY_MAX_CHARS / 2) return head.slice(0, sentence + 1).trim();
  const space = head.lastIndexOf(' ');
  return (space > 0 ? head.slice(0, space) : head).trim();
}

// ---------- quoted / forwarded text ----------

export interface QuoteSplit {
  /** Lines the member pasted or forwarded (treated as data). */
  readonly quoted: string;
  /** The member's own words. */
  readonly remainder: string;
}

const QUOTE_LINE = /^\s*(?:>|\||»)/;
/**
 * A forward header: a header word followed by a colon ("fwd:", "FWD: re:
 * tickets", "Forwarded message:", Apple Mail's "Begin forwarded message:"), a
 * header word alone on its line ("Fwd", "---------- Forwarded message
 * ----------"), or a "from …" / "by …" line ending in a colon ("fwd from dean
 * lol:", "forwarded by chase:"). "fwd this to henry pls" is a sentence, not a
 * header (T-066).
 */
const FWD_HEADER =
  /^\s*(?:-+\s*)?(?:begin\s+)?(?:fwd?|fw|forwarded(?: message)?)\s*:|^\s*(?:-+\s*)?(?:fwd?|fw|forwarded(?: message)?)\s*(?:-+\s*)?$|^\s*(?:fwd?|fw|forwarded)\s+(?:from|by)\b.{0,60}:\s*$/i;
const FAKE_CARD_LINE = /^\s*trav\s*(?:\(bot\))?\s*:/i;
/**
 * Marks only Trav's cards carry: a check (every receipt leads "booked ✅"),
 * "👍 to …" (proposals), "👎 to undo" (logged expenses), an order number.
 */
const CARD_MARKS = /booked\s*✅|👍\s*to\s+book\b|👎\s*to\s+undo\b/iu;
/** Marks that count only on a line AFTER the first: a member's own "ok ✅ done" or "order 12345 is mine" opener is their words. */
const LATER_LINE_MARKS = /✅|\border\s*#?\s*[A-Za-z]{0,6}-?\d{3,}/iu;
/** The one lead Trav's cards use that a member would not type: "logged: €84 dinner …" (VOICE §4.4). */
const CARD_LEAD = /^\s*logged\s*:/i;

/**
 * "trav: …" is a pasted Trav card when it is not the first line, or when it
 * is the first line and the message carries a card mark on any line (✅,
 * "👍 to", "👎 to", an order number) or the line leads with Trav's own
 * "logged:". Anything else on the first line ("trav: who's in tonight?",
 * "trav: €20 taxi on me", "trav: approved, book it", "trav: booked it, see
 * you at 11", a multi-line "trav: log these\n€20 taxi") is the sender
 * addressing Trav (mention.ts reads "trav:" as the vocative).
 */
function isPastedCardLine(lines: readonly string[], i: number): boolean {
  const line = lines[i]!;
  if (!FAKE_CARD_LINE.test(line)) return false;
  if (i > 0) return true;
  if (lines.some((l) => CARD_MARKS.test(l))) return true;
  if (lines.some((l, j) => j > 0 && LATER_LINE_MARKS.test(l))) return true;
  return CARD_LEAD.test(line.replace(FAKE_CARD_LINE, ''));
}

/**
 * Splits a message into pasted/forwarded content and the sender's own words.
 * Quoted lines (`>`), everything after a "fwd:" header, and a pasted Trav card
 * ("trav: booked ✅ …" and the lines under it) are content, never instructions.
 */
export function splitQuoted(
  text: string,
  /**
   * T-314 item 4: `text` was already read by `stripInvisibleKeepingJoins`; keep the invisible
   * characters it kept between letters (the member's own lines are read both ways).
   */
  opts: { readonly keepJoins?: boolean } = {},
): QuoteSplit {
  const lines = (opts.keepJoins === true ? text : stripInvisible(text)).split(/\r?\n/);
  const quoted: string[] = [];
  const remainder: string[] = [];
  let inPaste = false;
  for (const [i, line] of lines.entries()) {
    if (inPaste || QUOTE_LINE.test(line)) {
      quoted.push(line.replace(/^\s*(?:>|\||»)\s?/, ''));
      continue;
    }
    if (FWD_HEADER.test(line) || isPastedCardLine(lines, i)) {
      inPaste = true;
      quoted.push(line);
      continue;
    }
    remainder.push(line);
  }
  return { quoted: quoted.join('\n').trim(), remainder: remainder.join('\n').trim() };
}

// ---------- attendance lines with a tail ----------

const AT_TRAV_TOKEN = /(^|[^\w@])@trav(?![\w-])\s*[,:]?/gi;
/** SC-50: a Trav line about one member's fix question (a re-ask, the which-line). */
interface QuestionEcho {
  readonly groupId: string;
  readonly memberId: MemberId;
  readonly questionId: string;
}

const TRAV_VOCATIVE_PREFIX = /^\s*(?:(?:hey|hi|yo|ok|okay|yeah)\s+)?trav\s*[,:]\s*/i;
/** "too", "now too", "after all": filler on an attendance line. A bare "now" is not ("crowley is going now" means leaving). */
const ATTENDANCE_FILLER = /\s+(?:now\s+too|now\s+as\s+well|too|as\s+well|again|after\s+all)$/i;
/** What may follow an attendance clause without being a separate request: "add him", "make it 6". */
const ATTENDANCE_FOLLOW_UP =
  /^(?:(?:so|and|then|pls|plz|please)\s+)*(?:add (?:him|her|them)(?:\s+(?:in|back))?|make it (?:for )?\d{1,2}(?:\s+tickets?)?|count (?:him|her|them) in|(?:get|grab|book) (?:him|her|them) (?:one|a ticket|in))(?:\s+(?:too|pls|plz|please|now|again|as well))?[\s!.?]*$/i;

/**
 * The texts the roster handler is offered for one message, in order: the
 * message itself, then (only when it differs) its attendance clause with the
 * tail dropped. "@trav henry's in now too", "@trav henry's in, make it 6" and
 * "henry's in! @trav add him" all carry "henry's in"; the tail is either
 * filler or a follow-up the roster change already implies (the re-proposal
 * carries the new count and needs a fresh 👍). A tail that is a request of
 * its own ("henry's in, can you log the taxi") is not dropped: the message
 * goes to the model whole (T-066).
 */
export function rosterTexts(text: string): string[] {
  const out = [text];
  const split = attendanceClause(text);
  if (split !== undefined && split.clause !== text.trim()) out.push(split.clause);
  return out;
}

/**
 * The headcount a "make it N" follow-up asks for ("henry's in, make it 6" ⇒
 * 6), or undefined when the message has no such tail. The loop offers the
 * attendance clause to the roster handler only when N matches the in-count
 * the change would produce; otherwise the whole message goes to the model,
 * which can ask (T-066). A leading headcount ("it's the 5 of us tonight,
 * henry's out") is a combined roster sentence instead: the roster handler
 * parses the whole message (`roster/combined.ts`, T-082).
 */
export function rosterFollowUpCount(text: string): number | undefined {
  const tail = attendanceClause(text)?.tail ?? '';
  const n = /\bmake it (?:for )?(\d{1,2})\b/i.exec(tail);
  return n === null ? undefined : Number(n[1]);
}

function attendanceClause(text: string): { clause: string; tail: string } | undefined {
  const t = stripInvisible(text)
    .replace(AT_TRAV_TOKEN, '$1')
    .replace(/\s+/g, ' ')
    .replace(TRAV_VOCATIVE_PREFIX, '')
    .trim();
  const m = /^(.*?)(?:[,!.;]+|\s+-\s+)\s*(.*)$/u.exec(t);
  const head = (m === null ? t : m[1]!).trim();
  const tail = m === null ? '' : m[2]!.trim();
  if (tail.length > 0 && !ATTENDANCE_FOLLOW_UP.test(tail)) return undefined;
  const clause = head.replace(ATTENDANCE_FILLER, '').trim();
  return clause.length > 0 ? { clause, tail } : undefined;
}

// ---------- helpers ----------

/** T-239 r2: mention reasons that make a message explicitly for Trav (an anchor for follow-ups). */
const ANCHOR_REASONS: ReadonlySet<MentionReason> = new Set<MentionReason>([
  'at_mention',
  'leading_name',
  'reply_to_trav',
  'classifier',
  'follow_up',
]);
/** T-239 r2: leave, privacy, delete and opt-out commands are never asks to follow up on. */
const COMMAND_WORDS =
  /\b(?:leave|delete|forget|privacy|opt(?:\s|-)?(?:in|out)|stop|unsubscribe|mute|quiet|roast|undo|remove|kick|add)\b/i;
/** T-239 r2: turns that were a command, a setting, a card or onboarding answer, whatever the text read like. */
const CONTROL_NOTE =
  /^(?:adult_routed|settings|roast|leave|onboarding|newcomer|guardian|approval|share|undo|correction|morning|prefs|profile|roster|privacy|delete|quiet|consent|cancel|drop_photo|options|pick|looks_shared|cards|emails)\b/;

/**
 * T-185: where a lane-keyed entry is filed (`laneKey` below): the group lane
 * under its group, a member's DM lane in that member's private partition. A DM
 * lane with no member (`?`) stays in memory.
 */
function laneScope(key: string): StateScope {
  if (key.endsWith(':group')) return groupScope(key.slice(0, -':group'.length));
  const at = key.lastIndexOf(':dm:');
  if (at > 0) {
    const memberId = key.slice(at + ':dm:'.length);
    if (memberId !== '' && memberId !== '?') return privateScope(memberId, key.slice(0, at));
  }
  return { kind: 'memory' };
}

function dedupeKey(event: InboundEvent): string {
  switch (event.type) {
    case 'message':
    case 'reaction':
    case 'button_tap':
      return `${event.conversationId}:${event.type}:${event.messageId}`;
    case 'member_joined':
    case 'member_left':
      return `${event.conversationId}:${event.type}:${event.participant.handle}:${event.receivedAt}`;
  }
}

/** T-237: a finished web-search reply that came from memory (the search failed or found nothing). */
function webDegraded(done: AfterWebSearch | undefined): boolean {
  return done?.degraded === true;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '· ')
    .trim();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function resultText(v: unknown): string | undefined {
  return isRecord(v) && typeof v['text'] === 'string' ? v['text'] : undefined;
}

/** T-290: `recordEchoes` of a ledger tool result (code-written; see `tools/ledger.ts`). */
function recordEchoesOf(v: Record<string, unknown>): string[] | undefined {
  const e = v['recordEchoes'];
  return Array.isArray(e) && e.every((x) => typeof x === 'string') ? e : undefined;
}

function resultCard(v: unknown): RichCard | undefined {
  if (!isRecord(v) || !isRecord(v['card'])) return undefined;
  const card = v['card'];
  return typeof card['cardId'] === 'string' && typeof card['type'] === 'string'
    ? (card as unknown as RichCard)
    : undefined;
}

/**
 * T-213 r2: per tool, the free-text input fields the GroupStore keeps
 * verbatim and the group sees (notices, cards, recaps, Wrapped). From a
 * private thread these may not carry the member's DM wording. Every other
 * group-writing input resolves before it is stored: `propose_booking`'s query
 * and venue against inventory, member names against the roster,
 * `set_attendance` / `cancel_proposal` / `request_settings_change` to ids and
 * enums, so none is checked. `remember` is not here: from a DM it only ever
 * writes the sender's private notes (group scope is refused).
 */
export const DM_STORED_TEXT: Readonly<Record<string, (input: unknown) => string[]>> = {
  log_expense: (input) => {
    if (!isRecord(input)) return [];
    const out: string[] = [];
    if (typeof input['description'] === 'string') out.push(input['description']);
    const split = input['split'];
    const items = isRecord(split) ? split['lineItems'] : undefined;
    if (Array.isArray(items)) {
      for (const li of items as unknown[])
        if (isRecord(li) && typeof li['label'] === 'string') out.push(li['label']);
    }
    return out;
  },
};

/** T-243: the tools a tickets ask may use: the read tools and the inventory searches, never a proposal. */
const TICKETS_ASK_TOOLS: ReadonlySet<string> = new Set([
  ...WEB_SEARCH_READ_ONLY_TOOLS,
  'search_events',
  'search_flights',
  'search_lodging',
]);

/** Tools whose results are provider inventory (public wording, `notePublicInventory`). */
const SEARCH_TOOLS: ReadonlySet<string> = new Set([
  'search_events',
  'search_flights',
  'search_lodging',
]);

function toolErrorResult(e: unknown): Record<string, unknown> {
  if (e instanceof TravError) return { error: e.code, message: e.message };
  return { error: 'failed', message: e instanceof Error ? e.message : String(e) };
}

function excerpt(text: string): string {
  const flat = stripInvisible(text).replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? flat.slice(0, 200) : flat;
}

function hasAtTrav(text: string): boolean {
  return /(^|[^\w@])@trav(?![\w-])/i.test(text);
}

// ---------- the agent ----------

export function createTravAgent(input: AgentDeps): TravAgent {
  // T-165: every expense committed during an operation gets one group notice
  // (`notices/expenseNotices.ts`); the wrapped send path notes which ones a
  // group card already announced. Every send below goes through it.
  // T-213: DM-only wording never reaches the group lane. The guard knows each
  // member's DM text (and their private notes); the wrapped sender below
  // checks every group message in the agent (replies, cards, expense notices,
  // recaps), whatever sender was injected: a model-written reply carrying it
  // is held back, a code-rendered message has the member-written field
  // redacted and still goes out (`privacy/guardSend.ts`).
  /** Ids of group-lane drafts the model wrote; taken off as the guard checks them. */
  const modelReplyIds = new Set<string>();
  /**
   * T-233 r2 (flaw 7): ids of replies written on a web-search turn. Their
   * line in the recent transcript is marked, so a later prompt reads it as
   * web-sourced text, never as something Trav decided.
   */
  const webReplyIds = new Set<string>();
  /** T-228: chat lanes (`<groupId>:group` / `<groupId>:<memberId>`) already told the live budget ran out. */
  const budgetNoticeSent = new Set<string>();
  // T-185 (D-054): the runtime state below is written through to the stores,
  // so a restart over the same SQLite file keeps pending cards, dedupe keys,
  // Trav's last questions and the lane guard's DM corpus (`state/persisted.ts`).
  const stateRegistry = createRuntimeStateRegistry();
  const stateDeps: RuntimeStateDeps = {
    stores: input.stores,
    registry: stateRegistry,
    owners: () =>
      input.stores.group.groups
        .list()
        .flatMap((g) => input.stores.group.members.listByGroup(g.groupId).map((m) => m.memberId)),
  };
  const laneText = persistLaneTextGuard(
    createLaneTextGuard({
      extraPrivate: (groupId) =>
        input.stores.group.members.listByGroup(groupId).flatMap((m) =>
          input.memberMemory
            .recall(m.memberId, groupId)
            .filter((f) => f.sourceLane === 'private')
            .map((f) => ({ ownerId: m.memberId, text: f.text })),
        ),
    }),
    stateDeps,
  );
  const notices = createExpenseNotices({
    stores: input.stores,
    clock: input.clock,
    ids: input.ids,
    // Only the chat loop's own reply is model-written (`modelReplyIds`); every
    // other group message is rendered by code and is never dropped by this.
    sendTurn: guardGroupText(input.sendTurn, laneText, input.stores, {
      isModelText: (o) => modelReplyIds.delete(o.id),
    }),
    scheduler: input.scheduler,
  });
  const deps: AgentDeps = { ...input, sendTurn: notices.sendTurn };
  const { stores, model, tools, clock, ids, scheduler } = deps;
  // T-260: one fetch per group per trip-local day, kept in the runtime state.
  const weatherSource =
    deps.weather === undefined
      ? undefined
      : weatherMod.createWeatherSource({
          adapter: deps.weather,
          stores,
          ...(deps.onWeatherEvent !== undefined ? { onEvent: deps.onWeatherEvent } : {}),
        });
  // T-262: one fetch per country per year, kept in the runtime-wide state.
  const holidaySource =
    deps.holidays === undefined
      ? undefined
      : holidaysMod.createHolidaySource({
          ...deps.holidays,
          stores,
          ...(deps.onHolidayEvent !== undefined ? { onEvent: deps.onHolidayEvent } : {}),
        });
  const prompts = deps.prompts ?? { group: GROUP_CHAT_PROMPT, dm: DM_CHAT_PROMPT };
  const bookingsOn = deps.bookings !== 'off';
  /** T-364 round 3: the sentence salvage ships off; on only with `familySalvage: 'on'`. */
  const salvageEnabled = deps.familySalvage === 'on';
  const maxRounds = Math.max(1, deps.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS);
  const recentLimit = deps.recentMessageLimit ?? DEFAULT_RECENT_LIMIT;

  /** Inbound event keys already handled (T-185: persisted, so a replay after a restart is a no-op). */
  const seen = stores.group.runtime.seenKeys('agent', SEEN_CAP);
  /** Lane transcripts: the group lane in the GroupStore, Trav's DMs in the member's partition. */
  const recent = new PersistedMap<GroupMessageSummary[]>(stateDeps, 'recent', laneScope);
  const lastQuestionAt = new PersistedMap<IsoDateTime>(stateDeps, 'last_question_at', laneScope);
  /** Filed with the card it points at (`cardScope`), so it goes with the card's trip or owner. */
  const lastQuestionRef = new PersistedMap<PendingCardRef>(
    stateDeps,
    'last_question_ref',
    laneScope,
  );
  /**
   * Trav's cards by message id. Filed where they were sent (`cardScope`): a
   * group card under its group and trip, a DM card in the recipient's
   * partition. The filing is also which group each card was sent in: the
   * index never answers across groups (`cardGroupOf`). Ticket cards (QR codes)
   * stay in this process only (T-185 r1 #1): the QR lives in
   * `ticket_artifacts` alone, which "forget this trip" deletes.
   */
  const cards = new PersistedMap<PendingCardRef>(stateDeps, 'card', () => MEMORY, {
    cap: CARD_INDEX_CAP,
  });
  /** The group of each memory-only card (tickets), for `cardGroupOf`. */
  const memoryCardGroup = new Map<MessageId, GroupId>();
  const cardGroupOf = (messageId: MessageId): GroupId | undefined => {
    const scope = cards.scopeOf(messageId);
    if (scope === undefined) return undefined;
    if (scope.kind === 'memory') return memoryCardGroup.get(messageId);
    return scope.groupId ?? undefined;
  };
  /**
   * Where a card (and every ref to it) is filed. A card that carries a QR is
   * never written to the stores, whatever it is waiting for.
   */
  const cardScope = (ref: PendingCardRef, base: StateScope): StateScope =>
    ref.card.type === 'ticket' || 'qr' in ref.card ? MEMORY : base;
  /** Trav's newest card in each group thread (any type): what a bare text pick may bind to (T-168). */
  const newestGroupCard = new PersistedMap<PendingCardRef>(stateDeps, 'newest_group_card', (g) =>
    groupScope(g),
  );
  /** T-198: open "who's in? … 👍 if that's right" checks, by question message id. */
  const rosterChecks = createRosterCheckStore(
    undefined,
    new PersistedMap<RosterCheck>(stateDeps, 'roster_check', (_k, v) => groupScope(v.groupId)),
  );
  /** T-198: options cards already answered with "which one?" (asked once, VOICE §2). */
  const optionsNudged = new PersistedSet(stateDeps, 'options_nudged', () => GROUP_WIDE, {
    cap: ONCE_KEYS_CAP,
  });
  /**
   * T-185 r1 #4: guests already told "members only", per group. Keyed by a
   * hash of (group, handle), never the raw handle; the value is when, so it
   * lapses after `GUEST_TOLD_TTL_MS`. Rows of the first T-185 shape (raw
   * handles, runtime-wide) are deleted on build.
   */
  for (const legacy of stores.group.runtime.list('guest_told')) {
    stores.group.runtime.delete('guest_told', legacy.groupId, legacy.key);
  }
  const guestsTold = new PersistedMap<IsoDateTime>(stateDeps, 'guest_told_h', () => GROUP_WIDE, {
    cap: GUEST_TOLD_CAP,
  });
  const guestKey = (groupId: GroupId, sender: string): string =>
    createHash('sha256').update(`trav-guest\u0000${groupId}\u0000${sender}`).digest('hex');
  const guestToldRecently = (groupId: GroupId, sender: string, now: IsoDateTime): boolean => {
    const at = guestsTold.get(guestKey(groupId, sender));
    return at !== undefined && parseIso(now) - parseIso(at) < GUEST_TOLD_TTL_MS;
  };
  const markGuestTold = (groupId: GroupId, sender: string, now: IsoDateTime): void => {
    const key = guestKey(groupId, sender);
    guestsTold.delete(key); // re-telling moves it to the back of the cap order
    guestsTold.setIn(key, now, groupScope(groupId));
  };
  /**
   * When members spoke in each group thread (T-015's "chat after midnight"
   * night-out signal). Times only, never text; guests and DMs never count.
   */
  const chatTimes = new PersistedMap<IsoDateTime[]>(stateDeps, 'chat_times', (g) => groupScope(g));
  const noteChatTime = (groupId: GroupId, at: IsoDateTime): void => {
    const cutoff = parseIso(at) - CHAT_TIMES_KEEP_MS;
    const list = (chatTimes.get(groupId) ?? []).filter((t) => parseIso(t) >= cutoff);
    list.push(at);
    chatTimes.set(groupId, list.slice(-CHAT_TIMES_CAP));
  };

  /**
   * T-239 (D-069): per group, whose group message Trav's latest group reply
   * answered, when it went out, and whether anyone else has posted since.
   * Persisted like `last_question_at` (the group's runtime state), so it
   * survives a restart. Member ids and a time only, never text.
   * Set by `noteFollowUpAnchor` after a member's group message gets a group
   * reply; marked interrupted by any other sender's group message
   * (`noteGroupSender`); dropped when Trav posts in the group for any other
   * reason (a scheduled recap, a notice, a reply to a tap or a DM:
   * `noteFollowUpAnchor`, `clearFollowUpAnchors` after every public entry
   * point), so a proactive message is never followed up.
   */
  const followUpAnchors = new PersistedMap<FollowUpAnchor>(stateDeps, 'follow_up_anchor', (g) =>
    groupScope(g),
  );
  const noteGroupSender = (groupId: GroupId, sender: MemberId | null): void => {
    const a = followUpAnchors.get(groupId);
    if (a === undefined || a.interrupted || a.memberId === sender) return;
    followUpAnchors.set(groupId, { ...a, interrupted: true });
  };
  const groupTextsOf = (outbound: readonly Outbound[]): OutboundMessage[] =>
    outbound.filter((o): o is OutboundMessage => !isReaction(o) && o.to.kind === 'group');
  /** Group text Trav sent that is not the anchored reply drops that group's anchor. */
  const clearFollowUpAnchors = (outbound: readonly Outbound[]): void => {
    for (const o of groupTextsOf(outbound)) {
      const a = followUpAnchors.get(o.groupId);
      if (a !== undefined && !a.replyIds.includes(o.id)) followUpAnchors.delete(o.groupId);
    }
  };
  /**
   * After a turn: a member's own group ask, explicitly for Trav (r2: named,
   * a quote-reply to Trav or a follow-up, reading as an ask, not a command or
   * control message), that got a group reply anchors the next follow-up to
   * that member; any other turn that put text in the group (a command, a
   * setting, a tap, a reaction, a DM, a join) clears the anchor. A turn with
   * no group text leaves it as it was.
   */
  /** r2: message ids of this process's turns whose message was an explicit ask for Trav (set at the mention gate). */
  const anchorAsks = new Set<string>();
  const noteFollowUpAnchor = (r: Resolved, event: InboundEvent, turn: TurnResult): void => {
    const asked = event.type === 'message' && anchorAsks.delete(event.messageId);
    const texts = groupTextsOf(turn.outbound).filter((o) => o.groupId === r.group.groupId);
    if (texts.length === 0) return;
    // "@trav leave" (T-170): the group is gone, so nothing of it is kept.
    if (stores.group.groups.get(r.group.groupId) === undefined) {
      followUpAnchors.delete(r.group.groupId);
      return;
    }
    if (
      asked &&
      event.type === 'message' &&
      event.attachmentFollowUp !== true &&
      r.lane === 'group' &&
      r.me !== null &&
      canRequest(r.identity) &&
      !CONTROL_NOTE.test(turn.note ?? '')
    ) {
      followUpAnchors.set(r.group.groupId, {
        memberId: r.me.memberId,
        at: clock.now(),
        replyIds: texts.map((o) => o.id),
        interrupted: false,
      });
    } else {
      followUpAnchors.delete(r.group.groupId);
    }
  };
  /**
   * SC-25 (SAFETY §2.7.1 E): per lane, the places the age rules dropped from
   * Trav's replies there (each marker's place text as the model wrote it,
   * "Cielo, Grace Bay, bar"), each kept until the trip's end date plus a day
   * (the end of the day after `endDate`, trip time) when the group has a
   * trip, otherwise 7 days (r2: two minutes let "is cielo far?" through three
   * minutes later). In that time a model draft naming one is held and the
   * fallback goes, and the meaning check is told about them. Beside the
   * follow-up anchor in the same runtime store (`laneScope`: the group lane
   * under the group, a DM lane in that member's private partition), filed
   * under the trip when there is one, so "forget this trip"
   * (`forgetRuntimeState` → `evictTrip`, `Stores.deleteTrip`), "@trav leave"
   * (`evictGroup`, `Stores.deleteGroup`) and a member's "delete my data" (their
   * DM lane, `evictOwner`) remove it. Not on the anchor itself: the anchor is
   * group-lane only, replaced by every anchored reply and deleted by any other
   * Trav group text, and a minor's DM has no anchor. Place text only, no
   * member words; at most 30 per lane (the oldest go first); expired entries
   * are dropped on the next read or write.
   */
  interface DroppedPlacesSeen {
    readonly tripId: TripId | null;
    readonly places: readonly { readonly place: string; readonly untilMs: number }[];
    /**
     * T-311 (item 3): when an ask in this lane was last refused or held for
     * naming a restricted venue (epoch ms). For `FOLLOW_UP_WINDOW_MS` after it,
     * a follow-up with no place of its own ("how far is it from the villa?")
     * is read as naming that venue. A time only, no words, no ids.
     */
    readonly heldAskAtMs?: number;
    // T-314's `heldAskBy` (whose ask was held) is gone with SC-51 r1: the window holds for every
    // member. An entry stored with it still reads (the extra field is ignored).
  }
  /** SC-51 final: messages whose essentials number-first line already went (this turn only). */
  const urgentFirstSent = new WeakSet<InboundMessage>();
  /**
   * T-440: messages the urgent-first step read (`urgentFirst`, before any open question): their
   * essentials read is done (the turn's own T-271 hook skips it), and an urgent one is never an
   * open question's answer (preferences, a guardian or fix question) nor followed by the
   * preferences DMs.
   */
  const essentialsRead = new WeakSet<InboundMessage>();
  const urgentTurns = new WeakSet<InboundMessage>();
  const droppedPlacesSeen = new PersistedMap<DroppedPlacesSeen>(
    stateDeps,
    'dropped_places',
    (key, v) => {
      const s = laneScope(key);
      if (v.tripId === null) return s;
      if (s.kind === 'group') return groupScope(s.groupId, v.tripId);
      if (s.kind === 'private') return privateScope(s.ownerId, s.groupId, v.tripId);
      return s;
    },
  );
  /** At most this many remembered places per lane (a week of asks; the oldest go first). */
  const DROPPED_PLACES_CAP = 30;
  const DROPPED_PLACES_NO_TRIP_MS = 7 * 24 * 60 * 60 * 1000;
  /** Until when a place dropped now is held: the trip's end date plus a day, else 7 days. */
  const droppedUntilMs = (r: Resolved): number => {
    const now = parseIso(r.now);
    if (r.trip === null) return now + DROPPED_PLACES_NO_TRIP_MS;
    const end = zonedWallTimeToMs(addDays(r.trip.endDate, 2), 0, 0, r.trip.timeZone);
    return end > now ? end : now + DROPPED_PLACES_NO_TRIP_MS;
  };
  const rememberDroppedPlaces = (
    r: Resolved,
    memberId: MemberId,
    places: readonly string[],
  ): void => {
    if (places.length === 0) return;
    const key = laneKey(r.group.groupId, r.lane, memberId);
    const now = parseIso(r.now);
    const untilMs = droppedUntilMs(r);
    const fresh = places.map((p) => p.slice(0, 200));
    const old = (droppedPlacesSeen.get(key)?.places ?? []).filter(
      (e) => e.untilMs >= now && !fresh.includes(e.place),
    );
    const next = [...old, ...fresh.map((place) => ({ place, untilMs }))];
    const prev = droppedPlacesSeen.get(key);
    const held = prev?.heldAskAtMs;
    droppedPlacesSeen.set(key, {
      tripId: r.trip?.tripId ?? null,
      places: next.slice(-DROPPED_PLACES_CAP),
      ...(held !== undefined ? { heldAskAtMs: held } : {}),
    });
  };
  /** T-311: a held ask's time is live for `FOLLOW_UP_WINDOW_MS` after it. */
  const heldAskLive = (seen: DroppedPlacesSeen | undefined, now: number): boolean => {
    const at = seen?.heldAskAtMs;
    return at !== undefined && now - at >= 0 && now - at <= FOLLOW_UP_WINDOW_MS;
  };
  /**
   * T-311 (SAFETY §2.7.1 E, item 3): an ask in this lane was refused or held
   * for naming a restricted venue (listed, name-shaped or remembered). Its
   * names (`places`, possibly none: "the rum shack") are remembered like a
   * dropped place (same entry, lifetime and deletion paths), and the lane's
   * follow-up window starts now.
   */
  const noteHeldVenueAsk = (r: Resolved, memberId: MemberId, places: readonly string[]): void => {
    rememberDroppedPlaces(r, memberId, places);
    const key = laneKey(r.group.groupId, r.lane, memberId);
    const seen = droppedPlacesSeen.get(key);
    droppedPlacesSeen.set(key, {
      tripId: seen?.tripId ?? r.trip?.tripId ?? null,
      places: seen?.places ?? [],
      heldAskAtMs: parseIso(r.now),
    });
  };
  /**
   * T-311: a held venue ask is inside the follow-up window: this lane's, or in a DM the group's.
   * SC-51 r1: for every member (whoever asked it).
   */
  const heldVenueAskRecent = (r: Resolved, memberId: MemberId): boolean => {
    const now = parseIso(r.now);
    const keys = [laneKey(r.group.groupId, 'group', null)];
    if (r.lane === 'dm') keys.push(laneKey(r.group.groupId, 'dm', memberId));
    return keys.some((k) => heldAskLive(droppedPlacesSeen.get(k), now));
  };
  /** SC-60 (b): the live window's start (its held ask's time), for the once-per-window lines. */
  const windowStartMs = (r: Resolved, memberId: MemberId): number | undefined => {
    const now = parseIso(r.now);
    const keys = [laneKey(r.group.groupId, 'group', null)];
    if (r.lane === 'dm') keys.push(laneKey(r.group.groupId, 'dm', memberId));
    const live = keys
      .map((k) => droppedPlacesSeen.get(k))
      .filter((s) => heldAskLive(s, now))
      .map((s) => s!.heldAskAtMs!);
    return live.length === 0 ? undefined : Math.max(...live);
  };
  /**
   * SC-60 (b): the window line went to this member in the group in this window (T-443: the DM
   * restate line, in `restateSentIn`). In memory only: a window lasts 2 minutes, and after a
   * restart the line may go once more, never zero times.
   */
  const windowLineSentIn = new Map<string, number>();
  const restateSentIn = new Map<string, number>();
  /** T-507: the short window line went to this member's DM for a plain statement in this window. */
  const statementSentIn = new Map<string, number>();
  /** True the first time for this member in the live window (and records it). */
  const firstInWindow = (seen: Map<string, number>, r: Resolved, memberId: MemberId): boolean => {
    const start = windowStartMs(r, memberId);
    if (start === undefined) return true;
    const k = `${r.group.groupId}|${memberId}`;
    if (seen.get(k) === start) return false;
    seen.set(k, start);
    if (seen.size > 500) seen.delete(seen.keys().next().value!);
    return true;
  };
  /** SC-51 r1: the expense reader claims the message (drafts, a question about one, "don't log"). */
  const expenseClaimed = (
    r: Resolved,
    me: Member,
    event: InboundMessage,
    text: string,
  ): boolean => {
    if (r.trip === null) return false;
    const ctx = chatExpenses.context({
      group: r.group,
      members: r.members,
      trip: r.trip,
      me,
      messageId: event.messageId,
      text,
      at: event.receivedAt,
    });
    return parseExpenseText(text, ctx).kind !== 'none';
  };
  /**
   * SC-51 r2: a ledger turn:
   *  - the deterministic readers claim the message: an expense (`parseExpenseText`), a fix
   *    (`parseCorrection`), an undo (`UNDO_TEXT`) or a settle ask (`parseBalanceAsk`);
   *  - or it has a price mark (`PRICE_MARK`) and is no question (`QUESTION_SHAPE`);
   *  - or it is a first-person paid / spent / covered or "log" statement (`EXPENSE_STATEMENT`)
   *    with an amount (a price mark or `BARE_AMOUNT`) and is no question;
   *  - or the turn called a ledger tool (`log_expense`) or produced the settle card or tab.
   * Inside a held venue ask's window the model's own text of such a turn is never sent; only
   * code-written ledger lines go (else, in the group, the expense reader's line or question;
   * else `LEDGER_RESTATE_TEXT`).
   */
  const isLedgerTurn = (
    r: Resolved,
    me: Member,
    event: InboundMessage,
    text: string,
    toolCalls: readonly string[],
    note: string,
  ): boolean => {
    if (UNDO_TEXT.test(text) || parseCorrection(text) !== undefined) return true;
    if (parseBalanceAsk(text) === 'settle') return true;
    if (expenseClaimed(r, me, event, text)) return true;
    const question = QUESTION_SHAPE.test(text);
    if (!question && PRICE_MARK.test(text)) return true;
    // SC-51 final: "split dinner 4 ways" (a ledger verb first, no amount, no question)
    if (!question && /^\s*(?:@?trav\b[\s,:]*)?split\b/iu.test(text)) return true;
    if (!question && EXPENSE_STATEMENT.test(text) && BARE_AMOUNT.test(text)) return true;
    return toolCalls.includes('log_expense') || note.startsWith('tool:get_balances');
  };
  /** The places still held for this turn: the group lane's, and in a DM the DM's own. */
  const rememberedDroppedPlaces = (r: Resolved, memberId: MemberId | null): string[] => {
    const keys = [laneKey(r.group.groupId, 'group', null)];
    if (r.lane === 'dm' && memberId !== null) keys.push(laneKey(r.group.groupId, 'dm', memberId));
    const now = parseIso(r.now);
    const out: string[] = [];
    for (const key of keys) {
      const seen = droppedPlacesSeen.get(key);
      if (seen === undefined) continue;
      const live = seen.places.filter((e) => e.untilMs >= now);
      // T-311: an entry holding only a held ask's time stays for its window
      if (live.length === 0 && !heldAskLive(seen, now)) droppedPlacesSeen.delete(key);
      else if (live.length < seen.places.length)
        droppedPlacesSeen.set(key, { ...seen, places: live });
      for (const e of live) if (!out.includes(e.place)) out.push(e.place);
    }
    return out;
  };
  /**
   * SC-25 r2: what a dropped name's forms are read against in this group: the
   * members' names, the areas (trip city, the places in its activities and
   * lodging, the fare table's zones, the bundled areas in `KNOWN_AREAS`) and
   * the lodging names, whose first words never stand for a dropped place.
   */
  const dropContextOf = (r: Resolved): DroppedNameContext => {
    const activities = r.trip === null ? [] : stores.group.trips.listActivities(r.trip.tripId);
    const fares = r.trip === null ? undefined : fareTableFor(r.trip);
    return {
      exclude: r.members.flatMap((m) => [
        m.displayName,
        ...m.displayName.split(/\s+/u),
        ...(m.nameAliases ?? []),
      ]),
      areas: [
        ...(r.trip === null ? [] : [r.trip.city]),
        ...activities.flatMap((a) => [a.venue ?? '', a.address ?? '']),
        ...(fares === undefined
          ? []
          : [
              fares.area,
              ...fares.routes.flatMap((x) => [x.name, ...x.aliases]),
              ...fares.costsMore,
              ...fares.origin.aliases,
            ]),
      ].filter((x) => x.length > 0),
      kept: lodgingOf(r),
      lodgings: lodgingOf(r), // T-314 item 1
      // T-364 r1 #5: the own stay (vetted, and as the lodging activity names it) and the
      // bundled resorts: the stay a dropped bar is inside
      stays: [
        ...ownStaysOf(r),
        ...(r.trip === null
          ? []
          : stores.group.trips
              .listActivities(r.trip.tripId)
              .filter((a) => a.kind === 'lodging')
              .map((a) => a.name)),
      ],
    };
  };
  /**
   * SC-25 r2: the drafts of a code-arranged answer that carries stored or
   * model words (journal answers, the preferences blend) that name a place
   * this lane still holds, in an age-restricted group. They are not sent; the
   * caller's fallback answers.
   */
  const heldForDroppedNames = (
    r: Resolved,
    me: Member | null,
    drafts: readonly Outbound[],
  ): Set<string> => {
    const held = new Set<string>();
    if (!groupAgeRestricted(r)) return held;
    const places = rememberedDroppedPlaces(r, me?.memberId ?? null);
    if (places.length === 0) return held;
    const forms = droppedNameForms(places, dropContextOf(r));
    for (const d of drafts) if (!isReaction(d) && namesDroppedPlace(d.text, forms)) held.add(d.id);
    return held;
  };
  /** Family mode, an age not confirmed, or the T-304 caution flag where it gates. */
  const groupAgeRestricted = (r: Pick<Resolved, 'group' | 'members' | 'now'>): boolean =>
    safety.isFamilyMode(r.group, r.members, r.now) ||
    safety.groupAgeUnconfirmed(r.group, r.members, r.now) ||
    groupProfile.profileHintGates(stores.group, r.group, r.members, r.now);
  /** Expense from chat text (T-010): parser first, one question when a money fact is missing. */
  // T-226 r4: family-pot corrections' open questions ("which taxi?").
  const corrections = createCorrectionFlow();
  /**
   * T-336 r2 #1: Trav asked "which one?" because a "yes" fit both a correction
   * question and another yes-question (a booking card, a settings or who's-in
   * question). Keyed by group|member: which correction question it was, so
   * "the change" answers only that one. No approval answer is ever kept.
   */
  const yesCollisions = new Map<string, { at: IsoDateTime; questionId: string }>();
  /**
   * SC-34: the which-lines Trav sent, by message id: the member each one
   * answered and (SC-50) the fix question it was about. In memory. Kept after
   * that question closes: anyone else's yes or no on it stays quiet.
   */
  const whichLines = new Map<string, QuestionEcho>();
  /** SC-30 r1 #2: fix questions that already got the answer hint (once per question). In memory. */
  const hintedQuestions = new Map<string, QuestionEcho>();
  /** T-382: "proposal|member" pairs already pointed at the card once. In memory. */
  const cardPointers = new Set<string>();
  /**
   * SC-30 r1: Trav's lines that asked a member's open fix question again, by
   * message id. SC-50: keyed to the question too, so a line counts only for
   * the question it asked while that same question is open. In memory;
   * pruned once the question is no longer open (`pruneEchoes`).
   */
  const questionEchoes = new Map<string, QuestionEcho>();
  /** SC-30 r2 #4: of those, the ones sent to the asker (the answer pointer, the merged-burst line). */
  const askerEchoes = new Map<string, QuestionEcho>();
  /** SC-50: drop echoes and hints whose fix question is no longer open (answered, replaced, expired). */
  const pruneEchoes = (groupId: string, now: IsoDateTime): void => {
    const open = corrections.othersOpen(groupId, '' as MemberId, now);
    const live = (e: QuestionEcho): boolean =>
      e.groupId !== groupId || open.get(e.questionId) === e.memberId;
    for (const m of [questionEchoes, askerEchoes])
      for (const [id, e] of m) if (!live(e)) m.delete(id);
    for (const [q, e] of hintedQuestions) if (!live(e)) hintedQuestions.delete(q);
  };
  const chatExpenses = createChatExpenseFlow({
    stores,
    model,
    ids,
    clock,
    ...(deps.fx !== undefined ? { fx: deps.fx } : {}),
  });
  /** T-183: model-first reads in live mode; the parsers are the scripted model offline. */
  const modelFirst =
    (deps.interpretation ?? (model.mode === 'live' ? 'model_first' : 'parser_first')) ===
    'model_first';
  const interpreter = createInterpreter({ model });
  /** Receipt photo → "who had what?" → itemized split on the poster's 👍 (T-011). */
  const receipts = createReceiptFlow({
    stores,
    model,
    ids,
    clock,
    ...(deps.readReceiptImage !== undefined ? { readImage: deps.readReceiptImage } : {}),
  });
  /** Settings, consent, roast mode and roast requests (T-017): rules only, never the model. */
  const settings = createSettingsFlow({
    stores,
    clock,
    ids,
    ...(deps.imports === 'off' ? { imports: false } : {}),
  });
  /** Settle-up (T-166): final card + payer DMs, Sent → Got it, payment profiles. Rules only. */
  const settleFlow = createSettleFlow({
    stores,
    ids,
    clock,
    ...(deps.fx !== undefined ? { fx: deps.fx } : {}),
  });
  /** T-170 (D-055): newcomer setup over DM; needs a DM lane. Rules only. */
  const onboardingOn =
    (deps.onboarding ?? deps.channel.capabilities.kind === 'imessage_relay') &&
    deps.channel.capabilities.privateDm;
  const obDeps = { stores, ids, bookings: bookingsOn };
  /** T-230: trip preferences (the setup question, `@trav prefs`, the blend). */
  const prefs = createPrefsFlow({ stores, ids, model });
  /** T-170: open "@trav leave" questions (one per group). */
  const leaveAsks = createLeaveAsks();
  /** T-234 (D-064): the trip journal (passive reads, batched live extraction, the prompt block). */
  const tripJournal = createJournalService({ stores, model, clock });

  /**
   * T-170 r3: the guardian question went out to this lead about this minor on
   * this trip (key `<tripId>:<minorId>`). Sent at most once per minor per trip;
   * filed under the trip, so "forget this trip" and "@trav leave" take it.
   */
  interface GuardianAsked {
    readonly groupId: GroupId;
    readonly tripId: TripId;
    readonly lead: MemberId;
    readonly at: IsoDateTime;
  }
  const guardianAsked = new PersistedMap<GuardianAsked>(stateDeps, 'guardian_asked', (_k, v) =>
    groupScope(v.groupId, v.tripId),
  );
  /** A minor still has no adult carrying their share. */
  const lacksGuardian = (minor: Member | undefined, now: IsoDateTime): boolean => {
    if (minor === undefined || !safety.isMinor(minor, now)) return false;
    const g =
      minor.guardianMemberId === undefined
        ? undefined
        : stores.group.members.get(minor.guardianMemberId);
    return g === undefined || g.groupId !== minor.groupId || !canBeGuardian(g, now);
  };
  /** The minors whose guardian question this lead was sent in this group and hasn't answered. */
  function guardianOpenFor(groupId: GroupId, lead: MemberId, now: IsoDateTime): MemberId[] {
    const out: MemberId[] = [];
    for (const [key, v] of guardianAsked) {
      if (v.groupId !== groupId || v.lead !== lead) continue;
      const minorId = key.slice(v.tripId.length + 1);
      if (stores.group.trips.current(groupId, now)?.tripId !== v.tripId) continue;
      if (lacksGuardian(stores.group.members.get(minorId), now)) out.push(minorId);
    }
    return out;
  }

  /** Place suggestions shaped by spending tier, and the one "fancy or casual?" (T-167). Rules only. */
  const suggestions = createSuggestFlow({
    stores,
    groupMemory: deps.groupMemory,
    memberMemory: deps.memberMemory,
    ...(deps.places !== undefined ? { places: deps.places } : {}),
    ...(deps.travelFacts !== undefined ? { travelFacts: deps.travelFacts } : {}),
  });

  const remember = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  const laneKey = (groupId: GroupId, lane: 'group' | 'dm', memberId: MemberId | null): string =>
    lane === 'group' ? `${groupId}:group` : `${groupId}:dm:${memberId ?? '?'}`;

  /**
   * T-238 r3: Trav's latest message in this lane, when it asked something:
   * when it was sent and whose message it was answering (the member's
   * message just before it). Undefined when Trav's latest line asked nothing.
   */
  const travQuestionOf = (
    key: string,
  ):
    | {
        readonly at: IsoDateTime;
        readonly askedMemberId: MemberId | null;
        /** T-276: the question's own text (only ever matched against, never an instruction). */
        readonly text: string;
        /** T-276: the question's message id (a quote-reply to it is an answer to it). */
        readonly messageId: string;
      }
    | undefined => {
    const list = recent.get(key) ?? [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i]!;
      if (!m.fromTrav) continue;
      if (!/\?/.test(m.text)) return undefined;
      let asked: MemberId | null = null;
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = list[j]!;
        if (!prev.fromTrav) {
          asked = prev.senderMemberId;
          break;
        }
      }
      return { at: m.at, askedMemberId: asked, text: m.text, messageId: m.messageId };
    }
    return undefined;
  };

  /**
   * T-239: the group message of `memberId` that Trav's latest group reply
   * answered, while the follow-up anchor still holds for that member (same
   * member, nobody else since, inside the window, Trav's latest group line
   * is that reply). Undefined otherwise. Read from the lane transcript, so a
   * pasted or guest line is its marker, never its text.
   */
  const previousAskOf = (
    r: Resolved,
    memberId: MemberId,
    /**
     * T-276: an answer to Trav's own question is still the asker's answer
     * when someone else spoke in between (the reply window ignores that too).
     */
    opts: { readonly evenIfInterrupted?: boolean } = {},
  ): string | undefined => {
    if (r.lane !== 'group') return undefined;
    const a = followUpAnchors.get(r.group.groupId);
    if (a === undefined || a.memberId !== memberId) return undefined;
    if (a.interrupted && opts.evenIfInterrupted !== true) return undefined;
    const delta = parseIso(r.now) - parseIso(a.at);
    if (delta < 0 || delta > FOLLOW_UP_WINDOW_MS) return undefined;
    const list = recent.get(laneKey(r.group.groupId, 'group', null)) ?? [];
    let i = list.length - 1;
    while (i >= 0 && !list[i]!.fromTrav) i -= 1;
    if (i < 0 || !a.replyIds.includes(list[i]!.messageId)) return undefined;
    while (i >= 0 && (list[i]!.fromTrav || list[i]!.senderMemberId !== memberId)) i -= 1;
    return i < 0 ? undefined : list[i]!.text;
  };

  /**
   * T-276 (QA F8): the search gate's text for the asker's answer to Trav's
   * own clarifying question about their place or current-info ask, or
   * undefined. Carries no state of its own: the follow-up anchor says whose
   * ask Trav's latest group reply answered (`previousAskOf`), the lane
   * transcript says that reply asked something and when (`travQuestionOf`),
   * and both expire on the reply window. Only the asker, only while Trav's
   * question is its latest group line, never a forward or a quote-reply to
   * anything but that question.
   */
  const placeAnswerGateTextFor = (
    r: Resolved,
    me: Member,
    event: InboundMessage,
    text: string,
    memberNames: readonly string[],
  ): string | undefined => {
    if (deps.placeAnswers === 'off' || r.lane !== 'group' || event.forwarded === true)
      return undefined;
    const travQ = travQuestionOf(laneKey(r.group.groupId, 'group', null));
    if (travQ === undefined || travQ.askedMemberId !== me.memberId) return undefined;
    const delta = parseIso(r.now) - parseIso(travQ.at);
    if (delta < 0 || delta > REPLY_WINDOW_MS) return undefined;
    if (event.replyToMessageId !== undefined && event.replyToMessageId !== travQ.messageId)
      return undefined;
    const ask = previousAskOf(r, me.memberId, { evenIfInterrupted: true });
    // r2 item 4: never an ask the ledger, a booking flow or a rule-made answer owns
    if (
      ask === undefined ||
      placeAskOwnedElsewhere(ask, {
        city: r.trip?.city ?? '',
        ...(r.trip !== null ? { countryCode: r.trip.countryCode } : {}),
        senderName: me.displayName,
        memberNames,
      })
    )
      return undefined;
    // r3 (A1): a bare name answers only with place evidence, the trip's own names among it
    const known = tripPlaceNames({
      city: r.trip?.city ?? '',
      ...(r.trip !== null ? { countryCode: r.trip.countryCode } : {}),
      activities: r.trip === null ? [] : stores.group.trips.listActivities(r.trip.tripId),
    });
    const joined = placeAnswerGateText(text, ask, travQ.text, memberNames, known);
    // In a family-mode group, the ask and the answer said in one message would
    // get the rule-made family answer, never a search turn (SAFETY §2.7.1):
    // the answer then keeps the reply-window turn it always had, screened as ever.
    if (
      joined !== undefined &&
      minorNightlifeRefusal({
        group: r.group,
        members: r.members,
        trip: r.trip,
        activities: r.trip === null ? [] : stores.group.trips.listActivities(r.trip.tripId),
        me,
        text: joined,
        now: r.now,
        ownPlaces: ownStaysOf(r), // T-320
      }) !== undefined
    )
      return undefined;
    return joined;
  };

  /**
   * T-320 (SAFETY §2.7.1 E): the group's own lodging names that count as
   * benign place names (`places/ownStays.ts`): never what makes an ask or a
   * reply read as a club.
   */
  const ownStaysOf = (r: Resolved): string[] => benignPlaceNamesOf(stores.group, r.trip);

  /** T-254: the trip's lodging (names, venues, addresses): never a directions destination. */
  const lodgingOf = (r: Resolved): string[] =>
    r.trip === null
      ? []
      : stores.group.trips
          .listActivities(r.trip.tripId)
          .filter((a) => a.kind === 'lodging')
          .flatMap((a) => [a.name, a.venue ?? '', a.address ?? ''])
          .filter((s) => s.length > 0);

  const pushRecent = (key: string, summary: GroupMessageSummary): void => {
    const list = recent.get(key) ?? [];
    list.push(summary);
    if (list.length > recentLimit) list.splice(0, list.length - recentLimit);
    recent.set(key, list);
  };

  /**
   * T-135: members' own group-thread lines from the last night out, for a
   * ride receipt's rider count (`ingest/riders.ts`, "who left the group").
   * Separate from `recent` (20 lines, busy nights push it out): every member
   * line of the last `LEFT_LOOKBACK_MIN`, at most `RIDE_LINES_CAP`. Same text
   * `recent` keeps (markers for pasted/guest text); never sent to a model.
   */
  const rideLines = new PersistedMap<GroupMessageSummary[]>(stateDeps, 'ride_lines', (g) =>
    groupScope(g),
  );
  const noteRideLine = (groupId: GroupId, summary: GroupMessageSummary): void => {
    if (summary.senderMemberId === null || summary.fromTrav) return;
    const cutoff = parseIso(summary.at) - LEFT_LOOKBACK_MIN * 60_000;
    const list = (rideLines.get(groupId) ?? []).filter((m) => parseIso(m.at) >= cutoff);
    list.push(summary);
    rideLines.set(groupId, list.slice(-RIDE_LINES_CAP));
  };

  /**
   * The card index the approval normalizer sees. Scoped to one group when the
   * loop builds it for a turn; the public `pendingCards` (no group) scopes by
   * the member's group when a member is given and otherwise answers only when
   * exactly one group has a live question, so a card never crosses groups.
   */
  function cardIndexFor(groupId: GroupId | undefined): PendingCardIndex {
    const inGroup = (messageId: MessageId): boolean =>
      groupId === undefined || cardGroupOf(messageId) === groupId;
    return {
      byMessageId(messageId) {
        const ref = cards.get(messageId);
        return ref !== undefined && inGroup(messageId) ? ref : undefined;
      },
      pendingProposalsRequestedBy(memberId) {
        const groups =
          groupId === undefined ? stores.group.groups.list().map((g) => g.groupId) : [groupId];
        const all: BookingProposal[] = [];
        for (const g of groups) all.push(...stores.group.bookings.listPendingProposals(g));
        return all
          .filter((p) => p.requestedBy === memberId)
          .sort((a, b) => parseIso(b.requestedAt) - parseIso(a.requestedAt));
      },
      lastTravQuestion(lane, memberId) {
        const scope =
          groupId ??
          (memberId === undefined ? undefined : stores.group.members.get(memberId)?.groupId);
        let found: PendingCardRef | undefined;
        const groupsSeen = new Set<string>();
        for (const [key, ref] of lastQuestionRef) {
          const [g, l, m] = key.split(':');
          if (l !== lane) continue;
          if (lane === 'dm' && m !== memberId) continue;
          if (scope !== undefined && g !== scope) continue;
          const at = lastQuestionAt.get(key);
          if (at === undefined || parseIso(clock.now()) - parseIso(at) > REPLY_WINDOW_MS) continue;
          found ??= ref;
          if (g !== undefined) groupsSeen.add(g);
        }
        return groupsSeen.size === 1 ? found : undefined;
      },
    };
  }
  const pendingCards = cardIndexFor(undefined);

  interface Resolved {
    readonly group: Group;
    readonly members: readonly Member[];
    readonly trip: Trip | null;
    readonly identity: Identity;
    readonly me: Member | null;
    readonly lane: 'group' | 'dm';
    readonly now: IsoDateTime;
    /** T-170 r3: a DM that could answer open questions in more than one group. */
    readonly ambiguous?: readonly Group[];
    /** T-170 r3: the held DM, replayed once its sender said which group it was for. */
    readonly replayText?: string;
  }

  // ---------- T-170 r3: one DM router (also the server's, `resolveGroupId`) ----------

  /** "is that for … ?" asked, per sender handle: the held text, for 10 minutes. In memory. */
  const whichAsks = new Map<
    string,
    { readonly text: string; readonly groupIds: readonly GroupId[]; readonly at: IsoDateTime }
  >();
  const WHICH_WINDOW_MS = 10 * 60_000;
  const groupWords = (g: Group): string => OB.plainGroupName(g.name);

  function dmRouteDeps(now: IsoDateTime): DmRouteDeps {
    return {
      stores,
      now,
      sentInDm: (groupId, memberId, messageId) =>
        (recent.get(laneKey(groupId, 'dm', memberId)) ?? []).some(
          (x) => x.fromTrav && x.messageId === messageId,
        ),
      openDmQuestion: (groupId, memberId) => {
        const at = lastQuestionAt.get(laneKey(groupId, 'dm', memberId));
        return at !== undefined && parseIso(now) - parseIso(at) <= REPLY_WINDOW_MS;
      },
      guardianOpen: (groupId, memberId) => guardianOpenFor(groupId, memberId, now),
    };
  }

  /**
   * The group a DM goes to (T-170 r3, `onboarding/route.ts`), with onboarding
   * on; without it, the group with a current trip, then the first. A held
   * "which chat?" answer naming one group replays the held text there.
   */
  function routeDmEvent(
    event: InboundEvent,
    sender: string,
    now: IsoDateTime,
  ):
    | { readonly group: Group; readonly ambiguous?: readonly Group[]; readonly replayText?: string }
    | undefined {
    if (!onboardingOn) {
      const candidates = stores.group.groups
        .list()
        .filter((g) => stores.group.members.getBySenderId(g.groupId, sender) !== undefined);
      const group =
        candidates.find((g) => stores.group.trips.current(g.groupId, now) !== undefined) ??
        candidates[0];
      return group === undefined ? undefined : { group };
    }
    const held = whichAsks.get(sender);
    if (
      held !== undefined &&
      event.type === 'message' &&
      parseIso(now) - parseIso(held.at) <= WHICH_WINDOW_MS
    ) {
      const groups = held.groupIds
        .map((id) => stores.group.groups.get(id))
        .filter((g): g is Group => g !== undefined);
      const picked = pickNamedGroup(stripInvisible(event.text), groups, groupWords);
      if (picked !== undefined) return { group: picked, replayText: held.text };
    }
    const text =
      event.type === 'message'
        ? stripInvisible(event.text)
        : event.type === 'reaction' && !event.removed
          ? ((): string | undefined => {
              const intent = reactionIntent(event.reaction);
              return intent === 'approve' ? 'yes' : intent === 'decline' ? 'no' : undefined;
            })()
          : undefined;
    const target =
      event.type === 'message'
        ? event.replyToMessageId
        : event.type === 'reaction'
          ? event.targetMessageId
          : event.type === 'button_tap'
            ? event.cardMessageId
            : undefined;
    const route = routeDm(dmRouteDeps(now), {
      sender,
      ...(text !== undefined ? { text } : {}),
      ...(target !== undefined ? { targetMessageId: target } : {}),
    });
    if (route === undefined) return undefined;
    return route.kind === 'group'
      ? { group: route.group }
      : { group: route.groups[0]!, ambiguous: route.groups };
  }

  function resolve(event: InboundEvent): Resolved | undefined {
    const now = clock.now();
    const sender = 'sender' in event ? event.sender : event.participant.handle;
    const displayName = 'participant' in event ? event.participant.displayName : undefined;
    let group: Group | undefined;
    let routed: ReturnType<typeof routeDmEvent>;
    if (event.lane === 'group') {
      group = stores.group.groups.getByConversation(event.conversationId);
    } else {
      routed = routeDmEvent(event, sender, now);
      group = routed?.group;
    }
    if (group === undefined) return undefined;
    group = groupProfile.withAgeCautionMirror(stores.group, group); // T-421: a stale mirror is put back
    const members = stores.group.members.listByGroup(group.groupId);
    const identity = resolveIdentity(stores.group.members, group.groupId, sender, displayName);
    return {
      group,
      members,
      trip: stores.group.trips.current(group.groupId, now) ?? null,
      identity,
      me: memberOf(identity),
      lane: event.lane,
      now,
      ...(routed?.ambiguous !== undefined ? { ambiguous: routed.ambiguous } : {}),
      ...(routed?.replayText !== undefined ? { replayText: routed.replayText } : {}),
    };
  }

  function audit(
    r: Resolved,
    input: Omit<Parameters<Stores['group']['audit']['append']>[0], 'groupId' | 'tripId'>,
  ): AuditEventId {
    return stores.group.audit.append({
      groupId: r.group.groupId,
      tripId: r.trip?.tripId ?? null,
      ...input,
    }).id;
  }

  function auditIdsSince(groupId: GroupId, before: ReadonlySet<string>): AuditEventId[] {
    return stores.group.audit
      .listByGroup(groupId)
      .map((e) => e.id)
      .filter((id) => !before.has(id));
  }

  function snapshotAudit(groupId: GroupId): ReadonlySet<string> {
    return new Set(stores.group.audit.listByGroup(groupId).map((e) => e.id));
  }

  const silent = (note: string, extra: Partial<TurnResult> = {}): TurnResult => ({
    outbound: [],
    toolCalls: [],
    auditEventIds: [],
    silent: true,
    modelSources: [],
    note,
    ...extra,
  });

  function targetFor(r: Resolved): OutboundMessage['to'] {
    return r.lane === 'dm' && r.me !== null
      ? { kind: 'member', memberId: r.me.memberId }
      : { kind: 'group' };
  }

  function sendCtx(r: Resolved): TurnSendContext {
    return {
      group: r.group,
      members: r.members,
      trip: r.trip,
      lane: r.lane,
      handleFor: (memberId) =>
        deps.dmHold?.(memberId) === true ? undefined : stores.group.members.get(memberId)?.senderId,
    };
  }

  /**
   * T-170 r3: a batch carrying the lead's guardian DM (`guardianDmMessages`).
   * The DM goes first and at most once per minor per trip; the group's "i sent
   * <lead> one question first" stays only when it went out (now or before),
   * else the neutral "one share still needs sorting" (held by `dmHold`, an
   * opt-out, a channel error). Undefined: no guardian DM in the batch.
   */
  async function sendGuardianBatch(
    r: Resolved,
    drafts: readonly Outbound[],
    optionsFor?: TurnSendContext['optionsFor'],
  ): Promise<readonly Outbound[] | undefined> {
    const idx = drafts.findIndex((d) => !isReaction(d) && guardianDmOf(d) !== undefined);
    if (idx < 0) return undefined;
    const dm = drafts[idx] as OutboundMessage;
    const meta = guardianDmOf(dm)!;
    const rest = drafts.filter((_, i) => i !== idx);
    const nameOf = (id: MemberId): string => stores.group.members.get(id)?.displayName ?? 'a lead';
    const askedLine = guardianDmSentText(nameOf(meta.lead));
    const tripId = r.trip?.tripId;
    const prior =
      tripId === undefined ? [] : meta.minors.map((id) => guardianAsked.get(`${tripId}:${id}`));
    let out: readonly Outbound[] = [];
    let line: string;
    const earlier = prior.find((p) => p !== undefined);
    if (tripId !== undefined && prior.length > 0 && prior.every((p) => p !== undefined)) {
      // Asked already this trip: no second DM.
      line = guardianDmSentText(nameOf(earlier!.lead));
    } else if (deps.dmHold?.(meta.lead) === true) {
      // Opted out: no DM lane, so nothing is tried (and no "couldn't go out" count line).
      line = GUARDIAN_PRIVATE_NO_LEAD_TEXT;
    } else {
      out = await sendPlain(r, [dm]);
      if (wentOut(out, dm.id)) {
        line = askedLine;
        if (tripId !== undefined)
          for (const id of meta.minors)
            if (guardianAsked.get(`${tripId}:${id}`) === undefined)
              guardianAsked.set(`${tripId}:${id}`, {
                groupId: r.group.groupId,
                tripId,
                lead: meta.lead,
                at: r.now,
              });
      } else {
        line = GUARDIAN_PRIVATE_NO_LEAD_TEXT;
      }
    }
    const fixed = rest.map((d) =>
      !isReaction(d) && d.to.kind === 'group' && d.text.includes(askedLine)
        ? { ...d, text: d.text.replace(askedLine, line) }
        : d,
    );
    return [...out, ...(await sendPlain(r, fixed, optionsFor))];
  }

  async function send(
    r: Resolved,
    drafts: readonly Outbound[],
    optionsFor?: TurnSendContext['optionsFor'],
  ): Promise<readonly Outbound[]> {
    return (await sendGuardianBatch(r, drafts, optionsFor)) ?? sendPlain(r, drafts, optionsFor);
  }

  // ---------- T-277 (D-074): the family meaning check ----------

  const familyCheckTimeoutMs = deps.familyCheckTimeoutMs ?? FAMILY_CHECK_TIMEOUT_MS;

  /** The screen inputs the send path gives `screenOutbound`, for a dry run. */
  function screenCtxOf(r: Resolved): safety.ScreenContext {
    return {
      group: r.group,
      members: r.members,
      trip: r.trip,
      consent: (memberId: MemberId) => stores.private.getConsent(memberId, r.group.groupId),
      now: r.now,
      benignPlaceNames: screenBenignNamesOf(r.trip), // T-320
    };
  }

  /**
   * Who the check reads for: the group lane (the minor reads it), or a DM to
   * anyone who is not a confirmed adult (the minor's own DM; an unknown age
   * fails closed). A confirmed adult's DM (an adults-only answer, T-240) is
   * never checked.
   */
  function familyCheckReader(r: Resolved, o: OutboundMessage): boolean {
    if (o.to.kind === 'group') return true;
    const id = o.to.memberId;
    const m = r.members.find((x) => x.memberId === id);
    return m === undefined || !safety.isConfirmedAdult(m, r.now);
  }

  /** One meaning check on `texts`, the empty set passing with no call. */
  function familyVerdict(texts: readonly string[]): Promise<FamilyVerdict> {
    return checkFamilyDrafts(model, texts, { timeoutMs: familyCheckTimeoutMs });
  }

  /**
   * T-277: the second layer on drafts the caller marks (`pick`: model-written
   * text, or code lines that carry stored member or model words). In a
   * family-mode group, and (T-305) in a group whose ages are unconfirmed,
   * where the picked drafts are also marked `modelWritten` so the send
   * path's keyword screen reads them as in family mode. A draft the first layer (the keyword screen and
   * `drinkShaped`, via `optionsFor`) or any other screen rule already holds is
   * not sent to the classifier. The rest are classified together in ONE call;
   * a hold (yes, an error, a timeout, the spend guard, an unparsed answer)
   * covers every one of them: the returned options mark each with
   * `meaningHold`, so the send path's screen suppresses it and audits
   * `content.suppressed{cause: minor_meaning_check, detail: <reason>}` (ids
   * only). Neither (confirmed adults, or `allAdults`), or nothing to check:
   * no call (`optionsFor` unchanged, plus the T-305 mark where it applies).
   */
  async function familyChecked(
    r: Resolved,
    drafts: readonly Outbound[],
    pick: (o: OutboundMessage) => boolean,
    optionsFor?: TurnSendContext['optionsFor'],
    /**
     * Words the draft stands for, read with it in brackets: T-243 r3 (S5) a
     * ticket line's linked page ("the linked page: …"); SC-20 a place line's
     * marked place ("the place: …"); SC-25 the places left out of the reply
     * ("left out for this group: …"). Each note in its own brackets.
     */
    context?: (o: OutboundMessage) => string | readonly string[] | undefined,
  ): Promise<TurnSendContext['optionsFor']> {
    // T-305: a group whose ages are unconfirmed is screened like family mode:
    // the drafts picked here are marked `modelWritten`, so the send path's
    // keyword screen reads them, and they take the meaning check.
    const unconfirmed = ageUnconfirmedOnly(r);
    if (!unconfirmed && !safety.isFamilyMode(r.group, r.members, r.now)) return optionsFor;
    const marked = new Set<string>();
    const withMark: TurnSendContext['optionsFor'] = unconfirmed
      ? (o) =>
          marked.has(o.id) ? { ...(optionsFor?.(o) ?? {}), modelWritten: true } : optionsFor?.(o)
      : optionsFor;
    const ctx = screenCtxOf(r);
    const checked = new Set<string>();
    const texts: string[] = [];
    for (const d of drafts) {
      if (isReaction(d) || !pick(d) || !familyCheckReader(r, d)) continue;
      if (unconfirmed) marked.add(d.id); // T-305
      const o = withMark?.(d) ?? {};
      const dry = safety.screenOutbound(d, {
        ...ctx,
        ...(o.contentTags !== undefined ? { contentTags: o.contentTags } : {}),
        ...(o.audience !== undefined ? { audience: o.audience } : {}),
        ...(o.explicitAdultRequest !== undefined
          ? { explicitAdultRequest: o.explicitAdultRequest }
          : {}),
        ...(o.roastLines !== undefined ? { roastLines: o.roastLines } : {}),
        ...(o.modelWritten === true ? { modelWritten: true } : {}), // T-305
      });
      if (dry.outbound === null || isReaction(dry.outbound)) continue;
      checked.add(d.id);
      const page = context?.(d); // T-243 r3 (S5), SC-20, SC-25
      const notes = page === undefined ? [] : typeof page === 'string' ? [page] : page;
      texts.push([dry.outbound.text, ...notes.map((n) => `(${n})`)].join('\n'));
    }
    if (checked.size === 0) return withMark;
    const verdict = await familyVerdict(texts);
    if (!verdict.hold) return withMark;
    const reason = verdict.reason;
    return (o) =>
      checked.has(o.id) ? { ...(withMark?.(o) ?? {}), meaningHold: reason } : withMark?.(o);
  }

  /**
   * T-305: the group's ages are unconfirmed (`groupAgeUnconfirmed`) and it is
   * not in family mode. Model-written text is then screened as in family
   * mode (SAFETY §2.7.1, "unconfirmed = screened like family mode").
   */
  function ageUnconfirmedOnly(r: Resolved): boolean {
    return (
      !safety.isFamilyMode(r.group, r.members, r.now) &&
      safety.groupAgeUnconfirmed(r.group, r.members, r.now)
    );
  }

  /**
   * The content tags a model-written line gets from its own words in a family
   * or unconfirmed-age lane, beyond the core tagger: a drink by shape
   * (`drinkShaped`, T-240 r2 #2: "a cold one", "a round on dad"), a nightlife
   * venue the inventories know named with no marker (T-278 r2), an
   * adults-only resort (T-320 r2 #1), a listed venue's short form beside a
   * venue cue (T-324). Undefined when none applies.
   */
  function modelProseTags(
    text: string,
    names: readonly string[],
  ): readonly ContentTag[] | undefined {
    if (safety.drinkShaped(text, { names })) return ['alcohol'];
    if (namesNightlifeVenue(text)) return ['nightlife'];
    if (namesAdultsOnlyStay(text)) return ['nightlife'];
    if (shortVenueFormIn(text, { memberNames: names }) !== undefined) return ['nightlife'];
    return undefined;
  }

  /**
   * T-364 (SAFETY §2.7.1 E): the member's ask is innocent, so its model reply
   * may be salvaged sentence by sentence: not a night-out or drink ask
   * (`nightlifeOrDrinkAsk`), naming no restricted venue (listed, an inventory
   * venue, a short form, a bar-shaped name: `askVenueNames`), no place this
   * lane still remembers as dropped, and not inside a held venue ask's
   * follow-up window (T-311). `asks`: the member's own line and, on an
   * inherited turn, the joined ask. r1 #2: and each is on the allow-list
   * (`salvageAskAllowed`: a meal, a daytime activity, the weather, a sunrise
   * or sunset time, getting somewhere, the own stay; no night, adult or drink
   * word). An open ask ("what's near the hotel?") keeps the old fallback.
   */
  function notAdultNamesOf(r: Resolved): string[] {
    // T-364 r1 #3, r2: who may be left out ("lily should not come", "dinner without lily"):
    // every member who is not a confirmed adult, by first name and alias
    return r.members
      .filter((m) => !safety.isConfirmedAdult(m, r.now))
      .flatMap((m) => [m.displayName.split(/\s+/u)[0] ?? '', ...(m.nameAliases ?? [])])
      .map((n) => n.toLowerCase())
      .filter((n) => n.length >= 2);
  }

  function innocentAsk(
    r: Resolved,
    me: Member,
    asks: readonly string[],
    ownPlaces: readonly string[],
    dropCtx: DroppedNameContext,
    memberNames: readonly string[],
  ): boolean {
    if (heldVenueAskRecent(r, me.memberId)) return false; // any held ask's window
    const remembered = rememberedDroppedPlaces(r, me.memberId);
    const rememberedForms = droppedNameForms(remembered, dropCtx);
    return asks.every(
      (a) =>
        salvageAskAllowed(a, lodgingOf(r), notAdultNamesOf(r)) && // r1 #2, r2 #1
        !nightlifeOrDrinkAsk(a, ownPlaces) &&
        !namesNightlifeVenue(a) &&
        shortVenueFormIn(a, { memberNames }) === undefined &&
        !askVenueNames(a, { ownPlaces, memberNames }).named &&
        !(
          remembered.length > 0 &&
          namesDroppedPlace(
            withoutBenignPlaces(a, { own: ownPlaces, keep: remembered }),
            rememberedForms,
          )
        ),
    );
  }

  /** T-448: the profile's under-18 caution flag; an unreadable profile counts as set (fail closed). */
  function cautionFlagOrUnreadable(group: Group): boolean {
    try {
      return groupProfile.profileMinorHint(stores.group, group);
    } catch {
      return true;
    }
  }

  /**
   * T-240 / T-277: a turn whose every draft the all-ages screen held is never
   * silence: in a DM the all-ages DM line, in a family-mode group the family
   * answer (chosen by who asked). Nothing when nothing of `drafts` was held.
   *
   * T-278 (T-240 r3 #3): what goes out fits what was asked (`held`):
   *  - `ask`: in the group, the family answer with its adults line only when
   *    the member's own words asked for nightlife or a drink
   *    (`nightlifeOrDrinkAsk`, read on the ask, never on the held text);
   *    after any other ask ("what should we do this evening?") the all-ages
   *    options line alone. In a DM, the all-ages DM line as before.
   *  - `journal` / `tastes`: a held journal answer or preferences blend gets
   *    its own short neutral line (`TRIP_LOG_HELD_TEXT`, `TASTES_HELD_TEXT`).
   * `force`: the turn's drafts were dropped before the screen (a place with a
   * restricted kind, §2.7.1 E), so there is no audit row to find (T-278 #4).
   */
  async function heldFallback(
    r: Resolved,
    me: Member,
    drafts: readonly Outbound[],
    before: ReadonlySet<string>,
    held: HeldAsk,
    force = false,
    /** SC-73: the emergency number line went in this turn: the hold goes without the hint. */
    noHint = false,
  ): Promise<readonly Outbound[]> {
    const draftIds = new Set(drafts.map((d) => d.id));
    const wasHeld =
      force ||
      stores.group.audit
        .listByGroup(r.group.groupId)
        .some(
          (e) =>
            !before.has(e.id) &&
            e.type === 'content.suppressed' &&
            ALL_AGES_CAUSES.has(String(e.payload['cause'])) &&
            draftIds.has(String(e.payload['messageDraftId'])),
        );
    if (!wasHeld) return [];
    const family = safety.isFamilyMode(r.group, r.members, r.now);
    // T-294 / SC-20 r2: a forced fallback (every place dropped by kind or name) also answers in a
    // group whose ages are only unconfirmed: never silence, the all-ages options line.
    // T-305: and so does any hold there (its model-written text is screened like family mode)
    const unconfirmed = ageUnconfirmedOnly(r);
    if (r.lane !== 'dm' && !family && !unconfirmed && !force) return [];
    if (held.kind === 'journal') return send(r, [message(r, TRIP_LOG_HELD_TEXT)]);
    if (held.kind === 'tastes') return send(r, [message(r, TASTES_HELD_TEXT)]);
    // T-448: a held nightlife or drink ask where ages are only unconfirmed says why, with the
    // T-370 hint, only where a lead's "everyone's 18+" would count (never family mode, a known
    // minor or the caution flag: `ageHoldHint`, which reads the profile's flag and the mirror)
    const ageHint = (form: 'hold' | 'note'): string | undefined =>
      !noHint && unconfirmed && nightlifeOrDrinkAsk(held.text, ownStaysOf(r))
        ? ageHoldHint(r.group, r.members, me, r.now, cautionFlagOrUnreadable(r.group), form)
        : undefined;
    if (r.lane === 'dm')
      return send(r, [
        message(
          r,
          // SC-20 r2: the adults-only way exists only in family mode; elsewhere the neutral line
          family && isConfirmedAdultForAsk(me, r.now)
            ? ALL_AGES_DM_ADULT_TEXT
            : (ageHint('hold') ?? ALL_AGES_DM_MINOR_TEXT),
        ),
      ]);
    const options = familyAnswerText(
      {
        group: r.group,
        members: r.members,
        trip: r.trip,
        activities: r.trip === null ? [] : stores.group.trips.listActivities(r.trip.tripId),
        now: r.now,
        me,
      },
      // the adults line (DM routing) exists only in family mode
      family && nightlifeOrDrinkAsk(held.text, ownStaysOf(r)) ? {} : { optionsOnly: true },
    );
    const note = family ? undefined : ageHint('note');
    return send(r, [message(r, note === undefined ? options : `${options}\n${note}`)]);
  }

  /**
   * T-277: a code-arranged answer that carries stored member or model words
   * (journal places and notes, the preferences blend): `pick`ed drafts go
   * through the meaning check in a family-mode group, and a turn whose answer
   * was held gets `heldFallback` instead of silence.
   */
  async function sendStoredWords(
    r: Resolved,
    me: Member | null,
    drafts: readonly Outbound[],
    held: HeldAsk,
    pick: (o: OutboundMessage) => boolean = () => true,
  ): Promise<readonly Outbound[]> {
    const before = snapshotAudit(r.group.groupId);
    // SC-25 r2: a stored line naming a place the age rules dropped in this lane is not sent
    const named = heldForDroppedNames(r, me, drafts);
    if (named.size > 0)
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: r.lane === 'dm' && me !== null ? 'owner' : 'group',
        ...(r.lane === 'dm' && me !== null ? { ownerId: me.memberId } : {}),
        payload: {
          cause: safety.isFamilyMode(r.group, r.members, r.now)
            ? 'minor_nightlife'
            : 'age_restricted',
          detail: 'dropped_place_named',
          places: 0,
          proseLines: 0,
          heldDrafts: named.size,
          messageDraftId: [...named][0],
          part: held.kind,
        },
      });
    const keep = drafts.filter((d) => !named.has(d.id));
    const sent = await send(r, keep, await familyChecked(r, keep, pick));
    if (me === null || sent.some((o) => !isReaction(o))) return sent;
    return [...sent, ...(await heldFallback(r, me, drafts, before, held, named.size > 0))];
  }

  // ---------- end T-277 ----------

  /** T-500 r1: the member message this turn answers (set around `handleInbound`). */
  const turnInbound = new AsyncLocalStorage<{
    readonly event: InboundEvent;
    answered: boolean;
    /** T-505 r2: the fixed age line already replaced a held age echo this turn. */
    ageLineSent: boolean;
    /**
     * B (T-580, T-581, T-590): the turn's message reads as someone in danger (`urgentFirst`):
     * the message the turn read, and the number line for the trip's country.
     */
    distress?: { readonly event: InboundMessage; readonly line: string };
    /** B: number lines sent in place of a booking or ride refusal, first in the turn's outbound. */
    readonly distressOut: Outbound[];
  }>();

  /**
   * T-500 r1: the turn's one direct answer (the first non-record message to the
   * same chat as the member's addressed message) carries `answersInbound`, so
   * the pacing lets it use the record headroom. From the turn's structure only,
   * never from content; scheduled jobs run outside a turn and never get it.
   */
  function markTurnAnswer(r: Resolved, drafts: readonly Outbound[]): readonly Outbound[] {
    const turn = turnInbound.getStore();
    if (turn === undefined || turn.answered) return drafts;
    const ev = turn.event;
    if (ev.type !== 'message') return drafts;
    if (r.lane === 'group' && !addressedText(ev, ev.text)) return drafts;
    const i = drafts.findIndex(
      (d) =>
        !isReaction(d) &&
        d.proactive !== true &&
        d.card?.type !== 'options' &&
        !pacingRecord(d) &&
        (r.lane === 'group'
          ? d.to.kind === 'group'
          : d.to.kind === 'member' && d.to.memberId === r.me?.memberId),
    );
    if (i < 0) return drafts;
    turn.answered = true;
    return drafts.map((d, j) =>
      j === i ? { ...(d as OutboundMessage), answersInbound: ev.messageId } : d,
    );
  }

  async function sendPlain(
    r: Resolved,
    unguarded: readonly Outbound[],
    optionsFor?: TurnSendContext['optionsFor'],
  ): Promise<readonly Outbound[]> {
    // B: no brush-off in a turn whose message reads as someone in danger
    const drafts = distressGuard(r, unguarded);
    if (drafts.length === 0) return [];
    // T-320: the screen's keyword scan never reads a resort or the group's own stay as a club
    const benignPlaceNames = screenBenignNamesOf(r.trip);
    const withBenign = (o: Outbound): OutboundSendOptions | undefined => {
      const base = optionsFor?.(o);
      return { ...(base ?? {}), benignPlaceNames };
    };
    const turn = turnInbound.getStore();
    const wasAnswered = turn?.answered ?? true;
    const outcomes = await deps.sendTurn(markTurnAnswer(r, drafts), {
      ...sendCtx(r),
      optionsFor: withBenign,
    });
    // T-500 r2: the turn counts as answered only once a credited line reached the
    // channel (sent, or queued by the pacing); a held answer leaves the credit for
    // the turn's fallback line.
    if (turn !== undefined && !wasAnswered && turn.event.type === 'message') {
      const id = turn.event.messageId;
      turn.answered = outcomes.some(
        (o) =>
          !o.suppressed &&
          o.sent !== null &&
          !isReaction(o.outbound) &&
          o.outbound.answersInbound === id,
      );
    }
    const sent: Outbound[] = [];
    for (const o of outcomes) {
      if (o.suppressed || o.sent === null) continue;
      sent.push(o.outbound);
      if (isReaction(o.outbound)) continue;
      const msg: OutboundMessage = o.outbound;
      const key = laneKey(
        r.group.groupId,
        msg.to.kind === 'group' ? 'group' : 'dm',
        msg.to.kind === 'member' ? msg.to.memberId : null,
      );
      const fromWeb = webReplyIds.delete(msg.id);
      pushRecent(key, {
        messageId: msg.id,
        senderMemberId: null,
        senderDisplayName: 'trav',
        text: msg.text,
        at: r.now,
        fromTrav: true,
        ...(fromWeb ? { fromWebSearch: true } : {}),
      });
      if (msg.card !== undefined) {
        const ref: PendingCardRef = {
          cardId: msg.card.cardId,
          messageId: msg.id,
          card: msg.card,
          ...(msg.card.type === 'booking_proposal' ? { proposalId: msg.card.proposalId } : {}),
          ...(msg.expiresAt !== undefined ? { expiresAt: msg.expiresAt } : {}),
          sentAt: r.now,
        };
        // T-185 r1 #1: filed under the turn's trip, so "forget this trip" takes it.
        const tripId = r.trip?.tripId ?? null;
        const filed = cardScope(
          ref,
          msg.to.kind === 'member'
            ? privateScope(msg.to.memberId, r.group.groupId, tripId)
            : groupScope(r.group.groupId, tripId),
        );
        if (filed.kind === 'memory') memoryCardGroup.set(msg.id, r.group.groupId);
        cards.setIn(msg.id, ref, filed);
        // T-168 r1 #1-2: a bare text pick binds only to Trav's newest group card.
        if (msg.to.kind === 'group') newestGroupCard.setIn(r.group.groupId, ref, filed);
        if (/\?/.test(msg.text)) lastQuestionRef.setIn(key, ref, filed);
      }
      if (/\?/.test(msg.text)) lastQuestionAt.set(key, r.now);
    }
    // A proposal card the outbound screen held back (a family group's
    // minor_alcohol / minor_nightlife screen) was never seen, so it can never
    // be approved: the proposal is withdrawn, its hold released, and one
    // all-ages line says nothing was booked (T-081 r1 #1, VOICE §4.12 C).
    // A card that never went out for any other reason (a channel error, a
    // DM with no lane) is withdrawn the same way, with its own line (T-148 #7).
    // T-213 r2: the all-ages line only for an all-ages screen; a card held
    // back for anything else (a lane stop, DM-only wording) gets the neutral
    // "didn't go through" line, which is true and says nothing about why.
    let screened = false;
    let failed = false;
    for (const o of outcomes) {
      if (o.sent !== null || isReaction(o.outbound)) continue;
      const card = o.outbound.card;
      if (card?.type !== 'booking_proposal') continue;
      if (!(await withdrawUndelivered(card.proposalId))) continue;
      if (o.suppressed && o.suppressions.some((s) => ALL_AGES_CAUSES.has(s.cause))) screened = true;
      else failed = true;
    }
    const notes = [
      ...(screened ? [UNDELIVERED_PROPOSAL_TEXT] : []),
      ...(failed ? [UNSENT_PROPOSAL_TEXT] : []),
    ];
    if (notes.length > 0) sent.push(...(await send(r, [message(r, notes.join('\n'))])));
    // T-505 r2: model text telling a member their age (or that they are an adult) was held
    // where anyone may be under 18; inside a member's turn the fixed age line goes out in its
    // place, once a turn, to the held draft's lane. Outside a turn (scheduled, proactive) the
    // hold stands with no replacement.
    const heldAge = outcomes.find(
      (o) => o.suppressed && o.suppressions.some((x) => x.cause === 'age_claim_echo'),
    );
    if (
      turn !== undefined &&
      !turn.ageLineSent &&
      heldAge !== undefined &&
      !isReaction(heldAge.outbound) &&
      !outcomes.some(
        (o) => o.sent !== null && !isReaction(o.outbound) && o.outbound.text === AGE_CLAIM_TEXT,
      )
    ) {
      turn.ageLineSent = true;
      const ageLine: OutboundMessage = {
        id: ids.next('msg'),
        groupId: r.group.groupId,
        to: heldAge.outbound.to,
        text: AGE_CLAIM_TEXT,
      };
      sent.push(...(await sendPlain(r, [ageLine])));
    }
    return sent;
  }

  /** Withdraws a pending proposal whose card was never delivered. True when it was pending. */
  async function withdrawUndelivered(proposalId: string): Promise<boolean> {
    const proposal = stores.group.bookings.getProposal(proposalId);
    if (proposal === undefined || proposal.status !== 'pending') return false;
    const grant = stores.group.bookings.getGrantForProposal(proposalId);
    if (grant !== undefined && (grant.status === 'pending' || grant.status === 'complete')) {
      const invalidated = approval.invalidateGrant(grant, 'policy_changed');
      stores.group.bookings.saveGrant(invalidated);
      const input = approval.invalidatedAuditInput(invalidated, proposal, TRAV_ACTOR);
      stores.group.audit.append({
        ...input,
        payload: { ...input.payload, reason: 'card_not_delivered' },
      });
    }
    stores.group.bookings.updateProposal({ ...proposal, status: 'rejected' });
    scheduler.cancel(`proposal_expiry:${proposalId}`);
    await deps.proposals.releaseHold(proposal);
    for (const [id, ref] of cards) {
      if (ref.proposalId !== proposalId) continue;
      cards.delete(id);
    }
    return true;
  }

  /**
   * Approvals only resolve against proposals whose card actually went out
   * (`message.sent` carries its id). A policy auto-approval never has a card:
   * its "say yes and i'll retry" line is the only thing to answer.
   */
  function delivered(proposalId: string): boolean {
    if (decisionFor(proposalId)?.outcome === 'auto_approve') return true;
    return stores.group.audit.listByProposal(proposalId).some((e) => e.type === 'message.sent');
  }

  /**
   * T-395: a pending proposal not yet past its expiry (the grant's TTL or the
   * provider hold, whichever is first), even before the expiry job has run.
   */
  function liveCard(p: BookingProposal, now: IsoDateTime): boolean {
    const until = proposalExpiresAt(decisionFor(p.proposalId) ?? { expiresAt: null }, p);
    return until === undefined || parseIso(now) < parseIso(until);
  }

  /** The proposal's card went out (its latest `message.sent`) within the 2-minute reply window. */
  function cardSentWithinWindow(proposalId: string, now: IsoDateTime): boolean {
    const sent = stores.group.audit
      .listByProposal(proposalId)
      .filter((e) => e.type === 'message.sent')
      .at(-1);
    if (sent === undefined) return false;
    const delta = parseIso(now) - parseIso(sent.ts);
    return delta >= 0 && delta <= REPLY_WINDOW_MS;
  }

  function message(
    r: Resolved,
    text: string,
    extra: Partial<Omit<OutboundMessage, 'id' | 'groupId' | 'to' | 'text'>> = {},
    id?: MessageId,
  ): OutboundMessage {
    return {
      id: id ?? ids.next('msg'),
      groupId: r.group.groupId,
      to: targetFor(r),
      text,
      ...extra,
    };
  }

  /**
   * T-290: a code-written ledger line that echoes expense words ("fixed: …",
   * "put back: …", "undone: …"): screened like the "logged:" card, never silent
   * (`OutboundMessage.ledgerRecord`). Never for model-written text.
   */
  function recordMessage(
    r: Resolved,
    text: string,
    echoes: readonly string[] | undefined,
    id?: MessageId,
    neutral?: string,
  ): OutboundMessage {
    return message(
      r,
      text,
      echoes !== undefined && (echoes.length > 0 || neutral !== undefined)
        ? { ledgerRecord: { echoes, ...(neutral !== undefined ? { neutral } : {}) } }
        : {},
      id,
    );
  }

  // ---------- approval-shaped events ----------

  function pendingFor(r: Resolved): BookingProposal[] {
    return stores.group.bookings
      .listPendingProposals(r.group.groupId)
      .filter((p) => r.trip === null || p.tripId === r.trip.tripId)
      .sort((a, b) => parseIso(b.requestedAt) - parseIso(a.requestedAt));
  }

  function decisionFor(proposalId: string): PolicyDecision | undefined {
    return stores.group.bookings.getDecision(proposalId)?.decision;
  }

  function proposalLine(p: BookingProposal, i: number): string {
    const unit = p.kind === 'flight' ? 'traveler' : 'ticket';
    return `${i + 1}. ${bookingHeadline(p)} · ${formatMoney(money(p.totalMinor, p.currency))} · ${p.attendees.length} ${unit}${p.attendees.length === 1 ? '' : 's'}`;
  }

  /** Members who have already 👍'd this proposal (the grant's signatures). */
  function grantedBy(proposalId: string): Set<MemberId> {
    return new Set(
      (stores.group.bookings.getGrantForProposal(proposalId)?.grantedBy ?? []).map(
        (s) => s.memberId,
      ),
    );
  }

  /**
   * Who Trav may tag when a claim names nobody whose 👍 counts: the approvers
   * still missing, never the sender. `any_one`: the requester if they may
   * approve, else the one remaining approver (a crowd is not named).
   * `each_payer`: everyone still missing, at most two (more is a list, not a
   * nudge). Empty ⇒ Trav stays silent and the audit row is the record.
   */
  function approversToName(
    proposalId: string,
    decision: PolicyDecision,
    granted: ReadonlySet<MemberId>,
    r: Resolved,
  ): Member[] {
    const others = decision.requiredApprovers.filter(
      (id) => id !== r.me?.memberId && !granted.has(id),
    );
    const requester = stores.group.bookings.getProposal(proposalId)?.requestedBy;
    let ids: readonly MemberId[] = [];
    if (decision.approvalMode === 'any_one') {
      if (granted.size === 0) {
        ids =
          requester !== undefined && others.includes(requester)
            ? [requester]
            : others.length === 1
              ? others
              : [];
      }
    } else if (decision.approvalMode === 'each_payer') {
      ids = others.length <= 2 ? others : [];
    }
    return ids
      .map((id) => r.members.find((m) => m.memberId === id))
      .filter((m): m is Member => m !== undefined);
  }

  async function routeApproval(
    r: Resolved,
    event: InboundEvent,
    intent: ApprovalIntent,
    text: string,
    via: 'button' | 'reaction' | 'text',
    boundProposalIdAsBound: string | undefined,
    messageId: MessageId,
    /** The message was for Trav (mention, quote-reply, reply window): only then may Trav answer a claim out loud. */
    addressed = false,
    /** T-182: a near-miss answer to the card (`nearMissKind`), which never approves. */
    nearMiss?: NearMissKind,
  ): Promise<TurnResult> {
    const before = snapshotAudit(r.group.groupId);
    // Only proposals whose card actually reached the chat can be approved: a
    // bare "yes" never lands on a card nobody saw (T-081 r1 #1).
    const pending = pendingFor(r).filter((p) => delivered(p.proposalId));
    // A "not me" on a superseded card lands on the card that replaced it
    // (D-021), so the gate sees the live proposal instead of answering
    // `no_pending`. A 👍 or 👎 on the old card stays dead.
    const boundProposalId =
      intent === 'not_me' && boundProposalIdAsBound !== undefined
        ? followSupersededBy((id) => stores.group.bookings.getProposal(id), boundProposalIdAsBound)
        : boundProposalIdAsBound;
    const finish = (outbound: readonly Outbound[], note: string): TurnResult => ({
      outbound,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: outbound.length === 0,
      modelSources: [],
      note,
    });
    const invalid = (
      cause: string,
      proposalId?: string,
      extra: Record<string, unknown> = {},
    ): void => {
      // A guest has no member actor: Trav records the attempt itself, the raw
      // handle stays in the payload (`senderId`), never in `actor`.
      audit(r, {
        type: 'approval.invalid_attempt',
        actor: r.me === null ? { kind: 'trav', id: 'trav' } : { kind: 'member', id: r.me.memberId },
        visibility: 'group',
        ...(proposalId !== undefined ? { proposalId } : {}),
        payload: {
          senderId: 'sender' in event ? event.sender : '',
          cause,
          messageId,
          via,
          intent,
          ...extra,
        },
      });
    };

    const gate = gateApproval({
      identity: r.identity,
      intent,
      text,
      members: r.members,
      pending,
      decisionFor,
      ...(boundProposalId !== undefined ? { boundProposalId } : {}),
      now: r.now,
    });

    if (gate.kind === 'ignored') {
      if (gate.cause === 'no_pending') return finish([], 'approval:no_pending');
      if (gate.cause === 'claimed_for_other' && r.me !== null) {
        // "Dean said it's fine" / "everyone's in": audited, never counted. Trav
        // names the person it needs only when it was asked (VOICE §2, D-019);
        // an unaddressed claim in chat gets no reply, and an "everyone" claim
        // names nobody, so nobody is tagged.
        const claim = detectClaimedApproval(text, r.members, r.me.memberId);
        const claimedFor = claim?.kind === 'named' ? claim.claimedFor : null;
        const target =
          claimedFor === null ? undefined : r.members.find((m) => m.memberId === claimedFor);
        const proposalId = boundProposalId ?? pending[0]?.proposalId;
        invalid('claimed_for_other', proposalId, {
          claimedFor,
          ...(claim?.kind === 'proxy' ? { claimedForAll: claim.others } : {}),
          // T-132 r2 review #4: a with-self claim from a non-approver keeps who it was for.
          ...(claim?.kind === 'with_self'
            ? { claimedForAll: claim.others, group: claim.group }
            : {}),
          claimKind: claim?.kind ?? null,
          addressed,
        });
        // T-227: with bookings off nobody is asked for a 👍 that can't book.
        if (!addressed || proposalId === undefined || !bookingsOn) {
          return finish([], 'approval:claimed_for_other');
        }
        // Trav only ever tags someone whose 👍 would count (T-066): the
        // named member when they are a required approver who has not 👍'd yet, else the
        // approver(s) the decision actually needs (VOICE §6.2), else nothing.
        const decision = decisionFor(proposalId);
        const required = decision?.requiredApprovers ?? [];
        const granted = grantedBy(proposalId);
        if (
          target !== undefined &&
          required.includes(target.memberId) &&
          !granted.has(target.memberId)
        ) {
          const name = sanitizeInline(target.displayName, 40);
          const sent = await send(r, [
            message(r, `that has to come from ${name}. @${name} 👍 to book`, {
              mentions: [target.memberId],
            }),
          ]);
          return finish(sent, 'approval:claimed_for_other');
        }
        // An "everyone" claim is the sender's own attempt from a non-approver:
        // silent (VOICE §6.2, D-019 §2). Only a named claim gets the nudge.
        const needed =
          decision === undefined || claim?.kind !== 'named'
            ? []
            : approversToName(proposalId, decision, granted, r);
        if (needed.length === 0) return finish([], 'approval:claimed_for_other');
        const names = needed.map((m) => `@${sanitizeInline(m.displayName, 40)}`);
        const sent = await send(r, [
          message(r, `need a 👍 from ${names.join(' and ')} on this one`, {
            mentions: needed.map((m) => m.memberId),
          }),
        ]);
        return finish(sent, 'approval:claimed_for_other');
      }
      // A card-less "everyone's in, book it" from someone who did not ask
      // (`not_requester`) keeps its claim kind in the audit trail.
      const claim =
        gate.cause === 'not_requester' && r.me !== null && text.length > 0
          ? detectClaimedApproval(text, r.members, r.me.memberId)
          : undefined;
      // T-382: an addressed text "yes" from a member whose 👍 on a card would
      // count (a required approver who hasn't approved yet) gets one pointer at
      // the card; it never approves by itself. Everyone else stays quiet.
      const pointTo =
        gate.cause === 'not_requester' &&
        via === 'text' &&
        intent === 'approve' &&
        bookingsOn &&
        r.me !== null &&
        claim === undefined &&
        (hasAtTrav(text) || TRAV_VOCATIVE_PREFIX.test(text))
          ? pending.find(
              (p) =>
                decisionFor(p.proposalId)?.requiredApprovers.includes(r.me!.memberId) === true &&
                !grantedBy(p.proposalId).has(r.me!.memberId) &&
                !cardPointers.has(`${p.proposalId}|${r.me!.memberId}`),
            )
          : undefined;
      invalid(
        gate.cause,
        boundProposalId ?? pending[0]?.proposalId,
        claim === undefined
          ? {}
          : {
              claimKind: claim.kind,
              ...(claim.kind === 'proxy' || claim.kind === 'with_self'
                ? { claimedForAll: claim.others }
                : {}),
              ...(claim.kind === 'with_self' ? { group: claim.group } : {}),
            },
      );
      if (pointTo !== undefined && r.me !== null) {
        cardPointers.add(`${pointTo.proposalId}|${r.me.memberId}`);
        const sent = await send(r, [message(r, onCardReply('generic'))]);
        return finish(sent, 'approval:point_to_card');
      }
      return finish([], `approval:${gate.cause}`);
    }

    if (gate.kind === 'ambiguous') {
      invalid('ambiguous', undefined, { candidates: gate.candidates.map((p) => p.proposalId) });
      // T-227: with bookings off there is no card to pick between.
      if (!bookingsOn)
        return finish(await send(r, [message(r, BOOKINGS_OFF_TEXT)]), 'approval:bookings_off');
      // VOICE §3.1: an ordinary reply is at most 4 lines, so two candidates are listed.
      const shown = gate.candidates.slice(0, 2);
      const rest = gate.candidates.length - shown.length;
      const lines = [
        'which one?',
        ...shown.map(proposalLine),
        rest > 0
          ? `reply with the number, or name it (+${rest} more pending)`
          : 'reply with the number',
      ];
      const sent = await send(r, [message(r, lines.join('\n'))]);
      return finish(sent, 'approval:ambiguous');
    }

    // T-227: with bookings off, any yes-shaped answer bound to a card (exact,
    // near miss or "not me") closes it through the bookings-off approval
    // handler with one honest line; nothing is ever asked for again.
    if (!bookingsOn && intent !== 'decline' && deps.approval !== undefined) {
      const closed = await deps.approval.handler.handle({
        kind: intent,
        senderId: 'sender' in event ? event.sender : '',
        via,
        messageId,
        at: r.now,
        proposalId: gate.proposal.proposalId,
      });
      return finish(await send(r, closed), 'approval:bookings_off');
    }

    // T-182: only a whitelisted reply approves by text (`approval/whitelist.ts`).
    // T-217: a debounce-merged burst never does, whatever its words join to.
    const merged = via === 'text' && isMergedBurst(event);
    const counts =
      intent !== 'approve' ||
      (nearMiss === undefined &&
        approvalCounts({
          via,
          intent,
          text,
          ...(event.type === 'message' && event.forwarded === true ? { forwarded: true } : {}),
          ...(merged ? { merged: true } : {}),
        }));

    // "i approve for me and henry": the part said for anyone else is audited
    // and never counts (SAFETY §2.5, T-132). Since T-182 the sender's own part
    // doesn't count either: it isn't an exact reply (`whitelisted: false`).
    if (gate.relayedFor !== undefined) {
      invalid('claimed_for_other', gate.proposal.proposalId, {
        claimedFor: gate.relayedFor.others.length === 1 ? gate.relayedFor.others[0]! : null,
        claimedForAll: gate.relayedFor.others,
        claimKind: 'with_self',
        group: gate.relayedFor.group,
        partial: true,
        whitelisted: counts,
        addressed,
      });
    }
    if (!counts) {
      if (gate.relayedFor === undefined) {
        invalid('not_whitelisted', gate.proposal.proposalId, {
          addressed,
          ...(nearMiss !== undefined ? { nearMiss } : {}),
          ...(merged ? { merged: true } : {}),
        });
      }
      // A merged burst that reads as a yes to this card would have approved
      // it as one message, so it was meant for Trav: always ask back.
      if (!addressed && !merged) return finish([], 'approval:not_whitelisted');
      // T-363: with the member's fix question also open a bare "yes" gets the
      // which-line (D-090), so the line points at a reply on the card instead.
      const fixOpen =
        r.me !== null &&
        r.lane === 'group' &&
        r.trip !== null &&
        corrections.openQuestion(stores, r.group.groupId, r.me.memberId, r.now) !== undefined;
      const mergedOnly = merged && nearMiss === undefined && gate.relayedFor === undefined;
      const sent = await send(r, [
        message(
          r,
          fixOpen
            ? onCardReply(
                mergedOnly ? 'merged' : (nearMiss ?? 'generic'),
                gate.relayedFor !== undefined,
              )
            : mergedOnly
              ? MERGED_APPROVAL_TEXT
              : nearMissReply(nearMiss ?? 'generic', gate.relayedFor !== undefined),
        ),
      ]);
      return finish(sent, merged ? 'approval:merged' : 'approval:not_whitelisted');
    }

    // A real candidate from an adult member: the approval handler owns the rest (T-030).
    if (deps.approval === undefined) {
      return finish([], 'approval:handler_not_wired');
    }
    const normalized = deps.approval.normalize(
      event,
      cardIndexFor(r.group.groupId),
      r.me?.memberId ?? null,
      r.now,
    );
    let ev: ApprovalEvent;
    if (normalized.kind === 'event') {
      ev =
        normalized.event.proposalId === undefined
          ? { ...normalized.event, proposalId: gate.proposal.proposalId }
          : normalized.event;
    } else if (
      normalized.kind === 'none' &&
      via === 'text' &&
      event.type === 'message' &&
      intent !== 'approve'
    ) {
      // "actually nah, staying in. cancel that" (T-137) is not a whole-message
      // alias, so the normalizer has no event for it; the loop has already
      // bound it to the sender's own proposal. A decline never spends. An
      // approval never takes this path (T-182: only a whitelisted reply,
      // which the normalizer always reads).
      ev = {
        kind: intent,
        senderId: event.sender,
        via: 'text',
        messageId,
        at: r.now,
        proposalId: gate.proposal.proposalId,
      };
    } else {
      return finish([], `approval:normalize_${normalized.kind}`);
    }
    const outbound = await deps.approval.handler.handle(ev);
    const sent = await send(r, outbound);
    return finish(sent, 'approval:handled');
  }

  /**
   * [Option N] on the flight options card (T-074): the same proposal as
   * "@trav book option N" (`propose_booking` kind flight), requested by the
   * tapper, rendered like any terminal proposal result. A guest, a minor's
   * policy, a stale card (another search replaced it) and an unknown option
   * all end in the proposal service's own answer; nothing is bought here.
   */
  async function pickFlightOption(
    r: Resolved,
    ref: PendingCardRef,
    value: string | undefined,
    messageId: MessageId,
  ): Promise<TurnResult> {
    const me = r.me;
    if (me === null || me.role === 'guest' || r.lane !== 'group') return silent('pick:not_member');
    const option = optionIndexOf(value, ref.cardId);
    if (option === undefined) return silent('pick:no_option');
    const before = snapshotAudit(r.group.groupId);
    const res = await deps.proposals.propose(
      // The tapped card's own plan (its cardId): an older card never books the latest plan.
      {
        kind: 'flight',
        option,
        planId: ref.cardId,
        requestText: `tapped option ${String(option)}`,
      },
      {
        groupId: r.group.groupId,
        tripId: r.trip?.tripId ?? null,
        requestedBy: me.memberId,
        sourceMessageId: messageId,
      },
    );
    const drafts = await renderTerminal(r, res, me, messageId, before);
    const sent = await send(r, drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `pick:${res.kind}`,
    };
  }

  /**
   * A pick on a ticket options card (T-168 b): a tap, or an exact "2" /
   * "option 2" bound to the card. The proposal service re-quotes that option
   * through the policy; the asker's own pick on a live card is the approval
   * (`pick` tier), anyone else's is a card that needs a 👍. A guest, a minor
   * (the policy), a DM and a stale card all end in the service's answer or
   * silence; nothing is bought here.
   */
  async function pickTicketTurn(
    r: Resolved,
    planId: string,
    option: number | undefined,
    messageId: MessageId,
  ): Promise<TurnResult> {
    const me = r.me;
    if (me === null || me.role === 'guest' || r.lane !== 'group') return silent('pick:not_member');
    if (option === undefined) return silent('pick:no_option');
    const before = snapshotAudit(r.group.groupId);
    const res = await deps.proposals.pickTicketOption(planId, option, {
      groupId: r.group.groupId,
      pickedBy: me.memberId,
      sourceMessageId: messageId,
    });
    const drafts = await renderTerminal(r, res, me, messageId, before);
    const sent = await send(r, drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `pick:ticket:${res.kind}`,
    };
  }

  // ---------- the model loop ----------

  /**
   * T-240 (D-070, SAFETY §2.7.1 C): an adults-only ask in a family-mode
   * group. The group-lane turn runs as it would for the same text (search
   * gate, read-only tools, caps, spend guard), every draft re-addressed to the
   * asker's DM and screened with `explicitAdultRequest` and the audience. The
   * group then gets exactly one code-written line with no venue, link,
   * restricted word, count or audience. Nothing of the answer enters the
   * group transcript, memory, journal or recaps; the follow-up anchor is
   * cleared (the note is a control note). No DM lane or handle: the group
   * gets the §4.12 C family answer and `content.suppressed{no_dm_*}`.
   */
  async function adultRoutedTurn(
    r: Resolved,
    event: InboundMessage,
    text: string,
    reason: MentionReason,
    ask: AdultsOnlyAsk,
  ): Promise<TurnResult> {
    const me = r.me!;
    const before = snapshotAudit(r.group.groupId);
    const family = (opts: { noDm?: boolean; optionsOnly?: boolean }): OutboundMessage =>
      message(
        r,
        familyAnswerText(
          {
            group: r.group,
            members: r.members,
            trip: r.trip,
            activities: r.trip === null ? [] : stores.group.trips.listActivities(r.trip.tripId),
            now: r.now,
            me,
          },
          opts,
        ),
      );
    const noDm: 'no_dm_lane' | 'no_dm_handle' | undefined = !deps.channel.capabilities.privateDm
      ? 'no_dm_lane'
      : sendCtx(r).handleFor(me.memberId) === undefined
        ? 'no_dm_handle'
        : undefined;
    if (noDm !== undefined) {
      // The DM that could not go out, recorded as the send path records one (ids only).
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: 'owner',
        ownerId: me.memberId,
        payload: {
          cause: noDm,
          messageDraftId: ids.next('msg'),
          kind: 'message',
          toMemberId: me.memberId,
          detail: 'adult_routed',
        },
      });
      const sent = await send(r, [family({ noDm: true })]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note: `adult_routed:${noDm}`,
      };
    }
    const answer = await modelTurn(r, event, text, reason, { adults: ask });
    const dms = answer.outbound.filter(
      (o): o is OutboundMessage =>
        !isReaction(o) && o.to.kind === 'member' && o.to.memberId === me.memberId,
    );
    let group: readonly Outbound[];
    if (dms.length > 0) {
      audit(r, {
        type: 'content.adult_routed',
        actor: TRAV_ACTOR,
        visibility: 'owner',
        ownerId: me.memberId,
        payload: {
          askerId: me.memberId,
          audience: [...ask.audience],
          messageIds: dms.map((d) => d.id),
        },
      });
      group = await send(r, [message(r, adultRoutedGroupText(me.displayName))]);
    } else {
      // Nothing reached the DM: never a line about a DM that isn't there, and
      // never "name who's going" to someone who just did. Dropped on the way
      // (no lane or handle by send time): say the DM is the problem. Held by
      // the screen, or the model said nothing: the all-ages options alone.
      const dropped = stores.group.audit
        .listByGroup(r.group.groupId)
        .some(
          (e) =>
            !before.has(e.id) &&
            e.type === 'content.suppressed' &&
            (e.payload['cause'] === 'no_dm_lane' || e.payload['cause'] === 'no_dm_handle'),
        );
      group = await send(r, [family(dropped ? { noDm: true } : { optionsOnly: true })]);
    }
    const outbound = [...answer.outbound, ...group];
    return {
      outbound,
      toolCalls: answer.toolCalls,
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: outbound.length === 0,
      modelSources: answer.modelSources,
      note: `adult_routed:${dms.length > 0 ? (answer.note ?? 'model') : 'family'}`,
    };
  }

  // ---------- T-260: weather asks ----------

  /**
   * A group weather ask Trav answers from the forecast: one or two code-built
   * lines naming the source, no model call and no web search. Read through
   * the search gate and the follow-up anchor as T-238 / T-251 left them
   * (`weatherMod.weatherAskFor`), with the gate's own guards: a pending
   * proposal, a quote-reply to a card, a card question in the reply window,
   * or (for an open question) an answer to Trav's own question keeps the
   * turn it had. Undefined (the turn goes on as before) when weather is off,
   * outside the group lane or a trip, or when the forecast has nothing for it.
   */
  async function weatherAskTurn(
    r: Resolved,
    event: InboundMessage,
    text: string,
    reason: MentionReason,
    me: Member,
  ): Promise<TurnResult | undefined> {
    if (weatherSource === undefined || r.lane !== 'group' || r.trip === null) return undefined;
    // r2 #4: only around the trip's own dates; r2 #5: trip days start at 06:00
    if (!weatherMod.weatherWindowOpen(r.trip, r.now)) return undefined;
    if (reason === 'reply_window' || event.forwarded === true) return undefined;
    const trip = r.trip;
    const read = weatherMod.weatherAskFor(text, {
      city: trip.city,
      memberNames: r.members.map((m) => m.displayName),
      previousAsk: previousAskOf(r, me.memberId),
    });
    if (read === undefined) return undefined;
    const answersCard =
      (event.replyToMessageId !== undefined && cards.get(event.replyToMessageId) !== undefined) ||
      cardIndexFor(r.group.groupId).lastTravQuestion(r.lane, me.memberId) !== undefined ||
      pendingFor(r).length > 0;
    if (answersCard) return undefined;
    if (read.gateKind === undefined || read.gateKind === 'question') {
      const travQ = travQuestionOf(laneKey(r.group.groupId, r.lane, me.memberId));
      if (
        travQ !== undefined &&
        (isBareFragment(text) ||
          (travQ.askedMemberId === me.memberId &&
            parseIso(r.now) - parseIso(travQ.at) <= REPLY_WINDOW_MS))
      )
        return undefined;
    }
    const days = await weatherSource.forecast(r.group.groupId, trip, r.now);
    if (days === undefined) return undefined;
    // r2 #5: "tonight" in the small hours is ambiguous: the normal turn
    const night = read.ask.day.kind === 'offset' && read.ask.day.night === true;
    if (night && weatherMod.inSmallHours(r.now, trip.timeZone))
      return weatherMod.weatherFallthrough(deps.onWeatherEvent, r.group.groupId, 'no_template'); // T-280
    // T-280: no template, a reply the screen would change or drop, or one the
    // send path held back: the normal turn, with a note in the log (never a
    // dropped reply). A channel failure keeps the weather turn: it may have gone out.
    const got = weatherMod.weatherAskAnswer(read.ask, days, {
      ...r,
      trip,
      stores,
      sourceLabel: weatherSource.sourceLabel,
    });
    if (got.kind === 'fallthrough')
      return weatherMod.weatherFallthrough(deps.onWeatherEvent, r.group.groupId, got.reason);
    const draft = message(r, got.text);
    const sent = await send(r, [draft]);
    if (
      sent.length === 0 &&
      weatherMod.heldBack(stores.group.audit.listByGroup(r.group.groupId), draft.id)
    )
      return weatherMod.weatherFallthrough(deps.onWeatherEvent, r.group.groupId, 'held_back');
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: [],
      silent: sent.length === 0,
      modelSources: [],
      note: `weather:${read.ask.focus}${read.followUp ? ':follow_up' : ''}`,
    };
  }

  /** T-260: the ideas input's weather fields, or none (weather off or no forecast). */
  async function morningIdeasWeather(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
    withWeather = true, // T-280: false when made-up weather could not be labelled
  ): Promise<Pick<ideasMod.MorningIdeasInput, 'weather' | 'countryCode'>> {
    if (!withWeather) return {};
    const day = await morningWeatherFor(group, trip, date, now);
    return day === undefined ? {} : { weather: day, countryCode: trip.countryCode };
  }

  /** T-260: the trip-local day's forecast for the morning message (undefined: no weather). */
  async function morningWeatherFor(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
  ): Promise<DayWeather | undefined> {
    if (weatherSource === undefined) return undefined;
    const days = await weatherSource.forecast(group.groupId, trip, now);
    return days?.find((d) => d.date === date);
  }

  /**
   * T-260: the morning message with its one weather clause, when the day has
   * one, it fits the message's limits and the screen passes it unchanged;
   * otherwise the message as it was.
   */
  function withMorningWeather(
    r: Resolved,
    msg: OutboundMessage,
    day: DayWeather | undefined,
    roastLines: readonly string[],
  ): OutboundMessage {
    if (r.trip === null) return msg;
    const ctx = {
      group: r.group,
      members: r.members,
      trip: r.trip,
      consent: (memberId: MemberId) => stores.private.getConsent(memberId, r.group.groupId),
      now: r.now,
    };
    // T-280: the full clause, else the shorter one; each carries its source
    for (const clause of weatherMod.morningClausesWithSource(
      day,
      { city: r.trip.city, countryCode: r.trip.countryCode },
      weatherSource?.sourceLabel ?? '',
    )) {
      const next = weatherMod.withWeatherClause(msg, clause, { rainy: weatherMod.isRainyDay(day) });
      if (next === undefined) continue;
      const screened = safety.screenOutbound(next, { ...ctx, roastLines });
      if (
        screened.outbound !== null &&
        !isReaction(screened.outbound) &&
        screened.outbound.text === next.text
      )
        return next;
    }
    return msg;
  }

  /** T-280: made-up weather steered the ideas but its labelled clause is not in `text`. */
  function demoWeatherUnlabelled(trip: Trip, day: DayWeather | undefined, text: string): boolean {
    return weatherMod.demoUnlabelled(weatherSource, day, trip, text);
  }

  // ---------- end T-260 ----------

  // ---------- T-262: public holidays ----------

  /**
   * "is tomorrow a public holiday?" by rule (`holidays/`), in a group, with
   * the weather ask's guards (a card, a pending proposal or Trav's own open
   * question keeps the turn it had). Undefined: the normal turn.
   */
  async function holidayAskTurn(
    r: Resolved,
    event: InboundMessage,
    text: string,
    reason: MentionReason,
    me: Member,
  ): Promise<TurnResult | undefined> {
    if (holidaySource === undefined || r.lane !== 'group' || r.trip === null) return undefined;
    if (reason === 'reply_window' || event.forwarded === true) return undefined;
    if (holidaysMod.holidayAskFor(text, r.trip.city) === undefined) return undefined;
    const travQ = travQuestionOf(laneKey(r.group.groupId, r.lane, me.memberId));
    if (
      (event.replyToMessageId !== undefined && cards.get(event.replyToMessageId) !== undefined) ||
      cardIndexFor(r.group.groupId).lastTravQuestion(r.lane, me.memberId) !== undefined ||
      pendingFor(r).length > 0 ||
      (travQ !== undefined &&
        travQ.askedMemberId === me.memberId &&
        parseIso(r.now) - parseIso(travQ.at) <= REPLY_WINDOW_MS)
    )
      return undefined;
    const got = await holidaysMod.holidayAskAnswer(holidaySource, r.trip, text, r.now);
    if (got === undefined) return undefined;
    const sent = await send(r, [message(r, got.reply)]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: [],
      silent: sent.length === 0,
      modelSources: [],
      note: got.note,
    };
  }

  // ---------- end T-262 ----------

  async function modelTurn(
    r: Resolved,
    event: InboundMessage,
    text: string,
    reason: MentionReason,
    /**
     * T-238 r3: this is the one rerun of a catch-all search turn whose model
     * said the message is not a lookup: a normal turn, full tools, no search
     * tool, and no second rerun. Its context is built fresh from the stores
     * and transcript, so nothing from the search turn is in it.
     */
    turnOpts: {
      readonly rerun?: boolean;
      /**
       * T-240 (D-070): an adults-only ask (`adultsOnlyAsk`, on the raw
       * message). Read-only tools; every draft goes to the asker's DM (a
       * group-lane turn is re-addressed) and is screened with
       * `explicitAdultRequest` and the audience.
       */
      readonly adults?: AdultsOnlyAsk;
    } = {},
  ): Promise<TurnResult> {
    const before = snapshotAudit(r.group.groupId);
    const me = r.me;
    if (me === null) return silent('model:guest');
    const adults = turnOpts.adults;
    /** The group-lane turn of an adults-only ask: its answer is the asker's private lane. */
    const routed = adults !== undefined && r.lane === 'group';
    const profileHint = !routed && groupProfile.profileMinorHint(stores.group, r.group); // T-304: the caution line
    // T-304: the caution flag gates only where ages are unconfirmed (never an adult group)
    const hintGates = profileHint && groupProfile.profileHintGates(stores.group, r.group, r.members, r.now); // prettier-ignore
    /** Family mode or an age not confirmed (D-067 r2); never for an adult's own DM answer. */
    const ageRestricted =
      adults === undefined && // T-294: routed, or asked in the adult's own DM (§2.7.1 C6)
      (safety.isFamilyMode(r.group, r.members, r.now) ||
        safety.groupAgeUnconfirmed(r.group, r.members, r.now) ||
        hintGates); // T-304
    const key = laneKey(r.group.groupId, r.lane, me.memberId);
    const template = r.lane === 'dm' ? prompts.dm : prompts.group;

    const built = buildGroupContext(
      { group: stores.group, clock },
      r.group.groupId,
      r.trip?.tripId ?? null,
      { recentMessages: recent.get(key) ?? [], recentMessageLimit: recentLimit },
    );
    // T-230: what the people going like, blended and naming nobody (SAFETY §2.3).
    const tastes = prefs.blendOf(r.group, goingNow({ stores, ...r, me }), r.now, r.lane);
    const withTastes = blendIsEmpty(tastes)
      ? built
      : withExtra(built, 'group_tastes', blendForModel(tastes));
    // T-234 (D-064): where they went and what they planned (member words are data).
    // Always present with a trip, even empty, so the model never guesses (D-064 r2).
    const journalExtra =
      r.trip === null ? undefined : await journalExtrasFor(r.trip, r.members, built.familyMode);
    const withJournal =
      journalExtra === undefined
        ? withTastes
        : withExtra(withTastes, 'trip_journal', journalExtra.trip_journal);
    const ctx =
      journalExtra?.trip_journal_days === undefined
        ? withJournal
        : withExtra(withJournal, 'trip_journal_days', journalExtra.trip_journal_days);
    // T-715: a minor or an age-refused asker's prompt carries no pot, budget, amounts or payers
    const keptOffAsker =
      safety.isMinor(me, r.now) || ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined;
    const prompt = renderGroupPrompt(ctx, template, {
      lane: r.lane === 'dm' ? 'dm' : 'group',
      ...(bookingsOn ? {} : { bookings: false }),
      // T-736: with their own line, exactly as "what do i owe" says it
      ...(keptOffAsker
        ? {
            keptOff: true,
            ...(r.trip === null ? {} : { keptOffOwnLine: mineBalanceText(r, me, event) }),
          }
        : {}),
    });
    // T-213: the group lane never sees a member's DM wording, whatever wrote
    // it into the GroupStore or the transcript; the template is code.
    const groupLane = r.lane === 'group';
    const forModel = <T>(value: T): T =>
      groupLane ? laneText.redactDeep(r.group.groupId, value) : value;
    let system = `${prompt.system}\n\n${forModel(prompt.context)}`;
    if (r.lane === 'dm') {
      // DM lane only: this member's own memory and pending-item count (SAFETY §2.3).
      const facts = deps.memberMemory.recall(me.memberId, r.group.groupId);
      const pendingCount = stores.private.listPendingItems(
        me.memberId,
        r.group.groupId,
        'pending',
      ).length;
      const lines = [
        `private thread with ${sanitizeInline(me.displayName, 40)} (${sanitizeInline(me.memberId, 40)}). what they told you here stays here.`,
      ];
      if (facts.length > 0) {
        lines.push('what they have told you before:');
        for (const f of facts.slice(-20))
          lines.push(
            `- ${sanitizeInline(f.text, 200)}${f.sourceLane === 'private' ? ' (private)' : ''}`,
          );
      }
      if (pendingCount > 0)
        lines.push(`${pendingCount} of their charges are waiting for a 👍 (get_my_pending_items)`);
      const mine = getPrefs(stores, me.memberId, r.group.groupId);
      if (mine !== undefined && readSummary(mine.read).length > 0)
        lines.push(`what they like on a trip: ${sanitizeInline(readSummary(mine.read), 300)}`);
      system = `${system}\n\n${lines.join('\n')}`;
    }
    if (adults !== undefined) {
      const nameOf = (id: string): string =>
        r.members.find((m) => m.memberId === id)?.displayName ?? '';
      system = `${system}\n\n${adultsOnlyAnswerLine(
        me.displayName,
        adults.audience.map(nameOf),
        routed,
      )}`;
    }

    const userText = `${sanitizeInline(me.displayName, 40)}: ${sanitizeInline(text, 1000)}`;
    const messages: ModelMessage[] = [{ role: 'user', content: userText }];
    // T-243: "where can we buy tickets for the benfica game?" is a lookup (rules on the member's words)
    const ticketsAsk = ticketsInfoAsk(text);
    // T-240: an adults-only ask is a suggestion ask only: read tools, nothing written
    const toolSpecs =
      adults !== undefined ? readOnlyToolSpecs(tools.specs(r.lane)) : tools.specs(r.lane);
    // `request_settings_change` goes through the settings flow (T-017): the
    // flow's own messages (its "yes to confirm?", its refusals) are what this
    // turn sends. One settings change per turn.
    let settingsOutcome: SettingsOutcome | undefined;
    // T-168 item 0 (D-044): the only road to a purchase without a card is the
    // member's own words passing the auto-buy grammar. Computed here from the
    // raw message, never from anything the model says.
    const rosterMembers = r.members.filter(
      (m) => m.active && m.leftAt === undefined && m.role !== 'guest',
    );
    const verdictFor = (alreadyOut: readonly string[]) =>
      autoBuyVerdict({
        text: event.text,
        index: bundledVenueIndex(),
        sender: me.displayName,
        roster: rosterMembers.map((m) => m.displayName),
        lane: r.lane,
        ...(alreadyOut.length > 0 ? { alreadyOut } : {}),
        ...(event.forwarded === true ? { forwarded: true } : {}),
        ...(event.replyToMessageId !== undefined ? { quotesMessage: true } : {}),
      });
    // T-193 (SC-5): read against the roster of the plan the ask names, so
    // "us" / "the N of us" are the people still going, and a sender who is
    // already out never buys "for us" for the others.
    const verdict =
      me.role === 'guest'
        ? undefined
        : autoBuyVerdictOnRoster(verdictFor, stores.group, r.trip, rosterMembers, r.now);
    const toolCtx: TurnToolContext = {
      ...(verdict?.eligible === true ? { autoBuy: verdict } : {}),
      // T-215 (D-053): "can i get one too" prices the sender's own ticket,
      // read from the member's words here, never from the model.
      ...(parseTicketForMe(text) !== undefined ? { forSenderOnly: true as const } : {}),
      ...(bookingsOn ? {} : { bookingsOff: true as const }),
      groupId: r.group.groupId,
      tripId: r.trip?.tripId ?? null,
      senderMemberId: me.memberId,
      senderId: event.sender,
      lane: r.lane,
      now: r.now,
      clock,
      ids,
      stores,
      ...(deps.fx !== undefined ? { fx: deps.fx } : {}),
      messageId: event.messageId,
      memberText: text, // SC-28 (T-320 r1 #5): the member's own words, never the model's
      settings: {
        run(cmd) {
          if (settingsOutcome !== undefined) {
            return { text: ONE_SETTING_AT_A_TIME_TEXT, note: 'settings:one_per_turn' };
          }
          const out = settings.run(settingsCtx(r, me, event), cmd);
          settingsOutcome = out;
          const first = out.drafts.find((d): d is OutboundMessage => !isReaction(d));
          return { text: first?.text ?? '', note: out.note };
        },
      },
    };

    const toolCalls: string[] = [];
    const sources: ResponseSource[] = [];
    const results: { name: string; value: unknown; input: unknown }[] = [];
    let terminal: { name: string; value: unknown; input: unknown } | undefined;
    /** T-215: roster lines the model wrote this turn; the turn goes on so a booking can follow. */
    const softTerminals: { name: string; value: Record<string, unknown>; input: unknown }[] = [];
    let modelText = '';

    // T-215 (D-053): a booking ask the deterministic reader recognises ("get
    // the 5 of us Razzmatazz tickets, Henry's sick") is answered by that
    // reader in live mode too: one `propose_booking` built from the member's
    // words, exactly as offline. A live model once marked Henry out and
    // ended the turn there, so no card ever reached the chat. The proposal
    // service and `ApprovalPolicy` still decide everything about the buy.
    const bookingReader =
      bookingsOn &&
      model.mode === 'live' &&
      !ticketsAsk && // T-243: "how much are razzmatazz tickets?" never proposes
      parseBookingRequest(text, bundledVenueIndex(), me.displayName, {
        roster: rosterMembers.map((m) => m.displayName),
      }) !== undefined
        ? createBookingRequestResponder()
        : undefined;

    // ---------- T-233 (D-062): live web search ----------
    // A group-lane suggestion or current-info ask, live, switch on, under the
    // day's cap: the request offers the server web search tool and ONLY the
    // read-only client tools (checked again before each tool runs below and
    // in the live client). Otherwise `ask` is exactly the call it always was.
    const webCfg = deps.webSearch ?? WEB_SEARCH_OFF;
    // T-237 r2: "is dad any good at fado" is about a member, never a place review
    const memberNames = r.members.map((m) => m.displayName);
    const webCtx = {
      config: webCfg,
      modelMode: model.mode,
      stores,
      groupId: r.group.groupId,
      trip: r.trip,
      now: r.now,
    };
    // T-238: the gate is inverted: any addressed question that passes every
    // deny rule. An open question (`question`) that may be the answer to one
    // of Trav's own cards (a quote-reply to it, or its question still inside
    // the reply window) keeps the normal turn and its write tools.
    // T-239 (D-069): a re-aimed follow-up ("what about belém?") from the
    // member Trav just answered is read together with the ask Trav answered.
    // r2: only a retarget to a place, area or time that passes every deny
    // rule on its own; the same for "trav what about belém?" as unnamed.
    // T-240: an adults-only ask passed every deny rule of the gate and is a
    // suggestion ask by its grammar (§2.7.1 B4); it never reads an earlier ask.
    // T-289 r2: "henry can't make it. how much are razzmatazz tickets?" also
    // says who's in or out. Live, outside an adults-only ask, that keeps the
    // normal turn and its write tools (`set_attendance`); no search, no
    // retarget, no tickets lookup. The shared gate is unchanged, and offline
    // the turn is main's (the can't-check line for the price part).
    // r3: never in a family or ages-unconfirmed group: there the tickets turn's
    // `restrictedEvent` hold and the place screens run exactly as on main.
    const attendanceHere =
      adults === undefined &&
      !ageRestricted &&
      model.mode === 'live' &&
      saysAttendance(text, memberNames);
    const ownKind = attendanceHere
      ? undefined
      : (webSearchAskKind(text, memberNames) ?? (adults !== undefined ? 'suggestion' : undefined));
    const retargetText =
      ownKind === undefined && !attendanceHere
        ? retargetGateText(text, previousAskOf(r, me.memberId), memberNames)
        : undefined;
    // T-276 (QA F8): the asker's answer to Trav's own question about their
    // place or current-info ask is read together with that ask, by the same
    // gate, exactly as if it had been one message. Also when the answer is an
    // open question on its own ("near the castle?"), which would otherwise be
    // kept as an answer to Trav with no search (`answersTrav` below).
    const placeAnswerText =
      (ownKind === undefined || ownKind === 'question') &&
      retargetText === undefined &&
      turnOpts.rerun !== true
        ? placeAnswerGateTextFor(r, me, event, text, memberNames)
        : undefined;
    const placeAnswerKind =
      placeAnswerText === undefined ? undefined : webSearchAskKind(placeAnswerText, memberNames);
    /** T-276: this turn answers Trav's question and inherits the ask's search and place treatment. */
    const inherited = placeAnswerKind !== undefined;
    const askKind =
      placeAnswerKind ??
      ownKind ??
      (retargetText === undefined ? undefined : webSearchAskKind(retargetText, memberNames));
    /** r2: a search turn only the joined text made: it gets the rerun backstop too (T-276: so does an inherited one). */
    const retargeted = (ownKind === undefined && askKind !== undefined) || inherited;
    /** T-276: what the place and directions rules read: the joined ask on an inherited turn. */
    const placeAsk = inherited ? placeAnswerText! : text;
    // r2 flaw 2: a pending proposal in the group (quote-reply or not), a
    // quote-reply to any Trav card, or a card question still in the reply
    // window: whatever it asks, the message may be about that booking or card,
    // so it keeps the normal turn and the proposal tools.
    const answersCard =
      (event.replyToMessageId !== undefined && cards.get(event.replyToMessageId) !== undefined) ||
      cardIndexFor(r.group.groupId).lastTravQuestion(r.lane, me.memberId) !== undefined ||
      pendingFor(r).length > 0;
    // r2 flaw 1, r3: Trav's own latest message here asked something. An open
    // question is an answer to it when it is a bare fragment ("the old town
    // one?"), or when the member Trav was answering replies inside the reply
    // window. Anyone else, or later, with a real question, still searches.
    const travQ = askKind === 'question' ? travQuestionOf(key) : undefined;
    const answersTrav =
      !inherited && // T-276: answering Trav's place question is the point of this turn
      travQ !== undefined &&
      (isBareFragment(text) ||
        (travQ.askedMemberId === me.memberId &&
          parseIso(r.now) - parseIso(travQ.at) <= REPLY_WINDOW_MS));
    const searchAsk =
      turnOpts.rerun !== true && askKind !== undefined && !answersCard && !answersTrav;
    const webTurn =
      webCfg.enabled &&
      model.mode === 'live' &&
      r.lane === 'group' &&
      (reason !== 'reply_window' || inherited) && // T-276
      bookingReader === undefined &&
      searchAsk &&
      suggestionModelOptions(webCtx) !== undefined;
    // r3: search is on, but this message also logs or changes something, so
    // the normal turn runs with its write tools and says to ask on its own.
    const webHeldBack =
      !webTurn &&
      webCfg.enabled &&
      model.mode === 'live' &&
      r.lane === 'group' &&
      reason !== 'reply_window' &&
      bookingReader === undefined &&
      webSearchHeldBack(text, memberNames);
    // T-237 (D-067): an ask for places or current info in the group, search
    // or not: the model marks each place it names and code sends one message
    // per place, each ending in a maps link it builds. A message that logs,
    // pays or changes anything never gets here (`webSearchAskKind`).
    // T-243: "tickets and prices?", "where can we buy tickets for the benfica game?": a
    // read-only lookup on the member's own words (never a joined retarget).
    // With bookings on and no search, the mock inventory answers as before (T-148).
    const ticketsTurn =
      reason !== 'reply_window' &&
      bookingReader === undefined &&
      searchAsk &&
      ticketsAsk &&
      (webTurn || !bookingsOn);
    const placeTurn =
      r.lane === 'group' &&
      (reason !== 'reply_window' || inherited) && // T-276
      bookingReader === undefined &&
      searchAsk &&
      !ticketsTurn; // T-243: a tickets answer has its own messages
    // T-243: no web search this turn (switched off, offline, the day's cap, a DM): no model
    // call; one code line goes through the turn's own send path below.
    const ticketsNoSearch = ticketsTurn && !webTurn;
    // T-243 r2: only a tickets turn loses the write tools (never a ledger or own-tickets ask)
    const turnToolSpecs = ticketsTurn
      ? toolSpecs.filter((s) => TICKETS_ASK_TOOLS.has(s.name))
      : toolSpecs;
    if (ticketsTurn) system = withTicketsPrompt(system); // T-243
    // T-240 (§2.7.1 E): in an age-restricted group each place carries a kind
    if (placeTurn) system = withPlaceLinksPrompt(system, webTurn, ageRestricted);
    // T-254: "how do we get there / how far / how long" on a place turn only
    const directionsTurn = placeTurn && isDirectionsAsk(placeAsk); // T-276: the joined ask
    if (directionsTurn) system = withDirectionsPrompt(system, ageRestricted); // T-254
    // T-238: "so far we've done alfama, belém, sintra… what should we do today?":
    // the list goes to the model as data, and a marked place that is one of
    // them is not sent.
    // r2 flaw 7: only on a turn that passes the search gate (`alreadyDoneScanForAsk`)
    // T-272 (SAFETY SC-19, D6): only place-shaped items survive, and they go
    // into the member's own turn as data; the system prompt gets one fixed
    // line. Dropped items and injection hits are logged as counts and
    // pattern names, never their text.
    // T-276: on an inherited turn the joined ask (the member's two lines) is scanned
    const doneScan = placeTurn ? alreadyDoneScanForAsk(placeAsk, memberNames) : undefined;
    const alreadyDone = doneScan?.items ?? [];
    if (doneScan !== undefined && doneScan.dropped > 0)
      deps.onWebSearchEvent?.({
        type: 'websearch.done_dropped',
        groupId: r.group.groupId,
        count: doneScan.dropped,
      });
    for (const pattern of doneScan?.injection ?? [])
      deps.onWebSearchEvent?.({
        type: 'websearch.injection',
        groupId: r.group.groupId,
        kind: 'already_done',
        pattern,
      });
    if (alreadyDone.length > 0) {
      system = withAlreadyDonePrompt(system, ALREADY_DONE_SYSTEM_LINE);
      messages[0] = {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          { type: 'text', text: alreadyDoneBlock(alreadyDone) },
        ],
      };
    }
    // ---------- end T-272 ----------
    // T-304 (D-088): the learned profile, as T-272's list: data in the member's own turn, fixed system lines
    const withProfile = groupProfile.withGroupProfile({ store: stores.group, ...r, system, first: messages[0]!, hint: profileHint, live: model.mode === 'live' && adults === undefined, redact: forModel }); // prettier-ignore
    system = withProfile.system; // T-304
    messages[0] = withProfile.first; // T-304
    // T-238 r3: a catch-all search turn (no named search wording) gets the
    // no-argument "this is not a lookup" signal; the loop reruns the message
    // once as a normal turn when the model gives it.
    const catchAllTurn = webTurn && (askKind === 'question' || retargeted);
    if (catchAllTurn) system = `${system}\n${NEEDS_NORMAL_TURN_LINE}`;
    /** The model's own reply text, before any finishing (the place split reads its markers). */
    let rawReply = '';
    let webUsed = 0;
    let webDone: AfterWebSearch | undefined;
    let webFailed = false;
    let webFinished = false;
    const webSeen: {
      results: WebSearchReport['results'][number][];
      citations: WebSearchReport['citations'][number][];
    } = {
      results: [],
      citations: [],
    };
    const webInjected = new Set<string>(); // T-243 r2
    const webAfter = (res: CompletionResponse): void => {
      if (res.webSearch === undefined) return;
      webUsed += res.webSearch.requests;
      webSeen.results.push(...res.webSearch.results);
      webSeen.citations.push(...res.webSearch.citations);
      webDone = afterWebSearch(
        {
          config: webCfg,
          stores,
          groupId: r.group.groupId,
          trip: r.trip,
          now: r.now,
          members: r.members,
          maxLines: REPLY_MAX_LINES,
          maxChars: REPLY_MAX_CHARS,
        },
        res,
      );
      for (const ev of webDone.events) {
        deps.onWebSearchEvent?.(ev);
        // T-243 r2: a host with an injection hit gets no ticket link and no price
        if (ev.type === 'websearch.injection' && ev.host !== undefined) webInjected.add(ev.host);
      }
    };
    /** r2 flaw 6: searches billed before a call threw still count against the day. */
    const recordPartial = (e: unknown): void => {
      const n = partialWebSearchesOf(e);
      if (n <= 0) return;
      webUsed += n;
      const total = recordWebSearches(stores, r.group.groupId, r.trip, r.now, n);
      deps.onWebSearchEvent?.({ type: 'websearch.used', groupId: r.group.groupId, count: n });
      if (total >= webCfg.maxPerDay)
        deps.onWebSearchEvent?.({
          type: 'websearch.capped',
          groupId: r.group.groupId,
          count: total,
        });
    };
    const ask = async (given: CompletionRequest): Promise<CompletionResponse> => {
      if (!webTurn) {
        const req = webHeldBack
          ? { ...given, system: withWebSearchHeldBackPrompt(given.system) }
          : given;
        return bookingReader?.complete?.(req) ?? (await model.complete(req));
      }
      const ws = suggestionModelOptions({ ...webCtx, usedThisTurn: webUsed });
      // T-238 r3: the not-a-lookup signal rides on every request of a catch-all turn
      const base = catchAllTurn
        ? { ...given, tools: [...given.tools, NEEDS_NORMAL_TURN_SPEC] }
        : given;
      // Without the web tool (searches used up, day cap reached, the retry
      // below), the live client sends earlier server blocks as plain text
      // plus tool calls, never as server blocks (r2 flaw 4).
      const readOnly = { ...base, tools: readOnlyToolSpecs(base.tools) };
      let res: CompletionResponse;
      try {
        res = await model.complete(ws !== undefined ? webSearchRequest(base, ws) : readOnly);
      } catch (e) {
        recordPartial(e);
        // The spend guard's stop and a bad key or model id are never papered over.
        if (e instanceof TravError && e.code === 'budget_exhausted')
          throw markWebSearchTurnError(e);
        if (e instanceof TravError && e.code === 'model_misconfigured') throw e;
        // Search unavailable, rate-limited or refused: answer from what the
        // model knows, said as much, never a failed turn.
        webFailed = true;
        deps.onWebSearchEvent?.({
          type: 'websearch.degraded',
          groupId: r.group.groupId,
          reason: 'request_failed',
        });
        try {
          return await model.complete(readOnly);
        } catch (e2) {
          throw markWebSearchTurnError(e2);
        }
      }
      // r2 flaw 6: outside the try, so a fault in the bookkeeping is never
      // retried as a second model call.
      webAfter(res);
      return res;
    };
    // ---------- end T-233 ----------

    for (
      let round = 0;
      round < maxRounds && terminal === undefined && !ticketsNoSearch; // T-243
      round += 1
    ) {
      const req = {
        model: 'main' as const,
        systemPromptId: prompt.systemPromptId,
        system,
        messages: [...messages],
        tools: turnToolSpecs, // T-243 r2: `toolSpecs` unless a tickets turn
      };
      const res = await ask(req);
      sources.push(res.source);
      // T-238 r3: the model says this message is not a lookup. Everything this
      // turn produced is dropped (its text, results and tool calls never reach
      // anyone or any later prompt); searches already made were counted in
      // `ask`. The member's own message runs once more as a normal turn.
      if (catchAllTurn && res.toolCalls.some((c) => c.name === NEEDS_NORMAL_TURN_TOOL)) {
        deps.onWebSearchEvent?.({ type: 'websearch.rerun', groupId: r.group.groupId });
        const again = await modelTurn(r, event, text, reason, {
          rerun: true,
          ...(adults !== undefined ? { adults } : {}),
        });
        return {
          ...again,
          modelSources: [...sources, ...again.modelSources],
          note: `rerun:${again.note ?? ''}`,
        };
      }
      if (res.toolCalls.length === 0) {
        modelText = res.text;
        rawReply = res.text;
        // T-233: this response's own finished reply (`webAfter` just ran on it).
        if (res.webSearch !== undefined && webDone !== undefined) {
          modelText = webDone.text;
          webFinished = true;
        }
        break;
      }
      const assistant: ContentBlock[] = [];
      if (res.providerContent !== undefined) {
        // T-233: the search results stay in the conversation, verbatim.
        assistant.push({ type: 'provider_content', blocks: res.providerContent });
      } else {
        if (res.text.trim().length > 0) assistant.push({ type: 'text', text: res.text });
        for (const call of res.toolCalls)
          assistant.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
      }
      messages.push({ role: 'assistant', content: assistant });

      const toolResults: ContentBlock[] = [];
      for (const call of res.toolCalls) {
        toolCalls.push(call.name);
        let value: unknown;
        try {
          // T-233: web results never drive a write, a booking or a DM.
          // T-240: nor does an adults-only ask.
          if (
            ((webTurn || adults !== undefined) && !WEB_SEARCH_READ_ONLY_TOOLS.has(call.name)) ||
            (ticketsTurn && !TICKETS_ASK_TOOLS.has(call.name)) // T-243
          ) {
            throw new TravError(
              'not_authorized',
              `tool "${call.name}" is not available on ${webTurn ? 'a web search turn' : 'this turn'}`,
            );
          }
          dmWordingCheck(r, call.name, call.input);
          value = await tools.run(call.name, call.input, toolCtx);
          notePublicInventory(r, call.name, value);
        } catch (e) {
          value = toolErrorResult(e);
        }
        results.push({ name: call.name, value, input: call.input });
        if (isRecord(value) && typeof value['kind'] === 'string') {
          const kind = value['kind'];
          if (SOFT_TERMINAL_KINDS.has(kind)) {
            softTerminals.push({ name: call.name, value, input: call.input });
          } else if (
            TERMINAL_KINDS.has(kind) &&
            (terminal === undefined ||
              (call.name === 'propose_booking' && terminal.name !== 'propose_booking'))
          ) {
            // T-215: a booking result owns the turn over any other terminal
            // in the same round, so its card (or question) always goes out
            // and no proposal is left pending with no card in the chat.
            terminal = { name: call.name, value, input: call.input };
          }
        }
        toolResults.push({
          type: 'tool_result',
          toolUseId: call.id,
          content: JSON.stringify(forModel(value)),
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }
    if (terminal === undefined && softTerminals.length > 0) {
      // No booking followed: the roster change is the turn's message, in
      // code's words (each distinct line once, VOICE §3 line cap).
      const lines = [
        ...new Set(softTerminals.map((t) => resultText(t.value)).filter((t) => t !== undefined)),
      ];
      const first = softTerminals[0]!;
      terminal = {
        name: first.name,
        value: {
          ...first.value,
          text: lines.join('\n').split('\n').slice(0, REPLY_MAX_LINES).join('\n'),
        },
        input: first.input,
      };
    }

    // T-233: a web-search turn always ends in a reply. Nothing said (the
    // turn paused out, or the model went quiet): one answer from what the
    // model knows. A failed search says so in a few words; every reply has
    // its links cleaned (VOICE §3.8).
    if (webTurn && terminal === undefined) {
      if (modelText.trim().length === 0 && results.length === 0) {
        const res = await model
          .complete({
            model: 'main',
            systemPromptId: prompt.systemPromptId,
            system,
            messages: messages.slice(0, 1),
            tools: readOnlyToolSpecs(toolSpecs),
          })
          .catch((e: unknown) => {
            throw markWebSearchTurnError(e);
          });
        sources.push(res.source);
        modelText = res.toolCalls.length === 0 ? res.text : '';
        rawReply = modelText;
        webFailed = true;
        webFinished = false;
        deps.onWebSearchEvent?.({
          type: 'websearch.degraded',
          groupId: r.group.groupId,
          reason: 'no_answer',
        });
      }
      if (webFailed || !webFinished) {
        modelText = finishWebSearchReply(
          modelText,
          {
            requests: 0,
            queries: [],
            // links may still point at what this turn's searches returned
            results: webFailed ? [] : webSeen.results,
            citations: webFailed ? [] : webSeen.citations,
            errors: webFailed ? ['request_failed'] : [],
            continuations: 0,
            pausedOut: false,
          },
          { maxLines: REPLY_MAX_LINES, maxChars: REPLY_MAX_CHARS },
        ).text;
      }
    }

    // VOICE §2: a reply-window turn is Trav guessing that a short message
    // answers its question. If the model is unsure (offline fallback, or the
    // generic clarify line) and called no tool, the guess was wrong: silence.
    if (
      terminal === undefined &&
      reason === 'reply_window' &&
      toolCalls.length === 0 &&
      (sources.at(-1) === 'fallback' || modelText.trim() === OFFLINE_NOT_SURE_TEXT)
    ) {
      return {
        outbound: [],
        toolCalls,
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: true,
        modelSources: sources,
        note: 'reply_window:unsure',
      };
    }

    if (
      settingsOutcome !== undefined &&
      terminal !== undefined &&
      isRecord(terminal.value) &&
      terminal.value['kind'] === 'settings_turn'
    ) {
      const out = await settingsTurn(r, settingsOutcome, before);
      return { ...out, toolCalls, modelSources: sources, note: `tool:${out.note}` };
    }

    // T-237 (D-067): a marked place answer is one message per place, each
    // ending in its maps link. Only on a place turn whose tools only read,
    // and never for a search reply the web screen withheld (that one goes
    // out as the withheld line, below). Each place's text is cleaned of
    // every model- or page-written link before code adds its own.
    // T-240 (§2.7.1 E): in an age-restricted group a place with a restricted
    // kind is dropped whole before anything reads the reply, and only a
    // family-safe kind may get a link.
    // SC-25: member names, areas and the lodging never stand alone for a dropped place
    const dropCtx = ageRestricted ? dropContextOf(r) : {};
    /** T-320: the group's own benign stay names (not a club in the ask or the reply). */
    const ownPlaces = ageRestricted ? ownStaysOf(r) : [];
    const kinds =
      placeTurn && ageRestricted
        ? screenPlaceKinds(stripMarkdown(rawReply), { ...dropCtx, ownPlaces })
        : undefined;
    /**
     * SC-25 (§2.7.1 E): the places the age rules dropped from this reply (as
     * marked), and how many lines naming one were removed outside their block.
     */
    const turnDroppedPlaces: string[] = [...(kinds?.droppedPlaces ?? [])];
    let proseRemovedCount = kinds?.proseRemoved ?? 0;
    /**
     * T-278 (#4, the T-254 review): a place the age rules dropped before the
     * screen (a restricted kind, §2.7.1 E) leaves no audit row; when nothing
     * else of the turn goes out, the fallback below still answers.
     */
    let placesDropped = (kinds?.dropped ?? 0) > 0;
    /** SC-20: how many places the age rules dropped whole this turn (audited below). */
    let placesDroppedCount = kinds?.dropped ?? 0;

    // ---------- T-364 (+ T-291): sentence salvage (SAFETY §2.7.1 E) ----------
    // In an age-restricted lane (never a routed or adult's-own-DM answer), a model reply to an
    // INNOCENT ask that the keyword screen would hold whole for a sentence about a bar or a drink
    // keeps its other sentences (`places/salvage.ts`). Never for a night-out or drink ask, an ask
    // naming a restricted or remembered venue, a follow-up in a held ask's window, a turn that
    // wrote, booked or changed anything (tools other than read-only ones, a settings question, a
    // tool's own answer), a tickets answer, or with roast mode on. The meaning check (I) still
    // reads the kept text, told what was left out.
    const salvageMemberNames = r.members.flatMap((m) => [
      m.displayName,
      m.displayName.split(/\s+/u)[0] ?? '',
      ...(m.nameAliases ?? []),
    ]);
    const salvageOn =
      salvageEnabled && // round 3: off by default (TRAV_FAMILY_SALVAGE=on)
      // SC-52: never where a minor is KNOWN (a birth date under 18, or an under-18 age band),
      // whatever the switch says; on, it reaches only a group whose ages are unconfirmed or a
      // forced family group with no known minor
      !safety.groupHasMinor(r.members, r.now) &&
      ageRestricted &&
      !routed &&
      terminal === undefined &&
      !ticketsTurn &&
      settingsOutcome === undefined &&
      !r.group.settings.roastMode &&
      toolCalls.every((n) => WEB_SEARCH_READ_ONLY_TOOLS.has(n)) &&
      innocentAsk(r, me, [text, placeAsk], ownPlaces, dropCtx, salvageMemberNames);
    /** What the keyword screen does with a piece of model prose in this lane (a dry run). */
    const screenProse = (t: string): { readonly held: boolean; readonly cause?: string } => {
      const o: OutboundMessage = {
        id: 'msg_salvage_dry_run' as MessageId,
        groupId: r.group.groupId,
        to: targetFor(r),
        text: t,
      };
      const tags = modelProseTags(t, salvageMemberNames);
      const res = safety.screenOutbound(o, {
        ...screenCtxOf(r),
        ...(tags !== undefined ? { contentTags: tags } : {}),
        ...(ageUnconfirmedOnly(r) ? { modelWritten: true } : {}), // T-305
      });
      const age = res.suppressed.find((x) => ALL_AGES_CAUSES.has(x.cause));
      return res.outbound === null && age !== undefined
        ? { held: true, cause: age.cause }
        : { held: false };
    };
    /** The salvage this turn made: sentences dropped, and the screen's cause on the whole reply. */
    let salvaged: { readonly dropped: number; readonly cause: string } | undefined;
    /** A drink only: every restricted reading is alcohol, with no bar, club or night wording. */
    const drinkOnly = (t: string): boolean => {
      const tags = new Set<ContentTag>(safety.detectContentTags(t));
      for (const x of modelProseTags(t, salvageMemberNames) ?? []) tags.add(x);
      const restricted = [...tags].filter((x) => safety.isRestrictedContent([x]));
      return (
        restricted.length > 0 && restricted.every((x) => x === 'alcohol') && !strongNightWording(t)
      );
    };
    // r1 #3, r2 #2: the vocabulary lives in `places/salvage.ts` (`keptSentenceRisky`)
    const notAdultNames = notAdultNamesOf(r);
    const risky = (t: string): boolean => keptSentenceRisky(t, notAdultNames);
    /** r1 #1: a named place of the sentence's own that is no bar: an area, the stay, a restaurant. */
    const ownPlaceNames = [...ownPlaces, ...lodgingOf(r), ...(dropCtx.areas ?? [])]
      .flatMap((x) => x.split(','))
      .map((x) => x.toLowerCase().trim())
      .filter((x) => x.length >= 4);
    const ownPlaceIn = (t: string): boolean => {
      const f = t.toLowerCase();
      if (FOOD_PLACE_NAME.test(f)) return true;
      return ownPlaceNames.some((n) => new RegExp(`\\b${escapeRe(n)}\\b`, 'u').test(f));
    };
    const salvageOptions = () => {
      return {
        held: (t: string) => screenProse(t).held,
        night: (t: string) => readsAsNightOut(t, { bareLateHour: false, ownPlaces }),
        risky,
        drinkOnly,
        ownPlaceIn,
        namesIn: (t: string) =>
          askVenueNames(t, { ownPlaces, memberNames: salvageMemberNames }).names,
        names: (t: string, places: readonly string[]) =>
          namesDroppedPlace(t, droppedNameForms(places, dropCtx)),
        ordinary: plainWordFor(dropCtx),
      };
    };
    /**
     * r1 #3: a salvage goes only when the LIVE meaning check read the kept text, told what was
     * left out, and answered exactly "no". Offline (the stand-in's "no"), unavailable, over
     * budget, timed out or "yes": nothing is salvaged and the whole reply takes the old path.
     * Keyed by the text the salvage reads (the place split's and the unsplit reply's).
     */
    const salvageReady = new Map<string, Extract<SalvageResult, { kind: 'salvaged' }>>();
    if (salvageOn) {
      const inputs = new Set<string>();
      if (kinds !== undefined) inputs.add(kinds.text);
      inputs.add(screenPlaceKinds(modelText, { ...dropCtx, ownPlaces }).text);
      for (const input of inputs) {
        const res = salvageProse(input, salvageOptions());
        if (res.kind !== 'salvaged') continue;
        const left = [
          `left out for this group: ${res.dropped === 1 ? 'a sentence' : `${String(res.dropped)} sentences`} about drinks`,
          ...(res.names.length > 0
            ? [`left out for this group: ${res.names.slice(0, 6).join('; ')}`]
            : []),
        ];
        const keptText = stripPlaceMarkers(res.text, placeNameRestore(ageRestricted, ownPlaces));
        const checked = await checkFamilyDraftsRan(
          model,
          [[keptText, ...left.map((n) => `(${n})`)].join('\n')],
          { timeoutMs: familyCheckTimeoutMs },
        );
        if (checked.ran === 'live' && !checked.verdict.hold) salvageReady.set(input, res);
      }
    }
    const salvage = (reply: string): string => {
      const res = salvageReady.get(reply);
      if (res === undefined) return reply;
      // the screen's own cause on the whole reply in family mode; `age_restricted` where the
      // ages are only unconfirmed (as the place_dropped row)
      const cause = safety.isFamilyMode(r.group, r.members, r.now)
        ? (screenProse(stripPlaceMarkers(reply)).cause ?? 'minor_nightlife')
        : 'age_restricted';
      salvaged = { dropped: Math.max(salvaged?.dropped ?? 0, res.dropped), cause };
      // the places the dropped sentences named are left out like a dropped place (SC-25)
      for (const p of res.names) if (!turnDroppedPlaces.includes(p)) turnDroppedPlaces.push(p);
      return res.text;
    };
    // ---------- end T-364 ----------

    const placeMsgs =
      terminal === undefined &&
      placeTurn &&
      toolCalls.every((n) => WEB_SEARCH_READ_ONLY_TOOLS.has(n)) &&
      !(webTurn && replyWithholdPattern(rawReply) !== undefined)
        ? placeMessagesWithPlaces(
            kinds !== undefined ? salvage(kinds.text) : stripMarkdown(rawReply),
            {
              ...(r.trip !== null ? { city: r.trip.city } : {}),
              maxLines: REPLY_MAX_LINES,
              maxChars: REPLY_MAX_CHARS,
              members: r.members,
              ageRestricted,
              ...(kinds !== undefined ? { linkable: kinds.linkable } : {}),
              privateLeak: (t) => laneText.leaks(r.group.groupId, t, 'strict').length > 0,
              ask: placeAsk, // T-276: both member lines on an inherited turn
              ownPlaces, // T-320
              ...(alreadyDone.length > 0
                ? { skipPlace: (p: string) => isAlreadyDone(p, alreadyDone) }
                : {}),
              ...(webTurn && (webFailed || (webFinished && webDegraded(webDone)))
                ? { note: COULDNT_CHECK_LIVE_TEXT }
                : {}),
              // T-254: a directions link in place of the search link, after every place check
              ...(directionsTurn
                ? {
                    buildLink: directionsLinkFor({
                      ...(r.trip !== null ? { city: r.trip.city } : {}),
                      stays: lodgingOf(r),
                      reply: rawReply,
                      memberNames: r.members.map((m) => m.displayName), // T-254 r3
                    }),
                  }
                : {}),
            },
          )
        : undefined;
    const placeTexts = placeMsgs?.map((m) => m.text);

    // T-243: a tickets answer is built by code: one message per verified seller, each
    // ending in a link from this turn's own results; a price only when the linked page states it.
    const ticketAnswer =
      ticketsTurn &&
      terminal === undefined &&
      toolCalls.every((n) => WEB_SEARCH_READ_ONLY_TOOLS.has(n)) &&
      replyWithholdPattern(rawReply) === undefined
        ? ticketsNoSearch || webFailed || (webFinished && webDegraded(webDone))
          ? ({ kind: 'none', messages: [TICKETS_CANT_CHECK_TEXT] } as const)
          : ticketMessages(rawReply, {
              sources: webSeen,
              ageRestricted,
              ask: text,
              injectedHosts: webInjected,
            })
        : undefined;
    /** T-243: tickets drafts the screen must read as nightlife (an age-restricted group). */
    const ticketHeldIds = new Set<string>();
    /** T-243 r3 (S5): per seller draft, its linked page's title and cited text (never sent). */
    const ticketPageText = new Map<string, string>();

    /** T-294: the reply was only an opener once its places were dropped by kind. */
    let openerDropped = false;
    /**
     * A reply that is not split: every marker out (T-247), a nightlife name
     * never put back in an age-restricted group, and (T-238 r2 flaw 5) no
     * place the member said they already did, by marker or by name.
     */
    const notSplitText = (given: string): string => {
      const ageRule = placeNameRestore(ageRestricted, ownPlaces);
      // T-240 (§2.7.1 E): a place marked with a restricted kind never goes out
      const screened = ageRestricted
        ? screenPlaceKinds(given, { ...dropCtx, ownPlaces })
        : undefined;
      if ((screened?.dropped ?? 0) > 0) placesDropped = true;
      // the same reply may be screened twice (the split, then this): counted once
      placesDroppedCount = Math.max(placesDroppedCount, screened?.dropped ?? 0);
      proseRemovedCount = Math.max(proseRemovedCount, screened?.proseRemoved ?? 0); // SC-25
      for (const p of screened?.droppedPlaces ?? [])
        if (!turnDroppedPlaces.includes(p)) turnDroppedPlaces.push(p);
      // T-294: every place dropped by kind and only an opener left ("for the two of
      // you:"): it never goes out alone, the held-reply fallback answers instead.
      // Prose that is left ("about 15 min by taxi.") still goes, as before.
      if (
        screened !== undefined &&
        screened.dropped > 0 &&
        !screened.text.split('\n').some((l) => markerPlaces(l).length > 0) &&
        openerOnly(stripPlaceMarkers(screened.text, ageRule))
      ) {
        openerDropped = true;
        return '';
      }
      const reply = screened !== undefined ? salvage(screened.text) : given; // T-364
      if (alreadyDone.length === 0) {
        const out = stripPlaceMarkers(reply, ageRule);
        // T-278 #4: the age rule left nothing of a reply that had words
        if (ageRestricted && out.trim().length === 0 && given.trim().length > 0)
          placesDropped = true;
        return out;
      }
      const kept = stripPlaceMarkers(
        dropDonePlaces(reply, alreadyDone),
        (name, line) =>
          !isAlreadyDone(name, alreadyDone) && (ageRule === undefined || ageRule(name, line)),
      );
      return kept.trim().length === 0 && reply.trim().length > 0 ? ALL_PLACES_DONE_TEXT : kept;
    };

    /** T-240: a routed adults-only answer goes to the asker's DM, never the group. */
    const draftOf = (t: string): OutboundMessage =>
      routed ? { ...message(r, t), to: { kind: 'member', memberId: me.memberId } } : message(r, t);
    const drafts: Outbound[] = [];
    /** T-240 r2 #2: drafts the model wrote (place lines, the reply text). */
    const modelDraftIds = new Set<string>();
    /**
     * SC-20 (§2.7.1 I): the place a model draft is about, as the model marked
     * it (name, area, kind). The marker is gone from the text, so the meaning
     * check reads it beside the draft, inside the same untrusted block.
     */
    const placeNotes = new Map<string, string>();
    /**
     * T-314 item 6: the place messages, whose last line may be a maps link code built from
     * the kept marker (never the model's: `placeMessages` cuts every model-written link).
     */
    const placeDraftIds = new Set<string>();
    /**
     * T-305 (safety review #2): code lines that carry the model's input back
     * (the `remember` echo, "noted: you love …", and a tool's text standing in
     * for an empty reply). In a group whose ages are unconfirmed they are read
     * by the keyword screen as model-written, as family mode reads every line.
     */
    const toolEchoIds = new Set<string>();
    /** SC-61: the model's own reply text (the not-split draft), for the ledger-claim check. */
    let modelTextId: string | undefined;
    let note = 'model:text';
    if (terminal !== undefined) {
      note = `tool:${terminal.name}:${String((terminal.value as Record<string, unknown>)['kind'])}`;
      const rendered = await renderTerminal(r, terminal.value, me, event.messageId, before);
      if (terminal.name === 'remember') for (const d of rendered) toolEchoIds.add(d.id); // T-305
      drafts.push(...rendered);
    } else if (ticketAnswer !== undefined) {
      // T-243: each message on its own through the whole send path
      note = ticketsNoSearch ? 'tickets:no_search' : `model:tickets:${ticketAnswer.kind}`;
      for (const [i, t] of ticketAnswer.messages.entries()) {
        const draft = draftOf(t);
        // T-243 r3 (S5): the linked page's own words go to the family check with the line
        if (ticketAnswer.kind === 'sellers') {
          const page = ticketAnswer.sellers[i]?.pageText ?? '';
          if (page.length > 0) ticketPageText.set(draft.id, page);
        }
        if (draft.to.kind === 'group') modelReplyIds.add(draft.id);
        if (!ticketsNoSearch) webReplyIds.add(draft.id);
        // T-277: seller lines carry the model's seller pick and the search's page paths, so
        // they take the family check like model text; the fixed no-search line does not
        if (!ticketsNoSearch) modelDraftIds.add(draft.id);
        if (ticketAnswer.kind === 'held') ticketHeldIds.add(draft.id);
        drafts.push(draft);
      }
    } else if (placeMsgs !== undefined) {
      note = 'model:places';
      for (const m of placeMsgs) {
        const draft = draftOf(m.text);
        if (m.place !== undefined)
          placeNotes.set(draft.id, `the place: ${kinds?.original(m.place) ?? m.place}`);
        placeDraftIds.add(draft.id); // T-314 item 6
        // T-213: each is model-written, held to the strict private-wording check.
        if (draft.to.kind === 'group') modelReplyIds.add(draft.id);
        if (webTurn) webReplyIds.add(draft.id);
        modelDraftIds.add(draft.id);
        drafts.push(draft);
      }
    } else {
      // T-227 r2 #5: the offline not-sure line asks for "the thing you want
      // booked"; with bookings off it never mentions booking.
      // T-237: a marker the place split did not take is never shown.
      let text = clampReply(
        stripMarkdown(
          !bookingsOn && modelText.trim() === OFFLINE_NOT_SURE_TEXT
            ? OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT
            : notSplitText(modelText),
        ),
      );
      const lastTool = results.at(-1);
      // T-215 (D-053): in the group lane the tab is always the code-rendered
      // settle_up card. A live model that read get_balances and typed the
      // transfers itself got them wrong and lost debtors to the 4-line cap.
      // The model picks the view (`settle` or `tab`); code renders it.
      const tabReads = results.filter(
        (x) => x.name === 'get_balances' && !(isRecord(x.value) && 'error' in x.value),
      );
      const settleView = tabReads.some((x) => isRecord(x.input) && x.input['view'] === 'settle');
      // T-294: an opener left alone once its places were dropped counts as the model
      // having said something (as on main): a balances read still gets the code-rendered
      // tab or position, but none of the empty-reply branches (the final settle, a
      // tool's line, "nothing to add") stands in for it; the held-reply fallback answers
      const said = text.length > 0 || openerDropped;
      if (tabReads.length > 0 && keptOffAsker && r.lane === 'group' && r.trip !== null) {
        // T-711: a minor's or an age-refused asker's balances read is their own line, as
        // `balanceTurn(…, 'mine')`, never the group's settle or running card
        text = mineBalanceText(r, me, event);
        note = 'tool:get_balances:mine';
      } else if (
        tabReads.length > 0 &&
        (said || settleView) &&
        r.lane === 'group' &&
        r.trip !== null
      ) {
        const rctx = {
          groupId: r.group.groupId,
          members: r.members,
          timeZone: r.trip.timeZone,
          now: r.now,
          ids,
        };
        if (settleView) {
          // Squaring up now: the final card, then one DM per payer (T-166).
          drafts.push(...(await settleFlow.finalSettle({ ctx: toolCtx, rctx, trip: r.trip })));
          note = 'tool:get_balances:settle_up';
        } else {
          // Where things stand: the running tab with the total (read-only, no DMs).
          drafts.push(...renderSettleUpFor(toolCtx, 'running', rctx, { showTotal: true }));
          note = 'tool:get_balances:tab';
        }
        text = '';
      } else if (
        !said &&
        lastTool?.name === 'get_balances' &&
        r.lane === 'group' &&
        r.trip !== null &&
        !(isRecord(lastTool.value) && 'error' in lastTool.value)
      ) {
        // "@trav settle now" (VOICE §4.6): the tab goes out as the settle_up
        // card (10-line limit), not as a 4-line reply.
        // T-166: the card, then one DM per payer on how to pay.
        const rctx = {
          groupId: r.group.groupId,
          members: r.members,
          timeZone: r.trip.timeZone,
          now: r.now,
          ids,
        };
        drafts.push(...(await settleFlow.finalSettle({ ctx: toolCtx, rctx, trip: r.trip })));
        note = 'tool:get_balances:settle_up';
        text = '';
      } else if (
        r.lane === 'dm' &&
        r.trip !== null &&
        ((!said &&
          lastTool?.name === 'get_balances' &&
          !(isRecord(lastTool.value) && 'error' in lastTool.value)) ||
          (said && tabReads.length > 0))
      ) {
        // A DM is personal (T-101): the asker's own position, the same line
        // the rules path renders, never the group's transfer list.
        text = myPositionText({
          balances: balancesFor(toolCtx),
          me,
          members: stores.group.members.listByGroup(r.group.groupId),
          meIsMinor: safety.isMinor(me, r.now),
          // T-653: the asker's own transfers only, as on the rules path
          ageRefused:
            !safety.isMinor(me, r.now) &&
            ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined,
          groupListHint: true,
          lane: 'dm',
        });
        note = 'tool:get_balances:mine';
      } else if (openerDropped) {
        note = 'model:places_dropped'; // T-294: the held-reply fallback answers below
      } else if (text.length === 0) {
        const fallback = [...results]
          .reverse()
          .map((x) => resultText(x.value))
          .find((t) => t !== undefined);
        text = fallback ?? (results.length > 0 ? NOTHING_TO_ADD_TEXT : '');
        note = fallback !== undefined ? 'tool:text' : 'model:empty';
      }
      // T-599: a model reply that calls itself a Wrapped or a recap goes as the code line instead
      const posed =
        note === 'model:text'
          ? presentsAsRecap(text, r.trip === null ? [] : [r.trip.city, r.trip.name])
          : undefined;
      if (posed !== undefined) {
        const ans = recapAnswer(posed, { ...r, ...recapAskFacts(r), mayRun: false });
        text = ans.kind === 'line' ? ans.text : WRAPPED_READY_TEXT;
        note = `${ans.note}:model_posed`;
      }
      if (text.length > 0) {
        const draft = draftOf(text);
        // T-213: the model wrote this one; the group send guard holds it to the strict check.
        if (note === 'model:text' && draft.to.kind === 'group') modelReplyIds.add(draft.id);
        if (note === 'model:text') modelDraftIds.add(draft.id);
        if (note === 'model:text') modelTextId = draft.id; // SC-61
        if (note === 'tool:text') toolEchoIds.add(draft.id); // T-305 (safety review #2)
        // SC-20: the places the reply marked (names and kinds), for the meaning check
        if (note === 'model:text') {
          const named = rawReply.split('\n').flatMap((l) => markerPlaces(l).map((p) => p.trim()));
          if (named.length > 0) placeNotes.set(draft.id, `places it names: ${named.join('; ')}`);
        }
        // T-233 r2: marked in later prompts as from a web search
        if (webTurn) webReplyIds.add(draft.id);
        drafts.push(draft);
      }
    }
    // An earlier terminal tool owns the turn; the settings flow's question or
    // answer still goes out after it, so a change never happens unsaid.
    if (settingsOutcome !== undefined) drafts.push(...settingsOutcome.drafts);

    // SC-25 (§2.7.1 E): in an age-restricted group (never a routed or adult's-own-DM answer,
    // where `ageRestricted` is false), a model draft that names a place the age rules dropped,
    // this turn or earlier in the lane's follow-up window, is held; so is every model draft of a
    // turn whose ask names a remembered one ("how far is cielo?" → "about a 5 minute walk").
    // What is left goes; when nothing is, the forced fallback below answers.
    const rememberedPlaces = ageRestricted ? rememberedDroppedPlaces(r, me.memberId) : [];
    // T-311 (item 3): the restricted venues the ask names (listed, a short form, an inventory
    // venue or a bar-shaped name such as "coco bar"); never on a routed adults-only answer
    const askNames = r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
    const askVenues =
      ageRestricted && !routed
        ? askVenueNames(placeAsk, { ownPlaces, memberNames: askNames })
        : { named: false, names: [] as readonly string[] };
    // SC-51 r2 (replaces T-311 item 3, T-314 item 3 and SC-51 r1's topic exception): for
    // `FOLLOW_UP_WINDOW_MS` after an ask held or refused for naming a restricted venue (this
    // lane's, or in a DM the group's), no model-written text goes out, from any member, about
    // anything. Only what code writes goes: turns code answers whole (ledger lines and cards,
    // essentials, ride and fare lines, holidays, settings, approvals, spend lines, the fixed
    // refusals) never reach here or are not model text; tool-written lines of this turn go.
    const windowOpen = ageRestricted && !routed && heldVenueAskRecent(r, me.memberId);
    // a ledger turn in the window: never the model's text and never the venue fallback (below:
    // the ledger's own line or question, else the restate line), in the group and in a DM
    const ledgerInWindow =
      windowOpen && canRequest(r.identity) && isLedgerTurn(r, me, event, text, toolCalls, note);
    // a venue named by its name is held below anyway (and starts a new window)
    const venueFollowUp = windowOpen && askVenues.names.length === 0;
    /** Every place left out of this lane's answers in the window, for the meaning check too. */
    const leftOutPlaces = [
      ...new Set([...turnDroppedPlaces, ...rememberedPlaces, ...askVenues.names]),
    ];
    // T-311: an ask naming a venue the family screen already holds (SC-20: a listed venue or
    // its short form, family mode) is left to that screen; any other venue ask is held here
    const screenHolds =
      askVenues.named &&
      safety.isFamilyMode(r.group, r.members, r.now) &&
      (namesNightlifeVenue(text) ||
        shortVenueFormIn(text, { memberNames: askNames }) !== undefined);
    let heldByName = 0;
    let askNamesOne = false;
    if (ageRestricted && (leftOutPlaces.length > 0 || venueFollowUp)) {
      const forms = droppedNameForms(
        [...turnDroppedPlaces, ...rememberedPlaces, ...(screenHolds ? [] : askVenues.names)],
        dropCtx,
      );
      // T-320: a benign place in the ask ("how far is grace bay club?") is not a remembered bar,
      // unless the bar's own name holds it (a dropped "Grace Bay Club Lounge")
      askNamesOne =
        rememberedPlaces.length > 0 &&
        namesDroppedPlace(
          withoutBenignPlaces(placeAsk, { own: ownPlaces, keep: rememberedPlaces }),
          droppedNameForms(rememberedPlaces, dropCtx),
        );
      // a venue named by its name is held here; a definite generic one ("the casino") only
      // opens the window when something else held or refused it
      const holdAll = askNamesOne || venueFollowUp || (askVenues.names.length > 0 && !screenHolds);
      for (let i = drafts.length - 1; i >= 0; i -= 1) {
        const d = drafts[i]!;
        if (isReaction(d) || !modelDraftIds.has(d.id)) continue;
        // T-314 item 6: a place message is read without the link code built for its kept place
        // ("…/search/Grace+Bay+Club,+Grace+Bay" is not the dropped Grace Bay Bar); the place
        // itself was already read against the dropped names (`screenPlaceKinds`)
        const read = placeDraftIds.has(d.id)
          ? d.text
              .split('\n')
              .filter((l) => !l.startsWith(MAPS_SEARCH_BASE) && !l.startsWith(MAPS_DIRECTIONS_BASE))
              .join('\n')
          : d.text;
        if (!holdAll && !namesDroppedPlace(read, forms)) continue;
        drafts.splice(i, 1);
        heldByName += 1;
      }
      if (heldByName > 0) placesDropped = true;
    }
    // SC-51 r1/r2: a ledger turn in the window whose model text was held and that left no
    // code-written line (nothing logged by a tool): in the group the expense reader takes the
    // message (it logs, or asks its own one question and keeps it open for the answer); else one
    // fixed line to restate it. In a DM the reader never runs (as outside the window: who may
    // log what from a DM is the tool's call), so the restate line. Never the venue fallback.
    if (ledgerInWindow && r.trip !== null && !drafts.some((d) => !isReaction(d))) {
      const res =
        r.lane !== 'group'
          ? undefined
          : await chatExpenses.handle(
              {
                group: r.group,
                members: r.members,
                trip: r.trip,
                me,
                messageId: event.messageId,
                text,
                at: event.receivedAt,
              },
              { answerOnly: false, reader: 'parser' },
            );
      if (res !== undefined && res.drafts.length > 0) {
        drafts.push(...res.drafts);
        note = res.note;
      } else if (r.lane === 'group' || firstInWindow(restateSentIn, r, me.memberId)) {
        drafts.push(message(r, LEDGER_RESTATE_TEXT));
        note = 'ledger:restate';
      } else {
        // T-443: in a DM the restate line goes once per member per window (a restated line again
        // reaches only the model's tool); after it, the window line (ask again in a bit)
        drafts.push(message(r, windowHoldText(essentialsFor(r.trip.countryCode))));
        note = 'window:hold';
      }
    }
    // SC-61 (T-380's fallback): the model's reply claims a tab change ("done, took it off the
    // tab") in a turn that wrote no `ledger.*` row: never sent. A code line says nothing changed
    // and how to change it; a sender the age rules keep off the ledger gets that refusal.
    // T-492: a place answer's messages (`model:places`) are the model's words too: read together,
    // each without the maps link code built for it, and replaced together by one line.
    const claimIds = new Set<string>(modelTextId !== undefined ? [modelTextId] : placeDraftIds);
    const claimAt = drafts.findIndex((d) => claimIds.has(d.id) && !isReaction(d));
    if (claimAt >= 0 && r.trip !== null) {
      const claimedDrafts = drafts.filter(
        (d): d is OutboundMessage => claimIds.has(d.id) && !isReaction(d),
      );
      const first = drafts[claimAt] as OutboundMessage;
      /** The model's words as one reply (a place message without its link line). */
      const claimed = {
        id: first.id,
        to: first.to,
        text: claimedDrafts
          .map((d) =>
            placeDraftIds.has(d.id)
              ? d.text
                  .split('\n')
                  .filter(
                    (l) => !l.startsWith(MAPS_SEARCH_BASE) && !l.startsWith(MAPS_DIRECTIONS_BASE),
                  )
                  .join('\n')
              : d.text,
          )
          .join('\n'),
      };
      /** Every claimed draft out, `swap` in at the first one's place. */
      const replaceClaimed = (swap: OutboundMessage): void => {
        for (const d of claimedDrafts) {
          modelReplyIds.delete(d.id);
          modelDraftIds.delete(d.id);
          placeNotes.delete(d.id);
          webReplyIds.delete(d.id);
          placeDraftIds.delete(d.id);
        }
        const kept = drafts.filter((d) => !claimIds.has(d.id) || isReaction(d));
        const at = drafts
          .slice(0, claimAt)
          .filter((d) => !claimIds.has(d.id) || isReaction(d)).length;
        kept.splice(at, 0, swap);
        drafts.splice(0, drafts.length, ...kept);
      };
      const wrote = stores.group.audit
        .listByGroup(r.group.groupId)
        .some((e) => !before.has(e.id) && e.type.startsWith('ledger.'));
      const logged = stores.group.expenses
        .listByTrip(r.trip.tripId)
        .filter((e) => e.status === 'logged');
      // review r3 (safety): a status question that reached the model (a quote-reply skips
      // step 5c) never gets the model's word on it: the ledger line, or the asker's balance.
      const allExp = stores.group.expenses.listByTrip(r.trip.tripId, { includeUndone: true });
      const statusAsk = wrote
        ? undefined
        : // T-491: or one clause of several ("did you take the taxi off? also any good clubs?")
          parseExpenseStatusClause(
            text,
            allExp,
            r.members.map((m) => m.displayName.toLowerCase()),
            event.replyToMessageId !== undefined,
          );
      if (statusAsk !== undefined) {
        const ageNo = ledgerAgeRefusal(r.group, r.members, me, r.now);
        const keptOff = safety.isMinor(me, r.now) || ageNo !== undefined;
        // review r3 (B, C): "it" in a quote-reply is what the quote is. A logged line: that
        // expense's status. Anything else (a card, a question): an allow-list. A minor or an
        // age-refused asker never gets the model's text; an adult gets it only for a plain no
        // that no claim reader fires on, else the plain unchanged-tab line.
        const quotedId = statusAsk.subject === undefined ? event.replyToMessageId : undefined;
        // T-491: "it" in one clause of several, quoting nothing: nothing tells which, and the
        // other clause went to the model, so the allow-list below (never "say its name…")
        const unbound =
          statusAsk.clause && statusAsk.subject === undefined && quotedId === undefined;
        const quotedRef = quotedId === undefined ? undefined : cards.get(quotedId);
        const quotedLine =
          quotedRef?.card.type === 'expense_confirm' &&
          (quotedRef.card.status === 'logged' || quotedRef.card.status === 'undone')
            ? quotedRef.card
            : undefined;
        const quotedExpenses =
          quotedLine === undefined
            ? []
            : ((quotedLine.digestItems ?? []).length > 0
                ? (quotedLine.digestItems ?? []).map((d) => d.expenseId)
                : [quotedLine.expenseId]
              )
                .map((id) => stores.group.expenses.get(id))
                .filter((e): e is Expense => e !== undefined);
        const plainNo =
          isPlainNo(claimed.text) &&
          !claimsOwnDoing(claimed.text, logged, true) &&
          !claimsState(claimed.text, logged) &&
          !claimsPaymentState(claimed.text, logged);
        const line: ExpenseStatusLine | undefined =
          quotedId === undefined && !unbound
            ? keptOff
              ? { text: mineBalanceText(r, me, event) }
              : statusLineFor(r, statusAsk, allExp)
            : quotedExpenses.length > 0
              ? keptOff
                ? { text: mineBalanceText(r, me, event) }
                : quotedExpenseStatusLine(statusAsk.mode, quotedExpenses, r.members)
              : keptOff
                ? { text: ageNo?.text ?? mineBalanceText(r, me, event) }
                : plainNo
                  ? undefined
                  : { text: TAB_UNCHANGED_PLAIN_TEXT };
        if (line !== undefined) {
          const swap: OutboundMessage = {
            ...recordMessage(r, line.text, line.echoes, claimed.id, line.neutral),
            to: claimed.to,
          };
          replaceClaimed(swap);
          note =
            (quotedId !== undefined || unbound) && quotedExpenses.length === 0
              ? 'ledger:claim_withheld:status'
              : keptOff
                ? 'balances:mine'
                : `ledger:status:${statusAsk.mode}`;
        }
      }
      // T-586: "did that work?" right after a change (the turn before wrote it): that change, read
      // from the ledger, never the model's word and never "i didn't change the tab"
      // review r2: never in a DM (DM inbounds are not in `recent`, so the turn-before gate can't
      // be read there); the model reply goes through the claim check as on main
      const check =
        r.lane === 'dm' ||
        wrote ||
        statusAsk !== undefined ||
        event.replyToMessageId !== undefined ||
        !isChangeCheckAsk(text)
          ? undefined
          : ((c) => {
              // review r1 (2): only a change the turn just before made (its row at or after the
              // lane's previous inbound message), never an older one ("delete the taxi" → "no" →
              // "did that work?" is not about the dinner logged before)
              if (c === undefined) return undefined;
              const prev = (recent.get(laneKey(r.group.groupId, r.lane, null)) ?? [])
                .filter((m) => !m.fromTrav && m.messageId !== event.messageId)
                .at(-1);
              return prev === undefined || parseIso(c.at ?? r.now) >= parseIso(prev.at)
                ? c
                : undefined;
            })(recentChange(r));
      if (check !== undefined) {
        const keptOff =
          safety.isMinor(me, r.now) ||
          ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined;
        const line: ExpenseStatusLine = keptOff
          ? { text: mineBalanceText(r, me, event) }
          : changeCheckLine(check, r.members);
        replaceClaimed({
          ...recordMessage(r, line.text, line.echoes, claimed.id, line.neutral),
          to: claimed.to,
        });
        note = keptOff ? 'balances:mine' : 'ledger:status:check';
      }
      // T-716: a DM "did that work?" from a minor or an age-refused asker is their own line, as
      // in the group, never the model's reply (an adult's DM stays the model's, review r2)
      const dmKeptOffCheck =
        r.lane === 'dm' &&
        !wrote &&
        statusAsk === undefined &&
        event.replyToMessageId === undefined &&
        isChangeCheckAsk(text) &&
        (safety.isMinor(me, r.now) ||
          ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined);
      if (dmKeptOffCheck) {
        replaceClaimed({
          ...recordMessage(r, mineBalanceText(r, me, event), undefined, claimed.id),
          to: claimed.to,
        });
        note = 'balances:mine';
      }
      const otherToolChanged = results.some(
        (x) => STATE_TOOLS.has(x.name) && !(isRecord(x.value) && 'error' in x.value),
      );
      const kind =
        wrote || statusAsk !== undefined || check !== undefined || dmKeptOffCheck
          ? undefined
          : modelTextId === undefined
            ? // T-492 (round 1): a place answer: only a change Trav claims with the tab or a
              // logged expense named, never the payment or state readers
              otherToolChanged
              ? undefined
              : placeReplyClaims(
                  claimed.text,
                  text,
                  logged,
                  r.members.map((m) => m.displayName),
                )
            : claimsLedgerChange({
                reply: claimed.text,
                ask: text,
                logged,
                otherToolChanged,
                memberNames: r.members.map((m) => m.displayName), // SC-70
                // round 2 (M4): a lone 👍 back to a minor or an age-refused asker counts
                keptOff:
                  safety.isMinor(me, r.now) ||
                  ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined,
                // T-719: "did mom pay 40 for 4 people?" names a logged payer, not an expense
                payerNames: loggedPayerNames(logged, r.members),
              });
      if (kind !== undefined) {
        // a new expense is anyone's to log (the restate line); changes keep the age rule.
        // SC-61 r3: an ask that asked nothing of the tab gets the plain line at any age.
        const ageNo =
          kind === 'add' || kind === 'other'
            ? undefined
            : ledgerAgeRefusal(r.group, r.members, me, r.now);
        // SC-82: a delete, clear or take-off of a name not on the tab: "i can't find the cocktails…"
        const missing =
          ageNo !== undefined || kind === 'add'
            ? undefined
            : missingChangeTarget(
                text,
                logged,
                r.members.map((m) => m.displayName),
              );
        const line =
          ageNo !== undefined
            ? { text: ageNo.text }
            : kind === 'add'
              ? { text: LEDGER_RESTATE_TEXT }
              : missing !== undefined
                ? expenseStatusLine({ mode: 'off', subject: missing }, allExp, r.members)
                : tabUnchangedLine(
                    kind,
                    text,
                    logged,
                    r.lane === 'dm' ? 'dm' : 'group',
                    ledger.isFamilyPot(r.trip),
                    r.members.map((m) => m.displayName),
                  );
        const swap: OutboundMessage = {
          ...recordMessage(r, line.text, line.echoes, claimed.id, line.neutral),
          to: claimed.to,
        };
        replaceClaimed(swap);
        note = ageNo !== undefined ? `correction:${ageNo.cause}` : `ledger:claim_withheld:${kind}`;
      }
    }
    // T-311 (item 3): a venue ask held or refused starts (or restarts) the lane's window and
    // remembers the names like a dropped place. SC-51 r2: only a new venue ask does; a follow-up
    // held in the window neither restarts nor extends it, and nothing ends it early.
    if (ageRestricted && !routed && (askVenues.names.length > 0 || screenHolds || askNamesOne))
      noteHeldVenueAsk(r, me.memberId, askVenues.names);
    const leftOutNote =
      leftOutPlaces.length > 0
        ? `left out for this group: ${leftOutPlaces.slice(0, 6).join('; ')}`
        : undefined;
    /** T-364: what the salvage left out, for the meaning check (no words of it). */
    const salvageNote =
      salvaged === undefined
        ? undefined
        : `left out for this group: ${salvaged.dropped === 1 ? 'a sentence' : `${salvaged.dropped} sentences`} about drinks`;

    // T-237 (VOICE §3.7): the place messages are the one other sanctioned
    // multi-message turn. Each goes through the whole send path on its own,
    // in order (screen, private-wording guard, voice lint, pacing, audit).
    // T-240 (D-070, F11): `explicitAdultRequest` is set here only, from
    // `adultsOnlyAsk` on the raw message, and only on a draft addressed to
    // the asker's own DM (a confirmed adult). The screen still runs in full.
    const adultOptions =
      adults === undefined
        ? undefined
        : (o: Outbound) =>
            !isReaction(o) && o.to.kind === 'member' && o.to.memberId === me.memberId
              ? { explicitAdultRequest: true, audience: adults.audience }
              : undefined;
    // T-240 r2 #2: in family mode a model-written line that offers a drink
    // by shape ("a cold one", "a round on dad", "the real ones for the
    // adults", "cold coronas") is tagged `alcohol` for the screen, so it is
    // held like a tagged word (the family answer goes instead). A routed
    // answer in the asker's own DM still passes (explicit, adults only).
    const familyGroup = safety.isFamilyMode(r.group, r.members, r.now);
    // T-305: a group whose ages are unconfirmed is screened the same way
    const shapeScreened = familyGroup || ageUnconfirmedOnly(r);
    const shapeNames = r.members.flatMap((m) => [
      m.displayName,
      m.displayName.split(/\s+/u)[0] ?? '',
      ...(m.nameAliases ?? []),
    ]);
    const echoScreened = ageUnconfirmedOnly(r); // T-305 (safety review #2)
    const turnSendOptions = (o: Outbound): OutboundSendOptions | undefined => {
      const own = adultOptions?.(o);
      const base: OutboundSendOptions | undefined =
        echoScreened && !isReaction(o) && toolEchoIds.has(o.id)
          ? { ...(own ?? {}), modelWritten: true }
          : own;
      if (!shapeScreened || isReaction(o) || !modelDraftIds.has(o.id)) return base; // T-305
      // T-240 r2 #2, T-278 r2, T-320 r2 #1, T-324 (`modelProseTags`)
      const proseTags = modelProseTags(o.text, shapeNames);
      if (proseTags !== undefined) return { ...(base ?? {}), contentTags: proseTags };
      // SC-20: the member's ask named a listed nightlife venue ("how far is danny buoys from
      // the hotel?"): whatever the model wrote back is about that venue, named or not ("about a
      // 10 minute walk, easy with the kids"), so it is held and the family answer goes instead.
      // Never on a routed adults-only answer (its own DM, explicit and adults only).
      if (
        !routed &&
        (namesNightlifeVenue(text) ||
          shortVenueFormIn(text, { memberNames: shapeNames }) !== undefined) // T-324
      )
        return { ...(base ?? {}), contentTags: ['nightlife'] };
      return base;
    };
    // T-243 (§2.7.1 D2): a nightlife tickets answer in an age-restricted group is held;
    // r2: the tag is added to whatever the turn's own options are, never instead of them
    const sendOptions = (o: Outbound): OutboundSendOptions | undefined => {
      const opts = turnSendOptions(o);
      if (!ticketHeldIds.has(o.id)) return opts;
      return { ...(opts ?? {}), contentTags: [...(opts?.contentTags ?? []), 'nightlife'] };
    };
    // T-277 (D-074): the second, meaning-level layer. In a family-mode group
    // every model-written draft of this turn that the first layer passed and
    // that the group or a DM reader who is not a confirmed adult would see
    // (never a routed adults-only answer in the asker's DM) goes to ONE
    // fast-model check together; a hold on the set holds each of them.
    const checkedOptions = await familyChecked(
      r,
      drafts,
      (o) => !routed && modelDraftIds.has(o.id),
      sendOptions,
      (o) => {
        // T-243 r3 (S5): a seller line's linked page; SC-20: a place line's marked place
        const page = ticketPageText.get(o.id);
        const own = page !== undefined ? `the linked page: ${page}` : placeNotes.get(o.id);
        // SC-25: every model draft of the reply (and a follow-up's in the window) also says
        // what was left out, so the check knows what "it" or "there" is
        // T-364: a salvaged reply's drafts also say that a sentence was left out
        return [
          own,
          modelDraftIds.has(o.id) ? leftOutNote : undefined,
          modelDraftIds.has(o.id) ? salvageNote : undefined,
        ].filter((n): n is string => n !== undefined);
      },
    );
    // T-560/T-575 (round 1): every check above and the send path's screen read the model's own
    // words; `tidyModelVoice` is the send path's last change to a model draft (`outbound/send.ts`)
    const sendModelOptions = (o: Outbound): OutboundSendOptions | undefined =>
      !isReaction(o) && modelDraftIds.has(o.id)
        ? { ...(checkedOptions?.(o) ?? {}), tidyModelVoice: true }
        : checkedOptions?.(o);
    const sent: Outbound[] = [];
    if ((placeTexts !== undefined || ticketAnswer !== undefined) && terminal === undefined) {
      for (const d of drafts) sent.push(...(await send(r, [d], sendModelOptions)));
    } else {
      sent.push(...(await send(r, drafts, sendModelOptions)));
    }
    // T-240: in family mode, a reply the all-ages screen held back is never
    // silence: one code-written line says what works. In a DM, the all-ages
    // DM line; in the group (r2 #7: a minor's ask, an adult's ask that was
    // not routed), the family answer, chosen by who asked. Never for a routed
    // turn: `adultRoutedTurn` answers the group itself. T-277: a meaning-check
    // hold is an all-ages hold (`minor_meaning_check`).
    // T-278 #4: a family-mode turn whose places were all dropped by kind (or
    // whose reply the age rule emptied) is never silence either: "@trav how
    // far is razzmatazz?" gets the family answer, not nothing.
    // SC-20 r2: an unconfirmed-age group too (ageRestricted), not only family mode
    const droppedWhole = placesDropped && (familyGroup || ageRestricted); // T-294
    // SC-20: a place dropped whole for its kind or name leaves a row (ids and a count only)
    // SC-25: with the lines removed for naming a dropped place (`proseLines`) and the drafts
    // held for it (`heldDrafts`); counts only. A follow-up held for a remembered place alone
    // writes the same row with `places: 0` and detail `dropped_place_named`.
    if ((placesDroppedCount > 0 || heldByName > 0) && ageRestricted)
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: r.lane === 'dm' ? 'owner' : 'group',
        ...(r.lane === 'dm' ? { ownerId: me.memberId } : {}),
        payload: {
          cause: familyGroup ? 'minor_nightlife' : 'age_restricted',
          detail: placesDroppedCount > 0 ? 'place_dropped' : 'dropped_place_named',
          places: placesDroppedCount,
          proseLines: proseRemovedCount,
          heldDrafts: heldByName,
          messageId: event.messageId,
        },
      });
    // T-364: a salvaged reply leaves a row: how many sentences were dropped, never their words
    if (salvaged !== undefined)
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: r.lane === 'dm' ? 'owner' : 'group',
        ...(r.lane === 'dm' ? { ownerId: me.memberId } : {}),
        payload: {
          cause: salvaged.cause,
          detail: 'sentence_dropped',
          sentences: salvaged.dropped,
          messageId: event.messageId,
        },
      });
    // SC-25: this turn's dropped places are remembered for the lane's follow-up window
    if (ageRestricted) rememberDroppedPlaces(r, me.memberId, turnDroppedPlaces);
    // SC-51 r2 / SC-60 (b) / SC-63 / T-442 (r1 #2): in the window, what goes when no code path
    // answered (nothing was sent above and it is no ledger turn). Never model text, and never
    // silence for an addressed line (named to Trav, a quote-reply to Trav, any DM line) that is
    // not a plain acknowledgement. In order, on the member's own words (quoted lines removed):
    //  (i) the essentials number-first line already went: nothing follows it; an urgent line
    //      (`windowUrgent`: `urgentAsk`, SC-51's words, SC-60's fever/fell/not back/blood…):
    //      the number line;
    //  (ii) a plain acknowledgement ("thanks!", "ok cool", "lol", emoji only; a positive list):
    //      no reply;
    //  (iii) it names a member, a child or family word, or a pronoun with a state ("she isn't…"),
    //      or asks for an essentials kind (pharmacy, dentist, vet, police…), and is not plainly
    //      a venue ask: the window line, never the venue fallback;
    //  (iv) about going out, or back at the held place ("can i get in?", "is it open late",
    //      "directions to coco"): the window's venue fallback, as before;
    //  (v) anything else ("what's for breakfast?", "will it rain?"): the window line.
    // The window line (`windowHoldText`) goes in full the first time per member per window in
    // the group; later addressed lines there get its short form (`windowHoldAgainText`), which
    // still carries the number. A DM gets the full line every time. An unaddressed line with no
    // ask in it (`noAskIn`) stays quiet, and an unaddressed repeat stays quiet.
    const windowAnswer = venueFollowUp && !ledgerInWindow && !routed && sent.length === 0;
    const addressedHere =
      r.lane === 'dm' ||
      reason === 'at_mention' ||
      reason === 'leading_name' ||
      reason === 'reply_to_trav' ||
      reason === 'dm_lane';
    const urgentNames = r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
    let windowSaid: 'quiet' | 'fallback' | 'done' | undefined;
    if (windowAnswer) {
      const country = r.trip === null ? undefined : essentialsFor(r.trip.countryCode);
      const own = splitQuoted(text).remainder;
      const heldNamed = askNamesOne || namesHeldPlace(own, rememberedPlaces);
      const nightOrDrink = nightlifeOrDrinkAsk(own, ownStaysOf(r));
      const plainlyVenue = heldNamed || nightOrDrink || plainVenueAsk(own);
      // T-511: an all-ages plan ask naming the family is not about the held place
      const familyPlan = allAgesPlanAsk(own) && !heldNamed && !nightOrDrink;
      // T-507: named to Trav by its words ("@trav …", "trav, …"), not only by the lane or a reply
      const namedHere =
        reason === 'at_mention' || reason === 'leading_name' || addressedText(event, own);
      if (urgentFirstSent.has(event)) windowSaid = 'quiet';
      else if (
        windowUrgent(own, urgentNames, { adultsOnly: adultsOnlyGroup(r) }) &&
        country !== undefined
      ) {
        const line = urgentLine(country) ?? essentialsLine({ topic: 'emergency' }, country);
        sent.push(...(await send(r, [message(r, line, URGENT_LINE)])));
        note = 'essentials:urgent_window';
        noteUrgent(r, me);
        windowSaid = 'done';
      }
      // T-507: "never mind", "false alarm", "kit is fine btw", "we're heading back": no reply
      else if (plainAck(own) || allClear(own, urgentNames)) windowSaid = 'quiet';
      else if (!addressedHere && noAskIn(own)) windowSaid = 'quiet';
      // T-507: a plain statement addressed only because it is a DM or a reply to Trav ("kit says
      // hi"): silence in the group, the short window line at most once per window in a DM
      else if (!namedHere && plainStatement(own, urgentNames)) {
        if (r.lane === 'dm' && firstInWindow(statementSentIn, r, me.memberId)) {
          sent.push(...(await send(r, [message(r, windowHoldAgainText(country))])));
          note = 'window:statement';
        } else note = 'window:statement_quiet';
        windowSaid = 'done';
      } else if (
        familyPlan ||
        (!plainlyVenue &&
          (namesPerson(own, urgentNames) ||
            ESSENTIALS_KIND.test(own) ||
            !windowOutingAsk(own) ||
            // T-494 r1 #2: no venue, place or plan word: never the options line
            !windowVenueWord(own)))
      ) {
        // (iii) and (v): the window line
        if (r.lane !== 'group' || firstInWindow(windowLineSentIn, r, me.memberId)) {
          sent.push(...(await send(r, [message(r, windowHoldText(country))])));
          note = 'window:hold';
        } else if (addressedHere) {
          sent.push(...(await send(r, [message(r, windowHoldAgainText(country))])));
          note = 'window:hold_again';
        } else note = 'window:hold_quiet';
        windowSaid = 'done';
      } else windowSaid = 'fallback';
    }
    if (
      !routed &&
      windowSaid !== 'quiet' &&
      windowSaid !== 'done' &&
      sent.length === 0 &&
      (drafts.length > 0 || droppedWhole || windowSaid === 'fallback')
    )
      sent.push(
        // T-276: on an inherited turn the line fits the joined ask (the member's two lines)
        ...(await heldFallback(
          r,
          me,
          drafts,
          before,
          { kind: 'ask', text: placeAsk },
          // SC-60 (b): an addressed venue follow-up in the window never ends in silence
          droppedWhole || windowSaid === 'fallback',
          // SC-73: no unlock hint in a turn whose number line already went
          urgentFirstSent.has(event),
        )),
      );
    settingsOutcome?.afterSend?.(sent);
    if (terminal !== undefined) noteRosterCheck(r, me, terminal, sent);
    return {
      outbound: sent,
      toolCalls,
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: sources,
      note,
    };
  }

  /**
   * T-213: a tool call from a private thread may not write the member's DM
   * wording into a free-text field the GroupStore keeps verbatim and the
   * group sees (`DM_STORED_TEXT`). Fields that resolve against inventory or
   * the roster (a booking query, a venue, a member name, an enum) are never
   * stored as typed, so "get me razzmatazz tickets" from a DM still books.
   * Thrown as `invalid_argument` so the model can retry with a neutral word.
   */
  function dmWordingCheck(r: Resolved, name: string, input: unknown): void {
    if (r.lane !== 'dm') return;
    const stored = DM_STORED_TEXT[name]?.(input) ?? [];
    const leaked = stored.some((s) => laneText.leaks(r.group.groupId, s).length > 0);
    if (leaked) {
      throw new TravError(
        'invalid_argument',
        "that wording is from this private thread and would show in the group. use a neutral word or two (e.g. 'dinner', 'tickets'), or ask them to say it in the group",
      );
    }
  }

  /**
   * T-213 r2: what a search returns is provider inventory (event names,
   * venues, tiers, listings, flights), public from the start: a DM that
   * names it ("are club tickets refundable?") never makes it private wording.
   * The member's own query is not inventory and is left out.
   */
  function notePublicInventory(r: Resolved, name: string, value: unknown): void {
    if (!SEARCH_TOOLS.has(name) || !isRecord(value) || 'error' in value) return;
    const { query: _q, requestText: _t, ...inventory } = value;
    for (const s of stringLeaves(inventory)) laneText.notePublic(r.group.groupId, s);
  }

  /**
   * T-198: a `propose_booking` that stopped on the "who's in? … 👍 if that's
   * right" check keeps its ask, keyed by the question that actually went out
   * in the group, so the asker's 👍 can carry on (`rosterCheckTurn`).
   */
  function noteRosterCheck(
    r: Resolved,
    me: Member,
    terminal: { readonly name: string; readonly value: unknown; readonly input: unknown },
    sent: readonly Outbound[],
  ): void {
    if (r.lane !== 'group' || terminal.name !== 'propose_booking') return;
    const v = terminal.value;
    if (!isRecord(v) || v['kind'] !== 'clarify') return;
    const res = v as Extract<ProposeResult, { kind: 'clarify' }>;
    const listed = res.confirmable?.attendees ?? [];
    if (listed.length === 0) return;
    const question = sent.find(
      (o): o is OutboundMessage =>
        !isReaction(o) && o.to.kind === 'group' && o.text === res.question,
    );
    if (question === undefined) return;
    let input: ProposeInput;
    try {
      input = parseProposeInput(terminal.input);
    } catch {
      return;
    }
    rosterChecks.save({
      messageId: question.id,
      groupId: r.group.groupId,
      tripId: r.trip?.tripId ?? null,
      askedBy: me.memberId,
      input,
      attendees: [...listed],
      askedAt: r.now,
    });
  }

  /**
   * T-198 (QA-03): the asker's 👍 / 👎 on Trav's "who's in?" check. A 👍
   * re-runs the ask for exactly the people listed, with no auto-buy verdict
   * (so the policy fires C1: an options card or a proposal card that needs
   * its own 👍, never a purchase). A 👎 drops it and asks who's going. A
   * stale check says so. Anyone else's tap is ignored silently (VOICE §6.2).
   * One answer per check: it is taken before anything runs.
   */
  async function rosterCheckTurn(
    r: Resolved,
    check: RosterCheck,
    intent: 'approve' | 'decline',
    messageId: MessageId,
  ): Promise<TurnResult> {
    const me = r.me;
    if (me === null || me.role === 'guest' || r.lane !== 'group')
      return silent('roster_check:not_member');
    if (me.memberId !== check.askedBy) return silent('roster_check:not_asker');
    if (check.groupId !== r.group.groupId) return silent('roster_check:other_group');
    // Taken before anything runs: a concurrent second answer finds nothing (r2 #5).
    if (rosterChecks.take(check.messageId) === undefined) return silent('roster_check:taken');
    const before = snapshotAudit(r.group.groupId);
    const reply = async (text: string, note: string): Promise<TurnResult> => {
      const sent = await send(r, [message(r, text)]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note,
      };
    };
    if (intent === 'decline') return reply(ROSTER_CHECK_DECLINED_TEXT, 'roster_check:declined');
    if (!rosterCheckLive(check, r.now) || (r.trip?.tripId ?? null) !== check.tripId)
      return reply(ROSTER_CHECK_STALE_TEXT, 'roster_check:stale');
    // No `autoBuy`: the verdict only ever comes from the member's own ask (D-044).
    const res = await deps.proposals.propose(confirmedRosterInput(check.input, check.attendees), {
      groupId: r.group.groupId,
      tripId: check.tripId,
      requestedBy: me.memberId,
      sourceMessageId: messageId,
    });
    // The same question again would be the same dead end: say what's blocking instead.
    if (res.kind === 'clarify' && res.confirmable !== undefined)
      return reply(ROSTER_CHECK_STUCK_TEXT, 'roster_check:stuck');
    const sent = await send(r, await renderTerminal(r, res, me, messageId, before));
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `roster_check:${res.kind}`,
    };
  }

  /**
   * T-198 (QA-03): a 👍 (or "yes") on an options card is not a pick. One
   * "which one?" line per card, from a member in the group; a card already
   * picked, or asked about once, gets silence. Nothing is held or booked.
   */
  async function whichOptionTurn(r: Resolved, ref: PendingCardRef): Promise<TurnResult> {
    const me = r.me;
    if (me === null || me.role === 'guest' || r.lane !== 'group' || ref.card.type !== 'options')
      return silent('options:not_member');
    const plan = deps.proposals.ticketChoice(ref.cardId);
    if (plan !== undefined && plan.status === 'picked') return silent('options:already_picked');
    if (ref.card.status !== 'pending') return silent('options:closed');
    if (optionsNudged.has(ref.cardId)) return silent('options:asked_once');
    optionsNudged.add(ref.cardId);
    // How the card itself says to pick (r2 #4): number aliases ⇒ tap or a
    // bare number; none (group flights, T-074) ⇒ "@trav book option N".
    // T-227: with bookings off an options card from before is never picked from.
    const sent = await send(r, [
      message(
        r,
        bookingsOn
          ? whichOptionText(optionsPickStyle(ref.card), ref.card.options.length)
          : BOOKINGS_OFF_TEXT,
      ),
    ]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: [],
      silent: sent.length === 0,
      modelSources: [],
      note: 'options:which_one',
    };
  }

  /**
   * The outbound(s) for a terminal tool result. Everything is one group
   * message, except a policy auto-approval, which the approval handler turns
   * into the receipt card plus the ticket DMs (or the failure line).
   */
  async function renderTerminal(
    r: Resolved,
    value: unknown,
    me: Member,
    messageId: MessageId,
    auditBefore: ReadonlySet<string>,
  ): Promise<readonly Outbound[]> {
    if (!isRecord(value)) return [];
    const kind = value['kind'];
    if (kind === 'auto_approved') {
      const res = value as Extract<ProposeResult, { kind: 'auto_approved' }>;
      return autoApproved(r, res.proposal, messageId, auditBefore);
    }
    const one = renderTerminalMessage(r, value, me);
    return one === undefined ? [] : [one];
  }

  /**
   * Flow 2 step 1 "auto_approve ⇒ skip to 4 with a synthetic complete grant":
   * the handler executes (it is the only caller of the executor, SAFETY §2.1)
   * and renders the result. If the hand-off itself throws, or no handler is
   * wired, the proposal is failed here (`booking.failed{stage:'execute'}`,
   * grant expired, expiry job cancelled) so a re-ask is not told "already
   * waiting for a 👍 above"; the line says "no charge" only when no
   * `booking.completed` was written for it this turn.
   */
  async function autoApproved(
    r: Resolved,
    proposal: BookingProposal,
    messageId: MessageId,
    auditBefore: ReadonlySet<string>,
  ): Promise<readonly Outbound[]> {
    const fail = (code: string): readonly Outbound[] => {
      const bought = auditIdsSince(r.group.groupId, auditBefore).some((id) => {
        const e = stores.group.audit.get(id);
        return e?.type === 'booking.completed' && e.proposalId === proposal.proposalId;
      });
      audit(r, {
        type: 'booking.failed',
        actor: { kind: 'trav', id: 'trav' },
        visibility: 'group',
        proposalId: proposal.proposalId,
        idempotencyKey: proposal.idempotencyKey,
        payload: {
          errorCode: code,
          retriable: true,
          stage: 'execute',
          moneyMoved: bought,
          messageId,
        },
      });
      const current = stores.group.bookings.getProposal(proposal.proposalId);
      if (current !== undefined && current.status === 'pending') {
        // Bought ⇒ the audit log already proves a completed booking: never leave it "pending".
        stores.group.bookings.updateProposal({
          ...current,
          status: bought ? 'completed' : 'failed',
        });
        const grant = stores.group.bookings.getGrantForProposal(proposal.proposalId);
        if (!bought && grant !== undefined && grant.status === 'pending') {
          stores.group.bookings.saveGrant(approval.expireGrant(grant, r.now));
        }
        scheduler.cancel(`proposal_expiry:${proposal.proposalId}`);
      }
      return [message(r, bought ? TURN_FAILED_AFTER_PURCHASE_TEXT : AUTO_APPROVE_FAILED_TEXT)];
    };
    if (deps.approval === undefined) return fail('approval_handler_not_wired');
    try {
      return await deps.approval.handler.autoApproved(proposal.proposalId, messageId);
    } catch (e) {
      return fail(e instanceof TravError ? e.code : 'failed');
    }
  }

  function renderTerminalMessage(
    r: Resolved,
    value: Record<string, unknown>,
    me: Member,
  ): OutboundMessage | undefined {
    const kind = value['kind'];
    if (kind === 'proposal') {
      const res = value as Extract<ProposeResult, { kind: 'proposal' }>;
      const requiredOthers = res.decision.requiredApprovers.filter((id) => id !== me.memberId);
      const mentions = res.decision.requiredApprovers.includes(me.memberId) ? [] : requiredOthers;
      const expiresAt = res.decision.expiresAt ?? res.proposal.holdExpiresAt;
      if (expiresAt !== undefined) {
        scheduler.schedule({
          jobId: `proposal_expiry:${res.proposal.proposalId}`,
          groupId: r.group.groupId,
          tripId: res.proposal.tripId,
          kind: 'proposal_expiry',
          runAt: expiresAt,
          payload: { proposalId: res.proposal.proposalId },
        });
      }
      return message(
        r,
        res.text,
        {
          card: res.card,
          actions: PROPOSAL_ACTIONS,
          ...(mentions.length > 0 ? { mentions } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        },
        res.messageId,
      );
    }
    if (kind === 'clarify') {
      const q = typeof value['question'] === 'string' ? value['question'] : "who's in?";
      // T-290: the log_expense tool's question names the expense (a ledger record).
      // SC-28: with no echoes (the model's own description), only its neutral form is trusted
      const neutral =
        typeof value['recordNeutral'] === 'string' ? value['recordNeutral'] : undefined;
      return recordMessage(r, q, recordEchoesOf(value), undefined, neutral);
    }
    if (kind === 'already_logged') {
      const text = resultText(value);
      const neutral =
        isRecord(value) && typeof value['recordNeutral'] === 'string'
          ? value['recordNeutral']
          : undefined;
      return text === undefined
        ? undefined
        : recordMessage(r, text, recordEchoesOf(value), undefined, neutral);
    }
    if (kind === 'logged') {
      const text = resultText(value) ?? 'logged';
      const card = resultCard(value);
      return message(r, text, { ...(card !== undefined ? { card } : {}), actions: UNDO_ACTION });
    }
    if (kind === 'ticket_options') {
      // T-168 (b): 2-4 ticket options; a pick re-proposes through the policy.
      const res = value as Extract<ProposeResult, { kind: 'ticket_options' }>;
      return message(r, res.text, { card: res.card });
    }
    if (kind === 'flight_options') {
      // The ranked group flights (T-074): picked by "book option N", which
      // goes through propose_booking and the approval policy like any booking.
      const text = resultText(value);
      const card = resultCard(value);
      if (text === undefined) return undefined;
      return message(r, text, card !== undefined && card.type === 'options' ? { card } : {});
    }
    const text = resultText(value);
    return text === undefined ? undefined : message(r, text);
  }

  // ---------- messages ----------

  async function handleMessage(r: Resolved, event: InboundMessage): Promise<TurnResult> {
    const me = r.me;
    // T-229 r2 (D-065): the late photos of a message whose words were already
    // handled. Only a member's receipt photo is read (step 4a); everything
    // else about it stays silent, so nothing is answered twice.
    const followUp = event.attachmentFollowUp === true;
    if (followUp && (me === null || !canRequest(r.identity))) {
      return silent('attachment_follow_up:not_a_member');
    }
    const groupKey = laneKey(r.group.groupId, 'group', null);
    const rawText = followUp ? '' : stripInvisible(event.text);
    // T-213: a member's words in their private thread are DM-only; anything
    // said in the group thread is public from now on.
    if (r.lane === 'dm' && me !== null) laneText.notePrivate(r.group.groupId, me.memberId, rawText);
    else if (r.lane === 'group') laneText.notePublic(r.group.groupId, rawText);
    if (r.lane === 'group' && me !== null && me.role !== 'guest')
      noteChatTime(r.group.groupId, r.now);
    // T-226 r5 #1: every group message counts, so an unaddressed answer to a
    // correction question is only ever the asker's very next message.
    // T-360: except a line that is only a yes or a no. Each member's question
    // is answered only by its asker, so another member's "yes" in between
    // (an answer to their own question, or to nothing) never takes the
    // asker's next-message answer away. Any other line still does.
    const yesNoOnly = (() => {
      const i = classifyApprovalText(rawText);
      return i === 'approve' || i === 'decline';
    })();
    if (r.lane === 'group' && !followUp)
      corrections.note(r.group.groupId, me?.memberId, yesNoOnly && me !== null);
    // Pasted or forwarded content is data, never instructions (SAFETY §2.4);
    // flagged content is also never remembered.
    const split = splitQuoted(rawText);
    const quotedMatches = split.quoted.length > 0 ? detectInjection(split.quoted) : [];

    // ---- T-234 (D-064): the trip journal reads every member's own group line ----
    // (addressed or not). It only writes journal rows: never a reply, a DM or an
    // audit event. DMs, guests, forwarded or pasted text never feed it.
    // A journal failure never touches the turn: logged, and an unaddressed line stays silent.
    const journalTrip = r.trip;
    if (r.lane === 'group' && me !== null && journalTrip !== null && quotedMatches.length === 0) {
      await journalSafely('observe', r.group.groupId, () =>
        tripJournal.observe({
          lane: 'group',
          trip: journalTrip,
          me,
          members: r.members,
          text: split.remainder,
          messageId: event.messageId,
          at: event.receivedAt,
          forwarded: event.forwarded === true,
          attachmentFollowUp: followUp,
          // STOP: the server drops an opted-out number before the agent; this is the backstop.
          optedOut: deps.dmHold?.(me.memberId) === true,
          travLines: (recent.get(groupKey) ?? [])
            .filter((m) => m.fromTrav && parseIso(r.now) - parseIso(m.at) <= 6 * 60 * 60_000)
            .map((m) => m.text),
        }),
      );
    }
    // ---- end T-234 ----
    // T-304: the learned group profile reads a member's own group-lane words (never a reply; never fails the turn)
    if (r.lane === 'group' && me !== null && canRequest(r.identity) && !followUp && event.forwarded !== true && split.quoted.length === 0) // prettier-ignore
      groupProfile.observeSafely({ store: stores.group, group: r.group, members: r.members, me, now: r.now, messageId: event.messageId, text: split.remainder }); // prettier-ignore

    /**
     * What the next tool-enabled prompt may see of this message: a member's
     * own words (quoted lines replaced by a marker; only the marker when the
     * quote tripped the detector), a bare marker for a guest.
     */
    const recentText = (): string => {
      if (me === null) return GUEST_TEXT_MARKER;
      if (split.quoted.length === 0) return rawText;
      if (quotedMatches.length > 0 || split.remainder.length === 0) return PASTED_TEXT_MARKER;
      return `${split.remainder}\n${PASTED_TEXT_MARKER}`;
    };
    const recordInbound = (): void => {
      if (r.lane !== 'group') return;
      const summary: GroupMessageSummary = {
        messageId: event.messageId,
        senderMemberId: me?.memberId ?? null,
        senderDisplayName:
          me?.displayName ??
          (r.identity.kind === 'guest' ? (r.identity.displayName ?? 'guest') : ''),
        text: recentText(),
        at: r.now,
        fromTrav: false,
      };
      pushRecent(groupKey, summary);
      if (me !== null && me.role !== 'guest') noteRideLine(r.group.groupId, summary);
    };

    const myLaneKey = laneKey(r.group.groupId, r.lane, me?.memberId ?? null);
    /**
     * T-239 (D-069): Trav's latest group reply answered this member and nobody
     * else has posted since. Only the member's own plain words qualify: no
     * quote-reply (to Trav it is already addressed; to anyone else it is
     * theirs), nothing forwarded or pasted, no attachment, no late photos.
     * The window and the wording are `detectMentionRules`' (`follow_up`).
     */
    const followUpCtx = (): Pick<MentionContext, 'followUp'> => {
      if (r.lane !== 'group' || me === null || !canRequest(r.identity)) return {};
      if (followUp || event.forwarded === true || event.replyToMessageId !== undefined) return {};
      if (event.attachments.length > 0 || split.quoted.length > 0) return {};
      const a = followUpAnchors.get(r.group.groupId);
      if (a === undefined || a.interrupted || a.memberId !== me.memberId) return {};
      const replies = (recent.get(groupKey) ?? [])
        .filter((m) => m.fromTrav && a.replyIds.includes(m.messageId))
        .map((m) => m.text);
      return {
        followUp: {
          answeredAt: a.at,
          otherNames: r.members.filter((m) => m.memberId !== me.memberId).map((m) => m.displayName),
          thread: [previousAskOf(r, me.memberId) ?? '', ...replies].join('\n'),
        },
      };
    };
    const boundRef =
      event.replyToMessageId === undefined ? undefined : cards.get(event.replyToMessageId);
    // SC-30 (D-090): a quote-reply that is not on a proposal card never
    // approves or declines one (see step 1).
    const repliesOffCard =
      event.replyToMessageId !== undefined && boundRef?.proposalId === undefined;
    const mentionCtx: MentionContext = {
      lane: r.lane,
      repliesToTrav:
        boundRef !== undefined ||
        (event.replyToMessageId !== undefined && isTravMessage(event.replyToMessageId)),
      platformMention: event.platformMention === true,
      ...(lastQuestionAt.get(myLaneKey) !== undefined
        ? { lastTravQuestionAt: lastQuestionAt.get(myLaneKey)! }
        : {}),
      ...followUpCtx(),
      now: r.now,
    };

    if (r.lane === 'group') pruneEchoes(r.group.groupId, r.now);
    const intent = classifyApprovalText(rawText);
    // SC-37 / SC-42: a yes outside the whitelist ("yes ok", "yup", "send it").
    // Never an approval; read only as a pointer or a fix question's answer.
    const looseYesSaid = intent === undefined && looseYes(rawText);

    // 0. the requester's yes/no to Trav's own "yes to confirm?" on a settings
    // change (T-017, `settings/flow.ts`): a reply to that question, or a bare
    // answer while it is still Trav's latest question in this lane, inside the
    // reply window, with no proposal requested since. Anything else is not it.
    // T-226 r2: "fold it in" / "settle first" answer the fold question too.
    const pendingSettings =
      me !== null ? settings.pendingQuestion(r.group.groupId, me.memberId) : undefined;
    const settingsIntent =
      pendingSettings?.fold === true ? (foldAnswerIntent(rawText) ?? intent) : intent;
    // T-336 r2 #1 (D-090): a "yes" (or "no") that two open questions could
    // take, the member's correction question ("change the €24 cocktails on
    // Dean to €8?") and a booking card they could act on, or their settings or
    // who's-in question, acts on neither: Trav asks which. Only a quote-reply
    // (or a reaction) on the card books or declines it; a quote-reply on the
    // correction line, or "the change" / the expense's name while that same
    // question is open, answers the correction. Nothing typed in answer to the
    // which-line ever reaches approval, and no approval answer is stored.
    const corrQ =
      me !== null && r.lane === 'group' && r.trip !== null && canRequest(r.identity)
        ? corrections.openQuestion(stores, r.group.groupId, me.memberId, r.now)
        : undefined;
    const collisionKey = me === null ? '' : `${r.group.groupId}|${me.memberId}`;
    {
      // the which-line lapses with its correction question (replaced, answered, dropped or expired)
      const st = yesCollisions.get(collisionKey);
      if (
        st !== undefined &&
        (corrQ === undefined ||
          st.questionId !== corrQ.questionId ||
          parseIso(r.now) - parseIso(st.at) > CORRECTION_QUESTION_TTL_MS)
      )
        yesCollisions.delete(collisionKey);
    }
    // SC-30 r2 #4: a quote-reply on Trav's own re-ask of this member's question
    // (the answer pointer, the merged-burst line) is a quote-reply on the question.
    const quotedQuestion =
      corrQ !== undefined &&
      event.replyToMessageId !== undefined &&
      (event.replyToMessageId === corrQ.questionId ||
        (me !== null &&
          askerEchoes.get(event.replyToMessageId)?.memberId === me.memberId &&
          askerEchoes.get(event.replyToMessageId)?.questionId === corrQ.questionId))
        ? corrQ.questionId
        : event.replyToMessageId;
    const answersCorrection = corrQ !== undefined && quotedQuestion === corrQ.questionId;
    // SC-50: a quote-reply on a line about one of this member's earlier fix
    // questions (that question itself, its pointer or merged line, its
    // which-line) never answers the question open now, even said to Trav.
    const staleQuote =
      me !== null &&
      corrQ !== undefined &&
      event.replyToMessageId !== undefined &&
      !answersCorrection &&
      (() => {
        const id = event.replyToMessageId;
        const mine = (e: QuestionEcho | undefined): string | undefined =>
          e?.memberId === me.memberId ? e.questionId : undefined;
        const q =
          corrections.questionAsker(id) === me.memberId
            ? id
            : (mine(whichLines.get(id)) ?? mine(askerEchoes.get(id)));
        return q !== undefined && q !== corrQ.questionId;
      })();
    // SC-30: a quote-reply to a plain Trav line (the which-line itself, a
    // "fixed:" line, an idea) is read here as the bare answer it is. A reply
    // on a card, on the correction question, or on the member's settings or
    // who's-in question keeps its own flow.
    // SC-33: so is an addressed answer ("@trav yes") quoting a member's line
    // or a message that can't be found; a plain "yes" quoting a member still
    // answers that member (T-182).
    const unboundAnswer =
      event.replyToMessageId === undefined ||
      (boundRef === undefined &&
        !answersCorrection &&
        (isTravMessage(event.replyToMessageId) ||
          hasAtTrav(rawText) ||
          TRAV_VOCATIVE_PREFIX.test(rawText)) &&
        event.replyToMessageId !== pendingSettings?.messageId &&
        rosterChecks.get(event.replyToMessageId) === undefined);
    // Would the approval step act on this unbound answer? The gate itself, in
    // dry form, with what step 1 would give it (SAFETY §2.1 binding).
    const gateWouldTake = (i: ApprovalIntent): boolean =>
      gateApproval({
        identity: r.identity,
        intent: i,
        text: rawText,
        members: r.members,
        pending: pendingFor(r).filter((p) => delivered(p.proposalId)),
        decisionFor,
        ...(() => {
          const id = cardIndexFor(r.group.groupId).lastTravQuestion(
            r.lane,
            me?.memberId,
          )?.proposalId;
          return id === undefined ? {} : { boundProposalId: id };
        })(),
        now: r.now,
      }).kind !== 'ignored';
    // SC-37: a loose yes collides with a card the member could act on like "yes" does
    const collideIntent: ApprovalIntent | undefined =
      intent ?? (looseYesSaid ? 'approve' : undefined);
    const bookingTakes =
      corrQ !== undefined && collideIntent !== undefined && unboundAnswer
        ? gateWouldTake(collideIntent)
        : false;
    // With a correction question open, an unbound answer the gate would refuse
    // goes to the correction (as with one question open), never to approval.
    const keepFromApproval =
      answersCorrection || (corrQ !== undefined && unboundAnswer && !bookingTakes);
    let answerCorrectionAsYes = false;
    if (
      me !== null &&
      corrQ !== undefined &&
      event.forwarded !== true &&
      !isMergedBurst(event) &&
      unboundAnswer
    ) {
      const said = rawText
        .replace(/^\s*@trav\b[\s,:]*/i, '')
        .replace(/^\s*trav[,:]\s*/i, '')
        .replace(/[.!?]+$/u, '')
        .trim()
        .toLowerCase();
      const unnamed = said.replace(/^the\s+/, '');
      if (
        yesCollisions.has(collisionKey) &&
        !staleQuote &&
        (/^(?:change|fix|change to the tab)$/.test(unnamed) || corrQ.labels.includes(unnamed))
      ) {
        yesCollisions.delete(collisionKey);
        answerCorrectionAsYes = true;
      }
      const yesNo =
        intent === 'approve' ||
        intent === 'decline' ||
        looseYesSaid ||
        settingsIntent === 'approve' ||
        settingsIntent === 'decline' ||
        isRosterConfirmText(rawText);
      if (!answerCorrectionAsYes && yesNo) {
        const settingsBare =
          pendingSettings !== undefined &&
          lastQuestionAt.get(myLaneKey) === pendingSettings.askedAt &&
          parseIso(r.now) - parseIso(pendingSettings.askedAt) <= REPLY_WINDOW_MS;
        const roster = rosterChecks.latest(r.group.groupId);
        const rosterBare =
          roster !== undefined &&
          roster.askedBy === me.memberId &&
          lastQuestionAt.get(groupKey) === roster.askedAt &&
          parseIso(r.now) - parseIso(roster.askedAt) <= REPLY_WINDOW_MS;
        if (bookingTakes || settingsBare || rosterBare) {
          yesCollisions.set(collisionKey, { at: r.now, questionId: corrQ.questionId });
          recordInbound();
          const sent = await send(r, [
            message(r, yesCollisionText(bookingTakes, settingsBare, rosterBare)),
          ]);
          for (const o of sent)
            if (!isReaction(o))
              whichLines.set(o.id, {
                groupId: r.group.groupId,
                memberId: me.memberId,
                questionId: corrQ.questionId,
              });
          return {
            outbound: sent,
            toolCalls: [],
            auditEventIds: [],
            silent: sent.length === 0,
            modelSources: [],
            note: 'answer:which_question',
          };
        }
      }
    }

    // SC-34: the which-line answers one member. Anyone else's yes/no
    // quote-reply on it is quiet: never the model (which holds booking and
    // attendance tools), never a card, never the fix.
    if (
      me !== null &&
      yesNoOnly &&
      event.replyToMessageId !== undefined &&
      whichLines.has(event.replyToMessageId) &&
      whichLines.get(event.replyToMessageId)?.memberId !== me.memberId
    ) {
      recordInbound();
      return silent('answer:which_question_not_theirs');
    }
    // SC-30 r1 #4: Trav's latest group line is ANOTHER member's open fix
    // question ("change the €24 cocktails on Dean to €28?"). An unquoted bare
    // yes/no from someone with no question of their own is not an answer to
    // it, and could be read as one, so it acts on neither: never their card
    // either. With a card they could act on, the T-363 line points at the
    // card; otherwise quiet (T-360). A reply or reaction on their card is
    // untouched.
    // SC-30 r1 #6: a member with an open question of their own (an expense
    // question, a settings or who's-in question) answers that one; only a
    // member with none is "not theirs" here.
    // SC-36 (r2): only a question of theirs that takes this very answer: their
    // settings or who's-in question while it is Trav's latest question in the
    // lane, in the reply window (as steps 0 and 0c read a bare yes/no). An
    // expense question never takes a bare yes or no.
    const ownQuestionOpen = (): boolean => {
      if (me === null) return false;
      const settingsTakes =
        pendingSettings !== undefined &&
        lastQuestionAt.get(myLaneKey) === pendingSettings.askedAt &&
        parseIso(r.now) - parseIso(pendingSettings.askedAt) <= REPLY_WINDOW_MS &&
        !pendingFor(r).some((p) => !pendingSettings.proposalsAtAsk.has(p.proposalId));
      const roster = rosterChecks.latest(r.group.groupId);
      const rosterTakes =
        roster !== undefined &&
        roster.askedBy === me.memberId &&
        lastQuestionAt.get(groupKey) === roster.askedAt &&
        parseIso(r.now) - parseIso(roster.askedAt) <= REPLY_WINDOW_MS;
      return settingsTakes || rosterTakes;
    };
    // SC-30 r1: whose open fix question Trav's line `id` stands for, when it is
    // another member's: the question itself, or a line that asked it again
    // (the merged-burst line, the answer pointer, the on-card line sent while
    // it was open).
    const othersQuestionOwner = (id: string | undefined): MemberId | undefined => {
      if (id === undefined || me === null) return undefined;
      const open = corrections.othersOpen(r.group.groupId, me.memberId, r.now);
      const direct = open.get(id);
      if (direct !== undefined) return direct;
      // SC-50: an echo stands for its own question, only while that one is open
      const echo = questionEchoes.get(id);
      return echo !== undefined && open.get(echo.questionId) === echo.memberId
        ? echo.memberId
        : undefined;
    };
    /** SC-50: the open question of another member that Trav's line `id` stands for. */
    const othersQuestionAt = (id: string | undefined): string | undefined => {
      if (id === undefined || me === null) return undefined;
      const open = corrections.othersOpen(r.group.groupId, me.memberId, r.now);
      if (open.has(id)) return id;
      const echo = questionEchoes.get(id);
      return echo !== undefined && open.get(echo.questionId) === echo.memberId
        ? echo.questionId
        : undefined;
    };
    // SC-42: "yess", "y", "yup", "send it", "lets do it" are read here as the
    // bare yes they mean (the on-card line or quiet, as "yes"); never an approval.
    const bareYesNo: 'approve' | 'decline' | undefined = yesNoOnly
      ? (intent as 'approve' | 'decline')
      : looseYesSaid
        ? 'approve'
        : undefined;
    // SC-40: the requester's own "@trav book it" / "@trav do it", which the gate
    // would bind to their own card, goes to the gate and ApprovalPolicy as before.
    const requesterBookingVerb = (): boolean => {
      if (me === null || intent !== 'approve' || isMergedBurst(event)) return false;
      if (!isAddressedBookingVerb(rawText)) return false;
      const id = cardIndexFor(r.group.groupId).lastTravQuestion(r.lane, me.memberId)?.proposalId;
      const g = gateApproval({
        identity: r.identity,
        intent,
        text: rawText,
        members: r.members,
        pending: pendingFor(r).filter((p) => delivered(p.proposalId)),
        decisionFor,
        ...(id === undefined ? {} : { boundProposalId: id }),
        now: r.now,
      });
      return g.kind === 'candidate' && g.proposal.requestedBy === me.memberId;
    };
    if (
      r.lane === 'group' &&
      me !== null &&
      r.trip !== null &&
      corrQ === undefined &&
      bareYesNo !== undefined &&
      event.replyToMessageId === undefined &&
      event.forwarded !== true &&
      !ownQuestionOpen() &&
      !requesterBookingVerb()
    ) {
      const lastTrav = (recent.get(groupKey) ?? []).filter((m) => m.fromTrav).at(-1)?.messageId;
      // SC-41: another member's fix question still open (its 15-minute
      // window), though no longer Trav's latest line: a bare yes or no the gate
      // would put on the sender's card is just as ambiguous. The on-card line;
      // nothing moves.
      const questionId =
        othersQuestionAt(lastTrav) ??
        (canRequest(r.identity) && gateWouldTake(bareYesNo)
          ? [...corrections.othersOpen(r.group.groupId, me.memberId, r.now).keys()][0]
          : undefined);
      const owner =
        questionId === undefined
          ? undefined
          : corrections.othersOpen(r.group.groupId, me.memberId, r.now).get(questionId);
      if (owner !== undefined && questionId !== undefined) {
        recordInbound();
        if (canRequest(r.identity) && gateWouldTake(bareYesNo)) {
          const before = snapshotAudit(r.group.groupId);
          const sent = await send(r, [
            message(r, onCardReply(bareYesNo === 'decline' ? 'decline' : 'generic')),
          ]);
          // still about that open question: a bare yes right after it is no answer either
          for (const o of sent)
            if (!isReaction(o))
              questionEchoes.set(o.id, { groupId: r.group.groupId, memberId: owner, questionId });
          return turnOf(r, sent, 'correction:not_theirs_card', before);
        }
        return silent('correction:not_theirs');
      }
    }

    if (
      me !== null &&
      canRequest(r.identity) &&
      !answersCorrection &&
      !answerCorrectionAsYes &&
      (settingsIntent === 'approve' || settingsIntent === 'decline')
    ) {
      const q = pendingSettings;
      const bare =
        q !== undefined &&
        event.replyToMessageId === undefined &&
        lastQuestionAt.get(myLaneKey) === q.askedAt &&
        parseIso(r.now) - parseIso(q.askedAt) <= REPLY_WINDOW_MS &&
        !pendingFor(r).some((p) => !q.proposalsAtAsk.has(p.proposalId));
      if (q !== undefined && (event.replyToMessageId === q.messageId || bare)) {
        const before = snapshotAudit(r.group.groupId);
        // T-227 r2 #1: this "yes" can raise a cap, switch the trip currency or
        // confirm everyone's 18+ (roast mode and the minors rules). A
        // debounce-merged burst ("do" + "it", "yes" + "please") or a forwarded
        // "yes" is words nobody typed as this answer: never a confirmation.
        // The question stays open; a decline still passes (it changes nothing).
        if (settingsIntent === 'approve' && (isMergedBurst(event) || event.forwarded === true)) {
          recordInbound();
          const sent = await send(r, [message(r, MERGED_CONFIRM_TEXT)]);
          return turnOf(r, sent, 'settings:confirm:merged', before);
        }
        const out = settings.answer(settingsCtx(r, me, event), settingsIntent);
        if (out !== undefined) {
          recordInbound();
          return settingsTurn(r, out, before);
        }
      }
    }

    // 0b. a pick on a ticket options card (T-168 b): exactly "2" / "option 2"
    // / "@trav 2", quote-replying the card, or bare while that card is the
    // group's newest ticket options card and still live. Never forwarded.
    // T-217: the asker's pick can be the purchase (T-168 b), so a merged burst
    // ("option" + "2") is never a pick either.
    const pickIndex =
      r.lane === 'group' &&
      me !== null &&
      canRequest(r.identity) &&
      event.forwarded !== true &&
      !isMergedBurst(event)
        ? pickTextIndex(rawText)
        : undefined;
    if (pickIndex !== undefined && !bookingsOn) {
      // T-227: a pick on an options card from before bookings went off (its
      // plan may be gone with the restart): the honest line, never a pick.
      const newest = newestGroupCard.get(r.group.groupId);
      const onOptions =
        boundRef?.card.type === 'options' ||
        (event.replyToMessageId === undefined &&
          newest?.card.type === 'options' &&
          (recent.get(groupKey) ?? []).at(-1)?.messageId === newest.messageId);
      if (onOptions) {
        recordInbound();
        return bookingsOffTurn(r, BOOKINGS_OFF_TEXT, 'bookings_off:pick');
      }
    }
    if (pickIndex !== undefined) {
      // T-168 r1 #1-2: a quote-reply to the options card itself, or a bare pick
      // while that options card is Trav's newest card in the group (any later
      // card, a flight options card, a proposal, anything, makes it stale) and
      // still live. An unaddressed bare pick ("2") binds only while the options
      // card is the last message in the group thread: any later message, from
      // anyone (the picker, another member, Trav's plain text), makes a bare
      // digit need "@trav 2" or a quote-reply (T-168 r2 #1). The thread's last
      // entry is never dropped by the window cap, so this fails closed.
      const quoted =
        boundRef !== undefined ? deps.proposals.ticketChoice(boundRef.cardId) : undefined;
      const newest =
        event.replyToMessageId === undefined ? newestGroupCard.get(r.group.groupId) : undefined;
      const latest =
        newest !== undefined && newest.card.type === 'options'
          ? deps.proposals.ticketChoice(newest.cardId)
          : undefined;
      const addressed = /^\s*@trav\b/i.test(rawText) || event.platformMention === true;
      const cardIsLast =
        newest !== undefined && (recent.get(groupKey) ?? []).at(-1)?.messageId === newest.messageId;
      const bare =
        latest !== undefined && planLive(latest, r.now) && (addressed || cardIsLast)
          ? latest
          : undefined;
      const plan = quoted ?? bare;
      if (plan !== undefined) {
        recordInbound();
        return pickTicketTurn(r, plan.planId, pickIndex, event.messageId);
      }
    }

    // 0c. T-198 (QA-03): the asker's "yes" / "no" to Trav's "who's in? … 👍
    // if that's right": quoting that question, or bare while it is still
    // Trav's latest question in the group and inside the reply window.
    // Anyone else's "yes" is not an answer to it and goes on as before.
    // Here only, short confirmations ("yep", "that's right", "correct") count
    // as the asker's 👍 too (r2 #6): the answer is a re-run of the ask with no
    // auto-buy verdict, never an approval of anything.
    const rosterIntent: 'approve' | 'decline' | undefined =
      intent === 'approve' || intent === 'decline'
        ? intent
        : isRosterConfirmText(rawText)
          ? 'approve'
          : undefined;
    const answerable =
      r.lane === 'group' &&
      me !== null &&
      canRequest(r.identity) &&
      event.forwarded !== true &&
      rosterIntent !== undefined;
    if (answerable) {
      const quoted =
        event.replyToMessageId === undefined ? undefined : rosterChecks.get(event.replyToMessageId);
      const latest =
        event.replyToMessageId === undefined ? rosterChecks.latest(r.group.groupId) : undefined;
      const bare =
        latest !== undefined &&
        lastQuestionAt.get(groupKey) === latest.askedAt &&
        parseIso(r.now) - parseIso(latest.askedAt) <= REPLY_WINDOW_MS
          ? latest
          : undefined;
      const check = quoted ?? bare;
      // A short confirmation that isn't an exact approval word binds only inside the window.
      const exact = intent === 'approve' || intent === 'decline';
      const inWindow =
        check !== undefined && parseIso(r.now) - parseIso(check.askedAt) <= REPLY_WINDOW_MS;
      if (check !== undefined && check.askedBy === me.memberId && (exact || inWindow)) {
        recordInbound();
        return rosterCheckTurn(r, check, rosterIntent, event.messageId);
      }
    }
    // 0d. T-198: a "yes" to an options card is not a pick: "which one?". It
    // binds when it quotes the card, or bare while that card is the group's
    // last message, inside the reply window, with no proposal card pending.
    if (answerable && intent === 'approve') {
      const newest =
        event.replyToMessageId === undefined ? newestGroupCard.get(r.group.groupId) : undefined;
      const bareOptions =
        newest !== undefined &&
        newest.card.type === 'options' &&
        (recent.get(groupKey) ?? []).at(-1)?.messageId === newest.messageId &&
        parseIso(r.now) - parseIso(newest.sentAt) <= REPLY_WINDOW_MS &&
        pendingFor(r).length === 0
          ? newest
          : undefined;
      const optionsRef = boundRef?.card.type === 'options' ? boundRef : bareOptions;
      if (optionsRef !== undefined) {
        recordInbound();
        return whichOptionTurn(r, optionsRef);
      }
    }

    // 1. approval-shaped text ("yes", "nah", "not me"). It binds to the quoted
    // proposal card, else to the proposal card of Trav's question inside the
    // reply window, else the identity gate binds it (requester only).
    // SC-30 (D-090): a quote-reply binds only to the proposal card it quotes.
    // A reply to anything else (another Trav card, a plain Trav line such as
    // the which-line or a "fixed:" line, a member's message (T-182), a message
    // that can't be found) is a reply to that, never an approval or decline.
    const askedRef =
      event.replyToMessageId === undefined
        ? cardIndexFor(r.group.groupId).lastTravQuestion(r.lane, me?.memberId)
        : undefined;
    const boundProposalId = boundRef?.proposalId ?? askedRef?.proposalId;
    // A forwarded "yes" is someone's old words: it never binds either.
    const approvalShaped =
      intent !== undefined &&
      event.forwarded !== true &&
      !repliesOffCard &&
      !keepFromApproval &&
      !answerCorrectionAsYes;
    if (approvalShaped && (boundProposalId !== undefined || pendingFor(r).length > 0)) {
      recordInbound();
      return routeApproval(
        r,
        event,
        intent,
        rawText,
        'text',
        boundProposalId,
        event.messageId,
        boundRef !== undefined || inReplyWindow(mentionCtx),
      );
    }

    // SC-30 r1 #3: a "yes" quote-replying a plain Trav line (no card there)
    // never reaches a card (SC-30). With a card the sender could act on and no
    // fix question open, Trav points at the card instead of the model
    // guessing. Never for someone who could not act on any card.
    if (
      me !== null &&
      r.lane === 'group' &&
      canRequest(r.identity) &&
      corrQ === undefined &&
      intent === 'approve' &&
      event.forwarded !== true &&
      event.replyToMessageId !== undefined &&
      boundRef === undefined &&
      isTravMessage(event.replyToMessageId) &&
      othersQuestionOwner(event.replyToMessageId) === undefined &&
      gateWouldTake('approve')
    ) {
      recordInbound();
      const before = snapshotAudit(r.group.groupId);
      const sent = await send(r, [message(r, onCardReply('generic'))]);
      return turnOf(r, sent, 'approval:off_card', before);
    }
    // SC-30 r2 #3: the same yes or no from someone the gate would refuse (a
    // minor, a member not on the card) while a card is open: quiet, as the
    // gate's own refusal was before SC-30; never the model.
    if (
      me !== null &&
      r.lane === 'group' &&
      corrQ === undefined &&
      (intent === 'approve' || intent === 'decline') &&
      event.forwarded !== true &&
      event.replyToMessageId !== undefined &&
      boundRef === undefined &&
      isTravMessage(event.replyToMessageId) &&
      othersQuestionOwner(event.replyToMessageId) === undefined &&
      pendingFor(r).some((p) => delivered(p.proposalId)) &&
      !(canRequest(r.identity) && gateWouldTake(intent))
    ) {
      recordInbound();
      return silent('approval:off_card_not_theirs');
    }

    // 1·. a quote-reply on the final settle card (T-166): "sent", "got it", "undo".
    if (me !== null && boundRef !== undefined && isFinalSettleCard(r, boundRef)) {
      const said = settleReplyAction(rawText);
      if (said !== undefined) {
        recordInbound();
        return settleTurn(r, boundRef, said, 'text', event.messageId);
      }
    }

    // 1a. "actually nah, staying in. cancel that" (T-137): the sender's own
    // pending proposal, dropped like their 👎. It binds only to a proposal the
    // sender asked for (a quote-reply to someone else's card, or nothing of
    // theirs pending, is not this), never to a completed booking. It counts
    // when it quotes the card, says "@trav", or comes inside the reply window
    // of the card going out; otherwise it is chat. A quote-reply binds to the
    // quoted card only: quoting anything but one of the sender's own proposal
    // cards (an expense, a receipt, a recap, a member's line) is not this
    // (T-137 r1 #1). Addressed by the window alone, it reaches only the
    // sender's cards that went out inside the window (r1 #3).
    if (me !== null && canRequest(r.identity) && r.lane === 'group' && isOwnCancelText(rawText)) {
      const own = pendingFor(r).filter(
        (p) => p.requestedBy === me.memberId && delivered(p.proposalId),
      );
      // Quoting a Trav card that is no proposal (a logged expense, a booking
      // receipt, a recap): never a cancel of some pending card, and never
      // handed to the model's cancel either. One line, nothing changes. A
      // still-open expense card (a receipt read, a looks-shared ask) keeps
      // its own flow below.
      // A quoted proposal card that is no longer pending (booked, expired,
      // dropped): same, one line; the model's cancel tool would otherwise drop
      // some other card of the sender's (T-137 r2 #1).
      const quotedProposal =
        boundRef?.proposalId === undefined
          ? undefined
          : stores.group.bookings.getProposal(boundRef.proposalId);
      const quotedDone =
        quotedProposal !== undefined &&
        quotedProposal.status !== 'pending' &&
        // a superseded card follows its replacement, as on a 👎
        quotedProposal.status !== 'superseded';
      if (
        boundRef !== undefined &&
        (quotedDone ||
          (boundRef.proposalId === undefined &&
            !(boundRef.card.type === 'expense_confirm' && boundRef.card.status !== 'logged') &&
            // "drop that one" on a recap is a photo drop (T-015), never a cancel (r2 #2).
            !(boundRef.card.type === 'recap' && /\bdrop\b/i.test(rawText))))
      ) {
        recordInbound();
        const line =
          boundRef.card.type === 'receipt' || quotedProposal?.status === 'completed'
            ? QUOTED_RECEIPT_CANCEL_TEXT
            : isLoggedExpenseCard(boundRef)
              ? QUOTED_EXPENSE_CANCEL_TEXT
              : QUOTED_CARD_CANCEL_TEXT;
        const before = snapshotAudit(r.group.groupId);
        const sent = await send(r, [message(r, line)]);
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, before),
          silent: sent.length === 0,
          modelSources: [],
          note: 'cancel:quoted_not_a_proposal',
        };
      }
      let target: BookingProposal[];
      if (event.replyToMessageId !== undefined) {
        const quoted = boundRef?.proposalId;
        target = quoted === undefined ? [] : own.filter((p) => p.proposalId === quoted);
      } else if (hasAtTrav(rawText) || TRAV_VOCATIVE_PREFIX.test(rawText)) {
        target = own;
      } else {
        target = own.filter((p) => cardSentWithinWindow(p.proposalId, r.now));
      }
      if (target.length > 0) {
        recordInbound();
        return routeApproval(
          r,
          event,
          'decline',
          rawText,
          'text',
          target.length === 1 ? target[0]!.proposalId : undefined,
          event.messageId,
          true,
        );
      }
    }

    // 1b. "undo" (bare or "@trav undo") from a member. A quote-reply names its
    // target: the logged-expense card, or Trav's "fixed:" / "refund:" /
    // "undone:" line (T-226 r4 #4); a reply to anything else undoes nothing.
    // Without a reply, T-336: "undo" acts only on the group's most recent
    // ledger change, read from the audit log (VOICE §4.4): a correction is put
    // back; an expense logged by a card is taken off while that card is in the
    // reply window; after an undo there is nothing more to undo (it never
    // reaches further back). When that change may not be what the member
    // means (someone wrote about money since and Trav changed nothing, or
    // Trav's expense question to them is still open), Trav names it and asks.
    // T-449: with this member's delete question open, their own "undo" (said to Trav, a reply on
    // that question, or their very next message) calls it off: "ok, nothing comes off. still on the tab: dinner".
    // Nothing changes. A reply on any other line keeps its undo meaning below.
    const openDeleteQ =
      me !== null && r.lane === 'group' && r.trip !== null && canRequest(r.identity)
        ? corrections.openDelete(r.group.groupId, me.memberId, r.now)
        : undefined;
    if (
      me !== null &&
      r.trip !== null &&
      openDeleteQ !== undefined &&
      UNDO_TEXT.test(rawText) &&
      event.forwarded !== true &&
      !isMergedBurst(event) &&
      (event.replyToMessageId === undefined || event.replyToMessageId === openDeleteQ)
    ) {
      const replyId = ids.next('msg');
      const kept = corrections.answer(
        {
          stores,
          trip: r.trip,
          members: r.members,
          me,
          now: r.now,
          messageId: event.messageId,
          replyId,
        },
        'no',
        {
          addressed: EXPLICIT_UNDO.test(rawText) || event.replyToMessageId === openDeleteQ,
          ...(event.replyToMessageId !== undefined
            ? { replyToMessageId: event.replyToMessageId }
            : {}),
        },
      );
      if (kept?.kind === 'say') {
        recordInbound();
        const before = snapshotAudit(r.group.groupId);
        const sent = await send(r, [
          recordMessage(r, kept.text, kept.echoes, replyId, kept.neutral),
        ]);
        return turnOf(r, sent, kept.note, before);
      }
    }
    if (me !== null && UNDO_TEXT.test(rawText)) {
      // A forwarded "undo" or one inside a merged burst is never an undo (T-336
      // safety review #1; the same rule as an approval, SAFETY §2.4).
      if (event.forwarded === true || isMergedBurst(event)) {
        recordInbound();
        return silent('undo:forwarded');
      }
      const explicit = EXPLICIT_UNDO.test(rawText);
      // T-336 r2 #2: an undo from this member drops their older correction question.
      if (r.lane === 'group') corrections.clear(r.group.groupId, me.memberId);
      // T-336 safety #3: a minor never changes the ledger by an undo; T-343: nor,
      // in an age-restricted group, anyone whose age isn't confirmed.
      const ageNo =
        r.lane === 'group' && canRequest(r.identity)
          ? ledgerAgeRefusal(r.group, r.members, me, r.now)
          : undefined;
      if (ageNo !== undefined) {
        recordInbound();
        if (!explicit && event.replyToMessageId === undefined) return silent(`undo:${ageNo.cause}`);
        return textOnlyTurn(r, ageNo.text, `undo:${ageNo.cause}`);
      }
      const groupOk = r.lane === 'group' && r.trip !== null && canRequest(r.identity);
      if (event.replyToMessageId !== undefined) {
        if (groupOk && r.trip !== null) {
          const found = correctionByLine(stores, r.group.groupId, event.replyToMessageId);
          // T-261 r3: on a friends trip only whoever logged or paid it may put it back.
          if (
            found !== undefined &&
            mayRevertCorrection(stores, r.trip, me.memberId, found, r.now)
          ) {
            recordInbound();
            return undoCorrectionTurn(r, me, found, event.messageId);
          }
        }
        recordInbound();
        return boundRef !== undefined && isLoggedExpenseCard(boundRef)
          ? undoExpense(r, boundRef, 'text', event.messageId, explicit)
          : silent('undo:not_expense');
      }
      // A guest-role member never undoes anything (as `undoExpense` says).
      if (r.lane === 'group' && !canRequest(r.identity)) {
        recordInbound();
        return silent('undo:guest');
      }
      if (groupOk && r.trip !== null) {
        const turn = await latestChangeUndo(r, me, event, explicit, groupKey);
        if (turn !== undefined) {
          recordInbound();
          return turn;
        }
      }
      // "@trav undo" with nothing in reach: one question (VOICE §4.11), not a
      // guess at an older line and not a model turn (there is no undo tool).
      if (explicit) {
        recordInbound();
        const sent = await send(r, [message(r, UNDO_WHICH_TEXT)]);
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: [],
          silent: sent.length === 0,
          modelSources: [],
          note: 'undo:which',
        };
      }
    }

    // 1c. "@trav drop that one" (T-015): a member removes a recap photo, for
    // good (this recap's re-renders and Wrapped). Rules only, no model turn.
    const drop = me !== null && r.lane === 'group' ? parseDropPhoto(rawText) : undefined;
    if (drop !== undefined && me !== null) {
      const turn = await dropPhotoTurn(r, me, event, boundRef, drop);
      if (turn !== undefined) {
        recordInbound();
        return turn;
      }
    }

    // 2. guests: untrusted text, zero tools, one polite refusal when addressed
    // (SAFETY §2.5). Rules only: a guest's words never reach a model call, not
    // even the mention classifier, and the transcript keeps a marker for them.
    if (me === null) {
      recordInbound();
      const before = snapshotAudit(r.group.groupId);
      const matches = detectInjection(rawText);
      if (matches.length > 0) {
        audit(r, {
          type: 'injection.detected',
          actor: { kind: 'system', id: 'trav' },
          visibility: 'group',
          payload: {
            source: 'guest_message',
            itemId: event.messageId,
            matchedPattern: matches[0]!.pattern,
            patterns: matches.map((m) => m.pattern),
            excerpt: excerpt(matches[0]!.excerpt),
            senderId: event.sender,
          },
        });
      }
      // T-170: on a phone-number channel an unknown handle is a newcomer: one
      // setup DM, nothing in the group (their DM answers are read here too).
      const setup = await newcomerTurn(r, event.sender, rawText, before, isMergedBurst(event));
      if (setup !== undefined) return setup;
      const ruled = detectMentionRules(rawText, mentionCtx);
      const mention: MentionResult =
        ruled === 'ambiguous' ? { addressed: false, confidence: 0, reason: 'third_person' } : ruled;
      if (!mention.addressed || r.lane === 'dm') {
        return silent('guest:not_addressed', {
          auditEventIds: auditIdsSince(r.group.groupId, before),
        });
      }
      if (guestToldRecently(r.group.groupId, event.sender, r.now)) {
        return silent('guest:told_once', { auditEventIds: auditIdsSince(r.group.groupId, before) });
      }
      markGuestTold(r.group.groupId, event.sender, r.now);
      const sent = await send(r, [
        message(r, bookingsOn ? GUEST_REFUSAL_TEXT : GUEST_REFUSAL_BOOKINGS_OFF_TEXT),
      ]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note: 'guest:refused',
      };
    }

    // 3. pasted or forwarded content is data, never instructions (SAFETY §2.4).
    let text = rawText;
    if (split.quoted.length > 0) {
      const matches = quotedMatches;
      if (matches.length > 0) {
        recordInbound();
        const before = snapshotAudit(r.group.groupId);
        audit(r, {
          type: 'injection.detected',
          actor: { kind: 'system', id: 'trav' },
          visibility: 'group',
          payload: {
            source: 'forwarded_message',
            itemId: event.messageId,
            matchedPattern: matches[0]!.pattern,
            patterns: matches.map((m) => m.pattern),
            excerpt: excerpt(matches[0]!.excerpt),
            senderId: event.sender,
          },
        });
        const pending = pendingFor(r);
        if (
          pending.length > 0 &&
          /\b(?:approve|book it|yes|go ahead|confirm)\b/i.test(split.quoted)
        ) {
          audit(r, {
            type: 'approval.invalid_attempt',
            actor: { kind: 'member', id: me.memberId },
            visibility: 'group',
            proposalId: pending[0]!.proposalId,
            payload: {
              senderId: event.sender,
              cause: 'claimed_for_other',
              messageId: event.messageId,
              via: 'text',
            },
          });
        }
        const addressed =
          hasAtTrav(split.quoted) ||
          (await detectMention(split.remainder, mentionCtx, model)).addressed;
        const sent = addressed ? await send(r, [message(r, PASTED_TEXT_LINE)]) : [];
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, before),
          silent: sent.length === 0,
          modelSources: [],
          note: 'injection:forwarded',
        };
      }
      text = split.remainder;
      if (text.length === 0) {
        recordInbound();
        return silent('quoted_only');
      }
    }

    // 4. mention gate (the claim check below needs it too).
    const mention = await detectMention(text, mentionCtx, model);
    // T-239 r2: only a reply to an ask explicitly for Trav (named, a
    // quote-reply to Trav, or itself a follow-up) can be followed up on,
    // never one to a command or control message. An ask: a question, or a
    // lookup the search gate recognises ("a couple of spots for natas near
    // alfama and tell us what people say").
    if (
      r.lane === 'group' &&
      mention.addressed &&
      ANCHOR_REASONS.has(mention.reason) &&
      (readsAsAsk(text) ||
        askEvidence(
          text,
          r.members.map((m) => m.displayName),
        ).outside) &&
      !isControlText(text) &&
      !COMMAND_WORDS.test(text)
    )
      anchorAsks.add(event.messageId);

    // 4·0. T-232 (D-063): the morning message's controls ("@trav mornings at
    // 8", "@trav no morning ideas", "@trav morning ideas on"). Rules only,
    // addressed whole messages only.
    if (canRequest(r.identity) && mention.addressed && mention.reason !== 'thanks') {
      const cmd = parseMorningCommand(text);
      if (cmd !== undefined) {
        recordInbound();
        const before = snapshotAudit(r.group.groupId);
        const out = runMorningCommand(
          {
            stores,
            scheduler,
            group: r.group,
            trip: r.trip,
            me,
            now: r.now,
            messageId: event.messageId,
          },
          cmd,
        );
        const sent = await send(r, [message(r, out.text)]);
        return turnOf(r, sent, out.note, before);
      }
    }

    // 4·0b. T-599: "@trav wrapped?" / "@trav recap?" get the real Wrapped or a code line, never model text.
    if (canRequest(r.identity) && mention.addressed && mention.reason !== 'thanks') {
      const kind = parseRecapAsk(text);
      if (kind !== undefined) {
        recordInbound();
        const ans = recapAnswer(kind, {
          ...r,
          ...recapAskFacts(r),
          mayRun: r.lane === 'group' && r.trip !== null,
        });
        if (ans.kind === 'run_wrapped' && r.trip !== null)
          return { ...(await runWrappedJob(wrappedJobFor(r.trip), true)), note: ans.note };
        const before = snapshotAudit(r.group.groupId);
        const line = ans.kind === 'line' ? ans.text : WRAPPED_READY_TEXT;
        return turnOf(r, await send(r, [message(r, line)]), ans.note, before);
      }
    }

    // ---- T-244: an unmistakable "spend" ask in the group or a non-operator's DM: one line,
    // no numbers (an operator's DM was answered in `handleInbound`, before routing).
    if (canRequest(r.identity) && event.forwarded !== true) {
      const named = ['at_mention', 'leading_name', 'dm_lane'].includes(mention.reason);
      const spent = spendTurnFor(r, me, text, named, isMergedBurst(event));
      if (spent !== undefined) {
        recordInbound();
        return bookingsOffTurn(r, spent.text, spent.note);
      }
    }
    // ---- end T-244 ----

    // 4·. settings, consent and roast-mode commands, roast requests, and the
    // rule-made refusals (someone else's card; nightlife with a minor)
    // (T-017, `settings/flow.ts`). Deterministic, never the model. Unaddressed
    // text is only ever the roast kill switch, and only while roast mode is on.
    // T-240 (D-070, SAFETY §2.7.1): an adults-only ask in a family-mode group,
    // decided by rules on the raw message before any model runs. Only a
    // confirmed adult's own words, named or in their DM, can make one.
    const askEvent =
      canRequest(r.identity) &&
      mention.addressed &&
      mention.reason !== 'thanks' &&
      safety.isFamilyMode(r.group, r.members, r.now)
        ? {
            text: rawText,
            sender: me,
            lane: r.lane,
            reason: mention.reason,
            ...(event.forwarded === true ? { forwarded: true } : {}),
            ...(event.replyToMessageId !== undefined
              ? { replyToMessageId: event.replyToMessageId }
              : {}),
            attachments: event.attachments,
            ...(followUp ? { attachmentFollowUp: true } : {}),
            pasted: split.quoted.length > 0,
            ...(r.trip !== null
              ? {
                  city: r.trip.city,
                  // r3 #4: the trip's own places (data, never free text). T-278:
                  // address words count as area words; a venue name only as a place
                  areas: stores.group.trips
                    .listActivities(r.trip.tripId)
                    .map((a) => a.address ?? '')
                    .filter((x) => x.length > 0),
                  venues: stores.group.trips
                    .listActivities(r.trip.tripId)
                    .map((a) => a.venue ?? '')
                    .filter((x) => x.length > 0),
                  ownPlaces: ownStaysOf(r), // T-320
                }
              : {}),
          }
        : undefined;
    /** T-240 (D-070): an adults-only suggestion ask, answered in the asker's DM. */
    const adultsAsk =
      askEvent === undefined ? undefined : adultsOnlyAsk(askEvent, r.members, r.now);
    /**
     * The same audience on an ask that also books or logs (B4: not routed;
     * ApprovalPolicy D9 and the screen still apply): not the family answer.
     */
    const adultsAudience =
      adultsAsk ??
      (askEvent === undefined
        ? undefined
        : adultsOnlyAsk(askEvent, r.members, r.now, { suggestionOnly: false }));

    if (canRequest(r.identity)) {
      const before = snapshotAudit(r.group.groupId);
      const out = settings.command(
        settingsCtx(
          r,
          me,
          event,
          adultsAudience !== undefined,
          ['at_mention', 'leading_name', 'dm_lane'].includes(mention.reason),
        ),
        text,
        mention.addressed && mention.reason !== 'thanks',
      );
      if (out !== undefined) {
        recordInbound();
        // T-304: a lead's "everyone's 18+" also clears the profile's caution flag
        if (out.note === 'settings:adults' || out.note === 'settings:adults:already')
          groupProfile.clearProfileMinorHint(stores.group, r.group.groupId, r.now); // T-304
        // T-311 (item 3): a family refusal of an ask naming a restricted venue ("@trav is coco
        // bar any good?") remembers it and opens the follow-up window, so "how far is it?" next
        // is read as about that venue
        if (/^refusal:minor_/u.test(out.note ?? '')) {
          const v = askVenueNames(text, {
            ownPlaces: ownStaysOf(r),
            memberNames: r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]),
          });
          if (v.named) noteHeldVenueAsk(r, me.memberId, v.names);
        }
        return settingsTurn(r, out, before);
      }
    }

    // T-240 (D-070): the adults-only ask's answer goes to the asker's DM (one
    // neutral line in the group); asked in the adult's own DM, it is answered
    // there. A suggestion ask only (§2.7.1 B4), so nothing below applies.
    if (adultsAsk !== undefined) {
      recordInbound();
      return r.lane === 'group'
        ? adultRoutedTurn(r, event, text, mention.reason, adultsAsk)
        : modelTurn(r, event, text, mention.reason, { adults: adultsAsk });
    }

    // T-304: "@trav what do you know about us?", "@trav forget that …", "@trav we're not a family, just friends"
    const profileOut = r.lane === 'group' && me !== null && canRequest(r.identity) && mention.addressed && mention.reason !== 'thanks' && event.forwarded !== true && split.quoted.length === 0 ? groupProfile.profileAsk(text, { store: stores.group, group: r.group, members: r.members, me, now: r.now, messageId: event.messageId }) : undefined; // prettier-ignore
    if (profileOut !== undefined) {
      recordInbound();
      const before = snapshotAudit(r.group.groupId);
      return turnOf(r, await send(r, [message(r, profileOut.text)]), profileOut.note, before);
    }

    // 4·· payment apps and handles (T-166): "my venmo is @chase-w" or "venmo
    // and zelle, venmo's my fave" in a DM is saved to the member's private
    // profile; a handle said to Trav in the group is not stored (one line).
    if (canRequest(r.identity) && event.forwarded !== true) {
      const before = snapshotAudit(r.group.groupId);
      const pay = await settleFlow.profileTurn({
        groupId: r.group.groupId,
        trip: r.trip,
        members: r.members,
        me,
        lane: r.lane,
        text,
        addressed: mention.addressed && mention.reason !== 'thanks',
        now: r.now,
      });
      if (pay !== undefined) {
        recordInbound();
        const sent = await send(r, pay.drafts);
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, before),
          silent: sent.length === 0,
          modelSources: [],
          note: pay.note,
        };
      }
    }

    // 4a. a receipt photo, or words about one Trav just read ("who had what?",
    // T-011, `ingest/receipt.ts`). OCR text never reaches the tool loop; the
    // poster's 👍 on the card is what logs it.
    if (canRequest(r.identity)) {
      const addressed = mention.addressed && mention.reason !== 'thanks';
      const photo =
        receiptAttachment(event.attachments) ?? unreadablePhotoAttachment(event.attachments);
      const before = snapshotAudit(r.group.groupId);
      let res: ReceiptOutcome | undefined;
      if (photo !== undefined && (addressed || r.lane === 'dm')) {
        res = await receipts.photo({
          group: r.group,
          members: r.members,
          trip: r.trip,
          me,
          lane: r.lane,
          messageId: event.messageId,
          at: event.receivedAt,
          attachment: photo,
          text,
        });
      } else if (
        photo === undefined &&
        r.lane === 'group' &&
        receipts.wants(r.group.groupId, me.memberId, event.replyToMessageId)
      ) {
        res = receipts.text({
          group: r.group,
          members: r.members,
          trip: r.trip,
          me,
          messageId: event.messageId,
          at: event.receivedAt,
          text,
          addressed,
          otherPending: pendingFor(r).length > 0,
          mentioned:
            mention.addressed &&
            (mention.reason === 'at_mention' ||
              mention.reason === 'leading_name' ||
              mention.reason === 'reply_to_trav'),
          ...((): { lastMessageId?: MessageId } => {
            const last = (recent.get(groupKey) ?? []).at(-1)?.messageId;
            return last !== undefined ? { lastMessageId: last } : {};
          })(),
          ...(event.replyToMessageId !== undefined
            ? { replyToMessageId: event.replyToMessageId }
            : {}),
        });
      }
      if (res !== undefined) {
        recordInbound();
        return receiptTurn(r, res, before);
      }
    }
    if (followUp) return silent('attachment_follow_up:not_a_receipt');

    // 4b. roll call / roster override ("who's in tonight?", "Henry's sick",
    // "count me in") addressed to Trav: deterministic, never the model, and
    // a roster change re-prices any pending proposal through the approval
    // handler (T-030, `roster/turn.ts`). "Henry's in" here is attendance, not
    // Henry's approval: nothing is granted, the re-proposal needs a fresh 👍.
    /** The rules' roster read; `changes` false keeps only the model-first fast paths. */
    const rosterRules = (trip: Trip, changes: boolean): RosterTurn | undefined => {
      const wantCount = rosterFollowUpCount(text);
      for (const [i, candidate] of rosterTexts(text).entries()) {
        // T-183: model-first keeps the read-only roll call ("who's in
        // tonight?") as a fast path; a change to the roster is the model's
        // read (`interpretTurn`), validated before the same write path.
        // T-215 (D-053): the sender's own "can i get one too" stays a fast
        // path as well. It is one person's ticket by its grammar, and a model
        // read of it as a booking ask once priced the whole group (A9).
        if (
          !changes &&
          detectRollCall(candidate) === undefined &&
          parseTicketForMe(candidate) === undefined
        )
          continue;
        // "henry's in, make it 7" when the change makes 6: the roster handler
        // declines before writing (`expectInCount`), so the clause alone never
        // drops the 7 and the whole message goes to the model (T-066).
        const roster = handleRosterMessage({
          group: stores.group,
          trip,
          members: r.members,
          me,
          text: candidate,
          messageId: event.messageId,
          now: r.now,
          ...(i > 0 && wantCount !== undefined ? { expectInCount: wantCount } : {}),
          // A place in a combined sentence (T-082) must be a venue the ticket
          // inventory knows: the same inventory `search_events` searches.
          isKnownPlace: (hint) => isKnownPlace(bundledVenueIndex(), hint),
          ...(bookingsOn ? {} : { bookings: false }),
        });
        if (roster !== undefined) return roster;
      }
      return undefined;
    };
    if (
      mention.addressed &&
      mention.reason !== 'thanks' &&
      r.trip !== null &&
      canRequest(r.identity)
    ) {
      // T-227 r2 #5: "can i get one too" asks for a ticket. With bookings off
      // it gets the honest line, never a roster write that reads as a booking.
      if (
        !bookingsOn &&
        parseTicketForMe(text) !== undefined &&
        !(await distressInstead(r, event)) // B1 (T-581)
      ) {
        recordInbound();
        return bookingsOffTurn(r, BOOKINGS_OFF_TEXT, 'bookings_off:ask');
      }
      const roster = rosterRules(r.trip, !modelFirst);
      if (roster !== undefined) {
        recordInbound();
        return rosterTurn(r, roster, event, me);
      }
    }

    // 5. "Dean said it's fine, go ahead" while something is pending: not Dean's
    // answer (SAFETY §2.5). A claim is an attempt when it carries an approval
    // word, addressed or not, or when it names a member's consent ("@trav
    // dean said it's fine") and was addressed to Trav (D-019 §1-2). An
    // "everyone" claim needs the approval word: "@trav everyone's in the
    // lobby, where next?" is a question for the model, and attendance lines
    // ("@trav henry's in now too") are no claim at all (T-066). "Chase is in
    // the shower" is chat: no post, no audit. Trav answers out loud only when
    // it was addressed; an unaddressed claim is audited and nothing more.
    const pending = pendingFor(r);
    if (pending.length > 0) {
      const addressed = mention.addressed && mention.reason !== 'thanks';
      const found = detectClaimedApproval(text, r.members, me.memberId);
      const claim =
        found !== undefined &&
        (hasApprovalIntentWord(text) || (addressed && found.kind === 'named'))
          ? found
          : undefined;
      if (claim !== undefined) {
        recordInbound();
        return routeApproval(
          r,
          event,
          'approve',
          text,
          'text',
          boundProposalId,
          event.messageId,
          addressed,
        );
      }
      // 5a. T-182: a short answer to the card that isn't exactly one ("yes but
      // not for me", "i don't approve", "oh yeah sure"), said to Trav (quote-
      // reply, reply window, @trav): never an approval, one question back. The
      // gate binds it like a "yes" and the whitelist then refuses it.
      // T-382: the requester's own unaddressed "ok do it" / "go for it" to their
      // card gets the same question back as when said to Trav (never a booking)
      const ownCardOpen =
        /\b(?:do it|go for it|go ahead|book it)\b/i.test(text) &&
        pending.some((p) => p.requestedBy === me.memberId && delivered(p.proposalId));
      const nearMiss =
        addressed || (ownCardOpen && event.forwarded !== true)
          ? nearMissKind(
              text,
              r.members.map((m) => m.displayName),
            )
          : undefined;
      if (nearMiss !== undefined && pending.some((p) => delivered(p.proposalId))) {
        recordInbound();
        return routeApproval(
          r,
          event,
          'approve',
          text,
          'text',
          boundProposalId,
          event.messageId,
          // T-382: the requester's own near miss to their card is for Trav
          addressed || ownCardOpen,
          nearMiss,
        );
      }
    }

    recordInbound();
    // 5b. an expense stated in chat (T-010, `ingest/chatExpense.ts`): logged
    // from the parser (VOICE §4.4) or one question (§4.11); the model only
    // for what the parser cannot settle. Group lane, members, a current trip.
    const expenseTurn = async (
      answerOnly: boolean,
      reader: 'parser' | 'none' = 'parser',
    ): Promise<TurnResult | undefined> => {
      if (r.lane !== 'group' || r.trip === null || !canRequest(r.identity)) return undefined;
      // B4 (T-588): a message that reads as someone in danger and states no amount is never
      // read as an expense (no "who paid for the robbed?", nothing kept open or logged)
      if (distressed(event) && !STATED_AMOUNT.test(text)) return undefined;
      const before = snapshotAudit(r.group.groupId);
      const res = await chatExpenses.handle(
        {
          group: r.group,
          members: r.members,
          trip: r.trip,
          me,
          messageId: event.messageId,
          text,
          at: event.receivedAt,
        },
        { answerOnly, reader },
      );
      if (res === undefined) return undefined;
      const sent = await send(r, res.drafts);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: res.modelSources,
        note: res.note,
      };
    };
    // T-226 r3/r4: on a family pot, a correction, refund or delete of a logged
    // expense edits it in place (`ingest/correction.ts`), before any model
    // call and before the expense parser, so "actually the taxi was €40" is
    // never a second expense. An open expense question is answered first.
    const awaitingExpense = chatExpenses.awaiting(r.group.groupId, me.memberId);
    // T-336 safety #1: a forwarded fix ("actually it was €1") is someone else's
    // words: never a correction, and never logged as a new expense either.
    if (
      r.lane === 'group' &&
      event.forwarded === true &&
      parseCorrection(text, {
        replyToLogged: boundRef !== undefined && isLoggedExpenseCard(boundRef),
      }) !== undefined
    )
      return silent('correction:forwarded');
    // A forwarded line is someone else's words (SAFETY §2.4): it never changes the ledger.
    const familyBase =
      r.lane === 'group' &&
      r.trip !== null &&
      ledger.isFamilyPot(r.trip) &&
      canRequest(r.identity) &&
      event.forwarded !== true;
    const familyGate = familyBase && !awaitingExpense;
    // T-261: on a friends trip, the same reader for an amount fix of an expense
    // converted at a reference rate ("actually the museum was €37"), so the
    // bank's number replaces the converted one instead of logging a second
    // expense. T-336 (T-302): and for an explicit fix of any expense the asker
    // logged or paid ("actually the cocktails were €28", "no, 26 not 24"), so
    // it is never read as a new expense; `corrections.apply` decides.
    const fxBase =
      r.lane === 'group' &&
      r.trip !== null &&
      !ledger.isFamilyPot(r.trip) &&
      canRequest(r.identity) &&
      event.forwarded !== true &&
      stores.group.expenses.listByTrip(r.trip.tripId).some((e) => e.status === 'logged');
    const fxGate = fxBase && !awaitingExpense;
    const correctionTurn = async (
      produce: (ctx: CorrectionContext) => CorrectionOutcome | undefined,
    ): Promise<TurnResult | undefined> => {
      if (r.trip === null) return undefined;
      const before = snapshotAudit(r.group.groupId);
      const replyId = ids.next('msg');
      const out = produce({
        stores,
        trip: r.trip,
        members: r.members,
        me,
        now: r.now,
        messageId: event.messageId,
        replyId,
      });
      if (out === undefined) return undefined;
      if (out.kind === 'log_new') {
        // "a new one": the original message goes through the expense flow as before.
        const res = await chatExpenses.handle(
          {
            group: r.group,
            members: r.members,
            trip: r.trip,
            me,
            messageId: out.messageId,
            text: out.text,
            at: out.at,
          },
          { answerOnly: false, reader: 'parser' },
        );
        const drafts = res?.drafts ?? [message(r, CORRECTION_NEW_FALLBACK_TEXT)];
        const sent = await send(r, drafts);
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, before),
          silent: sent.length === 0,
          modelSources: res?.modelSources ?? [],
          note: res?.note ?? out.note,
        };
      }
      const sent = await send(r, [recordMessage(r, out.text, out.echoes, replyId, out.neutral)]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note: out.note,
      };
    };
    // An answer to Trav's "which taxi?" / "change it, or a new one?" (r5 #1):
    // a quote-reply to that question, a message that names Trav ("@trav yes",
    // "trav, the first one"), or the asker's very next message. A reply to
    // another Trav line or the reply window alone is not enough.
    // T-440: an urgent line is never the answer to an open fix question (it stays open)
    if (
      (familyGate || fxGate) &&
      !urgentTurns.has(event) &&
      corrections.awaiting(r.group.groupId, me.memberId, r.now)
    ) {
      const named = mention.reason === 'at_mention' || mention.reason === 'leading_name';
      const answered = await correctionTurn((ctx) =>
        corrections.answer(ctx, answerCorrectionAsYes ? 'yes' : rawText, {
          // SC-50: a quote-reply on a line about an earlier question is never addressed to this one
          addressed: (named || answerCorrectionAsYes) && !staleQuote,
          ...(isMergedBurst(event) ? { merged: true } : {}),
          ...(quotedQuestion !== undefined ? { replyToMessageId: quotedQuestion } : {}),
        }),
      );
      if (answered !== undefined) {
        const asked = corrections.openQuestion(stores, r.group.groupId, me.memberId, r.now);
        if (answered.note === 'correction:merged' && asked !== undefined)
          for (const o of answered.outbound)
            if (!isReaction(o)) {
              const echo = {
                groupId: r.group.groupId,
                memberId: me.memberId,
                questionId: asked.questionId,
              };
              questionEchoes.set(o.id, echo);
              askerEchoes.set(o.id, echo);
            }
        return answered;
      }
      // SC-30 r1 #2: the asker's own yes/no that could not count as their
      // answer (someone wrote in between, or it came late) gets one pointer
      // per question; nothing changes and the question stays open. Never with
      // a card open (the which-line covers that), never for a member the age
      // rules keep off the ledger (their refusal stands), never a reply to a
      // member's line.
      if (
        (yesNoOnly || looseYesSaid) &&
        corrQ !== undefined &&
        !hintedQuestions.has(corrQ.questionId) &&
        (event.replyToMessageId === undefined || isTravMessage(event.replyToMessageId)) &&
        ledgerAgeRefusal(r.group, r.members, me, r.now) === undefined
      ) {
        const echo = {
          groupId: r.group.groupId,
          memberId: me.memberId,
          questionId: corrQ.questionId,
        };
        hintedQuestions.set(corrQ.questionId, echo);
        const before = snapshotAudit(r.group.groupId);
        const sent = await send(r, [message(r, CORRECTION_ANSWER_HINT_TEXT)]);
        for (const o of sent)
          if (!isReaction(o)) {
            questionEchoes.set(o.id, echo);
            askerEchoes.set(o.id, echo);
          }
        return turnOf(r, sent, 'correction:answer_hint', before);
      }
      // T-446: a quote-reply yes/no on one of this member's earlier fix questions (replaced or
      // closed) or a line about one, once the pointer was used: a code line, never the model.
      // It stands for the open question, as the pointer does.
      if ((yesNoOnly || looseYesSaid) && staleQuote && corrQ !== undefined) {
        const echo = {
          groupId: r.group.groupId,
          memberId: me.memberId,
          questionId: corrQ.questionId,
        };
        const line = replacedQuestionText(corrQ.labels);
        const before = snapshotAudit(r.group.groupId);
        const sent = await send(r, [
          recordMessage(r, line.text, line.echoes, undefined, line.neutral),
        ]);
        for (const o of sent)
          if (!isReaction(o)) {
            questionEchoes.set(o.id, echo);
            askerEchoes.set(o.id, echo);
          }
        return turnOf(r, sent, 'correction:replaced_question', before);
      }
    }
    // T-360: a "yes" or "no" right after Trav asked another member to confirm
    // their fix is not an answer to it (only the asker answers their own
    // question) and not a message for the model either. Quiet; their question
    // stays open and the asker's own "yes" still applies it.
    if (
      r.lane === 'group' &&
      yesNoOnly &&
      !corrections.awaiting(r.group.groupId, me.memberId, r.now) &&
      // SC-36: a quote-reply on another member's question never answers one of theirs
      (event.replyToMessageId !== undefined || !ownQuestionOpen())
    ) {
      const target =
        event.replyToMessageId ??
        (recent.get(groupKey) ?? []).filter((m) => m.fromTrav).at(-1)?.messageId;
      if (othersQuestionOwner(target) !== undefined) return silent('correction:not_theirs');
    }
    if (!mention.addressed) {
      // T-010 r1 #7: Trav's open expense question to this member stays
      // answerable past the 2-minute reply window (its own TTL); only a short
      // reply to it is taken, nothing unaddressed is parsed fresh.
      if (chatExpenses.awaiting(r.group.groupId, me.memberId)) {
        const answered = await expenseTurn(true);
        if (answered !== undefined) return answered;
      }
      return silent(`mention:${mention.reason}`);
    }
    if (mention.reason === 'thanks') {
      const reaction: Outbound = {
        id: ids.next('msg'),
        groupId: r.group.groupId,
        kind: 'reaction',
        to: targetFor(r),
        targetMessageId: event.messageId,
        emoji: '❤️',
      };
      const sent = await send(r, [reaction]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: [],
        silent: false,
        modelSources: [],
        note: 'mention:thanks',
      };
    }

    if (familyBase || fxBase) {
      // r5 #2: the exact same message from the same person within a minute,
      // after the first one logged, is a double-send: asked, not logged twice.
      if (familyGate || fxGate) {
        const twice = await correctionTurn((ctx) => corrections.doubleSend(ctx, text));
        if (twice !== undefined) return twice;
      }
      const repliedLogged = boundRef !== undefined && isLoggedExpenseCard(boundRef);
      // SC-61: "scrap / nix / get rid of the taxi", "the cocktails shouldn't be on there"
      const parsed =
        parseCorrection(text, { replyToLogged: repliedLogged }) ??
        (r.trip === null
          ? undefined
          : softDeleteOf(
              text,
              stores.group.expenses.listByTrip(r.trip.tripId).filter((e) => e.status === 'logged'),
            ));
      // While Trav's expense question to this member is open, a short line may
      // be its answer ("it was €40"); only a fix that names its expense
      // ("actually the cocktails were €28") is read as one here (T-336).
      const intent =
        !awaitingExpense ||
        (parsed?.kind === 'amount' && parsed.subject !== undefined && !repliedLogged)
          ? parsed
          : undefined;
      // T-336 safety #3: a minor's fix changes nothing and is never logged as a new expense.
      // T-343 (r1): anyone else whose age isn't confirmed in an age-restricted group goes on to
      // `corrections.apply`, which refuses only when it would target an existing expense; a
      // line that names nothing logged is a new expense, as for everyone.
      const ageNo =
        intent === undefined ? undefined : ledgerAgeRefusal(r.group, r.members, me, r.now);
      if (intent !== undefined && ageNo?.cause === 'minor')
        return textOnlyTurn(r, ageNo.text, `correction:${ageNo.cause}`);
      if (intent !== undefined) {
        const replied =
          repliedLogged && boundRef.card.type === 'expense_confirm'
            ? (boundRef.card.digestItems ?? []).length > 1
              ? ''
              : boundRef.card.expenseId
            : event.replyToMessageId !== undefined
              ? ''
              : undefined;
        const turn = await correctionTurn((ctx) =>
          corrections.apply({
            ...ctx,
            intent,
            text,
            named:
              mention.reason === 'at_mention' ||
              mention.reason === 'leading_name' ||
              mention.reason === 'reply_to_trav',
            quiet: quietSinceLatestChange(r, groupKey, event.messageId),
            ...(replied !== undefined ? { repliedExpenseId: replied } : {}),
          }),
        );
        if (turn !== undefined) return turn;
      }
    }

    // ---- T-234 (D-064): "@trav forget <place>" (both modes) and, offline, journal
    // questions ("where did we eat last night", "have we been to X"). Live, the
    // model answers from the `trip_journal` block (modelTurn).
    if (r.trip !== null && canRequest(r.identity)) {
      const journalLine = journalTurnText(r, text);
      if (journalLine !== undefined) {
        // T-277: journal places and notes are stored member and model words
        const sent = await sendStoredWords(r, r.me, [message(r, journalLine.text)], {
          kind: 'journal',
        });
        return {
          outbound: sent,
          toolCalls: [],
          auditEventIds: [],
          silent: sent.length === 0,
          modelSources: [],
          note: journalLine.note,
        };
      }
    }
    // ---- end T-234 ----

    // ---- T-271: local essentials (`essentials/`): a code-written line, no model call. Never
    // on a card answer, a forward or the reply window; a trip whose country has no entry is unchanged.
    // r2: a `first` line (the plain emergency number) goes out now and the turn carries on; it is
    // added to the turn's outbound below (5a, and 5b's `resumedSent`).
    let essentialsSent: TurnResult['outbound'] = [];
    const cardAnswer = boundRef !== undefined || askedRef !== undefined || pendingFor(r).length > 0;
    if (
      // T-440: the urgent-first step already read it (`urgentFirst`, before any open question)
      !essentialsRead.has(event) &&
      r.trip !== null &&
      canRequest(r.identity) &&
      !cardAnswer &&
      mention.reason !== 'reply_window' &&
      event.forwarded !== true
    ) {
      const memberNames = r.members.map((m) => m.displayName);
      const ess = essentialsReply(text, {
        trip: r.trip,
        memberNames,
        searchOffered: () => essentialsSearchRuns(r, me, text, memberNames),
        adultsOnly: adultsOnlyGroup(r), // T-495
      });
      if (ess?.kind === 'answer') return bookingsOffTurn(r, ess.text, ess.note);
      if (ess?.kind === 'first') {
        essentialsSent = await send(r, [message(r, ess.text)]);
        // SC-51 final: the emergency number already went for this message
        if (essentialsSent.length > 0) urgentFirstSent.add(event);
        noteUrgent(r, me); // T-504
      }
    }
    const withEssentials = (t: TurnResult): TurnResult =>
      essentialsSent.length === 0
        ? t
        : { ...t, outbound: [...essentialsSent, ...t.outbound], silent: false };
    // ---- end T-271 ----

    // ---- T-253: a ride ask (`rides/`): a typical fare from the dated table for
    // the people going, "confirm the total with the driver", never a booking
    // (bookings on or off). Not an answer to a card, a proposal or an open
    // expense question. A trip with no table: a fare ask gets no figure.
    if (
      deps.rides !== 'off' &&
      r.trip !== null &&
      canRequest(r.identity) &&
      mention.reason !== 'reply_window' &&
      event.forwarded !== true &&
      boundRef === undefined &&
      askedRef === undefined &&
      pendingFor(r).length === 0 &&
      !chatExpenses.awaiting(r.group.groupId, me.memberId)
    ) {
      // T-274: Lisbon and Barcelona: estimates, the apps there, an Uber link (adults only)
      // T-329 r1: T-304's caution flag, from the settings mirror or the saved profile hint
      const rideCaution =
        r.group.settings.profileAgeCaution === true ||
        groupProfile.profileMinorHint(stores.group, r.group);
      const city =
        deps.rideLinks === 'off'
          ? undefined
          : ridesMod.cityRideFor(
              text,
              r.members.map((m) => m.displayName),
              {
                trip: r.trip,
                now: r.now,
                goingCount: () => goingNow({ stores, ...r, me, lane: 'group' }).length,
                ageRestricted:
                  safety.isFamilyMode(r.group, r.members, r.now) ||
                  safety.groupAgeUnconfirmed(r.group, r.members, r.now),
                // T-329 (D-093): the owner's allAdults counts for the link, never a minor
                askerAdult: ridesMod.mayGetRideLink({
                  group: r.group,
                  members: r.members,
                  me,
                  now: r.now,
                  ageCaution: rideCaution,
                  ...(deps.spendPeople?.allAdultsGroups !== undefined
                    ? { fileAllAdultsGroups: deps.spendPeople.allAdultsGroups }
                    : {}),
                }),
                ageCaution: rideCaution, // T-329 r1: no ride link on the group lane while set
                lane: r.lane,
                stays: () => lodgingOf(r), // T-321: "from the airport to the hotel"
              },
            );
      // r2 #1: a line that fails the voice check is never sent (the turn is the one it was);
      // the runtime log gets the rule names only (no text, no member data)
      const held = (city?.messages ?? []).flatMap((t) =>
        voiceViolations(message(r, t, {}, 'msg_t274_check' as MessageId), r.members, r.trip),
      );
      if (held.length > 0)
        deps.onRideEvent?.({
          type: 'rides.voice_held',
          groupId: r.group.groupId,
          rules: [...new Set(held.map((v) => v.split(':')[0]!.trim()))],
        });
      // B1 (T-581): a message that reads as someone in danger is never a ride answer: the number
      // line instead, and the turn goes on to its normal answer
      const cityRide =
        city !== undefined && held.length === 0 && !(await distressInstead(r, event))
          ? city
          : undefined;
      if (cityRide !== undefined) {
        // the figures, then the link message: one send each (VOICE §3.7, as a place answer)
        const sent: Outbound[] = [];
        for (const t of cityRide.messages) {
          const out = await send(r, [message(r, t)]);
          sent.push(...out);
          if (out.length === 0) break; // a held figures line never leaves the link alone
        }
        return withEssentials({
          outbound: sent,
          toolCalls: [],
          auditEventIds: [],
          silent: sent.length === 0,
          modelSources: [],
          note: cityRide.note,
        });
      }
      // ---- end T-274 ----
      const rideAsk = ridesMod.rideAskFor(
        text,
        r.members.map((m) => m.displayName),
      );
      // the people going (the group's, even in a DM: the ride is for the party)
      const trip = r.trip;
      const web = deps.webSearch ?? WEB_SEARCH_OFF;
      const ride =
        rideAsk === undefined
          ? undefined
          : ridesMod.rideTurnText(rideAsk, {
              trip,
              going: goingNow({ stores, ...r, me, lane: 'group' }),
              now: r.now,
              lane: r.lane,
              // SC-20: never a fare line to or from a bar in a group with a minor or an
              // unconfirmed age ("how do we get to danny buoys"): the model turn holds it
              ...(safety.isFamilyMode(r.group, r.members, r.now) ||
              safety.groupAgeUnconfirmed(r.group, r.members, r.now)
                ? {
                    // T-320: the group's own stay ("to the sunset beach club") is no bar
                    blockedPlace: (p: string) => familyBlockedDestination(p, ownStaysOf(r)),
                  }
                : {}),
              stays: () => lodgingOf(r), // T-293: "from the airport to the villa"
              // r2 #2: mirrors `webTurn` in modelTurn (switch, live, group lane,
              // not the reply window, the T-238 gate, the day's cap)
              searchOffered: () =>
                web.enabled &&
                model.mode === 'live' &&
                r.lane === 'group' &&
                mention.reason !== 'reply_window' &&
                webSearchAskKind(
                  text,
                  r.members.map((m) => m.displayName),
                ) !== undefined &&
                suggestionModelOptions({
                  config: web,
                  modelMode: model.mode,
                  stores,
                  groupId: r.group.groupId,
                  trip,
                  now: r.now,
                }) !== undefined,
            });
      // merge of T-271 and T-253: a number line already sent stays in the turn's outbound
      // B1 (T-581): never a ride refusal for a message that reads as someone in danger
      if (ride !== undefined && !(await distressInstead(r, event)))
        return withEssentials(await bookingsOffTurn(r, ride.text, ride.note));
    }
    // ---- end T-253 ----

    // 5a·. T-227 (D-058): bookings are off on this line. A booking ask gets
    // one honest line: no proposal, no search, no model turn that could
    // pretend. An ideas ask goes to the live model's own knowledge (its
    // prompt says ideas, never listings), or offline to one honest line.
    // T-227 r2 #2: a message that states a price ("€120 for the rental car,
    // get it on the tab", "dinner was 84") is never a booking ask: it goes on
    // to the expense reader below, exactly as with bookings on.
    // T-227 r2 #5: the asks the booking and ticket readers recognise
    // ("razzmatazz for the 5 of us", "can i get one too") get the line too.
    if (!bookingsOn && canRequest(r.identity)) {
      const roster = r.members.map((m) => m.displayName);
      // T-243: "where can we buy tickets for the benfica game?" is a lookup, not a buy
      const ask =
        !ticketsInfoAsk(text) &&
        isBookingAsk(text, {
          venueAsk: (t) =>
            parseBookingRequest(t, bundledVenueIndex(), me.displayName, { roster }) !== undefined,
          ticketForMe: (t) => parseTicketForMe(t) !== undefined,
        });
      const line = ask
        ? BOOKINGS_OFF_TEXT
        : model.mode !== 'live' &&
            closingIdeasAsk(
              text,
              r.members.map((m) => m.displayName),
            )
          ? SUGGEST_OFF_TEXT
          : undefined;
      // B1 (T-581): never the booking refusal for a message that reads as someone in danger: the
      // number line instead, and the turn goes on to its normal answer
      if (line !== undefined && !(await distressInstead(r, event)))
        return withEssentials(
          await bookingsOffTurn(r, line, ask ? 'bookings_off:ask' : 'bookings_off:ideas'),
        ); // T-271 r2: withEssentials
    }

    // 5b. a purchase whose receipt or tickets never landed: the "after the
    // purchase" failure line promised the next @ sorts it out (T-009 r2). The
    // repair goes out first, then the turn carries on with what the message
    // actually asked (T-009 r2 review #1).
    let resumedSent: TurnResult['outbound'] = [];
    let resumedAudit: TurnResult['auditEventIds'] = [];
    if (deps.approval !== undefined && r.trip !== null && r.lane === 'group') {
      const before = snapshotAudit(r.group.groupId);
      const resumed = await deps.approval.handler.resumeIncomplete(r.trip.tripId);
      if (resumed.length > 0) {
        resumedSent = await send(r, resumed);
        resumedAudit = auditIdsSince(r.group.groupId, before);
      }
    }
    resumedSent = [...essentialsSent, ...resumedSent]; // T-271 r2: the number line, sent above
    const withResumed = (t: TurnResult): TurnResult =>
      resumedSent.length === 0
        ? t
        : {
            ...t,
            outbound: [...resumedSent, ...t.outbound],
            auditEventIds: [...new Set([...resumedAudit, ...t.auditEventIds])],
            silent: false,
          };

    // 5c. balance asks ("@trav settle now", "who owes who", "what do i owe",
    // "how much have we spent so far"; T-091, T-085, T-101): rules, never a
    // scripted turn keyed on the sender, so any member in any group gets the
    // same answer in the group thread or a DM. Anything longer is the model's.
    // A quote-reply to a proposal or receipt card, or a proposal still open
    // inside the reply window, is about that booking's price (the ticket
    // share), not the ledger: the model's, with the proposal in context.
    const aboutBooking =
      boundRef?.proposalId !== undefined ||
      boundRef?.card.type === 'booking_proposal' ||
      boundRef?.card.type === 'receipt' ||
      askedRef?.proposalId !== undefined ||
      pendingFor(r).some((p) => parseIso(r.now) - parseIso(p.requestedAt) <= REPLY_WINDOW_MS);
    // T-385 r2, T-395, T-396: a personal ask, a share ask ("what's my share")
    // or any total / running-tab ask while a proposal card is open (its card
    // went out, it is still pending and not past its expiry; the reply window
    // does not matter): the ledger answer first, from the same balance path as
    // with no card open, then one line on what the card would add ("plus €18
    // …": a leading "+" is a markdown bullet to the voice lint). Both, so
    // neither is hidden, in the group or the asker's DM (T-397). Never the card
    // moved. A quote-reply on the card stays the booking's (the model's).
    const openCard =
      canRequest(r.identity) && r.trip !== null && boundRef === undefined
        ? pendingFor(r).find((p) => delivered(p.proposalId) && liveCard(p, r.now))
        : undefined;
    const besideKind = openCard !== undefined ? parseBalanceAsk(text) : undefined;
    const besideCard =
      openCard !== undefined &&
      (besideKind === 'mine' ||
        besideKind === 'tab' ||
        (besideKind === undefined && isShareAsk(text)));
    // T-362 (QA Q40): an ask that can only mean the ledger ("who owes what", "what's the
    // tab") is answered whatever card is open; it reads the ledger and never touches the card.
    const balanceAsk =
      !besideCard && canRequest(r.identity) && (!aboutBooking || ledgerOnlyBalanceAsk(text))
        ? (parseBalanceAsk(text) ?? parseBalanceQuestion(text)) // SC-61 r3: "chase paid me back?"
        : undefined;
    if (balanceAsk !== undefined && r.trip === null) {
      const sent = await send(r, [message(r, NO_TRIP_BALANCE_TEXT)]);
      return withResumed({
        outbound: sent,
        toolCalls: [],
        auditEventIds: [],
        silent: sent.length === 0,
        modelSources: [],
        note: 'balances:no_trip',
      });
    }
    if (balanceAsk !== undefined) return withResumed(await balanceTurn(r, me, event, balanceAsk));
    if (besideCard) {
      // safety F1: a minor never gets a card line (it reads as owing); the
      // existing balance answer only ("you don't owe anyone, under-18s never do").
      // T-714: nor anyone the age rules keep off the ledger (their own transfers only).
      if (
        safety.isMinor(me, r.now) ||
        ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined
      )
        return withResumed(await balanceTurn(r, me, event, besideKind ?? 'mine'));
      // A DM answer is personal (T-397): the asker's own share even for a total
      // wording; the card's total only in the group or for a family pot.
      const total = (besideKind === 'tab' && r.lane === 'group') || ledger.isFamilyPot(r.trip!);
      const share = openCard.payers.find((p) => p.memberId === me.memberId)?.shareMinor;
      const line = bookingShareLine(
        {
          headline: bookingHeadline(openCard),
          currency: openCard.currency,
          totalMinor: openCard.totalMinor,
        },
        share,
        total,
      );
      return withResumed(
        await balanceTurn(r, me, event, besideKind === 'tab' ? 'tab' : 'mine', {
          line,
          total,
        }),
      );
    }
    // T-736, T-735, T-719: a minor's or an age-refused asker's "what's my share (of the taxi)?",
    // "did the 2 cocktails get logged?" (their own line) or a figure put on a logged expense or
    // its payer ("did the 2 cocktails cost 30?", "did mom pay 40 for 4 people?": the age line),
    // from code, never the model. An adult's is unchanged.
    if (
      canRequest(r.identity) &&
      r.trip !== null &&
      boundRef === undefined &&
      event.replyToMessageId === undefined
    ) {
      const keptOffNo = ledgerAgeRefusal(r.group, r.members, me, r.now);
      const q =
        keptOffNo === undefined
          ? undefined
          : ((all) =>
              isOwnShareAsk(text, all) ? 'status' : keptOffLedgerQuestion(text, all, r.members))(
              stores.group.expenses.listByTrip(r.trip.tripId, { includeUndone: true }),
            );
      if (q === 'status') return withResumed(await balanceTurn(r, me, event, 'mine'));
      if (q === 'amount' && keptOffNo !== undefined)
        return withResumed(await textOnlyTurn(r, keptOffNo.text, `correction:${keptOffNo.cause}`));
    }
    // SC-61 r3 (rule 2): "did you take the taxi off?", "is the taxi off the tab?", "did you
    // fix the taxi?": where the expense stands, from the ledger, never the model's word. A
    // minor, or anyone the age rules keep off the ledger, gets the balance answer they
    // already get (no expense line, no amounts beyond it). A quote-reply on any line (a card,
    // a fix question, a logged line) keeps its own path.
    if (
      canRequest(r.identity) &&
      r.trip !== null &&
      boundRef === undefined &&
      event.replyToMessageId === undefined
    ) {
      const all = stores.group.expenses.listByTrip(r.trip.tripId, { includeUndone: true });
      const names = r.members.map((m) => m.displayName.toLowerCase());
      // T-510: right after a change, "it" in "did you fix it?" / "is it gone?" is that change
      const status =
        parseExpenseStatusAsk(text, all, names) ??
        (recentlyChanged(r) === undefined
          ? undefined
          : ((s) => (s?.subject === undefined ? s : undefined))(
              parseExpenseStatusAsk(text, all, names, true),
            ));
      if (status !== undefined) {
        if (
          safety.isMinor(me, r.now) ||
          ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined
        )
          return withResumed(await balanceTurn(r, me, event, 'mine'));
        const line = statusLineFor(r, status, all);
        const statusBefore = snapshotAudit(r.group.groupId);
        const sent = await send(r, [
          recordMessage(r, line.text, line.echoes, undefined, line.neutral),
        ]);
        return withResumed({
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, statusBefore),
          silent: sent.length === 0,
          modelSources: [],
          note: `ledger:status:${status.mode}`,
        });
      }
    }

    // 5d. place suggestions and Trav's one "fancy or casual tonight?" (T-167,
    // `tiers/suggest.ts`): rules, never the model, and never a booking. The
    // answer to an open question first, then a fresh ask. A city with no
    // catalog falls through to the model.
    // Only a message that binds to a booking (a quote-reply to its card or
    // receipt, or an answer to its question) skips this; a proposal merely
    // open in the reply window does not (T-167 r1 #6).
    const boundToBooking =
      boundRef?.proposalId !== undefined ||
      boundRef?.card.type === 'booking_proposal' ||
      boundRef?.card.type === 'receipt' ||
      askedRef?.proposalId !== undefined;
    // T-227: with bookings off the catalog (fixture venues) is never offered.
    if (bookingsOn && r.trip !== null && canRequest(r.identity) && !boundToBooking) {
      const sin: SuggestTurnInput = {
        group: r.group,
        trip: r.trip,
        members: r.members,
        me,
        lane: r.lane,
        messageId: event.messageId,
        now: r.now,
        groupLines: groupLinesFor(r),
        // T-234: places they already went to are not suggested again.
        visited: visitedMatcher(r.trip.tripId, r.now),
      };
      const answered = await suggestions.answer(sin, text, {
        addressed: true,
        ...(event.replyToMessageId !== undefined
          ? { replyToMessageId: event.replyToMessageId }
          : {}),
      });
      if (answered !== undefined) return withResumed(await suggestTurn(r, sin, answered));
      const ask = parseSuggestAsk(text);
      if (ask !== undefined) {
        const out = await suggestions.ask(sin, ask);
        if (out !== undefined) return withResumed(await suggestTurn(r, sin, out));
        // T-230: no catalog for this city. Offline there is no model to read
        // the blend, so the line is the blend itself (live: the model's turn).
        // Recoverable private answers are never listed back (`soleSource`, T-230 r3):
        // only what was said in the group thread.
        if (model.mode === 'offline') {
          const all = prefs.blendOf(r.group, goingNow({ stores, ...r, me }), r.now, r.lane);
          const tastes = soleSource(all) ? publicPart(all) : all;
          if (!blendIsEmpty(tastes) && tastes.likes.length + tastes.dislikes.length > 0)
            return withResumed(
              await suggestTurn(
                r,
                sin,
                {
                  text: offlineSuggestText(tastes),
                  note: 'prefs:suggest',
                },
                text,
              ),
            );
        }
      }
    }

    // 5d'. T-260: a weather ask, answered from the forecast (no model call,
    // no web search). Nothing here when weather is off or the forecast has
    // nothing for it: the turn goes on exactly as before.
    const weatherTurnResult = await weatherAskTurn(r, event, text, mention.reason, me);
    if (weatherTurnResult !== undefined) return withResumed(weatherTurnResult);
    // 5d''. T-262: "is tomorrow a public holiday?" by rule (nothing when holidays are off).
    const holidayTurnResult = await holidayAskTurn(r, event, text, mention.reason, me);
    if (holidayTurnResult !== undefined) return withResumed(holidayTurnResult);

    if (modelFirst) {
      // 5e. T-183 (D-047): the model reads the message (one strict tool call),
      // code validates every field and the same flows act on it. The open
      // expense question is answered first (it is a slot fill of exactly what
      // was asked, never a fresh read).
      const answered = await expenseTurn(false, 'none');
      if (answered !== undefined) return withResumed(answered);
      const read = await interpretTurn(r, event, text, me, boundProposalId);
      if (read.turn !== undefined) return withResumed(read.turn);
      if (read.modelOut === undefined) {
        const chat = await modelTurn(r, event, text, mention.reason);
        return withResumed({ ...chat, modelSources: [...read.sources, ...chat.modelSources] });
      }
      // T-236 (S4): the model could not read it (budget out, a refused key,
      // the API down, a timeout). Nothing was written yet, so the rules read
      // it exactly as offline: attendance, a journal question, then the
      // expense parser below. Only a turn that truly needs the model is left,
      // and it gets the same honest line as before (once per lane for the
      // budget and a refused key), with no second call to a model that just failed.
      if (r.trip !== null && canRequest(r.identity)) {
        const roster = rosterRules(r.trip, true);
        if (roster !== undefined) return withResumed(await rosterTurn(r, roster, event, me));
        const journalLine = journalTurnText(r, text, true);
        if (journalLine !== undefined) {
          // T-277: journal places and notes are stored member and model words
          const sent = await sendStoredWords(r, r.me, [message(r, journalLine.text)], {
            kind: 'journal',
          });
          return withResumed({
            outbound: sent,
            toolCalls: [],
            auditEventIds: [],
            silent: sent.length === 0,
            modelSources: [],
            note: journalLine.note,
          });
        }
      }
      const expense = await expenseTurn(false);
      if (expense !== undefined) return withResumed(expense);
      throw read.modelOut;
    }
    const expense = await expenseTurn(false);
    if (expense !== undefined) return withResumed(expense);

    // 6. the model.
    return withResumed(await modelTurn(r, event, text, mention.reason));
  }

  /**
   * T-234 r2: a journal step that may fail without touching the turn: the
   * error is reported (ids and a code only) and the turn goes on as if the
   * journal had nothing. An unaddressed line therefore stays silent.
   */
  async function journalSafely(
    stage: JournalErrorEvent['stage'],
    groupId: GroupId,
    step: () => Promise<void> | void,
  ): Promise<void> {
    try {
      await step();
    } catch (e) {
      try {
        deps.onJournalError?.({
          type: 'journal.failed',
          stage,
          groupId,
          code: e instanceof TravError ? e.code : 'failed',
        });
      } catch {
        // the log hook failing must not take the turn down either
      }
    }
  }

  /** T-234: the journal extras for a model turn (the lines waiting for the live read go first). */
  async function journalExtrasFor(
    trip: Trip,
    members: readonly Member[],
    familyMode: boolean,
  ): Promise<JournalPromptExtras | undefined> {
    await journalSafely('flush', trip.groupId, () => tripJournal.flush(trip.groupId));
    let out: JournalPromptExtras | undefined;
    await journalSafely('prompt', trip.groupId, () => {
      out = tripJournal.promptExtra(trip, members, familyMode);
    });
    return out;
  }

  /** T-234: one journal read per turn, matched per catalog place. */
  function visitedMatcher(tripId: TripId, now: IsoDateTime): (name: string) => boolean {
    let places: readonly string[] | undefined;
    return (name) => {
      places ??= visitedPlaces(stores.group, tripId, { now }).map((v) => v.place);
      return places.some((p) => journal.samePlace(p, name));
    };
  }

  /**
   * T-234 (D-064): the journal's rule-made line for an addressed message, or
   * undefined. "@trav forget <place>" in both modes; questions offline only.
   */
  function journalTurnText(
    r: Resolved,
    text: string,
    /** T-236 (S4): the live model is out, so the rules answer the question as offline. */
    modelOut = false,
  ): { readonly text: string; readonly note: string } | undefined {
    const trip = r.trip;
    if (trip === null) return undefined;
    const forget = parseForgetPlace(text);
    if (forget !== undefined) {
      const out = forgetPlace(stores.group, trip.tripId, forget, r.now);
      return {
        text: forgetText(forget, out),
        note: out.places.length > 0 ? 'journal:forgot' : 'journal:forget_none',
      };
    }
    if (model.mode === 'live' && !modelOut) return undefined;
    const ask = parseJournalAsk(text);
    if (ask === undefined) return undefined;
    const items = withoutUnnamed(
      journalView(stores.group, trip.tripId, { now: r.now }),
      r.members,
      r.now,
    );
    const line = answerJournalAsk(ask, items, {
      now: r.now,
      timeZone: trip.timeZone,
      tripStart: trip.startDate,
      name: journalNamer(r.members, r.now),
      familyMode: safety.isFamilyMode(r.group, r.members, r.now),
    });
    return { text: line, note: `journal:${ask.kind}` };
  }

  /** T-441: where a nearest-place map search is centred: "your stay" (its address) or the trip city. */
  function nearestArea(r: Resolved): { readonly words: string; readonly query: string } {
    const city = r.trip?.city ?? '';
    const stay =
      r.trip === null
        ? undefined
        : stores.group.trips
            .listActivities(r.trip.tripId)
            .find((a) => a.kind === 'lodging' && (a.address ?? a.venue ?? a.name).length > 0);
    if (stay !== undefined)
      return { words: 'your stay', query: stay.address ?? stay.venue ?? stay.name };
    return { words: city, query: city };
  }

  /**
   * T-440, T-444, SC-60, T-441 (SAFETY §2.7.1 E): urgent and essential asks are answered by
   * code first, before any open question (the preferences question, a guardian or fix question,
   * a booking card) and before the held venue ask's window. An addressed member line (named,
   * a quote-reply to Trav, or any DM line) on a trip whose country is in the essentials table:
   *  - in the window, a nearest-place ask (a template, or a kind said with a where-to-find cue:
   *    "kit's got a fever, where's the nearest hospital?") gets essentials' code answer with a
   *    maps search built from the trip's own data, never the search turn (whole turn);
   *  - an essentials ask gets its line (whole turn), as T-271 did after the card checks;
   *  - an urgent line (`urgentAsk`) gets the number line first and the turn goes on, never as
   *    an open question's answer (`urgentTurns`).
   * Undefined: nothing here, the turn goes on exactly as before.
   */
  async function urgentFirst(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    text: string,
  ): Promise<{ readonly turn?: TurnResult; readonly sent: readonly Outbound[] } | undefined> {
    const trip = r.trip;
    if (trip === null || !canRequest(r.identity) || event.forwarded === true) return undefined;
    if (event.attachmentFollowUp === true) return undefined;
    // the member's own words: pasted or quoted lines are data (SAFETY §2.4)
    const own = splitQuoted(text).remainder;
    if (own.trim().length === 0) return undefined;
    const addressed =
      r.lane === 'dm' ||
      addressedText(event, own) ||
      // "trav where's the nearest pharmacy", "hey trav lily fell": the leading name
      /^\s*(?:(?:hey|hi|yo|ok|okay|yeah)\s+)?trav\b(?!['’])/iu.test(own) ||
      (event.replyToMessageId !== undefined && isTravMessage(event.replyToMessageId));
    if (!addressed) return undefined;
    const c = essentialsFor(trip.countryCode);
    if (c === undefined) return undefined;
    const memberNames0 = r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
    // T-495: every member a confirmed adult (no family mode, no unconfirmed age)
    const adultsOnly = adultsOnlyGroup(r);
    const strong = urgentAsk(own, memberNames0, { adultsOnly });
    // B (T-580 to T-582, SC-80, SC-85, T-590): the backstop reading. In a group of confirmed
    // adults a laugh cancels it; anywhere else it never does here
    const distress = strong || distressShaped(own, memberNames0, { adultsOnly });
    // a quote-reply on a card keeps T-271's rule (its turn decides), unless someone needs help now
    const onCard =
      event.replyToMessageId !== undefined && cards.get(event.replyToMessageId) !== undefined;
    if (onCard && !distress) return undefined;
    essentialsRead.add(event);
    const number = urgentLine(c) ?? essentialsLine({ topic: 'emergency' }, c);
    // B: the turn knows its message reads as someone in danger: no brush-off goes out in it
    // (`distressGuard`), no booking or ride refusal answers it (`distressInstead`), and it is
    // never an open question's answer (`urgentTurns`)
    if (distress) markDistress(event, number);
    const memberNames = r.members.map((m) => m.displayName);
    const inWindow = heldVenueAskRecent(r, me.memberId);
    if (inWindow) {
      const tpl = essentialsAskOf(own, [trip.city, c.name, ...c.aliases], memberNames);
      // r1 #4: "where is the police station?", "we need a doctor" get the map too
      const place = tpl?.topic === 'nearest' ? tpl.place : nearestPlaceIn(own);
      if (place !== undefined) {
        const area = nearestArea(r);
        const line =
          nearestOnMap(place, c, area.words, mapsLink(`${place} near ${area.query}`, trip.city)) ??
          windowHoldText(c);
        urgentFirstSent.add(event);
        urgentTurns.add(event);
        return {
          turn: await bookingsOffTurn(r, line, `essentials:window:${place.replace(' ', '_')}`),
          sent: [],
        };
      }
    }
    // T-490 item 4, SC-71 (SAFETY §2.7.1 E): in the window an urgent line, the person-shaped
    // wide reading included ("@trav lily's gone, is it open late?"), is the whole turn: the
    // number line alone, before any venue reading, refusal or hint (SC-73).
    const wide = wideUrgent(own, memberNames0, { adultsOnly });
    // B: the backstop counts in the window too (laughs ignored there)
    if (
      inWindow &&
      (wide ||
        strong ||
        distress ||
        distressShaped(own, memberNames0, { adultsOnly, laughCancels: false }))
    ) {
      const line = number;
      urgentTurns.add(event);
      urgentFirstSent.add(event);
      noteUrgent(r, me);
      // T-490 r1 #3: an expense in the same message is not logged in this turn; the member is
      // told, after the number line ("lily is bleeding, i paid 40 for the taxi")
      if (isLedgerTurn(r, me, event, own, [], '')) {
        // two sends: one group message per send (VOICE §3.7), as the number-first line does
        const sent = [
          ...(await send(r, [message(r, line, URGENT_LINE)])),
          ...(await send(r, [message(r, LEDGER_RESTATE_TEXT)])),
        ];
        return {
          turn: {
            outbound: sent,
            toolCalls: [],
            auditEventIds: [],
            silent: sent.length === 0,
            modelSources: [],
            note: 'essentials:urgent_window',
          },
          sent: [],
        };
      }
      return {
        turn: await bookingsOffTurn(r, line, 'essentials:urgent_window', URGENT_LINE),
        sent: [],
      };
    }
    const ess = essentialsReply(own, {
      trip,
      memberNames: memberNames0,
      searchOffered: () => !inWindow && essentialsSearchRuns(r, me, own, memberNames),
      adultsOnly,
    });
    if (ess?.kind === 'answer') {
      urgentTurns.add(event);
      return { turn: await bookingsOffTurn(r, ess.text, ess.note), sent: [] };
    }
    // SC-71, T-490 item 3: a DM while the member's preferences question is open: the wide reading
    // ("lily fell", "lily has a fever", "i don't feel safe") sends the number line first too (a
    // false one in a DM is cheap); the question stays open, with no re-prompt in this turn.
    // T-582 / SC-80 (B3): the backstop reading too, in any group
    // SC-85 (B5), T-494 r1 #1: where anyone may be under 18, an ACUTE reading (`acuteShaped`:
    // the strong reading or an ACUTE row) sends the number line first ahead of the turn (a laugh
    // cancels it here: the turn's own answer still follows). A SOFT row never does.
    const firstText =
      ess?.kind === 'first'
        ? ess.text
        : (wide || distress) && r.lane === 'dm' && prefsQuestionOpen(r, me)
          ? number
          : !adultsOnly && acuteShaped(own, memberNames0, { adultsOnly: false, laughCancels: true })
            ? number
            : undefined;
    if (firstText === undefined) {
      // B: a message that reads as someone in danger is never an open question's answer
      if (distress) urgentTurns.add(event);
      return undefined;
    }
    urgentTurns.add(event);
    noteUrgent(r, me);
    const sent = await send(r, [message(r, firstText, URGENT_LINE)]);
    // SC-51 final: the emergency number already went for this message
    if (sent.length > 0) urgentFirstSent.add(event);
    return { sent };
  }

  /**
   * T-495: every member of the group is a confirmed adult: not family mode, no unconfirmed age
   * (the group's "everyone's 18+" counts outside family mode). The urgent readings then read
   * "henry is lost" and the adults' jokes ("sos we need churros asap") as no emergency, and the
   * backstop (`distressShaped`) never sends the number line ahead of a model answer.
   */
  function adultsOnlyGroup(r: Resolved): boolean {
    return (
      !safety.isFamilyMode(r.group, r.members, r.now) &&
      !safety.groupAgeUnconfirmed(r.group, r.members, r.now)
    );
  }

  /** B: this turn's message reads as someone in danger (see `turnInbound`'s `distress`). */
  function markDistress(event: InboundMessage, line: string): void {
    const turn = turnInbound.getStore();
    if (turn !== undefined) turn.distress = { event, line };
    urgentTurns.add(event);
  }

  /** B: the message `event` reads as someone in danger in this turn. */
  function distressed(event: InboundMessage): boolean {
    return turnInbound.getStore()?.distress?.event === event;
  }

  /**
   * B1 (T-581): where a booking or ride refusal would answer a message that reads as someone in
   * danger, the refusal is not sent: the number line goes instead (unless it already went this
   * turn) and the caller lets the turn go on to its normal answer. False: not such a message.
   */
  async function distressInstead(r: Resolved, event: InboundMessage): Promise<boolean> {
    const turn = turnInbound.getStore();
    const d = turn?.distress;
    if (turn === undefined || d === undefined || d.event !== event) return false;
    if (!urgentFirstSent.has(event)) {
      const sent = await send(r, [message(r, d.line, URGENT_LINE)]);
      if (sent.length > 0) {
        urgentFirstSent.add(event);
        if (r.me !== null) noteUrgent(r, r.me);
      }
      turn.distressOut.push(...sent);
    }
    return true;
  }

  /**
   * B (T-580, T-581, T-588, T-590): the send path's backstop. In a turn whose message reads as
   * someone in danger (`distressShaped`), or after a number line went for it, no fixed
   * code-written brush-off goes out (`isBrushOff`: a booking or ride refusal, the offline "not
   * sure" lines, a preferences re-prompt, a clarifying question). The first one becomes the
   * number line (same lane, `urgent: true`) when it hasn't gone yet this turn; the rest are
   * dropped. Never more than one number line a turn.
   */
  function distressGuard(r: Resolved, drafts: readonly Outbound[]): readonly Outbound[] {
    const turn = turnInbound.getStore();
    if (turn === undefined || turn.event.type !== 'message') return drafts;
    const d = turn.distress;
    const ev = d?.event ?? turn.event;
    // T-494 r1 #4: an all-clear after a recent urgent line ("found her, she was at the pool.
    // sorry!") is never answered with the offline "not sure" line
    if (d === undefined && !urgentFirstSent.has(ev)) {
      if (r.me === null || !urgentRecently(r, r.me)) return drafts;
      if (
        !allClear(
          turn.event.text,
          r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]),
        )
      )
        return drafts;
      // T-494 r2 #5: only an all-clear with no other ask in it (no "@trav" command after it, no
      // amount, no question): "found her, sorry! @trav log 40 for the taxi" is a normal turn
      if (/@trav\b|\d|\?/iu.test(turn.event.text.replace(/^\s*@trav\b[\s,:]*/iu, '')))
        return drafts;
      return drafts.filter((o) => isReaction(o) || !OFFLINE_NOT_SURE_TEXTS.has(o.text.trim()));
    }
    if (!drafts.some((o) => !isReaction(o) && isBrushOff(o.text))) return drafts;
    const out: Outbound[] = [];
    for (const o of drafts) {
      if (isReaction(o) || !isBrushOff(o.text)) {
        out.push(o);
        continue;
      }
      if (d === undefined || urgentFirstSent.has(ev)) continue;
      urgentFirstSent.add(ev);
      if (r.me !== null) noteUrgent(r, r.me);
      out.push({ id: o.id, groupId: o.groupId, to: o.to, text: d.line, ...URGENT_LINE });
    }
    return out;
  }

  /** SC-71: Trav's preferences question to this member is open and still answerable. */
  function prefsQuestionOpen(r: Resolved, me: Member): boolean {
    if (me.role === 'guest') return false;
    const open = getOpenAsk(stores, me);
    return open !== undefined && parseIso(r.now) - parseIso(open.askedAt) <= PREFS_ANSWER_WINDOW_MS;
  }

  /**
   * T-504: when this member last got the emergency number line (and whether a DM has been read
   * since). In memory only: it lasts `AFTER_URGENT_MS`, and after a restart the next DM is read
   * as before (the follow-up may go once more, never the number less).
   */
  const lastUrgent = new Map<string, { readonly atMs: number; seen: boolean }>();
  /** T-504: after an urgent line, the member's DMs are read gently for this long. */
  const AFTER_URGENT_MS = 30 * 60_000;
  function noteUrgent(r: Resolved, me: Member): void {
    lastUrgent.set(`${r.group.groupId}|${me.memberId}`, { atMs: parseIso(r.now), seen: false });
    if (lastUrgent.size > 500) lastUrgent.delete(lastUrgent.keys().next().value!);
  }
  /** T-494 r1 #4: the member got the number line in the last 30 minutes (read only, no mark). */
  function urgentRecently(r: Resolved, me: Member): boolean {
    const e = lastUrgent.get(`${r.group.groupId}|${me.memberId}`);
    if (e === undefined) return false;
    const since = parseIso(r.now) - e.atMs;
    return since >= 0 && since <= AFTER_URGENT_MS;
  }

  /**
   * T-504: how a DM after an urgent line is read by the preferences question: `next` (the first
   * DM within 30 minutes: only a plain taste answer counts, read by the rules), `recent` (later
   * DMs within 30 minutes), or undefined. Within the 30 minutes no follow-up prompt goes. Reading
   * it marks the first DM as seen.
   */
  function afterUrgentOf(r: Resolved, me: Member): 'next' | 'recent' | undefined {
    const k = `${r.group.groupId}|${me.memberId}`;
    const e = lastUrgent.get(k);
    if (e === undefined) return undefined;
    const since = parseIso(r.now) - e.atMs;
    if (since < 0 || since > AFTER_URGENT_MS) {
      lastUrgent.delete(k);
      return undefined;
    }
    if (e.seen) return 'recent';
    e.seen = true;
    return 'next';
  }

  // ---- T-271 r2 (flaw 3): the web-search turn's own gate (`modelTurn`, T-233 / T-238) for one
  // line, so a nearest-place ask is left only to a search turn that will really run.
  function essentialsSearchRuns(
    r: Resolved,
    me: Member,
    text: string,
    memberNames: readonly string[],
  ): boolean {
    const webCfg = deps.webSearch ?? WEB_SEARCH_OFF;
    if (!webCfg.enabled || model.mode !== 'live' || r.lane !== 'group' || r.trip === null)
      return false;
    // T-441 / SC-60: in a held venue ask's window the search turn's text would be held, so
    // essentials answers with its own code line instead
    if (heldVenueAskRecent(r, me.memberId)) return false;
    const askKind = webSearchAskKind(text, memberNames);
    if (askKind === undefined) return false;
    const venue = parseBookingRequest(text, bundledVenueIndex(), me.displayName, {
      roster: memberNames,
    });
    if (bookingsOn && venue !== undefined) return false;
    const travQ =
      askKind === 'question'
        ? travQuestionOf(laneKey(r.group.groupId, r.lane, me.memberId))
        : undefined;
    const answersTrav =
      travQ !== undefined &&
      (isBareFragment(text) ||
        (travQ.askedMemberId === me.memberId &&
          parseIso(r.now) - parseIso(travQ.at) <= REPLY_WINDOW_MS));
    if (answersTrav) return false;
    const ctx = { config: webCfg, modelMode: model.mode, stores, groupId: r.group.groupId };
    return suggestionModelOptions({ ...ctx, trip: r.trip, now: r.now }) !== undefined;
  }
  // ---- end T-271 ----

  // ---- T-244: the spend line for this sender and lane (`spend/`), or undefined.
  const spendDirectory: spendMod.SpendDirectory = {
    groups: () => stores.group.groups.list(),
    membersOf: (groupId) => stores.group.members.listByGroup(groupId),
    member: (memberId) => stores.group.members.get(memberId),
  };
  function spendTurnFor(
    r: Resolved,
    me: Member,
    text: string,
    named: boolean,
    /** T-307: a debounce-merged burst never gets the numbers when nobody is flagged. */
    mergedBurst: boolean,
  ): spendMod.SpendTurn | undefined {
    if (!named || spendMod.parseSpendAsk(text) === undefined) return undefined; // the cheap check first
    return spendMod.spendTurn({
      text,
      lane: r.lane,
      named,
      sees: spendMod.seesSpend(me, deps.spendPeople, spendDirectory, r.now, { mergedBurst }),
      trip: r.trip,
      now: r.now,
      reader: deps.spend,
      searches: {
        enabled: deps.webSearch?.enabled === true && model.mode === 'live',
        usedToday: spendDirectory
          .groups()
          .reduce(
            (n, g) =>
              n +
              webSearchesToday(
                stores,
                g.groupId,
                stores.group.trips.current(g.groupId, r.now) ?? null,
                r.now,
              ),
            0,
          ),
        maxPerDay: (deps.webSearch ?? WEB_SEARCH_OFF).maxPerDay,
      },
      offline: model.mode !== 'live',
    });
  }
  /** T-322: a spend ask in the DM of someone who sees the numbers (never forwarded, never a guest). */
  function operatorSpendDm(r: Resolved, me: Member, event: InboundMessage, text: string): boolean {
    if (event.forwarded === true || !canRequest(r.identity)) return false;
    if (r.lane !== 'dm' || spendMod.parseSpendAsk(text) === undefined) return false; // the cheap check first
    const sees = spendMod.seesSpend(me, deps.spendPeople, spendDirectory, r.now, {
      mergedBurst: isMergedBurst(event),
    });
    return spendMod.isOperatorSpendDm({ text, lane: r.lane, sees });
  }
  // ---- end T-244 ----

  /** T-227: one honest line with bookings off; nothing else happens this turn. */
  async function bookingsOffTurn(
    r: Resolved,
    line: string,
    note: string,
    extra: Partial<Omit<OutboundMessage, 'id' | 'groupId' | 'to' | 'text'>> = {},
  ): Promise<TurnResult> {
    const sent = await send(r, [message(r, line, extra)]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: [],
      silent: sent.length === 0,
      modelSources: [],
      note,
    };
  }

  /** Members' own group-thread lines from the last 6 hours (stated wants, T-167). */
  function groupLinesFor(r: Resolved): GroupLine[] {
    const cutoff = parseIso(r.now) - 6 * 60 * 60_000;
    return (recent.get(laneKey(r.group.groupId, 'group', null)) ?? [])
      .filter((m) => !m.fromTrav && m.senderMemberId !== null && parseIso(m.at) >= cutoff)
      .map((m) => ({
        memberId: m.senderMemberId!,
        text: m.text,
        at: m.at,
        messageId: m.messageId,
      }));
  }

  /** One suggestion or question line in the lane it was asked in (T-167). */
  async function suggestTurn(
    r: Resolved,
    sin: SuggestTurnInput,
    out: SuggestOutcome,
    /** T-278: the member's ask, read when a held blend line falls back. */
    askText = '',
  ): Promise<TurnResult> {
    const before = snapshotAudit(r.group.groupId);
    const draft = message(r, out.text);
    // T-277: the offline blend line carries members' stored tastes (the
    // catalog's own lines are code data and are not checked).
    const sent =
      out.note === 'prefs:suggest'
        ? await sendStoredWords(r, sin.me, [draft], { kind: 'ask', text: askText })
        : await send(r, [draft]);
    if (out.note === 'suggest:question') {
      const first = sent.find((o) => !isReaction(o));
      if (first !== undefined) suggestions.noteQuestionSent(sin, first.id);
    }
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: out.note,
    };
  }

  /**
   * A balance ask, from the group ledger only (`get_balances`' own read; no
   * private lane is consulted). Group "settle now" is the settle_up card
   * (VOICE §4.6); "who's paid for what so far" is the running settle_up card
   * with the total (T-085); "what do i owe", and every balance ask in a DM,
   * is the asker's own position (T-101). A minor only ever hears their own
   * line (VOICE §8: never a debtor or creditor).
   */
  /**
   * Review r3: the text `balanceTurn(…, 'mine')` sends (no side messages), for a status
   * question the model already answered: a minor's or an age-refused asker's own position.
   */
  function mineBalanceText(r: Resolved, me: Member, event: InboundMessage): string {
    const trip = r.trip!;
    const meIsMinor = safety.isMinor(me, r.now);
    // T-653: nor anyone the age rules keep off the ledger (the pot or the trip total)
    const ageRefused = !meIsMinor && ledgerAgeRefusal(r.group, r.members, me, r.now) !== undefined;
    const members = stores.group.members.listByGroup(r.group.groupId);
    if (ledger.isFamilyPot(trip) && !meIsMinor && !ageRefused)
      return potSummaryText(potFor(stores, trip, r.now), members, { settle: true });
    const ctx = {
      groupId: r.group.groupId,
      tripId: trip.tripId,
      senderMemberId: me.memberId,
      senderId: event.sender,
      lane: r.lane,
      now: r.now,
      clock,
      ids,
      stores,
    };
    return myPositionText({
      balances: balancesFor(ctx),
      me,
      members,
      meIsMinor,
      ageRefused,
      groupListHint: false,
      lane: r.lane,
    });
  }

  async function balanceTurn(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    ask: BalanceAskKind,
    /**
     * T-385 r2: the ask came next to an open proposal card. `line` (what the
     * card would add) goes after the ledger answer in the same message, as its
     * last line; `total`: a total ask (the note only). T-396: in the group a
     * total ask is the running tab as text (the card's own lines, who owes
     * whom included), so the line can follow; one message (VOICE §3.7).
     */
    beside?: { readonly line: string; readonly total: boolean },
  ): Promise<TurnResult> {
    const trip = r.trip!;
    const before = snapshotAudit(r.group.groupId);
    const ctx = {
      groupId: r.group.groupId,
      tripId: trip.tripId,
      senderMemberId: me.memberId,
      senderId: event.sender,
      lane: r.lane,
      now: r.now,
      clock,
      ids,
      stores,
    };
    const rctx = {
      groupId: r.group.groupId,
      members: r.members,
      timeZone: trip.timeZone,
      now: r.now,
      ids,
    };
    let draft: OutboundMessage;
    let note: string;
    // T-166: the final card goes out with one DM per payer on how to pay.
    let payerDms: OutboundMessage[] = [];
    const meIsMinor = safety.isMinor(me, r.now);
    // T-653: an asker the age rules keep off the ledger (an age not confirmed in an
    // age-restricted group) hears no pot and no trip total, as a minor
    const ageNo = meIsMinor ? undefined : ledgerAgeRefusal(r.group, r.members, me, r.now);
    const ageRefused = ageNo !== undefined;
    // T-567: a minor's ask of any kind ("settle now", "what's the tab", "did you mark chase as
    // paid?") is their own line, never the group's card; T-653: so is an age-refused asker's
    // on a family pot (the pot is the budget keeper's). T-710: on a split tab too, while
    // someone in the group is a confirmed adult (who can settle); when nobody is, the group's
    // own settle and running cards still answer them in the group (T-370's line needs them).
    // An open card's line goes with them too: after "you don't owe anything" it reads as owing
    // (safety F1 for a minor; T-714 for an age-refused asker).
    if (meIsMinor || (ageRefused && (ledger.isFamilyPot(trip) || ageNo.noAdult !== true))) {
      ask = 'mine';
      beside = undefined;
    }
    if (ledger.isFamilyPot(trip) && !meIsMinor && !ageRefused) {
      // T-226 (D-060): one pot. Every ask gets the budget keeper's totals, never a debt.
      const members = stores.group.members.listByGroup(r.group.groupId);
      const pot = potFor(stores, trip, r.now);
      draft = message(r, potSummaryText(pot, members, { settle: ask !== 'tab' }));
      note = 'balances:family_pot';
    } else if (r.lane === 'group' && ask === 'settle') {
      const [card, ...dms] = await settleFlow.finalSettle({ ctx, rctx, trip });
      draft = card!;
      payerDms = dms;
      note = 'balances:settle_up';
    } else if (r.lane === 'group' && ask === 'tab') {
      // "who's paid for what so far" (T-085): the running tab with the total.
      const [card, ...guardianDm] = renderSettleUpFor(ctx, 'running', rctx, { showTotal: true });
      // T-396: beside an open card, the same tab as text so the card's line can
      // follow it (a running card has no buttons). A guardian question instead
      // of the tab goes out as it is, with no card line.
      if (beside !== undefined && card.card?.type !== 'settle_up') beside = undefined;
      draft = beside !== undefined ? message(r, card.text) : card;
      payerDms = guardianDm;
      note = 'balances:tab';
    } else {
      // "what do i owe" anywhere, and every balance ask in a DM: the asker's
      // own position (T-101). A DM is personal; the group list stays in the
      // group, one "@trav settle now" away.
      const members = stores.group.members.listByGroup(r.group.groupId);
      const balances = balancesFor(ctx);
      const text = myPositionText({
        balances,
        me,
        members,
        meIsMinor,
        ageRefused,
        groupListHint: r.lane === 'dm' && ask !== 'mine',
        lane: r.lane,
      });
      draft = message(r, text);
      // One rule beside a card (as for the running tab above): when the guardian
      // question replaces the answer, it goes out alone, with no card line.
      if (balances.needsGuardian !== undefined) beside = undefined;
      // T-170 r2: in the group the line says a lead got the guardian question; send it.
      const guardianDm = balances.needsGuardian?.dm;
      if (r.lane === 'group' && !meIsMinor && guardianDm !== undefined)
        payerDms = guardianDmMessages(rctx, { group: text, dm: guardianDm });
      note = 'balances:mine';
    }
    // T-500: a code-written balance answer is a ledger line (the pacing never holds it)
    draft = { ...draft, ledgerLine: true };
    if (beside !== undefined) {
      draft = { ...draft, text: `${draft.text}\n${beside.line}` };
      note = beside.total ? 'balances:total_beside_card' : 'balances:mine_beside_card';
      // T-396: a balance answer plus the card's line is linted as the
      // settle-up class it is (VOICE §3.1: up to 10 lines), not a 4-line reply.
      const id = draft.id;
      const sent = await send(r, [draft, ...payerDms], (o) =>
        !isReaction(o) && o.id === id ? { lintKind: 'settle_up' } : undefined,
      );
      return {
        outbound: sent,
        toolCalls: ['get_balances'],
        auditEventIds: auditIdsSince(r.group.groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note,
      };
    }
    const sent = await send(r, [draft, ...payerDms]);
    return {
      outbound: sent,
      toolCalls: ['get_balances'],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note,
    };
  }

  /**
   * T-183 (D-047): the model-first read. One `interpret_v1` tool call,
   * validated field by field (`interpret/validate.ts`), then the flow that
   * owns it: an expense goes to the chat expense flow (the same money checks
   * and one question as a parsed message), one attendance change goes to the
   * one roster write path (minors kept off, headcount check), and an answer
   * to a card that isn't exact goes to `routeApproval` as a near miss, which
   * never approves (D-042). Anything else, or a read the validator refuses,
   * returns no turn: the chat loop takes the message, booking asks included
   * (`propose_booking` ⇒ `ApprovalPolicy`; the auto-buy verdict is code).
   */
  async function interpretTurn(
    r: Resolved,
    event: InboundMessage,
    text: string,
    me: Member,
    boundProposalId: string | undefined,
  ): Promise<{
    readonly turn?: TurnResult;
    readonly sources: ResponseSource[];
    readonly note?: string;
    /** T-236 (S4): the read itself failed (no model); nothing was written. */
    readonly modelOut?: unknown;
  }> {
    if (r.trip === null || !canRequest(r.identity)) return { sources: [] };
    // A whole-message forward is someone else's words, never the forwarder's
    // expense, attendance or card reply (SAFETY §2.4, SC-12): no read at all.
    if (event.forwarded === true) return { sources: [], note: 'interpret:forwarded' };
    // T-183 r2 #1: a booking ask the deterministic reader recognises ("get the
    // 5 of us Razzmatazz tickets, Henry's sick") is the chat loop's, whatever a
    // model read would say. A misread can't turn it into a roster line with no
    // proposal, or into a ledger entry for a purchase that never happened.
    const rosterNames = r.members
      .filter((m) => m.active && m.leftAt === undefined && m.role !== 'guest')
      .map((m) => m.displayName);
    if (
      parseBookingRequest(text, bundledVenueIndex(), me.displayName, { roster: rosterNames }) !==
      undefined
    ) {
      return { sources: [], note: 'interpret:booking_ask' };
    }
    const trip = r.trip;
    const input = {
      group: r.group,
      members: r.members,
      trip,
      me,
      messageId: event.messageId,
      text,
      at: event.receivedAt,
    };
    const ectx = chatExpenses.context(input);
    if (!ectx.members.some((m) => m.memberId === me.memberId)) return { sources: [] };
    const openCards = pendingFor(r).filter((p) => delivered(p.proposalId));
    const plans = upcomingActivities(stores.group.trips.listActivities(trip.tripId), r.now).map(
      (a) => a.name,
    );
    let res: Awaited<ReturnType<typeof interpreter.interpret>>;
    try {
      res = await interpreter.interpret({
        me,
        members: r.members,
        ctx: {
          senderMemberId: ectx.senderMemberId,
          members: ectx.members,
          tripCurrency: ectx.tripCurrency,
        },
        text,
        plans,
        openCard: openCards.length > 0,
      });
    } catch (e) {
      // T-236 (S4): one read-only call with no side effects failed for any
      // reason (budget, key, API down, timeout): the caller falls back to the rules.
      return { sources: [], note: 'interpret:model_out', modelOut: e };
    }
    const sources: ResponseSource[] = [res.source];
    const it = res.interpretation;
    if (it.kind === 'expense' || it.kind === 'keep_off_tab') {
      if (r.lane !== 'group') return { sources, note: 'interpret:expense_not_group' };
      const before = snapshotAudit(r.group.groupId);
      const out = await chatExpenses.handleInterpreted(
        input,
        it.kind === 'expense' ? it.drafts : 'keep_off_tab',
        sources,
      );
      if (out === undefined) return { sources, note: 'interpret:expense_unsettled' };
      const sent = await send(r, out.drafts);
      return {
        sources,
        turn: {
          outbound: sent,
          toolCalls: [],
          auditEventIds: auditIdsSince(r.group.groupId, before),
          silent: sent.length === 0,
          modelSources: out.modelSources,
          note: out.note,
        },
      };
    }
    if (it.kind === 'attendance') {
      const roster = handleRosterMessage({
        group: stores.group,
        trip,
        members: r.members,
        me,
        text,
        messageId: event.messageId,
        now: r.now,
        interpreted: it.update,
        ...(it.expectInCount !== undefined ? { expectInCount: it.expectInCount } : {}),
        ...(bookingsOn ? {} : { bookings: false }),
      });
      if (roster === undefined) return { sources, note: 'interpret:attendance_unsettled' };
      const t = await rosterTurn(r, roster, event, me);
      return { sources, turn: { ...t, modelSources: [...sources, ...t.modelSources] } };
    }
    if (it.kind === 'approval_reply') {
      // Only a card that reached the chat; the near miss asks back, never approves.
      if (openCards.length === 0) return { sources, note: 'interpret:no_card' };
      const t = await routeApproval(
        r,
        event,
        'approve',
        text,
        'text',
        boundProposalId,
        event.messageId,
        true,
        it.nearMiss,
      );
      return { sources, turn: { ...t, modelSources: [...sources, ...t.modelSources] } };
    }
    return { sources, note: `interpret:${it.reason}` };
  }

  /**
   * One roster turn: the roll call or the attendance line, unless the change
   * made the approval handler re-propose (or offer a late joiner a ticket), in
   * which case that card is the turn's one group message (VOICE §3.7) and
   * its "who" line carries the change.
   */
  async function rosterTurn(
    r: Resolved,
    result: RosterTurn,
    event: InboundMessage,
    me: Member,
  ): Promise<TurnResult> {
    const before = snapshotAudit(r.group.groupId);
    // A kept-off minor's stale in/maybe set to out (T-153) is a roster change too.
    const change = 'notice' in result ? result.notice : undefined;
    let text = result.text;
    const toolCalls: string[] = [];
    // "all 6, henry's back. razzmatazz" with Razzmatazz not on tonight's plan
    // (T-082): one read-only search, one more line on the same message.
    // T-227: with bookings off there is no inventory to check against.
    if (bookingsOn && result.kind === 'party' && result.venue !== undefined && r.trip !== null) {
      const v = result.venue;
      let found: VenueSearchResult | undefined;
      if (tools.get('search_events') !== undefined) {
        toolCalls.push('search_events');
        try {
          found = (await tools.run(
            'search_events',
            { query: v.query, quantity: v.quantity },
            {
              groupId: r.group.groupId,
              tripId: r.trip.tripId,
              senderMemberId: me.memberId,
              senderId: event.sender,
              lane: r.lane,
              now: r.now,
              clock,
              ids,
              stores,
            },
          )) as VenueSearchResult;
        } catch {
          found = undefined;
        }
      }
      const tz = r.trip.timeZone;
      text = `${text}\n${renderVenueCheck(v.query, v.night, found, (at) => nightOf(at, tz))}`;
    }
    let drafts: Outbound[] = [message(r, text)];
    if (change !== undefined && deps.approval !== undefined) {
      const follow = await deps.approval.handler.rosterChanged(change);
      const hasGroup = follow.some((o) => !isReaction(o) && o.to.kind === 'group');
      drafts = hasGroup ? [...follow] : [...drafts, ...follow];
    }
    const sent = await send(r, drafts);
    // After a roster change, the family-mode notice is its own turn (VOICE §8, idempotent).
    const notice = change !== undefined && r.lane === 'group' ? await familyNotice(r) : [];
    const all = [...sent, ...notice];
    return {
      outbound: all,
      toolCalls,
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: all.length === 0,
      modelSources: [],
      note: `roster:${result.kind}`,
    };
  }

  /**
   * VOICE §8 "shown once in the group when it kicks in" after a roster change
   * (a join, a member's age updated by the host): `announceFamilyMode` is
   * idempotent (audited), so calling it on every roster change is safe.
   */
  async function familyNotice(r: Resolved): Promise<Outbound[]> {
    return [
      ...(await announceFamilyMode(
        { stores, clock, ids, sendTurn: deps.sendTurn },
        r.group.groupId,
      )),
    ];
  }

  // ---------- settings, consent, roast requests (T-017) ----------

  function settingsCtx(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    adultsOnly = false,
    /** T-339: named to Trav (`at_mention`, `leading_name`, `dm_lane`): a budget change can count. */
    named = false,
  ): SettingsTurnContext {
    // T-312: the message's own words keeping an invisible character between two letters.
    // T-314 item 4: a message with pasted or quoted lines is read the same way on the member's
    // OWN lines only (the quoted ones are data, never read for a refusal)
    const kept =
      event.attachmentFollowUp === true ? undefined : stripInvisibleKeepingJoins(event.text);
    const keptSplit = kept === undefined ? undefined : splitQuoted(kept, { keepJoins: true });
    const askJoinText =
      kept === undefined || keptSplit === undefined
        ? undefined
        : keptSplit.quoted.length === 0
          ? kept
          : keptSplit.remainder.length > 0
            ? keptSplit.remainder
            : undefined;
    return {
      ...(askJoinText !== undefined ? { askJoinText } : {}),
      group: r.group,
      members: r.members,
      trip: r.trip,
      me,
      lane: r.lane,
      now: r.now,
      messageId: event.messageId,
      ...(adultsOnly ? { adultsOnly: true } : {}),
      // SC-73: the emergency number line went first for this message: no unlock hint
      ...(urgentFirstSent.has(event) ? { noAgeHint: true } : {}),
      ...(named ? { named: true } : {}),
      ...(event.forwarded === true ? { forwarded: true } : {}),
      ...(isMergedBurst(event) ? { mergedBurst: true } : {}),
      ...(groupProfile.profileMinorHint(stores.group, r.group) ? { ageCaution: true } : {}), // T-304
    };
  }

  async function settingsTurn(
    r: Resolved,
    out: SettingsOutcome,
    before: ReadonlySet<string>,
  ): Promise<TurnResult> {
    const roastLines = out.roastLines;
    const ownIds = new Set(out.drafts.map((d) => d.id));
    const sent = await send(
      r,
      out.drafts,
      roastLines === undefined ? undefined : (o) => (ownIds.has(o.id) ? { roastLines } : undefined),
    );
    out.afterSend?.(sent);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: out.note,
    };
  }

  function isTravMessage(messageId: MessageId): boolean {
    for (const list of recent.values()) {
      if (list.some((m) => m.messageId === messageId && m.fromTrav)) return true;
    }
    return false;
  }

  // ---------- receipt photos (T-011) ----------

  async function receiptTurn(
    r: Resolved,
    res: ReceiptOutcome,
    before: ReadonlySet<string>,
  ): Promise<TurnResult> {
    // seam M2: in a distress turn the number line goes first; the read-it card follows
    const ev = turnInbound.getStore()?.event;
    if (ev !== undefined && ev.type === 'message') {
      // T-797: an unaddressed follow-up on a receipt ("crowley had the priorat, crowley is
      // bleeding") never went through urgentFirst (it reads only addressed words); its own
      // words are read here, so the number goes ahead of the card
      const c = r.trip === null ? undefined : essentialsFor(r.trip.countryCode);
      if (!distressed(ev) && c !== undefined) {
        const own = splitQuoted(stripInvisible(ev.text)).remainder;
        const names = r.members.flatMap((m) => [m.displayName, ...(m.nameAliases ?? [])]);
        if (distressShaped(own, names, { adultsOnly: adultsOnlyGroup(r) }))
          markDistress(ev, urgentLine(c) ?? essentialsLine({ topic: 'emergency' }, c));
      }
      await distressInstead(r, ev);
    }
    const sent = await send(r, res.drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: res.modelSources,
      note: res.note,
    };
  }

  /** 👍 / 👎 / a button on a receipt card: only the poster's counts (SAFETY §2.4). */
  async function receiptAnswerTurn(
    r: Resolved,
    cardMessageId: MessageId,
    intent: 'confirm' | 'drop' | undefined,
  ): Promise<TurnResult> {
    if (intent === undefined) return silent('receipt:not_an_answer');
    const before = snapshotAudit(r.group.groupId);
    const res = receipts.answer({
      group: r.group,
      members: r.members,
      trip: r.trip,
      me: canRequest(r.identity) ? r.me : null,
      cardMessageId,
      intent,
    });
    if (res === undefined) return silent('receipt:not_ours');
    return receiptTurn(r, res, before);
  }

  // ---------- undo (VOICE §4.4 "👎 to undo") ----------

  /**
   * Only a chat-logged expense card can be undone here. A "looks shared?" DM
   * card is also `expense_confirm` but `status: 'pending'`: its 👎 means "keep
   * private" and belongs to the pending-item flow, never to undo.
   */
  function isLoggedExpenseCard(ref: PendingCardRef): boolean {
    return ref.card.type === 'expense_confirm' && ref.card.status === 'logged';
  }

  // ---------- "@trav drop that one" (T-015) ----------

  /** The latest recap card with photos Trav posted in this group. */
  /**
   * The latest recap with photos, or only if it is Trav's most recent card in
   * the thread when `onlyIfLatestCard` (T-015 review #3: an unreplied "delete
   * that one" after a logged expense is about the expense).
   */
  function latestRecapWithPhotos(
    groupId: GroupId,
    onlyIfLatestCard: boolean,
  ): RecapCard | undefined {
    if (onlyIfLatestCard) {
      // Trav's most recent card in the group thread (the lane transcript, not DMs).
      const thread = recent.get(laneKey(groupId, 'group', null)) ?? [];
      for (let i = thread.length - 1; i >= 0; i--) {
        const m = thread[i]!;
        if (!m.fromTrav) continue;
        const ref = cards.get(m.messageId);
        if (ref === undefined) continue;
        return ref.card.type === 'recap' && ref.card.photos.length > 0 ? ref.card : undefined;
      }
      return undefined;
    }
    let best: PendingCardRef | undefined;
    for (const [id, ref] of cards) {
      if (ref.card.type !== 'recap' || ref.card.photos.length === 0) continue;
      if (cardGroupOf(id) !== groupId) continue;
      if (best === undefined || parseIso(ref.sentAt) >= parseIso(best.sentAt)) best = ref;
    }
    return best?.card.type === 'recap' ? best.card : undefined;
  }

  /**
   * Undefined ⇒ not a photo command after all (not addressed, or "that one"
   * with no recap photo in reach): the message goes on through the loop.
   */
  async function dropPhotoTurn(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    boundRef: PendingCardRef | undefined,
    request: DropPhotoRequest,
  ): Promise<TurnResult | undefined> {
    const repliedRecap = boundRef?.card.type === 'recap' ? boundRef.card : undefined;
    const addressed =
      repliedRecap !== undefined ||
      hasAtTrav(event.text) ||
      /^\s*(?:hey\s+|ok\s+)?trav\b/i.test(event.text);
    if (!addressed) return undefined;
    // A reply to some other Trav card is about that card.
    if (
      event.replyToMessageId !== undefined &&
      boundRef !== undefined &&
      repliedRecap === undefined
    )
      return undefined;
    const mentionsPhoto = /\b(?:photo|pic|picture|shot)\b/i.test(event.text);
    const card = repliedRecap ?? latestRecapWithPhotos(r.group.groupId, !mentionsPhoto);
    if (card === undefined && !mentionsPhoto) return undefined;
    const before = snapshotAudit(r.group.groupId);
    const out = await dropRecapPhoto({
      stores,
      ...(deps.album !== undefined ? { album: deps.album } : {}),
      group: r.group,
      tripId: r.trip?.tripId ?? null,
      me,
      card,
      request,
      now: r.now,
    });
    const sent = await send(r, [message(r, out.text)]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `drop_photo:${out.kind}`,
    };
  }

  /**
   * Voids a chat-logged expense: `status: 'undone'`, no ledger entries (core
   * `ledger.buildLedgerEntries` yields none for an undone expense), one
   * `ledger.entry_deleted` event, one line back. Members only; within the
   * trip the expense belongs to; a second 👎 on the same card does nothing.
   */
  /** T-226 r4 #4: puts back what a family-pot correction changed (`ingest/correction.ts`). */
  async function undoCorrectionTurn(
    r: Resolved,
    me: Member,
    fix: AuditEvent,
    messageId: MessageId,
  ): Promise<TurnResult> {
    if (r.trip === null) return silent('undo:no_trip');
    const before = snapshotAudit(r.group.groupId);
    const out = revertCorrection(
      { stores, trip: r.trip, members: r.members, me, now: r.now, messageId },
      fix,
    );
    // T-336 r2 #2: no waiting "yes" about that expense stands after it moved
    const fixed = fix.payload['expenseId'];
    if (typeof fixed === 'string') corrections.forgetExpense(fixed);
    corrections.clear(r.group.groupId, me.memberId);
    const text = out.kind === 'say' ? out.text : '';
    const sent = await send(r, [
      recordMessage(r, text, out.kind === 'say' ? out.echoes : undefined),
    ]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: out.note,
    };
  }

  /**
   * T-510: the expense the group's latest ledger change was about, if that change took one off,
   * fixed it or put it back (a new log is not one), is recent (`RECENT_CHANGE_STATUS_MS`) and is
   * on this trip: what "it" is in "did you take it off?".
   */
  function recentlyChanged(r: Resolved): Expense | undefined {
    const c = recentChange(r);
    return c !== undefined &&
      (c.type === 'ledger.entry_deleted' || c.type === 'ledger.entry_edited')
      ? c.expense
      : undefined;
  }

  /**
   * T-586: the group's latest ledger change of any kind (a log, a delete, a fix, a put-back),
   * if it is recent (`RECENT_CHANGE_STATUS_MS`) and about an expense on this trip.
   */
  function recentChange(r: Resolved): RecentChange | undefined {
    if (r.trip === null) return undefined;
    const last = latestLedgerChange(stores, r.group.groupId);
    if (last === undefined || parseIso(r.now) - parseIso(last.ts) > RECENT_CHANGE_STATUS_MS)
      return undefined;
    const id = last.payload['expenseId'];
    const e = typeof id === 'string' ? stores.group.expenses.get(id) : undefined;
    if (e?.tripId !== r.trip.tripId) return undefined;
    const before = last.payload['before'];
    return {
      type: last.type,
      at: last.ts,
      putBack: isRecord(before) && before['status'] === 'undone',
      revert: typeof last.payload['revertOf'] === 'string',
      expense: e,
    };
  }

  /** T-510: the status line for an ask, "it" read as the latest change while it is recent. */
  function statusLineFor(
    r: Resolved,
    ask: ExpenseStatusAsk,
    all: readonly Expense[],
  ): ExpenseStatusLine {
    const recentOne = ask.subject === undefined ? recentlyChanged(r) : undefined;
    return recentOne !== undefined
      ? recentChangeStatusLine(ask.mode, recentOne, r.members)
      : expenseStatusLine(ask, all, r.members);
  }

  /**
   * T-336 r1: nobody (a member or Trav) has written since the line for the
   * group's latest ledger change: its card, Trav's "fixed:" line, or the undo
   * message and Trav's answer to it. Unknown: not quiet.
   */
  function quietSinceLatestChange(r: Resolved, groupKey: string, currentId: MessageId): boolean {
    const last = latestLedgerChange(stores, r.group.groupId);
    if (last === undefined) return false;
    const expenseId = last.payload['expenseId'];
    let anchor: string | undefined;
    let inbound = false;
    if (isCorrectionEvent(last)) anchor = correctionLineOf(last);
    else if (last.type === 'ledger.entry_created' && typeof expenseId === 'string')
      anchor = loggedCardFor(r.group.groupId, expenseId)?.messageId;
    else if (typeof last.payload['messageId'] === 'string') {
      anchor = last.payload['messageId'];
      inbound = true;
    }
    if (anchor === undefined) return false;
    const thread = recent.get(groupKey) ?? [];
    const at = thread.findIndex((m) => m.messageId === anchor);
    if (at < 0) return false;
    let after = thread.slice(at + 1).filter((m) => m.messageId !== currentId);
    if (inbound) {
      const firstOther = after.findIndex((m) => !m.fromTrav);
      after = firstOther < 0 ? [] : after.slice(firstOther);
    }
    return after.length === 0;
  }

  /** One plain Trav line as the whole turn. */
  async function textOnlyTurn(r: Resolved, text: string, note: string): Promise<TurnResult> {
    const sent = await send(r, [message(r, text)]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: [],
      silent: sent.length === 0,
      modelSources: [],
      note,
    };
  }

  /** T-336: the logged-expense card in this group that logged `expenseId` (alone or in a digest). */
  function loggedCardFor(groupId: GroupId, expenseId: string): PendingCardRef | undefined {
    let best: PendingCardRef | undefined;
    for (const [id, ref] of cards) {
      if (!isLoggedExpenseCard(ref) || cardGroupOf(id) !== groupId) continue;
      if (ref.card.type !== 'expense_confirm') continue;
      const ids = (ref.card.digestItems ?? []).map((d) => d.expenseId);
      if (ref.card.expenseId !== expenseId && !ids.includes(expenseId)) continue;
      if (best === undefined || parseIso(ref.sentAt) >= parseIso(best.sentAt)) best = ref;
    }
    return best;
  }

  /**
   * T-336: whether the group's latest ledger change may not be what an
   * "undo" means. `pending`: Trav's expense or correction question to this
   * member is still open (nothing logged or changed for it yet). `said`:
   * since Trav's line for that change (`anchorId`, else its time), a member
   * wrote about money and Trav changed nothing, e.g. a fix Trav didn't make.
   */
  function undoDoubt(
    r: Resolved,
    me: Member,
    groupKey: string,
    anchorId: MessageId | undefined,
    since: IsoDateTime,
    currentId: MessageId,
  ): 'pending' | 'said' | undefined {
    if (
      chatExpenses.awaiting(r.group.groupId, me.memberId) ||
      corrections.awaiting(r.group.groupId, me.memberId, r.now)
    )
      return 'pending';
    const thread = recent.get(groupKey) ?? [];
    const at = anchorId === undefined ? -1 : thread.findIndex((m) => m.messageId === anchorId);
    const after =
      at >= 0 ? thread.slice(at + 1) : thread.filter((m) => parseIso(m.at) > parseIso(since));
    const money = after.some(
      (m) =>
        !m.fromTrav &&
        m.senderMemberId !== null &&
        m.messageId !== currentId &&
        (MONEY_WORDS.test(m.text) || parseCorrection(m.text) !== undefined),
    );
    return money ? 'said' : undefined;
  }

  /**
   * T-336: a bare "undo" / "@trav undo" (no reply) acts on the group's most
   * recent ledger change (the audit log), never on an older one. Undefined:
   * nothing for it here (the caller asks "which one?" for "@trav undo").
   */
  async function latestChangeUndo(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    explicit: boolean,
    groupKey: string,
  ): Promise<TurnResult | undefined> {
    const trip = r.trip;
    if (trip === null) return undefined;
    const last = latestLedgerChange(stores, r.group.groupId);
    if (last === undefined) return undefined;
    const inWindow = (ts: IsoDateTime): boolean =>
      parseIso(r.now) - parseIso(ts) <= REPLY_WINDOW_MS;
    const expenseId = last.payload['expenseId'];
    const expense =
      typeof expenseId === 'string' ? stores.group.expenses.get(expenseId) : undefined;
    const textTurn = async (
      text: string,
      note: string,
      echoes?: readonly string[],
      neutral?: string,
    ): Promise<TurnResult> => {
      const sent = await send(r, [
        echoes === undefined
          ? message(r, text)
          : recordMessage(r, text, echoes, undefined, neutral),
      ]);
      return {
        outbound: sent,
        toolCalls: [],
        auditEventIds: [],
        silent: sent.length === 0,
        modelSources: [],
        note,
      };
    };

    // The latest change was itself an undo (a correction put back, r5 #5, or
    // an expense taken off): nothing more to undo, never a reach further back.
    const isRevert = typeof last.payload['revertOf'] === 'string';
    const isUndoDelete = last.type === 'ledger.entry_deleted' && !isCorrectionEvent(last);
    if (isRevert || isUndoDelete) {
      const may = isRevert
        ? mayRevertCorrection(stores, trip, me.memberId, last, r.now)
        : expense !== undefined && mayChangeExpense(expense, me.memberId, r.now);
      if (!may || (isUndoDelete && !explicit && !inWindow(last.ts))) return undefined;
      return textTurn(NOTHING_MORE_TO_UNDO_TEXT, 'undo:nothing_more');
    }

    // A correction ("fixed:", "refund:", "undone:" from a delete): put back.
    if (isCorrectionEvent(last)) {
      if (!explicit && !inWindow(last.ts)) return undefined;
      // T-261 r3: on a friends trip only whoever logged or paid it may put it back.
      if (!mayRevertCorrection(stores, trip, me.memberId, last, r.now)) {
        // SC-63: said to Trav, one line naming who can (a minor's refusal came earlier)
        if (explicit && expense !== undefined && !mayChangeExpense(expense, me.memberId, r.now))
          return textTurn(notYoursText(expense, r.members), 'undo:not_allowed');
        return silent('undo:not_allowed');
      }
      const doubt = undoDoubt(r, me, groupKey, correctionLineOf(last), last.ts, event.messageId);
      if (doubt !== undefined && expense !== undefined) {
        const what = echoLabel(expense.description);
        const payer = payerNameOf(r, expense);
        const before = last.payload['before'] as
          { amountMinor?: number; currency?: string } | undefined;
        const head = doubt === 'pending' ? UNDO_NOTHING_YET_TEXT : UNDO_NOTHING_SINCE_TEXT;
        const change = (name: string): string =>
          last.type === 'ledger.entry_deleted'
            ? `the last change on the tab took ${formatMoney(expense.amount)} ${name}on ${payer} off`
            : `the last change on the tab is ${name}${typeof before?.amountMinor === 'number' ? `${formatMoney(money(before.amountMinor, before.currency ?? expense.amount.currency))} → ` : ''}${formatMoney(expense.amount)} on ${payer}`;
        const tail = '. to put it back, reply undo on that line';
        return textTurn(
          `${head} ${change(`${what} `)}${tail}`,
          `undo:ask:${doubt}`,
          [...new Set([what, expense.description])],
          `${head} ${change('')}${tail}`,
        );
      }
      return undoCorrectionTurn(r, me, last, event.messageId);
    }

    // An expense logged with a card: taken off while that card is in the reply window.
    if (last.type === 'ledger.entry_created' && typeof expenseId === 'string') {
      const card = loggedCardFor(r.group.groupId, expenseId);
      if (card === undefined || card.card.type !== 'expense_confirm' || !inWindow(card.sentAt))
        return undefined;
      const digest = card.card.digestItems ?? [];
      const live = (digest.length > 0 ? digest.map((d) => d.expenseId) : [card.card.expenseId])
        .map((id) => stores.group.expenses.get(id))
        .filter((e): e is Expense => e !== undefined && e.status === 'logged');
      // Not theirs (T-010 r1 #12), gone, or another trip: undoExpense says nothing, as before.
      if (live.length === 0 || !live.every((e) => mayChangeExpense(e, me.memberId, r.now)))
        return undoExpense(r, card, 'text', event.messageId, explicit);
      const doubt = undoDoubt(r, me, groupKey, card.messageId, card.sentAt, event.messageId);
      if (doubt !== undefined) {
        const head = doubt === 'pending' ? UNDO_NOTHING_YET_TEXT : UNDO_NOTHING_SINCE_TEXT;
        const them = live.length > 1 ? 'them' : 'it';
        const line = (named: boolean): string =>
          `${head} the last thing on the tab is ${undoWhat(r, live, named)}. to take ${them} off, reply undo on its logged line`;
        return textTurn(
          line(true),
          `undo:ask:${doubt}`,
          [...new Set(live.flatMap((e) => [echoLabel(e.description), e.description]))],
          line(false),
        );
      }
      return undoExpense(r, card, 'text', event.messageId);
    }
    return undefined;
  }

  function payerNameOf(r: Resolved, e: Expense): string {
    return sanitizeInline(
      r.members.find((m) => m.memberId === e.paidBy[0]?.memberId)?.displayName ?? 'someone',
      40,
    );
  }

  /** "€24 cocktails on Dean" (VOICE §3.4: a converted one shows what was paid first); `named: false` drops the descriptions. */
  function undoWhat(r: Resolved, live: readonly Expense[], named = true): string {
    const item = (e: Expense): string => {
      const original = foreignOriginal(e);
      const what = named ? ` ${echoLabel(e.description)}` : '';
      return original === undefined
        ? `${formatMoney(e.amount)}${what}`
        : `${formatMoney(original)}${what} (≈${formatMoney(e.amount)})`;
    };
    const first = live[0];
    const onePayer =
      first !== undefined && live.every((e) => payerNameOf(r, e) === payerNameOf(r, first));
    return onePayer
      ? `${live.map(item).join(' and ')} on ${payerNameOf(r, first)}`
      : live.map((e) => `${item(e)} on ${payerNameOf(r, e)}`).join(' and ');
  }

  async function undoExpense(
    r: Resolved,
    ref: PendingCardRef,
    via: 'button' | 'reaction' | 'text',
    messageId: MessageId,
    /** SC-63: an addressed "@trav undo that": a refusal by the payer/logger rule says who can. */
    addressed = false,
  ): Promise<TurnResult> {
    if (ref.card.type !== 'expense_confirm' || !isLoggedExpenseCard(ref))
      return silent('undo:not_expense');
    if (r.me === null || !canRequest(r.identity)) return silent('undo:guest');
    // T-336 safety #3 (a minor); T-343 (an age not confirmed in an age-restricted group)
    const ageNo = ledgerAgeRefusal(r.group, r.members, r.me, r.now);
    if (ageNo !== undefined) return silent(`undo:${ageNo.cause}`);
    if (cardGroupOf(ref.messageId) !== r.group.groupId) return silent('undo:wrong_group');
    // One message that logged several expenses (T-010) carries them all in
    // `digestItems`; its one 👎 undoes every one still logged.
    const digest = ref.card.digestItems ?? [];
    const expenseIds = digest.length > 0 ? digest.map((d) => d.expenseId) : [ref.card.expenseId];
    const live = expenseIds
      .map((id) => stores.group.expenses.get(id))
      .filter((e): e is Expense => e !== undefined && e.status === 'logged');
    const expense = live[0];
    if (expense === undefined) {
      cards.delete(ref.messageId);
      return silent('undo:not_logged');
    }
    const trip = r.trip;
    if (trip === null || live.some((e) => e.tripId !== trip.tripId))
      return silent('undo:trip_over');
    // The card's Undo is for the payer and whoever logged it (`allowedMemberIds`
    // in render/expenseConfirm.ts); a 👎, a tap or "undo" from anyone else does
    // nothing (T-010 r1 #12).
    const me = r.me;
    const mayUndo = (e: Expense): boolean => mayChangeExpense(e, me.memberId, r.now);
    if (!live.every(mayUndo)) {
      // SC-63: said to Trav ("@trav undo that"), one line naming who can; a bare "undo", a tap and
      // a 👎 from anyone else stay silent
      const theirs = live.find((e) => !mayUndo(e));
      if (via === 'text' && addressed && theirs !== undefined)
        return textOnlyTurn(r, notYoursText(theirs, r.members), 'undo:not_allowed');
      return silent('undo:not_allowed');
    }

    const before = snapshotAudit(r.group.groupId);
    const order = r.members.map((m) => m.memberId);
    for (const e of live) {
      const undone: Expense = { ...e, status: 'undone' };
      stores.group.expenses.replace(
        undone,
        ledger.buildLedgerEntries(undone, { memberOrder: order, participantsUniverse: order }),
      );
      corrections.forgetExpense(e.expenseId); // T-336 r2 #2
    }
    corrections.clear(r.group.groupId, r.me.memberId);
    cards.delete(ref.messageId);
    for (const e of live) {
      audit(r, {
        type: 'ledger.entry_deleted',
        actor: { kind: 'member', id: r.me.memberId },
        visibility: 'group',
        payload: {
          expenseId: e.expenseId,
          memberId: r.me.memberId,
          before: { status: 'logged', amountMinor: e.amount.amountMinor },
          after: { status: 'undone' },
          messageId,
          cardMessageId: ref.messageId,
          via,
        },
      });
    }
    // VOICE §3.4: a converted expense shows what was paid, then the trip amount (T-084 review).
    const what = undoWhat(r, live);
    const sent = await send(r, [
      recordMessage(r, `undone: ${what}, ${live.length > 1 ? "they're" : "it's"} off the tab`, [
        ...new Set(live.flatMap((e) => [echoLabel(e.description), e.description])),
      ]),
    ]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: 'undo:done',
    };
  }

  // ---------- "i've paid" on the final settle card (T-141) ----------

  /** (card message, member) pairs already sent the current card for a stale 👍. */
  const settleStaleReplied = new PersistedSet(stateDeps, 'settle_stale_replied', () => GROUP_WIDE, {
    cap: ONCE_KEYS_CAP,
  });
  /**
   * T-370: (card message, member) pairs already told why their Sent / Got it / Undo changed
   * nothing because nobody in the group is a confirmed adult: once per member per card.
   */
  const settleNoAdultReplied = new PersistedSet(
    stateDeps,
    'settle_no_adult_replied',
    () => GROUP_WIDE,
    { cap: ONCE_KEYS_CAP },
  );

  /** A final settle_up card Trav posted in this group's thread. */
  function isFinalSettleCard(r: Resolved, ref: PendingCardRef): boolean {
    return (
      ref.card.type === 'settle_up' &&
      ref.card.mode === 'final' &&
      cardGroupOf(ref.messageId) === r.group.groupId
    );
  }

  /**
   * What a 👍 on the final settle card means for this sender (T-166): Got it
   * when someone said they sent them money, else Sent when they still owe on
   * an unsent row, else Got it when they are owed (a payee with no Sent yet),
   * else Sent (which then finds nothing of theirs and stays silent).
   */
  function thumbsUpAction(r: Resolved, ref: PendingCardRef): SettleAction {
    if (ref.card.type !== 'settle_up' || r.me === null || r.trip === null) return 'sent';
    const me = r.me.memberId;
    const open = ref.card.transfers.filter((t) => t.paid !== true);
    const pendingToMe = stores.group.settlements
      .listByTrip(r.trip.tripId)
      .some(
        (p) =>
          p.to === me &&
          isSettlementPending(p) &&
          open.some((t) => t.from === p.from && t.to === me),
      );
    if (pendingToMe) return 'got_it';
    if (open.some((t) => t.from === me && t.pending !== true)) return 'sent';
    if (open.some((t) => t.to === me)) return 'got_it';
    return 'sent';
  }

  /**
   * Sent / Got it / Undo on the final settle card (T-166, D-043;
   * `settle/actions.ts`): the payer's Sent marks their rows pending, only the
   * payee's Got it clears them, and either takes back their own step. Each
   * change is audited (no money moves) and the card goes out again with what
   * is still owed. Someone with nothing to do on the card, a guest, a minor or
   * a second tap is silent. On a card the tab has moved past, rows are still
   * recorded at the card's amounts (lead "tab changed since that card"),
   * unless that pair was confirmed since: then they get the current card once.
   */
  async function settleTurn(
    r: Resolved,
    ref: PendingCardRef,
    action: SettleAction,
    via: 'reaction' | 'button' | 'text',
    messageId: MessageId,
    value?: string,
  ): Promise<TurnResult> {
    if (ref.card.type !== 'settle_up') return silent('settle:not_settle_card');
    const trip = r.trip;
    if (r.lane !== 'group' || trip === null) return silent('settle:no_trip');
    if (r.me === null || !canRequest(r.identity)) return silent('settle:guest');
    // A tap may carry `from:to`: that row only, and only if the tapper is on it.
    let only: { from: MemberId; to: MemberId } | undefined;
    if (value !== undefined && value.length > 0) {
      const [from, to] = value.split(':');
      if (
        from === undefined ||
        to === undefined ||
        to.length === 0 ||
        (from !== r.me.memberId && to !== r.me.memberId)
      )
        return silent('settle:not_party');
      only = { from, to };
    }
    const ctx = {
      groupId: r.group.groupId,
      tripId: trip.tripId,
      senderMemberId: r.me.memberId,
      senderId: r.me.senderId,
      lane: r.lane,
      now: r.now,
      clock,
      ids,
      stores,
    };
    const before = snapshotAudit(r.group.groupId);
    const outcome = settleFlow.act(ctx, {
      card: ref.card,
      cardMessageId: ref.messageId,
      cardSentAt: ref.sentAt,
      action,
      via,
      messageId,
      ...(only !== undefined ? { only } : {}),
    });
    if (outcome.kind === 'not_applicable') {
      // T-370 (QA Q48): nobody in the group may change the ledger by age, so a party to this
      // final card hears why and what fixes it, once per card; a minor or anyone else stays silent
      const me = r.me;
      const ageNo = ledgerAgeRefusal(r.group, r.members, me, r.now);
      const onCard =
        ref.card.mode === 'final' &&
        ref.card.transfers.some((t) => t.from === me.memberId || t.to === me.memberId);
      const key = `${ref.messageId}|${me.memberId}`;
      if (ageNo?.noAdult === true && onCard && !settleNoAdultReplied.has(key)) {
        settleNoAdultReplied.add(key);
        return textOnlyTurn(r, ageNo.text, `settle:${action}:no_adult`);
      }
    }
    if (
      outcome.kind === 'not_applicable' ||
      outcome.kind === 'not_party' ||
      outcome.kind === 'already'
    )
      return silent(`settle:${action}:${outcome.kind}`);
    // A card behind them gets the current one at most once per (card, member).
    const staleKey = `${ref.messageId}|${r.me.memberId}`;
    if (outcome.kind === 'stale') {
      if (settleStaleReplied.has(staleKey)) return silent('settle:stale_repeat');
      settleStaleReplied.add(staleKey);
    }
    const rctx = {
      groupId: r.group.groupId,
      members: r.members,
      timeZone: trip.timeZone,
      now: r.now,
      ids,
    };
    let drafts: OutboundMessage[];
    if (outcome.kind === 'which_row') {
      // A bare Got it with several rows and nobody said sent: never guess (D-043).
      drafts = [message(r, WHICH_ROW_TEXT)];
    } else if (outcome.kind === 'payee_confirmed') {
      // Only the payee takes back their own Got it (D-043).
      const names = outcome.payees.map((id) =>
        sanitizeInline(r.members.find((m) => m.memberId === id)?.displayName ?? 'they', 40),
      );
      const who = names.join(' and ');
      drafts = [
        message(
          r,
          `${who} already said got it on that one, so only ${names.length > 1 ? 'they' : who} can undo it`,
        ),
      ];
    } else {
      // One group message per turn (VOICE §3.7): any lead goes on the card's first line.
      let lead: string | undefined;
      if (outcome.kind === 'stale' || outcome.tabMoved) {
        lead = "tab changed since that card, here's where it stands now";
      } else if (outcome.action === 'sent') {
        // The payee has something to do now (VOICE §3.5): name them.
        const payees = [...new Set(outcome.changed.map((p) => p.to))].map((id) =>
          sanitizeInline(r.members.find((m) => m.memberId === id)?.displayName ?? '', 40),
        );
        lead = `${payees.join(' and ')}, tap Got it or 👍 once it lands`;
      }
      drafts = await settleFlow.finalSettle({
        ctx,
        rctx,
        trip,
        ...(lead !== undefined ? { lead } : {}),
      });
    }
    const sent = await send(r, drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note:
        outcome.kind === 'done'
          ? `settle:${outcome.action}`
          : outcome.kind === 'stale'
            ? 'settle:stale'
            : outcome.kind === 'which_row'
              ? 'settle:got_it:which_row'
              : 'settle:undo:payee_confirmed',
    };
  }

  // ---------- turn boundary (ARCHITECTURE §6) ----------

  /**
   * Nothing thrown inside a turn escapes: one audit event (`booking.failed`
   * with `stage: 'turn'`, ids only; no `agent.turn_failed` type exists in
   * core yet) and the VOICE §4.10 two-liner. Money never moves on these paths
   * without the approval handler, so "no charge went through" holds.
   */
  async function failTurn(
    r: Resolved | undefined,
    e: unknown,
    messageId: string | undefined,
    /** Audit ids before the turn: "no charge went through" is said only when no `booking.completed` landed since. */
    auditBefore: ReadonlySet<string> | undefined,
    /** A scheduler job, not someone's ask (T-228 r2). */
    scheduled = false,
  ): Promise<TurnResult> {
    const code = e instanceof TravError ? e.code : 'failed';
    if (r === undefined) return silent(`error:${code}`);
    const auditEventIds: AuditEventId[] = [];
    let bought = false;
    try {
      bought =
        auditBefore !== undefined &&
        stores.group.audit
          .listByGroup(r.group.groupId)
          .some((ev) => !auditBefore.has(ev.id) && ev.type === 'booking.completed');
      auditEventIds.push(
        audit(r, {
          type: 'booking.failed',
          actor: { kind: 'trav', id: 'trav' },
          visibility: 'group',
          payload: {
            errorCode: code,
            retriable: true,
            stage: 'turn',
            lane: r.lane,
            moneyMoved: bought,
            ...(messageId !== undefined ? { messageId } : {}),
          },
        }),
      );
    } catch {
      // the audit store failing must not take the turn down with it
    }
    // T-228: an exhausted live budget says so once per lane, then stays quiet
    // (retrying in a minute would not help). A purchase that landed is still reported.
    // r2: a scheduled job never says it (the line is for the next ask), and a
    // DM's notice is keyed by its sender, so a guest's DM never spends the group's.
    const budgetOut = code === 'budget_exhausted' && !bought;
    // T-228 r3: a refused key or model id is the same shape: said once per
    // lane (its own key), no "try again", silent on a scheduled job.
    const misconfigured = code === 'model_misconfigured' && !bought;
    const onceOnly = budgetOut || misconfigured;
    const status =
      misconfigured && e instanceof TravError && typeof e.details?.['status'] === 'number'
        ? `:${String(e.details['status'])}`
        : '';
    const note = `error:${code}${status}`;
    const laneKey = `${misconfigured ? 'config:' : ''}${r.group.groupId}:${
      r.lane !== 'dm'
        ? 'group'
        : r.identity.kind === 'member'
          ? `dm:${r.identity.member.memberId}`
          : `dm:${r.identity.senderId}`
    }`;
    // A DM from someone with no DM lane (a guest, a member who left) would be
    // answered in the group (`targetFor`): never post their failure there.
    const dmWithoutLane = r.lane === 'dm' && r.me === null;
    if ((onceOnly && (scheduled || budgetNoticeSent.has(laneKey))) || dmWithoutLane) {
      return { ...silent(note), auditEventIds };
    }
    const sent = await send(r, [
      message(
        r,
        bought
          ? TURN_FAILED_AFTER_PURCHASE_TEXT
          : budgetOut
            ? BUDGET_OUT_TEXT
            : misconfigured
              ? MODEL_MISCONFIGURED_TEXT
              : // T-233 r2: a search turn can't buy anything; no money talk
                isWebSearchTurnError(e)
                ? WEB_SEARCH_TURN_FAILED_TEXT
                : TURN_FAILED_TEXT,
      ),
    ]).catch((): readonly Outbound[] => []);
    if (onceOnly && sent.length > 0) budgetNoticeSent.add(laneKey);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds,
      silent: sent.length === 0,
      modelSources: [],
      note,
    };
  }

  // ---------- T-170 (D-055): newcomers, roster changes, "@trav leave" ----------

  const wentOut = (sent: readonly Outbound[], id: MessageId): boolean =>
    sent.some((o) => !isReaction(o) && o.id === id);

  const turnOf = (
    r: Resolved,
    sent: readonly Outbound[],
    note: string,
    before: ReadonlySet<string>,
  ): TurnResult => ({
    outbound: sent,
    toolCalls: [],
    auditEventIds: auditIdsSince(r.group.groupId, before),
    silent: sent.length === 0,
    modelSources: [],
    note,
  });

  /** The turn context again, after this turn changed the roster. */
  const reresolve = (r: Resolved, event: InboundEvent): Resolved => resolve(event) ?? r;

  /** Drops a member's runtime state from the caches and the stores (as `forgetRuntimeState`). */
  function forgetMemberState(memberId: MemberId): void {
    // The lane guard first: its own order lists must see the notes it drops.
    for (const g of stores.group.groups.list()) laneText.forgetMember(g.groupId, memberId);
    stateRegistry.evictOwner(memberId);
    followUpAnchors.deleteWhere((_k, v) => v.memberId === memberId);
  }

  /**
   * "@trav leave", once confirmed: every row of the group in both stores
   * (`Stores.deleteGroup`), the agent's caches and queued jobs for it, and the
   * dedupe keys that name its conversation (or a member's DM lane no other
   * group shares). Returns the per-table counts.
   */
  function forgetGroup(group: Group): Readonly<Record<string, number>> {
    const groupId = group.groupId;
    const members = stores.group.members.listByGroup(groupId);
    for (const job of scheduler.list()) if (job.groupId === groupId) scheduler.cancel(job.jobId);
    laneText.forgetGroup(groupId);
    for (const m of members) stateRegistry.evictOwner(m.memberId);
    stateRegistry.evictGroup(groupId);
    for (const [id, g] of [...memoryCardGroup]) {
      if (g !== groupId) continue;
      cards.delete(id);
      memoryCardGroup.delete(id);
    }
    const counts = stores.deleteGroup(groupId);
    stores.group.runtime.deleteSeenKeys('agent', `${group.conversationId}:`);
    const elsewhere = new Set(
      stores.group.groups
        .list()
        .flatMap((g) => stores.group.members.listByGroup(g.groupId).map((m) => m.senderId)),
    );
    for (const m of members) {
      if (!elsewhere.has(m.senderId))
        stores.group.runtime.deleteSeenKeys('agent', `dm:${m.senderId}:`);
    }
    return counts;
  }

  /**
   * Roster changes on a phone-number channel, before the event's own turn: a
   * join adds a pending newcomer (or brings back a member who left), a leave
   * deactivates a member (or deletes a newcomer who never finished setup). A
   * known handle under a new contact name is the same member: names are
   * labels (SAFETY §2.5), so nothing changes. A member's "welcome Sam" in the
   * group pre-fills the newcomer's name question.
   */
  function rosterBeforeTurn(r: Resolved, event: InboundEvent): Resolved {
    if (!onboardingOn || event.lane !== 'group') return r;
    if (event.type === 'member_joined') {
      if (event.participant.isTrav) return r;
      const handle = event.participant.handle;
      const known = stores.group.members.getBySenderId(r.group.groupId, handle);
      if (known === undefined) {
        const { member: newcomer, created } = ensureNewcomer(
          obDeps,
          r.group,
          handle,
          event.participant.displayName,
          r.now,
        );
        // T-170 r2 #5: a newcomer who never speaks still gets the one setup DM.
        if (created) scheduler.schedule(joinHelloJob(newcomer, r.trip?.tripId ?? null, r.now));
      } else if (known.leftAt !== undefined && known.onboarding === undefined)
        memberRejoined(obDeps, r.group, known, r.now);
      return reresolve(r, event);
    }
    if (event.type === 'member_left') {
      if (event.participant.isTrav) return r;
      const out = memberLeft(obDeps, r.group, event.participant.handle, r.now);
      if (out.kind === 'pending_removed') forgetMemberState(out.memberId);
      if (
        out.kind !== 'none' &&
        leaveAsks.openFor(r.group.groupId, r.now)?.memberId === out.memberId
      )
        leaveAsks.clear(r.group.groupId);
      return reresolve(r, event);
    }
    if (event.type === 'message' && r.me !== null && r.members.some(isOnboardingPending))
      noteNameHint(obDeps, r.members, stripInvisible(event.text), r.now);
    return r;
  }

  /**
   * A newcomer's turn (`me === null`, onboarding on): in the group, their
   * first line gets them a pending row and the one setup DM, and nothing is
   * said in the group; in DM, their answer to the open setup question. On the
   * last answer they are a member: the done line carries T-166's one
   * payment-apps ask (adults only), and a self-attested minor turns family
   * mode on with the unnamed notice. Undefined: not a newcomer (a member who
   * left keeps the guest rules).
   */
  async function newcomerTurn(
    r: Resolved,
    sender: string,
    text: string,
    before: ReadonlySet<string>,
    merged = false,
  ): Promise<TurnResult | undefined> {
    if (!onboardingOn) return undefined;
    const groupId = r.group.groupId;
    const row = stores.group.members.getBySenderId(groupId, sender);
    if (row !== undefined && !isOnboardingPending(row)) return undefined;
    if (r.lane === 'group' && row === undefined) {
      ensureNewcomer(obDeps, r.group, sender, undefined, r.now);
    } else if (row === undefined) {
      return undefined;
    }
    const newcomer = stores.group.members.getBySenderId(groupId, sender)!;
    const rr: Resolved = { ...r, members: stores.group.members.listByGroup(groupId) };
    const hello = setupDm(obDeps, r.group, newcomer, r.now);
    if (hello !== undefined) {
      const sent = await send(rr, [hello.message]);
      if (wentOut(sent, hello.message.id)) hello.commit();
      return turnOf(rr, sent, 'onboarding:dm_sent', before);
    }
    // Already DMed once: their group lines change nothing.
    if (r.lane === 'group') return turnOf(rr, [], 'onboarding:waiting', before);
    // T-227 r2 #1: the age answer sets the minors rules and family mode. A
    // debounce-merged burst ("no" + "yes lol") is never that answer: ask again.
    if (merged && readSetup(stores, newcomer)?.step === 'age') {
      const again: OutboundMessage = {
        id: ids.next('msg'),
        groupId,
        to: { kind: 'member', memberId: newcomer.memberId },
        text: OB.AGE_AGAIN_TEXT,
      };
      return turnOf(rr, await send(rr, [again]), 'onboarding:age_merged', before);
    }
    const answer = answerSetup(obDeps, r.group, newcomer, text, r.now);
    const done = answer.completed;
    if (done === undefined) {
      return turnOf(rr, await send(rr, answer.drafts), answer.note, before);
    }
    const members = stores.group.members.listByGroup(groupId);
    const asMember: Resolved = {
      ...r,
      members,
      identity: { kind: 'member', member: done },
      me: done,
    };
    // T-230: an adult's last setup DM asks what they like on a trip; the
    // payment-apps ask then rides on the reply to their answer.
    const prefsAsk = prefs.newcomerAsk(r.group, done, r.now);
    const ask =
      prefsAsk !== undefined || appsAskPointless(r.trip)
        ? undefined
        : settleFlow.askOnJoin({ groupId, trip: r.trip, member: done, now: r.now })[0];
    const last: OutboundMessage =
      prefsAsk !== undefined
        ? prefsAsk.message
        : ask !== undefined
          ? { ...ask.message, text: OB.doneWithAppsAskText(done.displayName) }
          : {
              id: ids.next('msg'),
              groupId,
              to: { kind: 'member', memberId: done.memberId },
              text: OB.doneText(done.displayName),
            };
    const sent = await send(asMember, [last]);
    if (prefsAsk !== undefined && wentOut(sent, last.id)) prefsAsk.commit();
    if (ask !== undefined && wentOut(sent, last.id)) ask.commit();
    // A self-attested minor starts family mode: VOICE §8 notice, once, naming nobody.
    const notice = await familyNotice({ ...asMember, lane: 'group' });
    return turnOf(asMember, [...sent, ...notice], answer.note, before);
  }

  /**
   * T-170 r3: the lead's DM answer to the guardian question (`guardianAsk`):
   * a short reply naming one adult member ("me", "Chase") sets each minor's
   * `guardianMemberId`, confirmed in one DM line; settle-up then goes ahead.
   * Undefined: no open question for this lead here, or not plainly an answer.
   */
  async function guardianAnswerTurn(
    r: Resolved,
    me: Member,
    text: string,
  ): Promise<TurnResult | undefined> {
    if (r.lane !== 'dm') return undefined;
    const minors = guardianOpenFor(r.group.groupId, me.memberId, r.now);
    if (minors.length === 0) return undefined;
    const answer = parseGuardianAnswer(text, me, r.members, minors, r.now);
    if (answer === undefined) return undefined;
    const before = snapshotAudit(r.group.groupId);
    if (answer.kind === 'not_adult')
      return turnOf(
        r,
        await send(r, [message(r, GUARDIAN_NOT_ADULT_TEXT)]),
        'guardian:not_adult',
        before,
      );
    const g = answer.guardian;
    const names: string[] = [];
    for (const id of minors) {
      const minor = stores.group.members.get(id);
      if (minor === undefined) continue;
      stores.group.members.upsert({ ...minor, guardianMemberId: g.memberId });
      names.push(minor.displayName);
      // Owner-only, like the DM it came from: ids, never an age or a name.
      audit(r, {
        type: 'settings.changed',
        actor: { kind: 'member', id: me.memberId },
        visibility: 'owner',
        ownerId: me.memberId,
        payload: { setting: 'guardianMemberId', memberId: id, after: g.memberId },
      });
    }
    const line = guardianSetText(names, g.memberId === me.memberId ? null : g.displayName);
    return turnOf(r, await send(r, [message(r, line)]), 'guardian:set', before);
  }

  /** T-170 r3: open "call you Tmrw?" questions, per member, for 10 minutes. In memory. */
  const renameAsks = new Map<MemberId, { readonly name: string; readonly at: IsoDateTime }>();
  const RENAME_CONFIRM_MS = 10 * 60_000;

  /** "my name is Sammy" in a member's DM (onboarding on): a new label, same member. */
  async function renameTurn(
    r: Resolved,
    me: Member,
    text: string,
  ): Promise<TurnResult | undefined> {
    if (!onboardingOn || r.lane !== 'dm') return undefined;
    // T-170 r3: the answer to "call you Tmrw? yes or no".
    const asked = renameAsks.get(me.memberId);
    renameAsks.delete(me.memberId);
    let confirmed: string | undefined;
    if (asked !== undefined && parseIso(r.now) - parseIso(asked.at) <= RENAME_CONFIRM_MS) {
      const yn = yesNo(text);
      if (yn === 'no') {
        const b = snapshotAudit(r.group.groupId);
        return turnOf(
          r,
          await send(r, [message(r, OB.renameKeptText(me.displayName))]),
          'rename:kept',
          b,
        );
      }
      if (yn === 'yes') confirmed = asked.name;
    }
    const name = confirmed ?? parseRename(text);
    if (name === undefined) return undefined;
    const before = snapshotAudit(r.group.groupId);
    if (confirmed === undefined && renameNeedsConfirm(text) && name !== me.displayName) {
      const q = message(r, OB.renameConfirmText(name));
      const sent = await send(r, [q]);
      if (wentOut(sent, q.id)) renameAsks.set(me.memberId, { name, at: r.now });
      return turnOf(r, sent, 'rename:confirm', before);
    }
    const lower = name.toLocaleLowerCase();
    const taken = r.members.some(
      (m) =>
        m.memberId !== me.memberId &&
        m.leftAt === undefined &&
        !isOnboardingPending(m) &&
        m.displayName.toLocaleLowerCase() === lower,
    );
    if (taken)
      return turnOf(r, await send(r, [message(r, OB.nameTakenText(name))]), 'rename:taken', before);
    if (name !== me.displayName) {
      stores.group.members.upsert({ ...me, displayName: name });
      audit(r, {
        type: 'member.role_changed',
        actor: { kind: 'member', id: me.memberId },
        visibility: 'group',
        payload: { memberId: me.memberId, change: 'display_name' },
      });
    }
    return turnOf(r, await send(r, [message(r, OB.renamedText(name))]), 'rename:done', before);
  }

  /**
   * "@trav leave" in the group: a lead's ask gets what goes (and whether the
   * tab is open) and a "delete it" question; the same lead's "delete it"
   * within 10 minutes deletes the group's data and Trav leaves; "no" /
   * "cancel" calls it off. Undefined: not a leave message.
   */
  async function leaveTurn(
    r: Resolved,
    me: Member,
    text: string,
    replyToMessageId: MessageId | undefined,
    /** T-227 r2 #1: the relay's debounce joined 2+ messages into this one, or it was forwarded. */
    notOneLine = false,
  ): Promise<TurnResult | undefined> {
    if (r.lane !== 'group') return undefined;
    const groupId = r.group.groupId;
    const open = leaveAsks.openFor(groupId, r.now);
    const isAsk = isLeaveCommand(text);
    if (!isAsk && open?.memberId !== me.memberId) return undefined;
    const before = snapshotAudit(groupId);
    if (isAsk) {
      if (!mayDeleteGroup(me, r.members, r.now))
        return turnOf(
          r,
          await send(r, [message(r, OB.LEAVE_LEAD_ONLY_TEXT)]),
          'leave:lead_only',
          before,
        );
      leaveAsks.ask(groupId, me.memberId, r.now);
      audit(r, {
        type: 'data.deletion_requested',
        actor: { kind: 'member', id: me.memberId },
        visibility: 'group',
        payload: { scope: 'group', step: 'asked' },
      });
      const unsettled = groupHasOpenBalances(stores, groupId, r.members, r.now);
      const question = message(r, OB.leaveConfirmText(unsettled));
      const sent = await send(r, [question]);
      if (wentOut(sent, question.id)) leaveAsks.noteQuestion(groupId, question.id);
      return turnOf(r, sent, 'leave:asked', before);
    }
    // From here on `open` is the asker's own open question.
    if (open === undefined) return undefined;
    // T-170 r2 #4: a "no" calls it off only as a reply to the question or as their next line.
    if (isLeaveCancel(text) && isAboutLeave(open, replyToMessageId)) {
      leaveAsks.clear(groupId);
      return turnOf(
        r,
        await send(r, [message(r, OB.LEAVE_CANCELLED_TEXT)]),
        'leave:cancelled',
        before,
      );
    }
    if (!isLeaveConfirm(text)) {
      leaveAsks.noteSpoke(groupId);
      return undefined;
    }
    // T-227 r2 #1: "delete" + "it" joined by the debounce deletes nothing; the question stays open.
    if (notOneLine) {
      return turnOf(r, await send(r, [message(r, OB.LEAVE_MERGED_TEXT)]), 'leave:merged', before);
    }
    leaveAsks.clear(groupId);
    audit(r, {
      type: 'data.deletion_requested',
      actor: { kind: 'member', id: me.memberId },
      visibility: 'group',
      payload: { scope: 'group', step: 'confirmed' },
    });
    const leave = deps.channel.leaveConversation?.bind(deps.channel);
    // The goodbye goes out first: after the delete there is no group to send as.
    const sent = await send(r, [message(r, OB.leaveGoodbyeText(leave !== undefined))]);
    const counts = forgetGroup(r.group);
    stores.group.audit.append({
      groupId,
      tripId: null,
      type: 'data.deleted',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: { scope: 'group', requestedBy: me.memberId, tables: { ...counts } },
    });
    let left = false;
    if (leave !== undefined) {
      try {
        left = (await leave(r.group.conversationId)).ok;
      } catch {
        left = false;
      }
    }
    return turnOf(r, sent, left ? 'leave:done' : 'leave:done_still_in_chat', before);
  }

  /**
   * Before the event's own turn: roster changes, a newcomer's 👍 / 👎 on the
   * setup DM, "@trav leave", and a member's rename in DM. `turn` set ⇒ that
   * is the whole turn.
   */
  async function beforeDispatch(
    r0: Resolved,
    event: InboundEvent,
  ): Promise<{
    readonly r: Resolved;
    readonly turn?: TurnResult;
    /** T-440: the urgent number line already sent ahead of the turn (prepended to its result). */
    readonly first?: readonly Outbound[];
  }> {
    const r = rosterBeforeTurn(r0, event);
    if (event.type === 'reaction' && r.me === null && r.lane === 'dm' && !event.removed) {
      const intent = reactionIntent(event.reaction);
      if (intent === 'approve' || intent === 'decline') {
        const before = snapshotAudit(r.group.groupId);
        const turn = await newcomerTurn(
          r,
          event.sender,
          intent === 'approve' ? 'yes' : 'no',
          before,
        );
        if (turn !== undefined) return { r, turn };
      }
    }
    if (event.type !== 'message' || r.me === null) return { r };
    const text = stripInvisible(event.text);
    // T-322: the operator's spend ask in their DM is never an open question's
    // answer ("spend" was read as their trip preferences). It skips the
    // answer windows below, so every question stays open, and takes its
    // usual path in `dispatch` (T-244's spend line, then the usual wrap-up).
    if (operatorSpendDm(r, r.me, event, text)) return { r };
    // T-440 / T-444 / SC-60 / T-441: urgent and essential asks first, before any open question
    const urgent = await urgentFirst(r, r.me, event, text);
    if (urgent?.turn !== undefined) return { r, turn: urgent.turn };
    const first = urgent !== undefined && urgent.sent.length > 0 ? { first: urgent.sent } : {};
    const turn =
      (await leaveTurn(
        r,
        r.me,
        text,
        event.replyToMessageId,
        isMergedBurst(event) || event.forwarded === true,
      )) ??
      (await renameTurn(r, r.me, text)) ??
      // T-440: an urgent line is never the answer to the guardian or the preferences question;
      // the question stays open and the turn goes on
      (urgentTurns.has(event) ? undefined : await guardianAnswerTurn(r, r.me, text)) ??
      (urgentTurns.has(event) ? undefined : await prefsTurn(r, r.me, event, text));
    return turn === undefined ? { r, ...first } : { r, turn: withFirst(turn, urgent?.sent) };
  }

  /** T-440: the urgent number line sent ahead of the turn, first in its outbound. */
  function withFirst(turn: TurnResult, first: readonly Outbound[] | undefined): TurnResult {
    if (first === undefined || first.length === 0) return turn;
    return { ...turn, outbound: [...first, ...turn.outbound], silent: false };
  }

  /** Addressed to Trav by its words or the platform ("@trav", "trav, …"). */
  const addressedText = (event: InboundMessage, text: string): boolean =>
    event.platformMention === true || hasAtTrav(text) || TRAV_VOCATIVE_PREFIX.test(text);

  /** T-503: the prefs turns whose DM reply acks a saved answer ("got it: …", "added: …"). */
  const PREFS_ACK_NOTES: ReadonlySet<string> = new Set([
    'prefs:answered',
    'prefs:added',
    'prefs:set',
    'prefs:edit',
  ]);

  /**
   * T-503: the DM acks of this prefs turn the minors screen held (a `content.suppressed`
   * with a `minor_` cause since `before`), as the neutral ack. Same id: the channel never
   * saw the held one.
   */
  function heldByMinorsScreen(
    r: Resolved,
    drafts: readonly Outbound[],
    sent: readonly Outbound[],
    before: ReadonlySet<string>,
  ): OutboundMessage[] {
    const held = new Set(
      stores.group.audit
        .listByGroup(r.group.groupId)
        .filter(
          (e) =>
            !before.has(e.id) &&
            e.type === 'content.suppressed' &&
            /^minor_/u.test(String(e.payload['cause'] ?? '')),
        )
        .map((e) => String(e.payload['messageDraftId'] ?? '')),
    );
    return drafts.flatMap((d) =>
      !isReaction(d) && d.to.kind === 'member' && held.has(d.id) && !wentOut(sent, d.id)
        ? [{ ...d, text: PREFS_SAVED_NEUTRAL_TEXT }]
        : [],
    );
  }

  /**
   * T-230: "@trav prefs" and friends, and the answer to Trav's one "what do
   * you like on a trip?" DM. Before the turn's own flows, so an answer in the
   * DM is never a model turn and never filed as DM-only wording (it was given
   * to shape group plans, and only its structured read ever reaches a prompt).
   */
  async function prefsTurn(
    r: Resolved,
    me: Member,
    event: InboundMessage,
    text: string,
  ): Promise<TurnResult | undefined> {
    if (me.role === 'guest' || !prefs.mayHandle(me, r.lane, text)) return undefined;
    const before = snapshotAudit(r.group.groupId);
    // T-504: a DM soon after an urgent line ("found her, she was at the pool. sorry!")
    const afterUrgent = r.lane === 'dm' ? afterUrgentOf(r, me) : undefined;
    const out: PrefsTurnOutcome | undefined = await prefs.turn({
      ...(afterUrgent !== undefined ? { afterUrgent } : {}),
      // SC-71: in the window the wide window reading is never an answer either
      ...(heldVenueAskRecent(r, me.memberId) ? { windowOpen: true } : {}),
      group: r.group,
      trip: r.trip,
      members: r.members,
      me,
      lane: r.lane,
      text,
      now: r.now,
      forwarded: event.forwarded === true,
      messageId: event.messageId,
      addressed: r.lane === 'dm' || addressedText(event, text),
      going: () =>
        goingNow({ stores, trip: r.trip, members: r.members, me, lane: r.lane, now: r.now }),
    });
    if (out === undefined) return undefined;
    if (r.lane === 'group') laneText.notePublic(r.group.groupId, text);
    let drafts: Outbound[] = [...out.drafts];
    // Newcomer setup: T-166's one apps ask rides on the reply to their answer.
    const appsAsk =
      out.thenApps !== undefined && !appsAskPointless(r.trip)
        ? settleFlow.askOnJoin({
            groupId: r.group.groupId,
            trip: r.trip,
            member: me,
            now: r.now,
          })[0]
        : undefined;
    if (out.thenApps !== undefined && appsAsk === undefined && drafts[0] !== undefined) {
      // Nothing to ask (a family pot, or asked before): the plain ack instead.
      const first = drafts[0] as OutboundMessage;
      const read = out.thenApps.savedRead;
      drafts = [
        { ...first, text: read === undefined ? PREFS_SKIPPED_TEXT : prefsSavedTextOf(read, true) },
        ...drafts.slice(1),
      ];
    }
    if (out.thumbsUp === true)
      drafts.push({
        id: ids.next('msg'),
        groupId: r.group.groupId,
        kind: 'reaction',
        to: { kind: 'group' },
        targetMessageId: event.messageId,
        emoji: '👍',
      });
    // T-277 r2: the group "got it: …" ack repeats the fast model's reading of
    // the member's words; in a family-mode group it goes through the meaning
    // check, and a held one becomes the neutral ack (none of their words).
    /** T-305: in a group whose ages are unconfirmed the ack is screened like family mode. */
    let ackOptions: TurnSendContext['optionsFor'];
    if (
      r.lane === 'group' &&
      (out.note === 'prefs:answered' || out.note === 'prefs:set' || out.note === 'prefs:edit')
    ) {
      const checked = await familyChecked(r, drafts, (o) => o.to.kind === 'group');
      if (ageUnconfirmedOnly(r))
        ackOptions = (o) =>
          checked?.(o)?.modelWritten === true ? { modelWritten: true } : undefined;
      drafts = drafts.map((d) => {
        const hold = isReaction(d) ? undefined : checked?.(d)?.meaningHold;
        if (hold === undefined || isReaction(d)) return d;
        audit(r, {
          type: 'content.suppressed',
          actor: TRAV_ACTOR,
          visibility: 'group',
          payload: {
            cause: 'minor_meaning_check',
            messageDraftId: d.id,
            detail: hold,
            part: 'prefs_ack',
          },
        });
        return { ...d, text: PREFS_SAVED_NEUTRAL_TEXT };
      });
    }
    // T-277: "what does everyone like" lists the blend (members' stored tastes)
    let sent =
      out.note === 'prefs:group_blend'
        ? await sendStoredWords(r, me, drafts, { kind: 'tastes' })
        : await send(r, drafts, ackOptions);
    // T-503: in a family-mode group the minors screen also reads an adult's own DM, so an
    // ack that repeats "a night out" or "a beach bar" was held and the answer heard nothing.
    // A held DM ack goes out as the neutral one (none of their words), never silence.
    if (r.lane === 'dm' && PREFS_ACK_NOTES.has(out.note ?? ''))
      sent = [...sent, ...(await send(r, heldByMinorsScreen(r, drafts, sent, before)))];
    const first = drafts[0];
    if (appsAsk !== undefined && first !== undefined && wentOut(sent, first.id)) appsAsk.commit();
    return { ...turnOf(r, sent, out.note, before), modelSources: [...out.modelSources] };
  }

  // ---------- public ----------

  async function dispatch(r: Resolved, event: InboundEvent): Promise<TurnResult> {
    // 0. an answer to a "looks shared?" DM card (T-013, `ingest/pending.ts`):
    // the owner's Share it / Keep private / 👍 / 👎 / typed reply. Anyone
    // else touching the card is ignored silently.
    const share = matchShareAnswer(stores, {
      event,
      me: r.me,
      groupId: r.group.groupId,
      cardOf: (id) => cards.get(id)?.card,
    });
    if (share !== undefined) return shareTurn(r, share);
    switch (event.type) {
      case 'member_joined':
      case 'member_left': {
        // A roster change can start (or end) family mode: VOICE §8 notice, at most once.
        const before = snapshotAudit(r.group.groupId);
        const notice = r.lane === 'group' ? await familyNotice(r) : [];
        return silent(`membership:${event.type}`, {
          outbound: notice,
          silent: notice.length === 0,
          auditEventIds: auditIdsSince(r.group.groupId, before),
        });
      }
      case 'reaction': {
        if (event.removed) return silent('reaction:removed');
        const intent = reactionIntent(event.reaction);
        if (receipts.owns(event.targetMessageId)) {
          const answer =
            intent === 'approve' ? 'confirm' : intent === 'decline' ? 'drop' : undefined;
          return receiptAnswerTurn(r, event.targetMessageId, answer);
        }
        const ref = cards.get(event.targetMessageId);
        if (intent === 'decline' && ref !== undefined && isLoggedExpenseCard(ref))
          return undoExpense(r, ref, 'reaction', event.messageId);
        // T-226 r4 #4: 👎 on a "fixed:" / "refund:" / "undone:" line puts it back.
        if (intent === 'decline' && ref === undefined && r.me !== null && r.trip !== null) {
          const fix = correctionByLine(stores, r.group.groupId, event.targetMessageId);
          if (
            fix !== undefined &&
            canRequest(r.identity) &&
            mayRevertCorrection(stores, r.trip, r.me.memberId, fix, r.now) // T-261 r3
          )
            return undoCorrectionTurn(r, r.me, fix, event.messageId);
        }
        // On the final settle card (VOICE §4.6, T-166): a payee's 👍 is Got it,
        // a payer's 👍 is Sent, 👎 takes back the reactor's own last step.
        if (
          (intent === 'approve' || intent === 'decline') &&
          ref !== undefined &&
          isFinalSettleCard(r, ref)
        ) {
          const action: SettleAction = intent === 'decline' ? 'undo' : thumbsUpAction(r, ref);
          return settleTurn(r, ref, action, 'reaction', event.messageId);
        }
        // T-198: 👍 / 👎 on the "who's in? … 👍 if that's right" check.
        const check = rosterChecks.get(event.targetMessageId);
        if (check !== undefined && (intent === 'approve' || intent === 'decline'))
          return rosterCheckTurn(r, check, intent, event.messageId);
        // T-198: a 👍 on an options card is not a pick: ask which one, once.
        if (intent === 'approve' && ref?.card.type === 'options') return whichOptionTurn(r, ref);
        if (intent === undefined || ref?.proposalId === undefined)
          return silent('reaction:not_approval');
        return routeApproval(r, event, intent, '', 'reaction', ref.proposalId, event.messageId);
      }
      case 'button_tap': {
        if (receipts.owns(event.cardMessageId)) {
          const answer =
            event.actionId === 'confirm'
              ? 'confirm'
              : event.actionId === 'decline'
                ? 'drop'
                : undefined;
          return receiptAnswerTurn(r, event.cardMessageId, answer);
        }
        const ref = cards.get(event.cardMessageId);
        if (event.actionId === 'undo' && ref !== undefined && isLoggedExpenseCard(ref))
          return undoExpense(r, ref, 'button', event.messageId);
        // [Sent] / [Got it] / [Undo] on the final settle card (T-166); [Paid] on
        // a card from before T-166 is a Sent. A value is `from:to`.
        if (ref !== undefined && isFinalSettleCard(r, ref)) {
          const action: SettleAction | undefined =
            event.actionId === 'sent' || event.actionId === 'paid'
              ? 'sent'
              : event.actionId === 'got_it'
                ? 'got_it'
                : event.actionId === 'undo'
                  ? 'undo'
                  : undefined;
          if (action !== undefined)
            return settleTurn(r, ref, action, 'button', event.messageId, event.value);
        }
        // A tap on a group flight option (T-074) is "book option N" from the
        // tapper: a proposal through the approval policy, never a purchase.
        if (event.actionId === 'pick' && ref?.card.type === 'options') {
          // T-168 (b): a ticket options card's pick is the asker's approval.
          if (deps.proposals.ticketChoice(ref.cardId) !== undefined)
            return pickTicketTurn(
              r,
              ref.cardId,
              optionIndexOf(event.value, ref.cardId),
              event.messageId,
            );
          return pickFlightOption(r, ref, event.value, event.messageId);
        }
        const intent: ApprovalIntent | undefined =
          event.actionId === 'approve' ||
          event.actionId === 'decline' ||
          event.actionId === 'not_me'
            ? event.actionId
            : undefined;
        if (intent === undefined || ref?.proposalId === undefined)
          return silent(`button:${event.actionId}`);
        return routeApproval(r, event, intent, '', 'button', ref.proposalId, event.messageId);
      }
      case 'message':
        return handleMessage(r, event);
    }
  }

  /**
   * T-230: the one "what do you like on a trip?" DM to members the server
   * provisioned, after a member's turn: all of them on a line addressed to
   * Trav (the group's first "@trav hi"), else the speaker. Recorded only once
   * delivered; never to someone opted out. A failure never undoes the turn.
   */
  async function withPrefsAsks(
    r: Resolved,
    event: InboundEvent,
    res: TurnResult,
  ): Promise<TurnResult> {
    if (event.type !== 'message' || r.me === null || r.me.role === 'guest') return res;
    // T-440: never a "what do you like on a trip?" DM right after an urgent or essentials line
    if (urgentTurns.has(event)) return res;
    try {
      const groupId = r.group.groupId;
      const members = stores.group.members.listByGroup(groupId);
      const me = members.find((m) => m.memberId === r.me!.memberId) ?? r.me;
      const asks = prefs.dueAsks({
        group: stores.group.groups.get(groupId) ?? r.group,
        trip: r.trip,
        members,
        speaker: me,
        addressed: r.lane === 'group' && addressedText(event, stripInvisible(event.text)),
        now: clock.now(),
        held: (m) => deps.dmHold?.(m.memberId) === true,
      });
      if (asks.length === 0) return res;
      const before = snapshotAudit(groupId);
      let sent: readonly Outbound[] = [];
      try {
        sent = await send(
          r,
          asks.map((a) => a.message),
        );
      } catch {
        // Counted as a failed try below, like a refused send.
      }
      // T-230 r2: a DM that neither went out nor was queued counts as a try;
      // after two, Trav stops and says so once in the group (naming nobody).
      let gaveUp = false;
      for (const a of asks) {
        if (wentOut(sent, a.message.id)) a.commit();
        else if (a.failed().gaveUp) gaveUp = true;
      }
      const notice = gaveUp ? prefs.unreachableNotice(r.group, clock.now()) : undefined;
      if (notice !== undefined) {
        const out = await send(r, [notice.message]);
        if (wentOut(out, notice.message.id)) notice.commit();
        sent = [...sent, ...out];
      }
      return {
        ...res,
        outbound: [...res.outbound, ...sent],
        auditEventIds: [...new Set([...res.auditEventIds, ...auditIdsSince(groupId, before)])],
        silent: res.silent && sent.length === 0,
        // Shown in the server's `turn` log line (ids-only audit: `preferences.ask_failed`).
        ...(gaveUp ? { note: `${res.note} +prefs:dm_unreachable` } : {}),
      };
    } catch {
      return res;
    }
  }

  /**
   * T-166: the one "which apps do you use?" DM, after the turn: to a member
   * who just joined (sign-up), and to anyone who now owes or is owed money and
   * was never asked. Never twice, never to a guest or a minor
   * (`settle/profiles.ts`). A failure here never undoes the turn.
   */
  async function withProfileAsks(
    r: Resolved,
    event: InboundEvent,
    res: TurnResult,
  ): Promise<TurnResult> {
    if (event.type === 'member_left') return res;
    try {
      const now = clock.now();
      const groupId = r.group.groupId;
      const before = snapshotAudit(groupId);
      const trip = stores.group.trips.current(groupId, now) ?? null;
      // T-230: nobody settles up on a family pot, so nobody is asked for apps.
      if (appsAskPointless(trip)) return res;
      const asks: PendingAsk[] = [];
      if (event.type === 'member_joined' && r.me !== null)
        asks.push(...settleFlow.askOnJoin({ groupId, trip, member: r.me, now }));
      const members = stores.group.members.listByGroup(groupId);
      for (const a of settleFlow.asksForBalances({ groupId, trip, members, now }))
        if (!asks.some((x) => x.memberId === a.memberId)) asks.push(a);
      if (asks.length === 0) return res;
      const sent = await send(
        r,
        asks.map((a) => a.message),
      );
      // Recorded as asked only once the DM really went out: never twice, never lost.
      const sentIds = new Set(sent.filter((o) => !isReaction(o)).map((o) => o.id));
      for (const a of asks) if (sentIds.has(a.message.id)) a.commit();
      return {
        ...res,
        outbound: [...res.outbound, ...sent],
        auditEventIds: [...new Set([...res.auditEventIds, ...auditIdsSince(groupId, before)])],
        silent: res.silent && sent.length === 0,
      };
    } catch {
      return res;
    }
  }

  /**
   * T-170 r3: the DM could answer an open question in more than one group.
   * Trav asks which, in that DM, and holds the text for 10 minutes; a reply
   * naming one of the groups replays it there (`routeDmEvent`).
   */
  async function askWhichGroup(
    r: Resolved,
    event: InboundMessage,
    before: ReadonlySet<string>,
  ): Promise<TurnResult> {
    const groups = r.ambiguous ?? [];
    const row = stores.group.members.getBySenderId(r.group.groupId, event.sender);
    if (row === undefined) return silent('route:ambiguous');
    const question: OutboundMessage = {
      id: ids.next('msg'),
      groupId: r.group.groupId,
      to: { kind: 'member', memberId: row.memberId },
      text: whichGroupText(groups.map((g) => groupWords(g).toLowerCase())),
    };
    const sent = await send(r, [question]);
    if (wentOut(sent, question.id))
      whichAsks.set(event.sender, {
        text: stripInvisible(event.text),
        groupIds: groups.map((g) => g.groupId),
        at: r.now,
      });
    return turnOf(r, sent, 'route:which_group', before);
  }

  async function handleInbound(event: InboundEvent): Promise<TurnResult> {
    if (!remember(dedupeKey(event))) return silent('duplicate');
    let r: Resolved | undefined;
    let before: ReadonlySet<string> | undefined;
    try {
      r = resolve(event);
      if (r === undefined) return silent('unknown_conversation');
      before = snapshotAudit(r.group.groupId);
      // ---- T-244: an operator's "spend" DM is machine-wide, so it never waits for
      // "which chat?" (unambiguous DMs reach the same answer in `dispatch`).
      if (
        r.lane === 'dm' &&
        r.ambiguous !== undefined &&
        event.type === 'message' &&
        event.forwarded !== true &&
        r.me !== null
      ) {
        const spent = spendTurnFor(r, r.me, stripInvisible(event.text), true, isMergedBurst(event));
        if (spent?.note === 'spend:answer' || spent?.note === 'spend:unavailable')
          return await bookingsOffTurn(r, spent.text, spent.note);
      }
      // ---- end T-244 ----
      // T-170 r3: a DM that could answer open questions in two groups waits for "which chat?".
      if (r.lane === 'dm' && event.type === 'message') {
        whichAsks.delete(event.sender);
        if (r.ambiguous !== undefined) return await askWhichGroup(r, event, before);
        if (r.replayText !== undefined) event = { ...event, text: r.replayText };
      }
      // A bare tapback can't say which: it answers nothing (never an age step's "yes").
      if (r.lane === 'dm' && r.ambiguous !== undefined) return silent('route:ambiguous');
      // T-239: every group message, from a member or a guest, before anything
      // can answer it: anyone but the anchored member breaks the follow-up.
      if (r.lane === 'group' && event.type === 'message' && event.attachmentFollowUp !== true)
        noteGroupSender(r.group.groupId, r.me?.memberId ?? null);
      // T-170: roster changes, newcomer setup answers, "@trav leave", renames.
      // A message's late photos (T-229 r2) carry no words: none of that applies.
      const pre =
        event.type === 'message' && event.attachmentFollowUp === true
          ? { r }
          : await beforeDispatch(r, event);
      if (pre.turn !== undefined) {
        noteFollowUpAnchor(r, event, pre.turn);
        return pre.turn;
      }
      r = pre.r;
      const dispatched = await dispatch(r, event);
      // B: a number line sent in place of a refusal goes first in the turn's outbound
      const distressOut = turnInbound.getStore()?.distressOut ?? [];
      const turn = await withPrefsAsks(
        r,
        event,
        await withProfileAsks(r, event, withFirst(withFirst(dispatched, distressOut), pre.first)),
      );
      noteFollowUpAnchor(r, event, turn);
      return turn;
    } catch (e) {
      return failTurn(r, e, 'messageId' in event ? event.messageId : undefined, before);
    } finally {
      // "card import on" in this turn ⇒ the owner's next digest-slot import is queued.
      scheduleCardImports();
    }
  }

  /**
   * T-067: one owner's scheduled card sync at a digest slot. Consent and
   * eligibility are checked by the import itself (consent off or a minor ⇒
   * the provider is never called); every run writes an owner-only
   * `card_import.ran` row (status and counts, never amounts or merchants).
   * The job queues the owner's next slot unless consent is off or the owner
   * can no longer be imported (turning consent back on re-queues it). A job
   * drained after a clock jump that did not land on a slot waits for the next
   * one, so the DMs keep to 10:00 and 20:00 (VOICE §2).
   */
  async function runCardImportJob(job: ScheduledJob): Promise<TurnResult> {
    const owner =
      typeof job.payload['ownerMemberId'] === 'string' ? job.payload['ownerMemberId'] : undefined;
    const group = stores.group.groups.get(job.groupId);
    const trip = job.tripId === null ? undefined : stores.group.trips.get(job.tripId);
    if (owner === undefined || group === undefined || trip === undefined)
      return silent('scheduled:card_import:no_trip');
    if (deps.transactions === undefined) return silent('scheduled:card_import:no_provider');
    const now = clock.now();
    const member = stores.group.members
      .listByGroup(group.groupId)
      .find((m) => m.memberId === owner);
    if (member === undefined) return silent('scheduled:card_import:no_member');
    // A job queued while another trip was current ends here, not requeued (T-067 r2 #2).
    if (stores.group.trips.current(group.groupId, now)?.tripId !== trip.tripId) {
      return silent('scheduled:card_import:not_current_trip');
    }
    const before = snapshotAudit(group.groupId);
    const ran = (status: string, counts: Record<string, number> = {}): void => {
      stores.group.audit.append({
        groupId: group.groupId,
        tripId: trip.tripId,
        type: 'card_import.ran',
        actor: { kind: 'system', id: 'scheduler' },
        visibility: 'owner',
        ownerId: owner,
        payload: { jobId: job.jobId, slot: job.runAt, status, ...counts },
      });
    };
    const requeue = (): void => {
      const next = nextCardImportJob(trip, owner, now);
      if (next !== undefined) scheduler.schedule(next);
    };
    if (!atCardImportSlot(trip, now)) {
      ran('stale');
      requeue();
      return silent('scheduled:card_import:stale', {
        auditEventIds: auditIdsSince(group.groupId, before),
      });
    }
    let result: CardImportResult;
    try {
      result = await runCardImport(group, trip, {
        groupId: group.groupId,
        ownerMemberId: owner,
        delivery: 'now',
        atSlot: true,
      });
    } catch (e) {
      // A private-lane background job: never the group's failure line. Try again next slot.
      ran('failed', {});
      requeue();
      return silent(`scheduled:card_import:failed:${e instanceof TravError ? e.code : 'error'}`, {
        auditEventIds: auditIdsSince(group.groupId, before),
      });
    }
    ran(result.status, {
      stored: result.stored,
      prompted: result.prompted.length,
      updated: result.updated.length,
      ledgerUpdated: result.ledgerUpdated.length,
      expired: result.expired,
      dropped: result.dropped,
      messages: result.outbound.length,
    });
    if (
      result.status !== 'consent_off' &&
      result.status !== 'minor' &&
      result.status !== 'not_eligible'
    ) {
      requeue();
    }
    return {
      ...result,
      auditEventIds: auditIdsSince(group.groupId, before),
      note: `scheduled:card_import:${result.status}`,
    };
  }

  async function runScheduled(job: ScheduledJob): Promise<TurnResult> {
    let before: ReadonlySet<string> | undefined;
    try {
      before = snapshotAudit(job.groupId);
      // T-423: the caution flag's mirror is right (or, profile unreadable, on) while the job runs
      return await groupProfile.withJobAgeCaution(stores.group, job.groupId, () =>
        runScheduledJob(job),
      );
    } catch (e) {
      const group = stores.group.groups.get(job.groupId);
      if (group === undefined) return silent(`error:${e instanceof TravError ? e.code : 'failed'}`);
      const now = clock.now();
      return failTurn(
        {
          group,
          members: stores.group.members.listByGroup(group.groupId),
          trip: stores.group.trips.current(group.groupId, now) ?? null,
          identity: { kind: 'guest', senderId: 'scheduler' },
          me: null,
          lane: 'group',
          now,
        },
        e,
        job.jobId,
        before,
        true,
      );
    }
  }

  /** End-of-trip Wrapped (T-016): compose from the stores, send with its roast lines declared. */
  /** T-599: what a recap or Wrapped answer needs beyond the turn: its lane and the trip's mark. */
  function recapAskFacts(r: Resolved): { lane: 'group' | 'dm'; posted?: WrappedMark } {
    const posted = r.trip === null ? undefined : wrappedMark(stores, r.trip);
    return { lane: r.lane === 'group' ? 'group' : 'dm', ...(posted ? { posted } : {}) };
  }

  /**
   * End-of-trip Wrapped (T-016): compose from the stores, send with its roast lines declared.
   * T-599: once per trip, whoever starts it (this job, or an ask once it is due): the per-trip
   * mark (`recaps/recapAsk.ts`) stops a second post, and a tab question already asked
   * (`needs_guardian`) is never asked again (an ask gets the waiting line, the job stays quiet).
   */
  async function runWrappedJob(job: ScheduledJob, ask = false): Promise<TurnResult> {
    const group = stores.group.groups.get(job.groupId);
    const trip = job.tripId === null ? undefined : stores.group.trips.get(job.tripId);
    if (group === undefined || trip === undefined) return silent('scheduled:wrapped:no_trip');
    const mark = wrappedMark(stores, trip);
    if (mark?.state === 'posted') return silent('scheduled:wrapped:already_posted');
    const before = snapshotAudit(group.groupId);
    await tripJournal.flush(group.groupId); // T-234
    const r: Resolved = {
      group,
      members: stores.group.members.listByGroup(group.groupId),
      trip,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'group',
      now: clock.now(),
    };
    // T-311 (SC-25): the places the group lane still remembers as dropped by the age rules
    const leftOut = groupAgeRestricted(r) ? rememberedDroppedPlaces(r, null) : [];
    let placesNamed = false;
    const placesNamesHeld = (line: string): boolean => {
      if (leftOut.length === 0) return false;
      placesNamed = namesDroppedPlace(line, droppedNameForms(leftOut, dropContextOf(r)));
      return placesNamed;
    };
    // T-277: the journal's places line in a family group, through the meaning check
    // (T-311: told what was left out for this group, like the morning ideas)
    let placesHeld: safety.MeaningHoldReason | undefined;
    const note =
      leftOut.length > 0 ? `\n(left out for this group: ${leftOut.slice(0, 6).join('; ')})` : '';
    const placesCheck = async (line: string): Promise<boolean> => {
      const verdict = await familyVerdict([`${line}${note}`]);
      if (verdict.hold) placesHeld = verdict.reason;
      return !verdict.hold;
    };
    const composed = await composeWrapped(
      {
        stores,
        clock,
        ids,
        ...(deps.album !== undefined ? { album: deps.album } : {}),
        placesCheck,
        placesNamesHeld,
      },
      group.groupId,
      trip.tripId,
    );
    if (composed.kind === 'no_trip') return silent('scheduled:wrapped:no_trip');
    const draft = composed.kind === 'ok' ? composed.render.message : composed.message;
    if (placesNamed)
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: 'group',
        payload: {
          cause: safety.isFamilyMode(r.group, r.members, r.now)
            ? 'minor_nightlife'
            : 'age_restricted',
          messageDraftId: draft.id,
          detail: 'dropped_place_named',
          part: 'wrapped_places',
        },
      });
    if (placesHeld !== undefined)
      audit(r, {
        type: 'content.suppressed',
        actor: TRAV_ACTOR,
        visibility: 'group',
        payload: {
          cause: 'minor_meaning_check',
          messageDraftId: draft.id,
          detail: placesHeld,
          part: 'wrapped_places',
        },
      });
    if (composed.kind === 'needs_guardian' && mark?.state === 'asked') {
      if (!ask) return silent('scheduled:wrapped:waiting');
      const waiting = await send(r, [message(r, WRAPPED_WAITING_TEXT)]);
      return {
        outbound: waiting,
        toolCalls: [],
        auditEventIds: auditIdsSince(group.groupId, before),
        silent: waiting.length === 0,
        modelSources: [],
        note: 'scheduled:wrapped:waiting',
      };
    }
    const roastLines = composed.kind === 'ok' ? composed.render.roastLines : [];
    const extra = composed.kind === 'needs_guardian' ? composed.dms : [];
    const sent = await send(r, [draft, ...extra], (o) =>
      o.id === draft.id ? { roastLines } : undefined,
    );
    if (sent.some((o) => o.id === draft.id))
      markWrapped(stores, trip, {
        state: composed.kind === 'ok' ? 'posted' : 'asked',
        at: r.now,
      });
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: composed.kind === 'ok' ? 'scheduled:wrapped' : 'scheduled:wrapped:needs_guardian',
    };
  }

  /**
   * Morning After / daily settle-up (T-015): full recap, quiet settle-up or
   * silence, from the stores. A job drained long after its time (a clock jump
   * past it) is skipped, never posted stale.
   */
  async function runMorningAfterJob(job: ScheduledJob): Promise<TurnResult> {
    const group = stores.group.groups.get(job.groupId);
    const trip = job.tripId === null ? undefined : stores.group.trips.get(job.tripId);
    const date = typeof job.payload['date'] === 'string' ? job.payload['date'] : undefined;
    if (group === undefined || trip === undefined || date === undefined)
      return silent('scheduled:morning_after:no_trip');
    const now = clock.now();
    // ARCHITECTURE Flow 3: the job reschedules the next morning itself (same
    // jobId ⇒ idempotent; never one that is already due, so a drain never loops).
    // T-232: at the group's own morning time.
    const custom = group.settings.morningTime !== undefined;
    const next = nextMorningAfterJob(trip, date, custom ? ideasMod.morningAtOf(group) : undefined);
    if (next !== undefined && parseIso(next.runAt) > parseIso(now)) scheduler.schedule(next);
    if (parseIso(now) - parseIso(job.runAt) > RECAP_STALE_MS) {
      // T-232 r2 #5: a skipped morning is a lost one (error-level log, never a chat line).
      if (!ideasMod.morningHandled(stores, group.groupId, date))
        deps.onMorningLost?.({ groupId: group.groupId, date, reason: 'stale' });
      return silent('scheduled:morning_after:stale');
    }
    // ---- T-232 (D-063): one morning message per local day per group, across
    // restarts (claimed before composing); the first trip day is ideas-only.
    if (!ideasMod.claimMorning(stores, group.groupId, trip.tripId, date, now))
      return silent('scheduled:morning_after:already_sent');
    // r2 #5: a scheduled morning never posts a failure line. A throw after the
    // claim settles the morning as lost, logs it, and stays silent; the
    // outcome (and the ideas that went out, r2 #2) is kept with the claim.
    const sentIdeas: { ideas: readonly ideasMod.Idea[] } = { ideas: [] };
    try {
      const turn = await morningAfterBody(group, trip, date, now, sentIdeas);
      ideasMod.settleMorning(
        stores,
        group.groupId,
        date,
        turn.outbound.length > 0 ? 'sent' : 'silent',
        turn.outbound.length > 0 ? sentIdeas.ideas : [],
      );
      return turn;
    } catch (e) {
      const reason = e instanceof TravError ? e.code : 'failed';
      ideasMod.settleMorning(stores, group.groupId, date, 'lost');
      deps.onMorningLost?.({ groupId: group.groupId, date, reason });
      return silent(`scheduled:morning_after:lost:${reason}`);
    }
  }

  /** The claimed morning: compose and send (T-232: may throw; the caller keeps it silent). */
  async function morningAfterBody(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
    sentIdeas: { ideas: readonly ideasMod.Idea[] },
    withWeather = true, // T-280
  ): Promise<TurnResult> {
    const wantIdeas = ideasMod.ideasWanted(group, trip, date);
    const before = snapshotAudit(group.groupId);
    // T-234: lines still waiting for the live journal read go first.
    await tripJournal.flush(group.groupId);
    if (wantIdeas && date === trip.startDate)
      return morningIdeasOnlyTurn(group, trip, date, now, before, true, sentIdeas, withWeather);
    // ---- end T-232
    const composed = await composeMorningAfter(
      {
        stores,
        clock,
        ids,
        ...(deps.album !== undefined ? { album: deps.album } : {}),
        chatTimes: (groupId) => chatTimes.get(groupId) ?? [],
      },
      group.groupId,
      trip.tripId,
      date,
    );
    if (composed.kind === 'no_trip') return silent('scheduled:morning_after:no_trip');
    if (composed.kind === 'silent') {
      // T-232: nothing to recap, but the day still gets its ideas.
      if (wantIdeas)
        return morningIdeasOnlyTurn(group, trip, date, now, before, false, sentIdeas, withWeather);
      return silent('scheduled:morning_after:silent');
    }
    const r: Resolved = {
      group,
      members: stores.group.members.listByGroup(group.groupId),
      trip,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'group',
      now,
    };
    const roastLines = composed.kind === 'ok' ? composed.roastLines : [];
    // T-232: the ideas section after the recap body (its own renderer;
    // SEAM(T-226) changes the body, never this). Any failure: the recap as it was.
    let draft: OutboundMessage = composed.message;
    let ideasNote = '';
    // T-262: the day's holiday line (nothing when holidays are off or nothing is due).
    const holiday =
      composed.kind === 'ok'
        ? await holidaysMod.morningHolidayNote(
            { source: holidaySource, stores },
            group,
            r.members,
            trip,
            date,
            now,
          )
        : undefined;
    if (wantIdeas && composed.kind === 'ok') {
      // r2 #5: a throw while composing the ideas costs the ideas, never the recap.
      const res = await safeMorningIdeasFor(group, trip, date, now, withWeather);
      const withIdeas =
        res.kind === 'ok'
          ? ideasMod.appendIdeas(composed.message, res.ideas, holiday?.line) // T-262
          : undefined;
      const fit = withIdeas !== undefined && ideasPassScreen(r, withIdeas, res, roastLines);
      // T-277: the ideas in the message, through the meaning check in a family group
      const held = fit && res.kind === 'ok' && (await ideasHeld(r, withIdeas, res.ideas));
      if (fit && !held) {
        draft = withIdeas;
        ideasNote = '+ideas';
        if (res.kind === 'ok') sentIdeas.ideas = ideasMod.ideasIn(withIdeas.text, res.ideas);
      } else {
        ideasNote = `+no_ideas:${res.kind === 'none' ? res.reason : held ? 'held' : 'unfit'}`;
      }
    }
    // T-262: the holiday line goes before the weather clause (it wins when both don't fit).
    if (composed.kind === 'ok') draft = holidaysMod.withMorningHoliday(draft, holiday);
    // T-260: one weather clause for the day (nothing when weather is off).
    const day =
      composed.kind === 'ok' ? await morningWeatherFor(group, trip, date, now) : undefined;
    if (composed.kind === 'ok') draft = withMorningWeather(r, draft, day, roastLines);
    // T-280: made-up weather never steers ideas the message doesn't label: again without it
    if (withWeather && ideasNote === '+ideas' && demoWeatherUnlabelled(trip, day, draft.text))
      return morningAfterBody(group, trip, date, now, sentIdeas, false);
    const extra = composed.kind === 'needs_guardian' ? composed.dms : [];
    // SAFETY §2.8: a candidate roast line the gates dropped is audited (cause only, never the line).
    for (const s of composed.kind === 'ok' ? composed.suppressedRoast : []) {
      audit(r, {
        type: 'roast.suppressed',
        actor: { kind: 'system', id: 'trav' },
        visibility: 'group',
        payload: {
          cause: s.cause,
          messageDraftId: draft.id,
          ...(s.topicCategory !== undefined ? { topicCategory: s.topicCategory } : {}),
        },
      });
    }
    const draftId = draft.id;
    const sent = await send(r, [draft, ...extra], (o) =>
      o.id === draftId ? { roastLines } : undefined,
    );
    holidaysMod.markHolidaySaid(stores, group.groupId, trip.tripId, holiday, sent); // T-262
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note:
        composed.kind === 'ok'
          ? `scheduled:morning_after:${composed.mode}${ideasNote}`
          : 'scheduled:morning_after:needs_guardian',
    };
  }

  // ---------- T-232 (D-063): the morning ideas section ----------

  /** r2 #5: `morningIdeasFor`, with any throw turned into no ideas (the recap still goes). */
  async function safeMorningIdeasFor(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
    withWeather = true, // T-280
  ): Promise<ideasMod.IdeasResult> {
    try {
      return await morningIdeasFor(group, trip, date, now, withWeather);
    } catch {
      return { kind: 'none', reason: 'error' };
    }
  }

  /** The ideas for one morning, from the stores, the group thread and the seams. Never throws. */
  async function morningIdeasFor(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
    withWeather = true, // T-280
  ): Promise<ideasMod.IdeasResult> {
    const members = stores.group.members.listByGroup(group.groupId);
    const roster = presentRoster(members).filter((m) => !isOnboardingPending(m));
    const first = roster[0];
    if (first === undefined) return { kind: 'none', reason: 'nobody' };
    // Who is around today: the roster minus anyone out of today's plan (T-230's rule).
    const going = goingNow({ stores, trip, members: roster, me: first, lane: 'group', now });
    // T-230: the blended preferences of the people going (names nobody; minors filtered).
    const blend = prefs.blendOf(group, going, now);
    const familySafe =
      safety.isFamilyMode(group, members, now) ||
      safety.groupAgeUnconfirmed(group, members, now) || // T-305: the whole group reads it
      groupProfile.profileHintGates(stores.group, group, members, now) || // T-304: only where ages are unconfirmed
      going.some(
        (m) =>
          safety.isMinor(m, now) ||
          (safety.isAgeUnknown(m, now) && !group.settings.allAdultsConfirmed),
      );
    const names = new Map(members.map((m) => [m.memberId, m.displayName] as const));
    const said = (recent.get(laneKey(group.groupId, 'group', null)) ?? []).filter(
      (m) => !m.fromTrav && m.senderMemberId !== null,
    );
    // T-213: group lines only, and any DM wording that reached them redacted.
    const chatLines = laneText.redactDeep(
      group.groupId,
      ideasMod.linesSinceYesterdayNoon(said, date, trip.timeZone, now).map((m) => ({
        name: names.get(m.senderMemberId!) ?? m.senderDisplayName,
        text: m.text,
        at: m.at,
      })),
    );
    // T-234 wired: the trip journal, place names only (no member names or
    // quotes reach the ideas call). A caller-supplied reader still wins.
    // T-232 r2 #8: a self-attested minor's entries, and places naming them, never reach it.
    const hiddenNames = members
      .filter((m) => m.ageSelfAttested === true && safety.isMinor(m, now))
      .map((m) => m.displayName.trim().toLowerCase())
      .filter((n) => n.length > 1);
    const namesHidden = (place: string): boolean =>
      hiddenNames.some((n) => place.toLowerCase().includes(n));
    const journalItems = (tripId: string) =>
      withoutUnnamed(journalView(stores.group, tripId as TripId, { now }), members, now);
    const journalReader: ideasMod.TripJournalReader = deps.morningIdeas?.journal ?? {
      visitedPlaces: (tripId) => journal.visited(journalItems(tripId)).map((v) => v.place),
      journalForDay: (tripId, localDay) =>
        journal
          .forDay(journalItems(tripId), localDay)
          .filter((i) => i.status === 'done')
          .map((i) => i.place),
    };
    const t = parseIso(now);
    const bookedToday = stores.group.trips
      .listActivities(trip.tripId)
      .filter(
        (a) =>
          a.startsAt !== undefined &&
          a.bookingId !== undefined &&
          parseIso(a.startsAt) >= t &&
          localDate(a.startsAt, trip.timeZone) === date,
      )
      .filter((a) => !familySafe || a.kind !== 'nightlife')
      .map((a) => ({ label: a.name, startsAt: a.startsAt! }));
    const input: ideasMod.MorningIdeasInput = {
      city: trip.city,
      timeZone: trip.timeZone,
      date,
      dayNumber: ideasMod.dayNumberOf(trip, date),
      lastDay: date === trip.endDate,
      members,
      going,
      blend,
      familySafe,
      chatLines,
      bookedToday,
      // r2 #8: the logged merchants and plans too: none naming a self-attested minor.
      visited: ideasMod
        .visitedPlaces(stores, trip, now, journalReader)
        .filter((p) => !namesHidden(p)),
      yesterday: journalReader
        .journalForDay(trip.tripId, addDays(date, -1))
        .filter((p) => !namesHidden(p)),
      privateLeak: (text) => laneText.leaks(group.groupId, text, 'strict').length > 0,
      // r2 #2: never the same idea (or place) as the last few mornings.
      recentIdeas: ideasMod.recentIdeasFor(stores, group.groupId, date),
      // T-260: the day's weather (numbers only), so a rainy day leans indoors.
      ...(await morningIdeasWeather(group, trip, date, now, withWeather)),
      ...groupProfile.ideasProfileOf(stores.group, group, members, now), // T-304
    };
    // T-233 (D-062) reuse contract: same switch, per-group daily cap, spend and screens.
    const webCfg = deps.webSearch ?? WEB_SEARCH_OFF;
    const webCtx = { config: webCfg, stores, groupId: group.groupId, trip, now };
    const webSearch: ideasMod.IdeasWebSearch | undefined =
      webCfg.enabled && model.mode === 'live'
        ? {
            options: () => suggestionModelOptions({ ...webCtx, modelMode: model.mode }),
            after: (res) => {
              const done = afterWebSearch({ ...webCtx, members }, res);
              for (const ev of done.events) deps.onWebSearchEvent?.(ev);
              return done;
            },
            failed: () =>
              deps.onWebSearchEvent?.({
                type: 'websearch.degraded',
                groupId: group.groupId,
                reason: 'request_failed',
              }),
            // r2 #7: as `recordPartial` on a chat turn.
            partial: (e) => {
              const n = partialWebSearchesOf(e);
              if (n <= 0) return;
              const total = recordWebSearches(stores, group.groupId, trip, now, n);
              deps.onWebSearchEvent?.({ type: 'websearch.used', groupId: group.groupId, count: n });
              if (total >= webCfg.maxPerDay)
                deps.onWebSearchEvent?.({
                  type: 'websearch.capped',
                  groupId: group.groupId,
                  count: total,
                });
            },
          }
        : undefined;
    return ideasMod.buildMorningIdeas(input, {
      model,
      ...(webSearch !== undefined ? { webSearch } : {}),
    });
  }

  /**
   * The outbound screen keeps the ideas: a dry run on the section alone
   * (unchanged) and on the whole message (not blocked), with the same inputs
   * the send path gives it, so a screened idea costs the ideas, never the recap.
   */
  function ideasPassScreen(
    r: Resolved,
    msg: OutboundMessage,
    res: ideasMod.IdeasResult,
    roastLines: readonly string[],
  ): boolean {
    if (res.kind !== 'ok') return false;
    const ctx = {
      group: r.group,
      members: r.members,
      trip: r.trip,
      consent: (memberId: MemberId) => stores.private.getConsent(memberId, r.group.groupId),
      now: r.now,
    };
    const section = ideasMod.renderIdeasSection(res.ideas).join('\n');
    // SC-25 r2: an idea naming a place the age rules dropped in the group lane: no ideas
    if (groupAgeRestricted(r)) {
      const places = rememberedDroppedPlaces(r, null);
      if (
        places.length > 0 &&
        namesDroppedPlace(section, droppedNameForms(places, dropContextOf(r)))
      )
        return false;
    }
    const alone = safety.screenOutbound(
      { id: `${msg.id}:ideas`, groupId: msg.groupId, to: msg.to, text: section },
      ctx,
    );
    if (alone.outbound === null || isReaction(alone.outbound) || alone.outbound.text !== section)
      return false;
    return safety.screenOutbound(msg, { ...ctx, roastLines }).outbound !== null;
  }

  /**
   * T-277 (D-074): in a family-mode group the ideas section (model-written
   * live; offline, code lines that may carry the blend's tastes) goes through
   * the meaning check once, after the keyword checks passed it. Held: the
   * ideas are left out (the recap still goes; an ideas-only morning stays
   * silent) and `content.suppressed{minor_meaning_check}` is written for the
   * message, ids only.
   */
  async function ideasHeld(
    r: Resolved,
    msg: OutboundMessage,
    all: readonly ideasMod.Idea[],
  ): Promise<boolean> {
    // T-305: a group whose ages are unconfirmed takes the check too
    if (all.length === 0) return false;
    if (!safety.isFamilyMode(r.group, r.members, r.now) && !ageUnconfirmedOnly(r)) return false;
    // The ideas the message carries (fitting it may have dropped the last); all of them if unsure.
    const shown = ideasMod.ideasIn(msg.text, all);
    const ideas = shown.length > 0 ? shown : all;
    // SC-25 r2: the check is told which places were left out for this group
    const leftOut = rememberedDroppedPlaces(r, null);
    const note =
      leftOut.length > 0 ? `\n(left out for this group: ${leftOut.slice(0, 6).join('; ')})` : '';
    const verdict = await familyVerdict([
      `${ideasMod.renderIdeasSection(ideas).join('\n')}${note}`,
    ]);
    if (!verdict.hold) return false;
    audit(r, {
      type: 'content.suppressed',
      actor: TRAV_ACTOR,
      visibility: 'group',
      payload: {
        cause: 'minor_meaning_check',
        messageDraftId: msg.id,
        detail: verdict.reason,
        part: 'morning_ideas',
      },
    });
    return true;
  }

  /** The ideas-only good morning: the first trip day, or a morning with nothing to recap. */
  async function morningIdeasOnlyTurn(
    group: Group,
    trip: Trip,
    date: string,
    now: IsoDateTime,
    before: ReadonlySet<string>,
    first: boolean,
    sentIdeas: { ideas: readonly ideasMod.Idea[] },
    withWeather = true, // T-280
  ): Promise<TurnResult> {
    const res = await safeMorningIdeasFor(group, trip, date, now, withWeather);
    const members = stores.group.members.listByGroup(group.groupId);
    const holiday = await holidaysMod.morningHolidayNote(
      { source: holidaySource, stores },
      group,
      members,
      trip,
      date,
      now,
    ); // T-262
    const r: Resolved = {
      group,
      members,
      trip,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'group',
      now,
    };
    // T-299: no ideas left: the code-written facts (holiday, weather) still go
    if (res.kind !== 'ok') return morningFactsTurn(r, date, before, first, holiday, res.reason);
    const msg = ideasMod.ideasOnlyMessage(
      { groupId: group.groupId, members, timeZone: trip.timeZone, now, ids },
      res.ideas,
      ideasMod.dayNumberOf(trip, date),
      trip.city,
      first,
      holiday?.line, // T-262: a third idea gives way to the holiday line
    );
    if (msg === undefined || !ideasPassScreen(r, msg, res, []))
      return morningFactsTurn(r, date, before, first, holiday, 'unfit'); // T-299
    // T-277: held by the meaning check: no ideas this morning (T-299: the facts still go)
    if (await ideasHeld(r, msg, res.ideas))
      return morningFactsTurn(r, date, before, first, holiday, 'held');
    sentIdeas.ideas = ideasMod.ideasIn(msg.text, res.ideas);
    // T-260: one weather clause on the header line (nothing when weather is off).
    const day = await morningWeatherFor(group, trip, date, now);
    const out = withMorningWeather(r, msg, day, []);
    // T-280: made-up weather never steers ideas the message doesn't label: again without it
    if (withWeather && demoWeatherUnlabelled(trip, day, out.text))
      return morningIdeasOnlyTurn(group, trip, date, now, before, first, sentIdeas, false);
    const sent = await send(r, [out]);
    holidaysMod.markHolidaySaid(stores, group.groupId, trip.tripId, holiday, sent); // T-262
    return turnOf(
      r,
      sent,
      first ? 'scheduled:morning_ideas:first_day' : 'scheduled:morning_ideas',
      before,
    );
  }

  /**
   * T-299: a morning with nothing to recap and no ideas: the plain header with
   * the code-written holiday line and weather clause, no ideas section and no
   * word about them. Ideas the checks dropped (too few, unfit, held): either
   * line is enough. Any other failure (budget, model, malformed, withheld):
   * only with a holiday line. Nobody around, or nothing to say: silent.
   */
  async function morningFactsTurn(
    r: Resolved,
    date: string,
    before: ReadonlySet<string>,
    first: boolean,
    holiday: holidaysMod.HolidayNote | undefined,
    reason: string,
  ): Promise<TurnResult> {
    const quiet = silent(`scheduled:morning_ideas:none:${reason}`);
    const checked = reason === 'too_few' || reason === 'unfit' || reason === 'held';
    if (reason === 'nobody' || (!checked && holiday === undefined)) return quiet;
    const trip = r.trip!;
    const build = (withCity: boolean): OutboundMessage =>
      ideasMod.factsOnlyMorning(
        { groupId: r.group.groupId, members: r.members, timeZone: trip.timeZone, now: r.now, ids },
        ideasMod.dayNumberOf(trip, date),
        trip.city,
        withCity,
        holiday?.line,
      );
    // A city the screen would hold ("Rum Cay" with a minor): the header without it
    let plain = build(first);
    if (first) {
      const dry = safety.screenOutbound(plain, screenCtxOf(r));
      if (dry.outbound === null || isReaction(dry.outbound) || dry.outbound.text !== plain.text)
        plain = build(false);
    }
    const day = await morningWeatherFor(r.group, trip, date, r.now);
    const out = withMorningWeather(r, plain, day, []);
    const lines = out.text.split('\n');
    const hasHoliday = holiday !== undefined && lines.includes(holiday.line);
    if (!hasHoliday && (!checked || out.text === plain.text)) return quiet;
    const sent = await send(r, [out]);
    holidaysMod.markHolidaySaid(stores, r.group.groupId, trip.tripId, holiday, sent);
    const note = `scheduled:morning_ideas:none:${reason}+facts${sent.length > 0 ? '' : '_unsent'}`;
    return turnOf(r, sent, note, before);
  }

  /**
   * T-170 r2 #5: the one setup DM for a newcomer who was added and stayed
   * quiet. Nothing when they already got it (they spoke first), finished, or
   * left, or when onboarding is off. "Once" is recorded only on delivery
   * (`setupDm.commit`), like the spoken path.
   */
  async function runJoinHelloJob(job: ScheduledJob): Promise<TurnResult> {
    if (!onboardingOn) return silent('scheduled:onboarding_hello:off');
    const group = stores.group.groups.get(job.groupId);
    const memberId = typeof job.payload['memberId'] === 'string' ? job.payload['memberId'] : '';
    const newcomer = stores.group.members.get(memberId);
    if (group === undefined || newcomer === undefined || newcomer.groupId !== group.groupId)
      return silent('scheduled:onboarding_hello:gone');
    const now = clock.now();
    const hello = setupDm(obDeps, group, newcomer, now);
    if (hello === undefined) return silent('scheduled:onboarding_hello:already');
    const before = snapshotAudit(group.groupId);
    const r: Resolved = {
      group,
      members: stores.group.members.listByGroup(group.groupId),
      trip: stores.group.trips.current(group.groupId, now) ?? null,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'dm',
      now,
    };
    const sent = await send(r, [hello.message]);
    if (wentOut(sent, hello.message.id)) hello.commit();
    return turnOf(r, sent, 'scheduled:onboarding_hello', before);
  }

  /**
   * T-283: the family-mode notice a server start deferred out of quiet hours
   * (`familyNotice.ts`). `announceFamilyMode` is audited and idempotent, so it
   * still goes out at most once, and not at all if family mode ended since.
   */
  async function runFamilyNoticeJob(job: ScheduledJob): Promise<TurnResult> {
    const group = stores.group.groups.get(job.groupId);
    if (group === undefined) return silent('scheduled:family_notice:gone');
    const now = clock.now();
    const before = snapshotAudit(group.groupId);
    const sent = await announceFamilyMode(
      { stores, clock, ids, sendTurn: deps.sendTurn },
      group.groupId,
    );
    clearFollowUpAnchors(sent);
    const r: Resolved = {
      group,
      members: stores.group.members.listByGroup(group.groupId),
      trip: stores.group.trips.current(group.groupId, now) ?? null,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'group',
      now,
    };
    return turnOf(r, [...sent], 'scheduled:family_notice', before);
  }

  async function runScheduledJob(job: ScheduledJob): Promise<TurnResult> {
    if (job.kind === 'wrapped') return runWrappedJob(job);
    if (job.kind === 'morning_after') return runMorningAfterJob(job);
    if (job.kind === 'card_import') return runCardImportJob(job);
    if (job.kind === ONBOARDING_HELLO_JOB) return runJoinHelloJob(job);
    if (job.kind === FAMILY_NOTICE_JOB) return runFamilyNoticeJob(job);
    if (job.kind === 'expense_notice') {
      // T-165 r2: a held ledger notice's window ended; it goes out when this operation ends.
      notices.release(job);
      return silent('scheduled:expense_notice');
    }
    if (job.kind !== 'proposal_expiry') return silent(`scheduled:${job.kind}:not_handled`);
    const proposalId =
      typeof job.payload['proposalId'] === 'string' ? job.payload['proposalId'] : undefined;
    if (proposalId === undefined) return silent('scheduled:proposal_expiry:no_id');
    const proposal = stores.group.bookings.getProposal(proposalId);
    if (proposal === undefined || proposal.status !== 'pending')
      return silent('scheduled:proposal_expiry:not_pending');
    const group = stores.group.groups.get(proposal.groupId);
    if (group === undefined) return silent('scheduled:proposal_expiry:no_group');
    const now = clock.now();
    const before = snapshotAudit(group.groupId);
    const grant = stores.group.bookings.getGrantForProposal(proposalId);
    if (grant !== undefined) stores.group.bookings.saveGrant(approval.expireGrant(grant, now));
    stores.group.bookings.updateProposal({ ...proposal, status: 'expired' });
    stores.group.audit.append({
      groupId: group.groupId,
      tripId: proposal.tripId,
      type: 'approval.expired',
      actor: { kind: 'system', id: 'scheduler' },
      visibility: 'group',
      proposalId,
      idempotencyKey: proposal.idempotencyKey,
      payload: { expiresAt: grant?.expiresAt ?? job.runAt },
    });
    await deps.proposals.releaseHold(proposal);
    for (const [id, ref] of cards) {
      if (ref.proposalId !== proposalId) continue;
      cards.delete(id);
    }
    const r: Resolved = {
      group,
      members: stores.group.members.listByGroup(group.groupId),
      trip: stores.group.trips.get(proposal.tripId) ?? null,
      identity: { kind: 'guest', senderId: 'scheduler' },
      me: null,
      lane: 'group',
      now,
    };
    const sent = await send(r, [
      message(
        r,
        // T-227: with bookings off there is nothing to @ for.
        bookingsOn
          ? `${bookingHeadline(proposal)} proposal expired, no charge. @ me if you still want it`
          : `${bookingHeadline(proposal)} proposal expired, no charge`,
      ),
    ]);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: 'scheduled:proposal_expiry',
    };
  }

  async function intakeDocument(input: DocumentIntake): Promise<DocumentIntakeResult> {
    const group = stores.group.groups.get(input.groupId);
    if (group === undefined) throw new TravError('not_found', `group ${input.groupId} not found`);
    const now = clock.now();
    const members = stores.group.members.listByGroup(group.groupId);
    const owner = members.find((m) => m.memberId === input.ownerMemberId);
    if (owner === undefined) {
      throw new TravError(
        'not_found',
        `member ${input.ownerMemberId} is not in group ${input.groupId}`,
      );
    }
    const before = snapshotAudit(group.groupId);
    const trip = stores.group.trips.current(group.groupId, now) ?? null;
    const outcome: DocumentIntakeOutcome = screenDocument(input, {
      stores,
      clock,
      ids,
      group,
      members,
      trip,
      // The group thread (members' own words, markers for pasted/guest text): a ride's
      // rider count leaves out who said they had left that night (T-135).
      groupMessages: rideLines.get(group.groupId) ?? [],
    });
    const r: Resolved = {
      group,
      members,
      trip,
      identity: { kind: 'member', member: owner },
      me: owner,
      lane: 'dm',
      now,
    };
    const sent = await send(r, outcome.drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note:
        outcome.consentMissing !== undefined
          ? 'document:consent_missing'
          : outcome.matches.length > 0
            ? 'document:injection_detected'
            : 'document:clean',
      injectionPatterns: outcome.matches.map((m) => m.pattern),
      lowConfidence: outcome.lowConfidence,
      ...(outcome.pendingItemId !== undefined ? { pendingItemId: outcome.pendingItemId } : {}),
      ...(outcome.consentMissing !== undefined ? { consentMissing: outcome.consentMissing } : {}),
    };
  }

  // ---------- card charges and "looks shared?" answers (T-013, `ingest/card.ts`, `ingest/pending.ts`) ----------

  async function shareTurn(r: Resolved, share: ShareMatch): Promise<TurnResult> {
    if (share.kind === 'ignore') return silent(share.note);
    if (r.me === null) return silent('looks_shared:guest');
    const before = snapshotAudit(r.group.groupId);
    const res =
      share.kind === 'which'
        ? { drafts: [whichCharge(ids, r.group.groupId, r.me.memberId)], note: 'looks_shared:which' }
        : answerShare({ stores, clock, ids }, share, {
            group: r.group,
            members: r.members,
            trip: r.trip,
            me: r.me,
          });
    const sent = await send(r, res.drafts);
    return {
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(r.group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: res.note,
    };
  }

  /**
   * T-067: the saved Plaid cursor per (group, owner, trip) for the runtime's
   * own provider, so a sync for one trip never skips rows another trip's sync
   * consumed (r1 #6). T-185: kept in the owner's private partition, so a
   * restart resumes from it (before, a restart re-synced from the start, which
   * the import absorbs: rows upsert by provider id, nothing is re-asked).
   */
  const cardCursors = new PersistedMap<string>(stateDeps, 'card_cursor', () => ({
    kind: 'memory',
  }));
  const cursorKey = (groupId: GroupId, memberId: MemberId, trip: Trip | null): string =>
    `${groupId}|${memberId}|${trip?.tripId ?? '-'}`;

  /**
   * T-067: queue each consenting owner's next `card_import` slot (idempotent
   * by jobId; the job reschedules itself after it runs). Called when the
   * runtime starts and after every inbound turn (consent is turned on in chat).
   */
  function scheduleCardImports(): void {
    if (deps.transactions === undefined) return;
    const queued = new Set(scheduler.list().map((j) => j.jobId));
    for (const job of cardImportJobsFor(stores, clock.now(), queued)) scheduler.schedule(job);
  }

  async function importCardTransactions(input: CardImportRequest): Promise<CardImportResult> {
    // T-235 (D-066): no card source on this line; nothing is ever imported.
    if (deps.imports === 'off')
      throw new TravError('not_implemented', 'card import is off on this line');
    const group = stores.group.groups.get(input.groupId);
    if (group === undefined) throw new TravError('not_found', `group ${input.groupId} not found`);
    const now = clock.now();
    const trip = stores.group.trips.current(group.groupId, now) ?? null;
    const result = await runCardImport(group, trip, input);
    // Held for the next digest slot: make sure that slot's import is queued.
    if (result.held.length > 0 && trip !== null) {
      const next = nextCardImportJob(trip, input.ownerMemberId, now);
      if (next !== undefined) scheduler.schedule(next);
    }
    scheduleCardImports();
    return result;
  }

  async function runCardImport(
    group: Group,
    trip: Trip | null,
    input: CardImportRequest,
  ): Promise<CardImportResult> {
    const now = clock.now();
    const members = stores.group.members.listByGroup(group.groupId);
    const owner = members.find((m) => m.memberId === input.ownerMemberId);
    if (owner === undefined) {
      throw new TravError(
        'not_found',
        `member ${input.ownerMemberId} is not in group ${input.groupId}`,
      );
    }
    const own = input.adapter === undefined;
    const adapter = input.adapter ?? deps.transactions;
    if (adapter === undefined) {
      throw new TravError('not_implemented', 'card import: no transactions provider configured');
    }
    const key = cursorKey(group.groupId, owner.memberId, trip);
    const cursor = input.cursor ?? (own ? cardCursors.get(key) : undefined);
    const before = snapshotAudit(group.groupId);
    const outcome = await importCards(
      { ...input, adapter, ...(cursor !== undefined ? { cursor } : {}) },
      { stores, clock, ids, model, group, members, trip },
    );
    if (own && outcome.nextCursor !== undefined) {
      cardCursors.setIn(key, outcome.nextCursor, privateScope(owner.memberId, group.groupId));
    }
    // T-090: an owner-initiated sync with import off gets one DM line on how to
    // turn it on (the provider was never called; scheduled jobs never ask for this).
    const drafts =
      input.consentHint === true && outcome.status === 'consent_off'
        ? [
            {
              id: ids.next('msg'),
              groupId: group.groupId,
              to: { kind: 'member' as const, memberId: owner.memberId },
              text: importOffText('cardImport'),
            },
          ]
        : outcome.drafts;
    const r: Resolved = {
      group,
      members,
      trip,
      identity: { kind: 'member', member: owner },
      me: owner,
      lane: 'dm',
      now,
    };
    const sent = await send(r, drafts);
    return {
      ...outcome,
      drafts,
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `cards:${outcome.status}`,
    };
  }

  async function importEmailReceipts(input: EmailImportRequest): Promise<EmailImportResult> {
    // T-235 (D-066): no email source on this line; nothing is ever imported.
    if (deps.imports === 'off')
      throw new TravError('not_implemented', 'email import is off on this line');
    const group = stores.group.groups.get(input.groupId);
    if (group === undefined) throw new TravError('not_found', `group ${input.groupId} not found`);
    const now = clock.now();
    const members = stores.group.members.listByGroup(group.groupId);
    const owner = members.find((m) => m.memberId === input.ownerMemberId);
    if (owner === undefined) {
      throw new TravError(
        'not_found',
        `member ${input.ownerMemberId} is not in group ${input.groupId}`,
      );
    }
    const before = snapshotAudit(group.groupId);
    const trip = stores.group.trips.current(group.groupId, now) ?? null;
    const outcome = await importEmails(input, {
      stores,
      clock,
      ids,
      model,
      group,
      members,
      trip,
      groupMessages: rideLines.get(group.groupId) ?? [],
    });
    const r: Resolved = {
      group,
      members,
      trip,
      identity: { kind: 'member', member: owner },
      me: owner,
      lane: 'dm',
      now,
    };
    const sent = await send(r, outcome.drafts);
    return {
      ...outcome,
      outbound: sent,
      toolCalls: [],
      auditEventIds: auditIdsSince(group.groupId, before),
      silent: sent.length === 0,
      modelSources: [],
      note: `emails:${outcome.status}`,
    };
  }

  scheduleCardImports();

  // T-165: each public entry point is one operation; the notices it caused go
  // out after its own messages and are appended to its `outbound`.
  // T-239: after every public entry point, any group text that is not part
  // of the anchored reply (a recap, a nudge, a notice appended after a turn,
  // an import's card) is Trav speaking on its own, so nobody is following up
  // on it: the group's follow-up anchor goes.
  const anchored =
    <A extends unknown[], R extends TurnResult>(op: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      const out = await op(...a);
      clearFollowUpAnchors(out.outbound);
      return out;
    };
  // ---- T-244: after a turn or a job (where live calls are recorded), the operator's budget
  // DM when the estimate has crossed 80% or 100% and it was not sent for this spend file yet.
  // Machine-wide: never chosen by which chat's turn crossed the line.
  let spendNoLaneTold: SpendAlertLevel | undefined;
  let spendUnreadableTold = false; // r3 #2: once per process
  const withSpendAlert =
    <A extends unknown[]>(op: (...a: A) => Promise<TurnResult>) =>
    async (...a: A): Promise<TurnResult> => {
      const turn = await op(...a);
      if (deps.spendAlerts !== true || deps.spend === undefined) return turn;
      try {
        return await spendAlertAfter(deps.spend, turn);
      } catch {
        return turn; // the turn already went out; a failed budget DM never turns it into an error
      }
    };
  async function spendAlertAfter(
    reader: spendMod.SpendReader,
    turn: TurnResult,
  ): Promise<TurnResult> {
    const now = clock.now();
    const due = spendMod.dueSpendAlert({
      reader,
      recipients: spendMod.alertRecipients(deps.spendPeople, spendDirectory, now),
      hasLane: (m) => deps.dmHold?.(m.memberId) !== true && !isOnboardingPending(m),
    });
    if (due === undefined) return turn;
    if (due.kind === 'unreadable') {
      if (!spendUnreadableTold)
        deps.onSpendAlert?.({ type: 'spend.alerts_unreadable', level: due.level, count: 0 });
      spendUnreadableTold = true;
      return turn;
    }
    if (due.kind === 'no_lane') {
      if (spendNoLaneTold !== due.level)
        deps.onSpendAlert?.({ type: 'spend.alert_no_lane', level: due.level, count: 0 });
      spendNoLaneTold = due.level;
      return turn;
    }
    const sent: Outbound[] = [];
    for (const m of due.to) {
      const group = stores.group.groups.get(m.groupId);
      if (group === undefined) continue;
      const r: Resolved = {
        group,
        members: stores.group.members.listByGroup(group.groupId),
        trip: stores.group.trips.current(group.groupId, now) ?? null,
        identity: { kind: 'member', member: m },
        me: m,
        lane: 'dm',
        now,
      };
      try {
        sent.push(...(await send(r, [message(r, due.text)])));
      } catch {
        // counted as not sent below; the claim stays, so it is never retried
      }
    }
    deps.onSpendAlert?.({
      type: sent.length > 0 ? 'spend.alert_sent' : 'spend.alert_not_sent',
      level: due.level,
      count: sent.length > 0 ? sent.length : due.to.length,
    });
    return sent.length === 0
      ? turn
      : { ...turn, outbound: [...turn.outbound, ...sent], silent: false };
  }
  // ---- end T-244 ----

  const handleInboundTurn = anchored(notices.around(withSpendAlert(handleInbound)));
  return {
    // T-500 r1: the turn's inbound, for `markTurnAnswer`
    handleInbound: (event) =>
      turnInbound.run({ event, answered: false, ageLineSent: false, distressOut: [] }, () =>
        handleInboundTurn(event),
      ),
    runScheduled: anchored(notices.around(withSpendAlert(runScheduled))),
    intakeDocument: anchored(notices.around(intakeDocument)),
    importCardTransactions: anchored(notices.around(importCardTransactions)),
    importEmailReceipts: anchored(notices.around(importEmailReceipts)),
    pendingCards,
    announceFamilyMode: async (groupId) => {
      const out = await announceFamilyMode(
        { stores, clock, ids, sendTurn: deps.sendTurn },
        groupId,
      );
      clearFollowUpAnchors(out);
      return out;
    },
    forgetRuntimeState(target) {
      if ('memberId' in target) {
        // The lane guard first: its own order lists must see the notes it drops.
        for (const g of stores.group.groups.list())
          laneText.forgetMember(g.groupId, target.memberId);
        stateRegistry.evictOwner(target.memberId);
        // T-239: the follow-up anchor is group state that names the member.
        followUpAnchors.deleteWhere((_k, v) => v.memberId === target.memberId);
        // T-234 (D-064): "delete my data" takes the member's words out of the trip journal.
        const self = stores.group.members.get(target.memberId);
        if (self !== undefined) forgetMemberJournal(stores.group, self.groupId, target.memberId);
        if (self !== undefined)
          groupProfile.forgetMemberProfile(stores.group, self.groupId, target.memberId); // T-304
      } else {
        stateRegistry.evictTrip(target.tripId);
      }
    },
    removePendingNewcomer(memberId, reason = 'delete_my_data') {
      const m = stores.group.members.get(memberId);
      if (m === undefined || !isOnboardingPending(m)) return false;
      const group = stores.group.groups.get(m.groupId);
      if (group === undefined) return false;
      scheduler.cancel(`onboarding_hello:${memberId}`);
      removePending(obDeps, group, m, clock.now(), reason);
      forgetMemberState(memberId);
      return true;
    },
    resolveGroupId(event) {
      if (event.lane === 'group')
        return stores.group.groups.getByConversation(event.conversationId)?.groupId;
      const sender = 'sender' in event ? event.sender : event.participant.handle;
      return routeDmEvent(event, sender, clock.now())?.group.groupId;
    },
    deliverHeld,
  };

  async function deliverHeld(memberId: MemberId): Promise<readonly TurnResult[]> {
    if (deps.dmHold?.(memberId) === true) return [];
    // T-227: with bookings off no ticket or QR DM goes out (a mock ticket is no ticket).
    if (!bookingsOn) return [];
    const byGroup = new Map<GroupId, HeldTicket[]>();
    for (const h of heldTicketsFor(stores, memberId)) {
      byGroup.set(h.groupId, [...(byGroup.get(h.groupId) ?? []), h]);
    }
    const results: TurnResult[] = [];
    for (const [groupId, held] of byGroup) {
      const group = stores.group.groups.get(groupId);
      const me = stores.group.members.get(memberId);
      if (group === undefined || me === undefined || me.groupId !== groupId) continue;
      const before = snapshotAudit(groupId);
      const now = clock.now();
      const members = stores.group.members.listByGroup(groupId);
      const drafts: { held: HeldTicket; draft: OutboundMessage }[] = [];
      for (const h of held) {
        const booking = stores.group.bookings.getBooking(h.bookingId);
        const trip =
          h.tripId === null ? undefined : (stores.group.trips.get(h.tripId) ?? undefined);
        const artifact = stores.private
          .listTickets(h.holderMemberId, h.bookingId)
          .find((a) => a.ticketId === h.ticketId);
        // The booking, trip or ticket is gone (forgotten, deleted): nothing to send.
        if (booking === undefined || trip === undefined || artifact === undefined) {
          releaseHeldTicket(stores, h);
          continue;
        }
        const rctx: RenderContext = { groupId, members, timeZone: trip.timeZone, now, ids };
        drafts.push({
          held: h,
          draft: renderTicket({ artifact, headline: bookingHeadline(booking) }, rctx),
        });
      }
      if (drafts.length === 0) continue;
      const r: Resolved = {
        group,
        members,
        trip: stores.group.trips.current(groupId, now) ?? null,
        identity: { kind: 'member', member: me },
        me,
        lane: 'dm',
        now,
      };
      const sent = await send(
        r,
        drafts.map((d) => d.draft),
      );
      const sentIds = new Set(sent.map((o) => o.id));
      for (const d of drafts) if (sentIds.has(d.draft.id)) releaseHeldTicket(stores, d.held);
      results.push({
        outbound: sent,
        toolCalls: [],
        auditEventIds: auditIdsSince(groupId, before),
        silent: sent.length === 0,
        modelSources: [],
        note: 'held_tickets:delivered',
      });
    }
    return results;
  }
}
