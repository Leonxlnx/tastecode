/**
 * The window's `agentMcp.*` messages (Settings › Connections, under the host's own Claude
 * Code list), answered from TasteCode's server: one agent's MCP servers for one folder, the
 * ones TasteCode adds for it and the ones it loads from its own settings, kept live by the
 * server's `mcp.changed` and `mcp.oauth` pushes and told to the window whole
 * (`agentMcp.state`) on every change. Adding a server, turning one off or on here, removing,
 * signing in (the server's OAuth: its page opens in the browser), signing out and
 * reconnecting are answered one by one (`agentMcp.done`).
 *
 * It behaves as the classic client's Settings › MCP servers did (apps/web `McpSettings.tsx`):
 * what each server offers follows the agent's declared capabilities; a change the agent can
 * reload reaches running chats once they finish what they're on; a sign-in's end can arrive
 * before the answer that started it; a slow answer for another agent or folder never lands
 * on the one shown; switching back shows the last list at once and reads it again behind it.
 */
import type {
  AgentMcpServer,
  AgentMcpServerCan,
  AgentMcpState,
  ClientMessage,
} from '@yolren/contracts'
import type { ProviderId, ResultOf } from '../core/dev'
import type { McpCapabilities, McpServer, McpServerConfig, McpTransport } from '../core/dev-mcp'
import type { Connection, Emit, RosterStore } from '../core/types'
import { DEFAULT_ACCOUNT_ID } from '../core/dev-agents'
import { addressIn, failedWords, idFor } from './words'
import {
  accountField,
  accountOf,
  createLease,
  message,
  ownAccount,
  providerOf,
  pushedFor,
  toolAgentFor,
  toolAgents,
} from './agents'

export type McpClientMessage = Extract<ClientMessage, { type: `agentMcp.${string}` }>

type Inventory = ResultOf<'mcp.list'>
type OAuthEnd = {
  provider: ProviderId
  projectPath: string
  serverId: string
  loginId: string
  success: boolean
  error: string | null
  accountId?: string
}
type SignIn = {
  agent: string
  cwd: string
  provider: ProviderId
  /** The account it signs in as; undefined: the default one. */
  account: string | undefined
  server: string
  state: 'waiting' | 'done' | 'failed'
  loginId?: string
  /** The end, when it came before the answer that names the sign-in. */
  early?: OAuthEnd
  error?: string
}

const keyOf = (agent: string, cwd: string, account: string | undefined) =>
  `${agent}\0${cwd}\0${account ?? ''}`

/** Whether a server from the agent's own settings can be turned off here. Absent means the
    rule from before the capability was declared. */
const canHide = (caps: McpCapabilities) => caps.hideInherited ?? (caps.add && caps.inventory)

/** A command line in words: spaces part them, quotes keep them together (no escapes, so a
    Windows path keeps its backslashes). */
