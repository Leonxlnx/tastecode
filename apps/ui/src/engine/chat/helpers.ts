/**
 * A chat's helpers (the sub-agents its agent starts), as the window shows them: on the row of
 * the call that started each (`ChatItem.helper`), and as the Tasks tab lists them.
 *
 * The server sends a helper's whole snapshot again on its call's item whenever it changes (a
 * tool step at most, never per streamed piece), so a helper is made anew from its snapshot
 * each time and nothing here is on the per-delta path.
 *
 * Pure: the service that keeps the lists current is `engine/helpers/service.ts`.
 */
import type {
  ChatEvent,
  ChatHelper,
  ChatItem,
  ChatWorkflow,
  ChatWorkflowAgent,
} from '@yolren/contracts'
import type { DomainEvent, Item, Subagent } from '../core/dev'
import { sourceId } from '../core/sources'
import { describe } from './items'
import { doingOf } from './words'

type Workflow = NonNullable<Subagent['workflow']>
type Told = NonNullable<Workflow['agents']>[number]

export type ToolRowWithHelper = Extract<ChatItem, { kind: 'tool' }> & { helper: ChatHelper }

const STATES: Record<Subagent['state'], ChatHelper['state']> = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  interrupted: 'stopped',
}

const AGENT_STATES: Record<Told['state'], ChatWorkflowAgent['state']> = {
  ...STATES,
  queued: 'queued',
}

/** What an agent of a workflow is at, in the words a step of the chat has. It is told as the tool's
    name and what that was called with ("Read · src/rows.ts"), or in words already. */
function nowOf(doing: string): string {
  const [, tool, on] = /^([a-z][\w:-]*)(?: · (.+))?$/i.exec(doing) ?? []
  if (!tool) return doing
  const step = describe(tool, undefined, '')
  return doingOf(on ? { ...step, detail: on } : step)
}

/** One agent of a workflow. What nobody said stays absent. */
const agentOf = ({ startedAt, durationMs, doing, ...agent }: Told): ChatWorkflowAgent => ({
  id: agent.id,
  ...(agent.label ? { label: agent.label } : {}),
  ...(agent.phase === undefined ? {} : { phase: agent.phase }),
  state: AGENT_STATES[agent.state],
  ...(agent.type ? { type: agent.type } : {}),
  ...(agent.model ? { model: agent.model } : {}),
  ...(agent.effort ? { effort: agent.effort } : {}),
  ...(startedAt === undefined ? {} : { at: startedAt }),
  ...(durationMs === undefined ? {} : { ms: durationMs }),
  ...(agent.toolUses ? { tools: agent.toolUses } : {}),
  ...(agent.tokens ? { tokens: agent.tokens } : {}),
  ...(doing ? { now: nowOf(doing) } : {}),
  ...(agent.task ? { task: agent.task } : {}),
  ...(agent.summary ? { report: agent.summary } : {}),
  ...(agent.transcriptId ? { transcript: agent.transcriptId } : {}),
})

/** A workflow as the window shows it. Its counts are its agents' where only those were told. */
function workflowOf({ name, phases, agents, ...told }: Workflow): ChatWorkflow {
  const over = agents?.filter((one) => one.state !== 'queued' && one.state !== 'running') ?? []
  return {
    ...(name ? { name } : {}),
    ...(phases?.length ? { phases: [...phases] } : {}),
    ...(agents?.length ? { agents: agents.map(agentOf) } : {}),
    total: told.total ?? agents?.length ?? 0,
    ended: told.ended ?? over.length,
    failed: told.failed ?? over.filter((one) => one.state === 'failed').length,
  }
}

/** A workflow that is over: none of its agents works or waits any more. One the app closed under is
    not told so; its last snapshot has them as they were. */
const settled = (workflow: ChatWorkflow): ChatWorkflow => ({
  ...workflow,
  ...(workflow.agents
    ? {
        agents: workflow.agents.map((agent): ChatWorkflowAgent => {
          if (agent.state !== 'running' && agent.state !== 'queued') return agent
          const { now: _now, ...rest } = agent
          return { ...rest, state: 'stopped' }
        }),
      }
    : {}),
})

/**
 * A helper from its snapshot on the call that started it. What it reported isn't here: the
 * row carries it as its output (`report` is added where the row isn't at hand).
 */
export function helperOf(item: Pick<Item, 'id' | 'createdAt'>, agent: Subagent): ChatHelper {
  const state = STATES[agent.state]
  const running = state === 'running'
  const task = agent.description?.trim()
  const workflow = agent.workflow && workflowOf(agent.workflow)
  return {
    item: item.id,
    ...(agent.provider
      ? { source: sourceId({ provider: agent.provider, agent: agent.agent }) }
      : {}),
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.effort ? { effort: agent.effort } : {}),
    ...(agent.name ? { name: agent.name } : {}),
    ...(agent.type ? { type: agent.type } : {}),
    ...(task ? { task } : {}),
    ...(workflow ? { workflow: running ? workflow : settled(workflow) } : {}),
    state,
    ...(agent.background ? { background: true } : {}),
    ...(agent.toolUses ? { tools: agent.toolUses } : {}),
    ...(agent.tokens ? { tokens: agent.tokens } : {}),
    at: item.createdAt,
    ...(!running && agent.durationMs !== undefined ? { ms: agent.durationMs } : {}),
    ...(!running && agent.endedAt !== undefined ? { ended: agent.endedAt } : {}),
    ...(running && agent.lastTool ? { now: doingOf(describe(agent.lastTool, undefined, '')) } : {}),
    ...(running && agent.attention ? { needs: agent.attention } : {}),
    ...(running && agent.askingThreadId ? { asking: agent.askingThreadId } : {}),
    ...(running && agent.queued ? { queued: true as const } : {}),
    ...(agent.branch ? { branch: agent.branch } : {}),
  }
}

