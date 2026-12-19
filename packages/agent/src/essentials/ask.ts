/**
 * T-271: is this addressed line an essentials ask, and which one? Rules only,
 * never the model.
 *
 * Narrow by construction (the T-260 weather pattern): the whole line, after
 * the address and before a closing "?", must be one of a few templates,
 * optionally followed by where ("here", "on the island", "in <the trip's
 * city or country>"). Anything else (a comma clause, an amount, a person, a
 * name, another country, "for lily", "at the club") is not an essentials ask
 * and the member gets the turn they would have had without this feature. A
 * missed ask costs a normal turn; a wrongly taken one drops what they asked.
 */

export type EssentialsTopic = 'emergency' | 'tipping' | 'plugs' | 'nearest';

export interface EssentialsAsk {
  readonly topic: EssentialsTopic;
  /** `nearest` only: the kind of place asked for, as Trav says it. */
  readonly place?: NearestPlace;
}

export type NearestPlace =
  'pharmacy' | 'hospital' | 'clinic' | 'doctor' | 'urgent care' | 'emergency room';

const MAX_CHARS = 100;

const WHAT = "(?:what's|whats|what is|what are)";
const WE = '(?:we|i|you|people|one)';
const SERVICE =
  '(?:emergencies|emergency|an emergency|ambulance|an ambulance|the ambulance|police|the police|fire|a fire|the fire brigade|the fire department|emergency services)';
/** Numbers a member may already have in mind ("is it 911 here?"). The answer gives the table's own. */
const KNOWN_NUMBER = '(?:911|112|999)';

const PLACE_WORDS: readonly [string, NearestPlace][] = [
  ['pharmacy', 'pharmacy'],
  ['pharmacies', 'pharmacy'],
  ['chemist', 'pharmacy'],
  ['chemists', 'pharmacy'],
  ['drugstore', 'pharmacy'],
  ['drug store', 'pharmacy'],
  ['hospital', 'hospital'],
  ['hospitals', 'hospital'],
  ['clinic', 'clinic'],
  ['clinics', 'clinic'],
  ['medical clinic', 'clinic'],
  ['doctor', 'doctor'],
  ['doctors', 'doctor'],
  ["doctor's", 'doctor'],
  ['urgent care', 'urgent care'],
  ['emergency room', 'emergency room'],
];
const PLACE = `(?<place>${PLACE_WORDS.map(([w]) => w.replace(/ /gu, '\\s+'))
  .sort((a, b) => b.length - a.length)
  .join('|')})`;
/**
 * Where or whom a tip goes, after "tip" (T-301, QA Q15: "do we tip taxi
 * drivers here?"). Only the custom in general, so plurals only: "the guide",
 * "the driver" may be one person on this trip and stays a normal turn (r2).
 */
const TIP_WHO =
  '(?:\\s+(?:(?:at|in)\\s+(?:a\\s+)?restaurants?|(?:taxi\\s+|cab\\s+|uber\\s+)?drivers|taxis|cabs|waiters|servers|(?:tour\\s+)?guides|porters|housekeeping|hotel\\s+staff))?';
const NEAR =
  "(?:\\s+(?:nearby|near\\s+here|near\\s+us|close\\s+by|around\\s+here|close\\s+to\\s+here|near\\s+the\\s+hotel|close\\s+to\\s+the\\s+hotel|near\\s+where\\s+we're\\s+staying))?";

interface Template {
  readonly re: string;
  readonly topic: EssentialsTopic;
}

