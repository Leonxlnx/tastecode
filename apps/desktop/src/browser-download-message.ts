/**
 * What the window hears about an in-app Browser download (browser-downloads.ts sends it). Kept
 * apart from that module: the sandboxed preload checks every message with this and can't load
 * Node's file system.
 */
export type BrowserDownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export type BrowserDownloadMessage = {
  id: string
  name: string
  state: BrowserDownloadState
  received: number
  /** 0 when the server did not say how big the file is. */
  total: number
}

export type BrowserDownloadAction = 'show' | 'cancel'

const STATES = new Set<string>(['progressing', 'completed', 'cancelled', 'interrupted'])

export function isBrowserDownloadMessage(value: unknown): value is BrowserDownloadMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { id, name, state, received, total } = value as Record<string, unknown>
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 64 &&
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 255 &&
    typeof state === 'string' &&
    STATES.has(state) &&
    typeof received === 'number' &&
    Number.isFinite(received) &&
    received >= 0 &&
    typeof total === 'number' &&
    Number.isFinite(total) &&
    total >= 0
  )
}
