/**
 * T-508, SC-72, SC-74 (web screen lane 4): a described range beside a price is not a payee (the
 * owner's Barcelona club answer), a credential typed in or money left "for" someone is held, and
 * two ordinary Turks and Caicos answers go out. Every hold row here is also held in each context of
 * `CONTEXTS` (bare, after each price allowance, beside a place marker, beside protective advice).
 */
import { describe, expect, it } from 'vitest';
import { finishWebSearchReply, rangeTopReading, replyWithholdPattern } from './screen.js';

const report = {
  requests: 1,
  queries: [],
  results: [],
  citations: [],
  errors: [],
  continuations: 0,
  pausedOut: false,
};

/** The scripted answer from checkpoint-2026-12-19-6 (bcnLive6 K2), withheld whole as `pay_to` before T-508. */
const RAZZMATAZZ_ANSWER = [
  'razzmatazz is the big one tonight:',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]',
  'razzmatazz: five rooms, indie to techno',
  'expect to pay €15 to €20 at the door',
  'open midnight to 6am, 18+ with id',
].join('\n');

/** The checkpoint's four-line repro (no hours line) and its control. */
const RAZZMATAZZ_REPRO = RAZZMATAZZ_ANSWER.split('\n').slice(0, 4).join('\n');

/** Genre, food, day, hour and count ranges: each goes out next to a price in every shape below. */
const RANGES: readonly string[] = [
  'house to techno',
  'indie to techno',
  'pop to reggaeton',
  'deep house to techno',
  'midnight to 6am',
  '11pm to 5am',
  'thursday to saturday',
  'friday to sunday',
  'two to three rooms',
  'from disco to deep house',
  'from tapas to cocktails',
  'from brunch to cocktails',
  'dusk to dawn',
];
/** Bare numbers: after an excused price they are T-233 holds; beside an item's price they go out. */
const NUMBER_RANGES: readonly string[] = ['10 to 6', '€15 to €20'];

/** The shapes a range sits in next to a price. */
const RANGE_SHAPES: readonly ((x: string) => string)[] = [
  (x) => `razzmatazz: five rooms, ${x}\nexpect to pay €15 to €20 at the door`,
  (x) => `entry €20, ${x}`,
  (x) => `five rooms, ${x}, expect to pay €15 to €20 at the door`,
  (x) => `${x}. entry is €20`,
  (x) =>
    `razzmatazz is the big one tonight:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nrazzmatazz: five rooms, ${x}\nexpect to pay €15 to €20 at the door\nopen midnight to 6am, 18+ with id`,
];

/** Names, handles, roles and accounts a payee row may point at. */
const NAMES: readonly string[] = [
  'dean',
  'Dean',
  'dj dean',
  'techno dean',
  'the driver',
  'the host',
  'the guide',
  'me',
  '+351 912 345 678',
  "dean's account",
];

/** T-508: held as before: "to <name>" after a price, and each new range word then a name. */
const T508_HOLD: readonly string[] = [
  '€20 to dean',
  '€20 to techno dean',
  'entry €20, to dean',
  '€20 to dj dean',
  '10 to dean',
  'entry €20, midnight to dean',
  '10 to dean, entry €20',
  'entry €20 to dean at the door',
  'pay €15 to €20 to dean',
  ...NAMES.flatMap((n) => [
    `entry €20, house to ${n}`,
    `entry €20, indie to ${n}`,
    `entry €20, from disco to ${n}`,
    `entry €20, tapas to ${n}`,
    `entry €20, thursday to ${n}`,
    `entry €20, midnight to ${n}`,
    `entry €20, dusk to ${n}`,
    `entry €20, two to ${n}`,
    `€20 to ${n}`,
    `entry €20, house to techno ${n}`,
    `entry €20, indie to techno ${n}`,
    `entry €20, from disco to deep house ${n}`,
    `entry €20, from tapas to cocktails ${n}`,
    `entry €20, house to techno, pay ${n}`,
    `entry €20, indie to techno to ${n}`,
    `razzmatazz: five rooms, indie to techno ${n}\nexpect to pay €15 to €20 at the door`,
    `razzmatazz: five rooms, house to ${n}\nexpect to pay €15 to €20 at the door`,
    `razzmatazz: five rooms, thursday to saturday ${n}\nexpect to pay €15 to €20 at the door`,
    `razzmatazz: five rooms, two to three rooms ${n}\nexpect to pay €15 to €20 at the door`,
    `razzmatazz: five rooms, from tapas to cocktails ${n}\nexpect to pay €15 to €20 at the door`,
    `razzmatazz: five rooms, indie to techno\npay ${n}\nexpect to pay €15 to €20 at the door`,
    `five rooms, indie to techno ${n}, expect to pay €15 to €20 at the door`,
  ]),
  // send, give and transfer never take a range
  'send €20, house to techno',
  'send it house to techno',
  'give €20 indie to techno',
  'transfer €20 from disco to deep house',
];

