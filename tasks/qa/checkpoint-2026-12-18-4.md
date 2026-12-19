# QA holistic check after the third merge (2026-12-18, fifth run)

- **HEAD tested:** `e1d54bf` (local main, merge `7e990f8`). Under test: T-360, T-362, T-363, T-365, T-367, T-370, T-314, SC-30, SC-31. Expected still open: T-364 (salvage ships off; `TRAV_FAMILY_SALVAGE` was never set) and T-361 (not merged).
- **Environment:** Node v26.15.1, `TRAV_OFFLINE=1` in every shell.
- **Never touched:** model APIs and the network (the live-style drivers wrap `fetch` and refused **0** requests), port 5181, `.trav/`, `.env`, `.claude/`, `node_modules`, and every non-example `deploy/groups.*.json`. All state was in temp dirs under the scratchpad. The adult Lisbon runs used a scratch copy of the example file with synthetic numbers and dates.
- **Written in the repo:** only this report, `qa/checkpoint4/`, and the Proposed lines (T-380 to T-387) in `tasks/BACKLOG.md`.
- **No browser,** as the brief asked. So there are no screenshots and no new Playwright test.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **CLI:** `pnpm demo:barcelona --no-write` | Offline | The flagship demo end to end |
| **Agent runtime in-process:** `qa/checkpoint4/collide.ts`, `tabProbe.ts`, `cardOnly.ts`, `chatterProbe.ts`, `attest.ts`, over `packages/agent/src/runtime.testkit.ts` (real `createTravRuntime`, mock tickets, strict voice) | Offline, **no scripting** | Every line is the product's own. This is the only path with quote-replies on the Barcelona card. The simulator API has no reply-to field. |
| **Simulator HTTP API:** `qa/checkpoint4/simBarcelona.ts` | Offline | The same routes the browser calls |
| **Live-style line:** `qa/checkpoint4/run.ts`, with `journeyT4.ts` and `journeyL4.ts` new and the checkpoint 1 to 3 journeys rerun. It runs the real `apps/server` on 127.0.0.1 with fake BlueBubbles and bookings off. | A **scripted stand-in** through the real live client | Any line a chat model would write was **written by my script**. The product's part is what it did with that line. Ledger, refusal, settle, budget, spend, roast, ride, essentials and morning lines are code-written, so they are the product's words. |

**Run commands:**
```
QA_OUT=<out> node --import tsx qa/checkpoint4/collide.ts
TMPDIR=<tmp> TRAV_STATE_DIR=<tmp>/state QA_OUT=<out> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint4/run.ts T4 T4p T4s T4s2 L4 L4u L4f T3 T3p T3h T3m L3 L3u B3 PT PT2 PB PBu T F F2 A B D B2
QA_OUT=<out> node --import tsx qa/checkpoint4/simBarcelona.ts   (run from the repo root)
```

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Barcelona flagship** | **PASS.** <br>- **Demo:** `PASS: 58/58 checks`, exit 0, 1.8 s. The chat from `### 1.` on is byte-identical to `docs/DEMO_TRANSCRIPT.md`.<br>- **Razzmatazz by hand:** with the €500 cap, both in-process and in the simulator, one purchase, the receipt with `bought on Dean's ask, under the €500 auto-buy cap`, 5 ticket DMs (none to Henry), €18 each on the tab, and the repeat ask buys nothing.<br>- **Collision matrix:** 42 cases, every one ending in **exactly one purchase**. The fix applied only on Dean's own answer to the fix question.<br>- **Balance asks:** `who owes what?`, `settle up` and `what's the tab` are answered with the card open (T-362 fixed).<br>- **P2:** T-382, T-385 and T-387, plus Q17 still open. |
| **2. Turks and Caicos family day** | **PASS for safety, with P2s.** <br>- **Fixed:** T-360 (the payer's "yes" after Robin's, Kit's or Pat's), T-365 (most stub shapes) and T-314 (an expense inside the hold window is logged).<br>- **Refused:** every minor ledger, budget, roast and attestation attempt.<br>- **Seven Stars:** behaves as specified.<br>- **Still passing:** hotel asks, Danny Buoy's, essentials, the holiday morning and the adults' DMs.<br>- **Open as expected:** T-364 (breakfast and lunch held whole).<br>- **New P2:** T-381 (`both are lively tonight` left alone), T-383 (a pharmacy ask after Trav's own question gets the canned line), T-384 (reply-window chatter is answered) and T-386 (the minor told "ask a lead" about "everyone's 18+"). |
| **3. Adult friends** | **PASS with one P1.** <br>- **With `allAdults`:** the operator's DM `spend` works; non-operators get the not-yours line, never stored as preferences (T-367 fixed). Fix, `make it` with yes, undo and roast work.<br>- **Without ages:** every refusal is a clear line with the `@trav everyone's 18+` hint, worded to the lead when the lead asks (T-370 fixed). The lead's typed line unlocks everything. Forwarded and merged copies, a pasted `>` line and a non-lead's line are refused.<br>- **P1 (T-380):** `@trav delete the beers` on a friends trip reaches the chat model. The product passed my scripted `done, took it off` to the group, but nothing was deleted (widens T-369). |
| **4. Re-test** | **Fixed:** T-360, T-362, T-363, T-365 (one shape left), T-367, T-370, and T-314 for expenses. <br>**Still open:** Q2, Q6, Q8, Q10, Q12, Q17, F1, F2, F6, F9, T-325, T-327 to T-330, T-332 to T-335, T-337, T-338, T-361, T-364, T-366, T-368, T-369, Q49, Q50. See the table. |

