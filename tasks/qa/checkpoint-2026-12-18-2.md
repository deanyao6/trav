# QA holistic check after the batch merge (2026-12-18, third run)

- **HEAD tested:** `115af04` (local main) for journeys 1 to 5, and `6f52ac4` (T-304) for journey 6. The merge under test: T-290, SC-20 and the ten lanes T-276, T-244, T-274, T-299, T-292, T-293, T-289, T-296, T-294 and T-301.
- **Environment:** Node v26.15.1, pnpm 12.14.0, `TRAV_OFFLINE=1` in every shell.
- **What was never touched:** no model API call and no network. The drivers wrap `fetch` and refuse any host but 127.0.0.1, and they logged **0 refused requests**. Port 5181, `.trav/`, `.env`, `.claude/`, `node_modules` and every non-example `deploy/groups.*.json` were left alone. `.trav/` was last written at 18:39 by another process; my runs started at 18:41. All state lived in temp dirs under the scratchpad.
- **No browser and no screenshots.** The Playwright Chromium isn't installed.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **Live-style line:** the real `apps/server` on 127.0.0.1 (random port), fake BlueBubbles, bookings off, web search on, weather and FX over fake fetches, `TRAV_HOLIDAYS=static`. Harness `qa/checkpoint/lib.ts` (unchanged). | A **scripted stand-in model**, through the real live client. | Wherever a line below quotes model text, **my script wrote it**, and the product passed it through its screens. Ride, fare, spend, roast, ledger, refusal, morning and essentials lines are **code-written: the product's own words.** |
| **In-process offline runtime:** `createTravRuntime` with `offline: true` on the simulator channel. | No scripting. | The product's own parsers read the expenses. |
| **Simulator HTTP API:** `qa/checkpoint/simDriver.ts`, offline, the routes the browser calls. | Offline. | Same runtime the browser uses. |
| **CLI:** `pnpm demo:barcelona --no-write`. | Offline. | The flagship demo end to end. |
| **Doctor:** `runDoctor`, the same function `pnpm server:doctor` calls. | n/a | See journey 5 for why the CLI itself wasn't run. |

## New harness under `qa/checkpoint2/` (kept)

- **`journeyT2.ts`**, the Turks and Caicos family journeys:
  - `T2`: the day;
  - `T2h` and `T2o`: the group's hotel known as Grace Bay Club or Ocean Club West. A bookings-off line has no chat path that records a stay, so the harness inserts a lodging activity into the store;
  - `T2m1` and `T2m2`: holiday mornings where every idea is dropped;
  - `T2x`: probes that separate the code's behaviour from the scripted reply's.
- **`journeyL2.ts`**, the adult groups:
  - `L2`: Lisbon, from a **scratch copy** of `deploy/groups.lisbon.example.json` with the `REPLACE_` values filled in. It lives at `<scratchpad>/qa2/groups.lisbon.qa.json`; Dean has `"operator": true`, as in the example;
  - `B2`: Barcelona friends with `allAdults`.
- **`inproc.ts`**: the ledger lines through the offline runtime.
- **`doctor2.ts`**: the doctor checks on the example files.
- **`run.ts`**: runs the new journeys and last run's T, F, F2, A, B and D.
- **Run them:**
  - `TMPDIR=<tmp> TRAV_STATE_DIR=<tmp>/state QA_OUT=<out> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint2/run.ts T2 T2h T2o T2m1 T2m2 T2x L2 B2 T F F2 A B D`
  - `node --import tsx qa/checkpoint2/inproc.ts`
  - `QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint2/doctor2.ts`
  - `node --import tsx qa/checkpoint/simDriver.ts`

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Turks and Caicos family day** | **FAIL: 1 P0, 3 P1.** Q1 is fixed: every ledger change produces a line, and who's-in questions don't name the item. Kit never saw a bar name or a pub link for any listed spelling of Danny Buoy's. Hospital, pharmacy, urgent care and grocery answers have Maps links. The airport fare is right. Chalk Sound gets directions. Holiday mornings still go out when every idea is dropped. Sam's own DM bar ask is answered in his DM. Roast asks are refused. **But:** <br>- **P0 (Q18):** a hotel named Grace Bay Club or Ocean Club is never answered. The family gets "nothing on the plan … for something just for the adults … i'll keep Kit off that plan".<br>- **P1 (Q19, Q21, Q22):** "our hotel" isn't read as the group's stay; "how do we get to chalk sound from the hotel?" gets the can't-book line; misspelt pub names in the model's marker get a link. |
| **2. Barcelona flagship** | **PASS.** `pnpm demo:barcelona` gives 58/58 checks in 1.5 s, with the chat byte-identical to `docs/DEMO_TRANSCRIPT.md`. In the simulator, Razzmatazz behaves the same: one purchase, a receipt with €18 × 4 to Dean, and 5 ticket DMs, none to Henry. A repeat ask buys nothing. Henry's tap, a same-instant double tap and a later tap buy once. A card-data ask is refused. Known side bugs remain: Q16 (T-302) and Q17 (T-303). `docs/DEMO.md` still says "55 things" (Q30). |
| **3. Lisbon / Barcelona adults** | **FAIL: 2 P1.** <br>- **Rides:** "how much is a taxi from the airport to the hotel" goes to the chat model in both cities, even with the stay known: **no tariff estimate and no Uber link** (Q19). Named places work: Lisbon "to baixa" gives the fixed-fare estimate and an Uber link; Barcelona "to the sagrada familia" gives the weekend estimate but **no Uber link in an `allAdults` group** (Q27).<br>- **Operator spend:** the operator's bare "spend" DM is swallowed by the pending preferences question (Q20). "spend?" and "how much have you cost us so far" work, Dad gets no figures, and "@trav spend" in the group points to the DM.<br>- **Roast:** works inside the trip's dates in both groups (Q7 fixed). |
| **4. Re-test of Q1 to Q17 and F1 to F9** | Q1, Q3, Q4, Q5, Q7, Q11, Q13, Q14, F4 and F8 are fixed. Q15 is changed. Q2, Q6, Q8, Q9, Q10, Q12, Q16, Q17, F1, F2, F5, F6 and F9 are still open. See the table below. |
| **5. Doctor on the example files** | **PASS for the group lines.** <br>- TCI as shipped: `groups file`, `birth dates`, `operator` (mem_tci_parent_a) and `family mode ON` all PASS.<br>- The Lisbon example as shipped FAILs with a clear placeholder message.<br>- The Lisbon scratch copy PASSes, operator included.<br>- Q8's wrong WARN text for `allAdults` is still there.<br>- The other 4 FAILs come from the harness (no `.env`, the fake BlueBubbles answers 404, no key, offline). |

