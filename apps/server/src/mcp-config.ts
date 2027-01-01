import { randomUUID } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
  McpServerConfigSchema,
  ProviderIdSchema,
  type McpServerConfig,
  type ProviderId,
} from '@harness/contracts'
import { configFile } from './product-paths.js'

type ConfigFile = {
  version: 1
  projects: Record<string, Partial<Record<ProviderId, Record<string, McpServerConfig>>>>
  /**
   * Provider blocks this build does not ship (nightly has more providers).
   * They are never listed or launched here, only written back unchanged.
   */
  unsupported: Record<string, Record<string, unknown>>
}

type ParsedConfig = { config: ConfigFile; skipped: boolean }
type CachedConfig = {
  config: ConfigFile
  stamp: string | undefined
  checkedAt: number
}

/**
 * One added here that is switched off stands in a block of its own beside its provider's,
 * with what it runs. In the provider's block `enabled: false` is one of the provider's own to
 * hide: a build from before this one hands it on as such, and Claude Code then starts no chat in
 * the project. A block whose name such a build doesn't know it keeps as it is (`unsupported`).
 */
const SWITCHED_OFF = ':off'

/**
 * The servers added for every project stand under this as their project and as their provider. No
 * project has that path, and a build that doesn't know them keeps the block as it is, as one of a
 * provider it does not ship (`unsupported`).
 */
const EVERY = '*'

const EMPTY_CONFIG: ConfigFile = { version: 1, projects: {}, unsupported: {} }
const CACHE_RECHECK_MS = 100
const PROJECT_PATH_CACHE_LIMIT = 256

function defaultLocation(): string {
  return configFile('mcp.json')
}

