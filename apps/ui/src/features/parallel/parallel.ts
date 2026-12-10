/**
 * Several runs of one prompt, as a way to try it before it has a designed surface: the
 * `/parallel` command, which exists only while TasteCode's server has the feature on
 * (`TASTECODE_PARALLEL_RUNS=1`). It answers in a plain note under the chat box; the runs
 * themselves are ordinary chats and show in the chat list like any other.
 *
 *   /parallel <runs> <prompt>        start that many runs of the prompt here
 *   /parallel                        this folder's latest group and its runs
 *   /parallel remove <run> [force]   remove that run's checkout (force: throw away its
 *                                    uncommitted work); its branch and chat stay
 */
import { useEffect, useState } from 'react'
import type { ChatSetup, ChatWhere, ParallelGroup, ParallelRun } from '@yolren/contracts'
import { host, request } from '../../host'

let asked: Promise<boolean> | undefined

/** Whether the server runs groups of runs. Asked once per window; off without the engine. */
export function parallelEnabled(): Promise<boolean> {
  if (!host.engine) return Promise.resolve(false)
  asked ??= request((id) => ({ type: 'parallel.status', id }), 'parallel.state').then(
    (answer) => answer.enabled,
    () => false,
  )
  return asked
}

export function useParallelEnabled(): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let live = true
    void parallelEnabled().then((on) => live && setEnabled(on))
    return () => {
      live = false
    }
  }, [])
  return enabled
}

export const USAGE = 'Use /parallel <runs> <prompt>, /parallel, or /parallel remove <run> [force].'

/** Said when the chat box has no folder or no agent to run in. */
export const NEEDS_FOLDER =
  'Choose a folder and an agent in the chat box first, then try /parallel again.'

/** One run as a line: its number, state, branch and what it changed. */
export function runLine(run: ParallelRun): string {
  const parts = [`${run.number}. ${run.state.replace('_', ' ')}`]
  if (run.branch) parts.push(run.branch)
  if (run.result) {
    parts.push(`${run.result.commits} ${run.result.commits === 1 ? 'commit' : 'commits'}`)
    parts.push(`${run.result.fileCount} ${run.result.fileCount === 1 ? 'file' : 'files'}`)
    if (run.result.uncommitted) parts.push('uncommitted work')
  }
  if (run.checkoutRemoved) parts.push('checkout removed')
  if (run.error) parts.push(run.error)
  return parts.join(' · ')
}

export function groupLines(group: ParallelGroup): string {
  const prompt = group.prompt.length > 60 ? `${group.prompt.slice(0, 60)}…` : group.prompt
  return [
    `${group.runs.length} runs of “${prompt}” from ${group.base ?? 'this folder'}:`,
    ...group.runs.map(runLine),
  ].join('\n')
}

/** Runs one `/parallel` command; what it says back. */
export async function runParallel(
  rest: string,
  here: { cwd: string; setup: ChatSetup; where?: ChatWhere },
): Promise<string> {
  const words = rest.trim()
  if (!words) {
    const { groups, error } = await request(
      (id) => ({ type: 'parallel.list', id, cwd: here.cwd }),
      'parallel.groups',
    )
    if (error) return error
    return groups[0] ? groupLines(groups[0]) : 'No runs in this folder yet.'
  }
  const removing = /^remove\s+(\d+)(\s+force)?$/i.exec(words)
  if (removing) {
    const { groups, error } = await request(
      (id) => ({ type: 'parallel.list', id, cwd: here.cwd }),
      'parallel.groups',
    )
    if (error) return error
    const group = groups[0]
    const run = group?.runs.find((one) => one.number === Number(removing[1]))
    if (!group || !run?.chat) return 'There is no such run in this folder’s latest group.'
    const removed = await request(
      (id) => ({
        type: 'parallel.remove',
        id,
        group: group.id,
        chat: run.chat!,
        ...(removing[2] ? { force: true } : {}),
      }),
      'parallel.removed',
    )
    return removed.group ? groupLines(removed.group) : (removed.error ?? '')
  }
  const starting = /^(\d+)\s+([\s\S]+)$/.exec(words)
  if (!starting) return USAGE
  const started = await request(
    (id) => ({
      type: 'parallel.start',
      id,
      cwd: here.cwd,
      prompt: starting[2]!.trim(),
      count: Number(starting[1]),
      setup: here.setup,
      ...(here.where ? { where: here.where } : {}),
    }),
    'parallel.started',
  )
  return started.group ? groupLines(started.group) : (started.error ?? '')
}
