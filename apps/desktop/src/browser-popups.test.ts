import { describe, expect, it } from 'vitest'
import {
  isActivatingInput,
  isPopupRequest,
  POPUP_DEFAULT_SIZE,
  POPUP_GESTURE_MS,
  POPUP_MAX_SIZE,
  POPUP_MIN_SIZE,
  popupBounds,
  popupFeatures,
  PopupGate,
  popupMinWidth,
  popupTitle,
  popupWindowOptions,
  siteTail,
  TITLE_CHAR_PX,
  TITLE_FRAME_PX,
} from './browser-popups.js'

describe('a page pop-up', () => {
  it('is a window.open asking for a window, not a link to a new tab', () => {
    expect(isPopupRequest('new-window')).toBe(true)
    for (const other of ['foreground-tab', 'background-tab', 'default', 'other', undefined])
      expect(isPopupRequest(other)).toBe(false)
  })

  it('opens only right after a real input, one per input', () => {
    const gate = new PopupGate()
    const click = { type: 'mouseDown' }
    expect(gate.take(1_000)).toBe(false)
    gate.noteInput(click, 1_000)
    expect(gate.take(1_500)).toBe(true)
    // The input is used up: a second window.open from the same click opens nothing.
    expect(gate.take(1_600)).toBe(false)
    gate.noteInput(click, 10_000)
    expect(gate.take(10_000 + POPUP_GESTURE_MS + 1)).toBe(false)
    gate.noteInput(click, 20_000)
    expect(gate.take(19_000)).toBe(false)
  })

  it('keeps the time after an input short', () => {
    // A pop-up opened from the click handler itself arrives within milliseconds.
    expect(POPUP_GESTURE_MS).toBeLessThanOrEqual(1_000)
    const gate = new PopupGate()
    gate.noteInput({ type: 'mouseDown' }, 0)
    expect(gate.take(1_001)).toBe(false)
  })

  it('a gesture on one document never opens a pop-up for the next', () => {
    const gate = new PopupGate()
    gate.noteInput({ type: 'mouseDown' }, 0)
    // The click followed a link: the next page loads and calls window.open on its own.
    gate.reset()
    expect(gate.take(100)).toBe(false)
  })

  it('a key held down counts once: no repeats, not the second event of the same press', () => {
    const gate = new PopupGate()
    const down = { type: 'rawKeyDown', keyCode: 'Enter' }
    gate.noteInput(down, 0)
    expect(gate.take(1)).toBe(true)
    // Chromium's keyDown for the same press, then the repeats while it is held.
    gate.noteInput({ type: 'keyDown', keyCode: 'Enter' }, 2)
    gate.noteInput({ ...down, modifiers: ['isautorepeat'] }, 30)
    gate.noteInput(down, 60)
    expect(gate.take(61)).toBe(false)
    // Released and pressed again: a new input.
    gate.noteInput({ type: 'keyUp', keyCode: 'Enter' }, 90)
    gate.noteInput(down, 120)
    expect(gate.take(121)).toBe(true)
  })

  it('counts key and mouse presses and touches ending as inputs, not moves or releases', () => {
    for (const type of ['mouseDown', 'rawKeyDown', 'keyDown', 'touchEnd'])
      expect(isActivatingInput(type)).toBe(true)
    for (const type of [
      'mouseMove',
      'mouseUp',
      'mouseWheel',
      'keyUp',
      'char',
      'touchStart',
      undefined,
      3,
    ])
      expect(isActivatingInput(type)).toBe(false)
  })

  it('reads the size asked for', () => {
    expect(popupFeatures('popup,width=480,height=640,left=10')).toEqual({ width: 480, height: 640 })
    expect(popupFeatures('innerWidth=300, innerHeight = 200')).toEqual({ width: 300, height: 200 })
    expect(popupFeatures('width=abc')).toEqual({})
    expect(popupFeatures(undefined)).toEqual({})
  })

  it('keeps the size within sane limits and centres it on the app window', () => {
    const parent = { x: 100, y: 50, width: 1200, height: 800 }
    expect(popupBounds('width=500,height=600', parent)).toEqual({
      x: 450,
      y: 150,
      width: 500,
      height: 600,
    })
    expect(popupBounds('', parent)).toMatchObject(POPUP_DEFAULT_SIZE)
    expect(popupBounds('width=10,height=10', parent)).toMatchObject(POPUP_MIN_SIZE)
    expect(popupBounds('width=99999,height=99999', parent)).toMatchObject(POPUP_MAX_SIZE)
    expect(
      popupBounds('width=99999,height=99999', parent, { width: 800, height: 500 }),
    ).toMatchObject({ width: 800, height: 500 })
    // Follows the app window wherever it is (the off-screen test window too).
    expect(
      popupBounds('width=500,height=600', { x: -32000, y: -32000, width: 1000, height: 800 }),
    ).toEqual({ x: -31750, y: -31900, width: 500, height: 600 })
  })

  it('always shows the end of the host, however long the host is', () => {
    const spoof = `https://accounts.google.com.${'x'.repeat(60)}.${'y'.repeat(60)}.evil.example/signin`
    // The narrowest window for that site still shows its own name after the "…".
    const least = popupMinWidth(spoof)
    expect(siteTail(spoof)).toBe('evil.example')
    for (const width of [least, 500, 1000]) {
      const title = popupTitle(spoof, width)
      expect(title.startsWith('…')).toBe(true)
      expect(title.endsWith('evil.example')).toBe(true)
      expect(title).not.toContain('google')
      expect(title.length).toBeLessThanOrEqual(Math.floor((width - TITLE_FRAME_PX) / TITLE_CHAR_PX))
    }
    // A name that fits keeps its origin; one that almost fits drops only the scheme.
    expect(popupTitle('https://id.example.com/x', 500)).toBe('https://id.example.com')
    expect(popupTitle('https://login.microsoftonline.com/x', 500)).toBe('login.microsoftonline.com')
    expect(siteTail('https://a.b.example.co.uk/')).toBe('example.co.uk')
    expect(siteTail('http://127.0.0.1:4690/x')).toBe('127.0.0.1:4690')
    expect(siteTail('http://a.evil.localhost:4690/x')).toBe('evil.localhost:4690')
    // The window is made wide enough for it.
    expect(popupBounds('width=320,height=400', undefined, undefined, least).width).toBe(least)
  })

  it('shows the page origin as its title', () => {
    expect(popupTitle('https://accounts.example.com/signin?x=1#y')).toBe(
      'https://accounts.example.com',
    )
    expect(popupTitle('http://127.0.0.1:4690/popup')).toBe('http://127.0.0.1:4690')
    expect(popupTitle('about:blank')).toBe('')
    expect(popupTitle('not a url')).toBe('')
  })

  it('locks the window down like a tab: sandboxed, isolated, no Node, no webviews', () => {
    const options = popupWindowOptions({ x: 0, y: 0, width: 500, height: 600 }, 'https://a.test')
    expect(options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    })
    expect(options.webPreferences).not.toHaveProperty('preload')
    expect(options.webPreferences).not.toHaveProperty('partition')
    expect(options.show).toBe(false)
    expect(options.title).toBe('https://a.test')
  })
})
