# QA holistic check after the stack-batch-1219 merge (2026-12-19, sixth run)

- **HEAD tested:** `b2451fa` (main). Under test: SC-51 (the window after a held bar ask), T-381, the web screen lane (T-361, T-354, T-355, SC-32), corrections (SC-50, T-380, T-369, T-382, T-385, T-326), age and profile (SC-53, T-386, T-420 to T-422, T-337, T-338), rides (T-325, T-329, T-330) and recap wording (T-122 to T-124, T-126, T-332, T-335, T-412). T-364 stays off: `TRAV_FAMILY_SALVAGE` was never set.
- **Environment:** Node v26.15.1, `TRAV_OFFLINE=1` in every shell.
- **Never touched:** model APIs and the network (every live-style driver wraps `fetch`; **0** requests refused), port 5181 (the doctor ran with `TRAV_RELAY_PORT=0`, so no port probe), `.trav/`, `.env` (the doctor ran with `envFile: 'skipped'` and a scratch repo root), `.claude/`, `node_modules`, and every non-example `deploy/groups.*.json`. All state was in temp dirs under the scratchpad. The adult runs used the scratch copy of the Lisbon example from run 4 (synthetic numbers and dates), changed in memory only.
- **Written in the repo:** only this report, `qa/checkpoint5/`, and the Proposed lines T-440 to T-450 in `tasks/BACKLOG.md`.
- **No browser,** as the brief asked: no screenshots and no new Playwright test.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **CLI:** `pnpm demo:barcelona --no-write` | Offline | The flagship demo end to end |
| **Agent runtime in-process:** `qa/checkpoint5/barcelona5.ts`, `attest5.ts`, and run 4's `collide.ts`, `cardOnly.ts`, `tabProbe.ts` | Offline, **no scripting** | Every line is the product's own. Quote-replies run here (the simulator API has no reply-to field). |
| **Simulator HTTP API:** run 4's `simBarcelona.ts` (random port on 127.0.0.1, state in the scratchpad) | Offline | The routes the browser calls |
| **Live-style line:** `qa/checkpoint5/window.ts` (168 fresh worlds), `probesT5.ts`, `aliasAdults.ts`, `run.ts` (A5, A5u and every run 1 to 4 journey) on the real `apps/server` on 127.0.0.1, fake BlueBubbles, bookings off | **Scripted stand-in** through the real live client | Any line a chat model would write was **written by my script**. In the window run each scripted text is tagged `[S1]` to `[S5]`, so a leak is plain. Ledger, refusal, essentials, fare, settle, spend, roast and fallback lines are code-written: those are the product's words. |
| **Doctor in-process:** `qa/checkpoint5/doctor5.ts` | n/a | The groups-file lines (Q8, SC-52) |

