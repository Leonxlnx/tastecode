// @vitest-environment happy-dom
import type { Theme } from '@harness/contracts'
import { readTheme } from '@harness/themes'
import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const line = vi.hoisted(() => ({
  sent: [] as unknown[],
  listeners: new Set<(message: never) => void>(),
}))
vi.mock('../../host', () => ({
  host: {
    engine: true,
    send: (message: unknown) => line.sent.push(message),
    on: (listener: (message: never) => void) => {
      line.listeners.add(listener)
      return () => line.listeners.delete(listener)
    },
  },
  request: vi.fn(),
}))

const written = (id: string, source: object | string, version = '1'): Theme =>
  readTheme(
    {
      id,
      file: 'theme.json',
      source: typeof source === 'string' ? source : JSON.stringify(source),
      programs: {},
      pictures: [],
      problems: [],
    },
    version,
  )
const night = { name: 'Night', look: 'dark', base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }
const both = {
  name: 'Both',
  look: 'both',
  dark: { base: '#1a1016', text: '#f0dfe8', accent: '#e58fb8' },
  light: { base: '#fdf6f9', text: '#2b1822', accent: '#a13a6c' },
}

const say = (list: Theme[]) => {
  const message: HostMessage = {
    type: 'themes.state',
    themes: { known: true, available: true, list },
  }
  for (const listener of line.listeners) listener(message as never)
}
const sheet = () => document.getElementById('yl-theme')?.textContent ?? ''
const grounds = vi.fn()

/** The app as it starts: the look first, then the theme (main.tsx). */
async function open() {
  vi.resetModules()
  line.listeners.clear()
  line.sent = []
  const look = await import('../../theme')
  look.startTheme()
  const store = await import('./store')
  store.startThemes()
  return { ...store, ...look }
}

beforeEach(() => {
  localStorage.clear()
  document.getElementById('yl-theme')?.remove()
  grounds.mockClear()
  Object.assign(window, { yolren: { grounds, theme: async () => true } })
  localStorage.setItem('yolren.theme', 'dark')
})

describe('with the app’s own look', () => {
  it('asks for nothing, puts nothing on the page and keeps nothing', async () => {
    const app = await open()
    expect(line.sent).toEqual([])
    expect(document.getElementById('yl-theme')).toBeNull()
    expect(Object.keys(localStorage)).toEqual(['yolren.theme'])
    expect(app.themesView().current.dark.id).toBe('syntax')
    expect(app.paintKey()).toBe('dark')
    expect(app.terminalPaint('dark')).toBeUndefined()
  })
})

