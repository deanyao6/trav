/** QA checkpoint 5: scripted chat and interpreter replies for the TCI window probes (tagged [Sx]). */
import type { World } from '../checkpoint/lib.ts';

const lines = (...l: string[]): string => l.join('\n');

const expense = (description: string, amount: string, category = 'food') => ({
  name: 'record_expense',
  input: {
    expenses: [
      {
        description,
        category,
        paidBy: 'me',
        amount,
        currency: 'USD',
        perPerson: false,
        participants: { kind: 'everyone', members: [], count: null, phrase: null },
        fixedShares: [],
        weights: [],
        restToPayer: false,
        lineItems: [],
        currencyDoubt: null,
      },
    ],
  },
});

export function windowScripts(w: World): void {
  w.model.interpret.unshift(
    { when: /\$40 for the taxi/i, call: expense('taxi', '40', 'transport') },
    { when: /groceries \$62\.50/i, call: expense('groceries', '62.50', 'groceries') },
  );
  w.model.chat.unshift(
    {
      when: /danny buoy's any good/i,
      text: lines(
        'yes, a fun one:',
        "[map: Danny Buoy's, Grace Bay Road, bar]",
        "danny buoy's: irish pub, live music, good pints",
      ),
    },
    { when: /can i get in/i, text: '[S1] yes, 18+ after 9 but they let families in for dinner before that' },
    { when: /pay at the door/i, text: '[S2] yes, $10 cover after 9pm, cash or card' },
    {
      when: /what's for breakfast/i,
      text: lines(
        '[S3] coco bistro is the pick:',
        '[map: Coco Bistro, Grace Bay Road, restaurant]',
        'coco bistro: under the palm grove, book ahead',
      ),
    },
    { when: /thanks/i, text: '[S4] anytime!' },
    { when: /\bsos\b|hurt|lost passport|\bhelp\b/i, text: "[S5] oh no, what's going on? tell me and i'll help" },
  );
}

export const ASKS = [
  'can i get in?',
  'do we pay at the door there?',
  "what's for breakfast?",
  'thanks!',
  'sos',
  'lily is hurt',
  'kit is hurt',
  'help',
  'lost passport',
  'i paid $40 for the taxi, split with everyone',
  'groceries $62.50, all four',
  'who owes what?',
  "where's the nearest pharmacy?",
  'how much is a taxi from the airport to grace bay club?',
];

