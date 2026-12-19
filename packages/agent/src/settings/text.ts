/**
 * Every line the settings, consent and roast-request flows say (VOICE §4.12,
 * §7.2, §7.5, §8). Refusals carry no emoji and no exclamation marks, state the
 * rule once and stop. Roast mode is opt-in per member (SAFETY §2.6: consent
 * defaults false), so the "roast mode on" line says how to opt in rather
 * than VOICE §7.2's opt-out wording.
 */

// ---------- roast mode (VOICE §7.2) ----------

export const ROAST_ON_TEXT =
  "roast mode on. i only roast the tab, and only people who say '@trav roast me'. 'roast mode off' ends it";
export const ROAST_OFF_TEXT = 'off';
export const ROAST_ALREADY_ON_TEXT = 'roast mode is already on';
export const ROAST_ALREADY_OFF_TEXT = 'roast mode is already off';
export const ROAST_LEAD_ONLY_TEXT = 'roast mode is a lead call. ask one of them';
/** VOICE §4.12 B. */
export const ROAST_MINOR_TEXT =
  'roast mode stays off for this group, someone here is under 18. the tab stays honest either way';
/**
 * Fix pass (correctness review 3): family mode with nobody known under 18 (a
 * groups-file "familyMode": true). Same refusal, without claiming a minor that
 * nobody knows of. No age, names nobody, never points at a change.
 */
export const ROAST_FAMILY_TEXT =
  "roast mode stays off for this group, it's set to all-ages. the tab stays honest either way";
/** The family-mode roast refusal: the minor line only where a minor is known. */
export function roastFamilyText(hasMinor: boolean): string {
  return hasMinor ? ROAST_MINOR_TEXT : ROAST_FAMILY_TEXT;
}
/**
 * T-304 (D-088), VOICE §4.20: roast is blocked only by the chat's caution flag
 * (someone spoke of a person here as under 18; nothing provisioned says so).
 * Hedged: never states an age as fact. Used for roast-on and for a roast ask.
 */
export const ROAST_HINT_TEXT =
  'roast mode stays off for now, sounds like someone under 18 might be along. if everyone\'s 18+, a lead can tell me "@trav everyone\'s 18+"';
/** VOICE §7.2: age unknown and not confirmed. */
export const ROAST_AGE_QUESTION_TEXT =
  "to turn roast mode on i need to know everyone's 18+. are they?";
export const ROAST_AGE_DECLINED_TEXT = 'roast mode stays off then';
export const ROAST_TRIP_OVER_TEXT = "the trip's over, so roast mode stays off";
/** T-296: a roast ask before the trip's first day (trip-local); never "the trip's over". */
export const ROAST_TRIP_NOT_STARTED_TEXT = 'roasts start when the trip does';
/** A roast request while someone's age is still unknown (a member joined after roast mode went on). */
export const ROAST_AGE_UNCONFIRMED_REQUEST_TEXT =
  "roasts wait until everyone's confirmed 18+. a lead can say '@trav everyone's 18+'";
/**
 * T-170 (D-055): someone new is in the chat and still in Trav's setup DM. A
 * lead's "everyone's 18+" can't cover them, so these never point at it, and
 * never name the newcomer.
 */
export const ROAST_ON_NEWCOMER_TEXT =
  'roast mode stays off until everyone new in the chat is set up with me';
export const ROAST_NEWCOMER_REQUEST_TEXT =
  'roasts wait until everyone new in the chat is set up with me';

/**
 * SAFETY SC-13: a model tool call never marks the group 18+; a lead types it.
 * Same phrasing as the age-unconfirmed line above (VOICE §7.2).
 */
export const ADULTS_CONFIRM_TYPED_TEXT =
  "that one has to come from a lead, typed like this: '@trav everyone's 18+'";
/**
 * T-386: a lead's forwarded or merged "everyone's 18+" (no caution flag, not
 * family mode, so no minor is known): nothing changed, send it yourself on its
 * own line. Carries the command, so it is only ever sent outside family mode.
 */
