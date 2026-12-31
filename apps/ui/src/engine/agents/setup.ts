/**
 * The window's `agents.setup.*` family and the rest of setting the agents up, answered from
 * TasteCode's server as the classic client does it (apps/web: Settings › Providers and
 * Models, provider-roster.ts, provider-install.ts, provider-updates.ts, ProviderAccounts.tsx):
 *
 * - Which agents are listed: the saved provider roster (`providers.roster`, set with
 *   `providers.setRoster`). Before one is saved every provider shows and no ACP agent, so the
 *   first change saves what shows now plus the change.
 * - Installing or updating an agent's tool (`providers.install`, `providers.update`): a
 *   terminal on the server, followed to its end by the classic client's install store; the
 *   roster is read again once it ends well. Newer releases come from `providers.updates`.
 *   Updates run one after another, and one that replaces files a running chat reads
 *   (`besideRunning` absent) begins only once no chat of that agent works.
 * - Whether an agent may start sub-agents on other agents (`subagents.*`).
 * - Which models the picker leaves out (`models.hidden`, `models.setHidden`): every
 *   `agents.state` the agents service sends passes through `decorate`, which marks those
 *   models and adds the service tiers each model declares (a faster tier, say).
 * - API connections and their keys (`connections.*`), offered only where the server answers
 *   `connections.list`.
 * - Agents of the person's own: any tool that speaks the Agent Client Protocol, kept as a
 *   custom harness (`harnesses.*`) once it has answered a first question (`harnesses.verify`).
 * - Account folders an agent's tool has used on this computer (`accounts.detect`), made
 *   accounts here with `accounts.create`; an account's name (`accounts.rename`).
 *
 * What an agent can do is read from what the server declares, never from its name.
 */
import type {
  Agent,
  AgentChoice,
  AgentRun,
  AgentsSetup,
  AgentsSetupClientMessage,
  AgentTier,
  AgentUpdate,
  FoundAccount,
  HostMessage,
  OwnAgent,
} from '@yolren/contracts'
import type { ProviderId, ResultOf } from '../core/dev'
import { agentMark, providerMark, sourceAbout } from '../core/dev-agents'
import {
  beginInstall,
  beginUpdate,
  cancelInstall,
  clearInstall,
  installKey,
  installState,
  subscribeInstalls,
  updateKey,
  type DetectedAccountHome,
  type ProviderUpdate,
} from '../core/dev-agentset'
import type { Roster } from '../core/roster'
import { parseSourceId, sourceId } from '../core/sources'
import type { Connection, Emit, RosterStore } from '../core/types'
import { splitCommand } from '../mcp/service'
import { connectionOf, upsertOf } from './connections'
import { blankLabel } from './words'

type ProviderStatus = ResultOf<'providers.list'>['providers'][number]
type AcpAgent = ResultOf<'acp.agents'>['agents'][number]
type ServerConnection = ResultOf<'connections.list'>['connections'][number]
type Harness = ResultOf<'harnesses.list'>['harnesses'][number]

/** A model's key, as the server keeps hidden models and the picker keys them (the classic
    client's `modelChoiceKey`, the same as the window's `modelKey` in models.ts). */
export const modelKey = (agent: string, model: string) =>
  `${agent}:${encodeURIComponent(model || 'automatic')}`

const LONG_CONTEXT_SUFFIX = /\[1m\]$/
const SNAPSHOT_DATE_SUFFIX = /-\d{8}$/

/**
 * A hidden model's key with the model named as the classic client's `visibilityId` names it:
 * lower case, without a context (`[1m]`) or snapshot-date (`-20251001`) suffix. An agent can
 * list one model by either name from one launch to the next (a live answer's alias row, the
 * catalog's row when discovery is slow), so a model hidden under one name stays hidden under
 * the other. Null for a key that names no model.
 */
