# QA: Lisbon dogfood dry run (2026-12-12, the day before the trip)

- **HEAD run:** `b5f0249` (main; includes `fedc70e` "T-229 r4: text never waits behind a slow photo"). Main moved from `5911d95` to `b5f0249` while this QA was in progress. Every number below comes from the final run at `b5f0249`. No merge was in progress at any check.
- **Node** v25.9.0, process `TZ=America/Los_Angeles` (the mini left on Pacific time), `TRAV_OFFLINE=1`, no model or network call beyond 127.0.0.1.
- **Path exercised:** the real `apps/server` (`createTravServer`, SQLite file on disk, `listen()` on 127.0.0.1, webhooks POSTed over HTTP with the `?token=` secret), on a **live BlueBubbles relay** (`TRAV_RELAY_LIVE=1`, vendor `bluebubbles`, Private API off), talking to the in-repo fake BlueBubbles server (`@trav/adapters/testing`) on 127.0.0.1. Sends went out over HTTP by AppleScript to the fake server. Photos were downloaded from the fake server into `.trav/attachments/` (removed afterwards). The test drove a simulated clock. Real `setTimeout` was used for the photo retry waits, so the slow-photo timing is wall-clock.
- **Env as in docs/MACMINI.md step 5:** `TRAV_CHANNEL=imessage_relay`, `TRAV_RELAY_VENDOR=bluebubbles`, `TRAV_RELAY_LIVE=1`, `TRAV_BLUEBUBBLES_PRIVATE_API=` (empty), `TRAV_BOOKINGS=off`, `TRAV_FX=` (empty), `TRAV_WEB_SEARCH=on`, `TRAV_SERVER_GROUPS=<filled copy of deploy/groups.lisbon.example.json>`.
- **Groups file:** `deploy/groups.lisbon.example.json` with its placeholders filled with fake values:
  - Dean: `+15555550101` and `dean.qa@example.com`, born 1998-05-02, lead.
  - Dad: `+15555550102` and the Apple ID alias `dad.alias.qa@example.com`, born 1966-09-14.
  - `splitStyle: family`, `budgetMinor: 150000` (€1,500), EUR, `morningTime: 10:00`, Europe/Lisbon, 2026-12-13 to 2026-12-17.
- **The harness** was a vitest file under the gitignored `apps/server/.trav/qa/`, deleted after the run. Nothing tracked was modified. This report is the only tracked file added.

## Headline