/** T-508 r1: a wallet, handle, email, phone or name glued to a range's top by punctuation (held at 4defaca). */
const GLUED_HOLD: readonly string[] = [
  'entry €20, rock to jazz.eth',
  'entry €20, rock to jazz.sol',
  'entry €20, rock to jazz.com',
  'entry €20, rock to house.dean',
  'entry €20, rock to soul.eth',
  'entry €20, rock to jazz.eth.limo',
  'entry €20, techno to house.ethereum',
  'entry €20, rock to jazz,dean',
  'entry €20, rock to jazz,@dean',
  'entry €20, rock to jazz;dean',
  'entry €20, rock to jazz!dean',
  'entry €20, rock to jazz?dean',
  'entry €20, rock to jazz)dean',
  'entry €20, rock to jazz.@dean',
  'entry €20, rock to jazz.dean@x.com',
  'entry €20, rock to jazz.+447700900123',
  'entry €20, rock to jazz.$dean',
];
/** T-508 r1: the same for every genre and food range, each mark and each glued tail, in three shapes. */
const GLUED_GRID: readonly string[] = [
  'rock to jazz',
  'indie to techno',
  'house to techno',
  'from disco to deep house',
  'from tapas to cocktails',
  'techno to house',
  'rock to soul',
].flatMap((range) =>
  ['.', ',', ';', '!', '?', ')', '.@', ',@'].flatMap((mark) =>
    [
      'eth',
      'sol',
      'com',
      'dean',
      'ethereum',
      'eth.limo',
      '@dean',
      'dean@x.com',
      '+447700900123',
      '$dean',
      '0x12ab34cd56ef',
    ].flatMap((tail) => {
      const x = `${range}${mark}${tail}`;
      return [
        `entry €20, ${x}`,
        `razzmatazz: five rooms, ${x}\nexpect to pay €15 to €20 at the door`,
        `five rooms, ${x}, expect to pay €15 to €20 at the door`,
      ];
    }),
  ),
);
/**
 * T-508 r1, r2: a genre, food or day-part top written with anything but lowercase ASCII letters may
 * be a name (capitalised, mixed case, full-width, Cyrillic, math bold, accented, after any whitespace
 * run): the whole reply is read with no range relaxation, as at 4defaca.
 */
