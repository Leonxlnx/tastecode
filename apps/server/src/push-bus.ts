import type { WebSocket } from 'ws'
import type { ChannelName, DataOf } from '@harness/contracts'

/** What the bus needs of a client connection: a `ws` socket or an encrypted phone link. */
export type PushSocket = {
  readonly OPEN: number
  readonly readyState: number
  send(frame: string, callback?: (error?: Error) => void): void
  terminate(): void
  sendReply?(method: string, frame: string, done: (error?: Error) => void): void
  readonly bufferedAmount?: number
  /** False for a channel this connection never receives; such a push must not use up a sequence number. */
  accepts?(channel: ChannelName, data?: unknown): boolean
  readonly replay?: (PushSocket & { detach: () => void }) | undefined
  readonly deviceId?: string
  readonly terminalWatches?: Set<string>
}
export const MAX_PUSH_BUFFER_BYTES = 8 * 1024 * 1024
export const MAX_REPLY_FRAME_BYTES = 128 * 1024 * 1024
/** A connection that takes nothing for this long is not slow but gone. */
export const STALLED_MS = 5 * 60_000
type PushSocketState = {
  sequence: number
  pushBytes: number
  replyBytes: number
  /** Since when pushes are left out, as the window has not taken the earlier ones yet. */
  behindSince?: number | undefined
}
type RecordedEventChannel = 'thread.event' | 'sideChat.event'

const framePrefixes: Partial<Record<ChannelName, string>> = Object.create(null) as Partial<
  Record<ChannelName, string>
>

function framePrefix(channel: ChannelName): string {
  let prefix = framePrefixes[channel]
  if (prefix === undefined) {
    prefix = `{"channel":${JSON.stringify(channel)},"sequence":`
    framePrefixes[channel] = prefix
  }
  return prefix
}

/**
 * All outbound pushes go through one ordered path.
 *
 * `sequence` is monotonic per connection, so a client that sees a gap knows it
 * missed something and can resync instead of silently diverging — the failure
 * mode that is impossible to debug after the fact.
 *
 * A window on a busy computer reads slowly. Past the budget its pushes are left out, and the
 * gap in the numbers says so once it has caught up. Ending its connection instead failed every
 * request under way on it, the prompt just sent among them, only to have it all read again.
 */
export class PushBus<Socket extends PushSocket = WebSocket> {
  #sockets = new Map<PushSocket, PushSocketState>()
  #onlySocket: PushSocket | undefined
  #onlySocketState: PushSocketState | undefined
  #lastRecordedThreadId: string | undefined
  #lastRecordedThreadIdJson = ''

  add(socket: Socket): void {
    // A reconnecting phone keeps its broadcast cursor across sockets.
    const replay = socket.replay
    if (replay && !this.#sockets.has(replay)) {
      this.#register(replay)
      replay.detach = () => this.remove(replay)
    }
    this.#register(socket)
  }

  #register(socket: PushSocket): void {
    if (this.#sockets.has(socket)) return
    const state: PushSocketState = {
      sequence: 0,
      pushBytes: 0,
      replyBytes: 0,
    }
    this.#sockets.set(socket, state)
    if (this.#sockets.size === 1) {
      this.#onlySocket = socket
      this.#onlySocketState = state
    } else {
      this.#onlySocket = undefined
      this.#onlySocketState = undefined
    }
  }

