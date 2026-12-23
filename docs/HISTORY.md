# History maintenance

History stays until you remove it. The app does not delete old conversations on a timer.
Close TasteCode and its core server before these commands. An OS-backed database lock
prevents the app and the maintenance tool from opening the same data folder at once.

Build the server from the repository root first:

```text
pnpm --filter @harness/server build
```

Show database size, WAL size, free pages, and task/event counts:

```text
node apps/server/dist/cli.js history stats
```

Export all conversation records to a new file:

```text
node apps/server/dist/cli.js history export --output history.ndjson
```

Preview which tasks you archived before a date. The date starts at midnight in this
computer's time zone. Tasks the app settled by itself, for inactivity or a merged change
request, are not listed. This command does not remove tasks:

```text
node apps/server/dist/cli.js history prune --before 2026-01-01
```

Apply cleanup only after reviewing that list:

```text
node apps/server/dist/cli.js history prune --before 2026-01-01 --archive old-history.ndjson --apply
```

The tool writes and flushes the archive before it deletes any rows. It refuses to overwrite
an existing archive. Tasks that are not archived and tasks with a private checkout remain. A
failed archive write leaves the conversations in the database. The archive contains thread, event,
checkpoint, restore, diff-decision, and design-run records in versioned NDJSON. Version 2
also carries imported provider history (`provider_history`) and the active-membership
records that link events to it (`provider_history_events`), so retired imported turns stay
retired if the archive is ever read back. It is an export for inspection or future import;
there is no automatic import command.

**The archive is not a backup of workspace files.** Save wanted file states as normal Git
commits before removing their task history. Checkpoint refs for retained tasks remain,
including undo states and checkpoints hidden by a restore. Cleanup groups worktrees by
their common Git object directory, removes only this database's unused durable refs, and
clears disposable diff-cache refs. It does not run Git garbage collection or delete worktrees.

Prune also reclaims unused database pages. To reclaim pages without deleting conversations:

```text
node apps/server/dist/cli.js history compact
```

Compact first removes the streamed text fragments of messages and tool output whose completed
record already contains the full text. Conversations read the same afterwards; the output
reports how many fragments it removed as `foldedDeltaEvents`. It also removes the older
versions of a turn's patch (`removedTurnDiffs`) and of a sub-agent's row
(`removedSubagentUpdates`), which the newest version repeats whole; one that a checkpoint
needs stays. The app itself keeps no such older versions, and removes those of an earlier
release in the background. The file gets smaller with compact, or by itself at an app start when
at least 512 MB of it are unused and at most 128 MB are kept. Records imported from a provider's
own history files stay exact. Run `history export` first if you want to keep the raw stream
records.

`HARNESS_DATA_DIR` selects a different data folder. Default locations are listed in
[Architecture](./ARCHITECTURE.md). The `tastecode.db.owner.sqlite` file is a stable lock
file, not a second history database. Leave it in place; a process exit releases its lock.
