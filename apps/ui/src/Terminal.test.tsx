// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({
  handler: undefined as ((e: KeyboardEvent) => boolean) | undefined,
  unicode: { activeVersion: '6' },
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown> = {}
    cols = 80
    rows = 24
    unicode = made.unicode
    attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean) {
      made.handler = handler
    }
    loadAddon() {}
    open() {}
    focus() {}
    writeln() {}
    write() {}
    dispose() {}
    onData() {
      return { dispose() {} }
    }
    onResize() {
      return { dispose() {} }
    }
    hasSelection() {
      return false
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss() {}
    dispose() {}
  },
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

import { Terminal } from './Terminal'

const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)

describe('Terminal keys', () => {
  beforeEach(() => {
    made.handler = undefined
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: () => Promise.resolve([]) },
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('leaves Ctrl+Tab and Ctrl+Shift+Tab to the app and keeps the shell keys', async () => {
    await act(async () => {
      createRoot(document.body.appendChild(document.createElement('div'))).render(
        <Terminal active />,
      )
    })
    // Emoji as wide as the shell counts them (terminalWidths.ts).
    expect(made.unicode.activeVersion).toBe('11')
    const handler = made.handler
    expect(handler).toBeDefined()
    // false: xterm does not take the key, and the window's tab keys see it.
    expect(handler!(key({ key: 'Tab', ctrlKey: true }))).toBe(false)
    expect(handler!(key({ key: 'Tab', ctrlKey: true, shiftKey: true }))).toBe(false)
    // Ctrl+1 to Ctrl+9 go to a tab; xterm sent Ctrl+3 to Ctrl+7 to the shell.
    expect(handler!(key({ key: '3', code: 'Digit3', ctrlKey: true }))).toBe(false)
    expect(handler!(key({ key: '9', code: 'Digit9', ctrlKey: true }))).toBe(false)
    // Real shell keys stay with the shell.
    expect(handler!(key({ key: 'k', ctrlKey: true }))).toBe(true)
    expect(handler!(key({ key: 'b', ctrlKey: true }))).toBe(true)
    expect(handler!(key({ key: 'Tab' }))).toBe(true)
    expect(handler!(key({ key: 'c', ctrlKey: true }))).toBe(true)
  })
})
