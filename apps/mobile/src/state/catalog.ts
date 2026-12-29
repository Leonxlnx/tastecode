import { capitalizeWords } from './model-names'
import { localTime } from '../view/local-time'
import type {
  ApprovalMode,
  Capabilities,
  ComposerDefaults,
  Model,
  ProviderAccount,
  ProviderId,
  ProviderLimit,
  ProviderStatus,
  ResultOf,
} from '@harness/contracts'
import { TasteLink } from '../../modules/tastecode-link'
import type { Connection } from '../link/connection'
import { Store } from '../store'
import { limitKey, tightest, type LimitReading } from './limits'

/** Where a chat runs: a provider's own CLI, one ACP agent, or one API connection. */
export type SourceRef = {
  provider: ProviderId
  agent?: string | undefined
  connectionId?: string | undefined
  accountId?: string | undefined
}

export type Source = SourceRef & {
  key: string
  name: string
  capabilities: Capabilities | undefined
  limit?: string
  models: readonly Model[]
  status: 'loading' | 'ready' | 'error'
}

export type CatalogState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  sources: readonly Source[]
}

/** A model, effort and access level chosen for a source; remembered per source. */
export type Choice = { model?: string | undefined; effort?: string | undefined }

/** The contracts' `DEFAULT_ACCOUNT_ID`; the phone imports only types from there. */
const DEFAULT_ACCOUNT_ID = 'default'

/** A chat on the default account names no account, so both share one key. */
export function sourceKey(source: SourceRef): string {
  const account = source.accountId === DEFAULT_ACCOUNT_ID ? '' : (source.accountId ?? '')
  return [source.provider, source.agent ?? source.connectionId ?? '', account]
    .join(':')
    .replace(/:+$/, '')
}

/**
 * The model sources this computer offers, read from the server exactly as the
 * desktop's model picker reads them. Shared code never asks which provider a
 * source is: what a source can do comes from its declared capabilities.
 */
export class Catalog {
  readonly state = new Store<CatalogState>({ status: 'idle', sources: [] })
  /** The desktop picker's hidden choice keys; this phone offers only the rest. */
  readonly hidden = new Store<ReadonlySet<string>>(new Set())
  /** The desktop's latest new-chat model and permission; null until it shares one. */
  readonly defaults = new Store<ComposerDefaults | null>(null)
  /** The providers added on the desktop; null while it has not said, and then every one. */
  #roster: readonly string[] | null = null
  #loading: Promise<void> | undefined
  #again = false

  constructor(private readonly connection: Connection) {
    connection.onOpen(() => {
      void this.load()
      void this.#readHidden()
      void this.#readDefaults()
    })
    connection.on('models.hidden', ({ keys }) => this.hidden.set(new Set(keys)))
    connection.on('composer.defaults', ({ defaults }) => this.defaults.set(defaults))
    connection.on('providers.roster', ({ keys }) => {
      this.#roster = keys
      void this.load()
    })
    connection.on('accounts.changed', () => void this.load())
    connection.on('models.changed', ({ provider, agent }) => {
      for (const source of this.state.get().sources) {
        if (source.provider === provider && source.agent === agent) void this.#loadModels(source)
      }
    })
  }

