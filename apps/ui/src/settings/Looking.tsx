/**
 * What Settings' agent pages say while the agents aren't known yet. They are read from
 * TasteCode's server, so when that server isn't reached they never come: the page then says
 * what the sidebar's foot says about the line to the server (ConnectionLine.tsx), with the same
 * Try again when this window's own server couldn't start, instead of looking for them for good.
 */
import { CONNECTING, GONE, OTHER_APP, RECONNECTING } from '../features/sidebar/ConnectionLine'
import {
  retryServer,
  startFailureText,
  useServerStartFailure,
} from '../features/sidebar/server-start'
import { useEngineState } from '../features/sidebar/store'
import { RunningIcon } from '../icons'

export const LOOKING = 'Looking for your agents…'

/** `running`: the page's running mark goes with it while it's still looking or dialling. */
export function Looking({
  className = 'yl-set__hint',
  running,
}: {
  className?: string
  running?: boolean
}) {
  const state = useEngineState()
  const failed = useServerStartFailure()
  const retry = !!failed && state !== 'open'
  const text =
    state === 'other-app'
      ? OTHER_APP
      : retry
        ? startFailureText(failed)
        : state === 'gone'
          ? GONE
          : state === 'connecting'
            ? CONNECTING
            : state === 'reconnecting'
              ? RECONNECTING
              : LOOKING
  return (
    <p className={className} role={text === LOOKING ? undefined : 'status'}>
      {running && (text === LOOKING || text === CONNECTING || text === RECONNECTING) && (
        <RunningIcon kind="chase" />
      )}
      {text}
      {retry && (
        <>
          {' '}
          <button type="button" className="yl-set__btn" onClick={retryServer}>
            Try again
          </button>
        </>
      )}
    </p>
  )
}
