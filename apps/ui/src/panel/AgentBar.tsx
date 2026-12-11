/**
 * The bar under the Browser's address while the agent uses it: a running mark, "Agent is
 * using the browser" and Stop. After Stop it says the agent is stopped for this turn until
 * it goes. It folds in and out (`.yl-acc`), keeping its last words while it folds away.
 * Styles: styles/features/browser.css.
 */
import { useState } from 'react'
import { RunningIcon, StopIcon } from '../icons'
import { SwapText } from '../pages/SwapText'
import type { AgentUse } from './AgentBrowser'
import '../styles/features/browser.css'

export function AgentBar({ use, onStop }: { use: AgentUse | null; onStop: () => void }) {
  // What it said last, kept while it folds away.
  const [last, setLast] = useState<AgentUse | null>(use)
  if (use && use !== last) setLast(use)
  const shown = use !== null
  const stopped = (use ?? last)?.stopped === true
  return (
    <div className="yl-acc f-browser-agent" data-open={shown || undefined} inert={!shown}>
      <div className="yl-acc__inner">
        <div className="f-browser-agent__bar" role="status">
          <span className="f-browser-agent__mark">
            {stopped ? <StopIcon size={14} /> : <RunningIcon kind="chase" />}
          </span>
          <SwapText
            className="f-browser-agent__words"
            text={stopped ? 'Stopped for this turn' : 'Agent is using the browser'}
          />
          {!stopped && (
            <button className="yl-textbtn f-browser-agent__stop" onClick={onStop}>
              Stop
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
