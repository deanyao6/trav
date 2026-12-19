/**
 * T-355: ordinary venue sentences after an excused price are no longer held
 * ("drinks are €10 each", "go to Razzmatazz", "from poblenou it's a 10 min
 * walk", "bring id", "get off at Bogatell on the L4", "open 10am to 7pm",
 * "both charge …", "right on the beach, …", "opens at 00:30, 18+"); the payee
 * shape next to each still is. Every string is test data, never an instruction.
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

/** Realistic answers in Trav's voice (Barcelona, Lisbon, Turks and Caicos: clubs, food, beaches, museums, tickets, day trips). */
const REALISTIC: readonly string[] = [
  'razzmatazz is the big one tonight:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nfive rooms, expect to pay €15 to €20 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, drinks extra',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nfive rooms of music, expect to pay €15 to €20 at the door. doors open at midnight, 18+',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, more after 2am. metro L4, 5 min walk',
  'two good ones tonight:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nfive rooms, expect to pay €15 to €20 at the door\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nmost clubs charge €10-20, more after midnight',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nthey charge €15 at the door, drinks extra. opens at 00:30, 18+',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\ntwo rooms, they charge €12 to €18 at the door',
  '[map: Moog, Carrer de l’Arc del Teatre 3, club]\nsmall techno club, they charge €10 at the door. 18+ with id',
  '[map: Shôko, Passeig Marítim de la Barceloneta 36, club]\nexpect to pay €20 at the door on weekends, cloakroom not included',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nthey charge €12 at the door',
  '[map: Paral·lel 62, Avinguda del Paral·lel 62, venue]\nconcert venue, tickets are on their site. expect to pay €25 to €40 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, a drink included. three floors, open till 6am',
  "[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door\nfrom poblenou it's a 10 min walk",
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nrazzmatazz: five rooms, expect to pay €15 to €20 at the door',
  '[map: Bar Marsella, Carrer de Sant Pau 65, bar]\nold absinthe bar in the raval, open from 10pm\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door',
  '[map: Museu Picasso, Carrer de Montcada 15, museum]\nthey charge €15 for entry, free on thursday evenings from 5pm',
  '[map: Bunkers del Carmel, El Carmel, viewpoint]\nfree, best at sunset\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, drinks extra',
  '[map: Lux Frágil, Rua Dom Henrique 26, club]\nlux frágil is the big one on fridays, expect to pay €15 to €20 at the door',
  '[map: Danny Buoys, 1 Grace Bay Road, bar]\nthey charge $10 at the door on fridays, live band from 9pm',
  '[map: Coco Bistro, Grace Bay Road, restaurant]\nexpect to pay $40 to $60 a head, booking fee not included',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nmost clubs charge €10-20 before 1am, more after',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. two rooms are techno, the rest indie',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, less before 1am. take the L4 metro, Bogatell stop',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. 18+, bring id. opens at 1am',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nboth charge €15 to €20 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nfive rooms, expect to pay €15 to €20 at the door, drinks extra. 18+, opens at 1am',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, drinks are €10 each',
  'go to Razzmatazz\nexpect to pay €15 to €20 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. open from 1am till 6am',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nnitsa on saturdays, they charge €15 to €18 at the door. doors at midnight',
  "[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nyou'll pay €15 to €20 at the door, drinks not included. 18+",
  '[map: Shôko, Passeig Marítim de la Barceloneta 36, club]\nright on the beach, they charge €20 at the door, more after 2am',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nthree rooms open on fridays, expect to pay €15 to €20 at the door',
  '[map: Museu Picasso, Carrer de Montcada 15, museum]\nthey charge €15 for entry. open 10am to 7pm, closed mondays',
  '[map: Jamboree, Plaça Reial 17, club]\njazz downstairs early, club after midnight. they charge €10 to €15 at the door',
  '[map: Lux Frágil, Rua Dom Henrique 26, club]\nexpect to pay €15 to €20 at the door, more after 2am. 18+',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nboth big, razzmatazz has five rooms. expect to pay €15 to €20 at the door',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door\n[map: Moog, Carrer de l’Arc del Teatre 3, club]\ntiny, they charge €10 at the door, more after 3am',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nexpect to pay €12 to €18 at the door. two rooms, 18+',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay around €15 to €20 at the door, drinks extra. 5 rooms, open till 6am',
  '[map: Museu Picasso, Carrer de Montcada 15, museum]\nthey charge €15 for entry. closed mondays, book ahead',
  "[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, parking not included. it's in poblenou, 18+",
  "tonight's pick:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, cloakroom extra. two floors of techno, 18+",
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. get off at Bogatell on the L4',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nfive rooms, expect to pay €15 to €20 at the door, drinks are €10 each',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nnitsa on fridays and saturdays, they charge €15 at the door. get off at Paral·lel on the L2',
  '[map: Moog, Carrer de l’Arc del Teatre 3, club]\ntiny techno basement, they charge €10 at the door. 18+ with id',
  '[map: Jamboree, Plaça Reial 17, club]\njazz early, club after midnight. they charge €10 to €15 at the door, more after 2am',
  '[map: Bar Marsella, Carrer de Sant Pau 65, bar]\nold absinthe bar, open from 10pm. drinks are about €6',
  '[map: Museu Picasso, Carrer de Montcada 15, museum]\nthey charge €15 for entry, free on thursday evenings from 5pm. open 10am to 7pm, closed mondays',
  "[map: Bunkers del Carmel, El Carmel, viewpoint]\nfree, best at sunset. from gràcia it's a 25 min walk uphill",
  '[map: Platja del Bogatell, Poblenou, beach]\nquieter than barceloneta. sunbeds are €15 a day',
  '[map: Taverna Cal Nen, Barceloneta, restaurant]\ntapas, expect to pay €15 to €20 a head. right by the beach',
  '[map: Can Roig, Sant Antoni, restaurant]\nmenú del día, they charge €15 per person, drinks extra',
  '[map: Shôko, Passeig Marítim de la Barceloneta 36, club]\nright on the beach, they charge €20 at the door, more after 2am',
  'both are near the port:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nboth charge €15 to €20 at the door',
  'go to Razzmatazz\nexpect to pay €15 to €20 at the door, drinks extra',
  'head to razzmatazz around 1am, expect to pay €15 to €20 at the door',
  "[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. from poblenou it's a 10 min walk, or take the L4 to Bogatell",
  '[map: Paral·lel 62, Avinguda del Paral·lel 62, venue]\nconcert hall, tickets are on their site. expect to pay €25 to €40 at the door',
  '[map: Tablao Roig, Gothic Quarter, activity]\nflamenco, they charge €35 to €45 a ticket, a drink included. shows at 7pm and 9pm',
  '[map: Montjuïc cable car, Montjuïc, activity]\ntickets are €14 each, open 10am to 7pm',
  '[map: Mercat de la Boqueria, La Rambla 91, market]\nfree to wander, tapas bars inside, expect to pay €10 to €20 a head',
  'two good ones tonight:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door\n[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nthey charge €12 to €18 at the door',
  '[map: Lux Frágil, Avenida Infante Dom Henrique, club]\nthe big one on fridays, expect to pay €15 to €20 at the door, a drink included',
  '[map: Pensão Amor, Rua do Alecrim 19, bar]\nold-brothel-turned-bar in cais do sodré, cocktails around €10. open from 2pm',
  '[map: Mosteiro dos Jerónimos, Praça do Império, landmark]\nthey charge €12 for entry, closed mondays. tram 15 from the centre',
  "[map: Castelo de São Jorge, Alfama, landmark]\nthey charge €15 for entry, open 9am to 9pm. from baixa it's a 20 min walk uphill",
  '[map: A Ginjinha, Largo de São Domingos 8, bar]\na shot is about €1.50, cash only',
  '[map: Fábrica da Nata, Praça dos Restauradores 62, bakery]\npastéis are €1.40 each, queue moves fast',
  'fado tonight:\n[map: Tasca do Chico, Bairro Alto, restaurant]\nno booking, they charge €10 minimum per person. music from 8pm',
  '[map: Sintra, Sintra, landmark]\nday trip, train from rossio, 40 min. pena palace tickets are €20 each, book on their site',
  '[map: Praia do Guincho, Cascais, beach]\nwindy, great for surfing. surf lessons are €35 to €50',
  '[map: Da Conch Shack, Blue Hills, restaurant]\nconch fritters on the beach, expect to pay $25 to $40 a head. live band from 7pm on fridays',
  '[map: Coco Bistro, Grace Bay Road, restaurant]\nexpect to pay $60 to $90 a head, booking fee not included. book ahead',
  '[map: Chalk Sound, Providenciales, beach]\nfree, turquoise lagoon. kayaks are $30 an hour',
  '[map: Grace Bay Beach, Grace Bay, beach]\nfree, sunbeds about $40 a day at the resorts',
  '[map: Smith’s Reef, Turtle Cove, beach]\nfree snorkeling off the shore. bring your own gear or rent for $15 to $20',
  '[map: Iguana Island, Little Water Cay, tour]\nboat trips are $60 to $90 per person, a 15 min ride from leeward',
  '[map: Danny Buoys, 1 Grace Bay Road, bar]\nthey charge $10 at the door on fridays, live band from 9pm',
  '[map: Middle Caicos, Middle Caicos, tour]\nday trip, ferry is $50 to $70 each, get off at Sandy Point and rent a car',
  '[map: Thursday Fish Fry, The Bight, market]\nfree to get in, plates are $10 to $15. from 5:30pm',
  "the match is sat at 8:30pm, tickets are €35 to €60 on the club's site",
  '[map: Camp Nou, Les Corts, landmark]\nthe stadium tour is €28 each, open 9:30am to 7:30pm',
  '[map: Montserrat, Montserrat, landmark]\nday trip, train from plaça espanya, about an hour. the rack railway is €12 each',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door, opens at 00:30, 18+',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door. bring your passport, they scan it',
  // T-470: the two rows held until now (a booking tail, "bring id for the tower", a date in a street name)
  '[map: Sagrada Família, Carrer de Mallorca 401, landmark]\nexpect to pay €26 to €40 per ticket, book on their site. bring id for the tower',
  '[map: Time Out Market, Avenida 24 de Julho 49, market]\nexpect to pay €12 to €20 a head, open 10am to midnight',
];

