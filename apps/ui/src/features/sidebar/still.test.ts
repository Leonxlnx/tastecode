// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStill, STILL_MS, type Still } from './still'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let still: Still<string>
let shown: string | null
let root: Root
beforeEach(async () => {
  vi.useFakeTimers()
  still = createStill<string>()
  const { useHeld } = still
  const Shows = () => {
    shown = useHeld()
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Shows)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

it('keeps the order as it was before the first change while the pointer is at the list', () => {
  act(() => {
    still.stir()
    still.hold(() => 'first')
    still.hold(() => 'second')
  })
  expect(shown).toBe('first')
})

it('lets go once the pointer has rested, and not while it still moves', () => {
  const moves = vi.fn(() => expect(shown).toBe('first'))
  still.beforeMove(moves)
  act(() => {
    still.stir()
    still.hold(() => 'first')
  })
  act(() => void vi.advanceTimersByTime(STILL_MS - 100))
  act(() => still.stir())
  act(() => void vi.advanceTimersByTime(STILL_MS - 100))
  expect(shown).toBe('first')
  act(() => void vi.advanceTimersByTime(200))
  expect(shown).toBeNull()
  expect(moves).toHaveBeenCalledTimes(1)
})

it('lets go at once when the pointer leaves, and keeps nothing without it', () => {
  act(() => {
    still.stir()
    still.hold(() => 'first')
  })
  act(() => still.leave())
  expect(shown).toBeNull()
  act(() => still.hold(() => 'later'))
  expect(shown).toBeNull()
})

it('keeps for as long as a menu is open, whatever the pointer does', () => {
  act(() => {
    still.keep(true)
    still.hold(() => 'first')
    still.leave()
  })
  act(() => void vi.advanceTimersByTime(STILL_MS * 3))
  expect(shown).toBe('first')
  act(() => still.keep(false))
  expect(shown).toBeNull()
})
