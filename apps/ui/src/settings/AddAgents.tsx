/**
 * Settings › Agents: every agent there is, behind the tool in the section's heading, in three groups:
 * what is on this computer, with a switch that lists it or stops listing it, the menu left open; what
 * can be installed from here, which shows the line that does it before it runs (InstallAsk.tsx); and
 * what takes a few steps on its makers' page. The line under a name says who makes it. Listed agents
 * are the only ones the model picker and Settings show (the server's provider roster, as the classic
 * client's Settings › Providers keeps it). Shown only where the server can say which.
 */
import { useRef, useState } from 'react'
import type { AgentChoice, AgentsSetup } from '@yolren/contracts'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { ExternalIcon, PlusIcon, TerminalIcon } from '../icons'
import { Tip } from '../Tip'
import { canSetUp, listAgent, useSetup } from '../features/agentset/store'
import { canInstallNow, installAsk, installIt, logoOfChoice } from './InstallAsk'
import { openPage } from './InstallCard'
import '../styles/features/agentset.css'

/** Every agent that speaks the protocol, with its command, for one that isn't in the app's own list. */
const REGISTRY = 'https://agentclientprotocol.com/get-started/registry'

const HERE = 'On this computer'
const PRESS = 'Installed in one press'
const STEPS = 'A few steps to install'
const groupOf = (choice: AgentChoice) =>
  choice.installed !== false ? HERE : canInstallNow(choice) ? PRESS : STEPS

/** Under its name: what it is and whose; how it stands where that isn't known. */
const aboutOf = (choice: AgentChoice) =>
  choice.installed === null
    ? 'Looking for it'
    : (choice.about ?? (choice.installed ? 'Installed' : 'Not installed'))

/** The rows of the menu, group by group; what isn't here in the order of its names. */
export function agentRows({ roster, runs }: Pick<AgentsSetup, 'roster' | 'runs'>): Choice[] {
  const byName = (group: string) =>
    roster
      .filter((choice) => groupOf(choice) === group)
      .toSorted((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }))
  return [
    ...roster.filter((choice) => groupOf(choice) === HERE),
    ...byName(PRESS),
    ...byName(STEPS),
  ].map((choice) => {
    const running = runs.some((run) => run.agent === choice.id && run.phase === 'running')
    const missing = choice.installed === false
    const end = running ? 'Installing' : choice.needs ? `Needs ${choice.needs}` : undefined
    const ask = missing && !running ? installAsk(choice) : undefined
    return {
      id: choice.id,
      label: choice.name,
      detail: aboutOf(choice),
      icon: logoOfChoice(choice),
      group: groupOf(choice),
      ...(missing ? (end ? { end } : {}) : { on: choice.added }),
      ...(ask ? { ask } : {}),
    }
  })
}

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
  const choices = agentRows(setup)
  const pick = (id: string) => {
    const choice = setup.roster.find((one) => one.id === id)
    if (!choice) return
    if (choice.installed !== false) return listAgent(id, !choice.added)
    if (setup.runs.some((run) => run.agent === id && run.phase === 'running')) return
    // Listed first: it stands on the page from now on, where its install says how it goes, and
    // where it is found again by who went off to its makers' page.
    if (!choice.added) listAgent(id, true)
    if (choice.canInstall) installIt(choice, onSetUp)
    else if (choice.guide) openPage(choice.guide)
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
                {
                  id: 'registry',
                  label: 'Find more agents',
                  icon: <ExternalIcon />,
                  onSelect: () => openPage(REGISTRY),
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
