# Deploying Trav on a self-hosted iMessage line (BlueBubbles, T-187)

**For Dean's own dogfooding only.** A self-hosted line is a Mac signed in to an Apple ID, with the open-source BlueBubbles server exposing that Mac's Messages app over HTTP. Research found a self-hosted line banned within a day at launch volume. So:

- Use a **dedicated Mac** and a **dedicated Apple ID** made for Trav. Never Dean's personal Apple ID, never a family member's.
- Put it only in **Dean's own test groups**. Friends' real trip groups go on a paid relay line (Photon or Sendblue, docs/RELAY.md).
- Keep the volume low. The adapter caps a BlueBubbles line at **150 iMessages per rolling 24 h** (`BLUEBUBBLES_MAX_SENDS_PER_DAY`, against 500 for a paid line). The cap counts what goes on the wire: BlueBubbles sends each image as its own iMessage after the text, so a ticket DM with its QR counts as 2. Approvals keep their 20 reserved slots, and anything over the cap queues instead of being dropped (T-071).
- If a QR upload fails after its text went out, the text is not sent again. The message reports a retryable failure, the pacing queue retries only the image (up to 3 tries in all), and after that it is reported as sent but degraded, with `missingImages`.

**The step-by-step runbook for the Mac mini** (macOS settings, BlueBubbles, `.env`, the groups file, `pnpm server:doctor`, launchd, logs, updates, remote access): [docs/MACMINI.md](MACMINI.md). This page is the background.

Nothing in this repo has talked to a real BlueBubbles server yet. Tests, `pnpm relay:dev` and `pnpm demo:barcelona --relay=bluebubbles` use the fake server in `packages/adapters/src/mock/relay/` (origin `https://bluebubbles.mock-relay.invalid`), and the live-path tests use a fake server on a real 127.0.0.1 socket (`packages/adapters/src/testing/fakeBlueBubblesServer.ts`, exported only as `@trav/adapters/testing`). The long-running process that would run the live channel is `apps/server` (T-188, [docs/SERVER.md](SERVER.md)). It stays on the fake relay until every live gate is set. This guide is what to set up before that.

## 1. The Mac

- Any Apple-silicon Mac that can stay on (a Mac mini is ideal), on the latest macOS that BlueBubbles supports.
- Settings → Energy: never sleep, start up automatically after a power failure. Settings → Users & Groups: log in automatically to the Trav user. Messages only runs inside a logged-in session.
- A standard (non-admin) macOS user for Trav. No other accounts, no browsing, no personal data on this machine. FileVault is a trade-off here: macOS offers automatic login only while FileVault is off, so with it on, someone has to unlock the Mac after every power cut ([MACMINI.md](MACMINI.md) §1).

## 2. The Apple ID

- Create a new Apple ID for Trav (an email-based ID; a phone number is optional). Turn on two-factor authentication and store the recovery key offline.
- Sign in to **Messages only** (not iCloud Drive, Photos, or Keychain). In Messages → Settings → iMessage, choose the address people will text. That address is `TRAV_RELAY_LINE`.
- Members save the line as a contact. If they save it under a name other than "Trav" (for example "Trav Bot"), put that name in `TRAV_RELAY_CONTACT_NAME` so "Trav Bot, split dinner" is read as an @trav (step 5).
- Send a few normal messages to and from the account before adding it to a group. A brand-new account that only talks to groups is the pattern that gets flagged.

## 3. BlueBubbles server