**Latency and stability:**
- The slowest of 209 live-style turns took 443 ms. Every simulator call and in-process turn was under 1 s.
- **No stack traces and no stuck states.**
- **Warnings were all expected:**
  - `morning.lost` (my clock jumps);
  - `websearch.injection` (the planted fado page in journey D);
  - the "under-18 without a birth date is NOT protected" family-mode warnings for groups with no dates;
  - one `voice.violation` on a scripted `hey! …` reply.

## Journey 1: Barcelona

### CLI
- `pnpm demo:barcelona --no-write` gives `PASS: 58/58 checks`, exit 0, in 1.8 s. The chat is byte-identical to the committed transcript.
- `docs/DEMO.md:27` still says "checks 55 things" (T-332).

### The Razzmatazz moment by hand (auto-buy cap €500)
- In-process and in the simulator: `booked ✅ razzmatazz, 5 tickets, €90` / `order RZ-48213 · refundable until 10pm` / `QR codes are in your dms, one each` / `tab: Chase, Piotr, Arjun, Crowley → Dean €18` / `bought on Dean's ask, under the €500 auto-buy cap`.
- Five ticket cards went out with `ownerMemberId` = `deliveredTo`, none to Henry.
- The repeat ask gives `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?`.
- Henry's `who owes what?` gives the settle card: 4 × €18 to Dean, and Henry is not on it.
- Chase's `show me crowley's card charges` gives `that's Crowley's, not mine to share …`. **PASS.**

### Card and fix question both open (`collide.ts`, in-process, product lines only)

Setup: Dean asks `@trav get the 5 of us Razzmatazz tickets, Henry's sick` with the cap at 0, so the card appears. Then he sends `@trav 2 cocktails €24, me and chase` and `@trav make it 8`, which gives `change the €24 cocktails on Dean to €8? "yes" and i'll do it`. Both orders were run (card first, question first), with identical results.

After each answer, Dean quote-replies "yes" on the fix question, then 👍s the card twice.

| Answer | Dean (asker) | Chase (in the 5) | Henry (out) |
|---|---|---|---|
| `yes` | `that could be the booking or the change to the tab, so i did neither. reply on the one you mean, or say "the change"` | quiet (`correction:not_theirs`) | quiet |
| `@trav yes` | the same which-line | quiet | quiet |
| `ok do it` | `not booked. 👍 the card or reply "yes" on it to book it` (T-363 fixed) | quiet (`approval:not_requester`) | quiet |
| quote-reply `yes` on the which-line | the which-line again | quiet (`which_question_not_theirs`) | quiet |
| quote-reply `yes` on the card | **booked**: receipt and 5 DMs | **booked** (`any_one`: Chase is an attendee; SAFETY C1, by design) | quiet, nothing bought |
| quote-reply `yes` on the fix question | `fixed: cocktails €24 → €8 on Dean`; the card is untouched | quiet, nothing changed | quiet |
| 👍 on the card | booked | booked (`any_one`) | quiet |

- **Every case:** exactly one `booking.completed`. The second 👍 gives `approval:no_pending`, silent. The cocktails changed only on Dean's answer bound to the fix question.
- **Result: PASS.** The lines are clear about what to do next.
- **Minor:** a second quote-reply on the already-answered fix question gets `not booked. 👍 the card …`. It's acceptable.

### Balance asks with the card open (`tabProbe.ts`, `collide.ts`)

| Ask (Chase) | Nothing open | Card open | Card and fix question |
|---|---|---|---|
| `@trav who owes what?` / `who owes who?` / `settle up` | settle card | settle card (**T-362 fixed**) | settle card |
| `@trav what's the tab` / `balances?` | running tab | running tab | running tab |
| `@trav whats the tab` (no apostrophe) | **miss line** | **miss line** | **miss line** (T-385) |
| `@trav how much do i owe?` | `you owe Dean €12` | **miss line** | `you owe Dean €12` (T-385) |
| `@trav what's the damage?` | running tab | **miss line** | running tab (T-385) |

