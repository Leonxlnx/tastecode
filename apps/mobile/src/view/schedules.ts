import { localTime } from './local-time'
export { localTime } from './local-time'
import type { Schedule } from '@harness/contracts'
import { selectionId } from '../state/schedules'
import type { SourceRef, Source } from '../state/catalog'
import { providerLook } from './provider-mark'

const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const skipped = {
  late: 'The app was closed',
  limit: 'The account was at its limit',
  folderMissing: 'The project folder is gone',
  running: 'The last run was still working',
  error: 'Couldn’t start',
}
type ScheduleSource = SourceRef &
  Pick<Source, 'name' | 'status'> & {
    models: readonly { id: string; displayName: string; deprecated?: boolean }[]
  }

function scheduleModel(choice: SourceRef & { model?: string }, sources: readonly ScheduleSource[]) {
  const source = sources.find(
    (entry) =>
      entry.provider === choice.provider &&
      entry.agent === choice.agent &&
      entry.connectionId === choice.connectionId &&
      (entry.accountId ?? 'default') === (choice.accountId ?? 'default'),
  )
  const provider = source?.name || providerLook(choice.provider, choice.agent).label
  if (!choice.model) return 'Automatic · ' + provider
  const model = source?.models.find((entry) => entry.id === choice.model)
  const fallback = choice.model.replace(/[-_/]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase())
  const unavailable = model?.deprecated || (!model && source?.status !== 'loading')
  return (model?.displayName || fallback) + ' · ' + provider + (unavailable ? ' (unavailable)' : '')
}

export function scheduleView(s: Schedule, sources: readonly ScheduleSource[] = []) {
  const { rule, lastRun: last, progress } = s
  const repeat =
    rule.kind === 'webhook'
      ? 'When a program starts it'
      : (rule.kind === 'once'
          ? rule.date
          : rule.kind === 'daily'
            ? 'Every day'
            : [1, 2, 3, 4, 5, 6, 0]
                .filter((d) => rule.days.includes(d))
                .map((d) => names[d])
                .join(', ')) +
        ' at ' +
        rule.time +
        ' on your computer'
  const next = s.paused
    ? 'Paused'
    : s.nextRunAt != null
      ? 'Next run ' + localTime(s.nextRunAt)
      : rule.kind === 'once'
        ? 'Finished'
        : ''
  const outcome = !last
    ? 'No runs yet'
    : last.outcome === 'started'
      ? 'Ran ' + localTime(last.at) + (last.manual ? ' (by hand)' : '')
      : 'Skipped ' + localTime(last.dueAt) + '. ' + (last.detail || skipped[last.reason])
  return {
    id: s.id,
    name: s.name,
    prompt: s.prompt,
    projectPath: s.projectPath,
    approval: s.approval,
    choice: selectionId(s),
    modelLabel: scheduleModel(s, sources),
    steps: (s.steps ?? []).map((step, index) => ({
      index,
      name: step.name,
      prompt: step.prompt,
      ask: !!step.ask,
      choice: step.provider ? selectionId({ ...step, provider: step.provider }) : '',
      modelLabel: step.provider
        ? scheduleModel({ ...step, provider: step.provider }, sources)
        : 'Use the same chat',
    })),
    ...rule,
    paused: s.paused,
    state: progress?.state,
    detail: [
      repeat,
      next,
      outcome,
      progress &&
        (progress.detail ||
          `${progress.state === 'asking' ? 'Waits for you before' : progress.state === 'running' ? 'Working on' : 'Stopped at'} step ${progress.step} of ${progress.of}`),
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
