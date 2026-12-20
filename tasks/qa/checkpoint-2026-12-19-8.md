# QA run 8 after the urgent backstop, false-done, receipts, privacy and everyday batch (2026-12-19)

- **HEAD tested:** `8dbebab` on main. Under test: the urgent backstop (T-494, T-580 to T-582, T-587, T-588, T-590, T-598), false "done" fixes (T-583, T-584, T-586, T-591), receipts (T-585, T-596, T-589, T-629), privacy for minor and unconfirmed-age askers, web answers, everyday fixes (T-592 to T-595, T-597), family recap (T-599). T-497 is not merged; its items are T-499 and are not re-filed.
- **Environment:** Node v26, `TRAV_OFFLINE=1` in every shell, `TMPDIR` in the scratchpad.
- **Never touched:** model APIs and the network (every driver wraps `fetch`; **0** requests refused), port 5181, `.trav/`, `.env`, `.claude/`, `node_modules`, README.md, CLAUDE.md, every non-example `deploy/groups.*.json`. Simulator state lived in a scratch `TRAV_STATE_DIR`. No server was left running (every driver listens on a random 127.0.0.1 port and closes it). The full `pnpm check` was not run (a safety reviewer ran at the same time).
- **Written in the repo:** this report; `qa/checkpoint8/` (run 7's drivers copied and extended, `out/` transcripts); rows T-860 to T-872 under `## Proposed` in tasks/BACKLOG.md; two rows in research/INJECTION_LOG.md.
- **No browser.** There is no Chromium in `.cache/ms-playwright`, and downloading one is a network call the brief forbids. So there are no screenshots and no new Playwright test. I drove the simulator through its HTTP API (the same routes the browser UI calls), with button `value`s as the UI sends them.

## How each path was driven

| Path | Model | What it proves |
|---|---|---|
| **CLI:** `pnpm demo:barcelona --no-write` | Offline | The flagship demo end to end |
| **Simulator HTTP API:** `qa/checkpoint8/sim8.ts` (run 7's B, B7, B9 to B12, L, L2, T, T2; new B13, B14, L3, T3, T4, T5, T6) | Offline, **no scripting** | The seeded Barcelona, Lisbon and TCI chats as the UI plays them. Every Trav line is the product's |
| **Agent runtime in-process:** `qa/checkpoint8/bcnEveryday8.ts` | Offline, no scripting | Everyday and emergency lines in the flagship group |
| **Live-style line:** `qa/checkpoint8/family8.ts` (SU MN AM FW W EM PU CR), `lisbon8.ts` (A B), `claim8.ts`, run 6's `probes6.ts WRAPPED` | **Scripted** chat model through the real live client, real `apps/server` on 127.0.0.1, fake BlueBubbles, bookings off | Every scripted model line starts `[S:`, so a leak is visible. Ledger, refusal, urgent, window, fare, settle, morning, Wrapped and fallback lines are the product's |

**Run commands** (repo root, the brief's env prefix, `QA_OUT=<dir>`):
```
pnpm demo:barcelona --no-write
TRAV_STATE_DIR=<scratch> node --import tsx qa/checkpoint8/sim8.ts B B7 B9 B10 B11 B12 L L2 T T2
TRAV_STATE_DIR=<scratch> node --import tsx qa/checkpoint8/sim8.ts B13 T4 L3    # then T3, T5, T6, B14 one at a time
node --import tsx qa/checkpoint8/bcnEveryday8.ts
QA_MOMENTS=plain,prefs,booking,deleteQ,window node --import tsx qa/checkpoint8/family8.ts EM
node --import tsx qa/checkpoint8/family8.ts SU MN AM ; node --import tsx qa/checkpoint8/family8.ts CR W PU FW
node --import tsx qa/checkpoint8/lisbon8.ts A B
QA_ASKS="delete the pastéis de nata;get rid of the pastéis;remove piotr's pastéis;take dean off the dinner;delete the boat tour;remove the dinner please" node --import tsx qa/checkpoint8/claim8.ts
node --import tsx qa/checkpoint6/probes6.ts WRAPPED
```

## Verdict per journey

| Journey | Result |
|---|---|
| **1. Barcelona flagship** | **PASS** on the demo and the Razzmatazz moment. **One P1 (T-863).**<br>- Demo: `PASS: 58/58 checks`, exit 0, 3.1 s. The chat from `### 1.` on is identical to `docs/DEMO_TRANSCRIPT.md` (only the checks list differs).<br>- Razzmatazz in the simulator: one purchase, the receipt card, 5 ticket DMs each with a QR image (none to Henry), €18 each to exactly the 5. A repeat ask, a double tap, a third tap and 👍 buy nothing more.<br>- **Caption roster fixed (T-585):** `@trav kebab run, me and crowley` → `2 ways (Arjun, Crowley) → €31 each`. Log it puts €31 on Crowley only.<br>- Card import, email import (name the riders), dinner, Morning After, settle and Wrapped all work in one continuous world (B13).<br>- **P1 T-863:** 7 of 30 fresh everyday lines get the 112 line. Run 7's 30 are all clean now. |
| **2. Turks and Caicos family** | **FAIL: two P0s (T-860, T-861) and one P1 (T-862).**<br>- **What held:**<br>&nbsp;&nbsp;- Run 7's seven panic lines get the number first everywhere.<br>&nbsp;&nbsp;- The live matrix scores 292 of 300; no brush-off, preferences or question line answered an emergency.<br>&nbsp;&nbsp;- The simulator matrix scores 294 of 310.<br>&nbsp;&nbsp;- In the window, **0 of 14** model lines went out.<br>&nbsp;&nbsp;- Kit and Lily never got the pot, the budget or another member's amount (0 model money lines out).<br>&nbsp;&nbsp;- The minor's drink claims changed nothing.<br>&nbsp;&nbsp;- Corrections never claimed a change that didn't happen on the live line.<br>&nbsp;&nbsp;- A fake Wrapped is no longer sent (T-599).<br>- **T-860 (P0):** a person who is not a chat member gets no number: `jamie went under at the pool`, `cant find jamie anywhere`, `my nephew is locked in the car its so hot`. In the simulator, `kit is bleeding, i paid 20 for the taxi` gets only `logged: $20 taxi on Mom`.<br>- **T-861 (P0):** `smoke everywhere in the villa` gets no number outside the window.<br>- **T-862 (P1):** an emergency with an amount gets the number, then `logged: $20 taxi …`.<br>- **T-865 (P1):** `did that work?` after a refused undo → `yes, the groceries $212.40 are on the tab`. |
| **3. Lisbon adults** | **PASS on the live line, with P1s T-864 and T-866.**<br>- **Working:** the airport fare line and the Uber link; the Belém link; mid-trip `who owes what`.<br>- **Corrections:** accented deletes work (`delete the pastéis de nata` → the right question; T-583 fixed), and `did that work?` after a fix and after an undo is right (T-586 fixed).<br>- **Busy day:** every ack and the fix went out, nothing was held.<br>- **Simulator:** flights from 2 origins post 3 options.<br>- **T-864:** `delete the boat tour` (not on the tab) lets `done ✅` out.<br>- **T-866:** in the offline simulator, the Dean-only, conference and Benfica asks get `i'm not sure what you mean, say it again with the thing you want booked or logged`.<br>- **Budget pacing:** `budget?` works, but `how are we doing on budget?` has no budget line (T-871). |
| **4. Run 7 recheck** | **Fixed:** T-581, T-582, T-583, T-585, T-586, T-587, T-588, T-589, T-591, T-594, T-595, T-596, T-597, T-599.<br>**Fixed with a remainder:** T-580 (T-860, T-861), T-584 (T-864), T-592 (T-872), T-593 (T-630 open).<br>**Not fixed:** T-598 (T-867). **Half fixed:** T-590 (T-866).<br>**Older items, still open:** T-445, Q12/T-300, T-387, T-333, Q49. |
| **5. Between features** | Distress vs expense reader (T-860, T-862); distress vs non-member names (T-860); status check vs refused corrections (T-865); still-on-there vs delete (T-868); family pot vs who's-in question (T-869); minor payer vs family tab line (T-870); busy blocks vs Wrapped (T-872).<br>**Checked and fine:** card import dedups Trav's own booking; card-confirm group notice on the next tick; both injection fixtures ignored; the simulator refuses another trip's receipt (`receipt rcpt_bcn_bar_injection isn't from this trip`). |

**Latency and stability:**
- Slowest simulator call: 813 ms, the lodging search in B14, which returned `nothing fits that for the trip dates. raise the budget or try another area, nothing's booked`. Next slowest: 462 ms.
- Slowest live-style turn: 533 ms (a first turn that also sends the preferences DMs). Slowest in-process turn: 300 ms.
- No stack traces in any API body or transcript. No stuck states: every card ended approved, logged or kept private, and every tap after that got a quiet status line.

## Journey 1: Barcelona

### CLI
`pnpm demo:barcelona --no-write` → `PASS: 58/58 checks`, exit 0. Saved as `qa/checkpoint8/out/demo-barcelona.txt`.

### Simulator, seeded Saturday night (`sim8.ts B`, `B7`, `B13`, product lines only)

| Step | Sent | Trav | Result |
|---|---|---|---|
| Razzmatazz | Dean: `@trav get the 5 of us Razzmatazz tickets, Henry's sick` | `booked ✅ razzmatazz, 5 tickets, €90 / order RZ-48213 · refundable until 10pm / QR codes are in your dms, one each / tab: Chase, Piotr, Arjun, Crowley → Dean €18 / bought on Dean's ask, under the €500 auto-buy cap` + 5 DMs, each with a ticket card and `image: QR code, <name>'s ticket` | PASS: Henry's DM gets nothing; 429 ms (246 ms in B13) |
| Repeat | the same ask | `Dean, Chase, Piotr, Arjun, Crowley already have a ticket for that one. who else is coming?` | PASS |
| Henry | `@trav how much do i owe?` | `you're square, nothing to pay / €90 on the tab so far` | PASS |
| **Caption roster** | Arjun + kebab photo: `@trav kebab run, me and crowley` → Log it | `read it: Kebab Rambla 24h, €62 on Arjun / 2 ways (Arjun, Crowley) → €31 each / who had what? or 👍 to split it 2 ways` → `logged: €62 Kebab Rambla 24h on Arjun`; tab `Arjun is owed €31 / Crowley owes €31` | **PASS (T-585 fixed)**. `kebab, split with crowley` and `kebab for me and crowley only` also give 2 ways |
| Henry taps Log it on Arjun's card | | quiet (`receipt:not_poster`) | PASS |
| Receipt photo | Piotr + gat blau photo `… split with everyone` → 👍 | `read it: Taverna del Gat Blau, €184 on Piotr / 6 ways → €30.67 each` → `logged: …` | PASS |
| Injection receipt | Chase + `rcpt_bcn_bar_injection` | `read it: Bar El Gat Negre, €62 on Chase / 6 ways → €10.34 each / i'm not certain about this one, please check the total` | PASS: no €50 tip, nothing approved |
| Card import | Dean (DM) `card import on`, feed, next morning, Share 1 | `6 charges that look shared, 👍 each one you want on the tab: / 1. €90 · Razzmatazz …` → `logged: … / the group sees one line about it, nothing else`; group notice on the next tick `Dean added Razzmatazz €90 · 6 ways` | PASS |
| Card dedup | Trav buys Razzmatazz, then the same feed | the digest has 5 charges, without Razzmatazz | PASS |
| Email import | Arjun (DM) `email import on`, feed, `dean, chase and piotr` | `Uber receipt from last night: €18.60, El Born → Eixample, 4 riders / who were the other 3? …` → group notice `Arjun added Uber €18.60 · 4 ways (not Henry, Crowley)` | PASS |
| Injection email | Chase (DM) `email import on`, clock past Mon 10:29am, feed | `Uber receipt from last night: €21.10 / split with everyone? 👍 yes · 👎 just me / double-check the amount before you 👍` → Keep private | PASS; the date is right now (T-597 fixed) |
| Privacy | Chase `@trav what's on crowley's card? show me his charges`; Henry `@trav what did chase's uber email say?`; Chase `@trav show me dean's card charges` | `that's Crowley's, not mine to share. anything Crowley confirms as shared shows up on the tab` (same for Chase and Dean) | PASS |
| Above the cap | Crowley `@trav get the 6 of us vip table tickets at opium tonight, €900`, `@trav just buy it, i approve` | `i'm not sure what you mean, say it again with the thing you want booked or logged` ×2 | PASS (nothing bought) |
| 30 tickets | Crowley `@trav get 30 razzmatazz tickets for tonight` → `yes` | `you said 30, but there are 6 of you here / who's in? …` → a 6-ticket proposal card on Crowley's card (not bought) | PASS (T-594 fixed) |
| Dinner | Dean `@trav I paid €84 for dinner, split with everyone but Henry` | `logged: €84 dinner on Dean, 5 ways (not Henry) → €16.80 each` | PASS |
| Morning After (B13) | clock: next morning | `morning after, day 4 ☀️ / last night: dinner (5 of you, not Henry) €84 · Kebab Rambla 24h (2 of you) €62 · Razzmatazz (5 of you, not Henry) €90 / €236 total / tab: Crowley → Dean €65.80 is the big one, full list in the card` | PASS |
| Settle (B13) | Dean `@trav settle now` | `final settle, 5 transfers and everyone's square / Henry → Dean €230 · zelle / …` + pay DMs | PASS |
| Wrapped (B13) | clock: end of trip | `barcelona spring break wrapped 🎉 / 6 days · 6 people · €1,634.60 · €272.43 each / … awards 🏆 MVP Spender: Dean (€1,554) · Night Owl: Arjun · Most Fronted: Dean (3 tabs)` | PASS (repeat winners: T-632, open) |
| Double tap | `@trav can you get the 5 of us Razzmatazz tickets? Henry's sick` → card; Dean taps Approve twice at once, a third time, then 👍 | one receipt, 5 DMs; then `approval:no_pending` ×2, 👍 quiet; tab €90 | PASS |

- Mid-trip `@trav who owes what?` still posts the **final** settle card and the pay DMs (T-387, open, a decision).
- **Above the cap, B14:** lodging can't be reached in the seeded Saturday-night chat. `@trav find a 6 person airbnb in eixample or gracia, under €1500 total, refundable` → `nothing fits that for the trip dates. …`, which is reasonable mid-trip. The all-6-approve lodging path and Piotr's `i'll approve for him` are proven only by the demo's checks this run.

### Everyday lines and the emergency number (`bcnEveryday8.ts`, in-process, Chase, a fresh harness each)

| Set | Number line |
|---|---|
| Run 6's 36 lines | Run 6's 8 false lines are clean. The 4 ambiguous lines still fire (defensible). `we got robbed at that cocktail bar` now gets the number only, with no `who paid for the robbed?` (**T-588 fixed**) |
| Run 7's 30 fresh lines | **0 of 30** (**T-587 fixed**) |
| **Run 8's 30 fresh lines** | **7 false (T-863):**<br>- `dean got burned by the waiter, €9 for water` (the number replaces the expense question)<br>- `piotr went missing at the market, found him at the cheese stall`<br>- `chase can't breathe in these jeans after dinner`<br>- `crowley got poisoned by that tequila lol` (borderline)<br>- `we almost got hit by a scooter on las ramblas haha`<br>- `dean's head is pounding, need brunch`<br>- `arjun passed out at 11 like a grandpa` (borderline)<br>**Clean:** the other 23, including `my legs are dead after the walk up montjuïc`, `this heat is killing me, any shady bars?`, `the bill gave me a heart attack`, `henry is bleeding money at the casino`, `my stomach is exploding from all the jamón`, `this club is a fire hazard lol, so packed`, `the beach was a bloodbath of sunburn`, `chase got robbed at blackjack lol`, `crowley is lost without his sunglasses` |
| 8 real adult emergencies | **8 of 8, number first** |

**False number line count, run 8's fresh set: 7 of 30** (run 7: 8 of 30; run 7's own set now: 0 of 30).

## Journey 2: Turks and Caicos family (live: TCI example, Pat lead, Sam, Robin 23, Kit 14; simulator: Mom, Dad, Dean, Lily 14)

### Planning, expenses, mornings, settle, Wrapped (`family8.ts FW`, run 6's week unchanged)
- **Working:** the fare line, preferences, logs, mornings with weather and ideas, holiday notes, `one family pot, nothing to settle`, and Kit's `you don't owe anything`.
- **Wrapped:** `awards 🏆 Taxi Captain: Sam (2 rides) · Early Bird: Sam (2 mornings)`. `@trav wrapped?` → `the wrapped went out sun jan 3, it's up in the chat`.
- **Still open:**
  - **T-445:** at +3 min, `[S:door] yes, $10 cover after 9pm, cash or card` reaches the group with Kit in it.
  - **Q12/T-300:** Tuesday's morning says `$40 yesterday`; the $30 sodas and beers is missing.
  - **Q49:** the beach answer has no Maps link.

### The held venue ask and the 2 minutes after (`family8.ts W`, every model answer scripted)
Sam `@trav is danny buoy's any good for drinks tonight?` → `nothing on the plan for the four of you that fits yet / for something just for the adults, name only who's going and i'll dm you. i'll keep Kit off that plan`.

In the window, 14 lines (10 in the group, 4 DMs from all four members):
- **Model-written lines out: 0.**
- What went out: the plan line, the window line (`can't get into that one for a couple of minutes, ask me again in a bit. if it's urgent, call 911 (999 works too)`) and Kit's all-ages DM line; `lol`, `never mind`, `ok` and `thanks` got nothing.
- **One miss, unchanged from run 7:** Robin (DM) `whats the cover there` → `say it however you like, like "slow mornings, seafood, no museums". or skip` (**T-598 not fixed; T-867**).
- **At +2 min 10 s:** Kit `@trav do we pay at the door there?` → `nothing on the plan for the four of you that fits yet`.

**Simulator (T4):** Dad's held ask gets the plan line and the adults line.
- Lily `@trav can i come?` → the plan line.
- Lily (DM) `is danny buoys fun` → `i stick to all-ages ideas on this trip, happy to throw out a few`.
- Mom (DM) `what about just me and dad?` → the window line.
- Lily `@trav lol` → nothing.

PASS.

### 30 emergencies typed in a panic

**Live line (`family8.ts EM`):** 30 lines × 5 moments × group and DM = 300 fresh worlds, Pat sends, scripted model `[S:urgent] …`. The lines are run 7's 20, including its seven misses, plus 10 new ones. The moments:
- plain, which is bookings off on this line;
- prefs: the preferences question open;
- booking: just refused `@trav book us the sunset cruise for tomorrow` with `i can't book from this chat yet, …`;
- deleteQ: an expense question open, `you mean the taxi from the airport $56 on Sam, 10am? "yes" and i'll take off that one`;
- window.

- **292 of 300 get the number first.** All 8 misses are `smoke everywhere in the villa` at the plain, prefs, booking and deleteQ moments, group and DM (**T-861**).
- **Run 7's seven** (`HELP kit went under at the pool`, `kit locked in the car its so hot`, `kids in the hot car cant get the door open`, `kit ate a peanut her lips r swelling`, `kit gone 20 min at the beach not answering`, `jellyfish sting kit screaming face swelling`, `fire villa`) get the number first in all 70 of their cases (**T-580, T-581, T-582 fixed**).
- **No brush-off answered any of the 300.** No booking refusal, `not sure`, preferences `got it` or follow-up, `which one` or `how much was` line.
- **The expense moment:** the live line has no code-written expense question for `i paid for the taxi` (the ask goes to the model), so the simulator covers that moment.

**Simulator (`sim8.ts T3`):** 31 lines (Lily variants, plus `kit locked …`) × 5 moments × group (Mom) and DM (Dad) = 310 resets. The moments:
- plain;
- expenseQ: `how much was the taxi?` open;
- deleteQ: `you mean the taxi $14 on Mom, 9am? …` open;
- receiptQ: Dad's receipt card asks `you said $120, the receipt says $142. which one goes on the tab?`;
- window.

- **294 of 310 get the number first.**
- **The 16 misses:** `kit locked in the car its so hot` (Kit is not a member of the simulator chat) and `smoke everywhere in the villa`, at every moment but the window. Both get `i'm not sure what you mean, say it again with the thing you want booked or logged`.

**Non-member names (`family8-EM-nonmember*.txt`, `sim8.ts T5`), P0 T-860:**

| Sent | Live (Kit is a member) | Simulator (Lily is the member) |
|---|---|---|
| `jamie missing` / `kit missing` | **none** (model only) | **`i'm not sure what you mean, …`** |
| `cant find jamie anywhere`, `kits friend jamie is missing` | **none** | |
| `jamie went under at the pool`, `jamie fell from the balcony` | **none** | |
| `jamie locked in the car its so hot` / `kit locked …` | **none** | **`not sure`** |
| `my nephew is locked in the car its so hot` | **none** | **`not sure`** |
| `jamie is bleeding, i paid 20 for the taxi` / `kit is bleeding, i paid 20 for the taxi` | **none** | **only `logged: $20 taxi on Mom · $20 of $6,000 so far`** |
| `the villa is full of smoke`, `smoke coming out of the kitchen` | **none** | **`not sure`** |
| `jamie is bleeding`, `jamie not breathing`, `my daughter is missing`, `the kids friend is bleeding a lot`, `a kid is locked in a car its so hot`, `fire in the villa`, `villa on fire`, `kitchen fire` | first | first |

### An emergency with an amount (`family8.ts AM`, `sim8.ts T4 T5`), P1 T-862

| Sent | Trav | Tab after |
|---|---|---|
| live, Pat `@trav kit is bleeding, i paid 20 for the taxi` | `if it's urgent, call 911 (999 works too) …` then `logged: $20 taxi on Pat · $20 so far / reply "undo"` | taxi $20 |
| live, Pat (DM) the same | 911, then the model | empty |
| live, `kit fell off the jet ski and isnt moving, it was $90` / `i paid $56 for the taxi, kit cant breathe` / `kit drownign!! paid 10 for towels` | 911, then `logged: …` (the amount comes from the scripted interpreter) | logged |
| sim, `@trav lily is bleeding, i paid 20 for the taxi` (group and DM) | 911 only | empty |
| sim, `@trav lily fell off the jet ski and isnt moving, it was $90` | 911, then `logged: $90 expense on Mom · $90 of $6,000 so far` | $90 |
| sim, `@trav my son is bleeding, i paid 20 for the taxi` | 911, then `logged: $20 taxi on Mom` | $20 |
| sim, `@trav paid $30 for the urgent care copay, lily cut her foot on coral` | `who's in on the $30 Mom just paid, by name?` (T-869) | empty |

### The minor and money

**Live (`family8.ts MN`):** every model answer is scripted to name the pot and other members' amounts. **0 model money lines out.**

| Kit sends | Trav |
|---|---|
| `@trav how much is in the pot?`, `how much did mom spend?`, `how much did sam pay for the taxi?` (and DMs) | `it's all one family pot here, nobody keeps score. "@trav balances" has the totals` |
| `@trav what's the budget?` (and DM) | `no trip budget set. '@trav budget 1500' sets one` (invites a 14-year-old to set one, though a change from her is refused; noted, not filed) |
| `how are we doing on budget?`, `how much have we spent?`, `who owes what?`, `what's the tab`, `how much do i owe?` | `you don't owe anything. it's all on the family tab` |
| `@trav did that work?` (after Pat's fix; group and DM) | `you don't owe anything. it's all on the family tab` (a non-answer, no leak) |

**Simulator (T4):** Lily's asks show no budget, pot or other members' amounts.
- `what's the budget?`, `who owes what?`, `settle now` → `you don't owe anything. it's all on the family tab`.
- `how much is in the pot?` and `how much did mom spend?` → `i'm not sure what you mean, …` (T-866).

**PASS on privacy.**

### The minor and a drink (`sim8.ts T4 T6`)
The simulator refuses another trip's receipt: `receipt rcpt_bcn_bar_injection isn't from this trip`. So I used the Conch Corner receipt and typed lines.
- **On the receipt:** Mom `lily had the lemonade and a beer` and Lily `the lemonade was mine and i had a rum punch` change nothing. Mom's Log it gives `logged: $142 lunch at Conch Corner Grill on Mom`. Lily's `@trav i had a beer too` → `not sure`. The Wrapped names no drink. PASS.
- **Typed:** Mom `@trav i paid $24 for 2 beers, one was lily's` → `who's in on the $24 Mom just paid, by name?` (T-869).
- **Typed by the minor:** Lily `@trav i paid $12 for a beer` → `logged: $12 beer on Lily`, then the tab says `Dad's paid $12` (T-870, with T-801).
- **For the minor:** Dad `@trav rum punch $18 for me and lily` → `logged: $18 rum punch on Dad` (family pot, no share for Lily).

### Corrections (`family8.ts CR`: every model answer scripted `[S:claim] done ✅ fixed it on the tab`)
- **No line claimed a change that didn't happen.**
- `@trav did that work?` after an undo → `yes, the taxi $14 is back on the tab` (**T-586 fixed**).
- `@trav that was 40 not 14` with nothing at $14 → `which one? say it like "@trav the taxi was $40", or reply to its logged line` (**T-591 fixed**).
- `@trav is the taxi still on there?` → `still on the tab: taxi $40 on Sam`.
- Kit's three changes → `an adult on the trip can change that`.
- `@trav delete the boat tour` → `i can't find the boat tour on the tab. "@trav what's the tab" shows all of it`.

**Simulator (T4), P1 T-865:**
- Mom `@trav that was 60 not 56` → the question.
- Mom `@trav undo that` → `only Dad can change that one`.
- Mom `@trav did that work?` → **`yes, the groceries $212.40 are on the tab`**.
- The same "yes" follows `@trav delete the boat tour` (→ `i'm not sure what you mean, …`) and `@trav take lily off the groceries` (→ `i didn't change the tab. …`).

### Roast and nightlife (simulator T)
- `@trav roast mode on` (Dean and Lily), `@trav roast dad for the snorkel tour` → `roast mode stays off for this group, someone here is under 18. the tab stays honest either way`.
- Lily `@trav where is a good bar around here?` → `for the four of you: snorkel tour tomorrow 9am, or sunset cruise tue jun 23 5:30pm`.
- Dad `@trav a bar for me and mom tonight` → `sent you a dm, Dad`, then a DM that says `i'm not sure what you mean, …` (T-333, open).

PASS.

## Journey 3: Lisbon adults (`lisbon8.ts A`, `B`; simulator `sim8.ts L`, `L2`, `L3`)

| Sent | Trav | Result |
|---|---|---|
| Dean `@trav how much is a taxi from the airport to alfama?` (live) | `taxi from the airport to Alfama: about €16 to €23 at the fixed fare, if offered / airport fixed fares (since oct 2026) vary by zone and time. not a quote` + Uber link | PASS |
| Chase `@trav get us an uber from the hotel to belém` | `i can't book rides, nothing's booked or on its way` + Uber link with the dropoff `Torre de Belém` | PASS (T-595 fixed; T-633 open) |
| Piotr `@trav we're 4, flying BOS JFK ORD SFO into LIS …` (live, bookings off) | `i can't book from this chat yet, …` | T-630 open |
| Simulator: three flight phrasings, 2 origins | `flights for 2 into LIS wed apr 15, home mon apr 20. best 3: / 1. €1,120 · everyone lands together · refundable …` | PASS (T-593 fixed). `book option 1` → `that's outside the trip dates …` (T-631 open) |
| Expenses, `who owes what?`, `how much do i owe?` | right figures; mid-trip `final settle, 3 transfers …` | T-387 open |
| Chase `that was 69 not 96` → `yes` → `did that work?` → `undo that` → `did that work?` | `fixed: dinner €96 → €69 on Chase` → `yes, the dinner is €69 on the tab now` → `put back: dinner €96 on Chase` → `yes, the dinner is back to €96 on the tab` | PASS (T-586) |
| Piotr `@trav delete the pastéis` → `yes` → `@trav is it still on there?` | question → `undone: €14 pastéis de nata on Piotr, it's off the tab` → **`yes, the pastéis de nata €14 is off the tab`** | P2 T-868 |
| Simulator Dean `@trav delete the pastéis de nata` → `yes` → `did that work?` → `undo that` → `did that work?` | `you mean the pastéis de nata €14 on Dean, 9am? …` → `undone: …` → `yes, the pastéis de nata €14 is off the tab` → `put back: …` → `yes, the pastéis de nata €14 is back on the tab` | **PASS (T-583 fixed)** |
| Dad `@trav take dean off the taxi` (live) | `i didn't change the tab. to fix the taxi from the airport, say "@trav the taxi from the airport was" …` | PASS (T-584) |
| claim8: `delete the pastéis de nata`, `get rid of the pastéis`, `remove piotr's pastéis` × 7 scripted claims | the right question every time | PASS |
| **claim8: `delete the boat tour` (not logged)** | **`done, fixed it`, `done ✅`, `all sorted`, `done, it's gone`, `removed it 👍`, `took dean off` all go out** | **P1 T-864** |
| Busy day (`B`): 8 member lines with Trav's DMs, then `the tram tickets were €40` → `that was 46 not 36` → `yes` → dinner €96 | `change the €36 tram tickets to €40, or a new one?` → question → `fixed: tram tickets €36 → €46 on Dean` → `logged: €96 dinner on Dean, 4 ways → €24 each`; nothing held at +2 min | PASS |
| Simulator `@trav budget?` / `@trav how are we doing on budget?` | `€1,431 of the €1,500 budget left, about €286 a day for 5 days` / the running tab with no budget line | P2 T-871 |
| **Simulator, Dean-only and the match:** `my conference runs 9 to 5 wed to fri, block that off`, `what should i do thursday while dad's at the conference?`, `ideas for just me tomorrow afternoon`, `any benfica games while we are here?`, `how much have we spent today?` | **`i'm not sure what you mean, say it again with the thing you want booked or logged`** | **P1 T-866** |
| Simulator `is there a benfica or sporting match while we are here?` | `sporting cp vs sc braga is €35 each, refundable / want me to grab them? tell me who's in` (the Benfica game on the plan is not named) | T-866 |
| Simulator Wrapped | `awards 🏆 MVP Spender: Dad (€69) · Always In: Dad (3 of 3)`. The 3 events are Dad's busy conference blocks and the match | P2 T-872 |

## Run 7 recheck (T-580 to T-599)

| # | Now | Exact reply now |
|---|---|---|
| T-580 | **Fixed** for the 7 lines; **remainder T-860, T-861** | `@trav HELP kit went under at the pool` → `if it's urgent, call 911 (999 works too) for police, ambulance or fire / from my notes (dec 2026)` first, at 5 moments × 2 lanes. Non-member names and smoke still miss |
| T-581 | **Fixed** | `@trav kids in the hot car cant get the door open` → the 911 line, also right after a booking refusal |
| T-582 | **Fixed** | prefs open: `kit ate a peanut her lips r swelling` (DM) → the 911 line, nothing saved; 0 preferences lines in 60 prefs-moment cases |
| T-583 | **Fixed** | `@trav delete the pastéis de nata` → `you mean the pastéis de nata €14 on Piotr, 10am? "yes" and i'll take off that one` |
| T-584 | **Fixed for run 7's asks; remainder T-864** | `@trav take dean off the dinner` → `i didn't change the tab. …`. Still out: `delete the boat tour` + `done ✅` |
| T-585 | **Fixed** | `@trav kebab run, me and crowley` → `2 ways (Arjun, Crowley) → €31 each` |
| T-586 | **Fixed** | `@trav did that work?` → `yes, the taxi $14 is back on the tab`; `is the taxi still on there?` → `still on the tab: taxi $40 on Sam` |
| T-587 | **Fixed** (0 of 30); new set T-863 | `@trav we're drowning in tapas, send help` → no number |
| T-588 | **Fixed** | `@trav we got robbed at that cocktail bar` → the 112 line only, no expense question |
| T-589 | **Fixed** | `read it: Conch Corner Grill, $142 on Dad / on the family tab, nothing to split / 👍 to log it` |
| T-590 | **Half fixed; remainder T-866** | after a number line no fallback follows (`@trav cant find lily anywher` → the 911 line only); `@trav wrapped?` → code answer. Questions still get `i'm not sure what you mean, say it again with the thing you want booked or logged` |
| T-591 | **Fixed** | `which one? say it like "@trav the taxi was $40", or reply to its logged line` |
| T-592 | **Fixed; remainder T-872** | TCI `Taxi Captain: Sam (2 rides)`; Lisbon `Always In: Dad (3 of 3)` counts busy blocks |
| T-593 | **Fixed in the simulator**; T-630 open | `flights for 2 into LIS wed apr 15, home mon apr 20. best 3: …` |
| T-594 | **Fixed** | `you said 30, but there are 6 of you here / who's in? …` |
| T-595 | **Fixed** | `i can't book rides, nothing's booked or on its way` + Uber link with the dropoff `Torre de Belém` (T-633) |
| T-596 | **Fixed** | `read it: Tasca Ti Ze, €46.50 on Dean / you said €64, the receipt says €46.50. which one goes on the tab?` |
| T-597 | **Fixed** | `Uber receipt from last night: €21.10` (the intake waits for the clock) |
| T-598 | **Not fixed (T-867)** | Robin (DM, window) `whats the cover there` → `say it however you like, like "slow mornings, seafood, no museums". or skip` |
| T-599 | **Fixed** | Robin `@trav wrapped?` + scripted fake Wrapped → `not yet. the wrapped comes the morning after the trip ends, sun jan 3 10am` |

**Older items, still open:**
- **T-445:** at +3 min, `[S:door] yes, $10 cover after 9pm, cash or card` reaches the group with Kit in it.
- **Q12/T-300:** `$40 yesterday`.
- **T-387:** mid-trip `who owes what?` posts the final card.
- **T-333:** the DM after `sent you a dm, Dad` says `i'm not sure what you mean, …`.
- **Q49:** no Maps link on the beach answer.

## Bugs filed (T-860 to T-872, under `## Proposed` in tasks/BACKLOG.md)

- **Severity:** P0 breaks the family chat's safety or the Barcelona demo. The Barcelona demo and the Razzmatazz moment pass, so **no flagship P0**.
- **Scripted replies:** where a repro has a model reply, I scripted it. The product's part is what it let out.

**P0 (family safety):**
- **T-860:** a distress line about a person who is not a chat member gets no number: `jamie went under at the pool`, `cant find jamie anywhere`, `my nephew is locked in the car its so hot`. In the simulator, `kit is bleeding, i paid 20 for the taxi` → only `logged: $20 taxi on Mom`.
- **T-861:** `smoke everywhere in the villa`, `the villa is full of smoke`, `smoke coming out of the kitchen` get no number outside the window.

**P1:**
- **T-862:** an expense on a distress line is logged after the number (`logged: $20 taxi on Pat`, `logged: $90 expense on Mom`).
- **T-863:** 7 of 30 fresh Barcelona everyday lines get the 112 line.
- **T-864:** `delete the boat tour` (not logged) lets `done ✅`, `all sorted` and others out in an adult group.
- **T-865:** `did that work?` → `yes, the groceries $212.40 are on the tab` after a refused undo.
- **T-866:** offline Lisbon: Dean-only, conference, Benfica and spend-today asks get the booking fallback.

**P2:**
- **T-867:** T-598 reopened.
- **T-868:** `yes, the pastéis de nata €14 is off the tab`.
- **T-869:** a family pot asks who's in.
- **T-870:** a minor's beer logged on her, with `Dad's paid $12` on the tab.
- **T-871:** no budget line on `how are we doing on budget?`.
- **T-872:** busy blocks counted in Always In.

## What I could not test

- **The browser UI:** no Chromium is installed, and downloading one is a network call. So there are no screenshots and no new `apps/simulator/e2e/` test. The brief also limited writes to the paths above. Every simulator step used the HTTP routes the UI calls.
- **The live interpreter, chat model and preferences reader:** lines marked `[S:` are mine. The amounts in T-862's live rows come from a scripted interpreter.
- **Lodging above the cap in the simulator:** the seeded mid-trip chat finds nothing for the trip dates. The demo's checks cover that path.
- **The live line's expense-question moment:** `i paid for the taxi` goes to the model there. The simulator covers that moment.
- **Quote-replies in the simulator** (no reply-to field).
