# Running Trav on the Mac mini (T-228)

This is the runbook for running Trav live in one real group chat: Dean and his dad, for the Lisbon trip starting 2026-12-13. It uses a dedicated Mac mini, a new Apple ID, and a BlueBubbles server on the same Mac. Nothing is exposed to the internet. Do the steps in order. Background on the line itself: [DEPLOY_IMESSAGE.md](DEPLOY_IMESSAGE.md). The server: [SERVER.md](SERVER.md).

Some rules for the whole runbook:

- Never paste `.env`, the BlueBubbles password or the webhook URL into a chat, an issue or a screenshot. `pnpm server:doctor` and the server logs print variable names only, never values.
- Clone the repo into your home folder (`~/trav`), **not** into Desktop, Documents or Downloads. macOS privacy controls block background jobs from reading those folders.
- Every command below runs in Terminal on the mini, from `~/trav` unless it says otherwise.

**What Trav does on this line**, so nothing surprises you in the chat:

- **Bookings are off** (`TRAV_BOOKINGS`, step 5). Trav suggests and keeps the tab, never holds or buys anything; a booking ask gets one line saying so.
- **One family pot** (`"splitStyle": "family"` in the groups file, step 8). Trav keeps the total, the categories and who paid what, never who owes whom. An optional trip budget (`budgetMinor`, or "@trav budget 1500") adds "of €1,500" to the totals.
- **Euros only, nothing mock** (T-235). With no exchange rates on a live line, "$40 for the museum" isn't logged until you say what it was in euros, and there's no card, email or shared-album import. `/healthz` says `"fx":"none"` and `"imports":"none"`.
- **One preferences DM each** (T-230). The first time the group talks to Trav, each of you gets one DM asking what you like on a trip, unless the groups file already has your `preferences`. Your answer stays yours: the group only ever sees an unattributed blend.
- **Web search is optional** (`TRAV_WEB_SEARCH`, step 5). Off: ideas come from the model's own knowledge. On: it can check opening hours and what's on.
- **Birth dates** (step 8) decide the minors rules: without one, a person's age is unknown, so roast mode stays off and suggestions stay family-safe.
- **Receipt photos** need the checks in step 17 once.

## 1. macOS settings

Sign in as the Mac user that Trav will run under (a standard user, not an admin, is best).

1. **System Settings → Energy:** turn on "Prevent automatic sleeping when the display is off", "Wake for network access" and "Start up automatically after a power failure".
2. **System Settings → Users & Groups → Automatically log in as:** this user. Messages and BlueBubbles only run inside a logged-in session, so after a power cut the Mac has to log itself back in. macOS only offers automatic login while **FileVault is off**. This is your call: with FileVault off the mini comes back unattended after a power cut, but anyone with the machine can read its disk (the `.env` keys, the trip database). With FileVault on, someone at home has to type the password after every power cut before Trav comes back.
3. **System Settings → General → Software Update → Automatic updates:** leave "Download new updates when available" on, and turn off "Install macOS updates", so the mini doesn't restart into an update while you're away.
4. **System Settings → Lock Screen:** turning the display off is fine. Messages keeps running while the screen is locked.
5. Check from Terminal: `pmset -g | grep -E ' sleep|autorestart'` should show `sleep 0` and `autorestart 1`.

## 2. Apple ID and Messages

1. Create a **new Apple ID just for Trav**. Never use your personal one or your dad's. Turn on two-factor authentication and keep the recovery key offline.
2. On the mini, sign in to **Messages only**. Leave iCloud Drive, Photos and Keychain off.
3. Messages → Settings → iMessage: pick the address people will text (the Apple ID email, or a number if the account has one). That address is `TRAV_RELAY_LINE`.
4. Before Trav joins any group, send a few normal one-to-one messages between your phone and the new account. A brand-new account that only ever talks to a group is the pattern Apple flags.
5. Save the account as a contact named **Trav** on your phone and your dad's phone. If you save it under another name (say "Trav Bot"), put that name in `TRAV_RELAY_CONTACT_NAME` (step 5), so "Trav Bot, split dinner" counts as talking to Trav.

## 3. BlueBubbles server

1. Download the BlueBubbles server app on the mini from the project's official releases (bluebubbles.app), and check that it is the signed release.
2. Grant the permissions it asks for: **Full Disk Access** (to read the Messages database) and **Accessibility** (to drive Messages for sends). The first time it sends, macOS asks whether BlueBubbles may control Messages: allow it.
3. Set a long random **server password** (32+ characters from a password manager, **letters and digits only**: a `#` in it would be cut off in `.env`, step 5). That password is `TRAV_RELAY_API_KEY`. Note the server's port (1234 by default).
4. **Private API: leave it off.** It needs System Integrity Protection lowered. Without it Trav sends with AppleScript, sends no tapbacks and no threaded replies, and **asks for approvals as "reply yes"** instead of a 👍. Your own 👍 tapbacks still reach Trav either way. Keep `TRAV_BLUEBUBBLES_PRIVATE_API=` empty.
5. **Keep it local.** Don't turn on the app's Cloudflare or Ngrok proxy, and skip its Google / Firebase setup: Trav runs on the same Mac and nothing needs to reach BlueBubbles from outside. If the setup insists on a server address, use the local / LAN option.
6. Turn on the app's "start at login" setting (and its "keep Mac awake" option, if your version has one).

## 4. Clone, Node, pnpm, install

```sh
xcode-select --install                     # git, if it isn't there yet
# Homebrew from https://brew.sh, then:
brew install node pnpm gh                  # Node 22.13 or newer (Node 25 is fine); gh = GitHub's CLI
```

