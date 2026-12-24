/**
 * Saved prompts (Settings, and the chat box's `/` menu), answered from TasteCode's server
 * (`savedPrompts.*`), which keeps them. A server that doesn't know them keeps none: the window
 * then offers no such part.
 */
import type { PromptsClientMessage, PromptsState, SavedPrompt } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

export type { PromptsClientMessage }

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createPromptsService(deps: { connection: Connection; emit: Emit }) {
  const { connection, emit } = deps
  let list: SavedPrompt[] | undefined
  let available = true
  let saving = 0
  let failed: string | undefined
  let watching = false

  const say = () => {
    if (!watching) return
    const prompts: PromptsState = {
      known: list !== undefined || !available,
      available,
      list: list ?? [],
      ...(saving ? { saving: true } : {}),
      ...(failed ? { failed } : {}),
    }
    emit({ type: 'prompts.state', prompts })
  }
  const accept = (next: SavedPrompt[]) => {
    list = next
    say()
  }
  const read = () => {
    connection.request('savedPrompts.list', {}).then(
      ({ prompts }) => {
        available = true
        failed = undefined
        accept(prompts)
      },
      (error: unknown) => {
        if (/unknown method|method not found/i.test(message(error))) available = false
        else if (!list) failed = message(error)
        say()
      },
    )
  }
  const act = async (run: () => Promise<void>) => {
    saving += 1
    failed = undefined
    say()
    try {
      await run()
    } catch (error) {
      failed = message(error)
    }
    saving -= 1
    say()
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('savedPrompts.changed', ({ prompts }) => accept(prompts))
  connection.onResync(() => {
    if (watching) read()
  })

  return {
    handle(asked: PromptsClientMessage) {
      if (asked.type === 'prompts.watch') {
        if (watching) return say()
        watching = true
        return read()
      }
      if (asked.type === 'prompts.remove')
        return void act(async () => {
          await connection.request('savedPrompts.remove', { id: asked.id })
          list = (list ?? []).filter((one) => one.id !== asked.id)
        })
      void act(async () => {
        const kept = await connection.request('savedPrompts.save', asked.prompt)
        const known = (list ?? []).some((one) => one.id === kept.id)
        list = known
          ? (list ?? []).map((one) => (one.id === kept.id ? kept : one))
          : [...(list ?? []), kept]
      })
    },
  }
}
