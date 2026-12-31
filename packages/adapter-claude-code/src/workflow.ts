import {
  WORKFLOW_AGENTS_MAX,
  WORKFLOW_AGENT_TEXT_MAX,
  type SubagentState,
  type Workflow,
  type WorkflowAgent,
  type WorkflowAgentState,
} from '@harness/contracts'
import { z } from 'zod'

/**
 * A workflow (Claude Code's Workflow tool) as it is told while it runs: a script that starts
 * agents of its own, in phases.
 *
 * Its `task_progress` messages carry `workflow_progress`: what changed since the last one, an
 * entry for each phase that began and each agent that moved on, named by `type` and `index`. The
 * SDK's types leave the field out; the names of its parts are those claude 2.1.354 uses. So
 * each part is read by itself: one that is missing or has another form is left out, never the
 * message, and nothing is made up for it.
 */

/** Forgiving by the field: one of another form is as good as none. */
const text = z.string().trim().min(1).optional().catch(undefined)
const count = z.number().int().nonnegative().optional().catch(undefined)
const time = z.number().nonnegative().optional().catch(undefined)

const EntrySchema = z.object({
  type: z.string(),
  index: z.number().int().nonnegative(),
  // A phase.
  title: text,
  // An agent.
  label: text,
  phaseIndex: count,
  phaseTitle: text,
  state: text,
  agentId: text,
  agentType: text,
  model: text,
  effort: text,
  queuedAt: time,
  startedAt: time,
  durationMs: time,
  toolCalls: count,
  tokens: count,
  lastToolName: text,
  lastToolSummary: text,
  promptPreview: text,
  resultPreview: text,
  error: text,
})
type Entry = z.infer<typeof EntrySchema>

const STATES = new Map<string, WorkflowAgentState>([
  ['queued', 'queued'],
  ['pending', 'queued'],
  ['waiting', 'queued'],
  ['done', 'completed'],
  ['completed', 'completed'],
  ['success', 'completed'],
  ['cached', 'completed'],
  ['error', 'failed'],
  ['failed', 'failed'],
  ['skipped', 'interrupted'],
  ['stopped', 'interrupted'],
  ['killed', 'interrupted'],
  ['cancelled', 'interrupted'],
  ['aborted', 'interrupted'],
])

const isOver = (agent: WorkflowAgent) => agent.state !== 'queued' && agent.state !== 'running'

const cut = (words: string, most: number) =>
  words.length <= most ? words : `${words.slice(0, most - 1)}…`

type WorkflowMeta = { name?: string; description?: string; phases: string[] }

/** What a script says of itself in the `meta` it must begin with: plain literals, in any order. */
export function workflowMeta(input: Record<string, unknown>): WorkflowMeta {
  const script = typeof input['script'] === 'string' ? input['script'].slice(0, 8_000) : ''
  const literal = (key: string) =>
    new RegExp(`\\b${key}:\\s*(['"\`])((?:\\\\.|(?!\\1)[^\\\\\\n])+)\\1`, 'g')
  const plain = (words: string) => words.replace(/\\(.)/g, '$1').trim()
  const list = /\bphases:\s*\[([^\]]*)\]/.exec(script)?.[1] ?? ''
  // A phase has a name and a description of its own: the workflow's stand outside the list.
  const own = list ? script.replace(list, '') : script
  const said = (key: string) => {
    const found = literal(key).exec(own)?.[2]
    return found && plain(found)
  }
  const named = typeof input['name'] === 'string' ? input['name'].trim() : ''
  const name = said('name') || named
  const description = said('description')
  return {
    ...(name ? { name: cut(name, 200) } : {}),
    ...(description ? { description } : {}),
    phases: [...list.matchAll(literal('title'))].map((one) => cut(plain(one[2]!), 200)),
  }
}

/** Follows one workflow: what is told of it, put together to what stands on its row. */
export class WorkflowRun {
  #name: string | undefined
  /** Their names in order: those its script gives, then those it only tells as they begin. */
  readonly #phases: string[]
  readonly #agents = new Map<number, WorkflowAgent>()

  constructor(meta: { name?: string; phases: readonly string[] }) {
    this.#name = meta.name
    this.#phases = [...meta.phases]
  }

  named(name: string | undefined): void {
    if (name?.trim()) this.#name = cut(name.trim(), 200)
  }

  /** What changed. Anything not understood is left out. */
  progress(entries: readonly unknown[]): void {
    for (const raw of entries) {
      const parsed = EntrySchema.safeParse(raw)
      if (!parsed.success) continue
      if (parsed.data.type === 'workflow_phase') this.#phase(parsed.data.title)
      else if (parsed.data.type === 'workflow_agent') this.#agent(parsed.data)
    }
  }

