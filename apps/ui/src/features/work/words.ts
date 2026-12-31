/**
 * The words for what works beside a chat, the same ones wherever it shows: the Tasks tab, a row in
 * the chat, the line over the chat box. First what kind of thing it is, then what is known of it.
 * What nobody said is left out, never guessed.
 */
import type { ChatHelper, ChatWorkflow, ChatWorkflowAgent } from '@yolren/contracts'
import { count, took } from '../../chat/store'
import { effortName } from '../../models'
import type { Task } from '../../tasks'
import { whyFailed } from '../../chat/whyFailed'
import { commandLabel, commandName } from './commands'
import { plainName, sortName } from './names'

export const plural = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? '' : 's'}`

/** One that starts by itself once there is room for it. */
export const QUEUED = 'Waiting its turn'
export const NEEDS_YOU = 'Needs you'
export const STOPPING = 'Stopping…'

/** How long something took, as exactly as that matters: "48s", "3m 5s", "12m", "2h 5m". */
export function lasted(ms: number | undefined): string {
  if (ms === undefined || ms < 1000) return ''
  if (ms < 10 * 60_000) return took(ms).replace(/ 0s$/, '')
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
}

const firstLine = (text: string | undefined) =>
  text
    ?.split(/\r?\n/)
    .map((one) => one.trim())
    .find(Boolean)

/* ---------- A subagent or a workflow ---------- */

/** A row of before its agents were told apart has the name only. */
export const isWorkflow = (helper: ChatHelper) =>
  helper.workflow !== undefined || helper.name === 'Workflow'

const UNTITLED = 'No title given'

/** What it is about: what it was asked to do, else its name. A workflow goes by its own. */
export function helperTitle(helper: ChatHelper): string {
  if (helper.workflow?.name) return plainName(helper.workflow.name)
  return helper.task || (helper.name ? plainName(helper.name) : UNTITLED)
}

export const helperKind = (helper: ChatHelper) => (isWorkflow(helper) ? 'Workflow' : 'Subagent')

/** What sort of agent it is; one without a sort goes by the name it was given. Not what its title
    says already. */
function sortOf(helper: ChatHelper): string {
  const sort = helper.type ?? (helper.task ? helper.name : undefined)
  const same = sort && plainName(sort).toLowerCase() === helperTitle(helper).toLowerCase()
  return sort && !same ? sortName(sort) : ''
}

/** Its model by its own name. */
export const modelOf = (one: Pick<ChatHelper, 'model' | 'modelName'>) =>
  one.modelName ?? one.model ?? ''

export const stepsOf = (one: { tools?: number }) => (one.tools ? plural(one.tools, 'step') : '')
export const tokensOf = (one: { tokens?: number }) =>
  one.tokens ? `${count(one.tokens)} tokens` : ''

/** "7 of 22 agents done", and how many of them failed; nothing before the first is known. */
export function agentsDone({ total, ended, failed }: ChatWorkflow): string[] {
  if (!total) return []
  const all = ended >= total
  return [
    all ? plural(total, 'agent') : `${count(ended)} of ${plural(total, 'agent')} done`,
    failed ? `${count(failed)} failed` : '',
  ].filter(Boolean)
}

/** What is known of it, in the order it is always said: its sort, its model, how hard that
    thinks, the account it runs as where that is not its chat's (`account`, by its name), its steps.
    A workflow: how many of its agents are done. */
export function helperFacts(helper: ChatHelper, account = ''): string[] {
  if (isWorkflow(helper)) return helper.workflow ? agentsDone(helper.workflow) : [stepsOf(helper)]
  return [
    sortOf(helper),
    modelOf(helper),
    helper.effort ? effortName(helper.effort) : '',
    account,
    stepsOf(helper),
  ].filter(Boolean)
}

/** The phase of a workflow that is at work: that of its first agent that runs, else the first
    with one still to come. */
export function phaseNow(workflow: ChatWorkflow): number | undefined {
  const at = (state: ChatWorkflowAgent['state']) =>
    workflow.agents?.find((one) => one.state === state && one.phase !== undefined)?.phase
  return at('running') ?? at('queued')
}

/** What one at work does at this moment, in its own words, else by the tool it is on; nothing
    where neither is known. */
export function doingOf(helper: ChatHelper): string {
  if (helper.workflow) {
    const { phases = [] } = helper.workflow
    const phase = phaseNow(helper.workflow)
    const name = phase === undefined ? undefined : phases[phase]
    if (name) return phases.length > 1 ? `Phase ${phase! + 1} of ${phases.length} · ${name}` : name
  }
  return firstLine(helper.report) ?? nowOf(helper.now ?? '')
}

/** What it is on, with a command by what it does ("Running tests"), never as it is written. */
export function nowOf(now: string): string {
  const command = /^Running (.+)$/s.exec(now)?.[1]
  if (!command) return now
  const name = commandName(command)
  return `Running ${name ? name[0]!.toLowerCase() + name.slice(1) : commandLabel(command)}`
}

/** An error as a service sent it: `API Error: 529 {"type":"error","error":{…}}`. */
const SENT = /^API Error\b|\{\s*"/
const MESSAGE = /"message"\s*:\s*"((?:\\.|[^"\\])+)"/

/** What an error says, for a person: known ones in plain words, else its own message. */
function saidOf(line: string): string {
  if (!SENT.test(line)) return line
  const { said, own } = whyFailed(line)
  return own ? said : (MESSAGE.exec(line)?.[1]?.replace(/\\(.)/g, '$1') ?? line)
}

/** Why a failed one failed: its report (the error it ended on), in one line and all of it. */
export function failureOf(
  one: Pick<ChatHelper, 'report'> & { state: ChatWorkflowAgent['state'] },
): { line: string; whole: string } | undefined {
  if (one.state !== 'failed') return undefined
  const whole = one.report?.trim()
  const line = firstLine(whole)
  return whole && line ? { line: saidOf(line), whole } : undefined
}

export const HELPER_ENDS: Record<Exclude<ChatHelper['state'], 'running'>, string> = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
}

/* ---------- A background task ---------- */

const KINDS: Record<NonNullable<Task['kind']>, string> = {
  command: 'Command',
  monitor: 'Watch',
  workflow: 'Workflow',
  agent: 'Subagent',
  tool: 'Tool',
}
/** What a task is; one whose agent did not say is just that. */
export const taskKind = (task: Pick<Task, 'kind'>) =>
  task.kind ? KINDS[task.kind] : 'Background task'

const TASK_ENDS: Record<Exclude<Task['status'], 'running'>, string> = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  // It is over, and nobody said how it went.
  ended: 'Ended',
}
export const taskEnd = (task: Pick<Task, 'status'>) =>
  task.status === 'running' ? '' : TASK_ENDS[task.status]
