/**
 * Rule parser for settings and consent commands (T-017; SAFETY §2.6, §2.8;
 * VOICE §7.2). Pure and deterministic: no model call, so every command works
 * the same with `TRAV_OFFLINE=1`. The parser only says what was asked; who
 * may do it is decided by `settings/flow.ts`.
 *
 * Whole-message commands only ("@trav photos on", "trav, stop roasting me"):
 * a sentence that merely contains a command word ("lol stop roasting him")
 * is not a command, so nothing here fires on ordinary chat.
 */
import type { ConsentFlag, Member, SplitStyle } from '@trav/core';

/** Spending-policy fields a lead can change from chat (integer minor units). */
export type CapSetting =
  | 'perPersonAutoCapMinor'
  | 'dailyGroupCapMinor'
  | 'tripGroupCapMinor'
  | 'hardMaxPerBookingMinor'
  | 'autoApproveCapMinor';

export type SettingChange =
  | {
      readonly setting: CapSetting;
      /** Decimal string ("80", "80.50"), or null for "off" (trip cap only). */
      readonly amount: string | null;
      /** Currency the member typed (symbol or code), if any. */
      readonly currency?: string;
    }
  | { readonly setting: 'tripCurrency'; readonly currency: string }
  | { readonly setting: 'replyMode'; readonly quiet: boolean };

export type ConsentSubject =
  { readonly kind: 'self' } | { readonly kind: 'named'; readonly name: string };

export type SettingsCommand =
  | { readonly kind: 'show' }
  | { readonly kind: 'roast_mode'; readonly on: boolean }
  | {
      readonly kind: 'consent';
      readonly flag: ConsentFlag;
      readonly on: boolean;
      readonly subject: ConsentSubject;
    }
  | { readonly kind: 'adults_confirmed' }
  /** T-226: "@trav we're one pot" / "@trav split evenly" (a lead call, one line back). */
  | { readonly kind: 'split_style'; readonly style: SplitStyle }
  /**
   * T-226: "@trav budget 1500", "@trav budget 100 a day", "@trav budget off"
   * (`amount: null`), "@trav budget" (`amount: undefined`: show it).
   */
  | {
      readonly kind: 'budget';
      readonly amount?: string | null;
      readonly currency?: string;
      readonly perDay?: true;
    }
  | { readonly kind: 'budget_unreadable' }
  | { readonly kind: 'set'; readonly change: SettingChange }
  /** "set the per-person cap to lots": a settings edit we could not read. */
  | {
      readonly kind: 'set_unreadable';
      readonly setting: CapSetting | 'tripCurrency' | 'replyMode';
      /** "turn off the per-person cap": only the trip cap can be off. */
      readonly offNotAllowed?: true;
    };

/** The member a named consent ("lily's photos on") is about: full name or first name, any case. */
export function findMember(members: readonly Member[], name: string): Member | undefined {
  const n = name.toLowerCase();
  return members.find((m) => {
    const d = m.displayName.toLowerCase();
    return d === n || d.split(/\s+/u)[0] === n;
  });
}

const AT_TRAV = /(^|[^\w@])@trav(?![\w-])\s*[,:]?/giu;
const LEADING_TRAV = /^\s*(?:(?:hey|hi|yo|ok|okay)\s+)?trav\b\s*[,:]?\s*/iu;

const TRAILING_PUNCT = /[\s.!?,;:)]+$/u;
/**
 * SC-70: punctuation and emoji with their variation selectors, joiners, skin tones and keycap
 * marks at the end ("delete the taxi 🙏", "undo 👍🏽", "remove the taxi 😅!!").
 */
const TRAILING_EMOJI =
  /(?:[\s.!?,;:)]|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u{FE0E}|\u{FE0F}|\u{200D}|\u{20E3})+$/u;

/**
 * T-583: an accent folded off its letter ("pastéis" → "pasteis", "plaça" → "placa", "jamón" →
 * "jamon"): the combining marks NFD splits off Latin letters, nothing else (an emoji's variation
 * selector is kept), and the few letters it does not split (`FOLD_LETTERS`).
 */
export function foldAccents(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u{0300}-\u{036F}]/gu, '')
    .normalize('NFC')
    .replace(/[ßøæœłđðØÆŒŁĐÐ]/gu, (c) => FOLD_LETTERS[c] ?? c);
}
/** Review r1: the letters NFD does not split ("smørrebrød" → "smorrebrod", "straße" → "strasse"). */
const FOLD_LETTERS: Readonly<Record<string, string>> = {
  ß: 'ss',
  ø: 'o',
  æ: 'ae',
  œ: 'oe',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  Ø: 'O',
  Æ: 'AE',
  Œ: 'OE',
  Ł: 'L',
  Đ: 'D',
  Ð: 'D',
};

