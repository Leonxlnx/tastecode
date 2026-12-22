import { inject, vi } from 'vitest'

// A run from the repository root starts its workers there; tests expect their package folder.
process.chdir(inject('packageRoot'))

/**
 * A wait for a condition ends when the condition holds, so its limit only decides how long a
 * failure takes. Vitest's one second (and the few seconds tests asked for) ran out on a busy
 * machine while the awaited work was still on its way.
 */
const WAIT_LIMIT_MS = 30_000

for (const name of ['waitFor', 'waitUntil']) {
  const wait = vi[name]
  vi[name] = (condition, options) => {
    const asked = typeof options === 'number' ? { timeout: options } : { ...options }
    return wait(condition, { ...asked, timeout: Math.max(asked.timeout ?? 0, WAIT_LIMIT_MS) })
  }
}
