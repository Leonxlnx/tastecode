import type { ResultOf } from '@harness/contracts'
import { describe, expect, it, vi } from 'vitest'
import { planDirectoryRefresh } from './workspace-directory-refresh.js'

type Entry = ResultOf<'workspace.listDirectory'>['entries'][number]
type Reconcile = ReturnType<typeof planDirectoryRefresh>
type Prepare = typeof planDirectoryRefresh

// The pre-index implementation from WorkspaceFiles at 0cdc43b54.
function legacyPlan(expanded: ReadonlySet<string>): Reconcile {
  const open = new Set([''])
  for (const directory of expanded)
    for (let end = directory.length; end > 0; end = directory.lastIndexOf('/', end - 1))
      open.add(directory.slice(0, end))
  return (directory, entries) => {
    const folders = new Set<string>()
    for (const entry of entries)
      if (entry.kind === 'directory' && !entry.restricted) folders.add(entry.path)
    const prefix = directory ? `${directory}/` : ''
    const gone = new Set<string>()
    for (const path of open) {
      if (path === directory || !path.startsWith(prefix)) continue
      const end = path.indexOf('/', prefix.length)
      if (!folders.has(end < 0 ? path : path.slice(0, end))) gone.add(path)
    }
    return { gone, refresh: [...folders].filter((path) => open.has(path)) }
  }
}

function folder(path: string): Entry {
  return {
    name: path.split('/').at(-1)!,
    path,
    kind: 'directory',
    restricted: false,
    size: 0,
    modifiedAt: 0,
  }
}

function listingTree(paths: string[]) {
  const tree = new Map<string, Entry[]>([['', []]])
  for (const path of paths) {
    const slash = path.lastIndexOf('/')
    tree.get(slash < 0 ? '' : path.slice(0, slash))!.push(folder(path))
    tree.set(path, [])
  }
  return tree
}

// Drive the same requests and out-of-order replies through each planner. Keep cached listings
// for closed folders too: a missing implicit ancestor must evict those just as the UI does.
function replay(prepare: Prepare, seed: number) {
  const paths = ['src', 'src/deep', 'src/deep/lib', 'src/tmp', 'src-old', 'Src', 'a\\b', 'a\\b/c']
  const tree = listingTree(paths)
  const expanded = new Set([''])
  const cache = new Map<string, Entry[]>()
  const versions = new Map<string, number>()
  const pending: { path: string; version: number; entries: Entry[]; reconcile?: Reconcile }[] = []
  const trace: unknown[] = []
  const requests: string[] = []
  function next(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * limit)
  }
  function list(path: string, reconcile?: Reconcile) {
    const version = (versions.get(path) ?? 0) + 1
    versions.set(path, version)
    requests.push(path)
    pending.push({ path, version, entries: tree.get(path) ?? [], ...(reconcile && { reconcile }) })
  }
  function reply(index: number, failed = false) {
    const { path, version, entries, reconcile } = pending.splice(index, 1)[0]!
    if (failed || version !== versions.get(path)) return
    cache.set(path, entries)
    if (!reconcile) return
    const { refresh, gone } = reconcile(path, entries)
    for (const removed of gone) {
      expanded.delete(removed)
      cache.delete(removed)
    }
    for (const child of refresh) list(child, reconcile)
  }
  function record() {
    trace.push({ expanded: [...expanded], cache: [...cache], requests: requests.splice(0) })
  }
  for (const path of paths) {
    expanded.add(path)
    list(path)
    reply(0)
  }
  for (let step = 0; step < 72; step++) {
    const path = paths[next(paths.length)]!
    switch (next(6)) {
      case 0:
        if (!expanded.delete(path)) {
          expanded.add(path)
          list(path)
        }
        break
      case 1: {
        const child = folder('src/deep')
        const replacement = [
          [],
          [folder('src/moved')],
          [{ ...child, kind: 'file' as const }],
          [{ ...child, restricted: true }],
          [child],
        ]
        tree.set('src', [folder('src/tmp'), ...replacement[next(replacement.length)]!])
        break
      }
      case 2:
      case 3:
        list('', prepare(expanded))
        break
      default:
        if (pending.length) reply(next(pending.length), next(8) === 0)
    }
    record()
  }
  while (pending.length) {
    reply(next(pending.length))
    record()
  }
  return trace
}