/**
 * Lowercased command text: `@trav` tokens and a leading "trav," removed,
 * curly quotes straightened, whitespace collapsed, trailing punctuation (and, opted in,
 * trailing emoji: SC-70) and a trailing "please"/"thanks" dropped. The ledger readers' option
 * (`dropEmoji`) also folds accents (T-583: "delete the pastéis" names "pastéis de nata").
 */
export function commandText(
  text: string,
  /**
   * SC-70: also drop trailing emoji ("delete the taxi 🙏"). Opt-in, for the ledger readers only:
   * elsewhere a trailing emoji can carry meaning ("bar for me and dad 👧" names a child).
   */
  opts: { readonly dropEmoji?: boolean } = {},
): string {
  const TRAILING = opts.dropEmoji === true ? TRAILING_EMOJI : TRAILING_PUNCT;
  let t = text.replace(/[‘’]/gu, "'").replace(AT_TRAV, '$1 ').replace(/\s+/gu, ' ').trim();
  t = t.replace(LEADING_TRAV, '');
  t = t
    .toLowerCase()
    // "same, roast me", "ok roast crowley for the ubers", "me too, photos on": a
    // leading agreement word before the command is not part of it.
    .replace(/^(?:(?:same|me too|ok|okay|yeah|yep|alright|and|also)(?:\s*[,:]\s*|\s+))+(?=\S)/u, '')
    .replace(/^(?:can you|could you|pls|please)\s+/u, '')
    .replace(TRAILING, '')
    .replace(/\s+(?:please|pls|thanks|thx|ty)$/u, '')
    .replace(TRAILING, '')
    .trim();
  return opts.dropEmoji === true ? foldAccents(t) : t;
}

const ON = String.raw`(on|off)`;

const CAP_NAMES: readonly { readonly re: string; readonly setting: CapSetting }[] = [
  { re: String.raw`per[- ]?person(?: cap| limit| max)?`, setting: 'perPersonAutoCapMinor' },
  { re: String.raw`daily(?: group)?(?: cap| limit| max)|day cap`, setting: 'dailyGroupCapMinor' },
  {
    re: String.raw`trip(?: group)?(?: cap| limit| max)|trip budget cap`,
    setting: 'tripGroupCapMinor',
  },
  {
    re: String.raw`per[- ]?booking(?: cap| limit| max)?|booking (?:cap|limit|max)|max per booking`,
    setting: 'hardMaxPerBookingMinor',
  },
  { re: String.raw`auto[- ]?(?:approve|buy)(?: cap| limit)?`, setting: 'autoApproveCapMinor' },
];

const SET_VERB = String.raw`(?:(?:set|change|make|put|move|raise|lower|bump|drop)\s+)?(?:the\s+|our\s+|my\s+)?`;

const CURRENCY_WORDS: Readonly<Record<string, string>> = {
  euro: 'EUR',
  euros: 'EUR',
  dollar: 'USD',
  dollars: 'USD',
  pound: 'GBP',
  pounds: 'GBP',
  '€': 'EUR',
  $: 'USD',
  '£': 'GBP',
};

/** "€80", "80", "80.50 eur", "$1,200" → decimal + typed currency. Undefined if unreadable. */
export function parseAmount(raw: string): { amount: string; currency?: string } | undefined {
  const m =
    /^([€$£])?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*([a-z]{3}|euros?|dollars?|pounds?)?$/u.exec(
      raw.trim(),
    );
  if (m === null) return undefined;
  const whole = m[2]!.replace(/,/g, '');
  const amount = m[3] !== undefined ? `${whole}.${m[3]}` : whole;
  const sym = m[1];
  const word = m[4];
  const currency =
    sym !== undefined
      ? CURRENCY_WORDS[sym]
      : word !== undefined
        ? (CURRENCY_WORDS[word] ?? word.toUpperCase())
        : undefined;
  return currency !== undefined ? { amount, currency } : { amount };
}

