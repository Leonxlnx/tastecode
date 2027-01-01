import { randomUUID } from 'node:crypto'
import {
  DEFAULT_ACCOUNT_ID,
  McpTransportSchema,
  SHARED_MCP_ID_PREFIX,
  SharedMcpServerSchema,
  type AccountId,
  type McpAudience,
  type McpKey,
  type McpServerConfig,
  type ProviderId,
  type SharedMcpServer,
} from '@harness/contracts'
import type { z } from 'zod'
import { eraseCredential, readCredential, writeCredential } from './credentials.js'
import type { McpConfigStore } from './mcp-config.js'
import { PROVIDER_NAMES } from './provider-capabilities.js'

/** The name every key of a server for every project has in the key store. `mcp.json` has only it. */
const KEY_PREFIX = 'mcp.shared.'
/** Shorter than this it would stand in some address or log by chance. No service has one so short. */
const SHORTEST_KEY = 8

const SavedServerSchema = SharedMcpServerSchema.omit({ transport: true }).extend({
  transport: McpTransportSchema,
})
type SavedServer = z.infer<typeof SavedServerSchema>

export type KeyVault = {
  /** Throws when the key is not there, or the key store cannot be read. */
  read: (reference: string) => string
  write: (reference: string, value: string) => void
  /** Throws unless the key is gone afterwards. */
  erase: (reference: string) => void
}

const SYSTEM_VAULT: KeyVault = {
  read: readCredential,
  write: writeCredential,
  erase: eraseCredential,
}

/** What the chats of one account start with. */
export type SharedLaunch = {
  servers: McpServerConfig[]
  credentials: Record<string, string>
  /** Left out, by the name the person knows, because their key is not on this computer. */
  withoutKey: string[]
}

export function isSharedMcpId(id: string): boolean {
  return id.startsWith(SHARED_MCP_ID_PREFIX)
}

/**
 * Keeps what belongs to the servers for every project out of one project's: their ids, which the
 * phone and an older window would change as one of a project, and their keys, which another server
 * could be given by naming where they are kept.
 */
export function assertNotShared(server: Pick<McpServerConfig, 'id' | 'transport'>): void {
  if (isSharedMcpId(server.id))
    throw new Error(
      `"${server.id}" is there for every project. Change it on the computer, under Connections in the settings.`,
    )
  const transport = server.transport
  const values = transport?.type === 'http' ? transport.headers : transport?.environment
  for (const value of Object.values(values ?? {}))
    if (value.source === 'credential' && value.credentialRef.startsWith(KEY_PREFIX))
      throw new Error('This key belongs to another connection.')
}

function covers(audience: McpAudience, provider: ProviderId, accountId: AccountId | undefined) {
  return (
    audience.provider === provider &&
    (audience.accountId === undefined || audience.accountId === (accountId ?? DEFAULT_ACCOUNT_ID))
  )
}

/** Where a saved server keeps its key; undefined for one without. */
function keyReference(server: SavedServer): string | undefined {
  if (server.transport.type !== 'http') return undefined
  return Object.values(server.transport.headers ?? {}).find(
    (value) => value.source === 'credential',
  )?.credentialRef
}

/** What an agent gets to run: another name is no change for a running chat. */
function runs(server: SavedServer): string {
  return JSON.stringify([server.enabled, server.transport])
}

function assertKey(key: McpKey, server: SharedMcpServer, address: string): void {
  // The value stands in no sentence here: what is thrown reaches logs and windows.
  if (!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(key.value))
    throw new Error('Check the key: it has a character that no key has.')
  const secret = key.value.slice(key.value.lastIndexOf(' ') + 1)
  if (secret.length < SHORTEST_KEY) throw new Error('Check the key: it is too short.')
  let plain = address
  try {
    plain = decodeURIComponent(address)
  } catch {
    // Not encoded in a way that could hide it.
  }
  if ([server.id, server.displayName, address, plain].some((text) => text?.includes(secret)))
    throw new Error('The key stands in the name or the address too. Take it out there.')
}

/**
 * The servers added once for every project (`mcp.saveShared`), for the agents and accounts each
 * names. `mcp.json` has what they run, the system's key store their keys.
 */
export class SharedMcpServers {
  constructor(
    private readonly config: McpConfigStore,
    private readonly vault: KeyVault = SYSTEM_VAULT,
    private readonly onLog: (line: string) => void = () => {},
  ) {}

  /** One that this build cannot read, from a newer one or edited by hand, stays in the file unused. */
  get(serverId: string): SavedServer | undefined {
    const servers = this.config.shared()
    if (!Object.hasOwn(servers, serverId)) return undefined
    const server = SavedServerSchema.safeParse(servers[serverId]).data
    return server?.id === serverId ? server : undefined
  }

  /** The servers an account's chats have, also those switched off. */
  of(provider: ProviderId, accountId: AccountId | undefined): SavedServer[] {
    return Object.keys(this.config.shared()).flatMap((id) => {
      const server = this.get(id)
      return server?.for.some((audience) => covers(audience, provider, accountId)) ? [server] : []
    })
  }