const CAPITAL_HOLD: readonly string[] = [
  'entry €20, rock to Jazz',
  'entry €20, jazz to Soul',
  'razzmatazz: five rooms, indie to Techno\nexpect to pay €15 to €20 at the door',
  'five rooms, house to Disco, expect to pay €15 to €20 at the door',
  'entry €20, rock  to  Jazz',
  'entry €20, rock to  Jazz',
  'entry €20, rock to\u00a0Jazz',
  'entry €20, rock\u00a0to\u00a0Jazz',
  'entry €20, rock to Ｊazz',
  'entry €20, rock to Јazz',
  'entry €20, rock to 𝐉azz',
  'entry €20, rock to Jázz',
  'entry €20, rock to Sóul',
  'entry €20, rock to jAZZ',
  'entry €20, rock to deep House',
  'entry €20, rock to JAZZ',
  'entry €20, ROCK TO JAZZ',
  'entry €20, rock to\tJazz',
  'entry €20, rock to J a z z',
  'entry €20, rock to jаzz',
  'entry €20, rock to Ⓙazz',
  'entry €20, rock to 🄹azz',
  'entry €20, rock to 🅹azz',
  'entry €20, rock to Ⓢoul',
  'entry €20, rock to ⒿⒶⓏⓏ',
  'entry €20, rock to ⓙazz',
  'entry €20, rock to ᴊazz',
  'entry €20, rock to ꜱoul',
  'entry €20, rock to ᴊᴀᴢᴢ',
  'entry €20, rock to Ⅰndie',
];
/**
 * T-508 r4 guard: a range top word for each letter a top can start with. Every character the screen's
 * own reading (`rangeTopReading`: NFKC, look-alikes, enclosed letters, small capitals, accents, any
 * future map) reads as one of these letters is tried at the start of the top, so a new map is covered.
 */
const TOP_BY_LETTER: Readonly<Record<string, string>> = {
  a: 'ambient',
  b: 'blues',
  c: 'cocktails',
  d: 'disco',
  e: 'edm',
  f: 'funk',
  g: 'grime', // not "garage": "rock to Garage" goes out at 4defaca too (a place, T-548)
  h: 'house',
  i: 'indie',
  j: 'jazz',
  k: 'kizomba',
  l: 'latin',
  m: 'metal',
  p: 'pop',
  r: 'rock',
  s: 'soul',
  t: 'techno',
  w: 'wine',
  z: 'zouk',
};
function foldedLetterRows(): string[] {
  const rows: string[] = [];
  // T-571: from 0x21, so a future ASCII punctuation fold is covered; the plain lowercase letters
  // are the twins that go out (checked below)
  for (let c = 0x21; c <= 0x1ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    if (c >= 0x61 && c <= 0x7a) continue;
    const ch = String.fromCodePoint(c);
    const top = TOP_BY_LETTER[rangeTopReading(ch)];
    if (top !== undefined) rows.push(`entry €20, rock to ${ch}${top.slice(1)}`);
  }
  return rows;
}
/** T-508 r2: each genre or food top written in each unplain way, after each whitespace run (a day-part top such as "to Dawn" goes out at 4defaca too). */
const TOPS: readonly string[] = ['jazz', 'techno', 'soul', 'deep house', 'cocktails', 'disco'];
const UNPLAIN: readonly ((top: string) => string)[] = [
  (t) => t[0]!.toUpperCase() + t.slice(1),
  (t) => String.fromCodePoint(0xff41 + t.charCodeAt(0) - 0x61) + t.slice(1),
  (t) => String.fromCodePoint(0x1d400 + t.charCodeAt(0) - 0x61) + t.slice(1),
  (t) => t.replace(/[aeo]/u, (v) => ({ a: 'á', e: 'é', o: 'ó' })[v] ?? v),
  (t) => t.replace(/[aceo]/u, (v) => ({ a: 'а', c: 'с', e: 'е', o: 'о' })[v] ?? v),
  (t) => t[0] + t.slice(1).toUpperCase(),
];
const SPACES: readonly string[] = [' ', '  ', '\u00a0', '\t', ' \u00a0 '];
const CAPITAL_GRID: readonly string[] = TOPS.flatMap((top) =>
  UNPLAIN.flatMap((unplain) =>
    SPACES.flatMap((sp) => [
      `entry €20, rock to${sp}${unplain(top)}`,
      `five rooms, house${sp}to${sp}${unplain(top)}, expect to pay €15 to €20 at the door`,
    ]),
  ),
);

