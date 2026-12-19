/**
 * T-364 r2 (SAFETY §2.7.1 E): a clock time from 9pm to 4am, written any way
 * ("9pm", "10 pm", "11:30 p.m.", "12am", "2 am", "21:00", "00:30", "after 10",
 * "after eleven", "midnight"). A leaf module (no imports), read by the
 * sentence salvage (`salvage.ts`: asks and kept sentences) and by the
 * dropped-name reader (`restrictedVenues.ts`: the family's own stay beside
 * its dropped bar). Read on lower-cased text. "12pm" is noon and never counts;
 * a bare "at 10" counts only where the salvage says so (after a dropped
 * sentence: `BARE_NIGHT_HOUR`).
 */
const NIGHT_CLOCK =
  /\b(?:(?:9|10|11)(?::[0-5]\d)?\s?p\.?m\b\.?|(?:12|1|2|3|4)(?::[0-5]\d)?\s?a\.?m\b\.?|(?:21|22|23|00|01|02|03|04)[:.h][0-5]\d|midnight|after (?:9|10|11|12|nine|ten|eleven|twelve)\b(?!\s?(?::[0-5]\d)?\s?a\.?m\b))/u;

/** A 9pm-to-4am clock time in `text` (see the file comment). */
export function nightClockIn(text: string): boolean {
  return NIGHT_CLOCK.test(text.toLowerCase());
}

/**
 * A bare evening hour with no am or pm ("at 10", "by 11", "around 9"): a
 * night time only right after a dropped drink or night sentence.
 */
export const BARE_NIGHT_HOUR =
  /\b(?:at|by|from|after|around|till|until|about|for) (?:9|10|11|12|nine|ten|eleven|twelve)\b(?!\s?(?::[0-5]\d)?\s?a\.?m\b)/u;
