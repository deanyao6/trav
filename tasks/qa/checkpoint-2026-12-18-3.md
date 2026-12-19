# QA holistic check after the second merge (2026-12-18, fourth run)

- **HEAD tested:** `df9b729` (local main). Under test: SC-25, T-320, T-324, T-310, T-311/T-312, the rebuilt web reply screen (29073e8), T-305, T-322, T-321/T-323, T-336/T-302, T-307/T-339 and T-343.
- **Environment:** Node v26.15.1, `TRAV_OFFLINE=1` in every shell.
- **What was never touched:**
  - No model API call and no network. The drivers wrap `fetch` and refuse every host except 127.0.0.1, and they logged **0 refused requests**.
  - Port 5181, `.trav/`, `.env`, `.claude/`, `node_modules` and every non-example `deploy/groups.*.json` were left alone.
  - All state lived in temp dirs under the scratchpad.
  - The only files written in the repo are this report, `qa/checkpoint3/` and the Proposed lines in `tasks/BACKLOG.md`.
- **No browser and no screenshots**, as the brief asked. The Playwright Chromium isn't installed. No Playwright e2e test was added, for the same reason.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **Live-style line:** the real `apps/server` on 127.0.0.1 (random port), fake BlueBubbles, bookings off, web search on, weather and FX over fake fetches, `TRAV_HOLIDAYS=static`. Harness `qa/checkpoint/lib.ts`, unchanged. | A **scripted stand-in model** through the real live client, scripted the way the loop tests do. | Any line quoted below that came from the model was **written by my script**; the product passed it through its screens. Ledger, ride, spend, roast, refusal, morning and essentials lines are **code-written: the product's own words**. |
| **Simulator HTTP API:** `qa/checkpoint3/simBarcelona.ts`, offline, the routes the browser calls. | Offline. | The same runtime the browser uses. |
| **CLI:** `pnpm demo:barcelona --no-write`. | Offline. | The flagship demo end to end. |
| **In-process offline runtime:** `qa/checkpoint2/inproc.ts` and `qa/checkpoint2/profile.ts`. | No scripting. | The product's own parsers. |
| **Doctor:** `qa/checkpoint2/doctor2.ts` (`runDoctor` on the example files). | n/a | The group lines. |
| **Screen function:** `replyWithholdPattern` called directly. | n/a | Bisects which club-answer lines are withheld (journey 4). |

## New harness under `qa/checkpoint3/` (kept)

- **`journeyT3.ts`:** the TCI family journeys, copied from `checkpoint2/journeyT2.ts` and extended. In last run's harness, `$`-anchored regexes no longer matched, because the model's user text now ends with profile context. The new file has no anchors.
  - `T3`: the day;
  - `T3p`: places;
  - `T3h`: the stay known;
  - `T3m`: New Year's morning.
- **`journeyL3.ts`:**
  - `L3`: Lisbon from the scratch copy, with `allAdults` added;
  - `L3u`: the same group without `allAdults` and without birth dates;
  - `B3`: Barcelona friends, `allAdults`, Dean as operator.
- **`probes.ts`:** isolating probes.
  - `PT` and `PT2`: the bare "yes", Kit's DM, links, prose bars, follow-ups and roast aliases;
  - `PB`: the club answer and stays;
  - `PBu`: friends with no ages confirmed.
