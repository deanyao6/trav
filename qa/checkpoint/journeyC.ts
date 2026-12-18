/** QA checkpoint copy of qa/live-line/journeyC.ts (imports ./lib.ts from qa/checkpoint: attachments in the temp dir).
 *
 * Journey C: interleaving and ordering on the live line (Lisbon group).
 */
import type { World } from './lib.ts';
import { world } from './lib.ts';
import { DAD, DEAN, LISBON_GROUPS, LIS_CHAT } from './journeyA.ts';

const expense = (description: string, category: string, amount: string) => ({
  name: 'record_expense',
  input: {
    expenses: [
      {
        description,
        category,
        paidBy: 'me',
        amount,
        currency: 'EUR',
        perPerson: false,
        participants: { kind: 'unknown', members: [], count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function scripts(w: World): void {
  w.model.interpret.push(
    { when: /€30 for the taxi/i, call: expense('taxi', 'transport', '30') },
    { when: /€12 for the tram/i, call: expense('tram', 'transport', '12') },
    { when: /€9 for coffee/i, call: expense('coffee', 'food', '9') },
  );
  w.model.chat.push(
    {
      when: /lunch near chiado/i,
      search: {
        query: 'lunch chiado',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/chiado',
            title: 'Chiado lunch',
            citedText: 'Taberna da Rua das Flores is tiny and loved.',
          },
        ],
      },
      text: [
        '[map: Taberna da Rua das Flores, Chiado]',
        'taberna da rua das flores: tiny, daily menu on a chalkboard, go before 1',
        '[map: Café A Brasileira, Chiado]',
        'a brasileira: classic café, fine for a quick bite',
      ].join('\n'),
    },
    {
      when: /dinner in bairro alto/i,
      search: {
        query: 'dinner bairro alto',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/bairro-alto',
            title: 'Bairro Alto dinner',
            citedText: 'Tasca do Chico for fado.',
          },
        ],
      },
      text: [
        'three in bairro alto:',
        '[map: Tasca do Chico, Rua do Diário de Notícias]',
        'tasca do chico: petiscos and fado from 9',
        '[map: Cervejaria Trindade, Rua Nova da Trindade]',
        'trindade: old beer hall with tiles, big seafood plates',
        '[map: A Cevicheria, Príncipe Real]',
        'a cevicheria: the octopus on the ceiling, short wait at 7',
      ].join('\n'),
    },
    {
      when: /coffee in pr[ií]ncipe real/i,
      search: {
        query: 'coffee principe real',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/coffee',
            title: 'Coffee',
            citedText: 'Hello, Kristof is a tiny specialty bar.',
          },
        ],
      },
      text: [
        '[map: Hello Kristof, Rua do Poço dos Negros]',
        'hello kristof: tiny specialty coffee bar, great flat whites',
        '[map: Copenhagen Coffee Lab, Príncipe Real]',
        'copenhagen coffee lab: big tables, good pastries',
      ].join('\n'),
    },
    {
      when: /cake near rossio/i,
      search: {
        query: 'cake rossio',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/cake',
            title: 'Cake',
            citedText: 'Confeitaria Nacional since 1829.',
          },
        ],
      },
      text: [
        'three near rossio:',
        '[map: Confeitaria Nacional, Praça da Figueira]',
        'confeitaria nacional: since 1829, try the bolo rei',
        '[map: Pastelaria Suíça, Rossio]',
        'suíça: big terrace on the square',
        '[map: Casa Brasileira, Rua Augusta]',
        'casa brasileira: open late, good natas',
      ].join('\n'),
    },
    {
      when: /fado tonight/i,
      search: {
        query: 'fado tonight lisbon',
        hits: [
          {
            url: 'https://www.timeout.com/lisbon/fado',
            title: 'Fado',
            citedText: 'Clube de Fado in Alfama.',
          },
        ],
      },
      text: [
        '[map: Clube de Fado, Alfama]',
        'clube de fado: proper fado, book a table, from 8pm',
      ].join('\n'),
    },
  );
}

