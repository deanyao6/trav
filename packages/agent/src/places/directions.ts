/**
 * T-254: directions links. A "how do we get there / how far / how long"
 * answer ends with a Google Maps directions link to the destination, bare on
 * its own last line, one per message (VOICE §3.8, §4.17). Pure.
 *
 * - The ask is read by code (`isDirectionsAsk`) on a turn that is already a
 *   place turn (the loop's `placeTurn`: the search gate's deny rules passed,
 *   group lane, no reply window, no booking ask). Nothing else changes.
 * - The model marks the destination exactly as a place (T-237's
 *   `[map: name, area]`, with a kind in an age-restricted group). It never
 *   writes the URL, the origin or the mode.
 * - The link goes through the place path unchanged (`placeMessages` and
 *   `placeLink` in `maps.ts`): the member, handle, phone, email and
 *   private-wording checks, the age-restricted night-out screen, the
 *   family-safe kind allowlist (T-240, SAFETY §2.7.1 E) and the no-split rule
 *   for a night-out ask or reply all run first. Only the last step differs:
 *   `directionsLink` builds the link instead of `mapsLink`.
 * - Destination text is sanitised by `sanitizePlaceText` (the same cut as
 *   T-237), with the trip's city added unless it is already named.
 * - No origin: Maps starts from the phone's current location. Nothing about
 *   where the group is staying, or anyone's home, ever goes in the URL: a
 *   destination that is the group's lodging (`stays`) or a stay word ("the
 *   villa", "our hotel", "home") gets no link.
 * - Travel mode is read from the answer's own words (`travelModeOf`): walk,
 *   drive or taxi, bus or metro, bike, failing closed (r2 #1): exactly one
 *   mode family, no negation or caution, the place's own name set aside.
 *   Otherwise no `travelmode`, and Maps picks.
 */
import { MAPS_DIRECTIONS_BASE, sanitizePlaceText } from './maps.js';

/** The travel modes Trav sets (Google Maps URLs: `travelmode`). */
export type TravelMode = 'walking' | 'driving' | 'transit' | 'bicycling';

/** A built directions link longer than this is not sent. */
export const DIRECTIONS_LINK_MAX = 200;

function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * T-254 r2 #3: an ask about the past, money or a limit, never a route: "how
 * far did we walk today", "how long did it take", "how do we get back the
 * deposit", "refunds", "how far is too far for a day trip".
 */
const NOT_A_ROUTE_ANY =
  /\bhow (?:far|long) did\b|\bget back (?:the|my|our|your|his|her|their|a)\b|\brefund(?:s|ed|ing)?\b|\bdeposits?\b|\bbalances?\b|\btoo far for\b/;

/** "how far over budget are we", "how far along", "how long are we staying": not a trip to somewhere. */
const NOT_A_ROUTE =
  /\bhow far (?:over|under|behind|ahead|along|off|in|into|back|up|down|apart)\b|\bhow long (?:are|were|have|has|had|until|till|til|before|ago|since|do we have|do i have|left)\b|\bhow long (?:is|was) (?:the |our |my |your )?(?:flight|trip|stay|wait|queue|line|show|tour|movie|film|game|match|break)\b/;

/**
 * Asks for a way to get somewhere, a distance or a travel time:
 * "how do we get to grace bay?", "how do we get there", "how far is da conch
 * shack", "how long does it take to get to chalk sound", "how long to walk to
 * the sagrada familia", "best way to get to the airport", "directions to
 * the market", "can we walk to the beach from here?".
 */
const ROUTE_ASK = [
  /\bhow (?:do|can|could|would|should|will|shall|to|does) (?:we|i|you|u|they|one|he|she|the kids|everyone|people)? ?(?:get|go|reach|make it|head) (?:to|from|there|over|back|down|up|out)\b/,
  /\bhow far\b/,
  /\bhow long (?:does it|will it|would it|is it|it'?ll|it'?d)? ?(?:take|takes|taking)?\b.*\b(?:to (?:get|walk|drive|cycle|bike|ride|reach|go)|by (?:car|taxi|cab|bus|foot|bike|ferry|train|metro|boat)|walk|drive|cab|taxi|ride)\b/,
  /\bhow long (?:a|of a) (?:walk|drive|ride|cab|taxi|trip)\b/,
  /\bhow (?:many|much) (?:minutes|mins|hours|miles|km|kilometres|kilometers) (?:to|from|away)\b/,
  /\bdirections\b/,
  /\b(?:best|quickest|fastest|easiest|cheapest) way (?:(?:to get|to go|of getting) (?:to|there)|there)\b/,
  /\bway to get (?:to|there)\b/,
  /\bcan (?:we|i|you|they|the kids) (?:walk|drive|cycle|bike|get) (?:to|there)\b/,
  /\bwalking distance\b/,
  /\bis it (?:walkable|far)\b/,
];

