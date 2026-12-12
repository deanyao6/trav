import { describe, expect, it } from 'vitest';
import { parseForgetPlace, parseJournalAsk } from './answer.js';
import { readJournalLine } from './reader.js';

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