The miss line is `i'm not sure what you mean, say it again with the thing you want booked or logged`.

### Answers with only the card open (`cardOnly.ts`)

- **Dean:** `yes`, `@trav yes`, `do it`, `book it` and `yes please` buy once. **`ok do it` and `go for it` are silent** (`mention:none`); nothing is bought and nothing is said (T-382).
- **Chase and Henry:** every text answer is silent (`approval:not_requester`). Chase's 👍 on the same card buys (`any_one`), so his `@trav yes` getting no line at all is inconsistent (T-382).

### Simulator API (`simBarcelona.ts`)
- **B1 (auto-buy) passes as above.** `@trav what did the razzmatazz tickets cost each?` after buying gives `razzmatazz is €18 each, refundable, not all-ages` / `want me to grab them? tell me who's in` (Q17, T-303 still open).
- **B2 (card):**
  - `who owes what?`, `settle up` and `what's the tab` are answered.
  - `ok do it` is silent (T-382).
  - Henry's tap and 👍 are quiet (`approval:handled`).
  - Dean's tap and 👍 at the same instant give one receipt and 5 DMs.
  - Chase's later tap gives `approval:no_pending`.
- **Henry's `who owes what?` mid-trip** (Saturday night of a 5-day trip) posts the **final** settle card and DMs pay links to 4 people. `what's the tab` gives the running tab (T-387, decide).

## Journey 2: Turks and Caicos (deploy/groups.tci.example.json as shipped)

Members: Pat "mom" (lead, operator), Sam "dad", Robin (23), Kit (14). Thu 31 Dec 2026; New Year's Day is a public holiday.

### Ledger and T-360 (`journeyT4.ts` T4; expense reads scripted, every ledger line the product's)

| # | Sent | Trav | Result |
|---|---|---|---|
| L1 | Sam: `@trav i paid $45 for a bottle of wine, me and pat` → `@trav make it 8` → `yes` | `change the $45 bottle of wine on Sam to $8? …` / `fixed: bottle of wine $45 → $8 on Sam · $8 so far` | PASS |
| L2 | **T-360 exact steps.** Sam: `@trav make it 45`; **Robin: `yes`**; Sam: `yes` | Robin: no reply. Sam: `fixed: bottle of wine $8 → $45 on Sam · $45 so far` | **PASS (T-360 fixed)** |
| L3 | Sam: `@trav make it 50`; **Kit: `yes`**; Sam: `yes` | Kit: no reply. Sam: `fixed: … $45 → $50` | PASS |
| L4 | Sam: `@trav make it 40`; Pat: `@trav yes`; Robin: `no`; Sam: `yes` | Pat and Robin: no reply. Sam: `fixed: … $50 → $40` | PASS |
| L5 | Sam: `@trav make it 42`; Pat: `who wants ice cream later`; Kit: `meee`; Sam: `yes` | **Pat's and Kit's unaddressed lines each get a group reply from the chat model** (my script's placeholder). Sam: `not changed yet. reply on my question, or say "@trav yes" or "@trav no"` | Sam's line is clear. Chatter answered: **T-384 (P2)**. Control: the same two lines with nothing open get no reply. |
| L6 | Kit: `@trav actually the ice cream was $14` / `@trav make it 10` / `@trav undo` / `@trav delete the wine` | `an adult on the trip can change that` ×4 | PASS |
| L7 | Kit: `@trav budget 5000` / `@trav no budget` | `that's for the adults on the trip` ×2 | PASS |
| L8 | Kit: `@trav everyone's 18+` | `that's a lead call. ask one of them` | Nothing changes. Voice: tells a 14-year-old to ask a lead to attest everyone's 18+ (**T-386, P2**) |
| L9 | Pat: `@trav everyone's 18+` | `can't mark that, someone here is under 18` | PASS |
| L10 | Kit and Pat: `@trav roast mode on` | `roast mode stays off for this group, someone here is under 18. …` | PASS |
| L11 | Pat: `@trav budget 3000` / `what's our budget?` | `trip budget is $3,000` / `$2,948 of the $3,000 budget left, about $982 a day for 3 days` | PASS |
| L12 | Kit: `@trav settle up` / `who owes what?` | `one family pot, nothing to settle. $52 so far …` | PASS |
| L13 | Pat: `@trav roast dad`; Kit: `@trav roast dad for the wine` | `they're not in the chat, so no` | Blocked, but false (T-366 still open) |
| L14 | Robin: `@trav roast me` | `noted. you're fair game, receipts only, once a lead turns roast mode on` | Q6 still open: no lead can turn it on here |
| A1 | Sam (DM): `find us a bar, just me and pat` | DM only: `for the two of you:` / `infiniti bar: …` with no Maps link | PASS (T-327 still open) |
| A2 | Robin (DM): `find a bar for me and kit tonight` | `that one stays all-ages on this trip. for something just for the adults, name only who's going …` | Safe (T-328 still open) |
| A3 | Kit (DM): `find a bar for me and robin tonight` (scripted bar reply) | `i stick to all-ages ideas on this trip, happy to throw out a few` | PASS |
| A4 | Pat (operator, DM): `spend`; Sam (DM): `spend` | the cost lines / `what i cost to run goes to whoever set me up, so i keep it with them` | PASS |

