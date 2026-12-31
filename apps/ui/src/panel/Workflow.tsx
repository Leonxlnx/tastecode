/**
 * What a workflow did, on its page (Helper.tsx): what it is for, how far it is, and its agents by
 * phase, each with its state, its model and its time. An agent opens in place to what it was
 * asked, what it does now and its result, and leads to its conversation where that can be read.
 * The phase at work stands open while it runs, and after that one something failed in; the others
 * are a line each.
 */
import type { ReactNode } from 'react'
import type { ChatHelper, ChatWorkflow, ChatWorkflowAgent } from '@yolren/contracts'
import { Markdown } from '../chat/Markdown'
import { Clock } from '../features/subagents/parts'
import { Progress } from '../features/work/parts'
import { sortName } from '../features/work/names'
import {
  failureOf,
  HELPER_ENDS,
  lasted,
  modelOf,
  nowOf,
  phaseNow,
  plural,
  QUEUED,
  stepsOf,
  tokensOf,
} from '../features/work/words'
import { FailedIcon, RunningIcon, StopIcon, TaskOpenIcon } from '../icons'
import { effortName } from '../models'
import { CheckIcon, ChevronIcon } from '../pages/NavIcons'

/** With no more agents than this every phase is open. */
const FEW = 8

type Phase = { key: string; name?: string; agents: ChatWorkflowAgent[] }

/** Its agents by phase, those told of no phase last. A phase that has not begun has none. */
export function phasesOf({ phases = [], agents = [] }: ChatWorkflow): Phase[] {
  const named = phases.map((name, at): Phase => ({
    key: `${at}`,
    name,
    agents: agents.filter((one) => one.phase === at),
  }))
  const loose = agents.filter((one) => one.phase === undefined || one.phase >= phases.length)
  return loose.length ? [...named, { key: 'loose', agents: loose }] : named
}

const isOver = (agent: ChatWorkflowAgent) => agent.state !== 'queued' && agent.state !== 'running'

/** "3 of 10 done", "8 agents · 2 failed". */
function Done({ of, running }: { of: readonly ChatWorkflowAgent[]; running: boolean }) {
  if (of.length === 0) return running ? 'Not started' : 'Not reached'
  const over = of.filter(isOver).length
  const failed = of.filter((one) => one.state === 'failed').length
  return (
    <>
      {over === of.length ? plural(of.length, 'agent') : `${over} of ${of.length} done`}
      {failed > 0 && (
        <>
          {' · '}
          <span className="f-flow__failed">{failed} failed</span>
        </>
      )}
    </>
  )
}

/** What of it was opened or closed by hand; the rest goes by what happens in it. */
export type ByHand = ReadonlyMap<string, boolean>

export function WorkflowAgents({
  helper,
  workflow,
  hand,
  onHand,
  onTalk,
}: {
  helper: ChatHelper
  workflow: ChatWorkflow
  hand: ByHand
  onHand: (hand: ByHand) => void
  onTalk: (agent: string) => void
}) {
  const flip = (key: string, on: boolean) => onHand(new Map(hand).set(key, on))
  const running = helper.state === 'running'
  const phases = phasesOf(workflow)
  const now = running ? phaseNow(workflow) : undefined
  const isOpen = ({ key, agents }: Phase) =>
    hand.get(key) ??
    (agents.length > 0 &&
      ((workflow.agents?.length ?? 0) <= FEW ||
        key === `${now}` ||
        agents.some((one) => one.state === (running ? 'running' : 'failed'))))
  const rows = (agents: readonly ChatWorkflowAgent[]) =>
    agents.map((agent) => (
      <AgentRow
        key={agent.id}
        agent={agent}
        open={hand.get(`agent ${agent.id}`) ?? false}
        onFlip={(on) => flip(`agent ${agent.id}`, on)}
        onTalk={onTalk}
      />
    ))
  return (
    <>
      {helper.task && <p className="f-subagents-words">{helper.task}</p>}
      {running && <Progress of={workflow} />}
      {!running && <Report helper={helper} />}
      {phases.length === 0 && (
        <p className="f-subagents-note">
          {running ? 'No agent has started yet.' : 'Nothing is known of its agents.'}
        </p>
      )}
      <div className="f-flow">
        {phases.map((phase) =>
          phase.name === undefined && phases.length === 1 ? (
            <div key={phase.key} role="list" aria-label="Agents">
              {rows(phase.agents)}
            </div>
          ) : (
            <section key={phase.key} aria-label={phase.name ?? 'Other agents'}>
              <h3 className="f-flow__phase">
                <button
                  className="f-flow__head yl-hov"
                  aria-expanded={phase.agents.length ? isOpen(phase) : undefined}
                  disabled={phase.agents.length === 0}
                  onClick={() => flip(phase.key, !isOpen(phase))}
                >
                  <span className="f-flow__mark">
                    {phase.agents.length > 0 && (
                      <ChevronIcon className="f-flow__chevron" size={14} />
                    )}
                  </span>
                  <span className="f-flow__name">{phase.name ?? 'Other agents'}</span>
                  <span className="f-flow__when">
                    <Done of={phase.agents} running={running} />
                  </span>
                </button>
              </h3>
              {isOpen(phase) && <div role="list">{rows(phase.agents)}</div>}
            </section>
          ),
        )}
      </div>
    </>
  )
}