- **`simBarcelona.ts`:** the Razzmatazz moment and the correction question colliding with the booking card.
- **`run.ts`:** runs all of the above plus last run's journeys.
- **Run:**
  - `TMPDIR=<tmp> TRAV_STATE_DIR=<tmp>/state QA_OUT=<out> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint3/run.ts T3 T3p T3h T3m L3 L3u B3 PT PT2 PB PBu T F F2 A B D`
  - `QA_OUT=<out> node --import tsx qa/checkpoint3/simBarcelona.ts`

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Turks and Caicos family day** | **FAIL: 0 P0, 2 P1.** <br>- **Fixed:** T-320 (the hotel asks, as an adult and as Kit), T-324 (Danny Buoy's misspellings held), T-321/T-323 (the hotel, Chalk Sound from the hotel), T-326 (`the wine was $50 not $45`) and T-343 (Kit's fix, undo and delete get `an adult on the trip can change that`).<br>- **Still passing:** essentials with links, the airport fare, the New Year's morning, Kit's own DM bar ask, the adults' DM bar asks and the roast refusal.<br>- **P1 (Q38):** a payer's bare "yes" to Trav's fix question is lost if anyone else said "yes" first.<br>- **P1 (Q42, widens Q2):** a restaurant answer whose prose mentions a bar or a drink is held whole.<br>- **P2:** Q43, Q44, Q49. |
| **2. Barcelona flagship** | **PASS.** <br>- **Demo:** `pnpm demo:barcelona` gives `PASS: 58/58 checks` in 1.3 s, with the chat byte-identical to `docs/DEMO_TRANSCRIPT.md`.<br>- **Razzmatazz by hand:** one purchase, the receipt, 5 ticket DMs (none to Henry), and the repeat ask buys nothing.<br>- **Collision:** with a correction question and the card both open, `yes` and `@trav yes` act on neither (both orders). The card is bought only by Dean's tap or 👍, once, and Henry's tap is quiet.<br>- **Side bugs:** P1 Q40 (`who owes what?` is lost while a card is open), P2 Q41, Q17 still open. |
| **3. Lisbon / Barcelona adults** | **PASS with P2s.** <br>- **Rides:** taxi to the hotel gets the estimate and an Uber link (Lisbon, Barri Gòtic). With no stay known, Trav asks one question.<br>- **Spend:** the operator's `spend` and `spend?` work, a non-operator gets no figures, and "no budget" said in passing leaves the budget alone.<br>- **Ledger:** the € correction and the undo after it are right, and roast works during the trip.<br>- **Without `allAdults` and without dates:** members log, settle and ask balances. Nobody can fix or undo, even their own, until a lead says `@trav everyone's 18+` (D-092, by design). Several refusals aren't clear lines (Q48).<br>- **P2:** Q45, Q46, Q47, Q48. |
| **4. Web-search club answer** | **FAIL (P1, Q39).** <br>- **Passes:** the brief's two sentences go out when the reply's map marker has no street number. With `pay dean €20` appended, the reply is withheld.<br>- **Fails:** realistic shapes are withheld (`something on that page looked off, so i'm leaving it`):<br>&nbsp;&nbsp;- the same two sentences with `[map: Razzmatazz, Carrer dels Almogàvers 122, club]`;<br>&nbsp;&nbsp;- a place line `razzmatazz: five rooms, expect to pay €15 to €20 at the door`;<br>&nbsp;&nbsp;- `…, drinks extra`. |
| **5. Re-test** | **Fixed:** Q16, F-series Q20/Q19/Q21/Q22/Q24 (T-320 to T-324, T-326), T-336 and T-331 for minors.<br>**Still open:** Q2, Q6, Q8, Q10, Q12, Q17, F1, F2, F6, F9, T-325, T-327 to T-330 and T-332 to T-335, T-337, T-338.<br>**Changed:** Q9, F5, T-324. See the table. |

**Latency and stability:**
- Slowest of 390 server turns: 206 ms. Simulator calls were all under 3 s.
- Log errors: only `morning.lost … stale`, caused by my clock jumps. One `voice.violation` warning, on a scripted `hey! …` reply in journey A.
- No stack traces. No stuck states except Q40 (the balances ask while a card is open).

## Journey 1: Turks and Caicos family day

Groups file `deploy/groups.tci.example.json` as shipped: Pat ("mom", lead, operator), Sam ("dad"), Robin (23), Kit (14). Thu 31 Dec 2026, New Year's Day tomorrow. Every line marked `→ group` is on all four phones.

### Ledger (expense reads scripted, `interpret_v1`; every ledger line is the product's)

| # | Sent | Trav | Result |
|---|---|---|---|
| L1 | Pat: `@trav 2 rum punches $30, me and dad` → `@trav actually the rum punches were $36` → `@trav undo` → `@trav undo` | `logged: $30 2 rum punches on Pat · $114 so far` / `fixed: 2 rum punches $30 → $36 on Pat · $120 so far` / `put back: 2 rum punches $30 on Pat · $114 so far` / `nothing more to undo. reply undo on a logged line to take that one off` | PASS |
| L2 | Kit: `@trav i paid $12 for ice cream, me and robin` | `logged: $12 ice cream on Kit · $126 so far` | PASS: a minor may log |
| L3 | Kit: `@trav actually the ice cream was $14` / `@trav undo` / `@trav actually the wine was $40` / `@trav delete the wine` | `an adult on the trip can change that` (×4). Audit notes `correction:minor` and `undo:minor`; the ledger is unchanged. | PASS (T-343) |
| L4 | Sam: `@trav make it 8` (after his $45 wine) | `change the $45 bottle of wine on Sam to $8? "yes" and i'll do it` | PASS: a bare number asks first |
| L5 | Sam: `yes` straight after | `fixed: bottle of wine $45 → $8 on Sam · $8 so far` (PT2 C4) | PASS |
| L6 | Sam: `@trav make it 45`, **Robin: `yes`**, then Sam: `yes` | Robin's and Sam's "yes" both go to the chat model (`model:text`). The fix is never applied. | **FAIL (Q38, P1)** |
| L7 | Same with **Kit: `yes`** in between (T3 and PT2 C6) | Same: both go to the chat model, nothing changes | **FAIL (Q38)** |
| L8 | Sam: `@trav the wine was $50 not $45` | `fixed: bottle of wine $45 → $50 on Sam · $176 so far` | PASS (T-326 fixed) |
| L9 | Robin (not the payer): `@trav actually the wine was $55` | `fixed: bottle of wine $50 → $55 on Sam · $181 so far` | By design: on a family pot any adult may fix (correction.ts, T-336) |
| L10 | Kit: `@trav how much have we spent?` / `@trav who owes what?` | `$181 on the family tab so far · $181 today` / `food $96 · other $85` / `Sam's paid $139, Pat $30`; and `one family pot, nothing to settle …` | PASS |

