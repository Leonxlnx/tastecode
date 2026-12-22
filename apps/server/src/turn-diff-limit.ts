/**
 * The longest patch of one turn a chat keeps. Every window gets it, and it stays in the chat's
 * log; a generated file or a vendored folder can make one too large to send at all.
 */
export const MAX_TURN_DIFF_CHARS = 4 * 1024 * 1024

/**
 * A patch within that limit: whole files are left out, the largest first, so the rest can still
 * be shown and undone.
 */
export function limitTurnDiff(diff: string, limit = MAX_TURN_DIFF_CHARS): string {
  if (diff.length <= limit) return diff
  // Inside a file every line starts with a space, a sign or a backslash.
  const files = diff.split(/^(?=diff --git )/m)
  const largestFirst = [...files.keys()].sort((a, b) => files[b]!.length - files[a]!.length)
  const left = new Set<number>()
  let length = diff.length
  for (const index of largestFirst) {
    if (length <= limit) break
    left.add(index)
    length -= files[index]!.length
  }
  return files.filter((_, index) => !left.has(index)).join('')
}
