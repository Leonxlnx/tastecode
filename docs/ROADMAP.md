# Roadmap

Planned 2026-07-28. Every feature from [FEATURES.md](./FEATURES.md) lands in one of these.
Order matters; dates do not.

**Rule: every milestone ends with something we actually use ourselves.**

**Interface change on `dev`, 2026-12-08.** M0–M3 were built in TasteCode's classic client
(`apps/web`). On `dev` that client is deleted: the interface is the designer's (`apps/ui`, see
[luneri-ui-import.md](./luneri-ui-import.md)), running on the same server, adapters and store.
The server side of every milestone below stays; the classic UI for some of it is not in the new
interface yet (for example syntax highlighting, turn navigation, checkpoint restore, per-hunk
review, the Creatify chip, Settings › Phone and the dark theme). Those features return in his
design as separate draft pull requests; [feature-inventory.html](./feature-inventory.html) marks
what the new interface has and [dashboard.html](./dashboard.html) lists what is open. `main` and
`nightly` keep the classic client until `dev` is promoted.

---

### M0 — Skeleton ✅

Monorepo, CI on Windows + macOS, hardened Electron shell, wire protocol, core server.
**First adapter: Codex app-server.** Thread UI, prompt bar, and real browser sign-in
from Settings.
→ _A real agent turn streams into a window._ **Done.**

