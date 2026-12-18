import { describe, expect, it, vi } from 'vitest'
import {
  browserShortcut,
  forwardBrowserShortcuts,
  isBrowserShortcutMessage,
  isWindowKey,
  isWindowKeyMessage,
  parseWindowChords,
  type BrowserShortcutInput,
  type WindowChord,
} from './browser-shortcuts.js'

const key = (
  value: string,
  modifiers: Partial<Omit<BrowserShortcutInput, 'key'>> = {},
): BrowserShortcutInput => ({
  type: 'keyDown',
  key: value,
  control: false,
  meta: false,
  alt: false,
  shift: false,
  ...modifiers,
})

describe('browser shortcuts in a guest page', () => {
  it('maps the Windows and Linux browser keys', () => {
    expect(browserShortcut(key('ArrowLeft', { alt: true }), 'win32')).toBe('back')
    expect(browserShortcut(key('ArrowRight', { alt: true }), 'linux')).toBe('forward')
    expect(browserShortcut(key('r', { control: true }), 'win32')).toBe('reload')
    expect(browserShortcut(key('R', { control: true }), 'win32')).toBe('reload')
    expect(browserShortcut(key('F5'), 'win32')).toBe('reload')
    expect(browserShortcut(key('l', { control: true }), 'win32')).toBe('address')
    expect(browserShortcut(key('w', { control: true }), 'win32')).toBe('close')
  })

  it('maps the macOS Cmd keys and leaves caret movement to the page', () => {
    expect(browserShortcut(key('[', { meta: true }), 'darwin')).toBe('back')
    expect(browserShortcut(key('ü', { meta: true, code: 'BracketLeft' }), 'darwin')).toBe('back')
    expect(browserShortcut(key(']', { meta: true }), 'darwin')).toBe('forward')
    expect(browserShortcut(key('r', { meta: true }), 'darwin')).toBe('reload')
    expect(browserShortcut(key('l', { meta: true }), 'darwin')).toBe('address')
    expect(browserShortcut(key('w', { meta: true }), 'darwin')).toBe('close')
    // Option+Left jumps a word and Cmd+Left goes to the line start in a field.
    expect(browserShortcut(key('ArrowLeft', { alt: true }), 'darwin')).toBeUndefined()
    expect(browserShortcut(key('ArrowLeft', { meta: true }), 'darwin')).toBeUndefined()
    expect(browserShortcut(key('r', { control: true }), 'darwin')).toBeUndefined()
    expect(browserShortcut(key('F5'), 'darwin')).toBeUndefined()
  })

  it('reloads past the cache with Ctrl+Shift+R or Ctrl+F5, and Cmd+Shift+R on macOS', () => {
    expect(browserShortcut(key('R', { control: true, shift: true }), 'win32')).toBe('hardReload')
    expect(browserShortcut(key('F5', { control: true }), 'win32')).toBe('hardReload')
    expect(browserShortcut(key('R', { meta: true, shift: true }), 'darwin')).toBe('hardReload')
    expect(browserShortcut(key('R', { control: true, shift: true }), 'darwin')).toBeUndefined()
    expect(browserShortcut(key('L', { control: true, shift: true }), 'win32')).toBeUndefined()
  })

  it('finds in the page and zooms the page while it has focus', () => {
    expect(browserShortcut(key('f', { control: true }), 'win32')).toBe('find')
    expect(browserShortcut(key('f', { meta: true }), 'darwin')).toBe('find')
    expect(browserShortcut(key('=', { control: true }), 'win32')).toBe('zoomIn')
    // Ctrl++ on a US keyboard is Ctrl+Shift+=; on a German one the + key has no Shift.
    expect(browserShortcut(key('+', { control: true, shift: true }), 'win32')).toBe('zoomIn')
    expect(browserShortcut(key('+', { control: true }), 'win32')).toBe('zoomIn')
    expect(browserShortcut(key('-', { control: true }), 'linux')).toBe('zoomOut')
    expect(browserShortcut(key('0', { control: true }), 'win32')).toBe('zoomReset')
    expect(browserShortcut(key('=', { meta: true }), 'darwin')).toBe('zoomIn')
    expect(browserShortcut(key('0', { meta: true }), 'darwin')).toBe('zoomReset')
    // Ctrl+Insert (the numpad 0 without Num Lock) still copies.
    expect(browserShortcut(key('Insert', { control: true, code: 'Numpad0' }), 'win32')).toBe(
      undefined,
    )
    expect(browserShortcut(key('f', { control: true, alt: true }), 'win32')).toBeUndefined()
    expect(browserShortcut(key('F', { control: true, shift: true }), 'win32')).toBeUndefined()
    expect(browserShortcut(key('f', { control: true }), 'darwin')).toBeUndefined()
  })

  it('leaves every other key to the page', () => {
    for (const input of [
      key('l'),
      key('ArrowLeft'),
      key('w', { control: true, alt: true }),
      key('ArrowLeft', { alt: true, control: true }),
      key('F5', { control: true, alt: true }),
      key('r', { control: true, shift: true, alt: true }),
      key('t', { control: true }),
      key('[', { control: true }),
    ]) {
      expect(browserShortcut(input, 'win32')).toBeUndefined()
    }
    expect(browserShortcut(key('w', { control: true, meta: true }), 'win32')).toBeUndefined()
  })

  it('validates the message the renderer receives', () => {
    expect(isBrowserShortcutMessage({ guestId: 12, action: 'back' })).toBe(true)
    expect(isBrowserShortcutMessage({ guestId: 12, action: 'quit' })).toBe(false)
    expect(isBrowserShortcutMessage({ guestId: 0, action: 'back' })).toBe(false)
    expect(isBrowserShortcutMessage({ guestId: 1.5, action: 'back' })).toBe(false)
    expect(isBrowserShortcutMessage({ guestId: '12', action: 'back' })).toBe(false)
    expect(isBrowserShortcutMessage({ guestId: 12, action: 'back', url: 'x' })).toBe(false)
    expect(isBrowserShortcutMessage(['back'])).toBe(false)
    expect(isBrowserShortcutMessage(null)).toBe(false)
  })
})