  /** It is over: nothing it started goes on. */
  end(state: SubagentState): void {
    if (state === 'running') return
    for (const [index, agent] of this.#agents) {
      if (isOver(agent)) continue
      const { doing: _doing, ...rest } = agent
      // One that never began has no part in a workflow that ended well.
      const over = state === 'completed' && agent.state === 'running' ? 'completed' : 'interrupted'
      this.#agents.set(index, { ...rest, state: over })
    }
  }

  snapshot(): Workflow {
    const all = [...this.#agents].sort(([a], [b]) => a - b).map(([, agent]) => agent)
    const over = all.filter(isOver)
    return {
      ...(this.#name ? { name: this.#name } : {}),
      ...(this.#phases.length ? { phases: this.#phases.slice(0, 60) } : {}),
      ...(all.length ? { agents: shown(all) } : {}),
      total: all.length,
      ended: over.length,
      failed: over.filter((one) => one.state === 'failed').length,
    }
  }

  /** The place of a phase by its name; a new one joins at the end. */
  #phase(title: string | undefined): number | undefined {
    if (!title) return undefined
    const name = cut(title, 200)
    const at = this.#phases.indexOf(name)
    return at === -1 ? this.#phases.push(name) - 1 : at
  }

  #agent(entry: Entry): void {
    const was = this.#agents.get(entry.index)
    const state = STATES.get(entry.state ?? '') ?? began(entry, was)
    const over = state !== 'queued' && state !== 'running'
    // Tried again, what it said before is no longer so.
    const { doing: _doing, summary, durationMs, ...kept } = was ?? { id: String(entry.index) }
    const said = entry.error ?? entry.resultPreview ?? (over ? summary : undefined)
    const ms = entry.durationMs ?? durationMs
    const doing = over ? undefined : doingOf(entry)
    const phase = this.#phase(entry.phaseTitle) ?? entry.phaseIndex
    this.#agents.set(entry.index, {
      ...kept,
      state,
      ...(entry.label ? { label: cut(entry.label, 200) } : {}),
      ...(phase === undefined ? {} : { phase }),
      ...(entry.agentType ? { type: cut(entry.agentType, 200) } : {}),
      ...(entry.model ? { model: cut(entry.model, 200) } : {}),
      ...(entry.effort ? { effort: cut(entry.effort, 60) } : {}),
      ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(over && ms !== undefined ? { durationMs: ms } : {}),
      ...(entry.toolCalls === undefined ? {} : { toolUses: entry.toolCalls }),
      ...(entry.tokens === undefined ? {} : { tokens: entry.tokens }),
      ...(doing ? { doing: cut(doing, 300) } : {}),
      ...(entry.promptPreview ? { task: cut(entry.promptPreview, WORKFLOW_AGENT_TEXT_MAX) } : {}),
      ...(said ? { summary: cut(said, WORKFLOW_AGENT_TEXT_MAX) } : {}),
      ...(entry.agentId ? { transcriptId: cut(entry.agentId, 200) } : {}),
    })
  }
}

/** What it does, by its last tool: that tool's name stands before what it was called with, unless
    those are words of their own ("Reading rows.ts"). */
function doingOf({ lastToolName: tool, lastToolSummary: on }: Entry): string | undefined {
  if (!tool || !on) return on ?? tool
  return /^\p{Lu}\p{Ll}+ing\b/u.test(on) || on.startsWith(tool) ? on : `${tool} · ${on}`
}

/** One that is neither over nor said to wait: it works, unless all that is known is that it waits. */
function began(entry: Entry, was: WorkflowAgent | undefined): WorkflowAgentState {
  if (was?.state === 'running') return 'running'
  const waits = entry.queuedAt !== undefined && entry.startedAt === undefined
  return waits && !entry.toolCalls && !entry.lastToolName ? 'queued' : 'running'
}

/** As many as a row can carry, in their order: those at work and those that failed before the rest. */
function shown(all: WorkflowAgent[]): WorkflowAgent[] {
  if (all.length <= WORKFLOW_AGENTS_MAX) return all
  const rank = (agent: WorkflowAgent) =>
    agent.state === 'running' ? 0 : agent.state === 'failed' ? 1 : agent.state === 'queued' ? 3 : 2
  const kept = new Set(
    all
      .map((agent, at) => ({ agent, at }))
      .sort((a, b) => rank(a.agent) - rank(b.agent) || b.at - a.at)
      .slice(0, WORKFLOW_AGENTS_MAX)
      .map((one) => one.agent),
  )
  return all.filter((agent) => kept.has(agent))
}
