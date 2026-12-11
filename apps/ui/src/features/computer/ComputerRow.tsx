/**
 * Over a chat's box while its agent uses the computer (TasteCode's computer tools): a running
 * mark, what it does, and Stop, which ends the action under way, takes the chat's permission
 * back and stops its turn. The chat's own "now" row (.yl-now) in look; it folds in and out
 * (`.yl-acc`) as the working row does.
 */
import { RunningIcon } from '../../icons'
import { stopComputerUse, useUsingComputer } from './computer'

export function ComputerRow({ chat }: { chat: string }) {
  const using = useUsingComputer(chat)
  return (
    <div className="yl-acc" data-open={using || undefined} inert={!using}>
      <div className="yl-acc__inner">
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
      </div>
    </div>
  )
}
