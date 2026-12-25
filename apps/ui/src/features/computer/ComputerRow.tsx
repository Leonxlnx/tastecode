/**
 * Over a chat's box while its agent uses the computer (TasteCode's computer tools): a running
 * mark, what it does, and Stop, which ends the action under way, takes the chat's permission
 * back and stops its turn. The chat's own "now" row (.yl-now) in look; it folds in and out
 * (`.yl-acc`) as the working row does. Folded it holds nothing: every open chat has one, and
 * each would keep a moving mark alive for a row that is hardly ever shown.
 */
import { FoldedRows } from '../../FoldedRows'
import { RunningIcon } from '../../icons'
import { stopComputerUse, useUsingComputer } from './computer'

export function ComputerRow({ chat }: { chat: string }) {
  const using = useUsingComputer(chat)
  return (
    <div className="yl-acc" data-open={using || undefined} inert={!using}>
      <div className="yl-acc__inner">
        <FoldedRows open={using}>
          {() => (
            <div className="yl-now" role="status">
              <span className="yl-now__mark">
                <RunningIcon kind="chase" />
              </span>
              <span className="yl-now__doing">Using your computer</span>
              <span className="yl-thread__gap" />
              <button className="yl-now__stop yl-hov" onClick={() => stopComputerUse(chat)}>
                Stop
              </button>
            </div>
          )}
        </FoldedRows>
      </div>
    </div>
  )
}