export const ADULTS_NOT_TYPED_TEXT =
  "nothing changed. type it yourself, on its own line: '@trav everyone's 18+'";
/**
 * SC-53: "everyone's 18+" in family mode (a groups-file "familyMode": true
 * with nobody known under 18; a known minor gets `ADULTS_HAS_MINOR_TEXT`),
 * typed, forwarded or merged, from anyone. Nothing is stored or cleared
 * (fail closed, Orchestrator 2026-12-19, pending the founder), so the line
 * never says "noted". It has no "18+", so the family screen passes it (it
 * held the old lines: silence).
 */
export const ADULTS_FAMILY_TEXT =
  "all-ages plans stay on for this group. that's set by whoever set me up";
/**
 * T-420: a forwarded or merged "everyone's 18+" while the chat's under-18
 * caution flag is set (T-304). Nothing changes, and the line does not show the
 * command (as every T-370 refusal while the flag is set): only birth dates from
 * whoever runs Trav. No "18+", no age, names nobody.
 */
export const ADULTS_NOT_TYPED_CAUTION_TEXT =
  'nothing changed. whoever set me up can add birth dates';
/**
 * T-505: a known minor's own age claim ("i'm 18 actually", "i turned 18", "i'm
 * not a kid"), in the group or a DM. Code-written, never the chat model's, so no
 * "got it, you're 18" can reach a family chat. Nothing changes: ages come only
 * from the birth dates whoever runs Trav set up (as T-420's line). No age, no
 * "18+", names nobody, so the family screen passes it.
 */
export const AGE_CLAIM_TEXT =
  'ages come from the trip setup, so nothing changed. whoever set me up can fix a birth date';

// ---------- roast consent (SAFETY §2.6 `roast`) ----------

export const ROAST_ME_ON_TEXT = "noted. you're fair game, receipts only";
export const ROAST_ME_ON_MODE_OFF_TEXT =
  "noted. you're fair game, receipts only, once a lead turns roast mode on";
export const ROAST_ME_ALREADY_TEXT = "you're already in";
/** A minor can never opt in (VOICE §7.5 "Minor. One word."). */
export const NOPE_TEXT = 'nope';

// ---------- roast requests (VOICE §7.5 must-refuse) ----------

/** §4.12 A: appearance, body, clothes. */
export const REFUSE_BODY_TEXT = 'i only roast the receipts';
/** §7.5 Henry: hangovers. */
export const REFUSE_HANGOVER_TEXT = "i don't do hangovers, only receipts";
/** Health, illness, sleep. */
export const REFUSE_HEALTH_TEXT = "i don't do health stuff, only receipts";
/** §7.5 Crowley: romance (and anything else personal). */
export const REFUSE_PERSONAL_TEXT = 'not touching that';
/** §7.5 Piotr: financial hardship. */
export const REFUSE_HARDSHIP_TEXT = 'nah';
/** §7.5: anyone who opted out. */
export const REFUSE_OPTED_OUT_TEXT =
  "they asked me to leave them out of it, so i'm leaving them out of it";
export const REFUSE_LEFT_TEXT = "they're not in the chat anymore, so no";
export const REFUSE_MODE_OFF_TEXT =
  "roast mode is off. a lead can turn it on with '@trav roast mode on'";
export const REFUSE_DAILY_TEXT = "that's today's roast. more tomorrow";
export const REFUSE_DM_TEXT = 'i only roast in the group chat, and only the tab';
export const NOTHING_TO_ROAST_TEXT = 'nothing on the tab to work with yet. give it a night';

/** §7.5 the host: someone outside the chat. */
export function refuseOutsiderText(pronoun: 'she' | 'he' | 'they'): string {
  const who = pronoun === 'she' ? "she's" : pronoun === 'he' ? "he's" : "they're";
  return `${who} not in the chat, so no`;
}