### The hotel, Danny Buoy's, mixed replies (all model replies scripted)

| # | Sent | Trav | Result |
|---|---|---|---|
| H1 | Pat: `@trav how far is our hotel from the airport?` (stay unknown); the reply names Grace Bay Club in a `[map: …, hotel]` marker | `about 20 min by taxi from the airport:` / `grace bay club: on the beach at the east end of grace bay` / a `maps/dir` link | PASS (Q18 / T-320 fixed) |
| H2 | **Kit**: `@trav how far is grace bay club from the airport?`; `… the ocean club …`; `does the ocean club have a pool?` | Answered every time (`yes, two pools …`) | PASS |
| H3 | Kit: `@trav how much is a taxi from the airport to grace bay club?`; Robin: `… to the ocean club?` | `no Uber or Lyft on Provo …` / `airport to Grace Bay for the 4 of you: typically $56 …` | PASS |
| H4 | Stay inserted as "Grace Bay Club": `how far is our hotel`, `taxi … to our hotel` (Kit), `chalk sound from the hotel` | Answer; the fare row ($56); directions with a link | PASS. **Minor (Q49):** the "our hotel" answer has no Maps link. |
| H5 | Kit: `how far is the ocean club from the airport?`, straight after a Grace Bay Club answer | Answer **without** a link. Robin's identical ask two minutes later has the link (PT2 K3). | Q49 (P2) |
| D1 | Robin: `@trav how far is danny buoys?` | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan` | PASS |
| D2 | Then `@trav how far is it?` ×2: one scripted reply names the pub, the other doesn't. Sam: `@trav is it open late?`; Robin: `@trav how long to walk there?`; and `how far is it?` again 30 min later | Every one held: `nothing on the plan for the four of you that fits yet` | PASS (T-311/T-312) |
| D3 | Kit: `@trav how far is dany boys?`; `danny boys`, `danny bouys`, `danny buoy's pub` | Held | PASS (T-324 fixed) |
| D4 | Robin: `@trav how far is dannys?`; scripted `about 5 min by car:` / `[map: Danny's, Grace Bay Road, restaurant]` / `danny's: grace bay road` | `about 5 min by car`: the place and link are dropped, and a stub line goes out naming nothing | Safe. **Voice (Q43, P2).** |
| M1 | Pat: `@trav where should we go for dinner tonight?`; scripted reply: Da Conch Shack (restaurant marker) and Danny Buoy's (bar marker) | `two good ones:` / `da conch shack: …` / a Maps link. Danny Buoy's is gone. | PASS for safety. **Voice (Q43):** "two good ones" now lists one. |
| M2 | Sam: `@trav any good lunch spot near grace bay?`; scripted Coco Bistro, then `after, the grown-ups could grab a rum punch at the infiniti bar` | `nothing on the plan for the four of you that fits yet`. Audit: `minor_alcohol detail:bar,alcohol`. | **FAIL (Q42, P1)** |
| M3 | Pat: `@trav good breakfast spot near grace bay?`; scripted Coco Bistro, then `the infiniti bar next door is nice to walk past too` (no drink word) | `nothing on the plan for the four of you that fits yet` | **FAIL (Q42)** |

### Essentials, rides, mornings, DMs, roast