export function splitCommand(line: string): string[] {
  const words: string[] = []
  let word = ''
  let started = false
  let quote = ''
  for (const char of line.trim()) {
    if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) words.push(word)
      word = ''
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

/** What a server runs or calls, cut to the command's name or the address's host. */
function detailOf(transport: McpTransport | undefined): string | undefined {
  if (!transport) return undefined
  if (transport.type === 'stdio') return transport.command.split(/[\\/]/).pop() || undefined
  try {
    return new URL(transport.url).host || undefined
  } catch {
    return undefined
  }
}

export function serverOf(server: McpServer, caps: McpCapabilities): AgentMcpServer {
  const inherited = server.scope === 'global'
  const auth = server.auth
  const method = auth && 'method' in auth ? auth.method : undefined
  // `oauth: false`: a sign-in only the agent's own place can start.
  const oauth = server.oauth !== false && (server.oauth === true || method === 'oauth')
  const waits = auth?.status === 'sign_in_required'
  const hide = canHide(caps)
  const can: AgentMcpServerCan = {}
  // One added here keeps what it runs while it is off; one of the agent's own is only hidden.
  const kept = server.added === true
  if (caps.startOAuth && oauth && (waits || server.enabled)) can.signIn = true
  if (caps.signOut && oauth && !waits) can.signOut = true
  if (caps.reconnect && server.enabled && !waits) can.reconnect = true
  if (
    inherited
      ? caps.removeInherited && server.removable !== false
      : caps.remove && (server.enabled || kept)
  )
    can.remove = true
  if (server.enabled && (inherited ? caps.remove && hide : caps.update && kept)) can.turnOff = true
  if (caps.remove && !server.enabled && (server.scope === 'project' || (inherited && hide)))
    can.turnOn = true
  const detail = detailOf(server.transport)
  const failed = server.startup?.state === 'failed' ? server.startup.message : undefined
  // One of the agent's own turned off here is kept as a project entry, but the server says
  // where it comes from: it is the agent's, not one added here ("Added here" said so).
  const agents = inherited || (!server.enabled && server.origin !== undefined)
  return {
    id: server.id,
    name: server.displayName ?? server.id,
    from: agents ? 'agent' : 'tastecode',
    ...(agents && server.origin ? { origin: server.origin } : {}),
    on: server.enabled,
    state: !server.enabled ? 'stopped' : (server.startup?.state ?? 'unknown'),
    ...(server.enabled && failed !== undefined
      ? { error: failedWords(failed, server.transport, detail) }
      : {}),
    ...(server.transport ? { kind: server.transport.type } : {}),
    ...(detail ? { detail } : {}),
    ...(server.description ? { description: server.description } : {}),
    ...(waits
      ? { auth: 'needed' as const }
      : auth?.status === 'authenticated'
        ? { auth: 'done' as const }
        : {}),
    ...(waits && !can.signIn ? { signInElsewhere: true } : {}),
    tools: server.tools.map((tool) => ({
      name: tool.title ?? tool.name,
      ...(tool.description ? { description: tool.description } : {}),
    })),
    resources: server.resources.length,
    templates: server.resourceTemplates.length,
    can,
  }
}

/** Whose sign-in began, or ended without one: the chat box lists the same servers
    (engine/resources/service.ts). */
export type SignInNews = {
  provider: ProviderId
  cwd: string
  account: string | undefined
  server: string
  failed: boolean
}

export function createMcpService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
  onSignIn?: (news: SignInNews) => void
}): { handle(message: McpClientMessage): void } {
  const { connection, roster, emit, onSignIn } = deps
  const lease = createLease(connection, 'mcp')
  /** The last list read for each agent, folder and account. */
  const lists = new Map<string, Inventory>()
  let watching = false
  /** What the window asked for; `agent` may be one there isn't (yet). */
  let asked: { agent: string; cwd: string; account?: string | undefined } = { agent: '', cwd: '' }
  /** What's shown: the agent asked for if it's there, else the first; the account asked for,
      else the one its new chats start on (undefined: its default one). */
  let shown: { agent: string; cwd: string; account: string | undefined } = {
    agent: '',
    cwd: '',
    account: undefined,
  }
  let loading = false
  let error: string | undefined
  /** Bumped by every read and every change of what's shown: an answer for an older one is
      dropped. */
  let generation = 0
  let signIn: SignIn | undefined
  let queued = false

  const stateOf = (): AgentMcpState => {
    const list = lists.get(keyOf(shown.agent, shown.cwd, shown.account))
    const caps = list?.capabilities
    const servers = list
      ? [
          ...list.servers.filter((server) => server.scope !== 'global'),
          ...list.servers.filter((server) => server.scope === 'global'),
        ].map((server) => serverOf(server, list.capabilities))
      : []
    return {
      agents: toolAgents(roster),
      agentsKnown: roster.known,
      agent: shown.agent,
      cwd: shown.cwd,
      ...(shown.account ? { account: shown.account } : {}),
      known: list !== undefined,
      loading,
      checking: Boolean(list?.loading),
      listed: caps?.inventory ?? false,
      can: {
        add: caps?.add ?? false,
        turnOffByName: caps ? canHide(caps) && caps.remove : false,
        cancelSignIn: caps?.cancelOAuth ?? false,
      },
      servers,
      ...(error !== undefined ? { error } : {}),
      ...(signIn &&
      signIn.agent === shown.agent &&
      signIn.cwd === shown.cwd &&
      signIn.account === shown.account
        ? {
            signIn: {
              server: signIn.server,
              state: signIn.state,
              ...(signIn.error ? { error: signIn.error } : {}),
            },
          }
        : {}),
    }
  }

  /** Tells the window, once for however many changes came together. */
  const say = () => {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (watching) emit({ type: 'agentMcp.state', mcp: stateOf() })
    })
  }

  const read = () => {
    const { agent, cwd, account } = shown
    const provider = providerOf(roster, agent)
    const mine = ++generation
    if (!provider || !cwd) {
      loading = false
      lease.hold(undefined)
      return say()
    }
    loading = true
    lease.hold({ provider, projectPath: cwd, ...accountField(account) })
    say()
    connection.request('mcp.list', { provider, projectPath: cwd, ...accountField(account) }).then(
      (list) => {
        if (mine !== generation) return
        lists.set(keyOf(agent, cwd, account), list)
        loading = false
        error = undefined
        say()
      },
      (failure: unknown) => {
        if (mine !== generation) return
        loading = false
        error = message(failure)
        say()
      },
    )
  }

  /** Settles what's shown from what was asked and the agents there are; reads on a change. */
  const settle = (force = false) => {
    const agent = toolAgentFor(roster, toolAgents(roster), asked.agent)
    const account = accountOf(roster, providerOf(roster, agent), asked.account)
    const changed = agent !== shown.agent || asked.cwd !== shown.cwd || account !== shown.account
    if (changed) {
      shown = { agent, cwd: asked.cwd, account }
      error = undefined
    }
    if (changed || force) read()
    else say()
  }

  /** Whether a list is the one shown; `pushed` as a change push names its account (none: any). */
  const isShown = (provider: ProviderId, projectPath: string, pushed: string | undefined) =>
    watching &&
    providerOf(roster, shown.agent) === provider &&
    shown.cwd === projectPath &&
    pushedFor(pushed, shown.account)

  /** Whether a list is the one shown, for exactly this account (undefined: the default one). */
  const showsAccount = (provider: ProviderId, projectPath: string, account: string | undefined) =>
    isShown(provider, projectPath, account ?? DEFAULT_ACCOUNT_ID)

  const tellSignIn = ({ provider, cwd, account, server, state }: SignIn) =>
    onSignIn?.({ provider, cwd, account, server, failed: state === 'failed' })

  const end = (result: OAuthEnd) => {
    if (!signIn) return
    signIn = {
      ...signIn,
      state: result.success ? 'done' : 'failed',
      ...(result.error ? { error: result.error } : {}),
    }
    delete signIn.early
    tellSignIn(signIn)
    if (result.success && showsAccount(result.provider, result.projectPath, signIn.account)) read()
    else say()
  }

  connection.on('mcp.changed', ({ provider, projectPath, accountId }) => {
    if (isShown(provider, projectPath, accountId)) read()
  })
  connection.on('mcp.oauth', (result) => {
    const pending = signIn?.state === 'waiting' ? signIn : undefined
    // A sign-in's end names its account; none: the default one.
    const account = ownAccount(result.accountId)
    if (
      pending &&
      pending.provider === result.provider &&
      pending.cwd === result.projectPath &&
      pending.server === result.serverId &&
      pending.account === account
    ) {
      if (pending.loginId === undefined) {
        pending.early = result
        return
      }
      if (pending.loginId === result.loginId) return end(result)
    }
    // Someone else's sign-in (another window's): only a list to read again.
    if (result.success && showsAccount(result.provider, result.projectPath, account)) read()
  })
  connection.onResync(() => {
    if (watching) read()
  })
  roster.subscribe(() => {
    if (watching) settle()
  })

  const done = (id: string, answer: { applies?: 'running' | 'new'; url?: string }) =>
    emit({ type: 'agentMcp.done', id, ok: true, ...answer })
  const fail = (id: string, failure: unknown) =>
    emit({ type: 'agentMcp.done', id, ok: false, error: message(failure) })

  /** The agent, folder and account an action is for. */
  type Place = { provider: ProviderId; agent: string; cwd: string; account: string | undefined }

  /**
   * A change to TasteCode's own list for an agent: made, then reloaded into the project's
   * running chats where the agent can (else new and resumed chats get it). Every account's
   * chats load that list, so whichever is shown is read again.
   */
  const change = async (id: string, place: Place, run: () => Promise<unknown>) => {
    const { provider, agent, cwd, account } = place
    try {
      await run()
    } catch (failure) {
      return fail(id, failure)
    }
    let applies: 'running' | 'new' = 'new'
    if (lists.get(keyOf(agent, cwd, account))?.capabilities.reload) {
      try {
        await connection.request('mcp.reload', { provider, projectPath: cwd })
        applies = 'running'
      } catch {
        // Made, not reloaded: the next chats get it.
      }
    }
    if (isShown(provider, cwd, undefined)) read()
    done(id, { applies })
  }

  /** A server added here, with what it runs; undefined for one of the agent's own. The chat box
      asks for one without its list ever shown here. */
  const ownServer = async ({ provider, agent, cwd, account }: Place, serverId: string) => {
    const { servers } =
      lists.get(keyOf(agent, cwd, account)) ??
      (await connection.request('mcp.list', {
        provider,
        projectPath: cwd,
        ...accountField(account),
      }))
    const found = servers.find((one) => one.id === serverId && one.added)
    if (!found?.transport) return undefined
    return {
      id: serverId,
      ...(found.displayName ? { displayName: found.displayName } : {}),
      transport: found.transport,
    }
  }

  /** A server's own action, which the agent applies itself, as one of its accounts. */
  const act = async (id: string, place: Place, run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (failure) {
      return fail(id, failure)
    }
    if (showsAccount(place.provider, place.cwd, place.account)) read()
    done(id, {})
  }

  const startSignIn = async (id: string, place: Place, server: string) => {
    const { provider, agent, cwd, account } = place
    if (signIn?.state === 'waiting')
      return emit({
        type: 'agentMcp.done',
        id,
        ok: false,
        error: 'Another sign-in is under way.',
      })
    const mine: SignIn = { agent, cwd, provider, account, server, state: 'waiting' }
    signIn = mine
    tellSignIn(mine)
    say()
    try {
      const { loginId, authUrl } = await connection.request('mcp.startOAuth', {
        provider,
        projectPath: cwd,
        serverId: server,
        ...accountField(account),
      })
      // Cancelled before it had a login to cancel.
      if (signIn !== mine) {
        endSignIn(mine, loginId)
        return done(id, {})
      }
      mine.loginId = loginId
      const early = mine.early
      if (early?.loginId === loginId) {
        end(early)
        return done(id, {})
      }
      delete mine.early
      done(id, { url: authUrl })
    } catch (failure) {
      if (signIn === mine) {
        signIn = undefined
        say()
      }
      fail(id, failure)
    }
  }

  /** Ends a sign-in in the agent, too, and reads the list again: the server may be signed out
      now, for an agent can drop the sign-in it had to start this one. */
  const endSignIn = ({ provider, cwd, server, account }: SignIn, loginId: string) => {
    void connection
      .request('mcp.cancelOAuth', { provider, projectPath: cwd, serverId: server, loginId })
      .catch(() => {})
      .then(() => {
        if (showsAccount(provider, cwd, account)) read()
      })
  }

  const cancelSignIn = (id: string, cwd: string, server: string) => {
    const pending = signIn
    if (pending?.state === 'waiting' && pending.server === server && pending.cwd === cwd) {
      signIn = undefined
      say()
      if (pending.loginId) endSignIn(pending, pending.loginId)
    }
    done(id, {})
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'agentMcp.watch':
          watching = true
          asked = { agent: message.agent ?? '', cwd: message.cwd, account: message.account }
          // The list from last time shows at once; the read replaces it.
          return settle(true)
        case 'agentMcp.unwatch':
          watching = false
          ++generation
          loading = false
          lease.hold(undefined)
          return
        case 'agentMcp.refresh':
          if (watching) read()
          return
        case 'agentMcp.add':
        case 'agentMcp.do': {
          const { id, agent, cwd } = message
          const provider = providerOf(roster, agent)
          if (!provider || !cwd)
            return emit({
              type: 'agentMcp.done',
              id,
              ok: false,
              error: 'There’s no such agent here.',
            })
          // TasteCode's own servers are the project's; the agent's own are one account's.
          const project = { provider, projectPath: cwd }
          const account = accountOf(
            roster,
            provider,
            message.type === 'agentMcp.do' ? message.account : undefined,
          )
          const own = { ...project, ...accountField(account) }
          const where: Place = { provider, agent, cwd, account }
          if (message.type === 'agentMcp.add') {
            const target = message.target.trim()
            const address = addressIn(target)
            const words = address ? [] : splitCommand(target)
            const transport: McpTransport = address
              ? { type: 'http', url: address }
              : {
                  type: 'stdio',
                  command: words[0] ?? '',
                  ...(words.length > 1 ? { args: words.slice(1) } : {}),
                }
            const name = message.name.trim()
            const serverId = idFor(name)
            const server: McpServerConfig = {
              id: serverId,
              enabled: true,
              ...(serverId === name ? {} : { displayName: name }),
              transport,
            }
            return void change(id, where, () =>
              connection.request('mcp.add', { ...project, server }),
            )
          }
          const serverId = message.server
          switch (message.action) {
            case 'turnOff':
            case 'turnOn': {
              const enabled = message.action === 'turnOn'
              return void change(id, where, async () => {
                const kept = await ownServer(where, serverId)
                if (kept)
                  return connection.request('mcp.update', {
                    ...project,
                    server: { ...kept, enabled },
                  })
                // One of the agent's own: hidden here by its name, and no more.
                return enabled
                  ? connection.request('mcp.remove', { ...project, serverId })
                  : connection.request('mcp.add', { ...project, server: { id: serverId, enabled } })
              })
            }
            case 'remove': {
              const list = lists.get(keyOf(agent, cwd, account))
              const inherited = list?.servers.find((one) => one.id === serverId)?.scope === 'global'
              if (!inherited)
                return void change(id, where, () =>
                  connection.request('mcp.remove', { ...project, serverId }),
                )
              // From the agent's own settings: it applies the change itself.
              return void (async () => {
                try {
                  await connection.request('mcp.removeInherited', { ...own, serverId })
                } catch (failure) {
                  return fail(id, failure)
                }
                if (showsAccount(provider, cwd, account)) read()
                done(id, { applies: list?.capabilities.reload ? 'running' : 'new' })
              })()
            }
            case 'signOut':
              return void act(id, where, () =>
                connection.request('mcp.signOut', { ...own, serverId }),
              )
            case 'reconnect':
              return void act(id, where, () =>
                connection.request('mcp.reconnect', { ...own, serverId }),
              )
            case 'signIn':
              return void startSignIn(id, where, serverId)
            case 'cancelSignIn':
              return cancelSignIn(id, cwd, serverId)
          }
        }
      }
    },
  }
}
