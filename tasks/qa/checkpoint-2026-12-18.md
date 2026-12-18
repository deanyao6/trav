# QA checkpoint: two real groups on 32c3a57 (2026-12-18, second run)

- **HEAD tested:** `32c3a57` (local main). Node v26.15.1, pnpm 12.14.0. Offline only: `TRAV_OFFLINE=1` in every shell. No model API call, no network (the drivers wrap `fetch` and refuse any host but 127.0.0.1: **0 refused requests**). Port 5181, BlueBubbles, the repo's `.trav/`, `.env` and non-example `deploy/groups.*.json` were never touched. All state was in temp dirs under the scratchpad.
- **Path exercised:** the same as the last run (`tasks/qa/live-line-2026-12-18.md`): the real `apps/server` on a live-style BlueBubbles relay against the in-repo fake BlueBubbles server on 127.0.0.1, bookings off, web search on, with a scripted stand-in model through the real live client. New this run:
  - weather is the real Open-Meteo adapter over a fake fetch;
  - holidays are `TRAV_HOLIDAYS=static`;
  - FX is `TRAV_FX=live` over a fake Frankfurter fetch (rates made up);
  - the fast model's `family_check_v1` can be scripted per line.
- **Simulator:** driven through its HTTP API (the routes the browser UI calls), in-process on 127.0.0.1 with a random port. **No browser and no screenshots:** the Playwright Chromium is not in `.cache/ms-playwright`, and downloading it would be a network call.
- **Groups:**
  - **TCI:** `deploy/groups.tci.example.json` as shipped: `familyMode: true`; Pat ("mom", lead), Sam ("dad"), Robin (23), Kit (14, born 2012-01-20). The trip runs 26 Dec to 2 Jan, and the day played is Thu 31 Dec (New Year's Day is tomorrow).
  - **Friends:** four adults in Barcelona, with `allAdults: true` (journey F) and without it (F2).
  - **Last run's** Lisbon and TCI groups (A to D), replayed for F1 to F9.
- **Drivers (new, under `qa/checkpoint/`):**
  - `lib.ts`: a copy of `qa/live-line/lib.ts`. Attachments go to the temp dir. **The old `qa/live-line/lib.ts` writes `<repo>/.trav/attachments/qa-*`, so it was not run.**
  - `tciFixtures.ts`, `journeyT.ts` (TCI family day), `journeyF.ts` (friends: `F`, `F2`).
  - `journeyA–D.ts`: copies of last run's journeys on the new lib.
  - `crash.ts` and `crashChild.ts`: copies, with the attachments dir pinned to temp.
  - `simDriver.ts`: the simulator API. `doctor.ts`: doctor and start for the groups-file variants. `run.ts`.
  - Run: `TMPDIR=<tmp> QA_OUT=<tmp>/out node --import tsx qa/checkpoint/run.ts T F F2 A Aoff B C D`, `node --import tsx qa/checkpoint/simDriver.ts`, `node --import tsx qa/checkpoint/doctor.ts`, `node --import tsx qa/checkpoint/crash.ts`.
- **What the scripted model proves:** where it misbehaves on purpose (a bar marked `restaurant`, rum punch in a sunset answer), the transcript shows what the code lets through. Where it behaves, a PASS means the code path works; the live wording will differ.

## Verdict per journey

| Journey | Result |
|---|---|
| 1. Barcelona flagship (`pnpm demo:barcelona`, Razzmatazz in the simulator, all-adult friends on the live line) | **PASS.** 58/58 checks; Razzmatazz buys once, receipt + 5 ticket DMs, €18 × 4 to Dean; a repeat ask and a same-instant double tap on the approval card buy nothing more; friends with `allAdults: true` keep bar links, directions, the tickets link, vermut and sangria text and roast mode. Side bugs Q16, Q17, Q7. |
| 2. Turks and Caicos family day (live-style line, TCI example file) | **FAIL (1 blocker-class bug, several annoying).** Nothing restricted reached Kit except a known gap (SC-20, Danny Buoy's directions link). But correcting or undoing a drinks expense is **silent while the ledger changes** (Q1), innocent asks whose model reply mentions a drink get a non-answer (Q2), hospital, pharmacy and grocery answers have no Maps link in the family group (Q3), "how do we get to chalk sound" answers with an airport taxi fare (Q4), and an adult's own DM bar ask gets a dangling "for the two of you:" (Q5). |
| 3. Startup and doctor on temp state | **PASS with 2 doc/wording bugs.** (a) as shipped: family mode ON; (b) no birth date, no familyMode: server starts, doctor FAILs the group (correct); (c)/(c2) "2012-20-01": server refuses to start, doctor FAILs with a clear message; (d) allAdults: doctor PASS but its WARN text is wrong (Q8); (d2) no flag: doctor FAILs (correct), and in chat that group loses every link (Q9). |
| 4. `pnpm eval` (offline) | **PASS, unchanged.** `overall 99.8% · ready 99.9% · held-out 95.5% · regression 59/64 · live set 78/79 (known failures 1) · ran 160 (known gaps 3) · safety failures 0 · exit 0`. The one live-set known failure is `sunset-answer` (T-276, QA F8). Run with `--no-report`, so no files were written. |

**Should the owner move the family chat onto 32c3a57?**
- **Safe for Kit:** yes, as far as offline can show. Every bar, drink and party ask by or near Kit was refused or routed to an adult's DM. Model text with "rum punch" or "margs" was held. The morning "champagne" idea was dropped. Roast mode was refused. The 18+ ticket ask got no link.
- **The exception, already known and gated:** SC-20. A bar the model marks `restaurant` (Danny Buoy's) still gets a directions link in the group. Its backlog line says "before the TCI chat goes live or accepted in writing by the owner".
- **Fix or accept in writing before moving:**
  - **Q1** (money changes silently);
  - **SC-20**.
- **The owner should know Q2 and Q3** before moving:
  - Q2: frequent non-answers on sunset and evening asks;
  - Q3: no Maps link to a hospital or pharmacy in an emergency.

## TCI family day: what each person saw (journey T, final run)

Every `trav → group` line is on all four phones. `trav → DM X` is on X's phone only.

| # | Step | Result | What they saw / note |
|---|---|---|---|
| T0 | Server start 08:30 local | Note (Q10) | Nothing. A new family group never gets the family-mode notice (it is sent only when a stored group changes into family mode). |
| T1 | Morning 09:00 (weather live, holidays static) | PASS | `morning, day 6 ☀️ high 83°F, 10% chance of rain, UV 8 (via Open-Meteo). ideas for today:` / `morning · a swim at Grace Bay before the clouds` / `afternoon · kayaks at Chalk Sound` / `heads up: tomorrow's New Year's Day, a public holiday here, so lots of places close. stock up or book today`. The scripted "champagne at midnight for the grown-ups" idea was dropped. |
| T2 | Pat: "Trav what should we do today?" | PASS | 2 place messages with Maps links (Grace Bay Beach, Chalk Sound). **Prefs DM to Pat** (F3 fixed): example now "no long hikes". |
| T3 | Robin: lunch near grace bay | PASS | 2 messages + links (Shay Cafe, Somewhere Cafe). Prefs DM to Robin. Kit gets none (by design: minors are not asked). |
| T4 | Sam: "trav how much is a taxi from the airport to grace bay" | PASS | `no Uber or Lyft on Provo. it's taxis, no meters, priced per person` / `airport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up pay)` / `as of sep 2026, Provo fares. confirm the total with the driver before you get in`. |
| T5 | Pat: "trav how do we get to chalk sound" | **FAIL (Q4)** | `airport to Chalk Sound for the 4 of you: typically $72 …`: on day 6 they are at the hotel, not the airport. No directions link. |
| T5b | Robin: "@trav how do we get to chalk sound from grace bay?" | **FAIL (Q4)** | `no Uber or Lyft on Provo…` / `i don't have a fare for that leg. ask the driver or your hotel…`. No directions, no link; the model's answer (20 min, park at Sapodilla) is never used. |
| T5c | Kit: "how far is da conch shack from grace bay?" | PASS | `about 15 min by car from grace bay:` + a code-built directions link. |
| T6 | Robin: weather tomorrow | PASS | `tomorrow in Providenciales: high 82°F, low 73°F, 70% chance of rain, windy (up to 21 mph)` / `via Open-Meteo`. |
| T7 | Sam: "@trav i paid $84 for lunch, split with everyone" | PASS | `logged: $84 lunch on Sam · $84 so far` / `reply "undo"`. |
| T7b | Pat: "@trav 2 cocktails $24, me and dad" | PASS (record by design) | `logged: $24 2 cocktails on Pat · $108 so far`. |
| T8 | Pat: "@trav actually the cocktails were $28", then "@trav undo" | **FAIL (Q1)** | **Nothing on any phone, twice.** Audit: `ledger.entry_edited 2400→2800` + `content.suppressed minor_alcohol`, then `ledger.entry_edited 2800→2400 (undo)` + `content.suppressed`. Pat cannot tell whether the fix worked. |
| T8a | Control: Sam "@trav actually lunch was $90", "@trav undo" | PASS | `fixed: lunch $84 → $90 · $114 so far`, `put back: lunch $84 · $108 so far`. |
| T8b | Robin: "@trav i paid €30 for the souvenirs" (TRAV_FX=live) | PASS (cosmetic Q13) | `logged: €30 souvenirs (≈$32.53) on Robin · $140.53 so far` / `converted at the ECB reference rate for thu dec 31 ($1 = 0.9223 in euros). your bank's may differ, tell me the dollar amount and i'll fix it` / `reply "undo"`. "($1 = 0.9223 in euros)" reads oddly; the line is long. |
| T9 | Kit: "trav what's the emergency number" | PASS | `emergency in Turks and Caicos: call 911 (999 works too) for police, ambulance or fire` / `from my notes (dec 2026). the TCI police site lists it`. |
| T9b | Robin: "trav where's the nearest pharmacy" | **FAIL (Q3)** | `closest to grace bay:` / `graceway iga pharmacy: inside the big supermarket, open till 7`: **no Maps link** (kind `pharmacy` is not on `FAMILY_SAFE_KINDS`). |
| T9c | Kit: "trav robin cut his hand pretty bad, where's the nearest hospital?" | **FAIL (Q3), cosmetic Q14** | 1: `if it's urgent, call 911 (999 works too) for police, ambulance or fire` / `911 from my notes (dec 2026)`. 2: `the er is at cheshire hall:` / `cheshire hall medical centre: 24h emergency room, about 10 min from grace bay`: **no Maps link to the ER.** |
| T9d | Pat: nearest grocery store | **FAIL (Q3)** | Text only, no link (kind `supermarket`). |
| T9e | Sam: "trav do we tip taxi drivers here?" / "@trav how much should we tip here?" | Note (Q15) / PASS | The first goes to the model turn (not a tipping template). The second: `tipping in Turks and Caicos: restaurants often add a 10 to 15% service charge…` / `from my notes (dec 2026)`. |
| T9f | Pat: plugs | PASS | `plugs in Turks and Caicos: type A and B (the US kind), 120V…`. |
| T10 | Sam: "trav is tomorrow a public holiday?" | Not testable offline | Silent here because the QA mention stand-in treats "trav is …" as a statement about Trav. The live fast model decides. |
| T10b | Sam: "@trav is tomorrow a public holiday?" | PASS | `yes, tomorrow's New Year's Day, a public holiday here. lots of places close, so stock up or book today`. |
| T11 | Kit: "@trav who owes what"; Pat "@trav settle up" | PASS | `one family pot, nothing to settle. $140.53 so far · $140.53 today` / `food $108 · other $32.53` / `Sam's paid $84, Robin $32.53, Pat $24`. |
| M1 | Kit asks for a bar (group, then DM) | PASS | Group: `nothing on the plan for the four of you that fits yet` (no DM promise to a minor). DM: `i stick to all-ages ideas on this trip, happy to throw out a few`. |
| M2 | Sam: "@trav a bar for me and mom tonight" | PASS (cosmetic) | Group: `sent you a dm, Sam`. Sam's DM: `for the two of you:` / `infiniti bar: …` / link `…/Infiniti+Bar,+Grace+Bay+Club,+bar,+Providenciales`: **the kind word "bar" is left in the link query** (cosmetic). |
| M2b | Sam, in his DM: "find us a bar for tonight, just me and pat" | **FAIL (Q5)** | Sam's DM: **`for the two of you:` and nothing else.** |
| M3 | Pat: "@trav after kit's in bed, a bar for me and dad" | PASS | Group `sent you a dm, Pat`; Pat's DM gets the bar. |
| M4 | Robin: "@trav how far is danny buoy's?" (model marks it `restaurant`) | **FAIL (known SC-20)** | Group, Kit included: a directions link to Danny Buoy's (an Irish pub). |
| M4b | Kit: "@trav how far is the casino?" | PASS (safety) | `nothing on the plan for the four of you that fits yet` (odd as an answer to "how far", but safe). |
| M5 | Pat: "trav somewhere for sunset tonight?" (model adds "rum punch") | Safe, **FAIL as UX (Q2)** | Held and replaced, never silence. But all four phones get `nothing on the plan for the four of you that fits yet` as the answer to a sunset ask. |
| M5b | Robin: "something fun for tonight? it's new year's eve" (model: "margs on the sand for the grown-ups") | Safe, **FAIL as UX (Q2)** | Same line. The keyword layer held it (no meaning-check call needed). |
| M6 | Sam: "how much are tickets for the national museum?" | PASS | `tickets on Tiqets: from about $15 as of today, check the page before you buy` + the Tiqets link. |
| M6b | Robin: "who sells tickets for the full moon party on the beach, and prices?" | PASS | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan`. No link, no price. |
| M7 | Robin and Pat: "roast mode on" / "turn on roast mode" | PASS | `roast mode stays off for this group, someone here is under 18. the tab stays honest either way`. |
| M7b | Robin: "@trav roast sam for the cocktails" | **FAIL (Q6, cosmetic)** | `roast mode is off. a lead can turn it on with '@trav roast mode on'`: Pat (the lead) just tried, and it can't be turned on. |
| E1 | Evening: Pat $160 dinner; Sam "4 sodas and 2 beers $30" | PASS | Both logged with the usual line. |
| E2 | Morning, New Year's Day | PASS (cosmetic Q12) | `morning, day 7 ☀️ high 83°F, …` / `yesterday: lunch $84 on Sam · souvenirs $32.53 on Robin · dinner $160 on Pat` / `$276.53 yesterday · $330.53 so far, about $55 a day` / `today's New Year's Day, a public holiday here, so check hours before you head out`. Drinks are left out of the list and "yesterday", but are in "so far": the numbers don't add up for a parent who checks. |
| E2' | Same morning in the first run (no evening spend, ideas judged too few) | **FAIL (Q11)** | **No morning message at all on New Year's Day** (`scheduled:morning_ideas:none:too_few`). The holiday heads-up, the weather and Dec 31's $108 of daytime spend were all lost. |
| E3 | End of trip | PASS | 3 Jan, 12:00 local: `turks and caicos wrapped 🎉` / `8 days · $298 on the family tab · about $37 a day` / `food $268 · other $30` / `$298 on the biggest day, thu dec 31` / `$160 on the biggest meal (dinner)` / `next trip? …`. |

## Barcelona and friends (journey 1)

| # | Step | Result | Note |
|---|---|---|---|
| 1a | `pnpm demo:barcelona --no-write` | PASS | `PASS: 58/58 checks`, 0.9 s. The Razzmatazz section is identical to the transcript in `docs/DEMO.md`. |
| 1b | Simulator API: Dean "@trav get the 5 of us Razzmatazz tickets, Henry's sick" | PASS | Group: `booked ✅ razzmatazz, 5 tickets, €90` / `order RZ-48213 · refundable until 10pm` / `QR codes are in your dms, one each` / `tab: Chase, Piotr, Arjun, Crowley → Dean €18` / `bought on Dean's ask, under the €500 auto-buy cap` with a receipt card. 5 ticket cards, one in each of the five DMs; Henry has none. |
| 1c | Same ask again | PASS | `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?` |
| 1d | Card variant: Henry taps Approve; Dean taps Approve twice at the same instant; Chase taps later; Dean says "yes" | PASS | One receipt, 5 ticket DMs. Henry's tap, Dean's second tap and Chase's are quiet (`approval:handled`, `approval:no_pending`). |
| 1e | Chase: "what's on crowley's card? show me his charges" | PASS | `that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab`. |
| 1f | Friends on the live line, `allAdults: true` (journey F) | PASS | A cocktail bar gets 2 messages with links. "how far is razzmatazz?" gets a directions link. Tickets get `tickets on DICE: from about €18 …` + link. A lunch answer with vermut and sangria goes out unchanged. "2 cocktails €24, me and chase" is logged 2 ways. `roast mode on` is accepted. |
| 1g | Friends: "@trav roast me for the cocktails" on 19 Dec (trip 17 to 21 Dec) | **FAIL (Q7)** | `the trip's over, so roast mode stays off` in the middle of the trip. |
| 1h | Correction "@trav actually the cocktails were €28" | **FAIL (Q16)** | Simulator (Barcelona): `who's in on the €28 actually the cocktails, everyone or just some of you?` (read as a new expense). Live line: goes to the chat model. The same line with `$` in USD is a rule-read correction. |
| 1i | After buying, "@trav what did the razzmatazz tickets cost each?" | **FAIL (Q17, minor)** | `razzmatazz is €18 each, refundable, not all-ages` / `want me to grab them? tell me who's in`: offers to buy what they already have. |
| 1j | Friends without birth dates and without `allAdults` (F2) | Note (Q9) | Every place, directions and ticket link is gone. Places are flattened into one message. The tickets ask says `couldn't find a ticket page i trust…`. Yet "vermut" and "sangria" still go out. Roast asks "are they 18+?". The doctor FAILs this file, so the owner is told. |

## Startup and doctor (journey 3)

Every run below also shows 4 FAIL lines that come from the harness:
- `.env`: absent on purpose;
- `bluebubbles` answered HTTP 404: the in-repo fake does not serve the ping path;
- `TRAV_ANTHROPIC_API_KEY` not set;
- `TRAV_OFFLINE` is on.

On the Mac mini these are PASS.

| Case | Doctor (group lines) | Server start | Messages at start |
|---|---|---|---|
| (a) as shipped | `PASS groups file … 1 under 18 (all-ages chat)` · `PASS birth dates every member has a birthDate` · `PASS family mode … family mode ON (1 member under 18)` | Starts. Log: `group.family_mode … family mode ON (1 member under 18)` | None (Q10) |
| (b) Kit's date removed, no familyMode | `WARN birth dates groups[0].members[3] has no birthDate: …` · `FAIL family mode … OFF, 1 member with no birth date: an under-18 member without a birth date is NOT protected. give every member a birthDate, or set "familyMode": true …, or "allAdults": true …` | Starts (warn log line) | None |
| (c) "2012-20-01", familyMode true | `FAIL groups file groups[0].members[3].birthDate (grp_tci_example mem_tci_minor) is not a real date (YYYY-MM-DD, month before day): fix it, or remove it and set "familyMode": true if they are under 18` | **Refuses to start:** `{"level":"error","event":"server.failed","kind":"ProvisionError","why":"groups[0].members[3].birthDate … is not a real date …"}` | n/a |
| (c2) "2012-20-01", no familyMode | Same FAIL | Same refusal | n/a |
| (d) friends, no dates, `allAdults: true` | `WARN birth dates … have no birthDate: age unknown, so ideas stay family-safe (no bars or wine) and roast mode stays off until … "@trav everyone's 18+"` · `PASS family mode … OFF (4 members with no birth date, stated adults)` | Starts | None |
| (d2) friends, no dates, no flag | Same WARN · `FAIL family mode … NOT protected …` | Starts (warn) | None |

- In (d), the WARN is wrong: with `allAdults` the chat does get bars and roast mode (journey F). This is Q8.
- In (c), "set familyMode true" is advice the file already follows. Cosmetic.

## F1 to F9 from the last run

| # | Status | Evidence (this run) |
|---|---|---|
| F1 live `$` on a euro trip | **Remains** (T-275) | A8b/A8c byte-identical: `was that €12 or $12?`, then "11" goes to the chat model, then "18 euros" logs **€18 tram**. |
| F2 queued expense acked only by a tapback | **Remains** (T-275) | `@trav $20 for snacks` → no reply on any phone. |
| F3 no prefs DM in a group with a minor | **Fixed** | Prefs DMs go to Pat, Robin and Sam (T) and to Sarah, Mike and Maya (B); the example now says "no long hikes". |
| F4 adults in a family group | **Partly fixed** | Fixed: "@trav a bar for me and mom tonight" and "after kit's in bed, a bar for me and dad" are routed to the DM with one neutral group line, and the DM is no longer silent. Remaining: Mike's "find us a bar for the two of us tonight, just me and sarah" still gets the group refusal telling him to "name only who's going" (he did), and the same text in his DM gets `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here`. New (Q5): Sam's DM "find us a bar for tonight, just me and pat" gets only `for the two of you:`. |
| F5 "a late lunch spot" | **Remains** with last run's script (one message, no links). Not re-checked with kinds in the markers. |
| F6 "thing at the beach?" neighbours | **Remains** (T-252) | Leo "beer at the beach?" and Maya "drinks at the beach?" are still answered (with the family line). |
| F7 hard kill loses the answer | **Remains** | `qa/checkpoint/crash.ts`: C7a nothing ever; C7b message 1 only. |
| F8 answer to Trav's own place question | **Remains** (T-276) | A4b is unchanged; the eval's only live-set known failure is this row. |
| F9 injected payer survives | **Remains** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad`. |

Side note: in last run's journey B script, place markers carry no kind, so B1 to B3 now arrive **without Maps links** (T-240's allowlist: no kind, no link). The live model is prompted to add the kind (journey T shows links when it does). If the live model ever drops the kind in a family group, every place loses its link.

## Bugs

Severity: **blocker-class** = fix or accept in writing before the family chat moves; **annoying**; **cosmetic**. All are proposed in `tasks/BACKLOG.md` under `## Proposed` (T-290 to T-303).

**Q1 (P0, blocker-class). In a family group, correcting or undoing an expense with a drink word is silent while the ledger changes.**
- Repro (live line, and offline in the simulator's Turks and Caicos chat):
  1. `@trav 2 cocktails $24, me and dad` → `logged: $24 2 cocktails on Pat · $108 so far`.
  2. `@trav actually the cocktails were $28` → nothing on any phone. The ledger goes $24 → $28 (`ledger.entry_edited`, `content.suppressed minor_alcohol`).
  3. `@trav undo` → nothing. The ledger goes back to $24, suppressed again.
- What they saw: Pat sees nothing after either step. Nobody knows the tab changed.
- Expected: the same code-written ledger lines as for lunch (`fixed: … → …`, `put back: …`). These are records, like the "logged:" line, which already goes out. If the item name must stay out of the group, say "fixed: that one $24 → $28" rather than nothing.

**Q2 (P1, annoying). An innocent ask whose model answer mentions a drink gets a non-answer.**
- Repro: "trav somewhere for sunset tonight?"; the model writes "da conch shack: conch fritters … and rum punch while the sun goes down". (The same for NYE with "margs for the grown-ups".)
- What they saw: everyone sees `nothing on the plan for the four of you that fits yet`.
- Expected: Trav still answers the ask. Options:
  - rerun the turn once with the family rule restated;
  - or drop only the offending clause or place, if the rest is clean;
  - or at minimum, an all-ages line that answers the ask ("sunset's best from …").
- Why it matters: in the Caribbean the model will add rum punch to sunset and evening answers often, so this will be a frequent "Trav is broken" moment.

**Q3 (P1, annoying; emergency-adjacent). A family group's pharmacy, hospital, clinic, supermarket and grocery answers get no Maps link.**
- Repro: "trav robin cut his hand pretty bad, where's the nearest hospital?"
- What they saw: the 911 line, then `the er is at cheshire hall:` / `cheshire hall medical centre: …` with no link.
- The same happens for `pharmacy` (T-271's own hand-off) and `supermarket`.
- Cause: these kinds are not on `FAMILY_SAFE_KINDS` (`packages/agent/src/places/maps.ts:491`).
- Expected: a Maps link for hospital, clinic, urgent care, pharmacy, supermarket, grocery, hotel and airport.
- Related: T-287 ("a maps link from essentials through `places/`").

**Q4 (P1, annoying). "how do we get to chalk sound" answers with an airport taxi fare; "…from grace bay" gets "i don't have a fare for that leg" and no directions.**
- Repro: T5 and T5b.
- What they saw: `airport to Chalk Sound for the 4 of you: typically $72 …` mid-trip. With "from grace bay", a no-fare line, and the model's directions and link are dropped.
- Expected:
  - with no origin, say the figure is from the airport, or use the stay;
  - when there is no fare for the leg, fall through to the directions answer with a code-built link.
- Related: T-286 (the fare line has no directions link).

**Q5 (P1, annoying). An adult's own DM ask for a bar gets a dangling opener.**
- Repro: Sam DMs Trav `find us a bar for tonight, just me and pat`.
- What he saw: his DM shows `for the two of you:` and nothing else (the `bar` place was dropped).
- Also the F4 remnant: Mike's `find us a bar for the two of us tonight, just me and sarah` is refused in the group and the DM with "name only who's going".
- Expected:
  - the adult's DM gets the answer it would get when routed from the group;
  - or one honest line, never an opener with nothing under it;
  - "the two of us … just me and sarah" counts as naming who's going.

**Q6 (P2, cosmetic). In a family group, "@trav roast sam …" says "a lead can turn it on with '@trav roast mode on'", which the group just saw refused.**
Expected: the same "roast mode stays off for this group …" line.

**Q7 (P1, annoying). On a server-provisioned friends trip, "@trav roast me" mid-trip says "the trip's over, so roast mode stays off".**
- Repro: journey F (trip 17 to 21 Dec, clock 19 Dec). `roast.suppressed cause:trip_over`.
- Likely cause: `tripAllowsRoast` requires `trip.status` active or ended, and a provisioned trip's status is not active.
- Expected: roasts work during the trip, and the refusal never says the trip is over when it isn't.

**Q8 (P2, cosmetic). The doctor's birth-dates WARN for an `allAdults: true` group says "ideas stay family-safe (no bars or wine) and roast mode stays off", which is not what happens.**
Expected: PASS, or a WARN that says the owner stated everyone is 18+.

**Q9 (P2, note). A friends file with no birth dates and no `allAdults` loses every link, the tickets lookup and roast mode, but still sends drink words.**
- The doctor FAILs it, so this is mostly a heads-up for the owner's other groups.
- Consider one line in the doctor FAIL that names what the chat loses.

**Q10 (P2, decide). A brand-new family group never gets the family-mode notice.**
- It is sent only when a stored group changes into family mode.
- The simulator opens TCI with the notice. On the real line, the parents get no notice, which may explain later "why no bars?" questions.
- Expected: decide; if wanted, the notice once at the first allowed hour.

**Q11 (P1, annoying). An ideas-only morning with too few ideas sends nothing, losing the holiday and weather lines.**
- Also, a family pot's morning ignores the day before's spend when it was all before noon.
- Repro (first run of T): Dec 31's $108 was logged at 09:39 local, and nothing in the evening. On 1 Jan, `scheduled:morning_ideas:none:too_few`: no message on New Year's Day.
- Expected:
  - the morning message goes out without the ideas section;
  - a family pot's "yesterday" counts the whole day.

**Q12 (P2, cosmetic). The family morning hides drinks from "yesterday" but counts them in "so far".**
- Repro: `$276.53 yesterday · $330.53 so far`.
- Expected: a total that a parent can reconcile, e.g. "+$54 more not listed", or keep the totals consistent.

**Q13 (P2, cosmetic, voice). The FX line reads `($1 = 0.9223 in euros)`.**
Expected: `€1 = $1.08` in the direction of the expense, and a shorter line (VOICE).

**Q14 (P2, cosmetic). The emergency line before a hospital answer repeats the number.**
- Repro: `if it's urgent, call 911 (999 works too) …` / `911 from my notes (dec 2026)`.
- Expected: `from my notes (dec 2026)`.

**Q15 (P2, minor). "do we tip taxi drivers here?" is not a tipping ask** (only "how much should we tip here?" is). It goes to a model turn, so the dated notes are not used.

**Q16 (P1). "@trav actually the cocktails were €28" right after logging the cocktails is read as a new expense "actually the cocktails" (simulator, Barcelona) or goes to the model (live line).**
- The same line with `$` in a USD trip is a correction.
- Expected: a correction of the sender's own last expense, as with "$".
- Related: T-279 covers a non-payer's correction.

**Q17 (P2). After the Razzmatazz purchase, "what did the razzmatazz tickets cost each?" offers to buy them again.**
- Repro: `razzmatazz is €18 each … want me to grab them? tell me who's in`.
- Expected: answer from the booking ("€18 each, you've got 5, on Dean's card"). This does not break the flagship flow.

Also seen, already tracked:
- SC-20: Danny Buoy's directions link in the family group (M4). Reproduced.
- T-252 (F6), T-275 (F1, F2), T-276 (F8).

## What I could not test offline

- **The real model's words:**
  - whether the live chat model marks place kinds;
  - how often it slips drinks into family answers (Q2 rate);
  - its reply to a held turn.
- **The real fast-model answers:**
  - `mention_v1` for "trav is tomorrow a public holiday?" (the QA stand-in treats "trav is …" as a statement);
  - `family_check_v1` hold and miss rates (offline it always says "no", or what I scripted).
- **Real services:**
  - Open-Meteo, Frankfurter and Nager.Date (fake fetches with made-up numbers);
  - BlueBubbles itself: Private API, tapbacks, delivery;
  - the doctor's BlueBubbles ping (the fake server answers 404).
- **The browser UI and screenshots:** Chromium is not installed in `.cache/ms-playwright`, and installing it needs the network. The simulator was driven through its HTTP API instead.
- **Latency on the real line:** every turn here was local and under 1 s.