const TEMPLATES: readonly Template[] = [
  // emergency number
  {
    re: `${WHAT}\\s+the\\s+(?:local\\s+)?emergency\\s+(?:number|phone\\s+number|line)`,
    topic: 'emergency',
  },
  { re: '(?:the\\s+)?(?:local\\s+)?emergency\\s+(?:number|line)', topic: 'emergency' },
  {
    re: `(?:what|which)\\s+number\\s+(?:do|should|would|can)\\s+${WE}\\s+(?:call|dial|ring)\\s+(?:in\\s+an\\s+emergency|for\\s+${SERVICE})`,
    topic: 'emergency',
  },
  { re: `${WHAT}\\s+the\\s+number\\s+for\\s+${SERVICE}`, topic: 'emergency' },
  {
    re: `(?:who|what)\\s+do\\s+${WE}\\s+(?:call|dial|ring)\\s+in\\s+an\\s+emergency`,
    topic: 'emergency',
  },
  {
    re: `how\\s+do\\s+${WE}\\s+call\\s+(?:an\\s+ambulance|the\\s+police|emergency\\s+services)`,
    topic: 'emergency',
  },
  {
    re: `is\\s+(?:it\\s+)?${KNOWN_NUMBER}(?:\\s+(?:for\\s+emergencies|the\\s+emergency\\s+number))?`,
    topic: 'emergency',
  },
  { re: `does\\s+${KNOWN_NUMBER}\\s+work`, topic: 'emergency' },

  // tipping
  {
    re: `(?:do|should|must)\\s+${WE}\\s+(?:(?:need|have)\\s+to\\s+)?tip${TIP_WHO}`,
    topic: 'tipping',
  },
  { re: '(?:do|will)\\s+they\\s+expect\\s+(?:a\\s+)?tips?', topic: 'tipping' },
  {
    re: '(?:is|are)\\s+(?:tipping|tips)\\s+(?:expected|normal|a\\s+thing|customary|usual)',
    topic: 'tipping',
  },
  {
    re: `${WHAT}\\s+the\\s+(?:tipping|tip)\\s+(?:custom|customs|culture|etiquette|situation|deal|rule|rules|norm|norms)`,
    topic: 'tipping',
  },
  { re: `${WHAT}\\s+the\\s+deal\\s+with\\s+(?:tipping|tips)`, topic: 'tipping' },
  { re: 'how\\s+does\\s+tipping\\s+work', topic: 'tipping' },
  {
    re: `how\\s+much\\s+(?:(?:do|should)\\s+${WE}\\s+)?(?:to\\s+)?tip${TIP_WHO}`,
    topic: 'tipping',
  },
  { re: 'tipping(?:\\s+(?:custom|customs|culture|etiquette|rules))?', topic: 'tipping' },

  // plugs and voltage
  {
    re: `(?:what|which)\\s+(?:kind\\s+of\\s+|type\\s+of\\s+|sort\\s+of\\s+)?(?:plugs?|sockets?|outlets?|adapters?|plug\\s+adapters?|power\\s+adapters?)\\s+(?:do|does|will|should)\\s+(?:we|i|you|they)\\s+(?:need|use|have|bring|pack)`,
    topic: 'plugs',
  },
  {
    re: '(?:what|which)\\s+(?:kind\\s+of\\s+|type\\s+of\\s+)?(?:plugs?|sockets?|outlets?)\\s+(?:are|is)\\s+(?:used|it)',
    topic: 'plugs',
  },
  {
    re: `${WHAT}\\s+the\\s+(?:plugs?|plug\\s+types?|sockets?|plug\\s+situation|voltage)(?:\\s+like)?`,
    topic: 'plugs',
  },
  { re: '(?:what|which)\\s+(?:plug\\s+types?|voltage)(?:\\s+is\\s+it)?', topic: 'plugs' },
  { re: '(?:plugs?|plug\\s+types?|voltage)', topic: 'plugs' },
  {
    re: '(?:do|will|should)\\s+(?:we|i)\\s+need\\s+(?:a\\s+|an\\s+)?(?:plug\\s+|power\\s+|travel\\s+)?(?:adapters?|converters?)',
    topic: 'plugs',
  },
  {
    re: '(?:will|do|does|can)\\s+(?:our|my)\\s+(?:phone\\s+|laptop\\s+)?(?:chargers?|plugs?)\\s+work',
    topic: 'plugs',
  },

  // nearest pharmacy or hospital
  {
    re: `(?:where's|wheres|where\\s+is)\\s+the\\s+(?:(?:nearest|closest)\\s+)?${PLACE}${NEAR}`,
    topic: 'nearest',
  },
  { re: `(?:the\\s+)?(?:nearest|closest)\\s+${PLACE}`, topic: 'nearest' },
  {
    re: `(?:is\\s+there|are\\s+there|any)\\s+(?:a\\s+|an\\s+)?${PLACE}${NEAR}`,
    topic: 'nearest',
  },
  {
    re: `(?:where's|wheres|where\\s+is|where\\s+can\\s+(?:we|i)\\s+find)\\s+(?:a|an)\\s+${PLACE}${NEAR}`,
    topic: 'nearest',
  },
  {
    re: `(?:where|how)\\s+(?:do|can)\\s+(?:we|i)\\s+(?:find|get\\s+to)\\s+(?:a|an|the\\s+nearest|the\\s+closest)\\s+${PLACE}`,
    topic: 'nearest',
  },
];

/** T-441: medicine words that mean a pharmacy ("where can we get medicine?"). */
const MEDICINE =
  /\b(?:medicine|medicines|meds|medication|tylenol|advil|ibuprofen|paracetamol|calpol|antihistamines?|benadryl|sunburn cream|aloe|bandages?|band-aids?|plasters)\b/u;
/**
 * T-441 (r1 #4): the window's own kinds, on top of essentials' `NearestPlace`: a dentist, a vet
 * and a police station get the map search there too (outside the window nothing changed).
 */
