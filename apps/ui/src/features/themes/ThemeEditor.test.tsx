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
const onDeleted = vi.fn()

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLElement.prototype.showPopover ??= () => undefined
  HTMLElement.prototype.hidePopover ??= () => undefined
})
beforeEach(() => {
  line.host?.reset()
  onAsk.mockClear()
  onDeleted.mockClear()
  localStorage.clear()
  localStorage.setItem('yolren.theme', 'dark')
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

async function open(from = 'signal') {
  vi.resetModules()
  const look = await import('../../theme')
  const store = await import('./store')
  const editor = await import('./editor')
  const { default: ThemeEditor } = await import('./ThemeEditor')
  look.startTheme()
  store.startThemes()
  await act(async () => {
    root.render(<ThemeEditor onAsk={onAsk} onDeleted={onDeleted} />)
    await editor.makeOwnTheme((await store.themeById(from))!)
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
    expect(written()).toMatchObject({ name: 'Deep wood', accent: '#ff8800', corners: 0.5 })
    expect(button('Save').disabled).toBe(true)
  })

  it('takes a colour as it is typed only once it is whole', async () => {
    const app = await open()
    const before = app.editorView()!.file['accent']
    for (const part of ['#', '#ff', '#ff8', '#ff88']) await type('Accent colour', part)
    expect(app.editorView()!.file['accent']).toBe(before)
    await type('Accent colour', 'ff8800')
    expect(app.editorView()!.file['accent']).toBe('#ff8800')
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
    expect(page.textContent).toContain('Keep your changes?')
    await key({ key: 'Escape' })
    expect(page.textContent).not.toContain('Keep your changes?')
    await press(button('Close'))
    await press(button('Discard'))
    expect(app.editorView()).toBeUndefined()
    expect(written()).not.toMatchObject({ accent: '#ff8800' })
  })

  it('has the file written before an agent is asked about it', async () => {
    await open()
    await type('Accent colour', '#ff8800')
    await press(button('Ask an agent'))
    expect(written()).toMatchObject({ accent: '#ff8800' })
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('“My Signal” (its id is my-signal)'))
  })

  it('deletes the theme and says where Undo is', async () => {
    const app = await open()
    await press(button('Delete'))
    expect(app.editorView()).toBeUndefined()
    expect(app.themesView().leaving?.id).toBe('my-signal')
    expect(onDeleted).toHaveBeenCalled()
  })
})