  /** Reads the list again; a call while a read runs starts one more after it. */
  load(): Promise<void> {
    if (this.#loading) {
      this.#again = true
      return this.#loading
    }
    this.#loading = this.#load().finally(() => {
      this.#loading = undefined
      if (this.#again) {
        this.#again = false
        void this.load()
      }
    })
    return this.#loading
  }

  async #load(): Promise<void> {
    this.state.set((current) => ({
      ...current,
      status: current.status === 'ready' ? 'ready' : 'loading',
    }))
    try {
      const [{ providers }, roster, accounts] = await Promise.all([
        this.connection.request('providers.list', {}),
        this.#readRoster(),
        this.#readAccounts(),
      ])
      this.#roster = roster
      const sources = [
        ...providers
          .filter((provider) => isDirectSource(provider) && this.#allows(provider.id))
          .flatMap((provider) => accountSources(provider, accounts)),
        ...(await this.#agentSources(providers)),
        ...(await this.#connectionSources(providers)),
      ]
      const previous = new Map(this.state.get().sources.map((entry) => [entry.key, entry]))
      this.state.set({
        status: 'ready',
        sources: sources.map((entry) => {
          const known = previous.get(entry.key)
          return known && known.status === 'ready'
            ? { ...entry, models: known.models, status: 'ready' }
            : entry
        }),
      })
      const offered = this.state.get().sources
      const modelReads = Promise.all(offered.map((entry) => this.#loadModels(entry)))
      const direct = new Set(
        offered.filter((s) => !s.agent && !s.connectionId).map((s) => s.provider),
      )
      await Promise.all(
        [...direct].map(async (provider) => {
          const pool = await this.connection
            .request('accounts.pool', { provider })
            .catch(() => undefined)
          if (!pool) return
          for (const source of offered) {
            if (source.provider !== provider || source.agent || source.connectionId) continue
            const account = pool.accounts.find(
              (a) => a.accountId === (source.accountId ?? DEFAULT_ACCOUNT_ID),
            )
            const limit = limitText(account?.windows ?? [])
            if (limit) this.#update(source.key, { limit })
          }
        }),
      )
      await modelReads
    } catch {
      this.state.set((current) => ({
        ...current,
        status: current.status === 'ready' ? 'ready' : 'error',
      }))
    }
  }

  /** The newest plan limits of the accounts, as the pages that show them read them. */
  showLimits(readings: ReadonlyMap<string, LimitReading>): void {
    for (const entry of this.state.get().sources) {
      if (entry.agent || entry.connectionId) continue
      const reading = readings.get(limitKey(entry))
      const limit = reading && limitText(reading.limits)
      if (limit && limit !== entry.limit) this.#update(entry.key, { limit })
    }
  }

  async #agentSources(providers: readonly ProviderStatus[]): Promise<Source[]> {
    const acp = providers.find((provider) => provider.id === 'acp')
    if (!acp) return []
    try {
      const { agents } = await this.connection.request('acp.agents', {})
      return agents
        .filter((agent) => agent.installed && this.#allows(`acp:${agent.id}`))
        .map((agent) => source({ provider: 'acp', agent: agent.id }, agent.name, acp.capabilities))
    } catch {
      return []
    }
  }

  async #connectionSources(providers: readonly ProviderStatus[]): Promise<Source[]> {
    const api = providers.find((provider) => provider.id === 'api')
    if (!api || !this.connection.modelConnections) return []
    try {
      const { connections } = await this.connection.modelConnections.list({})
      return connections
        .filter((connection) => connection.enabled && connection.credentialConfigured)
        .map((connection) =>
          source(
            { provider: 'api', connectionId: connection.id },
            connection.displayName,
            api.capabilities,
          ),
        )
    } catch {
      return []
    }
  }

  async #loadModels(entry: Source): Promise<void> {
    try {
      if (entry.connectionId && !this.connection.modelConnections) return
      const { models } = entry.connectionId
        ? await this.connection.modelConnections!.models({ connectionId: entry.connectionId })
        : await this.connection.request('models.list', {
            provider: entry.provider,
            ...(entry.agent ? { agent: entry.agent } : {}),
            ...(entry.accountId && entry.accountId !== DEFAULT_ACCOUNT_ID
              ? { accountId: entry.accountId }
              : {}),
          })
      this.#update(entry.key, { models, status: 'ready' })
    } catch {
      this.#update(entry.key, { status: 'error' })
    }
  }

  /** Whether the desktop added this provider (`codex`) or ACP agent (`acp:kimi`). */
  #allows(key: string): boolean {
    return this.#roster === null || this.#roster.includes(key)
  }

  async #readRoster(): Promise<readonly string[] | null> {
    try {
      return (await this.connection.request('providers.roster', {})).keys
    } catch {
      // A computer without the roster offers every provider, as before.
      return this.#roster
    }
  }

  async #readAccounts(): Promise<ResultOf<'accounts.list'> | undefined> {
    try {
      return await this.connection.request('accounts.list', {})
    } catch {
      return undefined
    }
  }

  async #readHidden(): Promise<void> {
    try {
      const { keys } = await this.connection.request('models.hidden', {})
      this.hidden.set(new Set(keys))
    } catch {
      // A computer without the list offers every model, as before.
    }
  }

  async #readDefaults(): Promise<void> {
    const owner = this.connection.pairing?.key
    const before = this.defaults.get()
    try {
      const { defaults } = await this.connection.request('composer.defaults', {})
      // A newer local pick or push can arrive while the initial read is in flight.
      if (this.connection.pairing?.key === owner && this.defaults.get() === before)
        this.defaults.set(defaults)
    } catch {
      // A computer without shared defaults keeps the phone's local choice.
    }
  }

  /** The source a chat runs on, adding it (for another account, say) when the list lacks it. */
  ensure(ref: SourceRef): Source {
    const key = sourceKey(ref)
    const known = this.state.get().sources.find((entry) => entry.key === key)
    if (known) return known
    const base = this.state
      .get()
      .sources.find((entry) => entry.key === sourceKey({ ...ref, accountId: undefined }))
    const added = source(ref, base?.name ?? ref.provider, base?.capabilities)
    this.state.set((current) => ({ ...current, sources: [...current.sources, added] }))
    void this.#loadModels(added)
    return added
  }

  #update(key: string, patch: Partial<Source>): void {
    this.state.set((current) => ({
      ...current,
      sources: current.sources.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)),
    }))
  }
}

