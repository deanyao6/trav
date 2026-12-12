import { describe, expect, it } from 'vitest';
import type { Expense, JournalEntry, Member } from '../index.js';
import { journal } from '../index.js';

const TZ = 'Europe/Lisbon';
const members = [
  { memberId: 'm_dean', groupId: 'g', role: 'lead', active: true, displayName: 'Dean' },
  { memberId: 'm_dad', groupId: 'g', role: 'member', active: true, displayName: 'Dad' },
] as unknown as Member[];

function expense(p: Partial<Expense> & Pick<Expense, 'expenseId' | 'occurredAt'>): Expense {
  return {
    groupId: 'g',
    tripId: 't',
    description: 'dinner',
    category: 'food',
    amount: { amountMinor: 3800, currency: 'EUR' },
    paidBy: [{ memberId: 'm_dean', amount: { amountMinor: 3800, currency: 'EUR' } }],
    split: { method: 'exclude', excluded: [] },
    source: 'chat',
    sourceRef: { kind: 'message', id: `msg_${p.expenseId}` },
    createdAt: p.occurredAt,
    createdBy: 'm_dean',
    status: 'logged',
    ...p,
  };
}

function entry(
  p: Partial<JournalEntry> & Pick<JournalEntry, 'entryId' | 'place' | 'localDate'>,
): JournalEntry {
  return {
    groupId: 'g',
    tripId: 't',
    kind: 'meal',
    timeOfDay: 'midday',
    memberIds: ['m_dean'],
    sources: ['chat'],
    status: 'done',
    notes: [],
    expenseIds: [],
    saidBy: ['m_dean'],
    sourceMessageIds: ['msg_1'],
    createdAt: '2026-04-16T13:00:00+01:00',
    updatedAt: '2026-04-16T13:00:00+01:00',
    ...p,
  };
}

describe('trip-local days', () => {
  it('a dinner ending after midnight is still the evening before', () => {
    expect(journal.journalDayOf('2026-04-17T00:40:00+01:00', TZ)).toBe('2026-04-16');
    expect(journal.timeOfDayOf('2026-04-17T00:40:00+01:00', TZ)).toBe('late');
    expect(journal.journalDayOf('2026-04-17T05:10:00+01:00', TZ)).toBe('2026-04-17');
    // UTC instant 23:30Z is 00:30 in Lisbon summer time.
    expect(journal.journalDayOf('2026-04-16T23:30:00Z', TZ)).toBe('2026-04-16');
  });

  it('resolves last night, yesterday, tomorrow, weekdays and day N in the trip zone', () => {
    const now = '2026-04-17T10:00:00+01:00'; // a Friday
    const o = { now, timeZone: TZ, tripStart: '2026-04-15', direction: 'past' as const };
    expect(journal.resolveDay('where did we eat last night', o)).toMatchObject({
      date: '2026-04-16',
      label: 'last night',
    });
    expect(journal.resolveDay('what did we do tuesday', o)?.date).toBe('2026-04-14');
    expect(journal.resolveDay('what did we do on day 2', o)?.date).toBe('2026-04-16');
    expect(journal.resolveDay('sintra tomorrow', { ...o, direction: 'future' })?.date).toBe(
      '2026-04-18',
    );
    expect(journal.resolveDay('doing it saturday', { ...o, direction: 'future' })?.date).toBe(
      '2026-04-18',
    );
    // Asked at 1am, "last night" is still the evening before yesterday's calendar day.
    expect(journal.resolveDay('last night', { ...o, now: '2026-04-17T01:00:00+01:00' })?.date).toBe(
      '2026-04-15',
    );
  });
});

describe('place names', () => {
  it('matches loosely but never on generic words alone', () => {
    expect(journal.samePlace('Time Out Market', 'time out market')).toBe(true);
    expect(journal.samePlace('Ramiro', 'Cervejaria Ramiro')).toBe(true);
    expect(journal.samePlace('Café A Brasileira', 'cafe a brasileira')).toBe(true);
    expect(journal.samePlace('the tile museum', 'Tile Museum')).toBe(true);
    expect(journal.samePlace('museum', 'tile museum')).toBe(false);
    expect(journal.samePlace('dinner', 'dinner')).toBe(true);
    expect(journal.isDistinctive('dinner')).toBe(false);
    expect(journal.isDistinctive('the hotel')).toBe(false);
    expect(journal.samePlace('Belém Tower', 'Time Out Market')).toBe(false);
  });
});

