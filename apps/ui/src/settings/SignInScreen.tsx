/**
 * Settings › Agents, under an account whose agent signs in through its own command-line tool:
 * that tool's terminal while it runs (TasteCode's server runs it, `providers.launch`), so what
 * it asks for can be read and answered here, whatever it prints: a code and a page to confirm
 * it on, a menu, a key to paste, a whole screen of its own. The code and the page it opened
 * are said over it as well, so a code printed in a long line isn't missed. Loaded only while
 * such a sign-in runs (it brings the terminal with it).
 */
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { AgentId, SignInTerminal } from '@yolren/contracts'
import { useEffect, useRef } from 'react'
import { sizeSignIn, typeSignIn } from '../agents'
import { windowsPty } from '../host'
import { TERMINAL_FONT, THEMES } from '../Terminal'
import { copiesByKey, terminalMenu } from '../terminalCopy'
import { onLook, shownLook } from '../theme'
import '../styles/features/agentset.css'

/** Opens a page in your browser (the desktop shell sends a window.open there). */
const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** The lines it shows: enough for a sign-in's menu or a code, small enough for a row. */
const ROWS = 12

export default function SignInScreen({
  agent,
  account,
  terminal,
  label,
  note,
}: {
  agent: AgentId
  account: string
  terminal: SignInTerminal
  /** What the terminal is called for a screen reader. */
  label?: string
  /** One plain line over the terminal saying what it is (a limit reset's). */
  note?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  /** Where in everything the tool printed this terminal has written up to. */
  const written = useRef(0)

  useEffect(() => {
    const container = box.current
    if (!container) return
    const made = new XTerm({
      fontFamily: TERMINAL_FONT,
      fontSize: 12,
      lineHeight: 1.35,
      rows: ROWS,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      scrollback: 1000,
      allowProposedApi: false,
      theme: THEMES[shownLook()],
      windowsPty: windowsPty() ?? {},
    })
    made.attachCustomKeyEventHandler((e) => !copiesByKey(made, e))
    const stopMenu = terminalMenu(made, container)
    const fit = new FitAddon()
    made.loadAddon(fit)
    made.open(container)
    const size = () => {
      if (container.clientWidth <= 0) return
      const cols = fit.proposeDimensions()?.cols
      if (cols && cols !== made.cols) made.resize(cols, ROWS)
    }
    size()
    term.current = made
    written.current = 0
    const input = made.onData((data) => typeSignIn(agent, account, data))
    // The tool draws for the size it's shown at (it started wider, for its links).
    const resized = made.onResize(({ cols, rows }) => sizeSignIn(agent, account, cols, rows))
    sizeSignIn(agent, account, made.cols, made.rows)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(size)
    })
    observer.observe(container)
    const stopLook = onLook((look) => {
      made.options.theme = THEMES[look]
    })
    return () => {
      stopLook()
      stopMenu()
      cancelAnimationFrame(frame)
      observer.disconnect()
      input.dispose()
      resized.dispose()
      made.dispose()
      term.current = null
    }
  }, [agent, account])

  // Only what's new since the last state is written; a window that opened late writes the
  // latest output it was given.
  const { output, offset } = terminal
  useEffect(() => {
    const made = term.current
    if (!made) return
    const end = offset + output.length
    if (written.current < offset || written.current > end) made.write(output)
    else if (written.current < end) made.write(output.slice(written.current - offset))
    written.current = end
  }, [output, offset])

  return (
    <div className="f-agentset-signin">
      {note && <p className="yl-set__note f-agentset-signin__step">{note}</p>}
      {(terminal.code || terminal.url) && (
        <p className="yl-set__note f-agentset-signin__step">
          {terminal.code && (
            <>
              Its code: <code className="f-agentset-signin__code">{terminal.code}</code>{' '}
            </>
          )}
          {terminal.url && (
            <button className="yl-set__btn" onClick={() => openPage(terminal.url!)}>
              Open the page again
            </button>
          )}
        </p>
      )}
      <div
        ref={box}
        className="f-agentset-signin__screen"
        role="group"
        aria-label={label ?? 'The sign-in’s terminal'}
      />
    </div>
  )
}