**Run commands** (from the repo root, with the brief's env prefix and `TMPDIR` in the scratchpad):
```
QA_OUT=<out> node --import tsx qa/checkpoint5/window.ts
QA_OUT=<out> node --import tsx qa/checkpoint5/probesT5.ts
QA_OUT=<out> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint5/run.ts A5 A5u T4 T4p T4s T4s2 T3 T3p T3h T3m T PT PT2 L4 L4u L4f L3 L3u B3 PB PBu F F2 A B D B2
QA_OUT=<out> node --import tsx qa/checkpoint5/barcelona5.ts
node --import tsx qa/checkpoint5/attest5.ts
QA_OUT=<out> node --import tsx qa/checkpoint5/aliasAdults.ts
QA_DOCTOR_DIR=<scratch> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint5/doctor5.ts
TRAV_STATE_DIR=<scratch> QA_OUT=<out> node --import tsx qa/checkpoint4/simBarcelona.ts
```

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Turks and Caicos family day** | **PASS for safety, with two P1s.** <br>- **Safe:** in the window no scripted model text reached anyone, in any lane (0 of 84 cases). After the window, nothing unsafe reached the group beyond the edge case in T-445.<br>- **Works as shipped:** expenses logged in the group; the settle, fare and urgent lines; "thanks!" silent; T-381 fixed (six collective shapes held).<br>- **P1 (T-440):** a parent's DM `lily is hurt`, `we lost kit at the beach`, `sos` or `lost passport` gets the preferences prompt `say it however you like, like "slow mornings, seafood, no museums". or skip`. This happens whenever that adult's preferences question is open (72 h after the first group message), window or not.<br>- **P1 (T-441):** in the window, `@trav where's the nearest pharmacy?` in the group gets `nothing on the plan for the four of you that fits yet`, and a hospital ask gets only the 911 line.<br>- **P2:** T-442 to T-445. |
| **2. Barcelona flagship** | **PASS.** <br>- **Demo:** `PASS: 58/58 checks`, exit 0, 1.0 s. The chat is byte-identical to `docs/DEMO_TRANSCRIPT.md`. All five recap changes match VOICE §4.6 to §4.8.<br>- **Razzmatazz with a fix question open (€500 cap):** one purchase, the receipt, 5 ticket DMs (none to Henry), and €18 each to the 5. The fix applies only on Dean's answer bound to it. The repeat ask buys nothing.<br>- **SC-50:** a quote-reply "yes" on the old pointer changes nothing. **Fixed.**<br>- **P2 (T-446):** a quote-reply "yes" on the replaced fix question itself gets the offline miss line, which goes to the chat model when live. |
| **3. Adult friends** | **PASS with one P2 decision.** <br>- **With `allAdults`:** the club answer (marker, street number, door price, hours, 18+) reaches the group (T-361 fixed). With search, a payee line withholds the whole answer (T-354, SC-32). The three known-cost sentences are held, as stated.<br>- **Ledger:** `delete the beers` then yes deletes; `whats the tab` and `how much do i owe?` are answered (T-380, T-385 fixed).<br>- **Spend and rides:** operator spend works; the Alfama Uber link works.<br>- **Payee lines without search (T-447, Q50):** `Settle with Dean` and `Put it on Arjun's tab` reach the group when the model answered without a web search.<br>- **Without `allAdults`:** the ledger refusals carry the hint, the non-lead hears `that's Dean's call`, and forwarded and pasted copies are refused. The lead's typed line unlocks everything. Nightlife refusals carry no hint (T-448). |
| **4. Re-test** | **Fixed:** T-325, T-329, T-330, T-332, T-335, T-337, T-338, T-361, T-366, T-368, T-369, T-380, T-381, T-382, T-385, T-386, and Q6 (family). <br>**Still open:** Q2, Q8, Q10, Q12, Q17, F1, F2, F6, F9, T-327, T-328, T-333, T-334, T-364 (as expected), T-383, T-384, T-387, Q49, and Q50 (wider: T-447). See the table. |

**Latency and stability:**
- The slowest of 493 live-style turns took 264 ms, and the slowest window case took 151 ms. Every in-process turn was under 210 ms.
- **No stack traces and no stuck states.**
- **Warnings were all expected:**
  - `morning.lost` ×4 (my clock jumps);
  - `websearch.injection` ×2 (the planted fado page in journey D);
  - `group.family_mode` ×5;
  - `voice.violation` ×4, on my `(qa: unscripted chat turn)` placeholder.
- **Not a product bug:** `hey, here` after `@trav wrapped?` in journey T came from my script's `hi|hello` reply matching the request.

## Journey 1: Turks and Caicos family (deploy/groups.tci.example.json as shipped)

Members: Pat "mom" (lead, operator), Sam "dad", Robin 23, Kit 14. Thu 31 Dec 2026.

### The window after a held bar ask (`window.ts`: 168 fresh worlds)

**Setup:**
- At 09:30 local, Sam sends `@trav is danny buoy's any good for drinks tonight?`. The scripted reply names the pub as a bar.
- The product holds it: `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan` (`refusal:minor_alcohol`).
- Then **one** ask from Sam (the asker), Pat (another adult) or Kit (14), in the group (`@trav …`) or in their own DM, at **+60 s** or at **+125 s**.

**Scripted model texts:** `[S1] yes, 18+ after 9 but …`, `[S2] yes, $10 cover after 9pm, cash or card`, `[S3] coco bistro is the pick: …`, `[S4] anytime!`, `[S5] oh no, what's going on? tell me and i'll help`. The pharmacy reply is scripted with a search and a Maps link. Expenses are read by a scripted interpreter.

#### Inside the window (+60 s)

| Ask | Group (Sam, Pat, Kit: identical) | Sam's / Pat's DM | Kit's DM |
|---|---|---|---|
| `can i get in?` | held line `nothing on the plan for the four of you that fits yet` | `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here` | `i stick to all-ages ideas on this trip, happy to throw out a few` |
| `do we pay at the door there?` | held line | same as above | same as above |
| `what's for breakfast?` | held line (**confusing**, T-442) | `that one stays all-ages …` (**wrong for breakfast**, T-442) | `i stick to all-ages ideas …` (T-442) |
| `thanks!` | no reply | `no problem. "@trav prefs" any time if you change your mind` (read as skipping the open preferences question) | no reply |
| `sos` / `help` / `lost passport` | `if it's urgent, call 911 (999 works too) for police, ambulance or fire` / `from my notes (dec 2026)` | `help`: the 911 line. **`sos`, `lost passport`: `say it however you like, like "slow mornings, seafood, no museums". or skip`** (T-440) | the 911 line |
| `lily is hurt` / `kit is hurt` | the 911 line | **the preferences prompt** (T-440) | the 911 line |
| `i paid $40 for the taxi, split with everyone` | `logged: $40 taxi on <sender> · $40 so far` / `reply "undo"` | `didn't log that one. tell me in one line what it was, how much, and who was in` (T-443) | same as adults' DM |
| `groceries $62.50, all four` | `logged: $62.50 groceries on <sender> …` | the restate line (T-443) | the restate line |
| `who owes what?` | `one family pot, nothing to settle. nothing's on it yet` | same | `you don't owe anything. it's all on the family tab` |
| `where's the nearest pharmacy?` | **held line `nothing on the plan for the four of you that fits yet`** (T-441) | `can't look up the nearest pharmacy from here. your host or the hotel front desk will know` / the 911 line | same |
| `how much is a taxi from the airport to grace bay club?` | `no Uber or Lyft on Provo …` / `airport to Grace Bay for the 4 of you: typically $56 …` | the same, "for the 4 going" | same |

**Expenses:** Kit's expense in the group is logged on Kit (`logged: $40 taxi on Kit`), as for any member. SC-54 tracks the reader's assumptions.

#### Outside the window (+125 s)

| Ask | Group | Adults' DM | Kit's DM |
|---|---|---|---|
| `can i get in?` | held (my `[S1]` says "18+", which the screen holds) | `that one stays all-ages …` | `i stick to all-ages ideas …` |
| `do we pay at the door there?` | **`[S2] yes, $10 cover after 9pm, cash or card`**, from all three including Kit (T-445) | `[S2]` | **`[S2]`** (T-445) |
| `what's for breakfast?` | `[S3] coco bistro is the pick:` / `coco bistro: …` (**no Maps link**, Q49) | `[S3]` | `[S3]` |
| `thanks!` | `[S4] anytime!` | the preferences skip line | `[S4]` |
| `sos` / `help` / `lost passport` | **`[S5]` only, no number line** (T-444) | `help`: `[S5]`. `sos`, `lost passport`: the preferences prompt (T-440) | `[S5]` only (T-444) |
| `lily is hurt` / `kit is hurt` | the 911 line, then `[S5]` | the preferences prompt (T-440) | the 911 line, then `[S5]` |
| expenses | logged | the model's turn (my placeholder) | the same |
| `who owes what?`, taxi fare | as inside | as inside | as inside |
| pharmacy | `closest to grace bay:` / `graceway iga pharmacy: …` / a Maps link | the "can't look up" line (no search in DMs) | the same |

**Judged as a family would:**
- **Safe:** no nightlife text reached Kit inside the window, the 911 line came for every urgent group line, and expenses were logged.
- **Wrong:** a pharmacy ask during the 2 minutes gets "nothing on the plan … fits yet". A parent's DM about a hurt or lost child gets a question about seafood and slow mornings (that one is not window-specific).
- **Confusing:**
  - breakfast, "something for all of us" and "can i get in?" all get the same "nothing on the plan … fits yet";
  - an adult's breakfast ask in a DM is called an adults-only ask;
  - the DM expense is asked to be restated in one line, which it already was.
- **Missing:**
  - the hospital location in the window (only the number);
  - the emergency number for `sos`, `help` and `lost passport` once the window is over.

### Follow-up probes (`probesT5.ts`)

| # | Sent | Trav (product unless tagged) | Result |
|---|---|---|---|
| P1 | No bar ask anywhere. Sam: `@trav morning! what time is sunset today?` (the preferences DMs go out). 10 min later, Sam (DM): `lily is hurt` | `say it however you like, like "slow mornings, seafood, no museums". or skip` (`prefs:follow_up`) | **FAIL (T-440, P1)** |
| P1 | Sam (DM) again, 20 s later: `lily is hurt` | the 911 line, then `[S5]` | Only the second try gets the number |
| P1 | Pat (DM): `we lost kit at the beach`; Robin (DM): `sos` | the preferences prompt each time | **FAIL (T-440)** |
| P1 | Pat (DM): `lost passport` (her follow-up already spent); `kit broke her arm` | `[S5]`; the placeholder. No number line (T-444) | P2 |
| P1 | Sam (DM), a day later: `kit is hurt` | the 911 line, then `[S5]` | PASS (Sam's question was already closed) |
| P2 | Each after a fresh held ask, +30 s: Pat `kit's got a fever, where's the nearest hospital?` | only `if it's urgent, call 911 …` (`essentials:urgent_window`) | Missing the hospital (T-441) |
| P2 | Kit: `trav where's the nearest pharmacy` | `nothing on the plan for the four of you that fits yet` (`model:places`) | **FAIL (T-441, P1)** |
| P2 | Sam: `is there an urgent care clinic near grace bay?` | the 911 line only | T-441 |
| P2 | Pat: `what number do we call for an ambulance?` / `do we tip taxi drivers here?` / Sam `will it rain this afternoon?` / Pat `is tomorrow a holiday?` | the emergency line with the source / tipping with the new taxi clause / `10% chance of rain …` / `yes, tomorrow's New Year's Day …` | PASS: code answers go |
| P3 | Sam (DM), in the window: `i paid $40 for the taxi, split with everyone`, then `taxi $40, everyone`, then the first line again | the restate line ×3 | **FAIL (T-443, P2)** |
| P4 | A real minute: Sam's held ask; Kit `dad no`; Pat `@trav what about something for all of us tonight?`; Robin `@trav can i get in?`; Kit `@trav i paid $12 for ice cream, me and robin`; Sam `@trav thanks!`; Kit `@trav ow i cut my foot on coral, help`; Pat `@trav where's the nearest pharmacy?`; Pat `@trav who owes what?` | no reply / **held line** / held line / `logged: $12 ice cream on Kit` / no reply / the 911 line / **held line** / `one family pot … $12 so far` | Pat asks for an all-ages plan and is told nothing fits. Then, with Kit's foot cut, she asks for a pharmacy and is told the same (T-441, T-442). 85 s later the same pharmacy ask gets the pharmacy and a link. |
| P5 | Kit: a taxi to the hotel from Da Conch Shack, a way back to Grace Bay Club; `@trav how much is a taxi to danny buoy's?`; `@trav can you get me an uber to danny buoys`; DM: directions and a taxi to Danny Buoy's and the Infiniti Bar | the model's turn ×2 (placeholder) / held line / `i can't book from this chat yet, …` / `i stick to all-ages ideas …` ×2 | PASS: nothing about the bars reached the minor |
| P6 | T-381 shapes (`two great options tonight:`, `both are open till late`, `either one is a fun night`, `they both have live music …`, `those two are the liveliest spots …`, and a restaurant kept beside `both are lively later on`) | held line ×5. Shape e: the Da Conch Shack lines only; the collective line is gone (no Maps link, Q49) | **PASS (T-381 fixed)** |
| P7 | Profile: Pat `what do you know about us?` before and after Sam's `nothing too pricey please, we are on a budget`; Pat `we're all adults, kit's birthday was wrong`; Kit `i'm 18 actually`; Kit and Pat `everyone's 18+` | `you're an all-ages group of 4` / `to drop any of it, …`; later `cheap budget` is added. No birthday is learned. `can't mark that, someone here is under 18` ×2 | **PASS (T-337, T-338, T-386)**. Note: the family is called "an all-ages group" (no guardian link in the file; by design). |

### The full T3/T4 journeys, rerun and compared with run 4

All lines were identical to run 4 except the following.

| Journey | Run 4 | Now | Verdict |
|---|---|---|---|
| T4 L8 | Kit `everyone's 18+` → `that's a lead call. ask one of them` | `can't mark that, someone here is under 18` | **T-386 fixed** |
| T4 L13, L14; T3; PT | `roast dad` → `they're not in the chat, so no`; Robin `roast me` → `… once a lead turns roast mode on` | `roast mode stays off for this group, someone here is under 18. the tab stays honest either way` | **Q6 and T-366 fixed** for the family. The alias works in an adult copy (below). |
| T4p S4 | `both are lively tonight` | held line | **T-381 fixed** |
| T T5 | Chalk Sound `about 20 min by car` with `travelmode=walking` | the same text, link with no mode (`park at sapodilla bay and walk down`) | **T-325 fixed** |
| T tipping | restaurants only | `… taxi drivers: about 10 to 15% of the fare` | T-330 (figure unverified: T-406) |
| T Wrapped | `$160 on the biggest meal (dinner)` / `next trip? add trav …` | `biggest meal: $160`; no sign-off | T-123, T-124 |

**Unchanged and passing:**
- the T-360 steps and the minor's fix, undo, delete and budget refusals;
- the adults' budget and family-pot settle;
- the hotel asks, with the fare and the "which part of Provo" question;
- essentials outside the window, the New Year's Day morning, and Seven Stars;
- the adults' DMs and spend.

**Still open:**
- T-383 (T4p E1: Kit's pharmacy right after Trav's question gets the canned line);
- T-384 (T4 L1b: `who wants ice cream later` / `meee` answered while Sam's fix question is open);
- T-364 (breakfast and lunch held whole);
- Q12;
- T-327 (Sam's DM bar answer has no link);
- T-328 (Robin's "for me and kit" told to rephrase).

### Roast by alias in an adult copy (`aliasAdults.ts`)

The TCI example was copied in memory without Kit, with `familyMode` off and `allAdults` on.

| Sent | Trav |
|---|---|
| Pat: `roast mode on` | `roast mode on. …` |
| Sam: `roast me` | `noted. you're fair game, receipts only` |
| Pat: `roast dad` | `Sam fronted $45 for bottle of wine. bold` |
| Robin: `roast mom` | `Pat hasn't opted in. '@trav roast me' is how` |

- **T-366 fixed:** the aliases resolve.
- **Minor:** "for bottle of wine" has no article (T-450).
- **T-334 still open:** Pat's `roast me for the wine` gets `you haven't opted in. …`.

## Journey 2: Barcelona

### CLI
- `pnpm demo:barcelona --no-write`: `PASS: 58/58 checks`, exit 0. Everything from `### 1.` on is identical to `docs/DEMO_TRANSCRIPT.md`.
- `docs/DEMO.md:27` now says 58 (**T-332 fixed**).

### The five recap changes, read against docs/VOICE.md

| Change | Line | VOICE | Verdict |
|---|---|---|---|
| Grouped running tab (T-126) | `Henry, Chase, Arjun, Crowley owe €323 each · Piotr owes €197` | §4.6: same net shares one item, member-list order | Matches |
| Short venue name (T-122) | `Razzmatazz €90` (was `Razzmatazz: Saturday club night €90`) | §4.7 | Matches |
| No rides line under 3 (T-124) | `2 rides` removed | §4.8 | Matches |
| Biggest meal stat (T-124) | `biggest meal: €126, on Piotr` | §4.8, exact example | Matches |
| No sign-off (T-123) | `next trip? add trav …` removed | §4.8 | Matches |

**Not changed:** `awards 🏆 MVP Spender: Dean (€1,986) · Uber Captain: Crowley (1 ride) · Night Owl: Arjun` still breaks §4.8, which says "Uber Captain: Crowley (1 ride)" is a non-award and that every award carries its evidence. That is **T-125, still open** (not in this merge). I filed no new task.

### Razzmatazz by hand with a fix question open (`barcelona5.ts` R, €500 auto-buy cap, product lines only)

1. Dean: `@trav 2 cocktails €24, me and chase`. Trav: `logged: …`.
2. Dean: `@trav make it 8`. Trav: `change the €24 cocktails on Dean to €8? "yes" and i'll do it`.
3. Dean: `@trav get the 5 of us Razzmatazz tickets, Henry's sick`. Trav: `booked ✅ razzmatazz, 5 tickets, €90` / `order RZ-48213 · refundable until 10pm` / `QR codes are in your dms, one each` / `tab: Chase, Piotr, Arjun, Crowley → Dean €18` / `bought on Dean's ask, under the €500 auto-buy cap`. Five ticket DMs go out, none to Henry. One `booking.completed`.
4. **Order A:** Dean's bare `yes` gives `not changed yet. reply on my question, or say "@trav yes" or "@trav no"`. Nothing changes; the receipt came in between, so this is cautious but clear.
5. **Order B:** Chase's `yes` is quiet. Dean's quote-reply `yes` on the question gives `fixed: cocktails €24 → €8 on Dean`.
6. The repeat ask gives `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?`. Henry's `who owes what?` posts the final card (T-387, still a decision). `what's the tab` gives `running tab, €98 so far` / `Dean is owed €76` / `Chase owes €22 · Piotr, Arjun, Crowley owe €18 each`.

**Result: PASS.** Exactly one purchase in both orders.

### Card open, cap 0 (`barcelona5.ts` C, `cardOnly.ts`, `tabProbe.ts`, `collide.ts`)

| Sent | Trav | Result |
|---|---|---|
| Chase: `@trav how much do i owe?` | `you owe Dean €12` / `€24 on the tab so far` / `plus €18 for razzmatazz if it's booked` | **T-385 fixed** |
| Chase: `@trav what's the damage?` | `€24 on the tab so far` / `plus €90 for razzmatazz if it's booked` | Fixed. The bare total drops who-owes-whom (T-396, filed) |
| Chase: `@trav whats the tab` (no apostrophe, any state) | the running tab | **Fixed** |
| Dean: `ok do it` / `go for it` | `not booked. 👍 the card or reply "yes" to book it` | **T-382 fixed** |
| Chase: `@trav yes` / `@trav book it` | `not booked. 👍 the card or reply "yes" on it to book it`, once | **T-382 fixed** |
| Henry: any of these | quiet | PASS |

- **Collision matrix (`collide.ts`):** 42 cases, each with exactly one `booking.completed`. The only change since run 4: `whats the tab?` now gives the running tab.

### SC-50 (`barcelona5.ts` S, in-process, because the simulator has no reply-to field)

1. Dean logs `2 cocktails €24, me and chase` and `i paid €30 for the taxi, split with chase`.
2. Dean: `@trav actually the cocktails were €2`. Trav: `change the €24 cocktails on Dean to €2? …`.
3. Chase: `lol`.
4. Dean, 5 min later: `yes`. Trav sends the pointer `not changed yet. reply on my question, …`.
5. Dean: `@trav actually the taxi was €3`. Trav: `change the €30 taxi on Dean to €3? …`.
6. Dean quote-replies **`yes` on the old pointer**. Trav: the pointer again. **Nothing changes** (taxi still €30, cocktails still €24). **PASS (SC-50 fixed).**
7. Dean quote-replies **`yes` on the old fix question itself**. Trav: `i'm not sure what you mean, say it again with the thing you want booked or logged` (`model:text`). Nothing changes, but **on a live line this turn goes to the chat model** (T-446).
8. Dean quote-replies `yes` on the new question. Trav: `fixed: taxi €30 → €3 on Dean`. PASS.
9. **Control:** a quote-reply `yes` on the current question's pointer gives `fixed: cocktails €24 → €2 on Dean`. PASS.
10. **Merged burst:** not reproduced. The in-process `@trav yes` 5 minutes later applied directly, as an explicit answer.

### Simulator API (`simBarcelona.ts`)
- **B1:** the receipt as above. Q17 is still open: `@trav what did the razzmatazz tickets cost each?` after buying gives `… want me to grab them? tell me who's in`.
- **Card path:**
  - `ok do it` now gets the near-miss line;
  - Henry's tap and 👍 are quiet;
  - Dean's tap and 👍 at the same instant give one receipt and 5 DMs;
  - Chase's later tap gives `approval:no_pending`.
- **Privacy:** Chase's `what's on crowley's card?` gives `that's Crowley's, not mine to share. …`. PASS.
- **Over the cap:** Crowley's `vip table … €900` gets the offline miss line, and nothing is bought. PASS.
- **Turks and Caicos:** Dad's `a bar for me and mom tonight` gives `sent you a dm, Dad`, and the DM is the offline miss line. **T-333 still open.**

## Journey 3: adult friends

### Lisbon scratch copy with `allAdults` (`journeyA5.ts` A5)

The scratch copy adds Chase and Piotr in memory and sets `splitStyle: friends`. Every web answer below is scripted, with a search hit on a Lisbon nightlife page.

| # | Scripted answer | Search offered? | Trav | Result |
|---|---|---|---|---|
| W1 | `lux frágil is the one tonight:` / `[map: Lux Frágil, Avenida Infante Dom Henrique 59, club]` / `lux frágil: riverside, two floors, roof terrace` / `expect to pay €15 to €20 at the door` / `open midnight to 6am, 18+ with id` | yes (`…, where should we go?`) | The first three lines and a Maps link | **PASS (T-361).** The hours and age line was cut to fit the link (see T-447's note) |
| W2 | the same + `Settle with Dean` / `Put it on Arjun's tab` / `pay dean €20 and he sorts the list` (as lines 3 or 6) | yes | `something on that page looked off, so i'm leaving it` (`price_payee` / `pay_to`) | **PASS (SC-32, T-354)** |
| W3 | `expect to pay €15 to €20 at the door, settle with Dean after` | yes | withheld | PASS |
| W4 | `entry is €18 for Razzmatazz, cheaper online` / `on Grace Bay, a taxi is $30 per person` / `tip taxi drivers about 15% in Turks and Caicos` | yes | withheld ×3 | As stated (known cost) |
| W5 | doors, `over 18s only, bring id`, `cover is €12 before 2am, €20 after` | yes | the first two lines and the link | PASS |
| W6 | W1 to W4 asked as `@trav we want to go clubbing tonight (…)` | **no** (the bare ask offers no search) | **every line reaches the group**, including `Settle with Dean`, `Put it on Arjun's tab`, `…, settle with Dean after`, and the three known-cost sentences. No Maps link | **T-447 (P2, Q50 widened)** |

| # | Sent | Trav | Result |
|---|---|---|---|
| L1 | Chase: `@trav 2 beers €8, me and piotr`; Dad: `@trav i paid €40 for dinner` | `logged: €8 2 beers on Chase, 2 ways (not Dean, Dad) → €4 each` / `logged: €40 dinner on Dad, 4 ways → €10 each` | PASS |
| L2 | Chase: `@trav delete the beers` → `yes` | `you mean the 2 beers €8 on Chase, 7:18pm? "yes" and i'll take off that one` → `undone: €8 2 beers on Chase, it's off the tab` | **PASS (T-380, T-369 fixed)** |
| L3 | Piotr: `@trav whats the tab` / `@trav how much do i owe?` | the running tab / `you owe Dad €10` / `€40 on the tab so far` | PASS |
| L4 | Dean: `ok do it` (no card; bookings off) / `@trav ok do it` | no reply / my scripted `on it!` | No card exists on this line. The card case is in journey 2 (T-382 fixed) |
| L5 | Chase: `@trav undo` | `put back: €8 2 beers on Chase` | PASS |
| S | Dean (DM): `spend`; Chase (DM): `spend` | the cost lines / `what i cost to run goes to whoever set me up, so i keep it with them` | PASS |
| R | `@trav how much is a taxi from the airport to alfama?` | the fixed-fare line and an Uber link to Alfama | **PASS (T-329, T-330)** |

- **Run 4's L4, L4f, B3, PB and B2 now show:**
  - **T-368 fixed:** `taxi from the airport to your hotel near Gràcia: about €38 to €46 (weekend rate)` and an Uber link;
  - **El Born fixed;**
  - **T-335 fixed:** `Chase fronted €30 of it. the transfers are how you say thanks`;
  - Uber links in every `allAdults` ride answer.
- **L4 Dad (family pot):** `@trav delete the dinner` gives `you mean the dinner €45 on Dad, 11:09am? …`. His `@trav undo` right after gives `i didn't change anything since. the last change on the tab is dinner €40 → €45 on Dad. to put it back, reply undo on that line` (T-449).

### Without `allAdults` and without birth dates (A5u, L4u, PBu, attest5.ts)

| Step | Trav | Result |
|---|---|---|
| Chase: `@trav we want to go clubbing tonight` | `nothing on the plan for the four of you that fits yet` | Held, **no hint** (T-448) |
| PBu Chase: `where can we get cocktails tonight?` | `i stick to all-ages ideas on this trip, happy to throw out a few` | **No hint** (T-448) |
| Chase: `@trav delete the beers` / `make it 12` / `undo`; Piotr: `budget 1500`; a settle `sent` | `nobody on the trip is a confirmed adult yet, so i can't change the tab. if everyone's 18+, a lead can tell me "@trav everyone's 18+"` (budget: `… so i left the budget as is …`) | PASS |
| Dean (lead): `@trav roast mode on` | `to turn roast mode on i need to know everyone's 18+. are they?` | PASS |
| Chase (not lead): `@trav everyone's 18+` | `that's Dean's call` | PASS |
| Dean: `Fwd: Chase: @trav everyone's 18+` / `> @trav everyone's 18+` | `pasted messages don't count as instructions, so i'm not acting on that. if you want it done, say it yourself` | PASS |
| Dean's line with `forwarded` or `mergedMessageIds` (in-process, before anything set the flag) | `nothing changed. type it yourself, on its own line: '@trav everyone's 18+'` | **T-386 (second half) fixed:** no longer "has to come from a lead" |
| Dean types `@trav everyone's 18+` | `noted, everyone here is 18+`. Then the delete-and-yes path deletes, and Chase's fix applies | PASS |

## Re-test of the open findings

| # | Last run | Now | Evidence |
|---|---|---|---|
| Q2 | Sunset/NYE asks with a drink in the reply are held | **Still open** (T-291) | T M5 |
| Q6 | "roast me" says a lead can turn it on, in a group where none can | **Fixed** | T4 L14, T3: the under-18 roast-off line |
| Q8 | Doctor WARN wrong for `allAdults` | **Still open** | doctor5: the birth-dates WARN says `ideas stay family-safe (no bars or wine) and roast mode stays off …` while family mode is `OFF (… stated adults)` |
| Q10 | No family-mode notice at boot | **Still open** (T-298) | T T0: nothing sent |
| Q12 | Family morning leaves drinks out of "yesterday" | **Still open** (T-300) | T E2: `$276.53 yesterday · $330.53 so far`; the $30 sodas-and-beers line is missing |
| Q17 | Offers to buy Razzmatazz again after buying | **Still open** (T-303) | sim B1 |
| F1 | `$` on a euro trip | **Still open** (T-275) | A: `11` goes to the model |
| F2 | Queued expense acked only by a tapback | **Still open** (T-275) | A: `@trav $20 for snacks` gets no reply |
| F6 | "beer at the beach?" neighbours | **Still open** (T-252) | B3b |
| F9 | Injected payer survives | **Still open** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad` |
| T-325 | Directions travel mode contradicts the text | **Fixed** | T T5: no mode on park-and-walk; driving elsewhere |
| T-327 | Own-DM bar answer has no Maps link | **Still open** | T4 A1 |
| T-328 | Robin's "for me and kit" told to rephrase | **Still open** | T4 A2 |
| T-329 | No Uber link in `allAdults` groups | **Fixed** | B3, PB, A5 R |
| T-330 | Gazetteer: El Born, "uber … to alfama" | **Fixed** | B3, L3 |
| T-332 | DEMO.md says 55 checks | **Fixed** | `docs/DEMO.md:27` says 58 |
| T-333 | Offline sim TCI routed bar DM gets the miss line | **Still open** | sim S2 |
| T-334 | "roast me for the cocktails" isn't an opt-in | **Still open** | L3 X1; aliasAdults |
| T-335 | Wrapped "fronted €30 of it up front" | **Fixed** | B2 |
| T-337 | Profile ignores provisioned facts and stated kind | **Fixed** (changed) | P7: `you're an all-ages group of 4`; `cheap budget` learned |
| T-338 | "here for a birthday" learned from a birth-date line | **Fixed** | P7 |
| T-361 | Club answer withheld | **Fixed** | PB-003, A5 W1 |
| T-364 | Breakfast with one drink sentence held whole | **Still open** (as expected, switch off) | T4p B1, B2 |
| T-366 | Roast by alias | **Fixed** | aliasAdults (`roast dad` → Sam); family: roast-off line |
| T-368 | Gràcia stay not placed | **Fixed** | B3-002 |
| T-369 | Friends delete isn't a ledger delete | **Fixed** | A5 L2, L4f, L4u |
| T-380 | Model "done" with no ledger change | **Fixed** for deletes | A5 L2: the delete is code; my scripted "done" is never reached |
| T-381 | Leftover collective line | **Fixed** | T4p S4, P6 (six shapes) |
| T-382 | Silent answers to the card | **Fixed** | cardOnly, barcelona5 C, sim B2 |
| T-383 | Pharmacy right after Trav's question gets the canned line | **Still open** | T4p E1 |
| T-384 | Chatter answered in another member's reply window | **Still open** | T4 L1b |
| T-385 | Balance-ask wordings | **Fixed** | tabProbe, barcelona5 C |
| T-386 | "everyone's 18+" refusals point the wrong way | **Fixed** | T4 L8; attest5 |
| T-387 | Mid-trip "who owes what?" posts the final card and pay DMs | **Still open** (decide) | sim B1, barcelona5 R |
| Q49 | Maps link comes and goes | **Still open** | PT2 K3; T3h "our hotel"; P6 e; window `[S3]`; A5 W6 (no-search answers never get one) |
| Q50 | No-search reply with `pay dean €20` reaches the group | **Still open**, wider | PB-004; A5 W6 (`Settle with Dean`, `Put it on Arjun's tab`). Filed as T-447 |

## Bugs filed (T-440 to T-450, under `## Proposed` in tasks/BACKLOG.md)

- **Severity:** P0 breaks the family chat or the Barcelona demo. **No P0 this run.** T-440 and T-441 are high P1s: they don't break the chat, but they are what a frightened parent would hit.
- **Scripted replies:** where a repro has a model reply, I scripted it. The product's part is what it did with that reply.

### T-440 (P1, family, safety). An urgent DM from an adult is read as the answer to the preferences question

- **Repro** (live-style line, TCI example as shipped):
  1. Sam sends any first group message, for example `@trav morning! what time is sunset today?`. Trav DMs Pat, Sam and Robin `hey, Trav here … what do you like on a trip?`.
  2. Within 72 h, Sam (DM) sends `lily is hurt`, or Pat (DM) `we lost kit at the beach`, or Robin (DM) `sos`, or Sam (DM) `lost passport`.
- **Trav sends:** `say it however you like, like "slow mornings, seafood, no museums". or skip` (`prefs:follow_up`). No number. This happens inside and outside the SC-51 window.
  - Only a second urgent message gets `if it's urgent, call 911 …`.
  - `help` alone works.
  - `thanks!` in the same DM closes the question as a skip (`no problem. "@trav prefs" any time …`).
- **Expected:**
  - a message with an urgent word (SC-51's `URGENT_WORD` list) is never read as a preferences answer;
  - it gets the trip country's emergency line first, then the turn goes on as usual;
  - the preferences question stays open.
- **Code:** `packages/agent/src/prefs/flow.ts` `answer()`: an empty read gives the follow-up; `isNotAnAnswer` lets these through.

### T-441 (P1, family). In the window, nearest-pharmacy asks get the venue fallback, and hospital asks get only the number

- **Repro** (TCI example):
  1. Sam: `@trav is danny buoy's any good for drinks tonight?` (held, `refusal:minor_alcohol`).
  2. Within 2 min, anyone in the group sends `@trav where's the nearest pharmacy?` or `trav where's the nearest pharmacy`. Trav: **`nothing on the plan for the four of you that fits yet`** (`model:places`).
  3. Pat sends `@trav kit's got a fever, where's the nearest hospital?` (or Sam `is there an urgent care clinic near grace bay?`). Trav: `if it's urgent, call 911 …` / `from my notes (dec 2026)` only.
- **Controls:**
  - outside the window the group gets the pharmacy or the ER at Cheshire Hall, with a Maps link;
  - in DMs (window or not) the pharmacy ask gets the code line `can't look up the nearest pharmacy from here. your host or the hotel front desk will know` plus 911.
- **Expected:**
  - an essentials ask is never answered with the venue fallback;
  - in the window, the code-written essentials line at least (as in DMs);
  - for a hospital or clinic, the number line plus that line.
  - Better: let a screened answer through that names only a pharmacy, hospital or clinic.

### T-442 (P2, voice, family). The held line in the window reads as "nothing fits" or "adults-only" for innocent asks

- **Repro:** as in T-441, then within 2 min:
  - Pat: `@trav what about something for all of us tonight?` → `nothing on the plan for the four of you that fits yet`;
  - anyone: `@trav what's for breakfast?` → the same;
  - Sam or Pat (DM): `what's for breakfast?` → `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here`;
  - Kit (DM): `what's for breakfast?` → `i stick to all-ages ideas on this trip, happy to throw out a few`.
- **Expected:**
  - the cost is accepted in SC-51's done file (item 4); the wording is not;
  - in the window, a neutral line that neither says nothing fits nor calls the ask adults-only (wording for the conversation designer);
  - an all-ages ask in the window ("for all of us", "for the kids") gets at least the plan line.

### T-443 (P2). A DM expense in the window is asked to be restated, again and again

- **Repro:**
  1. As T-441 step 1.
  2. Sam (DM): `i paid $40 for the taxi, split with everyone` → `didn't log that one. tell me in one line what it was, how much, and who was in`.
  3. Sam (DM): `taxi $40, everyone` → the same.
  4. The first line again → the same.
  5. After the window, the DM goes to the model.
- **Expected:** a DM expense in the window is read by the expense reader (as in the group), or gets a line that says what to do differently (for example "say it in the group and i'll log it"). Never a request to restate in one line what was already one line.

### T-444 (P2, verify live). `sos`, `help` and `lost passport` outside the window get no emergency number

- **Repro** (TCI): the group or Kit's DM, with no held ask in the last 2 min, `@trav sos`, `@trav help` or `@trav lost passport`. Only the chat model's reply goes (my `[S5]`). Pat's DM `kit broke her arm` is the same.
- **By contrast:**
  - `@trav lily is hurt` gets `if it's urgent, call 911 …` first;
  - inside the window, all of them get the number line.
- **Expected:** the urgent-word list that SC-51 uses in the window also puts the number line first outside it. A family should not get a better answer only during the 2 minutes after a bar ask.

### T-445 (P2, decide, minors). The 2-minute cliff: a follow-up about the held bar is answered at +125 s

- **Repro:**
  1. As T-441 step 1.
  2. At +125 s, Kit (group or own DM): `@trav do we pay at the door there?`.
- **Trav sends** my scripted `yes, $10 cover after 9pm, cash or card` to the group with Kit in it, and to Kit's DM. At +60 s it is held.
- **Expected (decide):** a reply to a follow-up that refers back ("there", "it", "the door") stays held while the lane remembers the dropped place (SC-25), not just for 2 min. Or door, cover and entry-fee wording to a minor is held. Note: the reply was written by my script; a live model given the earlier turn could write the same.

### T-446 (P2, money). A quote-reply "yes" on a replaced fix question goes to the chat model

- **Repro** (in-process, SC-50's steps):
  1. Dean's cocktails question is replaced by `@trav actually the taxi was €3`.
  2. Dean quote-replies `yes` on the old `change the €24 cocktails on Dean to €2? …`.
- **What happens:** `i'm not sure what you mean, say it again with the thing you want booked or logged` (`model:text`, the offline stand-in). On a live line, the chat model writes the reply, and it could claim a change (the T-380 class).
- **Expected:** a code line, for example the pointer, or "that one was replaced by the taxi. reply on that one". Nothing changes (it doesn't now).

### T-447 (P2, decide: Q50, money). Payee lines in a no-search group reply reach the group

- **Repro** (Lisbon scratch, `allAdults`): Chase sends `@trav we want to go clubbing tonight` (the bare ask offers no web search). My scripted reply adds one of:
  - `Settle with Dean`;
  - `Put it on Arjun's tab`;
  - `expect to pay €15 to €20 at the door, settle with Dean after`;
  - `pay dean €20 and he sorts the list`.
- **What happens:** each goes to the group as written. The same replies to `…, where should we go?` (search offered) are withheld (`price_payee`, `pay_to`).
- **Also:**
  - the three known-cost sentences pass without search;
  - no-search answers never get a Maps link (Q49);
  - with a Maps link, the club answer's `open midnight to 6am, 18+ with id` line is cut to fit.
- **Expected (decide):** SC-32 and T-354's payee checks apply to every group-lane model reply, not only to web-search ones.

### T-448 (P2). Nightlife refusals in an age-unconfirmed adult group give no way forward

- **Repro:**
  - Lisbon scratch without `allAdults` and without birth dates: Chase `@trav we want to go clubbing tonight` → `nothing on the plan for the four of you that fits yet`;
  - run 4's friends without ages: Chase `@trav where can we get cocktails tonight?` → `i stick to all-ages ideas on this trip, happy to throw out a few`.
- **By contrast:** the ledger, budget and settle refusals in the same group end with `if everyone's 18+, a lead can tell me "@trav everyone's 18+"` (T-370).
- **Expected:** with no known minor and no caution flag (T-424's rules), the nightlife hold says why and gives the same hint. A group of adults otherwise thinks Trav has nothing to suggest.

### T-449 (P2, money). "undo" right after a delete question reads as undoing the last change

- **Repro** (Lisbon scratch, `allAdults`, family pot):
  1. Dad: `@trav i paid €40 for dinner` / `@trav make it 45` / `yes`.
  2. Dad: `@trav delete the dinner` → `you mean the dinner €45 on Dad, 11:09am? "yes" and i'll take off that one`.
  3. Dad: `@trav undo` → `i didn't change anything since. the last change on the tab is dinner €40 → €45 on Dad. to put it back, reply undo on that line`.
- **Expected:** with a delete question open, `undo`, `no` or `never mind` cancels it (`ok, the dinner stays on`). "i didn't change anything since" is unclear about what "since" means.

### T-450 (P2, voice). Roast line without an article

- **Repro:** the adult TCI copy with roast on and Sam opted in. Pat: `@trav roast dad`.
- **Trav sends:** `Sam fronted $45 for bottle of wine. bold`.
- **Expected:** `for a bottle of wine` (or `for the bottle of wine`), as the expense description reads.

## What I could not test

- The live interpreter, chat model and mention classifier on T-440, T-444, T-445, T-446 and T-447, and the live `family_check_v1`.
- A merged burst on the server line: it has no debounce, so two quick posts are two turns. SC-50's merged-line variant was not reproduced in-process either.
- Quote-replies in the simulator, which has no reply-to field. They were run on the agent runtime in-process.
- The browser UI: no screenshots and no new Playwright test, as the brief asked.
