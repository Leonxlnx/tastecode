import type { BackgroundTaskKind } from '@harness/contracts'
import { z } from 'zod'

/** What is known of a background task beside its name (`BackgroundTaskSchema`). */
export type TaskFacts = { kind?: BackgroundTaskKind; command?: string; itemId?: string }

/** Claude Code's names for what a task is (`task_type`). One that is not here has no kind. */
const KINDS = new Map<unknown, BackgroundTaskKind>([
  ['local_bash', 'command'],
  ['local_agent', 'agent'],
  ['remote_agent', 'agent'],
  ['in_process_teammate', 'agent'],
  ['local_workflow', 'workflow'],
  ['monitor_mcp', 'monitor'],
  ['mcp_task', 'tool'],
])

/** A watch is a shell command as Claude counts it: only the tool that started it says so. */
const MONITOR_TOOL = 'Monitor'

const StartedSchema = z.object({
  subtype: z.literal('task_started'),
  task_id: z.string().min(1),
  tool_use_id: z.string().min(1).optional(),
  task_type: z.string().optional(),
})

const ChildCallSchema = z.object({
  type: z.literal('tool_use'),
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()).catch({}),
})
const ChildSchema = z.object({ message: z.object({ content: z.array(z.unknown()) }) })

/** The tools a subagent's message calls. */
export function childCalls(message: unknown): z.infer<typeof ChildCallSchema>[] {
  const parsed = ChildSchema.safeParse(message)
  if (!parsed.success) return []
  return parsed.data.message.content.flatMap((block) => {
    const call = ChildCallSchema.safeParse(block)
    return call.success ? [call.data] : []
  })
}

/** Calls and tasks kept: a call that starts none, and a task long over, are forgotten with time. */
const KEPT = 200

type Call = { tool: string; command?: string; hidden?: true }

function forgetOldest(map: Map<string, unknown>): void {
  for (const oldest of map.keys()) {
    if (map.size <= KEPT) return
    map.delete(oldest)
  }
}

/**
 * Which call of the agent started a background task, and what that call runs. Claude Code lists
 * a task by its description, for a shell command the agent's own words where it gave some; the
 * command itself stands only in the call.
 */
export class TaskCalls {
  readonly #calls = new Map<string, Call>()
  readonly #tasks = new Map<string, TaskFacts>()

  /** The agent called a tool. `hidden`: one of its subagents did, which has no row in the chat. */
  called(toolUseId: string, tool: string, input: Record<string, unknown>, hidden = false): void {
    const command = typeof input['command'] === 'string' ? input['command'].trim() : ''
    if (!command && tool !== MONITOR_TOOL) return
    this.#calls.delete(toolUseId)
    this.#calls.set(toolUseId, {
      tool,
      ...(command ? { command } : {}),
      ...(hidden ? { hidden } : {}),
    })
    forgetOldest(this.#calls)
  }

  /** Takes a `task_started`; true when it says something new of a task. */
  started(message: unknown): boolean {
    const parsed = StartedSchema.safeParse(message)
    if (!parsed.success) return false
    const { task_id, tool_use_id, task_type } = parsed.data
    const call = tool_use_id === undefined ? undefined : this.#calls.get(tool_use_id)
    const kind = call?.tool === MONITOR_TOOL ? 'monitor' : KINDS.get(task_type)
    this.#tasks.set(task_id, {
      ...(kind ? { kind } : {}),
      ...(call?.command ? { command: call.command } : {}),
      ...(tool_use_id && !call?.hidden ? { itemId: `${tool_use_id}-call` } : {}),
    })
    forgetOldest(this.#tasks)
    return true
  }

  facts(taskId: string, type: unknown): TaskFacts {
    const known = this.#tasks.get(taskId) ?? {}
    const kind = known.kind ?? KINDS.get(type)
    return { ...known, ...(kind ? { kind } : {}) }
  }

  clear(): void {
    this.#calls.clear()
    this.#tasks.clear()
  }
}
