/**
 * A small log of crashes that is always on: why the core server, the window or the app itself
 * stopped. It stays on this computer, next to the diagnostics log the user can turn on
 * (local-diagnostics.ts), so that someone whose app crashed has something to send.
 *
 * It says how something stopped, never what was in a chat: of the server's last output only
 * error lines, stack frames and Node's own lines are kept, and quoted text in them, where a
 * message, a file or a command would appear, is left out.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { appendLogEntry, scrub } from './local-diagnostics.js'
import type { ServerExit } from './server-supervisor.js'

const MAX_LOG_BYTES = 128 * 1024
const MAX_LINES = 20
const MAX_LINE = 240

/**
 * The lines that say why a process stopped: an error, its code, a stack frame, V8 or Node. Not
 * the line of source Node prints above an error (`throw new Error(`).
 */
const TELLING =
  /^\s+at\s|(?:^|[\s[(])(?:[A-Z][\w$]*)?(?:Error|Exception)\b(?!\()|^\s*(?:code|errno|syscall|\[cause\]):|FATAL ERROR|^\s*#|^\s*<---|Mark-Compact|Scavenge|^Node\.js v\d|^\[server\]\s/
/** Text in quotes, but not an apostrophe inside a word. */
const QUOTED = /(?<!\w)(["'`])(.+?)\1(?!\w)/g
/** A quoted system code such as 'ENOENT' says what failed and holds nothing private. */
const SYSTEM_CODE = /^[A-Z][A-Z0-9_]{2,40}$/

/** The last lines of a stopped process that say why, without what they quote. */
export function crashLines(lines: readonly string[]): string[] {
  return lines
    .map((line) => line.slice(0, 2_000))
    .filter((line) => TELLING.test(line))
    .slice(-MAX_LINES)
    .map((line) =>
      scrub(
        line.replace(QUOTED, (whole: string, quote: string, inner: string) =>
          SYSTEM_CODE.test(inner) ? whole : `${quote}…${quote}`,
        ),
      )
        .trimEnd()
        .slice(0, MAX_LINE),
    )
}

/** What the desktop last measured of the server's memory. */
export type ServerMemory = { at: number; usedMb: number; freeMb: number; totalMb: number }

function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 120) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 120 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}

/** Windows ends a process with codes such as 0xC0000005, known only in hexadecimal. */
function exitCode(code: number | null): string {
  if (code === null) return 'none'
  return Math.abs(code) > 255 ? `${code} (0x${(code >>> 0).toString(16)})` : String(code)
}

/** One entry about a server that stopped by itself. */
export function serverExitReport(
  exit: ServerExit,
  about: { build: string; memory?: ServerMemory | undefined; now?: number },
): string {
  const now = about.now ?? Date.now()
  const { memory } = about
  const lines = crashLines(exit.stderr)
  return [
    `The core server stopped by itself: exit code ${exitCode(exit.code)}, signal ${exit.signal ?? 'none'}, after ${duration(exit.ranForMs)}${exit.ready ? '' : ', before it was ready'}`,
    memory
      ? `Memory ${duration(now - memory.at)} before: server ${memory.usedMb} MB, free ${memory.freeMb} of ${memory.totalMb} MB`
      : 'Memory: not measured yet',
    about.build,
    ...(lines.length ? ['Last errors:', ...lines.map((line) => `  ${line}`)] : ['No errors said']),
  ].join('\n')
}

export class CrashLog {
  readonly file: string
  readonly #directory: string
  readonly #previousFile: string

  constructor(directory: string) {
    this.#directory = directory
    this.file = path.join(directory, 'crashes.log')
    this.#previousFile = path.join(directory, 'crashes.previous.log')
  }

  /** At once, not queued: what is being recorded may end this process too. */
  record(source: string, text: string): void {
    try {
      mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
      appendLogEntry(this.file, this.#previousFile, MAX_LOG_BYTES, source, text)
    } catch {
      // A log that cannot be written must never become a second failure.
    }
  }

  /** The file to open, there also when nothing was written yet. */
  ready(): string {
    if (!existsSync(this.file)) {
      mkdirSync(this.#directory, { recursive: true, mode: 0o700 })
      writeFileSync(this.file, '', { flag: 'a', mode: 0o600 })
    }
    return this.file
  }
}