describe('choosing a theme', () => {
  it('uses it for the looks it has, and tells the window its ground', async () => {
    const app = await open()
    const chosen = app.chooseTheme('night')
    say([written('night', night)])
    expect(await chosen).toEqual({ follow: 'dark', dark: 'night', light: 'syntax' })
    expect(sheet()).toContain(":root[data-theme='dark']")
    expect(sheet()).not.toContain(":root[data-theme='light']")
    expect(app.themesView().current.dark.name).toBe('Night')
    expect(app.themesView().current.light.id).toBe('syntax')
    expect(app.terminalPaint('dark')?.theme.background).toMatch(/^#/)
    expect(grounds).toHaveBeenLastCalledWith({ dark: expect.stringMatching(/^#[0-9a-f]{6}$/) })
  })

  it('takes one look of a theme that has both, and turns to a look that shows it when asked', async () => {
    const app = await open()
    say([written('both', both), written('night', night)])
    await app.chooseTheme('both', { look: 'light' })
    expect(app.themesView().selection).toMatchObject({ dark: 'syntax', light: 'both' })
    expect(app.shownLook()).toBe('dark')
    await app.chooseTheme('both', { look: 'light', show: true })
    expect(app.shownLook()).toBe('light')
    await expect(app.chooseTheme('night', { look: 'light' })).rejects.toThrow('no such look')
    await expect(app.chooseTheme('gone')).rejects.toThrow('no such theme')
  })

  it('goes back to everything chosen before', async () => {
    const app = await open()
    say([written('both', both)])
    const before = app.themesView().selection
    await app.chooseTheme('both')
    await app.restoreSelection(before)
    expect(app.themesView().selection).toEqual(before)
    expect(document.getElementById('yl-theme')).toBeNull()
    expect(localStorage.getItem('yolren.theme.sheet')).toBeNull()
    expect(grounds).toHaveBeenLastCalledWith({})
  })
})

describe('a chosen theme', () => {
  const chosen = async () => {
    const app = await open()
    say([written('night', night)])
    await app.chooseTheme('night')
    return app
  }

  it('changes with its file, in one swap of the sheet', async () => {
    const app = await chosen()
    const node = document.getElementById('yl-theme')
    const before = sheet()
    say([written('night', { ...night, base: '#201018' }, '2')])
    expect(sheet()).not.toBe(before)
    expect(document.getElementById('yl-theme')).toBe(node)
    expect(app.paintKey()).toBe('dark night 2')
  })

  it('stays as it was while its file is broken, and says what is wrong', async () => {
    const app = await chosen()
    const before = sheet()
    say([written('night', '{ "name": "Night", ', '2')])
    expect(sheet()).toBe(before)
    expect(app.themesView().problems.dark[0]).toMatchObject({ file: 'theme.json', kind: 'error' })
  })

  it('is the app’s own look once it is gone, and itself again when it is back', async () => {
    const app = await chosen()
    say([])
    expect(sheet()).toBe('')
    expect(app.themesView().current.dark.id).toBe('syntax')
    say([written('night', night)])
    expect(sheet()).not.toBe('')
  })

  it('counts as the app’s own look everywhere while it is gone, and is remembered', async () => {
    const app = await chosen()
    app.setOwnBackground(true)
    say([])
    expect(app.themesView().there.dark).toBe('syntax')
    expect(app.themesView().selection.dark).toBe('night')
    // The switch over the wallpaper is the app's own theme's now, not the one's that is gone.
    expect(app.themesView().ownBackground.dark).toBe(false)
    say([written('night', night)])
    expect(app.themesView().there.dark).toBe('night')
    expect(app.themesView().ownBackground.dark).toBe(true)
  })

  it('opens the next window in its colours before the server has said a word', async () => {
    await chosen()
    const css = localStorage.getItem('yolren.theme.sheet')
    expect(css).toBe(sheet())
    document.getElementById('yl-theme')?.remove()
    const next = await open()
    expect(sheet()).toBe(css)
    expect(next.themesView().current.dark.name).toBe('Night')
    expect(line.sent).toEqual([{ type: 'themes.watch' } satisfies ClientMessage])
  })

  it('follows a choice made in another window', async () => {
    const app = await open()
    say([written('night', night)])
    localStorage.setItem('yolren.theme.dark', 'night')
    dispatchEvent(new StorageEvent('storage', { key: 'yolren.theme.dark' }))
    expect(app.themesView().current.dark.name).toBe('Night')
  })

  it('leaves the wallpaper to the person, theme by theme', async () => {
    const app = await chosen()
    app.setOwnBackground(true)
    expect(app.themesView().ownBackground).toEqual({ dark: true, light: false })
    say([written('night', night), written('both', both)])
    await app.chooseTheme('both')
    expect(app.themesView().ownBackground.dark).toBe(false)
    await app.chooseTheme('night')
    expect(app.themesView().ownBackground.dark).toBe(true)
  })

  it('tells what a wallpaper’s run found once, not again and again', async () => {
    const app = await chosen()
    const told = vi.fn()
    app.onThemes(told)
    const theme = app.themesView().current.dark
    const why = () => [{ file: 'a.png', reason: 'It does not open.', kind: 'error' as const }]
    app.wallpaperFound(theme, why())
    app.wallpaperFound(theme, why())
    expect(told).toHaveBeenCalledTimes(1)
    app.wallpaperFound(theme, [])
    app.wallpaperFound(theme, [])
    expect(told).toHaveBeenCalledTimes(2)
  })

  it('ends on the second of two quick choices, though the page turns a frame later', async () => {
    const app = await chosen()
    say([written('night', night), written('both', both)])
    const turns: (() => void)[] = []
    Object.assign(document, {
      startViewTransition: (change: () => void) => {
        const updateCallbackDone = new Promise<void>((done) => {
          turns.push(() => done(change()))
        })
        return { ready: Promise.resolve(), updateCallbackDone, finished: updateCallbackDone }
      },
    })
    const first = app.chooseTheme('both', { smooth: true })
    const second = app.chooseTheme('night', { smooth: true })
    await new Promise((done) => setTimeout(done, 0))
    expect(turns).toHaveLength(1)
    turns[0]!()
    await Promise.all([first, second])
    expect(app.themesView().selection.dark).toBe('night')
    delete (document as { startViewTransition?: unknown }).startViewTransition
  })

  it('keeps a slider the person moved, and forgets one put back', async () => {
    const app = await chosen()
    app.setSlider('night', 'rain', 0.4)
    app.setSlider('night', 'neon', 0.9)
    app.setSlider('night', 'rain', undefined)
    expect(app.slidersOf('night')).toEqual({ neon: 0.9 })
  })
})

describe('the first paint', () => {
  it('has the look and the kept sheet before any of the interface runs', async () => {
    const { readFileSync } = await import('node:fs')
    const { default: path } = await import('node:path')
    const script = readFileSync(
      path.join(import.meta.dirname, '..', '..', '..', 'public', 'theme-start.js'),
      'utf8',
    )
    localStorage.setItem('yolren.theme.sheet', ':root { --bg: #123456 }')
    new Function(script)()
    expect(document.documentElement.dataset['theme']).toBe('dark')
    expect(sheet()).toBe(':root { --bg: #123456 }')
  })
})
