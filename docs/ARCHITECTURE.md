# Architecture

Decisions and why, including what we rejected — that part matters, or we re-argue the same
thing in three months. Detail gets added as we build. To change a decision: edit here and
add a change-log row.

---

## Shape

**A local server owns all state and orchestration. Every client is a thin renderer over a
typed WebSocket protocol.**

```
desktop renderer · web     phone (Expo + UIKit)       thin clients
        │  WebSocket, typed contracts   │ same protocol, end-to-end encrypted link
        │  req/res { id, method, params } · push { channel, sequence, data }
   core server (Node, local, long-lived)
        │  orchestration · adapters · SQLite event log · checkpoints · worktrees · PTY
   codex app-server · ACP agents · CLI adapters · direct API
```

Why not just do it in Electron's main process:

- **Agents survive the UI.** Close the window, the turn keeps running.
- The web client is nearly free.
- The server is headless, so orchestration is testable without booting Electron.

T3 Code and OpenCode independently landed on the same shape.

**The desktop interface has two backends (since 2026-12-08 on `dev`).** The renderer is the
designer's interface (`apps/ui`, imported from his app; see
[luneri-ui-import.md](./luneri-ui-import.md)); TasteCode's classic client (`apps/web`) is
deleted. The page sends every request through one seam, his `apps/ui/src/host.ts`.
`chat.*`, `agents.*` and `shell.*` messages go to a renderer-side engine (`apps/ui/src/engine`,
ours) that answers them from the local server above over the typed WebSocket protocol, so chats,
accounts, models and limits work for every provider the server has. Every other message family
(terminals, project files, git, GitHub and pull requests, projects, MCP servers and skills of
his Connections page, the iOS Simulator) goes to his host process (`apps/desktop/src/host`, see
Desktop shell). Where the two overlapped, his host keeps the feature; chats and agents stay on
the server. Message types live in `packages/host-contracts` (`@yolren/contracts`); the
engine's additions sit in `*-extra.ts` files there.

**Protocol rules:** every payload schema-validated at the boundary, both directions. Push
envelopes carry a monotonic `sequence` per connection so clients detect gaps and resync.
Client transport is an explicit state machine (`connecting → open → reconnecting → closed`)
that queues outbound requests while disconnected.

PR descriptions, comments, and reviews load private repository images through the existing
authenticated `gh` process and typed protocol, not a new HTTP proxy or renderer-held credential.
Repository-file URLs reach fixed Contents/Blob API endpoints; private uploads use a validated
GitHub attachment ID through the same CLI, including renewal of expired private-CDN links.
Responses are bounded to 10 MiB and checked PNG, JPEG, GIF, WebP, AVIF, SVG, BMP, or ICO bytes.
SVG stays in Chromium's isolated image mode, never inline markup, so scripts and external
resources cannot execute. Animated image bytes are preserved. Four concurrent reads share a
bounded queue, and byte-bounded LRU caches in the server and renderer avoid repeat fetches.
Previews start near the visible scroll area and decode asynchronously; relative paths resolve
against the PR head. Public GitHub origins remain image-only in CSP. GitHub permissions still
apply, and neither browser cookies nor signed redirect URLs are copied into renderer responses.

_Rejected:_ everything in Electron main (forecloses the web client). tRPC on the wire (ties us
to a TypeScript client).

**Closing a terminal ends its foreground job, not everything it ever started.** node-pty's
`kill()` only sends the shell SIGHUP; bash and zsh forward it to their jobs, and when the shell
exits the kernel sends it to the terminal's foreground process group. Before that hangup the
server reads the foreground group from a shell it forked as a session leader. A shell still
running after a grace period is SIGKILLed, and the close is done once the shell is gone. The
manager then stops the foreground job in the background, so a chat can open a new terminal at
once: the job gets a grace period to exit on its own, then SIGTERM, then SIGKILL, and a job that
still cannot be stopped is logged rather than failing anything. On a pane or chat close the
shell's grace, the job's grace and the wait after SIGTERM are three seconds each, and the wait
after SIGKILL is one second. Server shutdown waits for every job, under one deadline counted from
the start of the close: a shell still running is SIGKILLed and jobs get SIGTERM from 0.2 s, jobs
get SIGKILL at 2 s, and the close gives up at 2.3 s. That keeps the last SIGKILL inside the
desktop's three-second force stop, and leaves most of the time to SIGTERM, on which servers that
reload on SIGHUP (gunicorn, nginx, postgres) shut down cleanly. Closing or deleting a chat,
removing a project's chats and discarding a worktree wait only for the shells; a project's own
terminal is closed without waiting.

Before each signal the group is listed again. On Linux the job is only signalled while every live
member is still in the closed shell's session, which keeps a recycled group id from being
signalled. macOS `ps` prints 0 as every process's session, so there that re-check guards nothing
and only the shell's session-leader check holds.

Only processes outside the foreground group survive. A job put in the background from the
interactive prompt gets its own group through job control and stays the shell's business, as in
a terminal emulator: `nohup … &` and `disown` keep working, and so does a background job that
ignores SIGHUP, which the OS cannot tell apart from `nohup`. `setsid` leaves the group from
anywhere. Everything else in the foreground group is ended whatever it does with SIGHUP: a
foreground `nohup` command, and the `&` or `nohup … &` children of a foreground script or of a
one-shot `run()` command, which run without job control and stay in the group. On Windows
node-pty already terminates every process attached to the closed ConPTY (read from its source,
not yet tried on Windows).

_Rejected:_ sweeping the whole PTY session (#1162): it also kills `nohup` and disowned jobs that
a terminal emulator leaves running. SIGTERM straight after the hangup: it cut off jobs that need
more than a moment to shut down cleanly. Waiting for the job in the close itself: closing a chat
took up to nine seconds and its terminal could not be reopened meanwhile.

### User feedback goes through the server

**Outbound feedback goes through the local server; the inbox key lives only in the server
process.** The renderer's CSP allows only the local server, so the feedback dialog calls
`feedback.status`, `feedback.preview` and `feedback.submit`, and the server builds, redacts and
sends the Trecko request. Preview and submit share one builder, so the preview is exactly what
is sent, and only `feedback.submit` (the dialog's Send) sends anything. The key is injected at
build time: `apps/desktop/scripts/feedback-endpoint.js` writes the gitignored
`dist/feedback/feedback.env`, which ships as an extra resource outside `app.asar`. Desktop main
passes the server only that file's path; the server reads it once at startup and deletes every
feedback variable from `process.env`, so agent CLIs, terminals and git never inherit the key.
`pnpm dev` reads `~/.tastecode/trecko-feedback.env` instead. Builds without a key answer
`not_configured`, and every entry point stays hidden. The local limits (one send at a time,
waits after each attempt, daily caps, duplicate refusal) only stop the app itself from spamming
the inbox. The key can be extracted from any packaged build, so real abuse protection belongs
in Trecko.

_Rejected:_ a renderer `fetch` to Trecko (widens the CSP and puts the key in the renderer).
Leaving the key in the server's environment (every child process would inherit it). Compiling
the key into desktop main (main never needs it).

### What the app knows about itself stays with it

**A program the app starts is not told the app's own data folder, port, window or build.** The
desktop shell gives its server those in `HARNESS_*` variables, and an agent, a terminal or a
script that inherited them would point a copy of the app, its tests or `pnpm dev` at the user's
real data. `packages/proc/src/own-environment.ts` names them once. `spawnOwned`, which `spawnCli`,
git and every adapter go through, leaves them out of a child's environment; terminals and the few
direct starts of the desktop shell call the same function. The server keeps them in its own
`process.env`, where some are read late, and so do its worker threads.

- A variable is left out only while it has the value this process has. What is handed over on
  purpose arrives: `HARNESS_WORKSPACE_PATH`, a token for one program, or an agent's own
  environment in Settings, which may name another `HARNESS_DATA_DIR`.
- Who set it does not matter. A `HARNESS_DATA_DIR` chosen for the headless server is that
  server's folder, and a copy started by one of its agents must not open it either. A value in a
  shell's profile still counts in a terminal, because that shell reads the profile itself.
- A part of the app itself says `ownProgram` and gets everything (the background host).
- Names that merely start alike pass, since other products use `HARNESS_` too. A test fails when
  the sources read a name that is not in the list.
- `PWD` goes too: the shell sets it to the data folder for its server, and a child has a folder of
  its own.

The tests keep to the same rule. `tools/vitest/config.ts`, which every package that can reach the
app's data uses, drops these variables and points the data and settings folders at a temporary
folder before Vitest starts a process.

_Rejected:_ deleting them from the server's `process.env` (late readers would silently fall back
to the usual folder). Dropping everything that starts with `HARNESS_`.

### Phones connect over an end-to-end encrypted link

**A paired phone is one more client of the same protocol, reached directly over the local
network or a tailnet, with every frame encrypted end to end.** Every build offers it and none starts it: access is off
until a person turns it on or asks for a code in Settings › Phone, and an "on" that an older build
stored for developers only reads as off. Turned on by asking for a code, it goes off again with a
code no phone used. `HARNESS_PHONE_ACCESS=0` takes it out of a build: then
nothing can open the phone listener (resuming, turning access on and pairing all refuse with
"Phone access is not part of this build."), `phone.status` answers `available: false`, and the
desktop hides Settings › Phone. Once on, a second listener (`HARNESS_PHONE_PORT`, default 4317, or 4318, 4323
or 4324 when that is taken and no phone knows it yet; `HARNESS_PHONE_HOST` binds it to one address, for tests) accepts WebSockets on `/link` from private, link-local, loopback and tailnet
(100.64.0.0/10) addresses only, refuses any request carrying an `Origin` header (no page can
reach it), and speaks nothing but a **Noise IK** handshake (`Noise_IK_25519_AESGCM_SHA256`,
prologue `tastecode-link/1`) until the phone has proved its key. The pairing code is a
`tastecode://pair` link holding the computer's static X25519 key, its port, its addresses (local
name, Wi-Fi, Tailscale) and a one-time secret that expires after ten minutes. The code must
come from the intended computer. Its public key is pinned. The phone keeps several computers by key. A familiar name
with a new key needs confirmation and gets a separate entry. Switching keeps each computer's
saved chats, drafts, review notes, alerts and waiting messages separate.

Both IK handshake payloads are empty. The first IK message can be replayed, so it cannot
register a device or spend a pairing code. The phone sends its name and any one-time secret
in the first encrypted transport record. The computer checks that record against the current
pairing and revocation state before admitting the phone. The computer's answer, including
any refusal reason, is encrypted. Both apps must be updated together. The QR format and saved
keys stay the same. The WebSocket upgrade, timing and traffic sizes remain visible on the
network. The protection for app data comes from [Noise IK](https://noiseprotocol.org/noise.html). Both
implementations (Node's crypto in `apps/server/src/phone-noise.ts`, CryptoKit in
`apps/mobile/modules/tastecode-link`) reproduce the published cacophony vector byte for byte.
The cipher is AES-256-GCM because packaged builds run the server inside Electron, whose crypto
(BoringSSL) has no ChaCha20-Poly1305; the release gate's native proof runs a whole handshake in
the packaged app.

**Framing.** A binary WebSocket message carries up to 64 MiB of plaintext in full
65,535-byte Noise records and a shorter authenticated final record. An exact multiple of
65,519 plaintext bytes needs an empty final record. Bad tags, order or termination close
the link. Each direction rekeys after 4,096 records and keeps its counter.

The encrypted hello negotiates `parts1`, DEFLATE and batching. Without parts, one message
carries one frame. With parts, the computer can split a large reply or push into 4 KiB
pieces before encryption. It waits for receipts after 32 outstanding pieces on a route
under 150 ms round trip, four otherwise. Short replies can pass between pieces. Pushes
keep their order.
The phone joins the pieces before decoding the text. The 64 MiB limit also applies after
inflation. A cancelled transfer can discard the partial frame.

[The transport](../apps/server/src/phone-transport.ts) can shorten fixed JSON property
names or use a fresh raw DEFLATE stream per frame of at least 1 KiB. Only successful
project, search, history, item, queue, diff, subagent, branch, pull request file, model
and attachment reads and selected chat, queue and project pushes qualify. Requests,
handshakes, errors, write replies, account and sign-in records, key settings, MCP and
terminal traffic never use DEFLATE. Compressed sizes round up to 256 bytes and must save
space. An observer still sees timing, counts and approximate lengths. Repeated inputs
can reveal a change across a size boundary. Chat text itself can contain secrets.

**Keeping the link.** The code and the phone hold every address of the computer
([reachable.ts](../apps/server/src/reachable.ts)): its local name, the local network, Tailscale,
then networks that only exist inside the computer. While access is on the computer looks at its
addresses every few seconds. One that comes or goes (Tailscale switched on, another Wi-Fi) changes
the page, makes the code on screen anew, and reaches a connected phone with `system.info`.
The phone refreshes the address list from the authenticated
computer. The last good address for this network leads. Others start 180 ms
apart or sooner after failure. A verified refusal ends the race. The phone can authenticate
a new route while the old one still works, switch pushes to it and let old replies finish.
The server pings every 20 seconds. The active phone checks every 20 seconds, skips busy
links and probes with `system.info` on wake. A failed probe only restarts a still silent
link. Wi-Fi to mobile data handover has not been tested on a real phone.

A reconnect proves the key again. A token and the last sequence number request missed
pushes from one buffer per device (512 frames or 256 KiB, discarded two minutes after
the last link closes). Greetings and terminal streams stay out. The phone skips duplicates
and refreshes state on gaps or a failed resume. Reads can repeat. Replay never runs
commands, approvals or answers again. Only the first answer to a pending request wins.

**Phone chat state.** The outbox checks a temporary side chat against its listed parent
and sends to the side chat ID. A generated title replaces only the initial title.
File approvals preview a complete patch from a matching live step in the active turn.
A changed preview requires a new decision. Terminal lists can identify the opening
device without exposing its ID. Local commit drafts save the selected paths with the message.

**Delivery and confirmation.** Send first saves the prompt, pictures, destination and
submission ID in a protected outbox on the phone. Only the active computer's outbox drains.
iOS decides whether to give it background time. This is untested on a real device.
Picture uploads resume at the offset the computer reports. After a lost reply the phone
checks the ID with `thread.queue`. A receipt settles the send, a definite miss permits
retry with the same ID and an unknown result waits for review. The computer also reserves
a new chat by its first prompt ID and keeps receipts for removed prompts. Exactly-once
delivery here means accepting a submission once on a matching computer. It cannot
guarantee exactly one provider run. If the computer crashes after the provider accepts
work but before the start is recorded, check the chat before resuming. An older host
that ignores the first prompt ID can create a second empty chat or checkout on retry.

Once accepted, a waiting prompt belongs to one SQLite queue per chat. Either device sees
edits, moves and removals. If both edit one message, the last edit wins. The computer
can work through the queue with the phone offline. Stop, a plan limit or a restart can
leave it paused. A person can resume it or opt in to continue at the reported plan reset.
The computer saves that choice, restores the timer on startup and consumes it once.
This never spends a reset.

A Git push from a phone names the branch and commit ID the person confirmed. Branch changes and
commit undo check the local checkout. Pull request checkout checks both the displayed
remote head and the local snapshot. A checkpoint restore includes the version from the preview, so a change to a file's contents invalidates the
preview even when the file list is unchanged. An older desktop cannot supply these checks.
The new phone cannot push or restore there. It never falls back to an unchecked write.

The server's private key lives in the OS credential store, one per data folder; paired phones
are stored as public keys in `app_settings`.

**What a phone can do.** [The phone policy](../apps/server/src/phone-policy.ts) is the
only source for `PHONE_METHODS` and `PHONE_CHANNELS`. Entries classify reads, changes,
decisions, terminals, incoming keys and actions on the device itself. Dispatch rejects
unlisted calls before parsing arguments and checks the named rule for listed calls.
`isPerson` means a proven app window or paired phone. **There has been no independent
security review of the phone's permissions.** A shell runs with the computer user's
rights. Pair only a device you trust with those rights.

A phone can manage accounts, start and cancel sign-in, choose models and defaults,
install or update agents, manage skills and HTTPS MCP servers and sign in to GitHub.
Project paths must match a listed project or checkout. Chat file checks follow links.
Folder browsing, adding a project and installing a skill can select a new folder.
Account homes must be managed or offered by the computer. The computer picks provider
commands and opens MCP sign-in pages. The phone gets a cancellation handle. A person
can type commands in a watched shell or set Until This Passes in the chat folder. API keys and private header values only go in.
The link filters structured credential fields from replies and pushes. It cannot scrub
arbitrary terminal output or chat text. This server has no separate API connection service.
Pairing others, enabling access, program paths, custom launch commands, browser imports,
schedule webhook addresses, spending resets and granting computer use stay on the computer.

**Bounds and removal.** Each phone can have 32 requests in flight. Requests fit in 4 MiB
except `attachments.saveImage` (35,000,000 bytes). A prompt can have 32 attachments.
Pictures up to 25 MiB travel in pieces of up to 128 KiB of base64. The computer keeps
eight partial uploads per phone, 24 total, in memory for ten minutes after the last piece.
A restart loses the partial copies. Project shells and scripts have the same eight and
24 limits. A phone can watch 16 tabs and type into or resize watched project terminals
even when opened elsewhere. Provider jobs stay private to their owner. Leaving a screen
does not close a shell.

`phone.leave` removes only the calling phone. As with desktop removal, the server revokes
its links, clears alerts and partial uploads, stops its checks, cancels scheduled continues
and tries to cancel pending logins, stop its tabs and pause its schedules. Watching a tab
does not transfer ownership. Existing turns and runs continue. Turning access off keeps
pairings. Desktop removal keeps local work on the phone for pairing again. Forget on
the phone deletes that computer's local work even if offline. If removal was not confirmed,
remove the entry on the computer too.

A chat's setup (model, reasoning effort,
service tier, access level) is kept by the server, not by each client: `thread.settings` reads
it, `thread.setSettings` and `thread.setApproval` change it, and the `thread.settings` push
carries every change, so a pick on one device shows on the other at once. Both devices share hidden models,
composer defaults and five preferences (send during work, bullets, thinking, desktop
alerts and how to show limits). The window imports missing preferences from local storage.

