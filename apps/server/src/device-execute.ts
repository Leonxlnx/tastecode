import type { FleetRecipe } from '@harness/contracts'
import { runDeviceAgent } from './device-execute-agent.js'
import { runDeviceCheck } from './device-execute-check.js'
import type { DeviceResult } from './device-execute-output.js'
import type { Orchestrator } from './orchestrator.js'
import type { Store } from './store.js'

export { removeDeviceChats } from './device-execute-agent.js'
export {
  DEVICE_OUTPUT_MAX,
  DeviceCleanupError,
  type DeviceResult,
} from './device-execute-output.js'

/**
 * Does the work another computer asked for, in `cwd`: a prepared copy of the project that nothing
 * else uses. What runs is the recipe registered on this computer, never the request's.
 *
 * Settles only once everything it started has ended, so the caller can remove `cwd` after it. The
 * one exception is a `DeviceCleanupError`: something may still work there, and `cwd` must stay.
 * `log` gets pieces of text to put one after the other.
 * An abort rejects with the signal's reason. Work that ran and failed is a result, with an
 * `exitCode` other than 0; work that could not start rejects.
 */
export async function executeDeviceRecipe({
  log,
  ...options
}: {
  recipe: FleetRecipe
  cwd: string
  prompt: string
  signal: AbortSignal
  log: (text: string) => void
  orchestrator: Orchestrator
  store: Store
  unattended?: boolean
}): Promise<DeviceResult> {
  const { recipe } = options
  // Called from stream handlers and timers too, where a throw would end the server.
  const tell = (text: string) => {
    try {
      log(text)
    } catch {
      // Progress is only for show.
    }
  }
  return recipe.kind === 'check'
    ? runDeviceCheck({ ...options, recipe, log: tell })
    : runDeviceAgent({ ...options, recipe, log: tell })
}