**Getting the private repo onto the mini.** The repo is private, so the mini has to be signed in to GitHub as you. You do this yourself, on the mini; nothing in this repo does it for you, and no agent ever should. Pick one:

- **GitHub CLI (easiest):** `gh auth login`, choose GitHub.com, HTTPS, "Login with a web browser", and follow the code it shows. It sets git up to use that login.
- **A personal access token:** on github.com → Settings → Developer settings → Fine-grained tokens, make one for this repo only, with **Contents: read-only**, expiring after the trip. Paste it when `git clone` asks for a password. Keep it in your password manager, not in a file in the repo.

Then:

```sh
cd ~ && git clone <the repo's HTTPS URL: github.com → the repo → Code → HTTPS> trav && cd trav
pnpm install --frozen-lockfile
TRAV_OFFLINE=1 pnpm demo:barcelona --quiet # sanity check: the offline demo runs, nothing live
```

`scripts/trav-start.sh` finds `node` in `/opt/homebrew/bin` (Homebrew) or `/usr/local/bin` (the nodejs.org installer). A Node that only lives in nvm or another version manager won't be found under launchd.

**What to copy from the old Mac: nothing.** A fresh clone has everything Trav needs; you make `.env` and the groups file on the mini (steps 5 and 8). **Don't copy `.trav/spend.json`**: the mini uses a new Console workspace that starts at $0 (see "Spend"), and the old file would only make the mini's guard stop early. Don't copy `.trav/trav.sqlite` either: the old Mac's database holds test groups, not the Lisbon chat.

## 5. `.env`

```sh
cp .env.example .env
openssl rand -hex 32        # the webhook secret: copy it into .env as TRAV_RELAY_WEBHOOK_SECRET
open -e .env                # edit in TextEdit
```

Set these and leave everything else as it is:

