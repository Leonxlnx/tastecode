import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

/**
 * `rmSync` with `maxRetries` tries only once in Node 22.22 and later (`rm` still retries). On
 * Windows a program that is just ending holds the folder it ran in for a moment, so a test that
 * had passed went red while its folder was removed. Here it waits and tries again as documented.
 */
const HELD = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM'])
const removeOnce = fs.rmSync
const pause = new Int32Array(new SharedArrayBuffer(4))

fs.rmSync = (target, options) => {
  for (let failed = 0; ; failed += 1) {
    try {
      return removeOnce(target, options)
    } catch (error) {
      const held = HELD.has((error as NodeJS.ErrnoException).code ?? '')
      if (!held || !options?.recursive || failed >= (options.maxRetries ?? 0)) throw error
      Atomics.wait(pause, 0, 0, (failed + 1) * (options.retryDelay ?? 100))
    }
  }
}
syncBuiltinESMExports()
