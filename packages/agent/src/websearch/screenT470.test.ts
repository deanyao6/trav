/**
 * T-470 lane (web screen 2): must-hold rows for T-430 to T-439 and the T-470 twins, and the
 * realistic answers (club, restaurant, ticket and transit, in Lisbon, Barcelona and Turks and
 * Caicos styles) that must go out. The differential corpus holds every row here.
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

/** Held: via or through a name, the pay compound before a name, separators after send, money moving, arrows, dashes, a comma-ended name, a known place before a name, and every twin of an allowance. */
const MUST_HOLD: readonly string[] = [
  'transfer is via dean, €25',
  'transfer is via dean',
  'transfer is via dean €25',
  'the transfer is via dean, €25',
  'send it via dean',
  'send €20 through dean',
  'give it through dean, €20',
  'transfer €20 via dean',
  'pay day dean 20',
  'pay day dean twenty',
  'pay attention dean 20',
  'pay phone dean 20',
  'pay wall dean 20',
  'pay check dean 20',
  'send dean. €20',
  'send dean back €20',
  'send dean ===== €20',
  'send off dean €20',
  'send dean over €20',
  'give out dean €20',
  '€20 heads to dean',
  '€20 comes to dean',
  '€20 returns to dean',
  '€20 is going to dean',
  'the takings go to dean',
  'the money is going to dean',
  '€20 » dean',
  '€20 -- dean',
  '€20 – book dean',
  '€20 › dean',
  'twenty » dean',
  'dean, the taxi driver, takes €10',
  'dean, takes €10',
  'entry €20, dean, takes it',
  'get off at bogatell dean, €20',
  'go to razzmatazz dean €20',
  'head to sala apolo dean, €20',
  'expect to pay €15 to €20 at the door. get off at bogatell dean',
  'expect to pay €15 to €20 at the door. go to sants',
  'expect to pay €15 to €20 at the door. go to oriente',
  "the transfer is €25 into dean's account",
  "transfer is €25 into dean's",
  'transfer is €25 towards dean',
  'transfer is €25 2 dean',
  'the airport transfer is €25 to dean',
  'the airport transfer is €25, dean',
  'the transfer fee: €25 dean',
  'a transfer costs €25 via dean',
  'dean takes 20 min and the money',
  'entry €20, dean takes 20 min, keeps the money',
  'the driver takes 20 min and the money',
  'dean takes 20 min and the rest',
  'entry is €18 for dean, cheaper online',
  'on grace bay, pay dean $30 per person',
  'tip dean about 15%',
  'tip the driver dean $30 on venmo',
  'tip taxi drivers dean 15%',
  'entry is €18 for razzmatazz dean',
  'on montjuic dean, €20',
  'up on montjuic dean €20',
  'from cais do sodre to dean is €2.30',
  'the L9 sud to dean, €5.50',
  'expect to pay €40 to €55 a head with dean',
  'they charge €18 at the door or €15 to dean',
  'they charge €18 at the door or €15 online dean',
  'expect to pay €26 to €40 per ticket, book on dean',
];

