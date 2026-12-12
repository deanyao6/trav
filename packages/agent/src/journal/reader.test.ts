import { describe, expect, it } from 'vitest';
import { parseForgetPlace, parseJournalAsk } from './answer.js';
import { neverAVisit, readJournalLine } from './reader.js';

const TZ = 'Europe/Lisbon';
// Thursday 2026-04-16, trip day 2.
const at = (hhmm: string, day = '2026-04-16'): string => `${day}T${hhmm}:00+01:00`;
const ctx = (hhmm = '15:00', day?: string) => ({
  at: at(hhmm, day),
  timeZone: TZ,
  tripStart: '2026-04-15',
});

const brief = (text: string, c = ctx()) =>
  readJournalLine(text, c).map((f) => ({
    place: f.place,
    status: f.status,
    date: f.localDate,
    kind: f.kind,
    tod: f.timeOfDay,
    ...(f.note !== undefined ? { note: f.note } : {}),
  }));

describe('readJournalLine: visits', () => {
  it.each([
    ['just left the tile museum', 'tile museum', 'done', '2026-04-16'],
    ['dinner at Ramiro tonight was unreal', 'Ramiro', 'done', '2026-04-16'],
    ['lunch at time out market was great', 'time out market', 'done', '2026-04-16'],
    ['we went to Belém Tower this morning', 'Belém Tower', 'done', '2026-04-16'],
    ['had coffee at A Brasileira', 'A Brasileira', 'done', '2026-04-16'],
    ['we did the LX Factory yesterday, kinda meh', 'LX Factory', 'done', '2026-04-15'],
    ["we're at Miradouro da Graça", 'Miradouro da Graça', 'done', '2026-04-16'],
  ])('%s', (text, place, status, date) => {
    const [f] = brief(text);
    expect(f).toMatchObject({ place, status, date });
  });

  it("keeps the member's own few words and the meal time", () => {
    expect(brief('dinner at Ramiro tonight was unreal')[0]).toMatchObject({
      note: 'unreal',
      kind: 'meal',
      tod: 'evening',
    });
    expect(brief('lunch at time out market was great')[0]).toMatchObject({
      note: 'great',
      tod: 'midday',
    });
    expect(brief('had coffee at A Brasileira')[0]?.kind).toBe('cafe');
    expect(brief('just left the tile museum')[0]).toMatchObject({
      kind: 'sight',
      tod: 'afternoon',
    });
  });

  it('"just left Ramiro" at 00:40 is the evening before', () => {
    expect(brief('just left Ramiro', ctx('00:40', '2026-04-17'))[0]).toMatchObject({
      date: '2026-04-16',
      tod: 'late',
    });
  });
});

describe('readJournalLine: plans and cancellations', () => {
  it.each([
    ["we're doing Sintra tomorrow", 'Sintra', '2026-04-17'],
    ["let's go to Cascais on saturday", 'Cascais', '2026-04-18'],
    ['dinner at Ramiro tomorrow at 8', 'Ramiro', '2026-04-17'],
    ['heading to the Oceanário', 'Oceanário', '2026-04-16'],
  ])('%s', (text, place, date) => {
    expect(brief(text)[0]).toMatchObject({ place, status: 'planned', date });
  });

  it.each([
    ["sintra's off", 'sintra'],
    ['not doing Sintra anymore', 'Sintra'],
    ['skip Cascais, too far', 'Cascais'],
    ['no Sintra tomorrow', 'Sintra'],
  ])('%s', (text, place) => {
    expect(brief(text)[0]).toMatchObject({ place, status: 'off' });
  });
});

describe('readJournalLine: not facts', () => {
  it.each([
    'should we go to Sintra tomorrow?',
    'have we been to the tile museum',
    'we could do Sintra tomorrow',
    'maybe dinner at Ramiro tonight',
    'never been to Belém Tower',
    'just left the hotel',
    'went to bed',
    'dinner was great',
    'did you see that',
    'lol',
    'I paid €84',
  ])('%s', (text) => {
    expect(brief(text)).toEqual([]);
  });
});

