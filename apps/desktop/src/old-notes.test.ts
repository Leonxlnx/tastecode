import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearWindowsList, FIRST_MS, namesLeft, NEXT_MS, OldNotes } from './old-notes.js'

const SCRIPT = path.join(import.meta.dirname, '..', 'resources', 'notification-list.ps1')

describe('notifications an earlier run left in Windows’ list', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  function list(...left: string[]) {
    const there = new Set(left)
    const clear = vi.fn(async (names: readonly string[]) => {
      for (const name of names) there.delete(name)
      return [...there]
    })
    return { there, clear, old: new OldNotes(clear) }
  }

  it('go once their chat was seen, and Windows is asked again only for one that has any', async () => {
    const { there, clear, old } = list('a', 'b')
    old.seen('a')
    old.seen('x')
    expect(clear).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith(['a', 'x'])
    expect([...there]).toEqual(['b'])
    old.seen('x')
    old.seen('a')
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    expect(clear).toHaveBeenCalledOnce()
    old.seen('b')
    await vi.advanceTimersByTimeAsync(NEXT_MS)
    expect(clear).toHaveBeenCalledTimes(2)
    expect([...there]).toEqual([])
  })

  it('leaves alone what this run has shown, which has the same name', async () => {
    const { there, clear, old } = list('a', 'b')
    old.seen('a')
    old.posted('a')
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    expect(clear).toHaveBeenCalledExactlyOnceWith([])
    old.seen('a')
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    expect(clear).toHaveBeenCalledOnce()
    expect([...there]).toEqual(['a', 'b'])
  })

  it('one seen while Windows is being asked goes with the next call', async () => {
    const { there, clear, old } = list('a', 'b')
    old.seen('a')
    clear.mockImplementationOnce(async (names) => {
      old.seen('b')
      for (const name of names) there.delete(name)
      return [...there]
    })
    await vi.advanceTimersByTimeAsync(FIRST_MS + NEXT_MS)
    expect(clear.mock.calls).toEqual([[['a']], [['b']]])
  })

  it('a Windows that says nothing is not asked again', async () => {
    const { clear, old } = list('a')
    clear.mockRejectedValue(new Error('no'))
    old.seen('a')
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    old.seen('a')
    await vi.advanceTimersByTimeAsync(FIRST_MS)
    expect(clear).toHaveBeenCalledOnce()
  })
})

describe('the script that asks', () => {
  it('says the names that are left', () => {
    expect(namesLeft('left=0a1b,2c3d\r\n')).toEqual(['0a1b', '2c3d'])
    expect(namesLeft('left=\r\n')).toEqual([])
    expect(namesLeft('Cannot find type')).toEqual([])
  })

  it('ships with the app', () => {
    expect(existsSync(SCRIPT)).toBe(true)
    const { build } = JSON.parse(
      readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    ) as { build: unknown }
    expect(JSON.stringify(build)).toContain('"to":"notification-list.ps1"')
  })

  it.runIf(process.platform === 'win32')(
    'runs, for an app nobody has',
    async () => {
      expect(await clearWindowsList(SCRIPT, 'dev.tastecode.nobody')(['a'])).toEqual([])
    },
    30_000,
  )
})