1. Install the BlueBubbles server app from the project's official releases (bluebubbles.app). Download it on the Mac itself and check that it is the signed release.
2. Grant what it asks for: Full Disk Access (to read the Messages database) and Accessibility (to drive Messages for sends).
3. Set a long random **server password** (32+ characters, from a password manager). That password is `TRAV_RELAY_API_KEY`. The server's REST API takes it as the `?password=` query parameter. Trav's transport never logs request URLs.
4. **Private API (optional).** Tapbacks out and inline (threaded) replies need the server's Private API helper, which requires lowering macOS System Integrity Protection on this Mac. That is a real security trade-off. It is acceptable on a dedicated machine that holds nothing else, and never on a personal Mac. Without it, set `TRAV_BLUEBUBBLES_PRIVATE_API=` (empty). Trav then sends with AppleScript, sends no tapbacks and no threads, and asks for "reply yes" instead of 👍. Members' own tapbacks still arrive either way.
5. Leave the server's own public-URL features (its Cloudflare or ngrok integration, Firebase) **off** if Trav runs on the same Mac. Nothing needs to reach the server from outside.

## 4. Network: same Mac first, tunnel only if Trav moves

**Recommended: Trav runs on the same Mac.** Then nothing is exposed to the internet:

- Trav → BlueBubbles: `TRAV_BLUEBUBBLES_URL=http://127.0.0.1:1234` (the server's port). Plain `http` is accepted **only** on `127.0.0.1` or `localhost`. Any other host must be `https`, and the URL must carry no credentials and no path.
- BlueBubbles → Trav: in the server's Webhooks settings, add
  `http://127.0.0.1:5181/relay/webhook?token=<TRAV_RELAY_WEBHOOK_SECRET>`
  (the secret from `openssl rand -hex 32`, pasted as is) with the events **New Messages**, **Participant Added**, **Participant Removed** and **Participant Left**. Trav's receiver binds 127.0.0.1 only. BlueBubbles can neither sign a webhook nor add a header, so the shared secret travels in the URL. Trav compares it in constant time and accepts exactly one `token` parameter. A wrong, missing or doubled token gets `401`.

**If Trav later runs elsewhere (Fly.io or Render, T-188):** both directions need a tunnel you control, for example a named `cloudflared` tunnel:

- Expose the BlueBubbles server at `https://bb.<your-domain>` and set `TRAV_BLUEBUBBLES_URL` to that origin. Put Cloudflare Access (or an IP allowlist) in front of it, so the password is not the only guard.
- Expose Trav's receiver at `https://trav.<your-domain>/relay/webhook`. Build the receiver with `loopbackHostOnly: false` (the `Host` header will be the tunnel's), and register `https://trav.<your-domain>/relay/webhook?token=<secret>` in BlueBubbles.
- Nothing in this repo opens a tunnel. Never use a temporary public URL: the webhook URL carries the secret.

## 5. Environment

In `.env` on the Mac (gitignored; never commit, print or paste it):

| Variable | Value |
|---|---|
| `TRAV_CHANNEL` | `imessage_relay` |
| `TRAV_RELAY_VENDOR` | `bluebubbles` |
| `TRAV_RELAY_LIVE` | `1`. Without it the channel stays on the mock, whatever else is set |
| `TRAV_RELAY_API_KEY` | The BlueBubbles server password |
| `TRAV_RELAY_WEBHOOK_SECRET` | A second long random value, also put in the registered webhook URL as `?token=`. It travels in a URL, so make it URL-safe: generate it with `openssl rand -hex 32`. Only letters, digits and `- . _ ~` are accepted; anything else (`+`, `&`, `#`, `%`, `/`) keeps the line on the mock, with a reason that says so. Empty while live means every delivery is refused (fail closed) |
| `TRAV_RELAY_LINE` | The Apple ID address Messages sends from (so Trav drops its own echoes). Required for live |
| `TRAV_BLUEBUBBLES_URL` | `http://127.0.0.1:1234`, or the server's `https` tunnel origin. Required for live |
| `TRAV_BLUEBUBBLES_PRIVATE_API` | `1` only if the Private API helper is installed (step 3.4) |
| `TRAV_RELAY_CONTACT_NAME` | Optional. Comma-separated names members saved the line under, other than "Trav" (for example `Trav Bot`) |
| `TRAV_RELAY_PORT` | Receiver port, default `5181` |

