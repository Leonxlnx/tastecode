import type { AppUpdateState } from './app-updater.js'
import type { ServerStartFailure } from './server-supervisor.js'

export function droppedFilePath(
  file: File,
  getPathForFile: (file: File) => string,
): string | undefined {
  try {
    const value = getPathForFile(file)
    // The native lookup verifies File identity. Do not trust a renderer's
    // `path` property, and keep synthetic clipboard Files on the copy path.
    return typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 32_768 &&
      !value.includes('\0')
      ? value
      : undefined
  } catch {
    return undefined
  }
}

function isUpdateStatus(value: unknown): value is AppUpdateState['status'] {
  switch (value) {
    case 'unsupported':
    case 'idle':
    case 'checking':
    case 'downloading':
    case 'preparing':
    case 'current':
    case 'ready':
    case 'error':
      return true
    default:
      return false
  }
}

/** The desktop's own-server token: base64url, and only that, so it is a valid WebSocket subprotocol. */
export function isOwnServerToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{16,128}$/.test(value)
}

/** Why the app's server is not there, as main sends it: exactly one of its shapes. */
export function isServerStartFailure(value: unknown): value is ServerStartFailure {
  if (typeof value !== 'object' || value === null) return false
  const failure = value as { kind?: unknown; port?: unknown; reason?: unknown }
  if (failure.kind === 'port-taken')
    return Number.isInteger(failure.port) && (failure.port as number) > 0
  return (
    (failure.kind === 'failed' || failure.kind === 'stopping') && typeof failure.reason === 'string'
  )
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isAppUpdateState(value: unknown): value is AppUpdateState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const state = value as Record<string, unknown>
  return (
    isUpdateStatus(state['status']) &&
    typeof state['currentVersion'] === 'string' &&
    (state['version'] === undefined || typeof state['version'] === 'string') &&
    (state['progress'] === undefined || isFiniteNumber(state['progress'])) &&
    (state['error'] === undefined || typeof state['error'] === 'string') &&
    (state['installFailed'] === undefined || typeof state['installFailed'] === 'boolean')
  )
}
