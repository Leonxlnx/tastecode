import type { AgentId } from '@yolren/contracts'
import { parseSourceId } from '../core/sources'
import { sessionSourcePresentation } from '../lib/provider-presentation'

/** An agent's proper name and its mark (logos.ts) by its id alone, for where the roster isn't in
    yet or doesn't name it; one this window has no name for goes by its id. */
export function knownAs(agent: AgentId): { name: string; logo: string } {
  const ref = parseSourceId(agent)
  if (!ref) return { name: agent, logo: 'custom' }
  try {
    const { label, mark } = sessionSourcePresentation(ref.provider, ref.agent)
    return { name: label, logo: mark }
  } catch {
    return { name: ref.agent ?? ref.provider, logo: 'custom' }
  }
}
