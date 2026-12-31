/**
 * Settings › Agents: installing an agent's tool from here and keeping it current, as the classic
 * client's Settings › Providers does (provider-install.ts, ProviderUpdates.tsx). The server runs the
 * install or the update in a terminal of its own (`providers.install`, `providers.update`), from its
 * own table of commands. `runOf` says how that stands in words: in the list it takes the line under
 * the agent's name (AgentsPage.tsx), on the agent's own page it is a row (`AgentRunRows`). What is new
 * for all of them at once is over the list (AgentUpdates.tsx). An agent that isn't installed gets Set
 * up where the server can install it, else its command to copy, or its page.
 */
import type { Agent, AgentRun, AgentsSetup } from '@yolren/contracts'
import { Fold } from '../Fold'
import { FailedIcon, RunningIcon } from '../icons'
import { CheckIcon } from '../pages/NavIcons'
import { canSetUp, installAgent, stopRun, updateAgent, useSetup } from '../features/agentset/store'
import { plural } from '../features/usage/format'
import { Sign } from './parts'
import { ClockIcon, NewerIcon } from './RowIcons'
import '../styles/features/agentset.css'

/** Opens a page in your browser (the desktop shell sends a window.open there). */
export const openPage = (url: string) => window.open(url, '_blank', 'noopener,noreferrer')

/** What is going on with an agent's tool comes and goes in a room of its own. */
export function AgentRunRows({ agent }: { agent: Agent }) {
  const run = runOf(agent, useSetup())
  return <Fold>{run && <RunRow agent={agent} run={run} />}</Fold>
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

export type Run = {
  phase: AgentRun['phase'] | 'update'
  /** What is going on, or that there is something newer. */
  words: string
  /** The last line the tool printed. */
  line?: string | undefined
  /** What is here now. */
  have?: string
  /** Where its makers say what is new. */
  notes?: string | undefined
  acts: { label: string; run: () => void; next?: boolean }[]
}

/** Why an update that was asked for hasn't begun. */
export const waitsFor = (chats: number | undefined) =>
  chats ? `Waits for ${plural(chats, 'chat', 'chats')} to finish` : 'Up next'

export function runOf(agent: Agent, setup: AgentsSetup): Run | null {
  if (!canSetUp() || !setup.known) return null
  const run = setup.runs.find((one) => one.agent === agent.id)
  const update = setup.updates.find((one) => one.agent === agent.id)

  if (run) {
    const installs = run.kind === 'install'
    const verb = installs ? 'install' : 'update'
    const again = () => (installs ? installAgent(agent.id) : updateAgent(agent.id))
    const to = run.version ? ` to ${run.version}` : ''
    return {
      phase: run.phase,
      line: run.line,
      ...(run.phase === 'running'
        ? {
            words: installs ? 'Installing…' : `Updating${to}…`,
            acts: [{ label: 'Stop', run: () => stopRun(agent.id) }],
          }
        : run.phase === 'waiting'
          ? {
              words: waitsFor(run.chats),
              acts: [{ label: 'Don’t update', run: () => stopRun(agent.id) }],
            }
          : run.phase === 'done'
            ? { words: installs ? 'Installed' : `Updated${to}`, acts: [] }
            : {
                words:
                  run.phase === 'stopped' ? `The ${verb} was stopped` : `The ${verb} didn’t finish`,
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
      notes: update.notes,
      acts: [
        update.canUpdate
          ? { label: 'Update', run: () => updateAgent(agent.id) }
          : { label: 'How to update', run: () => openPage(update.url) },
      ],
    }

  return null
}

export const markOf = (phase: Run['phase']) =>
  phase === 'running' ? (
    <RunningIcon kind="chase" />
  ) : phase === 'failed' ? (
    <FailedIcon />
  ) : phase === 'update' ? (
    <NewerIcon />
  ) : phase === 'waiting' ? (
    <ClockIcon />
  ) : phase === 'done' ? (
    <CheckIcon />
  ) : null

/** What a release brought, on its makers' page. */
export function WhatsNew({ url, of }: { url: string; of: string }) {
  return (
    <button
      type="button"
      className="f-agentset-new"
      aria-label={`What’s new in ${of}`}
      onClick={() => openPage(url)}
    >
      What’s new
    </button>
  )
}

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
        {(about || run.notes) && (
          <span className="yl-set__about" title={about} data-mono={run.line ? '' : undefined}>
            {about}
            {about && run.notes && ' · '}
            {run.notes && <WhatsNew url={run.notes} of={agent.name} />}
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
