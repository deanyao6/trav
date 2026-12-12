/**
 * The turn-boundary failure lines (VOICE §4.10): a leaf module so both the
 * loop and the approval handler can say them without the handler importing
 * `loop.ts` (T-030 review note c). Two lines, no emoji, each says whether
 * money moved and what happens next.
 */

/** A turn that failed before anything was bought. */
export const TURN_FAILED_TEXT =
  "something went wrong on my end. no charge went through\n@ me again in a minute and i'll retry";

/**
 * T-228: the live model budget (`TRAV_LIVE_BUDGET_USD`, the spend guard) is
 * used up. Retrying in a minute would not help, so this line says so instead
 * of `TURN_FAILED_TEXT`, once per chat lane per process; after that Trav is
 * silent until the budget is raised and the server restarted.
 */
export const BUDGET_OUT_TEXT =
  "i've hit my usage limit, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through\neverything logged so far is saved. i'll be back once the limit is raised";

/**
 * T-228 r3: the model API refused Trav's key or model id (401, 403, 404). A
 * setup fault: retrying won't help, so no "try again". Once per chat lane per
 * process, like `BUDGET_OUT_TEXT`; the server logs it at error level.
 */
export const MODEL_MISCONFIGURED_TEXT =
  "i can't reach my model because of a setup problem on my end, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through\neverything logged so far is saved. i'll be back once it's fixed";

/** Same shape, for a turn that failed AFTER `booking.completed` was written: money did move. */
export const TURN_FAILED_AFTER_PURCHASE_TEXT =
  "something went wrong on my end after the purchase. the charge went through and the booking stands\n@ me in a minute and i'll sort out the receipt and tickets";

/**
 * T-227 (D-058): bookings are off on this line (`TRAV_BOOKINGS=off`, the
 * default on a live relay). Every booking ask, pick, 👍 or purchase gets this
 * one honest line: nothing is held or bought, and what Trav can do instead.
 */
export const BOOKINGS_OFF_TEXT =
  "i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves";

/** T-227: a 👍 (or "yes") on a card from before bookings went off. The card is closed; nothing was bought. */
export const BOOKINGS_OFF_CARD_TEXT =
  "i can't book from this chat anymore, so that card's closed and nothing was bought. if you book it yourselves, tell me the price and i'll split it";

/**
 * T-227: a "where should we eat / what should we do" ask with bookings off
 * and no live model to answer from its own knowledge (TRAV_OFFLINE=1). No
 * places, prices or availability Trav can't know; nothing adults-only.
 */
export const SUGGEST_OFF_TEXT =
  "i can't look up places, hours or prices from this chat yet, so no list from me. tell me what you pick and what it cost after, i'll split it";

/**
 * T-227 r2 #5: the offline "not sure" line with bookings off. It never asks
 * for "the thing you want booked".
 */
export const OFFLINE_NOT_SURE_BOOKINGS_OFF_TEXT =
  "i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab";

/** The auto-approve path could not hand the proposal to the approval handler; nothing was bought. */
export const AUTO_APPROVE_FAILED_TEXT =
  "couldn't complete that one. no charge went through\n@ me again in a minute and i'll retry";
