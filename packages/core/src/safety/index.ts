/**
 * Safety predicates, the outbound screen and the voice linter (T-028;
 * docs/SAFETY.md §2.7–2.8, docs/VOICE.md §1/§3/§7/§8). Pure. `screenOutbound` is the
 * ONE place minors/roast rules are enforced on outgoing text; the agent's
 * single send path (`packages/agent/src/outbound/send.ts`) calls it on every message.
 *
 * - `minors.ts`: age predicates (the only place age is interpreted, D-012),
 *   restricted content tags and the SAFETY §2.7 rule-1 predicate.
 * - `roast.ts`: roast gate 1 (`roastAllowed`) and gate 2 (`roastTopicBlocked`).
 * - `screen.ts`: `screenOutbound` with audit-ready suppression records.
 * - `voice.ts`: `lintVoice` (VOICE §1, §3, §3.4).
 */
export {
  ADULT_AGE,
  BENIGN_PHRASES,
  CONTENT_TERMS,
  MAX_PLAUSIBLE_AGE,
  RESTRICTED_TAGS,
  adultsAttested,
  ageOn,
  audienceIncludesMinor,
  blankBenignPhrases,
  birthDateIssue,
  detectContentTags,
  groupAgeUnconfirmed,
  groupHasMinor,
  hasUnreadableBirthDate,
  isAgeUnknown,
  isConfirmedAdult,
  isFamilyMode,
  isMinor,
  isRestrictedContent,
  isRestrictedText,
  leadCanConfirmAdults,
  mayChangeLedger,
  noLedgerAdult,
  restrictedContentAllowed,
} from './minors.js';
export type { BirthDateIssue, RestrictedContentInput } from './minors.js';
export { drinkShaped } from './drinkShapes.js';
export { MINOR_DRINK_WORDS, minorDrinkNamed } from './minorDrink.js';
export type { MinorDrinkInput } from './minorDrink.js';
export { DRINK_FLAVOUR_PHRASES, drinkFlavoured } from './drinkFlavour.js';
export type { DrinkShapeOptions } from './drinkShapes.js';

export {
  DEFAULT_ROAST_BLOCKLIST,
  ROAST_GRACE_DAYS,
  ROAST_IDIOMS,
  groupRoastBlock,
  roastAllowed,
  roastTopicBlocked,
  tripAllowsRoast,
  tripRoastBlock,
} from './roast.js';
export type {
  RoastBlockCause,
  RoastBlocklistEntry,
  RoastGate,
  RoastTopicCategory,
} from './roast.js';

export {
  CONTENT_AUDIT_CAUSES,
  MAX_ROAST_LINES_PER_MESSAGE,
  MEANING_HOLD_REASONS,
  ROAST_AUDIT_CAUSES,
  assertsReaderAge,
  cardTexts,
  ledgerEchoRisky,
  ledgerRecordNeutralText,
  maskBenignPlaceNames,
  maskLedgerEchoes,
  screenOutbound,
} from './screen.js';
export type {
  ContentSuppressedAuditCause,
  MeaningHoldReason,
  RoastSuppressedAuditCause,
  ScreenContext,
  ScreenResult,
  Suppression,
  SuppressionCause,
} from './screen.js';

export {
  MINOR_REFERENT_TERMS,
  findNormalized,
  hasInvisibleJoin, // T-312
  invisibleJoinReadings, // T-312
  mentionsName,
  minorReferentIncluded,
  nameSeparatorOk,
  namePhrasePattern,
  nameTokens,
  namedAsIncluded,
  normalizeText,
} from './text.js';
export type { TextSpan } from './text.js';

export {
  ALLOWED_EMOJI,
  BANNED_PHRASES,
  DEFAULT_PROPER_NOUNS,
  KIND_LIMITS,
  SIGNAL_EMOJI,
  MEANING_EMOJI,
  TAPBACK_GLYPHS,
  extractEmoji,
  lintVoice,
  tidyModelVoice,
} from './voice.js';
export type { KindLimits, LintOptions, LintResult, LintViolation, MessageKind } from './voice.js';
