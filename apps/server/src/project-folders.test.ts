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
})