function canonicalProjectPath(projectPath: string): string {
  const absolute = path.resolve(projectPath)
  const resolved = existsSync(absolute) ? realpathSync.native(absolute) : absolute
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function configFileStamp(location: string): string {
  const stats = statSync(location, { bigint: true, throwIfNoEntry: false })
  if (!stats) return 'missing'
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
  return Object.freeze(value)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Server IDs are user-chosen, so `__proto__` must stay an ordinary own key. */
function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function parseConfig(raw: string): ParsedConfig {
  // Walked by hand rather than with record schemas, which drop a `__proto__` key.
  // Windows editors and PowerShell 5 save UTF-8 with a byte order mark, which
  // `JSON.parse` rejects.
  const value: unknown = JSON.parse(raw.replace(/^﻿/, ''))
  if (!isObject(value) || value.version !== 1 || !isObject(value.projects)) {
    throw new Error('invalid MCP config: expected a version 1 project map')
  }
  let skipped = false

  // One malformed entry must not take the whole file down: throwing here
  // made every MCP operation fail, which also removed the only way to repair
  // the file from inside the app. Invalid entries are skipped and logged;
  // the next write persists the sanitised shape.
  const projects: ConfigFile['projects'] = {}
  const unsupported: ConfigFile['unsupported'] = {}
  for (const [projectPath, providersValue] of Object.entries(value.projects)) {
    if (!isObject(providersValue)) {
      skipped = true
      console.warn(`[mcp-config] skipping invalid project entry "${projectPath}"`)
      continue
    }
    const providers: ConfigFile['projects'][string] = {}
    for (const [providerName, serversValue] of Object.entries(providersValue)) {
      const off = providerName.endsWith(SWITCHED_OFF)
      const provider = ProviderIdSchema.safeParse(
        off ? providerName.slice(0, -SWITCHED_OFF.length) : providerName,
      )
      if (!provider.success) {
        const kept = Object.hasOwn(unsupported, projectPath) ? unsupported[projectPath]! : {}
        setOwn(kept, providerName, serversValue)
        setOwn(unsupported, projectPath, kept)
        continue
      }
      if (!isObject(serversValue)) {
        skipped = true
        console.warn(
          `[mcp-config] skipping invalid provider "${providerName}" for "${projectPath}"`,
        )
        continue
      }
      const servers = (providers[provider.data] ??= {})
      for (const [serverId, serverValue] of Object.entries(serversValue)) {
        const server = McpServerConfigSchema.safeParse(serverValue)
        if (!server.success || server.data.id !== serverId) {
          skipped = true
          console.warn(`[mcp-config] skipping invalid server "${serverId}" for "${projectPath}"`)
          continue
        }
        // Added again under its name by a build that couldn't see it: that one counts.
        if (off && Object.hasOwn(servers, serverId)) continue
        setOwn(servers, serverId, server.data)
      }
    }
    setOwn(projects, projectPath, providers)
  }
  return { config: { version: 1, projects, unsupported }, skipped }
}

function serializeConfig(file: ConfigFile): string {
  const projects: Record<string, Record<string, unknown>> = {}
  for (const projectPath of new Set([
    ...Object.keys(file.unsupported),
    ...Object.keys(file.projects),
  ])) {
    const providers: Record<string, unknown> = {}
    for (const [provider, servers] of Object.entries(file.unsupported[projectPath] ?? {}))
      setOwn(providers, provider, servers)
    for (const [provider, servers] of Object.entries(file.projects[projectPath] ?? {})) {
      const all = Object.entries(servers)
      const off = all.filter(([, server]) => !server.enabled && server.transport)
      if (off.length < all.length || all.length === 0)
        setOwn(providers, provider, Object.fromEntries(all.filter((one) => !off.includes(one))))
      if (off.length > 0) setOwn(providers, `${provider}${SWITCHED_OFF}`, Object.fromEntries(off))
    }
    setOwn(projects, projectPath, providers)
  }
  return `${JSON.stringify({ version: 1, projects }, null, 2)}\n`
}

/** Human-readable project MCP definitions. Secret values never enter this file. */
export class McpConfigStore {
  #cachedConfig: CachedConfig | undefined
  #canonicalProjectPaths = new Map<string, { path: string; checkedAt: number }>()

  constructor(
    private readonly location = defaultLocation(),
    private readonly now: () => number = () => performance.now(),
  ) {}

  list(provider: ProviderId, projectPath: string): McpServerConfig[] {
    return Object.values(this.#read().projects[this.#projectPath(projectPath)]?.[provider] ?? {})
  }

  add(provider: ProviderId, projectPath: string, server: McpServerConfig): void {
    const file = structuredClone(this.#read(true))
    const servers = this.#servers(file, provider, projectPath)
    if (Object.hasOwn(servers, server.id))
      throw new Error(`project MCP server "${server.id}" already exists`)
    setOwn(servers, server.id, structuredClone(server))
    this.#write(file)
  }

  update(provider: ProviderId, projectPath: string, server: McpServerConfig): void {
    const file = structuredClone(this.#read(true))
    const servers = this.#servers(file, provider, projectPath)
    if (!Object.hasOwn(servers, server.id))
      throw new Error(`project MCP server "${server.id}" does not exist`)
    setOwn(servers, server.id, structuredClone(server))
    this.#write(file)
  }

  remove(provider: ProviderId, projectPath: string, serverId: string): void {
    const file = structuredClone(this.#read(true))
    const projectKey = this.#projectPath(projectPath, true)
    const servers = file.projects[projectKey]?.[provider]
    if (!servers || !Object.hasOwn(servers, serverId))
      throw new Error(`project MCP server "${serverId}" does not exist`)
    delete servers[serverId]
    if (Object.keys(servers).length === 0) delete file.projects[projectKey]?.[provider]
    if (Object.keys(file.projects[projectKey] ?? {}).length === 0) delete file.projects[projectKey]
    this.#write(file)
  }

  /** The servers added for every project, as the file has them; `shared-servers.ts` reads them. */
  shared(): Readonly<Record<string, unknown>> {
    const servers = this.#read().unsupported[EVERY]?.[EVERY]
    return isObject(servers) ? servers : {}
  }

  /** Saves one of them, or takes it out. The others stay as they are, also one not understood here. */
  setShared(serverId: string, server: unknown): void {
    const file = structuredClone(this.#read(true))
    const blocks = { ...file.unsupported[EVERY] }
    const servers = new Map(Object.entries(this.shared()))
    if (server === undefined) servers.delete(serverId)
    else servers.set(serverId, structuredClone(server))
    if (servers.size > 0) blocks[EVERY] = Object.fromEntries(servers)
    else delete blocks[EVERY]
    if (Object.keys(blocks).length > 0) file.unsupported[EVERY] = blocks
    else {
      delete file.unsupported[EVERY]
      delete file.projects[EVERY]
    }
    this.#write(file)
  }

  #servers(
    file: ConfigFile,
    provider: ProviderId,
    projectPath: string,
  ): Record<string, McpServerConfig> {
    const projectKey = this.#projectPath(projectPath, true)
    if (!Object.hasOwn(file.projects, projectKey)) setOwn(file.projects, projectKey, {})
    const project = file.projects[projectKey]!
    return (project[provider] ??= {})
  }

  /** Set when the last read skipped entries; the original must be kept. */
  #readLossy = false

  #read(force = false): ConfigFile {
    const checkedAt = this.now()
    if (
      !force &&
      this.#cachedConfig &&
      checkedAt >= this.#cachedConfig.checkedAt &&
      checkedAt - this.#cachedConfig.checkedAt < CACHE_RECHECK_MS
    ) {
      return this.#cachedConfig.config
    }
    const stamp = configFileStamp(this.location)
    if (this.#cachedConfig?.stamp === stamp) {
      this.#cachedConfig.checkedAt = checkedAt
      return this.#cachedConfig.config
    }
    if (stamp === 'missing') {
      this.#readLossy = false
      return this.#cache(structuredClone(EMPTY_CONFIG), stamp, checkedAt)
    }
    const raw = readFileSync(this.location, 'utf8')
    let parsed: ParsedConfig
    try {
      parsed = parseConfig(raw)
    } catch (error) {
      // The file is read on every chat start, for every project. A stray comma
      // from a hand edit must not stop all of them, nor the settings page that
      // could repair it: read it as empty, and let the next write park the
      // original like any other file we could not fully parse.
      console.warn(
        `[mcp-config] ignoring ${this.location}: ${error instanceof Error ? error.message : String(error)}`,
      )
      parsed = { config: structuredClone(EMPTY_CONFIG), skipped: true }
    }
    this.#readLossy = parsed.skipped
    return this.#cache(parsed.config, stamp, checkedAt)
  }

  #write(file: ConfigFile): void {
    mkdirSync(path.dirname(this.location), { recursive: true })
    const temporary = `${this.location}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, serializeConfig(file), {
        encoding: 'utf8',
        mode: 0o600,
      })
      // A hand-edited file with entries we could not parse is not ours to
      // destroy: copy the original aside, and leave it active until the
      // complete replacement is atomically in place.
      if (this.#readLossy && existsSync(this.location)) {
        copyFileSync(
          this.location,
          `${this.location}.invalid-${Date.now()}-${randomUUID().slice(0, 8)}.bak`,
          constants.COPYFILE_EXCL,
        )
      }
      renameSync(temporary, this.location)
      this.#readLossy = false
      let stamp: string | undefined
      try {
        stamp = configFileStamp(this.location)
      } catch {
        // The write succeeded. A later read can establish the signature.
      }
      this.#cache(file, stamp, this.now())
    } catch (error) {
      // A failed atomic write (disk full, AV holding the handle) must not
      // leave a stray .tmp behind on every retry.
      try {
        rmSync(temporary, { force: true })
      } catch {
        // Report the write failure, not the cleanup one.
      }
      throw error
    }
  }

  #cache(config: ConfigFile, stamp: string | undefined, checkedAt: number): ConfigFile {
    const frozen = deepFreeze(config)
    this.#cachedConfig = { config: frozen, stamp, checkedAt }
    return frozen
  }

  #projectPath(projectPath: string, force = false): string {
    const checkedAt = this.now()
    const cached = this.#canonicalProjectPaths.get(projectPath)
    if (
      !force &&
      cached &&
      checkedAt >= cached.checkedAt &&
      checkedAt - cached.checkedAt < CACHE_RECHECK_MS
    ) {
      return cached.path
    }
    const resolved = canonicalProjectPath(projectPath)
    if (
      !this.#canonicalProjectPaths.has(projectPath) &&
      this.#canonicalProjectPaths.size >= PROJECT_PATH_CACHE_LIMIT
    ) {
      const oldest = this.#canonicalProjectPaths.keys().next().value
      if (oldest !== undefined) this.#canonicalProjectPaths.delete(oldest)
    }
    this.#canonicalProjectPaths.set(projectPath, { path: resolved, checkedAt })
    return resolved
  }
}