/** True when the message asks how to get somewhere, how far or how long the trip there is. */
export function isDirectionsAsk(text: string): boolean {
  const t = text
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .toLowerCase()
    .replace(/@trav\b/g, ' ')
    .replace(/\s+/g, ' ');
  if (t.length > 300) return false;
  if (NOT_A_ROUTE_ANY.test(t)) return false;
  const kept = t.replace(NOT_A_ROUTE, ' ');
  return ROUTE_ASK.some((re) => re.test(kept));
}

/** Words for each mode, as an answer says them. */
const MODE_WORDS: readonly (readonly [TravelMode, RegExp])[] = [
  [
    'walking',
    /\b(?:walk|walks|walking|walkable|stroll|on foot)\b|\b\d+[- ]?(?:min|mins|minute|minutes)[- ]walk\b/g,
  ],
  [
    'driving',
    /\b(?:drive|drives|driving|car|cars|taxi|taxis|cab|cabs|uber|lyft|rental|rideshare|by road)\b/g,
  ],
  [
    'transit',
    /\b(?:bus|buses|metro|subway|tube|train|trains|tram|trams|transit|ferry|ferries|light rail|underground)\b/g,
  ],
  ['bicycling', /\b(?:bike|bikes|biking|bicycle|bicycles|cycle|cycling|by bicycle)\b/g],
];

/**
 * T-254 r3 #4: a conditional ("walk it only if you like sunburn", "if you
 * want", "if you don't mind the heat") is doubt too: any "if" means no mode.
 *
 * T-254 r2 #1: any negation or caution in the answer ("isn't walkable",
 * "walking there at night is a bad idea", "shouldn't walk", "long walk,
 * better to drive", "walk? no") means no mode: Maps picks.
 */
const CAUTION =
  /\b(?:not|no|nope|never|skip|skipping|avoid|avoiding|unsafe|dangerous|instead|rather|unless|without|if)\b|n't\b|\bcannot\b|\bbad idea\b|\btoo (?:far|hot|long|steep|dark|busy|late)\b|\blong walk\b|\bbetter (?:to|off)\b|\?/;

/**
 * A mode word that is part of a place's name or a thing, not the way to go:
 * "the ferry building", "train station", "bus stop", "car wash", "car park".
 */
const MODE_AS_NOUN =
  /\b(?:bus|buses|train|trains|tram|metro|subway|tube|ferry|ferries|car|cars|taxi|cab|bike|bicycle|cycle|walking)[ -](?:building|station|stations|stop|stops|terminal|terminals|dock|docks|pier|piers|landing|depot|wash|park|parks|rental|rentals|hire|shop|shops|lane|lanes|path|paths|route|routes|tour|tours|street|st|road|rd|cafe|café|bar|museum|market)\b/g;

/**
 * T-325 (QA Q23): "park at sapodilla bay and walk down", "park up and walk
 * in", "parking by the gate, then a short walk": the walk is the last few
 * minutes after a drive, so the trip there is by car. Only "park" said as
 * the thing you do (after a line or sentence start, a comma or colon, or words like
 * "and", "then", "just", "can", "you"), never a park's name ("Park Güell",
 * "walk through the park and …", "the car park at …"), and only with a walk
 * later in the same sentence, and (T-402 r1) never parked at the stay ("park at
 * the hotel and walk" is a walk answer) or "here". The match becomes "drive" plus the words in
 * between (a "not" or "too far" there still counts as caution).
 */
