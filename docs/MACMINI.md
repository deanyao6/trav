# Running Trav on the Mac mini (T-228)

This is the runbook for running Trav live in one real group chat: Dean and his dad, for the Lisbon trip starting 2026-12-13. It uses a dedicated Mac mini, a new Apple ID, and a BlueBubbles server on the same Mac. Nothing is exposed to the internet. Do the steps in order. Background on the line itself: [DEPLOY_IMESSAGE.md](DEPLOY_IMESSAGE.md). The server: [SERVER.md](SERVER.md).

Some rules for the whole runbook:

- Never paste `.env`, the BlueBubbles password or the webhook URL into a chat, an issue or a screenshot. `pnpm server:doctor` and the server logs print variable names only, never values.
- Clone the repo into your home folder (`~/trav`), **not** into Desktop, Documents or Downloads. macOS privacy controls block background jobs from reading those folders.
- Every command below runs in Terminal on the mini, from `~/trav` unless it says otherwise.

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
3. Set a long random **server password** (32+ characters from a password manager). That password is `TRAV_RELAY_API_KEY`. Note the server's port (1234 by default).
4. **Private API: leave it off.** It needs System Integrity Protection lowered. Without it Trav sends with AppleScript, sends no tapbacks and no threaded replies, and **asks for approvals as "reply yes"** instead of a 👍. Your own 👍 tapbacks still reach Trav either way. Keep `TRAV_BLUEBUBBLES_PRIVATE_API=` empty.
5. **Keep it local.** Don't turn on the app's Cloudflare or Ngrok proxy, and skip its Google / Firebase setup: Trav runs on the same Mac and nothing needs to reach BlueBubbles from outside. If the setup insists on a server address, use the local / LAN option.
6. Turn on the app's "start at login" setting (and its "keep Mac awake" option, if your version has one).

## 4. Clone, Node, pnpm, install

```sh
xcode-select --install                     # git, if it isn't there yet
# Homebrew from https://brew.sh, then:
brew install node pnpm                     # Node 22.13 or newer (Node 25 is fine)
cd ~ && git clone <the trav repo URL> trav && cd trav
pnpm install --frozen-lockfile
TRAV_OFFLINE=1 pnpm demo:barcelona --quiet # sanity check: the offline demo runs, nothing live
```

`scripts/trav-start.sh` finds `node` in `/opt/homebrew/bin` (Homebrew) or `/usr/local/bin` (the nodejs.org installer). A Node that only lives in nvm or another version manager won't be found under launchd.

## 5. `.env`

```sh
cp .env.example .env
openssl rand -hex 32        # the webhook secret: copy it into .env as TRAV_RELAY_WEBHOOK_SECRET
open -e .env                # edit in TextEdit
```

Set these and leave everything else as it is:

| Variable | Value |
|---|---|
| `TRAV_ANTHROPIC_API_KEY` | Trav's Console key |
| `TRAV_OFFLINE` | **empty** (`TRAV_OFFLINE=`). The example file says `1`, which means scripted replies |
| `TRAV_LIVE_BUDGET_USD` | See "Spend" below |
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
| `TRAV_BOOKINGS` | `off`. Set it by default on a live line: Trav plans and splits but never buys anything (T-227) |

The server reads `~/trav/.env` itself at startup. A variable that is already set in the shell wins over the file, so `TRAV_OFFLINE=1 ./scripts/trav-start.sh` is still offline. `--demo` never reads `.env`.

### Spend

The live budget is **cumulative for the whole project**, not per trip: `.trav/spend.json` keeps a running total of every live model call, and live calls stop once the total reaches `TRAV_LIVE_BUDGET_USD` (45 by default). About $17 of it was spent before the trip. `pnpm server:doctor` shows the total against the budget.

