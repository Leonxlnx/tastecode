import path from 'node:path'
import { fileURLToPath } from 'node:url'

// `![alt](destination "title")`, with the destination bare or in angle brackets.
const MARKDOWN_IMAGE = /!\[(?:[^\]\\\n]|\\.)*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/g

/**
 * The files on this computer a reply shows as Markdown images, as absolute
 * paths. Agents show their screenshots this way, by path or `file:` URL.
 */
export function markdownImagePaths(text: string): string[] {
  const paths: string[] = []
  for (const match of text.matchAll(MARKDOWN_IMAGE)) {
    const file = localImagePath(match[1] ?? match[2] ?? '')
    if (file) paths.push(file)
  }
  return paths
}

/**
 * A network or device path rather than a file on one of this computer's drives: two slashes
 * of either kind in front, the device prefix `\??\`, or the automounter's `/net`. A mapped
 * drive has a letter of its own and is not one.
 */
const NETWORK_OR_DEVICE = /^(?:[\\/]{2}|[\\/]\?\?[\\/]|[\\/]net[\\/])/i

/** Tests the path as written and with its `.` and `..` parts resolved, without a look at the disk. */
export function isNetworkOrDevicePath(file: string): boolean {
  return (
    NETWORK_OR_DEVICE.test(file) ||
    NETWORK_OR_DEVICE.test(path.posix.normalize(file.replaceAll('\\', '/')))
  )
}

/** An image source as an absolute path on this computer; nothing for a web or network address. */
export function localImagePath(source: string): string | undefined {
  if (/^file:/i.test(source)) {
    try {
      const file = fileURLToPath(source)
      return isNetworkOrDevicePath(file) ? undefined : file
    } catch {
      return undefined
    }
  }
  let decoded = source
  try {
    decoded = decodeURIComponent(source)
  } catch {
    // A stray % in a real file name: the source is the path as written.
  }
  if (isNetworkOrDevicePath(decoded)) return undefined
  return path.isAbsolute(decoded) ? decoded : undefined
}

/** Whether a chat's reply shows this file as an image, however it spelled the path. */
export function showsImage(text: string, file: string): boolean {
  if (!path.isAbsolute(file) || isNetworkOrDevicePath(file)) return false
  const wanted = path.resolve(file)
  return markdownImagePaths(text).some((shown) => path.resolve(shown) === wanted)
}
