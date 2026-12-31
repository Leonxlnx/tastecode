import { expect, it, vi } from 'vitest'
import { WindowFront } from './window-front.js'

it('is in front with the focus and an unlocked screen, and says only what changed', () => {
  const is = { gone: false, visible: true, minimized: false, focused: true }
  const tell = vi.fn<(front: boolean) => void>()
  const front = new WindowFront(
    () => ({
      isDestroyed: () => is.gone,
      isVisible: () => is.visible,
      isMinimized: () => is.minimized,
      isFocused: () => is.focused,
    }),
    tell,
  )
  front.changed()
  front.changed()
  expect(tell.mock.calls).toEqual([[true]])
  // Locked, it stays the focused window, but nobody sees it.
  front.setLocked(true)
  expect(front.now).toBe(false)
  front.setLocked(false)
  is.focused = false
  front.changed()
  expect(tell.mock.calls).toEqual([[true], [false], [true], [false]])
  // A page that loads anew hears it again.
  front.pageLoaded()
  expect(tell).toHaveBeenCalledTimes(5)
  is.focused = true
  is.minimized = true
  expect(front.now).toBe(false)
  is.minimized = false
  is.gone = true
  expect(front.now).toBe(false)
})