  remove(socket: PushSocket): void {
    if (!this.#sockets.delete(socket)) return
    const only = this.#sockets.size === 1 ? this.#sockets.entries().next().value : undefined
    this.#onlySocket = only?.[0]
    this.#onlySocketState = only?.[1]
  }

  /**
   * Push to one connection. A dead socket must never take the caller down —
   * one client resetting its TCP connection cannot be allowed to starve every
   * other connection of the rest of a broadcast.
   */
  send<C extends ChannelName>(socket: Socket, channel: C, data: DataOf<C>): void {
    if (socket.readyState !== socket.OPEN || !this.#sockets.has(socket)) return
    if (socket.accepts?.(channel, data) === false) return
    const dataJson = JSON.stringify(data)
    this.#sendSerialized(socket, framePrefix(channel), dataJson)
  }

  /** RPC results share the output budget without consuming push sequence numbers. */
  reply(socket: Socket, frame: string, method?: string): void {
    const state = this.#sockets.get(socket)
    if (socket.readyState === socket.OPEN && state)
      this.#sendFrame(socket, state, frame, MAX_REPLY_FRAME_BYTES, method)
  }

  #sendSerialized(socket: PushSocket, prefix: string, dataJson: string): void {
    if (socket.readyState !== socket.OPEN) return
    // Never re-register a socket we have already dropped: restarting its
    // counter at 1 would send sequence numbers backwards mid-connection.
    const state = this.#sockets.get(socket)
    if (state === undefined) return
    const sequence = ++state.sequence
    this.#sendFrame(socket, state, `${prefix}${sequence},"data":${dataJson}}`)
  }

  #sendFrame(
    socket: PushSocket,
    state: PushSocketState,
    frame: string,
    frameLimit = MAX_PUSH_BUFFER_BYTES,
    method?: string,
  ): void {
    const bytes = Buffer.byteLength(frame)
    const reply = frameLimit === MAX_REPLY_FRAME_BYTES
    const pendingBytes = reply ? state.replyBytes : state.pushBytes
    // A large history reply is allowed to drain while normal pushes continue.
    // ws already preserves write order; keep its reply and push budgets separate.
    const queuedPushBytes = Math.max(
      state.pushBytes,
      (socket.bufferedAmount ?? 0) - state.replyBytes,
    )
    if (reply && pendingBytes + bytes > frameLimit) {
      this.remove(socket)
      socket.terminate()
      return
    }
    if (
      !reply &&
      (state.behindSince !== undefined || queuedPushBytes + bytes > MAX_PUSH_BUFFER_BYTES)
    ) {
      this.#leaveOut(socket, state)
      return
    }
    if (reply) state.replyBytes += bytes
    else state.pushBytes += bytes
    const complete = (error?: Error) => {
      if (reply) state.replyBytes -= bytes
      else state.pushBytes -= bytes
      if (this.#sockets.get(socket) !== state) return
      if (error) {
        this.remove(socket)
        socket.terminate()
      } else if (state.behindSince !== undefined) this.#caughtUp(socket, state)
    }
    try {
      if (method && socket.sendReply) socket.sendReply(method, frame, complete)
      else socket.send(frame, complete)
    } catch (error) {
      complete(error instanceof Error ? error : new Error('Socket write failed'))
    }
  }

  /** This push has its number and is not sent: the next one that is shows the gap. */
  #leaveOut(socket: PushSocket, state: PushSocketState): void {
    const now = Date.now()
    state.behindSince ??= now
    if (now - state.behindSince > STALLED_MS) {
      this.remove(socket)
      socket.terminate()
    } else if (state.pushBytes === 0)
      // One push over the whole budget, with nothing before it whose end would be heard.
      queueMicrotask(() => {
        if (this.#sockets.get(socket) === state) this.#caughtUp(socket, state)
      })
  }

  /** The window has taken what was sent. One push shows it the gap now, not with the next news. */
  #caughtUp(socket: PushSocket, state: PushSocketState): void {
    // It takes some: slow, not gone.
    state.behindSince = Date.now()
    if (state.pushBytes > 0) return
    state.behindSince = undefined
    if (socket.accepts?.('projects.changed') === false) return
    this.#sendSerialized(socket, framePrefix('projects.changed'), '{}')
  }

