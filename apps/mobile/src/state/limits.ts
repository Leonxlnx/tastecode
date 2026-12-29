import type { ProviderId, ProviderLimit, ProviderLimitSource, ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { Store } from '../store'

export type LimitTarget = { provider: ProviderId; accountId?: string | undefined }
export type LimitReading = {
  source?: ProviderLimitSource | undefined
  limits: readonly ProviderLimit[]
  /** Why nothing is known; a failed refresh of known values is in their source. */
  error?: string | undefined
  /** Newer values are on their way. */
  reading: boolean
}

/** Read this recently, the values are as good as new ones. */
const RECENT_MS = 60_000

export const limitKey = ({ provider, accountId }: LimitTarget) =>
  provider + '|' + (accountId ?? 'default')

/** Whether the vendor has to be asked before these values say how things stand now. */
function outdated(source: ProviderLimitSource | undefined, now: number): boolean {
  if (source?.status !== 'ready') return false
  return (
    now - (source.checkedAt ?? now) > RECENT_MS ||
    source.limits.some((limit) => limit.resetsAt !== undefined && limit.resetsAt <= now)
  )
}

/**
 * The plan limits of the accounts on screen. The computer answers at once with what it last
 * read, which can be from yesterday, and reads the vendor behind that answer. Its push with the
 * new values does not reach phones, so the phone asks for them: the read is shared, and nothing
 * is read twice. Some agents are read only while a client shows their limits, so without this
 * they have no values at all after the computer's app starts.
 */
export class Limits {
  readonly state = new Store<ReadonlyMap<string, LimitReading>>(new Map())
  #reads = new Map<string, Promise<void>>()
  /** Counts the computers: a late answer of the last one is not this one's. */
  #computer = 0

  constructor(private readonly connection: Pick<Connection, 'request'>) {}

  forget(): void {
    this.#computer++
    this.#reads.clear()
    this.state.set(new Map())
  }

  /**
   * Reads these accounts beside each other, so a slow one holds up none of the others. `now`:
   * the person asked, so recent values and earlier failures are read again too.
   */
  async show(targets: readonly LimitTarget[], now = false): Promise<void> {
    await Promise.all(targets.map((target) => this.#share(target, now)))
  }

  #share(target: LimitTarget, now: boolean): Promise<void> {
    const key = limitKey(target)
    const running = this.#reads.get(key)
    if (running) return running
    const read = this.#read(key, target, now).finally(() => {
      if (this.#reads.get(key) === read) this.#reads.delete(key)
    })
    this.#reads.set(key, read)
    return read
  }

  async #read(key: string, target: LimitTarget, now: boolean): Promise<void> {
    const computer = this.#computer
    const put = (reading: LimitReading) => {
      if (computer === this.#computer) this.state.set((all) => new Map(all).set(key, reading))
    }
    const held = () => this.state.get().get(key)
    const ask = async (intent: 'visible' | 'refresh' | 'retry') => {
      const answer: ResultOf<'usage.summary'> = await this.connection.request('usage.summary', {
        provider: target.provider,
        ...(target.accountId ? { accountId: target.accountId } : {}),
        intent,
      })
      return answer
    }
    put({ limits: [], ...held(), reading: true })
    try {
      let answer = await ask('visible')
      const source = answer.limitSource
      if (now || outdated(source, Date.now())) {
        put({ source, limits: answer.limits, reading: true })
        answer = await ask(source?.status === 'ready' ? 'refresh' : 'retry')
      }
      put({ source: answer.limitSource, limits: answer.limits, reading: false })
    } catch (error) {
      const known = held()
      put({
        limits: [],
        ...known,
        error: error instanceof Error ? error.message : 'Limits unavailable.',
        reading: false,
      })
    }
  }
}

/** The window that stops the account first, of those that count for all of its models. */
export function tightest(limits: readonly ProviderLimit[], now = Date.now()) {
  return limits
    .filter(
      (limit) =>
        limit.valueLabel === undefined &&
        limit.overall !== false &&
        (limit.resetsAt === undefined || limit.resetsAt > now),
    )
    .reduce<ProviderLimit | undefined>(
      (most, limit) => (most && most.usedPercent >= limit.usedPercent ? most : limit),
      undefined,
    )
}