describe('workspace directory refresh', () => {
  it('matches the original expanded state, cached listings and request order after every event', () => {
    for (let seed = 1; seed <= 64; seed++)
      expect(replay(planDirectoryRefresh, seed), `seed ${seed}`).toEqual(replay(legacyPlan, seed))
  })

  it('requests a directory only once when a listing repeats an eligible entry', () => {
    const reconcile = planDirectoryRefresh(new Set(['src/deep', 'src-old']))
    const src = folder('src')
    expect(
      reconcile('', [{ ...src, restricted: true }, folder('src-old'), src, src]).refresh,
    ).toEqual(['src-old', 'src'])
    expect(reconcile('src', [folder('src/deep'), folder('src/deep')]).refresh).toEqual(['src/deep'])
    expect(reconcile('src-old', [folder('src/deep')]).refresh).toEqual([])
  })

  it('compares mixed separators with the same literal path keys as the original refresh', () => {
    const raw = 'src\\deep'
    const inner = `${raw}/inner`
    const expanded = new Set(['', 'src', raw, inner])
    const original = legacyPlan(expanded)
    const indexed = planDirectoryRefresh(expanded)
    const replies: [string, Entry[]][] = [
      ['', [folder('src')]],
      ['src', [folder(raw)]],
      [raw, [folder(inner)]],
      [inner, []],
    ]
    for (const [directory, entries] of replies) {
      const before = original(directory, entries)
      const after = indexed(directory, entries)
      expect(after.refresh).toEqual(before.refresh)
      expect(after.gone).toEqual(before.gone)
    }
  })
})

function measure(prepare: Prepare, expanded: Set<string>, tree: Map<string, Entry[]>) {
  let keyChecks = 0
  class CountedSet<T> extends Set<T> {
    override has(key: T) {
      keyChecks++
      return super.has(key)
    }
    override delete(key: T) {
      keyChecks++
      return super.delete(key)
    }
  }
  class CountedMap<K, V> extends Map<K, V> {
    override get(key: K) {
      keyChecks++
      return super.get(key)
    }
  }
  // Only the synchronous planner is instrumented. The input tree and expanded set are native.
  const prefix = vi.spyOn(String.prototype, 'startsWith')
  const boundary = vi.spyOn(String.prototype, 'indexOf')
  const parent = vi.spyOn(String.prototype, 'lastIndexOf')
  vi.stubGlobal('Set', CountedSet)
  vi.stubGlobal('Map', CountedMap)
  try {
    prefix.mockClear()
    boundary.mockClear()
    parent.mockClear()
    const reconcile = prepare(expanded)
    const requests = ['']
    const removed: string[] = []
    for (const directory of requests) {
      const { refresh, gone } = reconcile(directory, tree.get(directory)!)
      for (const path of gone) removed.push(path)
      for (const child of refresh) requests.push(child)
    }
    const prefixChecks = prefix.mock.calls.length
    const parentChecks = parent.mock.calls.length
    const checks = keyChecks + prefixChecks + parentChecks + boundary.mock.calls.length
    return { requests, removed, prefixChecks, parentChecks, checks }
  } finally {
    vi.unstubAllGlobals()
    prefix.mockRestore()
    boundary.mockRestore()
    parent.mockRestore()
  }
}

it.each(['wide', 'deep'])('bounds path checks and listing requests on a %s tree', (shape) => {
  const paths: string[] = []
  for (let i = 1; i < 100; i++) {
    const previous = paths.at(-1)
    paths.push(shape === 'deep' && previous ? `${previous}/d` : `d${i}`)
  }
  const expanded = new Set(['', ...paths])
  const tree = listingTree(paths)
  const before = measure(legacyPlan, expanded, tree)
  const after = measure(planDirectoryRefresh, expanded, tree)
  expect(before.prefixChecks).toBe(9900)
  expect(before.parentChecks).toBe(shape === 'deep' ? 4950 : 99)
  expect(before.checks).toBe(shape === 'deep' ? 24849 : 10296)
  expect(after.prefixChecks).toBe(0)
  expect(after.parentChecks).toBe(99)
  expect(after.checks).toBeLessThanOrEqual(7 * expanded.size)
  expect(after.requests).toEqual(before.requests)
  expect(after.requests).toEqual([...expanded])
})

it('visits only the missing branches when many collapsed parents lose their descendants', () => {
  const parents = Array.from({ length: 50 }, (_, index) => `parent-${index}`)
  const paths = parents.flatMap((parent) => [parent, `${parent}/lost`, `${parent}/lost/deep`])
  const expanded = new Set(['', ...parents.map((parent) => `${parent}/lost/deep`)])
  const tree = listingTree(paths)
  for (const parent of parents) tree.set(parent, [])
  const before = measure(legacyPlan, expanded, tree)
  const after = measure(planDirectoryRefresh, expanded, tree)
  expect(before.prefixChecks).toBe(7650)
  expect(after.parentChecks).toBe(paths.length)
  expect(after.checks).toBeLessThanOrEqual(7 * (paths.length + 1))
  expect(after.requests).toEqual(['', ...parents])
  expect(after.requests).toEqual(before.requests)
  expect(after.removed.sort()).toEqual(before.removed.sort())
  expect(after.removed).toHaveLength(100)
})
