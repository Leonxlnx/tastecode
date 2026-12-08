/**
 * Every place a chat can run, as the server reports it: the providers it runs directly, the
 * ACP agents and custom harnesses it reaches through them, and the API connections it keeps,
 * each with its models. The same reads as dev's model catalog (apps/web/src/App.tsx, the
 * phone's state/catalog.ts): `providers.list`, `acp.agents`, `harnesses.list`,
 * `connections.list`, `providers.roster`, then `models.list` (or `connections.models`) per
 * source, and `accounts.list` for the account new chats start on.
 *
 * What a source can do comes from its declared capabilities and source shape, never from
 * its provider's name. The engine only reads the roster; it never writes it (R12).
 */
import type { Capabilities, Model, ProviderId, ResultOf } from './dev'
import { sourceId } from './sources'
import type { Connection, RosterStore, Source, SourceId, SourceRef } from './types'

export type ProviderStatus = ResultOf<'providers.list'>['providers'][number]
type AcpAgent = ResultOf<'acp.agents'>['agents'][number]
type Harness = ResultOf<'harnesses.list'>['harnesses'][number]
type ApiConnection = ResultOf<'connections.list'>['connections'][number]
export type AccountsListing = ResultOf<'accounts.list'>
export type ProviderAccount = AccountsListing['accounts'][number]
export type ProviderSetup = NonNullable<ProviderStatus['setup']>

/** The account every provider has: the CLI's own config folder (dev's DEFAULT_ACCOUNT_ID). */
export const DEFAULT_ACCOUNT = 'default'

/** What the agents half needs beyond `Source`, per source. */
export type SourceDetail = {
  /** `provider`: the provider itself; `agent`: an ACP agent; `harness`: a custom harness;
      `connection`: an API connection. */
  kind: 'provider' | 'agent' | 'harness' | 'connection'
  /** Install and sign-in as the provider or agent declares them. */
  setup?: ProviderSetup
  /** Why it is unusable, in words the server already shows the user. */
  problem?: string
  /** False when `auth.signOut` cannot sign it out (its CLI does). */
  signOut?: boolean
  /** dev's mark id for its logo (provider-presentation.ts). */
  mark: string
}

export interface Roster extends RosterStore {
  detail(id: SourceId): SourceDetail | undefined
  /** The accounts of a provider that declares `multipleAccounts`; [] otherwise. */
  accounts(provider: ProviderId): readonly ProviderAccount[]
  /** Reads everything again (Settings' refresh, a reconnect). Calls in flight share it. */
  refresh(): Promise<void>
  /** Reads the account list again (after an account was added, removed or chosen). */
  refreshAccounts(): Promise<void>
}

/** dev's provider marks (provider-presentation.ts), by the source's own identity. */
const PROVIDER_MARKS: Readonly<Record<string, string>> = {
  codex: 'openai',
  'claude-code': 'anthropic',
  grok: 'grok',
  cursor: 'cursor',
  opencode: 'opencode',
  antigravity: 'antigravity',
  pi: 'pi',
  acp: 'acp',
  api: 'custom',
}
/** ACP agents whose registry mark dev draws (provider-presentation.ts `agentMark`). */
const AGENT_MARKS = new Set([
  'gemini', 'kimi', 'qwen', 'devin', 'copilot', 'droid', 'cline', 'goose', 'junie', 'auggie',
  'vibe', 'kilo', 'qoder', 'codebuddy',
])
const markOfProvider = (provider: ProviderId) => PROVIDER_MARKS[provider] ?? 'custom'
const markOfAgent = (agent: string) => (AGENT_MARKS.has(agent) ? agent : 'acp')

/** A provider that answers for itself (not only through an agent or a connection). */
function isDirect(status: ProviderStatus): boolean {
  const shape = status.source
  if (!shape) return true
  return shape.direct && !shape.connection && shape.agent !== 'required'
}

/** Whether the user's provider roster lets this source show (dev's `rosterAllows`): before a
    roster was saved every provider may and no ACP agent; harnesses and connections are not
    part of it. */
function allowed(keys: readonly string[] | null, kind: SourceDetail['kind'], id: SourceId) {
  if (kind === 'provider') return keys === null || keys.includes(id)
  if (kind === 'agent') return keys?.includes(id) ?? false
  return true
}

