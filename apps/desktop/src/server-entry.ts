import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * What the packaged app starts its server from: the few files the installer's build made of it
 * (scripts/build-server.js), or, in a package built without that step, the compiled ones.
 */
export function packagedServerEntry(
  compiled: string,
  exists: (file: string) => boolean = existsSync,
): string {
  const packaged = path.join(path.dirname(compiled), 'packaged.js')
  return exists(packaged) ? packaged : compiled
}
