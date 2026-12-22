# Roadmap

Planned 2026-07-28. Every feature from [FEATURES.md](./FEATURES.md) lands in one of these.
Order matters; dates do not. What is open today is in GitHub's issues and pull requests and in
[dashboard.html](./dashboard.html); what the interface has, feature by feature, in
[feature-inventory.html](./feature-inventory.html).

**Rule: every milestone ends with something we actually use ourselves.**

| Milestone                     | State                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| M0 Skeleton                   | Done                                                                                            |
| M1 The thread                 | Done                                                                                            |
| M2 Many agents, many sessions | Done                                                                                            |
| M3 Review & control           | Done                                                                                            |
| M4 Design agent               | Changed: Creatify in the prompt bar; the server's workflow is gone                              |
| M5 Visual pass                | On `dev`: the designer's interface, light and dark                                              |
| M6 Ship                       | Public beta out; Windows is not signed yet                                                      |
| M7 Open source                | Public under Apache-2.0; the launch itself is the owner's call                                  |
| M8 Phone                      | iPhone app on `dev`; off unless the server runs with `HARNESS_PHONE_ACCESS=1`, as in `pnpm dev` |

M0 to M3 were built in the classic client (`apps/web`). On `dev` the interface is the designer's
since 2026-12-08 (`apps/ui`, see [luneri-ui-import.md](./luneri-ui-import.md)), on the same
server, adapters and store. `main` and `nightly` keep the classic client until `dev` is promoted.

---

### M0 — Skeleton

Monorepo, CI on Windows and macOS, hardened Electron shell, wire protocol, core server, the first
adapter (Codex app-server) and real browser sign-in.
→ _A real agent turn streams into a window._

### M1 — The thread

Streaming markdown, syntax highlighting, all item types, turn navigation, in-thread search,
interrupt, steer, approval cards, plans, diffs and token spend.
→ _We prefer it to the terminal for reading agent output._

### M2 — Many agents, many sessions

Claude Code and ACP adapters, SQLite-owned projects and event logs, worktrees, checkpoints,
provider discovery, usage. Money is shown only when the provider reports a cost.
→ _Three agents on three worktrees in one repo, no confusion._

The other engines followed (Cursor, OpenCode, Antigravity, Pi); see
[PROVIDERS.md](./PROVIDERS.md) for each one's state. Own API connections were removed on
2026-10-20: a user's own key runs through OpenCode's sign-in.

### M3 — Review & control

Diff review with per-hunk accept and reject, permission modes, a real terminal, MCP servers,
Agent Skills, cross-session search, queued prompts.
→ _We let an agent run autonomously and feel fine about it._

### M4 — Design agent

Since 2026-11-22 the prompt bar has Creatify: the agent applies the bundled creative skill that
fits (TasteSkill, Cinetic, Cook) in an ordinary turn. The server's multi-phase Design workflow is
removed; `packages/design-agent` and its reference library stay for a later feature.
→ _It builds our own landing page. If it can't, it isn't done._

### M5 — Visual pass

Every screen in one design system, empty, loading and error states, both themes, keybindings,
command palette, brand and icon. The product's name is in `product.json`.
→ _A screenshot is convincing with no explanation._

### M6 — Ship

Installers and auto-update for Windows and macOS (signed and notarized on macOS), crash
reporting, clean-machine install test, landing page. Open: Windows code signing.
→ _Clean Windows machine → first agent response in under five minutes._

### M7 — Open source

Licence, security policy, contribution guide and dependency licence audit are in place. Launch:
GitHub release → Show HN → Reddit → X.
→ _Never announce into an empty repo._

### M8 — Phone

An iPhone app (Expo and UIKit) paired to the desktop over an end-to-end encrypted link on the
local network or a tailnet: chats, approvals, questions, queue, photos, folders and change
review. Open: push notifications, a TestFlight build, Android.
→ _Approve a change from your phone while the agent keeps working at your desk._

---

## Open questions — need a human answer

1. **Windows code-signing eligibility.** Azure Trusted Signing needs a US or Canadian entity, or
   an individual there with three or more years of verifiable business history. If nobody
   qualifies: a cloud EV certificate. Weeks of lead time.
2. **Domain** for the new product name.
3. **What is the final TasteSkill v2 runtime contract?** M4 depends on it.
