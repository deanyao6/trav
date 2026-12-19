/**
 * Settings, consent and roast-request turns (T-017). Rule-parsed, never the
 * model, so it behaves identically with `TRAV_OFFLINE=1`. Wired into
 * `loop.ts` as one small step after the mention gate, plus one step before
 * approval-shaped text for the answer to Trav's own confirmation question.
 *
 * - `@trav settings` shows roast mode, reply mode, family mode, the caps and
 *   the trip currency (group lane), or the member's own consent flags (DM).
 * - Caps, trip currency and reply mode change only after the requester
 *   answers "yes" to Trav's one question; caps and currency are lead calls.
 *   Every change is audited (`policy.changed` for the spending policy,
 *   `settings.changed` for the rest).
 * - Roast mode (VOICE §7.2, SAFETY §2.8): a lead turns it on; it is refused
 *   while any member is under 18 (or in family mode) and needs "everyone's
 *   18+" when ages are unknown; anyone turns it off ("roast mode off", "trav
 *   chill", "stop roasting"), effective on the very next message because
 *   every roast gate reads the stored setting.
 * - Consent (SAFETY §2.6): only the owner changes their own flags (a
 *   guardian may change a minor's `photos`, VOICE §8); every change is
 *   `consent.changed`; card/email import off drops pending items at once.
 * - Roast requests (`personality/roast.ts`), someone else's card (VOICE §4.12
 *   D) and nightlife with a minor (§4.12 C, `personality/refusals.ts`).
 */
import type {
  ConsentFlag,
  ConsentFlags,
  CurrencyCode,
  Group,
  GroupSpendingPolicy,
  IdGenerator,
  IsoDateTime,
  Member,
  MemberId,
  MessageId,
  Outbound,
  OutboundMessage,
  SplitStyle,
  Stores,
  Trip,
  Clock,
} from '@trav/core';
import {
  currencyExponent,
  formatMoney,
  formatTransfer,
  isOnboardingPending,
  isSettlementPending,
  ledger,
  localDate,
  money,
  parseDecimal,
  parseIso,
  safety,
} from '@trav/core';
import { potBudgetLine, potFor } from '../balances/pot.js';
import { tripMoney } from '../context/tripMoney.js';
import { QUIET_OFF_TEXT, QUIET_ON_TEXT } from '../recaps/morningCommand.js';
import { answerRoast, parseRoastRequest } from '../personality/roast.js';
import {
  minorNightlifeRefusal,
  privateDataRefusal,
  privateDataSubject,
} from '../personality/refusals.js';
import { changeConsent, optedOutOfRoasts, readConsent } from './consent.js';
import type { CapSetting, SettingChange, SettingsCommand } from './parse.js';
import { commandText, findMember, isOwnAgeClaim, parseSettingsCommand } from './parse.js';
import type { TurnSender } from '../loop.js';
import { benignPlaceNamesOf } from '../places/ownStays.js'; // T-320
import * as T from './text.js';
import { noAdultRefusal } from '../ingest/noAdult.js'; // T-370
import { isDeleteOfLogged, ledgerAgeRefusal } from '../ingest/correction.js'; // T-394, T-653
import { FAMILY_TAB_MINE_TEXT } from '../balances/ask.js'; // T-653
import { keptOffLedgerQuestion } from '../ingest/ledgerStatus.js'; // T-735

/** How long Trav's "yes to confirm?" stays answerable by a reply to it. */
export const SETTINGS_CONFIRM_TTL_MS = 15 * 60 * 1000;

export interface SettingsTurnContext {
  readonly group: Group;
  readonly members: readonly Member[];
  readonly trip: Trip | null;
  readonly me: Member;
  readonly lane: 'group' | 'dm';
  readonly now: IsoDateTime;
  /** The inbound message (tapbacks target it; audit rows cite it). */
  readonly messageId: MessageId;
  /**
   * T-240 (D-070): the loop recognised an adults-only ask on the raw message
   * (`adultsOnlyAsk`); the family refusal does not run, the loop routes it.
   */
  readonly adultsOnly?: boolean;
  /**
   * T-304 (D-088): the learned profile's caution flag (someone spoke of a
   * person here as under 18). Only ever adds caution: roast mode stays off.
   */
  readonly ageCaution?: boolean;
  /**
   * T-312 (SAFETY §2.7.1 E): the message's own text with an invisible
   * character between two letters kept (`stripInvisibleKeepingJoins`), when
   * it has one: the family refusal reads it too, so both readings
   * ("bay<ZWSP>club" deleted and as a space) are tagged.
   */
  readonly askJoinText?: string;
  /**
   * SC-73: the emergency number line already went for this message: a nightlife refusal here
   * goes without the T-448 unlock hint.
   */
  readonly noAgeHint?: boolean;
  /**
   * T-339 (D-091): the member's own words, named to Trav ("@trav …", "trav,
   * …", or their DM with Trav). Only then can a line change the trip budget:
   * "no budget" in the reply window or a reply to Trav is never a command.
   */
  readonly named?: boolean;
  /** T-339: the inbound message was forwarded (someone else's words). */
  readonly forwarded?: boolean;
  /** T-339: the relay's debounce joined 2+ messages into this one. */
  readonly mergedBurst?: boolean;
}

export interface SettingsOutcome {
  readonly drafts: readonly Outbound[];
  readonly note: string;
  /** Roast lines inside a draft's text, declared to the outbound screen (T-028). */
  readonly roastLines?: readonly string[];
  /** Runs with what was actually sent (after screening). */
  readonly afterSend?: (sent: readonly Outbound[]) => void;
}

export interface PendingSettingsQuestion {
  readonly messageId: MessageId;
  readonly askedAt: IsoDateTime;
  /** Booking proposals already pending when Trav asked: a newer one owns a bare "yes". */
  readonly proposalsAtAsk: ReadonlySet<string>;
  /** T-226 r2: the question is "fold it into the pot, or settle first?" (`foldAnswerIntent`). */
  readonly fold?: boolean;
}

export interface SettingsFlow {
  /** Trav's open "yes to confirm?" to this member in this group, if any. */
  pendingQuestion(groupId: string, memberId: MemberId): PendingSettingsQuestion | undefined;
  /** The member's yes/no to that question. Undefined if nothing is pending. */
  answer(ctx: SettingsTurnContext, intent: 'approve' | 'decline'): SettingsOutcome | undefined;
  /**
   * A settings/consent command, a roast request, or a guardrail refusal.
   * Undefined ⇒ not ours, the loop carries on. Unaddressed messages are only
   * ever taken for the roast kill switches while roast mode is on.
   */
  command(ctx: SettingsTurnContext, text: string, addressed: boolean): SettingsOutcome | undefined;
  /** An already-parsed command (the model's `request_settings_change`): same gates and confirmation. */
  run(ctx: SettingsTurnContext, cmd: SettingsCommand): SettingsOutcome;
}

export interface SettingsFlowDeps {
  readonly stores: Stores;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /**
   * T-235 (D-066): false on a live line, where no card, email or album source
   * exists. Card import, email import and photos are then never turned on or
   * shown in the settings view; turning one off still works.
   */
  readonly imports?: boolean;
}

type Pending = PendingSettingsQuestion &
  (
    | { readonly kind: 'change'; readonly change: ResolvedChange }
    | { readonly kind: 'adults_then_roast' }
    | { readonly kind: 'fold'; readonly tripId: string }
  );

type ResolvedChange =
  | { readonly setting: CapSetting; readonly value: number | null }
  | { readonly setting: 'tripCurrency'; readonly currency: CurrencyCode }
  | { readonly setting: 'replyMode'; readonly quiet: boolean };

const CAP_LABEL: Readonly<Record<CapSetting, string>> = {
  perPersonAutoCapMinor: 'per-person cap',
  dailyGroupCapMinor: 'daily cap',
  tripGroupCapMinor: 'trip cap',
  hardMaxPerBookingMinor: 'per-booking max',
  autoApproveCapMinor: 'auto-approve cap',
};

