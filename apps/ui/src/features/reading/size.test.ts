// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const root = document.documentElement
beforeEach(() => {
  localStorage.clear()
  delete root.dataset['read']
  vi.resetModules()
})

describe('how large a chat is read', () => {
  it('is on the page from the start, and kept', async () => {
    const first = await import('./size')
    expect(root.dataset['read']).toBeUndefined()
    first.setReadSize('large')
    expect(root.dataset['read']).toBe('large')
    delete root.dataset['read']
    vi.resetModules()
    await import('./size')
    expect(root.dataset['read']).toBe('large')
  })

  it('goes back to the size the app comes with', async () => {
    const { setReadSize } = await import('./size')
    setReadSize('small')
    setReadSize('medium')
    expect(root.dataset['read']).toBeUndefined()
    expect(localStorage.getItem('yolren.chat.text')).toBe('medium')
  })
})