describe('forwarding guest keys to the window', () => {
  const setup = (destroyed = false) => {
    let listener:
      ((event: { preventDefault(): void }, input: BrowserShortcutInput) => void) | undefined
    const guest = {
      id: 42,
      on: vi.fn((_event: 'before-input-event', next: typeof listener) => {
        listener = next
      }),
    }
    const embedder = { isDestroyed: () => destroyed, send: vi.fn() }
    forwardBrowserShortcuts(guest, embedder, 'win32', () => APP_KEYS)
    const press = (input: BrowserShortcutInput) => {
      const event = { preventDefault: vi.fn() }
      listener!(event, input)
      return event.preventDefault
    }
    return { embedder, press }
  }

  it('takes a Browser key from the page and names the guest it came from', () => {
    const { embedder, press } = setup()
    expect(press(key('w', { control: true }))).toHaveBeenCalledOnce()
    expect(embedder.send).toHaveBeenCalledWith('harness:browserShortcut', {
      guestId: 42,
      action: 'close',
    })
  })

  it('lets ordinary typing and key releases through untouched', () => {
    const { embedder, press } = setup()
    expect(press(key('a'))).not.toHaveBeenCalled()
    expect(press({ ...key('w', { control: true }), type: 'keyUp' })).not.toHaveBeenCalled()
    expect(embedder.send).not.toHaveBeenCalled()
  })

  it('swallows a held key without repeating the action', () => {
    const { embedder, press } = setup()
    expect(press(key('w', { control: true, isAutoRepeat: true }))).toHaveBeenCalledOnce()
    expect(embedder.send).not.toHaveBeenCalled()
  })

  it('sends nothing to a window that is gone', () => {
    const { embedder, press } = setup(true)
    expect(press(key('F5'))).toHaveBeenCalledOnce()
    expect(embedder.send).not.toHaveBeenCalled()
  })

  it("takes the window's own keys from the page and sends them back to the window", () => {
    const { embedder, press } = setup()
    expect(press(key('Tab', { control: true, code: 'Tab' }))).toHaveBeenCalledOnce()
    expect(press(key('t', { control: true, code: 'KeyT' }))).toHaveBeenCalledOnce()
    expect(embedder.send).toHaveBeenNthCalledWith(1, 'harness:windowKey', {
      key: 'Tab',
      code: 'Tab',
      control: true,
      meta: false,
      alt: false,
      shift: false,
      repeat: false,
    })
    expect(embedder.send).toHaveBeenLastCalledWith(
      'harness:windowKey',
      expect.objectContaining({ key: 't', control: true }),
    )
  })

  it('keeps the Browser key where a window key is the same press', () => {
    const { embedder, press } = setup()
    press(key('w', { control: true }))
    expect(embedder.send).toHaveBeenCalledOnce()
    expect(embedder.send).toHaveBeenCalledWith('harness:browserShortcut', {
      guestId: 42,
      action: 'close',
    })
  })

  it("leaves the page every key that is not the window's", () => {
    const { embedder, press } = setup()
    expect(press(key('c', { control: true }))).not.toHaveBeenCalled()
    // Not the window's from a page: an editor's bold and italic, a site's command palette.
    for (const letter of ['k', 'b', 'i', 'j'])
      expect(press(key(letter, { control: true }))).not.toHaveBeenCalled()
    expect(press(key('k'))).not.toHaveBeenCalled()
    expect(press(key('Tab'))).not.toHaveBeenCalled()
    expect(embedder.send).not.toHaveBeenCalled()
  })
})

