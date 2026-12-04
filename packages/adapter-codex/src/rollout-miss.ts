import { open, stat } from 'node:fs/promises'
import path from 'node:path'

// Record stamps before enumerating, so a change racing a negative search invalidates it.
async function stamp(file: string): Promise<string | undefined> {
  try {
    const info = await stat(file, { bigint: true })
    const metadata = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
    // SQLite can reuse WAL pages without growing the file. The database change counter
    // and the live WAL index header also change on commits with an unchanged file size.
    if (!info.isFile() || !/^state_\d+\.sqlite(?:-shm)?$/.test(path.basename(file))) return metadata
    const handle = await open(file, 'r')
    try {
      const bytes = Buffer.alloc(96)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      return metadata + ':' + bytes.subarray(0, bytesRead).toString('base64')
    } finally {
      await handle.close()
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : undefined
  }
}

export class RolloutMiss {
  #expires = performance.now() + 15_000
  readonly #paths = new Map<string, string>()

  get active(): boolean {
    return performance.now() < this.#expires
  }

  discard(): void {
    this.#expires = 0
  }

  async observe(file: string): Promise<void> {
    if (!this.active) return
    const value = await stamp(file)
    if (value === undefined || this.#paths.size >= 1024) this.discard()
    else this.#paths.set(file, value)
  }

  async unchanged(): Promise<boolean> {
    if (!this.active) return false
    const entries = [...this.#paths]
    for (let i = 0; i < entries.length; i += 32) {
      const matches = await Promise.all(
        entries.slice(i, i + 32).map(async ([file, value]) => (await stamp(file)) === value),
      )
      if (matches.includes(false)) return false
    }
    return this.active
  }
}