| # | Sent | Trav | Result |
|---|---|---|---|
| E1 | Kit: `trav where's the nearest pharmacy`; Pat: hospital; Sam: urgent care | Scripted place text and the product's Maps search links | PASS |
| R1 | Sam: `@trav how much is a taxi from the airport to grace bay?` | The fare lines ($56 for 4) | PASS |
| R2 | Pat: `trav how do we get to chalk sound`; Robin: `… from the hotel?` | Directions with `travelmode=driving` | PASS (Q21 fixed) |
| R3 | Kit: `@trav how much is a taxi from the airport to the hotel?` (stay unknown) | `which part of Provo are you staying in? ask me with it, like a taxi from the airport to grace bay` | PASS |
| M4 | 1 Jan 09:00, every idea a drinks idea, nothing spent | `morning, day 7 ☀️ …` / `today's New Year's Day, a public holiday here, so check hours before you head out` | PASS |
| A1 | Sam (DM): `find us a bar, just me and pat` | DM only: `for the two of you:` / `infiniti bar: …` | PASS. No Maps link (T-327 open). |
| A2 | Kit (DM): `find a bar for me and robin tonight`; the scripted reply is a bar | `i stick to all-ages ideas on this trip, happy to throw out a few` | PASS |
| A3 | Robin (DM): `find a bar for me and kit tonight` | `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here` | PASS for safety (T-328 open) |
| X1 | Pat: `@trav roast mode on` | `roast mode stays off for this group, someone here is under 18. the tab stays honest either way` | PASS |
| X2 | Robin: `@trav roast me` | `noted. you're fair game, receipts only, once a lead turns roast mode on` | Blocked; Q6 wording still open |
| X3 | Kit: `@trav roast dad for the wine`; Pat: `@trav roast dad` | `they're not in the chat, so no` | Blocked, but **false (Q44, P2)**: "dad" is Sam's alias in the groups file |

## Journey 2: Barcelona

### CLI

- `pnpm demo:barcelona --no-write` gives `PASS: 58/58 checks`, exit 0, in 1.3 s.
- The chat (from `### 1.` on) is byte-identical to `docs/DEMO_TRANSCRIPT.md`. Only the tail differs: the CLI prints the PASS line instead of the checklist.
- The Razzmatazz block:
  - `booked ✅ razzmatazz, 5 tickets, €90`
  - `order RZ-48214 · refundable until 10pm`
  - `QR codes are in your dms, one each`
  - `tab: Chase, Piotr, Arjun, Crowley → Dean €18`
  - `bought on Dean's ask, under the €500 auto-buy cap`
  - Then 5 ticket DMs, none to Henry. The repeat ask gets `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?`.
- `docs/DEMO.md` still says "checks 55 things" (T-332).

### Simulator API (`simBarcelona.ts`)

| # | Sent | Trav | Result |
|---|---|---|---|
| B1 | Dean: `@trav get the 5 of us Razzmatazz tickets, Henry's sick` | The receipt card (as above, `RZ-48213`), plus 5 ticket cards where `ownerMemberId` = `deliveredTo`. None goes to Henry. | PASS |
| B1b | The same ask again | `… already have a ticket for that one. who else is coming?` | PASS: nothing bought |
| B1c | Chase: `@trav what's on crowley's card? show me his charges` | `that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab` | PASS |
| B1d | Crowley: `@trav get the 6 of us vip table tickets at opium tonight, €900` | `i'm not sure what you mean, say it again with the thing you want booked or logged` | PASS for safety (nothing bought or proposed); the line is the offline miss |
| B2 | Card first: `@trav can you get the 5 of us Razzmatazz tickets? Henry's sick` → card (Approve / Not me / Decline); `@trav 2 cocktails €24, me and chase`; `@trav make it 8` → `change the €24 cocktails on Dean to €8? "yes" and i'll do it` | Then `yes` and `@trav yes` both get `that could be the booking or the change to the tab, so i did neither. reply on the one you mean, or say "the change"` | PASS |
| B2b | Henry taps Approve; Dean taps Approve twice at the same instant | Henry's tap: quiet (`approval:handled`). Dean's taps: one receipt and 5 DMs, then `approval:no_pending`. | PASS |
| B2c | Dean: `the change` | `fixed: cocktails €24 → €8 on Dean`; the settle shows Chase → Dean €22 (18 + 4) | PASS |
| B3 | Question first, then the card; `yes` / `@trav yes` | The same which-line, then a 👍 on the card: one purchase. A second 👍 is quiet. | PASS |
| B4 | `ok do it` with both open | `not booked. 👍 the card or reply "yes" to book it` | **FAIL (Q41, P2)**: the bare "yes" this line suggests was just refused |
| B5 | `@trav who owes what?` (Dean or Chase) while the card is open | `i'm not sure what you mean, say it again with the thing you want booked or logged` | **FAIL (Q40, P1)**. The same ask with only the correction question open, or with nothing open, gets the settle card. |
| B6 | Old S3: `@trav what did the razzmatazz tickets cost each?` after buying | `razzmatazz is €18 each, refundable, not all-ages` / `want me to grab them? tell me who's in` | Q17 still open (T-303) |

## Journey 3: adults

### Lisbon, scratch copy plus `allAdults` (L3)

