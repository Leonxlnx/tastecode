/**
 * API connections between the server's words and the window's (`connections.*`): a service
 * reached with a key of yours. The key goes to the server once (`connections.setCredential`)
 * and never comes back; the window only hears that one is saved.
 */
import type { ApiConnection } from '@yolren/contracts'
import type { ParamsOf, ResultOf } from '../core/dev'

type ServerConnection = ResultOf<'connections.list'>['connections'][number]

export function connectionOf(connection: ServerConnection): ApiConnection {
  return {
    id: connection.id,
    name: connection.displayName,
    service: connection.preset,
    protocol: connection.transport,
    url: connection.baseUrl,
    ...(connection.defaultModel ? { model: connection.defaultModel } : {}),
    on: connection.enabled,
    keySaved: connection.credentialConfigured,
    ...(connection.problem ? { problem: connection.problem } : {}),
  }
}

export function upsertOf(
  connection: Omit<ApiConnection, 'keySaved' | 'problem'>,
): ParamsOf<'connections.upsert'> {
  return {
    id: connection.id,
    displayName: connection.name.trim(),
    preset: connection.service,
    transport: connection.protocol,
    baseUrl: connection.url.trim(),
    ...(connection.model?.trim() ? { defaultModel: connection.model.trim() } : {}),
    enabled: connection.on,
  }
}

/** Whether an address can be a connection's: https, or http on this computer (127.0.0.1),
    as the server takes them. */
export function validUrl(text: string): boolean {
  try {
    const url = new URL(text.trim())
    return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')
  } catch {
    return false
  }
}
