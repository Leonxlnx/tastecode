import type { DomainEvent } from '@harness/contracts'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileKey } from './checkpoint.js'
import { canonicalCheckoutRoot } from './checkout-access.js'

/**
 * Which files a restore puts back: only the ones the chat changed itself.
 *
 * A checkpoint is a snapshot of the whole folder, but other chats, the user,
 * an editor or a generator may have changed files in it since. Going back to
 * before a message must not take their work with it. What the chat changed is
 * what its agent said it wrote, the files its turn cards show: its file
 * changes and its turn diffs, and those of the sub-agents it started.
 */

/**
 * The checkpoint a failed restore leaves: the folder as it was before, which
 * goes back whole.
 */
export const RECOVERY_CHECKPOINT_LABEL = 'Recovery: original files before failed restore'

/** The events that say which files a chat changed. */
export type WriteEvent = Extract<
  DomainEvent,
  { type: 'item.started' | 'item.completed' | 'diff.updated' }
>

/**
 * The paths a chat's agent wrote, as it named them (absolute, or relative to
 * its folder or its checkout), oldest event first.
 *
 * A file change that failed (refused, or the edit did not apply) wrote
 * nothing. A turn whose changes were undone since (its diff now empty) wrote
 * nothing either.
 */
export function writtenPaths(events: readonly WriteEvent[]): string[] {
  const items = new Map<string, { turnId: string; failed: boolean; paths: string[] }>()
  const diffs = new Map<string, string>()
  for (const event of events) {
    if (event.type === 'diff.updated') {
      diffs.set(event.turnId, event.diff)
      continue
    }
    const { item } = event
    if (item.type !== 'file_change') continue
    const paths = [
      ...(item.path ? [item.path] : []),
      // Codex reports several files in one change: the first as its path, all in its text.
      ...(item.text?.startsWith('diff --git ') ? pathsInPatch(item.text) : []),
    ]
    const known = items.get(item.id)
    items.set(item.id, {
      turnId: item.turnId,
      failed: item.status === 'failed',
      paths: [...(known?.paths ?? []), ...paths],
    })
  }
  const undone = new Set([...diffs].filter(([, diff]) => diff === '').map(([turn]) => turn))
  const out = new Set<string>()
  for (const item of items.values()) {
    if (item.failed || undone.has(item.turnId)) continue
    for (const file of item.paths) out.add(file)
  }
  for (const diff of diffs.values()) for (const file of pathsInPatch(diff)) out.add(file)
  return [...out]
}

/**
 * The files a unified diff names, old and new names of a rename both. Lines
 * inside a hunk are skipped by its line counts, so a removed line that reads
 * `-- x` is not taken for a file header.
 */
export function pathsInPatch(patch: string): string[] {
  const out = new Set<string>()
  let oldLeft = 0
  let newLeft = 0
  let headerFiles: string[] = []
  let sawFileLines = false
  const endFile = () => {
    // Only a `diff --git` line names a binary, mode-only or empty file.
    if (!sawFileLines) for (const file of headerFiles) out.add(file)
    headerFiles = []
    sawFileLines = false
  }
  for (const line of patch.split('\n').map((one) => one.replace(/\r$/, ''))) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue
      if (line.startsWith('-')) oldLeft -= 1
      else if (line.startsWith('+')) newLeft -= 1
      else {
        oldLeft -= 1
        newLeft -= 1
      }
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1])
      newLeft = hunk[2] === undefined ? 1 : Number(hunk[2])
      continue
    }
    if (line.startsWith('diff --git ')) {
      endFile()
      headerFiles = gitHeaderPaths(line.slice('diff --git '.length))
      continue
    }
    const named = /^(?:--- |\+\+\+ |rename from |rename to |copy from |copy to )(.*)$/.exec(line)
    if (!named) continue
    const prefixed = line.startsWith('--- ') || line.startsWith('+++ ')
    const file = unquote(named[1]!.replace(/\t.*$/, ''))
    if (file === '/dev/null') {
      sawFileLines = true
      continue
    }
    out.add(prefixed ? withoutSide(file) : file)
    sawFileLines = true
  }
  endFile()
  return [...out]
}

