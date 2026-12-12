/**
 * Settings › Agents, under Sub-agents: whether agents may use this computer's screen, mouse and
 * keyboard (TasteCode's computer tools, `computerUse.setEnabled`). Off until you turn it on;
 * on, each chat still asks before its first action. Shown only where the server can do it
 * (Windows for now).
 */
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
        An agent can see this computer’s screen and use its mouse and keyboard, for apps its own
        tools can’t reach. Each chat asks you before it starts, and you can stop it at any time.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Let agents use this computer"
            detail="Off: agents don’t get the screen, mouse and keyboard tools"
            on={shown}
            onChange={setComputerUse}
          />
        </div>
      </div>
      {failed && <p className="yl-set__note yl-set__note--error">{failed}</p>}
    </>
  )
}
