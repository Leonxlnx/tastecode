import type { ProviderLimitSource, ResultOf } from '@harness/contracts'
import type { UsageSummaryState } from '../../usage-summary-state.js'
import { compactRelativeTime } from '../session-clock.js'

/** Values older than this say how old they are; younger ones read as current. */
const AGE_SHOWN_AFTER_MS = 10 * 60_000

type Limit = ResultOf<'usage.summary'>['limits'][number]

/**
 * The one muted phrase beside a provider's name, with any detail kept for
 * hover. Values that could not be refreshed say how old they are rather than
 * raising an error; values that are merely old say when they were updated.
 */
export function sourceStatus(
  state: UsageSummaryState,
  source: ProviderLimitSource | undefined,
  hasValues: boolean,
  now: number,
): { label: string; detail?: string | undefined } | undefined {
  if (state.status !== 'ready' && state.retry) {
    const { attempt, of, message } = state.retry
    return {
      label: 'Retrying…',
      detail: `Plan limits couldn’t be loaded. ${message} Trying again, ${attempt} of ${of}.`,
    }
  }
  const checkedAt = source?.status === 'ready' ? source.checkedAt : undefined
  if (state.status === 'error') {
    return hasValues
      ? {
          label: lastKnownLabel(checkedAt, now),
          detail: `Couldn’t refresh plan limits. ${state.message}`,
        }
      : { label: 'Unavailable', detail: `Plan limits couldn’t be loaded. ${state.message}` }
  }
  if (!source) return { label: 'Checking…' }
  // Only shown sources reach here unavailable: ones that could not be read yet.
  if (source.status === 'unavailable') {
    return state.status === 'loading'
      ? { label: 'Checking…' }
      : {
          label: 'Unavailable',
          detail: ['Plan limits couldn’t be loaded.', source.error].filter(Boolean).join(' '),
        }
  }
  // The server kept these values through a failed refresh and retries on its own.
  if (source.status === 'ready' && source.stale && hasValues) {
    return {
      label: lastKnownLabel(checkedAt, now),
      detail: ['Couldn’t refresh plan limits.', source.refreshError].filter(Boolean).join(' '),
    }
  }
  if (!hasValues) return { label: 'None reported', detail: 'No plan limits reported.' }
  if (checkedAt !== undefined && now - checkedAt >= AGE_SHOWN_AFTER_MS) {
    return { label: `Updated ${compactRelativeTime(checkedAt, now)} ago` }
  }
  return undefined
}

/** "Last known · 2h ago"; under a minute, or without a read time, just "Last known". */
function lastKnownLabel(checkedAt: number | undefined, now: number): string {
  if (checkedAt === undefined || now - checkedAt < 60_000) return 'Last known'
  return `Last known · ${compactRelativeTime(checkedAt, now)} ago`
}

export function limitSource(state: UsageSummaryState): ProviderLimitSource | undefined {
  // Retries that all failed leave the source out, as if it reported nothing.
  if (state.status !== 'ready' && state.gaveUp)
    return { provider: state.provider, status: 'unavailable' }
  const summary = state.summary
  if (!summary) return undefined
  if (summary.limitSource) return summary.limitSource
  return summary.limits.length > 0
    ? { provider: state.provider, status: 'ready', limits: summary.limits }
    : { provider: state.provider, status: 'unavailable' }
}

export function remaining(limit: Limit): number {
  return Math.min(100, Math.max(0, Math.round(100 - limit.usedPercent)))
}
