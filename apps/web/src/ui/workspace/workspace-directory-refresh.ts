import type { ResultOf } from '@harness/contracts'

type Entry = ResultOf<'workspace.listDirectory'>['entries'][number]

/** One snapshot per refresh. A collapsed ancestor can still have remembered open children. */
export function planDirectoryRefresh(expanded: ReadonlySet<string>) {
  const unrequested = new Set([''])
  const children = new Map<string, string[]>()
  for (let path of expanded) {
    while (!unrequested.has(path)) {
      unrequested.add(path)
      // Workspace protocol paths use / on both platforms. A POSIX name can contain a backslash.
      const slash = path.lastIndexOf('/')
      const parent = slash < 0 ? '' : path.slice(0, slash)
      const siblings = children.get(parent)
      if (siblings) siblings.push(path)
      else children.set(parent, [path])
      path = parent
    }
  }
  unrequested.delete('') // The caller always requests the root first.

  return (directory: string, entries: readonly Entry[]) => {
    const refresh: string[] = []
    const gone = new Set(children.get(directory))
    for (const entry of entries) {
      if (!unrequested.size && !gone.size) break
      if (entry.kind !== 'directory' || entry.restricted) continue
      gone.delete(entry.path)
      if (unrequested.delete(entry.path)) refresh.push(entry.path)
    }
    // Set iteration also visits the descendants appended while walking a missing subtree.
    for (const path of gone) {
      for (const child of children.get(path) ?? []) gone.add(child)
    }
    return { refresh, gone }
  }
}
