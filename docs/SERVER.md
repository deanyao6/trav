# apps/server: Trav on a relay line (T-188, D-056)

One long-running process is Trav on an iMessage relay line. It's meant to run on the relay Mac (BlueBubbles, docs/DEPLOY_IMESSAGE.md) or a vendor-hosted line (Photon, Sendblue; docs/RELAY.md), and it can be containerized for Fly.io or Render later. It owns:

- the HTTP endpoint (below);
- the runtime: `createTravRuntime` over SQLite (`node:sqlite`, T-185);
- the relay channel: `createRelayFromEnv`, the in-process fake relay unless every live gate is set, behind T-071 pacing;
- the scheduler on the real clock: Morning After, daily settle-up, digests, card imports, expiries and Wrapped, drained every `TRAV_SERVER_TICK_MS` (default 30 s, minimum 1 s) and once at boot to catch up;
- STOP / START and "@trav delete my data" (docs/PRIVACY_TEXTING.md);
- JSON logs on stdout.

**Nothing here calls a live service.** The line stays on the fake relay unless `TRAV_RELAY_LIVE=1`, the vendor key and `TRAV_RELAY_LINE` are all set (docs/RELAY.md, "Going live"). The model stays offline under `TRAV_OFFLINE=1`. `--demo` forces the fake relay whatever the env says.

## Run it

```sh
TRAV_OFFLINE=1 pnpm server:demo     # Barcelona on the fake relay, own DB (.trav/server-demo.sqlite), clock from the Razzmatazz moment
TRAV_OFFLINE=1 pnpm server          # the line; groups from TRAV_SERVER_GROUPS
```

With the demo running, play a member's line through the signed webhook path:

```sh
curl -s 127.0.0.1:5181/healthz
curl -s -X POST 127.0.0.1:5181/dev/say -H 'content-type: application/json' \
  -d '{"from":"mem_dean","text":"@trav get the 5 of us Razzmatazz tickets, Henry'"'"'s sick"}'
```

The reply lists what went out on the wire: the receipt in the group and five ticket DMs with a QR each. The demo's database persists, so stop and restart and the tab is still there. Delete `.trav/server-demo.sqlite` to start over.

The server reads its env from the shell, then loads the repo's `.env` at startup with Node's built-in `process.loadEnvFile` (T-228, `src/env.ts`). A variable already set in the shell wins over the file, `--demo` never reads `.env`, and nothing logs a value (the startup line says only `env: file` or `env: shell`). Relative `TRAV_SERVER_DB` and `TRAV_SERVER_GROUPS` paths are read from the repo root, whatever directory the process starts in.

**Running it for real on the Mac mini** (launchd, `scripts/trav-start.sh`, the `pnpm server:doctor` preflight, the Lisbon groups file): [docs/MACMINI.md](MACMINI.md).

```sh
pnpm server:doctor            # preflight: names and pass/fail only, sends nothing, exits 1 on any fail
pnpm server:doctor --chats    # BlueBubbles group chat GUIDs, participant counts, handles masked to 2 characters
```

## Endpoints

| Path | What |
|---|---|
| `POST /relay/webhook` | The vendor's signed delivery → `RelayChannel.handleWebhook` (size cap, signature, dedupe). Unsigned or tampered: `401`; wrong method: `405` |
| `GET /healthz` | `{ ok, mode, vendor, model, bookings, groups, jobs, queued, uptimeS }`, with counts only and no personal data. `503` if the database can't be read |
| `POST /dev/say` | **Demo and loopback only** (`404` otherwise). `content-type: application/json` is required (`415` otherwise). Body: `{ from: <memberId>, text, dm? }` → the fake relay signs it as that member → the webhook path |

The `Host` header must be loopback or one of `TRAV_SERVER_PUBLIC_HOSTS`. Anything else gets `403`. Any request with an `Origin` header gets `403`, except `GET /healthz`. Browsers send `Origin`; vendor webhooks and curl don't. So a web page open in a browser on the same Mac can't drive Trav, and the JSON requirement means no CORS "simple request" (text/plain, a form) reaches `/dev/say`.

