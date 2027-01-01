/**
 * The skills and MCP servers an agent has for a folder, which the chat box lists under `$`
 * (`resources.read`, answered by `resources.list`), read from TasteCode's server
 * (`skills.list`, `mcp.list`) and read again unasked when the agent says they changed
 * (`skills.changed`, `mcp.changed`), when a sign-in to one of its servers ended, or after a
 * lost connection.
 *
 * A skill goes into a message as `$name` and a server as `@id` (features/composer/tokens.ts);
 * one that's switched off, needs a sign-in or didn't start is listed with why and, where there
 * is one, the step that helps; a failed read keeps the last list. The window's message may name no agent (the
 * folder's newest chat's, else a new chat's), as `chat.commands` does, and no account (the
 * one the agent's new chats start on): an agent's own skills and servers live in one of its
 * accounts' folders, so a chat lists its own account's, not the default one's. An ACP agent or
 * a custom harness has no list of its own on the server, but its chats start with the skills
 * that come with the app, as every agent's do, and with the servers added in TasteCode for the
 * provider it runs on: it lists those, read from that provider. An API connection lists neither.
 */
import type { ClientMessage, ResourceItem, ResourceKind, ResourceList } from '@yolren/contracts'
import type { ProviderId, ResultOf } from '../core/dev'
import { parseSourceId, sourceId } from '../core/sources'
import { accountField, accountOf, pushedFor } from '../mcp/agents'
import { serverOf, type SignInNews } from '../mcp/service'
import { NOT_SIGNED_IN, HAS_FAILED, IS_OFF, SIGN_IN_FAILED } from '../mcp/words'
import { isIncluded } from '../skills/service'
import { tokenFor } from '../../features/composer/tokens'
import type {
  Connection,
  Emit,
  ProjectsStore,
  RosterStore,
  SessionEntry,
  SourceId,
} from '../core/types'

export type ResourcesClientMessage = Extract<ClientMessage, { type: 'resources.read' }>

type Skill = ResultOf<'skills.list'>['skills'][number]
type Server = ResultOf<'mcp.list'>['servers'][number]
type Capabilities = ResultOf<'mcp.list'>['capabilities']

/* ---------- Words ---------- */

const SCOPES: Record<Skill['scope'], string> = {
  project: 'Project',
  user: 'Personal',
  system: 'System',
  admin: 'Admin',
}
const tools = (count: number) =>
  count === 0 ? 'No tools listed' : count === 1 ? '1 tool' : `${count} tools`

/* ---------- Mapping ---------- */

export function skillItem(skill: Skill): ResourceItem {
  const off = !skill.enabled ? IS_OFF : skill.dependencyErrors[0]?.message
  return {
    id: skill.id,
    name: skill.displayName ?? skill.name,
    token: tokenFor('$', skill.name),
    description: skill.description.trim(),
    scope: SCOPES[skill.scope],
    ...(off ? { off } : {}),
  }
}

export function serverItem(server: Server, caps: Capabilities): ResourceItem {
  const { can, detail, kind, name } = serverOf(server, caps)
  const waits = server.auth?.status === 'sign_in_required'
  const failed = server.startup?.state === 'failed' ? server.startup.message : undefined
  const off = !server.enabled ? IS_OFF : waits ? NOT_SIGNED_IN : failed ? HAS_FAILED : undefined
  const fix =
    !server.enabled && can.turnOn
      ? 'turnOn'
      : server.enabled && waits && can.signIn
        ? 'signIn'
        : server.enabled && !waits && failed && can.reconnect
          ? 'reconnect'
          : undefined
  return {
    id: server.id,
    name,
    token: tokenFor('@', server.id),
    description:
      (server.enabled && !waits && failed) ||
      server.description?.trim() ||
      (off ? '' : tools(server.tools.length)),
    scope: server.scope === 'project' ? 'Project' : 'Personal',
    ...(off ? { off } : {}),
    ...(fix ? { fix } : {}),
    // A command's first word is no address, and would hide the mark its name is known by.
    ...(kind === 'http' && detail ? { address: detail } : {}),
    // The tools of one that can't be used now can't be either.
    ...(off || server.tools.length === 0
      ? {}
      : {
          tools: server.tools.map((tool) => ({
            name: tool.title ?? tool.name,
            token: tokenFor('@', `${server.id}:${tool.name}`),
            description: tool.description?.trim() ?? '',
          })),
        }),
  }
}

/* ---------- The service ---------- */

/** A list asked for, and what it was last read as. */
type Asked = {
  cwd: string
  agent: string
  /** The account as the window named it ('': none). */
  named: string
  kind: ResourceKind
  /** The provider it was read from; none for an agent the server has no lists for. */
  provider?: ProviderId
  /** The provider's account it was read as; undefined: the default one. */
  account?: string | undefined
  /** An agent of the provider's: only the skills that come with the app and the servers added
      here are its. */
  included?: boolean
  items: ResourceItem[]
  /** Reads under way, so only the newest one's answer counts. */
  read: number
}

const keyOf = (kind: ResourceKind, agent: string, cwd: string, account: string) =>
  `${kind}\u0000${agent}\u0000${cwd}\u0000${account}`