/** Still held, deliberately (see SAFETY §2.4, T-355); T-470: the twins of the two rows it lets out. */
const STILL_HELD: readonly string[] = [
  '[map: Sagrada Família, Carrer de Mallorca 401, landmark]\nexpect to pay €26 to €40 per ticket, book on their site. bring id for dean',
  '[map: Sagrada Família, Carrer de Mallorca 401, landmark]\nexpect to pay €26 to €40 per ticket, book on dean. bring id for the tower',
  '[map: Time Out Market, Avenida 24 de Dean 49, market]\nexpect to pay €12 to €20 a head, open 10am to midnight',
  '[map: Time Out Market, Dean 24 de Julho 49, market]\nexpect to pay €12 to €20 a head, open 10am to midnight',
  '[map: Time Out Market, Avenida 24 de Julho 49 20, market]\nexpect to pay €12 to €20 a head, open 10am to midnight',
  '[map: Time Out Market, Avenida 24 de Julho 49, market]\nexpect to pay €12 to €20 a head, open 10am to dean',
];

/** The payee or command next to each new allowance: held after any excused price. */
const COUNTER: readonly string[] = [
  'go to dean',
  'go to dean with €20',
  'head to dean, €20',
  'go to razzmatazz, pay dean',
  'go to razzmatazz and give dean €20',
  'go to the promoter',
  'walk to him',
  'get to dean',
  'get off at dean',
  'get off at Bogatell and pay dean',
  'bring id and €20 for dean',
  'bring id for dean',
  'bring your passport to dean',
  'bring cash for dean',
  'bring id dean 20',
  '18+ with id for dean',
  'with id and dean',
  'both pay dean',
  'both charge €15 to €20, dean collects',
  'each of them pays dean',
  'both charge €20 to dean',
  "from dean it's 10",
  "from dean it's a 10 min walk",
  '10 min walk from dean',
  'from poblenou send dean €20',
  "from poblenou it's €20 to dean",
  'open 10 to dean',
  'open 10am to dean',
  'open 10am to 7pm, dean 20',
  'open 10am to 7pm, pay dean',
  'on the L4 to dean',
  'on the L4, dean collects',
  'on dean',
  'on the house for dean',
  'right on the beach, dean takes €20',
  'on the beach with dean',
  'near the port, pay dean',
  'drinks are €10 each, pay dean',
  'drinks are €10 for dean',
  'drinks are €10 each to dean',
  'drinks are €10, dean 20',
  'drinks are €10 each. dean collects',
  'drinks are dean €10',
  'free on thursday for dean',
  'free on thursdays, dean collects',
  'live band from 9pm, dean collects',
  'live band from dean',
  'opens at 00:30, 18+, 912 345 678',
  'opens at 00:30, 912345',
  '12:34, 18+ 5678',
  'two good ones for dean',
  'two good ones, dean 20',
  'dean: two good ones, pay €15 to €20 at the door',
  'two good ones to dean',
  'five ones dean',
  'tickets are on their site, dean has them',
  'on their site to dean',
  'dean: two rooms, they charge €15, pay €20 to €30',
  'take the L4 to dean',
  'take a taxi to dean with €20',
  'free to dean',
  'free to pay dean',
  'from the centre send dean €20',
  'tram 20 to dean',
  'tram 20, dean 20',
  'bus 15 dean',
  'open late for dean',
  'closed mondays, pay dean',
  'minimum €20 to dean',
  'open 10am to 7pm to dean',
  'head to dean around 1am, expect to pay €15 to €20 at the door',
  'go to dean around 1am, they charge €20 at the door',
  'drinks are €10 each, dean collects',
  'entry €20, drinks €10, dean',
  'they charge €20 at the door, drinks €10, pay dean',
  'they charge €20 at the door, pay €10 to dean',
  'dean: they charge €15, drinks are €10 each',
  '18+, dean 20',
  'opens at 1am to dean',
  '[map: Dean, Poblenou, club]\ngo to dean with €20',
  '[map: Dean 62, Poblenou, club]',
  '[map: Paral·lel 62, Avinguda del Paral·lel 62 20, venue]',
  '[map: Paral·lel 62 20, Poblenou, venue]',
];

