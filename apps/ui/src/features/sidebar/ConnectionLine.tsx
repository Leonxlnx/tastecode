/**
 * A quiet line at the sidebar's foot, over the agents card, when the line to TasteCode's
 * server isn't simply there: being dialled the first time or again (the running mark and the
 * words, held back a moment so a clean reconnect shows nothing, as the classic client does),
 * held by another app, or gone. It also says, for a few seconds, what the server just turned
 * down that no open chat shows (a chat it didn't delete or archive, a project it didn't
 * remove), or why the window came up without the chat that was open: once the line is there, as
 * a start would soon say "Connecting…" over it. It folds in and out like the agents card. When this window's own server couldn't start
 * (another program holds its port, or it stopped for a reason it wrote) it says why, with Retry.
 */
import { useEffect, useState } from 'react'
import { host } from '../../host'
import { RunningIcon } from '../../icons'
import { PRODUCT_NAME as PRODUCT } from '../../product'
import { retryServer, startFailureText, useServerStartFailure } from './server-start'
import { doneNotice, useEngineState, useNotice } from './store'
import '../../styles/features/sidebar.css'

/** A reconnect this quick says nothing (the classic client's 1.2s). */
const QUIET_MS = 1200
/** How long a notice stays (the Pull requests page's 3.4s, and a little to read it). */
const NOTICE_MS = 4200

export const CONNECTING = 'Connecting to the server…'
export const RECONNECTING = 'Reconnecting to the server…'
export const OTHER_APP = `Another ${PRODUCT} is running, so this window can’t reach its own server. Quit the other one, then open this one again.`
export const GONE = `This window’s ${PRODUCT} server has stopped. Open ${PRODUCT} again to carry on.`

type Line = {
  key: string
  text: string
  tone: 'quiet' | 'high' | 'error'
  running?: boolean
  /** Retry: start this window's server again. */
  retry?: boolean
}

export function ConnectionLine() {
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
              ? { key: `notice:${notice.n}`, text: notice.text, tone: 'error' }
              : null

  // A notice's time runs only while it is the one shown.
  const noticed = notice && line?.key === `notice:${notice.n}` ? notice.n : null
  useEffect(() => {
    if (noticed === null) return
    const timer = setTimeout(() => doneNotice(noticed), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [noticed])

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
            <span className="f-sidebar-line__text">
              {shown.text}
              {shown.retry && (
                <>
                  {' '}
                  <button type="button" className="yl-set__btn" onClick={retryServer}>
                    Retry
                  </button>
                </>
              )}
            </span>
          </p>
        )}
      </div>
    </div>
  )
}