The phone app is Expo with its interface written in Swift: UIKit view controllers (iOS 26, Liquid
Glass) under one native view that the React root fills the screen with, in the local
`tastecode-ui` module, beside the `tastecode-link` module (Network.framework and CryptoKit, keys in the Keychain). Protocol logic,
reconnects and state are TypeScript and import the shared contracts' types. TypeScript also
words what the screens show (`src/view`: chat rows, step summaries, approval subjects) and sends
it to Swift as JSON; an open chat sends only the rows that changed, so a streaming reply carries
its own text and nothing else; Swift reads that JSON off the main thread. Swift draws and asks
back through one action event. The chat transcript is a collection view whose layout knows every
row's exact height, rows laid out on a background queue from Markdown blocks
measured once and cached, and in a long reply only the blocks near the screen built. Text is
drawn off the main thread into IOSurfaces (also a screen and a half ahead of a scroll), which the
main thread hands to Core Animation as they are; a streaming row moves only itself and the rows
below it. On a wide iPad, review can open beside the chat. Drafts and unsent review notes
stay on the device. Android can bundle the shared code but lacks both native modules. The phone app has its own npm install, outside the pnpm workspace.

**Shared transcript.** `apps/mobile/src/view/steps.ts` imports tool rows, step wording,
file changes and word differences from `apps/ui/src/engine/chat` and `apps/ui/src/chat`.
The line over a run of steps is the desktop's too (`chat/work-summary.ts`). Metro watches the UI and contracts source
folders. For imports from the UI it resolves relative JavaScript paths to TypeScript, maps
the product name to the contracts source and uses `src/view/engine-dev.ts` for the two tool
helpers so the app does not load all protocol schemas.

iOS protects the recent chat list and rows (`ViewCache`) and unsent drafts (`Drafts`).
Both stay out of backups and are cleared when the computer is forgotten. Saved history is
read-only. A new prompt can wait in the outbox. Links can open a known chat or fill a draft in a known project. They cannot send
or approve. Local alerts compare chat states while the app can run.

**Remote alerts.** The relay in `apps/relay` is written but not deployed. iOS can suspend the
app and its direct link. Apple Push Notification service (APNs) can deliver an alert then.
Only the relay holds the Apple signing key. Shipping that key to every computer would give
every installation authority to send for the app. Routing chat traffic through the relay
would expose more metadata. The direct link remains separate.

The phone registers its device token and APNs environment. The relay seals the registration
and issue time with AES-256-GCM. It sends this 14-day grant by silent push to that device.
Returning it to the HTTP caller would let someone with a token obtain the grant. The phone
passes it to the computer over the paired link. The relay opens the grant on each send.
It keeps no device registry, message store or queue. Rate counters and APNs connections
live in memory. Removal stops new sends from the computer. A copied grant expires on its
own and cannot be revoked at the relay.

The computer pads the chat ID, title, event, time, sequence when present and alert kind
together to 512 or 2,048 bytes. Each send uses a fresh X25519 key pair, the phone's alert
public key and HKDF-SHA256 with a random salt and a secret shared over the paired link.
AES-256-GCM protects the result. The notification extension opens it on the device.
The relay can see network addresses, device tokens, environment, time, size class and
whether a send withdraws an alert. An HMAC-SHA256 tag lets APNs group alerts. The relay
can tell when the same chat recurs within a pairing. The proxy must not log addresses.
An alert opens the chat. Allow and Deny stay there so the person can read the request.

