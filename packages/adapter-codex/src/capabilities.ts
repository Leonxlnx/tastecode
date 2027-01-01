import type { Capabilities, McpCapabilities } from '@harness/contracts'

export const CODEX_CAPABILITIES: Capabilities = {
  steer: true,
  fork: true,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  userInput: true,
  autoReview: true,
  images: true,
  // A subagent's thread streams on the chat's connection, so its tool calls and tokens
  // count up while it runs.
  subagents: 'progress',
  // Each subagent's thread keeps a rollout of its own (subagent-transcript.ts).
  subagentTranscript: true,
  subagentStop: true,
  // Every process can run in another CODEX_HOME, which holds that account's
  // sign-in, settings and sessions (account-home.ts).
  multipleAccounts: true,
  // Its Plan collaboration mode (experimental in the app-server): the plan comes back as a
  // `plan` item. It does not make the sandbox read-only; the adapter does for plan turns.
  plan: 'native',
  // Codex's catalog gives current models a 272K window, stretching to 872K on
  // the models that allow it. It compacts at 90% of the window unless told a
  // token count, clamps a later count back to 90%, and has no off switch.
  context: {
    windows: [272_000, 872_000],
    compaction: true,
    compactionOff: false,
    defaultCompactAt: 90,
    latestCompactAt: 90,
  },
}

export const CODEX_MCP_CAPABILITIES: McpCapabilities = {
  inventory: true,
  add: true,
  update: true,
  remove: true,
  reload: true,
  startOAuth: true,
  cancelOAuth: false,
  // `codex mcp logout` and `codex mcp remove`; the app-server offers neither.
  signOut: true,
  removeInherited: true,
  // A header's key is an environment variable that the commands the model runs see empty
  // (prepareMcpConfig, mcpShellEnvironmentConfig).
  keepsKeys: true,
}
