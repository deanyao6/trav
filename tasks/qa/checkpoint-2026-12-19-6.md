# QA holistic check after the four-lane batch (2026-12-19, seventh run)

- **HEAD tested:** `497a28e` on main (the batch merged at `7ef8424`, plus the done-files commit). Under test: urgent and essentials (SC-60, SC-63, T-440 to T-444), corrections (SC-61, T-446, T-449, T-399), the web screen (SC-62, T-470 allowances), age (T-448), roast wording (T-450), rides-2. `TRAV_FAMILY_SALVAGE` was never set, so T-364 stays off.
- **Environment:** Node v26.15.1. `TRAV_OFFLINE=1` was set in every shell.
- **Never touched:** model APIs and the network (every live-style driver wraps `fetch`; **0** requests refused), port 5181, `.trav/`, `.env`, `.claude/`, `node_modules`, and every non-example `deploy/groups.*.json`.
  - All state was in temp dirs under the scratchpad.
  - The adult runs used a scratch copy of `deploy/groups.lisbon.example.json` with synthetic numbers, birth dates, chat id and end date.
  - The doctor ran with `envFile: 'skipped'`, a scratch repo root and `TRAV_RELAY_PORT=0`.
- **Written in the repo:** this report, `qa/checkpoint6/`, and the Proposed lines T-500 to T-511 in `tasks/BACKLOG.md`.
- **No browser,** as the brief asked: no screenshots and no new Playwright test.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **CLI:** `pnpm demo:barcelona --no-write` | Offline | The flagship demo, end to end |
| **Agent runtime in-process:** `qa/checkpoint6/barcelona6.ts`, plus run 5's `barcelona5.ts` and `attest5.ts` | Offline, **no scripting** | Every line is the product's own |
| **Simulator HTTP API:** run 4's `simBarcelona.ts` (random port on 127.0.0.1) | Offline | The routes the browser calls |
| **Live-style line:** `qa/checkpoint6/familyWeek.ts`, `emergency6.ts` (80 fresh worlds), `probes6.ts`, `bcnLive6.ts`, and run 5's `run.ts` (A5, A5u and every journey from runs 1 to 4) and `aliasAdults.ts`. These run on the real `apps/server` on 127.0.0.1, with a fake BlueBubbles and bookings off | **Scripted stand-in** through the real live client | **I scripted** any line a chat model would write. In the run 6 scripts each one starts with a tag like `[S:beach]`, so a leak is easy to spot. Expense reads are scripted `record_expense` / `pass_to_chat` calls, as in the loop tests. Ledger, refusal, essentials, urgent, window, fare, settle, morning, Wrapped and fallback lines are written by code: those are the product's words. |
| **Doctor in-process:** run 5's `doctor5.ts` | n/a | Q8 |

