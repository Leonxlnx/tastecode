/**
 * Settings › Agents, over the list: the newer versions of the agents' programs in one line, with one
 * button for all of them. How it goes and how it ended is said in the same place; what one agent
 * waits for or why its update failed is on its own row (AgentsPage.tsx). An update that would take a
 * running chat's files away waits for that chat (engine/agents/setup.ts), and the line says so.
 */
import { Fragment, type ReactNode } from 'react'
import type { Agent, AgentRun, AgentsSetup, AgentUpdate } from '@yolren/contracts'
import { useAgents } from '../agents'
import { canSetUp, stopRun, updateAgent, useSetup } from '../features/agentset/store'
import { plural } from '../features/usage/format'
import { Fold } from '../Fold'
import { markOf, openPage, waitsFor, WhatsNew } from './InstallCard'
import { Sign } from './parts'
import '../styles/features/accounts.css'

type Due = { agent: Agent; update: AgentUpdate }
type Under = { agent: Agent; run: AgentRun }

/** What the line speaks of: what is on its way, else what could be, else what has just come. */
export function updatesOf(
  agents: readonly Agent[],
  setup: AgentsSetup,
): { due: Due[]; busy: Under[]; done: Under[] } {
  const runs = setup.runs.flatMap((run) => {
    const agent = run.kind === 'update' && agents.find((one) => one.id === run.agent)
    return agent ? [{ agent, run }] : []
  })
  return {
    busy: runs
      .filter(({ run }) => run.phase === 'running' || run.phase === 'waiting')
      .sort((a, b) => Number(b.run.phase === 'running') - Number(a.run.phase === 'running')),
    done: runs.filter(({ run }) => run.phase === 'done'),
    due: setup.updates.flatMap((update) => {
      const agent = agents.find((one) => one.id === update.agent && one.installed === true)
      // One that failed or was stopped has Try again on its own row.
      return agent && !setup.runs.some((run) => run.agent === agent.id) ? [{ agent, update }] : []
    }),
  }
}

const versioned = (agent: Agent, version: string | undefined) =>
  version ? `${agent.name} ${version}` : agent.name

export function AgentUpdates() {
  const setup = useSetup()
  const { agents } = useAgents()
  if (!canSetUp() || !setup.known) return null
  const { due, busy, done } = updatesOf(agents, setup)
  return (
    <Fold>
      {busy.length > 0 ? (
        <Busy busy={busy} />
      ) : due.length > 0 ? (
        <Out due={due} />
      ) : done.length > 0 ? (
        <Line phase="done" label={doneWords(done)} />
      ) : null}
    </Fold>
  )
}

const doneWords = (done: Under[]) =>
  done.length === 1
    ? `${done[0]!.agent.name} updated${done[0]!.run.version ? ` to ${done[0]!.run.version}` : ''}`
    : `${plural(done.length, 'agent', 'agents')} updated`

function Line({
  phase,
  label,
  about,
  said,
  act,
}: {
  phase: 'update' | 'running' | 'waiting' | 'done'
  label: string
  about?: ReactNode
  /** What the program under way printed last. */
  said?: string | undefined
  act?: { label: string; name?: string; run: () => void }
}) {
  return (
    <div className="yl-set__sheet f-agent-updates">
      <div className="f-set__row" data-big="" data-phase={phase}>
        <Sign>{markOf(phase)}</Sign>
        <span className="yl-set__words">
          <span className="yl-set__label" role="status">
            {label}
          </span>
          {(about || said) && (
            <span className="yl-set__about" data-mono={about ? undefined : ''} title={said}>
              {about ?? said}
            </span>
          )}
        </span>
        {act && (
          <button type="button" className="yl-set__btn" aria-label={act.name} onClick={act.run}>
            {act.label}
          </button>
        )}
      </div>
    </div>
  )
}

function Busy({ busy }: { busy: Under[] }) {
  const [first, ...rest] = busy
  const { agent, run } = first!
  const running = run.phase === 'running'
  return (
    <Line
      phase={running ? 'running' : 'waiting'}
      label={
        running
          ? `Updating ${versioned(agent, run.version)}`
          : `${versioned(agent, run.version)} ${run.chats ? waitsFor(run.chats).toLowerCase() : 'is up next'}`
      }
      {...(rest.length > 0
        ? {
            about: rest
              .map((one) =>
                one.run.chats
                  ? `${one.agent.name} ${waitsFor(one.run.chats).toLowerCase()}`
                  : `Then ${one.agent.name}`,
              )
              .join(' · '),
          }
        : running
          ? { said: run.line }
          : {})}
      act={{
        label: running ? 'Stop' : 'Don’t update',
        run: () => {
          for (const one of busy) stopRun(one.agent.id)
        },
      }}
    />
  )
}

function Out({ due }: { due: Due[] }) {
  const can = due.filter(({ update }) => update.canUpdate)
  const [only] = due.length === 1 ? due : []
  if (only) {
    const { agent, update } = only
    return (
      <Line
        phase="update"
        label={`${versioned(agent, update.latest)} is out`}
        about={
          (update.current || update.notes) && (
            <>
              {update.current && `You have ${update.current}`}
              {update.current && update.notes && ' · '}
              {update.notes && <WhatsNew url={update.notes} of={agent.name} />}
            </>
          )
        }
        act={
          update.canUpdate
            ? { label: 'Update', name: `Update ${agent.name}`, run: () => updateAgent(agent.id) }
            : {
                label: 'How to update',
                name: `How to update ${agent.name}`,
                run: () => openPage(update.url),
              }
        }
      />
    )
  }
  return (
    <Line
      phase="update"
      label={`${due.length} updates`}
      about={due.map(({ agent, update }, at) => (
        <Fragment key={agent.id}>
          {at > 0 && ' · '}
          {update.notes ? (
            <button
              type="button"
              className="f-agentset-new"
              title={`What’s new in ${agent.name}`}
              onClick={() => openPage(update.notes!)}
            >
              {versioned(agent, update.latest)}
            </button>
          ) : (
            versioned(agent, update.latest)
          )}
        </Fragment>
      ))}
      {...(can.length > 0
        ? {
            act: {
              label: can.length === due.length ? 'Update all' : `Update ${can.length}`,
              name:
                can.length === due.length
                  ? 'Update all agents'
                  : `Update ${can.map(({ agent }) => agent.name).join(', ')}`,
              run: () => {
                for (const { agent } of can) updateAgent(agent.id)
              },
            },
          }
        : {})}
    />
  )
}
