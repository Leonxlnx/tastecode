import type {
  ApprovalMode,
  Schedule,
  ScheduleRule,
  ScheduleSetup,
  ScheduleStep,
} from '@harness/contracts'
import type { SourceRef } from './catalog'

export type Selection = SourceRef & { model?: string; access: ApprovalMode[] }
export type Fields = Record<string, unknown>

export function required(record: Fields, key: string, label = key): string {
  const value = record[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Enter a valid ${label}.`)
  return value
}
export function flag(record: Fields, key: string): boolean {
  const value = record[key]
  if (typeof value !== 'boolean') throw new Error(`Invalid ${key}.`)
  return value
}
export function records(value: unknown): Fields[] {
  if (!Array.isArray(value) || value.some((v) => !v || typeof v !== 'object' || Array.isArray(v)))
    throw new Error('Check the list and try again.')
  return value
}

// These are wall-clock strings on the computer. Never convert them through the phone's time zone.
export function ruleFor(draft: Fields): ScheduleRule {
  const kind = draft.kind
  if (kind === 'webhook') return { kind }
  const time = required(draft, 'time')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Use a time like 09:00.')
  if (kind === 'daily') return { kind, time }
  if (kind === 'once') {
    const date = required(draft, 'date')
    const stamp = Date.parse(date + 'T12:00:00Z')
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(stamp) ||
      new Date(stamp).toISOString().slice(0, 10) !== date
    )
      throw new Error('Choose a valid date.')
    return { kind, time, date }
  }
  const days = draft.days
  if (
    kind !== 'weekdays' ||
    !Array.isArray(days) ||
    !days.length ||
    new Set(days).size !== days.length ||
    !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  )
    throw new Error('Choose the days to run.')
  return { kind, time, days }
}

export function selectionId(source: SourceRef & { model?: string }): string {
  return JSON.stringify([
    source.provider,
    source.agent,
    source.connectionId,
    source.accountId,
    source.model,
  ])
}

export function pick(options: Map<string, Selection>, id: string, approval?: string) {
  const choice = options.get(id)
  if (!choice) throw new Error('Choose an available agent and model.')
  const { access, ...setup } = choice
  if (approval && !access.some((mode) => mode === approval))
    throw new Error('Choose an access level this agent supports.')
  return setup
}

export function approvalFor(input: Fields): ApprovalMode {
  const level = input.approval
  if (level === 'full' && input.confirmFullAccess !== true)
    throw new Error('Allow full access first.')
  if (level === 'ask' || level === 'auto' || level === 'auto-review' || level === 'full')
    return level
  throw new Error('Choose an access level.')
}

export function scheduleSave(input: Fields, options: Map<string, Selection>, previous?: Schedule) {
  const approval = approvalFor(input)
  const id = required(input, 'choice', 'model')
  const same = previous && selectionId(previous) === id
  const kept = same ? previous : pick(options, id, approval)
  if (same && approval !== previous.approval) pick(options, id, approval)
  const steps: ScheduleStep[] = records(input.steps).map((step) => {
    const name = required(step, 'name', 'step name').trim()
    const prompt = required(step, 'prompt', 'step prompt').trim()
    const basic = { name, prompt, ...(flag(step, 'ask') ? { ask: true as const } : {}) }
    if (step.choice === '') return basic
    const key = required(step, 'choice', 'step model')
    const old =
      typeof step.index === 'number' && Number.isInteger(step.index)
        ? previous?.steps?.[step.index]
        : undefined
    if (old?.provider && selectionId({ ...old, provider: old.provider }) === key)
      return { ...old, ...basic, ask: basic.ask }
    const { provider, agent, model, connectionId } = pick(options, key, approval)
    return { ...basic, provider, agent, model, connectionId }
  })
  if (steps.length > 9) throw new Error('A run can have up to ten steps.')
  const setup: ScheduleSetup = {
    name: required(input, 'name').trim(),
    prompt: required(input, 'prompt').trim(),
    projectPath: required(input, 'projectPath', 'project'),
    rule: ruleFor(input),
    approval,
    provider: kept.provider,
    agent: kept.agent,
    accountId: kept.accountId,
    connectionId: kept.connectionId,
    model: kept.model,
    ...(same ? { effort: previous.effort, serviceTier: previous.serviceTier } : {}),
    ...(steps.length ? { steps } : {}),
  }
  return {
    ...(previous ? { id: previous.id } : {}),
    setup,
    ...(approval === 'full' ? { confirmFullAccess: true } : {}),
  }
}
