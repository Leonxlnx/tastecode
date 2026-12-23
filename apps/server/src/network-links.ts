import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isNetworkOrDevicePath } from './markdown-images.js'

const WINDOWS = process.platform === 'win32'
/** As many links as macOS and Linux follow in one path, and more than a real one needs. */
const MAX_LINKS = 32

/**
 * Whether a path leads to a place on this computer once its links are followed. It goes part by
 * part and reads where a link points before anything is looked up there, so nothing outside this
 * computer is asked for an answer. Rejects as `lstat` does for a file that does not exist.
 *
 * `opened` is a folder the user opened. How it is reached, over a share or a link to one, was the
 * user's choice, so only what lies below it is checked.
 */
export async function staysOnThisComputer(file: string, opened?: string): Promise<boolean> {
  const own = opened === undefined ? undefined : await openedFolder(opened)
  const leaves = (at: string) =>
    isNetworkOrDevicePath(at) && !(own !== undefined && isWithin(own, path.normalize(at)))
  let way = path.resolve(file)
  // macOS and Linux follow a link before the `..` behind it; Windows drops both by the text.
  if (!WINDOWS && path.isAbsolute(file)) way = file

  for (let links = 0; links <= MAX_LINKS; links += 1) {
    if (leaves(way)) return false
    let at = own !== undefined && isWithin(own, way) ? own : path.parse(way).root
    const parts = way.slice(at.length).split(path.sep)
    let next: string | undefined
    for (const [index, part] of parts.entries()) {
      if (part === '' || part === '.') continue
      if (part === '..') {
        at = path.dirname(at)
        continue
      }
      const folder = at
      at = path.join(folder, part)
      if (leaves(at)) return false
      if (!(await lstat(at)).isSymbolicLink()) continue
      next = [linkedPath(folder, await readlink(at)), ...parts.slice(index + 1)].join(path.sep)
      break
    }
    if (next === undefined) return true
    way = next
  }
  return false
}

/** Where a link in `folder` points, with its `..` parts left in place where links count first. */
function linkedPath(folder: string, target: string): string {
  // `\??\` is how a link to a device spells `\\?\`; it is no folder of the link's own drive.
  if (WINDOWS) return path.resolve(folder, target.replace(/^\\\?\?\\/, '\\\\?\\'))
  if (path.isAbsolute(target)) return target
  return folder.endsWith('/') ? `${folder}${target}` : `${folder}/${target}`
}

/** A folder of the user's own as the paths below it are compared: by its text on Windows. */
async function openedFolder(folder: string): Promise<string> {
  const resolved = path.resolve(folder)
  return WINDOWS ? resolved : realpath(resolved).catch(() => resolved)
}

function isWithin(folder: string, location: string): boolean {
  const fold = (value: string) => (WINDOWS ? value.toLowerCase() : value)
  const inside = folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`
  return fold(`${location}${path.sep}`).startsWith(fold(inside))
}