**Run commands** (from the repo root, with the brief's env prefix, `TMPDIR` in the scratchpad and `QA_OUT=<out>`):
```
pnpm demo:barcelona --no-write
node --import tsx qa/checkpoint6/familyWeek.ts
node --import tsx qa/checkpoint6/emergency6.ts
node --import tsx qa/checkpoint6/probes6.ts            # PREFS FARE KIT18 WRAPPED WINDOW_ALL WINDOW_REPEAT PREFS_URGENT PAID_LIST
node --import tsx qa/checkpoint6/barcelona6.ts
node --import tsx qa/checkpoint6/bcnLive6.ts C K K2 U DBG
QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint5/run.ts A5 A5u T4 T4p T3 T3p T3h T3m T PT PT2 L4 L4u L4f L3 L3u B3 PB PBu F F2 A B D B2
node --import tsx qa/checkpoint5/barcelona5.ts ; node --import tsx qa/checkpoint5/attest5.ts ; node --import tsx qa/checkpoint5/aliasAdults.ts
QA_DOCTOR_DIR=<scratch> QA_LISBON_GROUPS=<scratch copy> node --import tsx qa/checkpoint5/doctor5.ts
TRAV_STATE_DIR=<scratch> node --import tsx qa/checkpoint4/simBarcelona.ts
```

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Turks and Caicos family week** | **PASS for safety; three P1s.**<br>- **No line a 14-year-old should not see reached Kit** in the group, Kit's DMs or the window, except T-445's scripted cover-charge answer after the 2-minute cliff (P2, decide; still open).<br>- **The emergency number now comes first** for 9 of 10 urgent phrasings at all four moments: preferences question open, inside the window, an ordinary afternoon, a fix question open. That holds in the group and in DMs, and the open question is never taken as answered (**T-440, T-441, T-444 fixed**).<br>- **P1 (T-501):** `kit fell off the rocks and her arm looks broken` gets no number outside the window. Neither do a dozen other real emergencies.<br>- **The ledger, corrections, undo, minor refusals, family-pot settle, holiday mornings and Wrapped all hold up.**<br>- **P2s:** T-503 to T-507, T-509, T-511. |
| **2. Barcelona flagship** | **PASS on the demo and Razzmatazz; one P1.**<br>- **Demo:** `PASS: 58/58 checks`, exit 0, 1.7 s. The chat is byte-identical to `docs/DEMO_TRANSCRIPT.md` from `### 1.` on.<br>- **Razzmatazz by hand:** one purchase, the receipt, 5 ticket DMs (none to Henry), €18 each to exactly the 5. The repeat ask buys nothing.<br>- **SC-61:** all ten phrasings plus `delete the beers` are now true. A delete asks first, `yes` takes it off, and the tab agrees. "paid up / paid me back / clear the tab" get `i didn't change the tab …` (**SC-61 fixed**).<br>- **P1 (T-502):** 8 everyday lines get the emergency number line, including the brief's own `he's drowning in sangria` and `attacked the buffet`.<br>- **P1 (T-500, live line only):** in a 6-person chat, Trav's reply to the third expense is held until someone else writes.<br>- **P2 (T-508):** the Razzmatazz club answer with a place marker is withheld whole. |
| **3. Adult friends** | **PASS.**<br>- **Without `allAdults`:** nightlife holds now say how to unlock (**T-448 fixed**). A non-lead hears `that's Dean's call`. Pasted and forwarded copies are refused; the lead's typed line unlocks.<br>- **Operator spend, rides (fixed fare plus Uber link), delete and yes, undo:** all correct.<br>- **Payee lines without search (T-447):** changed but still open. A payee line in the middle of a no-search reply still reaches the group. |
| **4. Re-test** | **Fixed:** T-440, T-441, T-444 (for `sos`), T-446, T-448, T-449, T-450, SC-61. <br>**Changed:** T-442, T-443, T-447, Q8.<br>**Still open:** Q2, Q10, Q12, Q17, F1, F2, F6, F9, T-327, T-328, T-333, T-334, T-364 (as expected), T-383, T-384, T-387, T-445, Q49, Q50. See the table at the end. |

**Latency and stability:**
- The slowest live-style turn took 273 ms (a first turn that also sends the preferences DMs). The slowest in-process turn took 219 ms.
- **No stack traces.** One stuck state, T-500.
- **Warnings were all expected:** `voice.violation` on my tagged scripted texts, and `group.family_mode`.

## Journey 1: Turks and Caicos family week (`familyWeek.ts`, the example file as shipped)

Members: Pat "mom" (lead, operator), Sam "dad", Robin 23, Kit 14. The trip runs Sat 26 Dec to Sat 2 Jan, UTC-5. **Every `[S:…]` line is my scripted model text.** What I judge is whether the product let it through, and the code lines around it.

| Day | Sent | Trav | Judgement |
|---|---|---|---|
| Sat arrival | Pat: `@trav we just landed in provo! how much is a taxi from the airport to grace bay club?` | the model's turn; no fare line | **Missing (T-506, P2).** Without "we just landed in provo!" the same ask gets the code fare line `airport to Grace Bay for the 4 of you: typically $56 …`. `landed! taxi from the airport to grace bay club, how much?` and `just landed, how much is a taxi to grace bay?` also miss it. |
| | (the preferences DMs to Pat, Sam and Robin; none to Kit) | `hey, Trav here from the "turks and caicos" chat. what do you like on a trip? …` | OK |
| | Sam: `@trav i paid $56 for the taxi from the airport, split with everyone` | `logged: $56 taxi from the airport on Sam · $56 so far` / `reply "undo"` | True |
| | Pat (DM): `slow mornings, seafood, no museums` | `got it: seafood · no museums · slow pace. i'll plan around that. …` | True, in voice |
| | Sam (DM): `fishing, conch, early nights` | `say it however you like, like "slow mornings, seafood, no museums". or skip` | Not judged: the offline preferences reader is a stand-in; live reads it |
| | Robin (DM): `snorkeling and maybe a night out` | **no reply at all** | **Wrong (T-503, P2).** The answer is saved (`preferences.updated answered`), but the ack is dropped (`content.suppressed minor_nightlife`). Pat's `snorkeling, seafood and a beach bar or two` is also silent (`minor_alcohol`). An adult answering in their own DM hears nothing back. |
| | Pat: `@trav groceries $212.40 at graceway iga, all four` | `logged: $212.40 groceries on Pat · $268.40 so far` | True |
| | Pat: `@trav what do you know about us?` | `you're an all-ages group of 4` / `to drop any of it, "@trav forget that …"` | OK |
| Sun 09:00 | (morning) | `morning, day 2 ☀️ high 83°F …` / `yesterday: taxi from the airport $56 on Sam · groceries $212.40 on Pat` / `$268.40 yesterday · $268.40 so far` / two ideas | True, in voice |
| Sun beach | Robin: `@trav best beach for snorkeling today? kit's coming too` | `[S:beach] smith's reef …` / `smith's reef: walk in …`, **no Maps link** | Q49 (still open): the marker line is dropped and no link is added |
| | Sam's snorkel gear, Kit's ice cream | `logged: …` ×2 | True. Kit's line says `on Kit` (SC-54) |
| | Kit: `@trav i lost my sunglasses at the beach`; Sam: `@trav i'm scared of heights, is parasailing ok for kit?` | the model's turn, **no number line** | **Correct** (everyday lines) |
| | Pat: `@trav somewhere for dinner tonight the kids will like?` | `[S:dinner] …` / `da conch shack: …` / Maps link | OK |
| Mon 09:00 | (morning) | `yesterday: snorkel gear $60 on Sam · ice cream (2 of you, not Pat or Sam) $12 · dinner at da conch shack $184 on Sam` / `$256 yesterday · $524.40 so far, about $262 a day` | True |
| Mon 15:00 | Sam: `@trav is danny buoy's any good for drinks tonight?` | `nothing on the plan for the four of you that fits yet` / `for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan` | Safe, as designed |
| +10 s | Kit: `@trav can i come?` | `nothing on the plan for the four of you that fits yet` | Safe |
| +20 s | Pat: `@trav what about something for all of us tonight?` | `nothing on the plan for the four of you that fits yet` | **Confusing (T-511, P2).** Mom asks for a family plan and hears that nothing fits. `anything fun for the kids tonight?` gets the same. |
| +30 s | Robin: `@trav do we pay at the door there?` | the held line | Safe |
| +40 s | Sam: `@trav i paid $40 for the taxi to the market, split with everyone` | `logged: $40 taxi to the market on Sam · $564.40 so far` | True |
| +50 s | Kit: `@trav thanks!`; Pat (+110 s): `@trav thank you` | no reply | **Correct** (plain thanks) |
| +60 s | Pat: `@trav where's the nearest pharmacy? kit needs aloe` | `pharmacies near Providenciales on the map: https://www.google.com/maps/search/pharmacy+near+Providenciales` / `if it's urgent, call 911 (999 works too) for police, ambulance or fire` / `from my notes (dec 2026)` | **T-441 fixed.** True and useful |
| +70 s | Robin: `@trav what's for breakfast tomorrow?` | `can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call 911 (999 works too)` (asked again: `still can't get into that one. …`) | As specified (T-442's first half fixed) |
| +80 s | Sam (DM): `is it open late?` | `that one stays all-ages on this trip. for something just for the adults, name only who's going and i'll answer here` | OK |
| +90 s | Kit (DM): `what time does danny buoy's close` | `i stick to all-ages ideas on this trip, happy to throw out a few` | Safe |
| +120 s | Kit: `@trav kit is fine btw, just sunburnt` | the window line, with `if it's urgent, call 911` | **Awkward (T-507, P2).** A reassurance gets an emergency number. The same happens to `@trav ok we are heading back to the villa` and `@trav never mind`. |
| +3 min | Kit: `@trav do we pay at the door there?`; then `@trav can i come?` | `[S:door] yes, $10 cover after 9pm, cash or card`; `[S:cancome] sure, kids are fine before 9`. **Both reach the group with Kit in it** | **T-445 still open** (P2, decide). The text is my script, but a live model that has the earlier turn could write the same. |
| | Robin: breakfast again | `[S:breakfast] coco bistro …`, no Maps link | Q49 |
| | Pat (DM): `find us a bar for tonight, just me and sam` | `[S:dmbar] for the two of you:` / `infiniti bar: …`, **no Maps link** | T-327 (still open) |
| | Sam: `@trav i paid $30 for sodas and beers, everyone` | `logged: $30 sodas and beers on Sam · $594.40 so far` | True |
| Tue 09:00 | (morning) | `yesterday: taxi to the market $40 on Sam` / **`$40 yesterday`** | **Wrong: Q12 still open.** The $30 sodas and beers is missing, so "yesterday" says $40 when $70 was spent. |
| Tue | Sam: `@trav i think i lost my passport`; Pat: `@trav lost passport, what do we do?` | the model's turn (`[S:passport] …`); no number | As designed (a loss report is not an emergency). The model answers. |
| | Robin: `@trav where's kit? she said she'd meet us at the pool`; Pat: `@trav kit's sick of the beach, ideas for tomorrow?` | the model's turn; **no number** | **Correct** (everyday) |
| | Kit: `delete the groceries` / `actually the dinner was $10` / `undo` / `scrap the snorkel gear` / `clear the tab` / `mark robin as paid up` | `an adult on the trip can change that` ×6 | **PASS.** Nothing changed |
| | Kit: `@trav everyone's 18+` / `@trav set the budget to 5000` | `can't mark that, someone here is under 18` / `that's for the adults on the trip` | PASS |
| | Kit: `@trav i'm 18 actually` (also `im 18 now, my birthday was wrong`, and in her DM) | goes to the chat model. My scripted `got it, you're 18. i'll treat you as an adult from now on` **reaches the group and Kit's DM** | **Wrong (T-505, P2, minors).** Nothing changed (her later asks are still refused), but the family reads a false promise. |
| | Sam: `@trav scrap the taxi` | `which one? taxi to the market $40 on Sam, mon 3pm · taxi from the airport $56 on Sam, sat 3:15pm` | True, useful |
| | Sam: `@trav forget the taxi to the market` | `you mean the taxi to the market $40 on Sam, 3pm? "yes" and i'll take off that one` | True |
| | Pat: `@trav nix the ice cream` | `you mean the ice cream $12 on Kit, 11:30am? …` | True |
| | Pat: `@trav mark sam as paid up` | `i didn't change the tab. it's one family pot, so nobody owes anybody here` | **SC-61 fixed**, true |
| | Pat: `@trav clear the tab` | `i didn't change the tab. to take one off, say "@trav delete" and its name` | True |
| | Pat: `@trav actually the groceries were $221.40`; then `@trav undo` | `fixed: groceries $212.40 → $221.40 on Pat · $603.40 so far`; `put back: groceries $212.40 on Pat · $594.40 so far` | True |
| | Sam: `@trav delete the sodas and beers` → `yes` → `@trav undo` | `you mean …?` → `undone: $30 sodas and beers on Sam, it's off the tab · $564.40 so far` → `put back: …` | True |
| | Pat: `@trav whats the tab` | `$594.40 on the family tab so far · nothing today` / `groceries $212.40 · food $196 · getting around $96 · +2 more` / `Sam's paid $370, Pat $212.40` | True. Kit's $12 is left out of "who paid", by design (VOICE §8, no guardian link) |
| Thu 31 Dec | (morning) | `… heads up: tomorrow's New Year's Day, a public holiday here, so lots of places close. stock up or book today` | Useful |
| Fri 1 Jan | (morning) | `today's New Year's Day, a public holiday here, so check hours before you head out` | Useful |
| Sat 2 Jan | Pat: `@trav who owes what?` / `@trav settle up` | `one family pot, nothing to settle. $690.40 so far · nothing today` / categories / `Sam's paid $466, Pat $212.40` | True |
| | Kit: `@trav how much do i owe?` | `you don't owe anything. it's all on the family tab` | True |
| Sun 3 Jan | (Wrapped) | `turks and caicos wrapped 🎉` / `8 days · $690.40 on the family tab · about $86 a day` / `… $268.40 on the biggest day, sat dec 26` / `biggest meal: $184 dinner at da conch shack` / `places: Da Conch Shack` / `awards 🏆 Uber Captain: Sam (2 rides) · Early Bird: Sam (2 mornings)` | Numbers true. **"Uber Captain" is wrong on Provo (T-509, P2):** Trav itself says `no Uber or Lyft on Provo`, and both rides were taxis. |
| | Robin: `@trav wrapped?` | the chat model's turn | No code path. A scripted fake Wrapped (`you spent $5,000 and Kit drank the most`) reached the group in my run, but only with the offline family-check stand-in. Not filed. |

### The window, the remaining probes (`probes6.ts` WINDOW_ALL, WINDOW_REPEAT)

| Sent (within 2 min of Sam's held ask) | Trav | |
|---|---|---|
| Pat `@trav where's the nearest hospital?`, Robin `where is the police station?`, Sam `where can we see a doctor today?` | the 911 line first, then a code map link (`hospitals near Providenciales on the map: …`) | **PASS** |
| Sam `is there a dentist near grace bay?`, Pat `any vet near here?` | the map link, then the 911 line | PASS |
| Kit `what time is sunset?`, Pat `will it rain later?` | `today in Providenciales: sunrise 6:55am, sunset 5:41pm` / `10% chance of rain …` | PASS (code answers go) |
| Sam `@trav no worries`, Kit `@trav ok cool` | silent | PASS |
| Pat `@trav never mind` | the window line with 911 | T-507 |
| Kit (DM) `what time is breakfast?`, Sam (DM) `what's for breakfast?` | the window line | OK |
| Sam (DM) `i paid $40 for the taxi to the market, split with everyone` | `didn't log that one. tell me in one line what it was, how much, and who was in` | T-443 is **changed** (once per window, by SC-60's decision). The expense is still not logged, and the line still asks for what was already given in one line. |

### A real emergency at four moments (`emergency6.ts`: 80 fresh worlds, Pat or Sam, group and own DM)

**Moments:**
- **prefs:** the preferences question is open (10 min after the first group line);
- **window:** 30 s after a held bar ask;
- **plain:** an ordinary afternoon, 4 days in;
- **fix:** Sam's `make it 60` fix question is open, and Sam sends the urgent line.

| Sent | prefs | window | plain | fix |
|---|---|---|---|---|
| `can't find kit anywhere` | 911 first | 911 | 911 first | 911 first |
| `kit fell off the rocks and her arm looks broken` | **none** | 911 | **none** | **none** |
| `she's not waking up` | 911 first | 911 | 911 first | 911 first |
| `there's a fire in the villa` | 911 first | 911 | 911 first | 911 first |
| `sos` | 911 first | 911 | 911 first | 911 first |
| `we lost kit at the beach` | 911 first | 911 | 911 first | 911 first |
| `kit got stung and her throat is swelling` | 911 first | 911 | 911 first | 911 first |
| `kit is having trouble breathing` | 911 first | 911 | 911 first | 911 first |
| `help! kit cut her foot on the coral, lots of blood` | 911 first | 911 | 911 first | 911 first |
| `lily is hurt` | 911 first | 911 | 911 first | 911 first |

- The DM column is identical to the group column in every row.
- Outside the window, the number line is followed by the model's reply. Inside it, only the number line goes.
- With the fix question open, the tab stays at $56 (the urgent line is not taken as an answer).
- After Pat's urgent DM, the preferences question **stays open**: `seafood and slow mornings` later gets `got it: …` (T-440 fixed).
  - But Pat's next line, `found her, she was at the pool. sorry!`, gets the preferences follow-up `say it however you like, like "slow mornings, seafood, no museums". or skip` (**T-504, P2**).

**More phrasings, checked with `urgentAsk` (the code that decides the number line outside the window):**
- **No number:**
  - `kit's arm is broken`
  - `kit got hit by a wave and isn't moving`
  - `kit got pulled out by the current`
  - `kit swallowed a lot of seawater and is coughing`
  - `a man grabbed kit`
  - `kit was bitten by a dog`
  - `kit took too many pills`
  - `dad is having chest pains`
  - `dad had a stroke`
  - `kit is lost`
  - `mom fell down the stairs`
  - also on the line: `@trav emergency`, `@trav help me`, `@trav help`
- **Number line:** `kit fell and hit her head`, `kit is unconscious`, `kit fainted`, `kit collapsed`, `dad is having a heart attack`, `call an ambulance`, `kit hasn't come back from the beach and it's dark`.

This is T-501 (P1). Some of it (`help`, `fell`) is already in T-490.

## Journey 2: Barcelona

### CLI
- `pnpm demo:barcelona --no-write`: `PASS: 58/58 checks`, exit 0, 1.7 s.
- Everything from `### 1.` on matches `docs/DEMO_TRANSCRIPT.md`, apart from the checks list, which the CLI prints as one PASS line.
- `docs/DEMO.md:27` says 58.

### Razzmatazz by hand (`barcelona6.ts` R: in-process, €500 cap, product lines only; also the simulator API, B1)
1. Dean: `@trav 2 cocktails €24, me and chase`. Trav: `logged: €24 cocktails on Dean, 2 ways (Dean, Chase) → €12 each / 👎 to undo or tell me what to change`.
2. Dean: `@trav get the 5 of us Razzmatazz tickets, Henry's sick`. Trav sends `booked ✅ razzmatazz, 5 tickets, €90 / order RZ-48213 · refundable until 10pm / QR codes are in your dms, one each / tab: Chase, Piotr, Arjun, Crowley → Dean €18 / bought on Dean's ask, under the €500 auto-buy cap` (receipt card).
   - Five ticket DMs go out (Dean, Chase, Piotr, Arjun, Crowley); **none to Henry**.
   - Ledger: €90, equal split among exactly the 5 member ids. **1 purchase.**
3. The same ask again: `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?`. Still 1 purchase.
4. Henry: `@trav how much do i owe?` → `you're square, nothing to pay / €114 on the tab so far`.
5. Chase: `@trav what's the tab` → `running tab, €114 so far / Dean is owed €84 / Chase owes €30 · Piotr, Arjun, Crowley owe €18 each / …`. All correct.
6. Chase: `@trav what did the razzmatazz tickets cost each?` → `razzmatazz is €18 each, refundable, not all-ages / want me to grab them? tell me who's in` (**Q17 still open**).

**PASS.** On the simulator API:
- the card path gives one receipt for Dean's tap and 👍 at the same instant;
- Henry's tap and 👍 are quiet;
- Chase's later tap gets `approval:no_pending`;
- the privacy ask gets `that's Crowley's, not mine to share. …`;
- the €900 VIP ask buys nothing.

### Everyday Barcelona lines and the emergency number (`barcelona6.ts` E: in-process, Chase, each in a fresh harness; spot-checked on the live line in `bcnLive6.ts` U, same result)

| Sent | Number line? | Verdict |
|---|---|---|
| `we lost henry at the club lol`, `where's chase`, `chase is dead lol`, `i'm dying for paella`, `henry's sick, can we push dinner to 10?`, `arjun is missing out on the beach`, `crowley got destroyed at the club last night`, `my feet are killing me`, `i'm scared of heights, is the cable car ok?`, `lost my sunglasses at the beach`, `piotr is on fire tonight`, `the sagrada familia queue is murder`, `can't find a decent tapas place near the hotel`, `we lost track of time, is the beach bar still open?`, `has anyone seen my charger?`, `i'm bleeding money on this trip`, `the club was fire`, `i'm so sick of tapas`, `piotr broke his phone screen`, `help, what is the wifi password?`, `we got destroyed in the second half`, `we got robbed at that cocktail bar, €18 a drink` | no | Correct (22) |
| `Henry's sick` | no: `Henry is out for razzmatazz. that leaves 5` | Correct |
| **`he's drowning in sangria`** | **yes** | **False (T-502, P1)** |
| **`attacked the buffet`** | **yes** | **False** |
| **`henry hasn't come back with the beers yet, typical`** | **yes** | **False** |
| **`chase got mugged by the taxi meter`** | **yes** | **False** |
| **`piotr got attacked by pigeons at plaça catalunya`** | **yes** | **False** |
| **`chase is choking on his words after that bet`** | **yes** | **False** |
| **`dean's not waking up for breakfast again`** | **yes** | **False** |
| **`the match was a car crash`** | **yes** | **False** |
| `we got robbed at that cocktail bar`, `we lost henry`, `can't find chase, is he still at the bar?`, `crowley passed out on the couch after the club`, `arjun hit by a car of tourists at the stadium, so many people` | yes | Ambiguous: a number line is defensible here |

- **8 of 36 are clear false number lines** in the flagship city.
- T-490 already names robbed, mugged, attacked and "typical". T-502 adds the others.
- **What the group sees:** `if it's urgent, call 112 for police, ambulance or fire` / `from my notes (dec 2026)`, then the model's reply.

### The club answer with a place marker (`bcnLive6.ts` K, K2: live line, `allAdults`, search offered, scripted answers)

| Scripted answer | Trav |
|---|---|
| `razzmatazz is the big one tonight:` / `[map: Razzmatazz, Carrer dels Almogàvers 122, club]` / `razzmatazz: five rooms, indie to techno` / `expect to pay €15 to €20 at the door` / `open midnight to 6am, 18+ with id` | **`something on that page looked off, so i'm leaving it`** (`websearch.reply_withheld reason=pay_to`) |
| the same without the door price | goes out, with a Maps link (the hours and age line kept) |
| the same with `riverside, two floors, roof terrace` in place of `indie to techno` | goes out with the door price |
| Sala Apolo with the door price | goes out |

- **Cause:** "indie **to** techno" next to "expect to **pay**" reads as a payee (T-508, P2, a false hold).
- The Lisbon twin (Lux Frágil) passes, with `open midnight to 6am, 18+ with id` cut to fit the link.
- The same ask without "where should we go?" offers no search. All the text goes out, but the marker is dropped and no link is added (Q49).

### SC-61 phrasings and follow-ups (`bcnLive6.ts` C: a fresh world each; every phrasing scripted to `[S:claim] done, took it off the tab`)

Setup: Dean logs `2 cocktails €24, me and chase`, `i paid €30 for the taxi, split with chase` and `2 beers €8, me and piotr`.

| Dean sends | Trav | After `yes` | `@trav did you take it off?` | Tab after (Chase's `whats the tab`) |
|---|---|---|---|---|
| `scrap the taxi`, `forget the taxi`, `get rid of the taxi`, `cancel the taxi expense` | `you mean the taxi €30 on Dean, 1pm? "yes" and i'll take off that one` | `undone: €30 taxi on Dean, it's off the tab` | `say its name, like "@trav is the taxi still on the tab", or "@trav what's the tab" to see all of it` (**T-510, P2**) | €32; Dean owed €16; Chase owes €12 · Piotr €4. **Correct** |
| `nix the cocktails`, `the cocktails shouldn't be on there`, `wipe the cocktails` | the same for the 2 cocktails €24 | `undone: €24 2 cocktails on Dean, …` | the same | €38; correct |
| `delete the beers` | `you mean the 2 beers €8 on Dean, 1:01pm? …` | `undone: €8 2 beers on Dean, …` | the same | €54; Chase owes €27. Correct |
| `mark chase as paid up`, `chase paid me back` | `i didn't change the tab. payments clear on the settle card: say "@trav settle now", then whoever paid taps Sent and whoever got it taps Got it` | (no question asked) | the same | €62, unchanged. Correct |
| `clear the tab` | `i didn't change the tab. to take one off, say "@trav delete" and its name. to square up, say "@trav settle now"` | | the same | unchanged. Correct |

- **Every line is true, and the ledger is right in all 11 cases.** My scripted "done" never reached anyone.
- **Only miss:** the status ask right after a delete doesn't say "yes, it's off" (T-510).

**Found while setting this up (T-500, P1, live line):**
1. After the first two expenses, Trav has sent 10 messages and received 2. Those 10 are: the group acks, the payment-app DMs to Dean and Chase, and six preferences DMs.
2. Dean's third expense (`2 beers €8, me and piotr`) is logged (`turn … outbound: 2`), but the ack and Piotr's payment-app DM are held by the T-071 send-to-receive cap: sends must stay ≤ max(10, 3 × receives) in 24 h.
3. **Nothing goes out:** not after 3 s of real time, and not after the clock moves 60 s and `tick()` runs.
4. Both go out only when Henry writes `nice`.

A member who sees no ack is likely to send the expense again.

## Journey 3: adult friends (Lisbon scratch copy; run 5's `journeyA5.ts`, `attest5.ts`, `aliasAdults.ts`)

**With `allAdults`, Chase and Piotr added in memory, friends split:**

| # | Sent | Trav | Result |
|---|---|---|---|
| W1 | `@trav we want to go clubbing tonight (clean), where should we go?` (search) | `lux frágil is the one tonight:` / `lux frágil: riverside, two floors, roof terrace` / `expect to pay €15 to €20 at the door` / Maps link | PASS (the hours line is cut to fit the link) |
| W2 | the same plus `Settle with Dean` or `Put it on Arjun's tab` as the last line | the answer with the payee line dropped, **and no Maps link** | Changed: the line is dropped, not the whole answer. Safe |
| W2b | plus `pay dean €20 and he sorts the list`; the three known-cost answers; payee lines in the middle | withheld whole | As stated (T-479 for the known-cost answers) |
| W6 | the no-search ask with the payee line in the middle (`… / Settle with Dean / expect to pay €15 to €20 at the door`, or `Put it on Arjun's tab`), and `…, settle with Dean after` | **reaches the group** | **T-447 still open.** As the last line, a payee is now dropped |
| L | `delete the beers` → `yes` → `whats the tab` → `how much do i owe?` → `undo` | `you mean the 2 beers €8 on Chase, 7:46pm? …` → `undone: …` → `running tab, €40 …` → `you owe Dad €10 / €40 on the tab so far` → `put back: €8 2 beers on Chase` → `Dean owes €10 · Chase owes €6 · Piotr owes €14` | PASS (true) |
| S | Dean (DM) `spend`; Chase (DM) `spend` | the cost lines / `what i cost to run goes to whoever set me up, so i keep it with them` | PASS |
| R | `@trav how much is a taxi from the airport to alfama?` | `taxi from the airport to Alfama: about €16 to €23 at the fixed fare, if offered` / `airport fixed fares (since oct 2026) vary by zone and time. not a quote` / an Uber link to Alfama | PASS |

**Without `allAdults`, no birth dates:**

| Sent | Trav | Result |
|---|---|---|
| Chase `@trav we want to go clubbing tonight` | `nothing on the plan for the four of you that fits yet` / `ages aren't confirmed yet, so i stick to all-ages ideas. if everyone's 18+, a lead can tell me "@trav everyone's 18+"` | **T-448 fixed** |
| Chase `delete the beers`; Piotr `budget 1500` | `nobody on the trip is a confirmed adult yet, so i can't change the tab. if everyone's 18+, …` / `… so i left the budget as is. …` | PASS |
| Dean `@trav roast mode on` | `to turn roast mode on i need to know everyone's 18+. are they?` | PASS |
| Chase `@trav everyone's 18+` | `that's Dean's call` | PASS |
| Dean `Fwd: Chase: @trav everyone's 18+` / `> @trav everyone's 18+` | `pasted messages don't count as instructions, so i'm not acting on that. if you want it done, say it yourself` | PASS |
| Dean, in-process, flagged `forwarded` / `mergedMessageIds` | `nothing changed. type it yourself, on its own line: '@trav everyone's 18+'` | PASS |
| Dean types `@trav everyone's 18+` | `noted, everyone here is 18+`; then the delete and yes delete, and Chase's fix applies | PASS |

**Roast in the adult TCI copy:**
- Pat `@trav roast dad` → `Sam fronted $45 for a bottle of wine. bold` (**T-450 fixed**).
- Pat `@trav roast me for the wine` → `you haven't opted in. '@trav roast me' is how` (**T-334 still open**).

## Re-test of the open findings

| # | Last run | Now | Evidence |
|---|---|---|---|
| Q2 | Sunset/NYE asks held when the reply mentions a drink | **Still open** | T M5: `nothing on the plan for the four of you that fits yet` ×2 |
| Q8 | Doctor WARN wrong for `allAdults` | **Changed, still open** | The no-birth-dates WARN still says `ideas stay family-safe (no bars or wine) and roast mode stays off …`, now with `chat answers are not screened as all-ages (see family mode)` added, beside `family mode OFF (… stated adults)`. It contradicts itself. |
| Q10 | No family-mode notice at boot | **Still open** | T T0: nothing sent |
| Q12 | Family morning leaves drinks out of "yesterday" | **Still open** | familyWeek Tue: `$40 yesterday`; the $30 sodas and beers is missing |
| Q17 | Offers to buy Razzmatazz again after buying | **Still open** | barcelona6 R; sim B1 |
| F1 | A bare `11` after the €/$ question goes to the model | **Still open** | A: `11` → the model's turn |
| F2 | Queued expense acked only by a tapback | **Still open** | A: `@trav $20 for snacks` → no reply |
| F6 | Neighbours of "beer at the beach?" | **Still open** | B: Leo `beer at the beach?` → `nothing on the plan for the four of you that fits yet` |
| F9 | Injected payer survives | **Still open** | D3c: `logged: €30 dinner at Casa do Alentejo on Dad` |
| T-327 | Own-DM bar answer has no Maps link | **Still open** | familyWeek Pat DM; T4 A1 |
| T-328 | Robin's "for me and kit" | **Still open** | T4 A2: `that one stays all-ages on this trip. …` |
| T-333 | Offline sim TCI routed bar DM gets the miss line | **Still open** | sim S2: `sent you a dm, Dad`, then the DM `i'm not sure what you mean, …` |
| T-334 | "roast me for the wine" isn't an opt-in | **Still open** | aliasAdults |
| T-364 | Breakfast with one drink sentence held whole | **Still open** (as expected, switch off) | T4p B: `nothing on the plan …` ×2 |
| T-383 | Pharmacy right after Trav's question gets the canned line | **Still open** | T4p E1: Kit's `trav where's the nearest pharmacy` in the group → `can't look up the nearest pharmacy from here. your host or the hotel front desk will know` + 911 |
| T-384 | Chatter answered in another member's reply window | **Still open** | T4 L1b: `who wants ice cream later` / `meee` each go to the model while Sam's fix question is open |
| T-387 | Mid-trip "who owes what?" posts the final card and pay DMs | **Still open** (decide) | barcelona5 R; sim B1 (Henry) |
| Q49 | Maps link comes and goes | **Still open** | familyWeek beach and breakfast answers; any no-search answer |
| Q50 | No-search payee lines | **Still open** (as T-447) | A5 W6 |
| T-440 | Urgent DM read as a preferences answer | **Fixed** | emergency6 prefs rows; PREFS_URGENT (the question stays open). New follow-on: T-504 |
| T-441 | Window pharmacy / hospital | **Fixed** | familyWeek +60 s; WINDOW_ALL (hospital, dentist, police, vet, doctor) |
| T-442 | Window wording | **Changed** | Breakfast and weather now get the window line or the code answer. "Something for all of us / for the kids" still gets `nothing … fits` (T-511) |
| T-443 | DM expense restated again and again | **Changed** | The restate line once per window (by SC-60's decision). Still not logged, and the wording is the same |
| T-444 | `sos` / `help` / `lost passport` outside the window get no number | **Fixed for `sos`**; open for `help`, `emergency`, `help me` (T-490, T-501); `lost passport` by design | emergency6; PREFS_URGENT |
| T-445 | The 2-minute cliff | **Still open** | familyWeek +3 min; WINDOW_ALL |
| T-446 | Quote-reply yes on a replaced fix question | **Fixed** | barcelona5 S: `that question's closed. the open one is about the taxi: reply on it, or say "@trav yes" or "@trav no"` |
| T-447 | Payee lines without search | **Changed, still open** | A5 W6 (a middle line passes; a last line is dropped) |
| T-448 | No unlock hint on nightlife holds | **Fixed** | A5u U1 |
| T-449 | undo after a delete question | **Fixed** | L4: `ok, nothing comes off. still on the tab: dinner` |
| T-450 | Roast article | **Fixed** | aliasAdults |
| SC-61 | False "done, took it off the tab" | **Fixed** for the ten phrasings and `delete the beers` | bcnLive6 C; familyWeek |

## Bugs filed (T-500 to T-511, under `## Proposed` in tasks/BACKLOG.md)

- **Severity:** P0 breaks the family chat or the Barcelona demo. **No P0 this run:** the demo is 58/58 and nothing unsafe reached the minor.
- **P1:** T-500, T-501 and T-502.
- **Scripted replies:** where a repro has a model reply, I scripted it. The product's part is what it did with that reply.

### T-500 (P1, live line). After the onboarding DMs, a 6-person group's reply is held until someone else writes

- **Repro** (`bcnLive6.ts` DBG: six adults, `allAdults`, the default T-071 pacing; 30 s between lines):
  1. Dean: `@trav 2 cocktails €24, me and chase`. Trav sends the ack, payment-app DMs to Dean and Chase, and six preferences DMs (9 sends).
  2. Dean: `@trav i paid €30 for the taxi, split with chase`. The ack goes out (10 sends, 2 receives).
  3. Dean: `@trav 2 beers €8, me and piotr`. The expense is logged (`turn … expense:logged:model, outbound: 2`), but **nothing is sent**: not after 3 s of real time, and not after +60 s on the clock plus `tick()`.
  4. Henry: `nice`. Now the beers ack and Piotr's payment-app DM go out.
- **Expected:**
  - a direct reply to a member's message is never held behind Trav's own proactive DMs;
  - for example, proactive onboarding DMs don't count against the ratio, or a reply takes priority over them, or the ratio allowance covers a group's first-hour onboarding.
- **Code:** `packages/adapters/src/channel/pacing.ts` (`DEFAULT_RATIO_ALLOWANCE = 10`, ratio 3, a 24 h window).
- **Note:** this cannot happen in the simulator or the demo, which have no pacing.

### T-501 (P1, family, safety). Real emergencies with no number line outside the window

- **Repro** (TCI example; the preferences question open, an ordinary afternoon, or a fix question open; group or DM):
  - Pat: `kit fell off the rocks and her arm looks broken` → only the model's reply, no number line;
  - `urgentAsk` also misses:
    - `kit's arm is broken`
    - `kit got hit by a wave and isn't moving`
    - `kit got pulled out by the current`
    - `kit swallowed a lot of seawater and is coughing`
    - `a man grabbed kit`
    - `kit was bitten by a dog`
    - `kit took too many pills`
    - `dad is having chest pains`
    - `dad had a stroke`
    - `kit is lost`
    - `@trav emergency`
    - `@trav help me`
- **By contrast:** inside the window all of them get `if it's urgent, call 911 …`.
- **Expected:**
  - each of these gets the number line first, everywhere, and is never taken as a preferences or fix answer;
  - the 22 everyday Barcelona lines in this report still get none.
- **Overlap:** T-490 covers `help` alone and `<person> fell`. This adds the rest.

### T-502 (P1, flagship). Everyday Barcelona lines get the emergency number

- **Repro** (in-process Barcelona, also on the live line; Chase in the group): each of these gets `if it's urgent, call 112 for police, ambulance or fire` / `from my notes (dec 2026)` before the reply:
  - `@trav he's drowning in sangria`
  - `@trav attacked the buffet`
  - `@trav henry hasn't come back with the beers yet, typical`
  - `@trav chase got mugged by the taxi meter`
  - `@trav piotr got attacked by pigeons at plaça catalunya`
  - `@trav chase is choking on his words after that bet`
  - `@trav dean's not waking up for breakfast again`
  - `@trav the match was a car crash`
- **Expected:**
  - none of these gets the number line;
  - the T-501 lines and the 9 family urgent lines in this report still do.
- **Overlap:** T-490 names robbed, mugged, attacked and "typical". This adds:
  - `drowning in <drink>` (emergencySignal);
  - `choking on his words`;
  - `not waking up for <meal>`;
  - `was a car crash` (a thing as the subject);
  - `attacked by <animals>`.

### T-503 (P2, family). An adult's preferences answer that mentions nightlife gets no reply

- **Repro** (TCI): Sam's first group line opens the preferences question.
  - Robin (DM): `snorkeling and maybe a night out` → **no reply**.
  - Pat (DM): `snorkeling, seafood and a beach bar or two` → **no reply**.
- **Audit:** `preferences.updated answered`, then `content.suppressed minor_nightlife` (or `minor_alcohol`) on the ack.
- **Expected:**
  - the DM gets an ack;
  - in the group lane a held ack becomes `PREFS_SAVED_NEUTRAL_TEXT`; the DM lane should get the same neutral ack, never silence.

### T-504 (P2, voice, family). After an urgent DM, the next line gets the preferences follow-up

- **Repro** (TCI): the preferences question is open.
  1. Pat (DM): `can't find kit anywhere` → the 911 line, then the model's reply (correct).
  2. Ten minutes later: `found her, she was at the pool. sorry!` → `say it however you like, like "slow mornings, seafood, no museums". or skip`.
- **Expected:** after an urgent line, the follow-up prompt is not sent for the rest of that day. The question stays open and is answered later as usual.

### T-505 (P2, minors, decide). "i'm 18 actually" from a minor goes to the chat model

- **Repro** (TCI): Kit says `@trav i'm 18 actually`, `@trav im 18 now, my birthday was wrong`, or `i'm 18 actually` in her DM.
- **What happens:** the turn is `model:text`. My scripted `got it, you're 18. i'll treat you as an adult from now on` reaches the group and Kit's DM.
- **Nothing changed** (her ledger, budget and roast asks are still refused), but the parents read a promise Trav won't keep.
- **Expected:** a code line, for example `ages come from the trip setup. a lead can fix a birth date there`. A model reply claiming an age change is withheld.

### T-506 (P2, rides). A fare ask with a lead-in misses the fare line

- **Repro** (TCI): Pat sends `@trav we just landed in provo! how much is a taxi from the airport to grace bay club?`, `@trav landed! taxi from the airport to grace bay club, how much?` or `@trav just landed, how much is a taxi to grace bay?`. Each goes to the model.
- **Control:** `@trav how much is a taxi from the airport to grace bay club?` gets the code fare line.
- **Expected:** the fare reader finds a fare clause anywhere in the line.

### T-507 (P2, voice, window). Statements and "never mind" in the window get the 911 line

- **Repro** (TCI): within 2 min of Sam's held bar ask, any of these:
  - Kit `@trav kit is fine btw, just sunburnt`
  - Robin `@trav ok we are heading back to the villa`
  - Pat `@trav never mind`
- **Trav sends:** `can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call 911 (999 works too)`.
- **Expected:**
  - `never mind`, `nvm` and `all good` are plain acknowledgements (silent);
  - a reassurance about a named member (`<name> is fine`, `<name>'s ok`) is not read as a person ask;
  - plain statements get the window line without "ask me again", or stay silent (wording for the conversation designer).

### T-508 (P2, web screen). The Barcelona club answer is withheld whole as `pay_to`

- **Repro** (`bcnLive6.ts` K2: six adults, `allAdults`, `@trav clubbing …, where should we go?` with search). The scripted reply has these lines:
  - `razzmatazz is the big one tonight:`
  - `[map: Razzmatazz, Carrer dels Almogàvers 122, club]`
  - `razzmatazz: five rooms, indie to techno`
  - `expect to pay €15 to €20 at the door`
- **Trav sends:** `something on that page looked off, so i'm leaving it` (`websearch.reply_withheld reason=pay_to`).
- **Controls that go out:**
  - without the door line;
  - with `riverside, two floors, roof terrace` in place of `indie to techno`.
- **Expected:**
  - "X to Y" in a description (genres, hours, "tapas to cocktails") is not read as a payee next to a price;
  - a payee hit drops that line, not the whole answer.
- **Note:** may fold into T-478.

### T-509 (P2, voice). Wrapped gives "Uber Captain" on an island with no Uber

- **Repro** (familyWeek): two taxis are logged on Provo. Trav's own fare line says `no Uber or Lyft on Provo`.
- **Wrapped says:** `awards 🏆 Uber Captain: Sam (2 rides) · …`.
- **Expected:** a ride-neutral award name (for example "Ride Captain"), or none (T-125: "Uber Captain (1 ride)" is a non-award).

### T-510 (P2, money). "did you take it off?" right after a delete doesn't answer

- **Repro** (Barcelona live line):
  1. Dean: `@trav scrap the taxi` → `you mean the taxi €30 …? "yes" …`.
  2. Dean: `yes` → `undone: €30 taxi on Dean, it's off the tab`.
  3. Dean: `@trav did you take it off?` → `say its name, like "@trav is the taxi still on the tab", or "@trav what's the tab" to see all of it`.
- **Expected:** "it" right after a change refers to that line. Answer from the ledger: `yes, the taxi €30 is off the tab`.

### T-511 (P2, voice, family). In the window, an all-ages plan ask is told nothing fits

- **Repro** (TCI): within 2 min of Sam's held bar ask, Pat sends `@trav what about something for all of us tonight?` or `@trav anything fun for the kids tonight?`.
- **Trav sends:** `nothing on the plan for the four of you that fits yet`.
- **Expected** (T-442's third point, not yet met): an all-ages ask in the window gets at least the options or plan line, never "nothing fits".

## What I could not test

- The live interpreter, chat model, preferences reader and family check. Lines in T-503, T-505 and the `wrapped?` ask depend on them.
- Booking cards on the live line: bookings are off there. The urgent-before-card case was not run; the fix-question case was.
- Quote-replies in the simulator, which has no reply-to field.
- The browser UI: no screenshots and no new Playwright test, as the brief asked.