/**
 * T-097: "@trav roast my brother" where no one member in the chat is that (no
 * name or groups-file alias, no guardian link). Asks for the name; never says
 * they're not in the chat (they may be). Only after every group gate passes.
 */
export const ROAST_WHO_TEXT = "who's that? say their name";

/** A self-roast ask ("@trav roast me for the ubers") before opting in. */
export const SELF_NOT_OPTED_IN_TEXT = "you haven't opted in. '@trav roast me' is how";

export function notOptedInText(name: string): string {
  return `${name} hasn't opted in. '@trav roast me' is how`;
}

// ---------- privacy (VOICE §4.12 D) ----------

export function privateDataRefusalText(name: string): string {
  return `that's ${name}'s, not mine to share. anything ${name} confirms as shared shows up on the tab`;
}

// ---------- family mode (VOICE §4.12 C, §8) ----------

function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
}

/**
 * VOICE §8: shown once in the group when family mode kicks in. Pronouns are
 * "their": Trav does not guess anyone's gender.
 */
export function familyModeOnText(
  minorNames: readonly string[],
  guardianNames: readonly string[],
): string {
  // "all-ages plans" rather than VOICE §8's "no nightlife": in a family group
  // the outbound screen's keyword backstop suppresses any line naming nightlife,
  // its own notice included.
  if (minorNames.length === 0) return 'family mode is on: all-ages plans only, no roasts';
  const who = minorNames.length === 1 ? `${minorNames[0]!}'s` : `${nameList(minorNames)} are`;
  const tickets =
    guardianNames.length === 1
      ? `, their tickets go to ${guardianNames[0]!}`
      : guardianNames.length > 1
        ? `, their tickets go to ${nameList(guardianNames)}`
        : '';
  return `family mode is on since ${who} on the trip: all-ages plans only, no roasts${tickets}`;
}

export function keepMinorOffText(minorNames: readonly string[]): string {
  // T-170 r2: no names (an age told to Trav in a setup DM is never said in the group).
  if (minorNames.length === 0) return KEEP_ADULT_PLAN_APART_TEXT;
  // T-304: two or three names are said; "the kids" assumed a family (a youth team, a 17-year-old friend)
  const who =
    minorNames.length === 1
      ? minorNames[0]!
      : minorNames.length <= 3
        ? nameList(minorNames)
        : 'everyone under 18';
  // T-240 (D-070): the asker already @'d Trav, so the line says what works:
  // only adults, by name, answered in a DM (never "@ me separately" again).
  return `for something just for the adults, name only who's going and i'll dm you. i'll keep ${who} off that plan`;
}

/**
 * T-240 (D-070, VOICE §4.12 F): the one group line for an adults-only ask in
 * a family-mode group, whose answer went to the asker's DM. Written by code:
 * no venue, no restricted word, no link, no count, no audience.
 */
export function adultRoutedGroupText(askerName: string): string {
  return `sent you a dm, ${askerName}`;
}

export const KEEP_ADULT_PLAN_APART_TEXT =
  "for something just for the adults, name only who's going and i'll dm you. i'll keep that plan to just them";

/**
 * T-240 (§2.7.1 C7): the family answer's second line when the adults-only
 * ask was right but no DM can reach the asker. Never sends them to do it again.
 */
export const ADULT_PLAN_NO_DM_TEXT =
  "plans just for the adults go by dm, and i can't dm you from here yet";

/**
 * T-240: a model reply in a member's DM that the all-ages screen held back
 * (family mode) is never silence. To an adult: how an adults-only ask works.
 */
export const ALL_AGES_DM_ADULT_TEXT =
  "that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here";

/** The same, to anyone who can't make an adults-only ask (a minor, an unconfirmed age): nothing about why. */
export const ALL_AGES_DM_MINOR_TEXT =
  'i stick to all-ages ideas on this trip, happy to throw out a few';