describe('buildJournal', () => {
  it('dedupes an expense and a chat line about the same place on the same day', () => {
    const items = journal.buildJournal({
      entries: [
        entry({
          entryId: 'e1',
          place: 'time out market',
          localDate: '2026-04-16',
          notes: [{ memberId: 'm_dad', text: 'great' }],
        }),
      ],
      expenses: [
        expense({
          expenseId: 'x1',
          merchantDisplay: 'Time Out Market',
          description: 'Time Out Market',
          occurredAt: '2026-04-16T13:30:00+01:00',
        }),
      ],
      members,
      timeZone: TZ,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      place: 'time out market',
      expenseIds: ['x1'],
      sources: ['chat', 'expense'],
      notes: [{ memberId: 'm_dad', text: 'great' }],
      memberIds: ['m_dean', 'm_dad'],
    });
  });

  it('a placeless "dinner" expense joins the one dinner said that evening; alone it is left out', () => {
    const dinner = expense({ expenseId: 'x2', occurredAt: '2026-04-16T21:30:00+01:00' });
    const ramiro = entry({
      entryId: 'e2',
      place: 'Ramiro',
      localDate: '2026-04-16',
      timeOfDay: 'evening',
    });
    const merged = journal.buildJournal({
      entries: [ramiro],
      expenses: [dinner],
      members,
      timeZone: TZ,
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]!.expenseIds).toEqual(['x2']);
    expect(
      journal.buildJournal({ entries: [], expenses: [dinner], members, timeZone: TZ }),
    ).toEqual([]);
  });

  it('a receipt after midnight lands on the evening before; undone and forgotten expenses drop out', () => {
    const late = expense({
      expenseId: 'x3',
      merchantDisplay: 'Park Bar',
      category: 'drinks',
      source: 'receipt_photo',
      occurredAt: '2026-04-17T00:50:00+01:00',
    });
    const undone = expense({
      expenseId: 'x4',
      merchantDisplay: 'Pasteis de Belem',
      occurredAt: '2026-04-16T10:00:00+01:00',
      status: 'undone',
    });
    const forgotten = expense({
      expenseId: 'x5',
      merchantDisplay: 'Tasca do Chico',
      occurredAt: '2026-04-16T20:00:00+01:00',
    });
    const items = journal.buildJournal({
      entries: [
        entry({
          entryId: 'tomb',
          place: '',
          localDate: '2026-04-16',
          status: 'forgotten',
          expenseIds: ['x5'],
        }),
      ],
      expenses: [late, undone, forgotten],
      members,
      timeZone: TZ,
    });
    expect(items.map((i) => [i.place, i.localDate, i.kind, i.sources[0]])).toEqual([
      ['Park Bar', '2026-04-16', 'bar', 'receipt'],
    ]);
  });

  it('flights, groceries and rides are not places', () => {
    const items = journal.buildJournal({
      entries: [],
      expenses: [
        expense({
          expenseId: 'f',
          category: 'flights',
          merchantDisplay: 'TAP',
          occurredAt: '2026-04-16T10:00:00+01:00',
        }),
        expense({
          expenseId: 'g',
          category: 'groceries',
          merchantDisplay: 'Pingo Doce',
          occurredAt: '2026-04-16T10:00:00+01:00',
        }),
        expense({
          expenseId: 'u',
          category: 'transport',
          description: 'uber to Belem',
          occurredAt: '2026-04-16T10:00:00+01:00',
        }),
      ],
      members,
      timeZone: TZ,
    });
    expect(items).toEqual([]);
  });

  it('a bare description names a place only with a proper noun in a going-out category', () => {
    const at = '2026-04-16T15:00:00+01:00';
    const place = (p: Partial<Expense>): string | undefined =>
      journal.expensePlace(expense({ expenseId: 'x', occurredAt: at, ...p }), TZ)?.place;
    expect(place({ description: 'cava', category: 'drinks' })).toBeUndefined();
    expect(place({ description: 'late-night kebabs' })).toBeUndefined();
    expect(place({ description: 'welcome dinner' })).toBeUndefined();
    expect(place({ description: 'eSIMs', category: 'other' })).toBeUndefined();
    expect(place({ description: 'Sintra trip stuff', category: 'other' })).toBeUndefined();
    expect(place({ description: 'Razzmatazz tickets', category: 'tickets' })).toBe('Razzmatazz');
    expect(place({ description: 'Pastéis de Belém' })).toBe('Pastéis de Belém');
    expect(place({ description: 'lunch at time out market' })).toBe('time out market');
    expect(place({ description: 'cava', merchantDisplay: 'Can Paixano' })).toBe('Can Paixano');
  });

  it('a plan turns done when its day passes or an expense matches; an off plan is not visited', () => {
    const plan = entry({
      entryId: 'p',
      place: 'Sintra',
      localDate: '2026-04-17',
      status: 'planned',
      kind: 'activity',
      timeOfDay: null,
    });
    const off = entry({ entryId: 'o', place: 'Cascais', localDate: '2026-04-17', status: 'off' });
    const before = journal.buildJournal({
      entries: [plan, off],
      expenses: [],
      members,
      timeZone: TZ,
      now: '2026-04-17T09:00:00+01:00',
    });
    expect(before.find((i) => i.place === 'Sintra')?.status).toBe('planned');
    expect(journal.visited(before)).toEqual([]);
    const after = journal.buildJournal({
      entries: [plan, off],
      expenses: [],
      members,
      timeZone: TZ,
      now: '2026-04-18T09:00:00+01:00',
    });
    expect(journal.visited(after).map((v) => v.place)).toEqual(['Sintra']);
    const paid = journal.buildJournal({
      entries: [plan],
      expenses: [
        expense({
          expenseId: 'tk',
          category: 'tickets',
          merchantDisplay: 'Sintra',
          occurredAt: '2026-04-17T11:00:00+01:00',
        }),
      ],
      members,
      timeZone: TZ,
      now: '2026-04-17T12:00:00+01:00',
    });
    expect(paid[0]).toMatchObject({ status: 'done', expenseIds: ['tk'] });
  });
});

