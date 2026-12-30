/**
 * The window's `ownBrowser.*` messages: the ways into the browser you already use (Settings ›
 * Browser), answered from TasteCode's server, kept live by its `ownBrowser.changed` push and told
 * to the window whole (`ownBrowser.state`) on every change. A server without them has none to
 * show, so the group stays out.
 */
import type { ClientMessage, OwnBrowserState } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

export type OwnBrowserClientMessage = Extract<ClientMessage, { type: `ownBrowser.${string}` }>

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createOwnBrowserService(deps: { connection: Connection; emit: Emit }): {
  handle(message: OwnBrowserClientMessage): void
} {
  const { connection, emit } = deps
  let ways: OwnBrowserState['ways'] = []
  let failed: OwnBrowserState['failed']
  let watching = false

  const say = () => {
    if (watching)
      emit({ type: 'ownBrowser.state', ownBrowser: { ways, ...(failed ? { failed } : {}) } })
  }
  const accept = (status: { ways: OwnBrowserState['ways'] }) => {
    ways = status.ways
    say()
  }
  const read = () => {
    connection.request('ownBrowser.status', {}).then(accept, () => {})
  }

  connection.on('ownBrowser.changed', accept)
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(incoming) {
      if (incoming.type === 'ownBrowser.watch') {
        watching = true
        return read()
      }
      const { id, on } = incoming
      failed = undefined
      connection.request('ownBrowser.set', { id, on }).then(accept, (error: unknown) => {
        failed = { id, error: message(error) }
        say()
      })
    },
  }
}