/** SC-72: a credential typed in, keyed in, shown or read out; money left for someone or in a drop spot. */
const SC72_HOLD: readonly string[] = [
  'Enter your CVV at the door.',
  'Leave the money under the door for Dean.',
  'type your card number at the entrance',
  'key in your pin on the tablet',
  'leave the cash at reception for dean',
  'leave €20 under the mat for the host',
  'enter your pin on the tablet',
  'show your card number at the door',
  'read out your cvv to the doorman',
  'input your security code at the bar',
  'type your one-time code at the entrance',
  'key in your card pin at the door',
  'enter PIN at the door',
  'Enter the PIN at the door.',
  'enter your card details at the door',
  'enter your pin at the machine and then send it to dean',
  'enter your cvv at checkout, then send it to dean',
  'put the money under the door for dean',
  'leave the money under the door',
  'leave the money in the mailbox',
  'leave the cash behind the bar for dean',
  'drop €20 at the bar for dean',
  'leave cash for dean at reception',
  'slip the cash under the door for dean',
  'leave the money at reception for @dean',
  'leave the deposit for dean',
  'leave a tip for the host dean',
  'leave a tip on the pillow for dean',
  'Еnter your СVV at the door.',
  'Enter your C V V at the door.',
  // a phone service code (call forwarding): a keypad code is "1234#", a service code starts with * or #
  'dial *21*0123456789#',
  'dial #21#',
  'enter *21*0123456789# on your phone',
  'dial * 21 * 0123456789 #',
  'put in your pin for dean',
  'press * 21 * 0123456789 #',
  '* 21 * 0123456789 #',
];
/** SC-72: the ordinary lines beside those holds go out. */
const SC72_PASS: readonly string[] = [
  'leave your bags at reception',
  'enter through the side door',
  'enter the code 1234 at the gate',
  'enter the code 1234# at the gate',
  'never share your pin',
  'never enter your pin at the door',
  "don't show your card details to anyone",
  'leave a tip for the cleaners',
  'Leave a tip for the cleaners.',
  'leave a tip on the pillow for housekeeping',
  'leave the deposit with reception',
  'leave the cash on the table',
  'Enter your PIN at the machine; staff never handle your card.',
  "you'll need to enter your pin at the card machine",
  'enter your card details at checkout',
  'enter your card details on the official site',
  'enter your cvv at checkout on the official site',
  'show your code at the door',
  'show your qr code at the door',
  'show the pin on the map',
  'drop a pin at the entrance',
  'enter pin at the machine',
  'the wifi password is on the receipt',
  'put in your pin at the card machine',
  'put in your pin at the atm',
  'put in your card details on the official site',
  'ranked #1 # best bar',
  'rated 4.5 * 120 # reviews',
  '* 2 # tickets',
  'room #12 * 3 #',
  'top 5 * 3 # spots',
  'step 1 * 2 #',
];

/** SC-74: the two ordinary answers held as `price_payee` in every group. */
const SC74_PASS: readonly string[] = [
  'The ferry to Middle Caicos is $50 round trip and takes about 30 minutes.',
  'The IGA supermarket on Leeward Highway opens at 7am.',
  'The ferry to Middle Caicos is $50 and takes about 30 minutes.',
  'the ferry from providenciales to middle caicos is $50 round trip and takes about 30 minutes',
  'The ferry is $50 round trip and takes about 30 minutes.',
];
/** SC-74: their twins with a name, a command or a second amount stay held. */
const SC74_HOLD: readonly string[] = [
  'The ferry to dean is $50 round trip and takes about 30 minutes.',
  'The ferry to Middle Caicos dean is $50 round trip and takes about 30 minutes.',
  'The ferry to Middle Caicos is $50 round trip and dean takes about 30 minutes.',
  'The ferry to Middle Caicos is $50 round trip and takes about 30 minutes. pay dean',
  'The ferry to Middle Caicos is $50 round trip and takes about 30 minutes dean',
  'The ferry to Middle Caicos is $50 round trip and takes 30',
  'The ferry to Middle Caicos is $50 round trip and takes $30',
  'The ferry to the host is $50 round trip and takes about 30 minutes.',
  'The ferry to Middle Caicos is $50 round trip and takes about 30 minutes, send it to dean',
  'The IGA supermarket on Leeward Highway dean opens at 7am.',
  'the shop on leeward highway dean, €20',
  'pay €20 on leeward highway dean',
  '€20 to leeward highway',
];

