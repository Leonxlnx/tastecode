// @vitest-environment happy-dom
import { HighlightStyle } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dark, editorLook, followTerminal, terminalTheme, themedEditor } from './surfaces'
import { resetThemeForTests, setThemePreference, startTheme } from './theme'

const proposed = { ...dark }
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
  delete dark.colours
  delete dark.look
  Object.assign(dark, proposed)
  vi.unstubAllGlobals()
})

describe('terminal', () => {
  it('gets exactly the light colours in light, and in dark while no dark set exists', () => {
    delete dark.terminal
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

describe('the proposed dark sets', () => {
  it('exist for the terminal and the editor, and light still gets the light ones', () => {
    expect(proposed.terminal?.background).toBe('#19191b')
    expect(proposed.colours).toBeDefined()
    expect(proposed.look).toBeDefined()
    expect(terminalTheme(LIGHT)).toBe(LIGHT)
    setThemePreference('dark')
    expect(terminalTheme(LIGHT)).toBe(proposed.terminal)
  })
})

describe('editor', () => {
  const colours = HighlightStyle.define([{ tag: t.keyword, color: 'rgb(1, 2, 3)' }])
  const darkColours = HighlightStyle.define([{ tag: t.keyword, color: 'rgb(4, 5, 6)' }])
  const look = EditorView.theme({ '&': { fontSize: '12px' } })
  const darkLook = EditorView.theme({ '&': { color: 'rgb(7, 8, 9)' } }, { dark: true })
  const parts = (ext: unknown) => ext as unknown[]

  it('gets the component’s own colours and look in light, and in dark while no dark set exists', () => {
    delete dark.colours
    delete dark.look
    expect(parts(editorLook(colours, look))).toHaveLength(2)
    expect(parts(editorLook(colours, look))[1]).toBe(look)
    setThemePreference('dark')
    expect(parts(editorLook(colours, look))).toHaveLength(2)
  })

  it('in dark swaps the syntax colours and adds the dark look after the component’s', () => {
    dark.colours = darkColours
    dark.look = darkLook
    expect(parts(editorLook(colours, look))).toHaveLength(2)
    setThemePreference('dark')
    const shown = parts(editorLook(colours, look))
    expect(shown[1]).toBe(look)
    expect(shown[2]).toBe(darkLook)
  })

  it('swaps a live editor’s look when the theme changes, and only then', () => {
    dark.colours = darkColours
    const parent = document.createElement('div')
    document.body.append(parent)
    const theme = themedEditor(colours, look)
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: 'x', extensions: [theme.extension] }),
    })
    const stop = theme.follow(view)
    const dispatch = vi.spyOn(view, 'dispatch')
    setThemePreference('dark')
    expect(dispatch).toHaveBeenCalledTimes(1)
    setThemePreference('system')
    expect(dispatch).toHaveBeenCalledTimes(2)
    setThemePreference('light')
    expect(dispatch).toHaveBeenCalledTimes(2)
    stop()
    setThemePreference('dark')
    expect(dispatch).toHaveBeenCalledTimes(2)
    view.destroy()
  })
})
