import type { ClientMessage } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

type Message = Extract<ClientMessage, { type: 'fleet.watch' | 'fleet.act' }>

/** No file lists, pairing codes or patches travel in broadcast events. A reconnect
 * rereads the owner's ledger, never resubmits a command. */
export function createFleetService({ connection, emit }: { connection: Connection; emit: Emit }) {
  let watching = false
  let reading = false
  let dirty = false
  let revision = 0
  async function read() {
    if (!watching) return
    if (reading) {
      dirty = true
      return
    }
    reading = true
    const before = revision
    try {
      const state = await connection.request('fleet.status', {})
      if (before === revision) emit({ type: 'fleet.state', state })
    } catch {
      // An older server may not support devices. No peer data is available offline.
    } finally {
      reading = false
      if (dirty) {
        dirty = false
        void read()
      }
    }
  }
  connection.on('fleet.changed', () => void read())
  connection.on('projects.changed', (change) => {
    if (!change.sessions) void read()
  })
  connection.onResync(() => void read())
  return {
    handle(message: Message) {
      if (message.type === 'fleet.watch') {
        watching = true
        void read()
        return
      }
      const { id, action } = message
      connection.request('fleet.act', action).then(
        (answer) => {
          revision++
          emit({ type: 'fleet.state', state: answer.state })
          emit({ type: 'fleet.answer', id, answer })
        },
        (error: unknown) => {
          emit({
            type: 'fleet.answer',
            id,
            error: error instanceof Error ? error.message : 'Could not contact this computer.',
          })
          void read()
        },
      )
    },
  }
}
