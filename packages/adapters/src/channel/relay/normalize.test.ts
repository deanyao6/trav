import { describe, expect, it } from 'vitest';
import { normalizeRelayAddress } from './core.js';

describe('T-231: one form per address', () => {
  it('phones lose spaces, dashes, dots and parentheses and keep the plus; emails are lowercased', () => {
    expect(normalizeRelayAddress('+1 (555) 555-0142')).toBe('+15555550142');
    expect(normalizeRelayAddress(' +351 912 345 678 ')).toBe('+351912345678');
    expect(normalizeRelayAddress('+44.20.7946.0958')).toBe('+442079460958');
    expect(normalizeRelayAddress('+15555550142')).toBe('+15555550142');
    expect(normalizeRelayAddress(' Dad.Lisbon@Example.COM ')).toBe('dad.lisbon@example.com');
    // Not a phone: only trimmed.
    expect(normalizeRelayAddress(' h_dean ')).toBe('h_dean');
    expect(normalizeRelayAddress('()')).toBe('()');
  });
});