function sameModelKey(key: string): string | null {
  const at = key.lastIndexOf(':')
  if (at <= 0) return null
  let model: string
  try {
    model = decodeURIComponent(key.slice(at + 1))
  } catch {
    return null
  }
  const plain = model
    .toLowerCase()
    .replace(LONG_CONTEXT_SUFFIX, '')
    .replace(SNAPSHOT_DATE_SUFFIX, '')
  return modelKey(key.slice(0, at), plain)
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A provider the server runs on its own (the roster names it by its id). */
const isDirect = (status: ProviderStatus) =>
  status.source
    ? status.source.direct && !status.source.connection
    : status.id !== 'acp' && status.id !== 'api'

function markOf(provider: ProviderId): string {
  try {
    return providerMark(provider)
  } catch {
    return 'custom'
  }
}

/** A run as the window shows it, from the classic client's install store. */
function runOf(agent: string, kind: AgentRun['kind'], key: string): AgentRun | undefined {
  const state = installState(key)
  if (!state) return undefined
  const phase =
    state.phase === 'running'
      ? 'running'
      : state.phase === 'succeeded'
        ? 'done'
        : state.phase === 'canceled'
          ? 'stopped'
          : 'failed'
  return { agent, kind, phase, ...(state.lastLine ? { line: state.lastLine } : {}) }
}

/** A newer release, as the window shows it. */
function updateOf(update: ProviderUpdate): AgentUpdate {
  return {
    agent: update.provider,
    ...(update.currentVersion ? { current: update.currentVersion } : {}),
    ...(update.latestVersion ? { latest: update.latestVersion } : {}),
    canUpdate: update.canUpdate,
    url: update.updateUrl,
    ...(update.notesUrl ? { notes: update.notesUrl } : {}),
  }
}

/** How long a finished update still says so in its row. */
const DONE_MS = 8_000

function foundOf(found: DetectedAccountHome): FoundAccount {
  return {
    agent: found.provider,
    home: found.home,
    name: found.label,
    ...(found.lastUsed !== undefined ? { usedAt: found.lastUsed } : {}),
  }
}

/** Its command as one line to read, as it can be typed again. */
const lineOf = (harness: Harness) =>
  [harness.command, ...harness.args]
    .map((word) => (word === '' || /\s/.test(word) ? `"${word}"` : word))
    .join(' ')

const ownOf = (harness: Harness): OwnAgent => ({
  id: sourceId({ provider: harness.provider, agent: harness.id }),
  name: harness.displayName,
  command: lineOf(harness),
})

/** A new agent's id: its name made plain, and a few letters that keep it apart from any other. */
const ownId = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'agent'
  }-${crypto.randomUUID().slice(0, 6)}`

export type SetupService = {
  handle(message: AgentsSetupClientMessage): void
  /** The agents service's emit, with each `agents.state`'s models marked as hidden or not
      and given the service tiers they declare. */
  decorate(emit: Emit): Emit
  /** Reads the agents' install states again, so a tool installed by hand since stops reading as
      not installed in Add agents and the welcome sheet. */
  refresh(): void
  /** Looks for newer versions again; `refresh`: past what the server holds. */
  readUpdates(refresh: boolean): void
}

export const isSetupMessage = (message: { type: string }): message is AgentsSetupClientMessage =>
  SETUP_TYPES.has(message.type)
const SETUP_TYPES = new Set<string>([
  'agents.setup.watch',
  'agents.list',
  'agents.install',
  'agents.update',
  'agents.stopRun',
  'agents.checkUpdates',
  'agents.helpers',
  'agents.helperAccounts',
  'agents.helpersGoOn',
  'agents.replyFirst',
  'agents.hide',
  'agents.connection',
  'agents.dropConnection',
  'agents.addOwn',
  'agents.leaveOwn',
  'agents.dropOwn',
  'agents.rename',
  'agents.adopt',
] satisfies AgentsSetupClientMessage['type'][])

export function createSetupService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
  /** The chats, to begin no update that would take their agent's files away. */
  chats?: { working(provider: ProviderId): number; onWork(listener: () => void): () => void }
  /** For tests: how long a finished update still says so. */
  doneMs?: number
}): SetupService {
  const { connection, emit } = deps
  const roster = deps.roster as Partial<Roster> & RosterStore
  const ok = <T>(promise: Promise<T>, fallback: T) => promise.catch(() => fallback)

  let watching = false
  let known = false
  let statuses: readonly ProviderStatus[] = []
  let acpAgents: readonly AcpAgent[] = []
  let rosterKeys: readonly string[] | null = null
  let updates: readonly ProviderUpdate[] = []
  let helpers: boolean | undefined
  /** Absent on the server until set, which counts as `same` (its contract): off. */
  let helperAccounts: boolean | undefined
  /** Absent on the server until set, which counts as on. */
  let helpersGoOn: boolean | undefined
  /** Whether agents answer in a sentence or two before they work; absent: an older server. */
  let replyFirst: boolean | undefined
  let hidden = new Set<string>()
  /** The hidden keys by `sameModelKey`, so a model listed under another of its names is
      marked too. */
  let hiddenSame = new Set<string>()
  /** null: the server keeps no API connections. */
  let connections: readonly ServerConnection[] | null = null
  let found: readonly DetectedAccountHome[] = []
  let harnesses: readonly Harness[] = []
  /** Installs and updates started here, by agent. The install store knows a run from its terminal
      on; `before` is how one without a terminal stands: asked for, waiting, refused and why, or
      an update that is over. */
  type Run = {
    kind: AgentRun['kind']
    key: string
    /** The version an update brings. */
    version?: string | undefined
    before?: Pick<AgentRun, 'phase' | 'line'>
  }
  const runs = new Map<string, Run>()
  /** The last `agents.state` the agents service sent, to send again when hidden models
      change. */
  let lastState: Extract<HostMessage, { type: 'agents.state' }> | undefined
  let tell: Emit | undefined

  let queued = false
  const say = () => {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'agents.setup', setup: snapshot() })
    })
  }

  /** The provider the agents of the library, and the person's own, are run through; none: this
      build runs none. */
  const reaches = () => statuses.find((status) => status.id === 'acp')

  const described = (about: string | undefined) => (about ? { about } : {})
  /** What `agents.install` would run, to be read before it does, and what has to be here first. */
  const installOf = (setup: ProviderStatus['setup']) =>
    setup?.installCommand
      ? {
          canInstall: true,
          install: setup.installLine ?? setup.installCommand,
          ...(setup.installNeeds ? { needs: setup.installNeeds } : {}),
        }
      : {}

  function choices(): AgentChoice[] {
    const out: AgentChoice[] = []
    for (const status of statuses.filter(isDirect)) {
      out.push({
        id: status.id,
        name: status.displayName,
        logo: markOf(status.id),
        added: rosterKeys === null || rosterKeys.includes(status.id),
        installed: status.installed,
        ...installOf(status.setup),
        ...(status.setup?.installUrl ? { guide: status.setup.installUrl } : {}),
        ...described(sourceAbout(status.id)),
      })
    }
    const acp = reaches()
    if (acp)
      for (const agent of acpAgents) {
        const id = sourceId({ provider: acp.id, agent: agent.id })
        const added = rosterKeys?.includes(id) ?? false
        out.push({
          id,
          name: agent.name,
          logo: agentMark(agent.id),
          added,
          installed: agent.installed,
          through: acp.displayName,
          ...installOf(agent.setup),
          guide: agent.setup.installUrl,
          ...(agent.maker ? { maker: agent.maker } : {}),
          ...described(
            sourceAbout(acp.id, agent.id) ?? (agent.maker ? `By ${agent.maker}` : undefined),
          ),
          // None of these is listed from the start.
          ...(added ? { asked: true as const } : {}),
        })
      }
    return out
  }

  function snapshot(): AgentsSetup {
    const listed: AgentRun[] = []
    for (const [agent, run] of runs) {
      const version = run.version ? { version: run.version } : {}
      const shown = runOf(agent, run.kind, run.key)
      if (shown) listed.push({ ...shown, ...version })
      else if (run.before) {
        const chats = run.before.phase === 'waiting' ? heldBy(agent) : 0
        listed.push({
          agent,
          kind: run.kind,
          ...run.before,
          ...version,
          ...(chats > 0 ? { chats } : {}),
        })
      }
    }
    return {
      known,
      roster: choices(),
      runs: listed,
      updates: updates.filter((update) => update.updateAvailable).map(updateOf),
      ...(helpers !== undefined ? { helpers } : {}),
      ...(helperAccounts !== undefined ? { helperAccounts } : {}),
      ...(helpersGoOn !== undefined ? { helpersGoOn } : {}),
      ...(replyFirst !== undefined ? { replyFirst } : {}),
      connections: connections === null ? null : connections.map(connectionOf),
      found: found.map(foundOf),
      ...(reaches() ? { own: harnesses.map(ownOf) } : {}),
    }
  }

  async function readStatuses() {
    const [providers, agents, keys, own] = await Promise.all([
      connection.request('providers.list', {}).then((result) => result.providers),
      ok(
        connection.request('acp.agents', {}).then((result) => result.agents),
        acpAgents,
      ),
      ok(
        connection.request('providers.roster', {}).then((result) => result.keys),
        rosterKeys,
      ),
      ok(
        connection.request('harnesses.list', {}).then((result) => result.harnesses),
        harnesses,
      ),
    ])
    statuses = providers
    acpAgents = agents
    rosterKeys = keys
    harnesses = own
    known = true
    settleRuns()
    say()
  }

  async function readUpdates(refresh: boolean) {
    try {
      updates = (await connection.request('providers.updates', { refresh })).updates
    } catch {
      // Not answered: what was read stays.
    }
    say()
  }

  async function readConnections() {
    try {
      connections = (await connection.request('connections.list', {})).connections
    } catch {
      // An older or a trimmed server keeps none: the window offers none.
      connections = null
    }
    say()
  }

  async function readFound() {
    found = await ok(
      connection.request('accounts.detect', {}).then((result) => result.found),
      found,
    )
    say()
  }

  async function readHelpers() {
    try {
      const settings = await connection.request('subagents.settings', {})
      helpers = settings.otherProviders === true
      helperAccounts = settings.accounts === 'spread'
      helpersGoOn = settings.continueAfterRestart !== false
    } catch {
      helpers = undefined
      helperAccounts = undefined
      helpersGoOn = undefined
    }
    say()
  }

  async function readReplyFirst() {
    replyFirst = await ok(
      connection.request('agentNotes.settings', {}).then((result) => result.replyFirst),
      undefined,
    )
    say()
  }

  /** The kept list was read: until then `hidden` is only empty, not what the server keeps. */
  let hiddenKnown = false
  let hiddenRead: Promise<void> = Promise.resolve()

  function readHidden() {
    hiddenRead = connection.request('models.hidden', {}).then(
      ({ keys }) => {
        hiddenKnown = true
        setHidden(keys)
      },
      // An older server keeps none: every model shows.
      () => undefined,
    )
    return hiddenRead
  }

  /** Whether the kept list is known, read again when the last read of it failed. */
  async function knowHidden(): Promise<boolean> {
    if (hiddenKnown) return true
    const read = hiddenRead
    await read
    if (!hiddenKnown) await (hiddenRead === read ? readHidden() : hiddenRead)
    return hiddenKnown
  }

  function setHidden(keys: readonly string[]) {
    const next = new Set(keys)
    if (next.size === hidden.size && [...next].every((key) => hidden.has(key))) return
    hidden = next
    hiddenSame = new Set([...next].flatMap((key) => sameModelKey(key) ?? []))
    if (tell && lastState) tell({ ...lastState, agents: dress(lastState.agents) })
  }

  /** Ended runs: an install that ended well goes once the agent shows as installed; an
      update once its new version is read. */
  function settleRuns() {
    for (const [agent, run] of runs) {
      const state = installState(run.key)
      if (!state) {
        if (!run.before) runs.delete(agent)
        continue
      }
      if (state.phase !== 'succeeded') continue
      const installed =
        statuses.find((status) => status.id === agent)?.installed ??
        acpAgents.find((one) => sourceId({ provider: 'acp', agent: one.id }) === agent)?.installed
      const current =
        run.kind === 'update'
          ? !updates.some((update) => update.provider === agent && update.updateAvailable)
          : installed === true
      if (!current) continue
      if (run.kind === 'update') over(agent, run)
      else {
        clearInstall(run.key)
        runs.delete(agent)
      }
    }
  }

  /** An update that ended well says so in its place for a moment, then its row is as any other. */
  function over(agent: string, run: Run) {
    clearInstall(run.key)
    const said: Run = { ...run, before: { phase: 'done' } }
    runs.set(agent, said)
    setTimeout(() => {
      if (runs.get(agent) !== said) return
      runs.delete(agent)
      say()
    }, deps.doneMs ?? DONE_MS)
  }

  /** How many chats of an agent work now, whose files its update would take away; none where the
      new version is put beside the one they run. */
  function heldBy(agent: string): number {
    const provider = parseSourceId(agent)?.provider
    if (updates.find((update) => update.provider === provider)?.besideRunning) return 0
    return provider ? (deps.chats?.working(provider) ?? 0) : 0
  }

  /** Begins the first update that waits and may: they run one after another, since two would
      fight over the same package manager. */
  function next() {
    const waits = [...runs].filter(([, run]) => run.before?.phase === 'waiting')
    if (waits.length === 0) return
    const under = [...runs.values()].some(
      (run) => run.kind === 'update' && (installState(run.key) ?? run.before)?.phase === 'running',
    )
    const ready = under ? undefined : waits.find(([agent]) => heldBy(agent) === 0)
    if (ready) void begin(ready[0], ready[1])
  }

  /** A run that just ended: read what it changed. */
  const ended = new Set<string>()
  function follow() {
    for (const run of runs.values()) {
      const state = installState(run.key)
      if (!state || state.phase === 'running' || ended.has(run.key)) continue
      ended.add(run.key)
      if (state.phase === 'succeeded') {
        void Promise.all([
          run.kind === 'update' ? readUpdates(true) : undefined,
          roster.refresh?.(),
        ])
          .then(() => readStatuses())
          .finally(() => {
            // Its new version may not read as new here (another copy of the tool is the one in
            // use): it is over all the same.
            for (const [agent, one] of runs)
              if (one === run && run.kind === 'update') over(agent, run)
            next()
            say()
          })
          .catch(() => undefined)
      } else next()
    }
    say()
  }

  async function start(agent: string, kind: AgentRun['kind']) {
    const ref = parseSourceId(agent)
    if (!ref || ref.connectionId) return
    const target = { provider: ref.provider, ...(ref.agent ? { agent: ref.agent } : {}) }
    const key = kind === 'install' ? installKey(target) : updateKey(ref.provider)
    const under = runs.get(agent)?.before?.phase
    if (installState(key)?.phase === 'running' || under === 'running' || under === 'waiting') return
    clearInstall(key)
    const version = updates.find((update) => update.provider === ref.provider)?.latestVersion
    const run: Run = {
      kind,
      key,
      ...(kind === 'update' && version ? { version } : {}),
      before: { phase: 'waiting' },
    }
    // At the end again, also where an earlier run of it stood.
    runs.delete(agent)
    runs.set(agent, run)
    if (kind === 'install') await begin(agent, run)
    else next()
    say()
  }

  async function begin(agent: string, asked: Run) {
    const ref = parseSourceId(agent)
    if (!ref) return
    const { before: _asked, ...run } = asked
    ended.delete(run.key)
    runs.set(agent, { ...run, before: { phase: 'running' } })
    say()
    try {
      if (run.kind === 'install')
        await beginInstall(connection.transport, {
          provider: ref.provider,
          ...(ref.agent ? { agent: ref.agent } : {}),
        })
      else await beginUpdate(connection.transport, ref.provider)
      if (runs.get(agent)?.key === run.key) runs.set(agent, run)
    } catch (error) {
      // No terminal was opened, so the store knows of no run: said here, or the press did nothing.
      if (runs.get(agent)?.key === run.key)
        runs.set(agent, { ...run, before: { phase: 'failed', line: message(error) } })
      next()
    }
    follow()
  }

  async function stop(agent: string, forget: boolean) {
    const run = runs.get(agent)
    if (!run) return
    // Nothing of it began yet.
    if (run.before?.phase === 'waiting') {
      runs.delete(agent)
      say()
      return
    }
    // One still on its way to its terminal is stopped as soon as that opens.
    if ((installState(run.key) ?? run.before)?.phase === 'running')
      await cancelInstall(connection.transport, run.key).catch(() => undefined)
    if (forget) {
      clearInstall(run.key)
      runs.delete(agent)
    }
    say()
  }

  async function list(agent: string, on: boolean) {
    // Before a roster is saved, every provider shows: the first one keeps them.
    const keys =
      rosterKeys ??
      choices()
        .filter((one) => one.added)
        .map((one) => one.id)
    const next = on
      ? keys.includes(agent)
        ? keys
        : [...keys, agent]
      : keys.filter((key) => key !== agent)
    const before = rosterKeys
    rosterKeys = next
    say()
    try {
      await connection.request('providers.setRoster', { keys: [...next] })
    } catch {
      rosterKeys = before
      say()
    }
  }

  /** Adds that were given up while the agent was asked. */
  const leftOwn = new Set<string>()

  /** Adds an agent by its command. One that doesn't answer as an agent does isn't kept: it would
      stand in every list and fail in its first chat. */
  async function addOwn(id: string, name: string, command: string) {
    const [program, ...args] = splitCommand(command)
    const through = reaches()
    if (!through || !program) throw new Error('Type the command that starts the agent.')
    const harness: Harness = {
      id: ownId(name),
      displayName: name.trim(),
      provider: through.id as Harness['provider'],
      command: program,
      args,
    }
    leftOwn.delete(id)
    const { verification } = await connection.request('harnesses.verify', { harness })
    if (leftOwn.delete(id)) return
    if (verification.status === 'error')
      throw new Error(
        verification.checks.find((check) => check.status === 'failed')?.detail ??
          verification.summary,
      )
    await connection.request('harnesses.upsert', harness)
    await Promise.all([readStatuses(), roster.refresh?.()])
  }

  async function dropOwn(agent: string) {
    const harnessId = parseSourceId(agent)?.agent
    if (!harnessId || !harnesses.some((one) => ownOf(one).id === agent)) return
    await connection.request('harnesses.remove', { harnessId })
    await Promise.all([readStatuses(), roster.refresh?.()])
  }

  async function hide(keys: readonly string[], on: boolean) {
    // The server keeps the list it's sent whole: one made before its own was read would show
    // every model hidden before.
    if (!(await knowHidden())) return
    const next = new Set(hidden)
    for (const key of keys) {
      if (on) {
        next.add(key)
        continue
      }
      // Shown again under every name it was hidden by.
      const same = sameModelKey(key)
      for (const one of next)
        if (one === key || (same && sameModelKey(one) === same)) next.delete(one)
    }
    const before = [...hidden]
    setHidden([...next])
    try {
      await connection.request('models.setHidden', { keys: [...next].sort() })
    } catch {
      setHidden(before)
    }
  }

  async function done(id: string, run: () => Promise<unknown>) {
    try {
      await run()
      emit({ type: 'agents.done', id, ok: true })
    } catch (error) {
      emit({ type: 'agents.done', id, ok: false, error: message(error) })
    }
  }

  function handle(incoming: AgentsSetupClientMessage) {
    switch (incoming.type) {
      case 'agents.setup.watch':
        if (!watching) {
          watching = true
          void readStatuses().catch(() => undefined)
          void readUpdates(false)
          void readHelpers()
          void readReplyFirst()
          void readConnections()
          void readFound()
        }
        say()
        return
      case 'agents.list':
        void list(incoming.agent, incoming.on)
        return
      case 'agents.install':
      case 'agents.update':
        void start(incoming.agent, incoming.type === 'agents.install' ? 'install' : 'update')
        return
      case 'agents.stopRun':
        void stop(incoming.agent, incoming.forget === true)
        return
      case 'agents.checkUpdates':
        void readUpdates(true)
        return
      case 'agents.helpers': {
        const before = helpers
        helpers = incoming.on
        say()
        void connection
          .request('subagents.updateSettings', { otherProviders: incoming.on })
          .then((result) => {
            helpers = result.otherProviders === true
          })
          .catch(() => {
            helpers = before
          })
          .finally(say)
        return
      }
      case 'agents.helperAccounts': {
        const before = helperAccounts
        helperAccounts = incoming.on
        say()
        void connection
          .request('subagents.updateSettings', {
            // The contract wants it with every change: the current one goes along.
            otherProviders: helpers === true,
            accounts: incoming.on ? 'spread' : 'same',
          })
          .then((result) => {
            helpers = result.otherProviders === true
            helperAccounts = result.accounts === 'spread'
          })
          .catch(() => {
            helperAccounts = before
          })
          .finally(say)
        return
      }
      case 'agents.helpersGoOn': {
        const before = helpersGoOn
        helpersGoOn = incoming.on
        say()
        void connection
          .request('subagents.updateSettings', {
            otherProviders: helpers === true,
            continueAfterRestart: incoming.on,
          })
          .then((result) => {
            helpers = result.otherProviders === true
            helpersGoOn = result.continueAfterRestart !== false
          })
          .catch(() => {
            helpersGoOn = before
          })
          .finally(say)
        return
      }
      case 'agents.replyFirst': {
        const before = replyFirst
        replyFirst = incoming.on
        say()
        void connection
          .request('agentNotes.updateSettings', { replyFirst: incoming.on })
          .then((result) => {
            replyFirst = result.replyFirst
          })
          .catch(() => {
            replyFirst = before
          })
          .finally(say)
        return
      }
      case 'agents.hide':
        void hide(incoming.keys, incoming.hidden)
        return
      case 'agents.connection': {
        const { id, connection: made, key } = incoming
        void done(id, async () => {
          await connection.request('connections.upsert', upsertOf(made))
          if (key)
            await connection.request('connections.setCredential', {
              connectionId: made.id,
              apiKey: key,
            })
          await Promise.all([readConnections(), roster.refresh?.()])
        })
        return
      }
      case 'agents.dropConnection':
        void done(incoming.id, async () => {
          await connection.request('connections.remove', { connectionId: incoming.connection })
          await Promise.all([readConnections(), roster.refresh?.()])
        })
        return
      case 'agents.addOwn':
        void done(incoming.id, () => addOwn(incoming.id, incoming.name, incoming.command))
        return
      case 'agents.leaveOwn':
        leftOwn.add(incoming.id)
        return
      case 'agents.dropOwn':
        void done(incoming.id, () => dropOwn(incoming.agent))
        return
      case 'agents.rename': {
        const ref = parseSourceId(incoming.agent)
        if (!ref || ref.agent || ref.connectionId) return
        // Nothing typed takes the account back to the label it would have had (the server
        // needs one), which goes unshown, so it goes by its address again.
        const others = (roster.accounts?.(ref.provider) ?? []).filter(
          (account) => account.id !== incoming.account,
        )
        const label =
          incoming.name.trim() ||
          blankLabel(
            incoming.account,
            others.map((account) => account.label),
          )
        void done(incoming.id, async () => {
          await connection.request('accounts.rename', {
            provider: ref.provider,
            accountId: incoming.account,
            label,
          })
          await roster.refreshAccounts?.()
        })
        return
      }
      case 'agents.adopt': {
        const ref = parseSourceId(incoming.agent)
        if (!ref || ref.agent || ref.connectionId) return
        void done(incoming.id, async () => {
          await connection.request('accounts.create', {
            provider: ref.provider,
            label: incoming.name,
            home: { kind: 'existing', path: incoming.home },
          })
          await Promise.all([roster.refreshAccounts?.(), readFound()])
        })
        return
      }
    }
  }

  /** An agent's models with what the server says of each beyond the agents service. */
  function dress(agents: Agent[]): Agent[] {
    return agents.map((agent) => {
      if (!agent.models?.length) return agent
      const source = roster.source(agent.id)
      const listed = source?.models ?? []
      const windows = source?.capabilities?.context?.windows ?? []
      return {
        ...agent,
        models: agent.models.map((model) => {
          const own = listed.find((one) => one.id === model.id)
          const tiers: AgentTier[] = (own?.serviceTiers ?? []).map((tier) => ({
            id: tier.id,
            name: tier.name,
            ...(tier.description ? { description: tier.description } : {}),
          }))
          const key = modelKey(agent.id, model.id)
          const same = sameModelKey(key)
          const off = hidden.has(key) || (same !== null && hiddenSame.has(same))
          return {
            ...model,
            ...(off ? { hidden: true } : {}),
            ...(tiers.length ? { tiers } : {}),
            ...(windows.length === 1 ? { context: windows[0]! } : {}),
            ...(own?.defaultServiceTier ? { tier: own.defaultServiceTier } : {}),
          }
        }),
      }
    })
  }

  function decorate(inner: Emit): Emit {
    tell = inner
    return (outgoing: HostMessage) => {
      if (outgoing.type !== 'agents.state') return inner(outgoing)
      lastState = outgoing
      inner({ ...outgoing, agents: dress(outgoing.agents) })
    }
  }

  connection.on('agentNotes.settings', (settings) => {
    replyFirst = settings.replyFirst
    say()
  })
  connection.on('subagents.settings', (settings) => {
    helpers = settings.otherProviders === true
    helperAccounts = settings.accounts === 'spread'
    helpersGoOn = settings.continueAfterRestart !== false
    say()
  })
  connection.on('providers.roster', ({ keys }) => {
    rosterKeys = keys
    say()
  })
  connection.on('models.hidden', ({ keys }) => {
    hiddenKnown = true
    setHidden(keys)
  })
  connection.on('agentSettings.changed', () => {
    if (!watching) return
    void readStatuses().catch(() => undefined)
    void readUpdates(false)
    if (connections !== null) void readConnections()
  })
  connection.on('accounts.changed', () => {
    if (watching) void readFound()
  })
  connection.onResync(() => {
    void readHidden()
    if (watching) {
      void readStatuses().catch(() => undefined)
      void readHelpers()
      void readReplyFirst()
      void readConnections()
    }
  })
  subscribeInstalls(follow)
  // A chat ended its turn: what waited for it may begin, and a row says how many still work.
  deps.chats?.onWork(() => {
    if (![...runs.values()].some((run) => run.before?.phase === 'waiting')) return
    next()
    say()
  })
  void readHidden()

  const refresh = () => {
    if (watching) void readStatuses().catch(() => undefined)
  }

  return {
    handle,
    decorate,
    refresh,
    readUpdates: (fresh) => {
      if (watching) void readUpdates(fresh)
    },
  }
}
