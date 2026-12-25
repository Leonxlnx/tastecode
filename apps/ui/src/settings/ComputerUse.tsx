/**
 * Settings › Agents, under Sub-agents: whether agents may use this computer's screen, mouse and
 * keyboard (TasteCode's computer tools, `computerUse.setEnabled`). Off until you turn it on;
 * on, an agent still asks before its first action in each turn, unless the chat was allowed
 * for good ("Always"). Shown only where the server can do it (Windows for now).
 */
import { Fold } from '../Fold'
import { COMPUTER_USE_STOP_LABEL } from '@harness/contracts/computer-stop-key'
import { Heading, Toggle } from '../Settings'
import { setComputerUse, useComputerUse } from '../features/computer/computer'

export function ComputerUse() {
  const computer = useComputerUse()
  if (!computer.known || !computer.available) return null
  const shown =
    computer.busy === 'enable' ? true : computer.busy === 'disable' ? false : computer.enabled
  const failed =
    computer.failed && computer.failed.action !== 'read' && computer.failed.action !== 'stop'
      ? computer.failed.error
      : ''
  return (
    <>
      <Heading title="Computer use" />
      <p className="yl-set__hint">
        An agent asks before it first uses the computer in a turn, unless you chose Always for that
        chat. {COMPUTER_USE_STOP_LABEL} stops it at any time.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Let agents use this computer"
            detail={
              shown
                ? 'On: agents can see the screen and use the mouse and keyboard'
                : 'Off: agents don’t get the screen, mouse and keyboard tools'
            }
            on={shown}
            onChange={setComputerUse}
          />
        </div>
      </div>
      <Fold>{failed && <p className="yl-set__note yl-set__note--error">{failed}</p>}</Fold>
    </>
  )
}
