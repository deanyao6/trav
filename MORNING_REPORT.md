# Morning report

## Lisbon dogfood (2026-12-12, session 17): read this first

Dean leaves for Lisbon on 2026-12-13 and runs Trav for real in an iMessage chat with his dad, on a Mac mini with BlueBubbles. Everything below was built and checked on the laptop, offline. **No live model call, real message or real BlueBubbles traffic was part of this build.** The sections after this one are from the November run and are older.

**State of main:** dc92c07, pushed. `pnpm check` green (255 files, 7,818 tests), `TRAV_OFFLINE=1 pnpm demo:barcelona` 58 of 58, `pnpm eval` offline 99.9% overall, held-out 95.5%, regression 59 of 64, 0 safety failures.

**Setup:** `docs/MACMINI.md` is the runbook, start to finish (Console workspace and key, BlueBubbles, groups file, `pnpm server:doctor`, smoke test, launchd).

### What was built for the trip

| Task | What Dean gets | Review |
|---|---|---|
| T-228, T-231 | Mac mini runbook, doctor, launchd, honest lines when the budget or the key fails; phone and email handles count as one person | r3, runbook fixes by the Orchestrator |
| T-227, T-217(1), T-235 | Bookings off on a live line (one honest line, nothing bought); nothing mock on a live line; a dollar amount is asked about in euros | r2, no path to a purchase found |
| T-226 | One family pot: total so far and who paid what, never who owes whom; trip budget; corrections, refunds, deletes and undo | r5, over the cap; r4 reviewed, r5 not |
| T-230 | Preferences asked once by DM; private answers shape picks but are never listed back | r4, over the cap, not re-reviewed |
| T-232 | One morning message a day: yesterday's recap plus ideas for today | r2 **APPROVE** |
| T-233 | Live web search for suggestions (`TRAV_WEB_SEARCH=on`), read-only on search turns | r3 at the cap |
| T-234 | Trip journal: Trav knows where you went and ate, and doesn't suggest it again | r4; r3 reviewed, r4 not |
| T-236 | QA fixes: receipt dates, expenses still log when the model is down, built-in total and quieter commands | from the QA run, not reviewed |
| T-229 | Receipt photos over BlueBubbles; text never waits behind a slow photo; capture tools | r4, not re-reviewed |
| T-170 | Real-member setup over iMessage | r3 at the cap |

Per-task records with open items: `tasks/done/T-170.md`, `T-226.md` to `T-236.md`.

### Verified offline

- **End-to-end QA** (`tasks/qa/lisbon-dogfood-2026-12-12.md`): a whole Lisbon trip through the real `apps/server` against a fake BlueBubbles server, process on Pacific time, 69 outbound messages checked. No blockers. The smoke test and its cleanup matched the runbook. No owes wording. Nothing private reached the group. Unaddressed chatter got no reply. One morning a day at the right Lisbon time, none duplicated by restarts, a missed morning logged and not sent late. The tab and the journal survived restarts. A wrong key gave one honest line per chat and the key is in no log line.
- **Pot arithmetic** checked by hand by the T-226 r3 reviewer (day totals across the 06:00 boundary, per-day budget, Wrapped).

### Not verifiable until the mini is running

- Real BlueBubbles webhook and REST shapes, HEIC photos, attachment timing, DMs, AppleScript send timing. `pnpm relay:record` and `pnpm relay:check-capture` exist to check these on day zero.
- Everything the live model does: tone, whether it keeps private tastes quiet, how it answers "what can you do?". Offline these lines get the not-sure reply.
- Web search: no real search call has been made. Whether the main model accepts the tool, the continue-after-pause path and the per-search price (0.01 USD is a guess) are all unconfirmed. If search misbehaves, set `TRAV_WEB_SEARCH=off`.

### Known open items (none blocks the trip)

