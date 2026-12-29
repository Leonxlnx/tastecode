/**
 * Settings › Agents: which agents are listed. A tool in the section's heading opens a menu
 * of every agent TasteCode's server can run (each with its state under its name), and each
 * one's switch lists it or stops listing it, the menu left open. Listed agents are the only
 * ones the model picker and Settings show (the server's provider roster, as the classic
 * client's Settings › Providers keeps it). Shown only where the server can say which.
 */
import { useRef, useState } from 'react'
import type { AgentChoice } from '@yolren/contracts'
import { logoFor } from '../agents'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { PlusIcon } from '../icons'
import { ProviderLogo } from '../ProviderLogo'
import { Tip } from '../Tip'
import { canSetUp, listAgent, useSetup } from '../features/agentset/store'
import '../styles/features/agentset.css'

/** What an agent's row says under its name. */
function stateOf(choice: AgentChoice) {
  const state =
    choice.installed === null ? 'Looking for it' : choice.installed ? 'Installed' : 'Not installed'
  return choice.through ? `Through ${choice.through} · ${state}` : state
}

export function AddAgentsTool() {
  const setup = useSetup()
  const [open, setOpen] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  if (!canSetUp() || !setup.known || setup.roster.length === 0) return null
  const choices: Choice[] = setup.roster.map((choice) => ({
    id: choice.id,
    label: choice.name,
    detail: stateOf(choice),
    icon: (
      <ProviderLogo
        src={logoFor({ id: choice.id, ...(choice.logo ? { logo: choice.logo } : {}) })}
      />
    ),
    on: choice.added,
  }))
  return (
    <>
      <button
        ref={button}
        className="yl-tool yl-tipped f-agentset-tool"
        aria-label="Add agents"
        aria-haspopup="menu"
        aria-expanded={open !== null}
        onClick={(e) => setOpen(open ? null : { fromKeys: e.detail === 0 })}
      >
        <PlusIcon />
        <Tip label="Add agents" end />
      </button>
      <ChoiceMenu
        open={open !== null}
        fromKeys={open?.fromKeys ?? false}
        anchor={button}
        label="Add agents"
        width={288}
        toEnd
        choices={choices}
        value=""
        twoLine
        iconMid={14}
        {...(choices.length > 8 ? { search: 'Search agents' } : {})}
        onPick={(id) => {
          const choice = setup.roster.find((one) => one.id === id)
          if (choice) listAgent(id, !choice.added)
        }}
        onClose={(returnFocus) => {
          setOpen(null)
          if (returnFocus) button.current?.focus()
        }}
      />
    </>
  )
}
