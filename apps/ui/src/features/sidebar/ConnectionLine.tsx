/**
 * A quiet line at the sidebar's foot, over the agents card, when the line to TasteCode's
 * server isn't simply there: being dialled the first time or again (the running mark and the
 * words, held back a moment so a clean reconnect shows nothing, as the classic client does),
 * held by another app, or gone. It also says, for a few seconds, what the server just turned
 * down that no open chat shows (a chat it didn't delete or archive, a project it didn't
 * remove). It folds in and out like the agents card; nothing to press.
 */
import { useEffect, useState } from 'react'
import { RunningIcon } from '../../icons'
import { doneNotice, useEngineState, useNotice } from './store'
import '../../styles/features/sidebar.css'

/** The product's name, until the brand constant lands. */
const PRODUCT = 'TasteCode'

/** A reconnect this quick says nothing (the classic client's 1.2s). */
const QUIET_MS = 1200
/** How long a notice stays (the Pull requests page's 3.4s, and a little to read it). */
const NOTICE_MS = 4200

export const CONNECTING = 'Connecting to the server…'
export const RECONNECTING = 'Reconnecting to the server…'
export const OTHER_APP = `Another ${PRODUCT} is running, so this window can’t reach its own server. Quit the other one, then open this one again.`
export const GONE = `This window’s ${PRODUCT} server has stopped. Open ${PRODUCT} again to carry on.`

type Line = { key: string; text: string; tone: 'quiet' | 'high' | 'error'; running?: boolean }

export function ConnectionLine() {
  const state = useEngineState()
  const notice = useNotice()
  // Dialling: said only once it has gone on a moment.
  const dialling = state === 'connecting' || state === 'reconnecting'
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!dialling) return setLate(false)
    const timer = setTimeout(() => setLate(true), QUIET_MS)
    return () => clearTimeout(timer)
  }, [dialling])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => doneNotice(notice.n), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const line: Line | null =
    state === 'gone'
      ? { key: 'gone', text: GONE, tone: 'error' }
      : state === 'other-app'
        ? { key: 'other-app', text: OTHER_APP, tone: 'high' }
        : dialling && late
          ? {
              key: state,
              text: state === 'connecting' ? CONNECTING : RECONNECTING,
              tone: 'quiet',
              running: true,
            }
          : notice
            ? { key: `notice:${notice.n}`, text: notice.text, tone: 'error' }
            : null

  // What it said last stays while it folds away.
  const [last, setLast] = useState<Line | null>(null)
  if (line && (line.key !== last?.key || line.text !== last.text)) setLast(line)
  const shown = line ?? last

  return (
    <div className="yl-acc f-sidebar-foot" data-open={line ? '' : undefined} inert={!line}>
      <div className="yl-acc__inner">
        {shown && (
          <p
            key={shown.key}
            className="f-sidebar-line"
            data-tone={shown.tone}
            role={shown.tone === 'quiet' ? 'status' : 'alert'}
          >
            <span className="f-sidebar-line__mark" aria-hidden>
              {shown.running && <RunningIcon kind="chase" />}
            </span>
            <span className="f-sidebar-line__text">{shown.text}</span>
          </p>
        )}
      </div>
    </div>
  )
}
