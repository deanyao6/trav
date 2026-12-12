import { describe, expect, it } from 'vitest';
import { isReaction } from '@trav/core';
import type { OutboundMessage } from '@trav/core';
import { BARCELONA } from '../compose.js';
import { harness } from '../runtime.testkit.js';
import { refineCategory } from './localCategory.js';

describe('refineCategory (T-236 QA C7)', () => {
  it.each([
    ['tuk tuk', 'transport'],
    ['the tuk-tuk', 'transport'],
    ['tuktuk to belem', 'transport'],
    ['pasteis', 'food'],
    ['pastéis de belém', 'food'],
    ['pastel de nata', 'food'],
    ['2 natas', 'food'],
    ['bifana', 'food'],
    ['bifanas at the station', 'food'],
    ['ginjinha', 'drinks'],
    ['ginjinhas for everyone', 'drinks'],
    ['souvenirs', 'other'],
    ['tiles', 'other'],
  ] as const)('%s → %s', (description, cat) => {
    expect(refineCategory(description, 'other')).toBe(cat);
  });

  it('never overrules a category the reader chose', () => {
    expect(refineCategory('pastel de nata', 'groceries')).toBe('groceries');
    expect(refineCategory('tuk tuk tour', 'activities')).toBe('activities');
  });

  it('a chat line is filed by it end to end (offline parser path)', async () => {
    const h = harness();
    for (const [text, cat] of [
      ['@trav i paid €30 for the tuk tuk, split with everyone', 'transport'],
      ['@trav i paid €12 for pasteis, split with everyone', 'food'],
      ['@trav i paid €8 for ginjinha, split with everyone', 'drinks'],
    ] as const) {
      const turn = await h.say('h_dean', text);
      const msg = turn.outbound.find((o): o is OutboundMessage => !isReaction(o));
      expect(msg?.text, text).toMatch(/^logged: /);
      const e = h.runtime.stores.group.expenses.listByTrip(BARCELONA.tripId).at(-1)!;
      expect(e.category, text).toBe(cat);
    }
  });
});
