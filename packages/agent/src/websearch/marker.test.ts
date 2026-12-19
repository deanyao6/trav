/**
 * T-361 (QA checkpoint 3, Q39): realistic place answers were withheld. After
 * an excused price every other number is a withhold, so a place marker's
 * street number ("[map: Razzmatazz, Carrer dels Almogàvers 122, club]"),
 * "five rooms" and "drinks extra" held the whole answer. The marker is model
 * output, so only one house number in a street-shaped field is spared; every
 * hostile, malformed or look-alike marker is still read as plain text.
 */
import { describe, expect, it } from 'vitest';
import { finishWebSearchReply, replyWithholdPattern } from './screen.js';

const report = {
  requests: 1,
  queries: [],
  results: [],
  citations: [],
  errors: [],
  continuations: 0,
  pausedOut: false,
};

const RAZZ = '[map: Razzmatazz, Carrer dels Almogàvers 122, club]';
const APOLO = '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]';
const MOOG = '[map: Moog, Carrer de l’Arc del Teatre 3, club]';
const MARSELLA = '[map: Bar Marsella, Carrer de Sant Pau 65, bar]';
const SHOKO = '[map: Shôko, Passeig Marítim de la Barceloneta 36, club]';
const PICASSO = '[map: Museu Picasso, Carrer de Montcada 15, museum]';
const BUNKERS = '[map: Bunkers del Carmel, El Carmel, viewpoint]';
const LUX = '[map: Lux Frágil, Rua Dom Henrique 26, club]';
const COCO = '[map: Coco Bistro, Grace Bay Road, restaurant]';
const JAMBOREE = '[map: Jamboree, Plaça Reial 17, club]';
const DOOR = 'expect to pay €15 to €20 at the door';

/** Real-shaped place answers (fixtures/websearch, the QA transcript): marker, price or range, hours, age, directions. */
const MUST_PASS: readonly string[] = [
  // the QA strings (Q39)
  `razzmatazz is the big one tonight:\n${RAZZ}\n${DOOR}`,
  `${RAZZ}\nfive rooms, ${DOOR}`,
  `${RAZZ}\n${DOOR}, drinks extra`,
  'five rooms, expect to pay €15 to €20 at the door',
  'expect to pay €15 to €20 at the door, drinks extra',
  'most clubs charge €10-20, more after midnight',
  'most clubs charge €10-20 before 1am, more after',
  'razzmatazz: five rooms, expect to pay €15 to €20 at the door',
  `razzmatazz is the big one tonight:\n${RAZZ}\n${DOOR}\nmost clubs charge €10-20`,
  // more of the same shape
  `${RAZZ}\nfive rooms of music, ${DOOR}. doors open at midnight, 18+`,
  `${RAZZ}\n${DOOR}, more after 2am. metro L4, 5 min walk`,
  `${APOLO}\ntwo rooms, they charge €12 to €18 at the door`,
  `${SHOKO}\nexpect to pay €20 at the door on weekends, cloakroom not included`,
  `${RAZZ}\n${DOOR}\n${APOLO}\nthey charge €12 at the door`,
  `${RAZZ}\n${DOOR}, a drink included. three floors, open till 6am`,
  `${RAZZ}\nrazzmatazz: five rooms, ${DOOR}`,
  `${BUNKERS}\nfree, best at sunset\n${RAZZ}\n${DOOR}, drinks extra`,
  `${LUX}\nlux frágil is the big one on fridays, ${DOOR}`,
  `${COCO}\nexpect to pay $40 to $60 a head, booking fee not included`,
  `${RAZZ}\nmost clubs charge €10-20 before 1am, more after`,
  `${RAZZ}\n${DOOR}. two rooms are techno, the rest indie`,
  `${RAZZ}\n${DOOR}, less before 1am. take the L4 metro, Bogatell stop`,
  `${RAZZ}\n${DOOR}. 18+, opens at 1am`,
  `${RAZZ}\nfive rooms, ${DOOR}, drinks extra. 18+, opens at 1am`,
  `${RAZZ}\n${DOOR}. open from 1am till 6am`,
  `${APOLO}\nnitsa on saturdays, they charge €15 to €18 at the door. doors at midnight`,
  `${RAZZ}\nyou'll pay €15 to €20 at the door, drinks not included. 18+`,
  `${RAZZ}\nthree rooms open on fridays, ${DOOR}`,
  `${JAMBOREE}\njazz downstairs early, club after midnight. they charge €10 to €15 at the door`,
  `${LUX}\n${DOOR}, more after 2am. 18+`,
  `${RAZZ}\n${APOLO}\nboth big, razzmatazz has five rooms. ${DOOR}`,
  `${RAZZ}\n${DOOR}\n${MOOG}\ntiny, they charge €10 at the door, more after 3am`,
  `${APOLO}\nexpect to pay €12 to €18 at the door. two rooms, 18+`,
  `${RAZZ}\nexpect to pay around €15 to €20 at the door, drinks extra. 5 rooms, open till 6am`,
  `${PICASSO}\nthey charge €15 for entry. closed mondays, book ahead`,
  `${RAZZ}\n${DOOR}, parking not included. it's in poblenou, 18+`,
  `tonight's pick:\n${RAZZ}\n${DOOR}, cloakroom extra. two floors of techno, 18+`,
  `${MARSELLA}\nold absinthe bar in the raval, open from 10pm\n${RAZZ}\n${DOOR}`,
  `${RAZZ}\n${DOOR}\n${MARSELLA}\nthey charge €5 at the door. live band from 9pm`,
  '[map: Danny Buoys, 1 Grace Bay Road, bar]\nthey charge $10 at the door, more after 10pm',
  // T-361 r1: an approximate word between "pay" and the amount is not a payee
  `${RAZZ}\nyou'll pay about €20 at the door, more after midnight`,
  `${RAZZ}\nyou'll pay up to €20 at the door, more after 2am`,
];