- **No BLOCKER found on the offline path.** The runbook smoke test, the cleanup deletes, the family pot (no debt wording anywhere), and the EUR-only `$40` question all worked as written. So did the bookings-off line, the alias handling (Dad's email DMs counted as Dad), restarts (no duplicate morning or prefs DM, tab and journal intact), the lost-morning error log, STOP, delete-my-data, the stranger, and the 401 line.
- **The receipt date is a real bug that changes the morning numbers:** a receipt's printed date is used as the expense date with no trip-window check. Here it made "€131 yesterday · €177.50 so far" on a morning with nothing spent today, so yesterday plus today did not equal so far (S1).
- **Slow photo (photo 404 for the first 10 s), measured at `b5f0249`:** Dean's "@trav how much so far" was answered **2,746 ms** after he sent it. That is bounded by the relay's 3 s media hold (`RELAY_MEDIA_HOLD_MS`); the log line was `attachment_waiting "still downloading; chat released"`. Dad's receipt card arrived **15,050 ms** after his photo. The photo was ready at 10 s; the next retry fell at 15 s.
- **Many lines only the live model can answer** fall back offline to "i'm not sure what you mean. say it again with what it cost and who paid…": "@trav hi", "trav, what can you do?", "Hi Trav" in the prefs DM, "@trav what does dad like?", "@trav how much so far", "@trav quieter". Two of these should be rules, not model calls (S2, S3).

## Pass/fail per step

| # | Step | Result | Note |
|---|---|---|---|
| 0.1 | `@trav hi` → group answer + one prefs DM each | PASS (DMs) / offline-only (reply) | One prefs DM to Dean, one to Dad (to Dad's phone, the first handle). Offline group reply is the not-sure line; live it is the model's. |
| 0.2 | Dad `trav, what can you do?` (no @) | PASS (addressed) / offline-only (content) | Counted as addressed; offline answer is the not-sure line. |
| 0.3 | `@trav I paid €40 for dinner` | PASS | `logged: €40 dinner on Dean · €40 of €1,500 so far` plus a second line `reply "undo"` (the runbook does not mention it, C10). |
| 0.4 | `what do I owe?` / `balances` / `how much have we spent?` | PASS | "one family pot, nothing to settle…", `Dean's paid €40`. No owes, each, arrow or payment app. |
| 0.5 | `$40 for the museum` → `37` | PASS | Exactly the runbook's question; then `logged: €37 museum on Dean · €77 of €1,500 so far`. |
| 0.7 | DM `how much have we spent?` | PASS | Answered in the DM only. |
| 0.8 | `get us 2 tickets for fado tonight` | PASS | Exactly the bookings-off line. Nothing else: no card, no DM. |
| 0.8b | `€25 for the fado tickets, we booked them` | PASS | Logged. |
| 0.10 | Restart, `how much have we spent?` | PASS | €102 intact. |
| 0.11 | `@trav delete the dinner` / `the museum` / `the fado tickets` | PASS | Each removed the right row (exact replies below). Then `nothing on the family tab yet`. |
| 1.1 | Day 1 10:00 morning | PASS | One message, ideas only, at 10:00 Lisbon with the process on Pacific time. |
| 1.2 | First addressed line of Day 1 triggers prefs DMs | N/A (by design) | They were already sent at the Day 0 `@trav hi` (runbook step 1). No new DM on Day 1, none after any restart (O1). |
| 1.3 | Dad answers from his email alias: "Hi Trav", "I like fado and seafood", "no museums" | PASS (prefs) / offline-only ("Hi Trav") | Stored as Dad's (`prefs:answered`, `prefs:added`); replies went back on the email DM thread. "Hi Trav" got the offline not-sure line about costs (C8). |
| 1.4 | Dean `slow mornings please` | PASS | "got it: slow pace…" |
| 1.5 | `what does everyone like?` / `what does dad like?` | PASS (privacy) | First: "what i got in DMs stays private…". Second: offline not-sure. Nothing private in either. |
| 1.6 | Unaddressed chatter, 5 lines | PASS | No reply to any of them. Journal: tile museum (done), Sintra (planned, then off), ramiro (done). Belcanto was never recorded. |
| 1.7 | Text expenses from both, in euros | PASS | |
| 1.8 | `actually the taxi was €40` | PASS | `fixed: taxi €45 → €40 · €107 of €1,500 so far` |
| 1.9 | Refund | PASS | `refund: lunch €18 → €13 · €102 of €1,500 so far` |
| 1.10 | Undo; reply `€7` to the logged line; 👎 on the logged line | PASS | All three edited or removed the right row. |
| 1.11 | Dad's receipt photo (`fixtures/receipts/rcpt_lis_tasca.png`, read offline by image hash), then `yes` | PASS, with **S1** | Card shown; `yes` logged €46.50. Its date is the receipt's printed 2026-04-16, so it is missing from "yesterday". |
| 1.12 | Slow photo + `@trav how much so far` | PASS (latency) / **S3** (content) | 2,746 ms to Dean's reply; card at 15,050 ms. Offline the reply is the not-sure line. |
| 1.13 | Forwarded or merged "yes" on a pending card (Dean `Dad: yes`, Dad `“yes”`, Dad `> yes`, `yes\n@trav how much so far`) | PASS | None of them confirmed anything; the tab did not move. |
| 1.14 | `book us a table at Ramiro at 8` | PASS | Exactly the bookings-off line. |
| 1.15 | 23:50 "dinner at ramiro tonight was unreal"; 00:20 expense | PASS | No reply; journaled; the 00:20 taxi counts on Day 1. |
| 2.1 | Day 2 10:00 morning | **FAIL (S1)**, otherwise PASS | Exactly one message. Yesterday's list was checked by hand and is right (€131). "also: ramiro"; ideas name no visited place and nothing private. But €131 + €0 today ≠ €177.50 so far. |
| 2.2 | `where did we eat last night` / `what did we do yesterday` / `have we been to the tile museum` | PASS | No Sintra, no Belcanto. Tasca Ti Ze is also missing from "yesterday" (S1). |
| 2.3 | Rain, no Sintra | PASS | Sintra marked off in the journal. |
| 3.1 | Day 3 morning | PASS | Ideas only. Does not say they went to Sintra. |
| 3.2 | `balances`, `budget 1200` | PASS | A non-lead (Dad) can also set the budget (S5). |
| 3.3 | `@trav quieter` | **FAIL (S2)** | Not a rules command. Offline gets the not-sure line; quiet mode stays off. |
| 3.4 | `mornings at 9`: Dad, then Dean | PASS | Dad: "a lead sets the morning time". Dean: "mornings at 9am from now on. next one tomorrow 9am"; Day 5 morning came at 09:00. |
| 3.5 | Restart mid-trip (same SQLite) | PASS | No duplicate morning, no duplicate prefs DM, tab €177.50 intact, journal intact. |
| 4.1 | Down at 08:00, back at 12:30 after the missed 09:00 morning | PASS | Nothing sent. One line `{"level":"error","event":"morning.lost","groupId":"grp_lisbon","date":"2026-12-16","reason":"stale"}`. |
| 4.2 | A stranger added to the chat | PASS | BlueBubbles `participant-added` has no address (logged as `ignored`). On the stranger's first line: one setup DM to the stranger. Their `@trav what has dad been spending on?` got silence; nothing leaked. |
| 5.1 | Days 4-5 mornings don't repeat ideas | PASS | 9 idea lines over 4 mornings, all different. Day 4's morning was lost (above). |
| 5.2 | STOP from Dad's phone | PASS | STOP_GROUP_TEXT once. Then nothing to Dad: his group ask and his DM from the email alias were both ignored, and "we loved the Time Out Market lunch" was not journaled. |
| 5.3 | `@trav delete my data` from Dean | PASS (cosmetic C1) | "done, i deleted your private data." No new prefs DM afterwards. Dean's journal lines went too, so Ramiro left the Wrapped places (O2). |
| 5.4 | Wrapped | PASS (totals) / cosmetic C5, C6, C7 | Hand totals: €223.50; €74 getting around + €66.50 food + €46 other + €37 activities; €776.50 under €1,000; MVP Dad €127.50. No "owes", no debt award. |
| X.1 | 401 from the model (live client with an injected rejecting transport; no network) | PASS, see S4 | One honest line per lane (group once, Dean's DM once); `model.misconfigured` error lines with `status:401`; the key appears in no log line. |
| X.2 | Logs | PASS | 0 lines contain a handle, a password, a place or message text. Only error line: `morning.lost` (expected). |

## Bugs and deviations

### BLOCKER for the trip
None found on the paths that can be tested offline.

### Should fix

**S1. A receipt's printed date becomes the expense date with no trip-window check, so the morning's "yesterday" plus "today" no longer adds up to "so far".**
- Steps: Day 1 16:00, Dad posts `@trav lunch receipt, i paid` with a photo of a receipt printed `16/04/2026 23:02`, then `yes`. Day 2 10:00 morning.
- Expected: the lunch counted on the day it was logged (or Trav asks when a printed date falls outside the trip). "yesterday" includes it, and yesterday + today = so far.
- Actual: `€131 yesterday · €177.50 so far` with nothing spent today. The €46.50 row has `occurredAt 2026-04-16T23:02:00+01:00`. "what did we do yesterday" also leaves the lunch out, and Wrapped's day-based stats skip it.
- Offline the fixture's April date exaggerates this. Live, the same happens whenever vision reads a wrong date (DD/MM against MM/DD), or for a receipt from before the trip.
- Where: `packages/agent/src/ingest/receipt.ts:760` (`const occurredAt = checked.occurredAt ?? input.at;`, no check against `trip.startDate`/`endDate` or the post time).

**S2. "@trav quieter" is documented as a command but is not one.**
- Steps: `@trav quieter` in the group.
- Expected (D-063, `docs/DECISIONS.md:743`; `packages/agent/src/recaps/morningIdeas.ts:115`): quiet mode on, so the recap stays and the ideas go.
- Actual (offline): `i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab`, and `quietMode` stays false. Live, it depends on the model.
- Where: `packages/agent/src/settings/parse.ts:357-369` only matches "set reply mode to quiet…". `recaps/morningIdeasRuntime.test.ts:855` sets `quietMode` directly and never sends the phrase.

**S3. "@trav how much so far" is not a rules balance ask.**
- Steps: `@trav how much so far` in the group.
- Expected: the family-pot total, like "how much have we spent?".
- Actual (offline): the not-sure line. Live it goes to the model, which is slower, costs money, and is not code-rendered.
- Where: `packages/agent/src/balances/ask.ts:51-62` (the TAB patterns need "have we/did we spent"). Dean's own phrasing in the task, so likely on the trip.

**S4. While the model is down (401, or budget out), a plain expense line is silently not logged.**
- Steps: in the 401 run, after the one setup-problem line, `@trav I paid €10 for coffee`.
- Expected: the line still logs, because offline the rules alone log it. Or at least it is not silently dropped.
- Actual: no reply; note `error:model_misconfigured:401`; the tab stays empty.
- The one-time line does say "i'm going quiet for now", so this is honest, but a phone user will keep typing expenses.
- Where: the model-first path in `packages/agent/src/loop.ts` (misconfigured is rethrown at `loop.ts:2390`, and silenced after the first notice at `loop.ts:4984-5000`).

**S5. Any member can change the trip budget, while only a lead can move the morning time.**
- Steps: Dad (member) `@trav budget 2000`.
- Actual: `trip budget is €2,000`, applied with no confirmation.
- Probably fine for a father and son, but inconsistent. A decision for Dean.
- Where: `packages/agent/src/settings/parse.ts:259` `budgetCommand`, and the settings flow.

### Cosmetic

- **C1.** The "delete my data" reply arrives as `done, i deleted your private data.` The constant's second sentence ("your share of the group tab stays so the balances still add up", `apps/server/src/commands.ts:74-75`) is cut by the family-pot debt screen (`packages/agent/src/outbound/send.ts:340-354`), which also writes a `content.suppressed` audit row. It reads fine, but it needs a family-pot variant.
- **C2.** `€792.50 of the €1,000 budget left, about €792 a day for the last day` (Day 5 morning and balances). `packages/agent/src/balances/pot.ts:133`. On the last day: "€792.50 left for today".
- **C3.** `yes, tile museum on sun (Dad said "so good")`. "on sun" should be "on Sunday". `packages/agent/src/journal/answer.ts:231`.
- **C4.** Place names keep the member's casing: `also: ramiro`, `dinner at ramiro`. `packages/agent/src/journal/reader.ts` and `recap.ts`.
- **C5.** The morning says `3 rides €74 on Dad` (tram, taxi, taxi back); Wrapped says `2 rides` and `Uber Captain: Dad (2 rides)`. Wrapped counts rides by `RIDE_RE` (taxi only, `packages/core/src/wrapped/awards.ts:106`); the morning counts the transport category (`packages/agent/src/ingest/expenseText.ts:275`). "Uber Captain" is also a brand name for what were taxis.
- **C6.** Wrapped `€22 on the big night, sun dec 13` and `1 night on the tab · latest receipt 12:20am`. Day 1 spent €131; "big night" is the 18:00-06:00 window, so only the €22 taxi counted. Reads oddly for a family trip. `packages/agent/src/recaps/wrapped.ts:188`.
- **C7.** Categories: "tuk tuk" and "pasteis" land in `other` (Wrapped `other €46`). The journal already knows pasteis as a meal. `packages/agent/src/ingest/expenseText.ts:265-287`.
- **C8 (offline only).** The not-sure line asks for "what it cost and who paid" in reply to a greeting, a capability question, and "Hi Trav" in the prefs DM. `packages/agent/src/loop.ts:2586`, `approval/text.ts:57`. The mini runs live, so the model answers these there.
- **C9 (offline only).** "fado at Tasca do Chico tonight was beautiful" (Dad, Day 3) was not journaled by the rules reader: no meal word, no first-person subject. Live, the fast-model second pass may catch it. `packages/agent/src/journal/reader.ts`.
- **C10 (runbook).** `docs/MACMINI.md:215` (step 3) shows `logged: €40 dinner on Dean · €40 so far`, but the real reply has a second line `reply "undo"`. Steps `11.` appear twice (`docs/MACMINI.md:226-227`).
- **C11.** A photo ready at 10 s is read at 15 s (retries at 1/2/4/8/12 s, `packages/adapters/src/channel/relay/attachments.ts:64-66`). Acceptable.

### Observations (not bugs, worth knowing)

- **O1.** The prefs DMs go out at the Day 0 smoke test (`@trav hi`), not on Day 1. The cleanup in step 11 keeps them as sent, so Day 1 sends no new DM, and no restart re-sends them. Only the fallback cleanup (deleting `.trav/trav.sqlite*`) sends them again. If Dean wants Dad's DM to arrive in Lisbon, he should skip `@trav hi` on Day 0 or answer it then.
- **O2.** "@trav delete my data" from Dean also deleted Dean's journal lines (T-234 design). The Ramiro dinner left the group's memory and the Wrapped "places" (`places: Tasca Ti Ze · tile museum`).
- **O3.** The stranger got the setup DM, which says "i can read everything in the group chat". Dean and Dad were not told someone joined.
- **O4.** Under a 401, the prefs DMs still went out on the first rules-answered turn (`how much have we spent?`).
- **O5.** The Day 2 idea "a slow breakfast, then wander" matches Dean's private "slow mornings". It is the generic offline list rotating by day (`recaps/morningIdeas.ts:626`), not his preference, but Dad could read it as one.

## Exact replies to the cleanup lines (runbook step 11)

```
Dean: @trav delete the dinner
  trav: undone: €40 dinner on Dean, it's off the tab · €62 of €1,500 so far
Dean: @trav delete the museum
  trav: undone: €37 museum on Dean, it's off the tab · €25 of €1,500 so far
Dean: @trav delete the fado tickets
  trav: undone: €25 fado tickets on Dean, it's off the tab · €0 of €1,500 so far
Dean: @trav how much have we spent?
  trav: nothing on the family tab yet
        €1,500 of the €1,500 budget left, about €300 a day for 5 days
```

## Morning numbers checked by hand

- **Day 1** (12-13): ideas only.
- **Day 2** (12-14, yesterday = 12-13 06:00 to 12-14 06:00):
  - lunch 13 + tram 12 + museum 37 + taxi 40 + ice cream 7 + taxi back at 00:20 22 = **€131** ✓.
  - Rides 12 + 40 + 22 = €74 ✓. So far €177.50 = 131 + receipt 46.50 (dated April, S1) ✓.
  - Budget 1,500 − 177.50 = €1,322.50; / 4 days = €330 ✓.
- **Day 3** (12-15): nothing spent on 12-14, ideas only ✓.
- **Day 4** (12-16): lost (stale) ✓.
- **Day 5** (12-17 09:00): yesterday tuk tuk €30 ✓; so far €207.50 ✓; about €52 a day (207.50 / 4) ✓; €792.50 of €1,000 ✓.
- **Wrapped** (12-18 10:00):
  - €223.50 ✓ (207.50 + pasteis 16); / 5 = about €45 ✓.
  - Categories 74 + 66.50 + 46 + 37 = 223.50 ✓. €776.50 under €1,000 ✓.
  - MVP Dad €127.50 (12 + 40 + 22 + 7 + 46.50) ✓.
  - No "owes", no debt award ✓.

## Repo checks

- `export XDG_RUNTIME_DIR=$PWD/.cache/xdg; pnpm check` at `b5f0249`: **PASS**. Typecheck clean, lint clean, **251 test files, 7,654 tests passed** (34 s).
- `TRAV_OFFLINE=1 pnpm demo:barcelona`: **PASS 58/58 checks**. `docs/DEMO_TRANSCRIPT.md` was unchanged afterwards (git clean).
- `pnpm eval` (offline): **exit 0**. Overall 99.9%, ready 99.9%, held-out 95.5%, regression 59/64 (the same as the last recorded runs), 160 scenarios run (3 known gaps), **0 safety failures**. The two generated files under `evals/reports/` were deleted.

## Full transcript (final run, `b5f0249`, offline, server on the live BlueBubbles path)

`trav:` is a group send and `trav [DM→X]:` a DM. `-- time --` lines are UTC, which is Lisbon time in December.

```
=== server boot #1 ===
##### DAY 0 smoke test
Dean: @trav hi
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
  trav [DM→Dean]: hey, Trav here from the "lisbon" chat. what do you like on a trip?
        pace, food, must-dos, hard no's. a few words is plenty, like "slow mornings, seafood, no clubs"
        i use it in a mix with everyone's, and don't say whose is whose. or just say skip
  trav [DM→Dad]: hey, Trav here from the "lisbon" chat. what do you like on a trip?
        pace, food, must-dos, hard no's. a few words is plenty, like "slow mornings, seafood, no clubs"
        i use it in a mix with everyone's, and don't say whose is whose. or just say skip
Dad: trav, what can you do?
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
Dean: @trav I paid €40 for dinner
  trav: logged: €40 dinner on Dean · €40 of €1,500 so far
        reply "undo"
Dad: @trav what do I owe?
  trav: one family pot, nothing to settle. €40 so far · €40 today
        food €40
        Dean's paid €40
        €1,460 of the €1,500 budget left, about €292 a day for 5 days
Dad: @trav balances
  trav: €40 on the family tab so far · €40 today
        food €40
        Dean's paid €40
        €1,460 of the €1,500 budget left, about €292 a day for 5 days
Dad: @trav how much have we spent?
  trav: €40 on the family tab so far · €40 today
        food €40
        Dean's paid €40
        €1,460 of the €1,500 budget left, about €292 a day for 5 days
Dean: @trav $40 for the museum
  trav: what was the museum in euros? the tab's in EUR and i can't convert $40 yet
Dean: 37
  trav: logged: €37 museum on Dean · €77 of €1,500 so far
        reply "undo"
Dean (DM): how much have we spent?
  trav [DM→Dean]: €77 on the family tab so far · €77 today
        food €40 · activities €37
        Dean's paid €77
        €1,423 of the €1,500 budget left, about €284 a day for 5 days
Dean: @trav get us 2 tickets for fado tonight
  trav: i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves
Dean: @trav €25 for the fado tickets, we booked them
  trav: logged: €25 fado tickets on Dean · €102 of €1,500 so far
        reply "undo"
=== server stop #1 ===
=== server boot #2 ===
Dean: @trav how much have we spent?
  trav: €102 on the family tab so far · €102 today
        food €40 · activities €37 · tickets €25
        Dean's paid €102
        €1,398 of the €1,500 budget left, about €279 a day for 5 days
Dean: @trav delete the dinner
  trav: undone: €40 dinner on Dean, it's off the tab · €62 of €1,500 so far
Dean: @trav delete the museum
  trav: undone: €37 museum on Dean, it's off the tab · €25 of €1,500 so far
Dean: @trav delete the fado tickets
  trav: undone: €25 fado tickets on Dean, it's off the tab · €0 of €1,500 so far
Dean: @trav how much have we spent?
  trav: nothing on the family tab yet
        €1,500 of the €1,500 budget left, about €300 a day for 5 days
##### DAY 1
-- 2026-12-13T08:00:00.000Z --
-- 2026-12-13T10:00:00.000Z --
  trav: morning, day 1 in Lisbon ☀️ ideas for today:
        morning · a walk through a part of Lisbon you haven't seen yet
        lunch · a long, slow lunch somewhere local
        evening · sunset somewhere with a view, then dinner
-- 2026-12-13T10:20:00.000Z --
Dean: @trav morning! we just landed
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
Dad(email) (DM): Hi Trav
  trav [DM→Dad(email)]: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
Dad(email) (DM): I like fado and seafood
  trav [DM→Dad(email)]: got it: fado, seafood. i'll plan around that. "@trav prefs" any time to see or change it
Dad(email) (DM): no museums
  trav [DM→Dad(email)]: added: no museums
Dean (DM): slow mornings please
  trav [DM→Dean]: got it: slow pace. i'll plan around that. "@trav prefs" any time to see or change it
-- 2026-12-13T10:45:00.000Z --
Dean: @trav what does everyone like?
  trav: what i got in DMs stays private, so i'll use it for ideas without listing it
Dean: @trav what does dad like?
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
-- 2026-12-13T11:30:00.000Z --
Dean: heading to the tile museum
-- 2026-12-13T12:40:00.000Z --
Dean: @trav I paid €18 for lunch
  trav: logged: €18 lunch on Dean · €18 of €1,500 so far
        reply "undo"
Dad: @trav €12 for the tram
  trav: logged: €12 tram on Dad · €30 of €1,500 so far
        reply "undo"
-- 2026-12-13T13:00:00.000Z --
Dad: just left the tile museum, so good
Dean: @trav $40 for the museum
  trav: what was the museum in euros? the tab's in EUR and i can't convert $40 yet
Dean: 37
  trav: logged: €37 museum on Dean · €67 of €1,500 so far
        reply "undo"
-- 2026-12-13T13:30:00.000Z --
Dean: we are doing Sintra tomorrow
Dad: @trav I paid €45 for the taxi
  trav: logged: €45 taxi on Dad · €112 of €1,500 so far
        reply "undo"
Dean: @trav actually the taxi was €40
  trav: fixed: taxi €45 → €40 · €107 of €1,500 so far
-- 2026-12-13T14:00:00.000Z --
Dean: dad wants dinner at Ramiro tonight, I said no
Dean: @trav got a €5 refund for the lunch
  trav: refund: lunch €18 → €13 · €102 of €1,500 so far
Dean: @trav €9 for coffee
  trav: logged: €9 coffee on Dean · €111 of €1,500 so far
        reply "undo"
Dean: @trav undo
  trav: undone: €9 coffee on Dean, it's off the tab
Dad: @trav €8 for ice cream
  trav: logged: €8 ice cream on Dad · €110 of €1,500 so far
        reply "undo"
Dad: €7
  trav: fixed: ice cream €8 → €7 · €109 of €1,500 so far
Dean: @trav €3 for water
  trav: logged: €3 water on Dean · €112 of €1,500 so far
        reply "undo"
Dean: [tapback dislike on B10EB0B5-0000-4000-8000-000000000077]
  trav: undone: €3 water on Dean, it's off the tab
-- 2026-12-13T14:30:00.000Z --
Dad: the hotel guy said Belcanto is a must
-- 2026-12-13T16:00:00.000Z --
Dad: @trav lunch receipt, i paid [photo]
  trav: read it: Tasca Ti Ze, €46.50 on Dad
        on the family tab, nothing to split
        reply "yes" to log it
Dad: yes
  trav: logged: €46.50 lunch at Tasca Ti Ze on Dad · €155.50 of €1,500 so far
        reply "undo"
-- 2026-12-13T17:00:00.000Z --
Dad: @trav pastry receipt, i paid [photo]
Dean: @trav how much so far
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
  trav: read it: Kebab Rambla 24h, €62 on Dad
        on the family tab, nothing to split
        reply "yes" to log it
MEASURED: Dean's reply 2746 ms after his line; Dad's slow-photo card 15050 ms after the photo (404 for the first 10 s)
Dean: Dad: yes
Dad: “yes”
Dad: > yes
Dad: no
Dean: @trav how much have we spent?
  trav: €155.50 on the family tab so far · €109 today
        food €66.50 · getting around €52 · activities €37
        Dad's paid €105.50, Dean €50
        €1,344.50 of the €1,500 budget left, about €268 a day for 5 days
-- 2026-12-13T18:00:00.000Z --
Dean: @trav book us a table at Ramiro at 8
  trav: i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves
-- 2026-12-13T23:50:00.000Z --
Dean: dinner at ramiro tonight was unreal
-- 2026-12-14T00:20:00.000Z --
Dad: @trav I paid €22 for the taxi back
  trav: logged: €22 taxi back on Dad · €177.50 of €1,500 so far
        reply "undo"
##### DAY 2
-- 2026-12-14T09:59:00.000Z --
-- 2026-12-14T10:00:00.000Z --
  trav: morning after, day 2 ☀️
        yesterday: 3 rides €74 on Dad · lunch €13 on Dean · museum €37 on Dean · +1 more
        also: ramiro
        €131 yesterday · €177.50 so far
        €1,322.50 of the €1,500 budget left, about €330 a day for 4 days
        ideas for today:
        morning · a slow breakfast, then wander
        evening · an early dinner somewhere local
-- 2026-12-14T10:05:00.000Z --
-- 2026-12-14T10:30:00.000Z --
Dean: @trav where did we eat last night
  trav: last night: dinner at ramiro (Dean said "unreal")
Dean: @trav what did we do yesterday
  trav: yesterday: tile museum (Dad said "so good") · dinner at ramiro (Dean said "unreal")
Dad: @trav have we been to the tile museum
  trav: yes, tile museum yesterday (Dad said "so good")
-- 2026-12-14T11:00:00.000Z --
Dean: its pouring, no Sintra today
Dad: staying in, reading at the hotel
##### DAY 3
-- 2026-12-15T10:00:00.000Z --
  trav: morning, day 3 ☀️ ideas for today:
        morning · a viewpoint early, before the crowds
        evening · an evening walk, then dinner wherever smells best
-- 2026-12-15T10:10:00.000Z --
Dean: @trav balances
  trav: €177.50 on the family tab so far · nothing today
        getting around €74 · food €66.50 · activities €37
        Dad's paid €127.50, Dean €50
        €1,322.50 of the €1,500 budget left, about €440 a day for 3 days
Dad: @trav budget 2000
  trav: trip budget is €2,000
        €1,822.50 of the €2,000 budget left, about €607 a day for 3 days
Dean: @trav budget 1200
  trav: trip budget is €1,200
        €1,022.50 of the €1,200 budget left, about €340 a day for 3 days
Dean: yes
Dean: @trav quieter
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
Dean: yes
Dad: @trav mornings at 9
  trav: a lead sets the morning time
Dad: yes
Dean: @trav mornings at 9
  trav: mornings at 9am from now on. next one tomorrow 9am
Dean: yes
-- 2026-12-15T11:00:00.000Z --
=== server stop #2 ===
-- 2026-12-15T11:05:00.000Z --
=== server boot #3 ===
-- 2026-12-15T11:06:00.000Z --
Dean: @trav how much have we spent?
  trav: €177.50 on the family tab so far · nothing today
        getting around €74 · food €66.50 · activities €37
        Dad's paid €127.50, Dean €50
        €1,022.50 of the €1,200 budget left, about €340 a day for 3 days
Dad: @trav have we been to the tile museum
  trav: yes, tile museum on sun (Dad said "so good")
Dean: @trav budget 1000
  trav: trip budget is €1,000
        €822.50 of the €1,000 budget left, about €274 a day for 3 days
Dad: “yes”
Dean: Dad: yes
Dean: yes
@trav how much so far
  trav: i'm not sure what you mean. say it again with what it cost and who paid, and i'll put it on the tab
-- 2026-12-15T20:00:00.000Z --
Dad: fado at Tasca do Chico tonight was beautiful
##### DAY 4
-- 2026-12-16T08:00:00.000Z --
=== server stop #3 ===
=== server boot #4 ===
-- 2026-12-16T12:31:00.000Z --
Stranger: hey all, who is this trav?
  trav [DM→Stranger]: hey, i'm Trav. i handle plans, ideas and the tab in "lisbon".
        heads up, i can read everything in the group chat, not just messages to me. i only reply when someone @'s me
        what should i call you?
Stranger: @trav what has dad been spending on?
Dean: @trav I paid €30 for the tuk tuk
  trav: logged: €30 tuk tuk on Dean · €207.50 of €1,000 so far
        reply "undo"
##### DAY 5
-- 2026-12-17T09:00:00.000Z --
  trav: morning, day 5 ☀️
        yesterday: tuk tuk €30 on Dean
        €30 yesterday · €207.50 so far, about €52 a day
        €792.50 of the €1,000 budget left, about €792 a day for the last day
        ideas for today:
        morning · a neighborhood you haven't walked yet, no plan
        evening · a slow dinner, then the long way home
-- 2026-12-17T10:00:00.000Z --
-- 2026-12-17T10:30:00.000Z --
Dad: STOP
  trav: got it, no more DMs from me and i'll ignore your messages here. reply START to undo
Dad: we loved the Time Out Market lunch
Dad: @trav how much have we spent?
Dad(email) (DM): how much have we spent?
Dean: @trav I paid €16 for the pasteis
  trav: logged: €16 pasteis on Dean · €223.50 of €1,000 so far
        reply "undo"
Dean: @trav delete my data
  trav: done, i deleted your private data.
Dean: @trav how much have we spent?
  trav: €223.50 on the family tab so far · €16 today
        getting around €74 · food €66.50 · other €46 · +1 more
        Dad's paid €127.50, Dean €96
        €776.50 of the €1,000 budget left, about €776 a day for the last day
-- 2026-12-17T21:00:00.000Z --
-- 2026-12-18T09:00:00.000Z --
-- 2026-12-18T10:00:00.000Z --
  trav: lisbon wrapped 🎉
        5 days · €223.50 on the family tab · about €45 a day
        getting around €74 · food €66.50 · other €46 · +1 more
        €776.50 under the €1,000 budget
        €22 on the big night, sun dec 13
        2 rides
        1 night on the tab · latest receipt 12:20am
        places: Tasca Ti Ze · tile museum
        awards 🏆 MVP Spender: Dad (€127.50) · Early Bird: Dean (3 mornings) · Uber Captain: Dad (2 rides)
        next trip? add trav to the new group chat, i'll take it from there
-- 2026-12-18T12:00:00.000Z --
-- 2026-12-18T19:00:00.000Z --
-- 2026-12-19T10:00:00.000Z --
```

## Transcript: 401 from the model (separate server, live model client with an injected transport that rejects with 401; no network)

```
=== server boot #1 ===
Dean: @trav hi
  trav: i can't reach my model because of a setup problem on my end, so i'm going quiet for now. no charge went through
        everything logged so far is saved. i'll be back once it's fixed
Dean: @trav where should we eat tonight?
Dad: @trav any ideas for tomorrow?
Dean: @trav I paid €10 for coffee
Dean: @trav how much have we spent?
  trav: nothing on the family tab yet
        €1,500 of the €1,500 budget left, about €300 a day for 5 days
  trav [DM→Dean]: hey, Trav here from the "lisbon" chat. what do you like on a trip?
        pace, food, must-dos, hard no's. a few words is plenty, like "slow mornings, seafood, no clubs"
        i use it in a mix with everyone's, and don't say whose is whose. or just say skip
  trav [DM→Dad]: hey, Trav here from the "lisbon" chat. what do you like on a trip?
        pace, food, must-dos, hard no's. a few words is plenty, like "slow mornings, seafood, no clubs"
        i use it in a mix with everyone's, and don't say whose is whose. or just say skip
Dean (DM): where should we eat?
  trav [DM→Dean]: i can't reach my model because of a setup problem on my end, so i'm going quiet for now. no charge went through
        everything logged so far is saved. i'll be back once it's fixed
Dean: we just left the tile museum, so good
-- 2026-12-14T10:00:00.000Z --

model calls: 7
```

Error log lines in that run: 5 identical lines, one per failed turn (3 shown). The fake key appears in no log line.

```
{"ts":"2026-12-13T12:00:00Z","level":"error","event":"model.misconfigured","kind":"config","status":401}
{"ts":"2026-12-13T12:00:00Z","level":"error","event":"model.misconfigured","kind":"config","status":401}
{"ts":"2026-12-13T12:00:00Z","level":"error","event":"model.misconfigured","kind":"config","status":401}
```

## Verified working in this run

- The server on a live BlueBubbles line (fake server on 127.0.0.1):
  - webhook with `?token=`, AppleScript sends with no thread;
  - photo download with the password, and a retry on 404 until the photo exists (15 s);
  - `attachment_waiting` releases the chat, so a text line is answered in about 2.7 s while a photo is still downloading.
- Runbook smoke test steps 3, 4, 5, 7, 8, 10 and 11, with the exact texts above. Steps 1 and 2 are addressed correctly; their content needs the live model.
- Family pot: no owes, each, transfer arrow, payment app or "settle up" in any of the 69 outbound messages. The "→" appears only in the runbook's own `fixed:`/`refund:` lines.
- EUR only: the `$40` amount is asked about, never converted; the answer `37` is logged as €37.
- Corrections:
  - "actually the taxi was €40";
  - a reply `€7` to a logged line;
  - a refund;
  - `@trav undo`;
  - 👎 on a logged line;
  - "delete the <thing>" ×3.
- Bookings off: the exact single line for "get us 2 tickets" and "book us a table". A stated price is still logged.
- Prefs:
  - one DM each, to the first handle;
  - Dad's answers from his email alias count as Dad;
  - no repeat after 3 restarts;
  - nothing private in the group.
- Unaddressed chatter gets no reply. The journal records the tile museum, Ramiro (the 23:50 line) and Sintra (planned, then off). Belcanto (reported by the hotel guy) is never recorded.
- Journal answers (last night, yesterday, have we been) never claim Sintra or Belcanto.
- Mornings:
  - exactly one per day, at 10:00 Lisbon with the process on Pacific time;
  - the first day is ideas only;
  - the recap list is right (the 00:20 expense counts in "yesterday");
  - "also:" journal places;
  - ideas never repeat over 4 mornings and name no visited place;
  - "mornings at 9" is lead-only and takes effect the next day.
- Restarts:
  - the same morning is not re-sent;
  - the tab, journal, settings (budget, 09:00) and prefs survive;
  - a 12:30 restart after a missed morning sends nothing and logs `morning.lost` at error level (`reason: stale`).
- A stranger gets one setup DM, and their question about Dad gets silence.
- STOP from Dad's phone:
  - one confirmation;
  - his later group lines are not answered or journaled;
  - a DM from his email alias is ignored too;
  - nothing more is sent to him.
- `@trav delete my data` deletes and answers. No prefs DM is sent again afterwards.
- Wrapped: totals checked by hand, a budget line, no debt award, no "owes".
- 401: one honest line per lane, then quiet. `model.misconfigured` errors with `status: 401`, no key in the logs. The scheduled morning stays silent.
- No log line contains a handle, the BlueBubbles password, a place or message text.
- `pnpm check`, `pnpm demo:barcelona` (58/58) and `pnpm eval` (0 safety failures) all pass.

## Cannot be verified without the real mini

- Real BlueBubbles webhook and REST shapes:
  - `new-message` and `updated-message`;
  - participant events (the fake already shows `participant-added` arriving without an address);
  - `any;-;` DM guids;
  - how Dad's Apple ID alias is actually reported;
  - attributedBody mentions.
- HEIC: whether this BlueBubbles server converts camera photos to JPEG on download (runbook step 17.3), and real transfer timing.
- Live model behaviour, which decides what each of these does on the trip:
  - every line that fell back to the offline not-sure reply here: "@trav hi", "what can you do?", "Hi Trav", "what does dad like?", "how much so far", "quieter", "morning! we just landed";
  - real receipt reading by vision, including the printed date (S1);
  - the fast-model journal pass (C9);
  - live morning ideas built from the private prefs (fado, seafood, no museums, slow mornings) without revealing whose they are;
  - model-first parsing of expense lines (S4).
- Web search: whether the API accepts the requests (`TRAV_WEB_SEARCH=on` made no call offline), its cost accounting, and the 3-per-answer and 40-per-chat-per-day caps against the real API.
- AppleScript send timing and order in Messages, delivery of DMs to an email handle, and Apple flagging a new account as spam.
- The real system clock and launchd restarts (`KeepAlive`, the 30 s throttle), power-loss recovery, and log rotation.
- The Console workspace limit and real `spend.json` accounting.
