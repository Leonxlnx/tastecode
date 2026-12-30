import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { PRODUCT_NAME } from '@harness/contracts'
import { spawnOwned } from '@harness/proc'
import { ComputerDriverError, type ComputerDriver, type MouseButton } from './driver.js'
import type { KeyCombo, Point, Size } from './geometry.js'
import { WINDOWS_HELPER_SCRIPT } from './windows-helper.js'

/** Compiling the helper's C# takes a second or two; a slow or busy machine gets more. */
const READY_TIMEOUT_MS = 30_000
/** One action: typing a long text takes a few seconds, nothing should take longer than this. */
const ANSWER_TIMEOUT_MS = 60_000
/** A helper nobody used for this long ends, so an idle TasteCode keeps no process for it. */
const IDLE_MS = 5 * 60_000
/** The helper's refusal of input aimed at one of the app's own windows. */
const OWN_WINDOW = 'OWN_WINDOW'
/** What the agent reads instead. */
export const OWN_WINDOW_REFUSED = `Cannot act on ${PRODUCT_NAME} itself. Its window lies at this point or has the keyboard focus, also where the screenshot shows what is under it. Click the other app in the taskbar to bring it to the front, or ask the user to minimize ${PRODUCT_NAME}.`
/**
 * Written over the app's own windows in the agent's screenshots: the agent does not see the
 * person's other chats, and knows what the plain box is.
 */
export const OWN_WINDOW_COVER = `${PRODUCT_NAME} (hidden from the agent)`

export type HelperProcess = Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr'> & {
  kill(): unknown
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

export type WindowsDriverOptions = {
  /** A folder of TasteCode's own where the helper script is written. */
  helperDir: string
  /**
   * The app's own processes. The helper sends no input to a window of theirs (under the
   * point, or with the keyboard focus), so an agent cannot click or type into the app.
   */
  protectedPids: readonly number[]
  /** Test seam: starts the helper from the script's path. */
  start?: (scriptPath: string) => HelperProcess
  idleMs?: number
  readyTimeoutMs?: number
  answerTimeoutMs?: number
}

/**
 * The app's own processes as this server sees them: itself and the desktop process that
 * started it (Electron's main process, which owns the app's windows).
 */
export function appProcessIds(proc: { pid: number; ppid: number }): number[] {
  return [proc.pid, proc.ppid]
}

type Answer = Record<string, unknown> & { id?: number; ok?: boolean; error?: string }

type Helper = {
  process: HelperProcess
  ready: Promise<void>
  /** Rejects `ready` when the helper ends before it was ready. */
  fail: (error: Error) => void
  pending: Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>
  ended: boolean
}

