import { describe, expect, it } from 'vitest'
import {
  isActivatingInput,
  isDetachedPopupRequest,
  isFromMainFrame,
  isPopupRequest,
  KEY_HELD_MS,
  LINK_GESTURE_MS,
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
  popupWindowProblem,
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

  it('says whether an input is still there to act on, without using it up', () => {
    const gate = new PopupGate()
    expect(gate.recent(0)).toBe(false)
    gate.noteInput({ type: 'mouseDown' }, 1_000)
    expect(gate.recent(1_200)).toBe(true)
    expect(gate.recent(1_300)).toBe(true)
    expect(gate.take(1_300)).toBe(true)
    // Used by a pop-up: nothing else is opened for that input.
    expect(gate.recent(1_400)).toBe(false)
    gate.noteInput({ type: 'mouseDown' }, 5_000)
    expect(gate.recent(5_000 + POPUP_GESTURE_MS)).toBe(true)
    expect(gate.recent(5_000 + POPUP_GESTURE_MS + 1)).toBe(false)
    expect(gate.recent(4_999)).toBe(false)
    gate.noteInput({ type: 'mouseDown' }, 9_000)
    gate.reset()
    expect(gate.recent(9_001)).toBe(false)
  })

  it('gives an input back once, as old as it is, and not over a newer one', () => {
    const gate = new PopupGate()
    const click = { type: 'mouseDown' }
    gate.giveBack()
    expect(gate.givenBack).toBe(false)
    gate.noteInput(click, 1_000)
    expect(gate.take(1_100)).toBe(true)
    gate.giveBack()
    expect(gate.givenBack).toBe(true)
    expect(gate.recent(1_000 + POPUP_GESTURE_MS + 1)).toBe(false)
    expect(gate.take(1_200)).toBe(true)
    // The next input is a new one, whatever the last was taken for.
    gate.noteInput(click, 2_000)
    expect(gate.givenBack).toBe(false)
    gate.giveBack()
    expect(gate.givenBack).toBe(false)
    // Nor does it come back to the next document.
    expect(gate.take(2_000)).toBe(true)
    gate.reset()
    gate.giveBack()
    expect(gate.recent(2_001)).toBe(false)
  })

  it('counts an input for the gate’s own time: a second for a window, Chromium’s five for a page', () => {
    expect(LINK_GESTURE_MS).toBe(5_000)
    const page = new PopupGate(LINK_GESTURE_MS)
    page.noteInput({ type: 'mouseDown' }, 1_000)
    expect(page.recent(5_000)).toBe(true)
    expect(page.recent(1_000 + LINK_GESTURE_MS)).toBe(true)
    expect(page.recent(1_000 + LINK_GESTURE_MS + 1)).toBe(false)
    const window = new PopupGate()
    window.noteInput({ type: 'mouseDown' }, 1_000)
    expect(window.recent(1_000 + POPUP_GESTURE_MS + 1)).toBe(false)
  })

  it('keeps a window’s key held until its key-up, a click or a new document', () => {
    const gate = new PopupGate()
    const enter = { type: 'keyDown', keyCode: 'Enter' }
    gate.noteInput(enter, 1_000)
    expect(gate.take(1_000)).toBe(true)
    // A key-down without its repeat flag, long after: no new press for a window.
    gate.noteInput(enter, 1_000 + KEY_HELD_MS * 10)
    expect(gate.recent(1_000 + KEY_HELD_MS * 10)).toBe(false)
    gate.noteInput({ type: 'keyUp', keyCode: 'Enter' }, 60_000)
    gate.noteInput(enter, 60_100)
    expect(gate.take(60_100)).toBe(true)
  })

  it('counts the next press of a key whose key-up never came', () => {
    const gate = new PopupGate(POPUP_GESTURE_MS, KEY_HELD_MS)
    const enter = { type: 'keyDown', keyCode: 'Enter' }
    gate.noteInput(enter, 1_000)
    expect(gate.take(1_000)).toBe(true)
    // The second key-down event of the same press is no new press.
    gate.noteInput({ type: 'rawKeyDown', keyCode: 'Enter' }, 1_010)
    expect(gate.recent(1_010)).toBe(false)
    // Its key-up was lost: after KEY_HELD_MS a new press of that key counts again.
    gate.noteInput(enter, 1_000 + KEY_HELD_MS)
    expect(gate.take(1_000 + KEY_HELD_MS)).toBe(true)
    // A key-up ends the key at once.
    gate.noteInput(enter, 20_000)
    gate.take(20_000)
    gate.noteInput({ type: 'keyUp', keyCode: 'Enter' }, 20_050)
    gate.noteInput(enter, 20_100)
    expect(gate.take(20_100)).toBe(true)
    // A new document forgets the keys the last one never saw go up.
    gate.noteInput(enter, 30_000)
    gate.take(30_000)
    gate.reset()
    gate.noteInput(enter, 30_200)
    expect(gate.take(30_200)).toBe(true)
    // A held key's repeats never count.
    gate.noteInput({ ...enter, modifiers: ['isautorepeat'] }, 40_000)
    expect(gate.recent(40_000)).toBe(false)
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
      safeDialogs: true,
    })
    expect(options.webPreferences).not.toHaveProperty('preload')
    expect(options.webPreferences).not.toHaveProperty('partition')
    expect(options.show).toBe(false)
    expect(options.title).toBe('https://a.test')
  })

  // Electron 43.4.0, lib/browser/parse-features-string.ts: the window keys and web preferences a
  // page's window.open features string can set, which Electron's own window would merge in.
  const PAGE_WINDOW_KEYS = [
    'x',
    'y',
    'width',
    'height',
    'minWidth',
    'minHeight',
    'opacity',
    'show',
    'center',
    'useContentSize',
    'frame',
    'transparent',
    'hasShadow',
    'movable',
    'closable',
    'focusable',
    'minimizable',
    'maximizable',
    'fullscreenable',
    'alwaysOnTop',
    'skipTaskbar',
    'modal',
    'acceptFirstMouse',
    'autoHideMenuBar',
    'enableLargerThanScreen',
    'paintWhenInitiallyHidden',
    'roundedCorners',
    'thickFrame',
    'disableAutoHideCursor',
    'hiddenInMissionControl',
    'title',
    'backgroundColor',
    'titleBarStyle',
  ] as const
  const PAGE_WEB_PREFERENCES = [
    'zoomFactor',
    'nodeIntegration',
    'javascript',
    'contextIsolation',
    'webviewTag',
  ] as const

  it('sets every window key a page’s features string could, to a normal framed opaque window', () => {
    const options = popupWindowOptions(
      { x: 10, y: 20, width: 500, height: 600 },
      'https://a.test',
      400,
    )
    for (const key of PAGE_WINDOW_KEYS) expect(options, key).toHaveProperty(key)
    for (const key of PAGE_WEB_PREFERENCES) expect(options.webPreferences, key).toHaveProperty(key)
    expect(options).toMatchObject({
      frame: true,
      titleBarStyle: 'default',
      titleBarOverlay: false,
      transparent: false,
      opacity: 1,
      alwaysOnTop: false,
      closable: true,
      movable: true,
      resizable: true,
      focusable: true,
      skipTaskbar: false,
      kiosk: false,
      fullscreen: false,
      fullscreenable: false,
      modal: false,
      hasShadow: true,
      thickFrame: true,
      enableLargerThanScreen: false,
      minWidth: 400,
      minHeight: POPUP_MIN_SIZE.height,
      backgroundColor: '#ffffff',
      x: 10,
      y: 20,
    })
    expect(options.webPreferences).toMatchObject({ zoomFactor: 1, javascript: true })
    expect(options).not.toHaveProperty('parent')
    // Even merged the way Electron merges (the page's keys first, ours on top), the page's
    // hostile values are gone.
    const hostile = Object.fromEntries(PAGE_WINDOW_KEYS.map((key) => [key, 'PAGE']))
    const merged = { ...hostile, ...options }
    for (const key of PAGE_WINDOW_KEYS) expect(merged[key], key).not.toBe('PAGE')
  })

  describe('the window as made', () => {
    const good = () => ({
      getBounds: () => ({ x: 0, y: 0, width: 516, height: 639 }),
      getContentBounds: () => ({ x: 8, y: 31, width: 500, height: 600 }),
      getContentSize: () => [500, 600],
      getOpacity: () => 1,
      isAlwaysOnTop: () => false,
      isClosable: () => true,
      isMovable: () => true,
      isFocusable: () => true,
      isKiosk: () => false,
      isFullScreen: () => false,
      isModal: () => false,
      getBackgroundColor: () => '#FFFFFF',
    })

    it('passes a normal framed opaque window within the limits', () => {
      expect(popupWindowProblem(good(), 'win32')).toBeUndefined()
      expect(
        popupWindowProblem({ ...good(), getBackgroundColor: () => '#FFFFFFFF' }, 'darwin'),
      ).toBeUndefined()
    })

    it('names what is wrong with a window that does not look as required', () => {
      const cases: [Partial<ReturnType<typeof good>>, string][] = [
        [{ getContentBounds: () => ({ x: 0, y: 0, width: 516, height: 639 }) }, 'no title bar'],
        [{ getOpacity: () => 0 }, 'not opaque'],
        [{ getOpacity: () => 0.99 }, 'not opaque'],
        [{ getBackgroundColor: () => '#00FFFFFF' }, 'transparent background'],
        [{ getBackgroundColor: () => '#80000000' }, 'transparent background'],
        [{ isAlwaysOnTop: () => true }, 'always on top'],
        [{ isClosable: () => false }, 'not closable'],
        [{ isMovable: () => false }, 'not movable'],
        [{ isFocusable: () => false }, 'not focusable'],
        [{ isKiosk: () => true }, 'full screen'],
        [{ isFullScreen: () => true }, 'full screen'],
        [{ isModal: () => true }, 'modal'],
        [{ getContentSize: () => [POPUP_MIN_SIZE.width - 1, 600] }, 'outside the size limits'],
        [{ getContentSize: () => [500, POPUP_MAX_SIZE.height + 1] }, 'outside the size limits'],
        [{ getContentSize: () => [POPUP_MAX_SIZE.width + 1, 600] }, 'outside the size limits'],
      ]
      for (const [change, problem] of cases)
        expect(popupWindowProblem({ ...good(), ...change }, 'win32'), problem).toBe(problem)
    })

    it('does not measure the title bar on Linux, where the window manager draws the frame', () => {
      const flat = { ...good(), getContentBounds: () => ({ x: 0, y: 0, width: 516, height: 639 }) }
      expect(popupWindowProblem(flat, 'linux')).toBeUndefined()
      expect(popupWindowProblem({ ...flat, getOpacity: () => 0 }, 'linux')).toBe('not opaque')
      // Nor for a window on no display (Windows reports no frame there); the rest still counts.
      expect(popupWindowProblem(flat, 'win32', false)).toBeUndefined()
      expect(popupWindowProblem({ ...flat, isAlwaysOnTop: () => true }, 'win32', false)).toBe(
        'always on top',
      )
    })
  })

  it('treats noopener and noreferrer, in any spelling, as a request for no window', () => {
    for (const features of ['popup,noopener', 'noreferrer', 'width=500, NoOpener=1', 'noopener=no'])
      expect(isDetachedPopupRequest(features), features).toBe(true)
    for (const features of ['popup,width=500,height=600', '', undefined])
      expect(isDetachedPopupRequest(features)).toBe(false)
  })

  it('ties a request to the main frame only by its referrer’s origin, failing closed', () => {
    expect(isFromMainFrame('https://a.test/page?x=1', 'https://a.test')).toBe(true)
    expect(isFromMainFrame('https://a.test/', 'https://a.test')).toBe(true)
    // A frame of another site on the page, or a sub-domain, is someone else.
    expect(isFromMainFrame('https://ads.test/frame', 'https://a.test')).toBe(false)
    expect(isFromMainFrame('https://x.a.test/', 'https://a.test')).toBe(false)
    expect(isFromMainFrame('http://a.test/', 'https://a.test')).toBe(false)
    // No referrer (a no-referrer policy), an opaque one or no main-frame origin: no.
    for (const referrer of ['', undefined, 'about:blank', 'data:text/html,x'])
      expect(isFromMainFrame(referrer, 'https://a.test')).toBe(false)
    expect(isFromMainFrame('https://a.test/', undefined)).toBe(false)
    expect(isFromMainFrame('https://a.test/', 'null')).toBe(false)
  })
})