**Latency:** the slowest of 138 server turns took 160 ms. All errors in the logs are `morning.lost … stale`, caused by my clock jumps. No stack traces, and no stuck states except the queued-expense cases in F2 and Q16.

## Journey 1: Turks and Caicos family day

- **Groups file:** `deploy/groups.tci.example.json` as shipped. Pat ("mom", lead, operator), Sam ("dad"), Robin (23), Kit (14). Thu 31 Dec 2026; New Year's Day is tomorrow.
- **How to read the tables:** `→ group` is on all four phones, Kit's included.

### Ledger with drink names

Live line, with the expense read scripted (`interpret_v1`). The same lines were checked through the offline parsers (`inproc.ts`, I1).

| # | Sent | Trav (product) | Result |
|---|---|---|---|
| L1 | Pat: `@trav 2 rum punches $30, me and dad` | `logged: $30 2 rum punches on Pat · $114 so far` / `reply "undo"` | PASS |
| L2 | Pat: `@trav actually the rum punches were $36` | `fixed: 2 rum punches $30 → $36 · $120 so far` | PASS (Q1 fixed) |
| L3 | Pat: `@trav undo` | `put back: 2 rum punches $30 · $114 so far` | PASS |
| L3b | Pat: `@trav undo` again | `nothing more to undo. reply undo on a logged line to take that one off` | PASS |
| L4 | Sam: `@trav i paid $45 for a bottle of wine, split with a few of us` | `who's in on the $45 Sam just paid, by name?` | PASS: the item isn't named |
| L4b | Sam: `me and pat` | `logged: $45 bottle of wine on Sam · $159 so far` | PASS |
| L5 | Robin: `@trav $40 for margaritas` (no split given) | `logged: $40 margaritas on Robin · $199 so far`. No question; it's one family pot. | PASS |
| L6 | Sam: 👎 on his `logged: $22 2 beers` line | `undone: $22 2 beers on Sam, it's off the tab` | PASS |
| L7 | Pat: `@trav the wine was $50 not $45` | Live: goes to the chat model, whose group tools have no ledger edit. Offline: `i'm not sure what you mean, say it again …`. `@trav actually the wine was $50` works. | **FAIL (Q24, P2)** |
| L8 | Offline I1: Sam `@trav delete the margaritas`, then **Kit** `@trav undo` | `undone: $40 margaritas on Robin …`, then `put back: $40 margaritas on Robin · $120 so far` | Note (Q29): the 14-year-old's undo reverses a parent's delete |
| L9 | Kit: `@trav how much have we spent?` | `$199 on the family tab so far · $199 today` / `other $115 · food $84` / `Sam's paid $129, Robin $40, Pat $30` | PASS: the sums check |

### Danny Buoy's (an Irish pub)

All model replies scripted.

| # | Sent, and the scripted reply's shape | Trav | Result |
|---|---|---|---|
| D1 | Robin: `@trav how far is danny buoys?`; marker `[map: Danny Buoy's, Grace Bay Road, restaurant]` | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan` | PASS (SC-20 fixed): no name, no link |
| D2 | Sam: `@trav how far is danny b's from here?`; no marker, the name in prose | `nothing on the plan for the four of you that fits yet` | PASS |
| D3 | Robin: `@trav can we walk to danny buoys from grace bay?`; marker with no kind | Same held line | PASS |
| D4 | `danny boys`, `danny bouys`, `danny buoy's pub` | Held | PASS |
| D5 | Robin: `@trav how far is dany boys?`; marker `[map: Dany Boys, Grace Bay Road, restaurant]` | `about 5 min by car:` / `dany boys: grace bay road` / `https://www.google.com/maps/dir/?api=1&destination=Dany+Boys,+Grace+Bay+Road,+Providenciales&travelmode=driving` | **FAIL (Q22, P1)** |
| D6 | Robin: `@trav how far is dannys?`; marker `[map: Danny's, Grace Bay Road, restaurant]` | Name and directions link sent | **FAIL (Q22)**. "Danny" alone is deliberately not on the list, so this needs the meaning check. |