Shipped beyond the original plan, because building it demanded them: real vendor OAuth
(the URL opens on the vendor's site and they report completion), live model and reasoning
-effort lists read from the provider, permission modes mapped onto Codex's approval
policy and sandbox, attachments, git branch and diff in the context chip, rename/pin/
search in the rail, and settings.

Deferred out of M0 rather than done: the SQLite event log. Projects and sessions live in
localStorage until the server takes ownership in M2 — it was not needed to prove the pipe
works, and building it before the UI shape settled would have meant building it twice.

**Still open and not blocked by code:** Windows code-signing paperwork. Weeks of lead
time, blocks M6. See [open questions](#open-questions).

### M1 — The thread ✅

Virtualised list, streaming markdown, syntax highlighting, all item types,
collapse/expand, turn navigation, in-thread search, interrupt, steer. Performance
budgets in CI.
→ _We prefer it to the terminal for reading agent output._ **Done.**

Brought forward from M3: **approval cards**. Without them the safest permission
mode declined every command, so `Ask first` was unusable — the mode most people
should be running was the one that did not work.

Also shipped beyond plan, because the data was already arriving and we were
discarding it: the agent's plan for the turn, the turn-level diff, live token
spend, command duration and exit codes, and streaming reasoning and command
output.

### M2 — Many agents, many sessions ✅

ACP adapter (unlocks ~25 engines), Claude Code adapter, session manager, worktrees,
checkpoints, provider discovery and setup in Settings, cost accounting.
→ _Three agents on three worktrees in one repo, no confusion._ **Done.**

Shipped: **Claude Code and ACP adapters**, provider discovery, SQLite-owned projects and
session event logs, parallel session status and switching, private worktrees requested and
managed from the UI, reversible checkpoint rollback with changed-file inspection, and
persistent Codex/Claude session/day usage. ACP does not currently emit usage. Money is
displayed only when the provider reports actual cost; Codex subscriptions show their real
rate-limit headroom instead.

The risky paths were verified against real agents and repositories as well as the test
suite. The GitHub milestone closed with 9/9 issues complete after green Windows and macOS
CI.

### Provider completion — v1 release track

M2 proved the multi-engine architecture with Codex, Claude Code and ACP; it did not finish
the complete v1 provider list. Provider completion runs alongside M4 and M5 without
reopening the finished milestone:

- direct API connections for OpenAI, Anthropic, OpenRouter, Kimi, GLM / Z.ai and custom
  OpenAI-compatible endpoints (removed 2026-10-20; a user's own key now runs through
  OpenCode's sign-in),
- native OpenCode and Cursor adapters, and
- Kimi Code and GLM coding-plan support through ACP or captured structured CLI surfaces.

The implementation order, shared transports and definition of done are in
[PROVIDERS.md](./PROVIDERS.md). All of these must land before M6 release packaging. Since
2026-10-03 this work lives on `nightly` only; `main` ships Codex, Claude Code and Grok.

### M3 — Review & control ✅

Diff review with per-hunk accept/reject, mode indicator, terminal pane,
MCP management, Agent Skills, cross-session search. _(Approval cards landed early
in M1.)_
→ _We let an agent run autonomously and feel fine about it._ **Done.**

Shipped: per-hunk diff review, explicit permission modes, a real PTY terminal, MCP and
Agent Skills management, cross-session search, queued prompts and the
inbox session lifecycle. The milestone closed with 23/23 issues complete after green
Windows and macOS CI.

### M4 — Design agent

TasteSkill integrated, preview pane, screenshot + critique loop, direction gallery, token
editor, reference board. TasteSkill v2 runtime work continues separately.
From 2026-11-22 the prompt bar had Creatify in place of the Design button: the agent applied
the bundled creative skill that fits (TasteSkill, Cinetic, Cook) in an ordinary turn. Its
button left the chat box on 2026-12-25; the server still reads the marker. The
server's multi-phase Design workflow is removed; `packages/design-agent` and its reference
library stay for a later feature, and the unused preview-capture protocol goes with a later
contracts change.
→ _It builds our own landing page. If it can't, it isn't done._

### M5 — Visual pass

Full design system, every screen redesigned, empty/loading/error states, both themes,
density modes, keybindings, command palette, brand and icon.
→ _A screenshot is convincing with no explanation._

Started on `dev` 2026-12-08 with the designer's interface (above). Light theme only for now
(Leon's call); the dark theme needs a dark token set from the designer. The visible product
name lives in one constant, `PRODUCT_NAME` in `apps/ui/src/product.ts`, because a rename is
coming (open question 2). Keybindings are a fixed, read-only list in the new interface so far.

### M6 — Ship Windows

Code signing, NSIS installer, no SmartScreen warning, macOS notarization, auto-update with
rollback, crash reporting, clean-VM install test, landing page, docs.
→ _Clean Windows VM → first agent response in under five minutes._

### M7 — Open source

Secret scan over full history, LICENSE (Apache-2.0 proposed), SECURITY.md,
CODE_OF_CONDUCT, CONTRIBUTING, templates, dependency license audit. Launch: GitHub release
→ Show HN → Reddit → X.
→ _Public, with signed installers and the landing page already live. Never announce into an
empty repo._

### M8 — Phone (nightly)

An iPhone app (Expo + UIKit, Liquid Glass) paired to the desktop over an end-to-end encrypted
link on the local network or a tailnet. Pairing, chats across devices, new chats with model,
reasoning and access choices, approvals, questions, queue, photos, folder browsing and change
review are built; push notifications, a TestFlight build and Android finish the milestone.
→ _Approve a change from your phone while the agent keeps working at your desk._

---

## Who does what

|                 |                                                                                      |
| --------------- | ------------------------------------------------------------------------------------ |
| **Claude**      | M0–M3 implementation, adapters, tests, docs                                          |
| **Windows dev** | Signing, installer, updater (starts M0 — long lead time), Windows QA every milestone |
| **macOS dev**   | Notarization, macOS QA, second reviewer                                              |
| **Both**        | Design review at every milestone, direction choice for M4 + M5                       |

---

## Open questions — need a human answer

1. **Windows code-signing eligibility.** Azure Trusted Signing needs a US/Canada entity, or
   an individual there with 3+ years of verifiable business history. If neither of us
   qualifies → cloud EV certificate instead. **Blocks M6, weeks of lead time, resolve during
   M0.**
2. **Product name + domain.** Blocks M5 and M6.
3. **Any commercial intent, ever?** Decides the license, and it's irreversible once outside
   contributors arrive.
4. **What is the final TasteSkill v2 runtime contract?** M4 depends on it.