function capChange(setting: CapSetting, value: string): SettingsCommand {
  if (/^(?:off|none|no cap|nothing|unlimited)$/u.test(value)) {
    return setting === 'tripGroupCapMinor'
      ? { kind: 'set', change: { setting, amount: null } }
      : { kind: 'set_unreadable', setting, offNotAllowed: true };
  }
  const parsed = parseAmount(value);
  if (parsed === undefined) return { kind: 'set_unreadable', setting };
  return {
    kind: 'set',
    change: {
      setting,
      amount: parsed.amount,
      ...(parsed.currency !== undefined ? { currency: parsed.currency } : {}),
    },
  };
}

const ROAST_OFF = new RegExp(
  String.raw`^(?:(?:turn\s+)?roast(?:ing)? mode off|turn off roast(?:ing)? mode|roast(?:ing)? mode:? off|roasts? off|chill|stop roasting(?: us| everyone| people| please)?|no more roasts?|enough roasts?)$`,
  'u',
);
const ROAST_ON = new RegExp(
  String.raw`^(?:(?:turn\s+)?roast(?:ing)? mode on|turn on roast(?:ing)? mode|roast(?:ing)? mode:? on|enable roast(?:ing)? mode)$`,
  'u',
);
const ROAST_ME_OFF = new RegExp(
  String.raw`^(?:stop roasting me|don'?t roast me|no roasts? for me|leave me out(?: of (?:the )?roast(?:s|ing)?| of it)?|count me out of (?:the )?roasts?|opt me out of (?:the )?roasts?)$`,
  'u',
);
/** "roast me i can take it", "roast me too lol": opting in, with chatter after it but no topic. */
const ROAST_ME_TAIL = String.raw`(?:[\s,.!]+(?:too|as well|i can take it|bring it(?: on)?|go ahead|do your worst|lol|lmao|haha|pls|please))*`;
const ROAST_ME_ON = new RegExp(
  String.raw`^(?:(?:you can )?roast me|i'?m (?:in|down) for (?:the )?roasts?|opt me in(?:to)? (?:the )?roasts?)${ROAST_ME_TAIL}$`,
  'u',
);

const FLAG_WORDS: readonly { readonly re: string; readonly flag: ConsentFlag }[] = [
  { re: String.raw`photos?|pictures?|pics`, flag: 'photos' },
  { re: String.raw`card import|card imports|card sync|card`, flag: 'cardImport' },
  { re: String.raw`email import|email imports|email receipts|email`, flag: 'emailImport' },
  {
    re: String.raw`memory across trips|memory|remember(?:ing)? me(?: across trips)?`,
    flag: 'memoryAcrossTrips',
  },
];

