/**
 * Settings › Agents: every agent there is, behind the tool in the section's heading. One that is
 * installed has a switch, which lists it or stops listing it, the menu left open; one that isn't is
 * set up in one press. Listed agents are the only ones the model picker and Settings show (the
 * server's provider roster, as the classic client's Settings › Providers keeps it). Shown only
 * where the server can say which.
 */
import { useRef, useState } from 'react'
import type { AgentChoice } from '@yolren/contracts'
import { logoFor } from '../agents'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { PlusIcon, TerminalIcon } from '../icons'
import { ProviderLogo } from '../ProviderLogo'
import { Tip } from '../Tip'
import { canSetUp, installAgent, listAgent, useSetup } from '../features/agentset/store'
import { openPage } from './InstallCard'
import '../styles/features/agentset.css'

/** Under its name: what it is; how it stands where that isn't known. */
const aboutOf = (choice: AgentChoice) =>
  choice.installed === null
    ? 'Looking for it'
    : (choice.about ?? (choice.installed ? 'Installed' : 'Not installed'))

/** At the end of one that isn't here: what a press does. */
const wayIn = (choice: AgentChoice) =>
  choice.canInstall ? 'Set up' : choice.guide ? 'How to install' : undefined

export function AddAgentsTool({
  onSetUp,
  onOwn,
}: {
  /** Its install was started from here: its sign-in comes next. */
  onSetUp: (agent: string) => void
  /** Opens the form for an agent of the person's own. */
  onOwn: () => void
}) {
  const setup = useSetup()
  const [open, setOpen] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  if (!canSetUp() || !setup.known || setup.roster.length === 0) return null
  // What is here first: those are the ones a press only shows or hides.
  const all = [
    ...setup.roster.filter((choice) => choice.installed !== false),
    ...setup.roster.filter((choice) => choice.installed === false),
  ]
  const choices: Choice[] = all.map((choice) => {
    const running = setup.runs.some((run) => run.agent === choice.id && run.phase === 'running')
    const end = running ? 'Installing' : wayIn(choice)
    return {
      id: choice.id,
      label: choice.name,
      detail: aboutOf(choice),
      icon: (
        <ProviderLogo
          src={logoFor({ id: choice.id, ...(choice.logo ? { logo: choice.logo } : {}) })}
        />
      ),
      ...(choice.installed === false ? (end ? { end } : {}) : { on: choice.added }),
    }
  })
  const pick = (id: string) => {
    const choice = setup.roster.find((one) => one.id === id)
    if (!choice) return
    if (choice.installed !== false) return listAgent(id, !choice.added)
    if (setup.runs.some((run) => run.agent === id && run.phase === 'running')) return
    // Listed first: it stands on the page from now on, where its install says how it goes.
    if (!choice.added) listAgent(id, true)
    if (choice.canInstall) {
      onSetUp(id)
      installAgent(id)
    } else if (choice.guide) openPage(choice.guide)
  }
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
        width={372}
        toEnd
        choices={choices}
        value=""
        twoLine
        iconMid={14}
        {...(choices.length > 8 ? { search: 'Search agents' } : {})}
        {...(setup.own
          ? {
              actions: [
                {
                  id: 'own',
                  label: 'Add your own',
                  icon: <TerminalIcon />,
                  onSelect: () => {
                    // Its form gives the keyboard back to what had it: this button, not the menu.
                    button.current?.focus({ preventScroll: true })
                    onOwn()
                  },
                },
              ],
            }
          : {})}
        onPick={pick}
        onClose={(returnFocus) => {
          setOpen(null)
          if (returnFocus) button.current?.focus()
        }}
      />
    </>
  )
}