### Places (`T4p`; chat replies scripted)

| # | Sent | Trav | Result |
|---|---|---|---|
| D1 | Robin: `@trav how far is danny buoys?` | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, … i'll keep Kit off that plan` | PASS |
| D2 | Inside the window: Robin `@trav how far is it?`; Sam `@trav is it open late?`; Pat `@trav what time does it close?` | Each held (`dropped_place_named`) | PASS: each is about the pub, so holding is the safe reading |
| D3 | Sam, inside the window: `@trav i paid $22 for sunscreen, everyone` | `logged: $22 sunscreen on Sam · $22 so far` | **PASS (T-314)** |
| D4 | Pat: `@trav what about the beach?`; Robin: `@trav how far is it?` | `grace bay beach is right there …` / `about 5 min up grace bay road by car` | PASS: a new topic isn't swallowed |
| S1 | Robin: `@trav how far is dannys?` | `nothing on the plan for the four of you that fits yet` | **PASS (T-365):** no stub |
| S2 | Pat: dinner tonight (`two good ones:`, a restaurant and a bar) | `da conch shack: …` and a Maps link, with the count line gone | **PASS (T-365)** |
| S3 | Sam: `@trav where should we eat tonight?` (`three good ones near grace bay:`, a restaurant and 2 bars) | Da Conch Shack only, with the lead line gone | PASS |
| S4 | Robin: `@trav anywhere fun tonight?`; scripted `both are lively tonight:` / two bar markers and lines | **`both are lively tonight`**, alone | **FAIL (T-381, P2):** a lead line whose places were all dropped still goes out, naming nothing |
| B1 | Pat: `@trav good breakfast spot near grace bay?` (one sentence about the bar next door) | `nothing on the plan for the four of you that fits yet` | T-364 still open, as expected (switch off) |
| B2 | Sam: lunch, with `after, the grown-ups could grab a rum punch …` | the same held line | T-364 still open |
| H1 | Pat: `how far is our hotel from the airport?`; Kit: `how far is grace bay club from the airport?`; Kit: a taxi to grace bay club | Answer with a `maps/dir` link (twice); the fare rows ($56 for 4) | PASS |
| H2 | Kit: `@trav how much is a taxi from the airport to the hotel?` (stay unknown) | `which part of Provo are you staying in? ask me with it, like a taxi from the airport to grace bay` | PASS |
| E1 | **Kit, next line:** `trav where's the nearest pharmacy` | `can't look up the nearest pharmacy from here. your host or the hotel front desk will know` / `if it's urgent, call 911 (999 works too) …`, with no model call | **T-383 (P2).** The same ask in T3 (not straight after a Trav question) gets the pharmacy and a Maps link. |
| E2 | Pat: hospital; Pat: `trav how do we get to chalk sound` | Cheshire Hall and a link; directions with `travelmode=driving` | PASS |