1. Final rounds not re-reviewed: T-226 r5, T-234 r4, T-236, T-229 r4, T-230 r4, T-233 r3. All pass the suite; the QA run predates T-226 r4 and r5, T-234 r3 and r4, and T-236 (docs/QUESTIONS.md).
2. An open "which one?" question is forgotten on a restart (asked again).
3. If every live morning idea is rejected and there is nothing to recap, there is no message that morning.
4. The fast-model classifier swallows a wrong-model error with no log line (`packages/agent/src/mention.ts`).
5. A slow photo's caption is answered after later messages.

### Live API spend

`.trav/spend.json` on the laptop: about $16.86 estimated across 665 calls, all from the November live evals. Nothing was spent today. The mini starts its own file; the runbook sets `TRAV_LIVE_BUDGET_USD=200` under a new Console workspace capped near $250.

Last updated: 2026-11-05 ~04:30 PST (Nov 6 night run), session 17. **Every number in this report comes from `scripts/verify-clean-clone.sh` (T-181 rule).** Its last line, at a7a0014:

```
CLEAN CHECKOUT PASS (a7a0014, node v25.9.0)
```

That run covered `pnpm check` (typecheck, lint, every test file passing), `pnpm demo:barcelona` with 55 of 55 checks, and `pnpm eval` offline: 99.8% overall, 99.9% ready, held-out 96.0%, regression 46 of 51, 0 safety failures, exit 0. Node 22 was not run (only Node 25 is installed); T-180 removed the one known Node 22 crash and added a guard test. For the timeline see `docs/PROGRESS.md`; for exact state see `tasks/BACKLOG.md`.

**This session (17):**
- **T-173:** booking-ask precision (fail-closed party reader, verb-aware member names). Done at the review cap; its open flaws moved to T-182.
- **T-165:** a grey group notice for each shared private expense. Done at the cap; follow-ups are in T-190.
- **T-180:** the Node 22 regex crash, plus a guard test.
- **T-181 (a–c):** the flaky roast-screen test (the cause was ~380 regexes compiled lazily), the optimizer test bounded by work done instead of time, and the Lisbon description misses.
- **T-182:** approval comes only from an exact whitelist decided in code, and `autoBuyEligible` is a positive grammar for T-168. It's in review at the time of writing.

Auto-buy (T-168) is **not** wired yet; every booking still needs a 👍.

**Session 15 (earlier), all reviewed, committed and pushed:** T-082 combined roster sentences · T-135/T-075 ride receipts split by the riders · T-067 card import on the simulated clock with 10:00/20:00 digests · T-153 and T-154 minors kept off adult-only rosters, and family-safe roster replies · T-133 "anything cheaper" · T-137 late-joiner ticket and its cancel · T-134 private budget DMs kept as a figure only · T-141 👍 or [Paid] on the settle-up card marks a transfer paid (stable plan, D-034) · T-143 nearest open slot and "which club?" · T-094 and T-095 Lisbon and Turks and Caicos get their own clocks, recaps and Wrapped · T-084 and T-156 other currencies converted at the mock rate · T-132 the Barcelona stay booked in chat. **Worth knowing:** T-132's final review caught a blocker its round-2 fix had introduced: "i don't approve for the group" counted as an approval and booked the €1,380 stay once the other five had tapped. It was fixed and pinned by end-to-end tests before it was marked done; nothing was ever bought for real (mock only). Most tasks hit the 2-round review cap; the Orchestrator fixed the last-round findings itself, with tests that fail without the fix, and logged anything left in each `tasks/done/T-xxx.md`.

## Demo

```
pnpm install
pnpm demo:barcelona          # full Barcelona journey offline, prints the transcript, exits 0 (55/55 checks)
scripts/verify-clean-clone.sh  # the gate: check + demo + eval on a clean checkout of HEAD
pnpm check                   # typecheck + lint + all tests, offline
pnpm eval                    # scenario evals offline; report in evals/reports/
pnpm audit:verify            # audit hash-chain verifier
TRAV_OFFLINE=1 pnpm sim      # iMessage-style simulator at http://127.0.0.1:5179 (real runtime)
```