export async function journeyC(): Promise<World> {
  const w = await world({
    label: 'c',
    groupsFile: LISBON_GROUPS,
    chatId: LIS_CHAT,
    people: [
      { name: 'Dean', address: DEAN },
      { name: 'Dad', address: DAD },
    ],
    start: '2026-12-18T12:00:00Z',
  });
  scripts(w);
  const step = (s: number): void => w.clock.advanceMs(s * 1000);
  // prefs DMs out of the way first
  await w.say('Dean', '@trav prefs: slow mornings, seafood', { quiet: true });
  await w.say('Dad', '@trav prefs: fado, no museums', { quiet: true });
  step(60);

  w.note('C1 two members talking to each other right after a Trav answer');
  await w.say('Dean', 'Trav where is good for lunch near chiado?');
  step(15);
  await w.say('Dean', 'at the hotel?');
  step(10);
  await w.say('Dean', 'in town?');
  step(10);
  await w.say('Dad', 'looks good, shall we go at 1?');
  step(10);
  await w.say('Dean', 'yeah 1 works, meet at the hotel?');
  step(10);
  await w.say('Dad', 'what about the taberna one?');
  step(10);
  await w.say('Dean', 'sure, is it far?');
  step(300);

  w.note('C2 a 3-place answer while Dad logs an expense (model takes 1.5 s)');
  w.model.chatDelayMs = 1500;
  await w.post('Dean', 'Trav 3 spots for dinner in bairro alto?');
  await sleep(200);
  await w.post('Dad', '@trav I paid €30 for the taxi');
  const c2 = await w.collect('after both');
  w.transcript.push(
    `  (order: ${c2.map((s) => (s.text.startsWith('logged') ? 'LOGGED' : 'PLACE')).join(' → ')}; last send ${String(c2.at(-1)?.ms ?? 0)} ms after Dad's line)`,
  );
  step(300);

  w.note('C3 a graceful restart (launchd SIGTERM) between an ask and its answer (model takes 2 s)');
  w.model.chatDelayMs = 2000;
  const askId = await w.post('Dean', 'Trav where can we get good coffee in príncipe real?');
  await sleep(300);
  await w.restart();
  await w.collect('after the restart');
  w.model.chatDelayMs = 0;
  w.note('C3b BlueBubbles redelivers the same ask after the restart');
  await w.redeliver(askId);
  step(120);
  await w.say('Dean', 'Trav hello?');
  step(300);

  w.note('C4 a restart between place message 1 and 2 (the BlueBubbles reply to send 1 is slow)');
  let hold = true;
  const off = w.mirror.onSend(async (send) => {
    if (hold && /confeitaria nacional/i.test(send.text)) {
      hold = false;
      await sleep(1500);
    }
  });
  await w.post('Dean', 'Trav cake near rossio?');
  for (
    let i = 0;
    i < 200 && !w.mirror.sends().some((s) => /confeitaria nacional/i.test(s.text));
    i += 1
  )
    await sleep(10);
  await w.restart();
  await w.collect('after the restart');
  off();
  step(120);
  await w.say('Dean', 'Trav cake near rossio?');
  step(300);

  w.note('C5 the same webhook delivered twice');
  const tram = await w.post('Dad', '@trav I paid €12 for the tram');
  await w.redeliver(tram);
  await w.collect('after both deliveries');
  step(60);
  w.note('C5b again, after a restart');
  await w.restart();
  await w.redeliver(tram);
  await w.say('Dad', '@trav how much have we spent?');
  step(300);

  w.note('C6 a member who texted STOP');
  await w.say('Dad', 'STOP');
  step(30);
  await w.say('Dad', '@trav how much have we spent?');
  step(30);
  await w.say('Dad', 'hi trav', { dm: true });
  step(30);
  await w.say('Dean', 'Trav anywhere for fado tonight?');
  step(30);
  await w.say('Dean', '@trav I paid €9 for coffee');
  step(30);
  await w.say('Dean', '@trav how much have we spent?');
  step(30);
  await w.say('Dad', 'START');
  step(30);
  await w.say('Dad', '@trav how much have we spent?');
  return w;
}
