// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileOf } from './file'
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
vi.mock('../../Settings', async () => (await import('./settings.test-support')).settings)

let page: HTMLDivElement
let root: Root
const onAsk = vi.fn()
/** The editors of a test, closed after it: one left open keeps its changes a moment later, and the
    next test's theme would be opened with them. */
const editors: { closeEditor: () => void }[] = []

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLElement.prototype.showPopover ??= () => undefined
  HTMLElement.prototype.hidePopover ??= () => undefined
})
beforeEach(() => {
  line.host?.reset()
  onAsk.mockClear()
  localStorage.clear()
  localStorage.setItem('yolren.theme', 'dark')
  page = document.createElement('div')
  // Menus open in the app’s own frame.
  page.className = 'nd'
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => editors.splice(0).forEach((one) => one.closeEditor()))
  act(() => root.unmount())
  page.remove()
})

async function open(from = 'signal', { saved = true } = {}) {
  vi.resetModules()
  const look = await import('../../theme')
  const store = await import('./store')
  const editor = await import('./editor')
  const { default: ThemeEditor } = await import('./ThemeEditor')
  editors.push(editor)
  look.startTheme()
  store.startThemes()
  await act(async () => {
    root.render(<ThemeEditor onAsk={onAsk} />)
    await editor.makeOwnTheme((await store.themeById(from))!)
    if (saved) await editor.saveEditor()
  })
  return { ...look, ...store, ...editor }
}
const button = (name: string) =>
  [...page.querySelectorAll<HTMLButtonElement>('button')].find((one) =>
    (one.getAttribute('aria-label') ?? one.textContent ?? '').startsWith(name),
  )!
const field = (label: string) =>
  page.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const press = (one: HTMLElement) => act(async () => one.click())