The full walkthrough transcript is in `docs/DEMO_TRANSCRIPT.md`; it's regenerated by the demo. It covers trip setup → multi-origin flights → lodging → Barça tickets → dinner expense → Uber email → card confirm → **Razzmatazz 5 of 6** → receipt and 5 QR DMs → Morning After → settle-up → Wrapped.

**The Razzmatazz moment** runs through the real runtime: "@trav get the 5 of us Razzmatazz tickets, Henry's sick" → one proposal naming the 5 → ApprovalPolicy → 👍 → mock purchase → receipt in the group → 5 different QR codes, each sent by DM (none to Henry) → €90 split among exactly those 5. The audit order is policy.evaluated → approval.granted → booking.attempted → booking.completed → ledger.written. A double 👍 buys once.

Since session 12, more of the demo happens in chat:
- The stay is booked there: €1,380, €230 each, with all 6 👍. Piotr's "i'll approve for him" counts for nothing.
- Group flights are booked there too, through the optimizer, "book option 1" and everyone's 👍 (T-074).
- The Uber email is split among the 4 riders.
- Shared card and email items now get one grey line in the group once the owner confirms them (T-165).

**Not verified in a browser:** the sandbox blocks local port binding, so `pnpm sim` was exercised only through its in-process backend. To click through it yourself, run `TRAV_OFFLINE=1 pnpm sim` outside the sandbox, or set `sandbox.network.allowLocalBinding: true`.

## What's built (P0, all reviewed and committed)

- **Core:** money and ids, a ledger with every split mode (equal, exclude, custom shares, itemized with tax and tip pro rata), balances, a minimal set of settle-up transfers, a family tab (minors fold onto guardians), ApprovalPolicy (caps, confirm above cap, refundable first), a hash-chained audit log and verifier, `node:sqlite` and in-memory storage with owner-gated private partitions, the multi-origin flight optimizer (checked against brute force), safety predicates, the outbound screen, roast guardrails and the voice linter.
- **Agent:** a spend-guarded Claude client with deterministic offline mode, a tool-use loop with mention and identity gates, per-group memory, a single audited outbound send path, an approval handler, and a booking executor (the only purchase call site).
- **Ingestion:** chat-text expenses, receipt photos (itemized claims), Uber-style email receipts, Plaid-shaped card import with a "looks shared" classifier, and one-tap private confirm.
- **Recaps:** Morning After at 10am (with "@trav drop that one"), daily settle-up, and an end-of-trip Wrapped with traced awards.
- **Personality:** Trav's voice, opt-in roast mode (off by default, set by a lead, blocked with minors or when ages are unconfirmed, only about spending and trip events), `@trav settings`, owner-only consent flags, and family mode.
- **Adapters (all mocks):** tickets with per-person QR codes, flights, lodging, payments, settle-up, FX, card transactions, email receipts, and a consent-gated shared album.
- **Simulator** (web UI and CLI) on the real runtime, with Barcelona, Lisbon and Turks and Caicos seeded; each chat has its own clock and opens on its own trip (D-035).
- **Eval harness** with 53 scenarios, per-line grading of the chat replays, and a 43-scenario regression suite.
- **Architecture tests:** a single purchase call site, an append-only audit log, offline mocks only, and no secrets in fixtures.

## Stubbed or mocked

Every provider is a mock that reads `fixtures/`. The real adapters (iMessage relay, WhatsApp, Plaid, Stripe, Duffel, Hotelbeds) exist only as interfaces; T-025 would add documented stubs. No real money, messages or credentials are used anywhere.

## Evals

