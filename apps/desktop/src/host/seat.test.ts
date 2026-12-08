import { describe, expect, it, vi } from 'vitest'
import { claudeSeat } from './seat'

describe('claudeSeat', () => {
  it('starts the installed claude with its own default configuration', async () => {
    const tool = { file: 'C:\Users\me\.local\bin\claude.exe', env: {}, shim: false }
    const find = vi.fn(async () => tool)
    const seat = await claudeSeat(find)
    expect(find).toHaveBeenCalledExactlyOnceWith('claude')
    expect(seat).toEqual({ tool, key: 'claude' })
    expect(seat).not.toHaveProperty('dir')
  })

  it('says why when claude is missing, in TasteCode words', async () => {
    const seat = await claudeSeat(async () => null)
    expect(seat).toEqual({ problem: 'Claude Code isn’t installed on this computer.' })
  })
})