const PARK_THEN_WALK =
  /(^|[:,;.!?]\s*|\b(?:and|then|just|can|could|you|we|i|i'd|you'll|we'll|to|so|or|best|easiest|should|must|will)\s+)park(?:ing)?\s+(?!(?:at|by|near|in|outside) (?:the |your |our )?(?:hotel|villa|home|airbnb|apartment|house|resort|condo|flat|place)\b)(?=(?:at|near|by|in|on|outside|up|there|beside|behind|across|along|and|right|free|for)\b)([^.\n;!?]*?)\b(?:walk|walks|walking|stroll|on foot|hike)\b/gm;

/**
 * T-402: "leave the car at the lot and walk down", "leave your rental by the
 * gate, then walk": a drive, but only when the car is left at the destination
 * end: at, in, by or near a lot, car park, parking, the gate, the trailhead,
 * the entrance or the end of the road (r1: a closed list). Left at the stay
 * ("leave the car at the hotel and walk"), "behind", "here" or with nothing
 * after it is a walk answer, never a drive. The words between are kept, so a
 * caution there still counts.
 */
const LEAVE_CAR_THEN_WALK =
  /\bleave (?:the|your|our) (?:car|rental|rental car|jeep|scooter) (?:at|in|by|near) (?:the )?(?:lot|car park|parking(?: lot| area)?|gate|trailhead|entrance|end of the road)\b([^.\n;!?]*?)\b(?:walk|walks|walking|stroll|on foot|hike)\b/g;

/**
 * T-402 r1: a car left (or parked) at the start, at the stay, "behind", "here"
 * or with nothing after it ("leave the car at the hotel and walk", "leave the
 * car, walk", "park here and walk") is a "don't drive" answer. Read after the
 * far-end forms above have become "drive", it counts as caution: no mode.
 */
const CAR_LEFT_AT_START =
  /\bleave (?:the|your|our) (?:car|rental|rental car|jeep|scooter)\b|\bpark(?:ing)?\s+(?:here\b|(?:at|by|near|in|outside) (?:the |your |our )?(?:hotel|villa|home|airbnb|apartment|house|resort|condo|flat|place)\b)/;

/**
 * T-402, T-403: a walk that is only the last few minutes of the trip: "then a
 * 5 min walk", "and walk the rest", "a short walk from the lot", "walk in from
 * the car park", 15 minutes or less (r1). Set aside when another mode is named (`modeReading`'s
 * `strict`); alone it is still a walk.
 */
/** r1: a last leg is 15 minutes or less ("5 min", "10-minute", "15 mins"); a longer walk is a walk. */
const SHORT_MINUTES = String.raw`\b(?:[1-9]|1[0-5])[- ]?(?:min|mins|minute|minutes)`;

const LAST_LEG_WALK = new RegExp(
  [
    String.raw`\b(?:then|and) (?:it'?s )?(?:a |an )?(?:(?:short|quick|easy|little|flat|${SHORT_MINUTES})[- ])*(?:walk|stroll)(?: (?:the rest|in|down|up|over|across|along))?\b`,
    String.raw`\b(?:a |an )?(?:(?:short|quick|easy|little|flat|${SHORT_MINUTES})[- ])*(?:walk|walks|walking|stroll)(?: (?:in|down|up|over|across))? from (?:the )?(?:lot|car park|parking(?: lot)?|car|drop-?off|stop|station|pier|dock)\b`,
  ].join('|'),
  'g',
);

/**
 * The travel mode an answer gives, failing closed (T-254 r2 #1): the place's
 * own name, every `[map: …]` marker and mode words used as nouns ("bus stop",
 * "train station") are set aside; then the answer must name exactly one mode
 * family and carry no negation or caution wording anywhere. Two families, a
 * caution, or none: undefined, and the link has no `travelmode`. T-325: a
 * park-and-walk ("park at sapodilla bay and walk down") is a drive.
 */
export function travelModeOf(answer: string, place?: string): TravelMode | undefined {
  const named = modesNamed(answer, place);
  return named === 'caution' || named.length !== 1 ? undefined : named[0];
}

/**
 * Every mode family an answer names (`travelModeOf`'s reading), or
 * `caution` when it carries negation or caution wording. T-402/T-403: a
 * last-leg walk ("then a 5 min walk") is set aside when another mode is
 * named (`strict`), and counted when it is the only one.
 */
function modesNamed(answer: string, place?: string): readonly TravelMode[] | 'caution' {
  const r = modeReading(answer, place);
  if (r === 'caution') return r;
  return r.strict.length > 0 ? r.strict : r.all;
}

interface ModeReading {
  /** Every family the text names. */
  readonly all: readonly TravelMode[];
  /** The same with last-leg walks (`LAST_LEG_WALK`) set aside. */
  readonly strict: readonly TravelMode[];
}

function familiesIn(t: string): TravelMode[] {
  return MODE_WORDS.filter(([, re]) => {
    re.lastIndex = 0;
    const hit = re.test(t);
    re.lastIndex = 0;
    return hit;
  }).map(([mode]) => mode);
}

function modeReading(answer: string, place?: string): ModeReading | 'caution' {
  let t = answer
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .toLowerCase()
    .replace(/\[\[?[ \t]*map[ \t]*:[^\]\n]*\]?\]?/g, ' ')
    // T-325: before the place's own name is set aside (its kind may be "park")
    .replace(PARK_THEN_WALK, (_m, lead: string, between: string) => `${lead}drive ${between} `)
    .replace(LEAVE_CAR_THEN_WALK, (_m, between: string) => ` drive ${between} `);
  if (CAR_LEFT_AT_START.test(t)) return 'caution';
  if (place !== undefined) {
    const parts = place
      .normalize('NFKC')
      .toLowerCase()
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x.length >= 3);
    for (const part of parts) t = t.split(part).join(' ');
  }
  // the last leg is read before the nouns go ("walk from the car park")
  const strictText = t.replace(LAST_LEG_WALK, ' ').replace(MODE_AS_NOUN, ' ');
  t = t.replace(MODE_AS_NOUN, ' ');
  if (CAUTION.test(t)) return 'caution';
  return { all: familiesIn(t), strict: familiesIn(strictText) };
}

