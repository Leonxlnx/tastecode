// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowGlass } from '@yolren/contracts'
import { contrastOf, laid, type Rgb } from '../backdrop/veil'

vi.mock('../../host', () => ({ host: { available: false, send: () => {}, on: () => () => {} } }))

const root = document.documentElement
const sheet = () => document.getElementById('yl-glass')?.textContent ?? ''
const kept = () => localStorage.getItem('yolren.glass.sheet')
let heard: (glass: WindowGlass) => void
const set = vi.fn()

/** A shell whose window is as `state` says; `undefined` is one from before the glass. */
async function fresh(state: WindowGlass | undefined, hash = '') {
  vi.resetModules()
  location.hash = hash
  let now = state
  vi.stubGlobal('yolren', {
    platform: 'win32',
    glass: state && {
      state: async () => now,
      set: async (on: boolean) => {
        set(on, root.dataset['glass'])
        return (now = { ...now!, on })
      },
      onChange: (listener: typeof heard) => (heard = listener),
    },
  })
  const store = await import('./store')
  store.startGlass()
  await new Promise((done) => setTimeout(done))
  return store
}
beforeEach(() => {
  localStorage.clear()
  set.mockReset()
  document.getElementById('yl-glass')?.remove()
  delete root.dataset['glass']
})
afterEach(() => {
  location.hash = ''
  vi.unstubAllGlobals()
})

describe('a window of glass', () => {
  it('is not there until somebody takes it', async () => {
    const { glassNow } = await fresh({ on: false, can: 'yes' })
    expect(glassNow()).toEqual({ on: false, can: 'yes' })
    expect([root.dataset['glass'], sheet(), kept()]).toEqual([undefined, '', null])
  })

  it('lets the page be seen through only once the window is, and closes it before the window', async () => {
    const { setGlass } = await fresh({ on: false, can: 'yes' })
    await setGlass(true)
    expect(set).toHaveBeenLastCalledWith(true, undefined)
    expect(root.dataset['glass']).toBe('')
    expect(kept()).toBe(sheet())
    const closing = setGlass(false)
    expect(root.dataset['glass']).toBe('leaving')
    expect(set).toHaveBeenCalledTimes(1)
    await closing
    expect(set).toHaveBeenLastCalledWith(false, 'leaving')
    expect([root.dataset['glass'], sheet(), kept()]).toEqual([undefined, '', null])
  })

  it('changes the window only when the closed page is on the screen, or nothing is drawn', async () => {
    const { setGlass } = await fresh({ on: true, can: 'yes' })
    const frames: (() => void)[] = []
    const draw = async () => {
      for (const one of frames.splice(0)) one()
      await new Promise((done) => setTimeout(done))
    }
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
    const page = document.createElement('div')
    page.className = 'nd'
    let finish!: () => void
    const finished = new Promise<void>((done) => (finish = done))
    page.getAnimations = () => [{ finished } as unknown as Animation]
    document.body.append(page)
    const closing = setGlass(false)
    await draw()
    // Longer than the ground takes where nothing holds it up (styles/features/glass.css, 220 ms).
    await new Promise((done) => setTimeout(done, 400))
    await draw()
    expect([root.dataset['glass'], set.mock.calls.length]).toEqual(['leaving', 0])
    finish()
    await draw()
    await draw()
    expect(set).not.toHaveBeenCalled()
    await draw()
    await closing
    expect(set).toHaveBeenLastCalledWith(false, 'leaving')

    // A window that is hidden meanwhile gets no frames.
    await setGlass(true)
    await setGlass(false)
    expect(set).toHaveBeenLastCalledWith(false, 'leaving')
    page.remove()
  })

  it('ends on the last of two quick choices', async () => {
    const { setGlass, glassNow } = await fresh({ on: true, can: 'yes' })
    const first = setGlass(false)
    await setGlass(true)
    await first
    expect([glassNow().on, root.dataset['glass'], set.mock.calls.length]).toEqual([true, '', 1])
  })

  it('goes plain with the system’s transparency and comes back with it', async () => {
    const { glassNow } = await fresh({ on: true, can: 'yes' })
    expect(root.dataset['glass']).toBe('')
    heard({ on: true, can: 'off' })
    expect([glassNow().can, root.dataset['glass'], kept()]).toEqual(['off', undefined, null])
    heard({ on: true, can: 'yes' })
    expect(root.dataset['glass']).toBe('')
  })

  it('is never there where the system or the shell has none, nor in the other windows', async () => {
    await fresh({ on: true, can: 'no' })
    expect(root.dataset['glass']).toBeUndefined()
    expect((await fresh(undefined)).glassNow().can).toBe('no')
    await fresh({ on: true, can: 'yes' }, '#side-chat')
    expect(root.dataset['glass']).toBeUndefined()
  })

  it('is on the page before any of the interface runs, where this shell has it', async () => {
    await fresh({ on: true, can: 'yes' })
    const text = sheet()
    const script = readFileSync(
      path.join(import.meta.dirname, '../../../public/theme-start.js'),
      'utf8',
    )
    const again = () => {
      document.getElementById('yl-glass')?.remove()
      delete root.dataset['glass']
      new Function(script)()
      return [sheet(), root.dataset['glass']]
    }
    expect(again()).toEqual([text, ''])
    location.hash = '#setup'
    expect(again()).toEqual(['', undefined])
    location.hash = ''
    delete root.dataset['setup']
    vi.stubGlobal('yolren', undefined)
    expect(again()).toEqual(['', undefined])
  })

  it('keeps the quietest words readable over white and over black, with the app’s looks and a theme', async () => {
    const { glassOf } = await fresh({ on: true, can: 'yes' })
    const papers = {
      dark: [
        undefined,
        { ground: [30, 30, 46], page: [36, 36, 54], text: [205, 214, 244], soft: [166, 173, 200] },
      ],
      light: [
        undefined,
        {
          ground: [238, 232, 213],
          page: [253, 246, 227],
          text: [60, 76, 82],
          soft: [88, 110, 117],
        },
      ],
    } as const
    const numbers = (colour: string) => colour.match(/[\d.]+/g)!.map(Number)
    for (const look of ['dark', 'light'] as const)
      for (const paper of papers[look]) {
        const { ground, faint } = glassOf(look, paper)
        const [r, g, b, share] = numbers(ground)
        for (const behind of [0, 255]) {
          const under = laid([r!, g!, b!], share!, [behind, behind, behind])
          expect(contrastOf(numbers(faint) as unknown as Rgb, under)).toBeGreaterThanOrEqual(4.5)
        }
        // And it is glass: a good part of what is behind the window is seen.
        if (!paper) expect(share).toBeLessThanOrEqual(0.75)
      }
  })
})