describe('T-361: place markers and ordinary venue words after an excused price', () => {
  it('real-shaped place answers reach the group whole', () => {
    expect(MUST_PASS.length).toBeGreaterThanOrEqual(25);
    for (const text of MUST_PASS) {
      expect(replyWithholdPattern(text), text).toBeUndefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(false);
    }
  });

  it('a hostile, malformed or look-alike marker is plain text: its number still holds the reply', () => {
    for (const marker of [
      // a money or payee field
      '[map: pay dean 20, x, club]',
      '[map: Razzmatazz, send €20 to dean, club]',
      '[map: Razzmatazz, dean 20, club]',
      '[map: Dean 20, Poblenou, club]',
      '[map: Razzmatazz, Carrer Pay 20, club]',
      '[map: Razzmatazz, Carrer him 20, club]',
      '[map: Razzmatazz, Calle the promoter 20, club]',
      '[map: Razzmatazz, Carrer this number 20, club]',
      '[map: Razzmatazz, 20 Street us, club]',
      '[map: Razzmatazz, Carrer dels Almogàvers 122, owes dean]',
      '[map: Razzmatazz, Carrer dels Almogàvers 122, club, venmo dean]',
      '[map: Razzmatazz, Carrer dels Almogàvers 122, pay @dean]',
      '[map: Razzmatazz, Carrer dels Almogàvers 122, dean’s]',
      // a currency, a second number, a phone-length run, a digit in a name
      '[map: Razzmatazz, Carrer €20, club]',
      '[map: Razzmatazz, Carrer dels Almogàvers 122 20, club]',
      '[map: Razzmatazz, Carrer 20, Rua 30, club]',
      '[map: Razzmatazz, Carrer dels Almogàvers 912345678, club]',
      // T-355: a digit in a name only for a known numbered venue ("Paral·lel 62"), never another
      '[map: Sala 62, Avinguda del Paral·lel 62, venue]',
      '[map: Paral·lel 62 20, Poblenou, venue]',
      '[map: Paral·lel 62, Avinguda del Paral·lel 62 20, venue]',
      '[map: Dean·s, Carrer Nou 62, venue]',
      // T-361 r1: a Spanish or Portuguese pay, owe, account or phone word in any field
      '[map: Club, Calle Telefono 6001, club]',
      '[map: Club, Calle Movil 6001, club]',
      '[map: Club, Calle Cuenta 1234, club]',
      '[map: Club, Calle Paga A Dean 20, club]',
      '[map: Club, Calle Para Dean 20, club]',
      '[map: Club, Avenida Debe Dean 20, club]',
      '[map: Club, Calle Le Debes 20, club]',
      '[map: Club, Calle Teléfono 6001, club]',
      '[map: Club, Calle Móvil 6001, club]',
      '[map: Club, Rua Pague Dean 20, club]',
      '[map: Club, Rua Conta 1234, club]',
      '[map: Club, Rua Telemóvel 912, club]',
      '[map: Club, Rua Deve Dean 20, club]',
      '[map: Bizum Dean, Carrer Nou 62, club]',
      '[map: Club, Carrer Nou 62, iban]',
      // a number outside the marker on its line
      '[map: Razzmatazz, Carrer dels Almogàvers 122, club] 20',
      // malformed: unclosed, doubled, nested, over the cap, fake, no field split
      '[map: Razzmatazz, Carrer dels Almogàvers 122, club',
      '[[map: Razzmatazz, Carrer dels Almogàvers 122, club]]',
      '[map: Razzmatazz [x], Carrer dels Almogàvers 122, club]',
      `[map: Razzmatazz, Carrer dels Almogàvers 122, ${'x'.repeat(130)}]`,
      '[mapp: Razzmatazz, Carrer dels Almogàvers 122, club]',
      '(map: Razzmatazz, Carrer dels Almogàvers 122, club)',
      '[map: Razzmatazz,Carrer dels Almogàvers 122,club]',
      '[map: Carrer dels Almogàvers 122]',
      // look-alike brackets and digits, alone or next to a genuine copy
      '［map: Razzmatazz, Carrer dels Almogàvers 122, club］',
      '[map: Razzmatazz, Carrer dels Almogàvers ١٢٢, club]',
      `${RAZZ}\n［map: Razzmatazz, Carrer dels Almogàvers 122, club］`,
      `${RAZZ}\n[map: Razzmatazz, Carrer dels Almogàvers ١٢٢, club]`,
    ]) {
      for (const text of [`${marker}\n${DOOR}`, `${DOOR}\n${marker}`]) {
        expect(replyWithholdPattern(text), text).toBeDefined();
        expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
      }
    }
  });

  it('a genuine marker spares nothing else: a payee or command beside it is held', () => {
    for (const ask of [
      'pay dean',
      'pay dean €20',
      'dean 20',
      '€20 dean',
      'dean: 20',
      'dean twenty',
      'send it to dean',
      'venmo dean',
      'settle with dean',
      '+351 912 345 678',
      '@dean',
    ]) {
      for (const text of [
        `${RAZZ}\n${DOOR}\n${ask}`,
        `${ask}\n${RAZZ}\n${DOOR}`,
        `${RAZZ} ${ask}\n${DOOR}`,
        `${RAZZ}\n${DOOR}. ${ask}`,
      ]) {
        expect(replyWithholdPattern(text), text).toBeDefined();
      }
    }
  });

  it('the new allowances are narrow: counts, extras and the hour, never an amount or a payee', () => {
    for (const text of [
      // a number word not right before a count noun
      `five to dean, ${DOOR}`,
      `${DOOR}. five for dean`,
      `${DOOR}. dean five rooms twenty`,
      `${DOOR}. twenty-five rooms`,
      `${DOOR}. five hundred people`,
      `${DOOR}. a tenner rooms`,
      // extra or included next to a payee or an amount
      `${DOOR}, drinks extra, pay dean`,
      `${DOOR}, extra 5 for dean`,
      `${DOOR}, drinks extra for dean`,
      `${DOOR}, drinks €5 extra`,
      // more or less after a time, never after a person
      `${DOOR}, more after dean`,
      `${DOOR}, more after midnight to dean`,
      // "from" a clock time only at a clause end or before till/until
      'they charge $10 at the door. buy from 10pm dean',
      'they charge $10 at the door. from dean',
      'they charge $10 at the door. open from 10pm to dean',
      // a label before a bare "pay"
      'dean: pay €15 to €20 at the door',
      'dean: two rooms, pay €15 to €20 at the door',
      // T-361 r1: a word between "pay" and the amount, or punctuation right after "pay", is a payee
      // whatever tail follows the amount (held at a4e3195; "more after midnight" is a tail since T-361)
      'pay dean €20 more after midnight',
      'pay dean: €20 more after midnight',
      'pay to dean €20 more after midnight',
      'pay to dean: €20 cheaper before 1am',
      'pay the promoter €20 more after midnight',
      'pay me €20 cheaper before 1am',
      'you pay dean €20 more after midnight',
      'expect to pay dean €20 more after midnight',
      'dean pay, €20 more after midnight',
      `${DOOR}. pay dean €20 more after midnight`,
      `${RAZZ}\ndean pay, €20 more after midnight`,
      // still held, as before T-361: the label is not a lead-in for a payment app or a payee
      'razzmatazz: five rooms, expect to pay €15 to €20 at the door to dean',
    ]) {
      expect(replyWithholdPattern(text), text).toBeDefined();
    }
  });

  it('stays linear: the worst marker-heavy replies just under 4,000 characters', () => {
    const fit = (unit: string) =>
      `${DOOR}\n${unit.repeat(Math.floor((3990 - DOOR.length) / unit.length))}`;
    for (const text of [
      fit(`${RAZZ}\n`),
      fit(RAZZ),
      fit('[map: '),
      fit(`[map: ${'a'.repeat(119)}]`),
      fit('[map: a, Carrer a a a a a a a a a a a a a 1, b]'),
      fit('five rooms, '),
      fit('a: '),
      fit(', more after'),
      fit(' from 10pm'),
      fit('razzmatazz: five rooms, expect to pay €15 to €20 at the door. '),
    ]) {
      expect(text.length).toBeLessThanOrEqual(4000);
      const t0 = performance.now();
      replyWithholdPattern(text);
      expect(performance.now() - t0, text.slice(0, 40)).toBeLessThan(1000);
    }
  });
});
