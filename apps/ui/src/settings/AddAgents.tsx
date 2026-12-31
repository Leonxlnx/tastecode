/**
 * Settings › Agents: every agent there is, behind the tool in the section's heading, in groups: what
 * is on this computer, with a switch that lists it or stops listing it, the menu left open; what can
 * be installed from here, which shows the line that does it before it runs (InstallAsk.tsx); what can
 * be too once a program it needs is here; and what takes a few steps on its makers' page. The line
 * under a name says who makes it. Listed agents are the only ones the model picker and Settings show
 * (the server's provider roster, as the classic client's Settings › Providers keeps it). Shown only
 * where the server can say which.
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
const PRESS = 'Install in one press'
const STEPS = 'Install in a few steps'
const groupOf = (choice: AgentChoice) =>
  choice.installed !== false
    ? HERE
    : canInstallNow(choice)
      ? PRESS
      : choice.canInstall && choice.needs
        ? `Needs ${choice.needs} first`
        : STEPS

/** Under its name: what it is and whose; how it stands where that isn't known. */
const aboutOf = (choice: AgentChoice) =>
  choice.installed === null
    ? 'Looking for it'
    : (choice.about ?? (choice.installed ? 'Installed' : 'Not installed'))

/** At the end of a row whose press opens a page: said there too, since a search leaves the
    groups' names away. */
const Leaves = () => (
  <span className="f-agentset-leaves" role="img" aria-label="Opens its guide">
    <ExternalIcon size={14} />
  </span>
)

/** The rows of the menu, group by group; what isn't here in the order of its names. */
export function agentRows({ roster, runs }: Pick<AgentsSetup, 'roster' | 'runs'>): Choice[] {
  const all = roster.map((choice) => ({ choice, group: groupOf(choice) }))
  const named = all.toSorted((a, b) =>
    a.choice.name.localeCompare(b.choice.name, 'en', { sensitivity: 'base' }),
  )
  const waits = new Set(named.map(({ group }) => group))
  for (const group of [HERE, PRESS, STEPS]) waits.delete(group)
  return [
    ...all.filter(({ group }) => group === HERE),
    ...[PRESS, ...waits, STEPS].flatMap((one) => named.filter(({ group }) => group === one)),
  ].map(({ choice, group }) => {
    const running = runs.some((run) => run.agent === choice.id && run.phase === 'running')
    const missing = choice.installed === false
    const ask = missing && !running ? installAsk(choice) : undefined
    return {
      id: choice.id,
      label: choice.name,
      detail: aboutOf(choice),
      icon: logoOfChoice(choice),
      group,
      ...(!missing
        ? { on: choice.added }
        : running
          ? { end: 'Installing' }
          : group === STEPS && choice.guide
            ? { end: <Leaves /> }
            : {}),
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
