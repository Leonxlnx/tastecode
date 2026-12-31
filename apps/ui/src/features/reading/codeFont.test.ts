// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const token = (name: string) => document.documentElement.style.getPropertyValue(name)
const fresh = async () => {
  vi.resetModules()
  return import('./codeFont')
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('style')
})

describe('the font of code', () => {
  it('goes over the theme’s everywhere code is, and is there at the next start', async () => {
    const { codeFont, setCodeFont } = await fresh()
    expect([codeFont(), token('--font-mono')]).toEqual(['', ''])
    setCodeFont('JetBrains Mono')
    expect(token('--font-mono')).toMatch(/JetBrains Mono.*monospace/)
    expect(token('--th-code-font')).toBe(token('--font-mono'))
    document.documentElement.removeAttribute('style')
    expect((await fresh()).codeFont()).toBe('JetBrains Mono')
    expect(token('--font-mono')).toMatch(/JetBrains Mono/)
  })

  it('gives the theme’s back', async () => {
    const { codeFont, setCodeFont } = await fresh()
    setCodeFont('JetBrains Mono')
    setCodeFont('')
    expect([codeFont(), token('--font-mono'), localStorage.length]).toEqual(['', '', 0])
  })

  it('takes nothing that is no font’s name', async () => {
    localStorage.setItem('yolren.code.font', 'x"; } body { display: none')
    const { codeFont, setCodeFont } = await fresh()
    expect(codeFont()).toBe('')
    setCodeFont('a; b')
    expect([codeFont(), token('--font-mono')]).toEqual(['', ''])
  })
})
