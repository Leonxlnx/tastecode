/**
 * The profile page's totals (`profile.stats`), answered from TasteCode's server's
 * `profile.stats`: what its store counts over the chats it keeps. The server names a chat's
 * source by provider, agent and connection, and its account by id; the window knows them as
 * a source id (`Agent.id`) and `AgentAccount.id`, so they're turned into those here. Days are
 * counted in the window's own time zone. Nothing is made up when the server can't answer: the
 * page is told the error and shows no figures.
 */
import type { ProfileStats as ServerProfileStats } from '@harness/contracts'
import type { ClientMessage, ProfileStats } from '@yolren/contracts'
import { sourceId } from '../core/sources'
import type { Connection, Emit } from '../core/types'

export type ProfileClientMessage = Extract<ClientMessage, { type: 'profile.stats' }>

/** The window's name for the default account (`agents/state.ts`). */
const DEFAULT_ACCOUNT = 'default'

export const isProfileStats = (message: ClientMessage): message is ProfileClientMessage =>
  message.type === 'profile.stats'

export function windowStats(stats: ServerProfileStats): ProfileStats {
  return {
    chats: stats.chats,
    turns: stats.turns,
    messages: stats.messages,
    tokens: { in: stats.tokens.input, out: stats.tokens.output },
    ...(stats.firstChatAt === undefined ? {} : { first: stats.firstChatAt }),
    days: stats.days.map((one) => ({ day: one.date, turns: one.turns })),
    accounts: stats.sources.map((one) => ({
      agent: sourceId({
        provider: one.provider,
        ...(one.agent ? { agent: one.agent } : {}),
        ...(one.connectionId ? { connectionId: one.connectionId } : {}),
      }),
      account: one.accountId ?? DEFAULT_ACCOUNT,
      chats: one.chats,
      turns: one.turns,
      tokens: one.tokens,
    })),
    models: stats.models.map((one) => ({
      agent: one.provider,
      model: one.model,
      chats: one.chats,
      tokens: one.tokens,
    })),
  }
}

const timeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

export function createProfileService(deps: { connection: Connection; emit: Emit }) {
  return {
    handle(message: ProfileClientMessage) {
      const { id } = message
      const zone = timeZone()
      deps.connection.request('profile.stats', zone ? { timeZone: zone } : {}).then(
        (stats) => deps.emit({ type: 'profile.stats', id, stats: windowStats(stats) }),
        (error: unknown) =>
          deps.emit({
            type: 'profile.stats',
            id,
            error: error instanceof Error ? error.message : String(error),
          }),
      )
    },
  }
}
