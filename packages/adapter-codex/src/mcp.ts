import { createHash } from 'node:crypto'
import type {
  McpAuth,
  McpServer,
  McpServerConfig,
  McpStartupStatus,
  McpTool,
} from '@harness/contracts'
import type { JsonValue } from './generated/serde_json/JsonValue.js'
import {
  JsonObjectSchema,
  type McpServerStatusUpdatedNotification,
  type ParsedMcpServerStatus,
} from './schemas.js'

export { CODEX_MCP_CAPABILITIES } from './capabilities.js'

export type PreparedMcpConfig = {
  servers: Record<string, JsonValue>
  environment: NodeJS.ProcessEnv
}

export function prepareMcpConfig(
  servers: McpServerConfig[],
  credentials: Record<string, string>,
): PreparedMcpConfig {
  const result: Record<string, JsonValue> = {}
  const environment: NodeJS.ProcessEnv = {}
  const secret = (reference: string): string => {
    const value = credentials[reference]
    if (value === undefined) throw new Error(`MCP credential "${reference}" is unavailable`)
    return value
  }

  for (const server of servers) {
    if (!server.enabled) {
      result[server.id] = { enabled: false }
      continue
    }

    if (server.transport.type === 'stdio') {
      const env: Record<string, string> = {}
      for (const [name, value] of Object.entries(server.transport.environment ?? {})) {
        env[name] = value.source === 'literal' ? value.value : secret(value.credentialRef)
      }
      result[server.id] = {
        command: server.transport.command,
        enabled: true,
        ...(server.transport.args ? { args: server.transport.args } : {}),
        ...(server.transport.cwd ? { cwd: server.transport.cwd } : {}),
        ...(Object.keys(env).length ? { env } : {}),
      }
      continue
    }

    const httpHeaders: Record<string, string> = {}
    const envHttpHeaders: Record<string, string> = {}
    for (const [name, value] of Object.entries(server.transport.headers ?? {})) {
      if (value.source === 'literal') {
        httpHeaders[name] = value.value
      } else {
        const variable = `HARNESS_MCP_TOKEN_${createHash('sha256')
          .update(`${server.id}\0${name}`)
          .digest('hex')
          .slice(0, 16)
          .toUpperCase()}`
        environment[variable] = secret(value.credentialRef)
        envHttpHeaders[name] = variable
      }
    }
    result[server.id] = {
      url: server.transport.url,
      enabled: true,
      ...(Object.keys(httpHeaders).length ? { http_headers: httpHeaders } : {}),
      ...(Object.keys(envHttpHeaders).length
        ? {
            env_http_headers: envHttpHeaders,
          }
        : {}),
    }
  }

  return { servers: result, environment }
}

function isDisabledMcpOverride(entry: JsonValue): boolean {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    !Array.isArray(entry) &&
    entry['enabled'] === false &&
    entry['command'] === undefined &&
    entry['url'] === undefined
  )
}

/** True when any prepared entry turns off an inherited server (`{ enabled: false }` without transport). */
export function hasDisabledMcpOverride(servers: Readonly<Record<string, JsonValue>>): boolean {
  return Object.values(servers).some(isDisabledMcpOverride)
}

/**
 * Drops `{ enabled: false }` overrides for servers absent from this account and
 * workspace's effective Codex config. Codex rejects an override without a
 * transport when no matching entry exists in config.toml.
 */
export function filterDisabledMcpServers(
  servers: Readonly<PreparedMcpConfig['servers']>,
  configuredIds: ReadonlySet<string>,
): PreparedMcpConfig['servers'] {
  const filtered: PreparedMcpConfig['servers'] = {}
  for (const [id, entry] of Object.entries(servers)) {
    if (isDisabledMcpOverride(entry) && !configuredIds.has(id)) continue
    filtered[id] = entry
  }
  return filtered
}

/**
 * Codex hands its own environment to every shell command the model runs, so
 * the header credentials would reach `printenv`. An `exclude` override would
 * replace the user's list; a dotted `set` leaf merges into their policy and
 * is applied after inherit and exclude, so the commands see the name blank.
 */
export function mcpShellEnvironmentConfig(
  environment: NodeJS.ProcessEnv,
): Record<string, JsonValue> {
  return Object.fromEntries(
    Object.keys(environment).map((name) => [`shell_environment_policy.set.${name}`, '']),
  )
}

/** Takes the keys out of what Codex writes to its log, with and without the `Bearer` before them. */
export function withoutMcpKeys(text: string, environment: NodeJS.ProcessEnv): string {
  for (const value of Object.values(environment)) {
    if (!value) continue
    text = text.replaceAll(value, '[REDACTED]')
    const key = value.slice(value.lastIndexOf(' ') + 1)
    if (key.length >= 8) text = text.replaceAll(key, '[REDACTED]')
  }
  return text
}

