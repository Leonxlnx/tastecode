import { monitorEventLoopDelay } from 'node:perf_hooks'
import { getHeapStatistics } from 'node:v8'

/** Often enough to say what happened just before an end, and rare enough to cost nothing. */
const EVERY_MS = 10_000
const RESOLUTION_MS = 50
const MB = 1024 * 1024

/** Mirrored in apps/desktop/src/server-supervisor.ts. */
export const PULSE_MESSAGE = 'harness:pulse'

/** What the server is at, in names of its own: never what a chat, a file or a project says. */
export type Doing = {
  /** Background work under way (loop-guard.ts). */
  work: readonly string[]
  /** The kind of request that came last. */
  asked: string
  chats: number
}

export type Pulse = {
  type: typeof PULSE_MESSAGE
  heapMb: number
  heapLimitMb: number
  /** The longest it could not answer since the last pulse. */
  pauseMs: number
  work: string
  asked: string
  chats: number
}

/**
 * Tells the desktop every few seconds how the server is doing, so that its crash log can say
 * what came before an end that says nothing itself. Kept there in memory, written only when
 * the server ends.
 */
export function startPulse(doing: () => Doing, tell: (pulse: Pulse) => void): () => void {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  delay.enable()
  const beat = () => {
    const heap = getHeapStatistics()
    const pauseMs = Math.max(0, Math.round(delay.max / 1e6) - RESOLUTION_MS)
    delay.reset()
    const { work, asked, chats } = doing()
    try {
      tell({
        type: PULSE_MESSAGE,
        heapMb: Math.round((heap.used_heap_size + heap.external_memory) / MB),
        heapLimitMb: Math.round(heap.heap_size_limit / MB),
        pauseMs,
        work: work.join(', ').slice(0, 200),
        asked: asked.slice(0, 60),
        chats,
      })
    } catch {
      // The desktop is gone or its channel is closed.
    }
  }
  const timer = setInterval(beat, EVERY_MS)
  timer.unref()
  beat()
  return () => {
    clearInterval(timer)
    delay.disable()
  }
}