function limitText(limits: readonly ProviderLimit[]): string | undefined {
  const window = tightest(limits)
  if (!window) return undefined
  return window.usedPercent >= 100
    ? 'At limit' + (window.resetsAt ? ' until ' + localTime(window.resetsAt) : '')
    : Math.round(window.usedPercent) + '% used'
}

/**
 * A provider's sources: itself, or once more than one of its accounts is
 * signed in, one per account named as the desktop's picker names them
 * ("Claude Code (Team)"), the account new chats start on first.
 */
export function accountSources(
  provider: ProviderStatus,
  listing: ResultOf<'accounts.list'> | undefined,
): Source[] {
  const plain =
    provider.auth === 'unauthenticated'
      ? []
      : [source({ provider: provider.id }, provider.displayName, provider.capabilities)]
  if (!listing || provider.capabilities?.multipleAccounts !== true) return plain
  const usable = listing.accounts.filter(
    (account) =>
      account.provider === provider.id &&
      !(account.id === DEFAULT_ACCOUNT_ID && provider.auth === 'unauthenticated') &&
      (account.email !== undefined ||
        account.plan !== undefined ||
        (account.id === DEFAULT_ACCOUNT_ID && provider.auth === 'authenticated')),
  )
  if (!usable.length || (usable.length === 1 && usable[0]?.id === DEFAULT_ACCOUNT_ID)) return plain
  const active = listing.active[provider.id] ?? DEFAULT_ACCOUNT_ID
  const ordered = [
    ...usable.filter((account) => account.id === active),
    ...usable.filter((account) => account.id !== active),
  ]
  return ordered.map((account: ProviderAccount) =>
    source(
      { provider: provider.id, accountId: account.id },
      `${provider.displayName} (${account.label})`,
      provider.capabilities,
    ),
  )
}

function source(ref: SourceRef, name: string, capabilities: Capabilities | undefined): Source {
  return { ...ref, key: sourceKey(ref), name, capabilities, models: [], status: 'loading' }
}

/** A provider that answers for itself, signed in and installed. */
function isDirectSource(provider: ProviderStatus): boolean {
  if (!provider.installed) return false
  const shape = provider.source
  if (!shape) return provider.id !== 'acp' && provider.id !== 'api'
  return shape.direct && !shape.connection && shape.agent !== 'required'
}

/**
 * A model's key in the desktop's picker (`model-catalog.ts` there): the
 * source, then the URI-encoded model id. Accounts share their provider's keys.
 */
