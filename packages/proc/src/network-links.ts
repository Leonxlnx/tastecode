import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'

/**
 * Whether a file that an answer, a tool, a repository or a web page names is on this computer.
 *
 * Only looking a file up on another computer (`stat`, `realpath`, `existsSync`) makes the system
 * contact it and sign in there with the user's account. So every place that turns such a name
 * into a file access asks here first. What the user chose, dropped or opened may lie anywhere.
 */

const WINDOWS = process.platform === 'win32'

/** Two slashes of either kind (a network or device path), `\??\` (the raw form), `/net/host`. */
const NETWORK_OR_DEVICE = /^(?:[\\/]{2}|[\\/]\?\?[\\/]|[\\/]net[\\/])/i

/** Whether a path names another computer or a device, by its text alone. */
export function isNetworkOrDevicePath(file: string): boolean {
  return (
    NETWORK_OR_DEVICE.test(file) ||
    // Also where the system ends up on the way there: `/usr/../net/host` is `/net/host`.
    NETWORK_OR_DEVICE.test(path.posix.normalize(file.replaceAll('\\', '/')))
  )
}

/** The computer a network path names, in small letters; nothing for any other path. */
function hostOf(file: string): string | undefined {
  const plain = file.replaceAll('\\', '/').toLowerCase()
  const named = /^\/(?:[/?][?.]\/unc\/+|\/+|net\/+)([^/]+)/.exec(plain)?.[1]
  return named === '?' || named === '.' ? undefined : named
}

/** As many as Linux follows; a circle ends here. */
const MAX_LINKS = 40

type Question = { of: 'link' | 'realpath'; at: string }
/** Where a link points or the real path; false for what is no link, nothing for what is missing. */
type Answer = string | false | undefined

/** What was looked at already, for one list of many files, and what is being looked at. */
export type LookedAt = Map<string, Promise<Answer>>

/**
 * Whether opening `file` stays on this computer. Its path is followed part by part, and where a
 * link leads is looked at before anything there is touched. Every link counts, also a junction
 * and one in a parent folder. A missing file stays: looking for it contacts nobody.
 *
 * `opened` is a folder the user opened. How it is reached, and what lies in it, is the user's
 * choice, also a whole project on a network share or a mapped drive: there, only links to
 * another computer than the project's own lead away.
 *
 * With `looked`, each part of the paths of one list of files is looked at once, also when many of
 * them are asked about at the same time.
 *
 * Rejects as `lstat` does when a part of the path cannot be read.
 */
export async function staysOnThisComputer(
  file: string,
  opened?: string,
  looked?: LookedAt,
): Promise<boolean> {
  const way = follow(file, opened)
  let step = way.next()
  while (!step.done) {
    const { of, at } = step.value
    if (of === 'realpath') {
      step = way.next(await realpath(at).catch(() => undefined))
      continue
    }
    let look = looked?.get(at)
    if (!look) looked?.set(at, (look = linkAt(at)))
    step = way.next(await look)
  }
  return step.value
}

async function linkAt(at: string): Promise<Answer> {
  try {
    return (await lstat(at)).isSymbolicLink() && (await readlink(at))
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** The same for code that cannot wait. */
export function staysOnThisComputerSync(file: string, opened?: string): boolean {
  const way = follow(file, opened)
  let step = way.next()
  while (!step.done) {
    const { of, at } = step.value
    let answer: Answer
    try {
      if (of === 'realpath') answer = realpathSync.native(at)
      else answer = lstatSync(at).isSymbolicLink() && readlinkSync(at)
    } catch (error) {
      if (of === 'link' && !isMissing(error)) throw error
    }
    step = way.next(answer)
  }
  return step.value
}

/**
 * `existsSync` for such a file: whether it is there on this computer. One behind a link to
 * another computer is not, and like `existsSync` this never fails.
 */
export function existsOnThisComputer(file: string, opened?: string): boolean {
  try {
    return staysOnThisComputerSync(file, opened) && existsSync(file)
  } catch {
    return false
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function* follow(file: string, opened: string | undefined): Generator<Question, boolean, Answer> {
  const own = opened ? path.resolve(opened) : undefined
  let realOwn: string | undefined
  let ownHosts: Set<string | undefined> | undefined
  function* leaves(at: string): Generator<Question, boolean, Answer> {
    if (!isNetworkOrDevicePath(at)) return false
    if (own === undefined) return true
    if (isWithin(own, at)) return false
    const host = hostOf(at)
    if (host === undefined) return true
    if (!ownHosts) {
      // A mapped drive or a link of the user's own shows its computer only in its real path.
      realOwn ??= (yield { of: 'realpath', at: own }) || own
      ownHosts = new Set([hostOf(own), hostOf(realOwn)])
    }
    return !ownHosts.has(host)
  }

  if (yield* leaves(file)) return false
  // Windows takes `x\..` out of a path by its text; other systems follow the link x before it.
  let absolute = WINDOWS || !path.isAbsolute(file) ? path.resolve(file) : file
  for (let links = 0; links <= MAX_LINKS; links += 1) {
    if (yield* leaves(absolute)) return false
    let at = own !== undefined && isWithin(own, absolute) ? own : path.parse(absolute).root
    let parts = absolute.slice(at.length).split(path.sep)
    let next: string | undefined
    while (next === undefined) {
      const part = parts.shift()
      if (part === undefined) return true
      if (part === '' || part === '.') continue
      if (part === '..') {
        // Above the opened folder comes the folder it really lies in.
        if (at === own) {
          realOwn ??= (yield { of: 'realpath', at: own }) || own
          at = realOwn
        }
        at = path.dirname(at)
        continue
      }
      const here = path.join(at, part)
      if (yield* leaves(here)) return false
      const target = yield { of: 'link', at: here }
      if (target === undefined) return true
      if (target === false) at = here
      else if (path.isAbsolute(target)) {
        // `\shots` is a folder of this drive on Windows; two slashes or `\??\` lead away from it.
        const full =
          WINDOWS && !/^[\\/](?:[\\/]|\?\?)/.test(target) ? path.resolve(at, target) : target
        if (yield* leaves(full)) return false
        const rest = [full, ...parts].join(path.sep)
        // A share in its long form, on the project's own computer: any other was refused.
        next = WINDOWS ? path.resolve(rest.replace(/^\\[\\?]\?\\UNC\\/i, '\\\\')) : rest
      } else {
        links += 1
        if (links > MAX_LINKS) return false
        parts = [...(WINDOWS ? path.normalize(target) : target).split(path.sep), ...parts]
      }
    }
    absolute = next
  }
  return false
}

/** `location` is `folder` or lies in it, by the text of both; `location` may hold `..` parts. */
function isWithin(folder: string, location: string): boolean {
  const fold = (value: string) => (WINDOWS ? value.toLowerCase() : value)
  const root = folder.endsWith(path.sep) ? folder : folder + path.sep
  return fold(location) === fold(folder) || fold(location).startsWith(fold(root))
}
