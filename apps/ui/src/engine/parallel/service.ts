/**
 * The window's `parallel.*` messages: several runs of one prompt, answered by TasteCode's
 * server (`runGroups.*`). The server owns the group, starts each run as an ordinary chat in a
 * private checkout on its own branch, and reads each run's state and result; this half only
 * turns the chat box's setup into a run setup and the server's group into the window's words.
 *
 * Off unless the server has the feature on: a server without it (or one that predates it)
 * answers `unknown method`, which reads as off, so the window offers nothing.
 */
import type { ChatSetup, ClientMessage, ParallelGroup, ParallelRun } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'
import type { RunSetup } from '../chat/service'
import { said, startOptions } from '../git/branches'
import type { Connection, Emit } from '../core/types'

export type ParallelClientMessage = Extract<ClientMessage, { type: `parallel.${string}` }>

/** The most runs one group holds (the server's RUN_GROUP_MAX_RUNS). */
export const MAX_RUNS = 8

export const PARALLEL_WORDS = {
  start: 'The runs couldn’t be started.',
  list: 'The runs couldn’t be read.',
  remove: 'Its checkout couldn’t be removed.',
  stop: 'The runs couldn’t be stopped.',
  keep: 'This run couldn’t be kept.',
  count: `Between 1 and ${MAX_RUNS} runs.`,
  agent: 'No agent is set up to run this.',
  folder: 'Open a project folder first.',
} as const

type ServerGroup = ResultOf<'runGroups.start'>['group']
type ServerRun = ServerGroup['runs'][number]

function runOf(run: ServerRun): ParallelRun {
  return {
    number: run.position + 1,
    ...(run.threadId ? { chat: run.threadId } : {}),
    provider: run.agent ? `${run.provider}:${run.agent}` : run.provider,
    ...(run.model ? { model: run.model } : {}),
    ...(run.accountId ? { account: run.accountId } : {}),
    state: run.state,
    ...(run.error ? { error: run.error } : {}),
    ...(run.branch ? { branch: run.branch } : {}),
    ...(run.checkout ? { checkout: run.checkout } : {}),
    checkoutRemoved: run.checkoutRemoved,
    ...(run.result
      ? {
          result: {
            commits: run.result.commits,
            files: run.result.changedFiles,
            fileCount: run.result.changedFileCount,
            uncommitted: run.result.uncommitted,
          },
        }
      : {}),
    ...(run.saved ? { saved: run.saved } : {}),
    ...(run.cleanupError ? { cleanupError: run.cleanupError } : {}),
  }
}

export function groupOf(group: ServerGroup): ParallelGroup {
  return {
    id: group.id,
    cwd: group.projectPath,
    ...(group.baseRef ? { base: group.baseRef } : {}),
    prompt: group.prompt,
    created: group.createdAt,
    ...(group.sourceThreadId ? { source: group.sourceThreadId } : {}),
    ...(group.keptThreadId ? { kept: group.keptThreadId } : {}),
    ...(group.target ? { target: group.target } : {}),
    ...(group.startTarget ? { startTarget: group.startTarget } : {}),
    ...(group.keptInto ? { keptInto: group.keptInto } : {}),
    ...(group.keeping ? { keeping: true } : {}),
    ...(group.keepNote ? { keepNote: group.keepNote } : {}),
    runs: group.runs.map(runOf),
  }
}

