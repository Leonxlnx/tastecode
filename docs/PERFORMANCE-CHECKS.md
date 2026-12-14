# Local Electron performance checks

The renderer gate that used to live here (`apps/desktop/scripts/verify-performance.js`) rendered
the classic client's thread, Markdown and highlighting components in a test window and checked
them against [the architecture budgets](./ARCHITECTURE.md). It was removed together with the
classic client: the designer's interface (`apps/ui`) has different components, and its budgets
are to be measured. Git history keeps the old gate.

What remains is the cold-start benchmark of the packaged desktop app, run from the repository
root after building it:

```text
pnpm --filter @harness/desktop benchmark:startup -- <desktop-executable> [runs]
pnpm --filter @harness/desktop benchmark:startup:compare -- <baseline-executable> <candidate-executable> [pairs]
```

It starts the app with isolated data folders, waits for the window to be ready and reports the
shell's startup marks. It has no pass or fail budget for the designer's interface yet (to be
measured). A per-delta benchmark of the new chat view, the guard the old gate gave the streaming
path, is still open.