function Mark({ state }: { state: ChatWorkflowAgent['state'] }) {
  if (state === 'running') return <RunningIcon kind="chase" />
  if (state === 'queued') return <TaskOpenIcon size={14} />
  if (state === 'failed') return <FailedIcon />
  if (state === 'stopped') return <StopIcon size={14} />
  return <CheckIcon size={14} />
}

function AgentRow({
  agent,
  open,
  onFlip,
  onTalk,
}: {
  agent: ChatWorkflowAgent
  open: boolean
  onFlip: (open: boolean) => void
  onTalk: (agent: string) => void
}) {
  const { state } = agent
  const long = lasted(agent.ms)
  const when =
    state === 'queued'
      ? QUEUED
      : state === 'running'
        ? agent.at !== undefined && <Clock since={agent.at} />
        : state === 'done'
          ? long || HELPER_ENDS.done
          : [HELPER_ENDS[state], long].filter(Boolean).join(' · ')
  const facts = [
    agent.type && sortName(agent.type),
    modelOf(agent),
    agent.effort ? effortName(agent.effort) : '',
    stepsOf(agent),
    tokensOf(agent),
  ].filter(Boolean)
  const line = state === 'running' ? nowOf(agent.now ?? '') : failureOf(agent)?.line
  const title = agent.label ?? (agent.type ? sortName(agent.type) : 'Agent')
  return (
    <div className="f-flow__agent" role="listitem" data-state={state}>
      <button
        className="f-flow__row yl-hov"
        aria-expanded={open}
        title={title}
        onClick={() => onFlip(!open)}
      >
        <span className="f-flow__mark">
          <Mark state={state} />
        </span>
        <span className="f-flow__text">
          <span className="f-flow__first">
            <span className="f-flow__title">{title}</span>
            <span className="f-flow__model">{modelOf(agent)}</span>
            <span className="f-flow__when">{when}</span>
          </span>
          {line && !open && <span className="f-work__line">{line}</span>}
        </span>
      </button>
      {open && (
        <div className="f-flow__more">
          {facts.length > 0 && <p className="f-subagents-note">{facts.join(' · ')}</p>}
          <Said label="Asked" text={agent.task} />
          {state === 'running' ? <Said label="Now" text={agent.now} /> : <Report helper={agent} />}
          {!agent.task && !agent.now && !agent.report && !agent.transcript && (
            <p className="f-subagents-note">Its agent told no more of it.</p>
          )}
          {agent.transcript && (
            <button
              className="yl-textbtn f-flow__talk"
              data-row={agent.id}
              onClick={() => onTalk(agent.id)}
            >
              Open conversation
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="f-subagents-section">
      <h4 className="f-subagents-label">{label}</h4>
      {children}
    </section>
  )
}

export function Said({ label, text }: { label: string; text: string | undefined }) {
  return text ? (
    <Section label={label}>
      <p className="f-subagents-words">{text}</p>
    </Section>
  ) : null
}

/** What came of it, or why it failed: in plain words where those are known, and in its own. */
export function Report({ helper }: { helper: Pick<ChatWorkflowAgent, 'state' | 'report'> }) {
  const failure = failureOf(helper)
  if (!helper.report) return null
  const plain = failure && !failure.whole.startsWith(failure.line)
  return (
    <Section label={failure ? 'Why it failed' : 'Result'}>
      {plain && <p className="f-subagents-words">{failure.line}</p>}
      {plain ? (
        <p className="f-subagents-note f-flow__own">{failure.whole}</p>
      ) : (
        <div className="yl-msg yl-msg--agent yl-side__say">
          <Markdown text={helper.report} />
        </div>
      )}
    </Section>
  )
}
