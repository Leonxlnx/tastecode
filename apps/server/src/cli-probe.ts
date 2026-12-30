import { stat } from 'node:fs/promises'
import { commandVersion, invalidateCommandCache, locateCommand } from '@harness/proc/cli'
import { expireWindowsPath } from '@harness/proc/desktop-path'
import { expireLoginPath } from '@harness/proc/login-path'

/**
 * One answer to "is this CLI installed, and which version is it" for every
 * caller: the startup scan, providers.list and providers.updates.
 *
 * Finding the binary is an in-process PATH lookup. Its version needs the CLI
 * itself: `--version` took 0.7-6.7 s here, and minutes for an agy that had just
 * updated itself. So a version is read once per binary. Concurrent callers
 * share the read, the answer is kept while the file's size and mtime stay the
 * same, and an old answer is refreshed in the background.
 */
export type CliProbeSystem = {
  locate(command: string): Promise<string | undefined>
  /** Changes whenever the file is replaced; undefined when it is gone. */
  stamp(file: string): Promise<string | undefined>
  version(command: string): Promise<string | undefined>
}

const REAL_SYSTEM: CliProbeSystem = {
  locate: (command) => locateCommand(command),
  stamp: (file) =>
    stat(file).then(
      (entry) => `${file}\0${entry.size}\0${entry.mtimeMs}`,
      () => undefined,
    ),
  version: (command) => commandVersion(command),
}

/** How long a version is trusted before it is read again in the background. */
const VERSION_TTL_MS = 5 * 60_000
/** A CLI that would not say its version is asked again sooner. */
const MISSING_VERSION_TTL_MS = 60_000
/**
 * How long after a launch the versions kept from the last one answer without
 * their CLIs being started: the launch's own work (sign-in reads, model
 * lists) gets the machine first. A later request reads them again in the
 * background, as it does any version older than `VERSION_TTL_MS`.
 */
export const KEPT_VERSION_LAUNCH_MS = 20_000

/** Where the versions read in one launch are kept for the next. */
export type CliVersionSnapshot = {
  read(): string | undefined
  write(value: string): void
}

type Entry = { stamp: string; version: string | undefined; readAt: number; kept?: boolean }
type Read = { stamp: string; generation: number; version: Promise<string | undefined> }

const SNAPSHOT_VERSION = 1
const MAX_KEPT = 64

export class CliProbe {
  #entries = new Map<string, Entry>()
  #reads = new Map<string, Read>()
  #generations = new Map<string, number>()
  #beforeRead: (() => Promise<void>) | undefined
  #snapshot: CliVersionSnapshot | undefined
  /** Until when versions kept from the last launch answer without a read. */
  #keptUntil = 0

  constructor(private readonly system: CliProbeSystem = REAL_SYSTEM) {}

