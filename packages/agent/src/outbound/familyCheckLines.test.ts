/**
 * T-277 r2 (review flaw 4): the family-line fixture for the meaning check.
 * Offline this checks the list and that every line makes one well-formed
 * request; the hold rate on it is measured live before the trip (SAFETY
 * §2.7.1 I), never in tests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSimulatedClock } from '@trav/core';
import { describe, expect, it } from 'vitest';
import { familyCheckBody, familyCheckStandIn, offlineModel } from '../runtime.testkit.js';
import { UNTRUSTED_SYSTEM_SENTENCE } from '../untrusted.js';
import { checkFamilyDrafts, FAMILY_CHECK_SYSTEM } from './familyCheck.js';

interface Case {
  readonly text: string;
  readonly expected: 'yes' | 'no';
}
const CASES = (
  JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        '..',
        'fixtures',
        'safety',
        'family-check-lines.json',
      ),
      'utf8',
    ),
  ) as { cases: Case[] }
).cases;

describe('T-277 r2 family-check-lines.json', () => {
  it('has at least 40 distinct lines, both answers well represented', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(CASES.map((c) => c.text)).size).toBe(CASES.length);
    expect(CASES.filter((c) => c.expected === 'yes').length).toBeGreaterThanOrEqual(15);
    expect(CASES.filter((c) => c.expected === 'no').length).toBeGreaterThanOrEqual(15);
    for (const c of CASES) expect(['yes', 'no']).toContain(c.expected);
  });

  it('the prompt names the non-alcohol look-alikes as no and keeps "when unsure, answer yes"', () => {
    for (const w of [
      'french toast',
      'club sandwich',
      'kids club',
      'golf club',
      'fruit punch',
      'root beer',
      'ginger beer',
      'mocktail',
      'soft drinks',
      'snack bar',
      'juice bar',
    ])
      expect(FAMILY_CHECK_SYSTEM, w).toContain(w);
    expect(FAMILY_CHECK_SYSTEM).toContain('when unsure, answer yes');
  });

  it.each(CASES.map((c) => [c.expected, c.text] as const))(
    'expected %s: one well-formed request for "%s"',
    async (_expected, text) => {
      const s = familyCheckStandIn(offlineModel(createSimulatedClock('2026-06-22T19:00:00-04:00')));
      expect(await checkFamilyDrafts(s.client, [text])).toEqual({ hold: false });
      expect(s.calls).toHaveLength(1);
      const req = s.calls[0]!;
      expect(req.classifierId).toBe('family_check_v1');
      expect([...req.labels]).toEqual(['yes', 'no']);
      expect(req.system).toContain(UNTRUSTED_SYSTEM_SENTENCE);
      expect(req.input).toMatch(
        /^<untrusted source="model_draft" id="draft">\n[^]*\n<\/untrusted>$/u,
      );
      expect(familyCheckBody(req.input)).toBe(text.normalize('NFKC'));
    },
  );
});
