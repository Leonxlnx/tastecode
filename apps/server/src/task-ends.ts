import { z } from 'zod'
import {
  BACKGROUND_TASK_OUTPUT_MAX,
  EndedBackgroundTaskSchema,
  type BackgroundTask,
  type BackgroundTaskOutcome,
  type EndedBackgroundTask,
} from '@harness/contracts'

/** A background task as its agent reports it. */
export type ReportedTask = Pick<
  BackgroundTask,
  'id' | 'description' | 'kind' | 'command' | 'itemId'
>

/** What an agent tells of the end of one of its background tasks: only what it knows. */
export type BackgroundTaskEnd = {
  id: string
  /** `unknown` takes back what was said before. */
  how?: BackgroundTaskOutcome | 'unknown'
  exitCode?: number
  /** What it printed, or the end of that. */
  output?: string
}

type TaskEndsDeps = {
  read: () => string | undefined
  write: (value: string) => void
  /** Whether the chat still exists; the tasks of a deleted one go with it. */
  exists: (threadId: string) => boolean
  log: (line: string) => void
}

type Heard = Omit<BackgroundTaskEnd, 'id'> & { stopAsked?: true }

/** The ends kept for a window that comes later, over all chats: past it, the oldest go. */
const KEPT_MAX = 50
const OUTPUT_LINES = 40

const keyOf = (threadId: string, id: string) => `${threadId}\0${id}`

/** The last lines of an output within the contract's bound, or undefined for none. */
export function lastOutput(output: string | undefined): string | undefined {
  const text = output?.trimEnd()
  if (!text) return undefined
  let end = text.slice(-BACKGROUND_TASK_OUTPUT_MAX)
  if (end.length < text.length) {
    const line = end.indexOf('\n')
    // The first line is only a part of one; of a single long line that part is all there is.
    if (line !== -1) end = end.slice(line + 1)
    else if (end.charCodeAt(0) >= 0xdc00 && end.charCodeAt(0) <= 0xdfff) end = end.slice(1)
  }
  return end.split('\n').slice(-OUTPUT_LINES).join('\n')
}

/**
 * How the chats' background tasks ended. The list of what runs only loses a task that ended;
 * what its agent says of the end comes with that, a moment before or a moment after. Both are
 * put together here and kept in the store, so a window that comes later still hears of it.
 * Nothing is guessed: an end nobody spoke of has no `how`.
 */
export class TaskEnds {
  readonly #deps: TaskEndsDeps
  /** Oldest first. */
  #ended: EndedBackgroundTask[] = []
  /** What is known already of a task that is still on the list. */
  readonly #heard = new Map<string, Heard>()

  constructor(deps: TaskEndsDeps) {
    this.#deps = deps
    const saved = deps.read()
    if (saved === undefined) return
    try {
      this.#ended = z.array(EndedBackgroundTaskSchema).parse(JSON.parse(saved))
    } catch {
      deps.log('The ended background tasks could not be read; they start empty.')
    }
    const left = this.#ended.filter((task) => deps.exists(task.threadId))
    if (left.length === this.#ended.length) return
    // What a deleted chat's tasks printed goes from the disk too.
    this.#ended = left
    this.#save()
  }

  /** The last tasks that ended, oldest first. */
  list(): EndedBackgroundTask[] {
    return [...this.#ended]
  }

  /** The person stops a task: once it ends, that is how. False takes it back. */
  stopAsked(threadId: string, id: string, asked: boolean): void {
    const key = keyOf(threadId, id)
    const { stopAsked: _was, ...heard } = this.#heard.get(key) ?? {}
    this.#heard.set(key, asked ? { ...heard, stopAsked: true } : heard)
  }

  /**
   * An agent told of an end. Returns the task where it is off the list already and more is
   * known of it now; what is told of one that still runs waits for `ended`.
   */
  told(
    threadId: string,
    end: BackgroundTaskEnd,
    running: boolean,
  ): EndedBackgroundTask | undefined {
    const { id, ...heard } = end
    if (running) {
      const key = keyOf(threadId, id)
      this.#heard.set(key, { ...this.#heard.get(key), ...heard })
      return undefined
    }
    const at = this.#ended.findLastIndex((task) => task.threadId === threadId && task.id === id)
    const was = this.#ended[at]
    if (!was) return undefined
    const next = this.#with(was, heard)
    if (JSON.stringify(next) === JSON.stringify(was)) return undefined
    this.#ended = this.#ended.with(at, next)
    this.#save()
    return next
  }

  /** A task is off its agent's list. */
  ended(task: BackgroundTask, endedAt: number): EndedBackgroundTask {
    const key = keyOf(task.threadId, task.id)
    const { stopAsked, ...heard } = this.#heard.get(key) ?? {}
    this.#heard.delete(key)
    const row = this.#with(
      { ...task, endedAt, ...(stopAsked ? { how: 'stopped' as const } : {}) },
      heard,
    )
    if (!this.#deps.exists(task.threadId)) return row
    this.#ended = [...this.#without(task.threadId, task.id), row].slice(-KEPT_MAX)
    this.#save()
    return row
  }

  /** A task is on its agent's list: whatever was said of an end by that name is of another run. */
  runs(threadId: string, id: string): void {
    const left = this.#without(threadId, id)
    if (left.length === this.#ended.length) return
    this.#ended = left
    this.#save()
  }

  /** The chat was deleted. */
  forget(threadId: string): void {
    for (const key of this.#heard.keys())
      if (key.startsWith(keyOf(threadId, ''))) this.#heard.delete(key)
    const left = this.#ended.filter((task) => task.threadId !== threadId)
    if (left.length === this.#ended.length) return
    this.#ended = left
    this.#save()
  }

  #without(threadId: string, id: string): EndedBackgroundTask[] {
    return this.#ended.filter((task) => task.threadId !== threadId || task.id !== id)
  }

  #with(task: EndedBackgroundTask, heard: Omit<BackgroundTaskEnd, 'id'>): EndedBackgroundTask {
    // One that was stopped stays that: an agent reports what it killed as failed, with a code
    // that says nothing of the task.
    const said = task.how === 'stopped' ? task.how : (heard.how ?? task.how)
    const how = said === 'unknown' ? undefined : said
    const { exitCode: _code, how: _how, output: printed, ...rest } = task
    const exitCode = how === 'stopped' ? undefined : (heard.exitCode ?? task.exitCode)
    const output = lastOutput(heard.output) ?? printed
    return {
      ...rest,
      ...(how ? { how } : {}),
      ...(Number.isSafeInteger(exitCode) ? { exitCode: exitCode! } : {}),
      ...(output ? { output } : {}),
    }
  }

  #save(): void {
    this.#deps.write(JSON.stringify(this.#ended))
  }
}
