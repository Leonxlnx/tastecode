import { stat } from 'node:fs/promises'

/** How often the project folders are looked at: a folder renamed away shows within this. */
export const PROJECT_FOLDER_CHECK_MS = 5_000

/**
 * Which project folders are missing (moved, renamed or deleted), looked at from time to time
 * off every request path, so `projects.list` can say so before a chat is sent there. One
 * stat per project per look, never two looks at once. `missing()` keeps returning the same
 * set until a folder goes or comes back, so a list projected from it stays cached.
 */
export function createProjectFolderWatch(options: {
  /** The project folders to look at, resolved (no `~`), each with the path the list names it by. */
  folders: () => readonly { path: string; folder: string }[]
  /** Told after a look that changed the set. */
  onChange: () => void
  intervalMs?: number
  /** Whether a folder is there; a folder that can't be read for another reason counts as there. */
  exists?: (folder: string) => Promise<boolean>
  /** How long a look waits for one folder before it leaves that stat running and goes on. */
  waitMs?: number
}) {
  const exists = options.exists ?? folderExists
  const waitMs = options.waitMs ?? options.intervalMs ?? PROJECT_FOLDER_CHECK_MS
  let missing: ReadonlySet<string> = new Set()
  /** The last answer for each folder (resolved): true when it was not there. */
  const gone = new Map<string, boolean>()
  /** Folders whose stat has not returned yet (an unreachable network share can take minutes). */
  const pending = new Set<string>()
  let looking: Promise<void> | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  function settle(): void {
    const next = new Set(
      options
        .folders()
        .filter(({ folder }) => gone.get(folder) === true)
        .map(({ path }) => path),
    )
    if (next.size === missing.size && [...next].every((path) => missing.has(path))) return
    missing = next
    options.onChange()
  }

  // One folder after another, so the watch never takes more than a couple of Node's four file
  // threads: a folder that doesn't answer in time keeps its last answer and is skipped until its
  // stat returns, and a look stops starting new ones while MAX_PENDING of them still hang.
  async function lookOnce(): Promise<void> {
    for (const { folder } of options.folders()) {
      if (pending.has(folder)) continue
      if (pending.size >= MAX_PENDING) break
      pending.add(folder)
      const answer = exists(folder).then(
        (there) => {
          pending.delete(folder)
          gone.set(folder, !there)
          return true
        },
        () => {
          pending.delete(folder)
          return true
        },
      )
      let wait: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<false>((resolve) => {
        wait = setTimeout(() => resolve(false), waitMs)
        wait.unref?.()
      })
      const answered = await Promise.race([answer, late])
      clearTimeout(wait)
      // A late answer still counts when it comes.
      if (!answered) void answer.then(settle)
    }
    settle()
  }

  /** Looks now (or joins a look under way). */
  function check(): Promise<void> {
    looking ??= lookOnce()
      .catch(() => undefined)
      .finally(() => {
        looking = undefined
      })
    return looking
  }

  return {
    missing: (): ReadonlySet<string> => missing,
    /** The last answer for a resolved folder, never a new stat: false until a look found it gone. */
    folderMissing: (folder: string): boolean => gone.get(folder) === true,
    check,
    start(): void {
      if (timer) return
      // The first look waits a round too: a start is busy enough, and every folder is
      // taken as there until then, as the list said before this watch.
      timer = setInterval(() => void check(), options.intervalMs ?? PROJECT_FOLDER_CHECK_MS)
      timer.unref?.()
    },
    stop(): void {
      if (timer) clearInterval(timer)
      timer = undefined
    },
  }
}

/** Stats left running at once before a look stops starting new ones (Node has four file threads). */
const MAX_PENDING = 2

/** Only "not there" counts as missing: a folder we may not read is still somewhere. */
async function folderExists(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}
