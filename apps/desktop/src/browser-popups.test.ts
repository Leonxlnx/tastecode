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
  popupTitle,
  popupWindowOptions,
} from './browser-popups.js'

describe('a page pop-up', () => {
  it('is a window.open asking for a window, not a link to a new tab', () => {
    expect(isPopupRequest('new-window')).toBe(true)
    for (const other of ['foreground-tab', 'background-tab', 'default', 'other', undefined])
      expect(isPopupRequest(other)).toBe(false)
  })

  it('opens only right after a real input, one per input', () => {
    const gate = new PopupGate()
    expect(gate.take(1_000)).toBe(false)
    gate.noteInput(1_000)
    expect(gate.take(1_500)).toBe(true)
    // The input is used up: a second window.open from the same click opens nothing.
    expect(gate.take(1_600)).toBe(false)
    gate.noteInput(10_000)
    expect(gate.take(10_000 + POPUP_GESTURE_MS + 1)).toBe(false)
    gate.noteInput(20_000)
    expect(gate.take(19_000)).toBe(false)
  })

  it('counts key and mouse presses and taps as inputs, not moves or releases', () => {
    for (const type of ['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap'])
      expect(isActivatingInput(type)).toBe(true)
    for (const type of ['mouseMove', 'mouseUp', 'mouseWheel', 'keyUp', 'char', undefined, 3])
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
