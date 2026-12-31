/**
 * A quiet line at the sidebar's foot, over the agents card, when the line to TasteCode's
 * server isn't simply there: being dialled the first time or again (the running mark and the
 * words, held back a moment so a clean reconnect shows nothing, as the classic client does),
 * held by another app, or gone. It also says, for a few seconds, what the server just turned
 * down that no open chat shows (a chat it didn't delete or archive, a project it didn't
 * remove), or why the window came up without the chat that was open: once the line is there, as
 * a start would soon say "Connecting…" over it. And what you just did to a chat (archived or
 * snoozed it), with Undo: its button, or Ctrl/⌘ Z outside a text field. Any of these stays while
 * the pointer or the focus is on it. It folds in and out like the agents card. When this window's
 * own server couldn't start (another program holds its port, or it stopped for a reason it wrote)
 * it says why, with Try again.
 *
 * With the sidebar closed nobody would see any of it (the server gone, no editor found, an Undo), so
 * it stands at the page's top then (`float`), in its middle: the foot is the chat box's. The page
 * makes room for it (--yl-said-h), so it never lies over a message or a control.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Gliding } from '../../Gliding'
import { host } from '../../host'
import { RunningIcon } from '../../icons'
import { PRODUCT_NAME as PRODUCT } from '../../product'
import { retryServer, startFailureText, useServerStartFailure } from './server-start'
import { doneNotice, useEngineState, useNotice, type Notice } from './store'
import '../../styles/features/sidebar.css'

/** A reconnect this quick says nothing (the classic client's 1.2s). */
const QUIET_MS = 1200
/** How long a notice stays (the Pull requests page's 3.4s, and a little to read it). */
const NOTICE_MS = 4200
/** One with Undo stays longer: it is there to be reached. */
const UNDO_MS = 6000

const MAC = navigator.userAgent.includes('Mac')
const UNDO_KEYS = MAC ? '⌘Z' : 'Ctrl Z'
/** Where Ctrl/⌘ Z is the text's own. */
const TEXT = 'input, textarea, [contenteditable]:not([contenteditable="false"])'

