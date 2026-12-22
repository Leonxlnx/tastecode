# Code rules

## Cross-platform — non-negotiable

The app runs on Windows, macOS and Linux. These break one of them silently.

- **Line endings:** enforced by `.gitattributes`. Never set `core.autocrlf true`.
- **Paths:** always `node:path`. Never concatenate with `/` or `\`. Never assume a POSIX shell.
- **Scripts:** Node/TypeScript only. **Never a `.sh` file.**
- **Case sensitivity:** Windows and macOS ignore it, Linux does not. Import paths must match
  filenames exactly.
- **Reserved names:** never create files named `con`, `aux`, `nul`, `prn`, `com1`–`com9`,
  `lpt1`–`lpt9`. Windows can't check them out and the repo becomes uncloneable.
- **Path length:** Windows caps at 260 chars. Keep nesting shallow — worktrees plus
  `node_modules` eat the budget fast.
- **Symlinks:** don't commit them. Windows needs Developer Mode or admin.
- If behavior differs between systems, document it **at the code**.

## Style

Match the surrounding code — comment density, naming, idiom. No explanatory comments for
obvious code. No TODOs without an issue link.

## Performance is a correctness property

The budgets in
[ARCHITECTURE.md → Long threads](../docs/ARCHITECTURE.md#long-threads-must-feel-instant)
are acceptance criteria. **A change that regresses one is a broken change.**

## Decisions

Non-obvious decisions go in [ARCHITECTURE.md](../docs/ARCHITECTURE.md) with the rejected
alternatives written down — that's the valuable part. To change one, edit it there and add a
change-log row. Never quietly diverge in code.

## Tests

- **A test waits for a condition, never for the clock.** `vi.waitFor` and the limits in
  `tools/vitest` are long enough for a busy machine; a fixed sleep or a short limit of its own
  fails on somebody else's computer.
- **Tests never start a real agent CLI, open a window or touch the user's data.** Use the
  stand-ins and a temporary folder of the test's own.
- **Test files are type-checked** (`tsconfig.test.json` in each package). A stand-in has the type
  it stands in for, so it fails when that type changes; no `as any`, no `@ts-ignore`.
- While you work, run the files you need: `pnpm test <file>` or `pnpm test:changed`.

## Docs

Durable facts live in `docs/`, rules in `rules/`. Add to the file that covers the topic instead
of creating another; a new top-level doc needs a reason you can say out loud. A dated snapshot
belongs in `docs/handoff/` and is history from the day it is written.

## Working with the agent

- Tasks come from the humans; the agent plans and executes.
- Ambiguity that changes the _shape_ of the work → it asks. Ambiguity that doesn't → it
  decides, proceeds, and flags the assumption in the PR.
- The agent opens draft PRs early so you can redirect before the work is finished.
- **Design review is human.** The agent produces visuals; you decide if they're good.
