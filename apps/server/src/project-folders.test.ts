import { mkdtempSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectFolderWatch } from './project-folders.js'

const made: string[] = []
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('project folder watch', () => {
  it('finds a folder renamed away and back, and tells only when the set changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'project-folders-'))
    made.push(root)
    const here = join(root, 'here')
    const away = join(root, 'away')
    mkdirSync(here)
    const onChange = vi.fn()
    const watch = createProjectFolderWatch({
      folders: () => [{ path: 'p', folder: here }],
      onChange,
    })

    await watch.check()
    expect(watch.missing().size).toBe(0)
    expect(onChange).not.toHaveBeenCalled()

    renameSync(here, away)
    await watch.check()
    expect([...watch.missing()]).toEqual(['p'])
    expect(onChange).toHaveBeenCalledTimes(1)
    const goneSet = watch.missing()
    await watch.check()
    // Unchanged: the same set, no new announcement.
    expect(watch.missing()).toBe(goneSet)
    expect(onChange).toHaveBeenCalledTimes(1)

    renameSync(away, here)
    await watch.check()
    expect(watch.missing().size).toBe(0)
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('asks the given check about each folder and lists the ones not there', async () => {
    const onChange = vi.fn()
    const watch = createProjectFolderWatch({
      folders: () => [
        { path: 'a', folder: 'A' },
        { path: 'b', folder: 'B' },
      ],
      onChange,
      exists: async (folder) => folder === 'B',
    })
    await watch.check()
    expect([...watch.missing()]).toEqual(['a'])
  })

  it('never runs two looks at once', async () => {
    let calls = 0
    const watch = createProjectFolderWatch({
      folders: () => [{ path: 'a', folder: 'A' }],
      onChange: () => {},
      exists: async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 10))
        return true
      },
    })
    await Promise.all([watch.check(), watch.check(), watch.check()])
    expect(calls).toBe(1)
  })

  it('never stats two folders at once, and goes on past one that never answers', async () => {
    let inFlight = 0
    let most = 0
    const asked: string[] = []
    const watch = createProjectFolderWatch({
      folders: () => [
        { path: 'share', folder: 'S' },
        { path: 'a', folder: 'A' },
        { path: 'b', folder: 'B' },
      ],
      onChange: () => {},
      waitMs: 20,
      exists: async (folder) => {
        asked.push(folder)
        // An unreachable network share: its stat never returns.
        if (folder === 'S') return new Promise<boolean>(() => {})
        inFlight += 1
        most = Math.max(most, inFlight)
        // Not after a timer: on a busy computer the watch's own limit can end before it.
        await Promise.resolve()
        inFlight -= 1
        return folder !== 'B'
      },
    })
    await watch.check()
    expect(most).toBe(1)
    expect([...watch.missing()]).toEqual(['b'])
    // The next look skips the share while its stat still hangs, and keeps its last answer.
    await watch.check()
    expect(asked.filter((one) => one === 'S')).toHaveLength(1)
    expect(asked.filter((one) => one === 'A')).toHaveLength(2)
    expect(watch.folderMissing('S')).toBe(false)
    expect(watch.folderMissing('B')).toBe(true)
  })

  it('leaves at most two stats hanging, whatever the number of unreachable folders', async () => {
    const asked: string[] = []
    const watch = createProjectFolderWatch({
      folders: () => ['1', '2', '3', '4', '5'].map((name) => ({ path: name, folder: name })),
      onChange: () => {},
      waitMs: 10,
      exists: (folder) => {
        asked.push(folder)
        return new Promise<boolean>(() => {})
      },
    })
    await watch.check()
    await watch.check()
    expect(asked).toEqual(['1', '2'])
  })
})
