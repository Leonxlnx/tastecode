<img src="apps/desktop/assets/tastecode-icon.png" alt="Syntax" width="96" />

# Syntax

[Download Windows](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-win-x64.exe) · [Download macOS](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-mac-arm64.dmg)

> A local desktop workspace for AI coding agents.

**Early beta (`0.6.0`).** Expect bugs, rough edges, and changes as we keep working
on Syntax. Please [report any issues](https://github.com/Leonxlnx/tastecode/issues) you find.

<!-- Screenshot of the 0.6.0 interface goes here: docs/screenshots/syntax-0.6.0.png -->

## What Syntax does

Syntax runs the coding agents you already use in one desktop app. Chats, projects, the
terminal, diffs, and history stay on your machine, and each agent runs under your own account.

Public builds ship with these agents:

- Claude Code
- Codex
- Grok
- Cursor

What you can do with them:

- chats with plan mode, restore to before a message, helpers (sub-agents) on other agents
  or accounts, and a choice of account per chat
- skills (`$`), MCP servers (`@`), Creatify and voice dictation in the chat box
- Git from the app: branches, private checkouts, commit, push, pull requests, checks, and
  comments on diff lines
- a Browser in the right panel that the chat's agent can use, in a session of its own
- computer use on Windows, off until you turn it on in Settings
- usage and limits per agent, model and account, with a note when an account runs out

Agents differ in what they can do. Syntax hides or turns off controls an agent does not
support instead of pretending every agent supports the same features.

## Download

- [Download for Windows x64 (.exe)](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-win-x64.exe)
- [Download for macOS Apple Silicon (.dmg)](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-mac-arm64.dmg)
- [Download for macOS Intel (.dmg)](https://github.com/Leonxlnx/tastecode/releases/download/v0.6.0/TasteCode-0.6.0-mac-x64.dmg)
- [Release notes, checksums, and all versions](https://github.com/Leonxlnx/tastecode/releases)

The installers keep the name `TasteCode` so that installed copies can find and apply
updates. The Windows build is unsigned and may show a SmartScreen warning. The macOS builds
are Developer ID signed and notarized. See [release details](docs/RELEASING.md).

### Updating from 0.5.1

TasteCode 0.5.1 updates on its own: it checks shortly after start and every hour, downloads
in the background, and installs when you quit. You can also use
**Settings > About > Check for updates**, then **Restart to update**. After the update the
app opens as Syntax, with a new interface. Your projects, chats, accounts, and sign-ins are
kept. The new interface is light only for now, and it has no settings yet for font,
colours, or keyboard shortcuts. The [release notes](https://github.com/Leonxlnx/tastecode/releases) list what
is kept and what is not.

## Requirements

- Windows 10/11 x64, or macOS on Apple Silicon or Intel
- at least one supported agent CLI installed and signed in
- Git for project checkpoints and private checkouts
- the GitHub CLI (`gh`), signed in, for pull requests

For local development, install Node 24 LTS and pnpm, then run:

```text
pnpm install
pnpm dev
```

`pnpm dev` starts the local server (`127.0.0.1:4311`), the interface from `apps/ui` (Vite on
`127.0.0.1:5184`) and the desktop shell. The interface in `apps/ui` replaced the previous one
(`apps/web`, deleted) on 2026-12-08. See [the designer's interface](./docs/luneri-ui-import.md).

## Run a host without a desktop

Install Node.js 22.18 or later, npm and Git on the host. Build the installer once with
`pnpm pack:headless` from this checkout. Copy `release/syntax-host.tgz` to the host.
Use a private network and a dedicated account. **Anyone who pairs can run programs as that user.**

```text
npm install -g ./syntax-host.tgz
syntax-host start --allow-control --background --invite
```

In the desktop app, go to **Settings → Devices → Link to a device**. Paste the one-time
code, then choose **New check or agent** under the host's name. See the
[headless host guide](./docs/headless-host.md) for projects, networking and access removal.

## Local-first security model

The local server owns state and orchestration. Agent processes run on your machine,
credentials stay with the agent or the operating-system credential store, and the interface
does not receive raw credentials. See [SECURITY.md](./SECURITY.md) and
[rules/security.md](./rules/security.md).

**Privacy: feedback is sent only when you press Send.** Nothing goes to a server the
Syntax team controls except feedback you choose to send. **Send feedback** (account
menu, command palette or `/feedback`) and **Report** on an error open a dialog that shows
the exact payload before anything leaves your machine. App details (Syntax version, OS,
provider, model and an anonymous install id) and the attached error are included by
default and can be switched off. Attached errors lose file paths, URL query strings and
secret-shaped values; your own text is sent as you typed it, minus secret-shaped values and
your home folder name. Builds without a feedback inbox hide every entry point.

## Documentation

| Document                                           | Purpose                                            |
| -------------------------------------------------- | -------------------------------------------------- |
| [Architecture](./docs/ARCHITECTURE.md)             | System shape and decisions                         |
| [Providers](./docs/PROVIDERS.md)                   | Integration model and provider matrix              |
| [Design Agent](./docs/DESIGN-AGENT.md)             | Design Mode behavior and acceptance criteria       |
| [Designer's interface](./docs/luneri-ui-import.md) | The interface in apps/ui: import, edits, re-import |
| [UI handoff](./docs/UI-HANDOFF.md)                 | The previous interface's invariants (history)      |
| [Roadmap](./docs/ROADMAP.md)                       | Product milestones                                 |
| [Credits](./CREDITS.md)                            | Contributors and project references                |
| [Third-party notices](./THIRD_PARTY_NOTICES.md)    | Dependency and attribution audit                   |
| [Licensing](./docs/LICENSING.md)                   | License status and release obligations             |

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request. Keep changes small,
cross-platform, and covered by the repository checks. Product discussion and bug reports
belong in [GitHub Issues](https://github.com/Leonxlnx/tastecode/issues).

Questions and beta feedback: [hello@tasteskill.dev](mailto:hello@tasteskill.dev), or
**Send feedback** in the app.

## License

Licensed under the [Apache License 2.0](./LICENSE). Third-party components remain under
their respective licenses.