function undoes(e: KeyboardEvent) {
  if (e.key.toLowerCase() !== 'z' || e.shiftKey || e.altKey || e.defaultPrevented) return false
  if (MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return false
  return !(e.target instanceof Element && e.target.closest(TEXT))
}

export const CONNECTING = 'Connecting…'
export const RECONNECTING = 'Reconnecting…'
export const OTHER_APP = `${PRODUCT} is already open. Close the other one, then open this one again.`
export const GONE = `${PRODUCT} has stopped. Close this window and open it again to carry on.`

function takeBack({ n, undo }: Notice, byKeys: boolean) {
  undo?.(byKeys)
  doneNotice(n)
}

type Line = {
  key: string
  text: string
  tone: 'quiet' | 'done' | 'high' | 'error'
  running?: boolean
  /** Try again: start this window's server again. */
  retry?: boolean
}

export function ConnectionLine({ float = false }: { float?: boolean }) {
  const state = useEngineState()
  const notice = useNotice()
  // Why this window's own server didn't start, said in place of "Connecting…".
  const failed = useServerStartFailure()
  // Dialling: said only once it has gone on a moment.
  const dialling = state === 'connecting' || state === 'reconnecting'
  // Not told yet how the line is doing.
  const unknown = state === null && host.engine
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!dialling) return setLate(false)
    const timer = setTimeout(() => setLate(true), QUIET_MS)
    return () => clearTimeout(timer)
  }, [dialling])

  const line: Line | null =
    state === 'other-app'
      ? { key: 'other-app', text: OTHER_APP, tone: 'high' }
      : failed && state !== 'open'
        ? {
            key: `failed:${failed.kind}`,
            text: startFailureText(failed),
            tone: 'error',
            retry: true,
          }
        : state === 'gone'
          ? { key: 'gone', text: GONE, tone: 'error' }
          : dialling && late
            ? {
                key: state,
                text: state === 'connecting' ? CONNECTING : RECONNECTING,
                tone: 'quiet',
                running: true,
              }
            : notice && !dialling && !unknown
              ? {
                  key: `notice:${notice.n}`,
                  text: notice.text,
                  tone: notice.undo ? 'done' : 'error',
                }
              : null

  // A notice's time runs only while it is the one shown.
  const noticed = notice && line?.key === `notice:${notice.n}` ? notice.n : null
  const undoable = noticed !== null && notice?.undo ? notice : null
  // Which notice the pointer and the focus are on, by its number: one that goes under them
  // holds nothing any more.
  const [over, setOver] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  // As the sidebar opens or closes the line is drawn anew in its other place, and the one that was
  // under the pointer or had the focus goes without a word: it would hold the notice for good.
  const [floated, setFloated] = useState(float)
  if (floated !== float) {
    setFloated(float)
    setOver(null)
    setFocused(null)
  }
  const held = noticed !== null && (over === noticed || focused === noticed)
  const stays = notice?.stays ?? (undoable ? UNDO_MS : NOTICE_MS)
  useEffect(() => {
    if (noticed === null || held) return
    const timer = setTimeout(() => doneNotice(noticed), stays)
    return () => clearTimeout(timer)
  }, [noticed, held, stays])

  useEffect(() => {
    if (!undoable) return
    const onKey = (e: KeyboardEvent) => {
      if (!undoes(e)) return
      e.preventDefault()
      takeBack(undoable, false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undoable])

  // What it said last stays while it folds away.
  const [last, setLast] = useState<Line | null>(null)
  if (line && (line.key !== last?.key || line.text !== last.text)) setLast(line)
  const shown = line ?? last

  // The window it floats over. In a window that comes up with the sidebar closed it isn't in the
  // document while this is first drawn.
  const [page, setPage] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setPage(document.querySelector<HTMLElement>('.nd') ?? document.body), [])
  // How much of it the page makes room for: what it says takes one line or more.
  const box = useRef<HTMLDivElement>(null)
  const stands = float && line !== null
  useLayoutEffect(() => {
    const at = box.current
    if (!stands || !page || !at) return
    const room = () => page.style.setProperty('--yl-said-h', `${at.offsetHeight}px`)
    room()
    const watch = new ResizeObserver(room)
    watch.observe(at)
    return () => {
      watch.disconnect()
      page.style.removeProperty('--yl-said-h')
    }
  }, [stands, page])

  const drawn = (
    <>
      <div
        ref={box}
        className={float ? 'f-sidebar-float' : 'yl-acc f-sidebar-foot'}
        data-open={line ? '' : undefined}
        inert={!line}
      >
        <div className={float ? 'f-sidebar-float__inner' : 'yl-acc__inner'}>
          {shown && (
            <Gliding className="f-sidebar-foot__line" of={shown.key}>
              <p
                key={shown.key}
                className="f-sidebar-line"
                data-tone={shown.tone}
                role={
                  shown.tone === 'quiet' ? 'status' : shown.tone === 'done' ? undefined : 'alert'
                }
                onPointerEnter={() => setOver(noticed)}
                onPointerLeave={() => setOver(null)}
              >
                <span className="f-sidebar-line__mark" aria-hidden>
                  {shown.running && <RunningIcon kind="chase" />}
                </span>
                <span className="f-sidebar-line__text">
                  {shown.text}
                  {shown.retry && (
                    <>
                      {' '}
                      <button type="button" className="yl-set__btn" onClick={retryServer}>
                        Try again
                      </button>
                    </>
                  )}
                </span>
                {shown.tone === 'done' && (
                  <button
                    type="button"
                    className="yl-set__btn f-sidebar-line__undo"
                    title={UNDO_KEYS}
                    aria-keyshortcuts={MAC ? 'Meta+Z' : 'Control+Z'}
                    onClick={(e) => undoable && takeBack(undoable, e.detail === 0)}
                    onFocus={() => setFocused(noticed)}
                    onBlur={() => setFocused(null)}
                  >
                    Undo
                  </button>
                )}
              </p>
            </Gliding>
          )}
        </div>
      </div>
      {/* Said by a region that was there before its words: one that comes with them is often
          passed over by screen readers. */}
      <span className="yl-sr" role="status">
        {undoable ? `${undoable.text}. ${UNDO_KEYS} to undo.` : ''}
      </span>
    </>
  )
  // Drawn elsewhere, but the same line still: its time runs on while the sidebar opens or closes.
  return float && page ? createPortal(drawn, page) : drawn
}