_Rejected:_ one large transfer ahead of every reply (slow links stall small actions),
a shared compression history (later lengths could reveal earlier secrets), blind retries
(a lost reply could run a command twice) and separate queues (the phone could miss an
edit or go to sleep before the next turn). The earlier phone design put bearer tokens in a
plaintext WebSocket URL (safe only on
Tailscale, readable by anyone on a café Wi-Fi). TLS with a pinned self-signed certificate
(React Native's WebSocket cannot pin, and Node needs a certificate generator). A relay server
(traffic and metadata would leave the user's machines; a relay can come later, carrying the same
encrypted frames). A fully native Swift app (Android would share nothing). Screens composed in
React from `@expo/ui`'s SwiftUI components (the first version): menus, toolbars, the composer's
glass and scrolling could not be shaped as iOS draws them, and every streamed delta re-rendered
React. Screens as one SwiftUI hierarchy inside an `@expo/ui` host (the second version): a held
chat's grey highlight stayed about 0.8 s after its menu closed, with no way to end it; the chosen
typeface replaced the monospaced face of keys and diffs; and the UIKit transcript sat behind a
representable. The transcript in SwiftUI (a lazy stack of `Text`): every streamed delta parsed and laid out
the whole reply again on the main thread: streaming the same reply in a simulator, it used about
three times the main thread's time the UIKit transcript does. Transcript text drawn in
`draw(_:)`, even with `drawsAsynchronously`: the main thread typeset every changed block and then
waited at each commit for Core Animation's drawing queue, about 60% of its busy time while
streaming. Text as plain `CGImage` contents: it cost the main thread 5–10% more CPU while
scrolling than IOSurfaces, which Core Animation shares with the render server rather than
sending over.

---

## Desktop shell: Electron

**The primary desktop client is Electron on macOS and Windows.** One Chromium renderer gives
both platforms the same layout, text and motion implementation. Tauri and other system-webview
shells are smaller, but their Chromium/WebKit split would make visual parity a permanent
cross-platform problem.

The local Node server remains a separate long-lived process behind the typed WebSocket
protocol. Closing or restarting the Electron window does not stop active agents. The renderer
stays a thin client and never owns orchestration, persistence, provider processes, the PTY, or
credentials. Quitting asks the server to shut down over IPC (`{ type: 'harness:shutdown' }`),
so it flushes streamed text and closes the store; the desktop force-stops it only after three
seconds. A crashed renderer reloads once on its own and then offers a Reload dialog instead of
looping. The packaged server takes its port from the renderer's compiled CSP, so a stray
`HARNESS_PORT` cannot split the two.

Durable user data never lives in the OS temp folder, which the system may clean at any time.
Pasted attachments are written under the app's data folder, because chat history keeps their
paths; files pasted by older builds into `<temp>/TasteCode/pasted-files` stay readable. They
are never pruned by age: only chat history knows whether a file is still referenced. Pictures
sent with a message (`attachments.saveImage`) lie in `attachments` beside the database. What
older builds saved in the temp folder is brought over at the start under the same name, which is
how a stored path is still found once the system has cleaned that folder. Deleting a chat removes
its pictures unless a message of another chat names them. New
isolated chat checkouts live in `trees` beside the database for the same reason
(`HARNESS_WORKTREE_DIR` overrides it); existing checkouts keep their stored paths.

Electron's weaker security defaults are fixed in the shell: `contextIsolation: true`,
`nodeIntegration: false`, sandboxing, a strict CSP, a narrow typed `contextBridge`, and
deny-by-default external navigation. The renderer never spawns a process, touches the
filesystem, or reads a credential.

**The designer's host process does that work for his panels.** Main starts
`apps/desktop/src/host` as an Electron utility process and hands each window of the interface a
`MessagePort` of its own to it; main only introduces the two ends. The host runs terminals
(`node-pty`), reads and writes project files, runs `git` and `gh`, and drives the iOS Simulator
on macOS. Because that port is full machine access, main hands it out only to the interface's
own page, in its main frame, in one of the interface's own windows (`luneri-ipc.ts`); webview
guests, subframes and pages that navigated elsewhere get nothing. A host that exits while the app
runs is started again with a short back-off and every page gets a fresh port; quitting asks it to
end its terminals as process trees and exit. It starts `.cmd` shims through `@harness/proc`'s
`spawnCli` and other tools through `spawnOwned`, never through a hand-built `cmd.exe` line.

_Rejected:_ Tauri/Wails/Neutralino use divergent operating-system webviews · separate AppKit
and WinUI clients create two permanent UI implementations · a web-only primary cannot own the
native terminal, filesystem and credential-store surface. The Rust + GPUI rewrite is preserved
on `archive/rust-rewrite-2026-08-15`; it is not part of `main`.

### Embedded browser previews

_Status 2026-12-08 on `dev`:_ the designer's Browser tool is a `<webview>` in the desktop app
(an iframe in a plain browser), and main hardens it with the same `configureEmbeddedBrowser`
policy. The browser annotations, the agent-driven tab and the recently used pages described
below were the classic client's renderer code and are not in his interface yet; the agent's
browser returns as a draft package, and until it lands the engine does not announce browser
tools to agents.

**Page previews use a renderer-owned Electron `<webview>` guest, never an iframe or an
operating-system webview.** Before attachment, the main process strips preload access, assigns a
dedicated persistent partition, disables Node integration, and requires sandboxing, context
isolation, and web security. Top-level navigation accepts HTTPS anywhere and HTTP only on
loopback, where dev previews bind 127.0.0.1. Programmatic navigation is checked through the
session request API; stopping inside `did-start-navigation` can crash Chromium. This policy
is not a general subresource or network firewall. The guest denies permissions, keeps
attempted new windows in the same preview, and exposes an explicit validated system-browser
handoff. Guests keep Chromium's background throttling, so a hidden or minimized window does not
run a page's timers and animation frames at full rate. Hidden full-page captures use their own
unthrottled offscreen window instead.

The guest remains a normal DOM element, so it follows the animated workspace without a native
overlay or bounds IPC. A renderer `ResizeObserver` fits fluid, desktop, tablet, and mobile modes;
fixed modes retain their requested CSS viewport and scale the complete guest to fit instead of
stretching it. All modes therefore share Electron's Chromium path across macOS, Windows, and
Linux.

Browser annotations live entirely in the trusted renderer: an overlay intercepts clicks,
reads bounded DOM descriptions on demand, and captures the guest's visible pixels. There is no
new guest preload, IPC, global, event listener, stylesheet or DOM mutation. Leaving the mode
removes the overlay and stops polling. Going to another page discards the round; a reload of
the same page keeps it, because dev servers reload pages under an agent's edits. Open shadow
boundaries use `>>>` in a DOM path, while frames and closed roots are represented by their host elements.
Pins follow current element rectangles; removed elements retain their captured reference with
an explicit missing-element label. A replaced element with the same selector can inherit a pin.

`executeJavaScript` runs in the page world. A hostile page can falsify DOM metadata or deny the
read, so the host validates shapes, counts and finite coordinates, bounds and strips control
characters, and quotes all page strings as untrusted JSON. Every read of the page has a time
limit, and a selector it cannot resolve counts as a removed element, so neither a hung page nor
a bad selector stalls the mode. It cannot supply user comments,
create pins without a host click, invoke a host action or receive host state through this
stateless pull. Screenshots are also untrusted reference content. Quoting reduces instruction
confusion; it cannot guarantee that an agent will resist every visual or textual injection.
Crops use the captured bitmap dimensions relative to the guest's CSS viewport, independently
of host scaling and device pixel ratio. Only visible portions are captured, at selection time.

Add to chat moves a round into the composer as one chip per comment and saves each crop. The
draft holds only the chip; sending expands it into a quoted block and collects the screenshots
of chips still in the draft, so the ordinary send, queue, Steer and rejection recovery stay
authoritative. The block is also what lets the transcript draw the chip again after a restart.
The comment itself is the user's request and keeps its lines and joining characters; the
block's closing sentence separates it from the page data and is free text, so it can be
reworded without old messages losing their chips. A comment belongs to its page, not a provider,
so its chip survives a provider or project change. Copying one gives the user's words alone,
and recalling a sent prompt brings each chip back with its screenshot.
No protocol or shared-contract changes are required.

_Rejected:_ guest-to-host message channels, privileged guest preloads, persistent injected
listeners and DOM overlays would add an unnecessary trust boundary and cleanup obligation.

**An agent drives only its own chat's tab, through the same guest.** The server routes a
`browser.command` to the window that shows the chat; the renderer checks every page against
the address bar's rule again, and the session filter above stays the last line. While a tab is
agent-driven, the main process drops its downloads. The field check that keeps agents out of
password, sign-in code and payment fields, the typing itself and clicks run in a JavaScript world
of TasteCode's own (`executeJavaScriptInIsolatedWorld`): it shares the page's DOM but not its
globals, so a page cannot replace `querySelector`, value setters or labels to slip a field past
it. Clicks are DOM clicks there, because native input events do not reach a guest whose window
is in the background. Reading text, scrolling and the console run in the page's own world on
purpose: what they return is the page's word, which can lie, and it reaches the agent only as
quoted, bounded data. A page that lies there can mislead the agent, not get past the field check.

**The Browser's recently used pages stay in the renderer's own storage.** A tab the user opened
lists a page once it has finished loading, newest first and capped at 50. A fragment move does
not add a row, and a username or password in the address is dropped before saving. The agent's
tab and Design previews record nothing, because their pages are not the user's history, and
only the user's tabs offer the list, because a row loads in the tab that shows it. Like the
other device preferences the list is per renderer origin, so the dev renderer and the packaged
app keep separate lists. _Rejected:_ the server's SQLite store, which would need a contract
change and a protocol round trip for data no other client reads; and Chromium's history for the
guest partition, which Electron exposes only as each guest's back and forward list, gone with
the tab.

**The user's page is never taken away without a word** _(2026-12-23)._ An agent works in a Browser
tab of its own beside the user's; a link of a chat opens in the user's tab. What main refuses, or
turns into a download, it says to the window that shows the page (`browser-page-notice.ts`), and so
does a page with unsaved changes: the question is drawn by the window, because a native box would
stop every window. A page may write to the clipboard or fill the app's window only right after a
click or key press on it. A page of the chat's folder keeps its opaque origin, so it gets
`localStorage` in memory instead of `allow-same-origin`, which would let it read its folder. Its
address rests while the tab shows the web and works again only for that tab's own way back.

### Desktop update assets

The desktop updater finds releases in `Leonxlnx/tastecode` through the public release Atom
feed on github.com. The API's anonymous limit is 60 requests an hour per IP address, shared
by everything behind one office, school or VPN address, and an anonymous 304 still counts.
The feed is outside that limit. A check that finds no newer version tag in the feed spends
no API request. The newest newer tag costs one request to `/releases/tags/<tag>`, which
confirms the release is published and supplies the asset digests. When that tag has no
published release (drafts and bare tags answer 404), when none of the feed's ten newest
tags is the installed version or older, when a feed entry has no readable tag, or when a
full feed has nothing newer but no longer lists the installed release (later-published
older versions can push a newer release out of the window), the release list is read
instead. The feed is ordered by publication, so while it still lists the installed release
everything published after it is in view. A check therefore spends at most two API
requests while the project has fewer than 100 releases. Either way the highest semantic
version wins regardless of publication order, and downgrades stay disabled.

GitHub's pre-release flag does not matter: during the alpha every release is published as
a pre-release, and every published release reaches every install. Drafts stay invisible.
Beta 7 through 0.1.1 select by publication date; those installed clients still require the
newest public release to contain both desktop installers. The client requires the matching EXE or DMG and verifies
its size and SHA-256 against GitHub's asset metadata.

Downloads survive failures and restarts. The installer is stored in the machine's cache
directory (`~/Library/Caches/TasteCode/update-downloads` on macOS, local AppData on Windows)
under its SHA-256, and the next attempt asks for the remaining bytes with a Range request.
A minute without data ends an attempt and keeps the bytes so far. The bytes are verified
before use, kept until the version is installed, and discarded when a check finds nothing
newer. An update that waits for a later start (a quit with chats running, a developer build)
is therefore fetched once. A verified download also survives a failed preparation (`ditto`,
`hdiutil`, `codesign`, a timeout or a Squirrel error); only proof that the package itself
is bad (wrong signature, invalid or corrupt image) discards it, so a local failure never
costs a silent 500 MB re-download. Removal retries and never fails an update, because
Windows virus scanners briefly lock fresh installers.

A developer build asks the team's private preview feed first. A preview release that carries
only another system's installer is passed over; when none is for this computer, or the GitHub
login may not read the feed, the public feed decides. A feed that did not answer is an error
and not "up to date", which would also discard the waiting download.

Background attempts never surface their failures. An offline launch, a GitHub outage or a
dropped download falls back to the last verdict, is recorded in the opt-in diagnostics log,
and retries after 5, 15 and 30 minutes, then hourly. A rate-limited answer waits for
GitHub's reset. A check the user starts, and a failed install of a ready update, show the
error. After the machine wakes, an overdue check runs within 15 seconds.

Update ends the app, installs, and opens the new version by itself. On Windows the installer
runs silently and starts as the last step of the quit: it gives the app about two seconds
before it ends every process of it, less than the server may need to save. A ready update also
installs at a quit with no chat running; a developer build does so only with a newer preview
build, never with the public release, which has fewer providers. An installer runs after the
app is gone, so the app writes down which version it was installing
(`update-install.json`): still in the old version at the next start, it says so and does not
try again unasked. Starting the app while it is still quitting opens it again afterwards.

On Windows a ready update does not end the search: the hourly check fetches a newer one beside it,
and the older one stays installable until the newer one is whole and verified. A quit or Update
stops that fetch, but not the last step, in which electron-updater copies the newer installer into
the folder of the older one: stopped there, it would delete both. Someone who leaves
the app open over several releases restarts once. On macOS the first ready update stays, because
Squirrel.Mac already holds it and what a second one does to it has not been tried on a Mac.

Installation remains owned by electron-updater's NSIS and Squirrel.Mac paths. On macOS,
the client mounts the DMG read-only, validates its app ID, version and signature, and
creates Squirrel's ZIP locally. A private loopback endpoint supplies the verified file
with locally computed SHA-512 metadata. It closes after the native updater consumes the
file. Quit waits for active download cleanup so a mounted DMG is detached.

Beta 7 retains the public YAML/ZIP assets needed by beta 6. Starting at beta 8, only the
EXE and DMG are uploaded; the complete checksums and packaging proof remain local.
The cutoff and remaining beta 6 users are covered in [RELEASING.md](./RELEASING.md).

_Rejected:_ replacing app bundles with a custom shell/helper installer would duplicate
native signing checks and replacement logic; a second release repository would split
the release process. Removing compatibility files in beta 7 would strand beta 6 users.
Sorting by publication date allows an older, later-published platform proof to hide the
current version and fail asset validation before the downgrade check runs.
Conditional API requests with ETags do not save the anonymous limit. electron-updater's
YAML feeds and blockmaps would add files to every release and give up the two-asset
release that installed clients rely on, so differential downloads are not offered either.
Stable and beta channels keyed on the pre-release flag were built and removed the same day:
with every alpha release published as a pre-release, a stable default would have blocked all
updates. Channels need a real stable line first, at v1 at the earliest.

### Crashes on the desktop

The shell starts a stopped server again, up to eight times in a row, each after a longer
pause. A server that keeps stopping then leaves its reason in the window, with Retry. Every crash of the server, the
window or the app goes to `crashes.log` in the app's data folder (`diagnostics/text`), which is
always on, stays on the computer and holds at most twice 128 KB: exit code, how long it ran,
the memory at the last sample (every 30 seconds) and the error lines of the last output,
with quoted text, secrets and home folders left out. The crash dialogs open it. The fuller
diagnostics log stays opt-in.

After two crashes within ten minutes (counted in `recent-crashes.json`, so also across starts)
the window opens on New chat instead of the chat that was in front, because that chat may be
the cause. A window that is up when the server goes down the second time leaves the chat in front
the same way, without loading its page again: what was typed or attached stays, and any other
page stays in front. The note about it waits until the server answers. Chats that were only read
ahead (the pointer rested on their row) are let go of then too, and one whose reading the server
did not survive at once: neither a reconnect nor the pointer reads such a chat again, only
opening it does.

A closed output is no crash: whatever started the app may be gone before it, so the app, its
server and its host ignore a broken stdout or stderr (`packages/proc/src/output.ts`). What the
updater says goes to the diagnostics log, with addresses cut after the host.

---

## Stack

|                    |                                                                      |                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Language / runtime | TypeScript 5.9.3, Node 24 LTS                                        | One language across the server, adapters, interface, and desktop shell                                                           |
| Monorepo           | pnpm workspaces + Vite                                               | pnpm's store keeps worktree-heavy development cheap                                                                              |
| Desktop            | Electron 43                                                          | One Chromium renderer across macOS and Windows                                                                                   |
| UI                 | React 19 with the React Compiler, Vite 8 (`apps/ui`, the designer's) | Shared renderer behavior and app-owned controls                                                                                  |
| Chat list          | The whole chat drawn; earlier turns asked for near the top           | No virtualization in the designer's interface yet (the classic client used TanStack Virtual, end-anchored)                       |
| Markdown           | His own reader into React elements, never HTML                       | Streamed text, unclosed code blocks; no syntax highlighting yet (the classic client used Streamdown + Shiki's JavaScript engine) |
| Code editor        | CodeMirror 6 (Files)                                                 | Edit, save, create and rename project files in the right panel                                                                   |
| Styling            | CSS token layer (light only for now)                                 | Themes, geometry, density, and motion remain app-owned                                                                           |
| State              | React external stores (`useSyncExternalStore`) fed by the engine     | The engine turns server events into his chat items                                                                               |
| DB                 | Node SQLite, WAL, FTS5                                               | Append-only events and rebuildable read models remain unchanged                                                                  |
| PTY                | `node-pty`                                                           | The shared process layer handles Unix PTYs and Windows ConPTY                                                                    |
| Tests              | Vitest + live Electron checks                                        | Captured provider frames and platform runs remain the final contract                                                             |

**On Effect-TS:** T3 Code uses it throughout and it genuinely fits this problem. We don't
adopt it for v1 — the learning curve colors every signature and with two developers the
fluency cost outweighs the benefit before we've shipped. We take the patterns (explicit
layers, typed errors, drainable workers) in plain TypeScript. Revisit if orchestrator
concurrency bugs become a recurring pain.

---

## Agent adapters

**One internal model: Thread → Turn → Item.** Borrowed from Codex because it's the best
designed and maps straight onto the UI. Items are `message`, `reasoning`, `command`,
`file_change`, `tool_call`, `plan`, `error`, each with a `started → deltas → completed`
lifecycle. Adapters translate _into_ this. Nothing engine-specific leaks past them.

| Tier       | Mechanism                        | Engines                                                                                 | Fidelity                              |
| ---------- | -------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------- |
| 1 — Native | Vendor protocol or supported SDK | Codex (`app-server` JSON-RPC), Claude Code (Agent SDK), OpenCode (HTTP), Pi (RPC JSONL) | Full where the protocol exposes it    |
| 2 — ACP    | Agent Client Protocol over stdio | Antigravity (`agy acp`), Grok (MCP/agent-tools mode), Gemini CLI + 34 others            | Good. One adapter, long tail for free |
| 3 — CLI    | Headless NDJSON                  | Cursor, Grok                                                                            | Adequate. Version-pinned, fragile     |

The ACP agents are a list in the code (`packages/adapter-acp/src/agents.ts`), not a download.
The public registry gives a command for each agent and changes daily; an entry taken from the
network would be a command on somebody's computer that nobody here has read. So the app never
loads it: Settings opens the registry's page, and an agent that isn't listed is added by the
command the person types. The line that installs a listed one is shown before it runs.

Engines can appear in more than one tier. We default to the highest fidelity available, with
a user override. Claude Code now runs through Anthropic's Agent SDK while keeping the user's
installed `claude` executable and account, so the adapter gets a persistent prompt stream,
interactive permissions and questions, and live control calls without making shared behavior
depend on that vendor. A different Claude surface can still replace it without touching the UI.
The user can instead run it through `claude -p` with stream-json on both pipes, where the adapter
speaks the same control protocol itself (`cli-runtime.ts`); an engine declares such choices as
`capabilities.runtimes`, and the server stores each account's choice and applies it at every
launch of that account.
Because the adapter always names that executable, the SDK's optional per-platform CLI packages
(about 290 MB each) are removed from the dependency graph in `pnpm-workspace.yaml` and excluded
from the desktop package; the app ships no Claude binary of its own.

**Users may register protocol-compatible executables as separate harness sources.** Each
entry names an existing adapter protocol and stores an executable, fixed argv, optional launch
directory, and non-secret environment overrides in
`~/.tastecode/custom-harnesses.json`; arguments never pass through a shell, and secrets
never belong in this file. Provider CLIs, terminals, and custom commands resolve against a
desktop-safe PATH. GUI-launched Electron apps do not inherit a login shell, so the server
adds conventional user locations such as `~/.local/bin`, Homebrew's prefix, and
`%LOCALAPPDATA%/Programs/OpenAI/Codex/bin`. On macOS and Linux it also asks the login shell for
its PATH, once in the background and again after one of that shell's start files changed, or a
minute and more after it was too slow to answer; only PATH is taken, behind the known locations. A list alone left agents out that the app's own
Terminal found (MacPorts, nix, a folder of one's own). Settings can also
name one executable per built-in CLI provider or ACP agent. The server validates it, stores it
with the app settings and applies it through one override table in `@harness/proc`, so
detection, version checks, launches, and sign-in and update terminals all reach the same file;
running processes keep theirs, and phone links may neither read nor change it. Codex's adapter
owns its official standalone install command, so fresh desktops do not need npm to install
their first provider. The server allowlists that same command for guided setup. When a mod boots
from its own directory,
`HARNESS_WORKSPACE_PATH` retains the active project for its wrapper and native protocols still
receive that project normally. The source gets its own model catalog and persisted identity, so
a fork can coexist with the stock CLI without replacing it.

Settings can run a bounded compatibility check before the first prompt. Codex, Claude Code, Pi,
OpenCode, and ACP complete their actual initialize handshake; one-shot CLI adapters run only their
free help/model-discovery command. Claude's SDK probe uses a never-yielding prompt stream, so it can
read models and account metadata without starting an Anthropic API request. Its synthetic `default`
row is discarded, live aliases are presented with their resolved version numbers, and the live list
is merged with Claude Code's complete versioned catalog. Missing executables,
inaccessible directories, protocol failures, and timeouts are reported separately, and timed-out
protocol children are disposed. A successful check proves the advertised handshake, not arbitrary
behavior in a modified implementation, so version drift and custom-server instability remain
disclosed. Parked built-ins stay hidden unless the user explicitly registers one of these sources.

**`capabilities()` is what makes it honest.** Not every engine can fork, steer, or emit
reasoning. The UI reads capabilities and hides what's unavailable rather than showing a
button that fails.

**TasteCode thread ids and provider resume ids are separate identities.** The stable TasteCode
id owns the event log, queue, worktree, and UI route. When a provider reports a different opaque
session id, the adapter emits it as recovery metadata and the server persists it separately.
Restarted runtimes receive both ids and must return the original TasteCode id; the provider id is
used only at that adapter's resume boundary. A provider that never reported one fails with a
recoverable new-chat instruction rather than passing a synthetic TasteCode id to the provider.

**What an agent behind ACP lacks, the app does for it.** One without `session/load` is told to the
server as a saved session that is gone, so the chat goes on in a new session that gets the
conversation, and says so; one that ignores a Stop is ended for the same reason. The protocol has
no word for a command left running after a turn: it is told from the agent's own processes
(`left-running.ts`), is a background task like any other, and keeps the runtime from being let go
as idle. No turn follows its end (`reportsBackgroundWork`), so a sub-agent's result never waits
for one. A program an agent starts for itself while a command runs looks the same. Where an agent offers no lasting permission, the app
keeps "Always this session" itself, for exactly that command or file, until the session ends or
the access level changes. A model is chosen through the session's config option, or with
`session/set_model` where an agent lists its models the older way.

**Completed resumable runtimes are a hardware-scaled warm LRU.** Each attached adapter can own a
child process, so keeping every completed thread attached makes idle memory grow without a bound.
TasteCode keeps one warm idle runtime per 8 GiB of RAM, with a floor of two and a ceiling of six,
and stops an idle runtime after two minutes. An idle Claude Code process holds about 0.5-1 GB.
Viewing a thread refreshes its recency; an evicted thread resumes on its next submission. Running,
queued, Side chat, provider-operation, and non-resumable runtimes are never evicted.

**A chat's agent is brought back while its next message is written.** `thread.prepare` goes out
with the first letter and resumes the agent without asking it anything. At most one unused agent
exists: preparing another chat, two minutes without a letter, or the end of the server ends it. A
chat with waiting messages starts none.

**Large optional feature engines load only when their feature starts.** The removed Design
workflow kept only its tiny attachment marker on the normal turn path and deferred its full
prompts, parsers, and validators until a run started or resumed. An unused optional feature must
not add to every startup or idle process merely because its routes exist.

**Startup readiness uses the lightest provider-owned check.** Codex sign-in readiness comes from
its short `login status` command, so opening TasteCode does not start a full `app-server` merely to
enable the composer. Provider Settings still asks the native protocol for rich account details.
The selected source may also reuse a model catalog that the provider validated within the last five
minutes; opening the model picker always requests live discovery. Cached models never replace the
per-launch sign-in check.

**A start serves the window first, and does the rest one after the other.** The server listens
without loading agents, history readers or language data, and opening an unchanged database reads
nothing that grows with its size. Once the window has its project list and the chat it opens,
`StartWork` runs the remaining jobs in a row: schedules, the look for agents, worktrees, saved
chats, checkpoints, the clean-ups of rows that older builds kept, and last the history index of
chats they wrote. Between two jobs, between two steps of a clean-up and between two chats to index,
it waits while an answer streams. New work for a start is added there, not
started beside it. `LoopGuard` logs by name what kept the server from answering for over 250 ms.

**Clean-ups delete in a thread with its own database connection** (`clean-up-thread.ts`). A step
is one transaction of about 8 ms, one row at a time while rows are large, and reads its rows before
it takes the write lock, so the server waits for it only when it writes at that same moment. A
database in memory, or a thread that does not start, gets the same steps on the server's own thread,
without reading ahead there. Deleting a chat is answered once the chat is hidden, before its rows are
gone: a client waits two minutes for an answer, and gigabytes take longer.
_Rejected:_ the first steps of a delete on the server's own thread, to start no thread for a short
chat (up to 0.65 s with every request waiting) · batches of a fixed number of rows (a hundred took between 2 ms and 10 s) · short steps
on the server's own thread, also with the rows read ahead and the log copied in threads (each still
waited for a busy disk, up to 2.6 s, and every request with it).

**Per-delta decoding skips zod only where the result is the same.** A decoder placed ahead of a
zod schema on a per-delta path (the JSON-RPC envelope in `packages/proc`, ACP text chunks, Grok
`text`/`thought` frames) accepts only frames for which it returns exactly what the schema would,
and hands every other frame to the schema; each has a test against the schema and a `*.bench.ts`.
Schemas used per event are built once at module level, never inside a function called per event
(OpenCode's mapper built three per delta: 13-18 µs a delta, now under 0.5 µs). After this the
adapters cost about 0.7 µs of transport per delta and are not the bottleneck.

**A resumed Claude Code chat reads its task list without parsing the transcript.** Before the CLI
resumes, the task list is rebuilt from the saved transcript by streaming it and parsing only rows
that name `"TaskCreate"`/`"TaskUpdate"` or quote the id of a call still waiting for its result;
every row is parsed while more than four calls wait or an id has characters outside `[\w-]`. This
relies on Claude Code writing transcripts with `JSON.stringify`, which never escapes letters,
digits, `_` or `-`. A 290 MB transcript took 270-350 ms and about 325 MB of heap before the first
prompt, now 150-200 ms and about 1 MB.

**Tier 3 will break** — it's coupled to someone else's output shape. Each Tier 3 adapter
needs a declared version range, a CI contract test that runs the real binary, graceful
degradation to an `unknown` item (never a crash, never silent loss), and a visible
"untested version" banner.

Checkpoints, worktrees, cost accounting and search live **above** the adapters, implemented
once. Git checkpoints work identically regardless of which engine made the change.

**Branch scope (2026-10-03).** `main` ships only the Codex, Claude Code and Grok adapters.
Every other adapter in this document, the ACP agent roster and the direct API runtime exist
only on `nightly`; on `main`, `packages/adapter-acp` remains solely as the protocol client
behind project-enabled Grok MCP sessions. The decisions below still bind both branches.

**Each build offers the providers of its edition (2026-11-01).** Promotions `dev` → `nightly`
→ `main` merge whole branches, so the provider code on `dev` reaches `main` with a promotion;
the build, not the branch, decides what a user is offered. A release build offers exactly Claude Code, Codex,
Grok and Cursor (Antigravity left it on 2026-11-03: its consumer plans do not allow wrapping
`agy` in another app); a dev build offers every provider. The edition is decided at
package time through electron-builder `extraMetadata`: `dist` and `dist:dir` write
`tastecodeEdition=dev` into the packaged `package.json`, and `dist:release` writes nothing.
Desktop main reads that field; a missing, unknown or unreadable value means release, so a
package built any other way fails closed. It passes the edition to the server as
`HARNESS_EDITION`, applied after the inherited environment so a variable set on the machine
cannot widen a release build; unpackaged runs (`pnpm dev`) pass nothing and offer everything.
The server reads `HARNESS_EDITION` once at startup, deletes it from `process.env` so agent CLIs
and terminals do not inherit it, and refuses to start on any value other than `release` or
`dev`. It enforces the edition at `providers.list` (and `acp.agents`), at provider install and
launch, in the runtime loader every session passes through, in `startThread` before the
base-branch switch, and in the custom-harness listing. The renderer only follows
`providers.list`; shared code never checks a provider by name. The release asset check refuses
a package whose `tastecodeEdition` is anything other than `release`.

**The product must work with only a direct API provider configured.** TasteCode owns the
shared session model, persistence, orchestration, queueing, review, worktrees, terminal and
UI. Provider integrations supply inference and declare optional capabilities; they do not
own shared product behavior. New features are designed against the internal contracts
first, then mapped through every adapter. A missing provider capability hides or degrades
only that capability, never the surrounding workflow. Behavioral provider-name branches
belong inside adapters, not the server or renderer.

**Side chat is a provider-neutral ephemeral session, not a native-fork dependency.** At the
fork boundary the orchestrator folds a bounded, reasoning-free snapshot of the parent event
log into session instructions and starts a normal session through the selected adapter.
The side event channel and transcript are independent, the row stays out of project history
and search, and closing the panel disposes and deletes it. A provider may expose native fork,
but shared Side chat semantics cannot depend on that optional capability.

**Direct model API connections were removed (2026-10-20).** TasteCode no longer stores API
keys or runs chats on them itself. Its own small agent loop (four workspace tools, a 64 KiB
request budget) made a key-backed chat a far weaker agent than any CLI, and the OpenCode-backed
replacement tried the same day was dropped before it shipped. To use their own key, users sign
in to OpenCode with it and chat through the OpenCode provider. The `api` provider id and the
`connections.*` methods remain in `packages/contracts` until a contracts change removes them;
the server answers those methods as unknown, and a saved API chat stays readable but cannot
start again. The principle above, and the matching hard rule in `AGENTS.md`, named the direct
API provider as the one every shared feature is checked against; which provider takes that
place is Leon's decision.

_Rejected:_ ACP-only (gives up Codex's richest-in-class surface) · native-only (caps us at
4 engines) · a TasteCode agent loop as the only integration path (throws away richer vendor
agent features) · a `switch` on provider in the orchestrator.

### A voice message goes to the model as the recording

The chat box has a microphone while the model picked hears audio (`Model.audio`) and Settings ›
General › Voice messages is on (it is unless turned off; kept in the window, `yolren.chat.voiceMessages`).
What is recorded is sent as sound, never as a transcript: `attachments.saveVoice` keeps the WAV (mono
16-bit, 24 kHz, at most two minutes) beside the chat's other attachments, and it travels by its path
like any of them. Its file name says that it is a voice message and how long
(`voice-message-3200ms.wav`, `@harness/contracts/voice-message`), so a queue, a draft or a history read
back shows it as one with nothing else stored. `attachments.read` hands it back to play it.

Each adapter says which of its models hear, and turns the path into sound for those only; every
other model gets the recording as a file, as it gets any other:

- Codex: `inputModalities` in `model/list`, sent as `localAudio` (codex-cli 0.180.0).
- OpenCode: `capabilities.input.audio`, sent as an `audio/wav` file part (1.18.31). Not for models it
  calls with `@ai-sdk/openai`: the catalog claims audio there and the turn then fails.
- Antigravity: its Gemini models from `agy` 1.6.4, whose `agy acp` first declares audio. Its listing
  names no input kinds, so they are told by their slug.
- ACP agents: `promptCapabilities.audio`, for all of the agent's models, sent as an `audio` block.

Other audio files a person attaches stay files: an agent is asked to work on those, not to listen.
Phones can't record one yet (`attachments.saveVoice` is not in the phone policy).

_Rejected:_ transcribing first (loses what the model can hear, and needs a second provider) and a
provider list in the interface (`Model.audio` says it).

### Voice dictation uses the signed-in Codex account

Desktop Codex chats offer dictation immediately to the left of Send, where the model does not hear
voice messages itself. It is not offered in v1: the interface dictates only when built with `VITE_DICTATION=1`
(`DICTATION_IN_BUILD` in `apps/ui/src/features/composer/voice.ts`). The renderer records
bounded mono 24 kHz PCM WAV and sends audio through the existing local voice protocol.
The Codex adapter obtains account authorization through app-server `getAuthStatus` and
uploads the clip to the fixed ChatGPT transcription endpoint. It refreshes authorization
once after a 401/403. Credentials remain in adapter memory, never in the renderer,
configuration, database, logs, or protocol responses. No separate API key is required.

Recording shows live audio levels, a timer, cancel, transcribe, and transcribe-and-send.
Escape cancels; cancellation closes the microphone and aborts uploads. The transport and
response sizes are bounded. This account endpoint is not a public API contract, so failures
must remain visible and must not silently switch to a billed API connection.

_Rejected:_ browser SpeechRecognition (unreliable in packaged Electron) and requiring an
extra OpenAI API key for account-backed dictation.

---

## Project-scoped MCP configuration

**TasteCode owns project-scoped MCP configuration; vendor-global configuration is an
inherited input, not our storage layer.** Definitions and per-project enablement live in
the server-owned, human-readable user-config location documented under Storage, keyed by
the canonical project path and a stable server id. They do not live in the repository or
the SQLite event log.

Secrets live only in the OS credential store. The config may contain an opaque credential
reference, never a token or secret environment value. Provider-owned OAuth credentials
remain with the provider binary; TasteCode starts the provider's login flow and observes its
reported status without reading the credential.

For each provider, effective MCP configuration resolves in this order:

1. An explicitly disabled project entry hides the vendor-global server with the same id.
2. A project definition replaces the vendor-global definition with the same id for that
   project only.
3. Vendor-global servers without a project override remain inherited and read-only.

Project-scoped operations never rewrite or delete unrelated vendor-global configuration.
An adapter that cannot perform an operation reports it as unsupported through capabilities
and returns an actionable error; TasteCode does not pretend success or fall back to mutating
global state. Read-only inventory may still be exposed when the provider supports it.

Grok's one-shot print mode has no session-scoped MCP input, so a Grok session with enabled
project servers starts through the same installed binary's ACP stdio mode and passes those
servers in `session/new`. Print mode is also headless: it cannot ask the user, so under Ask
first or Auto-approve Grok refuses what it would ask about. A session at one of those access
levels therefore runs over ACP too, where Grok's permission requests reach the user. This
includes a subagent, which gets no agent tools, and a chat resumed from a print session or
from Grok's own window: every session lies in one store, so ACP loads it by its id, and one it
cannot load goes on in print mode. Only full-access sessions without a project
server, and the product's one-shot background runs, keep the captured streaming-JSON path.
Under Auto-approve the ACP client answers an edit itself only when every file the request names
is inside the workspace and none is inside a git directory, where a written hook or
`core.fsmonitor` would run a command at the next git call. This preserves Grok's inherited user configuration without writing `~/.grok/config.toml`
or a repository `.grok/config.toml` on the user's behalf.

Claude Code receives enabled project definitions on both start and resume through the Agent
SDK. Initial same-id loopback definitions suppress overridden inherited servers without exposing
credentials. Before the session becomes ready, the SDK control channel replaces these definitions
with the configured transports. Each server receives only its own credentials; secrets do not
enter command arguments or the shared Claude process environment. Diagnostics are redacted.
Other inherited servers remain available. The captured SDK cannot safely hide an inherited
server without writing vendor settings. Claude's adapter therefore rejects disabled entries
and unsupported per-server working directories before persistence or process startup. It
does not advertise live inventory, reload, or OAuth controls. Removing a project definition
still restores the inherited configuration on the next start or resume.

**A server can also be added once for every project** (`mcp.saveShared`, `shared-servers.ts`), for
the agents and accounts it names. Its entry stands in the same file under `projects["*"]["*"]`:
no project has that path, and a build that does not know it keeps the block as one of a provider
it does not ship. Nothing is written to a provider's own settings.

- Its id starts with `syntax-`, and no project's server may take such an id. A plain `github` would
  meet the person's own `github`: Codex joins two entries of one id field by field, and then starts
  no chat, or sends the person's header to our address.
- Its key is in the OS credential store under `mcp.shared.<uuid>`, the file has only that name, and
  no answer has the key. The server itself refuses a key for a provider whose adapter does not
  declare `keepsKeys`, since any program on the computer can speak to it, and refuses to keep a key
  when the address changes.
- A key that is missing leaves out its server, which the chat says in one line. It stops no chat:
  it would stop those of every project.
- One with a sign-in names nobody until `mcp.startOAuth` ended well, and then that account.
- A chat held to its folder gets none, and neither does work sent from another computer.

_Rejected:_ repository-local MCP config (opening an untrusted checkout must not authorize
command execution; revisit only with an explicit trust gate) · SQLite config (not
human-readable or hand-editable) · writing project state into each vendor's global config
(provider-specific, lossy, and too easy to overwrite unrelated user settings).

---

## Storage

**SQLite in the server. The append-only event log is the source of truth for thread
transcripts and orchestration history; UI state is a derived read model. FTS5 for search.**

- Crash mid-turn → replay the log, lose nothing.
- Undo and checkpoints fall out naturally.
- Read-model migrations are cheap because they can always be rebuilt.
- **Rule: transcript and orchestration history changes by appending an event.** Project,
  lifecycle, settings, and catalog metadata remain ordinary transactional records. Never write
  directly to read models derived from the event log.

**Local provider history is discovered without starting a model turn.** Codex, Claude Code,
and Grok own their saved-file readers; shared import code only reads their declared history
interface. A background metadata scan adds native chats only to projects already added in
TasteCode and loads transcripts on demand. History readers never add projects. Adding a project
starts a fresh scan; removing it stops further imports until it is added again. Stable provider
identities prevent duplicate chats. Imported messages use the same
typed items and renderer as local turns. New versions append events; source membership hides
replaced native branches without moving local event positions or checkpoints. Replay orders
imported turns by their original time and replaces stale partial client histories when needed.
Provider files stay read-only. Local names, pins, project removal, and deletion remain local
choices; a deleted chat or closed Side chat keeps an import marker, so a rescan does not bring
it back. Cloud-only chats and missing native transcript files are outside this local reader.
A session that a program started and no person asked for (`codex exec`) is marked by its reader
(`startedByProgram`). The scan makes no chat of it, and takes away one that an older build made
unless somebody used it: opened, changed or answered it, or chose it in an import. A scan that
keeps one for that notes it as chosen, so taking a pin off later does not remove it. It stays in
the import list.
**Importing chats is a user's explicit step on top of that discovery.** The background scan
still adds nothing outside projects. Settings lists every saved session, and what apps that are
not history sources saved (T3 Code, OpenCode), through read-only readers that know one store
each; a client picks ids from that scan and never sends a path. A chosen chat a provider can
resume joins provider history as one conversation. Any other chat is copied in and marked for a
handover, so its next prompt carries the transcript to a new session. A chat's folder becomes a
project only here, and the folder's unchosen sessions keep the marker a removed copy has, so
choosing one chat does not bring in the rest of the folder; they can still be imported later.
A separate T3 Code workspace import reads the project catalog independently, including empty
folders. It restores project names and pins, chat pin order, model choices and archived chats.
A project archive applies to its chats since projects have no archive flag here. The server
accepts only the source id and uses its own scan. Repeat imports match existing chats and
restore their pins. Provider accounts and permissions stay local. The reader streams tool
rows, copies supported attachments and recovers messages missing from the turn log.
Background rescans stay cheap: Codex reuses indexed transcript file stats for up to 60 seconds
while its state index is unchanged, and Grok keeps a parsed session summary until the file's
size or modification time changes.

**A long Codex session is read in parts, and a part leaves the next one what it knows.** Codex can
work in one session for weeks; held at once, such a file takes more memory than the server has.
From 64 MB on it is read from its beginning in parts of whole turns, about 16 million characters
of steps in each, and a turn too long for its part is read to its end once. A message calls the
reading off, which goes on after its turn. The merge has to know which rows the chat has already,
from when they are and which of them are its own. Looked up before every part, that read the whole
chat from the database each time, 28 GB for a made-up session of 8.6 GB. It is handed on now
(`ProviderHistoryPart.rows`, `localHistory`), with the count of the rows and the sum of their
numbers: if those differ, something else changed the chat, and all is looked up again. _Rejected:_
parts of 64 million characters. They were faster only while every part looked everything up, and
hold about 350 MB more.

**A session Codex compressed counts as the plain one it was.** Codex packs a rollout nobody wrote
to for a week into `.jsonl.zst` and unpacks it itself once the thread goes on. Our reader keeps
its plain name, size and time (`compressed-rollout.ts`), so packing alone has no chat read and no
usage counted again. The only way to a place in such a file is through all before it: one read in
parts stays open between them, for a minute, and at most two do. Node takes a cut-off file for a
whole one, so the frames are followed here and a damaged file is named.

**Checkpoints are git**, captured on turn start and completion. Correct, inspectable with
tools users already trust, identical across every engine. Non-git directories fall back to a
content-addressed snapshot of touched files only.

**Git is started in one place** (`packages/proc/src/git.ts`), by the server and the desktop
shell alike. A folder the user merely opened may bring its own `.git/config`, hooks and
attributes, or programs named `git`, so a command the app runs for itself trusts none of them:

- git and every other program are looked up on PATH as a full path, without PATH entries that
  are relative or inside the opened folder (`locate.ts`).
- Settings of the repository that name a program (`core.fsmonitor`, hooks, `diff.external`,
  text converters, clean and smudge filters, `core.sshCommand`, credential helpers and the like)
  go back to the user's own value or to a neutral one; submodules count as repositories of
  their own. Filters of Git LFS and git-crypt stay when they are the tools on PATH.
- `safe.bareRepository=explicit`, because an agent that writes files without asking could turn
  a plain folder into an implicit bare repository whose config names commands.
- Reads take no optional locks, so they never fail an agent's own `git add` or commit.
- When the repository's settings cannot be read in full, the command fails; it never runs without
  the guard.
- A private checkout is filled by a git started inside it (`worktree add --no-checkout`, then
  `reset --hard`), because a conditional include can name other settings there.
- A timeout ends git's whole process tree before the caller hears of it.
- A clone has no fixed limit, only one on how long git says nothing (`quietMs`): a large
  repository takes as long as it takes.
- Git now and then hangs before its first line (one start in several thousand on Windows). A
  read that has printed nothing after five seconds, or that a full computer had no room to start
  (exit code `0xC0000142`), is started a second time with the whole limit again, and the first of
  the two to end is the answer. One that may change something, or that the user asked for, never
  runs twice.

Commit, push and switching a branch are the user's own actions (`userAction`): there the
repository's hooks, filters and settings apply as in a terminal. Agents and terminals keep their
own git behaviour. `git-callers.test.ts` fails when a new direct start of git appears.
_Rejected:_ guard arguments at each call (callers forgot them) · setting them process-wide
(agents and terminals would inherit them) · ignoring the repository's config file as a whole
(remotes, line endings and sparse checkouts are read from it).

A snapshot stages the working tree into a temporary index seeded from a copy of the
checkout's own index, reset to HEAD with `read-tree --reset -i`, so `add -A` re-reads only
files whose stat data changed. The copy keeps the source index's timestamp, so git still
re-checks racily clean entries. An index that marks any entry assume-unchanged or
skip-worktree falls back to a plain `read-tree`, because `add -A` would trust the mark and
record HEAD instead of the working file. _Rejected:_ a plain `read-tree` for every snapshot
(no stat data, so every tracked file was hashed before each turn: `add -A` took 404 ms of a
451 ms snapshot of a 2,487-file checkout) · listing changes with `git status` against the
real index (it hides the same marked files and may lock the index the agent is using).

Consecutive restores keep a stack of undo records per chat. Each record keeps its own
checkpoint references and the delivery state of the subagents it removed. Undo must take
the newest record first. Sending a new turn releases the stack. A single record could lose
the original state after a second restore.

The window keeps pending sends in local storage. After a reload, it checks their submission
IDs against the server's queue and history. A prompt sent while the line was going, or before a
restart of the server, is sent again under the same name (`once`), and the server does it once:
`AnswerBook` keeps the answers of the last ten minutes, and after a restart the submission ID is
looked up in the queue and the turn log. A resend without a name could run a command twice. A
prompt that waits five minutes for a connection goes back to its box as a draft. For an older
chat, the server claims a queue row before reading the provider's history. A restart returns an unfinished claim to
the queue. Only a start that belongs to the prompt can consume the claim.

The server records its owned child processes under `owned-processes` in its data folder.
The desktop supervisor and a replacement server check the process records after a crash.
A PID alone is insufficient because the operating system can reuse it.

**Search is FTS5** over message and tool-output text. Instant search across every session
ever, for almost no implementation cost — and "what was that command three weeks ago in the
other project?" is a real question nobody in this category answers well. Messages are indexed in
full. Command and tool output indexes its first 12K and last 4K characters, which keeps long logs from
being duplicated into the index. A search-index version change drops and recreates the table
before the rebuild; deleting every row first would tokenize the old index again.

**Deleting a long chat does not hold the server.** `thread.delete` removes the chat's row, its
subagent chats' rows and every row there is one of per chat in one short transaction with
foreign keys off, and records the chats in `thread_deletions`. From that commit on the chat is
gone for every reader: readers of the rows left behind (events, search rows, the indexes built
from events, history keys, checkpoints) join `threads` or check the mark. Those rows then go in
transactions of at most 1,000 events, one per event-loop turn, rows naming the chat before its
events so no cascade or `SET NULL` runs for a row about to go. One pass over the search table's content finds search rows no event names any more. The
request answers once the last row is gone. A batch that fails is logged and leaves its rows under
the mark for the next delete or start: the chat is already gone for the user, and every client
heard so at the hide. A start resumes a delete that a quit or crash cut short, drops a mark under
a chat row (an older build imported the chat again), and a new chat with the same id first
finishes the old one. A database that could not grow when it opened has no table for the marks
and deletes in one transaction, as before. A 100,000-event chat used to
take 3-10 s in one transaction that every other request waited for. _Rejected:_ one transaction
with cheaper statements (the events alone took 1.3-4.4 s) · keeping the chat's row under a
"deleting" flag that every list, lifecycle and search query would have to check · answering
before the rows are gone (the answer would no longer mean the delete finished) · a windowed scan of the search table itself (FTS5 reads every row
whatever rowid range is asked) · a WAL checkpoint after every batch (more total time, and no
shorter longest stall on a loaded disk than SQLite's own checkpoint).

**Many-thread sidebar state stays sparse and incremental.** The SQLite inbox index materializes
only current failures and pending requests; successful historic turns do not add startup work.
Index migrations and transcript rewrites rebuild it from the append-only event log. In memory,
Inbox projections allocate approval and input sets only while requests are pending. Live status
changes enter a bounded thread-id journal, so `projects.list` updates the exact changed rows while
its project, thread, and queue snapshots are unchanged. An expired journal falls back to a
complete projection. Visible inbox clocks also stay narrow: second, minute, and day values use
separate stable context lanes, so one working thread updates its own status without rebuilding
idle rows, menus, or shelf details. Repeated closed menus mount only their trigger; the full
positioning and keyboard controller activates on first use and stays warm. Context-menu targets
share one delegated listener set instead of installing listeners on every visible row.
The server's cached sidebar rows are dropped only for changes to listed chats: starting a
subagent or Side chat (never listed) keeps them, and a chat's settings change patches its one
row's model. Each used to cost the next `projects.list` about 35 ms with 10,000 chats. The
provider-history refresh reads only the ids of imported chats and fetches the whole row only for a
chat that moved to another session.

**Long-thread replay snapshots extend from their durable tail.** An exact snapshot is returned
without parsing the event log. When a few newer events exist, the server reads only those events,
folds them over the prior compact replay, and replaces the snapshot. History rewrites delete the
snapshot first, so a stale branch can never survive a restore. Snapshots duplicate the log, so
disk keeps only the 64 most recently written ones, and closing a thread deletes its snapshot. Only
a `thread.history` request without `page` and `afterSeq` is answered with a replay; an older or
closed thread then rebuilds its replay from the log.

**Thread history is paged by turns and by size.** One turn can hold thousands of steps with whole
files and logs in them (a page of whole turns was 93 MB), so a `thread.history` page ends after the
turns asked for or at 800 kB on the wire, whichever comes first. Where it can, it ends between
turns: at a row that no turn and no item of the page began before, so a prompt recorded before its
provider's turn start, a late tool completion and overlapping turns stay together. A page that
grew too big ends inside a turn instead. It then repeats that turn's `turn.started` first and
carries the turn's prompt in `page.opening`; the prompt's own place is on an older page, and a
client shows it above everything until that page is loaded. An item whose rows lie on both sides
of a cut is on both pages, whole on the newer one, so a client joins pages by item and never
assumes that a page holds whole turns. The newest page also carries the latest usage and the
approvals and questions older rows left open (a thread error closes them, as in the renderer).

`olderCursor` walks back. Cursors are opaque, thread-scoped and name the row the page begins with,
its turn and the log's end at that read. The answer is `reset` with the newest page when that row
is gone or belongs to another turn (a restore removed it, an import replaced it) or when the log
now ends before the cursor's end. Rows written since do not reset: the older ones are unchanged.
An `afterSeq` request gets what was written since, within the same size; more than that, or a
history rewritten behind it, is answered with `reset` and the newest page.

**Pages send long texts shortened.** A row shows one line of a step until it is opened, so pages
and `afterSeq` answers send the first and last part of a long text with a line between them that
says how much is left out: 4,000 characters of an output, an edit or a turn's diff, 2,000 of a
command, 16,000 of a thought, 200,000 of a message (`history-shorten.ts`). `shortened` on the item
or the diff names the whole lengths. Every client that opens a step or a diff has to read it whole
then, with `thread.item` or `thread.turnDiff`; without that the opened text has a gap. The log and
live events always hold the whole text.

**Pages are read from the end of the event log.** A page is read newest row first and only as far
back as it goes (`history-tail.ts`), in slices of about 12 ms with other requests answered between
them; a read whose rows went meanwhile starts again. Three derived tables make that possible.
`history_keys` stores, per thread, the first row naming each turn and item, which tells where a
page may end. `history_state_events` lists the usage, plan, request, answer, turn-end and error rows
that decide what older rows leave open. `history_runs` stores where each run of rows of one turn
begins and when that turn ran: imported turns are shown in time order rather than log order, and
the sorted runs give that order without reading an event. All three are written in the event's own
transaction; a run of deltas writes its keys once, so the per-delta path stays one insert. A
thread's index is trusted only with its two complete marks, one of them for the runs, which older
builds do not write. New threads get both at creation, and older threads are indexed after the
start, a few rows at a time, or when they are opened before that. A start that finds rows newer
than the recorded watermark (written by a build without the index, or just before a crash) drops
the marks of those threads. Until an imported chat has its index, the ends of its turns tell the
order and every row read is checked against it; a row that does not fit makes the server index the
chat first. Removed or retired rows leave keys that only make the reader read further back.

_Rejected, both used before 2026-12-22:_ cutting pages from the cached compact replay (building it
read and sorted the whole log, 310 MB for one chat) · pages of whole turns however large they are.

**A saved session is merged in slices, and one that still grows is read with rests.** The merge
runs in short transactions with other requests between them. It stops when the chat gets a turn
here, is closed or is restored between two of them; the loaded revision is recorded only at the
end, so the next read merges the rest. A provider keeps the turns a restore took out of a chat in its
session. They are left out by their time; for a provider that saves no times, by the restore note on
the next prompt sent from here, or by `withdrawn_prompts`, which holds the prompts a restore took
out. A chat that already has rows is shown with them after
250 ms, and what the read adds is announced with `providerHistory.changed`. While a chat runs in
its provider's own app, a read made only to show it is put off until four times as long as the
last read took have passed (a minute at most); the poll then tells the clients that there is more.
A turn and the end of that run read at once. Every trigger goes through this one rule in
`ProviderHistory.load`, because any other way back to a read makes a long session read all the time.

**Streamed turn diffs are stored only when they change, and only the newest stays.** Providers can
resend the same working-tree diff many times during one turn. The orchestrator skips an identical
repeat for the running turn. A changed one repeats the whole patch, so its row replaces the turn's
previous row in the same transaction; a subagent's row, sent whole at every step, replaces the
previous one too, but the first stays because it holds the row's place. An older row stays when a
checkpoint lies between it and the next, or when it belongs to a provider's own history
(`superseded-events.ts`). Rows an earlier release kept go in the background after a start, a few
milliseconds at a time, with the place reached saved in `app_settings`. The file itself shrinks with
`history compact`, or by itself at a start when at least 512 MB of it are unused and at most 128 MB
are kept (`Store.reclaimUnusedSpace`); the rewrite holds the start up, so a larger history keeps its
file size. In a patch over 4 MB the largest files keep their names and line counts but not their
lines (`turn-diff-limit.ts`): the turn's card still lists them, going back to before the turn still
puts them back, and Undo refuses such a turn, since it could take only a part of it back.

|             | Windows                     | macOS                                      |
| ----------- | --------------------------- | ------------------------------------------ |
| DB + logs   | `%APPDATA%\TasteCode\`      | `~/Library/Application Support/TasteCode/` |
| User config | `%USERPROFILE%\.tastecode\` | `~/.tastecode/`                            |
| Credentials | Credential Manager          | Keychain                                   |

On first use, TasteCode moves legacy Personal Harness files into these locations without
overwriting an existing TasteCode file.

Config is human-readable and hand-editable on purpose. It is never where secrets go.

History retention is user controlled. The local `history` command reports storage size,
exports records, previews the tasks the user archived, and archives them before explicit cleanup.
Cleanup retains all other tasks and private checkouts, then reclaims unused database pages.
There is no automatic history expiry. Explicit compaction also removes streamed text fragments
that a later completed event of the same item already holds in full; replay reads the completed
text, so transcripts stay identical. Apart from the superseded rows above, this maintenance command
is the only path that removes event rows without removing their task. See [History maintenance](./HISTORY.md).

Checkpoint and undo commits have database-scoped Git refs. Worktree cleanup combines all
retained commits by Git common directory before removing unused refs. Its identity is the
filesystem-native canonical path, so Windows long paths and 8.3 aliases share one retained-commit
set. Resolution errors propagate and separate repositories remain distinct. Restore and branch
switch guards instead use the canonical checkout directory: separate worktrees can work
independently, while tasks sharing a checkout cannot restore files during another turn or
while its process is still stopping. An isolated start receives its base ref directly.

`ProviderControls` owns provider-specific account, login, usage, MCP and skill behavior.
Shared orchestration reads declared capabilities and merges shared local configuration.
Settings views renew 60-second notification leases; one read cannot hold a control process
for the whole app lifetime. Usage-limit reads are cached per provider for 60 seconds and shared
by concurrent callers. A turn's usage update, a sign-in change or a reset marks them stale; so
does an account read that reports a different account, which is how a sign-in or switch made in
the provider's own CLI reaches the app. An account without plan limits keeps its "unavailable"
answer for 30 minutes instead, through usage updates: spending usage cannot give it limits, and
Claude scans its local transcripts for up to a minute to say so. Only an account change or a
reset discards that answer early. Failed reads are never cached.
Change notifications to clients are coalesced to one leading and one trailing notice per
provider every 30 seconds. Repeated reads, such as switching threads, reuse the cached result
until something changes instead of starting a limit-reading process each time.
Background writing (chat titles, commit messages) reads only the sources its model choice
needs: a manual target alone, otherwise Claude Code, then Codex, then Grok, and every source
only for the cheapest-model fallback. Automatic writing prefers Claude Code's newest Haiku at
medium effort, then a Codex subscription's newest Luna at medium, then Grok 4.6 at low. Each source's account and model read is cached for 60 seconds and
shared with the Settings listing; a sign-in change or harness edit drops them. Reading every
source per task was rejected: it started six vendor processes per new chat.
The classic client's `ThreadController` (transcript, replay, queue, submission and draft state)
was deleted with that client on 2026-12-08; in the designer's interface the engine's chat half
(`apps/ui/src/engine/chat`) mirrors each opened chat's server events into his chat items.

_Rejected:_ JSONL files (we'll _read_ Claude Code's, but no indexing/transactions/search) ·
libsql/Turso (sync story we don't need yet) · SQLite in the renderer (source of truth in the
most disposable process) · whole-DB encryption (the DB holds no credentials by policy).

---

### Direct API request retention

Removed with API connections on 2026-10-20.

## Long threads must feel instant

Threads exceed 200 messages of streamed markdown, code, diffs and tool output. This is the
hardest problem in the client and it decides whether the app feels premium or cheap.

_Status 2026-12-08 on `dev`:_ the rules below were implemented in the classic client, which is
deleted. The designer's interface does not follow all of them yet: it draws an opened chat whole
(no virtualization), asks for earlier turns near the top and for all of them when find opens, and
has no syntax highlighting. The rules stay the target for it; its budgets are not measured yet.

Agent chat is harder than normal chat because **rows resize hundreds of times per turn while
streaming** — naive virtualization re-measures on every delta and the viewport walks upward.
That's the classic AI-chat scroll bug. Plus: rows are huge and heterogeneous, highlighting is
expensive, markdown arrives incomplete, and history is prepended.

The rules that solve it:

1. **End-anchored virtualization.** TanStack Virtual with `anchorTo: 'end'`, stable item
   keys (never index), cached size estimates. Follow-on-append **switches off the moment the
   user scrolls away**, with a "jump to latest" affordance.
2. **A completed message is immutable and renders exactly once.** Streaming deltas append to
   a separate live-tail component — the only thing re-rendering during a turn. No context, no
   store subscription, no inline lambdas inside the message subtree.
3. **Two-phase code blocks.** Cheap CSS treatment instantly, Shiki from a worker swapped in
   after, identical layout box so nothing reflows. Only the languages we load; cache by
   content hash. Grammar regexes scan one-byte copies of Latin-1 lines: a line cut from a
   reply or patch with one em dash anywhere is stored two bytes wide, and V8 tokenized it
   about half as fast in Electron 43. Copying whole blocks was rejected because one wide
   character inside the block defeats it.
   Completed fences above 32 KiB keep all source lines mounted while decorative token DOM
   is applied in 12-line animation-frame batches. Repeated foreground colors inherit from
   their line; tokens with attributes or other styles retain their elements. Simple complete
   fences skip Markdown/HTML AST construction; complex fences retain Streamdown parsing.
   Plain chunks reserve their full line height in one layout box, and adjacent inherited
   text shares a text node to avoid unnecessary initial layout and removal work.
   Large code containers override Streamdown's block-level content visibility so
   offscreen token batches also lay out incrementally rather than all at first scroll.
   Whole-block token commits exceeded the frame budget. CSS layout containment was rejected
   because it increased theme compositing cost; clipping or dropping source was rejected
   because selection, copy, horizontal scrolling and accessibility must remain intact.
4. **Batch deltas on rAF** (~16ms). Imperceptible, an order of magnitude fewer renders.
   Structural events of a shown chat (rows starting and completing, plan, usage) are reduced
   on arrival and drawn by the same frame, 50 ms later where a hidden window draws none: a
   burst of tool steps used to render App and the transcript twice per step. The controller
   draws early for whoever needs the column current in the same task: an answer to a request,
   a column changing its chat, and the events App answers with React state (turn boundaries,
   approvals, questions, errors), so the sidebar and the transcript change in one render.
   Holding every pushed event for the frame, as Sable does, was rejected: App reads the
   reduced state synchronously after `receive`.
5. **Closed activity owns no detail DOM.** Command and tool details mount when their
   disclosure opens, stay mounted for the closing animation, then unmount. Collapsed output
   must not consume layout, DOM, parsing, or image-preview work: a closed row decides that it
   can open from its arguments, or from its output once per item, and builds its detail only
   when it mounts.
6. **Collapse huge blocks by default** — better UX and better performance.
7. **Never mount full history on open.** A cold open asks for the newest ten turns; twenty more
   load when the reader nears the top, and the row being read keeps its position as they are
   prepended. Find in chat and search jumps need every turn, so they fetch the rest in one
   unpaged read instead of searching only what is loaded. A failed read says so and waits for
   Retry. Closing find only drops that read's reply: a transport request cannot be aborted, so
   the server still sends the whole history and the renderer still parses and validates it
   (about 133 ms for a 4.76 MB chat in the browser) before discarding it.
8. **Partial background caches do not grow a second transcript.** Pruning skips the active and
   beside chats and any chat with a pending submission, buffered deltas, a history buffer or
   history owner, queued items, pending approvals or unanswered input requests. Pending start
   tokens, tracked submission starts, queued starts, queue actions and unknown queues also
   protect a chat. Of the remaining inactive running workers, those without a durable sequence
   compact immediately. At most eight others keep rows, with limits of 256 items and 262,144
   counted UTF-16 code units per worker and 512 items and 524,288 counted units in total.
   Compaction clears the rows and retains lifecycle and blocking state.
9. **Completed inactive histories have a shared text budget.** The 16-entry / 24,000-item LRU
   also caps counted text at 24 × 1,048,576 UTF-16 code units. Both running and completed
   budgets count each item's id, turn id, text, command, path and attachment strings, using
   the live item when present. Metadata contributes the active turn id, timing-map keys, plan
   step text, usage model, diff and diff turn id. Approval ids, reasons, commands, working
   directories and paths count, as do input request and turn ids, question ids, headers and
   question text, option labels and descriptions, and review keys, ids, turn ids, descriptions
   and rationales. Other fields (including nested subagent payloads) and object overhead are
   outside the character count. An oversized eligible completed transcript leaves the cache and
   reloads from the local event log when selected. One exception sits outside these limits: the
   finished chat the focused column showed last (the chat just left) is kept whole, whatever its
   size, so switching back to it is instant. It stops being kept when another chat becomes the
   one just left (the next switch or a closed pane), when it is deleted, or when a project list
   from the server no longer contains it.

**The launch chunk carries no protocol schemas.** No module the window loads at launch takes
`methods`, `channels` or the whole `@harness/contracts` entry by a static import, and those
modules never re-export test helpers: one re-export of `TestTransport` kept every server message
schema (about 54 KB) in the launch chunk, and first paint went from 100 to 72 ms once it left.
`apps/ui/src/engine/launch-bundle.test.ts` follows the static imports from `main.tsx` and fails on
such an import.

**The React Compiler must compile what renders often.** It skips a whole component that reassigns
a module variable while rendering or in an effect (the chat box was skipped that way from #2775
until 2026-12-18 and rendered 25% more per keystroke), and it caches nothing in a run of derived
values that spans a hook call, so values derived from props and state go before the hooks or
after the last one (Go to file re-sorted every file on each arrow key: 35-49 ms a press at
20,000 files, now about 3 ms). Check the compiled output when changing such a component.

**A streamed batch draws the chat once and the chat box not at all.** Handlers the chat passes
to its chat box are worked out from the render's values and capture nothing that changes with
every batch (`onCommand` captured the transcript, so the box and about 14 of its children drew
again with every batch); a callback run on every frame sets state only when its value changes
(the scroll follower's `away`); the note on a late command has its own clock and exists only
while one runs, instead of an effect that set state per batch. Per 60 batches: 181 commits went
to 64, and the chat box's 60 renders to none (`chat/ChatView.rows.test.tsx` counts them). The
reveal clock counts a reply's text with the browser's `textContent` less the code labels' and
finds its positions again in one walk, not four: a 30 KB code-block stream went from 3.5 to
1.7 ms of script per batch.

**A glyph the interface font lacks is laid out in the warm-up.** ↵ is not in the macOS system
font; its first layout loads a fallback font for about 40 ms, which landed on the first open of
the model picker, the command palette or the slash menu. `warm.ts` lays it out hidden in the
warm-up sheet it already draws. _Rejected:_ giving the glyph a font of its own (it would look
different).

**The build names the browsers it writes style sheets for.** Without `build.cssTarget` it joined
`animation-timeline` into the short form of `animation`, which Chromium drops whole: every soft
edge was in the source and in no built app. `styles/built.css.test.ts` looks at the built sheet.

**Opening a chat reads tool output once, by jumps.** The end of a tool result's JSON is found by
jumping from one quote or bracket to the next, not character by character, and a completed file
change's diff is parsed once for its row and the turn's file counts. Replaying 30 turns with
200 KB tool results went from 230-256 ms to 79-131 ms. `engine/lib/tool-call-text.bench.ts` and
`engine/chat/mirror-replay.bench.ts` cover this path.

### Budgets — local release gates

|                                         |                          |
| --------------------------------------- | ------------------------ |
| Open a 500-message thread → first paint | < 150 ms                 |
| Scroll a 500-message thread             | 60 fps, no frame > 32 ms |
| Main-thread work per delta batch        | < 4 ms                   |
| Cold start → interactive                | < 1.5 s                  |
| Switch sessions                         | < 100 ms                 |
| Idle memory, 5 sessions                 | < 500 MB                 |
| Collapsed 300-call activity, 37.5 MiB   | < 8 MiB, < 200 elements  |
| Same activity, reopened and closed      | < 2 MiB retained         |

Build a 1,000-message fixture thread early, keep it in the repo, run every UI PR against it.
**A PR that regresses a budget doesn't merge.**

The local Electron gate that measured these on the classic client was removed with it; the
designer's interface has no automated budget gate yet, and its budgets are to be measured
([performance checks](./PERFORMANCE-CHECKS.md)). Hosted CI stays manual.

---

## Dashboard design references (nightly)

> Since 2026-11-22 the server's Design workflow is removed (owner decision), so nothing deals these
> references to a run. This section and the next record how the workflow used them; the library
> and its loader stay in `packages/design-agent` for a later feature.

**Dashboards run as tasteskill app screens since 2026-10-25 (owner request).** A dashboard brief
is dealt an app sheet from the tasteskill v2.5 app library bundled in
`packages/design-agent/references/app-screens/` (styles, shells and screen patterns as data, no
images) and every phase works from that sheet and quoted sections of tasteskill's app-screen
chapter; see [DESIGN-REFERENCES.md](./DESIGN-REFERENCES.md). `APP_SCREENS_ENABLED` in
`packages/design-agent/src/app-screen-mode.ts` is the switch. The sheet is dealt by the server
and persisted with the run, so every provider gets the same deal and nothing depends on running
tasteskill's scripts inside a provider; the kit files reach the provider through `.taste/app-kit/`
in the workspace, which every provider can read with ordinary file tools.

_Rejected:_ running tasteskill's `draw.mjs` and `inspect.mjs` inside the provider (needs Node,
Chrome and shell access in every provider, and the deal would not survive a resume) · inlining
`charts.js` into the Build prompt (the model would have to retype 60 KB).

**The dashboard image catalog has been parked since 2026-10-16 (owner decision).** The dashboard
asset set is not good enough to ship. Its switch, `DASHBOARD_REFERENCES_ENABLED` in
`packages/design-agent/src/dashboard-references.ts`, keeps every dashboard catalog unloaded and
no dashboard image deck is sampled. While it is off, the website Page protocol does not offer the
`operate_monitor` mode or the `dashboard` family, and an `operate_monitor` plan on a website run
routes nothing into dashboard prompts; app screens reach theirs through the dealt sheet and the
dashboard brief. With both switches off, `isDashboardBrief` routes nothing either, and a dashboard
request becomes a normal website run. The 400 dashboard WebPs,
their catalog and provenance left the packaged library (about 42 MB) and stay in git history. The
history below describes the parked image path.

Nightly dashboard support is integrated through
[PR #1393](https://github.com/Leonxlnx/tastecode/pull/1393), following
[PR #1392](https://github.com/Leonxlnx/tastecode/pull/1392) merged at `17aa22a3`.
The integrated source includes main through `3e67df35`, retaining the complete nightly provider
roster and usage history. Windows cleanup
[PR #1394](https://github.com/Leonxlnx/tastecode/pull/1394), task authorization
[PR #1403](https://github.com/Leonxlnx/tastecode/pull/1403), and checkpoint identity
[PR #1404](https://github.com/Leonxlnx/tastecode/pull/1404) are merged on main; the API connection
contract in [PR #1395](https://github.com/Leonxlnx/tastecode/pull/1395) is merged on nightly.
This feature is not a public-beta release.
The asset import is complete: a separate dashboard catalog and provenance record contain
200 reviewed generated desktop/mobile pairs, stored as 400 WebPs. The existing 172 website
references and 316 WebPs are unchanged. The combined bundle has 372 references and 716 WebPs:
344 paired references and 28 desktop-only references.
Sampling chooses a layout group uniformly, then one variant within that group, so retries do
not give a composition extra votes. Since 2026-10-12 the dashboard draw is uniform only among the
screens whose domain, tags, product name, cue or motifs best match the request's domain words,
and over all screens when nothing matches. One complete app-shell reference preserves navigation,
content density and responsive hierarchy. The compiled default-bundle checks passed for all
200 selectable dashboard groups, saved-deck roundtrips and both image attachments. All 400
dashboard WebPs have unique matching hashes and valid viewport metadata. The catalog differs
from the private import only in formatting and is deeply JSON-equal; the other 401 imported
files are byte-identical. Website selection still yields 14 website-only references, and
marketing-page classification checks pass.

Briefing distinguishes an operating interface from a marketing page about a dashboard product.
The former plans `operate_monitor` views with functional filters, sorting, tabs, navigation,
drawers and charts. Motion follows those state changes, with keyboard access, focus restoration
and reduced-motion equivalents. Native inline chart SVG in reference-bound dashboard views and
visibly identified demo values avoid website-only validation blockers; asserted product claims
still require evidence. Website hero entrances and scroll reveals keep their existing behavior.

Since 2026-10-12, every phase keeps one design language per page: references set each
section's composition, and one anchor reference sets the type, palette, radius, spacing and
component language. See [One design language per page](./DESIGN-REFERENCES.md#one-design-language-per-page).
Dashboards use one family plus optional monospace data, taken from the anchor screen's own
type, and never add a display face. They are reviewed for shell
consistency, data density, table and chart readability, visible control states and focus.
A site, one-pager or Webseite about an app classifies as a website.

Reference-driven Design requires the session's declared image input capability. Unsupported
sessions reject before inference or persisted Design state; ordinary coding remains available.
The workflow never substitutes an unannounced text-only build for the requested image copying.

Fresh [Windows verification](https://github.com/Leonxlnx/tastecode/actions/runs/37228489532)
passed lint, typecheck, the full test command and build at exact feature source
`edc92ea9c82c40b1c7e0b6f12aa329b2fa05f79e`: 4,445 passed, 18 existing skips, zero failures.
Desktop tests ran: 368 passed and 10 existing skips, included in that total. No deadlines were
overridden. Follow-up integration changes only documentation and recorded screenshots.
Historical local verification at `0ccdb67d` passed all four gates with 4,432 passed and 18 skips.
Thirty-six focused cases cover nine provider IDs: 18 synthetic-vision website/dashboard flows
and 18 capability-rejection/ordinary-follow-up cases.

The isolated browser smoke passed at `a02c6ab3490e55003aa2a95f977b8ccca690bea9`, exercising the
former direct-API runtime (removed 2026-10-20) against a synthetic endpoint. Two unsupported Design attempts made no
additional inference requests and persisted no Design runs. Ordinary follow-ups retained both
API identities, models, messages and tool context across an owned server restart. Four completed
synthetic turns used six fake API requests and 72 synthetic tokens. All 14 source/build
fingerprints stayed stable during the run; the queue was empty, no browser exceptions occurred,
and owned processes were stopped. This proves capability rejection and ordinary API recovery.
Live image-capable dashboard generation, packaged Electron, macOS and real-keyring acceptance
remain unverified. Synthetic flows and a separate external demo do not replace these checks.

_Rejected:_ composing dashboards from marketing sections, treating generation retries as new
layout votes, or requiring static screenshots in place of working native charts and controls.

---

## One design language per generated page (nightly)

Owner decision, 2026-10-12: a generated website must not switch design language between sections.
Randomness stays, but one page keeps one type system (at most two families), one palette, one
radius and spacing scale, and one button, card and label language. This supersedes the uniform,
site-agnostic website sampling from
[PR #1176](https://github.com/Leonxlnx/tastecode/pull/1176), which drew every layout family
independently and put about eleven source sites into one 14-reference deck.

The first drawn section, normally the hero, is still chosen uniformly by group and becomes the
anchor; its source host defines the page's language. Each later section takes the requested
family from the anchor site, then from the three most similar close sites in the optional per-site
`style-profiles.json` (style score at least 10 of 14). Only a sparse family, one with fewer than
ten composition groups, may then borrow a compatible family from those sites; otherwise the
section comes from the uniform pool the family always used. The requested family always beats
borrowed geometry, and the minimum score stops a few broadly similar sites from supplying a rare
section to most pages. Profile outliers never anchor a page or count as their site's language. A
missing or malformed profile file degrades to same-site and uniform sampling rather than failing a
run. Saved deck entries record `site` and `role`; the anchor also carries a one-line `style`
summary. Older decks parse unchanged. Details are in [DESIGN-REFERENCES.md](./DESIGN-REFERENCES.md).

Brand derives the language from the anchor and at most two same-site references instead of the
whole deck, and every phase is told that the anchor sets type, palette, radii, spacing, controls
and surfaces while other references give composition only. Review then audits the generated source
and adds bounded, non-fatal findings for fonts outside the brand and radius drift
([DESIGN-AGENT.md](./DESIGN-AGENT.md)). The audit is a Review finding rather than a hard source
gate because Build and Repair get one correction each, so a false positive must never fail a run.

_Rejected:_ narrowing by style tags (the catalogs carry almost none), drawing every section from
the anchor site only (most sites lack some families, which would shrink the deck), a uniform
draw per family (the source of the mixed-language pages), the anchor site's compatible family
before a close site's own family (it put other section types into a third of FAQ slots), and
similar sites with no minimum score or only half the maximum (a few broadly similar sites then
supplied a rare section, such as the library's only stats section, to a third or more of pages).

---

## Local mobile simulators and agent device tools

Mobile simulators (iOS Simulator via Xcode and Android Emulator via Android SDK) run in the
right workspace panel as a `simulator` tool tab and are configured from **Settings › Simulator**.

- **Opt-in on-demand toolchain & device management.** Nothing is downloaded or started until the
  user opts in. Enabling simulator viewing installs pinned `expo-device-hub` into
  `~/.tastecode/device-tools/` via atomic staging; opting into agent control installs pinned
  `agent-device` alongside it. Both iOS Simulators and Android Emulators can be created and
  removed from the Simulator panel and **Settings › Simulator**, and Android SDK Command-line
  Tools (`cmdline-tools;latest`, verified against Google's official SHA-1 repository manifest and
  extracted with a pure-Node cross-platform ZIP reader), `platform-tools`, `emulator`, and
  host-architecture Android system images can be installed and uninstalled directly inside the app.
- **Supervised loopback proxy.** The server supervises `expo-device-hub` on loopback and exposes
  only an allowlisted subset of `/vendor/serve-sim/*` and `/vendor/serve-emu/*` routes under
  `/api/device-hub/*`. Every request and WebSocket upgrade requires a short-lived cryptographic
  ticket minted over the Origin-checked control WebSocket (`simulator.hubAccess`); the ticket is
  stripped before forwarding upstream. iOS streams use WebCodecs AVCC H.264 with MJPEG fallback
  (using a still-frame transform so the final frame paints reliably) and binary HID touch/key
  WebSockets; Android uses SEMU H.264 + JSON input WebSockets.
- **Typed device actions.** Appearance, text size, orientation, accessibility toggles, GPS
  location, permissions, URL/app launch, and iOS test push notifications execute on the server
  via typed `xcrun simctl` / `adb` RPCs (`simulator.detail`, `simulator.action`) rather than
  exposing raw shell execution.
- **Agent integration.** When **Allow agents to control simulators** is enabled, the server serves
  a loopback Streamable HTTP MCP endpoint at `/mcp` (rejecting browser `Origin` headers, bound
  with per-thread Bearer tokens) exposing `device_list`, `device_open`, `device_screenshot`, and
  `device_close`. Calling `device_open` boots/attaches the simulator, pushes `simulator.opened`
  so the UI automatically reveals the live Simulator tab, and returns a bound per-session
  `agent-device` CLI launcher script (blocking host/daemon/connect subcommands) so agents can
  inspect the accessibility tree, tap, type, and verify changes. The internal MCP server is
  injected for every active provider declaring `managedMcp` or `agentTools` capability and stays
  hidden from user MCP lists.

---

## Computer use for agents

Agents can see this computer's main screen and work its mouse and keyboard through TasteCode's
own tools, not through what an agent CLI brings, so every provider with `agentTools` gets the
same behaviour (`apps/server/src/computer-use/`).

- **Tools.** `computer_screenshot`, `computer_click`, `computer_type`, `computer_key` and
  `computer_scroll` on the reserved `tastecode` agent-tools MCP server. The screen comes back
  scaled to fit 1280 x 800; coordinates are pixels of that picture and the server maps them to
  the screen. What the screen shows reaches the agent as data, not instructions.
- **Consent.** Off until the user turns it on (app setting `computer-use`); listed only while on
  and only where a driver exists. A chat then asks before its first action in each turn, whatever its
  access level, through the same server-owned `permissions` approval that subagent starts use:
  approve holds for the turn, approve-session for the chat. Side chats get no agent-tools token
  and TasteCode's own subagents one that reaches only the subagent tools, and the turn check
  refuses a chat with a parent as well. A
  provider's own subagents call the tools through their parent's token, so the server cannot
  tell them from the parent. Computer use is refused in a chat while its provider reports one of
  its own subagents running (the `subagent` snapshot with state `running` on an item, a shared
  contract). That is so for Claude Code's Agent/Task calls. A provider that starts several
  agents in one call, nests them, or does not report them (or reports one only after it acted)
  is not covered: such a subagent then acts under the chat's permission.
- **Only the computer allows it.** A request counts as the desktop's only when its connection
  proved it is this launch's own app window (the per-launch instance token as WebSocket
  subprotocol). A phone link is a phone; anything else is unknown and treated like a phone. So
  there is no computer use without that token (`pnpm dev`, headless or CLI mode): the server
  gives the broker no driver there and agents are told why. The server refuses (`forbidden`)
  approve, approve-session and `computerUse.setEnabled` from anything but the proven window; a
  phone may still deny or stop the turn, and the ask stays open for the window.
- **Work from elsewhere asks again.** Every prompt carries who sent it. Any request that did not
  come from the proven window and does something to a chat takes back that chat's permission
  (turn and "Always") before it is handled: a prompt, a steer, an answer to any approval or
  question of the chat, a change of its provider, settings or access mode. The server decides
  this per request from the connection and the chat it names; only the reads listed in
  `computer-use/chat-changes.ts` take nothing, and a no or a stop to a computer-use ask is that
  ask's own answer. A queued prompt from elsewhere takes it back too when it starts or is
  steered into a turn, whoever moves it, and a question already open is asked anew. Where a
  queued prompt came from is stored on
  that queued prompt, by the server, from the connection that sent it into that chat; an id the
  client chose (`clientSubmissionId`) decides nothing. It is kept in memory only and goes with
  the prompt; one reloaded from the database (after a restart or a failed start) counts as from
  elsewhere.
- **The app itself is off limits.** The driver sends no click or wheel to a window of the app's
  own processes (the desktop process that started the server, and the server), and no key or
  text while one has the keyboard focus. The helper checks the window under the point, or the
  one with the focus, right before each `SendInput` call that carries a click, a wheel notch, a
  key or a typed character. Each click and each wheel notch is one call that moves the pointer
  to that checked point and presses there (absolute coordinates over the virtual desktop), so
  the user's own mouse cannot move the pointer between the check's point and the press; the
  pointer is first moved there alone and must be reported exactly there, or nothing is pressed.
  The focus can still change between that check and a key (another program, or the user,
  switching windows in that instant). Screenshots take no input and still show the app.
- **Control.** One chat controls the computer at a time and one action runs at a time. A chat
  controls it from its first allowed action until its turn ends (`computerUse.changed` tells
  windows). `computerUse.stop` ends the action under way, takes the permission back and stops
  the turn; the turn's own end or a cancelled call also ends an action under way. Any Stop of the
  chat (its Stop button, Stop all) takes "Always" back too, and computer use stops for every chat
  when the app's last proven window disconnects.
- **Always visible, or nothing happens.** The server tells the desktop process directly, over its
  private channel (not through the window's page), when the computer comes into use and when it
  is free again (`computer-use/indicator.ts`). The desktop shows a pill over every app and
  registers the stop key from that notice and answers whether the pill is up. No action, a
  screenshot included, runs before that answer; with no answer within 3 seconds, or an answer
  that the pill cannot be shown, the action is refused with a plain error and nothing is sent.
  The pill takes no click, so the stop key is its only Stop: when the key cannot be registered
  (another app holds it), the desktop shows no pill and answers that it cannot, and nothing is
  sent; the next time the computer comes into use it tries the key again. The stop
  key and the main window's close button (on Windows it only hides the window) each stop
  computer use for every chat, as Stop does; minimizing does not.
- **What it is not.** Computer use is consent and visibility, not a sandbox. An agent that was
  allowed to use the computer controls the desktop as a person would; the own-window check stops
  only the driver's direct input into the app, so through other programs (a terminal, a script
  that sends input, the on-screen keyboard) it could still operate the app itself, including its
  questions and settings. Any process that runs as the same user, an agent with an auto-approved
  shell included, can do what the user can, with or without computer use. The setting lives in
  the app's database, which such a process can write.
- **Windows driver.** A Windows PowerShell 5.1 script compiles a small C# class once and answers
  JSON lines on stdio: GDI `CopyFromScreen` for the picture, `SendInput` for pointer, wheel and
  keys (Unicode typing), DPI-aware. It runs with `-File` from the data folder through the system
  copy of PowerShell; one process serves the server and ends after five idle minutes. Ending it
  is how an action under way is stopped. macOS has no driver yet (`available: false`).
- **Tests.** The real driver runs against the real screen only on a hosted Windows CI runner
  (`windows-driver.ci.test.ts`: its own window, a screenshot, a click that lands on its point
  after the pointer was moved elsewhere, typing, keys); everywhere
  else it is skipped, because on a developer's computer it would act on their desktop.

---

## Themes people write themselves

The centered New chat page keeps a single prompt. Recent chats already have a sidebar, so
the page no longer needs a second list or a separate layout setting. The theme menu in
Settings selects the active light or dark look. The window leaves saved files in place and
does not load an editor or preview sessions.

A theme is a file in the data folder's `themes` folder ([THEMES.md](./THEMES.md) is how one is
written, for people and agents alike).

- **Three colours are enough.** `packages/themes` works out every other colour from base, text and
  accent in OKLCH, moves what does not read (4.5 for text, 3 for quiet text and controls) and says
  so. It is pure and shared: the server checks with it, the interface draws with it.
- **The server owns the files.** `apps/server/src/themes.ts` reads, checks, watches and writes them
  within fixed sizes, only inside the theme's own folder, and pushes `themes.changed`. A broken
  value is left out and named; it never takes the rest of the theme with it.
- **A theme is one style sheet over the app's own** (`themeCss`), a part per look, its values
  written out again from parsed colours, so nothing of a file reaches the page as text. The
  stylesheets hand it a value as `var(--th-line, <the app's own>)`. The app's own look puts no
  sheet on the page; `syntax-look.test.ts` holds every token to its value from before themes. A
  new fixed colour in a stylesheet needs such a name, or a theme cannot reach it.
- **The choice is the window's**, one theme per look, in local storage with the sheet, so
  `theme-start.js` has the colours before the interface runs. The shell keeps the ground
  (`interface-ground.json`) for the moment before there is a page.
- **A wallpaper program is somebody else's code.** Its GLSL is checked against a closed list (no
  preprocessor, bounded loops), then runs on an OffscreenCanvas in a worker of its own: no page, no
  network, no eval, the content policy unchanged. It is measured on a few hundred points before a
  whole frame, drawn at most at 30 frames and 1.6 million points, and ended by the page when it does
  not build, is too slow, loses the context or stops answering. One the app went down with twice
  is not started again until it is edited.
- **Agents** use `theme_list`, `theme_read`, `theme_write` and `theme_use` on the app's own MCP
  endpoint, so any provider can. Using one goes to the window that shows the chat, which also says
  what only it can find (a font not installed, a program the graphics card refuses).

---

## Independent chats started by agents

The `start_thread` agent tool creates an ordinary sidebar chat with `startThread` and sends
its first prompt with `submitTurn`. It shares the current checkout. A chat without a project
gets a fresh folder. The new chat has its own history, lifetime, access checks and account
selection. Its answer stays there. The tool returns its id and title to the calling agent.

Only a running user chat can start one. Side chats and subagents do not get the tool.
Plan mode blocks it. Ask first requires approval, as does a change to a provider the user
did not name. The subagent preference is separate. The first prompt carries
`PASSED_ON_PREFIX` so model-written text cannot authorize another launch.

## Subagents Syntax starts

A chat's agent starts subagents on any provider with the agent tools (`agent-tools-mcp.ts`,
`subagent-broker.ts`). Each is a hidden chat of its own that belongs to the chat that started it.

The Tasks tab uses the launch choice and the model reported in usage. Native subagents can report a
different model from the chat. The adapters keep that id on the item so the tab can show it after a
reload. What no agent reported (a model, an effort, a type) is absent there, never guessed.

A workflow (Claude Code's `Workflow` tool) is one subagent with `workflow` on it: its name, its
phases, its agents as far as they were told, and how many are over and failed. The adapter reads
them from the script's `meta` and from `workflow_progress`, a field no published type has, so each
part of an entry is taken only where it has the expected shape. One agent's conversation is read by
`thread.subagentTranscript` with its `agentId`.

- **Results start the chat again.** An agent need not wait: once none of a chat's subagents
  works any more, the results its agent has not read start a turn (`wakeParent`). The prompt holds
  the reports and no words of the user; the transcript shows a line, not a message. It runs with
  the chat's settings, takes back computer use, and starts nothing after a Stop, a failed turn, for
  a chat with prompts waiting or an account at its limit, or more than `wakesInARow` times without
  the user. The results then go in front of the next prompt, as before.
- **Shared or own checkout.** `checkout: own` gives a subagent a worktree on a `harness/` branch
  from the commit its chat is on. When it is done, what it left uncommitted is committed there
  (`saveWork`, no hooks), its agent process ends and the worktree is removed; the report names the
  branch, and a branch without a commit goes too. A follow-up puts the worktree back in the same
  place, since a saved session only goes on where it worked. Nothing is ever merged for the agent.
- **Room instead of a limit.** `subagentSlots` (one per GB of memory, 4 to 32) work at once; a
  further start waits and is never refused, the chats with the fewest at work first. A run that
  waits for the user or for its own subagents takes no room, or they could block each other. A
  provider that answers "too many requests" gets the same run again after a pause and fewer at once
  until runs end well there (`subagent-pace.ts`). `openPerChat` only stops an agent in a loop.
- **Levels.** Subagents start their own down to `SUBAGENT_LIMITS.levels`. One is done only when
  the turn its own subagents' results started is. Access, Stop, close and delete follow the user's
  chat through every level.
- **Restarts.** The store leaves runs of the last 12 hours running, unless the setting is off or it
  happened twice to the same run; the server goes on with them once it is up
  (`continueAfterRestart`).
- **Accounts stay where the user put them.** Subagents run on their chat's account and new chats on
  the account the user made active. Until 2026-12-24 both moved to the account with the most room
  by themselves, which can go against a provider's terms. Subagents still can, once the user turns
  that on (`accounts: 'spread'`).

_Rejected:_ waking the chat for every finished subagent (a turn each, most of them only to say
that others still work). Merging a subagent's branch by itself (the agent that asked knows what it
wants of it). A fixed number at once (too many for a small laptop, too few for a workstation).

## Background tasks and how they end

What an agent leaves running (a server, a watcher, a build) is on one list for all chats,
`backgroundTasks.list` and `.changed`. The list has what runs, so a task that ended is only gone
from it. A row says what `kind` it is (`command`, `monitor`, `workflow`, `agent`, `tool`) where its agent told, the
`command` behind an agent's own words, and the `itemId` of the call that started it, by which the
window knows that a workflow on this list is the one in the chat.

- **How it ended comes from the agent.** Claude Code, Codex and agents over ACP tell it in a
  message of their own, before or after the task leaves the list. `task-ends.ts` joins the two
  and sends the end as `ended`: when, and where it is known failed, stopped or done, the exit code
  and the last output (2,000 characters at most). What the person stopped is stopped, also where the
  agent calls that a failure.
- **Nothing is guessed.** An end nobody spoke of has no `how`, and the panel says only that it ended.
  Tasks that go with their agent's process count so too.
- **The last 50 ends are kept in the store**, so a window that comes later still hears of them. They
  go with a deleted chat.

## Chats that go on after a crash or an update

The desktop marks a server it starts after one that the person did not end (`HARNESS_AFTER_CRASH`):
it ended by itself, went down with the app or the computer, or made way for an update.
`go-on-after-crash.ts` then starts the chats that were cut off, one after the other, each at most
twice an hour, so that a chat that brings the server down cannot do it for ever. That count is saved
before anything is done for a chat. After a quit or a normal shutdown it is not set. The setting is the
one for subagents, Continue after a restart.

## Schedules

A schedule (`schedules.ts`) starts a chat with nobody there: at a set time, or when a program
calls its webhook. The app's own window or a paired phone can change one.

- **Steps.** After its prompt a run can have up to nine steps: the next message of the same chat, or
  a new chat on another agent that gets the earlier answers as data. A step starts when the chat
  before it is done, its subagents included. With `ask`, the run puts a question on that chat and
  waits. A step that fails stops the run, which can be taken on from there. A run is kept with the
  steps it started with; one the app closed under goes on once.
- **Webhooks.** `POST /hooks/<id>/<secret>` on the server's own port, so from this computer alone
  unless the user sets up a tunnel. It refuses a request with an `Origin`, runs one at a time with a
  pause between, and hands what was sent to the agent as data. The address is told only on request
  to the window (`schedules.webhook`), never in a list or a push.
- **Agents may ask for one.** `save_schedule` and `delete_schedule` put a question on the chat that
  only this computer's window may allow (`app-asks.ts`); a phone may decline. The question outlives
  the turn. A schedule made so has the chat's agent, account and access level.

_Rejected:_ workflows as code files (a language, a sandbox and an editor for what a list of prompts
does). Letting an agent save a schedule by itself (it would outlive every permission its chat had).

## Paired computers and workflows

A desktop profile owns its workflows. Each step runs on this computer or on a paired host.
Both sides record the attempt in `fleet.sqlite` beside the chat database. The sender records
the input before dispatch. The host records the request ID before it runs a step. Reopening
the sender looks up the same job. A host that restarts during a step records an unknown
outcome and waits for a human to check it. A retry uses the original input.

**Desktop hosting.** Only the desktop window with this launch's token can manage devices. Hosting is
off by default. Turned on under Settings → Devices, it listens on every private address this
computer has (local network and tailnet, never a public one), looks again every four seconds
and follows the ones that come and go; an invitation and every answer carry them, so a linked
computer tries the local one first, the next 250 ms later, and sends its question only over
the connection that proved the host's key. A host set up with one chosen address keeps it.
A single-use invitation lasts ten minutes. Pairing grants access in one direction. The
host grants each action separately for one peer and project. The transport uses the existing
Noise IK implementation with a separate identity in the OS credential store, a distinct
protocol identifier and its own listener. The peer can list shared actions, submit one,
read results, stop its own jobs and fetch a patch. It cannot supply an executable or arguments.

**Run trusted code only.** A check or agent can execute project code with the host user's
permissions. A temporary Git copy protects the original checkout. It provides no OS sandbox.
Use checks that can run in a fresh checkout. Dependencies and tools must already be available
to the command or installed by it. Provider sign-in stays on the host. A chat's agent may
propose a run. The user must approve it locally before edits or instructions go to a peer.

**Inputs and results.** To send local edits, both hosts need the same Git commit. The user selects up to 500
changed files. New files start unticked. Git reads the working files, including unstaged
changes. The transfer limit is 7 MiB for the base64 patch. The receiver verifies the
resulting tree and file list before execution. Each step gets its own copy of this same
input. Later agents get short reports from earlier groups. Returned patches are relative to
the common commit, include the selected edits and require manual review. Syntax never
applies them automatically. The local ledger retains recent jobs, input and patches on
disk. Check the commit and selected files again from the chat when the source changes.

**Workflows.** Create one in Devices or save a successful chat run. Up to 12 steps can run
in sequence or in groups. Each host executes two at a time. An approval holds its group.
A failed group stops later groups. Daily runs use the controller's local clock while the
app is open. Daily and webhook runs require a clean checkout. Enable a webhook in the
workflow row and copy the private address once. A local program sends a POST with a unique
plain-text event ID of up to 256 characters. The ID identifies a delivery only. The receiver
deduplicates accepted runs, rejects browser origins and stores only a digest of the secret.
Saving edits disables that address. The port belongs to the running server and can change.

**Standalone host.** The [headless CLI](./headless-host.md) runs its own worker, independent
of Electron and the desktop profile. It requires `--allow-control` on each start. A paired
desktop can register and remove its own programs and agents against the projects chosen on
the host. Only this mode accepts remote setup. A direct run first resolves the host's HEAD
and tree identity, then uses the normal durable dispatch and isolated checkout. No clone is
required on the desktop. Each profile holds one device key in a private file. The CLI serves
authenticated local management on an ephemeral loopback port and rejects browser origins.
It exposes no general desktop control socket.

**Background desktop helper.** After pairing and allowing a trusted action to start unattended,
close Syntax on the worker. From the repository run `pnpm harness devices host --accept-work`
with the same data folder. The worker serves incoming jobs until Ctrl+C. It leaves local
schedules and the phone listener off. Steps that require approval before dispatch need
the desktop. The computer must remain awake.

## Layout

```
apps/      desktop (Electron shell + the designer's host) · ui (the designer's interface,
           with TasteCode's engine in src/engine) · server (core) · mobile (phone app)
packages/  contracts · host-contracts (the interface's messages) · adapter-* · proc ·
           themes · design-agent · default-skills
tools/     scripts (Node, never .sh)
```

`packages/contracts` is the most carefully reviewed package in the repo — a change there is
a breaking change for three clients. Adding an engine is a new `adapters-*` package plus a
registry entry, which is deliberately a good first outside contribution.

---

## Change log

| Date       | Change                                                                                                                                                                                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-30 | Asked the login shell for its PATH on macOS and Linux, behind the conventional locations, instead of never running it.                                                                                                                                                                                    |
| 2026-12-24 | Restored the centered composer and compact chat layout. Kept theme selection and removed the in-app theme editor.                                                                                                                                                                                         |
| 2026-12-24 | Kept pending messages across restarts, retained consecutive Restore steps and added process ownership checks after a crash.                                                                                                                                                                               |
| 2026-12-04 | Deleted long chats in bounded transactions behind a durable mark instead of one multi-second transaction.                                                                                                                                                                                                 |
| 2026-10-20 | Removed direct API connections; a user's own key runs through OpenCode's sign-in.                                                                                                                                                                                                                         |
| 2026-10-16 | Sent user-initiated feedback to the team's Trecko inbox through the local server; the inbox key stays in the server process and out of git.                                                                                                                                                               |
| 2026-10-16 | Parked dashboard references behind `DASHBOARD_REFERENCES_ENABLED`; dashboard requests build as websites and the 42 MB dashboard set left the package.                                                                                                                                                     |
| 2026-10-14 | Read cold newest history pages from the end of the event log, checked against a derived per-thread index of first turn and item rows (#957).                                                                                                                                                              |
| 2026-10-14 | Seeded checkpoint snapshots from the checkout's own index so a turn start re-reads only changed files instead of hashing every tracked file.                                                                                                                                                              |
| 2026-10-14 | Kept a provider's "unavailable" limits answer for 30 minutes through usage updates, so Claude's minute-long transcript scan no longer reruns after every turn.                                                                                                                                            |
| 2026-10-12 | Sample website references from one anchor site, then similar profiled sites, to keep one design language per page; prefer dashboards matching the requested domain.                                                                                                                                       |
| 2026-10-11 | Paged thread history by whole turns over the cached compact replay instead of sending the full replay on every open; a store-level reader for cold opens remains (#957).                                                                                                                                  |
| 2026-10-04 | Added nightly dashboard references and image-capability preflight; Windows gates passed. Live-vision and packaged acceptance remain separate.                                                                                                                                                             |
| 2026-10-04 | Canonicalized checkpoint Git storage with native filesystem paths so Windows long/8.3 aliases retain the combined refs of linked worktrees (#1404).                                                                                                                                                       |
| 2026-10-03 | Trust exact WebSocket origins only; keep isolated checkouts and pasted files out of the OS temp folder; bind pull-request reviews and merges to the inspected head commit.                                                                                                                                |
| 2026-10-03 | Removed every provider except Codex, Claude Code and Grok from `main`; the rest, including the direct API runtime, live only on `nightly`.                                                                                                                                                                |
| 2026-10-03 | Find desktop updates through the release feed, resume interrupted downloads, keep background failures quiet, and check again after the machine wakes.                                                                                                                                                     |
| 2026-09-30 | Batch large completed-code token rendering and inherit repeated foregrounds without reducing the source workload; enforce the frame budget against native renderer traces.                                                                                                                                |
| 2026-09-22 | Select desktop releases by semantic version, preventing a later-published older platform proof from hiding the current release.                                                                                                                                                                           |
| 2026-07-28 | Initial decisions.                                                                                                                                                                                                                                                                                        |
| 2026-08-01 | Defined ownership and precedence for project-scoped MCP configuration.                                                                                                                                                                                                                                    |
| 2026-08-02 | Added Codex-backed voice dictation.                                                                                                                                                                                                                                                                       |
| 2026-08-03 | Added the provider-neutral direct API runtime decision.                                                                                                                                                                                                                                                   |
| 2026-08-06 | Replaced the Electron target with a staged Rust + GPUI migration.                                                                                                                                                                                                                                         |
| 2026-08-12 | Added user-owned, protocol-compatible harness commands and Pi RPC.                                                                                                                                                                                                                                        |
| 2026-08-12 | Defined provider-neutral ephemeral Side chat sessions.                                                                                                                                                                                                                                                    |
| 2026-08-12 | Standardized Electron browser previews on sandboxed `<webview>` guests.                                                                                                                                                                                                                                   |
| 2026-08-14 | Removed phone and remote-client support from active product scope.                                                                                                                                                                                                                                        |
| 2026-08-14 | Routed project-enabled Grok MCP sessions through ACP stdio.                                                                                                                                                                                                                                               |
| 2026-08-15 | Archived the Rust + GPUI rewrite and restored Electron on `main`.                                                                                                                                                                                                                                         |
| 2026-08-18 | Moved voice transcription from ChatGPT session reuse to explicit OpenAI API auth.                                                                                                                                                                                                                         |
| 2026-08-18 | Separated stable TasteCode ids from provider-native resume identities.                                                                                                                                                                                                                                    |
| 2026-08-21 | Bounded completed resumable adapter runtimes with a hardware-scaled warm LRU.                                                                                                                                                                                                                             |
| 2026-08-21 | Made many-thread Inbox state sparse and status projection incremental.                                                                                                                                                                                                                                    |
| 2026-08-21 | Materialized only current Inbox state instead of replaying every historic turn.                                                                                                                                                                                                                           |
| 2026-08-21 | Extended stale long-thread replay snapshots from only their new event tail.                                                                                                                                                                                                                               |
| 2026-08-21 | Added shared item, byte, and worker limits for background transcript caches.                                                                                                                                                                                                                              |
| 2026-08-21 | Bounded completed inactive transcript caches by retained string size.                                                                                                                                                                                                                                     |
| 2026-08-21 | Deferred closed menu controllers and shared row context-menu listeners.                                                                                                                                                                                                                                   |
| 2026-08-21 | Released one-shot Codex control processes after a short idle window.                                                                                                                                                                                                                                      |
| 2026-08-21 | Expired resumable thread processes after a bounded warm idle window.                                                                                                                                                                                                                                      |
| 2026-08-21 | Limited runtime-retention sweeps to safe resumable idle processes.                                                                                                                                                                                                                                        |
| 2026-08-21 | Removed full provider-control startup from cached, signed-in launches.                                                                                                                                                                                                                                    |
| 2026-08-21 | Indexed workspace review folders to bound large changed-file tree construction.                                                                                                                                                                                                                           |
| 2026-08-22 | Applied the desktop-safe PATH to provider detection, CLI spawns, and the PTY.                                                                                                                                                                                                                             |
| 2026-09-08 | Added checkpoint reachability and checkout guards, explicit history maintenance, provider controls, task-state ownership, bounded leases and local Electron performance gates.                                                                                                                            |
| 2026-09-15 | Added authenticated repository and upload image previews, isolated SVG rendering, lazy loading, and byte-bounded caches for pull-request Markdown.                                                                                                                                                        |
| 2026-09-15 | Dropped the Claude Agent SDK's bundled per-platform CLI from the dependency graph and the desktop package; the adapter always spawns the user's `claude`.                                                                                                                                                 |
| 2026-09-18 | Added the beta 7 updater bridge and verified EXE/DMG transport, with two public assets from beta 8 and native installers retained.                                                                                                                                                                        |
| 2026-09-26 | Scanned one-byte copies of Latin-1 lines in every Shiki grammar pass, including the main-thread diff views.                                                                                                                                                                                               |
| 2026-09-26 | Kept inline tool images out of Codex tool text and imported tool calls; the transcript never shows tool attachments.                                                                                                                                                                                      |
| 2026-09-26 | Let provider history reads skip turns already stored locally; the server drops their echoes anyway.                                                                                                                                                                                                       |
| 2026-09-26 | Cached usage-limit reads, skipped repeated turn diffs, bounded search-indexed tool output and disk replay snapshots, and folded completed deltas during compaction.                                                                                                                                       |
| 2026-09-26 | Loaded the desktop release updater as a lazy chunk and kept background throttling for browser guests.                                                                                                                                                                                                     |
| 2026-10-11 | Kept closed activity rows from building their detail and gated a collapsed 300-call activity's heap locally.                                                                                                                                                                                              |
| 2026-10-11 | Ended a closed terminal's foreground job after a grace period, and a shell ignoring SIGHUP; background jobs stay.                                                                                                                                                                                         |
| 2026-10-14 | Background writing reads only the model sources its choice needs, caches each source separately, and reuses Grok's sign-in `grok models` output for its model list.                                                                                                                                       |
| 2026-10-19 | Made Claude Code's newest Haiku at medium the automatic background model, ahead of Codex Luna, which moved from low to medium effort.                                                                                                                                                                     |
| 2026-10-22 | Added phone access: a Noise IK link on the LAN or a tailnet, one-time pairing codes, a phone method allowlist, `projects.changed`, and the Expo + SwiftUI phone app.                                                                                                                                      |
| 2026-10-22 | Phone app screens moved from React-composed Expo UI to one SwiftUI hierarchy in Swift; TypeScript words the content and sends changed rows only.                                                                                                                                                          |
| 2026-10-23 | Each chat's setup moved from every client's own storage to the server (`thread.settings`); the desktop shares its hidden models.                                                                                                                                                                          |
| 2026-10-25 | Claude Code can also run through `claude -p` (stream-json, same protocol); engines declare `capabilities.runtimes`, the server keeps each account's choice.                                                                                                                                               |
| 2026-10-25 | Phone app screens moved from SwiftUI to UIKit view controllers under one native view; Expo UI is no longer a dependency.                                                                                                                                                                                  |
| 2026-10-25 | Dashboards run again as app screens dealt from the bundled tasteskill v2.1.5 app library, without reference images; the dashboard image catalog stays parked.                                                                                                                                             |
| 2026-10-31 | Phone access became dev-only: offered only with `HARNESS_PHONE_ACCESS=1` (set by `pnpm dev`); other builds never open the phone port.                                                                                                                                                                     |
| 2026-11-01 | Each build offers its edition's providers: release offers Claude Code, Codex, Grok, Cursor and Antigravity, dev every provider; missing means release.                                                                                                                                                    |
| 2026-11-06 | Kept the Browser's recently used pages in renderer storage, recorded only from tabs the user opened.                                                                                                                                                                                                      |
| 2026-11-22 | Removed the server's Design workflow: the old marker gives an ordinary turn and saved runs stay unread. `packages/design-agent` stays for a later feature.                                                                                                                                                |
| 2026-11-23 | Switched Antigravity to `agy acp` (direct HTTP MCP, resume, live approvals, images) and wired TasteCode's agent tools MCP to every active provider via native HTTP, a shared stdio-to-HTTP bridge (stdio-only ACP & Cursor `--plugin-dir`), or Pi's `-e` RPC extension, with credentials strictly in env. |
| 2026-11-23 | Added local iOS/Android Simulator workspace tabs, Settings › Simulator, ticketed loopback stream proxy, typed `simctl`/`adb` controls, and per-thread `/mcp` agent device tools.                                                                                                                          |
| 2026-12-04 | Drew structural thread events once per frame instead of on arrival; the state is still reduced at once, and an answer or a status event draws early.                                                                                                                                                      |
| 2026-12-08 | Replaced the classic client (`apps/web`, deleted) with the designer's interface (`apps/ui`) on `dev`: chats, agents and shell signals through a renderer-side engine on the server, terminals, files, git, GitHub and the simulator through his host utility process; light theme only for now.           |
| 2026-12-11 | Added computer use for agents: TasteCode's own screenshot, click, type, key and scroll tools (Windows driver), off by default, asked per turn (or once with Always), one chat at a time, with Stop.                                                                                                       |
| 2026-12-14 | Moved phone pairing into the authenticated Noise session, bounded and rekeyed transport records, and added connection checks on network changes.                                                                                                                                                          |
| 2026-12-18 | Speed pass: sidebar cache kept on subagent starts and settings, per-delta zod fast paths, no schemas in the launch chunk, one chat render per batch. Pi tool updates no longer repeat output.                                                                                                             |
| 2026-12-18 | Phone link cipher changed from ChaChaPoly to AESGCM (`Noise_IK_25519_AESGCM_SHA256`): Electron's BoringSSL has no ChaCha20-Poly1305, so no phone could link to a packaged build; AES-256-GCM is native on every side and needs no JavaScript cipher.                                                      |
| 2026-12-22 | Added themes people write themselves: files in the data folder, three colours or everything by name, a checked GLSL wallpaper in a worker, live edits, and agent tools; the app's own look is unchanged.                                                                                                  |
| 2026-12-22 | Started git from one place that takes no commands from the opened folder, and every program by its full path.                                                                                                                                                                                             |
| 2026-12-22 | Bounded history pages by size as well as turns: a page can begin inside a turn (`page.opening`), long texts travel shortened, and imported chats are paged from the log through `history_runs` instead of the full read.                                                                                  |
| 2026-12-22 | Kept a verified update until it is installed, started the Windows installer silently at the end of the quit, and noticed an install that did not take at the next start.                                                                                                                                  |
| 2026-12-22 | Added an always-on local crash log, and started on New chat instead of the last chat after two crashes within ten minutes.                                                                                                                                                                                |
| 2026-12-22 | The work of a start runs one job after the other once the window is served (`StartWork`), and old rows are deleted in a thread with its own database connection instead of batches on the server’s thread.                                                                                                |
| 2026-12-23 | Gave the agent's Browser tab a place beside the user's, and had main tell the window what a Browser page was refused, downloaded or would lose.                                                                                                                                                           |
| 2026-12-24 | Finished subagents start their chat again, can have a checkout of their own, take follow-ups, wait for room instead of a limit and go on after a restart; schedules got steps, webhooks and agent tools; work no longer moves between accounts by itself.                                                 |
| 2026-12-24 | Added paired computers, host-approved checks and agent workflows with a durable record of each run.                                                                                                                                                                                                       |
| 2026-12-25 | The installed app starts its server from a few bundled files beside the compiled ones instead of more than 300 modules (`apps/desktop/scripts/build-server.js`): half the processor time until it listens. `pnpm dev` runs the compiled files.                                                            |
| 2026-12-25 | A chat whose agent works in a tab out of sight keeps what it drew (`chat/heldChat.ts`), and the engine tells text of a chat nothing shows once a second: a tenth of the main thread's time for three such chats.                                                                                          |
| 2026-12-26 | The phone app keeps a protected copy of its last chats and drafts, raises local alerts, and takes links that open a chat or fill a draft. The optional alert relay is not deployed.                                                                                                                       |
| 2026-12-26 | Added message receipt checks, one answer across devices, commit checks on push and content checks on restore.                                                                                                                                                                                             |
| 2026-12-26 | Expanded paired phone access to Git, review, project terminals and schedules. Added cleanup on removal, shared step wording, an iPad layout and encrypted alerts through an optional relay.                                                                                                               |
| 2026-12-26 | Added link resume, a separate outbox per computer, a shared queue with optional continuation at the plan reset and a single policy for phone requests and events.                                                                                                                                         |
| 2026-12-28 | Voice messages: a recording from the chat box goes to a model that hears audio as the recording itself, on by default with a setting.                                                                                                                                                                     |
| 2026-12-29 | A silent connection is given up only when the server answers on a second one; prompts are sent again by name and done once (`AnswerBook`), and time limits count the time the app really ran.                                                                                                             |
| 2026-12-29 | Stop ends the turn in the window at once and counts from a prompt's arrival; `thread.prepare` brings a chat's agent back while its next message is written; a chat's account can change during a turn.                                                                                                    |
| 2026-12-30 | Programs the app starts no longer inherit its own data folder, port and other variables (`own-environment.ts`), and the repository's tests never open the real data folder.                                                                                                                               |
| 2026-12-30 | How a background task ended comes from its agent for every chat, and the last 50 ends are kept (`task-ends.ts`).                                                                                                                                                                                          |
| 2026-12-30 | Chats that a crash or an update cut off go on by themselves, each at most twice an hour (`go-on-after-crash.ts`).                                                                                                                                                                                         |
| 2026-12-30 | The build names the browsers its style sheets are for (`build.cssTarget`): what follows scrolling was dropped from every built app.                                                                                                                                                                       |
| 2026-12-30 | A long Codex session read in parts hands on what it knows of the chat's rows, and sessions Codex compressed are read as the plain ones they were (`compressed-rollout.ts`).                                                                                                                               |
| 2026-12-30 | An agent behind ACP that cannot load a saved session goes on in a new one with the conversation; the commands it leaves running are told from its processes (`left-running.ts`).                                                                                                                          |
| 2027-01-01 | An MCP server can be added once for every project, for named agents and accounts, with its key in the OS credential store (`shared-servers.ts`).                                                                                                                                                          |
