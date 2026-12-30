<a href="https://github.com/sponsors/Leonxlnx"><img align="right" src=".github/sponsor.svg" alt="Sponsor Leon Lin on GitHub" /></a>

<img src="apps/desktop/assets/tastecode-icon.png" alt="Syntax" width="96" />

# Syntax

[Download Windows](https://github.com/Leonxlnx/tastecode/releases/download/v0.5.1/TasteCode-0.5.1-win-x64.exe) · [Download macOS](https://github.com/Leonxlnx/tastecode/releases/download/v0.5.1/TasteCode-0.5.1-mac-arm64.dmg)

> A local desktop workspace for AI coding agents, with Design Mode built in.

**Early beta (`0.5.1`).** Expect bugs, rough edges, and changes as we keep working
on Syntax. Please [report any issues](https://github.com/Leonxlnx/tastecode/issues) you find.

## What Syntax does

Syntax puts multiple coding agents in one desktop app while keeping orchestration,
project state, terminal access, diffs, checkpoints, and history local to your machine.

The public beta ships with:

- Codex
- Claude Code
- Grok
- provider-aware models, permissions, and session controls
- project and session search, rename, and pinning
- terminal, browser preview, attachments, git context, and readable diffs
- Design Mode for inspecting and editing web interfaces

Provider capabilities differ. Syntax hides or degrades unavailable controls instead of
pretending every provider supports the same features.

## Download

- [Download for Windows x64 (.exe)](https://github.com/Leonxlnx/tastecode/releases/download/v0.5.1/TasteCode-0.5.1-win-x64.exe)
- [Download for macOS Apple Silicon (.dmg)](https://github.com/Leonxlnx/tastecode/releases/download/v0.5.1/TasteCode-0.5.1-mac-arm64.dmg)
- [Release notes, checksums, and all versions](https://github.com/Leonxlnx/tastecode/releases)

The Windows beta is unsigned and may show a SmartScreen warning. The macOS beta is
Developer ID signed and notarized. Beta 7 and Beta 9 users can update through
**Settings > About > Check for updates**, then **Restart to update**. Beta 6 and earlier
users who missed the Beta 7 bridge need the current installer above.
See [release details](docs/RELEASING.md).

## Requirements

- Windows 10/11 x64 or macOS on Apple Silicon
- at least one supported provider CLI installed and signed in
- Git for project checkpoints and worktree features

For local development, install Node 24 LTS and pnpm, then run:

```text
pnpm install
pnpm dev
```

`pnpm dev` starts the local server (`127.0.0.1:4311`), the interface from `apps/ui` (Vite on
`127.0.0.1:5184`) and the desktop shell. On `dev` the interface is the designer's new one, which
replaced the previous interface (`apps/web`, deleted) on 2026-12-08; the published beta above still
has the previous one. See [the designer's interface](./docs/luneri-ui-import.md).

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

The local server owns state and orchestration. Provider processes run on your machine,
credentials stay with the provider or operating-system credential store, and the renderer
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

Questions and beta feedback: [hello@tasteskill.dev](mailto:hello@tasteskill.dev).

## License

Licensed under the [Apache License 2.0](./LICENSE). Third-party components remain under
their respective licenses.
