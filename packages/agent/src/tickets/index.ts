/**
 * T-243: tickets and prices on a bookings-off line (read-only information
 * plus links). `ask.ts` reads the ask, `sellers.ts` decides where a link may
 * point, `price.ts` decides whether a price may be quoted, `answer.ts` builds
 * the messages. Nothing here buys, holds, proposes, calls `ApprovalPolicy`,
 * or writes to the ledger or the audit log.
 */
export { ticketsGateText, ticketsInfoAsk, TICKETS_ASK_MAX } from './ask.js';
export {
  FAMILY_SAFE_EVENT_KINDS,
  MAX_TICKET_SELLERS,
  OFFICIAL_SITE_LABEL,
  TICKETS_CANT_CHECK_TEXT,
  TICKETS_NO_LINKS_TEXT,
  TICKETS_NOT_FOUND_TEXT,
  TICKETS_SECTION,
  TICKETS_SECTION_KINDS,
  eventKindOf,
  ticketLead,
  ticketMessages,
  ticketSellerLine,
  ticketsSection,
  verifiedSellers,
  withTicketsPrompt,
} from './answer.js';
export type { TicketAnswer, TicketAnswerOptions, TicketSources, VerifiedSeller } from './answer.js';
export type { TicketSeller } from './sellers.js';
export { claimedPrice, priceStated, pricesIn } from './price.js';
export {
  TICKET_LINK_MAX,
  TICKET_SELLERS,
  hostIs,
  hostOfUrl,
  officialHostMatches,
  officialNameTokens,
  safeTicketUrl,
  sellerForHost,
  sellerForName,
} from './sellers.js';
