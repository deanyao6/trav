// T-226 r3 #3: reading corrections, refunds and deletes (the flows run in
// apps/server/src/lisbonFamily.test.ts on a real family pot).
import { describe, expect, it } from 'vitest';
import { parseCorrection } from './correction.js';

describe('parseCorrection', () => {
  it.each([
    [
      '@trav actually the taxi was €40',
      { kind: 'amount', amount: '40', currency: 'EUR', subject: 'taxi' },
    ],
    ['@trav actually the taxi was €40, not €45', { kind: 'amount', amount: '40', subject: 'taxi' }],
    ['@trav the taxi should be €40', { kind: 'amount', amount: '40', subject: 'taxi' }],
    ['@trav it was €40', { kind: 'amount', amount: '40', currency: 'EUR' }],
    ['@trav no, it was 40 euros', { kind: 'amount', amount: '40', currency: 'EUR' }],
    ['@trav actually it was €40', { kind: 'amount', amount: '40' }],
    ['@trav actually the fado tickets were €40', { kind: 'amount', subject: 'fado tickets' }],
    [
      '@trav actually the dinner was 84 not 48 lol',
      { kind: 'amount', amount: '84', subject: 'dinner' },
    ],
    ['@trav actually the dinner and the taxi were 84 and 12', { kind: 'unclear' }],
    ['@trav make that €35.50', { kind: 'amount', amount: '35.50' }],
    [
      '@trav change the museum tickets to €42',
      { kind: 'amount', amount: '42', subject: 'museum tickets' },
    ],
    ['@trav got a €20 refund for the dinner', { kind: 'refund', amount: '20', subject: 'dinner' }],
    ['@trav we got €20 back on the taxi', { kind: 'refund', amount: '20', subject: 'taxi' }],
    ['@trav the museum refunded us €10', { kind: 'refund', amount: '10', subject: 'museum' }],
    ['@trav delete the taxi', { kind: 'delete', subject: 'taxi' }],
    ['@trav remove the fado dinner', { kind: 'delete', subject: 'fado dinner' }],
  ])('%s', (text, want) => {
    expect(parseCorrection(text)).toMatchObject(want);
  });

  it('a bare amount is a correction only as a reply to a logged line', () => {
    expect(parseCorrection('@trav €40')).toBeUndefined();
    expect(parseCorrection('@trav €40', { replyToLogged: true })).toMatchObject({
      kind: 'amount',
      amount: '40',
    });
  });

  it.each([
    '@trav I paid €45 for the taxi',
    '@trav dinner was €84, split with everyone',
    '@trav the budget should be €2000',
    '@trav what was the taxi',
    '@trav budget 1500',
    '@trav undo',
    '@trav delete it',
    '@trav it was amazing',
  ])('not a correction: %s', (text) => {
    expect(parseCorrection(text)).toBeUndefined();
  });
});