- To give the trip room, raise `TRAV_LIVE_BUDGET_USD` in `.env` (for example to 70 for about $50 of trip headroom) and restart Trav. A rough guess is a few cents per answered message, so a week of two people should be a few dollars, but watch the doctor's spend line.
- The Console workspace's own limit ($50) is the hard backstop. If the budget you set is higher than what the Console still allows, raise the Console limit as well, or the API refuses first.
- **What happens when it runs out:** the server keeps running. The first time someone asks Trav something that needs the model, Trav says once, in that chat: "i've hit my usage limit, so i'm going quiet for now. no charge went through / everything logged so far is saved. i'll be back once the limit is raised". After that it stays silent in that chat (and once in each DM). Chatter that only might be about Trav never gets that line. Nothing is lost. Raise the budget, restart, and Trav picks up where it left off.

## 6. Create the group, register the webhook

1. On your phone, start a group with your dad and the Trav contact. Send one message so the group exists on the mini too.
2. In BlueBubbles → API & Webhooks, add a webhook:
   `http://127.0.0.1:5181/relay/webhook?token=<TRAV_RELAY_WEBHOOK_SECRET>`
   (paste the secret from `.env` as is), with the events **New Messages**, **Participant Added**, **Participant Removed** and **Participant Left**.

## 7. Find the chat id

```sh
pnpm server:doctor --chats
```

This prints each group chat's GUID (like `iMessage;+;chat123456789`) and how many people are in it, with each handle cut to its last 2 characters (`***42`, `***om`). One-to-one chats aren't listed. Pick the GUID with 2 participants whose endings match your number and your dad's address. It sends no message.

## 8. The groups file

```sh
cp deploy/groups.lisbon.example.json deploy/groups.lisbon.json
open -e deploy/groups.lisbon.json
```

Replace every `REPLACE_…`:

- `chatId`: the GUID from step 7.
- Each `address`: exactly what iMessage uses for that person. That's a phone number in `+` international form (`+15551234567`) or their Apple ID email. If your dad's iMessage runs on his email, use the email.
- Each `birthDate`: `YYYY-MM-DD`. Without one Trav treats the person's age as unknown, which keeps roast mode off and suggestions family-safe.
- `endDate`: the day you fly home.

`deploy/groups.*.json` is gitignored (only `*.example.json` is tracked), and so is `.trav/`. Don't commit the real file: it holds your addresses. Someone who isn't in the file can chat as a guest, but can never book, approve or pay, and never gets a DM.

## 9. Preflight

```sh
pnpm server:doctor
```

Every line is PASS, WARN, FAIL or SKIP with a short note. Names only, never values. It checks Node, `.env`, each relay variable, the relay mode the server would pick and why, the webhook secret, the database path, the groups file (it names the field that's wrong), a read-only ping to BlueBubbles, the model key and the offline flag, spend against the budget, and that port 5181 is free. It sends no message. Fix every FAIL, and read the WARNs. It exits non-zero while anything fails.

## 10. First start, by hand

```sh
./scripts/trav-start.sh
```

Look for one JSON line with `"event":"server.started"`, `"mode":"live"`, `"vendor":"bluebubbles"` and `"env":"file"`. In a second Terminal window:

```sh
curl -s http://127.0.0.1:5181/healthz    # expect "mode":"live" and "model":"live"
```

Run the smoke test (next step), then stop with Ctrl-C.

### Smoke test (you and your dad, in the group)

1. You: `@trav hi`. Trav answers in the group.
2. Dad: `trav, what can you do?` (no @). Trav answers: the name alone works.
3. You: `@trav I paid €40 for dinner, split with dad`. Trav logs it and posts the one-line notice.
4. Dad: `@trav who owes what?`. Trav shows the balance (Dad owes you €20).
5. When Trav asks a yes/no question, reply `yes`. It works without the Private API.
6. You, in a one-to-one chat with Trav: `what do I owe?`. Trav answers in the DM, not in the group.
7. A booking ask, like `@trav get us 2 tickets for fado tonight`: with `TRAV_BOOKINGS=off` (T-227), Trav says it won't buy anything. Nothing is charged.
8. A receipt photo in the group, if attachment downloads (T-229) are in this build.
9. Stop (Ctrl-C), start again, ask `@trav who owes what?`: the €40 dinner is still there.
10. Check `.trav/logs/` (once launchd runs it) or the Terminal output for `"level":"error"` lines.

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
