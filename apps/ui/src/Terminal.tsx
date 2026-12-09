/**
 * A terminal: xterm in the page, a shell in the host (node-pty), joined by the host's port.
 * Drawn in the design's ink on the card's white, in Geist Mono, with a palette picked to
 * read on white (xterm's own yellow and cyan vanish there). It fits its box, refitting at
 * most once a frame while the panel is resized, and takes the keys when it's `active`.
 * Loaded lazily: xterm stays out of the first chunk.
 */
import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { followTerminal, terminalTheme } from './features/theme/surfaces'
import { host } from './host'
import { PRODUCT_NAME } from './product'

const FONT = '"Geist Mono Variable", ui-monospace, Menlo, Consolas, monospace'

/** Ink on white, the ANSI colours deep enough to read on it. */
const THEME: ITheme = {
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

export function Terminal({
  cwd,
  active,
  onExit,
}: {
  cwd?: string
  active: boolean
  onExit?: (code: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  const exit = useRef(onExit)
  const activeNow = useRef(active)
  useEffect(() => {
    exit.current = onExit
  })

  useEffect(() => {
    const container = ref.current
    if (!container) return
    let disposed = false
    let unmount = () => {}

    // xterm measures the font once when it opens, so wait for Geist Mono to load first.
    void document.fonts.load(`12px ${FONT}`).finally(() => {
      if (disposed) return
      const made = mount(container, cwd, (code) => exit.current?.(code))
      term.current = made.term
      unmount = made.dispose
      if (activeNow.current) made.term.focus()
    })

    return () => {
      disposed = true
      term.current = null
      unmount()
    }
    // A terminal keeps the folder it started in.
  }, [])

  useEffect(() => {
    activeNow.current = active
    if (active) term.current?.focus()
  }, [active])

  return <div ref={ref} className="terminal" />
}

function mount(container: HTMLElement, cwd: string | undefined, onExit: (code: number) => void) {
  const term = new XTerm({
    fontFamily: FONT,
    fontSize: 12,
    lineHeight: 1.35,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorWidth: 2,
    scrollback: 5000,
    allowProposedApi: false,
    theme: terminalTheme(THEME),
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(container)

  // GPU rendering: far cheaper than the DOM renderer when output streams fast.
  try {
    const webgl = new WebglAddon()
    webgl.onContextLoss(() => webgl.dispose())
    term.loadAddon(webgl)
  } catch {
    // No WebGL: xterm keeps its DOM renderer.
  }
  fit.fit()

  // Refit at most once per frame while the panel or window is being resized. Hidden (a
  // tool not on view), it has no size to fit.
  let frame = 0
  const resizeObserver = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit()
    })
  })
  resizeObserver.observe(container)

  const unfollow = followTerminal(term, THEME)
  const teardown = () => {
    unfollow()
    cancelAnimationFrame(frame)
    resizeObserver.disconnect()
    term.dispose()
  }

  if (!host.available) {
    term.writeln(`The terminal runs in the ${PRODUCT_NAME} desktop app.`)
    return { term, dispose: teardown }
  }

  const id = crypto.randomUUID()
  const off = host.on((message) => {
    if (message.type === 'pty.data' && message.id === id) term.write(message.data)
    else if (message.type === 'pty.exit' && message.id === id) {
      term.write(`\r\n\x1b[90m[process exited with code ${message.code}]\x1b[0m\r\n`)
      onExit(message.code)
    }
  })
  const input = term.onData((data) => host.send({ type: 'pty.input', id, data }))
  const resize = term.onResize(({ cols, rows }) =>
    host.send({ type: 'pty.resize', id, cols, rows }),
  )
  host.send({ type: 'pty.open', id, cols: term.cols, rows: term.rows, ...(cwd ? { cwd } : {}) })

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
