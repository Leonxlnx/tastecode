/**
 * TasteCode's server protocol for MCP servers and skills (`mcp.*`, `skills.*` and their
 * pushes), as the engine's `mcp` and `skills` services use it, and the desktop's skill folder
 * picker. With `dev.ts` the only place these two halves reach into `@harness/contracts` and
 * the desktop's preload, so a move of either changes this file and the services.
 *
 * The services import only the types: the picker is handed to them by `engine/index.ts`, so
 * they and their tests load without a page.
 */
export type {
  McpCapabilities,
  McpServer,
  McpServerConfig,
  McpTransport,
  Skill,
  SkillCapabilities,
} from '@harness/contracts'

/** The desktop's folder picker for a skill (the preload's `harness.pickSkillFolder`, as the
    classic client called it); undefined when the window has no picker or it was closed. */
export async function pickSkillFolder(): Promise<string | undefined> {
  const bridge: unknown = (globalThis as { harness?: unknown }).harness
  if (typeof bridge !== 'object' || bridge === null) return undefined
  const picker = bridge as { pickSkillFolder?: () => Promise<string | undefined> }
  return picker.pickSkillFolder?.()
}