export function createParallelService(deps: {
  connection: Connection
  emit: Emit
  /** The chat half's `thread.start` setup for a chat box setup. */
  runSetup: (setup: ChatSetup) => RunSetup | undefined
  /** The server's id for one of the window's chats. */
  threadOf: (chat: string) => string | undefined
}): { handle(message: ParallelClientMessage): void } {
  const { connection, emit, runSetup, threadOf } = deps
  const request = connection.request

  async function status(id: string) {
    try {
      const answer = await request('runGroups.status', {})
      emit({ type: 'parallel.state', id, enabled: answer?.enabled === true })
    } catch {
      emit({ type: 'parallel.state', id, enabled: false })
    }
  }

  async function start(message: Extract<ParallelClientMessage, { type: 'parallel.start' }>) {
    const { id, cwd, prompt, setup, where, models, source } = message
    const count = models?.length ? models.length : message.count
    const fail = (error: string) => emit({ type: 'parallel.started', id, error })
    if (!Number.isInteger(count) || count < 1 || count > MAX_RUNS) return fail(PARALLEL_WORDS.count)
    if (!cwd) return fail(PARALLEL_WORDS.folder)
    const run = runSetup(setup)
    if (!run) return fail(PARALLEL_WORDS.agent)
    const { approval } = run
    // One setup per run: the chat box's, or the chat box's with each named model.
    const setups = models?.length
      ? models.map((model) => runSetup({ ...setup, model }))
      : Array.from({ length: count }, () => run)
    if (setups.some((one) => !one)) return fail(PARALLEL_WORDS.agent)
    const runs = setups.map((one) => {
      const { approval: _approval, ...each } = one!
      return each
    })
    const sourceThreadId = source ? (threadOf(source) ?? undefined) : undefined
    const { baseRef } = startOptions({ ...where, isolate: true })
    try {
      const { group } = await request('runGroups.start', {
        projectPath: cwd,
        prompt,
        ...(baseRef ? { baseRef } : {}),
        approval,
        runs,
        ...(sourceThreadId ? { sourceThreadId } : {}),
      })
      emit({ type: 'parallel.started', id, group: groupOf(group) })
    } catch (error) {
      fail(said(error, PARALLEL_WORDS.start))
    }
  }

  async function list({
    id,
    cwd,
    groups: only,
  }: Extract<ParallelClientMessage, { type: 'parallel.list' }>) {
    try {
      const { groups } = await request('runGroups.list', {
        ...(cwd ? { projectPath: cwd } : {}),
        ...(only ? { groupIds: only } : {}),
      })
      emit({ type: 'parallel.groups', id, groups: groups.map(groupOf) })
    } catch (error) {
      emit({ type: 'parallel.groups', id, groups: [], error: said(error, PARALLEL_WORDS.list) })
    }
  }

  async function remove(message: Extract<ParallelClientMessage, { type: 'parallel.remove' }>) {
    const { id, group, chat, force } = message
    try {
      const answer = await request('runGroups.removeCheckout', {
        groupId: group,
        threadId: threadOf(chat) ?? chat,
        ...(force ? { force: true } : {}),
      })
      emit({ type: 'parallel.removed', id, group: groupOf(answer.group) })
    } catch (error) {
      emit({ type: 'parallel.removed', id, error: said(error, PARALLEL_WORDS.remove) })
    }
  }

  async function stop(message: Extract<ParallelClientMessage, { type: 'parallel.stop' }>) {
    const { id, group } = message
    try {
      const answer = await request('runGroups.stop', { groupId: group })
      emit({ type: 'parallel.stopped', id, group: groupOf(answer.group) })
    } catch (error) {
      emit({ type: 'parallel.stopped', id, error: said(error, PARALLEL_WORDS.stop) })
    }
  }

  async function keep(message: Extract<ParallelClientMessage, { type: 'parallel.keep' }>) {
    const { id, group, chat, into } = message
    try {
      const answer = await request('runGroups.keep', {
        groupId: group,
        threadId: threadOf(chat) ?? chat,
        ...(into ? { into } : {}),
      })
      emit({ type: 'parallel.kept', id, group: groupOf(answer.group) })
    } catch (error) {
      emit({ type: 'parallel.kept', id, error: said(error, PARALLEL_WORDS.keep) })
    }
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'parallel.status':
          return void status(message.id)
        case 'parallel.start':
          return void start(message)
        case 'parallel.list':
          return void list(message)
        case 'parallel.remove':
          return void remove(message)
        case 'parallel.stop':
          return void stop(message)
        case 'parallel.keep':
          return void keep(message)
      }
    },
  }
}
