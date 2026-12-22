import type { Logger } from 'electron-updater'

/**
 * An address up to its host. What follows can be a signed download link, or the secret path the
 * prepared update is served at on this computer (prepared-update.ts).
 */
const ADDRESS = /\b(https?:\/\/)(?:[^\s/?#"'<>]*@)?([^\s/?#"'<>,)]+)[^\s"'<>,)]*/gi

/**
 * What electron-updater says while it checks, downloads and installs, for the diagnostics log
 * (local-diagnostics.ts). Without a logger it writes to the console, which a program that
 * started the app and is gone since no longer reads.
 */
export function updaterLogger(record: (text: string) => void): Logger {
  const say = (message?: unknown) => {
    const text = message instanceof Error ? (message.stack ?? message.message) : String(message)
    record(text.replace(ADDRESS, '$1$2'))
  }
  return { info: say, warn: say, error: say }
}
