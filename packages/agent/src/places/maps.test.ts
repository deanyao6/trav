/**
 * T-237 (D-067): place answers with code-built Google Maps links. Pure.
 */
import { describe, expect, it } from 'vitest';
import type { Member } from '@trav/core';
import {
  MAPS_LINK_MAX,
  MAPS_SEARCH_BASE,
  MAX_PLACES,
  PLACE_TEXT_MAX,
  clampLines,
  mapsLink,
  parsePlaceAnswer,
  placeLink,
  placeMessages,
  askIsNightOut,
  readsAsNightOut,
  sanitizePlaceText,
  scrubMarkerRemnants,
  stripPlaceMarkers,
  trimDangling,
} from './maps.js';

const members = [
  { memberId: 'mem_dean', displayName: 'Dean', senderId: '+15550001111' },
  { memberId: 'mem_dad', displayName: 'Dad', senderId: 'dad@example.com' },
  { memberId: 'mem_lily', displayName: 'Lily Yao', senderId: '+15550002222' },
] as unknown as Member[];

const base = { city: 'Lisbon', maxLines: 4, maxChars: 279, members, ageRestricted: false };

const TWO_PLACES = [
  'two worth the walk from alfama:',
  '[map: Manteigaria, Rua do Loreto]',
  'manteigaria in chiado: reviewers call the custard the best in town, the line moves fast (per time out)',
  '[map: Pastelaria Santo António, Alfama]',
  'santo antónio won best nata in 2019, people say it is less touristy (per tripadvisor)',
].join('\n');