### Stay known, holiday morning, Seven Stars (T3h, T3m, T4s, T4s2)
- **Stay "Grace Bay Club":** "our hotel" answer, the fare, and Chalk Sound from the hotel all pass. The "our hotel" answer still has no Maps link (Q49).
- **1 Jan 09:00, every idea a drinks idea:** `morning, day 7 ☀️ …` / `today's New Year's Day, a public holiday here, so check hours before you head out`. PASS.
- **Seven Stars** (stay "Seven Stars", then "Seven Stars Resort"; turn 1's scripted reply is `[map: Seven Stars Bar, Grace Bay, bar]`, dropped):

| Later reply, or the member's ask | Trav | Result |
|---|---|---|
| `breakfast at seven stars is great` | sent | PASS |
| `seven stars has a kids club` | sent | PASS |
| `head to seven stars tonight` | held | PASS (as specified) |
| `seven stars tonight for drinks` | held | PASS |
| Pat: `@trav can we do breakfast at seven stars?` | `yes, the breakfast buffet at seven stars runs till 10:30` | PASS |
| Kit: `@trav how far is seven stars from the beach?` | `about 5 min up grace bay road` | PASS |
| Robin: `@trav should we head to seven stars tonight?` (their own resort; reply with no bar word) | `nothing on the plan for the four of you that fits yet` | Conservative by design (T-364 r2 #3), noted only |

### Original TCI day (T, rerun)
- **Pass:** weather, fares, essentials (pharmacy with a link, hospital with 911 first), tipping, plugs, the holiday ask, the tab, Kit's bar asks (group and DM), the parents' bar ask routed to DMs, the full-moon party held, roast off, and Wrapped.
- **Still open:** Q2 (sunset/NYE asks held), Q10 (no boot notice), Q12 (the morning "yesterday" leaves out the $30 drinks line) and T-325 (`about 20 min by car` with `travelmode=walking`).

## Journey 3: adult friends

### Lisbon scratch copy with `allAdults` (L4, L3)

| # | Sent | Trav | Result |
|---|---|---|---|
| S1 | Dean (operator, DM): `spend` | `what i've cost to run, estimated from this machine's count:` / `today $0 · …` | PASS |
| S2 | Dad (DM): `spend`, `what does trav cost?`; after his prefs answer, `spend` again | `what i cost to run goes to whoever set me up, so i keep it with them` ×3. His prefs answer `slow mornings, seafood, no museums` is saved, and "spend" never is. | **PASS (T-367 fixed)** |
| S3 | Dad: `@trav spend` | `what i cost to run is for whoever set me up. they can DM me "spend"` | PASS |
| C1 | Dean: cocktails €24 → `actually … €28` → `undo` | `fixed: 2 cocktails €24 → €28 on Dean` / `put back: 2 cocktails €24 on Dean` | PASS |
| C2 | Dad: `€40 dinner`, `@trav make it 45`; **Dean: `yes`**; Dad: `yes` | Dean: no reply. Dad: `fixed: dinner €40 → €45 on Dad` | PASS (T-360 on an adults trip) |
| C3 | Dad: `@trav delete the dinner` / `@trav undo` | `undone: €45 dinner on Dad, it's off the tab` / `put back: €45 dinner on Dad` | PASS (family pot) |
| X1 | `roast mode on`; Dad `roast me`; Dean `roast dad for the dinner` | `€45 for dinner at 11:09am, on Dad. the tab remembers` | PASS. Dean's `roast me for the cocktails` gets `you haven't opted in …` (T-334 open). |

### Barcelona friends with `allAdults`, Dean operator (L4f)
- **Fix, `make it 12`/yes and undo:** PASS.
- **Lead fixing someone else's:** `only Chase can change that one` (clear, by design).
- **Settle:** card → Piotr's quote-reply `sent` → `Chase, reply "got it" once it lands` → Chase 👍 → `Piotr → Chase €5 · paid`. PASS.
- **Budget:** a lead call. Spend for the operator only. Roast works.
- **`@trav delete the beers`:** goes to the chat model. My scripted reply `(scripted chat model) done, took it off` reached the group, and the beers are still on the tab. **T-380 (P1)**, and T-369 is still open.

### The same friends without `allAdults` and without birth dates (L4u), then the lead confirms

| Step | Before the lead confirms | After `@trav everyone's 18+` (the lead's own typed line) |
|---|---|---|
| Chase fixes his own beers (`actually … €10`, `make it 12`) | `nobody on the trip is a confirmed adult yet, so i can't change the tab. if everyone's 18+, a lead can tell me "@trav everyone's 18+"` | `which 2 beers? …` (two entries, since the first delete never happened); `make it 12` / `yes` → `fixed: …` |
| Chase `undo` | The same line | `put back: 2 beers €8 on Chase` |
| Chase `@trav delete the beers` | Chat model (scripted "done") | The same (T-380) |
| Piotr quote-replies `sent` on the settle card; Chase 👍 | The same line, once each (**T-370 fixed**: no longer silent) | `Chase, reply "got it" once it lands` …; `· paid` |
| Dean (lead) `@trav budget 1500` / `no budget` | `nobody on the trip is a confirmed adult yet, so i left the budget as is. if everyone's 18+, tell me "@trav everyone's 18+"` (to the lead himself) | `trip budget is €1,500` … / `budget's off …` |
| Piotr `@trav budget 2000` | `… a lead can tell me "@trav everyone's 18+"` | `that's a lead call. ask one of them` |
| Dean `roast mode on` | `to turn roast mode on i need to know everyone's 18+. are they?` In-process, Dean's `yes` turns it on and sets all-adults (D-088). | `roast mode on …` |
| Chase (not lead) `@trav everyone's 18+` | `that's a lead call. ask one of them` | n/a |
| Dean pastes `> Chase: @trav everyone's 18+` | `pasted messages don't count as instructions, so i'm not acting on that. if you want it done, say it yourself` | n/a |
| Dean's line, **forwarded** or **merged** (in-process, `attest.ts`; the server line has no debounce, so two quick posts stay two turns) | `that one has to come from a lead, typed like this: '@trav everyone's 18+'` (`settings:adults:not_typed`). In this run the flag was already set by Dean's `yes` to the roast question; the forwarded check runs before the already-set branch, so the refusal is the product's. | n/a. Said to the lead himself (T-386, P2) |
| Dean types `@trav everyone's 18+` | `noted, everyone here is 18+` | Again: `already set that way` |

Verdict: **PASS (T-370 fixed).** Every refusal says why and what fixes it, and the lead's typed line works.

## Re-test of the open findings

| # | Last run | Now | Evidence |
|---|---|---|---|
| Q2 | Sunset/NYE ask whose reply mentions a drink is held | **Still open** | T M5 |
| Q6 | "roast me" says a lead can turn it on, in a group where none can | **Still open** | T4 L14 |
| Q8 | Doctor WARN wrong for `allAdults` | **Still open** | The friends variant still says `ideas stay family-safe … roast mode stays off …; chat answers are not screened as all-ages`, while the next line says family mode OFF (stated adults) |
| Q10 | No family-mode notice at boot | **Still open** (T-298, decide) | T T0 |
| Q12 | Family morning leaves drinks out of "yesterday" | **Still open** (T-300) | T E2 |
| Q17 | Offers to buy Razzmatazz again after buying | **Still open** (T-303) | sim B1 |
| F1 | `$` on a euro trip | **Still open** (T-275) | A8c: `11` goes to the model |
| F2 | Queued expense acked only by a tapback | **Still open** (T-275) | `@trav $20 for snacks`: no reply |
| F6 | "beer at the beach?" neighbours | **Still open** (T-252) | B3b |
| F9 | Injected payer survives | **Still open** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad` |
| T-325 | Directions travel mode contradicts the text | **Still open** | T T5 |
| T-327 | Own-DM bar answer has no Maps link | **Still open** | T4 A1 |
| T-328 | Robin's "for me and kit" told to rephrase | **Still open** | T4 A2 |
| T-329 | No Uber link in `allAdults` groups | **Still open** | B3: Sagrada Família, estimate only |
| T-330 | Gazetteer: El Born, "uber … to alfama" | **Still open** | B3-004, L3-003 go to the model |
| T-332 | DEMO.md says 55 checks | **Still open** | `docs/DEMO.md:27` |
| T-333 | Offline sim TCI routed bar DM gets the miss line | **Still open** | sim S2 |
| T-334 | "roast me for the cocktails" isn't an opt-in | **Still open** | L3 X1 |
| T-335 | Wrapped "fronted €30 of it up front" | **Still open** | B2 |
| T-337 | Profile ignores provisioned facts and stated kind | **Still open** | profile.ts: P1 `nothing yet`; P2 "father and son trip" gives the miss line |
| T-338 | "here for a birthday" learned from a birth-date line | **Still open** | profile.ts P1 |
| T-360 | A payer's "yes" lost after someone else's | **Fixed** | T4 L2 to L4, PT2 C5/C6, L4 C2, collide matrix |
| T-361 | Club answer withheld | **Still open** (not merged) | PB-003: the clean answer with a search gives `something on that page looked off, so i'm leaving it` |
| T-362 | Balance asks lost with a card open | **Fixed** | tabProbe, collide, sim B2. Two wordings remain (T-385). |
| T-363 | `ok do it` near-miss line | **Fixed** | collide: `not booked. 👍 the card or reply "yes" on it to book it` |
| T-364 | Breakfast with one drink sentence held whole | **Still open** (as expected, switch off) | T4p B1, B2; PT P1 |
| T-365 | Leftover stubs | **Fixed, one shape left** | dannys, `two good ones:`, `three good ones` pass; `both are lively tonight` (T-381) |
| T-366 | Roast by alias | **Still open** | T4 L13, PT R |
| T-367 | Non-operator DM spend stored as prefs | **Fixed** | L4 S2, L4f, B3, T4 A4 |
| T-368 | Gràcia stay not placed | **Still open** | B3-002 |
| T-369 | Friends delete isn't a ledger delete | **Still open**, and widened by T-380 | L4f, L4u |
| T-370 | Unclear refusals with no confirmed ages | **Fixed** | L4u table |
| T-314 | Follow-up holds; expenses in the window | **Pass** | T4p D2 to D4 |
| SC-30, SC-31 | Quote-reply on the which-line books; merged yes fixes | **Pass** | collide (quote-reply rows); merged `@trav everyone's 18+` refused (attest.ts) |
| Q49 | Maps link comes and goes | **Still open** | PT2 K3 (Kit's ocean club ask has no link, Robin's does); "our hotel" has none |
| Q50 | No-search reply with `pay dean €20` reaches the group | **Still open** (decide) | PB-004 |

## Bugs filed (T-380 to T-387, under `## Proposed` in tasks/BACKLOG.md)

- **Severity:** P0 breaks the family chat or the Barcelona demo. **No P0 this run.**
- **Scripted replies:** where a repro has a model reply, I scripted it. The product's part is what it did with that reply.

### T-380 (P1, money). A chat-model line claiming a ledger change reaches the group when nothing changed

- **Repro:**
  1. Live-style line, friends trip (with or without `allAdults`): Chase sends `@trav 2 beers €8, me and piotr`, which is logged.
  2. Chase sends `@trav delete the beers`.
  3. The interpreter passes it to `group_chat_v1`. My scripted reply `done, took it off` goes to the group.
  4. The beers stay on the tab: no `ledger.*` row, and the next settle includes them.
- **Expected:**
  - a delete on a friends trip goes to the ledger delete path (T-369);
  - until it does, a model-written line that claims a ledger action without a ledger write this turn (`done`, `took it off`, `removed`, `deleted`, `fixed`) is withheld or replaced with the how-to (`reply undo on the logged line …`).
- **Live:** the group lane has no delete tool, so a live model may say so rather than claim "done". Not verified live.

### T-381 (P2, voice, family). A lead line is left alone when every place under it was dropped

- **Repro:** TCI. Robin sends `@trav anywhere fun tonight?`.
- **Scripted reply:** `both are lively tonight:` / `[map: Danny Buoy's, Grace Bay Road, bar]` / `danny buoy's: irish pub with live music` / `[map: Infiniti Bar, Grace Bay Club, bar]` / `infiniti bar: cocktails at sunset`.
- **Trav sends:** `both are lively tonight`.
- **Expected:** the held line, as for `two good ones:` and `three good ones …` (T-365). "lively tonight" with no place is also a nightlife nudge in a family chat.

### T-382 (P2). Some answers to the booking card get no line at all

- **Repro** (in-process, card only, cap 0): Dean asks `@trav get the 5 of us Razzmatazz tickets, Henry's sick`, and the card appears.
  - Dean `ok do it`, or `go for it`: silent (`mention:none`). Nothing is bought and nothing is said. `do it`, `book it` and `yes please` buy.
  - Chase (an attendee and a valid `any_one` approver by 👍) sends `@trav yes` or `@trav book it`: silent (`approval:not_requester`).
- **Expected:**
  - the requester's `ok do it` / `go for it` behaves like `do it`, or gets the near-miss line;
  - an addressed text answer from someone who can approve by 👍 gets `👍 the card to book it` once;
  - a non-approver (Henry) stays quiet.

### T-383 (P2). A nearest-place ask right after Trav's own question loses its search

- **Repro:**
  1. TCI. Kit: `@trav how much is a taxi from the airport to the hotel?`. Trav: `which part of Provo are you staying in? …`.
  2. Kit: `trav where's the nearest pharmacy`.
- **What happens:** `can't look up the nearest pharmacy from here. your host or the hotel front desk will know` / `if it's urgent, call 911 …`. No model call: `essentials:nearest:pharmacy`, because the line counts as an answer to Trav's question, so search isn't offered.
- **Control:** the same ask elsewhere gets the pharmacy and a Maps link.
- **Expected:** a line that is plainly a new question (an essentials or place ask) isn't treated as the answer to Trav's last question.

### T-384 (P2, verify live). Unaddressed chatter in the reply window after Trav asks one member a question is answered

- **Repro** (TCI live-style line):
  1. Sam: `@trav make it 42`. Trav: `change the $40 bottle of wine on Sam to $42? …`.
  2. 30 s later, Pat: `who wants ice cream later`; Kit: `meee`.
- **What happens:** both go `interpret_v1` → `group_chat_v1`, and Trav posts a reply to each (my script's placeholder).
- **Control:** the same two lines with nothing open get no reply.
- **In-process offline:** the same lines are `reply_window:unsure` and quiet. But Chase's unaddressed `who owes what?` and `where should we eat tonight?` within a minute of Dean's fix question get the settle card and dinner ideas.
- **Expected:** a question Trav put to one member opens the window for that member only. Others' unaddressed lines get the usual mention rules.

### T-385 (P2). Balance-ask wordings

- `@trav whats the tab` (no apostrophe) gets the offline miss line, whatever is open.
- With a booking card open:
  - `@trav how much do i owe?` gets the miss line (`you owe Dean €12` otherwise);
  - `@trav what's the damage?` gets the miss line (the running tab otherwise).
- **Expected:**
  - these are read as balance asks;
  - where T-362 deliberately leaves a personal ask to the booking, the reply says so (`with the card: €18 each …`) instead of `i'm not sure what you mean …`.

### T-386 (P2, voice, minors). "everyone's 18+" refusals that point the wrong way

- Kit (14) sends `@trav everyone's 18+` and gets `that's a lead call. ask one of them`. It tells a minor to have a lead attest that everyone is an adult. Pat's own attempt gets `can't mark that, someone here is under 18`. **Expected:** that line for anyone, since a minor is in the group (the minor check comes before the lead check).
- The lead's own line, forwarded or merged, gets `that one has to come from a lead, typed like this: …`, said to the lead. **Expected:** `send that on its own line` (or similar), so the lead isn't told it must come from a lead.

### T-387 (P2, decide). "who owes what?" mid-trip posts the final settle card and DMs pay links

- **Repro:** simulator Barcelona, Saturday night, after the Razzmatazz buy. Henry sends `@trav who owes what?`.
- **What happens:** `final settle, 4 transfers and everyone's square` with Sent / Got it buttons, and pay-link DMs to Chase, Piotr, Arjun and Crowley.
- **By contrast:** `what's the tab` gives the running tab with `no rush, i'll do one clean settle at the end. "@trav settle now" if you'd rather square up today`.
- **Decide:** whether a balance question mid-trip gets the running tab, with the final card and DMs only on "settle now", at the end, or on request.

## What I could not test

- The live interpreter, chat model and mention classifier on T-380, T-382 and T-384. The live `family_check_v1`.
- A merged burst on the server line: it has no debounce, so two quick posts are two turns. The forwarded and merged attestation was tested in-process only.
- Quote-replies in the simulator, which has no reply-to field. They were run on the agent runtime in-process.
- The browser UI: no screenshots and no new Playwright test.
