/**
 * Source ids: the one string the window's protocol has for "which agent" (`ChatSetup.agent`,
 * `Agent.id`, `ChatSummary.agent`), made from what the server needs to start a chat there.
 * The same shape as the classic client's `sourceKey` without its account part
 * (apps/web/src/model-catalog.ts): a provider alone, `<provider>:<agent>` for one of a
 * provider's agents (an ACP agent, a custom harness), `api:<connection>` for an API connection.
 * A source id is therefore also the first half of the classic client's model choice keys.
 */
import type { ProviderId } from './dev'
import type { SourceId, SourceRef } from './types'

/** The desktop host's own name for Claude Code, still in what the window saved before. */
const LEGACY: Readonly<Record<string, ProviderId>> = { claude: 'claude-code' }

const legacyOf = (id: string): ProviderId | undefined =>
  Object.hasOwn(LEGACY, id) ? LEGACY[id] : undefined

/**
 * Whether an id is one of the desktop host's own two (`claude`, `codex` as the interface's
 * constants name them) and not one the roster gave out. `codex` is the server's id too, so
 * only `claude` can be told apart: a setup that names it comes from before the interface's
 * pickers knew the server's sources, and says nothing about a chat that runs elsewhere.
 */
export const isLegacySource = (id: SourceId): boolean => legacyOf(id) !== undefined

export function sourceId(ref: SourceRef): SourceId {
  if (ref.connectionId) return `api:${ref.connectionId}`
  return ref.agent ? `${ref.provider}:${ref.agent}` : ref.provider
}

/**
 * What a source id names, or undefined for something that isn't one (empty, or the classic
 * client's account-qualified `<provider>@<account>`). Whether the server has such a provider
 * is the roster's to say: this only takes the string apart.
 */
export function parseSourceId(id: SourceId): SourceRef | undefined {
  if (typeof id !== 'string' || id === '' || id.includes('@')) return undefined
  const at = id.indexOf(':')
  if (at < 0) return { provider: legacyOf(id) ?? (id as ProviderId) }
  const head = id.slice(0, at)
  const rest = id.slice(at + 1)
  if (!head || !rest) return undefined
  if (head === 'api') return { provider: 'api', connectionId: rest }
  return { provider: head as ProviderId, agent: rest }
}

/** The same source named two ways (`claude` and `claude-code`) compares equal. */
export function sameSource(a: SourceId, b: SourceId): boolean {
  const left = parseSourceId(a)
  const right = parseSourceId(b)
  return !!left && !!right && sourceId(left) === sourceId(right)
}
