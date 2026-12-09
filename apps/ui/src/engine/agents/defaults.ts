/**
 * The server's composer defaults (`composer.defaults`): the model, effort, permissions and
 * service tier a new chat started on last, as 0.5.1 mirrored them for paired phones. Read once
 * when the engine starts and held here for the window (features/defaults/choices.ts), which
 * takes them up when it has chosen nothing of its own yet: an upgraded profile's new chats
 * start where they did in 0.5.1.
 *
 * Kept apart from the engine's index so the window can read it without importing the engine.
 */
import type { ResultOf } from '../core/dev'
import type { Connection } from '../core/types'

export type ComposerDefaults = NonNullable<ResultOf<'composer.defaults'>['defaults']>

type Listener = (defaults: ComposerDefaults) => void

/** undefined: not read yet; null: the server keeps none (or couldn't say). */
let held: ComposerDefaults | null | undefined
const listeners = new Set<Listener>()

export function readComposerDefaults(connection: Pick<Connection, 'request'>): Promise<void> {
  return connection.request('composer.defaults', {}).then(
    ({ defaults }) => {
      held = defaults
      if (defaults) for (const listener of listeners) listener(defaults)
    },
    () => {
      // An older server keeps none: a new chat starts as the window would anyway.
      held = null
    },
  )
}

/** Told the defaults once they're read (at once when they already are). */
export function onComposerDefaults(listener: Listener): () => void {
  if (held) listener(held)
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** For tests: forget what was read (a new launch); who listens stays. */
export function resetComposerDefaults() {
  held = undefined
}
