/**
 * The first run's sheet (Welcome.tsx decides when it comes up): a title and a line, every
 * agent the server can run with its state, Sign in or Install where they apply and a switch
 * that lists it, then whether sub-agents may run on other agents, and Done.
 */
import type { Agent, AgentChoice } from '@yolren/contracts'
import { logoFor, signIn, useAgents } from '../../agents'
import { RunningIcon } from '../../icons'
import { PRODUCT_NAME } from '../../product'
import { ProviderLogo } from '../../ProviderLogo'
import { Toggle } from '../../Settings'
import { allowHelpers, installAgent, listAgent, useSetup } from './store'
import '../../styles/features/agentset.css'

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
  if (account?.signedIn)
    return { text: account.email ? `Signed in · ${account.email}` : 'Signed in' }
  if (account?.signedIn === false && agent.login)
    return {
      text: 'Signed out',
      act: { label: 'Sign in', run: () => signIn(agent.id, account.id) },
    }
  return { text: 'Installed' }
}

/** The welcome itself (Welcome.tsx decides when): asks the server about the agents' setup
    only once it's up, and loads Settings' parts only then. */
export function WelcomeSheet({ onDone }: { onDone: () => void }) {
  const agents = useAgents()
  const setup = useSetup()
  if (!setup.known) return null
  return (
    <section className="f-agentset-welcome" aria-label="Welcome">
      <h1 className="f-agentset-welcome__title">Welcome to {PRODUCT_NAME}</h1>
      <p className="f-agentset-welcome__lead">
        One window for the coding agents on this computer. Switch on the ones you use and sign in;
        you can change this any time in Settings.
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
              label="Subagents on other providers"
              detail="An agent may hand part of a task to another agent you use"
              on={setup.helpers}
              onChange={allowHelpers}
            />
          </div>
        </div>
      )}
      <div className="f-agentset-welcome__foot">
        <button className="yl-set__btn" data-ink="" onClick={onDone}>
          Done
        </button>
      </div>
    </section>
  )
}