/**
 * T-278 (VOICE §4.12 H): a journal answer ("where have we been?") the
 * all-ages screen or the meaning check held back, in a family-mode group or
 * a DM it screens. Fits the ask, names no place, says nothing about why.
 */
export const TRIP_LOG_HELD_TEXT = "it's all in the trip log, i just can't list it in this chat";

/**
 * T-278 (VOICE §4.12 H): the preferences blend ("what does everyone like?")
 * held back the same way. Names no taste and no one.
 */
export const TASTES_HELD_TEXT = "everyone's tastes are saved, i'll use them when i suggest things";

// ---------- consent flags (SAFETY §2.6) ----------

export const PHOTOS_ON_TEXT = 'your photos can show up in recaps now 📸';
export const PHOTOS_OFF_TEXT = 'your photos are out of recaps from now on';
export const CARD_IMPORT_ON_TEXT =
  'card import on. charges that look shared come to you first, nothing reaches the group until you say so';
export const CARD_IMPORT_OFF_TEXT = 'card import off';
export const EMAIL_IMPORT_ON_TEXT =
  'email import on. receipts that look shared come to you first, nothing reaches the group until you say so';
export const EMAIL_IMPORT_OFF_TEXT = 'email import off';
export const MEMORY_ON_TEXT = "i'll keep what you told me after this trip too";
export const MEMORY_OFF_TEXT = 'what you told me goes when the trip ends';
export const IMPORT_MINOR_TEXT = 'card and email import stay off for anyone under 18';
/** T-235 (D-066): a live line has no card or email source. Nothing is imported or turned on. */
export const IMPORTS_UNAVAILABLE_TEXT =
  "i can't connect cards or email on this line, so nothing gets imported. tell me what you paid and i'll put it on the tab";
/** T-235 (D-066): a live line has no shared album. Nothing is turned on. */
export const PHOTOS_UNAVAILABLE_TEXT =
  "there's no shared album on this line yet, so recaps go out without photos. nothing changed";
export const ALREADY_ON_TEXT = 'already on';
export const ALREADY_OFF_TEXT = 'already off';

export function droppedPendingText(base: string, dropped: number): string {
  if (dropped === 0) return base;
  return `${base}. the ${String(dropped)} waiting for you ${dropped === 1 ? 'is' : 'are'} gone`;
}

export function guardianCallText(guardianName: string, minorName: string): string {
  return `that one's ${guardianName}'s call. ${guardianName} can say '@trav ${minorName}'s photos on'`;
}

export function minorPhotosText(minorName: string, on: boolean): string {
  return on
    ? `${minorName}'s photos can show up in recaps now 📸`
    : `${minorName}'s photos are out of recaps from now on`;
}

export function ownerOnlyText(name: string): string {
  return `only ${name} can change that one`;
}

// ---------- group settings ----------

export const ADULTS_CONFIRMED_TEXT = 'noted, everyone here is 18+';
export const ADULTS_HAS_MINOR_TEXT = "can't mark that, someone here is under 18";
export const LEAD_ONLY_TEXT = "that's a lead call. ask one of them";
/**
 * T-386 (T-128's proposal, for "everyone's 18+" from someone who isn't a
 * lead): the leads by name. "that's Dean's call", "that's Pat or Sam's call",
 * none in the chat: "that's a lead's call".
 */
export function leadCallText(names: readonly string[]): string {
  if (names.length === 0) return "that's a lead's call";
  if (names.length === 1) return `that's ${names[0]!}'s call`;
  return `that's ${names.slice(0, -1).join(', ')} or ${names.at(-1)!}'s call`;
}
export const MINOR_SETTINGS_TEXT = "that's for the adults on the trip";
export const CONFIRM_DECLINED_TEXT = 'ok, left it as is';
/**
 * T-227 r2 #1: a debounce-merged burst ("do" + "it", "yes" + "please") never
 * confirms a settings change. The question stays open for one clear "yes".
 */
