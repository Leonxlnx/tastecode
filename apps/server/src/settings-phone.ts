import { randomUUID } from 'node:crypto'
import type { McpServer, McpServerConfig, McpConfigValue } from '@harness/contracts'
import { removeCredential, writeCredential } from './credentials.js'

// Never let a phone name an existing Keychain entry or define a launch command.
// All headers, including ones with unfamiliar names, go straight to the vault.
export function savePhoneServer(
  server: McpServerConfig,
  save: (server: McpServerConfig) => void,
  vault = { write: writeCredential, remove: removeCredential },
) {
  // One that is switched off may carry what it runs, which the computer would then switch on.
  if (!server.enabled) return save({ id: server.id, enabled: false })
  const transport = server.transport
  if (transport.type !== 'http') throw Error('Set launch commands on your computer.')
  const address = new URL(transport.url)
  if (
    address.username ||
    address.password ||
    address.search ||
    address.hash ||
    address.protocol !== 'https:'
  )
    throw Error('Check the server address.')
  const entries = Object.entries(transport.headers ?? {})
  if (entries.length > 32) throw Error('Too many headers.')
  const created: string[] = []
  const headers: Record<string, McpConfigValue> = Object.create(null)
  try {
    for (const [name, field] of entries) {
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(name) ||
        field.source !== 'literal' ||
        !field.value ||
        field.value.length > 8192 ||
        /[\r\n\0]/.test(field.value)
      )
        throw Error('Check the headers.')
      const credentialRef = 'mcp.phone.' + randomUUID()
      vault.write(credentialRef, field.value)
      created.push(credentialRef)
      headers[name] = { source: 'credential', credentialRef }
    }
    save({ ...server, transport: { type: 'http', url: address.href, headers } })
  } catch (error) {
    for (const ref of created) vault.remove(ref)
    throw error
  }
}

// A phone takes every server that is off for one hidden in this project, and turns it on by
// removing that mark. One added in TasteCode is off with what it runs kept in its entry, which
// removing would lose: this is that entry switched on. Undefined for any other.
export function switchedOn(entry: McpServer): McpServerConfig | undefined {
  if (entry.enabled || !entry.added || !entry.transport) return undefined
  return {
    id: entry.id,
    enabled: true,
    ...(entry.displayName ? { displayName: entry.displayName } : {}),
    transport: entry.transport,
  }
}

// A phone allocates one fresh reference per header, never reusing one on edit.
// Do not remove references that came from another client or an inherited server.
export function retirePhoneHeaders(
  entry:
    Pick<import('@harness/contracts').McpServer, 'enabled' | 'scope' | 'transport'> | undefined,
  remove = removeCredential,
) {
  if (!entry?.enabled || entry.scope !== 'project' || entry.transport?.type !== 'http') return
  for (const field of Object.values(entry.transport.headers ?? {})) {
    if (field.source === 'credential' && /^mcp\.phone\.[a-f0-9-]{36}$/.test(field.credentialRef))
      remove(field.credentialRef)
  }
}
