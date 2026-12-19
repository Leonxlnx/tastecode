import { spawn } from 'node:child_process'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { PRODUCT_NAME } from '@harness/contracts'
import { ComputerDriverError, type ComputerDriver, type MouseButton } from './driver.js'
import type { KeyCombo, Point, Size } from './geometry.js'
import { OWN_WINDOW_COVER, OWN_WINDOW_REFUSED, type HelperProcess } from './windows-driver.js'

/** The helper is a native binary: it answers at once. */
const READY_TIMEOUT_MS = 10_000
/** One action: typing a long text takes a few seconds, nothing should take longer than this. */
const ANSWER_TIMEOUT_MS = 60_000
/** A helper nobody used for this long ends, so an idle app keeps no process for it. */
const IDLE_MS = 5 * 60_000

/**
 * The helper's refusals and missing permissions (apps/desktop/native/computer-helper.m), as the
 * agent reads them: it tells the person, who is the only one who can grant a permission.
 */
export const MAC_HELPER_ERRORS = {
  OWN_WINDOW: OWN_WINDOW_REFUSED,
  LOCKED: 'The screen is locked. Ask the person to unlock this Mac, then try again.',
  NO_INPUT_ACCESS: `${PRODUCT_NAME} may not control this Mac yet. Ask the person to turn on ${PRODUCT_NAME} in System Settings > Privacy & Security > Accessibility, then try again.`,
  NO_SCREEN_ACCESS: `${PRODUCT_NAME} may not see this Mac's screen yet. Ask the person to turn on ${PRODUCT_NAME} in System Settings > Privacy & Security > Screen & System Audio Recording, then try again. macOS may ask them to quit and reopen ${PRODUCT_NAME} first.`,
} as const

/** The agent's sentence for a helper error, or the helper's own words when it has none. */
function helperError(error: string): string {
  if (Object.hasOwn(MAC_HELPER_ERRORS, error))
    return MAC_HELPER_ERRORS[error as keyof typeof MAC_HELPER_ERRORS]
  return error || 'The action failed.'
}

export type MacDriverOptions = {
  /** The helper binary inside the app (dist/computer-helper, unpacked from the asar). */
  helperPath: string
  /**
   * The app's own processes. The helper leaves their windows out of every picture and sends no
   * input to them (under the point, or with the keyboard focus).
   */
  protectedPids: readonly number[]
  /** Test seam: starts the helper from its path. */
  start?: (helperPath: string) => HelperProcess
  idleMs?: number
  readyTimeoutMs?: number
  answerTimeoutMs?: number
}

/**
 * macOS 14 (Darwin 23) or later: the helper takes pictures with ScreenCaptureKit's screenshot
 * call, which macOS 14 added. Older systems say computer use is not available.
 */
export function macComputerUseSupported(release: string = os.release()): boolean {
  return Number(release.split('.')[0]) >= 23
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

function startHelper(helperPath: string): HelperProcess {
  return spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
}

/**
 * Computer use on macOS through the native helper. One helper process serves every call, one
 * request at a time (the broker already sends one at a time); it starts on the first call and
 * ends after a quiet spell, on `close()`, or when it fails. macOS asks the person for Screen
 * Recording and Accessibility the first time the helper needs each, naming the app.
 */
export class MacComputerDriver implements ComputerDriver {
  #options: MacDriverOptions
  #helper: Helper | undefined
  #nextId = 1
  #idle: NodeJS.Timeout | undefined

  constructor(options: MacDriverOptions) {
    this.#options = options
  }

  async screen(signal: AbortSignal): Promise<Size> {
    const answer = await this.#call({ op: 'screen' }, signal)
    return { width: Number(answer['width']), height: Number(answer['height']) }
  }

  async screenshot(picture: Size, signal: AbortSignal) {
    const answer = await this.#call(
      { op: 'screenshot', ...picture, protect: this.#protect(), label: OWN_WINDOW_COVER },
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
    await this.#call(
      { op: 'click', x: at.x, y: at.y, button, count, protect: this.#protect() },
      signal,
    )
  }

  async type(text: string, signal: AbortSignal) {
    await this.#call({ op: 'type', text, protect: this.#protect() }, signal)
  }

  async key(combo: KeyCombo, signal: AbortSignal) {
    await this.#call(
      { op: 'key', modifiers: combo.modifiers, key: combo.key, protect: this.#protect() },
      signal,
    )
  }

  async scroll(at: Point, dx: number, dy: number, signal: AbortSignal) {
    await this.#call({ op: 'scroll', x: at.x, y: at.y, dx, dy, protect: this.#protect() }, signal)
  }

  close(): void {
    clearTimeout(this.#idle)
    this.#idle = undefined
    const helper = this.#helper
    this.#helper = undefined
    if (helper) this.#end(helper, new ComputerDriverError('Computer use was stopped.'))
  }

  #protect(): number[] {
    return [...this.#options.protectedPids]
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
          helper.process.stdin.write(`${JSON.stringify({ id, ...request })}\n`)
        }),
        signal,
      )
      if (answer.ok !== true) {
        const error = typeof answer.error === 'string' && answer.error ? answer.error : ''
        throw new ComputerDriverError(helperError(error))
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
    const child = (this.#options.start ?? startHelper)(this.#options.helperPath)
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
    child.once('error', (error) => {
      clearTimeout(readyTimer)
      this.#end(helper, new ComputerDriverError(`The computer-use helper failed: ${error.message}`))
    })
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
