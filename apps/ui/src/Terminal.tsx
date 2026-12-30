import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { plainOutput } from './engine/chat/ansi'
import { host, windowsPty } from './host'
import { PRODUCT_NAME } from './product'
import { chosenInTerminal } from './features/shortcuts/keys'
import { terminalPaint } from './features/themes/store'
import { copiesByKey, terminalMenu } from './terminalCopy'
import { countWidths } from './terminalWidths'
import { onLook, shownLook, type Look } from './theme'

const FONT = '"Geist Mono Variable", ui-monospace, Menlo, Consolas, monospace'

const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#1f1f22',
  cursor: '#1f1f22',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(31, 31, 34, 0.13)',
  black: '#1f1f22',
  red: '#c4473a',
  green: '#2f8a4e',
  yellow: '#9a6a00',
  blue: '#2f64c4',
  magenta: '#8a48b8',
  cyan: '#1d7f86',
  white: '#8a8a90',
  brightBlack: '#6b6b70',
  brightRed: '#d65a4c',
  brightGreen: '#3a9d5c',
  brightYellow: '#b07c00',
  brightBlue: '#3f76d8',
  brightMagenta: '#9d5ccb',
  brightCyan: '#279099',
  brightWhite: '#b0b0b6',
}

const DARK: ITheme = {
  background: '#131313',
  foreground: '#e4e4e7',
  cursor: '#ececee',
  cursorAccent: '#131313',
  selectionBackground: 'rgba(236, 236, 238, 0.16)',
  black: '#3a3a40',
  red: '#ee7064',
  green: '#55c07f',
  yellow: '#e3a83e',
  blue: '#78a6f2',
  magenta: '#c08ff0',
  cyan: '#5ec4cc',
  white: '#c8c8cd',
  brightBlack: '#77777e',
  brightRed: '#f48a7f',
  brightGreen: '#72d396',
  brightYellow: '#efbd5e',
  brightBlue: '#94baf7',
  brightMagenta: '#d0a8f5',
  brightCyan: '#7ed4da',
  brightWhite: '#f4f4f5',
}

const THEMES: Record<Look, ITheme> = { light: LIGHT, dark: DARK }

/** The terminal's colours and font in a look: the app's own, or the person's theme's. */
export function terminalLook(look: Look = shownLook()): { theme: ITheme; fontFamily: string } {
  const paint = terminalPaint(look)
  return {
    theme: paint?.theme ?? THEMES[look],
    fontFamily: paint?.font ? `"${paint.font}", ${FONT}` : FONT,
  }
}

/** Draws an open terminal in the look on the page; a new font changes how much fits in it. */
export function followLook(term: XTerm, refit: () => void) {
  return onLook((look) => {
    const { theme, fontFamily } = terminalLook(look)
    term.options.theme = theme
    if (term.options.fontFamily === fontFamily) return
    term.options.fontFamily = fontFamily
    refit()
  })
}

/**
 * Keys the terminal leaves to the app. xterm turns a key it knows into input for the shell and
 * stops it there, so the app's own handler never saw Ctrl+Tab: a Terminal tab kept the keyboard
 * and a keyboard user could not leave it. No shell reads Ctrl+Tab or Ctrl+Shift+Tab, so they
 * switch tabs here too, as do Ctrl+1 to Ctrl+9 (xterm sent Ctrl+3 to Ctrl+7 to the shell as
 * old control codes that have keys of their own, Esc among them). Keys a shell does use (Ctrl+K,
 * Ctrl+B, Ctrl+T, Ctrl+W) stay with the shell. A key the person chose themselves for a shortcut
 * is the app's, unless it is a plain Ctrl and a letter.
 */
export function leftToApp(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
) {
  if (chosenInTerminal(e)) return true
  if (!e.ctrlKey || e.metaKey || e.altKey) return false
  if (e.key === 'Tab') return true
  return !e.shiftKey && /^Digit[1-9]$/.test(e.code)
}

/** A shell that ends this soon with nothing written never came up: nobody ended it. */
const MUTE_MS = 15_000