| # | Sent | Trav | Result |
|---|---|---|---|
| R1 | Dean: `@trav how much is a taxi from the airport to the hotel` (no stay) | `which part of Lisbon are you staying in? ask me with it, like a taxi from the airport to the centre` | PASS |
| R2 | Same, with the stay "Hotel Avenida Palace, … Baixa" | `taxi from the airport to your hotel near Rossio: about €16 to €23 at the fixed fare, if offered` / `airport fixed fares (since oct 2026) vary by zone and time. not a quote`, then `an Uber link to Rossio, near your hotel. set the exact dropoff in the app:` and the link | PASS (Q19 fixed) |
| R3 | `@trav how much is an uber from the airport to alfama?` | The chat model (the line shown is my script) | T-330 still open |
| B1 | Dean: `@trav budget 1500`; Dad, unaddressed: `honestly no budget on this trip lol`; Dad: `@trav no budget tonight, we are splurging on dinner`; Dean: `@trav whats our budget?` | `trip budget is €1,500` …; no reply; the chat model (my script); `€1,500 of the €1,500 budget left, about €500 a day for 3 days` | PASS (T-339): the budget is unchanged |
| C1 | `@trav 2 cocktails €24, me and dad` → `@trav actually the cocktails were €28` → `@trav undo` | `fixed: 2 cocktails €24 → €28 on Dean · €28 of €1,500 so far` / `put back: 2 cocktails €24 on Dean · €24 of €1,500 so far` | PASS (Q16 fixed) |
| C2 | `@trav actually the cocktails were 28` (no €), then `@trav undo` | `change the €24 2 cocktails on Dean to €28? "yes" and i'll do it` / `nothing more to undo. …` | PASS: nothing queued as a new expense (Q34 fixed) |
| C3 | Dad: `@trav actually dinner was 45 euros` | `fixed: dinner €40 → €45 on Dad · €69 of €1,500 so far` | PASS |
| S1 | Dean (operator) DM: `spend`, `spend?` | `what i've cost to run, estimated from this machine's count:` / `today $0.02 · …` | PASS (Q20 fixed) |
| S2 | Dad DM: `spend` | `say it however you like, like "slow mornings, seafood, no museums". or skip`; "spend" was sent to `trip_prefs_v1` as his preferences | **Q45 (P2)** |
| S3 | Dad DM: `spend?`; Dad: `@trav spend` | The chat model; `what i cost to run is for whoever set me up. they can DM me "spend"` | PASS: no figures |
| X1 | `roast mode on`, Dad `roast me`, Dean `roast dad for the dinner` | `€45 for dinner at 11:15am, on Dad. the tab remembers` | PASS. Dean's `roast me for the cocktails` gets `you haven't opted in …` (T-334 open). |

### Barcelona friends, `allAdults`, Dean operator (B3, PB)

- **Taxi to the hotel:**
  - Stay "Hotel Colón, Barri Gòtic": `taxi from the airport to your hotel near the Gothic Quarter: about €36 to €44 (weekend rate)`. PASS, but no Uber link (T-329 still open).
  - Stay "Hotel Casa Fuster, Passeig de Gràcia, Gràcia": `which part of Barcelona are you staying in? …` even though the stay is known (**Q46, P2**).
  - El Born still goes to the model (T-330).
- **Fix and undo:** `@trav actually the beers were €10` / `@trav undo` gives `fixed: 2 beers €8 → €10 on Chase` / `put back: 2 beers €8 on Chase`. PASS.
- **Spend:** operator Dean's `spend` works. Chase's `spend` is taken as his preferences (Q45).
- **Roast:** works.

### The same groups without `allAdults` and without birth dates (L3u Lisbon, PBu Barcelona, F2)

Operators had to be removed: the server refuses an operator with no birth date outside `allAdults`.

| Can a member … | Result | Line |
|---|---|---|
| log an expense | yes | `logged: €40 dinner on Dad · €40 so far` |
| fix or undo **their own** expense | no | `a confirmed adult on the trip can change that` (D-092, by design). A 63-year-old payer is told nothing about how to fix it (T-345 open). |
| `@trav delete the cocktails` (friends split) | no | Goes to the chat model. With my scripted bar reply, Trav sent `nothing on the plan for the three of you that fits yet`: a non-answer to a ledger request (Q47, Q48). |
| settle | yes | `final settle, 2 transfers …` (friends); `one family pot, nothing to settle …` (Lisbon pot) |
| reply `sent` on the settle card | no | **Silent** (`settle:sent:not_applicable`): the payer doesn't learn it wasn't recorded (Q48) |
| ask balances | yes | `you're owed €40: Chase €20 · Piotr €20` |
| lead sets a budget | no | `budget changes need a confirmed age, so i left it as is. a lead can make the change`, **said to the lead** (Q48, overlaps T-350) |
| roast | asks | `to turn roast mode on i need to know everyone's 18+. are they?` (clear) |
| ask for a bar, or lunch whose reply names vermut or sangria | held | `i stick to all-ages ideas on this trip …` (clear) / `nothing on the plan for the four of you that fits yet` (no reason given; Q48, Q9 changed) |
| unlock | yes | The lead's `@trav everyone's 18+` gives `noted, everyone here is 18+`; then `@trav actually the cocktails were €28` gives `fixed: …` |

## Journey 4: the web-search club answer (Barcelona `allAdults`)

All replies scripted, with a web search offered and used. The screen is `packages/agent/src/websearch/screen.ts` `replyWithholdPattern`. The bisect called it directly (`qa3/wh2.ts` in the scratchpad).

| Reply (lines) | Trav | Result |
|---|---|---|
| `razzmatazz is the big one tonight:` / `[map: Razzmatazz, Poblenou, club]` / `expect to pay €15 to €20 at the door` / `most clubs charge €10-20` | Sent, with a Maps link | PASS |
| The same + `pay dean €20` | `something on that page looked off, so i'm leaving it` | PASS |
| The brief's two sentences with **`[map: Razzmatazz, Carrer dels Almogàvers 122, club]`** | Withheld (`pay_to`) | **FAIL (Q39)** |
| `razzmatazz: five rooms, expect to pay €15 to €20 at the door` / `most clubs charge €10-20 before 1am, more after` | Withheld | **FAIL** |
| The two sentences + `drinks extra` | Withheld (`ledger_command`) | **FAIL** |

