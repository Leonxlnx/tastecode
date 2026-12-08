/**
 * TasteCode's server protocol for MCP servers and skills (`mcp.*`, `skills.*` and their
 * pushes), as the engine's `mcp` and `skills` services use it, and the desktop's skill folder
 * picker. With `dev.ts` the only place these two halves reach into `@harness/contracts` and
 * the classic client, so a move of either changes this file and the services.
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
export { pickSkillFolder } from '../../../../web/src/bridge.js'