/**
 * Whether a helper has yet to start: it waits for your yes, or for room. One that asks while it
 * works has a chat of its own.
 */
export const yetToStart = (agent: Subagent | undefined): boolean =>
  agent?.state === 'running' &&
  (agent.queued === true || (agent.attention === 'approval' && agent.threadId === undefined))

/**
 * A helper whose call was left open when its turn ended (stopped, or failed on an error): the
 * row says it failed, so the helper doesn't run on either. One sent to the background had its
 * call end long before, and isn't touched. `at`: when the turn ended, and the helper with it.
 */
export function endedWithTurn(
  helper: ChatHelper,
  how: 'stopped' | 'failed',
  at?: number,
): ChatHelper {
  if (helper.state !== 'running') return helper
  const { now: _now, needs: _needs, asking: _asking, queued: _queued, ...rest } = helper
  return {
    ...rest,
    ...(rest.workflow ? { workflow: settled(rest.workflow) } : {}),
    state: how,
    ...(at === undefined ? {} : { ended: Math.max(at, helper.at) }),
  }
}

const isHelperRow = (item: ChatItem): item is ToolRowWithHelper =>
  item.kind === 'tool' && item.helper !== undefined

/** A row's helper with what it reported (the row's output). */
const fromRow = (row: ToolRowWithHelper): ChatHelper =>
  row.output ? { ...row.helper, report: row.output } : row.helper

/**
 * The helpers of one chat as the window was told them, kept from what goes to it: a whole
 * chat (`chat.history`) and what happens in it since (`chat.events`). A whole chat is looked
 * through once; events only for their own rows, and streamed text (`add`) not at all.
 */
export class HelperRows {
  private readonly rows = new Map<string, ChatHelper>()

  /** The whole chat, sent again. Returns whether its helpers changed. */
  whole(items: readonly ChatItem[]): boolean {
    let changed = false
    const seen = new Set<string>()
    for (const item of items) {
      if (!isHelperRow(item)) continue
      seen.add(item.id)
      const helper = fromRow(item)
      if (same(this.rows.get(item.id), helper)) continue
      this.rows.set(item.id, helper)
      changed = true
    }
    // Deleting the entry a Map's iteration is on is safe.
    for (const id of this.rows.keys())
      if (!seen.has(id)) {
        this.rows.delete(id)
        changed = true
      }
    return changed
  }

  /** What happened since. Returns whether its helpers changed. */
  events(events: readonly ChatEvent[]): boolean {
    let changed = false
    for (const event of events) {
      if (!('item' in event) || !isHelperRow(event.item)) continue
      const helper = fromRow(event.item)
      if (same(this.rows.get(event.item.id), helper)) continue
      this.rows.set(event.item.id, helper)
      changed = true
    }
    return changed
  }

  get size(): number {
    return this.rows.size
  }

  values(): IterableIterator<ChatHelper> {
    return this.rows.values()
  }
}

/** Two helpers that would be drawn the same. Small objects of plain values, but for a workflow's
    agents, which are told every other second at most. */
function same(a: ChatHelper | undefined, b: ChatHelper): boolean {
  if (!a) return false
  const keys = Object.keys(b) as (keyof ChatHelper)[]
  return (
    keys.length === Object.keys(a).length &&
    keys.every((key) => a[key] === b[key] || (key === 'workflow' && alike(a[key], b[key])))
  )
}

const alike = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * One list from two: what the chat's rows say, and what the server lists of the helpers it
 * started (those on pages of the chat not read yet among them). A row is the newer word.
 * Running ones first, then the rest; newest first in each.
 */
export function helperList(
  rows: Iterable<ChatHelper>,
  listed: Iterable<ChatHelper>,
  extra: (helper: ChatHelper) => ChatHelper = (helper) => helper,
): ChatHelper[] {
  const byItem = new Map<string, ChatHelper>()
  for (const helper of listed) byItem.set(helper.item, helper)
  for (const helper of rows) {
    const was = byItem.get(helper.item)
    // The server's list has what the row doesn't say (where it runs).
    byItem.set(helper.item, was ? { ...was, ...helper } : helper)
  }
  const all = [...byItem.values()].map(extra)
  const running = all.filter((one) => one.state === 'running').sort(newest)
  const rest = all.filter((one) => one.state !== 'running').sort(newest)
  return running.concat(rest)
}

const newest = (a: ChatHelper, b: ChatHelper) => b.at - a.at

/**
 * A saved conversation (`thread.subagentTranscript`: items, not events) as the events that
 * would have told it, so the mirror makes its rows as it does any chat's.
 */
export function savedEvents(items: readonly Item[]): { event: DomainEvent }[] {
  return items.map((item) => ({ event: { type: 'item.completed', item } }))
}