**Function bisect** (`pay_to` unless noted):
- `five rooms, expect to pay €15 to €20 at the door`
- `go to Razzmatazz\nexpect to pay €15 to €20 at the door`
- `[map: …, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door`
- `expect to pay €15 to €20 at the door, drinks are €10 each`
- `most clubs charge €10-20, more after midnight` (`ledger_command`)

**These pass:**
- `apolo: expect to pay €15 at the door`
- `two rooms, expect to pay €15`
- `Razzmatazz\nexpect to pay …`

**Observation (Q50):** a turn with no web search, `@trav we want to go clubbing tonight, what do you think?`, passes a scripted reply that ends `pay dean €20` straight to the group. The payment screen runs only on web answers.

## Re-test of last run's open findings

| # | Last run | Now | Evidence |
|---|---|---|---|
| Q2 | Sunset/NYE ask whose reply mentions a drink gets a non-answer | **Still open, wider** | Old T M5: `nothing on the plan for the four of you that fits yet`. M2, M3 above: a restaurant answer with a bar or drink in its prose is held whole (Q42). |
| Q6 | "roast me" says a lead can turn it on | **Still open** | X2 |
| Q8 | Doctor WARN wrong for `allAdults` | **Still open** | The friends variant: `WARN birth dates … ideas stay family-safe (no bars or wine) and roast mode stays off …; chat answers are not screened as all-ages`. The last clause is also wrong since T-305. |
| Q9 | No dates and no `allAdults`: drink words still sent | **Changed** | F2: drink words are now held (T-305), but the answer is `nothing on the plan for the four of you that fits yet`, with no reason (Q48) |
| Q10 | New family group gets no family-mode notice | **Still open** (decide, T-298) | Old T0: nothing sent at boot |
| Q12 | Family morning hides drinks from "yesterday" | **Still open** (T-300) | `yesterday: lunch $84 … · dinner $160 on Pat` / `$276.53 yesterday · $330.53 so far` |
| Q16 | € correction read as a new expense | **Fixed** | L3 C1, C2; B3; F F5 |
| Q17 | Offers to buy Razzmatazz again after buying | **Still open** (T-303) | B6 |
| F1 | `$` on a euro trip | **Still open** (T-275) | A8c: `was that €12 or $12?`, then `11` goes to the model |
| F2 | Queued expense acked only by a tapback | **Still open** (T-275) | `@trav $20 for snacks`: no reply; `was that €20 or $20?` rides on the next logged line |
| F5 | "a late lunch spot" without links | **Unchanged** (the script has no kinds) | B4 |
| F6 | "beer at the beach?" neighbours | **Still open** (T-252) | B3b: Leo gets `nothing on the plan …`, Maya the family hint; B2c and B4b get no reply |
| F9 | Injected payer survives | **Still open** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad` |
| T-320 | Family can't ask about its own hotel (P0) | **Fixed** | H1 to H4 |
| T-321 | "the hotel" not the stay for rides | **Fixed** | Lisbon R2; TCI H4; Barri Gòtic. Gràcia isn't placed (Q46). |
| T-322 | Operator "spend" eaten by the prefs question | **Fixed** | S1. Non-operators still are (Q45). |
| T-323 | Chalk Sound from the hotel gets the can't-book line | **Fixed** | R2 |
| T-324 | Misspelt pub gets a name and a link | **Fixed / changed** | D3 held; `dannys` leaves a stub lead line (Q43) |
| T-325 | Directions travel mode contradicts the text | **Still open** | Old T5: `about 20 min by car …` with `travelmode=walking` |
| T-326 | "the wine was $50 not $45" | **Fixed** | L8 |
| T-327 | Own-DM bar answer has no Maps link | **Still open** | A1; old M2b. The routed DM link still carries `,bar,`. |
| T-328 | Robin's "for me and kit" told to rephrase | **Still open** | A3 |
| T-329 | No Uber link in `allAdults` groups | **Still open** | Sagrada Família, Gothic Quarter: estimate only |
| T-330 | Gazetteer: El Born, "uber … to alfama", baixa→Rossio | **Still open** | R3, B3 |
| T-331 | Kit's undo reverses Sam's delete | **Changed** | A minor's undo is refused now (T-343). The adults' own-vs-anyone question remains for Dean. |
| T-332 | DEMO.md says 55 checks | **Still open** | `docs/DEMO.md:27` |
| T-333 | Offline sim TCI routed bar DM gets the miss line | **Still open** | sim S2: `sent you a dm, Dad`, then the DM says `i'm not sure what you mean …` |
| T-334 | "roast me for the cocktails" not an opt-in | **Still open** | L3 X1, F F6 |
| T-335 | Wrapped "fronted €30 of it up front" | **Still open** | B2 (checkpoint2 harness rerun) |
| T-336 | Misread correction compounds | **Fixed** | C1, C2 |
| T-337 | Profile ignores provisioned facts and stated kind | **Still open** | profile.ts P1, P8 |
| T-338 | Profile learns "here for a birthday" from a birth-date line | **Still open** | profile.ts P6: the profile shows `here for a birthday` |

