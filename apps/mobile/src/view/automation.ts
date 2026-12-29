import type { RunGroup, ResultOf, UsageHistoryResult, UsageHistoryTotals } from '@harness/contracts'
import type { LimitReading } from '../state/limits'
import type { ThreadView } from '../state/thread-model'
import { providerLook } from './provider-mark'
import { localTime } from './schedules'

export function groupView(
  group: RunGroup,
  modelName?: (run: RunGroup['runs'][number]) => string | undefined,
) {
  const { target, startTarget } = group
  const destination = (to: NonNullable<typeof target>) =>
    to.folder + (to.branch ? ' on ' + to.branch : ' (detached)')
  const moved = target && startTarget && destination(target) !== destination(startTarget)
  const warning =
    (target
      ? 'Its changes go to ' +
        destination(target) +
        (moved ? '. The runs started at ' + destination(startTarget) : '') +
        '. '
      : '') +
    'The other runs stop, and their work stays on its own branches. Files Git ignores aren’t kept.'
  return {
    id: group.id,
    prompt: group.prompt,
    target,
    warning,
    note: [
      group.keeping ? 'Keeping…' : group.keptInto ? 'Kept in ' + destination(group.keptInto) : '',
      group.keepNote,
    ]
      .filter(Boolean)
      .join('\n'),
    runs: group.runs.map((r) => {
      const busy = ['starting', 'working', 'needs_you'].includes(r.state)
      const kept = !!r.threadId && group.keptThreadId === r.threadId
      const result = r.result
      return {
        id: r.threadId,
        busy,
        title: `${r.position + 1}. ${modelName?.(r) || r.model || r.agent || r.provider} · ${kept ? 'Kept' : r.state.replace('_', ' ')}`,
        detail: [
          r.branch,
          result && !busy && !group.keptThreadId && !result.changedFileCount && !result.commits
            ? 'No changes to keep.'
            : result &&
              `${result.changedFileCount} ${result.changedFileCount === 1 ? 'file' : 'files'}, ${result.commits} ${result.commits === 1 ? 'commit' : 'commits'}`,
          result?.uncommitted && 'Uncommitted work',
          r.checkoutRemoved && 'Checkout removed',
          r.saved && 'Saved on ' + r.saved.branch,
          r.error,
          r.cleanupError,
        ]
          .filter(Boolean)
          .join('\n'),
        files: result?.changedFiles ?? [],
        canKeep: !!(
          target &&
          !group.keptThreadId &&
          !group.keeping &&
          !busy &&
          r.threadId &&
          result &&
          (result.changedFileCount || result.commits)
        ),
        canRemove: !!(
          !group.keeping &&
          !busy &&
          !kept &&
          r.threadId &&
          r.checkout &&
          !r.checkoutRemoved
        ),
      }
    }),
  }
}

export function workView(
  view: ThreadView,
  tasks: ResultOf<'backgroundTasks.list'>['tasks'],
  until: ResultOf<'thread.until'>['until'],
) {
  // Some providers finish without an end timestamp. The completion event is sufficient.
  const at = (id: string) => view.turnEnded[id] ?? view.turnStarted[id]
  const turns = Object.keys(view.turnStatus).sort((a, b) => (at(b) ?? 0) - (at(a) ?? 0))
  const prompts = new Map<string, string>()
  const checks = []
  for (const item of view.items) {
    if (item.role === 'user' && item.text) prompts.set(item.turnId, item.text.slice(0, 120))
    const agent = item.subagent
    if (!agent?.check) continue
    checks.push({
      id: item.id,
      running: agent.state === 'running',
      title: [agent.model || agent.agent || agent.provider, agent.queued ? 'Queued' : agent.state]
        .filter(Boolean)
        .join(' · '),
      detail: [
        prompts.get(item.turnId),
        agent.summary,
        agent.changedFiles?.length && 'This check changed files: ' + agent.changedFiles.join(', '),
      ]
        .filter(Boolean)
        .join('\n'),
    })
  }
  return {
    tasks: tasks.map((t) => ({
      id: t.id,
      title: t.description || t.id,
      detail: 'Started ' + localTime(t.startedAt),
    })),
    until: until && {
      title: until.command,
      detail: [
        until.round ? `Round ${until.round} of ${until.rounds}` : `Up to ${until.rounds} rounds`,
        until.phase === 'checking'
          ? 'Running it now'
          : until.phase === 'paused'
            ? 'Goes on after your next message'
            : 'Runs when the agent has finished',
      ].join('. '),
    },
    turns: turns.map((id) => ({
      id,
      title: prompts.get(id) || 'Turn',
      detail: at(id) != null ? localTime(at(id)!) : 'Finished',
    })),
    checks: checks.reverse(),
  }
}