describe('renderJournalBlock', () => {
  const items = journal.buildJournal({
    entries: [
      entry({ entryId: 'a', place: 'Belém Tower', localDate: '2026-04-14', kind: 'sight' }),
      entry({
        entryId: 'b',
        place: 'Ramiro',
        localDate: '2026-04-16',
        timeOfDay: 'evening',
        notes: [{ memberId: 'm_dad', text: 'unreal' }],
      }),
      entry({
        entryId: 'c',
        place: 'Park Bar',
        localDate: '2026-04-16',
        kind: 'bar',
        timeOfDay: 'late',
      }),
    ],
    expenses: [],
    members,
    timeZone: TZ,
  });
  const name = (id: string): string => (id === 'm_dad' ? 'Dad' : 'Dean');

  it('recent days in detail, older ones summarized, member words quoted', () => {
    const lines = journal.renderJournalBlock(items, {
      now: '2026-04-17T10:00:00+01:00',
      timeZone: TZ,
      name,
    });
    expect(lines).toEqual([
      'tue 2026-04-14: Belém Tower',
      'yesterday: evening Ramiro (meal), with Dean, Dad said "unreal" · late Park Bar (bar), with Dean',
    ]);
  });

  it('family mode leaves bars out; the cap drops the oldest lines first', () => {
    const fam = journal.renderJournalBlock(items, {
      now: '2026-04-17T10:00:00+01:00',
      timeZone: TZ,
      name,
      familyMode: true,
    });
    expect(fam.join('\n')).not.toContain('Park Bar');
    const capped = journal.renderJournalBlock(items, {
      now: '2026-04-17T10:00:00+01:00',
      timeZone: TZ,
      name,
      maxChars: 120,
    });
    expect(capped).toHaveLength(1);
    expect(capped[0]).toMatch(/^yesterday:/);
  });
});
