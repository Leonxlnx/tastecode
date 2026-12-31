/**
 * Before an agent is installed: the very line that will run on this computer, as its makers give
 * it, and whose it is. Nothing runs until that is answered with Install. The menu of all agents
 * asks it in place of its list (AddAgents.tsx), Set up in an agent's row in a small menu of its own.
 */
import { useRef, useState } from 'react'
import type { Agent, AgentChoice } from '@yolren/contracts'
import { logoFor } from '../agents'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { installAgent } from '../features/agentset/store'
import { possessive } from '../possessive'
import { ProviderLogo } from '../ProviderLogo'
import { openPage } from './InstallCard'

/** The programs an install runs through, and where they are to be had. */
const PROGRAMS: Record<string, string> = { 'Node.js': 'https://nodejs.org/en/download' }

/** Whether its install can run now: nothing is missing that it runs through. */
export const canInstallNow = (choice: AgentChoice) => !!choice.canInstall && !choice.needs

/** What is asked before its install; none for one that is only installed by its page. */
export function installAsk(choice: AgentChoice): Choice['ask'] {
  if (!choice.canInstall) return undefined
  if (choice.needs)
    return {
      title: `${choice.name} needs ${choice.needs}`,
      detail: `It is installed with ${choice.needs}, a free program that isn’t on this computer yet. Install that first, then come back.`,
      verb: `Get ${choice.needs}`,
    }
  return {
    title: `Install ${choice.name}?`,
    detail: `${choice.maker && choice.maker !== choice.name ? `${possessive(choice.maker)} own way to install it` : 'Its makers’ own way to install it'}. This will run on your computer:`,
    ...(choice.install ? { code: choice.install } : {}),
    verb: 'Install',
  }
}

/** The answer was yes. */
export function installIt(choice: AgentChoice, onStart?: (agent: string) => void) {
  if (choice.needs) return openPage(PROGRAMS[choice.needs] ?? choice.guide ?? '')
  onStart?.(choice.id)
  installAgent(choice.id)
}

export const logoOfChoice = (choice: AgentChoice) => (
  <ProviderLogo src={logoFor({ id: choice.id, ...(choice.logo ? { logo: choice.logo } : {}) })} />
)

/** Set up, at the end of the row of an agent that isn't here. */
export function SetUpButton({
  agent,
  choice,
  onStart,
}: {
  agent: Agent
  choice: AgentChoice
  onStart?: (() => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const ask = installAsk(choice)
  return (
    <>
      <button
        ref={button}
        className="yl-set__btn"
        aria-label={`Set up ${agent.name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Set up
      </button>
      <ChoiceMenu
        open={open}
        fromKeys={false}
        anchor={button}
        label={`Set up ${agent.name}`}
        width={320}
        toEnd
        choices={[
          {
            id: choice.id,
            label: choice.name,
            icon: logoOfChoice(choice),
            ...(ask ? { ask } : {}),
          },
        ]}
        asking={choice.id}
        value=""
        onPick={() => installIt(choice, onStart)}
        onClose={(returnFocus) => {
          setOpen(false)
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
