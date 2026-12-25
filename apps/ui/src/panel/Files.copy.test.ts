// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

const clipboard = vi.hoisted(() => ({ ok: true, written: [] as string[] }))
vi.mock('../clipboard', () => ({
  copyText: (text: string) =>
    clipboard.ok
      ? (clipboard.written.push(text), Promise.resolve())
      : Promise.reject(new Error('Document is not focused.')),
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

const { copyPath } = await import('./Files')

describe('Files › Copy path', () => {
  it('copies and says so when the clipboard takes it', async () => {
    clipboard.ok = true
    const say = vi.fn()
    await copyPath('E:/work/app/src/main.ts', say)
    expect(clipboard.written).toEqual(['E:/work/app/src/main.ts'])
    expect(say).toHaveBeenCalledWith('Path copied.')
  })

  it('says so when the clipboard refuses, instead of nothing', async () => {
    clipboard.ok = false
    const say = vi.fn()
    await copyPath('src/main.ts', say)
    expect(say).toHaveBeenCalledWith('Couldn’t copy the path.')
  })
})
