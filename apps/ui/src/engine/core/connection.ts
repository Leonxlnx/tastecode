/**
 * The engine's line to TasteCode's server: the classic client's transport (it queues what's
 * asked while the socket is down, and dials again by itself), with the one thing its users
 * have to know about a reconnect. The server sends every push to every client and replays
 * none, so after a lost connection, or a gap in the pushes' numbering, whatever is kept from
 * pushes is stale: `onResync` says when to read it again. So it does after a request that was
 * given up: what it changed on the server may have been missed here.
 */
import type { ConnectionState, Transport } from './dev'
import type { Connection } from './types'

export function createConnection(transport: Transport): Connection {
  const resyncs = new Set<() => void>()
  const states = new Set<(state: ConnectionState) => void>()
  /** A connection was there and went: the next one has pushes to make up for. */
  let lost = false
  let opened = transport.state === 'open'
  /** Something asked before the first connection failed (the server took longer to come up
      than a request waits): the first one that opens has it to read again. */
  let missed = false
  /** One resync for however many reasons came together. */
  let owed = false

  const resync = () => {
    if (owed) return
    owed = true
    queueMicrotask(() => {
      owed = false
      for (const listener of resyncs) {
        try {
          listener()
        } catch (error) {
          console.error(error)
        }
      }
    })
  }

  transport.onState((state) => {
    if (state === 'reconnecting') lost = opened
    else if (state === 'open') {
      opened = true
      if (lost || missed) resync()
      lost = false
      missed = false
    }
    for (const listener of states) listener(state)
  })
  // Pushes went missing on a socket that stayed up: the same as a short disconnect.
  transport.onSequenceGap(() => {
    if (transport.state === 'open') resync()
    else lost = opened
  })
  transport.onLostAnswer?.(resync)

  return {
    transport,
    get state() {
      return transport.state
    },
    request(method, params, scope) {
      const asked = transport.request(method, params, scope)
      if (!opened)
        asked.catch(() => {
          if (!opened) missed = true
        })
      return asked
    },
    on: (channel, listener) => transport.on(channel, listener),
    onState(listener) {
      states.add(listener)
      return () => void states.delete(listener)
    },
    onResync(listener) {
      resyncs.add(listener)
      return () => void resyncs.delete(listener)
    },
    connect: () => transport.connect(),
    close: () => transport.close(),
  }
}
