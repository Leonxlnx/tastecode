/**
 * Several runs of one prompt: the `/parallel` command, which exists while TasteCode's server
 * has the feature on (it is, unless `TASTECODE_PARALLEL_RUNS=0`). Starting a group brings up
 * the right panel's Runs, where the runs are followed, compared, stopped and one is kept; the
 * runs themselves are ordinary chats and show in the chat list like any other.
 *
 *   /parallel <runs> <prompt>        start that many runs of the prompt here, or one run per
 *                                    model when <runs> names models: opus,sonnet
 *   /parallel                        this folder's latest group and its runs
 *   /parallel remove <run>           remove that run's checkout; its uncommitted work is saved
 *                                    on its branch, which stays, and its chat is closed
 */
import { useEffect, useState } from 'react'
import type {
  AgentModel,
  ChatSetup,
  ChatWhere,
  ParallelGroup,
  ParallelRun,
} from '@yolren/contracts'
import { host, request } from '../../host'
import { askPanel } from '../links/open'
import { putGroup, readAfterFailure } from './store'

/** What a run named by model is matched on. */
type ModelName = Pick<AgentModel, 'id' | 'name'>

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

export const USAGE =
  'Use /parallel <runs> <prompt> (runs: a number, or models such as opus,sonnet), /parallel, or /parallel remove <run> [force].'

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

/** Whether a `/parallel` command names runs to start, rather than looking at or removing some:
    what was typed is a prompt then. */
export const startsRuns = (rest: string) =>
  rest.trim() !== '' && !/^remove\s+\d+(\s+force)?$/i.test(rest.trim())

/** Runs one `/parallel` command; what it says back. */
export async function runParallel(
  rest: string,
  here: {
    cwd: string
    setup: ChatSetup
    where?: ChatWhere
    /** The chat the command was typed in. */
    source?: string
    /** The chat box agent's models, for runs named by model. */
    models?: readonly ModelName[]
    /** The runs were started: the prompt isn't needed in the chat box any more. */
    onStarted?: () => void
  },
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
    if (removed.group) putGroup(removed.group)
    else readAfterFailure(here.cwd)
    return removed.group ? groupLines(removed.group) : (removed.error ?? '')
  }
  const starting = /^(\S+)\s+([\s\S]+)$/.exec(words)
  if (!starting) return USAGE
  const runs = starting[1]!
  let count = Number(runs)
  let models: string[] | undefined
  if (!/^\d+$/.test(runs)) {
    const named = runs.split(',').filter(Boolean)
    const known = named.map((name) => modelNamed(name, here.models ?? []))
    const unknown = named.filter((_, at) => !known[at])
    if (unknown.length) return `${unknown.join(', ')}: not a model of this agent. ${USAGE}`
    models = known.map((model) => model!.id)
    count = models.length
  }
  const started = await request(
    (id) => ({
      type: 'parallel.start',
      id,
      cwd: here.cwd,
      prompt: starting[2]!.trim(),
      count,
      setup: here.setup,
      ...(models ? { models } : {}),
      ...(here.where ? { where: here.where } : {}),
      ...(here.source ? { source: here.source } : {}),
    }),
    'parallel.started',
  )
  if (!started.group) {
    readAfterFailure(here.cwd)
    return started.error ?? ''
  }
  here.onStarted?.()
  putGroup(started.group)
  // Followed, compared and kept in the panel's Runs; the note stays short.
  const shown = askPanel({ tool: 'runs' })
  const n = started.group.runs.length
  return shown
    ? `${n} ${n === 1 ? 'run' : 'runs'} started. Follow them in Runs.`
    : groupLines(started.group)
}

/** A model of the agent by its id or its name, without regard to case. */
function modelNamed(name: string, models: readonly ModelName[]): ModelName | undefined {
  const want = name.trim().toLowerCase()
  return (
    models.find((model) => model.id.toLowerCase() === want) ??
    models.find((model) => model.name.toLowerCase() === want) ??
    models.find((model) => model.name.toLowerCase().replace(/\s+/g, '-') === want)
  )
}
