import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { copyRecords, ownField, recordCarrier, writeBeside } from './carried-records.js'

/** A session's saved files in one config folder. */
type SavedFiles = { configDir: string; sessionId: string; transcript?: string }

/** Nobody waits longer than this for files the conversation can go on without. */
const FILES_LIMIT_MS = 15_000
const AT_ONCE = 4
const PLAN_LIMIT_BYTES = 4 * 1024 * 1024

/** What each record says after its message: `cwd`, `sessionId`, `version`, `gitBranch`, `slug`. */
const OWN_FIELDS_BYTES = 4096
const SLUG = Buffer.from('"slug":"')

type PlanNames = { names: Set<string>; observe: (line: Buffer) => void }

/** Collects the names of the plans a session wrote, from its records as they pass by. */
export function planNames(): PlanNames {
  const names = new Set<string>()
  return {
    names,
    observe: (line) => {
      const from = Math.max(0, line.length - OWN_FIELDS_BYTES)
      if (line.subarray(from).lastIndexOf(SLUG) === -1) return
      const at = ownField(line, SLUG)
      const start = at + SLUG.length
      const end = at === -1 ? -1 : line.indexOf('"', start)
      if (end > start) names.add(line.toString('utf8', start, end))
    },
  }
}

/**
 * Copies what Claude Code keeps for a session outside its transcript and reads again by the
 * session's id or plan name (Agent SDK 0.3.296 and Claude Code 2.1.354, from their program text):
 *
 * - `tasks/<session>/`: the task list. Without it TaskList is empty and TaskUpdate finds nothing.
 * - `plans/<slug>.md`: the plan, named by the `slug` on the session's records.
 * - `projects/<project>/<session>/subagents/`: its helpers' own transcripts, which the chat shows
 *   and Claude Code goes on from when it writes to a helper again.
 *
 * Not copied: `tool-results/`, large outputs that the transcript names by their full path, so they
 * are read where they are; `file-history/`, the undo copies of a terminal session, which the SDK's
 * own fork leaves behind too; and everything that belongs to the account rather than the session.
 *
 * A file that is missing or cannot be read is left out and never stops the move. Resolves what
 * takes the copies back.
 */
export async function carrySessionFiles(
  from: SavedFiles,
  to: SavedFiles,
  plans: Iterable<string>,
): Promise<() => Promise<void>> {
  const deadline = performance.now() + FILES_LIMIT_MS
  const tasks = path.join(to.configDir, 'tasks', to.sessionId)
  const own = to.transcript && path.join(path.dirname(to.transcript), to.sessionId)
  const restore: Array<() => Promise<void>> = []
  await carryFolder(path.join(from.configDir, 'tasks', from.sessionId), tasks, deadline, (name) =>
    // The rest is locks.
    name.endsWith('.json') || name === '.highwatermark' ? copyFile : undefined,
  )
  for (const name of plans)
    restore.push(...(await carryPlans(name, from.configDir, to.configDir).catch(() => [])))
  if (from.transcript && own) {
    const carry = recordCarrier(from.sessionId, to.sessionId)
    await carryFolder(
      path.join(path.dirname(from.transcript), from.sessionId, 'subagents'),
      path.join(own, 'subagents'),
      deadline,
      (name) =>
        name.endsWith('.jsonl') ? (source, target) => copyRecords(source, target, carry) : copyFile,
    )
  }
  return async () => {
    // The ids are new, so nothing but this session is in these folders.
    for (const folder of own ? [tasks, own] : [tasks])
      await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
    for (const undo of restore) await undo().catch(() => undefined)
  }
}

type CopyOne = (source: string, target: string) => Promise<void>

/** Copies the regular files `copier` takes, folders within too. Links are never followed. */
async function carryFolder(
  source: string,
  target: string,
  deadline: number,
  copier: (name: string) => CopyOne | undefined,
): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true }).catch(() => [])
  const files = entries.flatMap((entry) => {
    const copy = entry.isFile() ? copier(entry.name) : undefined
    return copy ? [{ name: entry.name, copy }] : []
  })
  if (files.length > 0) {
    const made = await mkdir(target, { recursive: true }).then(
      () => true,
      () => false,
    )
    if (!made) return
  }
  for (let index = 0; index < files.length; index += AT_ONCE) {
    if (performance.now() >= deadline) return
    await Promise.all(
      files
        .slice(index, index + AT_ONCE)
        .map(({ name, copy }) =>
          copy(path.join(source, name), path.join(target, name)).catch(() => undefined),
        ),
    )
  }
  for (const entry of entries)
    if (entry.isDirectory())
      await carryFolder(
        path.join(source, entry.name),
        path.join(target, entry.name),
        deadline,
        copier,
      )
}

/**
 * The plan of this name and its helpers' (`<name>-agent-<id>.md`). The name comes from a
 * transcript, so it only picks among the files that are in the folder and never makes a path.
 */
async function carryPlans(
  name: string,
  from: string,
  to: string,
): Promise<Array<() => Promise<void>>> {
  const files = await readdir(path.join(from, 'plans'))
  const restore: Array<() => Promise<void>> = []
  for (const file of files) {
    if (file !== `${name}.md` && !(file.startsWith(`${name}-agent-`) && file.endsWith('.md')))
      continue
    const undo = await carryPlan(
      path.join(from, 'plans', file),
      path.join(to, 'plans', file),
    ).catch(() => undefined)
    if (undo) restore.push(undo)
  }
  return restore
}

/**
 * A plan keeps its name, so a chat that comes back to an account finds the one it left there.
 * The one written last is the chat's; an older one is put back when the move fails.
 */
async function carryPlan(
  source: string,
  target: string,
): Promise<(() => Promise<void>) | undefined> {
  const plan = await lstat(source)
  if (!plan.isFile() || plan.size > PLAN_LIMIT_BYTES) return undefined
  const held = await stat(target).catch(() => undefined)
  if (held && held.mtimeMs >= plan.mtimeMs) return undefined
  const text = await readFile(source)
  const before = held && (await readFile(target))
  await mkdir(path.dirname(target), { recursive: true })
  await writeBeside(target, (output) => output.appendFile(text))
  await utimes(target, plan.atime, plan.mtime).catch(() => undefined)
  return async () => {
    if (!held || !before) return rm(target, { force: true })
    await writeFile(target, before)
    await utimes(target, held.atime, held.mtime)
  }
}
