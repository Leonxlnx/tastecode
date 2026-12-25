// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { RunningMessage } from './running.worker'

const told = vi.hoisted(() => [] as RunningMessage[])
vi.mock('./running.worker?worker&inline', () => ({
  default: class {
    postMessage(message: RunningMessage) {
      told.push(message)
    }
  },
}))
vi.stubGlobal(
  'IntersectionObserver',
  class {
    observe() {}
    unobserve() {}
  },
)
Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {
  value: () => ({}),
})

afterEach(() => vi.restoreAllMocks())

it('tells the marks and the breathing logos when the window is not the one in use', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const away = () => told.filter((one) => one.type === 'away').at(-1)
  const { drawRunning } = await import('./running')
  drawRunning(document.createElement('span'), { kind: 'loop', phase: 0, pace: 1 })
  expect(away()).toEqual({ type: 'away', away: false })
  expect(document.documentElement.hasAttribute('data-away')).toBe(false)

  focus.mockReturnValue(false)
  dispatchEvent(new Event('blur'))
  expect(away()).toEqual({ type: 'away', away: true })
  expect(document.documentElement.hasAttribute('data-away')).toBe(true)

  focus.mockReturnValue(true)
  dispatchEvent(new Event('focus'))
  expect(away()).toEqual({ type: 'away', away: false })
  expect(document.documentElement.hasAttribute('data-away')).toBe(false)
})
