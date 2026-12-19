/**
 * @trav/agent: Trav's loop, prompts, model client, tools, memory, approvals
 * and the single BookingExecutor. Imports @trav/core and @trav/adapters.
 */
export const PACKAGE_NAME = '@trav/agent';

export * from './model/client.js';
export * from './tools/registry.js';
export * from './memory/index.js';
export * from './booking/executor.js';
export * from './context/groupContext.js';
export * from './approval/events.js';
export * from './approval/handler.js';
export * from './roster/index.js';
export * from './roster/turn.js';
export * from './untrusted.js';
export * from './mention.js';
export * from './identity.js';
export * from './prompts/index.js';
export * from './booking/proposals.js';
export * from './booking/heldTickets.js';
export * from './tools/index.js';
export * from './ingest/intake.js';
export * from './ingest/card.js';
export * from './ingest/email.js';
export * from './ingest/looksShared.js';
export * from './ingest/pending.js';
export * from './ingest/receipt.js';
export * from './ingest/receiptClaims.js';
export * from './ingest/receiptLines.js';
export * from './render/receiptRead.js';
export * from './outbound/send.js';
export * from './render/index.js';
export * from './recaps/wrapped.js';
export * from './recaps/morningAfter.js';
export * from './recaps/dropPhoto.js';
export * from './settings/parse.js';
export * from './settings/consent.js';
export * from './settings/flow.js';
export * from './settings/familyNotice.js';
export * from './personality/roast.js';
export * from './personality/refusals.js';
export * from './loop.js';
export * from './compose.js';
export * from './approval/whitelist.js';
export * from './booking/autoBuy.js';
// T-227 (D-058): the bookings switch.
export * from './booking/disabled.js';
// T-364 round 3, SC-52: the experimental family sentence salvage switch (the server doctor).
export { familySalvageFromEnv } from './places/salvage.js';
export { BOOKINGS_OFF_TEXT, BOOKINGS_OFF_CARD_TEXT, SUGGEST_OFF_TEXT } from './approval/text.js';
export { venueIndexFrom, type VenueIndex } from './booking/request.js';
export * from './tiers/index.js';
// T-233 (D-062): live web search for suggestions (and T-232's morning ideas).
export * from './websearch/index.js';
// T-170 (D-055): newcomer setup, "@trav leave", Trav's contact card.
export * as onboarding from './onboarding/index.js';
export * as prefs from './prefs/index.js';
// T-232 (D-063): the morning message's ideas section, its scheduling and chat commands.
export * as morningIdeas from './recaps/morningIdeas.js';
// T-260: weather asks, the morning clause and the per-day forecast cache.
export * as weather from './weather/index.js';
// T-262: public-holiday heads-up (the morning line, the ask, the per-year cache).
export * as holidays from './holidays/index.js';
export { travContactCard, HOW_TO_ADD_TRAV, type ContactCardInput } from './onboarding/vcard.js';
// T-183 (D-047): model-first interpretation, its strict tools and its eval cases.
export {
  INTERPRET_PROMPT_ID,
  INTERPRET_TOOLS,
  type InterpretToolName,
} from './interpret/schemas.js';
export {
  interpretToolCalls,
  type Interpretation,
  type InterpretContext,
  type ValidateCallsInput,
} from './interpret/validate.js';
export {
  createInterpreter,
  type Interpreter,
  type InterpretInput,
  type InterpretResult,
} from './interpret/interpreter.js';
export {
  fixtureContext,
  gradeInterpretation,
  interpretCases,
  type CaseGrade,
  type ExpectedRead,
  type InterpretCase,
} from './interpret/cases.js';
export { interpretSystemPrompt, type InterpretPromptInput } from './prompts/interpret.js';
export {
  AGE_UNCONFIRMED_LEDGER_TEXT,
  ledgerAgeRefusal,
  MINOR_LEDGER_TEXT,
  parseCorrection,
} from './ingest/correction.js';
export {
  POT_UNCHANGED_CLEAR_TEXT,
  POT_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_CLEAR_TEXT,
  TAB_UNCHANGED_PAID_TEXT,
  TAB_UNCHANGED_PLAIN_TEXT,
  TAB_UNCHANGED_TEXT,
} from './ingest/ledgerClaim.js'; // SC-61
export {
  TAB_STATUS_NEUTRAL_TEXT,
  TAB_STATUS_WHICH_TEXT,
  notFoundOnTabText,
  notOnTabText,
  stillOnTabText,
} from './ingest/ledgerStatus.js'; // SC-61 r3
export {
  AGE_CLAIM_TEXT, // T-505
  NO_ADULT_BUDGET_LEAD_TEXT,
  NO_ADULT_BUDGET_SETUP_TEXT,
  NO_ADULT_BUDGET_YOU_TEXT,
  NO_ADULT_TAB_LEAD_TEXT,
  NO_ADULT_TAB_SETUP_TEXT,
  NO_ADULT_TAB_YOU_TEXT,
} from './settings/text.js';
