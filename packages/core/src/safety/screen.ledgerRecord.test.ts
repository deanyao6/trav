/**
 * T-290 (QA checkpoint Q1, SAFETY §2.7.1): a code-written ledger line that
 * echoes an expense's own words (`OutboundMessage.ledgerRecord`) is read by
 * the minors screen the way the "logged:" card is: the echoed words are not
 * scanned, every other word is, and a minor's DM is scanned whole.
 */
import { describe, expect, it } from 'vitest';
import type { OutboundMessage } from '../cards.js';
import {
  ledgerEchoRisky,
  ledgerRecordNeutralText,
  maskLedgerEchoes,
  screenOutbound,
} from './index.js';
import type { ScreenContext } from './index.js';
import { group, member, trip } from './test-helpers.js';

const NOW = '2026-12-31T14:00:00Z';
const members = [
  member({ memberId: 'pat', displayName: 'Pat', role: 'lead', birthDate: '1972-03-14' }),
  member({ memberId: 'sam', displayName: 'Sam', birthDate: '1970-11-02' }),
  member({ memberId: 'kit', displayName: 'Kit', birthDate: '2012-01-20' }),
];
const adults = members.filter((m) => m.memberId !== 'kit');
const family: ScreenContext = {
  group: group(),
  members,
  trip: trip(),
  consent: () => undefined,
  now: NOW,
};
const friends: ScreenContext = { ...family, members: adults };

function draft(text: string, extra: Partial<OutboundMessage> = {}): OutboundMessage {
  return { id: 'msg_1', groupId: 'g1', to: { kind: 'group' }, text, ...extra };
}

const FIXED = 'fixed: 2 cocktails $24 → $28 · $112 so far';
const RECORD = { echoes: ['2 cocktails'] };

describe('T-290: ledger records in a family-mode group', () => {
  it('the bug: a plain "fixed:" line naming the drink is held in the group', () => {
    const r = screenOutbound(draft(FIXED), family);
    expect(r.outbound).toBeNull();
    expect(r.suppressed.map((s) => s.cause)).toEqual(['minor_alcohol']);
  });

  it('the same line marked as a ledger record goes out unchanged, mark and all, nothing suppressed', () => {
    const r = screenOutbound(draft(FIXED, { ledgerRecord: RECORD }), family);
    expect(r.suppressed).toEqual([]);
    expect(r.outbound).not.toBeNull();
    expect((r.outbound as OutboundMessage).text).toBe(FIXED);
  });

  it('only the echoed words are let through: any other drink word in the line is still held', () => {
    for (const text of [
      `${FIXED}\nanother round of margaritas?`,
      'fixed: 2 cocktails $24 → $28. the rum bar is open late',
      'put back: lunch $84 · the beers were on Sam',
    ]) {
      const echoes = text.startsWith('put back') ? ['lunch'] : ['2 cocktails'];
      const r = screenOutbound(draft(text, { ledgerRecord: { echoes } }), family);
      expect(r.outbound, text).toBeNull();
      expect(
        r.suppressed.map((s) => s.cause),
        text,
      ).toEqual(['minor_alcohol']);
    }
  });

  it("a record addressed to the minor's own DM is scanned whole (never in her DM)", () => {
    const r = screenOutbound(
      draft(FIXED, { to: { kind: 'member', memberId: 'kit' }, ledgerRecord: RECORD }),
      family,
    );
    expect(r.outbound).toBeNull();
    expect(r.suppressed.map((s) => s.cause)).toEqual(['minor_alcohol']);
  });

  it("an adult's DM gets the record like the group does", () => {
    const r = screenOutbound(
      draft(FIXED, { to: { kind: 'member', memberId: 'pat' }, ledgerRecord: RECORD }),
      family,
    );
    expect(r.suppressed).toEqual([]);
  });

  it('explicit content tags still apply to a record', () => {
    const r = screenOutbound(draft(FIXED, { ledgerRecord: RECORD }), {
      ...family,
      contentTags: ['alcohol'],
    });
    expect(r.outbound).toBeNull();
  });

  it('nightlife words the member typed are records too (the "logged:" card already showed them)', () => {
    const text = "undone: $40 club entry on Pat, it's off the tab · $72 so far";
    expect(screenOutbound(draft(text), family).outbound).toBeNull();
    expect(
      screenOutbound(draft(text, { ledgerRecord: { echoes: ['club entry'] } }), family).suppressed,
    ).toEqual([]);
  });

  it('a non-family group is unchanged: both forms pass', () => {
    expect(screenOutbound(draft(FIXED), friends).suppressed).toEqual([]);
    expect(screenOutbound(draft(FIXED, { ledgerRecord: RECORD }), friends).suppressed).toEqual([]);
  });
});

