// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dark, editorLook, followTerminal, terminalTheme, themedEditor } from './surfaces'
import { resetThemeForTests, setThemePreference, startTheme } from './theme'

const LIGHT = { background: '#ffffff', foreground: '#1f1f22' }
const DARK = { background: '#000001', foreground: '#eeeeee' }

beforeEach(() => {
  localStorage.clear()
  resetThemeForTests()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  startTheme()
})
afterEach(() => {
  delete dark.terminal
  delete dark.editor
  vi.unstubAllGlobals()
})

describe('terminal', () => {
  it('gets exactly the light colours in light, and in dark while no dark set exists', () => {
    expect(terminalTheme(LIGHT)).toBe(LIGHT)
    setThemePreference('dark')
    expect(terminalTheme(LIGHT)).toBe(LIGHT)
  })

  it('switches a live terminal with the theme', () => {
    dark.terminal = DARK
    const term = { options: { theme: terminalTheme(LIGHT) } }
    const stop = followTerminal(term, LIGHT)
    setThemePreference('dark')
    expect(term.options.theme).toBe(DARK)
    setThemePreference('light')
    expect(term.options.theme).toBe(LIGHT)
    stop()
    setThemePreference('dark')
    expect(term.options.theme).toBe(LIGHT)
  })
})

describe('editor', () => {
  const lightLook = EditorView.theme({ '&': { color: 'rgb(1, 2, 3)' } })
  const darkLook = EditorView.theme({ '&': { color: 'rgb(4, 5, 6)' } })

  it('gets exactly the light look in light', () => {
    expect(editorLook(lightLook)).toBe(lightLook)
    dark.editor = darkLook
    expect(editorLook(lightLook)).toBe(lightLook)
    setThemePreference('dark')
    expect(editorLook(lightLook)).toBe(darkLook)
  })

  it('swaps a live editor’s look with the theme', () => {
    dark.editor = darkLook
    const parent = document.createElement('div')
    document.body.append(parent)
    const theme = themedEditor(lightLook)
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: 'x', extensions: [theme.extension] }),
    })
    const stop = theme.follow(view)
    const color = () => getComputedStyle(view.dom).color
    const before = color()
    const dispatch = vi.spyOn(view, 'dispatch')
    setThemePreference('dark')
    expect(dispatch).toHaveBeenCalledTimes(1)
    setThemePreference('light')
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(color()).toBe(before)
    stop()
    view.destroy()
  })
})
