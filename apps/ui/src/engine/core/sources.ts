/**
 * Source ids: the one string the window's protocol has for "which agent" (`ChatSetup.agent`,
 * `Agent.id`, `ChatSummary.agent`), made from what the server needs to start a chat there.
 * The same shape as the classic client's `sourceKey` without its account part
 * (apps/web/src/model-catalog.ts): a provider alone, `<provider>:<agent>` for one of a
 * provider's agents (an ACP agent, a custom harness), `api:<connection>` for an API connection.
 */
import type { ProviderId } from './dev'
import type { SourceId, SourceRef } from './types'

/** The desktop host's own name for Claude Code, still in what the window saved before. */
const LEGACY: Record<string, string> = { claude: 'claude-code' }

export function sourceId(ref: SourceRef): SourceId {
  if (ref.connectionId) return `api:${ref.connectionId}`
  return ref.agent ? `${ref.provider}:${ref.agent}` : ref.provider
}

/**
 * What a source id names, or undefined for something that isn't one (empty). Whether the
 * server has such a provider is the roster's to say: this only takes the string apart.
 */
export function parseSourceId(id: SourceId): SourceRef | undefined {
  if (typeof id !== 'string' || id === '') return undefined
  const at = id.indexOf(':')
  if (at < 0) return { provider: (LEGACY[id] ?? id) as ProviderId }
  const head = id.slice(0, at)
  const rest = id.slice(at + 1)
  if (!head || !rest) return undefined
  if (head === 'api') return { provider: 'api', connectionId: rest }
  return { provider: head as ProviderId, agent: rest }
}