/** One account's plan limits, or in `note` why there are none to show. */
export function limitsView({ source, limits, error }: Omit<LimitReading, 'reading'>) {
  // An agent without plan limits says so without a reason, and nothing has to be shown for it.
  if (source?.status === 'unavailable') return { windows: [], note: source.error ?? error }
  const windows = limits.map((limit) => {
    const { label, resetsAt, valueLabel } = limit
    const used = Math.max(0, Math.min(100, limit.usedPercent))
    const percent = used < 100 ? Math.min(99, Math.round(used)) : 100
    const value = valueLabel || percent + '%'
    const spoken = valueLabel || percent + ' percent used'
    const reset = resetsAt == null ? 'Reset time not reported' : 'Resets ' + localTime(resetsAt)
    return {
      label,
      value,
      resetsAt,
      fraction: valueLabel ? null : used / 100,
      overall: limit.overall !== false,
      sentence: label + '. ' + spoken + '. ' + reset + '.',
    }
  })
  const failed = source?.stale ? source.refreshError || '' : error
  const note =
    failed === undefined ? undefined : (windows.length ? 'Last known limits. ' : '') + failed
  return { windows, note }
}

const count = (n: number) => n.toLocaleString('en-US')
function usage(t: UsageHistoryTotals) {
  const money =
    t.pricedTokens || t.providerReportedTokens || t.estimatedCostUsd
      ? 'Estimated cost ' +
        t.estimatedCostUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) +
        '.'
      : 'Cost unavailable.'
  return (
    `${count(t.processedTokens)} tokens. ${money}` +
    (t.unpricedTokens ? ' ' + count(t.unpricedTokens) + ' tokens have no price.' : '')
  )
}
export function historyView(
  h: UsageHistoryResult,
  accounts: ResultOf<'accounts.list'>['accounts'],
) {
  const days = []
  const charts = [...new Set(h.providers.map((p) => p.provider))].map((provider) => ({
    title: provider,
    slots: [] as { tokens: number; sentence: string }[],
  }))
  const span = h.daily.length > 92 ? 7 : 1
  for (let i = 0; i < h.daily.length; i += span) {
    const chunk = h.daily.slice(i, i + span)
    const totals = { ...chunk[0]!.totals }
    for (const day of chunk.slice(1))
      for (const key of Object.keys(totals) as (keyof UsageHistoryTotals)[])
        totals[key] += day.totals[key]
    const title = chunk[0]!.date + (chunk.length > 1 ? ' to ' + chunk.at(-1)!.date : '')
    for (const chart of charts) {
      const tokens = chunk.reduce(
        (n, day) => n + (day.providers.find((p) => p.provider === chart.title)?.tokens ?? 0),
        0,
      )
      chart.slots.push({ tokens, sentence: title + '. ' + count(tokens) + ' tokens.' })
    }
    days.push({
      title,
      detail: usage(totals),
    })
  }
  const t = h.totals
  const missing = [
    ...new Set(h.sources.filter((s) => !s.available).map((s) => providerLook(s.provider).label)),
  ]
  return {
    charts: charts.map((chart) => ({ ...chart, title: providerLook(chart.title).label })),
    unit: span === 1 ? 'Tokens per day' : 'Tokens per week',
    scanning: h.scan.status === 'scanning',
    tokens: count(t.processedTokens),
    chats: count(h.sessionCount),
    status: [
      h.scan.status === 'scanning' &&
        (h.scan.filesTotal > 0
          ? `Reading ${h.scan.filesProcessed} of ${h.scan.filesTotal} files.`
          : 'Looking for usage history…'),
      ...h.warnings,
    ]
      .filter(Boolean)
      .join('\n'),
    summary: [
      h.startDate + ' to ' + h.endDate + '.',
      usage(t),
      count(h.sessionCount) +
        (h.sessionCount === 1 ? ' chat. ' : ' chats. ') +
        count(h.activeDays) +
        (h.activeDays === 1 ? ' active day.' : ' active days.'),
      `${count(t.uncachedInputTokens)} input tokens. ${count(t.cachedInputTokens)} cached. ${count(t.outputTokens)} output. ${count(t.reasoningTokens)} reasoning.`,
      t.cacheSavingsUsd > 0 &&
        'Estimated cache savings ' +
          t.cacheSavingsUsd.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) +
          '.',
      missing.length > 0 && 'No history from ' + missing.join(', ') + '.',
    ]
      .filter(Boolean)
      .join('\n'),
    providers: h.providers.map((p) => ({
      title: [
        providerLook(p.provider).label,
        p.accountId &&
          (accounts.find((a) => a.provider === p.provider && a.id === p.accountId)?.label ??
            p.accountId),
      ]
        .filter(Boolean)
        .join(' · '),
      detail:
        count(p.sessionCount) + (p.sessionCount === 1 ? ' chat. ' : ' chats. ') + usage(p.totals),
    })),
    models: h.models.map((m) => ({
      title: providerLook(m.provider).label + ' · ' + m.model,
      detail: usage(m.totals) + (m.pricing === 'family' ? ' Price from a related model.' : ''),
    })),
    days: days.reverse(),
  }
}