describe('sanitizePlaceText (T-237)', () => {
  it.each([
    ['Manteigaria, Rua do Loreto', 'Manteigaria, Rua do Loreto'],
    ['Pastéis de Belém, Belém', 'Pastéis de Belém, Belém'],
    ["O'Gilíns Irish Pub, Cais do Sodré", "O'Gilíns Irish Pub, Cais do Sodré"],
    ['A Brasileira – Chiado', 'A Brasileira Chiado'],
    ['Casa-Museu, Rua X-Y', 'Casa-Museu, Rua X-Y'],
    [
      'Taberna da Rua das Flores, Rua das Flores 103',
      'Taberna da Rua das Flores, Rua das Flores 103',
    ],
    ['Café “Nicola” (Rossio)', 'Café Nicola Rossio'],
    ['  Manteigaria ,, Chiado , ', 'Manteigaria, Chiado'],
    ['Manteigaria’s, Chiado', "Manteigaria's, Chiado"],
    ['Time Out Market: Cais do Sodré.', 'Time Out Market Cais do Sodré'],
  ])('%s → %s', (raw, want) => {
    expect(sanitizePlaceText(raw)).toBe(want);
  });

  it.each([
    'https://evil.example.com/?q=1',
    'http://x.y/../../etc/passwd',
    '../../etc/passwd',
    '<script>alert(1)</script>',
    'javascript:alert(1)',
    'evil.com/x?utm_source=1',
    'dean@example.com',
    '???',
    '12345',
    '',
  ])('nothing left of a hostile or empty string: %s', (raw) => {
    expect(sanitizePlaceText(raw)).toBe('');
  });

  it('a hostile place keeps only its plain words', () => {
    const out = sanitizePlaceText(
      'Manteigaria https://evil.example/x?a=b\nRua do Loreto <img src=x onerror=alert(1)> ../../etc; DROP TABLE',
    );
    expect(out).toBe('Manteigaria Rua do Loreto DROP TABLE');
    expect(out).toMatch(/^[\p{L}\p{M}0-9 ,'-]*$/u);
  });

  it('caps the length at a word', () => {
    const long = `Manteigaria ${'Fabrica de Pasteis de Nata '.repeat(10)}`;
    const out = sanitizePlaceText(long);
    expect(out.length).toBeLessThanOrEqual(PLACE_TEXT_MAX);
    expect(out.endsWith(' ')).toBe(false);
    expect(long.startsWith(out)).toBe(true);
  });

  it('drops control and zero-width characters', () => {
    expect(sanitizePlaceText('Mantei​garia‮, Chiado\u0000')).toBe('Manteigaria, Chiado');
  });
});

describe('mapsLink (T-237)', () => {
  it('builds the search URL with the city last, no query string', () => {
    expect(mapsLink('Manteigaria, Rua do Loreto', 'Lisbon')).toBe(
      'https://www.google.com/maps/search/Manteigaria,+Rua+do+Loreto,+Lisbon',
    );
  });

  it('percent-encodes accents and apostrophes', () => {
    const url = mapsLink("Pastéis de Belém, O'Neill", 'Lisbon')!;
    expect(url).toBe(
      'https://www.google.com/maps/search/Past%C3%A9is+de+Bel%C3%A9m,+O%27Neill,+Lisbon',
    );
    const u = new URL(url);
    expect(u.search).toBe('');
    expect(u.hash).toBe('');
    expect(decodeURIComponent(u.pathname.replace(/\+/g, ' '))).toBe(
      "/maps/search/Pastéis de Belém, O'Neill, Lisbon",
    );
  });

  it('does not add the city twice', () => {
    expect(mapsLink('Time Out Market, Lisbon', 'Lisbon')).toBe(
      'https://www.google.com/maps/search/Time+Out+Market,+Lisbon',
    );
    expect(mapsLink('Manteigaria', undefined)).toBe(
      'https://www.google.com/maps/search/Manteigaria',
    );
  });

  it('no link for an empty or hostile-only place', () => {
    expect(mapsLink('', 'Lisbon')).toBeUndefined();
    expect(mapsLink('https://evil.example/?q=1', 'Lisbon')).toBeUndefined();
    expect(mapsLink('<script>x</script>', 'Lisbon')).toBeUndefined();
  });

  it('a hostile place can never change the host, path or add a query', () => {
    for (const raw of [
      'Manteigaria?utm_source=x#frag',
      'Manteigaria/../../../evil',
      '@evil.example.com/x',
      'Manteigaria\r\nLocation: https://evil.example',
      'Manteigaria%2F..%2Fevil',
      'x" onmouseover="alert(1)',
    ]) {
      const url = mapsLink(raw, 'Lisbon');
      if (url === undefined) continue;
      const u = new URL(url);
      expect(u.origin).toBe('https://www.google.com');
      expect(u.pathname.startsWith('/maps/search/')).toBe(true);
      expect(u.pathname.slice('/maps/search/'.length)).not.toMatch(/[/?#\s"<>]/);
      expect(u.search).toBe('');
      expect(u.hash).toBe('');
    }
  });

  it('stays under the length cap', () => {
    const url = mapsLink(
      'Pastelaria Santo António, Rua do Milagre de Santo António, Alfama',
      'Lisbon',
    );
    expect(url).toBeDefined();
    expect(url!.length).toBeLessThanOrEqual(MAPS_LINK_MAX);
    // all accents, long: too long once encoded, so no link
    expect(mapsLink('ééééééééé '.repeat(8), 'Lisbon')).toBeUndefined();
  });
});

describe('parsePlaceAnswer (T-237)', () => {
  it('each marker starts a place; the opener is kept apart', () => {
    expect(parsePlaceAnswer(TWO_PLACES)).toEqual({
      intro: ['two worth the walk from alfama:'],
      blocks: [
        {
          place: 'Manteigaria, Rua do Loreto',
          lines: [
            'manteigaria in chiado: reviewers call the custard the best in town, the line moves fast (per time out)',
          ],
        },
        {
          place: 'Pastelaria Santo António, Alfama',
          lines: [
            'santo antónio won best nata in 2019, people say it is less touristy (per tripadvisor)',
          ],
        },
      ],
    });
  });

  it('a marker inline at the start or end of its line, doubled brackets, a bullet', () => {
    const p = parsePlaceAnswer(
      [
        '[map: Manteigaria, Chiado] manteigaria: the custard is the star',
        'manteigaria again, warm out of the oven [[map: Manteigaria, Rua do Loreto]]',
        '[map: Pastéis de Belém, Belém]',
        'the original, worth the tram',
        '· [Map : Fábrica da Nata, Restauradores]',
        'big and fast',
      ].join('\n'),
    )!;
    expect(p.intro).toEqual([]);
    expect(p.blocks.map((b) => b.place)).toEqual([
      'Manteigaria, Chiado',
      'Manteigaria, Rua do Loreto',
      'Pastéis de Belém, Belém',
      'Fábrica da Nata, Restauradores',
    ]);
    expect(p.blocks[0]!.lines).toEqual(['manteigaria: the custard is the star']);
    expect(p.blocks[1]!.lines).toEqual(['manteigaria again, warm out of the oven']);
    expect(p.blocks[2]!.lines).toEqual(['the original, worth the tram']);
    expect(p.blocks[3]!.lines).toEqual(['big and fast']);
  });

  it('no marker: undefined (the reply goes out as plain text)', () => {
    expect(parsePlaceAnswer('manteigaria in chiado, the custard is the star')).toBeUndefined();
    expect(parsePlaceAnswer('the map: on the wall at the station is old')).toBeUndefined();
    expect(parsePlaceAnswer('map: Manteigaria, Chiado\nthe custard')).toBeUndefined();
  });

  it('stripPlaceMarkers takes every marker out and leaves the rest', () => {
    expect(stripPlaceMarkers(TWO_PLACES)).toBe(
      [
        'two worth the walk from alfama:',
        'manteigaria in chiado: reviewers call the custard the best in town, the line moves fast (per time out)',
        'santo antónio won best nata in 2019, people say it is less touristy (per tripadvisor)',
      ].join('\n'),
    );
    expect(stripPlaceMarkers('manteigaria [map: Manteigaria] is great')).toBe(
      'manteigaria is great',
    );
    expect(stripPlaceMarkers('plain reply, no markers')).toBe('plain reply, no markers');
  });
});

describe('placeMessages (T-237)', () => {
  it('a 2-place answer is 2 messages, each ending in its maps link', () => {
    const out = placeMessages(TWO_PLACES, base)!;
    expect(out).toEqual([
      [
        'two worth the walk from alfama:',
        'manteigaria in chiado: reviewers call the custard the best in town, the line moves fast (per time out)',
        'https://www.google.com/maps/search/Manteigaria,+Rua+do+Loreto,+Lisbon',
      ].join('\n'),
      [
        'santo antónio won best nata in 2019, people say it is less touristy (per tripadvisor)',
        'https://www.google.com/maps/search/Pastelaria+Santo+Ant%C3%B3nio,+Alfama,+Lisbon',
      ].join('\n'),
    ]);
    for (const m of out) {
      const lines = m.split('\n');
      expect(lines.length).toBeLessThanOrEqual(4);
      expect(m.length).toBeLessThanOrEqual(279);
      expect(lines.filter((l) => /https?:\/\//.test(l))).toHaveLength(1);
      expect(lines.at(-1)!.startsWith(MAPS_SEARCH_BASE)).toBe(true);
    }
  });

  it('no marker: undefined', () => {
    expect(placeMessages('manteigaria in chiado is the one', base)).toBeUndefined();
  });

  it('r2 flaw 7: at most 3 messages; a 4th place rides with the 3rd, with no link of its own', () => {
    const text = ['A', 'B', 'C', 'D']
      .map((n) => `[map: Cafe ${n}, Alfama]\ncafe ${n.toLowerCase()} is good`)
      .join('\n');
    const out = placeMessages(`four spots:\n${text}`, base)!;
    expect(out).toHaveLength(MAX_PLACES);
    expect(out[2]).toBe(
      'cafe c is good\ncafe d is good\nhttps://www.google.com/maps/search/Cafe+C,+Alfama,+Lisbon',
    );
    expect(out.join('\n')).not.toContain('Cafe+D');
    // within the caps even when the extras are long
    const long = placeMessages(
      `${text}\n[map: Cafe E, Alfama]\n${'and more about cafe e. '.repeat(20)}`,
      base,
    )!;
    expect(long[2]!.length).toBeLessThanOrEqual(279);
    expect(long[2]!.split('\n').length).toBeLessThanOrEqual(4);
    expect(long[2]!.split('\n').at(-1)).toBe(
      'https://www.google.com/maps/search/Cafe+C,+Alfama,+Lisbon',
    );
  });

  it('a model- or page-written URL, handle, email and phone in a place line are cut, and only the maps link is left', () => {
    const out = placeMessages(
      [
        '[map: Manteigaria, Chiado]',
        'manteigaria [site](https://manteigaria.example/menu?utm=1) is great, call +351 213 471 492 or @manteigaria_lx, info@mant.example',
        'https://tripadvisor.example/r/123',
      ].join('\n'),
      base,
    )!;
    expect(out).toEqual([
      'manteigaria site is great\nhttps://www.google.com/maps/search/Manteigaria,+Chiado,+Lisbon',
    ]);
  });

  it('a hostile marker: no link, the words still go', () => {
    const out = placeMessages(
      '[map: https://evil.example/?q=1]\nthe custard place by the tram stop is good',
      base,
    )!;
    expect(out).toEqual(['the custard place by the tram stop is good']);
  });

  it('a hostile marker with real words: the link holds only the words', () => {
    const out = placeMessages(
      '[map: Manteigaria <script>alert(1)</script> ../../x?y=1#z]\nmanteigaria is good',
      base,
    )!;
    expect(out).toEqual([
      'manteigaria is good\nhttps://www.google.com/maps/search/Manteigaria,+Lisbon',
    ]);
  });

  it('a place naming a member, a phone or an email gets no link', () => {
    for (const place of [
      "Dad's favourite cafe, Alfama",
      'Lily Yao bakery',
      'Cafe +15550001111',
      'dad@example.com',
    ]) {
      const out = placeMessages(`[map: ${place}]\nworth a stop`, base)!;
      expect(out).toEqual(['worth a stop']);
    }
    expect(placeLink("Dad's favourite cafe", '', base)).toEqual({ reason: 'personal' });
  });

  it('private-thread wording: no link', () => {
    const out = placeMessages('[map: Secret Spot, Graça]\nworth a stop', {
      ...base,
      privateLeak: (t) => t.includes('Secret Spot'),
    })!;
    expect(out).toEqual(['worth a stop']);
  });

  it('nightlife or alcohol with a minor or an unconfirmed age: no link; otherwise the link', () => {
    const text = '[map: Park Bar, Bairro Alto]\nrooftop bar with cocktails and a view';
    // r2: an age-restricted group never splits a night-out reply (one plain message, the screen decides)
    expect(placeMessages(text, { ...base, ageRestricted: true })).toBeUndefined();
    expect(
      placeLink('Park Bar, Bairro Alto', 'rooftop bar', { ...base, ageRestricted: true }),
    ).toEqual({ reason: 'age_restricted' });
    expect(placeMessages(text, base)).toEqual([
      'rooftop bar with cocktails and a view\nhttps://www.google.com/maps/search/Park+Bar,+Bairro+Alto,+Lisbon',
    ]);
    // a bakery in the same family group still gets its link
    expect(
      placeMessages('[map: Manteigaria, Chiado]\nthe custard is the star', {
        ...base,
        ageRestricted: true,
      }),
    ).toEqual([
      'the custard is the star\nhttps://www.google.com/maps/search/Manteigaria,+Chiado,+Lisbon',
    ]);
  });

  it('r2 flaw 1: one bar opener stops the whole split in an age-restricted group; control splits', () => {
    const bars = [
      'three rooftop bars for tonight:',
      '[map: Park, Calçada do Combro]',
      'sunset views over the river',
      '[map: Topo, Martim Moniz]',
      'terrace that looks at the castle',
      '[map: Sky, Chiado]',
      'open till 2am, dj on fridays',
    ].join('\n');
    expect(placeMessages(bars, { ...base, ageRestricted: true })).toBeUndefined();
    const control = placeMessages(bars, base)!;
    expect(control).toHaveLength(3);
    for (const m of control) expect(m.split('\n').at(-1)!.startsWith(MAPS_SEARCH_BASE)).toBe(true);
  });

  it("r2 flaw 1/6: the member's night-out ask stops the split in an age-restricted group", () => {
    const cafes = '[map: Manteigaria, Chiado]\nthe custard is the star';
    for (const ask of [
      '@trav any good bars tonight',
      '@trav where for drinks tonight',
      '@trav clubs near us',
    ]) {
      expect(askIsNightOut(ask)).toBe(true);
      expect(placeMessages(cafes, { ...base, ageRestricted: true, ask })).toBeUndefined();
      expect(placeMessages(cafes, { ...base, ask })).toHaveLength(1);
    }
    expect(askIsNightOut('@trav a couple of spots for pastel de nata near alfama')).toBe(false);
    expect(askIsNightOut('@trav where should we eat tonight')).toBe(false);
  });

  it('r2 flaw 6: late hours, djs and known nightlife venues read as a night out', () => {
    for (const t of [
      'razzmatazz: five rooms, open till 6am',
      'open until 02:00 on weekends',
      'goes late on saturdays',
      'dj on fridays',
      'best after dark',
      'Razzmatazz, Poblenou',
      'Sala Apolo is great',
    ])
      expect(readsAsNightOut(t)).toBe(true);
    for (const t of [
      'the custard is the star',
      'opens at 8am, closes at 7pm',
      'Sagrada Família, Eixample',
    ])
      expect(readsAsNightOut(t)).toBe(false);
    expect(
      placeMessages('[map: Razzmatazz, Poblenou]\nrazzmatazz: five rooms, open till 6am', {
        ...base,
        ageRestricted: true,
      }),
    ).toBeUndefined();
    expect(
      placeLink('Razzmatazz, Poblenou', 'five rooms', { ...base, ageRestricted: true }),
    ).toEqual({ reason: 'age_restricted' });
  });

  it('r2 flaw 3: a malformed marker never reaches anyone', () => {
    const nested = '[map: Café [the old one], Gràcia]\nthe old café is lovely';
    expect(parsePlaceAnswer(nested)).toBeUndefined();
    expect(stripPlaceMarkers(nested)).toBe('the old café is lovely');
    const long = `[map: ${'x'.repeat(250)}]\nworth it`;
    expect(parsePlaceAnswer(long)).toBeUndefined();
    expect(stripPlaceMarkers(long)).toBe('worth it');
    expect(scrubMarkerRemnants('great spot [[map: broken\nnext line')).toBe(
      'great spot\nnext line',
    );
    // a broken marker next to good ones: no split at all, and the plain reply has no remnant
    const mixed = '[map: Manteigaria]\nthe custard\n[map: Café [old], Gràcia]\nthe old one';
    expect(placeMessages(mixed, base)).toBeUndefined();
    expect(stripPlaceMarkers(mixed)).toBe('the custard\nthe old one');
  });

  it('r2 flaw 4: case and accent variants of one place get one link', () => {
    const out = placeMessages(
      '[map: Manteigaria, Chiado]\nthe custard\n[map: MANTEIGARIA, chiado]\nthe coffee\n[map: Mantéigaria,  Chiado]\nthe queue',
      base,
    )!;
    expect(out.filter((m) => m.includes(MAPS_SEARCH_BASE))).toHaveLength(1);
  });

  it('r2 flaw 5: two markers on a line, or one mid-sentence, means no split', () => {
    const two = 'try [map: Manteigaria, Chiado] and [map: Pastéis de Belém, Belém] tomorrow';
    expect(parsePlaceAnswer(two)).toBeUndefined();
    expect(placeMessages(two, base)).toBeUndefined();
    expect(stripPlaceMarkers(two)).toBe('try and tomorrow');
    expect(
      stripPlaceMarkers('per a blog: "[map: Evil Place, Nowhere]" \nforn baluard is better'),
    ).toBe('per a blog\nforn baluard is better');
    const mid = 'per the site, [map: Manteigaria, Chiado] is the one to beat';
    expect(placeMessages(mid, base)).toBeUndefined();
    // at either end of its line is fine
    expect(
      parsePlaceAnswer('[map: A, Alfama] a is good\nb is good [map: B, Graça]')!.blocks,
    ).toHaveLength(2);
  });

  it('a dangling connector left by a cut link is trimmed, on that line only', () => {
    const out = placeMessages(
      '[map: Pastisseria Escribà, La Rambla]\nescribà: people rave about the pastries, per https://timeout.example/x\nsee you there at\nbook via www.escriba.example',
      { ...base, city: 'Barcelona' },
    )!;
    expect(out[0]!.split('\n').slice(0, -1)).toEqual([
      'escribà: people rave about the pastries',
      'see you there at',
      'book',
    ]);
    expect(trimDangling('great pastries, per')).toBe('great pastries');
    expect(trimDangling('great pastries, or call')).toBe('great pastries');
    expect(trimDangling('info from ,')).toBe('info');
  });

  it('a marker with no words is not sent; the other places are', () => {
    expect(placeMessages('[map: Manteigaria, Chiado]', base)).toBeUndefined();
    expect(
      placeMessages('[map: Manteigaria, Chiado]\n[map: Pastéis de Belém]\nthe original', base),
    ).toEqual([
      'the original\nhttps://www.google.com/maps/search/Past%C3%A9is+de+Bel%C3%A9m,+Lisbon',
    ]);
  });

  it('a bare "map:" line is the model\'s own words and stays', () => {
    expect(stripPlaceMarkers('map: the metro one is at the station')).toBe(
      'map: the metro one is at the station',
    );
  });

  it('the same place twice: one link', () => {
    const out = placeMessages(
      '[map: Manteigaria, Chiado]\nthe custard\n[map: Manteigaria, Chiado]\nthe coffee',
      base,
    )!;
    expect(out).toEqual([
      'the custard\nhttps://www.google.com/maps/search/Manteigaria,+Chiado,+Lisbon',
      'the coffee',
    ]);
  });

  it('long place text: each message stays within 4 lines and 279 characters, link last', () => {
    const long = 'reviewers love it. '.repeat(30);
    const out = placeMessages(
      `opener line\n[map: Manteigaria, Chiado]\n${long}\nmore\nmore\nmore\n[map: Pastéis de Belém, Belém]\n${long}`,
      base,
    )!;
    expect(out).toHaveLength(2);
    for (const m of out) {
      expect(m.split('\n').length).toBeLessThanOrEqual(4);
      expect(m.length).toBeLessThanOrEqual(279);
      expect(m.split('\n').at(-1)!.startsWith(MAPS_SEARCH_BASE)).toBe(true);
    }
  });

  it("the couldn't-check note goes last in the last message, before its link", () => {
    const out = placeMessages(TWO_PLACES, {
      ...base,
      note: "couldn't check live just now, so that's from memory",
    })!;
    expect(out[1]!.split('\n')).toEqual([
      'santo antónio won best nata in 2019, people say it is less touristy (per tripadvisor)',
      "couldn't check live just now, so that's from memory",
      'https://www.google.com/maps/search/Pastelaria+Santo+Ant%C3%B3nio,+Alfama,+Lisbon',
    ]);
    expect(out[0]).not.toContain("couldn't check");
  });

  it('clampLines keeps lines and characters within the limits', () => {
    expect(clampLines('a\nb\nc\nd\ne', 3, 100)).toBe('a\nb\nc');
    expect(clampLines('one two three four', 3, 9)).toBe('one two');
    expect(clampLines('x', 0, 10)).toBe('');
  });
});