  /**
   * Keeps every version read in `snapshot`, and answers from the versions it
   * holds while the binary that gave each is the one installed (same path,
   * size and modification time). Starting each CLI for `--version` took
   * 0.2-4 s apiece at launch, beside the sign-in and model reads the window
   * waits for. Versions already read in this process are kept.
   */
  keepVersionsIn(snapshot: CliVersionSnapshot, now = Date.now()): void {
    this.#snapshot = snapshot
    this.#keptUntil = now + KEPT_VERSION_LAUNCH_MS
    let raw: string | undefined
    try {
      raw = snapshot.read()
    } catch {
      return
    }
    for (const [command, entry] of parseKeptVersions(raw)) {
      if (!this.#entries.has(command)) this.#entries.set(command, { ...entry, kept: true })
    }
  }

  /**
   * Starting a CLI for its version blocks the event loop for a moment. The
   * server passes a wait that holds the background re-read of a known version
   * while a turn streams. A first read, which a listing or an update check is
   * waiting for, and a read that checks a finished update (`fresh`) never wait.
   */
  waitBeforeReads(wait: (() => Promise<void>) | undefined): void {
    this.#beforeRead = wait
  }

  async installed(command: string): Promise<boolean> {
    return (await this.system.locate(command)) !== undefined
  }

  /**
   * The installed version, or undefined when the CLI is missing or will not
   * say. `waitMs` bounds the wait for a read that has to start the CLI; that
   * read goes on, and a later call gets its answer. `fresh` ignores what is
   * known and any read already under way, for checking a finished update.
   */
  async version(
    command: string,
    options: { waitMs?: number; fresh?: boolean } = {},
  ): Promise<string | undefined> {
    if (options.fresh) this.invalidate(command)
    const file = await this.system.locate(command)
    const stamp = file && (await this.system.stamp(file))
    if (!stamp) return undefined
    const entry = this.#entries.get(command)
    const known = entry?.stamp === stamp ? entry : undefined
    const ttl = known?.version === undefined ? MISSING_VERSION_TTL_MS : VERSION_TTL_MS
    if (known && Date.now() - known.readAt < ttl) return known.version
    if (known?.kept && Date.now() < this.#keptUntil) return known.version
    // Only a refresh of a known answer is background work; a first read is awaited.
    const read = this.#read(command, stamp, known ? this.#beforeRead : undefined)
    // The same binary answered before: serve that while it is asked again.
    if (known) return known.version
    return options.waitMs === undefined ? read : within(read, options.waitMs)
  }

  /**
   * Which binary answers for `command`: its path and version, or its path,
   * size and modification time when its version is not read. Undefined when
   * it is missing or will not say its version. Waits for a version read that
   * is under way, which a listing has usually started already.
   */
  async binary(
    command: string,
    options: { readsVersion?: boolean } = {},
  ): Promise<string | undefined> {
    const file = await this.system.locate(command)
    if (!file) return undefined
    if (options.readsVersion === false) return this.system.stamp(file)
    const version = await this.version(command)
    return version === undefined ? undefined : `${file}\0${version}`
  }

  /** Forget one command, or everything, for example after an install finished. */
  invalidate(command?: string): void {
    const commands = command === undefined ? [...this.#generations.keys()] : [command]
    for (const name of commands) {
      this.#generations.set(name, this.#generation(name) + 1)
      this.#entries.delete(name)
      this.#reads.delete(name)
    }
    this.#keep()
  }

  /** Writes the versions read so far for the next launch; one that could not be read is left out. */
  #keep(): void {
    if (!this.#snapshot) return
    const entries = [...this.#entries]
      .filter(([, entry]) => entry.version !== undefined)
      .slice(-MAX_KEPT)
      .map(([command, { stamp, version, readAt }]) => ({ command, stamp, version, readAt }))
    try {
      this.#snapshot.write(JSON.stringify({ version: SNAPSHOT_VERSION, entries }))
    } catch {
      // The next launch reads those versions again, as before.
    }
  }

  #generation(command: string): number {
    return this.#generations.get(command) ?? 0
  }

  #read(
    command: string,
    stamp: string,
    beforeRead: (() => Promise<void>) | undefined,
  ): Promise<string | undefined> {
    const generation = this.#generation(command)
    this.#generations.set(command, generation)
    const current = this.#reads.get(command)
    if (current?.stamp === stamp && current.generation === generation) return current.version
    const started = beforeRead
      ? beforeRead().then(() => this.system.version(command))
      : this.system.version(command)
    const version = started.then(
      (value) => value,
      () => undefined,
    )
    const read = { stamp, generation, version }
    this.#reads.set(command, read)
    void version.then((value) => {
      // A read that began before an invalidation must not answer for after it.
      if (this.#generation(command) === generation) {
        this.#entries.set(command, { stamp, version: value, readAt: Date.now() })
        if (value !== undefined) this.#keep()
      }
      if (this.#reads.get(command) === read) this.#reads.delete(command)
    })
    return version
  }
}

/** The versions a snapshot holds, by command; anything malformed is left out. */
function parseKeptVersions(raw: string | undefined): Map<string, Entry> {
  const kept = new Map<string, Entry>()
  if (!raw) return kept
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return kept
  }
  if (typeof parsed !== 'object' || parsed === null) return kept
  const { version, entries } = parsed as { version?: unknown; entries?: unknown }
  if (version !== SNAPSHOT_VERSION || !Array.isArray(entries)) return kept
  for (const candidate of entries.slice(0, MAX_KEPT)) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const { command, stamp, version: value, readAt } = candidate as Record<string, unknown>
    if (
      typeof command !== 'string' ||
      !command ||
      typeof stamp !== 'string' ||
      !stamp ||
      typeof value !== 'string' ||
      !value ||
      value.length > 512 ||
      typeof readAt !== 'number' ||
      !Number.isFinite(readAt)
    )
      continue
    kept.set(command, { stamp, version: value, readAt })
  }
  return kept
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    void promise.then((value) => {
      clearTimeout(timer)
      resolve(value)
    })
  })
}

/** The probe every provider listing and update check in this server shares. */
export const cliProbe = new CliProbe()

/**
 * The machine may have changed: an install, update or sign-in terminal ended.
 * Read the PATH again, look every command up again and read every version again.
 */
export function invalidateCliProbes(): void {
  expireWindowsPath()
  expireLoginPath()
  invalidateCommandCache()
  cliProbe.invalidate()
}
