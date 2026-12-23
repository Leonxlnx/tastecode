// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fileOf, withFont, withSeed } from './file'
import type { themesHost } from './themes.test-support'

const line = vi.hoisted(() => ({ host: undefined as ReturnType<typeof themesHost> | undefined }))
vi.mock('../../host', async () => {
  const { themesHost: make } = await import('./themes.test-support')
  line.host ??= make()
  return line.host.module
})

const sheet = () => document.getElementById('yl-theme')?.textContent ?? ''
const server = () => line.host!.themes()

const LAMP = { name: 'Lamp', look: 'dark', base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }

/** The app as it starts, with a theme of one look open in the editor, or a copy of the app's own. */
async function open(from?: string, { saved = true } = {}) {
  vi.resetModules()
  const look = await import('../../theme')
  const store = await import('./store')
  const editor = await import('./editor')
  look.startTheme()
  store.startThemes()
  if (from === undefined) {
    server().save({ theme: { ...LAMP } })
    await editor.editTheme((await store.themeById('lamp'))!)
  } else {
    await editor.makeOwnTheme((await store.themeById(from))!)
    if (saved) await editor.saveEditor()
  }
  const accent = (colour: string, group?: string) =>
    editor.change((step) => ({ file: withSeed(step.file, 'dark', 'accent', colour) }), group)
  return { ...look, ...store, ...editor, accent }
}

