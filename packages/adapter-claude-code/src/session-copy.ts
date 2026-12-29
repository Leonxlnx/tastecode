import { realpathSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { copyRecords, recordCarrier } from './carried-records.js'
import { findClaudeSessionFile } from './history.js'
import { carrySessionFiles, planNames } from './session-files.js'

/** Claude Code 2.1.306 shortens a longer folder name with a hash of its own. */
const PROJECT_FOLDER_LENGTH = 200

/**
 * The folder under `projects` where Claude Code saves the sessions of a
 * working directory: its real path, every character but a letter or digit
 * made "-". Undefined for a name long enough to be shortened.
 */
export function claudeProjectFolder(cwd: string): string | undefined {
  let real = path.resolve(cwd)
  try {
    real = realpathSync(real)
  } catch {
    // Claude Code names a folder that is gone by the path it was given.
  }
  if (process.platform === 'darwin') real = real.normalize('NFC')
  const name = real.replace(/[^a-zA-Z0-9]/g, '-')
  return name.length <= PROJECT_FOLDER_LENGTH ? name : undefined
}

/** How long a move waits for Claude Code to save the end of the conversation. */
export const CLAUDE_SAVE_WAIT_MS = 10_000
const LOOK_AGAIN_MS = 200

export type ClaudeSessionTarget = { configDir: string; sessionId: string; cwd: string }

export type ClaudeCopyOptions = {
  /** The `uuid` of a record the copy has to hold, as `ClaudeCodeAdapter.savedThrough` names it. */
  through?: string | undefined
  /** How long to wait for that record. */
  waitMs?: number | undefined
}

/**
 * Writes a saved session into a config folder as a new session for `to.cwd`,
 * as `claude --resume <id> --fork-session --session-id <new>` does: the same
 * records, each naming the new session. Claude Code 2.1.306 writes its fork
 * only with the first prompt, so a session forked that way and stopped before
 * then resumes empty; this copy exists at once. `from` and `to.configDir` may
 * be the same folder, or two accounts' folders. The answers it copies are
 * marked, because their usage counts where they were given.
 *
 * Claude Code writes a transcript a little after it says that a turn ended, on
 * a busy computer seconds after: with `through`, the copy waits for that record
 * and rejects when it does not come.
 *
 * Resolves the copy's path, or undefined when `from` holds no transcript of
 * the session.
 */
export async function copyClaudeSession(
  sessionId: string,
  from: string,
  to: ClaudeSessionTarget,
  { through, waitMs = CLAUDE_SAVE_WAIT_MS }: ClaudeCopyOptions = {},
  /** Sees every record as it is saved in `from`. */
  visit?: (line: Buffer) => void,
): Promise<string | undefined> {
  const deadline = performance.now() + waitMs
  let source = await findClaudeSessionFile(sessionId, { configDir: from })
  while (!source && through !== undefined && performance.now() < deadline) {
    await delay(LOOK_AGAIN_MS)
    source = await findClaudeSessionFile(sessionId, { configDir: from })
  }
  if (!source) return undefined
  const project = claudeProjectFolder(to.cwd)
  if (project === undefined) throw new Error('The working folder path is too long to carry on.')
  const folder = path.join(path.resolve(to.configDir), 'projects', project)
  const target = path.join(folder, `${to.sessionId}.jsonl`)
  await mkdir(folder, { recursive: true })
  const carry = recordCarrier(sessionId, to.sessionId)
  await copyRecords(
    source,
    target,
    (line) => {
      visit?.(line)
      return carry(line)
    },
    through === undefined ? undefined : { uuid: through, deadline },
  )
  return target
}

/**
 * Copies a saved session as `copyClaudeSession` does, and with it what Claude Code keeps
 * beside the transcript and reads by the session (see `carrySessionFiles`). `remove` takes
 * all of it back, for a copy that could not be opened: Claude Code would list one that no chat
 * runs on among its sessions.
 */
export async function carryClaudeSession(
  sessionId: string,
  from: string,
  to: ClaudeSessionTarget,
  options: ClaudeCopyOptions = {},
): Promise<{ remove: () => Promise<void> } | undefined> {
  const plans = planNames()
  const copy = await copyClaudeSession(sessionId, from, to, options, plans.observe)
  if (!copy) return undefined
  const source = await findClaudeSessionFile(sessionId, { configDir: from })
  const removeFiles = await carrySessionFiles(
    { configDir: path.resolve(from), sessionId, ...(source ? { transcript: source } : {}) },
    { configDir: path.resolve(to.configDir), sessionId: to.sessionId, transcript: copy },
    plans.names,
  )
  return {
    remove: async () => {
      await rm(copy, { force: true }).catch(() => undefined)
      await removeFiles()
    },
  }
}