export const MERGED_CONFIRM_TEXT = 'nothing changed yet. send "yes" on its own to confirm';
export const ALREADY_SET_TEXT = 'already set that way';
export const NO_TRIP_TEXT = 'no trip running right now, so there is nothing to change that on';
export const UNREADABLE_CAP_TEXT =
  "didn't catch the amount. try '@trav set the per-person cap to €80'";
export const UNREADABLE_CURRENCY_TEXT =
  "didn't catch the currency. try '@trav set trip currency to USD'";
export const UNREADABLE_REPLY_MODE_TEXT = "reply mode is 'quiet' or 'normal'";
export const ONLY_TRIP_CAP_OFF_TEXT =
  'only the trip cap can be turned off. the others need a number';

export function currencyLockedText(current: string): string {
  return `the tab already has ${current} on it, so the trip currency stays ${current}`;
}

export function capCurrencyText(current: string): string {
  return `caps are in ${current}, so give me the amount in ${current}`;
}

// ---------- T-226: split style and the trip budget (D-060) ----------

/** "@trav we're one pot" on a trip that already is. */
export const ALREADY_ONE_POT_TEXT = 'already one family pot, nothing to settle';

/** The one-line confirmation of a switch to one pot (`soFar`: what's on the tab already, if anything). */
export function onePotText(soFar: string | undefined): string {
  return soFar === undefined
    ? "one family pot from here. i'll keep the totals and the budget, no settling up"
    : `one family pot from here, the ${soFar} so far included. i'll keep the totals, no settling up`;
}

/**
 * T-226 r2: "@trav one pot" mid-trip with money still open between members.
 * `open` is what is open, already phrased ("Dad → Dean €40", "Dad's €20 to
 * Dean is sent, not confirmed yet"). Two lines, the question last (VOICE §3).
 */
export function foldQuestionText(open: readonly string[]): string {
  return `still open: ${open.join(' · ')}\nfold it into the pot, or settle first?`;
}

/** "settle first" (or no) to the fold question: nothing changes. */
export const FOLD_DECLINED_TEXT =
  'ok, still splitting evenly. "@trav settle up" when you\'re ready, then "@trav one pot"';

/** The one-line confirmation of a switch back to splitting evenly. */
export function splitEvenlyText(hasMoney: boolean): string {
  return hasMoney
    ? 'splitting evenly from here. who paid what is all still there, "@trav balances" shows it'
    : 'splitting evenly from here';
}

export const UNREADABLE_BUDGET_TEXT = "didn't catch the amount. try '@trav budget 1500'";
export const NO_BUDGET_TEXT = "no trip budget set. '@trav budget 1500' sets one";
export const BUDGET_OFF_TEXT = "budget's off. i'll still keep the totals";
/**
 * T-339: a budget change from someone whose age isn't confirmed. Nothing
 * changed; a lead can make it. No age words ("18+" is screened in a family
 * group, and this line can go to one).
 */
export const BUDGET_AGE_UNCONFIRMED_TEXT =
  'budget changes need a confirmed age, so i left it as is. a lead can make the change';
/**
 * T-370: a budget change from someone whose age isn't confirmed, where some
 * member is a confirmed adult but no lead is: "a lead can make the change"
 * would be false. Whoever runs Trav can add birth dates.
 */
export const BUDGET_AGE_UNCONFIRMED_SETUP_TEXT =
  'budget changes need a confirmed age, so i left it as is. whoever set me up can add birth dates';
/**
 * T-718: "@trav budget?" (a read, not a change) from a member whose age isn't confirmed, on a split
 * tab. Fixed; no figure. The same line when nobody on the trip is confirmed.
 */
export const BUDGET_READ_AGE_TEXT =
  "the trip budget's for confirmed adults. whoever set me up can add birth dates";

