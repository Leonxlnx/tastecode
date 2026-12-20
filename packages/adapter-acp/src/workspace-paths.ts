import { lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { ToolCallFields } from './protocol.js'

/**
 * The input keys an agent names the file of an edit under. grok 1.0.62 sends
 * `file_path` (fixtures/stream.jsonl in adapter-grok); the others are the keys
 * the Grok print adapter reads for the same purpose.
 */
const INPUT_PATH_KEYS = ['file_path', 'path', 'target_file'] as const

/** Every file a permission request's tool call names: locations, diffs and input paths. */
export function pathsOfToolCall(call: ToolCallFields): string[] {
  const paths: string[] = []
  for (const location of call.locations ?? []) {
    if (location.path) paths.push(location.path)
  }
  for (const part of call.content ?? []) {
    if (part.type === 'diff' && part.path) paths.push(part.path)
  }
  const input = call.rawInput
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of INPUT_PATH_KEYS) {
      const value = input[key]
      if (typeof value === 'string' && value) paths.push(value)
    }
  }
  return paths
}

/** Whether `target` itself is a link or junction (not what it points to). */
function isLink(target: string): boolean {
  try {
    return lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
  } catch {
    return false
  }
}

/**
 * The real location of a path that may not exist yet: the nearest existing
 * ancestor is resolved through links and junctions, the rest is appended. A
 * link inside the project that points elsewhere must not count as the project.
 * Undefined when the path runs through a link whose target is missing: a write
 * through it creates that target, which may lie outside or in a git directory.
 */
function realLocation(target: string): string | undefined {
  const missing: string[] = []
  let current = target
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...missing)
    } catch {
      if (isLink(current)) return undefined
      const parent = path.dirname(current)
      if (parent === current) return target
      missing.unshift(path.basename(current))
      current = parent
    }
  }
}

/**
 * Whether a path segment names a git directory: `.git` in any case, as Windows also opens it
 * with trailing dots or spaces or a stream suffix (`.git.`, `.git::$INDEX_ALLOCATION`).
 */
function isGitSegment(segment: string): boolean {
  return (
    segment
      .split(':')[0]!
      .replace(/[. ]+$/, '')
      .toLowerCase() === '.git'
  )
}

const inGitDirectory = (relative: string) => relative.split(/[\\/]/).some(isGitSegment)

/**
 * Whether `filePath` (absolute, or relative to the workspace) is a file inside the workspace
 * that an edit may change without a question.
 *
 * Refused: the workspace itself and anything outside it (`..`, another drive or folder, a
 * device or UNC path, a link or junction leading out); anything inside a git directory, at
 * any level and also when reached through a link, because a written `core.fsmonitor`,
 * `core.hooksPath` or hook runs a command at the next git call (TasteCode's own checkpoints
 * included); an existing file with more than one hard link, which may be a file outside;
 * and any path with a `..` segment, because macOS and Linux follow a link before the `..`
 * after it (`docs/../config` with docs -> .git/hooks writes .git/config), while the check
 * below folds `docs/..` away first.
 */
export function insideWorkspace(filePath: string, workspacePath: string): boolean {
  if (!workspacePath || !filePath) return false
  if (/^[\\/]{2}/.test(filePath)) return false
  if (filePath.split(/[\\/]/).includes('..')) return false
  const root = realLocation(path.resolve(workspacePath))
  if (root === undefined) return false
  const lexical = path.relative(path.resolve(workspacePath), path.resolve(workspacePath, filePath))
  const target = realLocation(path.resolve(root, filePath))
  if (target === undefined) return false
  const relative = path.relative(root, target)
  if (
    relative === '' ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    inGitDirectory(relative) ||
    inGitDirectory(lexical) ||
    inGitDirectory(filePath)
  )
    return false
  try {
    return (statSync(target, { throwIfNoEntry: false })?.nlink ?? 1) <= 1
  } catch {
    return false
  }
}

/** Whether a tool call names at least one file and every file it names is inside the workspace. */
export function touchesOnlyWorkspace(call: ToolCallFields, workspacePath: string): boolean {
  const paths = pathsOfToolCall(call)
  return paths.length > 0 && paths.every((filePath) => insideWorkspace(filePath, workspacePath))
}
