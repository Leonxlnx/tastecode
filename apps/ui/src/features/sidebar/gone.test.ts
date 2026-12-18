import { describe, expect, it } from 'vitest'
import { goneFolders, setGoneFolders } from './gone'

describe('the gone project folders', () => {
  it('names the gone ones, keeps the same set while they stay, and clears one that is back', () => {
    setGoneFolders([{ path: 'E:/a', gone: true }, { path: 'E:/b' }])
    const first = goneFolders()
    expect([...first]).toEqual(['E:/a'])
    setGoneFolders([{ path: 'E:/b' }, { path: 'E:/a', gone: true }])
    expect(goneFolders()).toBe(first)
    setGoneFolders([{ path: 'E:/a' }, { path: 'E:/b' }])
    expect(goneFolders().size).toBe(0)
    setGoneFolders(null)
    expect(goneFolders().size).toBe(0)
  })
})