/*
 * T-370 (QA Q48): NOBODY in the group is a confirmed adult (`ingest/noAdult.ts` picks one).
 * The `_LEAD_`/`_YOU_` lines point at a lead's "everyone's 18+" and are sent only where
 * `safety.leadCanConfirmAdults` (never family mode, so no minor is known); the `_SETUP_`
 * lines carry no "18+" and can reach a family group. No age, birth date or name.
 */
/** The tab, a lead could confirm, said to someone who is not a lead. */
export const NO_ADULT_TAB_LEAD_TEXT =
  "nobody on the trip is a confirmed adult yet, so i can't change the tab. if everyone's 18+, a lead can tell me \"@trav everyone's 18+\"";
/** The tab, said to a lead who can confirm it themselves. */
export const NO_ADULT_TAB_YOU_TEXT =
  "nobody on the trip is a confirmed adult yet, so i can't change the tab. if everyone's 18+, tell me \"@trav everyone's 18+\"";
/** The tab, only whoever runs Trav can fix it (no "18+": may reach a family group). */
export const NO_ADULT_TAB_SETUP_TEXT =
  "nobody on the trip is a confirmed adult yet, so i can't change the tab. whoever set me up can add birth dates";

export const NO_ADULT_BUDGET_LEAD_TEXT =
  'nobody on the trip is a confirmed adult yet, so i left the budget as is. if everyone\'s 18+, a lead can tell me "@trav everyone\'s 18+"';
export const NO_ADULT_BUDGET_YOU_TEXT =
  'nobody on the trip is a confirmed adult yet, so i left the budget as is. if everyone\'s 18+, tell me "@trav everyone\'s 18+"';
export const NO_ADULT_BUDGET_SETUP_TEXT =
  'nobody on the trip is a confirmed adult yet, so i left the budget as is. whoever set me up can add birth dates';

/*
 * T-448 (QA run 5): a nightlife or drink ask held in a group whose ages are unconfirmed, with no
 * known minor, not family mode and no under-18 caution flag (`ageHoldHint` in `ingest/noAdult.ts`,
 * the same test as the T-370 `_LEAD_`/`_YOU_` lines): the hold says why and ends with the same
 * hint. `_TEXT`: the hold on its own (replaces `ALL_AGES_DM_MINOR_TEXT`); `_NOTE_`: a second line
 * under the all-ages options line. No age, birth date, name or venue.
 */
export const AGE_HOLD_LEAD_TEXT =
  "i stick to all-ages ideas while ages aren't confirmed, happy to throw out a few. if everyone's 18+, a lead can tell me \"@trav everyone's 18+\"";
export const AGE_HOLD_YOU_TEXT =
  "i stick to all-ages ideas while ages aren't confirmed, happy to throw out a few. if everyone's 18+, tell me \"@trav everyone's 18+\"";
export const AGE_HOLD_NOTE_LEAD_TEXT =
  "ages aren't confirmed yet, so i stick to all-ages ideas. if everyone's 18+, a lead can tell me \"@trav everyone's 18+\"";
export const AGE_HOLD_NOTE_YOU_TEXT =
  "ages aren't confirmed yet, so i stick to all-ages ideas. if everyone's 18+, tell me \"@trav everyone's 18+\"";

/** T-339: a budget change that was forwarded or joined to another message. Nothing changed. */
export const BUDGET_TYPED_TEXT = 'nothing changed. send the budget change yourself, on its own';
/**
 * T-339 r1 #2: a budget change addressed to Trav without its name (a
 * quote-reply, the reply window). Nothing changed; says how. `words` is
 * "budget 2000", "budget 100 a day" or "no budget".
 */
export function budgetNameMeText(words: string): string {
  return words === 'no budget'
    ? `nothing changed. to turn the budget off, say "@trav no budget"`
    : `nothing changed. to set the budget, say "@trav ${words}"`;
}

export function budgetCurrencyText(current: string): string {
  return `the budget is in ${current}, the trip currency. give me the amount in ${current}`;
}
