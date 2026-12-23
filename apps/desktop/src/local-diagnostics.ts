import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const MAX_LOG_BYTES = 512 * 1024
const MAX_ENTRY_BYTES = 4 * 1024
const PRIVATE_KEY =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g
const STANDALONE_SECRET =
  /(?<![A-Za-z0-9_])(?:sk-(?:proj-|ant-api\d{2}-)?[A-Za-z0-9_-]{16,}|sk_live_[0-9A-Za-z]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}|https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){2})(?![A-Za-z0-9_])/g
const SCHEME_SECRET = /(?<![A-Za-z0-9_])(bearer)(\s+)\S+/gi
const BASIC_AUTH_SECRET = /(?<![A-Za-z0-9_])(authorization\s*[:=]\s*basic\s+)\S+/gi
// The key may carry any prefix (access_token, GITHUB_TOKEN, x-api-key,
// accessToken); the trailing boundary still keeps words like "tokenizer" out.
// The prefix is one flat class: nested repetition here backtracks
// exponentially on long words such as commit hashes.
const KEYED_SECRET =
  /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]*?(?:token|api[_-]?key|password|secret))(?![A-Za-z0-9_])(["']?\s*[:=]\s*["']?)[^\s"']+/gi
const URL_CREDENTIAL = /(\b[a-z][\w+.-]*:\/\/[^\s:@/]*:)[^\s@/]+@/gi

export function localDiagnosticsDirectory(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'diagnostics', 'text')
}

export class LocalDiagnostics {
  readonly directory: string
  readonly #enabledFile: string
  readonly #logFile: string
  readonly #previousLogFile: string
  #enabled = false
  #generation = 0
  #operations = Promise.resolve()

  constructor(directory: string) {
    this.directory = directory
    this.#enabledFile = path.join(directory, 'enabled')
    this.#logFile = path.join(directory, 'errors.log')
    this.#previousLogFile = path.join(directory, 'errors.previous.log')
  }

  async initialize(): Promise<void> {
    const generation = this.#generation
    const enabled = await readFile(this.#enabledFile, 'utf8')
      .then((contents) => contents.trim() === 'true')
      .catch(() => false)
    // A setEnabled call that landed while the marker was being read wins: its
    // generation bump both commits its optimistic state and invalidates records
    // queued before it.
    if (generation !== this.#generation) return
    this.#enabled = enabled
    this.#generation += 1
  }

  isEnabled(): boolean {
    return this.#enabled
  }

  setEnabled(enabled: boolean): Promise<boolean> {
    const generation = ++this.#generation
    this.#enabled = enabled
    return this.#enqueue(async () => {
      if (generation !== this.#generation) return this.#enabled
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        if (enabled) await writeFile(this.#enabledFile, 'true', { mode: 0o600 })
        else await rm(this.#enabledFile, { force: true })
      } catch (error) {
        if (generation === this.#generation) {
          this.#enabled = false
          this.#generation += 1
        }
        throw error
      }
      return this.#enabled
    })
  }

  record(source: string, cause: unknown): Promise<void> {
    if (!this.#enabled) return Promise.resolve()
    const generation = this.#generation
    return this.#enqueue(async () => {
      if (!this.#enabled || generation !== this.#generation) return
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        const message = cause instanceof Error ? cause.stack || cause.message : String(cause)
        const entry = boundedEntry(
          `${new Date().toISOString()} [${scrub(source)}] ${scrub(message)}`,
        )
        const size = await stat(this.#logFile).then(
          (current) => current.size,
          () => 0,
        )
        if (!this.#enabled || generation !== this.#generation) return
        if (size + Buffer.byteLength(entry) > MAX_LOG_BYTES) {
          await rm(this.#previousLogFile, { force: true })
          if (!this.#enabled || generation !== this.#generation) return
          if (size <= MAX_LOG_BYTES) await rename(this.#logFile, this.#previousLogFile)
          else await rm(this.#logFile, { force: true })
        }
        if (!this.#enabled || generation !== this.#generation) return
        await appendFile(this.#logFile, entry, { encoding: 'utf8', mode: 0o600 })
      } catch {
        // Diagnostics must never become a second app failure.
      }
    })
  }

  // Synchronous variant for fatal paths such as `uncaughtExceptionMonitor`,
  // where the process exits before the queued async write would run.
  recordSync(source: string, text: string): void {
    if (!this.#enabled) return
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      appendLogEntry(this.#logFile, this.#previousLogFile, MAX_LOG_BYTES, source, text)
    } catch {
      // Diagnostics must never become a second app failure.
    }
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#operations.then(operation)
    this.#operations = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

/** Appends one scrubbed entry now, and turns a full log over into the previous one. */
export function appendLogEntry(
  file: string,
  previousFile: string,
  maxBytes: number,
  source: string,
  text: string,
): void {
  const entry = boundedEntry(`${new Date().toISOString()} [${scrub(source)}] ${scrub(text)}`)
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0
  if (size + Buffer.byteLength(entry) > maxBytes) {
    rmSync(previousFile, { force: true })
    if (size <= maxBytes) renameSync(file, previousFile)
    else rmSync(file, { force: true })
  }
  appendFileSync(file, entry, { encoding: 'utf8', mode: 0o600 })
}

export function boundedEntry(value: string): string {
  const bytes = Buffer.from(value)
  if (bytes.length < MAX_ENTRY_BYTES) return `${value}\n`
  return `${bytes
    .subarray(0, MAX_ENTRY_BYTES - 1)
    .toString('utf8')
    .replace(/\uFFFD$/u, '')}\n`
}

export function scrub(value: string): string {
  return value
    .replace(PRIVATE_KEY, '[redacted]')
    .replace(STANDALONE_SECRET, '[redacted]')
    .replace(URL_CREDENTIAL, '$1[redacted]@')
    .replace(/\b[A-Z]:\\Users\\(?:[^\\\r\n]+(?=\\)|[^\\\s]+)/gi, '[home]')
    .replace(/\/(?:Users|home)\/(?:[^/\r\n]+(?=\/)|[^/\s]+)/g, '[home]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(BASIC_AUTH_SECRET, '$1[redacted]')
    .replace(SCHEME_SECRET, '$1$2[redacted]')
    .replace(KEYED_SECRET, '$1$2[redacted]')
}