| Variable | Value |
|---|---|
| `TRAV_ANTHROPIC_API_KEY` | The key from the new `trav` Console workspace (see "Spend": set the workspace's limit before you make the key) |
| `TRAV_OFFLINE` | **empty** (`TRAV_OFFLINE=`). The example file says `1`, which means scripted replies |
| `TRAV_LIVE_BUDGET_USD` | `200` (with the workspace limit at $250; see "Spend" below) |
| `TRAV_MODEL`, `TRAV_FAST_MODEL` | Leave as in the example (`claude-sonnet-5-5`, `claude-haiku-5-5`). A wrong id makes every answer fail; the doctor warns on an id it doesn't know |
| `TRAV_CHANNEL` | `imessage_relay` |
| `TRAV_RELAY_VENDOR` | `bluebubbles` |
| `TRAV_RELAY_LIVE` | `1` |
| `TRAV_RELAY_API_KEY` | The BlueBubbles server password (step 3.3) |
| `TRAV_RELAY_WEBHOOK_SECRET` | The `openssl rand -hex 32` output |
| `TRAV_RELAY_LINE` | The Apple ID address Messages sends from (step 2.3) |
| `TRAV_BLUEBUBBLES_URL` | `http://127.0.0.1:1234` (BlueBubbles' port) |
| `TRAV_BLUEBUBBLES_PRIVATE_API` | empty |
| `TRAV_RELAY_CONTACT_NAME` | Only if you saved the contact under a name other than "Trav" |
| `TRAV_SERVER_GROUPS` | `deploy/groups.lisbon.json` (relative paths are read from the repo root) |
| `TRAV_BOOKINGS` | `off` (or empty, which means off on a live line). Trav plans and keeps the tab but never buys anything (T-227). `on` is refused: the server won't start |
| `TRAV_FX` | `live` to convert other currencies at the day's reference rate (T-261): "$40 for the museum" is logged as $40 with the euro amount, the rate and its date, fetched from api.frankfurter.dev (no key, free, at most one request per currency and day, cached in the database). A rate outside a sane range for the currency, or one that can't be fetched, means Trav asks for the amount in euros, as with **empty** (no rates at all, T-235). **Before you set `live`**, run `curl -s 'https://api.frankfurter.dev/v2/rate/eur/usd?date=2026-12-16&providers=ECB'` once and check it per docs/QUESTIONS.md (T-261): the date must be 2026-12-16 and the rate between 0.94 and 1.45. `fixture` is refused: the server won't start |
| `TRAV_FX_URL` | **empty** (the default `https://api.frankfurter.dev/v2`). Only if Frankfurter moves its path; https only, anything else and the server won't start |
| `TRAV_WEB_SEARCH` | `on` if you want ideas and "is it open" answers checked on the web (T-233). About 1 cent per search on top of tokens, at most 3 per answer and 40 per chat per day; it all counts toward `TRAV_LIVE_BUDGET_USD`. Leave empty for answers from the model's own knowledge |
| `TRAV_WEATHER` | `live` if you want weather answers ("@trav is it going to rain?") and a weather line in the morning message, from Open-Meteo (T-260). No key, no cost; only the trip's city or coordinates are sent, once per chat per day. **Open-Meteo's free tier is for non-commercial use only: resolve a paid plan before Trav has paying users.** Leave empty for no weather (the default on a live line). `fixture` is refused: the server won't start. `pnpm server:doctor` shows it on the live sources line |
| `TRAV_HOLIDAYS` | `static` if you want a public-holiday heads-up in the morning message ("heads up: tomorrow's Christmas Day, a public holiday here, so lots of places close. stock up or book today") and "@trav is tomorrow a public holiday?" answered (T-262). `static` is a built-in list of fixed-date national holidays (Turks and Caicos, Portugal, Spain; 2026 and 2027), no network. `live` asks the free Nager.Date API (country code and year only, once per country per year) and falls back to the list; **its endpoint is unverified: run the curl command in docs/QUESTIONS.md (T-262) before using `live`.** Leave empty for none (the default). `pnpm server:doctor` shows it on the `holidays` line |

**Values with a `#`:** in `.env`, an unquoted `#` starts a comment, so `TRAV_RELAY_API_KEY=abc#def` loads as `abc` and nothing tells you. Put any value that has a `#` (or a space) in double quotes: `TRAV_RELAY_API_KEY="abc#def"`. Simplest: make the BlueBubbles password from letters and digits only. A comment after a space (`TRAV_BOOKINGS=off # no buying`) is fine: it loads as `off`. `pnpm server:doctor` names any variable whose value has a `#` glued to it (never the value): a FAIL for a key, secret, password or token, a WARN otherwise.

The server reads `~/trav/.env` itself at startup. A variable that is already set in the shell wins over the file, so `TRAV_OFFLINE=1 ./scripts/trav-start.sh` is still offline. `--demo` never reads `.env`.

### Spend

Two limits apply, and they don't know about each other:

1. **The Console workspace limit, for every machine.** Make a **new** Console workspace named `trav` for the mini (console.anthropic.com; the menu names may differ a little), and **set its spend limit to about $250 before you make the key**, so the key never exists without a cap. Then create the API key in that workspace: that is `TRAV_ANTHROPIC_API_KEY`. The limit counts every call made with any key in that workspace. A new workspace starts at $0. Creating a workspace and editing its limit needs an admin of the organisation.
2. **Trav's own guard, per machine.** `.trav/spend.json` keeps a running total of the live model calls made **from this Mac**, and Trav stops calling the model once that total reaches `TRAV_LIVE_BUDGET_USD` (45 by default). The file is not in git, so on a fresh clone the mini starts at **$0.00**. **Don't copy the old Mac's `spend.json`**: that spend was on the old workspace's key. `pnpm server:doctor` shows this machine's total against the budget.

**Set `TRAV_LIVE_BUDGET_USD=200`** with the $250 limit. The rule, whatever the numbers: keep the budget at or below the workspace's limit minus what it has already used, so Trav's own guard trips first and says so honestly. A rough guess is a few cents per answered message (a web search adds about a cent), so a week of two people should be a few dollars; watch the doctor's spend line.

**From your phone** (T-244): put `"operator": true` on yourself in the groups file (one adult; the server refuses it on someone under 18, or on someone with no `birthDate` unless the group has `"allAdults": true`). Then DM Trav `spend` and it answers with today's spend, since this trip began, what's left of `TRAV_LIVE_BUDGET_USD`, and web searches today, all estimates for **every chat on this Mac** from `.trav/spend.json`. Nobody else gets numbers (not the other trip leads, not a guardian), and no group ever sees them. At 80% of the budget each operator gets one DM, and one more when it runs out, whichever chat used it up; each goes once per spend file and budget, also across restarts (the claim is kept in `.trav/spend-alerts.json`; don't copy that file to another Mac either; if it gets damaged, no budget DM goes out and `pnpm server:doctor` WARNs: stop Trav, delete it, start Trav). With nobody flagged, `pnpm server:doctor` WARNs and names who gets the DMs instead: the first adult lead in the groups file. **Upgrading:** stop the old server (`launchctl bootout gui/$(id -u)/com.trav.server`, step 13, or Ctrl-C) before starting the new one, so two versions never write `spend.json` at once.

- Want more room? **Raise the workspace's limit first** (in the Console), then raise `TRAV_LIVE_BUDGET_USD` to at most the new limit minus what's used, and restart Trav.
- If the Console limit trips first anyway (say you set the budget too high), Trav reads the API's billing or spend-limit refusal as "out of budget" too and behaves the same way as below. A busy API (rate limit, overloaded, a network blip) is not that: Trav says "@ me again in a minute" and the next ask works.

**What happens when it runs out:** the server keeps running. The first time someone asks Trav something that needs the model, Trav says once, in that chat: "i've hit my usage limit, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through / everything logged so far is saved. i'll be back once the limit is raised". After that it stays silent in that chat for anything that needs the model (and says the line once in each person's DM). Plain expenses (`@trav I paid €10 for coffee`), the tab (`@trav how much so far`), fixes, deletes, undo and the morning recap without ideas keep working (T-236). Chatter that only might be about Trav never gets that line, and nor does a scheduled recap: those stay silent and leave the line for the next real ask. Nothing is lost. Raise the limit(s), restart, and Trav picks up where it left off (and says the line once more per chat if it's still out).

If `.trav/spend.json` gets damaged or locked, Trav refuses live calls (it never spends without counting), says "@ me again in a minute", and logs `"event":"spend.unavailable"` at level error. `pnpm server:doctor` shows it as a FAIL on the spend line. Fix: stop Trav, move the file aside (`mv .trav/spend.json .trav/spend.json.bad`), start again. The count restarts at $0, so lower `TRAV_LIVE_BUDGET_USD` to at most the workspace limit minus what the Console shows as used.

**If the key or a model id is wrong** (T-228 r3): a bad, revoked or mistyped key (HTTP 401), a key without access (403) or a wrong `TRAV_MODEL` id (404) is a setup problem, not a busy API. Trav says once per chat: "i can't reach my model because of a setup problem on my end, so i can't chat or suggest for now. i can still log expenses and show the tab. no charge went through / everything logged so far is saved. i'll be back once it's fixed", then stays quiet for anything that needs the model (plain expenses and the tab keep working), and every failed turn logs `"event":"model.misconfigured"` at level error with the status (never the key). Fix: check `TRAV_ANTHROPIC_API_KEY` is the `trav` workspace's key and isn't revoked in the Console, check `pnpm server:doctor` has no WARN on `TRAV_MODEL` or `TRAV_FAST_MODEL`, then restart.

## 6. Create the group, register the webhook

1. On your phone, start a group with your dad and the Trav contact. Send one message so the group exists on the mini too.
2. In BlueBubbles → API & Webhooks, add a webhook:
   `http://127.0.0.1:5181/relay/webhook?token=<TRAV_RELAY_WEBHOOK_SECRET>`
   (paste the secret from `.env` as is), with the events **New Messages**, **Participant Added**, **Participant Removed** and **Participant Left**.

## 7. Find the chat id

```sh
pnpm server:doctor --chats
```

This prints each group chat's GUID (like `iMessage;+;chat123456789`) and how many people are in it, with each handle masked: a phone number shows its last 4 digits (`***0142`), an email the first and last 2 letters of the part before the `@` (`da***ad@…`; a short name shows only its first letter, `d***@…`). One-to-one chats aren't listed. Pick the GUID with 2 participants that match your number and your dad's handle. Note how each of you shows up (phone or email): that's a handle to list in step 8. A phone number usually shows up in `+` form; if the server reports one without the `+`, the check in step 8 says so. It sends no message. (Before the groups file exists it ends with a note that the groups file can't be read yet; that's expected.)

## 8. The groups file

```sh
cp deploy/groups.lisbon.example.json deploy/groups.lisbon.json
open -e deploy/groups.lisbon.json
```

Replace every `REPLACE_…`:

- `chatId`: the GUID from step 7.
- Each person's `addresses`: **every** handle their iMessage might send from, phone number first. iMessage reports whichever one the device used: the phone number from an iPhone, often the Apple ID email from an iPad or Mac, or from an iPhone whose Messages → Send & Receive → "Start new conversations from" is the email. Write the phone in `+` international form (`+351…`, `+1…`; spaces, dashes and parentheses are fine, Trav strips them) and the email as it appears (case doesn't matter). On your dad's iPhone, Settings → Apps → Messages → Send & Receive lists exactly the addresses he can be reached at: list all of them. Someone with no email: delete that entry, so the list has just the phone. The **first** handle must be a `+` number or an email (Trav DMs it); a number the server reports **without** `+` (`--chats` below says so) can be added after it, written the same way.
- Once Trav has run, keep each person's **first** handle in the file: it is who they are on the tab. If you take it out, messages from it still count as them and DMs go to their next listed handle, but the server logs `aliases.unlisted_sender` and `pnpm server:doctor` shows a `stored handles` WARN naming the member. If they still use it, add it back; otherwise the WARN is only a reminder.
- Why it matters: a handle that isn't listed is a stranger to Trav. If your dad writes from an unlisted email, Trav treats that as a **new person** and DMs that address its setup questions ("what should i call you?"). Adding the email later and restarting fixes it (a half-finished setup under that email is removed at start), but it's simpler to list everything now.
- Each `birthDate`: `YYYY-MM-DD` (year, then month, then day: `2012-01-20`), **for both of you**. A date that is not a real day (`2012-20-01` with the month and day swapped, `2012-02-30`), is after today, or is more than 120 years ago stops the server from starting, and `pnpm server:doctor` FAILS on the `groups file` line, naming the group and member ids (never the date). Fix the date and restart. Before this check, a wrong date made the person a confirmed adult. If an earlier start stored one like that, the next start resets that person to an unknown age (log `group.age_unreadable`) until the corrected date is in the file. Without one Trav treats the person's age as unknown, which keeps roast mode off and the morning ideas family-safe (never a bar, a wine bar or a drink), and (since T-305) screens Trav's chat answers to the group, and to the DM of anyone without a birth date, as all-ages, the same way as family mode. Bookings and recaps are not covered that way. `pnpm server:doctor` warns about any member without one, and on a live line its `family mode` check fails until you add the birth date or put `"allAdults": true` on the group (everyone is 18 or over; §18). (Or, in the chat, "@trav everyone's 18+".)
- `morningTime`: when the morning message goes out, Lisbon time (`06:00` to `12:00`). It's the recap of yesterday plus 2-3 ideas for the day; on the first day it's ideas only. "@trav no morning ideas" turns the ideas off, "@trav mornings at 8" moves it.
- Optional, each person's `preferences` ("old streets, seafood, slow mornings"): Trav then skips that person's preferences DM. Without it, each of you gets that one DM the first time the group talks to Trav.
- `endDate`: the day you fly home.

The example already has `"splitStyle": "family"`, so the trip is one pot. Trav keeps the totals, the categories and who paid what, and never asks who owes whom. Add `"budgetMinor": 150000` to the `trip` for a €1,500 budget, or set it in the chat with "@trav budget 1500". "@trav split evenly" switches to splitting, and "@trav we're one pot" switches back. Nothing is lost either way.

Fixing money on the family pot (all in the chat, no model needed):

| Say | What happens |
|---|---|
| "@trav actually the taxi was €40" (or "sorry, …", "… actually"), "@trav change the taxi to €40", or reply "€40" / "make that €40" to Trav's "logged:" line | The taxi is edited, not logged twice: "fixed: taxi €45 → €40 · €40 of €1,500 so far". With two taxis Trav asks "which taxi?" with the amount, payer and time of each; answer "Dad's", "the first" or the time |
| "@trav taxi was €40" with no "actually", when a taxi is already on today's tab | One question: "change the €45 taxi to €40, or a new one?". Answer "change" or "new" as your very next message, or reply to the question, or "@trav change" later. A "yes" or "no" meant for someone else in the chat changes nothing. The same taxi at the same price asks "another one?" instead |
| "@trav make that €40" not as a reply | Trav asks which one; nothing changes |
| "@trav got a €20 refund for the dinner" | The dinner goes down by €20: "refund: dinner €84 → €64 · …" |
| "@trav undo" right after a "logged:" line, or 👎 on it | That expense comes off |
| "@trav delete the taxi" | Trav asks first (`you mean the taxi €42 …? "yes" and i'll take off that one`); your "yes" takes it off ("undone: …"). Only yours: someone else's "yes" does nothing. A word inside a longer name ("delete the data" with an "esim data" on the tab) is asked about the same way, and "delete my data", "remove me" or "delete the album" are never read as an expense |
| 👎 or a reply "undo" on a "fixed:", "refund:" or "undone:" line, or "@trav undo" while it's the latest change | The change is put back: "put back: taxi €45 · …". Works after a restart too |
| "@trav budget off" | No budget. A restart doesn't bring the file's budget back |

`deploy/groups.*.json` is gitignored (only `*.example.json` is tracked), and so is `.trav/`. Don't commit the real file: it holds your addresses. Someone who isn't in the file gets one setup DM and becomes a member once they answer (T-170); until then they can't book, approve or pay.

Then check the file against the chat:

```sh
pnpm server:doctor --chats
```

With `TRAV_SERVER_GROUPS` set, it now also compares each provisioned chat with the groups file (addresses are compared, never printed), and ends with one of:

- "every provisioned chat matches": good.
- `FAIL … matches no address in the groups file`: someone in the chat (shown masked) isn't listed. If it's you or your dad on another handle, add it to that person's `addresses`. If it's someone else, they'll get the setup DM when they speak. If it says `(10 digits, no +)`, the server reports that number without `+`: add it to their `addresses` written the same way (just those digits), after their `+` number or email.
- `WARN … mem_dad is not in the chat under any of their addresses`: none of that person's listed handles is in the chat. Usually the same fix: the chat has the handle you didn't list.
- `FAIL … its chatId is not a chat on this BlueBubbles server`: the GUID is wrong; copy it again from the list above.

It exits non-zero while anything is flagged.

## 9. Preflight

```sh
pnpm server:doctor
```

Every line is PASS, WARN, FAIL or SKIP with a short note. Names only, never values. It checks Node, `.env` (and any value cut short by an unquoted `#`), each relay variable, the relay mode the server would pick and why, the webhook secret, **bookings** (asked of the server's own switch for a live line: it must say off), the database path (it creates nothing), the groups file (it names the field that's wrong), a member stored under a handle the file no longer lists (`stored handles`, once the database exists), a read-only ping to BlueBubbles, the model key, the model ids (a WARN for one it doesn't know), the offline flag, this machine's spend against the budget, the live sources (`fx none` or `fx live`, no card, email or album imports, and a `TRAV_FX_URL` that isn't https), and that port 5181 is free. It sends no message. Fix every FAIL, and read the WARNs. It exits non-zero while anything fails.

## 10. First start, by hand

```sh
./scripts/trav-start.sh
```

Look for one JSON line with `"event":"server.started"`, `"mode":"live"`, `"vendor":"bluebubbles"`, `"env":"file"`, `"bookings":"off"`, `"fx":"none"` and `"imports":"none"`. In a second Terminal window:

```sh
curl -s http://127.0.0.1:5181/healthz    # expect "mode":"live", "model":"live", "bookings":"off", "fx":"none", "imports":"none"
```

Run the smoke test (next step), then stop with Ctrl-C.

### Smoke test (you and your dad, in the group)

The trip is one family pot, so Trav never says who owes whom. What each step should look like:

1. You: `@trav hi`. Trav answers in the group. Each of you also gets **one** DM from Trav asking what you like on a trip (unless the groups file has your `preferences`). This DM goes out now, at the smoke test, not on the first day of the trip, and only once: tell your dad to expect it. He can answer in a few texts over ten minutes, or later by sending `prefs` and his answer in that DM. Answer it there, or ignore it; it's never quoted back in the group.
2. Dad: `trav, what can you do?` (no @). Trav answers: the name alone works.
3. You: `@trav I paid €40 for dinner`. Trav: `logged: €40 dinner on Dean · €40 so far` (with a budget: `€40 of €1,500 so far`). A second line says `reply "undo"`: that's how to take an expense back. No "split with", no shares: it's one pot.
4. Dad: `@trav what do I owe?` (or `balances`, `how much have we spent?`). Trav gives the total so far and who paid what (`Dean's paid €40`). Never "owes", "each", "→" or a payment app.
5. You: `@trav $40 for the museum`. With no exchange rates on a live line (T-235), Trav logs nothing yet and asks: `what was the museum in euros? the tab's in EUR and i can't convert $40 yet`. Reply with the euro amount from your bank app, say `37`: `logged: €37 museum on Dean · €77 so far`. It is never logged as €40 or at a made-up rate.
6. When Trav asks a yes/no question (its settings changes end with "yes to confirm?"), reply `yes` on its own. It works without the Private API. Each message counts on its own, so send just `yes`.
7. You, in a one-to-one chat with Trav: `how much have we spent?`. Trav answers in the DM, not in the group.
8. A booking ask: `@trav get us 2 tickets for fado tonight`. With bookings off (T-227) the **only** correct reply is this one line, in the group:
   > i can't book from this chat yet, so nothing's held or bought. i can throw out ideas, keep the tab, and log anything you book yourselves

   No card, no "reply yes", no receipt, no QR code, no DM, no price or venue offered as if it were held. **If anything else happens, stop Trav at once** (Ctrl-C, or `launchctl bootout`, step 13), check `curl -s http://127.0.0.1:5181/healthz` says `"bookings":"off"`, and don't go on until it does. A price you state is still an expense: `@trav €25 for the fado tickets, we booked them` is logged, not refused.
9. A receipt photo in the group: do the three checks in step 17 first.
10. Stop (Ctrl-C), start again, ask `@trav how much have we spent?`: everything you logged in the test is still there (€77 for the dinner and the museum, €102 if you also sent the fado line).
11. **Clean the tab before the trip.** The test expenses are on the real Lisbon pot, and the morning recap, the budget and Wrapped would all count them. Remove each one: `@trav delete the dinner`, `@trav delete the museum`, `@trav delete the fado tickets`. Trav asks about each one first (`you mean the dinner €40 …? "yes" and i'll take off that one`); answer `yes` each time. Or reply `undo` to each "logged:" line. Then `@trav how much have we spent?` should show nothing on the tab. If it doesn't, stop Trav, delete `.trav/trav.sqlite*` and start again; the preferences DMs then go out once more.
12. Check `.trav/logs/` (once launchd runs it) or the Terminal output for `"level":"error"` lines.

If something's off, stop Trav before trying again, so the line doesn't send anything odd.

## 11. Run it under launchd

A LaunchAgent, not a LaunchDaemon: Messages needs the logged-in session, so Trav runs there too. It starts at login, restarts if it exits (at most once every 30 s), and writes its logs to `.trav/logs/`.

```sh
mkdir -p .trav/logs ~/Library/LaunchAgents
sed "s#/Users/REPLACE_ME/trav#$HOME/trav#g" deploy/com.trav.server.plist.example \
  > ~/Library/LaunchAgents/com.trav.server.plist
plutil -lint ~/Library/LaunchAgents/com.trav.server.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.trav.server.plist
launchctl print gui/$(id -u)/com.trav.server | grep -E 'state|pid'   # state = running
curl -s http://127.0.0.1:5181/healthz
```

With the agent running, `pnpm server:doctor` shows port 5181 as a WARN ("in use by a running Trav server"). That's expected.

## 12. Logs

```sh
tail -f .trav/logs/server.out.log     # one JSON object per line: events, ids, counts, never message text or numbers
tail -f .trav/logs/server.err.log     # anything that crashed before logging started
grep '"level":"error"' .trav/logs/server.out.log | tail
```

What an error or warning line usually means:

- `model.misconfigured` (error, with `status` 401, 403 or 404): the key or a model id is wrong. See "If the key or a model id is wrong" in step 5.
- `spend.unavailable` (error): `.trav/spend.json` is damaged or locked (step 5, "Spend").
- `member_left.unverified` (warn): BlueBubbles reported someone leaving but its participant list couldn't be read, so Trav kept that person (they have several handles). Nothing to do unless they really left.
- `aliases.unlisted_sender` (warn): a member's first handle is no longer in the groups file (step 8).

A log over 50 MB is renamed to `*.1` when Trav starts, and the fresh file begins at the next start after that.

## 13. Stop, restart, keep it off

```sh
launchctl kickstart -k gui/$(id -u)/com.trav.server    # restart (picks up .env changes)
launchctl bootout gui/$(id -u)/com.trav.server         # stop now
launchctl disable gui/$(id -u)/com.trav.server         # ...and keep it off after a reboot
launchctl enable gui/$(id -u)/com.trav.server          # undo that, then bootstrap again (step 11)
```

`bootout` alone stops it until the next login, when `RunAtLoad` starts it again. To stop it for good, `disable` it as well, or delete `~/Library/LaunchAgents/com.trav.server.plist`.

Anyone in the chat can text **STOP** to Trav to stop messages to them, and **START** to undo it.

## 14. Update

```sh
cd ~/trav
git pull
pnpm install --frozen-lockfile
pnpm server:doctor                                  # port 5181 shows WARN while Trav runs; nothing else should fail
launchctl kickstart -k gui/$(id -u)/com.trav.server
```

On restart, everything stored survives: the tab, the plan, pending questions. A message still in the send queue at the moment of the restart can be lost (SERVER.md).

## 15. Remote access while abroad (your choice)

Nothing in this repo sets up remote access. Pick one before you leave, or none:

- **None.** If the mini stops, Trav goes quiet until you're home. The simplest and safest option.
- **Tailscale + SSH.** Install Tailscale on the mini and your laptop or phone, then turn on System Settings → General → Sharing → Remote Login, limited to this user. You can then `launchctl kickstart`, `tail` the logs or `git pull` over SSH, and nothing is opened to the public internet.
- **Tailscale + Screen Sharing.** The same, with Sharing → Screen Sharing, for when BlueBubbles or Messages needs a click (a permission prompt, a sign-in).

Whatever you pick, never forward ports 1234 (BlueBubbles) or 5181 (Trav) on your router, and don't turn on BlueBubbles' Cloudflare or Ngrok proxy: the webhook URL carries the secret, and the BlueBubbles password opens the whole Messages account.

## 16. If the line gets flagged

Signs: messages from Trav stop arriving, show "Not Delivered", or Messages on the mini asks you to sign in again.

1. Stop Trav: `launchctl bootout gui/$(id -u)/com.trav.server` (and `disable` it, step 13).
2. Tell your dad in your own chat that Trav is off. Don't keep resending from the flagged account.
3. Don't create a new Apple ID on the same Mac right away. A ban costs only this dedicated ID, which is why it must never be a personal one.
4. The trip's data is safe in `.trav/trav.sqlite`. Back it up with `cp .trav/trav.sqlite ~/trav-backup.sqlite` while Trav is stopped.
5. Afterwards, the way back for real groups is a paid relay line (Photon or Sendblue, RELAY.md), not a second home-made one.

## 17. Photos and the webhook: three checks before the first receipt (T-229)

These are the BlueBubbles-specific checks for receipt photos. Do them once, after step 10.

1. **The webhook address, exactly as written.** Register it as `http://127.0.0.1:5181/relay/webhook?token=<TRAV_RELAY_WEBHOOK_SECRET>` (the port is `TRAV_RELAY_PORT`, 5181 unless you changed it). Not `localhost`, not the Mac's `.local` name, not its LAN address: Trav listens on 127.0.0.1 only and refuses any other host name, so those deliveries never arrive. Besides the four events in step 6, also tick **Message Updated**: a photo whose transfer finishes after its message arrives may only show up in an update, and Trav reads that photo once.
2. **Signed in to Trav's Apple ID, never yours.** Messages on the mini must be signed in to the dedicated Trav Apple ID from step 2, never to your own. BlueBubbles marks everything the signed-in account sends as "from me", and Trav drops those as its own echo: signed in as you, every message you send would be silently ignored. Check that Messages → Settings → iMessage shows the Trav account, and that `TRAV_RELAY_LINE` is that address.
3. **One-time HEIC check.** With Trav stopped, run `pnpm relay:record`. From your iPhone, send one ordinary camera photo (not a screenshot) to the group, then press Ctrl-C and run `pnpm relay:check-capture`. Then start Trav and send another camera photo with `@trav receipt`. What each outcome means:
   - The check shows the photo's `new-message` with `media: image/heic` (or `image/jpeg`) and no FAILED, and Trav answers with a receipt card (or, for a photo that isn't a receipt, the logs show `attachment_saved jpg …`): the server converts HEIC to JPEG on download. Nothing more to do.
   - Trav DMs you "couldn't open that photo, it's a format i can't read" and the logs show `attachment_unreadable` `unsupported heic`: this server version did not convert. Send receipts as screenshots for now, and pass the check's output on.
   - Trav DMs you "your photo didn't come through on my end" and the logs show `attachment_retry` lines, then `attachment_unreadable` `unavailable http_status 404`: the server never had the file ready. Open the photo once in Messages on the mini, check BlueBubbles still has Full Disk Access, and try again.
   - The check line has no `media:`, or says `(note: 1 attachment(s) not kept)`, or a line says FAILED: the server sent the photo in a shape the parser doesn't read yet. Pass the check's output on.

   Share only what `pnpm relay:check-capture` prints. Never copy files out of `.trav/relay-capture/` into the repo; delete the folder when you're done.

## 18. Two groups on one server (T-240)

One server, one Trav line, one groups file: the second chat is a second entry in the same `groups` list. Each chat keeps its own tab, members, memory and settings. Nothing from one chat reaches the other.

**What goes in the groups file.** Open the file `TRAV_SERVER_GROUPS` points at (step 5) and add a second object to `groups`. `deploy/groups.tci.example.json` is a filled-in example of a family trip with someone under 18 (all names, numbers, emails and the chat id there are made up):

- `groupId`: new and unique, like `grp_tci`. Never reuse or rename one that has already run: it is how Trav finds that chat's tab.
- `chatId`: the second chat's GUID from `pnpm server:doctor --chats` (add Trav's Apple ID to that chat and send one message first, step 7). Each chat id can be in the file once.
- `currency` (`USD`) and the trip's `timeZone` (`America/Grand_Turk`) and `city`: that trip's own, not the first one's. `"splitStyle": "family"` keeps a family's spending as one pot.
- `members`: everyone in that chat, each with **every** address they might send from (step 8), a `role` (at least one `lead`) and a `birthDate`. Someone in both chats is listed in both, with a different `memberId` in each (ids are unique across the file). When they DM Trav about something open in both chats, Trav asks which trip it's for.
- `aliases` (optional, per member): the words the chat uses for that person besides their name, like `["dad"]` or `["mom"]` (mom, mum and mam count as one). Trav recognises an adult in an adults-only ask **only** by their `name` or a listed alias, so "me and dad" works only if someone lists `"dad"`. Each alias is one lowercase word, at most 5 per person, never on two people and never another member's name; words like "kids", "us" or "me" are refused. A file without `aliases` still loads. Changing them takes a restart.
- **Anyone under 18 needs their `birthDate`, and it must be right.** Check it digit by digit: year, month, day. A date that is not a real day or is after today stops the start (step 8). Put `"familyMode": true` on the family group as well, so a wrong date can never turn the protections off. A real birth date makes the chat all-ages: no bars, wine or nightlife suggested to the group or in their DM, roast mode off, and they never approve or pay. An adult who asks for something just for adults they name ("@trav somewhere for me and dad to get a drink after the kids are in bed") gets the answer by DM, and the group sees only "sent you a dm, <name>" ("dad" counts only if it is in that adult's `aliases`; anything Trav can't match to a listed adult gets the all-ages answer instead). Without a birth date their age is **unknown**, and an unknown age does less: roast mode stays off, the morning ideas stay family-safe, and (T-305) Trav's chat answers are screened as all-ages exactly as in family mode (the keyword screen, the meaning check, the all-ages answer instead of a bar: "i stick to all-ages ideas on this trip, happy to throw out a few"), in the group and in the DM of anyone without a birth date. But the chat is **not** in family mode: a booking is not checked against that person's age, the recaps keep their night highlights, and an adults-only ask is not moved to a DM. `pnpm server:doctor` fails that on a live line ("family mode OFF, 1 member with no birth date: an under-18 member without a birth date is NOT protected"). **Cost:** the meaning check is one fast-model call per answer Trav writes (about $0.0006 each), in family mode and now in every chat with an unknown age too; `"allAdults": true` (or birth dates for everyone) turns it off for a friends trip.
- **`"familyMode": true`** on a group turns family mode on whatever the birth dates say (keep the birth dates too; the TCI example has both). **`"allAdults": true`** is your statement that everyone listed without a `birthDate` is 18 or over: it clears the doctor's family-mode fail and keeps nightlife answers for a friends trip, and it never overrides a birth date under 18. Both are optional; a file without them loads as before. The doctor and the server's startup log print each group's state: `family mode ON (1 member under 18)`, `family mode ON (familyMode set)`, or `family mode OFF (...)`, worked out from the database (with the file applied as the next start will) once the server has run, from the file alone before that. A birth date you add later is written to the stored member at the next start, and the chat gets the family-mode notice. A file date that would make a stored under-18 member an adult is ignored, and the doctor WARNs about it. A restart at night doesn't wake the chat. From 9pm until the group's `morningTime` (trip time), the notice waits until that morning time; the protections are on from the start. A person stored as an adult with a date that can't be read (an earlier start with a typo) is reset to an unknown age at start. The doctor then FAILS the group on a live line until the date is fixed or `"familyMode": true` is set. The doctor reads a temporary copy of the database, so it leaves no `trav.sqlite-wal` or `-shm` files next to it.
- **The bar list is from memory, not checked.** In a chat with someone under 18, Trav never names or links a bar, pub, club or casino, even one the model calls a restaurant. It knows the Turks and Caicos ones from a short list in `packages/agent/src/places/restrictedVenues.ts` (under `TC`). That list was written from the builder's knowledge and the web research in `research/tci-venues.md`, and nobody has checked it on the island. If a bar near you is missing, add it there (name, a few spellings, kind, and a note on where you heard of it), then run `pnpm test`. The group's own hotel is taken from the trip's lodging (a lodging activity or booking), so asking "how far is Sunset Beach Club from the airport" about your own stay is not refused; but Trav's reply naming it is still held if the name has "club" or "bar" in it. To have a hotel or restaurant like that named in replies, add it to `BENIGN_PLACE_NAMES` in the same file, under the trip's country code.
- **One extra small model call in the family chat.** In a chat with someone under 18, every message Trav writes with the model (and the morning ideas) is first checked by one short call on the fast model: "does this suggest alcohol or nightlife?". A yes, an error, a timeout or the spend limit holds the message and the all-ages answer goes instead. About $0.0006 a message, counted in the spend limit; it cannot be turned off for that chat. Since T-305 the same check runs in a chat where anyone's age is unknown (no `birthDate`, no `"allAdults": true`, no "@trav everyone's 18+"), so a friends chat with missing birth dates pays it too until you add them or `"allAdults": true`.

Then restart (step 13): the server reads the file at start and sets up a new group then. The first chat is untouched.

**How `pnpm server:doctor` shows each group.** The `groups file` line lists every group with its id, member count, currency and time zone, and how many members are under 18 today, for example:

```
PASS  groups file   2 group(s), 6 member(s): grp_lisbon 2 member(s), EUR, Europe/Lisbon; grp_tci 4 member(s), USD, America/Grand_Turk, 1 under 18 (all-ages chat)
PASS  birth dates   every member has a birthDate
PASS  family mode   from the database with this groups file applied: grp_lisbon family mode OFF (every member is 18 or over); grp_tci family mode ON (1 member under 18)
```

Ids and counts only, never a name, an address or a birth date. A `birth dates` WARN names the member by position (`groups[1].members[3]`). A `family mode` FAIL (a WARN off a live line) means a group has members with no birth date, no known minor, and neither `"familyMode": true` nor `"allAdults": true`: add the birth dates or say which it is. `pnpm server:doctor --chats` then checks both chats against the file, one issue per line, each starting with the chat's `groupId`.

**Before the first message in the second chat:**

1. `pnpm server:doctor` is all PASS, with both groups on the `groups file` line and `1 under 18 (all-ages chat)` (or however many) on the family one. If a child shows no "under 18", check their `birthDate`.
2. `pnpm server:doctor --chats` says "every provisioned chat matches": everyone in the second chat is listed under one of their addresses.
3. `birth dates` and `family mode` are PASS, and the family chat says `family mode ON`. A WARN or FAIL means someone's age is unknown in one of the chats.
4. The second trip's `startDate` and `endDate` are right. The morning message and the recaps follow that trip's own time zone.
5. Send "@trav hi" in the second chat, then check the first chat still answers as before.