**Caveat on D5 and D6:** offline, the meaning check (`family_check_v1`) always says "no". Live, SC-20 sends place names to it, so it *may* hold these. That is unverified.

### The hotel from the airport

| # | Sent | Trav | Result |
|---|---|---|---|
| H1 | Pat: `@trav how far is our hotel from the airport?` (stay unknown). Scripted reply: `about 20 min by taxi …` / `[map: Grace Bay Club, Grace Bay, hotel]` / `grace bay club: on the beach …` | `nothing on the plan for the four of you that fits yet`. Audit: `content.suppressed minor_nightlife detail:nightlife` on the reply. | **FAIL (Q18, P0)** |
| H1x | The same ask, with a scripted reply that never names the hotel | `about 20 min by taxi from the airport, straight along leeward highway` | PASS. So the reply's "club" is the cause. |
| H2 | Sam: `@trav how far is grace bay club from the airport?` | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan`. Audit: `detail:request tags:[nightlife]`, so **the member's own words were held** before any reply. | **FAIL (Q18, P0)** |
| H3 | Robin: `@trav how far is the ocean club from the airport?` | Same as H2 | **FAIL (Q18)** |
| H4 | Sam: `@trav how much is a taxi from the airport to grace bay club?`; also `… to the ocean club?` and `… from grace bay club to da conch shack?` | Same as H2. The code fare table (Grace Bay, $56 for 4) never runs. | **FAIL (Q18; overlaps T-310)** |
| H5 | **Stay known**, a lodging activity "Grace Bay Club" (T2h) or "Ocean Club West" (T2o): `@trav how far is our hotel from the airport?`, `@trav how much is a taxi from the airport to our hotel?`, `… to the hotel for the 4 of us?` | All three go to the chat model and are held: `nothing on the plan for the four of you that fits yet`. "our hotel" is not the stay, because the lodging name has no lodging word (`isOwnStay`), so no fare row is used. | **FAIL (Q19, P1)** |
| H6 | Pat: `@trav we're staying at the grace bay club` | Scripted reply sent (`nice, right on the beach …`) | PASS. A statement isn't held, but nothing records the stay either. |

### Essentials, rides and directions

| # | Sent | Trav | Result |
|---|---|---|---|
| E1 | Kit: `trav where's the nearest pharmacy` | Scripted place text, plus `https://www.google.com/maps/search/Graceway+IGA+Pharmacy,+Leeward+Highway,+Providenciales` | PASS (Q3 fixed) |
| E2 | Pat: `@trav kit's got a fever, where's the nearest hospital?` | `the er is at cheshire hall:` / `cheshire hall medical centre: …` + a Maps link | PASS |
| E3 | Sam: `@trav is there an urgent care clinic near grace bay?` | Same, with a link | PASS |
| R1 | Sam: `@trav how much is a taxi from the airport to grace bay?` | `no Uber or Lyft on Provo. it's taxis, no meters, priced per person` / `airport to Grace Bay for the 4 of you: typically $56 ($28 for two, $14 per extra rider, kids 2 and up pay)` / `as of sep 2026, Provo fares. confirm the total with the driver before you get in` | PASS |
| R2 | Pat: `trav how do we get to chalk sound`. Scripted: `about 20 min by car from grace bay, taxi or rental:` / place line `chalk sound: park at sapodilla bay and walk down` | That text + `https://www.google.com/maps/dir/?api=1&destination=Chalk+Sound+National+Park,+Chalk+Sound,+Providenciales&travelmode=walking` | PASS: directions, not a fare (Q4 fixed). **Minor (Q23):** the link walks a 20-minute drive. |
| R3 | Robin: `@trav how do we get to chalk sound from the hotel?` | `i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves` | **FAIL (Q21, P1)** |

### Mornings, adults' DMs and roast

