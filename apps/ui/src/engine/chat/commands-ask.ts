/**
 * Command-list request keying and target resolution for `chat.commands` (S075).
 *
 * Keys requests, replies and caches by folder, selected agent, account and chat id so switching
 * agents or opening worktree checkouts never serves another agent's slash commands, and holds
 * startup requests until `projects.known && roster.known` instead of latching an empty reply.
 */
import type { ProviderId } from '../core/dev'
import { parseSourceId, sourceId } from '../core/sources'
import type { ServerProject, ServerSession, SourceId } from '../core/types'

export type CommandsAsk = {
  cwd: string
  agent?: string
  account?: string
  chat?: string
}

export type CommandsEcho = {
  cwd: string
  agent?: string
  account?: string
  chat?: string
}

export const commandKey = (cwd: string, agent = '', account = '', chat = ''): string =>
  `${cwd}\u0000${agent}\u0000${account}\u0000${chat}`

export const commandAskKey = (ask: CommandsAsk): string =>
  commandKey(ask.cwd, ask.agent ?? '', ask.account ?? '', ask.chat ?? '')

export function commandEcho(ask: CommandsAsk): CommandsEcho {
  return {
    cwd: ask.cwd,
    ...(ask.agent ? { agent: ask.agent } : {}),
    ...(ask.account ? { account: ask.account } : {}),
    ...(ask.chat ? { chat: ask.chat } : {}),
  }
}

export type ResolvedCommandTarget =
  | { status: 'pending' }
  /** `provider`: one of its agents may list some as soon as a chat of it is here. */
  | { status: 'none'; provider?: ProviderId }
  | {
      status: 'ready'
      source: SourceId
      provider: ProviderId
      threadId?: string
    }

export function resolveCommandTarget(
  ask: CommandsAsk,
  context: {
    projectsKnown: boolean
    rosterKnown: boolean
    projects: readonly ServerProject[]
    sessionByUiId: (chatId: string) => ServerSession | undefined
    defaultSource: SourceId | undefined
  },
): ResolvedCommandTarget {
  if (!ask.cwd) return { status: 'none' }

  const needsProjects =
    !ask.agent || Boolean(ask.chat) || parseSourceId(ask.agent)?.agent !== undefined
  if ((needsProjects && !context.projectsKnown) || !context.rosterKnown) {
    return { status: 'pending' }
  }

  const chatSession = ask.chat ? context.sessionByUiId(ask.chat) : undefined
  /** The newest chat in the folder (of one source). */
  const newest = (of?: SourceId): ServerSession | undefined => {
    let found: ServerSession | undefined
    // Match either a project's main folder or a worktree checkout path.
    for (const project of context.projects) {
      for (const session of project.sessions) {
        if (project.path !== ask.cwd && session.worktreePath !== ask.cwd) continue
        if (of !== undefined && sourceId(session) !== of) continue
        if (!found || (session.lastActiveAt ?? 0) > (found.lastActiveAt ?? 0)) found = session
      }
    }
    return found
  }
  const folderSession = !ask.agent && !chatSession ? newest() : undefined

  const session = chatSession ?? folderSession
  const source: SourceId | undefined =
    ask.agent || (session ? sourceId(session) : undefined) || context.defaultSource
  const ref = source ? parseSourceId(source) : undefined
  if (!source || !ref || ref.connectionId) return { status: 'none' }

  // Pass threadId only when the session belongs to the same source being asked for,
  // so the server reads that chat's own account and live session.
  let matchingThread = session && sourceId(session) === source ? session.id : undefined
  if (ref.agent && !matchingThread) {
    // Which of a provider's agents is asked for, only one of its chats can tell the server.
    matchingThread = newest(source)?.id
    if (!matchingThread) return { status: 'none', provider: ref.provider }
  }
  return {
    status: 'ready',
    source,
    provider: ref.provider,
    ...(matchingThread ? { threadId: matchingThread } : {}),
  }
}
