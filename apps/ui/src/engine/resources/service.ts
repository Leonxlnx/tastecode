/**
 * The skills and MCP servers an agent has for a folder, which the chat box lists under `$`
 * and `@` (`resources.read`, answered by `resources.list`), read from TasteCode's server
 * (`skills.list`, `mcp.list`) and read again unasked when the agent says they changed
 * (`skills.changed`, `mcp.changed`) or after a lost connection.
 *
 * As the classic client's composer listed them (apps/web `ComposerResourcePicker.tsx`,
 * `composer-inventory.ts`): a skill goes into a message as `$name` and a server as `@id`; one
 * that's switched off, needs a sign-in or failed to start is listed with why, and can't be
 * picked; a failed read keeps the last list. The window's message may name no agent (the
 * folder's newest chat's, else a new chat's), as `chat.commands` does, and no account (the
 * one the agent's new chats start on): an agent's own skills and servers live in one of its
 * accounts' folders, so a chat lists its own account's, not the default one's. An ACP agent or
 * a custom harness has no list of its own on the server, but its chats start with the skills
 * that come with the app, as every agent's do: under `$` it lists those, read from the provider
 * it runs on, and no servers. An API connection lists neither.
 */
import type { ClientMessage, ResourceItem, ResourceKind, ResourceList } from '@yolren/contracts'
import type { ProviderId, ResultOf } from '../core/dev'
import { parseSourceId, sourceId } from '../core/sources'
import { accountField, accountOf, pushedFor } from '../mcp/agents'
import { isIncluded } from '../skills/service'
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

/* ---------- Words ---------- */

const OFF = 'Turned off'
const SIGN_IN = 'Needs sign-in'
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
  const off = !skill.enabled ? OFF : skill.dependencyErrors[0]?.message
  return {
    id: skill.id,
    name: skill.displayName ?? skill.name,
    token: skill.name.startsWith('$') ? skill.name : `$${skill.name}`,
    description: skill.description.trim(),
    scope: SCOPES[skill.scope],
    ...(off ? { off } : {}),
  }
}

export function serverItem(server: Server): ResourceItem {
  const off = !server.enabled
    ? OFF
    : server.auth?.status === 'sign_in_required'
      ? SIGN_IN
      : server.startup?.state === 'failed'
        ? server.startup.message
        : undefined
  return {
    id: server.id,
    name: server.displayName ?? server.id,
    token: server.id.startsWith('@') ? server.id : `@${server.id}`,
    description: server.description?.trim() || tools(server.tools.length),
    scope: server.scope === 'project' ? 'Project' : 'Personal',
    ...(off ? { off } : {}),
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
  /** An agent of the provider's: only the skills that come with the app are its. */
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
}): { handle(message: ResourcesClientMessage): void } {
  const { connection, projects, roster, emit } = deps
  const asked = new Map<string, Asked>()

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
      items: entry.items,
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
        entry.items = answer.servers.map(serverItem)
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
    // The provider the lists come from: a provider's own; for one of its agents only the
    // skills that come with the app (read from the provider it runs on); none for a connection.
    const source = cwd
      ? agent
        ? agent
        : sourceFor(cwd)
      : kind === 'skills'
        ? agent || roster.defaults()?.source
        : undefined
    const ref = source ? parseSourceId(source) : undefined
    const included = ref?.agent !== undefined && !ref.connectionId
    const provider =
      ref && !ref.connectionId && (!ref.agent || kind === 'skills') ? ref.provider : undefined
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
  // The server replays no pushes: what changed while the line was down is read again.
  connection.onResync(() => {
    for (const entry of asked.values()) void read(entry)
  })

  return {
    handle(message) {
      if (message.type === 'resources.read') ask(message)
    },
  }
}
