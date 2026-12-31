// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
})
afterEach(() => vi.restoreAllMocks())

it('the popped out window says which side chat it shows while it is in front', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const { showsInWindow, sideInWindow } = await import('./shown')
  const gone = showsInWindow('a')
  expect(sideInWindow('a')).toBe(false)
  focus.mockReturnValue(true)
  window.dispatchEvent(new Event('focus'))
  expect(sideInWindow('a')).toBe(true)
  expect(sideInWindow('b')).toBe(false)
  window.dispatchEvent(new Event('blur'))
  expect(sideInWindow('a')).toBe(false)
  window.dispatchEvent(new Event('focus'))
  gone()
  expect(sideInWindow('a')).toBe(false)
})

it('a word left by a window that was cut off is gone at the next start', async () => {
  localStorage.setItem('yolren.sidechat.front', 'a')
  const { sideInWindow } = await import('./shown')
  expect(sideInWindow('a')).toBe(false)
})

it('the main window hears of the one that comes to the front there', async () => {
  const { onSideShown } = await import('./shown')
  const heard = vi.fn()
  onSideShown(heard)
  const say = (newValue: string | null) =>
    window.dispatchEvent(new StorageEvent('storage', { key: 'yolren.sidechat.front', newValue }))
  say('a')
  say(null)
  expect(heard).toHaveBeenCalledExactlyOnceWith('a')
})