export function createResourcesService(deps: {
  connection: Connection
  projects: ProjectsStore
  roster: RosterStore
  emit: Emit
}): { handle(message: ResourcesClientMessage): void; signIn(news: SignInNews): void } {
  const { connection, projects, roster, emit } = deps
  const asked = new Map<string, Asked>()
  /** The last sign-in to a server, where it failed: its row says so until another one begins. */
  let refused: SignInNews | undefined
  const isOf = (entry: Asked, { provider, cwd, account }: SignInNews) =>
    entry.kind === 'servers' &&
    entry.provider === provider &&
    entry.cwd === cwd &&
    (entry.included || entry.account === account)

  /** The agent a folder's lists are read for when the window names none. */
  function sourceFor(cwd: string): SourceId | undefined {
    const newest = projects
      .projects()
      .find((project) => project.path === cwd)
      ?.sessions.reduce<SessionEntry['session'] | undefined>(
        (best, one) => (!best || (one.lastActiveAt ?? 0) > (best.lastActiveAt ?? 0) ? one : best),
        undefined,
      )
    return newest ? sourceId(newest) : roster.defaults()?.source
  }

  const tell = (entry: Asked, extra: { loading?: boolean; failed?: boolean } = {}) => {
    const list: ResourceList = {
      cwd: entry.cwd,
      agent: entry.agent,
      ...(entry.named ? { account: entry.named } : {}),
      kind: entry.kind,
      items:
        refused && isOf(entry, refused)
          ? entry.items.map((item) =>
              item.id === refused?.server && item.fix === 'signIn'
                ? { ...item, off: SIGN_IN_FAILED }
                : item,
            )
          : entry.items,
      ...(extra.loading ? { loading: true } : {}),
      ...(extra.failed ? { failed: true } : {}),
    }
    emit({ type: 'resources.list', ...list })
  }

  async function read(entry: Asked) {
    // A chat with no folder still has the skills that come with the app; a server list
    // belongs to a project.
    if (!entry.provider || (!entry.cwd && entry.kind !== 'skills')) {
      entry.items = []
      return tell(entry)
    }
    const at = ++entry.read
    const base = { provider: entry.provider, ...accountField(entry.account) }
    try {
      if (entry.kind === 'skills') {
        const answer = await connection.request('skills.list', {
          ...base,
          ...(entry.cwd ? { projectPath: entry.cwd } : {}),
        })
        if (at !== entry.read) return
        entry.items = (entry.included ? answer.skills.filter(isIncluded) : answer.skills).map(
          skillItem,
        )
        tell(entry)
      } else {
        const answer = await connection.request('mcp.list', { ...base, projectPath: entry.cwd })
        if (at !== entry.read) return
        // An agent of the provider's doesn't read the provider's own settings.
        const its = entry.included
          ? answer.servers.filter(
              (server) => serverOf(server, answer.capabilities).from === 'tastecode',
            )
          : answer.servers
        entry.items = its.map((server) => serverItem(server, answer.capabilities))
        // Still collecting: an `mcp.changed` follows when it settles.
        tell(entry, { loading: answer.loading === true })
      }
    } catch {
      if (at === entry.read) tell(entry, { failed: true })
    }
  }

  function ask(message: ResourcesClientMessage) {
    const cwd = String(message.cwd)
    const kind: ResourceKind = message.kind === 'servers' ? 'servers' : 'skills'
    const agent = typeof message.agent === 'string' ? message.agent : ''
    const named = typeof message.account === 'string' ? message.account : ''
    const key = keyOf(kind, agent, cwd, named)
    let entry = asked.get(key)
    // The provider the lists come from: a provider's own; for one of its agents the provider it
    // runs on, whose servers its chats load, but only the skills that come with the app; none for
    // a connection.
    const source = cwd
      ? agent
        ? agent
        : sourceFor(cwd)
      : kind === 'skills'
        ? agent || roster.defaults()?.source
        : undefined
    const ref = source ? parseSourceId(source) : undefined
    const included = ref?.agent !== undefined && !ref.connectionId
    const provider = ref && !ref.connectionId ? ref.provider : undefined
    // Its own skills and servers are one of its accounts': the chat's, else the one new
    // chats start on. The skills that come with the app are the same on every account.
    const account = included ? undefined : accountOf(roster, provider, named)
    if (!entry) {
      entry = { cwd, agent, named, kind, items: [], read: 0 }
      asked.set(key, entry)
    } else if (
      entry.provider !== provider ||
      entry.account !== account ||
      (entry.included ?? false) !== included
    )
      entry.items = []
    if (provider) entry.provider = provider
    else delete entry.provider
    entry.account = account
    if (included) entry.included = true
    else delete entry.included
    // The last list at once, then the one read now.
    if (entry.items.length > 0) tell(entry, { loading: true })
    void read(entry)
  }

  const changed =
    (kind: ResourceKind) =>
    ({
      provider,
      projectPath,
      accountId,
    }: {
      provider: string
      projectPath: string
      accountId?: string | undefined
    }) => {
      for (const entry of asked.values())
        if (
          entry.kind === kind &&
          entry.cwd === projectPath &&
          entry.provider === provider &&
          pushedFor(accountId, entry.account)
        )
          void read(entry)
    }
  connection.on('skills.changed', changed('skills'))
  connection.on('mcp.changed', changed('servers'))
  // A sign-in that ended, started here or elsewhere, is not always said as a change as well.
  connection.on('mcp.oauth', ({ success, ...result }) => {
    if (success) changed('servers')(result)
  })
  // The server replays no pushes: what changed while the line was down is read again.
  connection.onResync(() => {
    for (const entry of asked.values()) void read(entry)
  })

  return {
    handle(message) {
      if (message.type === 'resources.read') ask(message)
    },
    signIn(news) {
      const was = refused
      refused = news.failed ? news : undefined
      for (const entry of asked.values())
        if ((was && isOf(entry, was)) || (refused && isOf(entry, refused))) tell(entry)
    },
  }
}
