/**
 * T-593 (QA run 7, sim7 L2): flights outside Barcelona in the simulator
 * (offline). The demo's own phrasing in the Lisbon chat reaches the
 * multi-origin optimizer on the mock Lisbon inventory and posts the options
 * card; the search holds and buys nothing.
 */
import { describe, expect, it } from 'vitest';
import type { SimulatorBackend } from './backend.js';
import { bookingCount, demoBackend } from './testkit.js';

const LIS = 'grp_lisbon';
const ASKS = [
  "@trav we're 2, flying JFK BOS into LIS wed apr 15, home mon apr 20 to JFK BOS. find flights that land around the same time",
  '@trav flights for dean from BOS and dad from JFK into lisbon apr 15, back apr 20',
  '@trav find us flights from boston and new york to lisbon, apr 15 to 20',
];

function newTravLines(b: SimulatorBackend, from: number) {
  return b
    .state()
    .groups.find((g) => g.group.groupId === LIS)!
    .thread.slice(from)
    .filter((e) => e.kind === 'message' && e.isTrav);
}

describe('T-593: Lisbon group flights in the simulator', () => {
  for (const text of ASKS) {
    it(`"${text.slice(6, 60)}…" ⇒ the options card, nothing booked`, async () => {
      const b = await demoBackend();
      const before = b.state().groups.find((g) => g.group.groupId === LIS)!.thread.length;
      const receipts = bookingCount(b);
      await b.inject({ type: 'message', from: 'h_lis_dean', text, groupId: LIS });
      const lines = newTravLines(b, before);
      const card = lines.find((e) => e.kind === 'message' && e.card?.type === 'options');
      expect(
        card,
        JSON.stringify(lines.map((e) => (e.kind === 'message' ? e.text : ''))),
      ).toBeDefined();
      if (card?.kind !== 'message') throw new Error('no card');
      expect(card.text).toMatch(/^flights for 2 into LIS wed apr 15, home mon apr 20\. best \d:/);
      expect(card.text).toContain("nothing's booked yet");
      expect(card.text).not.toMatch(/not sure what you mean/);
      expect(bookingCount(b)).toBe(receipts);
    }, 20_000);
  }
});
