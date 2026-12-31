import { opendir, stat } from 'node:fs/promises'
import path from 'node:path'

export const MAX_DROPPED_PROJECT_PATHS = 128
/** A drive that sleeps or a server that is gone can keep a look waiting for a minute. */
const LONGEST_LOOK_MS = 8_000

/** What a dropped thing is; the interface's own `DroppedThing` (packages/host-contracts). */
export type DroppedThing = {
  name: string
  folder?: string
  why?: 'file' | 'missing' | 'unreadable'
}

export type Look = {
  /** Where a Windows shortcut leads, if the file is one that leads somewhere. */
  shortcut?: ((file: string) => string | undefined) | undefined
  longest?: number
}

/** A drive has no name of its own in its path: it is called by its letter, as `D:`. */
const nameOf = (candidate: string) =>
  path.basename(candidate) || candidate.replace(/[\\/]+$/, '') || candidate

function whyNot(error: unknown): 'missing' | 'unreadable' {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable'
}

async function lookAt(candidate: string, look: Look): Promise<DroppedThing> {
  const name = nameOf(candidate)
  // A thing with no path was dragged out of an app, not from the disk: a file is all it can be.
  if (!path.isAbsolute(candidate)) return { name, why: 'file' }
  let folder = candidate
  try {
    let found = await stat(candidate)
    if (!found.isDirectory()) {
      const target = look.shortcut?.(candidate)
      if (!target || !path.isAbsolute(target)) return { name, why: 'file' }
      folder = target
      found = await stat(target)
      if (!found.isDirectory()) return { name, why: 'file' }
    }
    // There, and yet perhaps not to be opened by this person: only opening it tells on Windows.
    await (await opendir(folder)).close()
    return { name: nameOf(folder), folder }
  } catch (error) {
    return { name, why: whyNot(error) }
  }
}

/**
 * What each thing of an operating-system file drop is, in the order it came: a folder, by its
 * path, or why it can't be opened as one. The renderer supplies paths obtained from Electron's
 * webUtils bridge, but the disk is only looked at in the trusted desktop process.
 */
export function droppedThings(
  candidatePaths: readonly string[],
  look: Look = {},
): Promise<DroppedThing[]> {
  return Promise.all(
    candidatePaths.slice(0, MAX_DROPPED_PROJECT_PATHS).map((candidate) => {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<DroppedThing>((resolve) => {
        timer = setTimeout(
          () => resolve({ name: nameOf(candidate), why: 'unreadable' }),
          look.longest ?? LONGEST_LOOK_MS,
        )
      })
      return Promise.race([lookAt(candidate, look), late]).finally(() => clearTimeout(timer))
    }),
  )
}

/** The paths of a drop as the page sent them, or none of them if that isn't what they are. */
export function parseDroppedPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_DROPPED_PROJECT_PATHS) return []
  return value.every((one): one is string => typeof one === 'string' && one.length <= 32_768)
    ? value
    : []
}