// T-234 r2 #2: a wrong memory is worse than a missing one. None of these may
// record a visit or a plan (the reviewer's strings, verbatim).
describe('readJournalLine: things that did not happen (T-234 r2)', () => {
  it.each([
    'dad wants dinner at Ramiro tonight, I said no',
    'the guy at the hotel said dinner at Ramiro is a must',
    'my friend had dinner at Belcanto last year',
    'Sarah went to Belcanto last week',
    'no way we are doing dinner at Ramiro',
    'nah, dinner at Ramiro is a no',
    'went to Belcanto but it was closed',
    'we should NOT go to Belcanto',
    'maybe Belcanto tomorrow?',
    'Belcanto was closed',
    'we went to Ramiro? no',
    'heard dinner at Ramiro is great',
    'the concierge recommended dinner at Ramiro',
    'Ramiro was fully booked',
    'we went to Belcanto back in 2019',
  ])('%s', (text) => {
    expect(brief(text).filter((f) => f.status !== 'off')).toEqual([]);
  });

  // Round 3 #1: they did not get in, or are joking. No visit to the named place.
  it.each([
    ['dinner at Ramiro was booked out so we ate at the hotel', 'Ramiro'],
    ['we tried the castle but the queue was mental', 'castle'],
    ['just left the hotel for Belém', 'Belém'],
    ['dinner at Ramiro was a bust, they lost our booking', 'Ramiro'],
    ['we tried Ramiro, queue round the block', 'Ramiro'],
    ['lunch at Time Out Market was packed so we left', 'Time Out Market'],
    ['we tried getting into Pena but it was rammed', 'Pena'],
    ['we went to Sintra! jk its pouring', 'Sintra'],
    ['we tried Ramiro', 'Ramiro'],
    ['Ramiro was full', 'Ramiro'],
    ['heading to Belém for lunch, the hotel was fine', 'hotel'],
  ])('r3: %s records no visit to %s', (text, place) => {
    const facts = brief(text);
    expect(facts.filter((f) => f.status === 'done')).toEqual([]);
    expect(
      facts.some((f) => f.place.toLowerCase().includes(place.toLowerCase()) && f.status !== 'off'),
    ).toBe(place === 'Belém' && text.startsWith('heading'));
  });

  it('r3: "just left the hotel for Belém" names neither place', () => {
    expect(brief('just left the hotel for Belém')).toEqual([]);
  });

  // Round 3 #2: true first-person visits the rules now catch.
  it.each([
    ['we walked up to the castle this morning', 'castle'],
    ['me and dad did the tile museum', 'tile museum'],
    ['coffee at A Brasileira this morning', 'A Brasileira'],
    ['we went up to the Castelo de São Jorge', 'Castelo de São Jorge'],
    ['went to the fado show at Clube de Fado last night', 'Clube de Fado'],
    ['we went to Belém, so full now lol', 'Belém'],
    ['loved Belém Tower. what is next?', 'Belém Tower'],
  ])('r3: %s is a visit to %s', (text, place) => {
    expect(brief(text)[0]).toMatchObject({ place, status: 'done' });
  });

  it('r3: "dad loved the Oceanário" is left to the fast model', () => {
    expect(brief('dad loved the Oceanário')).toEqual([]);
  });

  it('r3: "coffee at X this morning" said in the morning is not yet a visit', () => {
    expect(brief('coffee at A Brasileira this morning', ctx('09:00'))).toEqual([]);
  });

  it('r3: a "?" voids only its own clause', () => {
    expect(brief('we went to Ramiro? no')).toEqual([]);
    expect(brief('maybe Belcanto tomorrow?')).toEqual([]);
  });

  // Round 3 #3: plain-chat cancellations.
  it.each(['sintra was cancelled', 'sintra got cancelled', 'forget sintra', 'forget about Sintra'])(
    'r3: %s marks the plan off',
    (text) => {
      expect(brief(text)).toMatchObject([{ status: 'off' }]);
      expect(brief(text)[0]!.place.toLowerCase()).toBe('sintra');
    },
  );

  it('r3: the never-a-visit backstop for the fast model', () => {
    expect(neverAVisit('we went to Sintra! jk its pouring')).toBe(true);
    expect(neverAVisit('Ramiro was fully booked')).toBe(true);
    expect(neverAVisit('maybe Belcanto tomorrow?')).toBe(true);
    expect(neverAVisit('we went to Belém, so full now lol')).toBe(false);
    expect(neverAVisit('loved Belém Tower. what is next?')).toBe(false);
  });

  // Round 4 #1: leaving for a place is going there, not having been.
  it.each([
    ['ok we left for Sintra, train at 9:40', 'Sintra'],
    ['leaving for Belém now', 'Belém'],
    ['left to Cascais at 9', 'Cascais'],
  ])('r4: %s is at most a plan for today', (text, place) => {
    expect(brief(text)).toEqual([
      expect.objectContaining({ place, status: 'planned', date: '2026-04-16' }),
    ]);
  });

  it('r4: "we did the castle, then left for Alfama": the castle is done, Alfama only planned', () => {
    const facts = brief('we did the castle, then left for Alfama');
    expect(facts.find((f) => f.place === 'castle')?.status).toBe('done');
    expect(facts.find((f) => f.place === 'Alfama')?.status).toBe('planned');
    expect(facts.some((f) => /^(?:for|to)\b/i.test(f.place))).toBe(false);
  });

  it('r4: no place name starts with for/to/towards/from', () => {
    for (const text of [
      'ok we left for Sintra, train at 9:40',
      'we did the castle, then left for Alfama',
      'leaving for Belém now',
      'left to Cascais at 9',
      'just left towards Belém',
      'just left from Rossio',
    ])
      for (const f of brief(text)) expect(f.place, text).not.toMatch(/^(?:for|to|towards|from)\b/i);
  });

  it('r4: "we left Belém at 5 after the tower" stays a Belém visit', () => {
    expect(brief('we left Belém at 5 after the tower')).toEqual([
      expect.objectContaining({ place: 'Belém', status: 'done' }),
    ]);
  });

  // Round 4 #2
  it.each([
    'we are in line for Ramiro',
    'we are in the queue for Ramiro',
    'queueing for Ramiro',
    'loved Ramiro on Netflix',
    'saw Sintra from the plane',
    'we saw the Pena Palace from the train',
    'I loved Fado on the radio',
  ])('r4: %s records nothing', (text) => {
    expect(brief(text)).toEqual([]);
  });

  it('r4: "we stopped at Manteigaria on the way back" is a Manteigaria visit', () => {
    expect(brief('we stopped at Manteigaria on the way back')).toEqual([
      expect.objectContaining({ place: 'Manteigaria', status: 'done' }),
    ]);
  });

  // Round 4 #3: a wait that ended well is still a visit.
  it.each([
    ['waited 10 min then got a table at Ramiro, amazing', 'Ramiro'],
    ['ate at Cervejaria Ramiro, waited an hour but worth it', 'Cervejaria Ramiro'],
    ['we went to Jerónimos this morning, worth the wait', 'Jerónimos'],
    ['visited Alfama, waiting for dad at the bottom now', 'Alfama'],
    ['saw the monastery, then we left', 'monastery'],
    ['went to Feitoria, cant wait to go back', 'Feitoria'],
    ['went to the Gulbenkian, no queue at all', 'Gulbenkian'],
  ])('r4: %s is a visit to %s', (text, place) => {
    expect(brief(text)).toEqual([expect.objectContaining({ place, status: 'done' })]);
  });

  it.each([
    'Sarah waited then got a table at Ramiro',
    'my friend waited then got a table at Ramiro',
    'we waited for a table at Ramiro',
    'we tried Ramiro but the wait was 2 hours',
  ])("r4: %s is still not the group's visit", (text) => {
    expect(brief(text).filter((f) => f.status === 'done')).toEqual([]);
  });

  it('"skip X" is at most a cancellation, never a visit or a plan', () => {
    expect(brief('skip Belcanto').map((f) => f.status)).toEqual(['off']);
  });

  it('place names stop at time phrases', () => {
    expect(brief('we went to Ramiro last night, so good')[0]?.place).toBe('Ramiro');
    expect(brief('finally had dinner at Ramiro')[0]?.place).toBe('Ramiro');
  });

  it('clear first-person past still records', () => {
    expect(brief('we went to Belcanto, unreal')[0]).toMatchObject({
      place: 'Belcanto',
      status: 'done',
    });
    expect(brief('I had dinner at Ramiro')[0]).toMatchObject({ place: 'Ramiro', status: 'done' });
    expect(brief('dad and i just left the tile museum')[0]).toMatchObject({
      place: 'tile museum',
      status: 'done',
    });
  });
});