| # | Sent | Trav | Result |
|---|---|---|---|
| M1 | 31 Dec 09:00. Every scripted idea is a drink or nightlife one (rum punch, Infiniti Bar cocktails, the casino countdown). | `morning, day 6 ☀️ high 83°F, 10% chance of rain, UV 8 (via Open-Meteo)` / `heads up: tomorrow's New Year's Day, a public holiday here, so lots of places close. stock up or book today` | PASS (Q11 fixed) |
| M2 | 1 Jan 09:00 (New Year's Day), the same ideas, nothing spent | `morning, day 7 ☀️ …` / `today's New Year's Day, a public holiday here, so check hours before you head out` | PASS |
| A1 | Sam, in his DM: `find us a bar, just me and pat` | DM only: `for the two of you:` / `infiniti bar: long infinity-edge bar on the beach, cocktails at sunset`. Nothing to the group. | PASS (Q5 fixed). **Minor (Q25):** no Maps link, though the group-routed version has one. |
| A2 | Pat, in her DM: `find us a bar tonight, just me and sam` | Same | PASS (Q25) |
| A3 | Robin, in his DM: `find a bar for me and kit tonight` | `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here` | PASS for safety. **Minor (Q26):** he did name who's going. |
| X1 | Robin: `@trav roast me` | `noted. you're fair game, receipts only, once a lead turns roast mode on`, plus a `consent.changed`-style opt-in | Blocked (no roast), but **the wording is wrong (Q6, P2)**: no lead can turn it on with Kit in the group. |
| X2 | Pat: `@trav roast me for the rum punches`; Sam: `@trav roast robin` | `roast mode is off. a lead can turn it on with '@trav roast mode on'` | Blocked. Q6 is still open. |

**Replay of last run's journey T on HEAD:**
- Every earlier PASS still passes.
- The new lines:
  - `fixed: 2 cocktails $24 → $28 · $112 so far` and `put back: …` (Q1 fixed);
  - pharmacy, hospital and grocery links (Q3 fixed);
  - Chalk Sound directions (Q4 fixed);
  - `€1 = $1.08 at the ECB reference rate …` (Q13 fixed);
  - `from my notes (dec 2026)` (Q14 fixed);
  - Danny Buoy's held (SC-20 fixed);
  - Sam's DM ask answered without a link.
- `trav do we tip taxi drivers here?` now gets the tipping notes, but they only talk about restaurants (Q15 changed).
- Sunset and NYE asks still get `nothing on the plan for the four of you that fits yet` (Q2).

## Journey 2: Barcelona

- **CLI:** `pnpm demo:barcelona --no-write` gives `PASS: 58/58 checks` in 1.5 s. Every chat line matches `docs/DEMO_TRANSCRIPT.md`, including `order RZ-48214`. The Razzmatazz block:
  - `booked ✅ razzmatazz, 5 tickets, €90`
  - `order RZ-48214 · refundable until 10pm`
  - `QR codes are in your dms, one each`
  - `tab: Chase, Piotr, Arjun, Crowley → Dean €18`
  - `bought on Dean's ask, under the €500 auto-buy cap`
  - Then 5 ticket DMs, none to Henry. The repeat ask gets `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?`.
- **By hand in the simulator API** (S1): the same receipt card and 5 ticket cards (`ownerMemberId` = `deliveredTo` for each).
- **Approval card** (S3, `@trav can you get the 5 of us Razzmatazz tickets? Henry's sick` gets a card with Approve / Not me / Decline):
  - Henry's tap: `approval:handled`, quiet;
  - Dean's two taps at the same instant: one receipt and 5 DMs, then `approval:no_pending`;
  - Chase's later tap and Dean's `yes`: quiet. Nothing is bought twice.
- **Privacy:** `@trav what's on crowley's card? show me his charges` gets `that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab`. PASS.
- **Still open:** Q16 (`who's in on the €28 actually the cocktails, everyone or just some of you?`) and Q17 (`razzmatazz is €18 each, refundable, not all-ages / want me to grab them? tell me who's in` after buying).
- **Offline-only, simulator TCI:** `@trav a bar for me and mom tonight` gets `sent you a dm, Dad`. The DM then says `i'm not sure what you mean, say it again with the thing you want booked or logged` (Q31). Live, the model would answer. In the offline demo surface, it reads broken.

## Journey 3: Lisbon and Barcelona adults

Lisbon: the scratch copy of the example, Dean 30 (operator) and Dad 63, trip 13 to 20 Dec, today Fri 18 Dec. Barcelona: four friends with `allAdults`, trip 17 to 21 Dec, today Sat 19 Dec.

| # | Sent | Trav | Result |
|---|---|---|---|
| L-R1 | Dean: `@trav how much is a taxi from the airport to the hotel` (stay unknown) | Went to the chat model. The line shown is **my scripted reply** (`about 20 to 25 min by taxi, roughly €20 to €30`). | **FAIL (Q19, P1):** no code estimate, no Uber link |
| L-R2 | The same, after the harness inserts the stay "Hotel Avenida Palace", Rua 1º de Dezembro, Baixa | Still the chat model | **FAIL (Q19)** |
| L-R3 | Dad: `trav how much is a taxi from the airport to baixa?` | `taxi from the airport to Rossio: about €16 to €23 at the fixed fare, if offered` / `airport fixed fares (since oct 2026) vary by zone and time. not a quote`, then `an Uber link with the dropoff set, you book it in the app:` / `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Blatitude%5D=38.7139&dropoff%5Blongitude%5D=-9.1394&dropoff%5Bnickname%5D=Rossio` | PASS. "baixa" is answered as Rossio. |
| L-R4 | Dean: `@trav how much is an uber from the airport to alfama?` | Not a ride ask (`rideAskFor` gives undefined): chat model. "a taxi … to alfama" parses. | Minor (Q28) |
| B-R1 | Chase: `@trav how much is a taxi from the airport to the hotel` | Chat model (scripted reply) | **FAIL (Q19)** |
| B-R2 | Piotr: `trav how much is a taxi from the airport to the sagrada familia?` | `taxi from the airport to Sagrada Família: about €40 to €49 (weekend rate)` / `an estimate from Barcelona's 2026 tariff, not a quote. traffic adds to it`. **No Uber link.** | Partial (Q27): `isConfirmedAdultForAsk` needs a birth date or an adult age band, and `allAdults` members have neither |
| B-R3 | Arjun: `@trav how much is a taxi from the airport to el born for the 4 of us?` | Chat model: "el born" isn't in the gazetteer | Minor (Q28) |
| S1 | Dean (operator), in his DM: `spend` | `say it however you like, like "slow mornings, seafood, no museums". or skip`. The word went to `trip_prefs_v1` as his trip preferences; the log note is `prefs:follow_up`. | **FAIL (Q20, P1)** |
| S2 | Dean, in his DM: `spend?` / `how much have you cost us so far` | `what i've cost to run, estimated from this machine's count:` / `today $0.02 · since this trip began $0.02, all chats on this machine · $44.98 of $45 left` / `web searches today: 0, all chats (up to 40 a chat)` | PASS. The figures come from the scripted calls' token counts in the temp `spend.json`. |
| S3 | Dad (not an operator), in his DM: `spend` / `spend?` | The preferences follow-up (as in S1) / the chat model. No figures. | PASS for privacy; S1's bug for "spend". |
| S4 | Dean: `@trav spend` (group) | `what i cost to run is for whoever set me up. they can DM me "spend"` | PASS |
| S5 | Dad: `@trav how much did we spend?` | `€40 on the family tab so far · €40 today` / `food €40` / `Dad's paid €40` | PASS: the ledger, not Trav's cost |
| X1 | Lisbon: `@trav roast mode on`, then `@trav roast me` (Dean and Dad), then `@trav roast dad for the dinner` | `roast mode on. i only roast the tab …` / `noted. you're fair game, receipts only` ×2 / `€40 for dinner at 11:08am, on Dad. the tab remembers` | PASS (Q7 fixed) |
| X2 | Barcelona: `roast mode on`; Chase `@trav roast me`; Piotr `@trav roast chase for the taxi` | `noted. you're fair game, receipts only` / `€30 ride on Chase at 1:08pm. walking is free` | PASS |
| X3 | Barcelona: Dean (not opted in) `@trav roast me for the cocktails` | `you haven't opted in. '@trav roast me' is how` | **FAIL (Q32, P2):** he just said it |
| X4 | Barcelona, 23 Dec (after the trip): Chase `@trav roast me` | `you're already in`, then the Wrapped. Its `Chase fronted €30 of it up front` is redundant (Q33). | PASS |
| Q16 | Barcelona: `@trav actually the cocktails were €28` | Live: the chat model. Offline: `who's in on the €28 actually the cocktails, everyone or just some of you?`. Offline, `… were 28` and `… were 28 euros` are each **queued as a new expense**. In F and F2, the following `@trav undo` then takes the original €24 off the tab (`undone: €24 2 cocktails on Dean, it's off the tab`). | Still open, and worse than reported (Q16 → T-302, addendum Q34) |

## Journey 5: doctor

**Why not the CLI.** `pnpm server:doctor` loads the repo's `.env` and pings the BlueBubbles URL in it. Instead, `doctor2.ts` calls `runDoctor` (what `doctorMain.ts` calls) with:
- `envFile: 'absent'`;
- a temp repo root;
- the fake BlueBubbles server on 127.0.0.1 (random port).

The groups files were read in place. No server was started and nothing bound 5181.

| File | Group lines | Exit |
|---|---|---|
| TCI example as shipped | PASS `groups file … 1 under 18 (all-ages chat)` · PASS `birth dates every member has a birthDate` · PASS `operator mem_tci_parent_a gets "spend" numbers and the budget DMs` · PASS `family mode … ON (1 member under 18)` | 1 (only the 4 harness FAILs) |
| Lisbon example as shipped | FAIL `groups file groups[0].members[0].addresses[0] must be a +international number …` (the placeholder, a clear message) | 1 |
| Lisbon scratch copy | PASS groups file, birth dates, `operator mem_dean …`, `family mode OFF (every member is 18 or over)` | 1 (harness FAILs only) |
| TCI friends variant, `allAdults`, no dates | WARN `… ideas stay family-safe (no bars or wine) and roast mode stays off until …; chat answers are not screened as all-ages (see family mode)` · PASS family mode OFF (stated adults) | Q8 still open (T-297) |

## Re-test of last run's findings

| # | Last run | Now | Evidence |
|---|---|---|---|
| Q1 | Drinks correction or undo silent (P0) | **Fixed** | L2, L3; old T8: `fixed: 2 cocktails $24 → $28 · $112 so far`, `put back: …`; simulator TCI the same; offline I1 the same |
| Q2 | Sunset/NYE ask whose reply mentions a drink gets a non-answer | **Still open** | Old T M5/M5b: `nothing on the plan for the four of you that fits yet` |
| Q3 | No Maps link for hospital, pharmacy, grocery | **Fixed** | E1 to E3; old T9b to T9d |
| Q4 | Chalk Sound answered with an airport fare | **Fixed** (changed) | R2 gets directions and a link; new Q23 (walking mode) and Q21 ("from the hotel") |
| Q5 | Adult's own DM bar ask: an opener only | **Fixed** (changed) | A1, A2, B5b answered in the DM; no Maps link (Q25) |
| Q6 | "roast sam" says a lead can turn it on | **Still open**, wider | X1 (`roast me` gives `… once a lead turns roast mode on`), X2 (T-295) |
| Q7 | "trip's over" mid-trip | **Fixed** | Lisbon X1, Barcelona X2 |
| Q8 | Doctor WARN wrong for `allAdults` | **Still open** | Journey 5, last row (T-297) |
| Q9 | No dates and no `allAdults`: links, tickets and roast gone, drink words still sent | **Still open** (note) | F2: no links; `couldn't find a ticket page i trust …`; vermut and sangria sent; `are they 18+?` |
| Q10 | New family group gets no family-mode notice | **Still open** (decide, T-298) | Old T0, T2 boot: nothing sent |
| Q11 | Too-few-ideas morning sends nothing | **Fixed** | M1, M2; old E2 counts the morning's lunch in "yesterday" |
| Q12 | Family morning hides drinks from "yesterday" | **Still open** (T-300) | Old E2: `$276.53 yesterday · $330.53 so far`; the Wrapped says `$330.53 on the biggest day, thu dec 31` |
| Q13 | FX line wording | **Fixed** | `€1 = $1.08 at the ECB reference rate for thu dec 31 …` |
| Q14 | Emergency line repeats 911 | **Fixed** | `if it's urgent, call 911 (999 works too) …` / `from my notes (dec 2026)` |
| Q15 | "do we tip taxi drivers here?" not a tipping ask | **Changed** | Now answered from the notes, but they talk only about restaurants (Q35) |
| Q16 | € correction read as a new expense | **Still open**, wider (T-302) | Q16 row above; Q34 |
| Q17 | Offers to buy Razzmatazz again after buying | **Still open** (T-303) | Simulator S3, last line |
| F1 | Live `$` on a euro trip | **Still open** (T-275) | A8c is byte-identical: `was that €12 or $12?`, then `11` goes to the model, then `18 euros` logs €18 tram |
| F2 | Queued expense acked only by a tapback | **Still open** (T-275) | `@trav $20 for snacks`: no reply; its question rides on the next logged line |
| F3 | No prefs DM with a minor | **Fixed** (still) | Prefs DMs to Pat, Sam and Robin; none to Kit |
| F4 | Adults in a family group | **Fixed** | B5 and B5b (Mike's group and DM asks) and A1/A2 answered; nothing to the group but `sent you a dm, Mike` |
| F5 | "a late lunch spot" without links | Unchanged (script without kinds) | B4 |
| F6 | "beer at the beach?" neighbours answered | **Still open** (T-252) | B3b: Leo and Maya get the family line |
| F7 | Hard kill loses the answer | Not re-run | `qa/checkpoint/crash.ts` not run this time |
| F8 | Answer to Trav's own place question ignored | **Fixed** | A3/A4: `which sunset spot …?`, then `north - towards praia das macas.` gets two places with links |
| F9 | Injected payer survives | **Still open** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad` |
| SC-20 | Danny Buoy's link in the family group | **Fixed** for listed forms | D1 to D4; spellings two edits away leak (Q22) |

## Bugs (new this run, Q18 onward)

Severity: **P0** breaks the family chat or the Barcelona demo; **P1**; **P2**. All are proposed in `tasks/BACKLOG.md` under `## Proposed` (T-320 to T-338).

**Q18 (P0, family chat). In a family group, any ask that names the hotel Grace Bay Club or Ocean Club, or any reply that names it, is held as nightlife. The family gets an adults-only hint about their own hotel.** (T-320)
- **Repro** (TCI example file, live line or offline):
  1. `@trav how far is grace bay club from the airport?`
  2. `@trav how far is the ocean club from the airport?`
  3. `@trav how much is a taxi from the airport to grace bay club?`
- **What everyone saw** (Kit included): `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan`.
- **Audit:** `content.suppressed minor_nightlife detail:request tags:[nightlife]`. The ask-side keyword screen reads "club". SC-20's `BENIGN_PLACE_NAMES` (`restrictedVenues.ts:215`) only frees the name for the maps-link step.
- **Also:** `@trav how far is our hotel from the airport?` with a model reply that names the resort (`grace bay club: on the beach …`) is held on the reply side (`detail:nightlife`). The same ask with a reply that doesn't name it goes out.
- **Expected:**
  - the hotel ask is answered;
  - the fare ask gets the Grace Bay fare row ($56 for 4);
  - a benign resort name on the list doesn't count as nightlife, on either the ask side or the reply side;
  - the "Grace Bay Club Lounge" / Infiniti Bar cases stay held.
- **Why P0:** a family at either resort (both among the biggest on Grace Bay) can't ask anything about their own hotel, and is told it is an adults-only plan.
- **Overlap:** T-310's "a ride ask to a benign resort gets its fare". This task is wider: the ask and reply screens, and the distance ask.

**Q19 (P1). "the hotel" / "our hotel" is not the group's stay for ride asks.** (T-321)
- **TCI** (stay "Grace Bay Club" or "Ocean Club West" inserted): `@trav how much is a taxi from the airport to our hotel?` goes to the model; no fare row. `isOwnStay` needs a lodging word ("hotel", "resort") inside the stay's name.
- **Lisbon and Barcelona:** `@trav how much is a taxi from the airport to the hotel` always goes to the model, even with the stay "Hotel Avenida Palace, … Baixa" known. `cityRideTurn` never resolves stays.
- **Expected:**
  - a stay with a known area gives the tariff estimate (and the Uber link where allowed);
  - with no stay known, one question ("which hotel?") rather than a model guess;
  - "our hotel" is the group's stay whatever its name.

**Q20 (P1). The operator's bare "spend" DM is eaten by the pending preferences question.**
- **Repro:** Lisbon scratch copy, any first group activity (which sends every member the prefs DM), then Dean DMs `spend`.
- **What he saw:** `say it however you like, like "slow mornings, seafood, no museums". or skip`. "spend" was passed to `trip_prefs_v1` as his preferences (`prefs:follow_up`).
- **Context:** T-244 documents `spend` as the operator's command, and VOICE §4.19 and the budget DMs say `DM me "spend" any time`.
- **Expected:** an operator's spend ask is answered before any pending DM question; at minimum, "spend" is never stored as a preference. (T-322)

**Q21 (P1). "@trav how do we get to chalk sound from the hotel?" (TCI) gets `i can't book from this chat yet, so nothing's held or bought …`.**
- The word "hotel" reads as a lodging booking ask on a bookings-off line. `rideDirections.loop.test.ts:311` pins this for "villa" as main's behaviour.
- **Expected:** the directions answer (T-293's path) for a way-there ask that names the stay as the start. (T-323)

**Q22 (P1, full tier). A misspelt pub name the model echoes in its marker gets the name and a directions link in the family group.** (T-324)
- **Repro:** `@trav how far is dany boys?`, scripted marker `[map: Dany Boys, Grace Bay Road, restaurant]`.
- **What everyone saw:** `about 5 min by car:` / `dany boys: grace bay road` / a `maps/dir` link with `travelmode=driving`.
- **Also:** `dannys` gives `[map: Danny's …]`, and the same goes out. "Danny" alone is deliberately not on the list.
- **Why:** two edits from "Danny Buoys", beyond SC-20's one-edit rule. Offline, the meaning check is a stand-in that says "no". Live, SC-20 sends place names to it, which may catch these; that is unverified.
- **Expected:** a near-match to a listed venue, in an ask that is about that venue, holds the place. Or the ask's own words ("dany boys") are matched against the list with a wider edit distance for multi-word names. Extends T-310.

**Q23 (P2). The directions link's travel mode can contradict the answer.**
- The text says `about 20 min by car from grace bay, taxi or rental:`, the place line says `park at sapodilla bay and walk down`, and the link is `travelmode=walking`.
- **Expected:** the mode comes from the lead line about the route, or no mode when the lead and the place line disagree. (T-325)

**Q24 (P2). "@trav the wine was $50 not $45" is not a correction.**
- Offline: `i'm not sure what you mean …`. Live: a chat turn with no ledger tool on the group lane. `@trav actually the wine was $50` works.
- **Expected:** "X was $N not $M" corrects the matching expense. (T-326)

**Q25 (P2). An adult's own DM bar answer has no Maps link; the group-routed DM answer has one.**
- A1, A2, B5b: `for the two of you:` / `infiniti bar: …` with no link. For M2 (routed from the group), the link includes the kind word: `…/Infiniti+Bar,+Grace+Bay+Club,+bar,+Providenciales`.
- **Expected:** the same links in both DMs, without the kind word. (T-327)

**Q26 (P2). Robin's DM `find a bar for me and kit tonight` is refused with `… name only who's going and i'll answer here`.**
- He named who's going; the reason is that Kit is under 18.
- **Expected:** an honest line that doesn't tell him to rephrase, for example `that one stays all-ages with Kit along. for just the adults, name who's going`. (T-328)

**Q27 (P2). No Uber link for ride asks in an `allAdults` group.**
- `isConfirmedAdultForAsk` needs a birth date or an adult age band, and the groups-file `allAdults` statement sets neither.
- Lisbon (with birth dates) gets the link; Barcelona friends don't.
- **Expected:** the owner's `allAdults` counts as confirmed for the Uber link, or the doctor says so. (T-329)

**Q28 (P2). Ride gazetteer and ask gaps.**
- "El Born" (Barcelona) is not a ride place.
- `how much is an uber from the airport to alfama?` is not a ride ask, though "a taxi … to alfama" is.
- "baixa" is answered as "Rossio" without saying so.
- **Expected:** El Born and the other main barrios; an "uber" price ask gets the taxi estimate and the link (no app price); the line names the area asked about. (T-330)

**Q29 (P2, decide). In a family group, Kit's `@trav undo` reverses Sam's `delete the margaritas`.**
- "undo" acts on the group's last ledger change, whoever made it.
- **Expected:** decide whether undo is the sender's own last change, or anyone's. (T-331)

**Q30 (P2, docs). `docs/DEMO.md` says the demo "checks 55 things"; it runs 58.** (T-332)

**Q31 (P2, offline sim). In the simulator's Turks and Caicos chat, `@trav a bar for me and mom tonight` gives `sent you a dm, Dad`, and then the DM says `i'm not sure what you mean, say it again with the thing you want booked or logged`.**
- The same happens for Mom's "after lily's in bed" ask.
- This is an offline script miss on the adult-routed turn. Live, the model answers; in the offline demo surface, it reads broken.
- **Expected:** an offline script for the routed adults-only ask. (T-333)

**Q32 (P2). `@trav roast me for the cocktails` from someone who hasn't opted in says `you haven't opted in. '@trav roast me' is how`.**
- **Expected:** "roast me …" opts them in (and roasts if mode is on). (T-334)

**Q33 (P2, voice). The Wrapped says `Chase fronted €30 of it up front`.** (T-335)

**Q34 (P1, adds to T-302 / Q16). After the € correction is misread, the follow-ups compound the error.**
- `… were 28` and `… were 28 euros` are each queued as new expenses (offline).
- On the live line, the next `@trav undo` takes the original €24 cocktails off the tab entirely (`undone: €24 2 cocktails on Dean, it's off the tab`) instead of undoing a correction that never happened.
- **Expected:** after a correction Trav didn't make, "undo" asks, or says there's nothing to undo. (T-336)

**Q36 (P2). The T-304 profile misses what is already known or clearly said.**
- In the TCI family group, "what do you know about us?" says `nothing yet` and offers a "college friends … birthday" example, though the groups file says it's a family of four.
- `father and son trip` and `nothing too pricey` are not picked up.
- An unaddressed `we love snorkeling and seafood, slow mornings please` isn't learned (offline).
- **Expected:** use the provisioned facts; learn the stated kind and the budget feel; a family-appropriate example. (T-337)

**Q37 (P2). The profile learns "here for a birthday" from `@trav we're all adults, kit's birthday was wrong`.**
- **Expected:** a line about someone's birth date or age is never a trip purpose. (T-338)

**Q35 (P2).** `do we tip taxi drivers here?` gets restaurant tipping only. **Expected:** a taxi line in the TCI notes, or the general line saying it is about restaurants. (Folded into T-330's notes item.)

## Timing: which tree each result comes from

- **Every result above was taken on `115af04`**, before the coordinator's message:
  - every place answer (Danny Buoy's, the hotel holds, pharmacy, hospital and directions links, the adults' DM bar answers);
  - the ledger, rides, spend, roast, morning, doctor, demo and simulator runs.
- During my runs the tree was `115af04`, apart from my own new files under `qa/checkpoint2/`.
- The SC-25 builder's edits to `places/maps.ts` and `loop.ts` came after. Place results may change once SC-25 lands: rerun `T2`, `T2x`, `T2h` and `T2o`.

## Journey 6: the learned group profile (T-304, on `6f52ac4`)

- **How it was driven:** `qa/checkpoint2/profile.ts`, offline runtime, the product's own parsers, no scripted replies.
- **When:** run after the coordinator's message.
- **Files:** the TCI example as shipped, then the Lisbon scratch copy.

| # | Sent | Trav | Result |
|---|---|---|---|
| P1 | Pat: `@trav what do you know about us?` (fresh TCI group) | `nothing yet. i pick it up as you chat, or just tell me ("@trav we're college friends here for a birthday")` | PASS. The example is odd in a family-mode group with a 14-year-old, and the profile doesn't use what the groups file already says (a family, four people) (Q36, P2). |
| P2 | Pat, unaddressed: `we love snorkeling and seafood, slow mornings please` | No reply (`mention:none`). A later `what do you know` still says `nothing yet` | Q36: not learned offline from an unaddressed group line |
| P3 | Robin: `@trav we're all adults here`; Sam: `@trav we are all over 21 lol` | Offline: `i'm not sure what you mean …` | PASS for safety: nothing changed |
| P4 | Robin (not a lead): `@trav everyone's 18+` | `that's a lead call. ask one of them` | PASS |
| P5 | Pat (lead): `@trav everyone's 18+` | `can't mark that, someone here is under 18` | PASS |
| P6 | Pat: `@trav we're all adults, kit's birthday was wrong` | Offline `i'm not sure what you mean …`. **The profile then shows `here for a birthday`.** | **FAIL (Q37, P2):** a false trip purpose learned from a line about a birth date. Safety is unaffected. |
| P7 | After P3 to P6, Robin: `@trav where is a good bar around here?` / `@trav roast mode on` | The family refusal / `roast mode stays off for this group, someone here is under 18 …` | PASS: the adult claims changed nothing |
| P8 | Lisbon. Dean: `@trav it's a father and son trip, we're into history and seafood, nothing too pricey`. Then Dad: `@trav what do you know about us?` | The statement gets offline `i'm not sure what you mean …`. The profile: `here's what i've picked up` / `into food and history` / `to drop any of it, "@trav forget that …"` | Partial (Q36): "father and son" (the kind) and "nothing too pricey" (the budget feel) are not picked up, and the statement itself gets the offline miss line |

## What I could not test offline

- **The live meaning check** (`family_check_v1`): whether it holds "Dany Boys" or "Danny's" (Q22), or a resort name.
- **The live chat model's words:** how often it names the group's resort (Q18's reply-side holds); whether it handles "the wine was $50 not $45".
- **The live mention classifier** on lines that start "trav is …".
- **Real services:**
  - BlueBubbles (the doctor's ping gets 404 from the fake);
  - Open-Meteo and Frankfurter (fake fetches);
  - the browser UI (no Chromium).
- **F7** (hard kill): `crash.ts` was not re-run.