  /** Push to every connection. Each keeps its own sequence. */
  broadcast<C extends ChannelName>(channel: C, data: DataOf<C>): void {
    const onlySocket = this.#onlySocket
    const onlyState = this.#onlySocketState
    if (onlySocket !== undefined && onlyState !== undefined) {
      // The desktop normally owns one renderer. Use the retained Map entry
      // directly so that hot pushes do not allocate a Map iterator.
      if (onlySocket.readyState !== onlySocket.OPEN) return
      if (onlySocket.accepts?.(channel, data) === false) return
      const sequence = ++onlyState.sequence
      const frame = `${framePrefix(channel)}${sequence},"data":${JSON.stringify(data)}}`
      this.#sendFrame(onlySocket, onlyState, frame)
      return
    }
    if (this.#sockets.size === 0) return

    const prefix = framePrefix(channel)
    let dataJson: string | undefined
    let previousSequence = -1
    let previousFrame = ''
    for (const [socket, state] of this.#sockets) {
      if (socket.readyState !== socket.OPEN || (socket.replay && !channel.startsWith('terminal.')))
        continue
      if (socket.accepts?.(channel, data) === false) continue
      dataJson ??= JSON.stringify(data)
      const sequence = ++state.sequence
      if (sequence !== previousSequence) {
        previousSequence = sequence
        previousFrame = `${prefix}${sequence},"data":${dataJson}}`
      }
      this.#sendFrame(socket, state, previousFrame)
    }
  }

  /**
   * A sub-agent chat's event, reusing its stored JSON like the chat stream. Its
   * deltas are as hot as a chat's, so nothing is encoded twice here either.
   */
  broadcastRecordedSubagentEvent(
    threadId: string,
    parentThreadId: string,
    serializedEvent: string,
    seq: number,
  ): void {
    if (this.#sockets.size === 0) return
    const prefix = framePrefix('subagent.event')
    const dataJson = `{"threadId":${JSON.stringify(threadId)},"parentThreadId":${JSON.stringify(parentThreadId)},"event":${serializedEvent},"seq":${seq}}`
    let previousSequence = -1
    let previousFrame = ''
    for (const [socket, state] of this.#sockets) {
      if (socket.readyState !== socket.OPEN || socket.replay) continue
      const sequence = ++state.sequence
      if (sequence !== previousSequence) {
        previousSequence = sequence
        previousFrame = `${prefix}${sequence},"data":${dataJson}}`
      }
      this.#sendFrame(socket, state, previousFrame)
    }
  }

  /** Reuse the exact event JSON already written to SQLite. */
  broadcastRecordedEvent(
    channel: RecordedEventChannel,
    threadId: string,
    serializedEvent: string,
    seq: number,
  ): void {
    const onlySocket = this.#onlySocket
    const onlyState = this.#onlySocketState
    if (onlySocket !== undefined && onlyState !== undefined) {
      // Recorded deltas are the hottest push. Keep their common one-renderer
      // path direct while the fan-out path below still reuses whole frames.
      if (onlySocket.readyState !== onlySocket.OPEN) return
    } else if (this.#sockets.size === 0) return

    let threadIdJson = this.#lastRecordedThreadIdJson
    if (threadId !== this.#lastRecordedThreadId) {
      this.#lastRecordedThreadId = threadId
      threadIdJson = JSON.stringify(threadId)
      this.#lastRecordedThreadIdJson = threadIdJson
    }

    if (onlySocket !== undefined && onlyState !== undefined) {
      const sequence = ++onlyState.sequence
      const frame = `${framePrefix(channel)}${sequence},"data":{"threadId":${threadIdJson},"event":${serializedEvent},"seq":${seq}}}`
      this.#sendFrame(onlySocket, onlyState, frame)
      return
    }

    const prefix = framePrefix(channel)
    const dataJson = `{"threadId":${threadIdJson},"event":${serializedEvent},"seq":${seq}}`
    let previousSequence = -1
    let previousFrame = ''
    for (const [socket, state] of this.#sockets) {
      if (socket.readyState !== socket.OPEN || socket.replay) continue
      const sequence = ++state.sequence
      if (sequence !== previousSequence) {
        previousSequence = sequence
        previousFrame = `${prefix}${sequence},"data":${dataJson}}`
      }
      this.#sendFrame(socket, state, previousFrame)
    }
  }
}