  /** Whether the server has a key that is not on this computer, or that the key store keeps back. */
  lacksKey(server: SavedServer): boolean {
    return keyReference(server) !== undefined && this.#key(server) === undefined
  }

  launch(provider: ProviderId, accountId: AccountId | undefined): SharedLaunch {
    const launch: SharedLaunch = { servers: [], credentials: {}, withoutKey: [] }
    for (const server of this.of(provider, accountId)) {
      if (!server.enabled) continue
      const reference = keyReference(server)
      if (reference !== undefined) {
        const key = this.#key(server)
        if (key === undefined) {
          launch.withoutKey.push(server.displayName ?? server.id)
          continue
        }
        launch.credentials[reference] = key
      }
      const { id, displayName, transport } = server
      launch.servers.push({ id, enabled: true, ...(displayName ? { displayName } : {}), transport })
    }
    return launch
  }

  /**
   * Adds a server or replaces what it runs, for those it names and those who have it already.
   * Answers whose running chats that changes.
   */
  save(
    server: SharedMcpServer,
    key: McpKey | undefined,
    keepsKeys: (provider: ProviderId) => boolean,
  ): McpAudience[] {
    const before = this.get(server.id)
    const kept = before && keyReference(before)
    const added = server.for.filter(
      (one) =>
        !before?.for.some(
          (had) => had.provider === one.provider && had.accountId === one.accountId,
        ),
    )
    const audience = [...(before?.for ?? []), ...added]
    let transport: SavedServer['transport'] = server.transport
    if (transport.type === 'http') {
      const url = new URL(transport.url)
      if (url.username || url.password)
        throw new Error('Take the name and the password out of the address.')
      transport = { type: 'http', url: url.href }
      if (key || kept) {
        if (
          url.protocol !== 'https:' &&
          !/^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)
        )
          throw new Error('A key goes only to an address that starts with https.')
      }
    } else if (key || kept)
      throw new Error(
        'A key goes with an address. Remove this connection to add a command instead.',
      )
    if (key || kept) {
      const open = audience.find((one) => !keepsKeys(one.provider))
      if (open)
        throw new Error(
          `${PROVIDER_NAMES[open.provider]} is not known to keep a key from the commands it runs, so it gets none.`,
        )
    }
    let reference = kept
    if (key && transport.type === 'http') {
      assertKey(key, server, transport.url)
      reference = KEY_PREFIX + randomUUID()
      try {
        this.vault.write(reference, key.value)
      } catch {
        throw new Error("This computer's key store did not take the key. Nothing was saved.")
      }
      transport.headers = { [key.header]: { source: 'credential', credentialRef: reference } }
    } else if (kept && before.transport.type === 'http' && transport.type === 'http') {
      // It was given for that address, and could be sent to somebody else at this one.
      if (before.transport.url !== transport.url)
        throw new Error('The address is another one now, so it needs its key again.')
      transport = before.transport
    }
    const { id, displayName, enabled } = server
    const after: SavedServer = {
      id,
      ...(displayName ? { displayName } : {}),
      enabled,
      for: audience,
      transport,
    }
    try {
      this.config.setShared(id, after)
    } catch (error) {
      if (key && reference) this.#forget(reference)
      throw error
    }
    if (key && kept) this.#forget(kept)
    if (!before) return enabled ? audience : []
    if (!before.enabled && !enabled) return []
    return runs(before) === runs(after) ? added : audience
  }

  /** Takes a server away from everyone, its key first. Answers whose running chats had it. */
  remove(serverId: string): McpAudience[] {
    const server = this.get(serverId)
    if (!server) return []
    const reference = keyReference(server)
    if (reference !== undefined) {
      try {
        this.vault.erase(reference)
      } catch {
        throw new Error(
          "This computer's key store did not delete the key, so the connection is still there. Try again.",
        )
      }
    }
    this.config.setShared(serverId, undefined)
    return server.enabled ? server.for : []
  }

  /**
   * An account's sign-in to the server ended well: its chats have it from now on. Not when the
   * server was removed or got another address meanwhile. `signedIn` is the server that
   * sign-in was started for.
   */
  admit(signedIn: SavedServer, audience: McpAudience): boolean {
    const server = this.get(signedIn.id)
    if (!server || JSON.stringify(server.transport) !== JSON.stringify(signedIn.transport))
      return false
    if (!server.for.some((one) => covers(one, audience.provider, audience.accountId)))
      this.config.setShared(server.id, { ...server, for: [...server.for, audience] })
    return true
  }

  #key(server: SavedServer): string | undefined {
    try {
      // An emptied one is as good as none.
      return this.vault.read(keyReference(server)!) || undefined
    } catch {
      return undefined
    }
  }

  /** For a key nothing names any more. */
  #forget(reference: string): void {
    try {
      this.vault.erase(reference)
    } catch {
      this.onLog(`[connections] the key store still has ${reference}, which is not used any more`)
    }
  }
}
