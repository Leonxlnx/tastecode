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
  const { LeavingTheme } = await import('./LeavingTheme')
  look.startTheme()
  store.startThemes()
  await act(async () =>
    root.render(
      <>
        <Gallery />
        <LeavingTheme />
      </>,
    ),
  )
  return { ...look, ...store, ...editor }
}
const names = () =>
  [...page.querySelectorAll('.yl-theme__name > span')].map((one) => one.textContent)
const tile = (name: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('.yl-theme__tile')].find(
    (one) => one.querySelector('.yl-theme__name > span')?.textContent === name,
  )!
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (one) => (one.getAttribute('aria-label') ?? one.textContent) === name,
  )!
const press = (one: HTMLElement) => act(async () => one.click())

describe('the gallery', () => {
  it('shows the person’s own, then those that come with the app', async () => {
    await open([{ ...night, name: 'Harbour' }])
    expect(names()).toEqual([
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
    line.host!.themes().save({ theme: { ...night, look: 'light', base: '#fdfdff', name: 'Noon' } })
    await act(() => vi.waitFor(() => expect(names()).toContain('Noon')))
    await press(tile('Noon'))
    expect(app.themesView().selection).toMatchObject({ dark: 'syntax', light: 'noon' })
    expect(app.shownLook()).toBe('light')
    expect(tile('Noon').getAttribute('aria-pressed')).toBe('true')
    expect(tile('Syntax').getAttribute('aria-pressed')).toBe('false')
  })

  it('marks a theme with one look, puts those that fit first, and says what System does', async () => {
    const app = await open([
      {
        ...night,
        look: 'light',
        base: '#fdfdff',
        text: '#20242a',
        accent: '#2255aa',
        name: 'Noon',
      },
      { ...night, name: 'Harbour' },
    ])
    expect(names().slice(0, 2)).toEqual(['Harbour', 'Noon'])
    const mark = (name: string) => tile(name).querySelector('.yl-theme__look')?.ariaLabel
    expect(tile('Noon').querySelector('[aria-label="Light only"]')).not.toBeNull()
    expect(mark('Syntax')).toBeUndefined()
    await press(tile('Harbour'))
    expect(page.textContent).not.toContain('while the system is dark')
    act(() => app.setThemeChoice('system'))
    expect(page.textContent).toContain(
      'Harbour while the system is dark, Syntax while it is light.',
    )
  })

  it('marks the app’s own look once the chosen theme is gone', async () => {
    const app = await open([{ ...night, name: 'Harbour' }])
    await press(tile('Harbour'))
    act(() => {
      line.host!.themes().delete({ id: 'harbour' })
    })
    await act(() => vi.waitFor(() => expect(names()).not.toContain('Harbour')))
    expect(app.themesView().current.dark.id).toBe('syntax')
    expect(tile('Syntax').getAttribute('aria-pressed')).toBe('true')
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
    await press(button('Make your own'))
    expect(app.editorView()).toMatchObject({ id: 'my-pixel', fresh: true, dirty: true })
    expect(names()[0]).toBe('My Pixel')
    act(() => app.closeEditor())
  })

  it('puts another theme on while one is edited, and asks first when that has changes', async () => {
    const app = await open([{ ...night, name: 'Harbour' }])
    const on = () => app.themesView().current.dark.id
    await act(async () => app.editTheme((await app.themeById('harbour'))!))
    await press(tile('Pixel'))
    expect(app.editorView()).toBeUndefined()
    expect(on()).toBe('pixel')
    await act(async () => app.editTheme((await app.themeById('harbour'))!))
    act(() => app.change((step) => ({ file: { ...step.file, accent: '#ff8800' } })))
    // The one that is edited is on already.
    await press(tile('Harbour'))
    expect(app.editorView()).toMatchObject({ id: 'harbour', leaving: false })
    await press(tile('Pines'))
    expect(app.editorView()).toMatchObject({ id: 'harbour', leaving: true })
    expect(on()).toBe('harbour')
    await act(() => app.finishLeaving(false))
    expect(app.editorView()).toBeUndefined()
    expect(on()).toBe('pines')
  })

  it('asks about changes the app quit with before it opens another theme', async () => {
    const before = await open([{ ...night, name: 'Harbour' }])
    await act(async () => before.editTheme((await before.themeById('harbour'))!))
    act(() => before.change((step) => ({ file: { ...step.file, accent: '#ff8800' } })))
    window.dispatchEvent(new Event('pagehide'))
    act(() => root.unmount())
    root = createRoot(page)
    // The next start: the server has not listed the themes yet.
    line.host!.quiet = true
    const app = await open()
    void app.resumeEditor()
    await press(button('Make your own'))
    expect(button('Make your own').disabled).toBe(true)
    expect(app.editorView()).toBeUndefined()
    const word = () => page.querySelector('.yl-themes__note[role="status"]')?.textContent
    expect(word()).toContain('unsaved changes to “Harbour” come back')
    line.host!.quiet = false
    await act(async () => line.host!.tell())
    expect(app.editorView()).toMatchObject({ id: 'harbour', dirty: true, leaving: true })
    expect(word()).toBeUndefined()
    await act(() => app.finishLeaving(true))
    await act(() => vi.waitFor(() => expect(app.editorView()?.id).toBe('my-harbour')))
    act(() => app.closeEditor())
    act(() => before.closeEditor())
  })

  it('keeps a theme chosen while a new one was on its way back, when that one is discarded', async () => {
    const before = await open([{ ...night, name: 'Harbour' }])
    await act(async () => before.makeOwnTheme((await before.themeById('harbour'))!))
    window.dispatchEvent(new Event('pagehide'))
    act(() => root.unmount())
    root = createRoot(page)
    line.host!.quiet = true
    const app = await open()
    void app.resumeEditor()
    await press(tile('Pixel'))
    await act(() => vi.waitFor(() => expect(app.themesView().selection.dark).toBe('pixel')))
    line.host!.quiet = false
    await act(async () => line.host!.tell())
    expect(app.editorView()).toMatchObject({ id: 'my-harbour', fresh: true })
    await act(() => app.discardEditor())
    expect(app.themesView().selection).toMatchObject({ dark: 'pixel', light: 'pixel' })
    expect(names()).not.toContain('My Harbour')
    act(() => before.closeEditor())
  })

  it('marks the look that is on the page while a theme is edited, and the choice again after it', async () => {
    const app = await open()
    await press(tile('Pixel'))
    await press(button('Make your own'))
    const marked = () =>
      ['System', 'Light', 'Dark'].filter(
        (one) => button(one).getAttribute('aria-checked') === 'true',
      )
    expect(marked()).toEqual(['Dark'])
    act(() => app.turnTo('light'))
    expect(marked()).toEqual(['Light'])
    act(() => app.closeEditor())
    expect(marked()).toEqual(['Dark'])
    expect(localStorage.getItem('yolren.theme')).toBe('dark')
  })

  it('deletes one of the person’s own from its menu, and brings it back', async () => {
    await open([{ ...night, name: 'Harbour' }])
    await press(button('More for Harbour'))
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]')]
    expect(row.map((one) => one.textContent)).toEqual(['Edit', 'Duplicate', 'Open file', 'Delete'])
    await press(row.at(-1)!)
    expect(names()).not.toContain('Harbour')
    expect(page.textContent).toContain('“Harbour” deleted')
    await press(button('Undo'))
    expect(names()).toContain('Harbour')
    expect(page.textContent).not.toContain('deleted')
  })

  it('says on the theme what is wrong with its file, and where', async () => {
    await open([{ ...night, name: 'Harbour', accent: 'bluish' }])
    const [note, ...more] = page.querySelectorAll('.yl-theme__wrong')
    expect(more).toEqual([])
    expect(note?.textContent).toBe('“bluish” is not a colour (accent in theme.json). Open file')
    expect(note?.closest('.yl-theme')?.querySelector('.yl-theme__warn')).not.toBeNull()
  })

  it('offers a copy of the app’s own themes from their menu', async () => {
    const app = await open()
    await press(button('More for Pines'))
    const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(row.map((one) => one.textContent)).toEqual(['Duplicate and edit'])
    await press(row[0]!)
    expect(app.editorView()).toMatchObject({ id: 'my-pines' })
    act(() => app.closeEditor())
  })
})