/** Where someone is staying or lives, by word: never a directions destination. */
const STAY_WORDS =
  /\b(?:the|our|my|your|his|her|their|ur|us) (?:hotel|villa|airbnb|air bnb|house|home(?! (?:depot|goods|sense|store|bargains))|flat|apartment|apt|condo|rental|resort|place|room|hostel|cabin|cottage|lodge|digs|accommodation|accomodation|stay|bnb|b&b|vrbo)\b|\bhome\b(?! (?:depot|goods|sense|store|bargains))|\bwhere (?:we|i|you|they|he|she)(?:'re|'m|'s| are| am| is| were| re)? (?:staying|sleeping|living|stay|live|sleep)\b|\bback to base\b/iu;

/** Family words (T-254 r3 #2). */
const FAMILY =
  '(?:mum|mom|mommy|mummy|mam|dad|daddy|grandma|grandpa|granny|grandad|grandmother|grandfather|nan|nana|nanna|gran|auntie|aunty|aunt|uncle|sister|sis|brother|bro|cousin|friend|mate|boyfriend|girlfriend|wife|husband|son|daughter|parents|folks|in-laws|neighbour|neighbor)';
/** Words for someone's home, after a possessive. */
const HOME_WORDS = 'house|home|flat|apartment|apt|villa|condo|room|digs';
const HOME_NOUN = `(?:${HOME_WORDS})`;
/** "mom's", "at grandma's", "nana's": a family possessive standing alone (T-254 r3 #2). */
const FAMILY_ALONE = new RegExp(
  `^(?:at |to |back to )?(?:my |our |your |his |her |their |the )?${FAMILY}'?s$`,
  'iu',
);
/** "auntie's place", "sister's flat", "grandma's house" (T-254 r3 #2). */
const FAMILY_HOME = new RegExp(`\\b${FAMILY}'?s (?:${HOME_WORDS}|place)\\b`, 'iu');
/** "Bob's house": anyone's home. Not "Bob's Place" (a venue name, r3 #2). */
const ANYONE_HOME = new RegExp(`\\b[\\p{L}-]+'s ${HOME_NOUN}\\b`, 'iu');

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The destination is where the group is staying (one of `stays`: the trip's
 * lodging names, venues and addresses) or reads as anyone's stay or home.
 */
export function isStayDestination(
  place: string,
  stays: readonly string[],
  /** T-254 r3 #2: the group's member names: "dean's place" is a stay. */
  memberNames: readonly string[] = [],
): boolean {
  const n = place.normalize('NFKC').replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();
  if (STAY_WORDS.test(n) || FAMILY_HOME.test(n) || ANYONE_HOME.test(n)) return true;
  if (FAMILY_ALONE.test((n.split(',')[0] ?? '').trim())) return true;
  for (const full of memberNames) {
    for (const name of new Set([full, full.split(/\s+/u)[0] ?? ''])) {
      if (name.trim().length < 2) continue;
      if (
        new RegExp(
          `(?:^|[^\\p{L}])${escapeRe(name.trim())}'?s (?:place|${HOME_WORDS})\\b`,
          'iu',
        ).test(n)
      )
        return true;
    }
  }
  const p = ` ${fold(place)} `;
  if (p.trim().length === 0) return false;
  return stays.some((s) => {
    const f = fold(s);
    if (f.length < 4) return false;
    // r2 #4: forward only: the destination contains the lodging's name or address
    return p.includes(` ${f} `);
  });
}

/**
 * The Google Maps directions link to a place, built by code only:
 * `https://www.google.com/maps/dir/?api=1&destination=<place, city>` plus
 * `&travelmode=<mode>` when a mode is given. Never an origin. Undefined when
 * the place sanitises to nothing or the link would be too long.
 */
export function directionsLink(
  place: string,
  city?: string,
  mode?: TravelMode,
): string | undefined {
  const p = sanitizePlaceText(place);
  if (p.length === 0) return undefined;
  const c = city === undefined ? '' : sanitizePlaceText(city);
  const dest = c.length > 0 && !` ${fold(p)} `.includes(` ${fold(c)} `) ? `${p}, ${c}` : p;
  const enc = encodeURIComponent(dest)
    .replace(/%20/g, '+')
    .replace(/%2C/gi, ',')
    .replace(/'/g, '%27');
  const url = `${MAPS_DIRECTIONS_BASE}?api=1&destination=${enc}${mode === undefined ? '' : `&travelmode=${mode}`}`;
  if (url.length > DIRECTIONS_LINK_MAX) return undefined;
  // Belt and braces: the only shape that ever goes out.
  try {
    const u = new URL(url);
    const keys = [...u.searchParams.keys()];
    const want = mode === undefined ? ['api', 'destination'] : ['api', 'destination', 'travelmode'];
    if (
      u.protocol !== 'https:' ||
      u.hostname !== 'www.google.com' ||
      u.pathname !== '/maps/dir/' ||
      u.hash !== '' ||
      u.username !== '' ||
      u.password !== '' ||
      u.port !== '' ||
      keys.length !== want.length ||
      keys.some((k, i) => k !== want[i]) ||
      u.searchParams.get('api') !== '1' ||
      (u.searchParams.get('destination') ?? '').trim().length === 0 ||
      (mode !== undefined && u.searchParams.get('travelmode') !== mode)
    )
      return undefined;
  } catch {
    return undefined;
  }
  return url;
}

export interface DirectionsLinkOptions {
  /** The trip's city, added to the destination unless it names it. */
  readonly city?: string;
  /** The group's lodging (names, venues, addresses): never a destination. */
  readonly stays: readonly string[];
  /**
   * The whole answer: its mode is used when a place's own lines name none,
   * and only when it marks a single place (T-254 r3 #1).
   */
  readonly reply: string;
  /** T-254 r3 #2: the group's member names ("dean's place" is a stay). */
  readonly memberNames?: readonly string[];
}

/**
 * The link builder a directions turn hands to `placeMessages` (`buildLink`):
 * the place's own lines give the mode, else the whole answer. A stay gets no
 * link. Every other check (members, private wording, minors, kinds) has
 * already run in `placeLink` before this is called.
 */
/** Every place marker opener in a reply (`[map:`, `[[map:`). */
const MARKER_OPENERS = /\[\[?[ \t]*map[ \t]*:/gi;

/** The reply's lines before its first place marker (the lead about the route). */
function leadOf(reply: string): string {
  const lines = reply.split('\n');
  const first = lines.findIndex((l) => /\[\[?[ \t]*map[ \t]*:/i.test(l));
  return (first < 0 ? lines : lines.slice(0, first)).join('\n');
}

export function directionsLinkFor(
  opts: DirectionsLinkOptions,
): (place: string, body: string) => string | undefined {
  // r3 #1: with two or more places marked, each takes a mode only from its own lines
  const singlePlace = (opts.reply.match(MARKER_OPENERS) ?? []).length === 1;
  const lead = leadOf(opts.reply);
  return (place, body) => {
    if (isStayDestination(place, opts.stays, opts.memberNames)) return undefined;
    const own = travelModeOf(body, place);
    // T-325 (QA Q23): the lead about the route ("about 20 min by car, taxi or rental:")
    // must not name another mode, or carry a caution, than the place's own lines: no mode
    const leadModes = modesNamed(lead, place);
    // T-403: the place's lines say only a last-leg walk ("then a 5 min walk from the lot")
    // after a lead that names exactly one other mode, with no caution anywhere: that mode
    const ownReading = modeReading(body, place);
    const lastLegOnly =
      ownReading !== 'caution' &&
      ownReading.strict.length === 0 &&
      ownReading.all.length === 1 &&
      ownReading.all[0] === 'walking';
    if (
      lastLegOnly &&
      leadModes !== 'caution' &&
      leadModes.length === 1 &&
      leadModes[0] !== 'walking'
    )
      return directionsLink(place, opts.city, leadModes[0]);
    const leadAgrees =
      own === undefined || (leadModes !== 'caution' && leadModes.every((m) => m === own));
    const mode = !leadAgrees
      ? undefined
      : (own ?? (singlePlace ? travelModeOf(opts.reply, place) : undefined));
    return directionsLink(place, opts.city, mode);
  };
}