beforeEach(() => {
  line.host?.reset()
  localStorage.clear()
  localStorage.setItem('yolren.theme', 'dark')
  document.getElementById('yl-theme')?.remove()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => vi.useRealTimers())

describe('making a theme of one’s own', () => {
  it('copies the one there is, puts it on and opens it', async () => {
    const app = await open('signal')
    expect(app.editorView()).toMatchObject({ id: 'my-signal', dirty: false, canUndo: false })
    expect(app.themesView().selection.dark).toBe('my-signal')
    expect(app.themesView().current.dark.name).toBe('My Signal')
  })

  it('is thrown away with everything it changed, unless it is saved', async () => {
    const app = await open('pines', { saved: false })
    expect(app.editorView()).toMatchObject({ fresh: true, dirty: true, canUndo: false })
    await app.discardEditor()
    expect(app.editorView()).toBeUndefined()
    expect(server().list().themes).toHaveLength(0)
    expect(app.themesView().selection).toMatchObject({ dark: 'syntax', light: 'syntax' })
  })

  it('shows what is only pointed at, and takes no step for it', async () => {
    const app = await open()
    const now = app.themesView().current.dark
    app.tryOn((step) => ({ file: withFont(step.file, 'interface', 'Verdana') }))
    expect(app.themesView().current.dark.fonts.interface).toBe('Verdana')
    app.tryOn()
    expect(app.themesView().current.dark.fonts).toEqual(now.fonts)
    expect(app.editorView()).toMatchObject({ dirty: false, canUndo: false })
  })

  it('finds a name nobody has', async () => {
    const { freeName } = await open()
    expect(freeName('Pines', ['My Pines', 'my pines 2'])).toBe('My Pines 3')
    expect(freeName('My Pines', ['My Pines'])).toBe('My Pines 2')
  })
})

describe('a change', () => {
  it('is in the app at once and kept nowhere', async () => {
    const app = await open()
    const [before, kept] = [sheet(), localStorage.getItem('yolren.theme.sheet')]
    app.accent('#ff8800')
    expect(sheet()).not.toBe(before)
    expect(app.editorView()).toMatchObject({ dirty: true, canUndo: true, canRedo: false })
    expect(localStorage.getItem('yolren.theme.sheet')).toBe(kept)
    app.closeEditor()
    expect(sheet()).toBe(before)
  })

  it('is one step for a whole drag, and two for two drags', async () => {
    const app = await open()
    const first = app.editorView()!.file['accent']
    for (const colour of ['#ff8800', '#ff8811', '#ff8822']) app.accent(colour, 'accent')
    app.endGroup()
    app.accent('#00aa88', 'accent')
    app.undo()
    expect(app.editorView()!.file['accent']).toBe('#ff8822')
    app.undo()
    expect(app.editorView()).toMatchObject({ dirty: false, canUndo: false, canRedo: true })
    expect(app.editorView()!.file['accent']).toBe(first)
    app.redo()
    app.redo()
    expect(app.editorView()!.file['accent']).toBe('#00aa88')
  })

  it('of a drag is in the window by the time the pointer rests', async () => {
    const app = await open()
    const accents = () => app.themesView().current.dark.sides.dark?.accent
    app.accent('#ff8800', 'accent')
    expect(accents()).toBe('#ff8800')
    // The window is still drawing the first: these wait, the panel does not.
    app.accent('#ff8811', 'accent')
    app.accent('#ff8822', 'accent')
    expect(accents()).toBe('#ff8800')
    expect(app.editorView()!.file['accent']).toBe('#ff8822')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(accents()).toBe('#ff8822')
    app.undo()
    expect(accents()).not.toBe('#ff8822')
  })

  it('that changes nothing is no step', async () => {
    const app = await open()
    app.accent(String(app.editorView()!.file['accent']))
    expect(app.editorView()?.canUndo).toBe(false)
  })
})

describe('leaving it for something else', () => {
  const on = (app: Awaited<ReturnType<typeof open>>) => app.themesView().current.dark.id

  it('closes it at once when nothing waits to be saved', async () => {
    const app = await open()
    app.leaveEditor(() => void app.chooseTheme('pines'))
    await vi.waitFor(() => expect(on(app)).toBe('pines'))
    expect(app.editorView()).toBeUndefined()
    // Without an editor it is simply done.
    app.leaveEditor(() => void app.chooseTheme('pixel'))
    await vi.waitFor(() => expect(on(app)).toBe('pixel'))
  })

  it('asks while changes wait, and goes on with what the person says', async () => {
    const app = await open()
    app.accent('#ff8800')
    const then = vi.fn(() => void app.chooseTheme('pines'))
    app.leaveEditor(then)
    expect(app.editorView()).toMatchObject({ leaving: true, dirty: true })
    app.stayInEditor()
    expect(app.editorView()).toMatchObject({ leaving: false, dirty: true })
    app.leaveEditor(then)
    expect(then).not.toHaveBeenCalled()
    await app.finishLeaving(true)
    expect(then).toHaveBeenCalledTimes(1)
    expect(app.editorView()).toBeUndefined()
    await vi.waitFor(() => expect(on(app)).toBe('pines'))
    expect(fileOf(server().list().themes[0]!.source)).toMatchObject({ accent: '#ff8800' })
  })

  it('throws them away when told to, a new theme with them', async () => {
    const app = await open('pixel', { saved: false })
    app.leaveEditor(() => void app.chooseTheme('pines'))
    await app.finishLeaving(false)
    await vi.waitFor(() => expect(on(app)).toBe('pines'))
    expect(server().list().themes).toEqual([])
  })

  it('asks no more once the changes are saved or taken back', async () => {
    const app = await open()
    const then = vi.fn()
    app.accent('#ff8800')
    app.leaveEditor(then)
    await app.saveEditor()
    expect(app.editorView()).toMatchObject({ leaving: false, dirty: false })
    app.accent('#00ff88')
    expect(app.editorView()).toMatchObject({ leaving: false, dirty: true })
    expect(then).not.toHaveBeenCalled()
  })

  it('stays open, and says why, when they could not be saved', async () => {
    const app = await open()
    const then = vi.fn()
    app.accent('#ff8800')
    app.leaveEditor(then)
    line.host!.request.mockImplementationOnce(async () => ({ error: 'The disk is full.' }))
    await app.finishLeaving(true)
    expect(app.editorView()).toMatchObject({ failed: 'The disk is full.', leaving: true })
    expect(then).not.toHaveBeenCalled()
  })
})

describe('light and dark', () => {
  it('makes the look that is missing, shows it, and gives back what the person had', async () => {
    const app = await open()
    app.turnTo('light')
    expect(app.shownLook()).toBe('light')
    expect(Object.keys(app.editorView()!.theme.sides).toSorted()).toEqual(['dark', 'light'])
    app.undo()
    expect(app.shownLook()).toBe('dark')
    expect(app.editorView()!.theme.sides.light).toBeUndefined()
    app.redo()
    app.closeEditor()
    expect(app.shownLook()).toBe('dark')
    expect(localStorage.getItem('yolren.theme')).toBe('dark')
  })
})

describe('a theme with two looks', () => {
  it('changes the look on screen and leaves the other as it is', async () => {
    const app = await open('pines')
    const day = app.editorView()!.theme.sides.light
    app.accent('#ff8800')
    expect(app.editorView()!.theme.sides).toMatchObject({ dark: { accent: '#ff8800' }, light: day })
    expect(app.editorView()!.file['light']).toEqual(
      fileOf(server().list().themes[0]!.source)!['light'],
    )
  })
})

describe('Save', () => {
  it('writes the file, and what was before stays one Undo away', async () => {
    const app = await open()
    app.accent('#ff8800')
    expect(await app.saveEditor()).toBe(true)
    expect(app.editorView()).toMatchObject({ dirty: false, canUndo: true, outside: false })
    const written = server().list().themes[0]!
    expect(fileOf(written.source)).toMatchObject({ name: 'Lamp', accent: '#ff8800' })
    app.undo()
    expect(app.editorView()?.dirty).toBe(true)
    app.closeEditor()
    expect(app.themesView().current.dark.sides.dark?.accent).toBe('#ff8800')
  })

  it('takes another wallpaper of the app’s along', async () => {
    const app = await open()
    const { builtInTheme } = await import('@harness/themes')
    const program = Object.values(builtInTheme('pines')!.programs)[0]!
    app.change((step) => ({
      file: { ...step.file, wallpaper: { program: 'pines.glsl' } },
      programs: { ...step.programs, 'pines.glsl': program },
    }))
    expect(await app.saveEditor()).toBe(true)
    expect(server().list().themes[0]!.programs['pines.glsl']).toBe(program)
  })

  it('writes the program that was changed into its own file, of two', async () => {
    const app = await open()
    const [night, day] = ['return base;', 'return accent;'].map(
      (body) => `vec3 paint(vec2 uv, vec2 px, float t) { ${body} }`,
    ) as [string, string]
    const side = { base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }
    const file = {
      name: 'Two',
      look: 'both',
      dark: { ...side, wallpaper: { program: 'a.glsl' } },
      light: { ...side, base: '#fafafa', text: '#202020', wallpaper: { program: 'b.glsl' } },
    }
    app.change(() => ({ file, programs: { 'a.glsl': night, 'b.glsl': night } }))
    expect(await app.saveEditor()).toBe(true)
    app.change((step) => ({ programs: { ...step.programs, 'b.glsl': day } }))
    expect(await app.saveEditor()).toBe(true)
    expect(server().list().themes[0]!.programs).toMatchObject({ 'a.glsl': night, 'b.glsl': day })
  })

  it('says why it could not and keeps the changes', async () => {
    const app = await open()
    app.accent('#ff8800')
    line.host!.request.mockResolvedValueOnce({ error: 'The disk is full.' })
    expect(await app.saveEditor()).toBe(false)
    expect(app.editorView()).toMatchObject({
      dirty: true,
      busy: false,
      failed: 'The disk is full.',
    })
  })
})

describe('a file somebody else changes meanwhile', () => {
  const elsewhere = (accent: string) => {
    const { id, source } = server().list().themes[0]!
    server().save({ id, replace: true, theme: { ...fileOf(source), accent } })
  }

  it('is taken over when nothing waits here', async () => {
    const app = await open()
    elsewhere('#112299')
    expect(app.editorView()!.file['accent']).toBe('#112299')
    expect(app.editorView()).toMatchObject({ dirty: false, outside: false })
  })

  it('is offered while changes wait, and taking it is a step as well', async () => {
    const app = await open()
    app.change((step) => ({ file: withFont(step.file, 'interface', 'Verdana') }))
    elsewhere('#112299')
    expect(app.editorView()).toMatchObject({ dirty: true, outside: true })
    expect(app.editorView()!.file['fonts']).toEqual({ interface: 'Verdana' })
    app.takeOutside()
    expect(app.editorView()).toMatchObject({ dirty: false, outside: false })
    expect(app.editorView()!.file['fonts']).toBeUndefined()
    app.undo()
    expect(app.editorView()!.file['fonts']).toEqual({ interface: 'Verdana' })
  })

  it('closes when the theme is deleted', async () => {
    const app = await open()
    server().delete({ id: 'lamp' })
    expect(app.editorView()).toBeUndefined()
    expect(app.themesView().current.dark.id).toBe('syntax')
  })
})

describe('Delete', () => {
  it('takes it away at once and its files after a while, unless it is undone', async () => {
    const app = await open()
    app.closeEditor()
    const theme = app.themesView().state.list[0]!
    await app.takeThemeAway(theme)
    expect(app.themesView()).toMatchObject({ state: { list: [] }, leaving: { id: 'lamp' } })
    expect(app.themesView().selection.dark).toBe('syntax')
    expect(server().list().themes).toHaveLength(1)
    await app.bringThemeBack()
    expect(app.themesView().selection.dark).toBe('lamp')
    expect(app.themesView().state.list).toHaveLength(1)

    await app.takeThemeAway(theme)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(app.themesView().leaving).toBeUndefined()
    expect(server().list().themes).toHaveLength(0)
  })
})