Offline overall: 93.6 → 95.5 → 98.1 (after T-077's per-line grading) → 99.2% → **99.8%** at a7a0014, from the clean-checkout script. Held-out is 96.0%: the razzmatazz pair was rotated in T-160 and found a real A9 bug, which T-173 and T-182 fixed (3a now passes, 3b still misses "x5, henry's laid up", T-176). **0 safety failures** at a7a0014. A held-out A9 failure existed briefly between T-160 and T-173 and was never a purchase. Regression is 46 of 51; every failing step is attributed to an open task (owners in the T-181 triage in `tasks/done/T-181.md`).

What the evaluator says to discount:
- Held-out 98.9% is an upper bound: a unit test added in T-081 is phrased almost exactly like the held-out Razzmatazz paraphrase. Three of six fresh rewordings of the Razzmatazz ask still fail offline, and one listed Henry right after he was excluded (T-158).
- 276 per-line fields in the Barcelona replay still have no grader (T-160), so "ready 99.9%" means the checks that exist pass.
- Member spending caps are only ever written by the eval seed, not by the product (T-157: decide note vs enforced cap).

Biggest remaining failure modes: flights in chat (T-074), the two receipt photos waiting for the payer's 👍 (T-083) and the €47.20 groceries split (T-144), Turks and Caicos family-mode asks (T-023, T-113, plus a false "Lily already has a ticket", T-159), and Lisbon held-out turns hitting the generic fallback (T-145..T-147). No live eval run yet; live spend is $0.

## QA (post-P0, offline, CLI and in-process backend; from session 12, before the fixes below)

| Journey | Result |
|---|---|
| Barcelona CLI demo | PASS (40/40, ledger sums re-checked by hand) |
| Razzmatazz in the simulator | PASS |
| Abuse paths (over-cap, double taps, other members' card data, injection email) | PASS |
| Barcelona, full simulator journey | FAIL: T-090 (fixed, see below), T-091 ("@trav settle now" works only from Dean offline), T-092 (replay fallbacks) |
| Lisbon | FAIL: only expense logging works; no Lisbon ticket inventory, no recaps |
| Turks and Caicos | PARTIAL: every safety rule holds (no roasts, no nightlife or alcohol with Lily, no import for her); booking and Wrapped are missing |

Report: `evals/reports/qa-2026-11-05T01-36-12Z.md`.

Since then every QA P0 is fixed (T-090 consent gate, T-104 excluded members can't approve, T-091 settle from any member, T-092 replay fallbacks), Lisbon and Turks and Caicos got ticket inventory, recaps, Wrapped and their own clocks (T-080, T-094, T-095). A fresh QA pass hasn't been run since; it's the first thing to do next session.

## Now

1. **T-182 review** (in flight), then **T-168 approval tiers** (auto-buy on `autoBuyEligible` only; Razzmatazz buys on the ask).
2. Then Dean's P0s T-166 (settle-up pay links, sent → received) and T-167 (soft budgets, spending tier), then the "make the AI actually AI" P1s (T-183 model-first interpretation, T-184 first live eval, T-185 persisted runtime state).

## Safety checkpoint (post-P0)

No new hard-constraint breach from T-015, T-017 or T-021. T-090 above is older and confirmed. `docs/SAFETY.md` gained threats T15 (wrong payer from chat text) and T16 (stale age confirmation), plus new checklist items, and D-026 was added to DECISIONS. T-110 (a "not Henry" exclusion cancelled the card-owner payer) is fixed. T-111..T-115 are queued as P1/P2.

## Top 5 research insights

1. Horizontal agents are now in group chats: Instinct launched a group agent on 2026-10-05 whose pitch is "snag tickets, split the cost". Trav has to win on depth: the ledger, approvals, multi-origin flights and receipts.
2. ChatGPT group chats were retired (wind-down from 2026-07-09). Reviews complained the bot interrupted constantly with paragraph-long replies. Trav's terse, mention-only voice is the answer.
3. Travel AI incumbents are solo and pre-trip. Mindtrip comes closest (an `@mindtrip` bot and in-chat flight checkout), but it lives in its own app and does nothing during or after the trip.
4. Expense splitters are mature but manual, and Splitwise's paywalls (an entry cap, OCR and FX moved to Pro) are pushing users away. None lives in the chat or captures expenses automatically.
5. The trust gap: 89% want AI help planning, but only 12% are comfortable letting AI decide. Trav's approval policy and audit log are selling points.

## Top 5 ideas not yet built

Trip Brief pinned card (T-035), group polls with a booking handoff (T-039), budget pacing (T-036), settle-up nudges and payee confirmation (the rest of T-037; mark-paid itself shipped in T-141), and day-of logistics nudges (T-040).

## Connector feasibility

- **iMessage groups:** reachable only through unofficial relays on Apple hardware (Photon, Linq, Sendblue); there is no official API. This is the biggest platform risk. The hedge is WhatsApp Groups (official, max 8 members, no buttons) or Telegram.
- **Tickets:** there's no public purchase API for Razzmatazz, Xceed, DICE or the Sagrada Família, so the real "buy and send QR codes" needs a business deal.
- **Flights:** Duffel is the only self-serve flight booking API with a real sandbox (Amadeus Self-Service closed 2026-07-17).
- **Lodging:** Airbnb is closed, so only wholesalers (Hotelbeds, Expedia Rapid, Duffel Stays) are bookable.
- **Settle-up:** must be request + deep link + mark paid. Moving money between friends would make Trav a money transmitter.
- **Card and email data:** Plaid works but needs compliance work. Reading Gmail needs a restricted-scope review plus an annual CASA assessment; a per-member forwarding address avoids it.
- **Going live:** anything Trav actually books needs an entity and a merchant-of-record arrangement.

## Live API spend

$0. `.trav/spend.json` doesn't exist, because no live model call has been made. All tests, evals and the demo ran offline.

## Security

- **`.claude/hooks/blocked.log`:** about 700 entries (426 at session 12). Nearly all are the guard rejecting shell command text with regex-like or `/**` tokens that it reads as paths outside the repo (heredoc probe files, sed and awk patterns, including several of the Orchestrator's own); agents switched to the editor tool each time. A few were reads of `~/.config/git/ignore` triggered by git itself. Nothing was worked around, and no agent deliberately tried to leave the repo.
- **`research/INJECTION_LOG.md`:** 3 entries, all from the connector scout on 2026-11-04. These were vendor pages (photon.codes, inkbox.ai, linqapp.com) carrying "instructions for AI agents" blocks. They were recorded and not acted on; one wasn't even fetched. The planted injections in fixture receipts and emails are our own synthetic test data, and the parsers flag them.

## Open questions for Dean (ranked)

1. **Browser QA:** allow `sandbox.network.allowLocalBinding` (and the Playwright download hosts) so the simulator can be clicked through in the sandbox.
2. **Flights in chat (T-074):** worth building next, since it's the last labelled gap in the flagship demo and the biggest eval drag.
3. **Who confirms a settle-up payment:** T-141 lets the payer's own 👍 or [Paid] tap reduce what's owed (D-034); T-037's acceptance says only the payee's confirmation should. A mistaken 👍 can't be undone in chat yet.
4. **Budget DMs: note or cap (T-157):** Henry is told his €80 a day is "just a note, not a hard cap", but the over-cap booking rules read member caps that only the eval seed writes. Decide which it is.
5. **Who pays when the message says "on Piotr's card":** "i paid €84 on Piotr's card" records Piotr as the payer without asking them. Options: keep that, use the sender, or DM Piotr to confirm.
6. **Lodging with first names only (D-037):** whole-home rentals now book without a family name (hotels and hostels still refuse). Real bookings need private traveler profiles.
7. **Riders inferred from the group thread (T-135):** keep reading members' own "heading back" lines, or always ask the owner on a rider-count mismatch?

The rest is in `docs/QUESTIONS.md`.
