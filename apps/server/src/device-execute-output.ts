import { stripVTControlCharacters } from 'node:util'
import { sliceCodeUnits } from './slice-code-units.js'

/** The most of a run's output that goes back to the computer that asked for it. */
export const DEVICE_OUTPUT_MAX = 24_000

export type DeviceResult = { exitCode: number; output: string }

/**
 * Something of the run may still work in its folder. The folder must stay until it is gone:
 * removing it under a live process loses work or fails halfway.
 */
export class DeviceCleanupError extends Error {
  constructor(cause: unknown) {
    super(`The work could not be stopped cleanly: ${messageOf(cause)}`, { cause })
    this.name = 'DeviceCleanupError'
  }
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** The end of `text`, never starting inside an emoji. */
export function endOf(text: string, limit: number): string {
  const cut = text.length > limit ? text.slice(-limit) : text
  return /^[\uDC00-\uDFFF]/.test(cut) ? cut.slice(1) : cut
}

/** The start of `text`, for an answer, whose first words say what was done. */
export const startOf = (text: string, limit: number) =>
  text.length > limit ? `${sliceCodeUnits(text, limit - 1)}…` : text

/** Output for a page: no colours, no cursor moves, and only the last state of a progress bar. */
export const plain = (text: string) =>
  stripVTControlCharacters(text)
    .replaceAll('\0', '')
    .split('\n')
    .map((line) => {
      const shown = line.replace(/\r$/, '')
      return shown.slice(shown.lastIndexOf('\r') + 1)
    })
    .join('\n')

/** Waits for the first of `work` and the abort, which rejects with the signal's own reason. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error)
    const over = () => signal.removeEventListener('abort', abort)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(over)
  })
}

/** Rejects when `work` takes longer than `limitMs`, with what did not end. */
export function withinLimit<T>(work: Promise<T>, limitMs: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not end in time.`)), limitMs)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
