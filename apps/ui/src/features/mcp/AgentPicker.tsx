/**
 * Which agent a Settings group shows (Connections' and Skills' groups for every agent): a
 * chip at the end of the group's heading that opens the agents in a menu, the one shown
 * checked. With one agent there's nothing to pick: its name stands there quietly.
 */
import { useRef, useState } from 'react'
import type { ToolAgent } from '@yolren/contracts'
import { ChoiceMenu } from '../../ChoiceMenu'
import { ChevronIcon } from '../../pages/NavIcons'

export function AgentPicker({
  agents,
  value,
  onPick,
}: {
  agents: ToolAgent[]
  value: string
  onPick: (agent: string) => void
}) {
  const chip = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const current = agents.find((agent) => agent.id === value)
  if (!current) return null
  if (agents.length < 2) return <span className="f-mcp-agent">{current.name}</span>
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="yl-chip"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-label={`Agent: ${current.name}`}
        onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
      >
        {current.name}
        <ChevronIcon size={12} className="yl-chip__chevron" />
      </button>
      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={chip}
        label="Agents"
        width={216}
        choices={agents.map((agent) => ({ id: agent.id, label: agent.name, icon: null }))}
        value={value}
        onPick={onPick}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) chip.current?.focus()
        }}
      />
    </>
  )
}