/** Both names of `a/x b/y`, when they can be told apart: the same name, or quoted. */
function gitHeaderPaths(rest: string): string[] {
  const quoted = /^("(?:\\.|[^"\\])*"|\S+) ("(?:\\.|[^"\\])*"|\S+)$/.exec(rest)
  if (quoted && (rest.startsWith('"') || rest.endsWith('"')))
    return [withoutSide(unquote(quoted[1]!)), withoutSide(unquote(quoted[2]!))]
  // `a/<name> b/<name>`: a name with spaces splits only at its middle.
  const length = (rest.length - 5) / 2
  if (!Number.isInteger(length) || length <= 0) return []
  const before = rest.slice(2, 2 + length)
  const after = rest.slice(length + 5)
  return rest.startsWith('a/') && rest.slice(length + 2, length + 5) === ' b/' && before === after
    ? [before]
    : []
}

/** The file a patch's `--- ` or `+++ ` line names; undefined for none (/dev/null). */
export function patchedFile(named: string): string | undefined {
  const file = unquote(named.replace(/\t.*$/, ''))
  return file === '/dev/null' ? undefined : withoutSide(file)
}

function withoutSide(file: string): string {
  return /^[ab]\//.test(file) ? file.slice(2) : file
}

/** The C escapes git writes in a quoted name, besides octal bytes. */
const ESCAPED = new Map([
  ['n', 10],
  ['t', 9],
  ['r', 13],
  ['a', 7],
  ['b', 8],
  ['f', 12],
  ['v', 11],
])

/** A name git quoted: C escapes, octal bytes of UTF-8. */
function unquote(file: string): string {
  if (!(file.startsWith('"') && file.endsWith('"') && file.length >= 2)) return file
  const bytes: number[] = []
  for (const match of file.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/gsu)) {
    const [, escape, plain] = match
    if (plain !== undefined) bytes.push(...Buffer.from(plain, 'utf8'))
    else if (/^[0-7]{3}$/.test(escape!)) bytes.push(Number.parseInt(escape!, 8))
    else {
      const code = ESCAPED.get(escape!)
      bytes.push(...(code === undefined ? Buffer.from(escape!, 'utf8') : [code]))
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/**
 * `paths` as git names them in the checkout `folder` belongs to: relative to
 * its root, with `/`. A relative path may be relative to the folder or to the
 * checkout, so both readings are kept; one that is not a file changed since is
 * never used. Paths outside the folder are left out.
 */
export function checkoutFiles(folder: string, paths: readonly string[]): string[] {
  const root = canonicalCheckoutRoot(folder)
  const resolvedFolder = path.resolve(folder)
  let realFolder = resolvedFolder
  try {
    realFolder = realpathSync(folder)
  } catch {
    // A folder that is gone holds nothing to restore; its paths stay as given.
  }
  const folderInRoot = path.relative(root, realFolder)
  const scope = fileKey(folderInRoot)
  const inScope = (relative: string) =>
    relative !== '' &&
    !path.isAbsolute(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    (scope === '' ||
      fileKey(relative) === scope ||
      fileKey(relative).startsWith(`${scope}${path.sep}`))
  const out = new Set<string>()
  for (const file of paths) {
    const named = file.trim()
    if (!named) continue
    const candidates = path.isAbsolute(named)
      ? [
          path.relative(root, named),
          path.join(folderInRoot, path.relative(resolvedFolder, named)),
          path.join(folderInRoot, path.relative(realFolder, named)),
        ]
      : [path.join(folderInRoot, named), path.normalize(named)]
    for (const relative of candidates) {
      if (inScope(relative)) out.add(relative.split(path.sep).join('/'))
    }
  }
  return [...out]
}

/** `files` (as git names them) that are among `own`. */
export function ownOnly(files: readonly string[], own: readonly string[]): string[] {
  const keys = new Set(own.map(fileKey))
  return files.filter((file) => keys.has(fileKey(file)))
}
