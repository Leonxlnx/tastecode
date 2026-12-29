/**
 * The server's composer defaults (`composer.defaults`): the model, effort, permissions and
 * service tier a new chat started on last, as 0.5.1 mirrored them for paired phones. Read
 * when the engine starts and held here for the window (features/defaults/choices.ts), which
 * takes them up when it has chosen nothing of its own yet: an upgraded profile's new chats
 * start where they did in 0.5.1. Later pushes are explicit changes from another device, and
 * what is picked in this window goes to the server (`shareComposerDefaults`), so a new chat
 * starts on the last pick wherever it was made.
 *
 * Kept apart from the engine's index so the window can read it without importing the engine.
 */
import type { ResultOf } from '../core/dev'
import type { Connection } from '../core/types'

export type ComposerDefaults = NonNullable<ResultOf<'composer.defaults'>['defaults']>

/** `null`: the server keeps none yet. */
type Listener = (defaults: ComposerDefaults | null, changed?: boolean) => void

/** undefined: not read yet; null: the server keeps none (or couldn't say). */
let held: ComposerDefaults | null | undefined
const listeners = new Set<Listener>()
let server: Pick<Connection, 'request'> | undefined
/** This window's own changes on their way: the server pushes them back to it too. */
const sent = new Set<string>()

/** What a new chat starts on, to compare; the server fills in the account by itself. */
export const defaultsKey = (one: ComposerDefaults) =>
  JSON.stringify([
    one.provider,
    one.agent ?? '',
    one.connectionId ?? '',
    one.model ?? '',
    one.effort ?? '',
    one.serviceTier ?? '',
    one.approval,
  ])

/** Tells the server what was picked here, for the next new chat on every device. */
export function shareComposerDefaults(next: ComposerDefaults): void {
  const key = defaultsKey(next)
  if (!server || (held && defaultsKey(held) === key)) return
  held = next
  sent.add(key)
  void server
    .request('composer.setDefaults', { defaults: next })
    // An older server keeps none: the window goes on with its own.
    .catch(() => undefined)
    .finally(() => sent.delete(key))
}

export function readComposerDefaults(
  connection: Pick<Connection, 'request'> & Partial<Pick<Connection, 'on'>>,
): Promise<void> {
  let changed = false
  server = connection
  connection.on?.('composer.defaults', ({ defaults }) => {
    changed = true
    // Its own pick coming back, maybe with a newer one behind it.
    if (sent.has(defaultsKey(defaults))) return
    // A competing pick replaced the window choice. A later echo must restore it.
    sent.clear()
    held = defaults
    for (const listener of listeners) listener(defaults, true)
  })
  return connection.request('composer.defaults', {}).then(
    ({ defaults }) => {
      if (changed) return
      held = defaults
      for (const listener of listeners) listener(defaults)
    },
    () => {
      // An older server keeps none: a new chat starts as the window would anyway.
      if (!changed) held = null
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
  server = undefined
  sent.clear()
}
