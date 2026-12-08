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
import { createLease, message, providerOf, toolAgents } from './agents'

export type McpClientMessage = Extract<ClientMessage, { type: `agentMcp.${string}` }>

type Inventory = ResultOf<'mcp.list'>
type OAuthEnd = {
  provider: ProviderId
  projectPath: string
  serverId: string
  loginId: string
  success: boolean
  error: string | null
}
type SignIn = {
  agent: string
  cwd: string
  provider: ProviderId
  server: string
  state: 'waiting' | 'done' | 'failed'
  loginId?: string
  /** The end, when it came before the answer that names the sign-in. */
  early?: OAuthEnd
  error?: string
}

const keyOf = (agent: string, cwd: string) => `${agent}\0${cwd}`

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
  if (caps.startOAuth && oauth && (waits || server.enabled)) can.signIn = true
  if (caps.signOut && oauth && !waits) can.signOut = true
  if (caps.reconnect && server.enabled && !waits) can.reconnect = true
  if (
    inherited ? caps.removeInherited && server.removable !== false : caps.remove && server.enabled
  )
    can.remove = true
  if (caps.remove && inherited && hide && server.enabled) can.turnOff = true
  if (caps.remove && !server.enabled && (server.scope === 'project' || (inherited && hide)))
    can.turnOn = true
  const detail = detailOf(server.transport)
  return {
    id: server.id,
    name: server.displayName ?? server.id,
    from: inherited ? 'agent' : 'tastecode',
    on: server.enabled,
    state: !server.enabled ? 'stopped' : (server.startup?.state ?? 'unknown'),
    ...(server.enabled && server.startup?.state === 'failed'
      ? { error: server.startup.message }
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

export function createMcpService(deps: {
  connection: Connection
  roster: RosterStore
  emit: Emit
}): { handle(message: McpClientMessage): void } {
  const { connection, roster, emit } = deps
  const lease = createLease(connection, 'mcp')
  /** The last list read for each agent and folder. */
  const lists = new Map<string, Inventory>()
  let watching = false
  /** What the window asked for; `agent` may be one there isn't (yet). */
  let asked = { agent: '', cwd: '' }
  /** What's shown: the agent asked for if it's there, else the first. */
  let shown = { agent: '', cwd: '' }
  let loading = false
  let error: string | undefined
  /** Bumped by every read and every change of what's shown: an answer for an older one is
      dropped. */
  let generation = 0
  let signIn: SignIn | undefined
  let queued = false

  const stateOf = (): AgentMcpState => {
    const list = lists.get(keyOf(shown.agent, shown.cwd))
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
      ...(signIn && signIn.agent === shown.agent && signIn.cwd === shown.cwd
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
    const { agent, cwd } = shown
    const provider = providerOf(roster, agent)
    const mine = ++generation
    if (!provider || !cwd) {
      loading = false
      lease.hold(undefined)
      return say()
    }
    loading = true
    lease.hold({ provider, projectPath: cwd })
    say()
    connection.request('mcp.list', { provider, projectPath: cwd }).then(
      (list) => {
        if (mine !== generation) return
        lists.set(keyOf(agent, cwd), list)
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
    const agents = toolAgents(roster)
    const agent = agents.some((one) => one.id === asked.agent) ? asked.agent : (agents[0]?.id ?? '')
    const changed = agent !== shown.agent || asked.cwd !== shown.cwd
    if (changed) {
      shown = { agent, cwd: asked.cwd }
      error = undefined
    }
    if (changed || force) read()
    else say()
  }

  const isShown = (provider: ProviderId, projectPath: string) =>
    watching && providerOf(roster, shown.agent) === provider && shown.cwd === projectPath

  const end = (result: OAuthEnd) => {
    if (!signIn) return
    signIn = {
      ...signIn,
      state: result.success ? 'done' : 'failed',
      ...(result.error ? { error: result.error } : {}),
    }
    delete signIn.early
    if (result.success && isShown(result.provider, result.projectPath)) read()
    else say()
  }

  connection.on('mcp.changed', ({ provider, projectPath }) => {
    if (isShown(provider, projectPath)) read()
  })
  connection.on('mcp.oauth', (result) => {
    const pending = signIn?.state === 'waiting' ? signIn : undefined
    if (
      pending &&
      pending.provider === result.provider &&
      pending.cwd === result.projectPath &&
      pending.server === result.serverId
    ) {
      if (pending.loginId === undefined) {
        pending.early = result
        return
      }
      if (pending.loginId === result.loginId) return end(result)
    }
    // Someone else's sign-in (another window's): only a list to read again.
    if (result.success && isShown(result.provider, result.projectPath)) read()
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

  /** Reads the list again if it's the one shown. */
  const reread = (provider: ProviderId, cwd: string) => {
    if (isShown(provider, cwd)) read()
  }

  /**
   * A change to TasteCode's own list for an agent: made, then reloaded into the project's
   * running chats where the agent can (else new and resumed chats get it).
   */
  const change = async (
    id: string,
    provider: ProviderId,
    agent: string,
    cwd: string,
    run: () => Promise<unknown>,
  ) => {
    try {
      await run()
    } catch (failure) {
      return fail(id, failure)
    }
    let applies: 'running' | 'new' = 'new'
    if (lists.get(keyOf(agent, cwd))?.capabilities.reload) {
      try {
        await connection.request('mcp.reload', { provider, projectPath: cwd })
        applies = 'running'
      } catch {
        // Made, not reloaded: the next chats get it.
      }
    }
    reread(provider, cwd)
    done(id, { applies })
  }

  /** A server's own action, which the agent applies itself. */
  const act = async (
    id: string,
    provider: ProviderId,
    cwd: string,
    run: () => Promise<unknown>,
  ) => {
    try {
      await run()
    } catch (failure) {
      return fail(id, failure)
    }
    reread(provider, cwd)
    done(id, {})
  }

  const startSignIn = async (
    id: string,
    provider: ProviderId,
    agent: string,
    cwd: string,
    server: string,
  ) => {
    if (signIn?.state === 'waiting')
      return emit({
        type: 'agentMcp.done',
        id,
        ok: false,
        error: 'Another sign-in is under way.',
      })
    const mine: SignIn = { agent, cwd, provider, server, state: 'waiting' }
    signIn = mine
    say()
    try {
      const { loginId, authUrl } = await connection.request('mcp.startOAuth', {
        provider,
        projectPath: cwd,
        serverId: server,
      })
      if (signIn !== mine) return done(id, {})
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

  const cancelSignIn = (id: string, provider: ProviderId, cwd: string, server: string) => {
    const pending = signIn
    if (pending?.state === 'waiting' && pending.server === server && pending.cwd === cwd) {
      signIn = undefined
      say()
      if (pending.loginId)
        void connection
          .request('mcp.cancelOAuth', {
            provider,
            projectPath: cwd,
            serverId: server,
            loginId: pending.loginId,
          })
          .catch(() => {})
    }
    done(id, {})
  }

  return {
    handle(message) {
      switch (message.type) {
        case 'agentMcp.watch':
          watching = true
          asked = { agent: message.agent ?? '', cwd: message.cwd }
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
          const place = { provider, projectPath: cwd }
          if (message.type === 'agentMcp.add') {
            const target = message.target.trim()
            const words = message.kind === 'stdio' ? splitCommand(target) : []
            const transport: McpTransport =
              message.kind === 'http'
                ? { type: 'http', url: target }
                : {
                    type: 'stdio',
                    command: words[0] ?? '',
                    ...(words.length > 1 ? { args: words.slice(1) } : {}),
                  }
            const server: McpServerConfig = { id: message.name.trim(), enabled: true, transport }
            return void change(id, provider, agent, cwd, () =>
              connection.request('mcp.add', { ...place, server }),
            )
          }
          const serverId = message.server
          switch (message.action) {
            case 'turnOff':
              return void change(id, provider, agent, cwd, () =>
                connection.request('mcp.add', {
                  ...place,
                  server: { id: serverId, enabled: false },
                }),
              )
            case 'turnOn':
              return void change(id, provider, agent, cwd, () =>
                connection.request('mcp.remove', { ...place, serverId }),
              )
            case 'remove': {
              const list = lists.get(keyOf(agent, cwd))
              const inherited = list?.servers.find((one) => one.id === serverId)?.scope === 'global'
              if (!inherited)
                return void change(id, provider, agent, cwd, () =>
                  connection.request('mcp.remove', { ...place, serverId }),
                )
              // From the agent's own settings: it applies the change itself.
              return void (async () => {
                try {
                  await connection.request('mcp.removeInherited', { ...place, serverId })
                } catch (failure) {
                  return fail(id, failure)
                }
                reread(provider, cwd)
                done(id, { applies: list?.capabilities.reload ? 'running' : 'new' })
              })()
            }
            case 'signOut':
              return void act(id, provider, cwd, () =>
                connection.request('mcp.signOut', { ...place, serverId }),
              )
            case 'reconnect':
              return void act(id, provider, cwd, () =>
                connection.request('mcp.reconnect', { ...place, serverId }),
              )
            case 'signIn':
              return void startSignIn(id, provider, agent, cwd, serverId)
            case 'cancelSignIn':
              return cancelSignIn(id, provider, cwd, serverId)
          }
        }
      }
    },
  }
}