describe('T-290: maskLedgerEchoes', () => {
  it('masks every word of the echoes, case, accents and edge punctuation folded', () => {
    expect(maskLedgerEchoes('fixed: Cocktails, $24 → $28', ['2 cocktails'])).toBe(
      'fixed: · $24 → $28',
    );
    expect(maskLedgerEchoes('which rosé? rosé $20 on Pat', ['Rosé'])).toBe('which · · $20 on Pat');
    expect(maskLedgerEchoes("who's in on the $30 rum/coke?", ['rum/coke'])).toBe(
      "who's in on the $30 ·/·",
    );
  });

  it('no echoes, or empty ones, change nothing', () => {
    expect(maskLedgerEchoes(FIXED, [])).toBe(FIXED);
    expect(maskLedgerEchoes(FIXED, ['', '  '])).toBe(FIXED);
  });
});

describe('T-290: ledgerRecordNeutralText', () => {
  it('takes the description out and keeps the amounts, names and template', () => {
    expect(ledgerRecordNeutralText(FIXED, ['2 cocktails'])).toBe('fixed: $24 → $28 · $112 so far');
    expect(
      ledgerRecordNeutralText('put back: 2 cocktails $24 · $108 so far', ['2 cocktails']),
    ).toBe('put back: $24 · $108 so far');
    expect(
      ledgerRecordNeutralText("undone: $24 2 cocktails on Pat, it's off the tab", ['2 cocktails']),
    ).toBe("undone: $24 on Pat, it's off the tab");
    expect(
      ledgerRecordNeutralText('which beers? beers $12 on Sam, 8:38am · beers $18 on Pat, 8:33am', [
        'beers',
      ]),
    ).toBe('which? $12 on Sam, 8:38am · $18 on Pat, 8:33am');
    expect(
      ledgerRecordNeutralText('logged: $24 2 cocktails on Pat\n👎 to undo', ['2 cocktails']),
    ).toBe('logged: $24 on Pat\n👎 to undo');
  });

  it('the neutral form passes the full screen, even to the minor', () => {
    const neutral = ledgerRecordNeutralText(FIXED, ['2 cocktails']);
    expect(screenOutbound(draft(neutral), family).suppressed).toEqual([]);
    expect(
      screenOutbound(draft(neutral, { to: { kind: 'member', memberId: 'kit' } }), family)
        .suppressed,
    ).toEqual([]);
  });
});

describe('T-290 r2 #4: ledgerRecordNeutralText tidies what is left', () => {
  it('collapses doubled punctuation and drops a word cut off with "…"', () => {
    expect(
      ledgerRecordNeutralText(
        "undone: $24 rum punch at danny buoys tonight… on Pat, it's off the tab",
        [
          'rum punch at danny buoys tonight…',
          'rum punch at danny buoys tonight, everyone should come, kit too',
        ],
      ),
    ).toBe("undone: $24 on Pat, it's off the tab");
    expect(
      ledgerRecordNeutralText('already got that one: $24 margarit…', ['margaritas at sunset']),
    ).toBe('already got that one: $24');
    expect(ledgerRecordNeutralText('which one? beers, , wine', ['beers', 'wine'])).toBe(
      'which one?',
    );
    expect(ledgerRecordNeutralText('fixed: rum,, $24', ['rum'])).toBe('fixed: $24');
  });
});

describe('T-290 r2 #3: ledgerEchoRisky (a description that reads as a plan with a minor in it)', () => {
  const kit = members.find((m) => m.memberId === 'kit')!;
  const aliased = [...adults, { ...kit, nameAliases: ['lily'] }];
  it.each([
    ['tequila shots for kit', members, true],
    ['rum punch at danny buoys tonight, everyone should come, lily too', aliased, true],
    ['kit should come to the beach later', members, true],
    ["let's get kit pizza", members, true],
    ['pizza for kit', members, false],
    ['tequila shots', members, false],
    ['tequila shots for kit', adults, false],
    ['kitchen supplies tonight', members, false],
  ] as const)('%s', (echo, ms, risky) => {
    expect(ledgerEchoRisky(echo, ms, NOW)).toBe(risky);
  });
});
