import { lstat, open } from 'node:fs/promises'
import path from 'node:path'
import type { BackgroundTaskOutcome } from '@harness/contracts'
import { z } from 'zod'

/** What Claude Code tells of the end of a background task that is no subagent. */
export type ClaudeTaskEnd = {
  id: string
  /** `unknown`: Claude itself does not know, whatever it said before. */
  how?: BackgroundTaskOutcome | 'unknown'
  exitCode?: number
  output?: string
}

const TaskEndSchema = z.discriminatedUnion('subtype', [
  z.object({
    subtype: z.literal('task_notification'),
    task_id: z.string(),
    status: z.string(),
    summary: z.string().optional(),
    output_file: z.string().optional(),
  }),
  z.object({
    subtype: z.literal('task_updated'),
    task_id: z.string(),
    patch: z.object({ status: z.string().optional() }),
  }),
])

const OUTCOMES = new Map<string | undefined, BackgroundTaskOutcome>([
  ['completed', 'done'],
  ['failed', 'failed'],
  ['stopped', 'stopped'],
  ['killed', 'stopped'],
])

/**
 * The code stands only in the words Claude prompts itself with: 'Background command "pnpm test"
 * failed with exit code 1', '... completed (exit code 0)'. Read at their end alone, because the
 * command before it can name a code too.
 */
const EXIT_CODE = /(?:with exit code |\(exit code )(-?\d{1,10})\)?\.?$/
const NO_CODE = /\(exit code unknown\b[^()]*\)\.?$/

/** The end a message tells of, or undefined for one about anything else. */
export function taskEnd(
  message: unknown,
): { end: ClaudeTaskEnd; last: boolean; file?: string } | undefined {
  const parsed = TaskEndSchema.safeParse(message)
  if (!parsed.success) return undefined
  const task = parsed.data
  if (task.subtype === 'task_updated') {
    const how = OUTCOMES.get(task.patch.status)
    return how && { end: { id: task.task_id, how }, last: false }
  }
  const summary = task.summary?.trim() ?? ''
  const how = NO_CODE.test(summary) ? 'unknown' : OUTCOMES.get(task.status)
  const code = EXIT_CODE.exec(summary)?.[1]
  return {
    end: {
      id: task.task_id,
      ...(how ? { how } : {}),
      ...(code === undefined ? {} : { exitCode: Number(code) }),
    },
    last: true,
    ...(task.output_file ? { file: task.output_file } : {}),
  }
}

const READ_MAX = 16_000
/** The line Claude Code writes itself below what a command printed; `exitCode` tells that already. */
const OWN_LAST_LINE = /(?:^|\r?\n)\[exited with code -?\d{1,10}\]\s*$/

/** The last whole lines Claude Code wrote of what a task printed; nothing where it has none. */
export async function taskOutput(id: string, file: string): Promise<string | undefined> {
  if (!path.isAbsolute(file) || path.basename(file) !== `${id}.output`) return undefined
  try {
    // A link leads away from what this task printed.
    const found = await lstat(file)
    const { size } = found
    if (!found.isFile() || size === 0) return undefined
    const handle = await open(file, 'r')
    try {
      const from = Math.max(0, size - READ_MAX)
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(size - from),
        0,
        size - from,
        from,
      )
      const text = buffer.toString('utf8', 0, bytesRead).replace(OWN_LAST_LINE, '')
      return from === 0 ? text : text.slice(text.indexOf('\n') + 1)
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}
