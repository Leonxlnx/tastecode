import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'

const heaps = vi.hoisted(() => [] as Array<number | undefined>)
vi.mock('node:worker_threads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:worker_threads')>()
  const { EventEmitter } = await import('node:events')
  /** A thread that runs out of memory, as Node reports it. */
  class Worker extends EventEmitter {
    constructor(_url: URL, options: { resourceLimits?: { maxOldGenerationSizeMb?: number } }) {
      super()
      heaps.push(options.resourceLimits?.maxOldGenerationSizeMb)
      const full = Object.assign(new Error('Worker terminated due to reaching memory limit'), {
        code: 'ERR_WORKER_OUT_OF_MEMORY',
      })
      setImmediate(() => this.emit('error', full))
    }
    terminate = async () => 1
  }
  return { ...actual, Worker }
})
const { UsageHistoryService } = await import('./usage-history.js')

it('reads usage in a thread with a heap of its own, whose end leaves the server running', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'usage-thread-'))
  try {
    const service = new UsageHistoryService({
      cacheFile: path.join(root, 'usage.json'),
      sourceRoots: { codex: path.join(root, 'none') },
    })
    await service.history('30d')
    await service.waitForRefresh()
    expect((await service.history('30d')).scan.status).toBe('idle')
    expect(heaps.length).toBeGreaterThan(0)
    // The whole process shares 4 GB: a thread without a limit takes them all, and ends it.
    for (const heap of heaps) expect(heap).toBeLessThanOrEqual(2_048)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
