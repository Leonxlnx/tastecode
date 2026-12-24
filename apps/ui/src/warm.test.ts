// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { warmShaders } from './warm'

describe('warmShaders', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  it('lays out ↵ while its sheet is up, hidden, so the first menu showing it needs no font lookup', () => {
    vi.useFakeTimers()
    const nd = document.createElement('div')
    nd.className = 'nd'
    document.body.append(nd)
    warmShaders()
    vi.advanceTimersByTime(600)

    const keys = [...nd.querySelectorAll<HTMLElement>('[data-warm] .yl-dd__key')]
    expect(keys.map((key) => key.textContent)).toEqual(['⌘', '↵'])
    expect(keys[1]!.style.visibility).toBe('hidden')
    expect(keys[1]!.style.position).toBe('absolute')

    vi.advanceTimersByTime(1600)
    expect(nd.querySelector('[data-warm]')).toBeNull()
  })
})
