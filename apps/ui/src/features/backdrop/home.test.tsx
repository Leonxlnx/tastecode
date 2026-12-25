// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackdropConfig } from './config'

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

const change = async (patch: Partial<BackdropConfig>) => {
  const { setBackdrop } = await import('./config')
  await act(async () => setBackdrop(patch))
}
/** Waits in short acts: what a timer sets reaches the page only when the act around it ends. */
const until = (seen: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 20))
      })
      seen()
    },
    { timeout: 5000 },
  )
const layers = () =>
  [...page.querySelectorAll<HTMLElement>('.yl-backdrop-layer')].map(
    (el) => el.dataset['scene'] ?? el.dataset['kind'],
  )

describe('the New chat backdrop', () => {
  it('is the default picture for someone who never set it: still, at once, no canvas and no field', async () => {
    await show()
    const layer = page.querySelector<HTMLElement>('.yl-backdrop-layer')
    expect(layer?.dataset).toMatchObject({ kind: 'scene', scene: 'dunes', shown: 'true' })
    expect(layer?.getAttribute('aria-hidden')).toBe('true')
    expect(layer?.querySelector('img')?.getAttribute('src')).toContain('dunes')
    expect(page.querySelector('canvas')).toBeNull()
    expect(page.querySelector('[data-field]')).toBeNull()
  })

  it('shows only the chosen picture, in the look of the page', async () => {
    const { setThemeChoice } = await import('../../theme')
    await show()
    await change({ scene: 'clouds' })
    await act(async () => setThemeChoice('dark'))
    await until(() => expect(layers()).toEqual(['clouds']))
    expect([...page.querySelectorAll('img')].map((el) => el.getAttribute('src'))).toEqual([
      expect.stringContaining('clouds-dark'),
    ])
    await act(async () => setThemeChoice('light'))
    await until(() => expect(layers()).toEqual(['clouds']))
    expect(page.querySelector('img')?.getAttribute('src')).toContain('clouds-light')
  })

  it('fades to another background: the old one stands under it until it lies there, then goes', async () => {
    await show()
    await change({ scene: 'horizon' })
    expect(layers()).toEqual(['dunes', 'horizon'])
    expect(page.querySelector<HTMLElement>('[data-scene="dunes"]')?.dataset['leaving']).toBe(
      'under',
    )
    await until(() => expect(layers()).toEqual(['horizon']))
    // Tried one after the other: what was seen stays until the last one lies over it.
    await change({ scene: 'syntax' })
    await change({ scene: 'clouds' })
    expect(layers()).toEqual(['horizon', 'syntax', 'clouds'])
    await until(() => expect(layers()).toEqual(['clouds']))
    // Nothing: the last one fades out by itself.
    await change({ source: 'off' })
    expect(page.querySelector<HTMLElement>('.yl-backdrop-layer')?.dataset['leaving']).toBe('out')
    await until(() => expect(page.innerHTML).toBe(''))
  })

  it('changes nothing about the picture when only a switch moves', async () => {
    await show()
    const img = page.querySelector('img')
    await change({ still: true, behindChats: true })
    expect(page.querySelector('img')).toBe(img)
    expect(layers()).toEqual(['dunes'])
  })

  it('is the icon gradient for whoever chose it: its still picture and one shader canvas, no field', async () => {
    localStorage.setItem('yolren.backdrop', JSON.stringify({ version: 2, source: 'gradient' }))
    await show()
    const layer = page.querySelector('.yl-backdrop--gradient')
    expect(layer).not.toBeNull()
    expect(layer?.getAttribute('aria-hidden')).toBe('true')
    expect(layer?.querySelector('.yl-backdrop__pic')).not.toBeNull()
    expect(page.querySelectorAll('canvas')).toHaveLength(1)
    expect(page.querySelector('[data-field]')).toBeNull()
    expect(layer?.getAttribute('data-look')).toBe('logo')
  })

  it('shows the kept framing, and the default for a look that no longer exists', async () => {
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'gradient', look: 'right' }))
    await show()
    expect(page.querySelector('.yl-backdrop--gradient')?.getAttribute('data-look')).toBe('right')

    act(() => root.unmount())
    root = createRoot(page)
    vi.resetModules()
    localStorage.setItem(
      'yolren.backdrop',
      JSON.stringify({ version: 2, source: 'gradient', look: 'deeper' }),
    )
    await show()
    expect(page.querySelector('.yl-backdrop--gradient')?.getAttribute('data-look')).toBe('logo')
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
