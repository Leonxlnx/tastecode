import type { Logger } from 'electron-updater'

/**
 * An address up to its host. What follows can be a signed download link, or the secret path the
 * prepared update is served at on this computer (prepared-update.ts).
 */
const ADDRESS = /\b(https?:\/\/)(?:[^\s/?#"'<>]*@)?([^\s/?#"'<>,)]+)[^\s"'<>,)]*/gi

/** Something about an update as the log may keep it: an error with its stack, no whole address. */
export function updateLogText(message: unknown): string {
  const text = message instanceof Error ? (message.stack ?? message.message) : String(message)
  return text.replace(ADDRESS, '$1$2')
}

/**
 * What electron-updater says while it checks, downloads and installs, for the diagnostics log
 * (local-diagnostics.ts). Without a logger it writes to the console, which a program that
 * started the app and is gone since no longer reads.
 */
export function updaterLogger(record: (text: string) => void): Logger {
  const say = (message?: unknown) => record(updateLogText(message))
  return { info: say, warn: say, error: say }
}
