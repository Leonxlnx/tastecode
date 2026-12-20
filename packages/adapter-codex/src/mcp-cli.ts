import { runCli } from '@harness/proc'

const CLI_TIMEOUT_MS = 30_000

export type CodexMcpCliOptions = {
  run?: typeof runCli
  env?: NodeJS.ProcessEnv
}

/**
 * `codex mcp logout <name>` deletes the server's stored OAuth tokens
 * (captured from codex-cli 0.173: exit 0 with "Removed OAuth credentials for
 * …" or "No OAuth credentials stored for …"; an unknown name exits 1).
 */
export async function signOutCodexMcpServer(
  serverId: string,
  options: CodexMcpCliOptions = {},
): Promise<void> {
  const result = await runCodexMcp(['logout', serverId], options)
  if (result.code !== 0)
    throw new Error(reason(result) ?? `Codex could not sign out of ${serverId}.`)
}

/**
 * `codex mcp remove <name>` removes the server from the user's
 * `config.toml`. A name it does not find there still exits 0, with "No MCP
 * server named … found." (codex-cli 0.173): a project's or an organization's
 * server is not the user's to remove, and that is no success.
 */
export async function removeCodexMcpServer(
  serverId: string,
  options: CodexMcpCliOptions = {},
): Promise<void> {
  const result = await runCodexMcp(['remove', serverId], options)
  const line = reason(result)
  if (result.code !== 0) throw new Error(line ?? `Codex could not remove ${serverId}.`)
  if (line && /^No MCP server named\b/.test(line)) {
    throw new Error(`${line} Codex removes only servers in your own config.toml.`)
  }
}

function runCodexMcp(args: string[], options: CodexMcpCliOptions) {
  return (options.run ?? runCli)(
    'codex',
    ['mcp', ...args],
    CLI_TIMEOUT_MS,
    options.env ? { env: options.env } : {},
  )
}

/** The first line Codex printed that is not one of its startup warnings, errors first. */
function reason(result: { stdout: string; stderr?: string | undefined }): string | undefined {
  const first = (text: string | undefined) =>
    text
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('WARNING:'))
  return (first(result.stderr) ?? first(result.stdout))?.replace(/^Error:\s*/, '')
}