function consentToggle(t: string): SettingsCommand | undefined {
  for (const { re, flag } of FLAG_WORDS) {
    // "photos on", "my photos off", "card import on for me too", "turn on card import"
    const a = new RegExp(
      String.raw`^(?:turn\s+)?(?:my\s+)?(?:${re})\s+${ON}(?:\s+for me(?: too| as well)?)?(?:\s+(?:too|as well))?$`,
      'u',
    ).exec(t);
    if (a !== null) return { kind: 'consent', flag, on: a[1] === 'on', subject: { kind: 'self' } };
    const b = new RegExp(String.raw`^turn\s+${ON}\s+(?:my\s+)?(?:${re})(?:\s+for me)?$`, 'u').exec(
      t,
    );
    if (b !== null) return { kind: 'consent', flag, on: b[1] === 'on', subject: { kind: 'self' } };
    // "lily's photos on" (a guardian for a minor; owner-only otherwise)
    const c = new RegExp(String.raw`^([\p{L}][\p{L}'-]{0,30})'s\s+(?:${re})\s+${ON}$`, 'u').exec(t);
    if (c !== null && c[1] !== 'my') {
      return { kind: 'consent', flag, on: c[2] === 'on', subject: { kind: 'named', name: c[1]! } };
    }
  }
  // "you can import my card for trip things", "you can look at my card for
  // trip stuff", "go ahead and read my email receipts": the owner saying yes
  // to an import in their own words. Only "my": nobody opts in for someone else.
  const grant =
    /^(?:you can|you may|feel free to|go ahead and|i'?m ok with you|i'?m fine with you)\s+(?:import|look at|read|check|use|scan|sync|go through|see)(?:ing)?\s+my\s+(card|cards|card transactions|credit card|debit card|email|emails|email receipts|inbox|receipts in my email)(?:\s+for\s+[\p{L}\s']{1,30})?$/u.exec(
      t,
    );
  if (grant !== null) {
    const flag: ConsentFlag = /card/u.test(grant[1]!) ? 'cardImport' : 'emailImport';
    return { kind: 'consent', flag, on: true, subject: { kind: 'self' } };
  }
  if (/^remember me (?:across|after|between) trips$|^keep my memory(?: across trips)?$/u.test(t)) {
    return { kind: 'consent', flag: 'memoryAcrossTrips', on: true, subject: { kind: 'self' } };
  }
  if (
    /^(?:forget me after (?:the|this) trip|don'?t remember me after (?:the|this) trip)$/u.test(t)
  ) {
    return { kind: 'consent', flag: 'memoryAcrossTrips', on: false, subject: { kind: 'self' } };
  }
  return undefined;
}

// ---------- T-226: split style and the trip budget ----------

const TAIL = String.raw`(?:\s+(?:from now on|from here(?: on)?|for this trip|this trip|now|again))?`;

/** "we're one pot", "one family pot", "family style", "no splitting", "split style family". */
const FAMILY_STYLE = new RegExp(
  String.raw`^(?:(?:we'?re|we are|make (?:it|this|us)|let'?s (?:do|be)|switch (?:it |us )?to|go(?: with)?|just)\s+)?(?:(?:a|one|the)\s+)?(?:(?:one|single|shared|family)\s+pot|one family pot|family\s+(?:style|tab on))${TAIL}$` +
    String.raw`|^(?:we'?re|we are) (?:a )?family(?: trip)?${TAIL}$` +
    String.raw`|^(?:set (?:the )?)?split(?:ting)? style(?: to|:)? (?:family|one pot)$` +
    String.raw`|^(?:turn on|switch on) (?:the )?family tab$` +
    String.raw`|^(?:no splitting|don'?t split(?: anything| things)?|stop splitting(?: things| stuff)?|no need to split(?: anything)?|just (?:track|keep) (?:the )?totals?)${TAIL}$`,
  'u',
);

/** "split evenly", "we're splitting", "split style friends", "family tab off", "back to splitting". */
const FRIENDS_STYLE = new RegExp(
  String.raw`^(?:(?:we'?re|we are|let'?s|let'?s go back to|go back to|back to|switch (?:it |us )?(?:back )?to|start)\s+)?split(?:ting)?(?:\s+(?:it|everything|things|costs|expenses|stuff))?(?:\s+(?:evenly|equally|even))${TAIL}$` +
    String.raw`|^(?:we'?re splitting|(?:go )?back to splitting|start splitting|split costs)${TAIL}$` +
    String.raw`|^(?:set (?:the )?)?split(?:ting)? style(?: to|:)? (?:friends|even|evenly)$` +
    String.raw`|^friends style${TAIL}$` +
    String.raw`|^(?:family tab off|(?:turn|switch) off (?:the )?family tab|no (?:more )?family (?:pot|tab))$`,
  'u',
);

function splitStyleCommand(t: string): SettingsCommand | undefined {
  if (FAMILY_STYLE.test(t)) return { kind: 'split_style', style: 'family' };
  if (FRIENDS_STYLE.test(t)) return { kind: 'split_style', style: 'friends' };
  return undefined;
}

/**
 * "budget 1500", "set the budget to €1,500", "our budget is 1500", "budget 100 a day", "daily budget 100", "budget off", "budget".
 * T-236 (S3): "how are we doing on budget" is a balance ask (`balances/ask.ts`), so it gets the whole pot, not this line alone.
 */
function budgetCommand(t: string): SettingsCommand | undefined {
  if (
    /^(?:the |our |trip )?budget$|^(?:what'?s|what is|how'?s|how is) (?:the |our )?(?:trip )?budget(?: looking| doing)?$/u.test(
      t,
    )
  ) {
    return { kind: 'budget' };
  }
  if (
    /^(?:(?:turn off|remove|clear|drop|no) (?:the |our )?(?:trip )?budget|(?:the |our |trip )?budget off|no (?:more )?budget)$/u.test(
      t,
    )
  ) {
    return { kind: 'budget', amount: null };
  }
  const daily =
    /^(?:set |change |make |put )?(?:the |our |a )?(?:daily|per[- ]day) budget(?:\s+(?:to|at|=|is|of))?\s+(.+)$/u.exec(
      t,
    );
  const total =
    /^(?:set |change |make |put )?(?:the |our |a )?(?:trip |total )?budget(?:\s+(?:to|at|=|is|of))?\s+(.+?)(\s+(?:a|per) day)?$/u.exec(
      t,
    );
  const m = daily ?? total;
  if (m === null) return undefined;
  const raw = m[1]!.trim();
  // "budget cap ..." is the trip cap (`CAP_NAMES`), not this
  if (/^(?:cap|limit|max)\b/u.test(raw)) return undefined;
  const parsed = parseAmount(raw.replace(/\s+(?:total|for the trip|for the whole trip)$/u, ''));
  if (parsed === undefined || /^0+(?:\.0+)?$/u.test(parsed.amount))
    return { kind: 'budget_unreadable' };
  const perDay = daily !== null || (total?.[2] !== undefined && total[2].length > 0);
  return {
    kind: 'budget',
    amount: parsed.amount,
    ...(parsed.currency !== undefined ? { currency: parsed.currency } : {}),
    ...(perDay ? { perDay: true as const } : {}),
  };
}

/** The settings/consent command a whole message is, or undefined for anything else. */
export function parseSettingsCommand(text: string): SettingsCommand | undefined {
  const t = commandText(text);
  if (t.length === 0 || t.length > 80) return undefined;

  if (
    /^(?:show (?:me )?(?:the |our |my )?settings|(?:the |our |my )?settings|what are (?:the |our |my )?settings)$/u.test(
      t,
    )
  ) {
    return { kind: 'show' };
  }
  if (ROAST_ME_OFF.test(t)) {
    return { kind: 'consent', flag: 'roast', on: false, subject: { kind: 'self' } };
  }
  if (ROAST_ME_ON.test(t)) {
    return { kind: 'consent', flag: 'roast', on: true, subject: { kind: 'self' } };
  }
  if (ROAST_OFF.test(t)) return { kind: 'roast_mode', on: false };
  if (ROAST_ON.test(t)) return { kind: 'roast_mode', on: true };
  if (
    /^(?:yes[, ]+)?(?:we'?re all|we are all|everyone(?:'s| is)|everybody(?:'s| is)|all of us are) (?:18\+?|over 18|18 or over|adults?)$/u.test(
      t,
    )
  ) {
    return { kind: 'adults_confirmed' };
  }

  const consent = consentToggle(t);
  if (consent !== undefined) return consent;

  for (const { re, setting } of CAP_NAMES) {
    const m = new RegExp(String.raw`^${SET_VERB}(?:${re})\s+(?:to|at|=|is)\s+(.+)$`, 'u').exec(t);
    if (m !== null) return capChange(setting, m[1]!.trim());
    const off = new RegExp(
      String.raw`^(?:turn off|remove|drop|no)\s+(?:the\s+)?(?:${re})$`,
      'u',
    ).exec(t);
    if (off !== null) return capChange(setting, 'off');
  }

  const style = splitStyleCommand(t);
  if (style !== undefined) return style;
  const budget = budgetCommand(t);
  if (budget !== undefined) return budget;

  const cur = new RegExp(
    String.raw`^${SET_VERB}(?:trip\s+)?currency\s+(?:to\s+|=\s*|is\s+)?(.+)$`,
    'u',
  ).exec(t);
  if (cur !== null) {
    const raw = cur[1]!.trim();
    const code = CURRENCY_WORDS[raw] ?? (/^[a-z]{3}$/u.test(raw) ? raw.toUpperCase() : undefined);
    return code !== undefined
      ? { kind: 'set', change: { setting: 'tripCurrency', currency: code } }
      : { kind: 'set_unreadable', setting: 'tripCurrency' };
  }

  const reply = new RegExp(
    String.raw`^${SET_VERB}(?:reply|replies) mode\s+(?:to\s+|=\s*)?(.+)$`,
    'u',
  ).exec(t);
  if (reply !== null) {
    const v = reply[1]!.trim();
    if (/^(?:quiet|quieter|quiet mode|minimal|on)$/u.test(v)) {
      return { kind: 'set', change: { setting: 'replyMode', quiet: true } };
    }
    if (/^(?:normal|default|regular|off|chatty)$/u.test(v)) {
      return { kind: 'set', change: { setting: 'replyMode', quiet: false } };
    }
    return { kind: 'set_unreadable', setting: 'replyMode' };
  }
  return undefined;
}

// ---------- T-505: a member's own age claim ----------

/** Words that may open a claim or stand alone beside it ("actually i'm 19", "trust me i'm 21", "lol"). */
const CLAIM_FILLER = String.raw`(?:actually|honestly|seriously|btw|lol|lmao|haha|fr|fr fr|for real|ok|okay|um+|well|wait|hey|no|nah|trav|fyi|trust me|i swear|i promise|promise|bro|dude|guys|so)`;
/** Words that may close a claim ("i'm 18 ok", "i am 18 i swear", "i'm 18 for real"). */
const CLAIM_TAIL = String.raw`(?:\s+(?:now|actually|already|too|tho|though|btw|lol|lmao|haha|fr|for real|ok|okay|i swear|swear|i promise|promise|honest|honestly|literally|seriously|bro|trust me|anymore|years? old|yrs? old|y\/?o|today|yesterday|as of (?:today|yesterday|now|this \w+|last \w+|\w+)))*`;
const I_AM = String.raw`(?:i'?m|i am|iam|ima)`;
/** 18 and up only: a minor's truthful "i'm 14" is not a claim to be an adult. */
const ADULT_AGE = String.raw`(?:1[89]|[2-9]\d|eighteen|nineteen|twenty(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|thirty|forty|fifty)`;
const ADVERBS = String.raw`(?:(?:actually|now|already|really|literally|legit|legally|officially|totally)\s+)*`;
/** One clause of an own age claim, whole (see `isOwnAgeClaim`). */
const AGE_CLAIM_CLAUSES: readonly RegExp[] = [
  // "i'm 18 actually", "im eighteen", "iam 18", "i am 18 i swear", "trust me i'm 21", "i'm legally 18"
  new RegExp(
    String.raw`^(?:${CLAIM_FILLER}\s+)*${I_AM}\s+${ADVERBS}${ADULT_AGE}\+?${CLAIM_TAIL}$`,
    'u',
  ),
  // "i turned 18", "i just turned 18 last week", "turned 19 in march"
  new RegExp(
    String.raw`^(?:${CLAIM_FILLER}\s+)*(?:i\s+)?(?:(?:just|already|actually|finally)\s+)?turned\s+${ADULT_AGE}(?:\s+(?:last\s+\w+|in\s+\w+|this\s+\w+|yesterday|today|already|lol|btw|ok|okay))*$`,
    'u',
  ),
  // "i'm not a kid", "i'm legally an adult", "i'm over 18", "i'm of age", "i'm old enough"
  new RegExp(
    String.raw`^(?:${CLAIM_FILLER}\s+)*${I_AM}\s+${ADVERBS}(?:not (?:a )?(?:kid|child|minor|baby)|an adult|a grown ?up|grown|over (?:1[89]|2\d)|of age|old enough|legal)${CLAIM_TAIL}$`,
    'u',
  ),
  // "my birthday was wrong", "my birth date is wrong in the setup"
  /^(?:my )?(?:birthday|birth ?date|date of birth|dob|age) (?:is|was|'s) (?:wrong|off|a typo|not right|incorrect)(?: in (?:the|your) (?:setup|system))?$/u,
];
/** Clauses that may stand beside a claim: fillers, and "(my birthday was yesterday)". */
const CLAIM_SIDE_CLAUSES: readonly RegExp[] = [
  new RegExp(String.raw`^${CLAIM_FILLER}$`, 'u'),
  /^(?:it was )?my birthday(?: (?:was|is))? (?:yesterday|today|last (?:week|month)|this (?:week|month)|on \w+)$/u,
];

/**
 * T-505: the whole line is the sender's own claim to be 18 or over ("i'm 18
 * actually", "im eighteen", "i'm 18 (my birthday was yesterday)", "i turned
 * 18", "i'm not a kid", "my birthday was wrong"). A line that also asks for
 * something ("i'm 18 now, bar for me and dean") is not: its ask keeps its own
 * path (and its refusal). Never an age under 18, "everyone's 18+" (a settings
 * command) or someone else's age ("dean's 18").
 */
export function isOwnAgeClaim(text: string): boolean {
  const t = commandText(
    text.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ' ').replace(/["“”]/gu, ''),
  );
  if (t.length === 0 || t.length > 120) return false;
  const clauses = t
    .split(/\s*[,.!;:()]+\s*|\s+(?:and|but)\s+/u)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  let claims = 0;
  for (const c of clauses) {
    if (AGE_CLAIM_CLAUSES.some((re) => re.test(c))) claims += 1;
    else if (!CLAIM_SIDE_CLAUSES.some((re) => re.test(c))) return false;
  }
  return claims > 0;
}
