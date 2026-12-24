// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../../Settings'
import { setCloseSide } from './closeSide'

vi.mock('../../Tip', () => ({ Tip: () => null }))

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
    render(<Settings section="general" onClose={() => {}} />)
    expect(screen.getByRole('radio', { name: 'Right', checked: true })).toBeTruthy()
    expect(marked()).toBeUndefined()

    fireEvent.click(screen.getByRole('radio', { name: 'Left' }))
    expect(screen.getByRole('radio', { name: 'Left', checked: true })).toBeTruthy()
    expect(marked()).toBe('left')
    expect(localStorage.getItem(KEY)).toBe('left')

    fireEvent.click(screen.getByRole('radio', { name: 'Right' }))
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
