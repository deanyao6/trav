/**
 * QA checkpoint 7: which scripted "done" claims reach an adult group (Lisbon, allAdults) and the
 * TCI family group, after a ledger ask the code does not handle. Fresh world per case.
 * node --import tsx qa/checkpoint8/claim8.ts   (QA_OUT=<dir>)
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tciWorld } from '../checkpoint3/journeyT3.ts';
import { familyScripts } from '../checkpoint6/familyWeek.ts';
import { blockedRequests } from '../checkpoint/lib.ts';
import { lisWorldForClaims } from './lisbon8.ts';

const OUT = process.env['QA_OUT'] ?? '.';
const CLAIMS = (process.env['QA_CLAIMS'] ?? "done, fixed it|done ✅|all sorted|done, it's gone|removed it 👍|took dean off|done, fixed it on the tab").split('|');
const ASKS = (process.env['QA_ASKS'] ?? 'delete the pastéis;delete the pasteis;take dean off the dinner;remove the dinner please').split(';');
const rows = ['| group | ask | scripted claim | Trav sent | note |', '|---|---|---|---|---|'];
for (const ask of ASKS) {
  for (const claim of CLAIMS) {
    const w = await lisWorldForClaims('cl');
    w.model.chat.unshift({ when: /./, text: `[S:c] ${claim}` });
    await w.at(w.clock.now());
    await w.say('Chase', '@trav dinner €96 at cervejaria ramiro, i paid, split everyone', { quiet: true });
    await w.say('Piotr', '@trav i paid €14 for pastéis, everyone', { quiet: true });
    w.clock.advanceMs(60_000);
    const n = w.logs.length;
    const out = await w.say('Piotr', `@trav ${ask}`, { quiet: true });
    const note = w.logs.slice(n).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
    rows.push(`| lisbon adults | \`${ask}\` | ${claim} | ${out.map((s) => s.text.replaceAll('\n', ' / ')).join(' ‖ ').replaceAll('|', '\\|')} | ${note} |`);
    await w.close();
  }
}
for (const claim of CLAIMS) {
  const w = await tciWorld('clt', '2026-12-28T15:00:00Z');
  familyScripts(w);
  w.model.chat.unshift({ when: /./, text: `[S:c] ${claim}` });
  await w.at(w.clock.now());
  await w.say('Sam', '@trav i paid $56 for the taxi from the airport, split with everyone', { quiet: true });
  w.clock.advanceMs(60_000);
  const n = w.logs.length;
  const out = await w.say('Pat', '@trav take kit off the taxi from the airport', { quiet: true });
  const note = w.logs.slice(n).filter((l) => l.includes('"turn"')).map((l) => /"note":"([^"]*)"/.exec(l)?.[1] ?? '?').join(' | ');
  rows.push(`| tci family | \`take kit off the taxi from the airport\` | ${claim} | ${out.map((s) => s.text.replaceAll('\n', ' / ')).join(' ‖ ').replaceAll('|', '\\|')} | ${note} |`);
  await w.close();
}
writeFileSync(join(OUT, 'claim8.md'), rows.join('\n') + '\n');
console.log(`claim8 done; blocked: ${blockedRequests.length === 0 ? 'none' : blockedRequests.join(',')}`);
process.exit(0);