**Shutdown.** On SIGINT / SIGTERM the server stops the scheduler and the listener, finishes the turn in progress, then ticks the pacing queue for up to 5 s so queued ticket DMs and recaps can go out. Anything still queued after that is lost (the queue isn't stored), and it's logged as `send.lost_on_close` with a count.

## Bookings: off on a live line (T-227, D-058)

Every booking provider behind Trav (tickets, flights, lodging, payments) is still a mock with fixture inventory. On a real line Trav must never pretend, so the server decides `bookings` at startup:

| Line | `TRAV_BOOKINGS` unset | `off` | `on` |
|---|---|---|---|
| live (`relayConfig.live`) | **off** | off | **refused at startup** (`server.failed`, the reason names the variable) |
| fake relay, `--demo` | on | off | on |

With bookings off: a booking ask ("@trav get us tickets", "book a table", "find flights") gets one honest line (can't book from this chat yet; ideas, the tab, and logging what the group books itself). A 👍, "yes", Approve or "not me" on a card from before the switch closes that card with one line, nothing bought. "Where should we eat / what should we do" goes to the live model's own knowledge as ideas (offline: one honest line). The model is offered no booking or search tool, the mock places catalog is never shown, no ticket or QR DM goes out, and the runtime's executor, proposal service, approval handler and providers are refusing ones (`packages/agent/src/booking/disabled.ts`): even a path the loop missed writes `booking.refused_disabled` and buys nothing. Expenses (chat and receipt photo), balances, settle-up, recaps, memory and onboarding are unchanged. `/healthz` and the `server.started` log line both show `bookings: on|off`.

## Nothing mock on a live line (T-235, D-066)

The runtime wires other mock data sources by default too. On a live line the server turns each one off, so nothing a member sees is made up:

| Source (`createTravRuntime` default) | Live line | Fake relay, `--demo` |
|---|---|---|
| Tickets, flights, lodging, payments (fixture inventory) | refused (bookings off, T-227) | on |
| Places catalog (fixture venues) | not wired (bookings off) | on |
| FX rates (`createMockFxRates`, a fixture table) | **none**: "$40 for the museum" is not logged; Trav asks once "what was the museum in euros?" and logs the answer. `TRAV_FX=fixture` is refused at startup. `TRAV_FX=live` (T-261): real ECB reference rates (Frankfurter), falling back to the ask | fixture (`TRAV_FX=none` turns it off; `live` is allowed too) |
| Card transactions (`createMockTransactions`, Plaid-shaped) | **none**: no provider, no `card_import` job ever scheduled | on |
| Shared album, email receipts | **none** (neither is wired by the server; the runtime also refuses them) | album none, email caller-driven |

With imports off, "card import on", "email import on" and "photos on" get one honest line and change nothing, and the settings view doesn't list them. `/healthz` and the `server.started` log show `fx: live|fixture|none` and `imports: mock|none`; `pnpm server:doctor` reports them as the `live sources` check.

## Who it answers

- A chat that isn't provisioned gets no answer at all.
- In a provisioned chat, an unknown number is a **newcomer** (T-170, D-055; docs/DEPLOY_IMESSAGE.md §6a): it's on no split, plan or approval, and it can't book, approve or pay. The first time it speaks, or 10 minutes after it's added if it stays quiet, Trav sends it exactly one setup DM at its own address. The DM says Trav reads the group, then asks what to call them and whether they're 18 or over. Once they answer, the newcomer is a member. Nothing from that DM is posted in the group.
- A DM goes only to one of that member's own addresses (`resolveContact`), for an active member or a newcomer still in setup. Never the line itself, never an address bound to another member, and never someone who left.
- **One person, several handles (T-231, D-061).** iMessage reports whichever handle someone's device used: their phone number on the iPhone, an Apple ID email on an iPad or Mac. A provisioned member can list all of them (`addresses`). Every listed handle is that member: an inbound message, tapback or tap from any of them is theirs (rewritten to their first address before STOP, "delete my data" or the agent see it), a roster change never marks them as left while another of their handles is still in the chat, another of their handles joining is not a newcomer, and a DM goes to the handle they last spoke from (stored, so it survives a restart), else the first. A handle that isn't listed is a newcomer, as above, even if it's really a member's: `pnpm server:doctor --chats` flags every participant of a provisioned chat that matches no listed address. Adding a handle to the file takes effect on restart; a newcomer row that never finished setup under that handle is removed then (one that did finish is left as is and logged as `aliases.merged`). Addresses are normalized the same way on every side: emails lowercased, phone numbers without spaces, dashes, dots or parentheses, the `+` kept.

**Groups file** (`TRAV_SERVER_GROUPS`, JSON, strictly validated; an error names the field, never its value):

```json
{ "groups": [ {
  "groupId": "grp_lisbon", "name": "lisbon", "chatId": "<the relay's chat id>", "currency": "EUR",
  "perPersonAutoCapMinor": 6000,
  "members": [
    { "memberId": "mem_dean", "name": "Dean", "addresses": ["+1...", "dean@..."], "birthDate": "1995-01-01", "role": "lead" },
    { "memberId": "mem_dad", "name": "Dad", "address": "+1...", "birthDate": "1960-01-01" }
  ],
  "trip": { "tripId": "trip_lisbon", "name": "lisbon", "city": "Lisbon", "countryCode": "PT",
            "timeZone": "Europe/Lisbon", "startDate": "2027-05-01", "endDate": "2027-05-05",
            "splitStyle": "family", "budgetMinor": 150000 }
} ] }
```

Each member has `address` (one handle) or `addresses` (up to 5: a phone and Apple ID emails), or both; the first one is the member's id in the stores. Provisioning is idempotent: a group, member or trip already stored is left as is, so editing the file never rewrites history. The one exception is `addresses`: the alias list is read from the file at every start. Without `birthDate` a member's age is unknown, which means no roast mode and family-safe suggestions.

`trip.splitStyle` (T-226, D-060) is optional. Use `"friends"` (the default) to split evenly, with balances and settle-up. Use `"family"` for one pot: Trav reports totals, categories, who paid (as information only) and the budget, and never says who owes whom. Without `splitStyle`, a trip with someone under 18 starts as one pot. `trip.budgetMinor` is optional too: the whole-trip budget in the group currency's minor units (`150000` = €1,500). Both fields also fill in a stored trip that doesn't have them yet. A choice made in chat ("@trav split evenly", "@trav budget 2000") is never overwritten by the file.

## What survives a restart

Everything in the SQLite file: groups, members, trips, the ledger, bookings, audit, the agent's runtime state and dedupe keys, and the scheduler queue (T-185, D-054). On top of that, the relay's dedupe keys (`seenKeys('relay')`), the vendor id → Trav id map (so a 👍 on a card posted before the restart still approves it), the chat rosters, the opt-out list and its HMAC key, and tickets held for opted-out members. Pacing counters and the pacing queue are in memory: a restart resets the day's send count, and a send still queued after the shutdown drain is lost.

## Env

| Variable | Meaning |
|---|---|
| `TRAV_RELAY_PORT` | Port (default 5181) |
| `TRAV_SERVER_DB` | SQLite path; must sit under a `.trav/` directory (default `<repo>/.trav/trav.sqlite`) |
| `TRAV_SERVER_GROUPS` | Groups file |
| `TRAV_SERVER_TICK_MS` | Scheduler tick (default 30000, minimum 1000) |
| `TRAV_SERVER_PUBLIC_HOSTS` | Extra accepted `Host` names (the tunnel's or platform's hostname), comma-separated |
| `TRAV_SERVER_DEPLOY` + `TRAV_SERVER_HOST` | Containers only: `TRAV_SERVER_DEPLOY=1 TRAV_SERVER_HOST=0.0.0.0`. Without both, the server binds 127.0.0.1 and refuses any other host |
| `TRAV_BOOKINGS` | `on` or `off` (T-227). Unset: off on a live line, on otherwise. `on` on a live line is refused (see "Bookings" above) |
| `TRAV_FX` | `live`, `fixture` or `none` (T-235, T-261). Unset: none on a live line, fixture otherwise. `fixture` on a live line is refused. `live`: ECB reference rates from api.frankfurter.dev, cached per pair and date in the runtime state table; a rate that can't be had falls back to the `none` ask. `live` makes real HTTPS requests to the rates service even off a live line (`--demo`, the fake relay) and with `TRAV_OFFLINE=1`: offline mode is about the model only. Tests never set it without a recorded-answer fetch |
| `TRAV_FX_URL` | The Frankfurter base URL for `TRAV_FX=live` (T-261). Empty: `https://api.frankfurter.dev/v2`. https only, no query, fragment or credentials; anything else is refused at startup and fails the doctor's `live sources` check |
| `TRAV_WEB_SEARCH` | `on` or `off` (T-233, D-062; default off, always off offline). With `on`, group suggestion and current-info asks may use the server web search tool with read-only tools only. Tunables: `TRAV_WEB_SEARCH_MAX_PER_TURN` (3), `TRAV_WEB_SEARCH_MAX_PER_DAY` per group (40), `TRAV_WEB_SEARCH_BLOCKED_DOMAINS`, `TRAV_WEB_SEARCH_USD_PER_SEARCH` (0.01), `TRAV_WEB_SEARCH_TOOL`. Logs `websearch.*` events (hosts, pattern names, counts); injection hits also go to `.trav/injection-log.jsonl` |
| `TRAV_HOLIDAYS` | `none`, `static` or `live` (T-262). Unset: none on every line (every message as before). `static`: the bundled fixed-date fallback table (TC, PT, ES; 2026–2027), no network, allowed on a live line (real dates, nothing made up). `live`: Nager.Date at `TRAV_HOLIDAYS_URL` (https only, default `https://nagerholidays.com/api/v4`; endpoint and shape **unverified**, see docs/QUESTIONS.md), the static table while it fails; `TRAV_OFFLINE=1` turns it into `static`. Adds one morning line on the eve and the day of a nationwide public holiday and answers "is tomorrow a public holiday?". `/healthz` and `server.started` carry `holidays`; logs `holidays.fetched` / `holidays.failed` (country and year, a count or a code); `pnpm server:doctor` has a `holidays` line |

Plus the relay's own variables (docs/RELAY.md) and the model's (`.env.example`). The startup log names which are set, never their values.

## Logs

One JSON object per line: `ts`, `level`, `event`, and then only fields from a fixed allowlist (`log.ts`). Strings that aren't id-like (a `+`, an `@`, a quote, a newline, an emoji) become `[redacted]`. So message text, phone numbers, emails, secrets and env values can't reach a log by accident. A relay send failure is logged by type only, because its detail is the vendor's error text.

## Deploying later (Fly.io or Render)

Not done in v0, and nothing here is wired to a platform. What it takes:

1. A container running `node --import tsx apps/server/src/main.ts` with `TRAV_SERVER_DEPLOY=1 TRAV_SERVER_HOST=0.0.0.0`, and `TRAV_SERVER_PUBLIC_HOSTS` set to the app's hostname.
2. A persistent volume mounted at a path that contains `.trav/` (for example `/data/.trav/trav.sqlite` via `TRAV_SERVER_DB`). One instance only: the runtime is single-writer over its file (D-054 §7).
3. Secrets in the platform's secret store, never in the image.
4. `GET /healthz` as the platform's health check.
5. Still open before real members on a paid line (Photon, Sendblue): a real `https:` media host for QR images, and inbound attachment downloads into `.trav/attachments/` (docs/RELAY.md); and, for every line, a legal read of docs/PRIVACY_TEXTING.md. A BlueBubbles line already has both: QR codes go up as uploads from bytes, and members' photos are downloaded from the server into `.trav/attachments/` (T-229, docs/DEPLOY_IMESSAGE.md §7).
