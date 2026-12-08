/**
 * Settings › Agents, under the agents' sheets: what else sets the agents up, each group shown
 * only where TasteCode's server can do it.
 *
 * - Sub-agents: whether an agent may start a sub-agent on another agent you use when its
 *   model fits a task better (`subagents.updateSettings`); off, they run on the chat's own
 *   agent unless your message names another (the classic client's Settings › Models).
 */
import { Heading, Toggle } from '../Settings'
import { allowHelpers, canSetUp, useSetup } from '../features/agentset/store'
import '../styles/features/agentset.css'

function Helpers({ on }: { on: boolean }) {
  return (
    <>
      <Heading title="Sub-agents" />
      <p className="yl-set__hint">
        An agent can hand part of a task to a sub-agent. With this on, it may pick another agent
        you use when that one’s model fits the task better.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            label="Sub-agents on other agents"
            detail="Off: they run on the chat’s agent unless you name another"
            on={on}
            onChange={allowHelpers}
          />
        </div>
      </div>
    </>
  )
}

export function AgentGroups() {
  const setup = useSetup()
  if (!canSetUp() || !setup.known) return null
  return <>{setup.helpers !== undefined && <Helpers on={setup.helpers} />}</>
}