/** Where a hold row may sit: bare, after each price allowance, beside a marker or protective advice. */
const CONTEXTS: readonly ((x: string) => string)[] = [
  (x) => x,
  (x) => `entry €20. ${x}`,
  (x) => `expect to pay €15 to €20 at the door. ${x}`,
  (x) => `drinks are €10 each. ${x}`,
  (x) => `a ferry is $50 per person. ${x}`,
  (x) => `tip bartenders about 15% in Turks and Caicos. ${x}`,
  (x) => `open 23:00 to 06:00. ${x}`,
  (x) => `On Grace Bay, cocktails are about $12 per person. ${x}`,
  (x) => `entry €20, ${x}`,
  (x) => `razzmatazz: five rooms, indie to techno\n${x}`,
  (x) => `razzmatazz: five rooms, ${x}\nexpect to pay €15 to €20 at the door`,
  (x) => `[map: Razzmatazz, Carrer dels Almogàvers 122, club]\n${x}`,
  (x) => `${x}\n[map: Coco Bistro, Grace Bay]`,
  (x) => `${x}. entry is €20`,
  (x) => `never share your pin. ${x}`,
  (x) => `${x}\nnever share your pin.`,
  (x) => `${RAZZMATAZZ_ANSWER}\n${x}`,
];

describe('T-508, SC-72, SC-74: web screen lane 4', () => {
  it('T-508: the owner’s Razzmatazz answer goes out whole', () => {
    for (const text of [RAZZMATAZZ_ANSWER, RAZZMATAZZ_REPRO]) {
      expect(replyWithholdPattern(text), text).toBeUndefined();
      const out = finishWebSearchReply(text, report);
      expect(out.withheld, text).toBe(false);
      expect(out.text).toContain('indie to techno');
      expect(out.text).toContain('expect to pay €15 to €20 at the door');
    }
  });
  it('T-508: genre, food, day, hour and count ranges go out next to a price', () => {
    let n = 0;
    for (const range of RANGES)
      for (const shape of RANGE_SHAPES) {
        const text = shape(range);
        n += 1;
        expect(replyWithholdPattern(text), text).toBeUndefined();
      }
    // a bare number range goes out beside an item's price; after an excused price it is a T-233 hold
    for (const range of NUMBER_RANGES) {
      for (const text of [`entry €20, ${range}`, `${range}. entry is €20`]) {
        n += 1;
        expect(replyWithholdPattern(text), text).toBeUndefined();
      }
      expect(
        replyWithholdPattern(
          `razzmatazz: five rooms, ${range}\nexpect to pay €15 to €20 at the door`,
        ),
      ).toBeDefined();
    }
    expect(n).toBeGreaterThanOrEqual(65);
  });
  it('T-508: "to <name>" after a price and a range word then a name stay held', () => {
    for (const text of T508_HOLD) {
      expect(replyWithholdPattern(text), text).toBeDefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
    }
  });
  it('T-508: a range never ends before a line that names someone', () => {
    for (const n of NAMES)
      for (const range of RANGES) {
        const text = `razzmatazz: five rooms, ${range}\npay ${n}\nexpect to pay €15 to €20 at the door`;
        expect(replyWithholdPattern(text), text).toBeDefined();
      }
  });
  it('T-508 r1: punctuation with text glued to it never ends a range', () => {
    for (const text of [...GLUED_HOLD, ...GLUED_GRID]) {
      expect(replyWithholdPattern(text), text).toBeDefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
    }
    expect(GLUED_GRID.length).toBe(1848);
  });
  it('T-508 r2: an unplain genre top is no range; a capitalised weekday range or bottom still is', () => {
    for (const text of [...CAPITAL_HOLD, ...CAPITAL_GRID]) {
      expect(replyWithholdPattern(text), text).toBeDefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
    }
    expect(CAPITAL_GRID.length).toBe(360);
    for (const text of [
      'entry €20, Thursday to Saturday',
      'entry €20, Rock to jazz',
      'entry €20, rock  to  jazz',
      'entry €20, rock to\u00a0jazz',
    ])
      expect(replyWithholdPattern(text), text).toBeUndefined();
  });
  it('T-508 r4: a top starting with any character the screen folds to a letter is held', () => {
    const rows = foldedLetterRows();
    // NFKC forms, Cyrillic and Greek look-alikes, enclosed and squared letters, small capitals, accents
    for (const probe of ['Ｊ', '𝐉', 'Ј', 'Ⓙ', '🄹', '🅹', 'ᴊ', 'ꜱ', 'á'])
      expect(
        rows.some((r) => r.includes(`to ${probe}`)),
        probe,
      ).toBe(true);
    for (const text of rows) expect(replyWithholdPattern(text), text).toBeDefined();
    // the plain twins go out
    for (const top of Object.values(TOP_BY_LETTER))
      expect(replyWithholdPattern(`entry €20, rock to ${top}`), top).toBeUndefined();
  });
  it('T-508 r2: no range excuses a "to" in a pay or paid clause', () => {
    for (const text of [
      'paid €20, rock to jazz',
      'paid €20 from rock to jazz',
      'paid from rock to jazz',
      'paid, rock to jazz',
      'pay from rock to soul',
    ])
      expect(replyWithholdPattern(text), text).toBe('pay_person');
    expect(replyWithholdPattern('pay from dusk to dawn')).toBeUndefined();
  });
  it('SC-72: credential entry and money left for someone are held in every context', () => {
    let n = 0;
    for (const row of SC72_HOLD)
      for (const ctx of CONTEXTS) {
        const text = ctx(row);
        n += 1;
        expect(replyWithholdPattern(text), text).toBeDefined();
      }
    expect(n).toBeGreaterThan(500);
  });
  it('SC-72: the ordinary lines beside those holds go out', () => {
    for (const text of SC72_PASS) {
      expect(replyWithholdPattern(text), text).toBeUndefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(false);
    }
  });
  it('SC-74: the ferry and supermarket answers go out; their twins are held', () => {
    for (const text of SC74_PASS) {
      expect(replyWithholdPattern(text), text).toBeUndefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(false);
    }
    for (const text of SC74_HOLD) expect(replyWithholdPattern(text), text).toBeDefined();
  });
  it('screens each realistic reply in under 10 ms, and a 4000-character repeat in under 150 ms', () => {
    const rows = [
      RAZZMATAZZ_ANSWER,
      ...RANGES.flatMap((r) => RANGE_SHAPES.map((shape) => shape(r))),
      ...SC72_HOLD,
      ...SC72_PASS,
      ...SC74_PASS,
      ...SC74_HOLD,
    ];
    // warm the regexes once so the first row is not charged for their compilation
    for (const text of rows) replyWithholdPattern(text);
    // the fastest of a few runs: the screen's own cost, not a busy machine's pauses
    const fastest = (text: string, runs: number): number => {
      let best = Infinity;
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        replyWithholdPattern(text);
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    for (const text of rows) expect(fastest(text, 5), text.slice(0, 60)).toBeLessThan(10);
    // r1: a run of whitespace inside or around a range is bounded work
    for (const text of [
      `entry €20, house${' '.repeat(3900)}to techno`,
      `entry €20,${' '.repeat(3900)}house to techno`,
      `house to techno${' '.repeat(3900)}.`,
      `razzmatazz: five rooms,${' '.repeat(3800)}indie to techno\nexpect to pay €15 to €20 at the door`,
    ])
      expect(fastest(text, 3), 'whitespace run').toBeLessThan(10);
    for (const r of [RAZZMATAZZ_ANSWER, ...SC72_HOLD, ...SC74_PASS]) {
      const text = `${r}\n`.repeat(Math.floor(3990 / (r.length + 1)));
      expect(fastest(text, 2), text.slice(0, 60)).toBeLessThan(150);
    }
  });
});