/** Windows PowerShell 5.1 from the system folder, never whatever "powershell" PATH finds first. */
export function windowsPowerShell(): string {
  const root = process.env['SystemRoot'] || process.env['windir'] || 'C:\\Windows'
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function startPowerShell(scriptPath: string): HelperProcess {
  return spawnOwned(
    windowsPowerShell(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
}

/** The script under a name that changes with its text, so an older one is never run. */
function writeScript(helperDir: string): string {
  const digest = createHash('sha256').update(WINDOWS_HELPER_SCRIPT).digest('hex').slice(0, 12)
  const file = path.join(helperDir, `computer-helper-${digest}.ps1`)
  // A BOM, or Windows PowerShell 5.1 reads the file in the ANSI code page.
  const text = `\uFEFF${WINDOWS_HELPER_SCRIPT}`
  let current: string | undefined
  try {
    current = readFileSync(file, 'utf8')
  } catch {
    current = undefined
  }
  if (current !== text) {
    mkdirSync(helperDir, { recursive: true })
    writeFileSync(file, text, 'utf8')
  }
  return file
}

/** Non-ASCII as \u escapes: the helper reads stdin in the console's code page. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

/**
 * Computer use on Windows through the helper in windows-helper.ts. One helper process serves
 * every call, one request at a time (the broker already sends one at a time); it starts on
 * the first call and ends after a quiet spell, on `close()`, or when it fails.
 */
export class WindowsComputerDriver implements ComputerDriver {
  #options: WindowsDriverOptions
  #helper: Helper | undefined
  #nextId = 1
  #idle: NodeJS.Timeout | undefined

  constructor(options: WindowsDriverOptions) {
    this.#options = options
  }

  async screen(signal: AbortSignal): Promise<Size> {
    const answer = await this.#call({ op: 'screen' }, signal)
    return { width: Number(answer['width']), height: Number(answer['height']) }
  }

  async screenshot(picture: Size, signal: AbortSignal) {
    // The app's own windows are left out of the picture by the desktop, or covered in it (never
    // sent uncovered): the helper needs their processes for that, as for input.
    const answer = await this.#call(
      {
        op: 'screenshot',
        ...picture,
        protect: [...this.#options.protectedPids],
        label: OWN_WINDOW_COVER,
      },
      signal,
    )
    const png = answer['png']
    if (typeof png !== 'string' || png.length === 0) {
      throw new ComputerDriverError('The screen could not be read.')
    }
    return {
      png,
      screen: { width: Number(answer['screenWidth']), height: Number(answer['screenHeight']) },
    }
  }

  async click(at: Point, button: MouseButton, count: number, signal: AbortSignal) {
    await this.#input({ op: 'click', x: at.x, y: at.y, button, count }, signal)
  }

  async type(text: string, signal: AbortSignal) {
    await this.#input({ op: 'type', text }, signal)
  }

  async key(combo: KeyCombo, signal: AbortSignal) {
    await this.#input({ op: 'key', modifiers: combo.modifiers, key: combo.key }, signal)
  }

  async scroll(at: Point, dx: number, dy: number, signal: AbortSignal) {
    await this.#input({ op: 'scroll', x: at.x, y: at.y, dx, dy }, signal)
  }

  /** Every input request names the app's own processes; the helper refuses their windows. */
  async #input(request: Record<string, unknown>, signal: AbortSignal): Promise<void> {
    try {
      await this.#call({ ...request, protect: [...this.#options.protectedPids] }, signal)
    } catch (error) {
      if (error instanceof ComputerDriverError && error.message === OWN_WINDOW) {
        throw new ComputerDriverError(OWN_WINDOW_REFUSED)
      }
      throw error
    }
  }

  close(): void {
    clearTimeout(this.#idle)
    this.#idle = undefined
    const helper = this.#helper
    this.#helper = undefined
    if (helper) this.#end(helper, new ComputerDriverError('Computer use was stopped.'))
  }

  async #call(request: Record<string, unknown>, signal: AbortSignal): Promise<Answer> {
    if (signal.aborted) throw new ComputerDriverError('The call was cancelled.')
    clearTimeout(this.#idle)
    const helper = this.#ensure()
    try {
      await abortable(helper.ready, signal)
      const id = this.#nextId++
      const answer = await abortable(
        new Promise<Answer>((resolve, reject) => {
          const timer = setTimeout(() => {
            helper.pending.delete(id)
            reject(new ComputerDriverError('The computer did not answer in time.'))
            // A helper stuck in a system call is of no further use.
            if (this.#helper === helper) this.close()
          }, this.#options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS)
          helper.pending.set(id, {
            resolve: (value) => {
              clearTimeout(timer)
              resolve(value)
            },
            reject: (error) => {
              clearTimeout(timer)
              reject(error)
            },
          })
          helper.process.stdin.write(`${asciiJson({ id, ...request })}\n`)
        }),
        signal,
      )
      if (answer.ok !== true) {
        throw new ComputerDriverError(
          typeof answer.error === 'string' && answer.error ? answer.error : 'The action failed.',
        )
      }
      return answer
    } finally {
      if (this.#helper === helper) {
        this.#idle = setTimeout(() => this.close(), this.#options.idleMs ?? IDLE_MS)
        this.#idle.unref?.()
      }
    }
  }

  #ensure(): Helper {
    if (this.#helper && !this.#helper.ended) return this.#helper
    const script = writeScript(this.#options.helperDir)
    const child = (this.#options.start ?? startPowerShell)(script)
    let markReady!: () => void
    let failReady!: (error: Error) => void
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve
      failReady = reject
    })
    const helper: Helper = {
      process: child,
      ready,
      fail: failReady,
      pending: new Map(),
      ended: false,
    }
    // Nobody may be waiting on it when it fails, which must not crash the server.
    helper.ready.catch(() => undefined)
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-2_000)
    })
    const readyTimer = setTimeout(
      () => this.#end(helper, new ComputerDriverError('The computer-use helper did not start.')),
      this.#options.readyTimeoutMs ?? READY_TIMEOUT_MS,
    )
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      let answer: Answer
      try {
        answer = JSON.parse(line) as Answer
      } catch {
        return
      }
      if (answer['ready'] === true) {
        clearTimeout(readyTimer)
        markReady()
        return
      }
      const id = typeof answer.id === 'number' ? answer.id : undefined
      const waiting = id === undefined ? undefined : helper.pending.get(id)
      if (!waiting || id === undefined) return
      helper.pending.delete(id)
      waiting.resolve(answer)
    })
    const failed = (error: Error) => {
      clearTimeout(readyTimer)
      this.#end(helper, new ComputerDriverError(`The computer-use helper failed: ${error.message}`))
    }
    child.once('error', failed)
    // A helper that is gone breaks the pipe before its exit is seen on a busy computer; with
    // nobody listening, that error would end the whole server.
    child.stdin.on('error', failed)
    child.once('exit', (code) => {
      clearTimeout(readyTimer)
      const detail = stderr.trim().split(/\r?\n/).at(-1)
      this.#end(
        helper,
        new ComputerDriverError(
          `The computer-use helper ended${code === null ? '' : ` (exit ${code})`}${detail ? `: ${detail}` : '.'}`,
        ),
      )
    })
    this.#helper = helper
    return helper
  }

  #end(helper: Helper, error: Error): void {
    if (this.#helper === helper) this.#helper = undefined
    // The first reason is the one callers hear; the exit that killing causes comes after it.
    for (const [id, waiting] of helper.pending) {
      helper.pending.delete(id)
      waiting.reject(error)
    }
    if (helper.ended) return
    helper.ended = true
    helper.fail(error)
    try {
      helper.process.stdin.end()
    } catch {
      // Already closed.
    }
    try {
      helper.process.kill()
    } catch {
      // Already gone.
    }
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ComputerDriverError('The call was cancelled.'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ComputerDriverError('The call was cancelled.'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
