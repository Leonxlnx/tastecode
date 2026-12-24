/**
 * Runs a task from another computer with an agent of this one, through the same orchestrator as
 * every chat: the provider, model, connection and access are what this computer registered. The
 * chat is listed while it works, because a question of the agent waits for the person here; it
 * goes with its folder once the work is over.
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { DomainEvent, FleetRecipe, Item } from '@harness/contracts'
import {
  DEVICE_OUTPUT_MAX,
  DeviceCleanupError,
  messageOf,
  startOf,
  untilAborted,
  withinLimit,
  type DeviceResult,
} from './device-execute-output.js'
import type { Orchestrator } from './orchestrator.js'
import { checkpointLabel } from './slice-code-units.js'
import type { Store } from './store.js'

/** How often the chat's log is read for progress; one indexed read of its new rows. */
const POLL_MS = 250
/** An agent at rest that never said how its turn ended has lost its process. */
const LOST_MS = 5_000
/** Longer than the orchestrator gives an agent's process to end (taskkill alone may take 15 s). */
const CLEANUP_MS = 30_000
const LINE_MAX = 300

const INSTRUCTIONS = [
  'This task was sent from another of the user’s computers. You work on it in a temporary copy of the project.',
  'Work only in the current folder, and do the work yourself: do not pass it on to another computer, chat or app.',
  'Leave your changes as uncommitted files. The sender gets them, and your last message.',
  'End with that message: a short summary of what you did, what you checked and what is left.',
].join('\n')

type AgentRun = {
  cwd: string
  orchestrator: Orchestrator
  store: Store
  unattended?: boolean
}

export async function runDeviceAgent({
  recipe,
  cwd,
  prompt,
  signal,
  log,
  orchestrator,
  store,
  unattended = false,
}: AgentRun & {
  recipe: Extract<FleetRecipe, { kind: 'agent' }>
  prompt: string
  signal: AbortSignal
  log: (text: string) => void
}): Promise<DeviceResult> {
  signal.throwIfAborted()
  if (!prompt.trim()) throw new Error('An agent needs a task.')
  // The chats of a real project must never go with a run.
  if (store.project(cwd) || store.threads(cwd).length > 0)
    throw new Error('Work from another computer needs a folder of its own.')
  const { declaredCapabilities } = await import('./providers.js')
  // It runs everything it wants to in every mode but the ones that change nothing.
  if (declaredCapabilities(recipe.provider)?.approvals === false)
    throw new Error(
      `${orchestrator.sourceName(recipe.provider, recipe.agent)} cannot ask before it leaves its folder, so it does not take work from other computers.`,
    )
  signal.throwIfAborted()

  const settings = {
    ...(recipe.model ? { model: recipe.model } : {}),
    ...(recipe.effort ? { effort: recipe.effort } : {}),
  }
  const starting = orchestrator.startThread(recipe.provider, cwd, {
    ...settings,
    ...(recipe.agent ? { agent: recipe.agent } : {}),
    ...(recipe.connectionId ? { connectionId: recipe.connectionId } : {}),
    approval: 'auto',
    confined: true,
    cancel: signal,
    instructions: INSTRUCTIONS,
  })
  let sending: Promise<unknown> | undefined
  try {
    const { id } = await untilAborted(starting, signal)
    store.markThreadThisRun(id, 'started')
    store.setThreadSettings(id, settings)
    store.renameThread(id, checkpointLabel(prompt))
    // `unknown`: nobody at this computer's window sent it, so it brings no computer use along.
    const submissionId = `local:${crypto.randomUUID()}`
    sending = orchestrator.submitTurn(id, prompt, [], settings, submissionId, 'unknown')
    await untilAborted(sending, signal)
    return await followed(id, { cwd, orchestrator, store, unattended }, signal, log)
  } finally {
    await cleanedUp({ cwd, orchestrator, store }, starting, sending)
  }
}

type End = { turnId?: string; status: 'completed' | 'failed' | 'interrupted'; error?: string }