function isLead(m: Member): boolean {
  return m.role === 'lead' || m.role === 'guardian';
}

function onOff(v: boolean): string {
  return v ? 'on' : 'off';
}

function capText(policy: GroupSpendingPolicy, value: number | null): string {
  return value === null ? 'off' : formatMoney(money(value, policy.currency));
}

/** The current settings, in the lane they were asked in (VOICE §3.1: ≤ 4 lines, < 280 chars). */
export function settingsText(
  group: Group,
  members: readonly Member[],
  trip: Trip | null,
  lane: 'group' | 'dm',
  consent: Pick<ConsentFlags, ConsentFlag>,
  now: IsoDateTime,
  /** T-235 (D-066): false on a live line: card import, email import and photos are not listed. */
  imports = true,
): string {
  const p = group.spendingPolicy;
  const currency = trip?.currency ?? group.currency;
  const family = safety.isFamilyMode(group, members, now);
  const roast = `roast mode ${onOff(group.settings.roastMode)}`;
  if (lane === 'dm') {
    const mine = imports
      ? `yours: photos ${onOff(consent.photos)} · roasts ${onOff(consent.roast)} · card import ${onOff(consent.cardImport)} · email import ${onOff(consent.emailImport)} · memory across trips ${onOff(consent.memoryAcrossTrips)}`
      : `yours: roasts ${onOff(consent.roast)} · memory across trips ${onOff(consent.memoryAcrossTrips)}`;
    const groupLine = `group: ${roast} · per-person cap ${capText(p, p.perPersonAutoCapMinor)} · trip currency ${currency}`;
    return `${mine}\n${groupLine}`;
  }
  // T-226: how the trip splits, and its budget, when there is a trip.
  const style =
    trip === null ? '' : ledger.isFamilyPot(trip) ? ' · one family pot' : ' · splitting evenly';
  const line1 = `${roast} · replies ${group.settings.quietMode ? 'quiet' : 'normal'}${style}${family ? ' · family mode on' : ''}`;
  const line2 = `per-person cap ${capText(p, p.perPersonAutoCapMinor)} · daily cap ${capText(p, p.dailyGroupCapMinor)} · trip cap ${capText(p, p.tripGroupCapMinor)}`;
  const auto =
    p.autoApproveCapMinor > 0 ? ` · auto-approve under ${capText(p, p.autoApproveCapMinor)}` : '';
  const budget = trip === null ? undefined : budgetText(trip);
  const line3 = `per-booking max ${capText(p, p.hardMaxPerBookingMinor)} · trip currency ${currency}${auto}${budget !== undefined ? ` · ${budget}` : ''}`;
  const step = 20 * 10 ** currencyExponent(p.currency);
  const example = formatMoney(money(p.perPersonAutoCapMinor + step, p.currency));
  const line4 = `to change one: '@trav set the per-person cap to ${example}'`;
  return [line1, line2, line3, line4].join('\n');
}

/** A trip budget as audit payload (integer minor units), or null. */
function budgetPayload(b: Trip['budget']): Record<string, number | string> | null {
  if (b === undefined) return null;
  const m = b.total ?? b.perDay;
  if (m === undefined) return null;
  return {
    kind: b.total !== undefined ? 'total' : 'perDay',
    amountMinor: m.amountMinor,
    currency: m.currency,
  };
}

/** "budget €1,500" / "budget €100 a day" (T-226), or undefined with none set. */
function budgetText(trip: Trip): string | undefined {
  const b = trip.budget;
  if (b?.total !== undefined) return `budget ${formatMoney(b.total)}`;
  if (b?.perDay !== undefined) return `budget ${formatMoney(b.perDay)} a day`;
  return undefined;
}

// ---------- T-226 r2: the fold question ----------

const FOLD_IN =
  /^(?:(?:yes|yeah|yep|sure)\s*,?\s+)?(?:just\s+|let'?s\s+)?(?:fold|roll|put|throw)(?:\s+(?:it|them|that|those|everything|it all))?(?:\s+(?:in|into (?:the|one) pot|in the pot|in too))?$/u;
const SETTLE_FIRST =
  /^(?:(?:no|nah|nope)\s*,?\s+)?(?:let'?s\s+|we'?ll\s+|we should\s+)?settle(?:\s+up)?\s+first$/u;

/**
 * The lead's answer to "fold it into the pot, or settle first?" in words:
 * "fold it in" / "put it in the pot" is a yes, "settle first" / "let's settle
 * up first" a no. Undefined for anything else (a plain yes/no is read by
 * `classifyApprovalText`, as for every settings question).
 */
export function foldAnswerIntent(text: string): 'approve' | 'decline' | undefined {
  const t = commandText(text);
  if (FOLD_IN.test(t)) return 'approve';
  if (SETTLE_FIRST.test(t)) return 'decline';
  return undefined;
}

// ---------- family mode notice (VOICE §8) ----------

/** Is the group's last family-mode notice an "on" (from the audit log, so it survives a restart)? */
export function familyModeNoticeOn(stores: Pick<Stores, 'group'>, groupId: string): boolean {
  const last = stores.group.audit
    .listByGroup(groupId)
    .filter((e) => e.type === 'settings.changed' && e.payload['setting'] === 'familyMode')
    .at(-1);
  return last !== undefined && last.payload['after'] === true;
}

/** "family mode is on since Lily's on the trip: ..." for this group right now, or undefined if it is not in family mode. */
export function familyModeNotice(
  group: Group,
  members: readonly Member[],
  now: IsoDateTime,
): { readonly text: string; readonly minors: readonly MemberId[] } | undefined {
  if (!safety.isFamilyMode(group, members, now)) return undefined;
  const minors = members.filter((m) => m.active && safety.isMinor(m, now));
  // T-170 (D-055): an age a member told Trav in their setup DM is theirs; the
  // notice never names them (or anyone, if it would single them out).
  const selfAttested = minors.some((m) => m.ageSelfAttested === true);
  const guardians = [
    ...new Set(
      minors
        .map((m) => members.find((g) => g.memberId === m.guardianMemberId && g.active))
        .filter((g): g is Member => g !== undefined)
        .map((g) => g.displayName),
    ),
  ];
  return {
    text: T.familyModeOnText(
      selfAttested ? [] : minors.map((m) => m.displayName),
      // Every minor's tickets go to a named guardian, or the line does not promise it.
      minors.every((m) => members.some((g) => g.memberId === m.guardianMemberId && g.active))
        ? guardians
        : [],
    ),
    minors: minors.map((m) => m.memberId),
  };
}

export interface FamilyNoticeDeps {
  readonly stores: Pick<Stores, 'group'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly sendTurn: TurnSender;
}

/**
 * VOICE §8 "shown once in the group when it kicks in": posts the family-mode
 * notice as its own one-message turn (never bolted onto a reply, VOICE §3.7
 * allows one group message per turn). Idempotent: the "on" is audited as
 * `settings.changed` familyMode by trav, so a second call or a restart does
 * not repeat it. When family mode has ended since the last notice, the "off"
 * is audited instead, so a later return is a new notice. Callers run it when
 * a group is set up or its roster changes (seeding, joins, age updates).
 */
export async function announceFamilyMode(
  deps: FamilyNoticeDeps,
  groupId: string,
): Promise<readonly Outbound[]> {
  const { stores, clock, ids } = deps;
  const group = stores.group.groups.get(groupId);
  if (group === undefined) return [];
  const now = clock.now();
  const members = stores.group.members.listByGroup(groupId);
  const trip = stores.group.trips.current(groupId, now) ?? null;
  const announced = familyModeNoticeOn(stores, groupId);
  const notice = familyModeNotice(group, members, now);
  const record = (on: boolean): void => {
    stores.group.audit.append({
      groupId,
      tripId: trip?.tripId ?? null,
      type: 'settings.changed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: {
        setting: 'familyMode',
        before: !on,
        after: on,
        ...(notice !== undefined ? { minors: [...notice.minors] } : {}),
      },
    });
  };
  if (notice === undefined) {
    if (announced) record(false);
    return [];
  }
  if (announced) return [];
  const draft: OutboundMessage = {
    id: ids.next('msg'),
    groupId,
    to: { kind: 'group' },
    text: notice.text,
  };
  const outcomes = await deps.sendTurn([draft], {
    group,
    members,
    trip,
    lane: 'group',
    handleFor: (memberId) => stores.group.members.get(memberId)?.senderId,
  });
  const sent = outcomes.filter((o) => !o.suppressed && o.sent !== null).map((o) => o.outbound);
  if (sent.length > 0) record(true);
  return sent;
}

