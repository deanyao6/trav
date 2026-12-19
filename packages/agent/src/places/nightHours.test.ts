import { describe, expect, it } from 'vitest';
import { nightClockIn } from './nightHours.js';

describe('T-364 r2: a 9pm-to-4am clock time, written any way', () => {
  it.each([
    '9pm',
    'at 9 pm',
    '10:30pm',
    '11 p.m.',
    '12am',
    '1 am',
    '2:15 a.m.',
    '4am',
    '21:00',
    '22.30',
    '23h15',
    '00:30',
    '03:00',
    'midnight',
    'after 10',
    'after eleven',
    'AFTER 9',
  ])('%j: night', (t) => {
    expect(nightClockIn(`open ${t} too`)).toBe(true);
  });

  it.each([
    '8pm',
    '7:30 pm',
    '12pm',
    '5am',
    '9am',
    '10:30 am',
    '1:30',
    '18:00',
    '12:00',
    'after 10am',
    'after lunch',
    'at 10',
  ])('%j: not', (t) => {
    expect(nightClockIn(`open ${t} too`)).toBe(false);
  });
});