/** Reads along until the agent, and every helper it still waits for, is done. */
async function followed(
  threadId: string,
  { cwd, orchestrator, store, unattended }: AgentRun,
  signal: AbortSignal,
  log: (text: string) => void,
): Promise<DeviceResult> {
  let seq = 0
  let end: End | undefined
  let restsSince: number | undefined
  for (;;) {
    signal.throwIfAborted()
    // Asked before the log is read: what ended the work is in it by then.
    const rests = !works(threadId, orchestrator)
    const through = store.lastSeq(threadId)
    // Past every row read here, one this build cannot read included.
    for (const { event } of through > seq ? store.history(threadId, seq) : []) {
      if (
        unattended &&
        (event.type === 'approval.requested' || event.type === 'user_input.requested')
      )
        return {
          exitCode: 1,
          output:
            'The agent needs an interactive answer. The headless host stopped without granting permission.',
        }
      if (event.type === 'turn.started') end = undefined
      else if (event.type === 'turn.completed') end = { turnId: event.turnId, status: event.status }
      else if (event.type === 'thread.error') end = { status: 'failed', error: event.message }
      const step = progressOf(event, cwd)
      if (step) log(`${step}\n`)
    }
    seq = through
    const thread = store.thread(threadId)
    if (!thread || thread.closedAt !== undefined)
      return { exitCode: 1, output: 'The chat was closed on the computer that worked on it.' }
    if (rests && end) return resultOf(end, end.turnId, threadId, orchestrator)
    restsSince = rests ? (restsSince ?? Date.now()) : undefined
    if (restsSince !== undefined && Date.now() - restsSince > LOST_MS)
      return { exitCode: 1, output: 'The agent stopped before it finished.' }
    await untilAborted(sleep(POLL_MS), signal)
  }
}

function works(threadId: string, orchestrator: Orchestrator): boolean {
  if (orchestrator.isWorking(threadId) || orchestrator.hasBackgroundAgents(threadId)) return true
  const { items, held } = orchestrator.queue(threadId)
  // Held messages go only once the person here sends again.
  return items.length > 0 && !held
}

function resultOf(
  end: End,
  turnId: string | undefined,
  threadId: string,
  orchestrator: Orchestrator,
): DeviceResult {
  const left = turnId === undefined ? {} : orchestrator.turnOutcome(threadId, turnId)
  if (end.status === 'completed')
    return {
      exitCode: 0,
      output: startOf(left.answer ?? 'The agent finished without a summary.', DEVICE_OUTPUT_MAX),
    }
  const why =
    end.status === 'interrupted'
      ? 'The work was stopped on the computer that did it.'
      : (end.error ?? left.error ?? 'The agent failed.')
  return {
    exitCode: 1,
    output: startOf([why, left.answer].filter(Boolean).join('\n\n'), DEVICE_OUTPUT_MAX),
  }
}

/** One line for a step worth a look from afar; what a command printed is not. */
function progressOf(event: DomainEvent, cwd: string): string | undefined {
  // Never answered from here: the person at this computer decides.
  if (event.type === 'approval.requested') {
    const { command, path: file, reason } = event.request
    return line(
      `Waits for an answer on this computer: ${command ?? file ?? reason ?? 'permission'}`,
    )
  }
  if (event.type === 'user_input.requested')
    return line(
      `Waits for an answer on this computer: ${event.request.questions[0]?.question ?? 'a question'}`,
    )
  return event.type === 'item.completed' ? stepOf(event.item, cwd) : undefined
}

function stepOf(item: Item, cwd: string): string | undefined {
  if (item.type === 'message' && item.role === 'assistant' && item.text) return line(item.text)
  if (item.type === 'error' && item.text) return line(item.text)
  if (item.type === 'command' && item.command)
    return line(`$ ${item.command}`) + (item.exitCode ? ` (exit ${item.exitCode})` : '')
  if (item.type === 'file_change' && item.path && item.status === 'completed')
    return line(`Changed ${path.relative(cwd, path.resolve(cwd, item.path)) || item.path}`)
  return undefined
}

const line = (text: string) => startOf(text.replace(/\s+/g, ' ').trim(), LINE_MAX)

/** Ends the run's agent, wherever it stands, and waits until nothing works in the folder. */
async function cleanedUp(
  run: AgentRun,
  starting: Promise<{ id: string }>,
  sending: Promise<unknown> | undefined,
): Promise<void> {
  const ending = (async () => {
    // A cancelled start ends by itself; one that made it past the cancel leaves a chat.
    await starting.catch(() => undefined)
    await removeDeviceChats(run)
    await sending?.catch(() => undefined)
    // Refused while an agent still works there, and waits for git's last look at its files.
    await run.orchestrator.whileCheckoutIdle(run.cwd, () => Promise.resolve())
  })()
  try {
    await withinLimit(ending, CLEANUP_MS, 'The agent')
  } catch (error) {
    throw new DeviceCleanupError(messageOf(error))
  }
}

/**
 * Ends and forgets every chat of a run's folder, and the folder's place in the project list. Also
 * for the runs the app closed under. Only for a folder that was made for a run.
 */
export async function removeDeviceChats({ cwd, orchestrator, store }: AgentRun): Promise<void> {
  for (const { id } of store.threads(cwd)) {
    await orchestrator.close(id)
    // Its saved session must not come back as a chat of the user's.
    store.beginThreadDelete(id, { keepSessionOut: true })
    orchestrator.forgetDeletedThread(id)
  }
  if (store.project(cwd)) {
    orchestrator.forgetProject(cwd)
    store.removeProject(cwd)
  }
  // The chats are gone for every reader; rows that stay are removed at the next start.
  await store.finishThreadDeletes().catch(() => undefined)
}
