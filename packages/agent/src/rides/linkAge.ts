/**
 * T-329 (QA Q27): who may be sent an Uber link (an 18+ app) for a ride ask.
 * Pure. Full tier (SAFETY §2.7.1, F12).
 *
 * Before T-329 only `isConfirmedAdultForAsk` counted: a readable 18+ birth
 * date, or a provisioned adult band. A group whose owner's groups file says
 * `"allAdults": true` (everyone is 18 or over) sets neither for a member
 * listed without a birth date, so the Barcelona friends got the estimate with
 * no link. D-093: the owner's statement counts for this link, as it already
 * does for the spend numbers (T-307, `confirmedAdultForSpend`) and for
 * nightlife suggestions (`groupAgeUnconfirmed`). The source rule is the
 * spend one: with a groups file, only the groups the file marks `allAdults`
 * (a lead's "everyone's 18+" typed in the chat never widens it); with no
 * groups file (the simulator, tests), the stored `allAdultsConfirmed`.
 *
 * The statement never covers, and today's behaviour stands for:
 *  - a family-mode group (forced, or anyone known under 18: a birth date or
 *    an under-18 band), where it never counts at all (T-343, D-092);
 *  - a group where Trav has heard someone may be under 18 (T-304's
 *    `profileAgeCaution` in the settings, or r1: the saved profile's hint);
 *  - a member known under 18, whatever the group says: a minor is never
 *    offered a ride link for themselves;
 *  - a member with a birth date Trav can't read (never adult, T-283), a
 *    guest, someone who left, a newcomer still in setup, or one whose age
 *    came from their own answer in the setup DM (`ageSelfAttested`: they
 *    joined in the chat, and the statement can't cover a roster it was not
 *    given for; T-274 r2 #4).
 * A link to the group lane still needs the group not age-restricted
 * (`cityRides.ts`, unchanged); this only decides the asker.
 */
import { safety } from '@trav/core';
import type { Group, IsoDateTime, Member } from '@trav/core';
import { isConfirmedAdultForAsk } from '../personality/refusals.js';

export interface RideLinkAgeInput {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly me: Member;
  readonly now: IsoDateTime;
  /**
   * The groups the owner's groups file marks `"allAdults": true`
   * (`SpendPeople.allAdultsGroups`). Undefined: no groups file, so the
   * stored `allAdultsConfirmed` setting stands for it.
   */
  readonly fileAllAdultsGroups?: readonly string[];
  /**
   * T-329 r1: T-304's caution flag as the saved profile holds it
   * (`profileMinorHint`), read beside the settings mirror: either one refuses.
   */
  readonly ageCaution?: boolean;
}

/** May `me` be sent an Uber link for their own ride ask? */
export function mayGetRideLink(input: RideLinkAgeInput): boolean {
  const { group, members, me, now } = input;
  if (isConfirmedAdultForAsk(me, now)) return true;
  if (!me.active || me.leftAt !== undefined || me.role === 'guest' || me.onboarding === 'pending')
    return false;
  if (safety.isMinor(me, now)) return false;
  // an age the member told Trav in their setup DM: they joined in the chat, after the
  // statement, which never covers them (T-274 r2 #4, T-277: provisioning's own rule)
  if (me.ageSelfAttested === true) return false;
  // a birth date that says 18+ already passed above; any other one is unreadable: never adult
  if (me.birthDate !== undefined) return false;
  // D-094 3b: the stored statement, never in family mode (`allAdultsConfirmed` and not
  // `isFamilyMode`, exactly the two checks this made before)
  if (!safety.adultsAttested(group, members, now)) return false;
  if (group.settings.profileAgeCaution === true || input.ageCaution === true) return false;
  return input.fileAllAdultsGroups === undefined
    ? true
    : input.fileAllAdultsGroups.includes(group.groupId);
}
