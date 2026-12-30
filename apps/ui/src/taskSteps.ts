/**
 * What a chat's own steps know of its tasks (tasks.ts): the commands its turn runs now, and, for
 * a task an agent left running, the step that started it, which may hold what it prints. How such
 * a task ended the server says, where its agent told (`backgroundTasks.list`, `ended`).
 */
import type { ChatItem } from '@yolren/contracts'

export type Step = Extract<ChatItem, { kind: 'tool' }>

/** A command this short is over before anyone has read its row. */
export const LONG_ENOUGH_MS = 10_000
/** Of what a task printed, the lines kept for its row. */
export const KEEP_LINES = 40

const isCommand = (item: ChatItem): item is Step => item.kind === 'tool' && item.tool === 'run'

/** All of the command a step runs. */
export const commandOf = (step: Step) => step.full ?? step.detail ?? step.title

/** The commands of the turn under way that run for a while already. A helper's own are the
    helper's (Subagents). Reads back to where the turn before it ended (a message of yours sent
    meanwhile stands among the turn's steps), so it is asked once a second and never per piece of
    an answer. */
export function runningCommands(items: readonly ChatItem[], now: number): Step[] {
  const found: Step[] = []
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.kind === 'turn') break
    if (!isCommand(item) || item.state !== 'running' || item.parent || item.at === undefined)
      continue
    if (now - item.at >= LONG_ENOUGH_MS) found.push(item)
  }
  return found
}

/** The step of a task: the one it is, or the one that says it left it running, which is all some
    agents tell of their own name for a task ("running in background with ID: b1"). `from`: what
    stands before this place was read for that name already. */
export function stepOf(items: readonly ChatItem[], task: string, from = 0): Step | undefined {
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    // One that was asked first, or started by a script, stands in a row with an id of its own.
    if (isCommand(item) && (item.id === task || item.step === task)) return item
  }
  for (let at = items.length - 1; at >= from; at--) {
    const item = items[at]!
    if (!isCommand(item) || !item.output || item.output.length >= 2_000) continue
    if (names(item.output, task)) return item
  }
  return undefined
}

/** Whether a step was cut off as its turn ended, rather than ending by itself. */
export function cutOff(items: readonly ChatItem[], step: Step): boolean {
  if (step.ms !== undefined || step.exit !== undefined || step.why) return false
  // The first end after it is its own turn's: others can have come since.
  let end: Extract<ChatItem, { kind: 'turn' }> | undefined
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at]!
    if (item.id === step.id) break
    if (item.kind === 'turn') end = item
  }
  return end !== undefined && (end.state === 'stopped' || step.state === 'failed')
}

function names(output: string, task: string): boolean {
  const at = output.indexOf(task)
  if (at < 0) return false
  const around = `${output[at - 1] ?? ' '}${output[at + task.length] ?? ' '}`
  return !/\w/.test(around) && /background/i.test(output)
}

/** The last lines a step printed, without the empty ones at its end. */
export function lastLines(output: string | undefined): string[] {
  const text = output?.trimEnd()
  if (!text) return []
  // A long log is cut from its end before it is split.
  return text.slice(-12_000).split('\n').slice(-KEEP_LINES)
}

/** Its last line that says something: what it is doing. */
export function doingNow(output: readonly string[]): string {
  for (let at = output.length - 1; at >= 0; at--) {
    const line = output[at]!.trim()
    if (/[\p{L}\p{N}]/u.test(line)) return line
  }
  return ''
}
