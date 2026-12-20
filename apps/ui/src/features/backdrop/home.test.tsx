// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The animation's own drawing is DitherField's (DitherField.test.tsx): here only which one mounts.
vi.mock('./Backdrop', () => ({ Backdrop: () => <div data-field /> }))
// Transformed while the file is collected, so the first case's timeout does not pay for it.
import './home'

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

async function show() {
  const { HomeBackdrop } = await import('./home')
  await act(async () => root.render(<HomeBackdrop />))
}

describe('the New chat backdrop', () => {
  it('is the still gradient for someone who never set it: no canvas, no animation', async () => {
    await show()
    const layer = page.querySelector('.yl-backdrop--gradient')
    expect(layer).not.toBeNull()
    expect(layer?.getAttribute('aria-hidden')).toBe('true')
    expect(page.querySelector('canvas, [data-field]')).toBeNull()
  })

  it('keeps the animation for whoever chose it, and nothing while it is off', async () => {
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'pattern', amount: 20 }))
    await show()
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0))
    })
    expect(page.querySelector('[data-field]')).not.toBeNull()
    expect(page.querySelector('.yl-backdrop--gradient')).toBeNull()

    act(() => root.unmount())
    root = createRoot(page)
    vi.resetModules()
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'off' }))
    await show()
    expect(page.innerHTML).toBe('')
  })
})
