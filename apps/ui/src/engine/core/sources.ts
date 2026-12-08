/**
 * The window's name for where a chat runs (`ChatSetup.agent`, `Agent.id`, `ChatSummary.agent`)
 * and the server's: a provider, plus an ACP agent or custom harness id, or an API connection.
 * Same format as dev's `sourceKey()` (apps/web/src/model-catalog.ts) without its account part,
 * so a source id is also the first half of dev's model choice keys.
 */
import { ProviderIdSchema, type ProviderId } from './dev'
import type { SourceId, SourceRef } from './types'

/** His protocol's own name for Claude Code, from before every provider was listed. */
const LEGACY: Readonly<Record<string, ProviderId>> = { claude: 'claude-code' }

const isProvider = (value: string): value is ProviderId =>
  ProviderIdSchema.safeParse(value).success

/** 'codex' | 'claude-code' | ... | '<provider>:<agentId>' | 'api:<connectionId>' */
export function sourceId(ref: SourceRef): SourceId {
  if (ref.connectionId) return `api:${ref.connectionId}`
  if (ref.agent) return `${ref.provider}:${ref.agent}`
  return ref.provider
}

/** Also accepts his legacy 'claude' (= 'claude-code'). undefined: not a source id. */
export function parseSourceId(id: SourceId): SourceRef | undefined {
  if (typeof id !== 'string' || id === '' || id.includes('@')) return undefined
  const legacy = LEGACY[id]
  if (legacy) return { provider: legacy }
  const colon = id.indexOf(':')
  if (colon < 0) return isProvider(id) ? { provider: id } : undefined
  const provider = id.slice(0, colon)
  const rest = id.slice(colon + 1)
  if (!rest || !isProvider(provider)) return undefined
  return provider === 'api' ? { provider, connectionId: rest } : { provider, agent: rest }
}

/** The same source named two ways ('claude' and 'claude-code') compares equal. */
export function sameSource(a: SourceId, b: SourceId): boolean {
  const left = parseSourceId(a)
  const right = parseSourceId(b)
  return !!left && !!right && sourceId(left) === sourceId(right)
}
