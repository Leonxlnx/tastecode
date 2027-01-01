import type {
  Capabilities,
  McpCapabilities,
  McpServerConfig,
  ProviderRuntimeOption,
} from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts'

/**
 * Claude reports the servers its own settings, plugins and claude.ai load.
 * TasteCode adds project servers to new sessions. An inherited server is not
 * hidden per project, because that would change Claude's own configuration;
 * it is signed in to, signed out of, reconnected and removed the way Claude's
 * own `/mcp` and `claude mcp` do it, for every project.
 */
export const CLAUDE_MCP_CAPABILITIES: McpCapabilities = {
  inventory: true,
  add: true,
  update: true,
  remove: true,
  reload: false,
  startOAuth: true,
  cancelOAuth: true,
  hideInherited: false,
  signOut: true,
  reconnect: true,
  removeInherited: true,
  // A key goes over the control channel only (mcp.ts): never on the command line, in a file or in
  // the environment that the commands the model runs inherit.
  keepsKeys: true,
}

/** Keep unsupported provider operations out of saved project configuration too. */
export function validateClaudeMcpServer(
  server: McpServerConfig,
): asserts server is Extract<McpServerConfig, { enabled: true }> {
  if (!server.enabled)
    throw new Error(
      'Claude Code cannot hide an inherited MCP server without changing its own configuration. Remove this project override and manage that server in Claude Code.',
    )
  // The SDK copies names into ordinary objects; this name cannot survive that copy.
  if (server.id === '__proto__')
    throw new Error('Claude Code cannot use the MCP server id "__proto__". Choose another id.')
  if (!/^[A-Za-z0-9_-]+$/.test(server.id))
    throw new Error(
      'Claude Code MCP server ids can contain only letters, numbers, hyphens, and underscores.',
    )
  if (server.transport.type === 'stdio' && server.transport.cwd)
    throw new Error(
      `Claude Code MCP server "${server.id}" cannot use a custom working directory. Remove it to use the project directory.`,
    )
}

/**
 * Both drive the same `claude` executable over its stream-json protocol, so a
 * session offers the same things through either. The SDK is the default.
 */
export const CLAUDE_RUNTIMES = [
  {
    id: 'sdk',
    label: 'Agent SDK',
    description: "Anthropic's Agent SDK runs Claude Code",
  },
  {
    id: 'cli',
    label: 'claude -p',
    description: `${PRODUCT_NAME} runs claude -p itself`,
  },
] as const satisfies readonly ProviderRuntimeOption[]

export type ClaudeRuntime = (typeof CLAUDE_RUNTIMES)[number]['id']

export function isClaudeRuntime(value: string | undefined): value is ClaudeRuntime {
  return CLAUDE_RUNTIMES.some((runtime) => runtime.id === value)
}

export const CLAUDE_CAPABILITIES: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  userInput: true,
  autoReview: true,
  images: true,
  // task_progress messages count each agent's tool calls and tokens while it runs.
  subagents: 'progress',
  subagentTranscript: true,
  subagentStop: true,
  // Every process can run in another CLAUDE_CONFIG_DIR, which holds that
  // account's sign-in, settings and transcripts (account-home.ts).
  multipleAccounts: true,
  runtimes: [...CLAUDE_RUNTIMES],
  // Its own plan permission mode: it may write only its plan file, and hands the plan over
  // through ExitPlanMode (fixtures/plan-mode-claude-2.1.332.jsonl).
  plan: 'native',
  // Claude Code spends a plan's limit reset only in its own interactive dialog, which
  // `claude "/limit-reset"` opens as its first prompt (Sable's providers/claude.ts does the
  // same). Run once against the real 2.1.332 (19 Dec): it is a whole interactive session that
  // does not end by itself (Ctrl+C twice quits it), and an account folder never opened
  // interactively first gets Claude Code's own first-run setup ("Let's get started.";
  // `claude auth login` marks that setup done). From its own text: it asks whether it may
  // trust the working folder before the prompt runs (in a home folder for one session only,
  // so the server starts it in a folder of its own), and with no limit reached it spends
  // nothing without a question ("A 5-hour limit reset isn't available right now." or
  // "You haven't reached a limit yet — use your {kind} anyway?").
  limitResetCommand: { args: ['/limit-reset'] },
  // Claude Code compacts about 13K tokens short of a 200K window by default,
  // and ignores an override later than that. 1M applies only where the model
  // offers it.
  context: {
    windows: [200_000, 1_000_000],
    compaction: true,
    compactionOff: true,
    defaultCompactAt: 93,
    latestCompactAt: 93,
  },
}