function auth(status: ParsedMcpServerStatus['authStatus']): McpAuth {
  switch (status) {
    case 'unknown':
      return { status: 'unsupported' }
    case 'notLoggedIn':
      return { status: 'sign_in_required', method: 'oauth' }
    case 'bearerToken':
      return { status: 'authenticated', method: 'bearer' }
    case 'oAuth':
      return { status: 'authenticated', method: 'oauth' }
    case 'unsupported':
      return { status: 'not_required' }
  }
}

function objectSchema(value: JsonValue | undefined): McpTool['inputSchema'] | undefined {
  const parsed = JsonObjectSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function mapMcpStartupStatus(status: McpServerStatusUpdatedNotification): McpStartupStatus {
  switch (status.status) {
    case 'starting':
      return { state: 'starting' }
    case 'ready':
      return { state: 'ready' }
    case 'cancelled':
      return { state: 'stopped' }
    case 'failed':
      return {
        state: 'failed',
        message:
          status.error ??
          (status.failureReason === 'reauthenticationRequired'
            ? 'Authentication required'
            : 'MCP server failed to start'),
      }
  }
}

export function mcpStartupInventory(
  startupByKey: ReadonlyMap<string, McpStartupStatus>,
  threadId?: string,
): McpServer[] {
  const prefix = `${threadId ?? ''}\0`
  return [...startupByKey.entries()].flatMap(([key, startup]) =>
    key.startsWith(prefix)
      ? [
          {
            id: key.slice(prefix.length),
            scope: 'global' as const,
            enabled: true,
            auth: { status: 'not_required' as const },
            startup,
            tools: [],
            resources: [],
            resourceTemplates: [],
          },
        ]
      : [],
  )
}

export type ConfiguredMcpServer = { id: string; enabled: boolean }

/**
 * Codex answers its status list only after every server has started, which
 * took 50-85 s in a captured 0.163 setup. Until then the configured servers
 * show as starting, with any startup state Codex already reported. A server
 * the config turns off shows as stopped, as the status list reports it.
 */
export function configuredMcpInventory(
  configured: readonly ConfiguredMcpServer[],
  startupByKey: ReadonlyMap<string, McpStartupStatus>,
  threadId?: string,
): McpServer[] {
  const started = mcpStartupInventory(startupByKey, threadId)
  const reported = new Map(started.map((server) => [server.id, server]))
  const ids = new Set(configured.map(({ id }) => id))
  return [
    ...configured.map(
      ({ id, enabled }): McpServer =>
        reported.get(id) ?? {
          id,
          scope: 'global',
          // As in the status list, `enabled` is the project's choice, not the config's.
          enabled: true,
          startup: enabled ? { state: 'starting' } : { state: 'stopped' },
          tools: [],
          resources: [],
          resourceTemplates: [],
        },
    ),
    ...started.filter((server) => !ids.has(server.id)),
    // The status list arrives sorted by name; matching it keeps rows in place when it lands.
  ].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

export function mapMcpServerStatus(
  status: ParsedMcpServerStatus,
  startup?: McpStartupStatus,
): McpServer {
  const displayName =
    status.serverInfo?.title ??
    (status.serverInfo?.name !== status.name ? status.serverInfo?.name : undefined)

  return {
    id: status.name,
    ...(displayName ? { displayName } : {}),
    ...(status.serverInfo?.description
      ? {
          description: status.serverInfo?.description,
        }
      : {}),
    ...(status.serverInfo?.version ? { version: status.serverInfo?.version } : {}),
    scope: 'global',
    enabled: true,
    auth: auth(status.authStatus),
    startup: startup ?? (status.serverInfo ? { state: 'ready' } : { state: 'stopped' }),
    tools: Object.values(status.tools).flatMap((tool) => {
      const inputSchema = tool && objectSchema(tool.inputSchema)
      if (!tool || !inputSchema) return []
      const outputSchema = objectSchema(tool.outputSchema)
      return [
        {
          name: tool.name,
          ...(tool.title ? { title: tool.title } : {}),
          ...(tool.description !== undefined
            ? {
                description: tool.description,
              }
            : {}),
          inputSchema,
          ...(outputSchema ? { outputSchema } : {}),
        },
      ]
    }),
    resources: status.resources.map((resource) => {
      const size = resource.size
      return {
        uri: resource.uri,
        name: resource.name,
        ...(resource.title ? { title: resource.title } : {}),
        ...(resource.description !== undefined
          ? {
              description: resource.description,
            }
          : {}),
        ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
        ...(size !== undefined && Number.isSafeInteger(size) && size >= 0
          ? {
              size,
            }
          : {}),
      }
    }),
    resourceTemplates: status.resourceTemplates.map((template) => ({
      uriTemplate: template.uriTemplate,
      name: template.name,
      ...(template.title ? { title: template.title } : {}),
      ...(template.description !== undefined
        ? {
            description: template.description,
          }
        : {}),
      ...(template.mimeType ? { mimeType: template.mimeType } : {}),
    })),
  }
}