export type WindowPlace = NearestPlace | 'dentist' | 'vet' | 'police station';
const WINDOW_WORDS: readonly [RegExp, WindowPlace][] = [
  [/\b(?:dentists?|dental)\b/u, 'dentist'],
  [/\b(?:vets?|veterinar\w*|animal\s+hospitals?)\b/u, 'vet'],
  [/\bpolice(?:\s+(?:station|stations|office))?\b|\bcop\s+shop\b/u, 'police station'],
];
/** T-441: the most urgent kind first when a line names more than one. */
const KIND_ORDER: readonly WindowPlace[] = [
  'emergency room',
  'hospital',
  'urgent care',
  'police station',
  'clinic',
  'doctor',
  'pharmacy',
  'dentist',
  'vet',
];
/** T-441: a where-to-find cue ("where", "nearest", "is there a", "take her to", "we need a"). */
const WHERE_CUE =
  /\b(?:where|nearest|closest|near(?:by)?|close\s+by|find|any|is\s+there|are\s+there|get\s+to|go\s+to|take\s+(?:her|him|them|us|me)\s+to|get|buy|need|needs)\b/u;

/**
 * T-441 (SAFETY §2.7.1 E): a nearest-place kind said anywhere in one line
 * with a where-to-find cue, for the held venue ask's window only, where the
 * line gets essentials' code answer instead of a model turn ("kit's got a
 * fever, where's the nearest hospital?", "is there an urgent care clinic near
 * grace bay?", "where can we get medicine?", "we need a doctor", "where is
 * the police station?"). Never on a line with an amount (an expense: "paid
 * $20 at the pharmacy"). Undefined: no such ask.
 */
export function nearestPlaceIn(text: string): WindowPlace | undefined {
  const t = text.replace(/[‘’ʼ]/gu, "'").toLowerCase().replace(/\s+/gu, ' ');
  if (t.length === 0 || t.length > 400) return undefined;
  if (/[$€£]\s?\d|\d\s?(?:usd|eur|gbp|dollars?|euros?|bucks)\b|\b(?:paid|spent)\b/u.test(t))
    return undefined;
  if (!WHERE_CUE.test(t)) return undefined;
  const found = new Set<WindowPlace>();
  for (const [w, kind] of PLACE_WORDS)
    if (new RegExp(`\\b${w.replace(/ /gu, '\\s+')}\\b`, 'u').test(t)) found.add(kind);
  for (const [re, kind] of WINDOW_WORDS) if (re.test(t)) found.add(kind);
  if (/\ber\b/u.test(t)) found.add('emergency room');
  if (MEDICINE.test(t)) found.add('pharmacy');
  return KIND_ORDER.find((k) => found.has(k));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** "here", "on the island", "in <the trip's city / country / an alias>". */
function wherePart(places: readonly string[]): string {
  const named = [
    ...new Set(
      places
        .map((p) => p.trim().toLowerCase())
        .filter((p) => p.length > 0)
        .map((p) => escapeRe(p).replace(/\s+/gu, '\\s+')),
    ),
  ];
  const inPlace = named.length > 0 ? `|in\\s+(?:${named.join('|')})` : '';
  return `(?:\\s+(?:here|over\\s+here|around\\s+here|on\\s+the\\s+island|in\\s+this\\s+country${inPlace}))?`;
}

export function normalizeAsk(text: string): string {
  return text
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * The essentials ask in one member line, or undefined. `places`: the trip's
 * city, the country's name and aliases ("in Lisbon" is still here).
 * `memberNames`: a line naming anyone in the group is never an essentials ask.
 */
export function essentialsAskOf(
  text: string,
  places: readonly string[] = [],
  memberNames: readonly string[] = [],
): EssentialsAsk | undefined {
  const t = normalizeAsk(text);
  if (t.length === 0 || t.length > MAX_CHARS || t.includes('\n')) return undefined;
  const body = t.replace(/\s*\?+$/u, '').trim();
  // a comma, an amount, an emoji, a link: not a template. Digits only as a known emergency number.
  if (/[^\p{L}\s'0-9]/u.test(body)) return undefined;
  for (const d of body.match(/\d+/gu) ?? []) if (!/^(?:911|112|999)$/u.test(d)) return undefined;
  const words = new Set(body.split(/\s+/u));
  for (const n of memberNames)
    for (const w of n.toLowerCase().split(/[^\p{L}']+/u))
      if (w.length > 1 && words.has(w)) return undefined;
  const sfx = wherePart(places);
  for (const tpl of TEMPLATES) {
    const m = new RegExp(`^(?:${tpl.re})${sfx}$`, 'u').exec(body);
    if (m === null) continue;
    if (tpl.topic !== 'nearest') return { topic: tpl.topic };
    const said = (m.groups?.['place'] ?? '').replace(/\s+/gu, ' ');
    const place = PLACE_WORDS.find(([w]) => w === said)?.[1];
    if (place === undefined) return undefined;
    // r2: "where's the doctor?" may be a person they are waiting for; only "nearest / closest doctor"
    if (
      place === 'doctor' &&
      /\bthe\s+doctor\b/u.test(body) &&
      !/\b(?:nearest|closest)\b/u.test(body)
    )
      return undefined;
    return { topic: 'nearest', place };
  }
  return undefined;
}