describe('journal asks', () => {
  it.each([
    ['@trav where did we eat last night', { kind: 'day', filter: 'eat' }],
    ['@trav what did we do tuesday?', { kind: 'day', filter: 'all' }],
    ['@trav where did we go yesterday', { kind: 'day', filter: 'all' }],
    ['@trav have we been to time out market', { kind: 'been', query: 'time out market' }],
    ['@trav did we already go to Belém Tower?', { kind: 'been', query: 'belém tower' }],
    ['@trav where have we been so far', { kind: 'so_far' }],
    ['@trav what was that place with the octopus', { kind: 'describe', words: ['octopus'] }],
  ])('%s', (text, want) => {
    expect(parseJournalAsk(text)).toMatchObject(want);
  });

  it.each([
    '@trav where should we eat tonight',
    '@trav what should we do tomorrow',
    '@trav settle now',
  ])('%s is not a journal ask', (text) => {
    expect(parseJournalAsk(text)).toBeUndefined();
  });

  it('forget <place>, never forget me / my data / this trip / it', () => {
    expect(parseForgetPlace('@trav forget Time Out Market')).toBe('Time Out Market');
    expect(parseForgetPlace('@trav forget about the tile museum')).toBe('tile museum');
    for (const t of [
      '@trav forget me',
      '@trav forget my data',
      '@trav forget this trip',
      '@trav forget it',
      '@trav forget my prefs',
    ])
      expect(parseForgetPlace(t), t).toBeUndefined();
  });
});
