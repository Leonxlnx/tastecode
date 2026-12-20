/**
 * The window's `computer.*` messages: whether agents may use this computer's screen, mouse
 * and keyboard (Settings › Agents), and which chat uses it now, with Stop. Answered from
 * TasteCode's server, kept live by its `computerUse.changed` push and told to the window whole
 * (`computer.state`) on every change.
 *
 * The server names chats by its own ids; a chat the window started names its own until the
 * server has it, so a chat in `using` is told by the window's id where the window has one.
 * After an ask that fails, how computer use stands is read again.
 */
import type { ClientMessage, ComputerUseState } from '@yolren/contracts'
import type { ComputerUseStatus } from '../core/dev-computer'
import type { Connection, Emit } from '../core/types'

export type ComputerClientMessage = Extract<ClientMessage, { type: `computer.${string}` }>

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createComputerService(deps: {
  connection: Connection
  emit: Emit
  /** The server's id for a chat the window names, if the server has it. */
  threadOf: (chat: string) => string | undefined
  /** Told when a chat the window started gets the server's id. */
  onThread: (listener: (chat: string, thread: string) => void) => () => void
}): { handle(message: ComputerClientMessage): void } {
  const { connection, emit, threadOf } = deps
  let status: ComputerUseStatus | undefined
  let busy: ComputerUseState['busy']
  let failed: ComputerUseState['failed']
  let watching = false
  let queued = false
  /** The window's id for a chat it started, by the server's. */
  const chats = new Map<string, string>()
  deps.onThread((chat, thread) => {
    if (chat === thread) return
    chats.set(thread, chat)
    if (status?.controlling.some((one) => one.threadId === thread)) say()
  })

  const stateOf = (): ComputerUseState => ({
    known: status !== undefined,
    available: status?.available ?? false,
    enabled: status?.enabled ?? false,
    using: (status?.controlling ?? []).map(({ threadId, since }) => ({
      chat: chats.get(threadId) ?? threadId,
      since,
    })),
    ...(busy ? { busy } : {}),
    ...(failed ? { failed } : {}),
  })

  /** Tells the window, once for however many changes came together. */
  function say() {
    if (!watching || queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      emit({ type: 'computer.state', computer: stateOf() })
    })
  }

  const accept = (next: ComputerUseStatus) => {
    status = next
    say()
  }

  const read = () => {
    connection.request('computerUse.status', {}).then(
      (next) => {
        if (failed?.action === 'read') failed = undefined
        accept(next)
      },
      (error: unknown) => {
        if (!status) failed = { action: 'read', error: message(error) }
        say()
      },
    )
  }

  /** Runs one ask: what's under way while it runs, why it didn't happen if it fails. */
  const act = (doing: NonNullable<ComputerUseState['busy']>, run: () => Promise<void>) => {
    busy = doing
    failed = undefined
    say()
    run().then(
      () => {
        if (busy === doing) busy = undefined
        say()
      },
      (error: unknown) => {
        if (busy === doing) busy = undefined
        failed = { action: doing, error: message(error) }
        say()
        read()
      },
    )
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('computerUse.changed', accept)
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(message) {
      switch (message.type) {
        case 'computer.watch':
          if (watching) return say()
          watching = true
          say()
          read()
          return
        case 'computer.enable':
          return act(message.on ? 'enable' : 'disable', async () => {
            accept(await connection.request('computerUse.setEnabled', { enabled: message.on }))
          })
        case 'computer.stop': {
          const threadId = threadOf(message.chat) ?? message.chat
          return act('stop', async () => {
            accept(await connection.request('computerUse.stop', { threadId }))
          })
        }
        case 'computer.stopAll':
          return act('stop', async () => {
            accept(await connection.request('computerUse.stop', {}))
          })
      }
    },
  }
}