// What the window sends (apps/ui appKeys.ts windowChords) plus one Alt chord for the matching.
const APP_KEYS: WindowChord[] = [
  { mod: 'primary', key: 't' },
  { mod: 'primary', key: 'n' },
  { mod: 'primary', key: ',' },
  { mod: 'primary', key: 'w' },
  { mod: 'primary', code: 'Digit1' },
  { mod: 'primary', key: 'b', alt: true },
  { mod: 'control', key: 'tab' },
  { mod: 'control', key: 'tab', shift: true },
]

describe("the window's own keys", () => {
  it('match the press exactly, with Shift and Alt as given', () => {
    expect(isWindowKey(key('T', { control: true }), APP_KEYS, 'win32')).toBe(true)
    expect(isWindowKey(key('t', { control: true, shift: true }), APP_KEYS, 'win32')).toBe(false)
    expect(isWindowKey(key('t', { control: true, alt: true }), APP_KEYS, 'win32')).toBe(false)
    expect(isWindowKey(key('Tab', { control: true, shift: true }), APP_KEYS, 'win32')).toBe(true)
    expect(isWindowKey(key('b', { control: true, alt: true }), APP_KEYS, 'win32')).toBe(true)
  })

  it('match a physical key by its code, whatever the layout types there', () => {
    expect(isWindowKey(key('&', { control: true, code: 'Digit1' }), APP_KEYS, 'win32')).toBe(true)
    expect(isWindowKey(key('1', { control: true, code: 'Numpad1' }), APP_KEYS, 'win32')).toBe(false)
  })

  it('leave AltGr characters to the page (AltGr is Ctrl+Alt on Windows)', () => {
    expect(
      isWindowKey(key('{', { control: true, alt: true, code: 'KeyB' }), APP_KEYS, 'win32'),
    ).toBe(false)
  })

  it('use Cmd on macOS, but Ctrl for the tab keys there too', () => {
    expect(isWindowKey(key('t', { meta: true }), APP_KEYS, 'darwin')).toBe(true)
    expect(isWindowKey(key('t', { control: true }), APP_KEYS, 'darwin')).toBe(false)
    expect(isWindowKey(key('Tab', { control: true }), APP_KEYS, 'darwin')).toBe(true)
    expect(isWindowKey(key('Tab', { meta: true }), APP_KEYS, 'darwin')).toBe(false)
  })

  it('are read only from a well-formed list', () => {
    expect(parseWindowChords([{ mod: 'primary', key: 'K' }])).toEqual([
      { mod: 'primary', key: 'k', shift: false, alt: false },
    ])
    expect(parseWindowChords([{ mod: 'primary', code: 'Digit1', shift: true }])).toEqual([
      { mod: 'primary', code: 'Digit1', shift: true, alt: false },
    ])
    expect(parseWindowChords([{ mod: 'primary' }])).toBeUndefined()
    expect(parseWindowChords([{ mod: 'super', key: 'k' }])).toBeUndefined()
    expect(parseWindowChords([{ mod: 'primary', key: 'k', run: 'x' }])).toBeUndefined()
    expect(parseWindowChords([{ mod: 'primary', key: 'k', shift: 'yes' }])).toBeUndefined()
    expect(parseWindowChords({ mod: 'primary', key: 'k' })).toBeUndefined()
    expect(
      parseWindowChords(Array.from({ length: 201 }, () => ({ mod: 'primary', key: 'k' }))),
    ).toBeUndefined()
  })

  it('come back to the window only as a well-formed key', () => {
    const sent = {
      key: 'k',
      code: 'KeyK',
      control: true,
      meta: false,
      alt: false,
      shift: false,
      repeat: false,
    }
    expect(isWindowKeyMessage(sent)).toBe(true)
    expect(isWindowKeyMessage({ ...sent, extra: 1 })).toBe(false)
    expect(isWindowKeyMessage({ ...sent, control: 'yes' })).toBe(false)
    expect(isWindowKeyMessage({ ...sent, key: '' })).toBe(false)
  })
})
