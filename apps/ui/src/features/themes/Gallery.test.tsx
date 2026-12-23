// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { themesHost } from './themes.test-support'

const line = vi.hoisted(() => ({ host: undefined as ReturnType<typeof themesHost> | undefined }))
vi.mock('../../host', async () => {
  const { themesHost: make } = await import('./themes.test-support')
  line.host ??= make()
  return line.host.module
})
// No wallpaper is drawn here: that is shots.test.ts's and wallpaper.test.ts's.
vi.mock('./shots', () => ({
  askShot: () => () => undefined,
  moveShot: () => () => undefined,
  shotKey: () => '',
}))
// Settings' own pieces, plain: what is checked is what the gallery does with them.
vi.mock('../../Settings', async () => (await import('./settings.test-support')).settings)

const night = { look: 'dark', base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }
let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLElement.prototype.showPopover ??= () => undefined
  HTMLElement.prototype.hidePopover ??= () => undefined
})
beforeEach(() => {
  line.host?.reset()
  localStorage.clear()
  localStorage.setItem('yolren.theme', 'dark')
  page = document.createElement('div')
  // Menus open in the app’s own frame.
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

async function open(own: object[] = []) {
  vi.resetModules()
  await import('../../host')
  for (const theme of own) line.host!.themes().save({ theme: { ...theme } })
  const look = await import('../../theme')
  const store = await import('./store')
  const editor = await import('./editor')
  const { Gallery } = await import('./Gallery')
  look.startTheme()
  store.startThemes()
  await act(async () => root.render(<Gallery />))
  return { ...look, ...store, ...editor }
}
const names = () => [...page.querySelectorAll('.yl-theme__name')].map((one) => one.textContent)
const tile = (name: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('.yl-theme__tile')].find(
    (one) => one.textContent === name,
  )!
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (one) => (one.getAttribute('aria-label') ?? one.textContent) === name,
  )!
const press = (one: HTMLElement) => act(async () => one.click())

describe('the gallery', () => {
  it('shows a tile to make one, the person’s own, then those that come with the app', async () => {
    await open([{ ...night, name: 'Harbour' }])
    expect(names()).toEqual([
      'Make your own',
      'Harbour',
      'Syntax',
      'Signal',
      'Paper',
      'Pines',
      'Pixel',
      'Daybreak',
      'Dahlia',
      'High contrast',
    ])
    expect(tile('Syntax').getAttribute('aria-pressed')).toBe('true')
  })

  it('puts a theme on, and turns to the look it has', async () => {
    const app = await open()
    await press(tile('Paper'))
    expect(app.themesView().selection).toMatchObject({ dark: 'syntax', light: 'paper' })
    expect(app.shownLook()).toBe('light')
    expect(tile('Paper').getAttribute('aria-pressed')).toBe('true')
    expect(tile('Syntax').getAttribute('aria-pressed')).toBe('false')
  })

  it('does not leave the night’s picture in a tile that shows the day', async () => {
    const app = await open()
    const canvas = () => tile('Pines').querySelector('canvas')!
    canvas().dataset['ready'] = ''
    act(() => app.setThemeChoice('light'))
    expect(canvas().dataset['ready']).toBeUndefined()
  })

  it('makes a theme of one’s own from the one that is on, and opens it', async () => {
    const app = await open()
    await press(tile('Pixel'))
    await press(tile('Make your own'))
    expect(app.editorView()).toMatchObject({ id: 'my-pixel', dirty: false })
    expect(names()[1]).toBe('My Pixel')
    act(() => app.closeEditor())
  })

  it('deletes one of the person’s own from its menu, and brings it back', async () => {
    await open([{ ...night, name: 'Harbour' }])
    await press(button('More for Harbour'))
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]')]
    expect(row.map((one) => one.textContent)).toEqual(['Edit', 'Duplicate', 'Open file', 'Delete'])
    await press(row.at(-1)!)
    expect(names()).not.toContain('Harbour')
    expect(page.textContent).toContain('Deleted “Harbour”.')
    await press(button('Undo'))
    expect(names()).toContain('Harbour')
    expect(page.textContent).not.toContain('Deleted')
  })

  it('says in one sentence what is wrong with a file, and where', async () => {
    await open([{ ...night, name: 'Harbour', accent: 'bluish' }])
    const [note, ...more] = page.querySelectorAll('.yl-themes__note')
    expect(more).toEqual([])
    expect(note?.textContent).toBe(
      '“Harbour” has a mistake: “bluish” is not a colour (accent in theme.json).Open file',
    )
  })
})
