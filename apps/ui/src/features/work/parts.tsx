/**
 * The marks of what works beside a chat, the same ones wherever it shows. A mark says what
 * something is: the maker's logo for a subagent, one drawing each for a command, a watch and a
 * workflow. While it works it breathes, all of them alike and in step; at rest it stands still.
 */
import { useState, type ReactNode } from 'react'
import type { AgentId, ChatHelper, ChatWorkflow } from '@yolren/contracts'
import { accountOf, shortNameOf, useAgents } from '../../agents'
import { useSummary } from '../../chat/store'
import { SideChatIcon, TerminalIcon } from '../../icons'
import { sameModel } from '../../listed-as'
import type { Task } from '../../tasks'
import { AgentMark } from '../../WorkingMark'
import { Clock } from '../subagents/parts'
import { WatchIcon, WorkflowIcon } from './icons'
import type { ScheduledRun } from './list'
import { helperFacts, isWorkflow, lasted, NEEDS_YOU, QUEUED } from './words'
import '../../styles/features/work.css'

/** One breath: `yl-working` in styles/desktop.css. */
const BREATH_MS = 2000

function Breathing({ children }: { children: ReactNode }) {
  const [delay] = useState(() => `${-(performance.now() % BREATH_MS)}ms`)
  return (
    <span className="yl-working" style={{ animationDelay: delay }} aria-hidden>
      {children}
    </span>
  )
}

function Mark({ works, children }: { works: boolean; children: ReactNode }) {
  return (
    <span className="f-work__mark" data-works={works || undefined}>
      {works ? <Breathing>{children}</Breathing> : children}
    </span>
  )
}

/** It does something now: one that waits for you or for room does not. */
export const isWorking = (helper: ChatHelper) =>
  helper.state === 'running' && !helper.needs && !helper.queued

/** `agent`: the one the chat runs on, where the subagent does not say its own. */
export function HelperMark({ helper, agent }: { helper: ChatHelper; agent?: AgentId | undefined }) {
  const maker = helper.agent ?? helper.source ?? agent
  return (
    <Mark works={isWorking(helper)}>
      {isWorkflow(helper) ? (
        <WorkflowIcon size={14} />
      ) : maker ? (
        <AgentMark agent={maker} />
      ) : (
        <SideChatIcon size={14} />
      )}
    </Mark>
  )
}

export function TaskMark({ task }: { task: Pick<Task, 'kind' | 'status'> }) {
  return (
    <Mark works={task.status === 'running'}>
      {task.kind === 'workflow' ? (
        <WorkflowIcon size={14} />
      ) : task.kind === 'agent' ? (
        <SideChatIcon size={14} />
      ) : task.kind === 'monitor' ? (
        <WatchIcon size={14} />
      ) : (
        <TerminalIcon size={14} />
      )}
    </Mark>
  )
}

export function RunMark({ run }: { run: ScheduledRun }) {
  return (
    <Mark works={!run.needs}>
      <AgentMark agent={run.agent} />
    </Mark>
  )
}

/** How far a workflow is: what failed is part of what is over. */
export function Progress({ of }: { of: ChatWorkflow }) {
  if (!of.total) return null
  return (
    <span className="f-work__bar" aria-hidden>
      <span style={{ width: `${(100 * Math.min(of.ended, of.total)) / of.total}%` }} />
    </span>
  )
}

/** A model by its own name, as its agent lists it; its id where that does not. */
export function useModelName(agent: AgentId | undefined, model: string | undefined): string {
  const { agents } = useAgents()
  if (!model) return ''
  return sameModel(agents.find((one) => one.id === agent)?.models ?? [], model)?.name ?? model
}

/** The account a subagent runs as, called as everywhere; nothing where that is its chat's own. */
export function useAccountName({ agent, source, account }: ChatHelper): string {
  const { agents } = useAgents()
  const runs = account ? agents.find((one) => one.id === (agent ?? source)) : undefined
  const its = runs && accountOf(runs, account)
  const name = its ? shortNameOf(runs, its) : ''
  // One that nothing tells apart goes by its agent, whose logo stands before the row.
  return name === runs?.name ? '' : name
}

/**
 * At the end of the row of the call that started a subagent or a workflow, in the chat: what is
 * known of it, how it ended (`children`) and its time (ticking while it runs), in the words and the
 * order of the Tasks tab.
 */
export function HelperMeta({
  chat,
  helper: told,
  children,
}: {
  chat: string
  helper: ChatHelper
  children?: ReactNode
}) {
  const agent = useSummary(chat)?.agent
  const name = useModelName(told.source ?? agent, told.model)
  const helper = told.modelName || !name ? told : { ...told, modelName: name }
  const running = helper.state === 'running'
  const time = helper.queued ? (
    QUEUED
  ) : running ? (
    helper.needs ? null : (
      <Clock key="time" since={helper.at} />
    )
  ) : (
    lasted(helper.ms)
  )
  const facts = helperFacts(helper, useAccountName(helper)).join(' · ')
  return (
    <span className="f-subagents-meta">
      {running && helper.needs && <span className="f-subagents-needs">{NEEDS_YOU}</span>}
      {facts && <span className="f-subagents-facts">{facts}</span>}
      {children}
      {time && <span>{time}</span>}
    </span>
  )
}

/** The mark of that row. */
export function HelperRowMark({ chat, helper }: { chat: string; helper: ChatHelper }) {
  return <HelperMark helper={helper} agent={useSummary(chat)?.agent} />
}