`resolveRelayConfig` explains the mode it chose ("mock relay: TRAV_RELAY_LIVE=1 but TRAV_BLUEBUBBLES_URL is not set", and so on) without echoing any value. `describeRelayConfig` prints one status line that says which variables are set, never what they hold.

## 6. How "@trav" works on iMessage

iMessage has no bot mentions. Trav is addressed when a message:

- has `@trav` anywhere, or starts with "trav," / "hey trav" / "trav can you" (the agent's own rules, `packages/agent/src/mention.ts`, the same on every channel);
- has a structured mention of the line from the iOS mention picker (BlueBubbles reports it in `attributedBody`);
- starts with one of `TRAV_RELAY_CONTACT_NAME`'s names followed by `,` `:` `!` `?`, nothing, or a request ("Trav Bot, split dinner", "Trav Bot can you split dinner"), or has `@<name>` anywhere.

"ask Trav Bot later" (the name mid-sentence) or "Trav Bot is asleep" is talking *about* Trav, and `"Trav Bot," she said` is quoting someone, so none of them is a mention. A mention is only addressing. It is never an approval, and every booking still goes through `ApprovalPolicy` and the audit log.

## 6a. Adding Trav to a group, and who's who (T-170)

**How to add Trav:** save the Trav contact card, add Trav to your group chat like any friend, then say "@trav hi"; Trav DMs anyone new once to set them up.

- **The contact card** is `docs/trav-contact.vcf` (vCard 3.0, placeholder line `+15555550100`). For a real line, make one with `travContactCard({ line: TRAV_RELAY_LINE, contactName, bookings: 'off' })` from `@trav/agent` (with bookings off its note says "plans, ideas and the tab") and send it to the group lead. Its note says Trav can read the group chat.
- **Every handle is a member.** Each phone number or Apple ID email in the group maps to exactly one member by the address the relay reports (emails lowercased). A contact name is only a label: someone renamed in a phone's contacts is still the same member, and nobody becomes someone else by changing their name.
- **Someone Trav doesn't know speaks (or is added mid-trip):** they are held as a newcomer, on no split, plan or approval, and roast mode is off while they're in the chat with no age. The first time they speak, or 10 minutes after they're added if they stay quiet, Trav DMs them once. The DM says Trav can read the group chat, asks what to call them (pre-filled if someone in the group said "welcome Sam"), and asks whether they're 18 or over. Their answer is never posted, and the question is honest about what follows: if they're under 18, the group goes all-ages and a lead gets a DM asking who covers their share, so people may work it out. Then they're a member, and Trav asks once which payment apps they use and their favourite. If a newcomer says they're under 18, family mode starts, and the family-mode notice, the all-ages refusal and the settle-up line never name them. Someone already in another Trav group answers their setup DM like anyone else: their DM goes to the group whose setup question is open.
- **Someone leaves the chat:** a member stops being on new splits and plans; what they already share stays on the tab. A newcomer who never finished setup is deleted.
- **"@trav leave"** (a lead, or any adult when the group has no lead): Trav says what will be deleted and whether the tab is still open, and the same person replies "delete it" within 10 minutes. Trav says goodbye, deletes the group's tab, plans, memory, every member's private data for it and its queued jobs (the audit log keeps its rows with every detail erased), then leaves. Relay lines have no "leave this group" call yet, so Trav asks the group to remove it.
- **A stray "no" after "@trav leave":** "no" or "cancel" calls the leave off only as the asker's very next line or as a quote-reply to Trav's question. A later "no" is taken as an answer to something else.
- **Renames:** "call me Sammy" renames. "call me tomorrow", "call me maybe" and "my name is spelled wrong" don't.
- Onboarding is on for relay lines: on by default for `TRAV_CHANNEL=imessage_relay`, and on in `apps/server` (`pnpm server`), where the setup DM reaches the newcomer's own address through `resolveContact`. It's off in the simulator, where rosters are seeded (`createTravRuntime({ onboarding })` overrides it). D-055 has the design.

## 7. Before the first live message

1. **Capture real traffic first (T-229).** `fixtures/relay/bluebubbles/` was reconstructed from the server's public docs. With Trav stopped, run `pnpm relay:record` (add `--server-info` to also save the read-only server-info reply; needs `TRAV_BLUEBUBBLES_URL` and `TRAV_RELAY_API_KEY`). It listens on the same `127.0.0.1:<TRAV_RELAY_PORT>/relay/webhook` with the same `?token=` check, so the webhook you registered works unchanged. From the test group, send a message, a photo, a 👍, an un-👍, an inline reply, add and remove someone, and let one message go out from the Trav ID. Each body lands in `.trav/relay-capture/` (gitignored), redacted by an allowlist: only structural values are kept (event type, guids with any address inside replaced, MIME types, service, style, tapback type, booleans, row ids and times); numbers and emails become consistent placeholders, every other string is masked letter by letter, link previews (`payloadData`), edit history (`messageSummaryInfo`) and attachment `metadata` keep only their shape, events the parser doesn't read keep only their shape, and Find My and FaceTime events are not saved at all. Then `pnpm relay:check-capture` runs the real parser over every file and prints what each became, or exactly which field failed (exit 1 if any did). **That printed report is what gets shared.** The captures are still real traffic: never copy them into `fixtures/` (which is committed) as they are. A fixture change is written by hand from the report.
2. **Persistent dedupe (T-185).** BlueBubbles re-sends webhooks after a reconnect. `apps/server` already passes a SQLite-backed `seen` store.
3. **Inbound photos (T-229).** On a live BlueBubbles line `apps/server` downloads each member image from `<server>/api/v1/attachment/<guid>/download?width=1600` (password in the query; this server's origin only, no redirects, 20 s timeout per try) into `.trav/attachments/` under a generated name, and keeps at most 200 files or 7 days. The cap is 3.75 MB, so the image stays under the vision API's 5 MB limit once base64-encoded (the receipt reader checks that again before the model call). A 404 or 5xx is retried after about 1, 2, 4, 8 and 12 s inside one 30 s budget per photo (each try's timeout and the no-resize fallback included). The photo's chat waits for it only about 3 s; after that later messages go ahead in order and the photo (with its caption) follows once its download settles, because the webhook for a new photo can arrive before Messages has finished the transfer. A photo reported only later, in an `updated-message` (tick **Message Updated** on the webhook), is read once, without answering the message's words again. The type comes from the file's bytes. The server is expected to convert iPhone HEIC to JPEG on download (check it once, docs/MACMINI.md §17). If a photo still arrives as HEIC, is too big, or never becomes available, Trav DMs the poster one line saying so (once per photo, across restarts); a later receipt or update retries such a photo at most twice in all. Videos and documents stay on the server. Outbound QR codes go up as multipart uploads from bytes. Sends wait 30 s (text) and 60 s (upload) for the server's answer, and a send that timed out is never sent again. Trav's DMs go to the exact chat guid the member's own last DM came in on (`any;-;…` on newer macOS), else `iMessage;-;<address>`.
4. Start with a two-person test group (Dean plus a second test Apple ID). Check that a message, a 👍 on a proposal, a receipt photo and a ticket QR all work, and that `pacing.failures()` is empty, before adding anyone else. Without the Private API, a "reply yes" works as well as a 👍. The logs show each download as `relay.diagnostic` `attachment_saved`, `attachment_unreadable` or `attachment_refused` with a reason, never a URL.

## 8. If the line gets flagged

Stop Trav (`TRAV_RELAY_LIVE=` and restart). Don't create a new Apple ID on the same Mac right away. Move the test groups to a paid line instead. A ban on the dedicated ID costs nothing else, which is why it must never be a personal one.