const type = (label: string, value: string) =>
  act(async () => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const key = (init: KeyboardEventInit) =>
  act(async () => {
    page
      .querySelector('.yl-tune')!
      .dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
  })
const written = () => fileOf(line.host!.themes().list().themes[0]!.source)

describe('changes the app quit with', () => {
  /** The editor comes back while the person types in the chat box. */
  async function comeBack() {
    window.dispatchEvent(new Event('pagehide'))
    act(() => root.unmount())
    document.getElementById('yl-theme')?.remove()
    vi.resetModules()
    const look = await import('../../theme')
    const store = await import('./store')
    const editor = await import('./editor')
    const { default: ThemeEditor } = await import('./ThemeEditor')
    editors.push(editor)
    look.startTheme()
    store.startThemes()
    root = createRoot(page)
    await act(async () =>
      root.render(
        <>
          <input aria-label="Message" />
          <ThemeEditor onAsk={onAsk} />
        </>,
      ),
    )
    field('Message').focus()
    await act(() => editor.resumeEditor())
    return editor
  }

  it.each([
    ['a saved theme', true],
    ['a new one', false],
  ])('of %s leave the keyboard where the person types', async (_which, saved) => {
    await open('signal', { saved })
    await type('Accent colour', '#ff8800')
    const app = await comeBack()
    expect(app.editorView()).toMatchObject({ dirty: true, fresh: !saved, resumed: true })
    expect(page.querySelector('.yl-tune')).not.toBeNull()
    expect(document.activeElement).toBe(field('Message'))
    // A click into it gives it the keys, as ever.
    await act(async () => page.querySelector<HTMLElement>('.yl-tune')!.focus())
    await key({ key: 'z', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.canUndo).toBe(false)
  })
})

describe('the editor', () => {
  it('changes the name, a colour and the corners, and writes them with Save', async () => {
    const app = await open()
    expect(button('Save').disabled).toBe(true)
    await type('Name', 'Deep wood')
    await type('Accent colour', '#ff8800')
    await type('Corners', '0.5')
    // The window follows once it has drawn the change before; the last one always arrives.
    await act(() =>
      vi.waitFor(() =>
        expect(app.themesView().current.dark).toMatchObject({
          corners: 0.5,
          sides: { dark: { accent: '#ff8800' } },
        }),
      ),
    )
    await press(button('Save'))
    expect(written()).toMatchObject({
      name: 'Deep wood',
      dark: { accent: '#ff8800' },
      corners: 0.5,
    })
    expect(button('Save').disabled).toBe(true)
  })

  it('takes a colour as it is typed only once it is whole', async () => {
    const app = await open()
    const accent = () => app.editorView()!.theme.sides.dark!.accent
    const before = accent()
    for (const part of ['#', '#ff', '#ff8', '#ff88']) await type('Accent colour', part)
    expect(accent()).toBe(before)
    await type('Accent colour', 'ff8800')
    expect(accent()).toBe('#ff8800')
  })

  it('undoes and redoes with its buttons and with the keys', async () => {
    const app = await open()
    await type('Accent colour', '#ff8800')
    await press(button('Undo'))
    expect(app.editorView()?.dirty).toBe(false)
    await key({ key: 'y', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.dirty).toBe(true)
    await key({ key: 'z', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.dirty).toBe(false)
  })

  it('still hears its keys after the button that was pressed can do no more', async () => {
    const app = await open()
    await type('Accent colour', '#ff8800')
    const click = (name: string) =>
      act(async () => {
        button(name).focus()
        button(name).click()
      })
    /** As the keyboard does: to what has the focus, and not to a button that is off. */
    const typed = async (init: KeyboardEventInit) => {
      const focus = document.activeElement!
      if (focus.matches(':disabled')) return
      await act(async () => {
        focus.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
      })
    }
    await click('Undo')
    expect(button('Undo').disabled).toBe(true)
    await typed({ key: 'y', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.dirty).toBe(true)
    await click('Save')
    await type('Accent colour', '#00ff88')
    await typed({ key: 'z', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.dirty).toBe(false)
    // Asked whether to save, and kept on with: the question's buttons are gone.
    await type('Accent colour', '#0088ff')
    await press(button('Close'))
    await click('Keep editing')
    await typed({ key: 'z', ctrlKey: true, metaKey: true })
    expect(app.editorView()?.dirty).toBe(false)
  })

  it('puts another wallpaper under it, with that one’s sliders', async () => {
    const app = await open()
    await press(button('Dahlia'))
    const wallpaper = app.editorView()!.theme.sides.dark?.wallpaper
    expect(wallpaper).toMatchObject({ kind: 'program', program: 'dahlia.glsl' })
    expect(button('Dahlia').getAttribute('aria-pressed')).toBe('true')
    if (wallpaper?.kind !== 'program') throw new Error('no program')
    for (const { label } of wallpaper.sliders) expect(field(label), label).toBeTruthy()
    await press(button('Plain'))
    expect(app.editorView()!.theme.sides.dark?.wallpaper).toMatchObject({ kind: 'colour' })
  })

  it('asks before it throws changes away', async () => {
    const app = await open()
    await type('Accent colour', '#ff8800')
    await press(button('Close'))
    expect(page.textContent).toContain('Save your changes?')
    await key({ key: 'Escape' })
    expect(page.textContent).not.toContain('Save your changes?')
    await press(button('Close'))
    await press(button('Discard'))
    expect(app.editorView()).toBeUndefined()
    expect(written()).not.toMatchObject({ dark: { accent: '#ff8800' } })
  })

  it('keeps nothing of a new theme that is not saved, and brings back what was on', async () => {
    const app = await open('pines', { saved: false })
    expect(page.textContent).toContain('New, not saved yet')
    expect(button('Save').disabled).toBe(false)
    await press(button('Close'))
    expect(page.textContent).toContain('Keep “My Pines”?')
    await press(button('Discard'))
    expect(app.editorView()).toBeUndefined()
    expect(line.host!.themes().list().themes).toEqual([])
    expect(app.themesView().current.dark.id).toBe('syntax')
  })

  it('starts a copy of the app’s own look as that look, bands and all', async () => {
    const app = await open('syntax', { saved: false })
    const { wallpaper, colours } = app.editorView()!.theme.sides.dark!
    expect(wallpaper).toBeUndefined()
    expect(colours['band-1']).toBe('#ea4fae')
    expect(app.editorView()!.canUndo).toBe(false)
  })

  it('puts a chat beside itself for what is seen in one, until the person turns the page', async () => {
    const app = await open()
    expect(app.editorView()!.scene).toBe('start')
    await type('Page colour', '#101820')
    expect(app.editorView()!.scene).toBe('start')
    await type('Text colour', '#f0f4f8')
    expect(app.editorView()!.scene).toBe('chat')
    act(() => app.turnToScene('start'))
    await type('Text colour', '#e8f0f8')
    expect(app.editorView()!.scene).toBe('start')
  })

  it('sets a colour the theme works out, and gives it back', async () => {
    const app = await open()
    await type('Sidebar colour', '#331122')
    expect(app.editorView()!.theme.sides.dark?.colours['sidebar']).toBe('#331122')
    await press(button('Sidebar'))
    await press(button('Back to default'))
    expect(app.editorView()!.theme.sides.dark?.colours['sidebar']).toBeUndefined()
  })

  it('takes the colours of the wallpaper in one step', async () => {
    const app = await open()
    await press(button('Dahlia'))
    const before = app.editorView()!.theme.sides.dark!.base
    await press(button('Use its colours'))
    const model = app.themesView().current.dark
    expect(model.sides.dark!.base).not.toBe(before)
    expect(button('Use its colours')).toBeUndefined()
    await press(button('Undo'))
    expect(app.editorView()!.theme.sides.dark!.base).toBe(before)
  })

  it('has the file written before an agent is asked about it', async () => {
    await open()
    await type('Accent colour', '#ff8800')
    await press(button('Ask an agent'))
    expect(written()).toMatchObject({ dark: { accent: '#ff8800' } })
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('“My Signal”'))
  })

  it('deletes the theme from its menu; it can come back', async () => {
    const app = await open()
    await press(button('More'))
    await press([...document.querySelectorAll<HTMLElement>('[role="option"]')].at(-1)!)
    expect(app.editorView()).toBeUndefined()
    expect(app.themesView().leaving?.id).toBe('my-signal')
  })
})
