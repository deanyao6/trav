/**
 * T-370 (QA Q48, SAFETY §2.7.1): the refusal when NOBODY in the group may
 * change the ledger by age (`safety.noLedgerAdult`: no birth dates, no
 * `allAdults`, nobody self-attested). "a confirmed adult on the trip can
 * change that" was true but led nowhere, the settle card's Sent was silent,
 * and a lead was told "a lead can make the change". One line says why and
 * what fixes it:
 *  - outside family mode, with nobody still in setup and a lead to type it, a
 *    lead's "@trav everyone's 18+" (D-092: it covers everyone it can);
 *  - otherwise (family mode, a newcomer in setup, no lead) only whoever runs
 *    Trav can: birth dates (or `allAdults`) in the groups file. These lines
 *    carry no "18+": the family screen holds that token where a minor is known.
 * The lines are in `settings/text.ts`. Never an age, a birth date or a name. A known minor keeps their own line
 * (`MINOR_LEDGER_TEXT`); who may change what is unchanged (T-343, D-092).
 */
import type { Group, IsoDateTime, Member } from '@trav/core';
import { safety } from '@trav/core';
import {
  AGE_HOLD_LEAD_TEXT,
  AGE_HOLD_NOTE_LEAD_TEXT,
  AGE_HOLD_NOTE_YOU_TEXT,
  AGE_HOLD_YOU_TEXT,
  NO_ADULT_BUDGET_LEAD_TEXT,
  NO_ADULT_BUDGET_SETUP_TEXT,
  NO_ADULT_BUDGET_YOU_TEXT,
  NO_ADULT_TAB_LEAD_TEXT,
  NO_ADULT_TAB_SETUP_TEXT,
  NO_ADULT_TAB_YOU_TEXT,
} from '../settings/text.js';

/** A lead as the settings flow counts one (`isLead`: a lead or a guardian), still in the chat. */
function isActiveLead(m: Member): boolean {
  return (m.role === 'lead' || m.role === 'guardian') && m.active && m.leftAt === undefined;
}

/**
 * The line for `me`, given that nobody may make this change by age. `leadFix`:
 * a lead's "everyone's 18+" would fix it (`safety.leadCanConfirmAdults`, and
 * for the budget also no T-304 caution flag, which cancels it there).
 */
export function noAdultRefusal(what: 'tab' | 'budget', me: Member, leadFix: boolean): string {
  if (!leadFix) return what === 'tab' ? NO_ADULT_TAB_SETUP_TEXT : NO_ADULT_BUDGET_SETUP_TEXT;
  // `leadFix` means no family mode, so no known minor here: a lead can type it themselves
  if (isActiveLead(me)) return what === 'tab' ? NO_ADULT_TAB_YOU_TEXT : NO_ADULT_BUDGET_YOU_TEXT;
  return what === 'tab' ? NO_ADULT_TAB_LEAD_TEXT : NO_ADULT_BUDGET_LEAD_TEXT;
}

/**
 * The tab line when nobody in the group may change the ledger by age, else
 * undefined (someone may: the caller keeps its own line). `profileHint`
 * (T-421): the learned profile's caution flag, where the caller has it. The
 * group's settings mirror is read as well; the loop restores a stale mirror
 * from the profile at the start of every turn (`profile.withAgeCautionMirror`),
 * so a caller without the profile still sees the flag.
 */
export function noAdultTabRefusal(
  group: Group,
  members: readonly Member[],
  me: Member,
  now: IsoDateTime,
  profileHint = false,
): string | undefined {
  if (!safety.noLedgerAdult(group, members, now)) return undefined;
  return noAdultRefusal('tab', me, safety.leadCanConfirmAdults(group, members, now, profileHint));
}

/**
 * T-448: the hold for a nightlife or drink ask in a group whose ages are only unconfirmed, with the
 * T-370 hint, or undefined where the hint may not show: family mode, a known minor, the under-18
 * caution flag (the profile's `profileHint` or the settings mirror), a newcomer in setup or no lead
 * in the chat (`safety.leadCanConfirmAdults`, as for the T-370 lines), or ages all confirmed. A
 * lead hears it as their own step. `form`: the hold on its own, or the second line under the
 * all-ages options line. What a typed attestation does is unchanged (D-088).
 */
export function ageHoldHint(
  group: Group,
  members: readonly Member[],
  me: Member | null | undefined,
  now: IsoDateTime,
  profileHint: boolean,
  form: 'hold' | 'note',
): string | undefined {
  if (safety.isFamilyMode(group, members, now) || safety.groupHasMinor(members, now))
    return undefined;
  if (!safety.groupAgeUnconfirmed(group, members, now)) return undefined;
  if (!safety.leadCanConfirmAdults(group, members, now, profileHint)) return undefined;
  const you = me !== null && me !== undefined && isActiveLead(me);
  if (form === 'hold') return you ? AGE_HOLD_YOU_TEXT : AGE_HOLD_LEAD_TEXT;
  return you ? AGE_HOLD_NOTE_YOU_TEXT : AGE_HOLD_NOTE_LEAD_TEXT;
}
