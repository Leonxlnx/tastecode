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
}) {
  const exists = options.exists ?? folderExists
  let missing: ReadonlySet<string> = new Set()
  let looking: Promise<void> | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  async function lookOnce(): Promise<void> {
    const folders = options.folders()
    const found = await Promise.all(
      folders.map(async ({ path, folder }) => ((await exists(folder)) ? undefined : path)),
    )
    const next = new Set(found.filter((path): path is string => path !== undefined))
    if (next.size === missing.size && [...next].every((path) => missing.has(path))) return
    missing = next
    options.onChange()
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

/** Only "not there" counts as missing: a folder we may not read is still somewhere. */
async function folderExists(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}
