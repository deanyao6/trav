/**
 * T-252 neighbours: which family lines count as an unnamed follow-up right
 * after a Trav answer (pure `isFollowUpAsk`, the same check the mention
 * rules run inside the 2-minute window). node --import tsx qa/live-line/neighbours.ts
 */
import { isFollowUpAsk } from '../../packages/agent/src/followUp.ts';

const THREAD =
  'trav which beach is best for the kids today? sapodilla bay: calm, shallow and warm, perfect with kids. bring shade';
const LINES = [
  'ice cream at the beach?',
  'drinks at the beach?',
  'beer at the beach?',
  'cocktails at the pool?',
  'wine at dinner?',
  'pizza at the pool?',
  'lunch at the beach?',
  'dinner at the beach?',
  'snacks at the beach?',
  'coffee at the hotel?',
  'sunscreen at the beach?',
  'nap at the hotel?',
  'towels at the pool?',
  'mom at the beach?',
  'leo at the pool?',
  'shower at the hotel?',
  'tacos at the beach?',
  'smoothies at the beach?',
  'a swim at sapodilla?',
  'kayaks at the beach?',
  'shots at the bar?',
  'karaoke at the hotel?',
  'phone at the beach?',
  'money at the hotel?',
  'umbrella at the beach?',
];
for (const l of LINES)
  console.log(
    `${isFollowUpAsk(l, ['Sarah', 'Mike', 'Maya', 'Leo'], THREAD) ? 'FIRES ' : 'quiet '} ${l}`,
  );