type Entry = { source: Source; detail: SourceDetail; generation: number }

/** Shallow-equal for the listener fan-out. */
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createRosterStore(connection: Connection): Roster {
  const listeners = new Set<() => void>()
  let known = false
  let entries: Entry[] = []
  let byId = new Map<SourceId, Entry>()
  let listing: AccountsListing = { accounts: [], active: {} }
  let rosterKeys: readonly string[] | null = null
  let statuses: readonly ProviderStatus[] = []
  let loading: Promise<void> | undefined
  let again = false
  let generation = 0
  let queued = false

  const notify = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      for (const listener of listeners) listener()
    })
  }

  const ok = <T>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback)

  async function readAccounts() {
    // An older server answers "unknown method": every provider runs as its default account.
    listing = await ok(connection.request('accounts.list', {}), listing)
  }

  function activeOf(provider: ProviderId): string | undefined {
    const active = listing.active[provider]
    return active && active !== DEFAULT_ACCOUNT ? active : undefined
  }

  async function readModels(entry: Entry) {
    const { source, detail } = entry
    const mine = entry.generation
    const ref = source.ref
    try {
      const { models } =
        detail.kind === 'connection' && ref.connectionId
          ? await connection.request('connections.models', { connectionId: ref.connectionId })
          : await connection.request('models.list', {
              provider: ref.provider,
              ...(ref.agent ? { agent: ref.agent } : {}),
              ...(detail.kind === 'provider' && activeOf(ref.provider)
                ? { accountId: activeOf(ref.provider)! }
                : {}),
            })
      update(source.id, mine, { models, modelsState: 'ready' })
    } catch {
      update(source.id, mine, { modelsState: 'failed' })
    }
  }

  /** A new Source object per change, so the window's copies are never mutated. */
  function update(id: SourceId, mine: number, change: Partial<Source>) {
    const entry = byId.get(id)
    if (!entry || entry.generation !== mine) return
    entry.source = { ...entry.source, ...change }
    entries = entries.map((one) => (one.source.id === id ? entry : one))
    notify()
  }

  function build(
    providers: readonly ProviderStatus[],
    agents: readonly AcpAgent[],
    harnesses: readonly Harness[],
    connections: readonly ApiConnection[],
  ): Entry[] {
    const made: Entry[] = []
    const add = (
      ref: SourceRef,
      name: string,
      status: Pick<Source, 'installed' | 'auth' | 'version'>,
      capabilities: Capabilities | undefined,
      detail: SourceDetail,
    ) => {
      const id = sourceId(ref)
      if (!allowed(rosterKeys, detail.kind, id) || made.some((one) => one.source.id === id)) return
      const previous = byId.get(id)?.source
      const listable = status.installed === true
      made.push({
        generation,
        detail,
        source: {
          id,
          ref,
          name,
          ...status,
          capabilities,
          // Earlier models stay shown while they are read again.
          models: listable ? (previous?.models ?? []) : [],
          modelsState: listable ? (previous?.modelsState === 'ready' ? 'ready' : 'loading') : 'ready',
        },
      })
    }
    for (const status of providers.filter(isDirect)) {
      add(
        { provider: status.id },
        status.displayName,
        {
          installed: status.installed,
          auth: status.auth,
          ...(status.version ? { version: status.version } : {}),
        },
        status.capabilities,
        {
          kind: 'provider',
          mark: markOfProvider(status.id),
          ...(status.setup ? { setup: status.setup } : {}),
          ...(status.problem ? { problem: status.problem } : {}),
        },
      )
    }
    // ACP agents are reached through the provider that answers `acp.agents`; it names them.
    const acp = providers.find((status) => status.source?.agent === 'required' && status.id === 'acp')
    if (acp) {
      for (const agent of agents) {
        add(
          { provider: acp.id, agent: agent.id },
          agent.name,
          { installed: agent.installed, auth: 'unknown' },
          acp.capabilities,
          {
            kind: 'agent',
            mark: markOfAgent(agent.id),
            setup: agent.setup,
            ...(agent.problem ? { problem: agent.problem } : {}),
            ...(agent.signOut !== undefined ? { signOut: agent.signOut } : {}),
          },
        )
      }
    }
    // A harness runs through its provider, so it is offered only with it.
    for (const harness of harnesses) {
      const status = providers.find((one) => one.id === harness.provider)
      if (!status) continue
      add(
        { provider: harness.provider, agent: harness.id },
        harness.displayName,
        { installed: true, auth: status.auth },
        status.capabilities,
        { kind: 'harness', mark: markOfProvider(harness.provider) },
      )
    }
    const api = providers.find((status) => status.source?.connection === true)
    if (api) {
      for (const entry of connections.filter((one) => one.enabled)) {
        add(
          { provider: api.id, connectionId: entry.id },
          entry.displayName,
          { installed: true, auth: entry.credentialConfigured ? 'authenticated' : 'unauthenticated' },
          api.capabilities,
          {
            kind: 'connection',
            mark: markOfProvider(api.id),
            ...(entry.problem ? { problem: entry.problem } : {}),
          },
        )
      }
    }
    return made
  }

  async function load() {
    generation += 1
    const [providers, agents, harnesses, connections, roster] = await Promise.all([
      connection.request('providers.list', {}).then((result) => result.providers),
      ok(connection.request('acp.agents', {}).then((result) => result.agents), []),
      ok(connection.request('harnesses.list', {}).then((result) => result.harnesses), []),
      ok(connection.request('connections.list', {}).then((result) => result.connections), []),
      ok(connection.request('providers.roster', {}).then((result) => result.keys), rosterKeys),
      readAccounts(),
    ])
    statuses = providers
    rosterKeys = roster
    entries = build(providers, agents, harnesses, connections)
    byId = new Map(entries.map((entry) => [entry.source.id, entry]))
    known = true
    notify()
    await Promise.all(
      entries
        .filter((entry) => entry.source.installed === true)
        .map((entry) => readModels(entry)),
    )
  }

  function refresh(): Promise<void> {
    if (loading) {
      again = true
      return loading
    }
    loading = load()
      .catch(() => {
        // Not reachable now: what was read stays; the next open reads again.
      })
      .finally(() => {
        loading = undefined
        if (again) {
          again = false
          void refresh()
        }
      })
    return loading
  }

  connection.on('providers.roster', ({ keys }) => {
    rosterKeys = keys
    void refresh()
  })
  connection.on('accounts.changed', () => {
    void readAccounts().then(() => {
      // A provider's own list is its active account's: list it again.
      for (const entry of entries) if (entry.detail.kind === 'provider' && entry.source.installed)
        void readModels(entry)
      notify()
    })
  })
  connection.on('models.changed', ({ provider, agent }) => {
    for (const entry of entries) {
      if (entry.source.ref.provider === provider && entry.source.ref.agent === agent)
        void readModels(entry)
    }
  })
  connection.onResync(() => void refresh())
  void refresh()

  return {
    get known() {
      return known
    },
    sources: () => entries.map((entry) => entry.source),
    source: (id) => byId.get(id)?.source,
    detail: (id) => byId.get(id)?.detail,
    accounts: (provider) => {
      const status = statuses.find((one) => one.id === provider)
      if (status?.capabilities?.multipleAccounts !== true) return []
      return listing.accounts.filter((account) => account.provider === provider)
    },
    defaults() {
      for (const { source, detail } of entries) {
        if (
          source.installed !== true ||
          source.auth === 'unauthenticated' ||
          !source.capabilities ||
          detail.problem ||
          source.modelsState !== 'ready'
        )
          continue
        const model = source.models.find((one) => one.isDefault) ?? source.models[0]
        if (!model) continue
        const effort =
          model.defaultReasoningEffort && model.reasoningEfforts.includes(model.defaultReasoningEffort)
            ? model.defaultReasoningEffort
            : undefined
        return { source: source.id, model: model.id, ...(effort ? { effort } : {}) }
      }
      return undefined
    },
    activeAccount: activeOf,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh,
    refreshAccounts: () => readAccounts().then(notify),
  }
}

/** For tests and the agents half: a source's models as the window lists them. */
export type { Model }
export { errorText }
