// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const copied = vi.hoisted(() => vi.fn(async (_text: string) => {}))
vi.mock('./clipboard', () => ({ copyText: copied }))

const { copiesByKey, terminalMenu } = await import('./terminalCopy')

const terminal = (text: string) => {
  let selection = text
  return {
    hasSelection: () => selection !== '',
    getSelection: () => selection,
    clearSelection: () => {
      selection = ''
    },
  }
}
const key = (init: KeyboardEventInit = {}) =>
  new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true, ...init })
const on = (platform: string) => {
  const menu = vi.fn()
  vi.stubGlobal('yolren', { platform, terminalMenu: menu })
  return menu
}

beforeEach(() => copied.mockClear())
afterEach(() => vi.unstubAllGlobals())

describe('copying out of a terminal', () => {
  it('copies what is selected on Ctrl+C, and leaves the next one to the program', () => {
    on('win32')
    const term = terminal('Error: no such file')
    const first = key()
    expect(copiesByKey(term, first)).toBe(true)
    expect(first.defaultPrevented).toBe(true)
    expect(copied).toHaveBeenCalledExactlyOnceWith('Error: no such file')
    expect(copiesByKey(term, key())).toBe(false)
    expect(copied).toHaveBeenCalledOnce()
  })

  it('copies on Ctrl+Shift+C, which never reaches the shell', () => {
    on('linux')
    expect(copiesByKey(terminal('text'), key({ key: 'C', shiftKey: true }))).toBe(true)
    expect(copied).toHaveBeenCalledExactlyOnceWith('text')
    expect(copiesByKey(terminal(''), key({ key: 'C', shiftKey: true }))).toBe(true)
    expect(copied).toHaveBeenCalledOnce()
  })

  it('leaves Ctrl+C to the program on a Mac', () => {
    on('darwin')
    expect(copiesByKey(terminal('text'), key())).toBe(false)
    expect(copied).not.toHaveBeenCalled()
  })

  it('asks for the menu of a right click, with whether anything is selected', () => {
    const box = document.createElement('div')
    const menu = on('win32')
    const stop = terminalMenu(terminal('text'), box)
    const click = () => {
      const event = new MouseEvent('contextmenu', { cancelable: true })
      box.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(click()).toBe(true)
    expect(menu).toHaveBeenCalledExactlyOnceWith(true)
    stop()
    expect(click()).toBe(false)
  })
})
