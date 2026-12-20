/**
 * Settings › Connections' words for where an agent loads one of its own MCP servers from
 * (`AgentMcpServer.origin`) and so where it applies: a project's shared file is not in every
 * project, and neither are your settings for one project (QA bug 37). Where the list above
 * says the same of Claude Code's own (Settings.tsx), these use its words. An agent that
 * doesn't say keeps "its own settings, so every project gets it".
 */
import type { AgentMcpServer } from '@yolren/contracts'
import { PRODUCT_NAME } from '../../product'
import { possessive } from '../../possessive'

type Origin = AgentMcpServer['origin']

const TAGS: Partial<Record<NonNullable<Origin>, string>> = {
  project: 'Project',
  local: 'Just you here',
  plugin: 'Plugin',
  connector: 'Connector',
  managed: 'Your organization',
}

/** The tag beside one of the agent's own servers. */
export const originTag = (origin: Origin, agentName: string) =>
  (origin && TAGS[origin]) ?? `${possessive(agentName)} own`

/** Where it is set, when what it runs or calls can't be shown. */
export const setText = (origin: Origin, agentName: string) =>
  !origin || origin === 'user'
    ? `Set in ${possessive(agentName)} own settings.`
    : `Set outside ${PRODUCT_NAME}.`

/** Where it comes from, and so where it applies. */
export function fromText(origin: Origin, agentName: string): string {
  switch (origin) {
    case 'project':
      return 'Shared with the project in its files, for everyone who opens it.'
    case 'local':
      return 'Only for you, in this project.'
    case 'plugin':
    case 'connector':
    case 'managed':
      return 'Set where it came from, so it’s changed there.'
    default:
      return `From ${possessive(agentName)} own settings, so every project gets it.`
  }
}

/** The question before removing it from where the agent loads it. */
export function removeText(origin: Origin, name: string, agentName: string): string {
  if (origin === 'project')
    return `Remove ${name} from the project’s files? Everyone who opens the project loses it.`
  if (origin === 'local') return `Remove ${name} from your settings for this project?`
  return `Remove ${name} from ${possessive(agentName)} settings? Every project loses it, and ${agentName} outside ${PRODUCT_NAME} too.`
}
