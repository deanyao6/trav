import { describe, expect, it } from 'vitest';
import { receiptOccurredAt } from './receiptDate.js';

const lisbon = { startDate: '2026-12-13', endDate: '2026-12-17', timeZone: 'Europe/Lisbon' };
const dec3trip = { startDate: '2026-12-01', endDate: '2026-12-06', timeZone: 'Europe/Lisbon' };

describe('receiptOccurredAt (T-236 S1)', () => {
  it('an April-dated receipt sent on Dec 14 is logged when it was sent', () => {
    const sent = '2026-12-14T16:00:00Z';
    expect(receiptOccurredAt('2026-04-16T23:02:00+01:00', sent, lisbon)).toBe(sent);
  });

  it('keeps a printed date inside the trip and the last 2 days, with its time', () => {
    expect(receiptOccurredAt('2026-12-14T13:05:00Z', '2026-12-14T16:00:00Z', lisbon)).toBe(
      '2026-12-14T13:05:00Z',
    );
  });

  it('a receipt from last night sent at 09:00 keeps last night', () => {
    expect(receiptOccurredAt('2026-12-13T22:40:00Z', '2026-12-14T09:00:00Z', lisbon)).toBe(
      '2026-12-13T22:40:00Z',
    );
  });

  it('03/12/2026 read either way, sent Dec 3, lands on Dec 3', () => {
    const sent = '2026-12-03T15:00:00Z';
    // read correctly as Dec 3
    expect(receiptOccurredAt('2026-12-03T13:10:00Z', sent, dec3trip)).toBe('2026-12-03T13:10:00Z');
    // misread as March 12: the swap is the sent day, so it is used (time kept)
    expect(receiptOccurredAt('2026-03-12T13:10:00Z', sent, dec3trip)).toBe('2026-12-03T13:10:00Z');
  });

  it('a swap to the day before the photo is kept; a swap further back is not', () => {
    const sent = '2026-12-04T10:00:00Z';
    expect(receiptOccurredAt('2026-03-12T21:00:00Z', sent, dec3trip)).toBe('2026-12-03T21:00:00Z');
    // swapped reading Dec 2 is 2 days before: the plain rule would allow 2 days, the swap only 1
    expect(receiptOccurredAt('2026-02-12T21:00:00Z', sent, dec3trip)).toBe(sent);
  });

  it('rejects a printed date in the future, and a future time on today', () => {
    const sent = '2026-12-14T12:00:00Z';
    expect(receiptOccurredAt('2026-12-15T09:00:00Z', sent, lisbon)).toBe(sent);
    expect(receiptOccurredAt('2026-12-14T20:00:00Z', sent, lisbon)).toBe(sent);
  });

  it('rejects a date more than 2 days old, or before the trip', () => {
    expect(receiptOccurredAt('2026-12-13T12:00:00Z', '2026-12-16T12:00:00Z', lisbon)).toBe(
      '2026-12-16T12:00:00Z',
    );
    // the night before the trip starts
    expect(receiptOccurredAt('2026-12-12T22:00:00Z', '2026-12-13T09:00:00Z', lisbon)).toBe(
      '2026-12-13T09:00:00Z',
    );
  });

  it('no printed date, or a garbled one, uses the send time', () => {
    const sent = '2026-12-14T12:00:00Z';
    expect(receiptOccurredAt(undefined, sent, lisbon)).toBe(sent);
    expect(receiptOccurredAt('not a date', sent, lisbon)).toBe(sent);
    expect(receiptOccurredAt('2026-13-45T10:00:00Z', sent, lisbon)).toBe(sent);
  });

  it('a same day and month (12/12) has no swap to try', () => {
    const sent = '2026-12-14T12:00:00Z';
    expect(receiptOccurredAt('2026-12-12T10:00:00Z', sent, lisbon)).toBe(sent);
  });
});