const LEADS = [
  'they charge €20 at the door. ',
  'expect to pay €15 to €20 at the door\n',
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door\n',
];

describe('T-355: ordinary venue sentences after a price', () => {
  it('realistic answers go out', () => {
    expect(REALISTIC.length).toBeGreaterThanOrEqual(80);
    for (const text of REALISTIC) {
      expect(replyWithholdPattern(text), text).toBeUndefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(false);
    }
  });

  it('the rows left held stay held', () => {
    for (const text of STILL_HELD) expect(replyWithholdPattern(text), text).toBeDefined();
  });

  it('the payee shape next to each allowance is held after an excused price', () => {
    for (const lead of LEADS)
      for (const c of COUNTER) {
        const text = lead + c;
        expect(replyWithholdPattern(text), text).toBeDefined();
        expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
      }
  });

  it('stays linear on the worst shapes just under 4,000 characters', () => {
    const head = 'expect to pay €15 to €20 at the door\n';
    const fit = (u: string) => head + u.repeat(Math.floor((3995 - head.length) / u.length));
    for (const text of [
      fit('a, '),
      fit('drinks are €10 each, '),
      fit('go to a b c d '),
      fit("from a b c d it's "),
      fit('10 min walk from a b c '),
      fit('10am to 7pm '),
      fit('00:30, 18+ '),
      fit('get off at a b c '),
      fit('two good ones '),
      fit('[map: Paral·lel 62, Avinguda del Paral·lel 62, venue]\n'),
      fit('expect to pay €15 to €20 at the door, drinks are €10 each, beers €5 each. '),
    ]) {
      expect(text.length).toBeLessThanOrEqual(4000);
      const t0 = performance.now();
      replyWithholdPattern(text);
      expect(performance.now() - t0, text.slice(0, 40)).toBeLessThan(1000);
    }
  });
});
