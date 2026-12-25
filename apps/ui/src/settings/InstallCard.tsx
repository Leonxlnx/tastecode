/**
 * Settings › Agents, in each agent's sheet: installing its tool from here and keeping it
 * current, as the classic client's Settings › Providers does (provider-install.ts,
 * ProviderUpdates.tsx). The server runs the install or the update in a terminal of its own
 * (`providers.install`, `providers.update`), from its own table of commands; the sheet shows
 * that it's under way with the last line it printed, then how it ended. An agent that isn't
 * installed gets Install where the server can install it; one with a newer release gets
 * Update where the server can update it, else a link to its page.
 */
import type { Agent } from '@yolren/contracts'
import { Fold } from '../Fold'
import { FailedIcon, RunningIcon } from '../icons'
import { canSetUp, installAgent, stopRun, updateAgent, useSetup } from '../features/agentset/store'
import '../styles/features/agentset.css'

/** Opens a page in your browser (the desktop shell sends a window.open there). */
const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** Its row comes and goes in a room of its own. */
export function AgentRunRows({ agent }: { agent: Agent }) {
  const setup = useSetup()
  return <Fold>{runRow(agent, setup)}</Fold>
}

function runRow(agent: Agent, setup: ReturnType<typeof useSetup>) {
  if (!canSetUp() || !setup.known) return null
  const run = setup.runs.find((one) => one.agent === agent.id)
  const choice = setup.roster.find((one) => one.id === agent.id)
  const update = setup.updates.find((one) => one.agent === agent.id)

  if (run) {
    const verb = run.kind === 'install' ? 'install' : 'update'
    const words =
      run.phase === 'running'
        ? run.kind === 'install'
          ? 'Installing…'
          : 'Updating…'
        : run.phase === 'done'
          ? run.kind === 'install'
            ? 'Installed'
            : 'Updated'
          : run.phase === 'stopped'
            ? `The ${verb} was stopped.`
            : `The ${verb} didn’t finish.`
    const again = () => (run.kind === 'install' ? installAgent(agent.id) : updateAgent(agent.id))
    return (
      <div className="f-agentset-run" data-phase={run.phase}>
        <span className="yl-set__icon" aria-hidden>
          {run.phase === 'running' ? (
            <RunningIcon kind="chase" />
          ) : run.phase === 'failed' ? (
            <FailedIcon />
          ) : null}
        </span>
        <span className="f-agentset-run__words">
          <span className="f-agentset-run__state" role="status">
            {words}
          </span>
          {run.line && <code className="f-agentset-run__line">{run.line}</code>}
        </span>
        {run.phase === 'running' ? (
          <button className="yl-set__btn" onClick={() => stopRun(agent.id)}>
            Stop
          </button>
        ) : run.phase === 'done' ? null : (
          <>
            <button className="yl-set__btn" onClick={() => stopRun(agent.id, true)}>
              OK
            </button>
            <button className="yl-set__btn" data-ink="" onClick={again}>
              Try again
            </button>
          </>
        )}
      </div>
    )
  }

  if (agent.installed === false && choice?.canInstall)
    return (
      <div className="f-agentset-run">
        <span className="yl-set__icon" aria-hidden />
        <span className="f-agentset-run__words">
          <span className="f-agentset-run__state">Or install it from here.</span>
        </span>
        <button className="yl-set__btn" data-ink="" onClick={() => installAgent(agent.id)}>
          Install
        </button>
      </div>
    )

  if (agent.installed === true && update)
    return (
      <div className="f-agentset-run">
        <span className="yl-set__icon" aria-hidden />
        <span className="f-agentset-run__words">
          <span className="f-agentset-run__state">
            {update.latest ? `Version ${update.latest} is out` : 'A newer version is out'}
          </span>
          {update.current && (
            <span className="f-agentset-run__meta">You have {update.current}</span>
          )}
        </span>
        {update.canUpdate ? (
          <button className="yl-set__btn" data-ink="" onClick={() => updateAgent(agent.id)}>
            Update
          </button>
        ) : (
          <button className="yl-set__btn" onClick={() => openPage(update.url)}>
            How to update
          </button>
        )}
      </div>
    )

  return null
}