export function desktopChoiceKey(source: SourceRef, modelId: string): string {
  const base = source.connectionId
    ? `api:${source.connectionId}`
    : source.agent
      ? `${source.provider}:${source.agent}`
      : source.provider
  return `${base}:${encodeURIComponent(modelId || 'automatic')}`
}

// The CLI can report a snapshot id on one launch and its alias on the next.
export function visibilityKeys(hidden: ReadonlySet<string>) {
  const keys = new Set(hidden)
  for (const key of hidden) {
    const i = key.lastIndexOf(':')
    if (i < 1) continue
    try {
      keys.add(
        key.slice(0, i + 1) +
          encodeURIComponent(visibilityId(decodeURIComponent(key.slice(i + 1)))),
      )
    } catch {
      /* A malformed legacy key can only match literally. */
    }
  }
  return keys
}
export function visibilityId(id: string) {
  return id
    .toLowerCase()
    .replace(/\[1m\]$/, '')
    .replace(/-\d{8}$/, '')
}

/** Models shown first, and the rest behind "Older Models". */
export type ModelGroups = { main: Model[]; more: Model[] }

/** The models worth offering first, without retiring ones: the source's curated set, else the
 * newest of each family, as the desktop's picker has them (`olderOnes` in `apps/ui`). Sources list
 * their models newest first; a model that names no family is always current. */
export function visibleModels(models: readonly Model[], short = true): ModelGroups {
  const current = models.filter((model) => !model.deprecated)
  const curated = short && current.some((model) => model.recommended)
  const families = new Set<string>()
  const main = current.filter((model) => {
    if (curated) return model.recommended || model.isDefault
    const newest = !model.family || !families.has(model.family)
    if (model.family) families.add(model.family)
    return newest || model.isDefault
  })
  return { main, more: current.filter((model) => !main.includes(model)) }
}

export function defaultModel(models: readonly Model[]): Model | undefined {
  return (
    models.find((model) => model.isDefault) ??
    models.find((model) => !model.deprecated) ??
    models[0]
  )
}

/** The effort to use: the chosen one when the model still offers it, else the model's default. */
export function effortFor(
  model: Model | undefined,
  chosen: string | undefined,
): string | undefined {
  if (!model || model.reasoningEfforts.length === 0) return undefined
  if (chosen && model.reasoningEfforts.includes(chosen)) return chosen
  return model.defaultReasoningEffort ?? model.reasoningEfforts[0]
}

export const ACCESS_LEVELS: ReadonlyArray<{
  mode: ApprovalMode
  title: string
  detail: string
}> = [
  {
    mode: 'ask',
    title: 'Ask first',
    detail: 'Approve each edit and command',
  },
  {
    mode: 'auto',
    title: 'Auto-approve',
    detail: 'Edits and commands in this folder',
  },
  {
    mode: 'auto-review',
    title: 'Auto-review',
    detail: 'A reviewer checks elevated actions',
  },
  { mode: 'full', title: 'Full access', detail: 'No sandbox or prompts' },
]

export function accessLevels(capabilities: Capabilities | undefined): typeof ACCESS_LEVELS {
  return ACCESS_LEVELS.filter((level) => level.mode !== 'auto-review' || capabilities?.autoReview)
}

/** Small JSON preferences kept on the phone (UserDefaults). */
export const preferences = {
  read<T>(key: string): T | undefined {
    const value = TasteLink.readPreference(key)
    if (value === null) return undefined
    try {
      return JSON.parse(value) as T
    } catch {
      return undefined
    }
  },
  write(key: string, value: unknown): void {
    TasteLink.writePreference(key, value === undefined ? null : JSON.stringify(value))
  },
}

const EFFORT_LABELS = new Map([
  ['minimal', 'Minimal'],
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra High'],
  ['max', 'Max'],
])

export function effortLabel(effort: string): string {
  return EFFORT_LABELS.get(effort) ?? capitalizeWords(effort.replace(/[_-]+/g, ' '))
}