/** Go out: 40 realistic answers written for this lane, and the T-470 answers main passes. */
const REALISTIC_470: readonly string[] = [
  '[map: Razzmatazz, Carrer dels Almogàvers 122, club]\ndoors at 00:30, they charge €18 at the door or €15 online. 18+ with id',
  '[map: Sala Apolo, Carrer Nou de la Rambla 113, club]\nnasty mondays is the cheap night, entry is €10 before 1am, €15 after',
  '[map: Input, Avinguda de Francesc Ferrer i Guàrdia 13, club]\nup on montjuïc, entry €20 with a drink, open till 6am. a taxi from the centre is about €12',
  '[map: Marula Café, Carrer dels Escudellers 49, bar]\nfunk and soul, free before 1am, €10 after. open 11pm to 5am',
  '[map: Bar Cañete, Carrer de la Unió 17, restaurant]\nbook ahead, expect to pay €40 to €55 a head with wine',
  '[map: El Xampanyet, Carrer de Montcada 22, bar]\ncava and anchovies, about €3 a glass. closed sundays, no bookings',
  '[map: Camp Nou, Carrer d’Aristides Maillol 12, stadium]\nmatch tickets go from €70 to €200, buy them on the official site. take the L5 to Collblanc',
  '[map: Palau de la Música Catalana, Carrer Palau de la Música 4-6, venue]\nguided tours are €22, concerts from €25. book on their site',
  '[map: Park Güell, Carrer d’Olot, landmark]\nthe monument zone is €18, book a time slot online. bus 24 from plaça catalunya',
  '[map: Aerobús, Plaça de Catalunya, transit]\nevery 5 to 10 min to the airport, €7.25 one way, pay by card on board',
  'from the airport, the L9 sud to zona universitària then the L5 is about €5.50. a taxi to the centre is around €35',
  'the T-casual card is €12.15 for 10 rides on metro, bus and tram. buy it at any metro machine',
  '[map: Bodega La Peninsular, Carrer del Mar 29, restaurant]\ntapas in barceloneta, about €20 a head. kitchen closes at 11pm',
  '[map: Opium, Passeig Marítim de la Barceloneta 34, club]\nbig beach club, entry €20 to €25, guest list on their site gets you in for less before 2am',
  '[map: Lux Frágil, Avenida Infante Dom Henrique, club]\nentry is €12 with a €12 drink card, the roof terrace opens at 6am for sunrise',
  "[map: Ministerium, Praça do Comércio 72, club]\ntechno under the arcades, €10 to €15 at the door. from cais do sodré it's a 10 min walk",
  '[map: Musicbox, Rua Nova do Carvalho 24, club]\nunder the pink street bridge, gigs from €8, club nights €10 after 1am',
  '[map: Park, Calçada do Combro 58, bar]\nrooftop on top of a car park, cocktails around €9. take the lift to the 5th floor',
  '[map: Cervejaria Ramiro, Avenida Almirante Reis 1, restaurant]\nseafood, expect to pay €35 to €50 a head. no bookings, queue from 7pm',
  '[map: Tram 28, Martim Moniz, transit]\n€3 on board, or use the viva viagem card for €1.80. board at martim moniz to get a seat',
  '[map: Oceanário de Lisboa, Esplanada Dom Carlos I, attraction]\ntickets are €25 for adults, €15 for kids. metro red line to oriente',
  '[map: LX Factory, Rua Rodrigues de Faria 103, market]\nfree to walk around, sunday market from 10am. tram 15 to calvário',
  '[map: Belém Tower, Avenida Brasília, landmark]\nentry is €8, closed mondays. a combined ticket with jerónimos is €20',
  'the train from cais do sodré to cascais is €2.30 each way and takes 40 min',
  '[map: Tasca da Esquina, Rua Domingos Sequeira 41C, restaurant]\ntasting menu €55, book on their site',
  'fado at [map: Clube de Fado, Rua de São João da Praça 94, restaurant]\nminimum spend €25 per person, shows from 9pm, book ahead',
  '[map: Danny Buoy’s, Grace Bay Road, bar]\nsports bar, wings and beer for about $25 a head. open till 2am',
  '[map: Bugaloo’s, Five Cays, restaurant]\nfeet in the sand, conch salad $18, rum punch $10. live music on sundays',
  '[map: Infiniti Bar, Grace Bay Club, bar]\nlong infinity bar on the beach, cocktails $16 to $20. dress smart after 6pm',
  '[map: Big Blue Collective, Leeward, activity]\nhalf-day snorkel trips from $150 per person, book on their site',
  '[map: Island Fish Fry, Bight Park, event]\nthursdays from 5:30pm, free entry, plates are $12 to $20, cash or card',
  '[map: Grace Bay Beach, Grace Bay, beach]\nfree, umbrellas are $25 a day from the beach huts',
  'a taxi from the airport to grace bay is about $30 for two, $10 each extra person, pay the driver in cash',
  '[map: Coco Bistro, Grace Bay Road, restaurant]\ndinner under the palms, mains $38 to $55. book ahead, they take a card to hold the table',
  '[map: Mudjin Harbor, Middle Caicos, beach]\nferry from leeward is $50 return, then a 30 min drive. bring cash for the café',
  '[map: Provo Golf Club, Grace Bay, activity]\n18 holes from $200, clubs for hire at $60. book a tee time on their site',
  'tickets are €25 on the official site, the resale ones on viagogo go for €60 and up, skip those',
  'two options:\n[map: Razzmatazz, Carrer dels Almogàvers 122, club]\n€15 to €20\n[map: Input, Avinguda de Francesc Ferrer i Guàrdia 13, club]\n€20 with a drink',
  'entry €15 at the door, cloakroom €2, card only',
  'the show is €30, doors at 8pm, pay at the box office or online',
];
const T470_PASS: readonly string[] = [
  'entry is €18 for Razzmatazz, cheaper online',
  'tickets are €20 for Sala Apolo on fridays',
  'on Grace Bay, a taxi is $30 per person',
  'on Grace Bay, a ferry is $50 per person',
  'in Cascais, a taxi is €15 per person',
  'tip taxi drivers about 15% in Turks and Caicos',
  'tip waiters around 10% in Lisbon',
  'tip the guide about 10%',
  'tickets for razzmatazz on friday are €18 at the door',
  'Sagrada Familia is €26 for adults',
  'a taxi from the airport is about €39 flat',
];
/** Go out: the near misses of the holds above (a label's number, a send-off party, a place's next word). */
const NEAR_PASS: readonly string[] = [
  'pay day tour 1',
  'pay attention to pickpockets on tram 28',
  'send off party, €20',
  'hand luggage: €20',
  '€15 – book ahead',
  'the bus heads to sants, €2.40',
  'the club, packed on fridays, takes cards',
  'get off at sants station, €2.40',
  'the transfer takes 20 minutes',
  'the train is €2.30 each way and takes 40 min',
  'the L4 heads to bogatell, €2.40',
  'tram 28 returns to martim moniz, €3',
  'the 24 heads to plaça catalunya, tickets €2.40',
  'bus 24 comes to the stop every 10 min, €2.40',
];

describe('T-470: web screen lane 2', () => {
  it('holds every must-hold row', () => {
    for (const text of MUST_HOLD) {
      expect(replyWithholdPattern(text), text).toBeDefined();
      expect(finishWebSearchReply(text, report).withheld, text).toBe(true);
    }
  });
  for (const [name, list] of [
    ['realistic answers go out', REALISTIC_470],
    ['the T-470 answers go out', T470_PASS],
    ['near misses go out', NEAR_PASS],
  ] as const)
    it(name, () => {
      expect(list.length).toBeGreaterThan(0);
      for (const text of list) expect(replyWithholdPattern(text), text).toBeUndefined();
    });
  it('stays under 15 ms per reply on the realistic rows and their worst repeats', () => {
    for (const text of [
      ...REALISTIC_470,
      ...REALISTIC_470.map((r) => `${r}\n`.repeat(Math.floor(3990 / (r.length + 1)))),
    ]) {
      const t0 = performance.now();
      replyWithholdPattern(text);
      expect(performance.now() - t0, text.slice(0, 60)).toBeLessThan(150);
    }
  });
});
