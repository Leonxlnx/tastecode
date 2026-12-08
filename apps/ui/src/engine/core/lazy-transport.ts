/**
 * A transport that isn't there yet: it takes listeners and requests at once and hands them
 * to the real one when that has loaded. For a transport that comes as a chunk of its own
 * (the classic client's in-memory demo server, used to try the engine with no server), while
 * the engine itself is made in the same breath as the page's first module.
 */
import type {
  ChannelName,
  ConnectionState,
  DataOf,
  MethodName,
  ParamsOf,
  ResultOf,
  Transport,
} from './dev'

export function lazyTransport(load: () => Promise<Transport>): Transport {
  let inner: Transport | undefined
  let wanted = false
  const states = new Set<(state: ConnectionState) => void>()
  const gaps = new Set<(expected: number, received: number) => void>()
  /** Listeners put on before the transport was there: each puts itself on it when it is. */
  const channels: ((transport: Transport) => void)[] = []
  const ready = load().then((transport) => {
    inner = transport
    transport.onState((state) => {
      for (const listener of states) listener(state)
    })
    transport.onSequenceGap((expected, received) => {
      for (const listener of gaps) listener(expected, received)
    })
    for (const put of channels) put(transport)
    if (wanted) transport.connect()
    return transport
  })
  return {
    get state() {
      return inner?.state ?? 'connecting'
    },
    connect() {
      wanted = true
      inner?.connect()
    },
    close() {
      wanted = false
      inner?.close()
    },
    ensureHealthy: (timeoutMs) => ready.then((transport) => transport.ensureHealthy(timeoutMs)),
    onState(listener) {
      states.add(listener)
      return () => void states.delete(listener)
    },
    onSequenceGap(listener) {
      gaps.add(listener)
      return () => void gaps.delete(listener)
    },
    on<C extends ChannelName>(channel: C, listener: (data: DataOf<C>) => void) {
      if (inner) return inner.on(channel, listener)
      channels.push((transport) => void transport.on(channel, listener))
      // Taken off before it was ever put on the real one is not needed here: the engine's
      // listeners stay for the life of the page.
      return () => {}
    },
    request<M extends MethodName>(method: M, params: ParamsOf<M>, scope?: string) {
      return ready.then((transport): Promise<ResultOf<M>> =>
        transport.request(method, params, scope),
      )
    },
  }
}
