/**
 * The first run, on New chat over the chat box, as the classic client's onboarding has it
 * (Onboarding.tsx: welcome, choose your coding agents, sub-agents on other providers), in one
 * sheet: every agent the server can run, each with its state, switched on to list it and
 * signed in from here; then whether sub-agents may run on other agents. It shows while no
 * agent is signed in and it hasn't been put away, and goes for good with Done (kept on this
 * computer). Only with TasteCode's server.
 */
import { useState } from 'react'
import type { Agent, AgentChoice } from '@yolren/contracts'
import { connected, logoFor, settled, signIn, useAgents } from './agents'
import { RunningIcon } from './icons'
import { ProviderLogo } from './ProviderLogo'
import { Toggle } from './Settings'
import { allowHelpers, canSetUp, installAgent, listAgent, useSetup } from './features/agentset/store'
import './styles/features/agentset.css'

const KEY = 'yolren.welcome'
/** The product's name, until the brand constant lands (agent "panels"). */
const PRODUCT = 'TasteCode'

function done(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done'
  } catch {
    return false
  }
}

/** What an agent's row says under its name, and the one thing to do with it there. */
function stateOf(choice: AgentChoice, agent: Agent | undefined, running: boolean) {
  if (running) return { text: 'Installing…' }
  if (choice.installed === null) return { text: 'Looking for it' }
  if (!choice.installed)
    return choice.canInstall
      ? { text: 'Not installed', act: { label: 'Install', run: () => installAgent(choice.id) } }
      : { text: 'Not installed' }
  const account = agent?.accounts.find((one) => one.id === agent.active)
  if (!agent || !choice.added) return { text: 'Installed' }
  if (account?.signingIn) return { text: 'Waiting for your browser' }
  if (account?.signedIn) return { text: account.email ? `Signed in · ${account.email}` : 'Signed in' }
  if (account?.signedIn === false && agent.login)
    return { text: 'Signed out', act: { label: 'Sign in', run: () => signIn(agent.id, account.id) } }
  return { text: 'Installed' }
}

export function Welcome() {
  const [gone, setGone] = useState(done)
  const agents = useAgents()
  const setup = useSetup()
  if (gone || !canSetUp() || !setup.known || !settled(agents) || connected(agents.agents))
    return null
  const finish = () => {
    try {
      localStorage.setItem(KEY, 'done')
    } catch {
      // Not kept: it shows again next time, until an agent is signed in.
    }
    setGone(true)
  }
  return (
    <section className="f-agentset-welcome" aria-label="Welcome">
      <h1 className="f-agentset-welcome__title">Welcome to {PRODUCT}</h1>
      <p className="f-agentset-welcome__lead">
        One window for the coding agents on this computer. Switch on the ones you use and sign
        in; you can change this any time in Settings.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          {setup.roster.map((choice) => {
            const agent = agents.agents.find((one) => one.id === choice.id)
            const running = setup.runs.some(
              (run) => run.agent === choice.id && run.phase === 'running',
            )
            const state = stateOf(choice, agent, running)
            return (
              <div key={choice.id} className="f-agentset-pick">
                <span className="yl-set__icon">
                  <ProviderLogo
                    src={logoFor({ id: choice.id, ...(choice.logo ? { logo: choice.logo } : {}) })}
                  />
                </span>
                <span className="yl-set__words">
                  <span className="yl-set__label">{choice.name}</span>
                  <span className="yl-set__about">
                    {choice.through ? `Through ${choice.through} · ` : ''}
                    {state.text}
                  </span>
                </span>
                {running && <RunningIcon kind="chase" />}
                {state.act && (
                  <button className="yl-set__btn" onClick={state.act.run}>
                    {state.act.label}
                  </button>
                )}
                <button
                  className="f-agentset-pick__switch"
                  role="switch"
                  aria-checked={choice.added}
                  aria-label={`Show ${choice.name}`}
                  onClick={() => listAgent(choice.id, !choice.added)}
                >
                  <span className="yl-switch" data-on={choice.added || undefined} aria-hidden />
                </button>
              </div>
            )
          })}
        </div>
      </div>
      {setup.helpers !== undefined && (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            <Toggle
              label="Sub-agents on other agents"
              detail="An agent may hand part of a task to another agent you use"
              on={setup.helpers}
              onChange={allowHelpers}
            />
          </div>
        </div>
      )}
      <div className="f-agentset-welcome__foot">
        <button className="yl-set__btn" data-ink="" onClick={finish}>
          Done
        </button>
      </div>
    </section>
  )
}
