/**
 * Settings › Agents, in each agent's sheet: installing its tool from here and keeping it
 * current, as the classic client's Settings › Providers does (provider-install.ts,
 * ProviderUpdates.tsx). The server runs the install or the update in a terminal of its own
 * (`providers.install`, `providers.update`), from its own table of commands; the sheet shows
 * that it's under way with the last line it printed, then how it ended. An agent that isn't
 * installed gets Install where the server can install it; one with a newer release gets
 * Update where the server can update it, else a link to its page. In the list of agents
 * that is one line of the agent's row (`RunLine`), on its own page a row (`RunRow`).
 */
import type { Agent, AgentRun } from '@yolren/contracts'
import { Fold } from '../Fold'
import { FailedIcon, RunningIcon } from '../icons'
import { canSetUp, installAgent, stopRun, updateAgent, useSetup } from '../features/agentset/store'
import { Sign } from './parts'
import { NewerIcon } from './RowIcons'
import '../styles/features/agentset.css'

/** Opens a page in your browser (the desktop shell sends a window.open there). */
export const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** What is going on with an agent's tool comes and goes in a room of its own. `brief`: in the list. */
export function AgentRunRows({ agent, brief = false }: { agent: Agent; brief?: boolean }) {
  const run = runOf(agent, useSetup())
  return (
    <Fold>
      {run && (brief ? <RunLine agent={agent} run={run} /> : <RunRow agent={agent} run={run} />)}
    </Fold>
  )
}

/**
 * What brings an agent that isn't here, at the end of its line: Set up where the server can do it
 * (its install, then its sign-in: `onStart`), else its command to copy, or its page. While it
 * installs, the row under it has the say.
 */
export function InstallAct({ agent, onStart }: { agent: Agent; onStart?: () => void }) {
  const setup = useSetup()
  if (setup.runs.some((one) => one.agent === agent.id)) return null
  if (canSetUp() && setup.roster.find((one) => one.id === agent.id)?.canInstall)
    return (
      <button
        className="yl-set__btn"
        aria-label={`Set up ${agent.name}: install it, then sign in`}
        onClick={() => {
          onStart?.()
          installAgent(agent.id)
        }}
      >
        Set up
      </button>
    )
  const { command, url } = agent.install ?? {}
  if (command) return <code className="f-agentset-command">{command}</code>
  return url ? (
    <button className="yl-set__btn" onClick={() => openPage(url)}>
      How to install
    </button>
  ) : null
}

type Run = {
  phase: AgentRun['phase'] | 'update'
  /** What is going on, or that there is something newer. */
  words: string
  /** The last line the tool printed. */
  line?: string | undefined
  /** What is here now. */
  have?: string
  acts: { label: string; run: () => void; next?: boolean }[]
}

function runOf(agent: Agent, setup: ReturnType<typeof useSetup>): Run | null {
  if (!canSetUp() || !setup.known) return null
  const run = setup.runs.find((one) => one.agent === agent.id)
  const update = setup.updates.find((one) => one.agent === agent.id)

  if (run) {
    const installs = run.kind === 'install'
    const verb = installs ? 'install' : 'update'
    const again = () => (installs ? installAgent(agent.id) : updateAgent(agent.id))
    return {
      phase: run.phase,
      line: run.line,
      ...(run.phase === 'running'
        ? {
            words: installs ? 'Installing…' : 'Updating…',
            acts: [{ label: 'Stop', run: () => stopRun(agent.id) }],
          }
        : run.phase === 'done'
          ? { words: installs ? 'Installed' : 'Updated', acts: [] }
          : {
              words:
                run.phase === 'stopped' ? `The ${verb} was stopped.` : `The ${verb} didn’t finish.`,
              acts: [
                { label: 'OK', run: () => stopRun(agent.id, true) },
                { label: 'Try again', run: again, next: true },
              ],
            }),
    }
  }

  if (agent.installed === true && update)
    return {
      phase: 'update',
      words: update.latest ? `Version ${update.latest} is out` : 'A newer version is out',
      ...(update.current ? { have: `You have ${update.current}` } : {}),
      acts: [
        update.canUpdate
          ? { label: 'Update', run: () => updateAgent(agent.id) }
          : { label: 'How to update', run: () => openPage(update.url) },
      ],
    }

  return null
}

const markOf = (phase: Run['phase']) =>
  phase === 'running' ? (
    <RunningIcon kind="chase" />
  ) : phase === 'failed' ? (
    <FailedIcon />
  ) : phase === 'update' ? (
    <NewerIcon />
  ) : null

/** On an agent's own page: a row as every other one there. */
function RunRow({ agent, run }: { agent: Agent; run: Run }) {
  const about = run.line ?? run.have
  return (
    <div className="f-set__row f-agentset-run" data-big="" data-phase={run.phase}>
      <Sign>{markOf(run.phase)}</Sign>
      <span className="yl-set__words">
        <span className="yl-set__label" role="status">
          {run.words}
        </span>
        {about && (
          <span className="yl-set__about" title={about} data-mono={run.line ? '' : undefined}>
            {about}
          </span>
        )}
      </span>
      {run.acts.map((act) => (
        <button
          key={act.label}
          className="yl-set__btn"
          data-ink={act.next ? '' : undefined}
          aria-label={`${act.label}: ${agent.name}`}
          onClick={act.run}
        >
          {act.label}
        </button>
      ))}
    </div>
  )
}

/** In the list: one quiet line of the agent's own row, under its words, its buttons as words where
    every row's end stands. */
function RunLine({ agent, run }: { agent: Agent; run: Run }) {
  return (
    <div className="f-agentset-line" data-phase={run.phase}>
      {run.phase !== 'update' && markOf(run.phase)}
      <span className="f-agentset-line__words" role="status" title={run.have}>
        {run.words}
      </span>
      {run.line && (
        <code className="f-agentset-line__said" title={run.line}>
          {run.line}
        </code>
      )}
      <span className="f-agentset-line__acts">
        {run.acts.map((act) => (
          <button
            key={act.label}
            type="button"
            aria-label={`${act.label}: ${agent.name}`}
            onClick={act.run}
          >
            {act.label}
          </button>
        ))}
      </span>
    </div>
  )
}
