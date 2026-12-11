import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { McpConfigValue, McpServerConfig } from '@harness/contracts'
import { createHttpMcpBridgeLaunch } from '@harness/proc/mcp-stdio-bridge'
import { PRODUCT_NAME } from '@harness/contracts'

export type CursorMcpPlugin = {
  readonly dir: string
  readonly env: Record<string, string>
  dispose(): void
}

/** Cursor's `--plugin-dir` can only add servers, so reject project hide overrides. */
export function validateCursorMcpServer(
  server: McpServerConfig,
): asserts server is Extract<McpServerConfig, { enabled: true }> {
  if (!server.enabled) {
    throw new Error(
      `MCP server "${server.id}" cannot be hidden through Cursor. Remove this project override and manage that server in Cursor's own configuration.`,
    )
  }
}

function resolveMcpValue(value: McpConfigValue, credentials: Record<string, string>): string {
  if (value.source === 'literal') return value.value
  const credential = credentials[value.credentialRef]
  if (credential === undefined) {
    throw new Error(`MCP credential "${value.credentialRef}" is unavailable`)
  }
  return credential
}

/**
 * A `${env:NAME}` reference in the plugin's `.mcp.json`. cursor-agent starts a
 * stdio server with only the server's own `env` on top of a short allowlist
 * (PATH, TEMP, USERPROFILE, ...), never with its whole environment, so a value
 * that is only in cursor-agent's environment never reaches the server. It does
 * resolve these references from its own environment when it loads the plugin
 * (captured from cursor-agent 2026.10.22), which keeps the value off disk.
 */
function envReference(name: string): string {
  return `\${env:${name}}`
}

/**
 * Materializes a temporary `--plugin-dir` bundle for `cursor-agent`.
 *
 * Credentials never touch disk: HTTP servers run through the shared
 * stdio-to-HTTP bridge, and every value a server needs from TasteCode (the
 * bridge's URL and headers, `ELECTRON_RUN_AS_NODE`, stdio server credentials)
 * is set on the spawned cursor-agent and named in `.mcp.json` by reference.
 */
export function prepareCursorMcpPlugin(
  servers: readonly McpServerConfig[],
  credentials: Record<string, string>,
): CursorMcpPlugin | undefined {
  const enabled = servers.filter((server) => server.enabled)
  if (enabled.length === 0) return undefined

  const mcpServers: Record<
    string,
    { command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  > = {}
  const env: Record<string, string> = {}
  let credentialCount = 0

  for (const server of enabled) {
    validateCursorMcpServer(server)
    const transport = server.transport
    if (transport.type === 'http') {
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(transport.headers ?? {})) {
        headers[name] = resolveMcpValue(value, credentials)
      }
      const bridge = createHttpMcpBridgeLaunch({ url: transport.url, headers })
      mcpServers[server.id] = {
        command: bridge.command,
        args: bridge.args,
        env: Object.fromEntries(Object.keys(bridge.env).map((name) => [name, envReference(name)])),
      }
      Object.assign(env, bridge.env)
      continue
    }
    const serverEnv: Record<string, string> = {}
    for (const [name, value] of Object.entries(transport.environment ?? {})) {
      if (value.source === 'literal') {
        serverEnv[name] = value.value
      } else {
        // Its own name in cursor-agent's environment, so two servers that use
        // the same variable name with different credentials cannot collide.
        const carrier = `TASTECODE_MCP_CREDENTIAL_${++credentialCount}`
        env[carrier] = resolveMcpValue(value, credentials)
        serverEnv[name] = envReference(carrier)
      }
    }
    mcpServers[server.id] = {
      command: transport.command,
      ...(transport.args?.length ? { args: transport.args } : {}),
      ...(transport.cwd ? { cwd: transport.cwd } : {}),
      ...(Object.keys(serverEnv).length > 0 ? { env: serverEnv } : {}),
    }
  }

  const dir = mkdtempSync(path.join(os.tmpdir(), 'tastecode-cursor-mcp-'))
  try {
    mkdirSync(path.join(dir, '.cursor-plugin'), { recursive: true })
    writeFileSync(
      path.join(dir, '.cursor-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'tastecode',
        version: '0.0.1',
        description: `${PRODUCT_NAME} managed MCP servers`,
        mcpServers: './.mcp.json',
      }),
      { encoding: 'utf8', mode: 0o600 },
    )
    writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers }), {
      encoding: 'utf8',
      mode: 0o600,
    })
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }

  let disposed = false
  return {
    dir,
    env,
    dispose: () => {
      if (disposed) return
      disposed = true
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Best-effort temp cleanup.
      }
    },
  }
}
