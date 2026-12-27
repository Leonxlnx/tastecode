// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../../Settings'
import { setCloseSide } from './closeSide'

vi.mock('../../Tip', () => ({ Tip: () => null }))
// happy-dom animates nothing.
Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as unknown as Animation

const KEY = 'yolren.tabClose'
const marked = () => document.documentElement.dataset['tabClose']

/** The module as a window that starts now has it: what is kept is read as it loads. */
async function start() {
  vi.resetModules()
  const module = await import('./closeSide')
  module.startCloseSide()
  return module
}

afterEach(() => {
  cleanup()
  setCloseSide('right')
  localStorage.clear()
  delete document.documentElement.dataset['tabClose']
})

describe('the side of a tab its close button is on', () => {
  it('is the right until Left is picked in Settings', () => {
    // Its menu opens into the app's frame.
    render(
      <div className="nd">
        <Settings section="general" onClose={() => {}} />
      </div>,
    )
    const row = (side: string) =>
      screen.getByRole('button', { name: `Close button on tabs: ${side}` })
    const pick = (from: string, to: string) => {
      fireEvent.click(row(from))
      fireEvent.click(screen.getByRole('option', { name: to }))
    }
    expect(row('Right')).toBeTruthy()
    expect(marked()).toBeUndefined()

    pick('Right', 'Left')
    expect(row('Left')).toBeTruthy()
    expect(marked()).toBe('left')
    expect(localStorage.getItem(KEY)).toBe('left')

    pick('Left', 'Right')
    expect(marked()).toBeUndefined()
    expect(localStorage.getItem(KEY)).toBe('right')
  })

  it('is on the left from the start of a window that was left so', async () => {
    localStorage.setItem(KEY, 'left')
    await start()
    expect(marked()).toBe('left')
  })

  it('follows a change made in another window', async () => {
    await start()
    localStorage.setItem(KEY, 'left')
    window.dispatchEvent(new StorageEvent('storage', { key: 'yolren.other' }))
    expect(marked()).toBeUndefined()
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    expect(marked()).toBe('left')
  })

  it('takes anything else kept there as the right', async () => {
    localStorage.setItem(KEY, 'middle')
    await start()
    expect(marked()).toBeUndefined()
  })
})