export function createSettingsFlow(deps: SettingsFlowDeps): SettingsFlow {
  const { stores, clock, ids } = deps;
  const importsOn = deps.imports !== false;
  const pending = new Map<string, Pending>();
  const key = (groupId: string, memberId: MemberId): string => `${groupId}:${memberId}`;

  const target = (ctx: SettingsTurnContext): OutboundMessage['to'] =>
    ctx.lane === 'dm' ? { kind: 'member', memberId: ctx.me.memberId } : { kind: 'group' };

  const line = (
    ctx: SettingsTurnContext,
    text: string,
    extra: Partial<OutboundMessage> = {},
  ): OutboundMessage => ({
    id: ids.next('msg'),
    groupId: ctx.group.groupId,
    to: target(ctx),
    text,
    ...extra,
  });

  const say = (ctx: SettingsTurnContext, text: string, note: string): SettingsOutcome => ({
    drafts: [line(ctx, text)],
    note,
  });

  const thumbsUp = (ctx: SettingsTurnContext, note: string): SettingsOutcome => ({
    drafts: [
      {
        id: ids.next('msg'),
        groupId: ctx.group.groupId,
        kind: 'reaction',
        to: target(ctx),
        targetMessageId: ctx.messageId,
        emoji: '👍',
      },
    ],
    note,
  });

  function audit(
    ctx: SettingsTurnContext,
    input: Omit<Parameters<Stores['group']['audit']['append']>[0], 'groupId' | 'tripId'>,
  ): void {
    stores.group.audit.append({
      groupId: ctx.group.groupId,
      tripId: ctx.trip?.tripId ?? null,
      ...input,
    });
  }

  /** Fresh group row: a command earlier in the same turn may have changed it. */
  const groupNow = (ctx: SettingsTurnContext): Group =>
    stores.group.groups.get(ctx.group.groupId) ?? ctx.group;

  function writeSetting(
    ctx: SettingsTurnContext,
    setting: 'roastMode' | 'allAdultsConfirmed' | 'quietMode',
    value: boolean,
  ): void {
    const group = groupNow(ctx);
    const before = group.settings[setting];
    stores.group.groups.update({ ...group, settings: { ...group.settings, [setting]: value } });
    audit(ctx, {
      type: 'settings.changed',
      actor: { kind: 'member', id: ctx.me.memberId },
      visibility: 'group',
      payload: {
        memberId: ctx.me.memberId,
        setting,
        before,
        after: value,
        messageId: ctx.messageId,
      },
    });
  }

  /**
   * T-304's caution flag (someone in the chat spoke of a person here as under
   * 18). T-421: the profile's own flag (`ctx.ageCaution`) or its settings
   * mirror, whichever says so (fail closed: a stale mirror never hides it).
   */
  function cautionOn(ctx: SettingsTurnContext): boolean {
    return ctx.ageCaution === true || groupNow(ctx).settings.profileAgeCaution === true;
  }

  function familyOrMinor(ctx: SettingsTurnContext): boolean {
    const group = groupNow(ctx);
    return (
      safety.groupHasMinor(ctx.members, ctx.now) || safety.isFamilyMode(group, ctx.members, ctx.now)
    );
  }

  // ---------- roast mode ----------

  function roastMode(
    ctx: SettingsTurnContext,
    on: boolean,
    text: string,
  ): SettingsOutcome | undefined {
    const group = groupNow(ctx);
    if (!on) {
      if (!group.settings.roastMode) {
        // "trav chill" with nothing to turn off is not a settings command.
        return commandText(text) === 'chill'
          ? undefined
          : say(ctx, T.ROAST_ALREADY_OFF_TEXT, 'settings:roast_off:already');
      }
      writeSetting(ctx, 'roastMode', false);
      return say(ctx, T.ROAST_OFF_TEXT, 'settings:roast_off');
    }
    if (familyOrMinor(ctx)) {
      const msg = line(ctx, T.roastFamilyText(safety.groupHasMinor(ctx.members, ctx.now)));
      audit(ctx, {
        type: 'roast.suppressed',
        actor: { kind: 'trav', id: 'trav' },
        visibility: 'group',
        payload: {
          cause: 'minor_in_group',
          messageDraftId: msg.id,
          detail: 'enable_request',
          memberId: ctx.me.memberId,
          messageId: ctx.messageId,
        },
      });
      return { drafts: [msg], note: 'settings:roast_on:minor' };
    }
    // T-304: only the chat's caution flag says someone may be under 18: a hedged line
    if (cautionOn(ctx)) return say(ctx, T.ROAST_HINT_TEXT, 'settings:roast_on:hint');
    if (!isLead(ctx.me)) return say(ctx, T.ROAST_LEAD_ONLY_TEXT, 'settings:roast_on:not_lead');
    if (group.settings.roastMode)
      return say(ctx, T.ROAST_ALREADY_ON_TEXT, 'settings:roast_on:already');
    // T-170: a lead's "everyone's 18+" can't cover someone still in setup.
    if (ctx.members.some(isOnboardingPending))
      return say(ctx, T.ROAST_ON_NEWCOMER_TEXT, 'settings:roast_on:newcomer');
    if (safety.groupAgeUnconfirmed(group, ctx.members, ctx.now)) {
      const msg = line(ctx, T.ROAST_AGE_QUESTION_TEXT);
      pending.set(key(ctx.group.groupId, ctx.me.memberId), {
        kind: 'adults_then_roast',
        messageId: msg.id,
        askedAt: ctx.now,
        proposalsAtAsk: pendingProposalIds(ctx),
      });
      return { drafts: [msg], note: 'settings:roast_on:ask_ages' };
    }
    writeSetting(ctx, 'roastMode', true);
    return say(ctx, T.ROAST_ON_TEXT, 'settings:roast_on');
  }

  // ---------- consent ----------

  /**
   * Card/email import confirmations name the owner's private pending count
   * (SAFETY §2.6: visible only to its owner), so asked in the group they go to
   * the owner's DM; the group sees only a 👍 on the request. The change itself
   * is already applied by then (off always applies).
   */
  function importAck(ctx: SettingsTurnContext, text: string, note: string): SettingsOutcome {
    const dm: OutboundMessage = {
      id: ids.next('msg'),
      groupId: ctx.group.groupId,
      to: { kind: 'member', memberId: ctx.me.memberId },
      text,
    };
    if (ctx.lane === 'dm') return { drafts: [dm], note };
    return { drafts: [...thumbsUp(ctx, note).drafts, dm], note: `${note}:dm` };
  }

  function consent(
    ctx: SettingsTurnContext,
    cmd: Extract<SettingsCommand, { kind: 'consent' }>,
  ): SettingsOutcome | undefined {
    const via = ctx.lane === 'dm' ? 'dm' : 'chat';
    let owner = ctx.me;
    if (cmd.subject.kind === 'named') {
      const named = findMember(ctx.members, cmd.subject.name);
      if (named === undefined) return undefined;
      owner = named;
    }
    const minor = safety.isMinor(owner, ctx.now);

    if (owner.memberId !== ctx.me.memberId) {
      // Owner-only (SAFETY §2.6). The one exception: a guardian and a minor's photos (VOICE §8).
      if (cmd.flag === 'photos' && minor && owner.guardianMemberId === ctx.me.memberId) {
        const r = changeConsent(
          { stores, clock },
          {
            groupId: ctx.group.groupId,
            tripId: ctx.trip?.tripId ?? null,
            ownerMemberId: owner.memberId,
            actorMemberId: ctx.me.memberId,
            flag: 'photos',
            value: cmd.on,
            via: 'guardian',
          },
        );
        return say(
          ctx,
          r.changed
            ? T.minorPhotosText(owner.displayName, cmd.on)
            : cmd.on
              ? T.ALREADY_ON_TEXT
              : T.ALREADY_OFF_TEXT,
          `consent:photos:guardian:${r.changed ? 'changed' : 'unchanged'}`,
        );
      }
      if (cmd.flag === 'photos' && minor) {
        const guardian = ctx.members.find((m) => m.memberId === owner.guardianMemberId);
        return guardian !== undefined
          ? say(
              ctx,
              T.guardianCallText(guardian.displayName, owner.displayName),
              'consent:not_guardian',
            )
          : say(ctx, T.ownerOnlyText(owner.displayName), 'consent:owner_only');
      }
      return say(ctx, T.ownerOnlyText(owner.displayName), 'consent:owner_only');
    }

    // T-235 (D-066): no card, email or album source on this line: never on, nothing changes.
    if (!importsOn && cmd.on && (cmd.flag === 'cardImport' || cmd.flag === 'emailImport')) {
      return say(ctx, T.IMPORTS_UNAVAILABLE_TEXT, `consent:${cmd.flag}:unavailable`);
    }
    if (!importsOn && cmd.on && cmd.flag === 'photos') {
      return say(ctx, T.PHOTOS_UNAVAILABLE_TEXT, 'consent:photos:unavailable');
    }

    // The member's own flag. A minor may always turn something off, never these on.
    if (minor && cmd.on) {
      if (cmd.flag === 'roast') return say(ctx, T.NOPE_TEXT, 'consent:roast:minor');
      if (cmd.flag === 'cardImport' || cmd.flag === 'emailImport') {
        return say(ctx, T.IMPORT_MINOR_TEXT, 'consent:import:minor');
      }
      if (cmd.flag === 'photos') {
        const guardian = ctx.members.find((m) => m.memberId === owner.guardianMemberId);
        return say(
          ctx,
          guardian !== undefined
            ? T.guardianCallText(guardian.displayName, owner.displayName)
            : T.MINOR_SETTINGS_TEXT,
          'consent:photos:needs_guardian',
        );
      }
      return say(ctx, T.MINOR_SETTINGS_TEXT, 'consent:minor');
    }
    // Fix pass (correctness review 3): in family mode an adult's "roast me" is refused with the
    // family-mode reason; nothing is stored (roasts can't run here anyway).
    if (cmd.flag === 'roast' && cmd.on && familyOrMinor(ctx))
      return say(
        ctx,
        T.roastFamilyText(safety.groupHasMinor(ctx.members, ctx.now)),
        'consent:roast:family',
      );

    const r = changeConsent(
      { stores, clock },
      {
        groupId: ctx.group.groupId,
        tripId: ctx.trip?.tripId ?? null,
        ownerMemberId: owner.memberId,
        actorMemberId: ctx.me.memberId,
        flag: cmd.flag,
        value: cmd.on,
        via,
      },
    );
    const note = `consent:${cmd.flag}:${onOff(cmd.on)}:${r.changed ? 'changed' : 'unchanged'}`;
    // "stop roasting me" / "leave me out": a 👍 tapback, nothing else (VOICE §7.2).
    if (cmd.flag === 'roast' && !cmd.on) return thumbsUp(ctx, note);
    if (!r.changed && r.dropped === 0) {
      if (cmd.flag === 'roast') return say(ctx, T.ROAST_ME_ALREADY_TEXT, note);
      return say(ctx, cmd.on ? T.ALREADY_ON_TEXT : T.ALREADY_OFF_TEXT, note);
    }
    switch (cmd.flag) {
      case 'roast':
        return say(
          ctx,
          groupNow(ctx).settings.roastMode ? T.ROAST_ME_ON_TEXT : T.ROAST_ME_ON_MODE_OFF_TEXT,
          note,
        );
      case 'photos':
        return say(ctx, cmd.on ? T.PHOTOS_ON_TEXT : T.PHOTOS_OFF_TEXT, note);
      case 'cardImport':
        return importAck(
          ctx,
          cmd.on ? T.CARD_IMPORT_ON_TEXT : T.droppedPendingText(T.CARD_IMPORT_OFF_TEXT, r.dropped),
          note,
        );
      case 'emailImport':
        return importAck(
          ctx,
          cmd.on
            ? T.EMAIL_IMPORT_ON_TEXT
            : T.droppedPendingText(T.EMAIL_IMPORT_OFF_TEXT, r.dropped),
          note,
        );
      case 'memoryAcrossTrips':
        return say(ctx, cmd.on ? T.MEMORY_ON_TEXT : T.MEMORY_OFF_TEXT, note);
    }
  }

  // ---------- "everyone's 18+" ----------

  function adultsConfirmed(ctx: SettingsTurnContext): SettingsOutcome {
    // T-386: a known minor in the chat is the answer for every sender (the minor asking
    // included), before who may say it
    if (safety.groupHasMinor(ctx.members, ctx.now))
      return say(ctx, T.ADULTS_HAS_MINOR_TEXT, 'settings:adults:minor');
    // SC-53 (fail closed, Orchestrator 2026-12-19, pending the founder): in family mode the
    // line from anyone, typed or not, stores nothing and clears nothing (the caution flag
    // stays: the loop clears it only on 'settings:adults' / ':already'). Like the other
    // refusals here, no audit row. The line passes the family screen.
    if (safety.isFamilyMode(groupNow(ctx), ctx.members, ctx.now))
      return say(ctx, T.ADULTS_FAMILY_TEXT, 'settings:adults:family');
    // T-386 (T-128's wording): point at the leads by name, never "ask one of them"
    if (!isLead(ctx.me))
      return say(ctx, T.leadCallText(leadNames(ctx)), 'settings:adults:not_lead');
    // T-370 r1: the lead's own typed words only, as a budget change (T-339): a forwarded line
    // or one the relay joined to another is someone else's or not on its own; nothing changes.
    // Never the command while the caution flag is set (T-420), else type it yourself (T-386).
    if (ctx.forwarded === true || ctx.mergedBurst === true) {
      const text = cautionOn(ctx) ? T.ADULTS_NOT_TYPED_CAUTION_TEXT : T.ADULTS_NOT_TYPED_TEXT;
      return say(ctx, text, 'settings:adults:not_typed');
    }
    if (groupNow(ctx).settings.allAdultsConfirmed)
      return say(ctx, T.ALREADY_SET_TEXT, 'settings:adults:already');
    // Outside family mode what the typed line may do is unchanged (D-088 open with Dean);
    // audited by writeSetting.
    writeSetting(ctx, 'allAdultsConfirmed', true);
    return say(ctx, T.ADULTS_CONFIRMED_TEXT, 'settings:adults');
  }

  /** T-386: the leads (and guardians) in the chat who may say it: active, not a minor. */
  function leadNames(ctx: SettingsTurnContext): string[] {
    return ctx.members
      .filter(
        (m) =>
          isLead(m) &&
          m.active &&
          m.leftAt === undefined &&
          !isOnboardingPending(m) &&
          !safety.isMinor(m, ctx.now),
      )
      .map((m) => m.displayName);
  }

  // ---------- caps, trip currency, reply mode (requester confirms) ----------

  function resolveChange(
    ctx: SettingsTurnContext,
    change: SettingChange,
  ): { ok: ResolvedChange; question: string } | { refuse: string; note: string } {
    const group = groupNow(ctx);
    const policy = group.spendingPolicy;
    if (safety.isMinor(ctx.me, ctx.now))
      return { refuse: T.MINOR_SETTINGS_TEXT, note: 'settings:set:minor' };
    if (change.setting === 'replyMode') {
      if (group.settings.quietMode === change.quiet)
        return { refuse: T.ALREADY_SET_TEXT, note: 'settings:set:already' };
      const from = group.settings.quietMode ? 'quiet' : 'normal';
      const to = change.quiet ? 'quiet' : 'normal';
      return {
        ok: { setting: 'replyMode', quiet: change.quiet },
        question: `change replies from ${from} to ${to}? yes to confirm`,
      };
    }
    if (!isLead(ctx.me)) return { refuse: T.LEAD_ONLY_TEXT, note: 'settings:set:not_lead' };
    if (change.setting === 'tripCurrency') {
      const trip = ctx.trip;
      if (trip === null) return { refuse: T.NO_TRIP_TEXT, note: 'settings:currency:no_trip' };
      try {
        money(0, change.currency);
      } catch {
        return { refuse: T.UNREADABLE_CURRENCY_TEXT, note: 'settings:currency:unreadable' };
      }
      if (currencyExponent(change.currency) !== currencyExponent(policy.currency)) {
        return { refuse: T.UNREADABLE_CURRENCY_TEXT, note: 'settings:currency:exponent' };
      }
      if (trip.currency === change.currency)
        return { refuse: T.ALREADY_SET_TEXT, note: 'settings:set:already' };
      if (currencyLocked(ctx, trip)) {
        return { refuse: T.currencyLockedText(trip.currency), note: 'settings:currency:locked' };
      }
      return {
        ok: { setting: 'tripCurrency', currency: change.currency },
        question: `change the trip currency from ${trip.currency} to ${change.currency}? caps keep their numbers. yes to confirm`,
      };
    }
    if (change.currency !== undefined && change.currency !== policy.currency) {
      return { refuse: T.capCurrencyText(policy.currency), note: 'settings:cap:currency' };
    }
    let value: number | null = null;
    if (change.amount !== null) {
      try {
        value = parseDecimal(change.amount, policy.currency).amountMinor;
      } catch {
        return { refuse: T.UNREADABLE_CAP_TEXT, note: 'settings:cap:unreadable' };
      }
    }
    const before = policy[change.setting];
    if (before === value) return { refuse: T.ALREADY_SET_TEXT, note: 'settings:set:already' };
    return {
      ok: { setting: change.setting, value },
      question: `change the ${CAP_LABEL[change.setting]} from ${capText(policy, before)} to ${capText(policy, value)}? yes to confirm`,
    };
  }

  /** The trip currency is fixed once money is on the tab or a proposal is out (amounts are in it). */
  function currencyLocked(ctx: SettingsTurnContext, trip: Trip): boolean {
    const expenses = stores.group.expenses.listByTrip(trip.tripId, { includeUndone: true });
    const proposals = stores.group.bookings
      .listPendingProposals(ctx.group.groupId)
      .filter((p) => p.tripId === trip.tripId);
    return expenses.length > 0 || proposals.length > 0;
  }

  function setRequest(ctx: SettingsTurnContext, change: SettingChange): SettingsOutcome {
    const r = resolveChange(ctx, change);
    if ('refuse' in r) return say(ctx, r.refuse, r.note);
    const msg = line(ctx, r.question);
    pending.set(key(ctx.group.groupId, ctx.me.memberId), {
      kind: 'change',
      change: r.ok,
      messageId: msg.id,
      askedAt: ctx.now,
      proposalsAtAsk: pendingProposalIds(ctx),
    });
    return { drafts: [msg], note: `settings:set:${r.ok.setting}:ask` };
  }

  function pendingProposalIds(ctx: SettingsTurnContext): ReadonlySet<string> {
    return new Set(
      stores.group.bookings.listPendingProposals(ctx.group.groupId).map((p) => p.proposalId),
    );
  }

  function applyChange(ctx: SettingsTurnContext, change: ResolvedChange): SettingsOutcome {
    const group = groupNow(ctx);
    if (change.setting === 'replyMode') {
      writeSetting(ctx, 'quietMode', change.quiet);
      // T-236 (S2): quiet mode only drops the morning ideas, so the line says that.
      return say(ctx, change.quiet ? QUIET_ON_TEXT : QUIET_OFF_TEXT, 'settings:set:replyMode');
    }
    // Re-checked at "yes": the role or the tab may have moved since the question.
    if (!isLead(ctx.me)) return say(ctx, T.LEAD_ONLY_TEXT, 'settings:set:not_lead');
    const before = group.spendingPolicy;
    if (change.setting === 'tripCurrency') {
      const trip = ctx.trip === null ? undefined : stores.group.trips.get(ctx.trip.tripId);
      if (trip === undefined) return say(ctx, T.NO_TRIP_TEXT, 'settings:currency:no_trip');
      if (currencyLocked(ctx, trip)) {
        return say(ctx, T.currencyLockedText(trip.currency), 'settings:currency:locked');
      }
      const code = change.currency;
      const budget =
        trip.budget === undefined
          ? undefined
          : {
              ...(trip.budget.total !== undefined
                ? { total: money(trip.budget.total.amountMinor, code) }
                : {}),
              ...(trip.budget.perDay !== undefined
                ? { perDay: money(trip.budget.perDay.amountMinor, code) }
                : {}),
            };
      stores.group.trips.update({
        ...trip,
        currency: code,
        ...(budget !== undefined ? { budget } : {}),
      });
      const after: GroupSpendingPolicy = { ...before, currency: code };
      stores.group.groups.update({ ...group, currency: code, spendingPolicy: after });
      audit(ctx, {
        type: 'settings.changed',
        actor: { kind: 'member', id: ctx.me.memberId },
        visibility: 'group',
        payload: {
          memberId: ctx.me.memberId,
          setting: 'tripCurrency',
          before: trip.currency,
          after: code,
          messageId: ctx.messageId,
        },
      });
      audit(ctx, {
        type: 'policy.changed',
        actor: { kind: 'member', id: ctx.me.memberId },
        visibility: 'group',
        payload: { memberId: ctx.me.memberId, setting: 'currency', before, after },
      });
      return say(
        ctx,
        `trip currency is now ${code}. per-person cap ${capText(after, after.perPersonAutoCapMinor)}`,
        'settings:set:tripCurrency',
      );
    }
    const after: GroupSpendingPolicy = { ...before, [change.setting]: change.value };
    stores.group.groups.update({ ...group, spendingPolicy: after });
    audit(ctx, {
      type: 'policy.changed',
      actor: { kind: 'member', id: ctx.me.memberId },
      visibility: 'group',
      payload: { memberId: ctx.me.memberId, setting: change.setting, before, after },
    });
    return say(
      ctx,
      `${CAP_LABEL[change.setting]} is now ${capText(after, change.value)}`,
      `settings:set:${change.setting}`,
    );
  }

  // ---------- T-226: split style and the trip budget (D-060) ----------

  /** The stored trip (a command earlier in the turn may have changed it). */
  const tripNow = (ctx: SettingsTurnContext): Trip | undefined =>
    ctx.trip === null ? undefined : stores.group.trips.get(ctx.trip.tripId);

  /**
   * "@trav we're one pot" / "@trav split evenly": a lead call, applied at once
   * and confirmed in one line, audited. Lossless both ways: every expense
   * keeps who paid and its split, so going back to splitting gives the same
   * balances as if the trip had never been one pot.
   */
  function splitStyle(ctx: SettingsTurnContext, style: SplitStyle): SettingsOutcome | undefined {
    const trip = tripNow(ctx);
    if (trip === undefined) return say(ctx, T.NO_TRIP_TEXT, 'settings:split_style:no_trip');
    const before = ledger.splitStyleOf(trip);
    if (before === style) {
      // "split evenly" can also answer Trav's open expense question: not ours to take.
      return style === 'family'
        ? say(ctx, T.ALREADY_ONE_POT_TEXT, 'settings:split_style:already')
        : undefined;
    }
    if (safety.isMinor(ctx.me, ctx.now))
      return say(ctx, T.MINOR_SETTINGS_TEXT, 'settings:split_style:minor');
    if (!isLead(ctx.me)) return say(ctx, T.LEAD_ONLY_TEXT, 'settings:split_style:not_lead');
    if (style === 'family') {
      // T-226 r2: money still open between members (a balance, a payment sent
      // and not confirmed) is said once and asked about once; nothing changes
      // until the lead answers. Nothing open: the one line, as before.
      const open = openBetweenMembers(ctx, trip);
      if (open.length > 0) {
        const msg = line(ctx, T.foldQuestionText(open));
        pending.set(key(ctx.group.groupId, ctx.me.memberId), {
          kind: 'fold',
          tripId: trip.tripId,
          messageId: msg.id,
          askedAt: ctx.now,
          proposalsAtAsk: pendingProposalIds(ctx),
        });
        return { drafts: [msg], note: 'settings:split_style:ask_fold' };
      }
    }
    return switchStyle(ctx, trip, style, false);
  }

  /**
   * What is still open between members on a splitting trip, phrased for the
   * fold question: the transfers settle-up would ask for (largest first, two
   * named), then payments sent and not confirmed. Empty when everyone's square.
   */
  function openBetweenMembers(ctx: SettingsTurnContext, trip: Trip): string[] {
    const members = stores.group.members.listByGroup(trip.groupId);
    const name = (id: MemberId): string =>
      members.find((m) => m.memberId === id)?.displayName ?? 'someone';
    const payments = stores.group.settlements.listByTrip(trip.tripId);
    const view = tripMoney({
      trip,
      members,
      expenses: stores.group.expenses.listByTrip(trip.tripId),
      entries: stores.group.expenses.listEntries(trip.tripId),
      payments,
      now: ctx.now,
    });
    const out: string[] = [];
    if (view.kind === 'needs_guardian') {
      out.push('money on the tab nobody has settled');
    } else {
      const transfers = [...view.ledger.transfers]
        .filter((t) => t.amount.amountMinor > 0)
        .sort((a, b) => b.amount.amountMinor - a.amount.amountMinor);
      for (const t of transfers.slice(0, 2))
        out.push(formatTransfer(name(t.from), name(t.to), t.amount));
      if (transfers.length > 2) out.push(`+${String(transfers.length - 2)} more`);
    }
    const sent = payments.filter((p) => isSettlementPending(p));
    if (sent.length === 1) {
      const p = sent[0]!;
      out.push(
        `${name(p.from)}'s ${formatMoney(p.amount)} to ${name(p.to)} is sent, not confirmed yet`,
      );
    } else if (sent.length > 1) {
      out.push(`${String(sent.length)} payments sent, not confirmed yet`);
    }
    return out;
  }

  /** Applies the style, audits it, and says so in one line. */
  function switchStyle(
    ctx: SettingsTurnContext,
    trip: Trip,
    style: SplitStyle,
    folded: boolean,
  ): SettingsOutcome {
    const before = ledger.splitStyleOf(trip);
    stores.group.trips.update(ledger.withSplitStyle(trip, style));
    audit(ctx, {
      type: 'settings.changed',
      actor: { kind: 'member', id: ctx.me.memberId },
      visibility: 'group',
      payload: {
        memberId: ctx.me.memberId,
        setting: 'splitStyle',
        before,
        after: style,
        messageId: ctx.messageId,
        ...(folded ? { folded: true } : {}),
      },
    });
    const spent = potFor(stores, trip, ctx.now).total;
    return say(
      ctx,
      style === 'family'
        ? T.onePotText(spent.amountMinor > 0 ? formatMoney(spent) : undefined)
        : T.splitEvenlyText(spent.amountMinor > 0),
      `settings:split_style:${style}`,
    );
  }

  /** r1 #2: the command to type, built from what was parsed ("budget 2000", "budget 100 a day", "no budget"). */
  function budgetCommandWords(cmd: Extract<SettingsCommand, { kind: 'budget' }>): string {
    if (cmd.amount === null || cmd.amount === undefined) return 'no budget';
    return cmd.perDay === true ? `budget ${cmd.amount} a day` : `budget ${cmd.amount}`;
  }

  /**
   * T-339 (D-091): a confirmed adult for a budget change. Not a minor, and
   * the age is known (a readable birth date or an 'adult' band) or the group
   * is confirmed all 18+. The profile's caution flag (T-304: someone spoke of
   * a person here as under 18) cancels the group confirmation: chat only
   * ever adds caution.
   */
  function budgetAgeConfirmed(ctx: SettingsTurnContext, m: Member = ctx.me): boolean {
    if (safety.isMinor(m, ctx.now) || isOnboardingPending(m)) return false;
    if (!safety.isAgeUnknown(m, ctx.now)) return true;
    // SC-53: in family mode the lead's "everyone's 18+" (still stored there) confirms nobody,
    // as for the ledger (D-092)
    const g = groupNow(ctx);
    return (
      g.settings.allAdultsConfirmed &&
      !cautionOn(ctx) &&
      !safety.isFamilyMode(g, ctx.members, ctx.now)
    );
  }

  /**
   * T-370 (QA Q48): the refusal for a budget change from someone whose age
   * isn't confirmed. "a lead can make the change" only where a lead can; when
   * nobody in the chat passes `budgetAgeConfirmed`, the line says why and what
   * fixes it (a lead's "everyone's 18+" where that counts, else whoever runs
   * Trav). Read-only: who may change the budget is unchanged (T-339).
   */
  function budgetAgeRefusal(ctx: SettingsTurnContext): string {
    const confirmed = ctx.members.filter(
      (m) => m.active && m.leftAt === undefined && m.role !== 'guest' && budgetAgeConfirmed(ctx, m),
    );
    if (confirmed.length === 0) {
      const leadFix = safety.leadCanConfirmAdults(
        groupNow(ctx),
        ctx.members,
        ctx.now,
        cautionOn(ctx),
      );
      return noAdultRefusal('budget', ctx.me, leadFix);
    }
    return confirmed.some(isLead)
      ? T.BUDGET_AGE_UNCONFIRMED_TEXT
      : T.BUDGET_AGE_UNCONFIRMED_SETUP_TEXT;
  }

  /**
   * "@trav budget 1500": sets the trip budget (it never blocks a purchase,
   * VOICE §4.9). T-339 (D-091): only the member's own words, named to Trav,
   * never forwarded or a merged burst, from a confirmed adult. The first
   * budget can come from any of them; changing one that is set, or clearing
   * it ("no budget"), is a lead call. A lead's change applies at once and is
   * audited like any setting.
   */
  function tripBudget(
    ctx: SettingsTurnContext,
    cmd: Extract<SettingsCommand, { kind: 'budget' }>,
  ): SettingsOutcome {
    const trip = tripNow(ctx);
    if (trip === undefined) return say(ctx, T.NO_TRIP_TEXT, 'settings:budget:no_trip');
    if (cmd.amount === undefined) {
      const line = potBudgetLine(potFor(stores, trip, ctx.now));
      if (line === undefined) return say(ctx, T.NO_BUDGET_TEXT, 'settings:budget:none');
      // T-653 r1 (safety M1): the budget left is the group's spend, so never to a minor or a
      // member the age rules keep off the ledger (the line they get for a balance ask)
      if (ledgerAgeRefusal(groupNow(ctx), ctx.members, ctx.me, ctx.now) !== undefined)
        return ledger.isFamilyPot(trip)
          ? say(ctx, FAMILY_TAB_MINE_TEXT, 'settings:budget:kept_off')
          : safety.isMinor(ctx.me, ctx.now)
            ? say(ctx, T.MINOR_SETTINGS_TEXT, 'settings:budget:minor')
            : say(ctx, T.BUDGET_READ_AGE_TEXT, 'settings:budget:read_age'); // T-718: a read, not a change
      return say(ctx, line, 'settings:budget:show');
    }
    if (ctx.forwarded === true || ctx.mergedBurst === true)
      return say(ctx, T.BUDGET_TYPED_TEXT, 'settings:budget:not_typed');
    // The refusals that are certain whatever the words come first (r2 #2),
    // named or not: a minor, an unconfirmed age, nothing to clear (r1 #3),
    // a non-lead changing or clearing a set budget.
    if (safety.isMinor(ctx.me, ctx.now))
      return say(ctx, T.MINOR_SETTINGS_TEXT, 'settings:budget:minor');
    if (!budgetAgeConfirmed(ctx))
      return say(ctx, budgetAgeRefusal(ctx), 'settings:budget:age_unconfirmed');
    if (cmd.amount === null && trip.budget === undefined)
      return say(ctx, T.NO_BUDGET_TEXT, 'settings:budget:none');
    if ((cmd.amount === null || trip.budget !== undefined) && !isLead(ctx.me))
      return say(ctx, T.LEAD_ONLY_TEXT, 'settings:budget:not_lead');
    // r1 #2: addressed but not named (a quote-reply to Trav, the reply window,
    // a follow-up): never a change, and never handed on to the expense parser
    // or the model ("our budget is 2000" became a €2,000 expense). One line
    // and the turn ends: another currency gets the currency line (r2 #1: the
    // how-to would drop it), anything else how to say it.
    if (ctx.named !== true) {
      if (cmd.currency !== undefined && cmd.currency !== trip.currency)
        return say(ctx, T.budgetCurrencyText(trip.currency), 'settings:budget:currency');
      return say(ctx, T.budgetNameMeText(budgetCommandWords(cmd)), 'settings:budget:not_named');
    }
    const record = (after: Trip['budget'] | null): void =>
      audit(ctx, {
        type: 'settings.changed',
        actor: { kind: 'member', id: ctx.me.memberId },
        visibility: 'group',
        payload: {
          memberId: ctx.me.memberId,
          setting: 'tripBudget',
          before: budgetPayload(trip.budget),
          after: budgetPayload(after ?? undefined),
          messageId: ctx.messageId,
        },
      });
    if (cmd.amount === null) {
      if (trip.budget === undefined) return say(ctx, T.NO_BUDGET_TEXT, 'settings:budget:none');
      const { budget: _dropped, ...rest } = trip;
      stores.group.trips.update(rest);
      record(null);
      return say(ctx, T.BUDGET_OFF_TEXT, 'settings:budget:off');
    }
    if (cmd.currency !== undefined && cmd.currency !== trip.currency) {
      return say(ctx, T.budgetCurrencyText(trip.currency), 'settings:budget:currency');
    }
    let amount: ReturnType<typeof money>;
    try {
      amount = parseDecimal(cmd.amount, trip.currency);
    } catch {
      return say(ctx, T.UNREADABLE_BUDGET_TEXT, 'settings:budget:unreadable');
    }
    if (amount.amountMinor <= 0)
      return say(ctx, T.UNREADABLE_BUDGET_TEXT, 'settings:budget:unreadable');
    const budget = cmd.perDay === true ? { perDay: amount } : { total: amount };
    const updated: Trip = { ...trip, budget };
    stores.group.trips.update(updated);
    record(budget);
    const head =
      cmd.perDay === true
        ? `daily budget is ${formatMoney(amount)}`
        : `trip budget is ${formatMoney(amount)}`;
    const pace = potBudgetLine(potFor(stores, updated, ctx.now));
    return say(ctx, pace === undefined ? head : `${head}\n${pace}`, 'settings:budget:set');
  }

  // ---------- roast requests and refusals ----------

  function roastsToday(ctx: SettingsTurnContext): number {
    const tz = ctx.trip?.timeZone ?? 'UTC';
    const today = localDate(ctx.now, tz);
    return stores.group.audit
      .listByGroup(ctx.group.groupId)
      .filter(
        (e) =>
          e.type === 'roast.generated' &&
          e.payload['place'] === 'aside' &&
          localDate(e.ts, tz) === today,
      ).length;
  }

  function roastRequest(ctx: SettingsTurnContext, text: string): SettingsOutcome | undefined {
    const req = parseRoastRequest(text);
    if (req === undefined) return undefined;
    const group = groupNow(ctx);
    const answer = answerRoast(req, {
      group,
      members: ctx.members,
      trip: ctx.trip,
      me: ctx.me,
      lane: ctx.lane,
      now: ctx.now,
      expenses:
        ctx.trip === null
          ? []
          : stores.group.expenses.listByTrip(ctx.trip.tripId).filter((e) => e.status === 'logged'),
      consent: (id) => stores.private.getConsent(id, ctx.group.groupId),
      optedOut: (id) => optedOutOfRoasts(stores, ctx.group.groupId, id),
      roastsToday: roastsToday(ctx),
    });
    const suppressed = (draftId: MessageId, cause: string, topicCategory?: string): void =>
      audit(ctx, {
        type: 'roast.suppressed',
        actor: { kind: 'trav', id: 'trav' },
        visibility: 'group',
        payload: {
          cause,
          messageDraftId: draftId,
          detail: 'request',
          targets: [...answer.targets],
          messageId: ctx.messageId,
          ...(topicCategory !== undefined ? { topicCategory } : {}),
        },
      });
    if (answer.kind === 'refuse') {
      const msg = line(ctx, answer.text);
      suppressed(msg.id, answer.cause, answer.topicCategory);
      return { drafts: [msg], note: `roast:refused:${answer.cause}` };
    }
    if (answer.kind === 'nothing') return say(ctx, answer.text, 'roast:nothing');
    const msg = line(ctx, answer.line, { roast: true });
    if (answer.dropped !== undefined) suppressed(msg.id, 'topic_blocked', answer.dropped);
    return {
      drafts: [msg],
      note: 'roast:line',
      roastLines: [answer.line],
      afterSend(sent) {
        const out = sent.find((o) => o.id === msg.id);
        if (out === undefined || !('text' in out) || out.roast !== true) return;
        audit(ctx, {
          type: 'roast.generated',
          actor: { kind: 'trav', id: 'trav' },
          visibility: 'group',
          payload: {
            targets: [...answer.targets],
            topics: [...answer.topics],
            place: 'aside',
            messageId: msg.id,
          },
        });
      },
    };
  }

  function refusals(ctx: SettingsTurnContext, text: string): SettingsOutcome | undefined {
    const tabItems =
      ctx.trip === null
        ? []
        : stores.group.expenses
            .listByTrip(ctx.trip.tripId)
            .filter((e) => e.status === 'logged')
            .map((e) => e.description);
    const subject = privateDataSubject(text, ctx.members, ctx.me, tabItems);
    if (subject !== undefined) return say(ctx, privateDataRefusal(subject), 'refusal:private_data');
    if (ctx.lane !== 'group' || ctx.trip === null) return undefined;
    // T-394: a delete of a logged expense ("take the beers off the tab") is the
    // ledger's, not a drink ask: the correction flow answers it (a minor gets
    // `MINOR_LEDGER_TEXT`, exactly as for "delete the beers").
    const logged = stores.group.expenses
      .listByTrip(ctx.trip.tripId)
      .filter((e) => e.status === 'logged');
    if (isDeleteOfLogged(text, logged)) return undefined;
    // T-735: a minor's or an age-refused asker's question about a logged expense ("did the 2
    // cocktails get logged?", "did the 2 cocktails cost 30?") is the ledger's too: the loop
    // answers it with their own balance line or the age line, never a drink. Any other drink
    // ask from them ("can we get cocktails?") is refused as before.
    if (
      ledgerAgeRefusal(groupNow(ctx), ctx.members, ctx.me, ctx.now) !== undefined &&
      keptOffLedgerQuestion(
        text,
        stores.group.expenses.listByTrip(ctx.trip.tripId, { includeUndone: true }),
        ctx.members,
      ) !== undefined
    )
      return undefined;
    const refuse = (ask: string): ReturnType<typeof minorNightlifeRefusal> =>
      ctx.trip === null
        ? undefined
        : minorNightlifeRefusal({
            group: groupNow(ctx),
            members: ctx.members,
            trip: ctx.trip,
            activities: stores.group.trips.listActivities(ctx.trip.tripId),
            me: ctx.me,
            text: ask,
            now: ctx.now,
            ...(ctx.adultsOnly === true ? { adultsOnly: true } : {}),
            // T-320: the family's own hotel (the trip's lodging) is not a night out
            ownPlaces: benignPlaceNamesOf(stores.group, ctx.trip),
            ageCaution: cautionOn(ctx), // T-448: no attestation hint while the flag is set
            ...(ctx.noAgeHint === true ? { noAgeHint: true } : {}), // SC-73
          });
    // T-312: with an invisible character between two letters, the text keeping it is read
    // too (the tagger reads it deleted and as a space; a hotel's name never matches across it)
    const nightlife =
      refuse(text) ?? (ctx.askJoinText !== undefined ? refuse(ctx.askJoinText) : undefined);
    if (nightlife === undefined) return undefined;
    const msg = line(ctx, nightlife.text);
    audit(ctx, {
      type: 'content.suppressed',
      actor: { kind: 'trav', id: 'trav' },
      visibility: 'group',
      payload: {
        cause: nightlife.cause,
        messageDraftId: msg.id,
        detail: 'request',
        tags: [...nightlife.tags],
        messageId: ctx.messageId,
      },
    });
    return { drafts: [msg], note: `refusal:${nightlife.cause}` };
  }

  // ---------- public ----------

  function command(
    ctx: SettingsTurnContext,
    text: string,
    addressed: boolean,
  ): SettingsOutcome | undefined {
    const cmd = parseSettingsCommand(text);
    if (!addressed) {
      // SAFETY §2.8 kill switch: "stop roasting" said to the room still works while roast mode is on.
      if (cmd === undefined || !groupNow(ctx).settings.roastMode) return undefined;
      if (cmd.kind === 'roast_mode' && !cmd.on && commandText(text) !== 'chill') {
        return roastMode(ctx, false, text);
      }
      if (
        cmd.kind === 'consent' &&
        cmd.flag === 'roast' &&
        !cmd.on &&
        cmd.subject.kind === 'self'
      ) {
        return consent(ctx, cmd);
      }
      return undefined;
    }
    if (cmd !== undefined) return dispatch(ctx, cmd, text);
    return roastRequest(ctx, text) ?? refusals(ctx, text) ?? ageClaim(ctx, text);
  }

  /**
   * T-505: a known minor's own age claim gets a code line, never the chat model
   * (which could say "got it, you're 18" in a family chat). Nothing changes; no
   * audit row, like the other refusals here. An adult's keeps today's path.
   */
  function ageClaim(ctx: SettingsTurnContext, text: string): SettingsOutcome | undefined {
    if (!safety.isMinor(ctx.me, ctx.now) || !isOwnAgeClaim(text)) return undefined;
    return say(ctx, T.AGE_CLAIM_TEXT, 'settings:age_claim');
  }

  function dispatch(
    ctx: SettingsTurnContext,
    cmd: SettingsCommand,
    text: string,
  ): SettingsOutcome | undefined {
    switch (cmd.kind) {
      case 'show': {
        const flags = readConsent(stores, ctx.me.memberId, ctx.group.groupId, ctx.now);
        return say(
          ctx,
          settingsText(groupNow(ctx), ctx.members, ctx.trip, ctx.lane, flags, ctx.now, importsOn),
          'settings:show',
        );
      }
      case 'roast_mode':
        return roastMode(ctx, cmd.on, text);
      case 'consent':
        return consent(ctx, cmd);
      case 'adults_confirmed':
        return adultsConfirmed(ctx);
      case 'split_style':
        return splitStyle(ctx, cmd.style);
      case 'budget':
        return tripBudget(ctx, cmd);
      case 'budget_unreadable':
        return say(ctx, T.UNREADABLE_BUDGET_TEXT, 'settings:budget:unreadable');
      case 'set':
        return setRequest(ctx, cmd.change);
      case 'set_unreadable':
        return say(
          ctx,
          cmd.setting === 'tripCurrency'
            ? T.UNREADABLE_CURRENCY_TEXT
            : cmd.setting === 'replyMode'
              ? T.UNREADABLE_REPLY_MODE_TEXT
              : cmd.offNotAllowed === true
                ? T.ONLY_TRIP_CAP_OFF_TEXT
                : T.UNREADABLE_CAP_TEXT,
          'settings:set:unreadable',
        );
    }
  }

  /**
   * The model's `request_settings_change` lands here, so a change the model
   * inferred takes the same road as a typed command: the same gates, the same
   * "yes to confirm?" for caps, currency and reply mode, the same audit.
   */
  function run(ctx: SettingsTurnContext, cmd: SettingsCommand): SettingsOutcome {
    return (
      dispatch(ctx, cmd, '') ??
      // Only "trav chill" with nothing to turn off, or a split style that is
      // already set, is undefined; '' never is "chill".
      (cmd.kind === 'split_style'
        ? say(ctx, T.ALREADY_SET_TEXT, 'settings:split_style:already')
        : say(ctx, T.ROAST_ALREADY_OFF_TEXT, 'settings:roast_off:already'))
    );
  }

  function pendingQuestion(
    groupId: string,
    memberId: MemberId,
  ): PendingSettingsQuestion | undefined {
    const p = pending.get(key(groupId, memberId));
    if (p === undefined) return undefined;
    if (parseIso(clock.now()) - parseIso(p.askedAt) > SETTINGS_CONFIRM_TTL_MS) {
      pending.delete(key(groupId, memberId));
      return undefined;
    }
    return {
      messageId: p.messageId,
      askedAt: p.askedAt,
      proposalsAtAsk: p.proposalsAtAsk,
      ...(p.kind === 'fold' ? { fold: true } : {}),
    };
  }

  function answer(
    ctx: SettingsTurnContext,
    intent: 'approve' | 'decline',
  ): SettingsOutcome | undefined {
    const k = key(ctx.group.groupId, ctx.me.memberId);
    const p = pending.get(k);
    if (p === undefined || pendingQuestion(ctx.group.groupId, ctx.me.memberId) === undefined)
      return undefined;
    pending.delete(k);
    if (intent === 'decline') {
      return say(
        ctx,
        p.kind === 'adults_then_roast'
          ? T.ROAST_AGE_DECLINED_TEXT
          : p.kind === 'fold'
            ? T.FOLD_DECLINED_TEXT
            : T.CONFIRM_DECLINED_TEXT,
        p.kind === 'fold' ? 'settings:split_style:settle_first' : 'settings:declined',
      );
    }
    if (p.kind === 'change') return applyChange(ctx, p.change);
    if (p.kind === 'fold') {
      // Re-checked at the answer: the trip or the role may have moved since.
      const trip = tripNow(ctx);
      if (trip === undefined || trip.tripId !== p.tripId)
        return say(ctx, T.NO_TRIP_TEXT, 'settings:split_style:no_trip');
      if (ledger.isFamilyPot(trip))
        return say(ctx, T.ALREADY_ONE_POT_TEXT, 'settings:split_style:already');
      if (!isLead(ctx.me)) return say(ctx, T.LEAD_ONLY_TEXT, 'settings:split_style:not_lead');
      return switchStyle(ctx, trip, 'family', true);
    }
    // "everyone's 18+?" → yes: confirm ages, then the roast mode the lead asked for.
    if (familyOrMinor(ctx))
      return say(
        ctx,
        T.roastFamilyText(safety.groupHasMinor(ctx.members, ctx.now)),
        'settings:roast_on:minor',
      );
    if (cautionOn(ctx)) return say(ctx, T.ROAST_HINT_TEXT, 'settings:roast_on:hint'); // T-304
    if (!isLead(ctx.me)) return say(ctx, T.ROAST_LEAD_ONLY_TEXT, 'settings:roast_on:not_lead');
    // T-170: someone new arrived between the question and the "yes".
    if (ctx.members.some(isOnboardingPending))
      return say(ctx, T.ROAST_ON_NEWCOMER_TEXT, 'settings:roast_on:newcomer');
    if (!groupNow(ctx).settings.allAdultsConfirmed) writeSetting(ctx, 'allAdultsConfirmed', true);
    if (!groupNow(ctx).settings.roastMode) writeSetting(ctx, 'roastMode', true);
    return say(ctx, T.ROAST_ON_TEXT, 'settings:roast_on');
  }

  return { pendingQuestion, answer, command, run };
}
