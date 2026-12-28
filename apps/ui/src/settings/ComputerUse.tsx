/**
 * Settings › Agents, under Sub-agents: whether agents may use this computer's screen, mouse and
 * keyboard (TasteCode's computer tools, `computerUse.setEnabled`). Off until you turn it on;
 * on, an agent still asks before its first action in each turn, unless the chat was allowed
 * for good ("Always"). Shown only where the server can do it (Windows for now).
 */
import { Fold } from '../Fold'
import { Toggle } from '../Settings'
import { COMPUTER_USE_STOP_LABEL } from '@harness/contracts/computer-stop-key'
import { setComputerUse, useComputerUse } from '../features/computer/computer'
import { LaptopIcon } from '../icons'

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
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            icon={<LaptopIcon />}
            label="Let agents use this computer"
            info={`They ask first, ${COMPUTER_USE_STOP_LABEL} stops them`}
            on={shown}
            onChange={setComputerUse}
          />
        </div>
      </div>
      <Fold>{failed && <p className="yl-set__note yl-set__note--error">{failed}</p>}</Fold>
    </>
  )
}