export function Terminal({
  id,
  cwd,
  run,
  active,
  takesFocus = true,
  tookOver,
  onExit,
  onAgain,
}: {
  /** The terminal's id in the host, for a pane that stops it. */
  id?: string
  cwd?: string
  /** A command line it runs in place of a shell, and ends with. */
  run?: string
  active: boolean
  /** Whether it takes the typing as it comes up. */
  takesFocus?: boolean
  /** It comes by itself in the place of one that ended. The person may have gone on typing
      elsewhere since, so it takes the typing as it comes up only if that one had it. */
  tookOver?: { typing: boolean } | undefined
  /** `mute`: it ended within its first seconds and had written nothing. `typing`: it had the
      typing as it ended. */
  onExit?: (code: number, mute: boolean, typing: boolean) => void
  /** Enter was pressed in a terminal that ended. */
  onAgain?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  const exit = useRef(onExit)
  const again = useRef(onAgain)
  const activeNow = useRef(active)
  const focuses = useRef(takesFocus)
  useEffect(() => {
    exit.current = onExit
    again.current = onAgain
    focuses.current = takesFocus
  })

  useEffect(() => {
    const container = ref.current
    if (!container) return
    let disposed = false
    let unmount = () => {}
    let moved = false
    const onFocusIn = (e: FocusEvent) => {
      if (!(e.target instanceof Node) || !container.contains(e.target)) moved = true
    }
    document.addEventListener('focusin', onFocusIn, true)

    void document.fonts.load(`12px ${terminalLook().fontFamily}`).finally(() => {
      document.removeEventListener('focusin', onFocusIn, true)
      if (disposed) return
      const made = mount(
        container,
        { id, cwd, run },
        (code, mute) => exit.current?.(code, mute, container.contains(document.activeElement)),
        () => again.current?.(),
      )
      term.current = made.term
      unmount = made.dispose
      if (activeNow.current && !moved && (tookOver?.typing ?? focuses.current)) made.term.focus()
    })

    return () => {
      disposed = true
      document.removeEventListener('focusin', onFocusIn, true)
      term.current = null
      unmount()
    }
  }, [])

  useEffect(() => {
    activeNow.current = active
    focuses.current = takesFocus
    if (active && takesFocus) term.current?.focus()
  }, [active, takesFocus])

  return <div ref={ref} className="terminal" />
}

function mount(
  container: HTMLElement,
  {
    id: idIn,
    cwd,
    run,
  }: { id: string | undefined; cwd: string | undefined; run: string | undefined },
  onExit: (code: number, mute: boolean) => void,
  onAgain: () => void,
) {
  const term = new XTerm({
    ...terminalLook(),
    fontSize: 12,
    lineHeight: 1.35,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorWidth: 2,
    scrollback: 5000,
    allowProposedApi: true,
    windowsPty: windowsPty() ?? {},
  })
  // false: xterm skips the key and it goes on to the window's own shortcuts.
  term.attachCustomKeyEventHandler((e) => !leftToApp(e) && !copiesByKey(term, e))
  const fit = new FitAddon()
  term.loadAddon(fit)
  countWidths(term)
  term.open(container)

  try {
    const webgl = new WebglAddon()
    webgl.onContextLoss(() => webgl.dispose())
    term.loadAddon(webgl)
  } catch {}
  fit.fit()

  let frame = 0
  const resizeObserver = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit()
    })
  })
  resizeObserver.observe(container)
  const stopLook = followLook(term, () => fit.fit())
  const stopMenu = terminalMenu(term, container)

  const teardown = () => {
    stopLook()
    stopMenu()
    cancelAnimationFrame(frame)
    resizeObserver.disconnect()
    term.dispose()
  }

  if (!host.available) {
    term.writeln(`The terminal runs in the ${PRODUCT_NAME} desktop app.`)
    return { term, dispose: teardown }
  }

  const id = idIn ?? crypto.randomUUID()
  const since = performance.now()
  let wrote = false
  let over = false
  const off = host.on((message) => {
    if (message.type === 'ready') term.options.windowsPty = windowsPty() ?? {}
    else if (message.type === 'pty.data' && message.id === id) {
      // Not what sets the terminal up (colours, modes, its title), which comes before a shell.
      wrote ||= plainOutput(message.data).trim() !== ''
      term.write(message.data)
    } else if (message.type === 'pty.exit' && message.id === id) {
      over = true
      const how = message.code === 0 ? 'Ended' : `Ended with error ${message.code}`
      term.write(`\r\n\x1b[90m${how}. Press Enter to start again.\x1b[0m\r\n`)
      onExit(message.code, !wrote && performance.now() - since < MUTE_MS)
    }
  })
  const input = term.onData((data) => {
    if (!over) host.send({ type: 'pty.input', id, data })
    else if (data === '\r') onAgain()
  })
  const resize = term.onResize(({ cols, rows }) =>
    host.send({ type: 'pty.resize', id, cols, rows }),
  )
  host.send({
    type: 'pty.open',
    id,
    cols: term.cols,
    rows: term.rows,
    ...(cwd ? { cwd } : {}),
    ...(run ? { run } : {}),
  })

  return {
    term,
    dispose: () => {
      host.send({ type: 'pty.close', id })
      off()
      input.dispose()
      resize.dispose()
      teardown()
    },
  }
}