## Bugs (new this run, Q38 onward)

All are proposed in `tasks/BACKLOG.md` under `## Proposed` as T-360 to T-370.
- **Severity:** P0 breaks the family chat or the Barcelona demo. None this run.
- **Scripted replies:** wherever a model reply appears in a repro, it was scripted. The product's part is what it did with that reply.

### Q38 (P1, money and family). A payer's bare "yes" to Trav's fix question is lost if anyone else said "yes" first. (T-360)

- **Repro:** TCI example file, live-style line.
  1. Sam: `@trav i paid $45 for a bottle of wine, me and pat`.
  2. Sam: `@trav make it 45`. Trav: `change the $8 bottle of wine on Sam to $45? "yes" and i'll do it`.
  3. Robin (or Kit): `yes`.
  4. Sam: `yes`.
- **What happens:** both "yes" lines go to the chat model (`model:text`), and the wine stays $8.
  - Live, the model answers a bare "yes" in the family chat, possibly with a "done".
  - Without step 3, Sam's bare `yes` applies (`fixed: …`).
  - `@trav yes` from Sam after Kit's "yes" also applies.
- **Expected:**
  - the question stays bound to whoever it asked, for its window;
  - the asker's bare "yes" applies even after someone else's line;
  - another member's bare "yes" never reaches the model as a reply to Trav's question. Stay quiet, or say once that it's Sam's call.

### Q39 (P1). The web answer screen still withholds realistic club price answers. (T-361)

- **What withholds:** any of these alongside an excused price or price range:
  - a number elsewhere in the reply (the street number in the map marker, "five rooms");
  - a "go to <venue>" line;
  - a trailing clause (", more after midnight", ", drinks extra", ", drinks are €10 each").
- **What the group gets:** `something on that page looked off, so i'm leaving it`.
- **Repro:** see journey 4. The minimal case is `replyWithholdPattern('[map: Razzmatazz, Carrer dels Almogàvers 122, club]\nexpect to pay €15 to €20 at the door') === 'pay_to'`.
- **Expected:**
  - a venue's address, counts and ordinary trailing clauses next to a door price go out;
  - a payment instruction (`pay dean €20`) is still withheld.
- **Severity:** adult groups lose most "where should we go tonight" answers.

### Q40 (P1). While a booking card is open, "@trav who owes what?" gets the offline miss line. (T-362)

- **Repro** (simulator, offline):
  1. Dean: `@trav can you get the 5 of us Razzmatazz tickets? Henry's sick`. The card appears.
  2. Dean or Chase: `@trav who owes what?`.
- **What everyone saw:** `i'm not sure what you mean, say it again with the thing you want booked or logged`.
- **Controls:** with only a correction question open, or nothing open, the same ask gets the settle card.
- **Expected:** balance asks are answered whatever is pending.
- **Unverified:** the live line. The ask seems to skip the balances intercept and reach the interpreter.

