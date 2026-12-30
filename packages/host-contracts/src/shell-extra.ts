/**
 * What the window and TasteCode's engine say to each other for the desktop shell's signals:
 * the chats that keep the computer awake, hold an update back or need you (the badge and the
 * system notifications), and the update that waits for running chats.
 *
 * The shell itself is reached through the classic desktop bridge (`window.harness`, wrapped by
 * `apps/ui/src/shell.ts`); these messages are only the parts that need TasteCode's server.
 */

/**
 * What a chat is doing, in the server's sidebar words (`ChatSummary.activity`): starting a
 * turn, working, holding prompts that wait for the next turn, waiting on an approval or a
 * question, or failed. Absent: at rest. Finer than `ChatSummary.state`, which says `running`
 * for the first three and `waiting` for the next two, because each signal counts differently:
 * an approval keeps an update waiting but not the computer awake, and prompts that only wait
 * do neither.
 */
export type ChatActivity = 'starting' | 'working' | 'queued' | 'approval' | 'input' | 'failed'

/** The server's answer to `system.updateCheck`: this checkout against GitHub's default branch. */
export type SourceCheck = {
  localCommit?: string
  remote?: { sha: string; message: string; date: string }
  upToDate?: boolean
  error?: string
}

/** Window → engine. */
export type ShellClientMessage =
  /** How many chats the server runs a turn in (or is starting one in), read afresh. */
  | { type: 'shell.running'; id: string }
  /** Ends every running turn, as each chat's own Stop would; queued prompts stay. */
  | { type: 'shell.stop'; id: string }
  /** Compares the running checkout with GitHub (for a build without the app updater). */
  | { type: 'shell.source'; id: string }

/** Engine → window. */
export type ShellHostMessage =
  /** Answers `shell.running`; no count when the server couldn't say. `goOn`: chats an update
      ends go on by themselves after it ("Continue after a restart" is on). */
  | { type: 'shell.runningCount'; id: string; count?: number; goOn?: boolean }
  /** Answers `shell.stop`, once every turn was asked to stop (or it took too long). */
  | { type: 'shell.stopped'; id: string }
  /** Answers `shell.source`. */
  | { type: 'shell.sourceChecked'; id: string; check: SourceCheck }
