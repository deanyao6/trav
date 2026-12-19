/**
 * T-505 r2: the age-echo screen reads every non-ledger plain line, so no fixed
 * line Trav sends may read as telling a member their age or adulthood.
 */
import { describe, expect, it } from 'vitest';
import { safety } from '@trav/core';
import * as approval from '../approval/text.js';
import * as onboarding from '../onboarding/text.js';
import * as prefs from '../prefs/text.js';
import * as profile from '../profile/text.js';
import * as settings from './text.js';

const all: Record<string, unknown> = {
  ...approval,
  ...onboarding,
  ...prefs,
  ...profile,
  ...settings,
};
const lines: (readonly [string, string])[] = Object.entries(all).flatMap(([name, text]) =>
  typeof text === 'string' ? [[name, text] as const] : [],
);

describe('fixed lines never trip the age-echo screen', () => {
  it('there are fixed lines to read', () => {
    expect(lines.length).toBeGreaterThan(50);
  });
  it.each(lines)('%s', (_name, text) => {
    expect(safety.assertsReaderAge(text)).toBe(false);
  });
});