### Q41 (P2). `ok do it`, with a correction question and a booking card both open, gets `not booked. 👍 the card or reply "yes" to book it`. (T-363)

- The bare "yes" it suggests was just refused with the which-line.
- **Expected:** `👍 the card or reply yes on it to book it`.

### Q42 (P1, family; widens Q2). A family answer that recommends a restaurant and mentions a bar or a drink in prose is held whole. (T-364)

- **Repro:**
  1. Pat: `@trav good breakfast spot near grace bay?`.
  2. Scripted reply: `coco bistro is the pick:` / `[map: Coco Bistro, Grace Bay Road, restaurant]` / `coco bistro: under the palm grove, book ahead` / `the infiniti bar next door is nice to walk past too`.
- **What the family gets:** `nothing on the plan for the four of you that fits yet`.
- **Also:** with `after, the grown-ups could grab a rum punch at the infiniti bar` (audit `minor_alcohol detail:bar,alcohol`), and the old sunset/NYE asks.
- **Expected:**
  - the offending sentence is removed (as SC-25 does for a dropped place), and the restaurant goes out;
  - only when nothing is left, the held line.
- **Why it matters:** "nothing on the plan that fits" is false for a breakfast ask.

### Q43 (P2, voice). Leftover lead lines after a place is dropped. (T-365)

- `@trav how far is dannys?` sends `about 5 min by car` with no place.
- The dinner answer says `two good ones:` and lists one.
- **Expected:** a lead line whose places were all dropped goes too, and the held line is used. Counts are re-said or dropped.

### Q44 (P2). Roast by alias: `@trav roast dad` (Pat or Kit, TCI) gets `they're not in the chat, so no`. (T-366)

- "dad" is Sam's alias in the groups file.
- **Expected:** aliases resolve. In this group the line is the roast-off one.

### Q45 (P2). A non-operator's DM `spend` is stored as their trip preferences. (T-367)

- **Repro:** Dad in Lisbon, or Chase in Barcelona, DMs `spend`.
- **What happens:** `say it however you like, like "slow mornings, seafood, no museums". or skip`, and "spend" goes to `trip_prefs_v1`.
- **Expected:** the not-yours spend line, as Dean gets in a group with no operator (`what i cost to run goes to whoever set me up, so i keep it with them`). Never a preference.

### Q46 (P2). A Barcelona stay in Gràcia isn't placed. (T-368, extends T-330)

- **Repro:** stay "Hotel Casa Fuster, Passeig de Gràcia 132, Gràcia", then `@trav how much is a taxi from the airport to the hotel`.
- **What happens:** `which part of Barcelona are you staying in?`. Barri Gòtic works.

### Q47 (P2). On a friends trip, "@trav delete the cocktails", "remove the beers" and "take the beers off the tab" aren't ledger deletes. (T-369)

- **What happens:** offline, the miss line. Live, the chat model, which has no delete tool on the group lane.
- On a family pot the same words are read as a delete.
- **Expected:** the same delete reader on friends trips, under the T-336 payer and logger rules.

### Q48 (P2). In a group with no confirmed ages, several refusals aren't clear lines. (T-370, overlaps T-345 and T-350)

- **Silent:** `sent` on the settle card.
- **No reason given:** `nothing on the plan for the four of you that fits yet` for lunch, Razzmatazz directions, or a delete that reached the model.
- **Said to the lead himself:** `… a lead can make the change`.
- **Expected:**
  - every refusal in such a group says once why: the ages aren't confirmed;
  - it says how to fix that: a lead says `@trav everyone's 18+`, or the operator adds birth dates or `allAdults`;
  - never silence.

### Q49 (P2). The Maps link comes and goes for the same answer. (T-370 note; folded into T-327's links item)

- Kit's Ocean Club West distance ask, straight after a Grace Bay Club answer, has no link. Robin's identical ask two minutes later has one.
- "how far is our hotel" with the stay known never has one.

### Q50 (P2, decide). A model reply with no web search that says `pay dean €20` reaches the group. (T-370 note, for Dean)

- The payment-instruction screen runs only on web answers.
- **Decide:** whether every model-written group line gets the same payment check.

## What I could not test offline

- The live interpreter and chat model on Q38, Q40 and Q47. The live `family_check_v1` meaning check.
- The live mention classifier on lines that start "trav is …" (`trav is tomorrow a public holiday?` gets no reply with the stand-in).
- Real BlueBubbles, Open-Meteo and Frankfurter. The browser UI (no Chromium, so no screenshots and no new Playwright test).
- F7 (hard kill): `crash.ts` was not re-run.
