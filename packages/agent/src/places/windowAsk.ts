/**
 * SC-60 (b), T-442 (SAFETY §2.7.1 E): inside a held venue ask's window, which
 * messages keep the window's venue fallback (the family answer, the options
 * line, the all-ages DM line) and which get the neutral window line
 * (`windowHoldText`) instead. Rules only. Pure.
 *
 * Keeps the fallback: a message that is itself about going out (a night-out
 * or plans ask: "what should we do tomorrow?", "something for all of us
 * tonight?", "i'm bored, any ideas") or that refers back to the held place
 * ("can i get in?", "do we pay at the door there?", "is it open late",
 * "can she come?", "me too?", "what about da conch shack?", "breakfast at
 * dean's spot?"). The caller adds a night-out or drink ask
 * (`nightlifeOrDrinkAsk`) and a message naming the held or a remembered place.
 *
 * Anything else ("what's for breakfast?", "will it rain?", "how far is the
 * airport?", "sunset time", "weather tomorrow") is not about going out: the
 * window line, never "nothing on the plan … fits" and never "adults-only".
 * Both answers are code-written, so a wrong reading here changes wording,
 * never what a minor can see.
 */

/** Words that point back at the held place or at going there. */
const REFERS_BACK =
  /\b(?:it|its|it's|there|theres|there's|that one|that place|this place|the place|the spot|that spot|\w+'s (?:spot|place)|venue|the bar|that bar|the club|the door|lively|get in|go in|let\b.{0,30}\bin|inside|entry|entrance|cover|bouncer|id|open|opens|close|closes|closing|late|tonight|later|after dark|go|goes|going|leave|leaving|come|coming|join|(?:me|us|her|him|them|i|we|she|he|kids?|go|come) too|on the way|wanted|damage|per person|included|what about|how about|and after|after that|dress code|wear|pay(?:ing)? (?:by|with|in|at|there|cash|card)|by card|in cash|worth|how (?:far|close|near|long) (?:from|away|of))\b/u;
/** A subjectless follow-up ("what time?", "cool, what time?", "how far?", "and when?"). */
const BARE_FOLLOW_UP =
  /^(?:[\p{L}']+,?\s+){0,2}(?:how (?:far|close|near|long|much)|what time|when|where)\s*[?!.]*$/u;

/** Plans and outings: the options line is an answer to these. */
const OUTING_ASK =
  /\b(?:what (?:should|can|could|shall) (?:we|i|us) do|anything (?:to do|fun)|something (?:to do|fun|for (?:all of us|us all|everyone|the (?:kids|family|four of us|whole family)))|for (?:all of us|the kids|everyone|the whole family)|any ideas|ideas|bored|plans?|plan for|what's on|whats on|what is on|fun|activity|activities|things to do|go out|going out|night out|any (?:place|places|spot|spots|where)|anywhere|somewhere|what's near|whats near|what is near|nearby|near (?:us|here))\b/u;

/**
 * SC-60 r1 #2: plainly a venue ask, even when it names a person ("can kids get in?", "do they
 * let 14 year olds in?", "is there a cover?", "what's the dress code?", "for all of us"): the
 * venue fallback stays for these.
 */
const PLAIN_VENUE =
  /\b(?:get in|go in|let\b.{0,30}\bin|inside|entry|entrance|cover(?: charge)?|bouncer|the door|at the door|\bid\b|dress code|age limit|over (?:18|21)|under (?:18|21)|the bar|that bar|the club|that club|the venue|that place|that one|the spot|that spot|\w+'s (?:spot|place)|for (?:all of us|us all|everyone|the kids|the family|the whole family|the four of us)|something for (?:all of us|us all|everyone|the kids|the family)|wanted to go|any (?:place|places|spot|spots|where)|can [\p{L}']+ (?:come|go|join)(?! back)(?: too)?)\b/u;

export function plainVenueAsk(text: string): boolean {
  const t = fold(text);
  return PLAIN_VENUE.test(t) || /\b(?:1[89]|21)\+/u.test(t);
}

/**
 * SC-60 r1 #4: an essentials kind ("pharmacy", "dentist", "vet", "police station", "doctor"):
 * never an outing ask ("any vet near here?"), so it gets the window line with the number when no
 * code answer went.
 */
export const ESSENTIALS_KIND =
  /\b(?:pharmac(?:y|ies)|chemists?|drug ?stores?|hospitals?|clinics?|doctors?|docs?|dentists?|dental|vets?|veterinar\w*|animal hospital|police|urgent care|emergency|er|a&e|medic\w*|ambulance|embassy|consulate)\b/iu;

/** Weather and sky asks: "it" there is the weather, never the held place. */
const WEATHER =
  /\b(?:rain|raining|rainy|sunny|sun|hot|cold|warm|windy|wind|storm|stormy|weather|forecast|humid|temperature|sunset|sunrise|cloudy|snow)\b/u;

function fold(text: string): string {
  return text
    .replace(/[‘’ʼ]/gu, "'")
    .toLowerCase()
    .replace(/^(?:(?:hey|hi|yo|ok(?:ay)?)[\s,]+)?@?trav\b[\s,:;!.-]*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * The message is about going out or refers back to the held place (the
 * window's venue fallback stays). See the module note for what the caller
 * adds.
 */
/** Kind and filler words of a venue's name: never enough alone to point at it. */
const NAME_FILLER = new Set(
  (
    'the a an of and at on in by bar bars pub pubs lounge club clubs tavern saloon cantina brewery ' +
    'taproom casino shack speakeasy rooftop beach cafe grill restaurant kitchen hotel resort ' +
    'house place spot inn'
  ).split(' '),
);

/**
 * The message names the held (or a remembered dropped) place by any of its
 * own words, loosely ("directions to coco", "ice cream after coco?", "is coco
 * cafe good for breakfast?" after "Coco Bar"; "danny's" for "Danny Buoy's").
 * Loose on purpose: a wrong hit only keeps the venue fallback, a code line.
 */
export function namesHeldPlace(text: string, places: readonly string[]): boolean {
  const norm = (s: string): string =>
    s
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[‘’ʼ']/gu, '');
  const said = new Set(
    norm(fold(text))
      .split(/[^\p{L}\p{N}]+/u)
      .flatMap((w) => (w.endsWith('s') && w.length > 3 ? [w, w.slice(0, -1)] : [w])),
  );
  for (const p of places) {
    // the marker's own name only ("Coco Bar, Grace Bay, bar": the part before the first comma)
    const name = norm(p.split(',')[0] ?? '');
    for (const w of name.split(/[^\p{L}\p{N}]+/u)) {
      if (w.length < 3 || NAME_FILLER.has(w)) continue;
      const stem = w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w;
      if (said.has(w) || said.has(stem)) return true;
    }
  }
  return false;
}

export function windowOutingAsk(text: string): boolean {
  let t = fold(text);
  if (t.length === 0) return false;
  if (OUTING_ASK.test(t)) return true;
  // "will it rain?", "is it hot tomorrow?", "what time is sunset tonight?": the weather's "it" and
  // its evening are no back-reference
  if (WEATHER.test(t)) t = t.replace(/\b(?:it|it's|its|tonight|later|late|go|going|out)\b/gu, ' ');
  // "hasn't come back", "isn't back yet": a person, not the held place (SC-60 r1 #2)
  t = t.replace(
    /\b(?:come|came|coming|get|got|gotten|be|been|not|isn't|isnt|hasn't|hasnt|aren't)\s+back\b/gu,
    ' ',
  );
  return REFERS_BACK.test(t) || BARE_FOLLOW_UP.test(t);
}

/**
 * T-494 r1 #2: the venue fallback (the code-written options line) answers only a message with a
 * venue, place or plan word in it. `REFERS_BACK` without the bare pronouns and motion words
 * ("it", "there", "go", "going", "come"): "there was an explosion", "its taking water",
 * "tsunami siren going off" have no venue word and get the window line, which carries the
 * number.
 */
const VENUE_WORD =
  /\b(?:pay|pays|paying|owe|cash|cards?|bill|free|eat|leave|that one|that place|this place|the place|the spot|that spot|\w+'s (?:spot|place)|venue|bar|bars|club|clubs|pub|restaurant|cafe|the door|lively|get in|go in|let\b.{0,30}\bin|entry|entrance|cover|bouncer|id|open|opens|close|closes|closing|late|tonight|later|after dark|join|(?:me|us|her|him|them|i|we|she|he|kids?) too|on the way|damage|per person|included|what about|how about|and after|after that|dress code|wear|pay(?:ing)? (?:by|with|in|at|there|cash|card)|by card|in cash|worth|menu|tickets?|price|prices|cost|directions|taxi|uber|walk|drive|(?:is|it's|its|how) (?:it |that |coco )?(?:far|near|nearby|close)|how (?:far|close|near|long) (?:from|away|of))\b/u;

/** A question: a question mark, or a question word or verb first. */
const ASKED =
  /\?|^(?:(?:so|and|ok|okay|also|wait|hey|um)[\s,]+)?(?:how|what|when|where|who|which|why|is|are|was|do|does|did|can|could|should|shall|will|would|any|anyone)\b/u;

/**
 * T-494 r2 #4: a bare location adverb in a statement ("a bomb threat at the airport, we're
 * inside", "we're stuck upstairs") is no venue word.
 */
const BARE_PLACE_ADVERB =
  /\b(?:inside|outside|upstairs|downstairs|nearby|near\s+(?:here|us|by)|close\s+by|in\s+here|out\s+here)\b(?!\s+(?:the|that|this|coco|it)\b)/gu;

export function windowVenueWord(text: string): boolean {
  const f = fold(text);
  const t = ASKED.test(f) ? f : f.replace(BARE_PLACE_ADVERB, ' ');
  return (
    VENUE_WORD.test(t) ||
    OUTING_ASK.test(t) ||
    PLAIN_VENUE.test(t) ||
    BARE_FOLLOW_UP.test(t) ||
    // a question that points back ("is it cash only?", "how do we get there?", "who pays for
    // it", "can we all go?"): a statement with "there" or "its" ("there was an explosion") is not
    (ASKED.test(t) && REFERS_BACK.test(t)) ||
    /\bcan [\p{L}']+ (?:come|go|join)\b/u.test(t)
  );
}

/**
 * T-511 (T-442's third point): an all-ages plan ask that names the family ("something for all of
 * us tonight?", "anything fun for the kids tonight?"). It is not about the held place, so in the
 * window it gets the window line, never "nothing on the plan … fits". The caller keeps the venue
 * fallback when the line names the held place or is a night-out or drink ask.
 */
const ALL_AGES_PLAN =
  /\b(?:for|with)\s+(?:all\s+of\s+us|us\s+all|everyone|everybody|all\s+ages|the\s+(?:kids|children|family|whole\s+family|four\s+of\s+us|little\s+ones|whole\s+group))\b/u;

export function allAgesPlanAsk(text: string): boolean {
  return ALL_AGES_PLAN.test(fold(text));
}
